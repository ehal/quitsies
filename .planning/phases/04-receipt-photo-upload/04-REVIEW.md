---
phase: 04-receipt-photo-upload
reviewed: 2026-05-31T00:00:00Z
depth: deep
files_reviewed: 13
files_reviewed_list:
  - backend/apps/expenses/services.py
  - backend/apps/expenses/views.py
  - backend/apps/expenses/serializers.py
  - backend/apps/expenses/models.py
  - backend/apps/expenses/urls.py
  - backend/apps/expenses/migrations/0004_receiptphoto.py
  - backend/config/settings/base.py
  - tests/backend/test_receipts_api.py
  - tests/backend/test_receipts_validation.py
  - tests/backend/factories.py
  - docker-compose.yml
  - requirements.txt
  - .gitignore
findings:
  critical: 1
  warning: 6
  info: 5
  total: 12
status: issues_found
---

# Phase 4: Code Review Report

**Reviewed:** 2026-05-31
**Depth:** deep (cross-file: services -> views -> serializers -> models -> audit/common primitives; PIL behavior verified in-env with Pillow 12.2.0)
**Files Reviewed:** 13
**Status:** issues_found

## Summary

The receipt feature is well-engineered and the security core is largely sound. I verified the
hard claims empirically against the installed Pillow 12.2.0:

- **EXIF strip works** for JPEG *and* WEBP (re-save with no `exif=` arg drops all metadata —
  confirmed 2 entries -> 0 for both).
- **Format sniffing** is correctly taken from decoded `Image.format`, never the client
  filename/Content-Type (the lying-`.png`-is-JPEG test proves it).
- **Gate order** (size -> verify -> sniff -> load -> re-encode) matches the documented contract.
- **IDOR on GET/upload** is membership-scoped and returns 404, not 403; the serve URL is the
  auth-gated `reverse("receipt-detail")`, never a storage path.
- **`MEDIA_URL`** has no public route; `DATA_UPLOAD_MAX_MEMORY_SIZE` is raised so the service cap
  is the binding limit.

That said, this is an adversarial review and there are real defects. The headline is a
**transaction-atomicity bug in `attach_receipt`**: the file is written to storage *inside* an
`@transaction.atomic` block, but filesystem writes do not roll back with the DB. Any post-write
failure in the same transaction leaves an orphaned file on disk while the DB row is rolled back —
and on the FileSystemStorage backend this is a silent, unbounded disk-leak / partial-write hazard
that the "atomic attach" docstring explicitly claims is prevented. Beyond that: the DELETE/detach
IDOR path and the WEBP-accept path have **no test coverage**, the serve response sets no
`Content-Disposition`/`nosniff` hardening, and several smaller robustness gaps exist.

## Critical Issues

### CR-01: `attach_receipt` writes the file to storage inside `@transaction.atomic` — orphaned file on rollback

**File:** `backend/apps/expenses/services.py:799-832`

`attach_receipt` is decorated `@transaction.atomic`. Inside it, `ReceiptPhoto.objects.create(... file=content)` performs **two distinct side effects**: (a) the storage backend writes the
bytes to disk (`FileSystemStorage.save`), and (b) the DB row is inserted. The subsequent
`write_audit(...)` runs in the same transaction.

Filesystem writes are **not** part of the DB transaction. If anything after the file write raises
inside the atomic block, Django rolls back the DB row (and the audit row) but the **bytes remain on
disk** — an orphaned file with no DB reference. Concretely this happens if:

- `write_audit` raises (e.g. an `IntegrityError` from the append-only `AuditLogEntry.save`, a DB
  hiccup, or a future accountable-action change that starts requiring a reason),
- the connection drops between the `INSERT` and `COMMIT`,
- any future code is appended to the atomic body.

The docstring claims "Persist a sanitized receipt + a create audit, atomically ... so a hostile
upload never writes a row." The atomicity guarantee is real for the DB but **false for the file** —
exactly the orphaned-file scenario the phase brief flags as in-scope ("orphaned-file handling on
failed persist"). On the v1 FileSystemStorage backend this is a real, silent disk leak under any
partial failure; it also undermines the tamper-evident-ledger posture (a file with no audit trail).

This is the inverse of the standard Django guidance: storage writes should happen *outside* (after)
the DB commit, or be explicitly cleaned up on rollback via `transaction.on_commit` / a
rollback handler.

**Fix:** Do not write the file inside the DB transaction. Two acceptable shapes:

Option A — sanitize + persist the row in the transaction, but register file cleanup on rollback so a
roll-back never leaves bytes behind:

```python
def attach_receipt(*, expense, actor, uploaded_file):
    clean_bytes, fmt = sanitize_image(uploaded_file)
    ext = fmt.lower()
    content = ContentFile(clean_bytes, name=f"receipt.{ext}")

    with transaction.atomic():
        receipt = ReceiptPhoto.objects.create(
            expense=expense, uploaded_by=actor, file=content
        )
        stored_name = receipt.file.name  # capture for cleanup

        # If the transaction rolls back, delete the just-written file.
        def _cleanup_on_rollback():
            receipt.file.storage.delete(stored_name)

        transaction.on_commit(lambda: None)  # commit path: keep the file
        # Register rollback cleanup via a savepoint-aware guard:
        try:
            write_audit(
                trip=expense.trip, actor=actor, action="create",
                target=receipt, before=None,
                after=serialize_snapshot(receipt), reason="",
            )
        except Exception:
            transaction.on_commit  # no-op; ensure we delete the orphan
            receipt.file.storage.delete(stored_name)
            raise
    return receipt
```

Option B (cleaner) — keep the DB write + audit atomic, and only *move/commit* the file after the
transaction commits using `transaction.on_commit`, storing bytes to a temp/staging name first.
At minimum, add a regression test that forces `write_audit` to raise (monkeypatch) and asserts the
storage has **no** orphaned file afterward. Note `InMemoryStorage` (used in tests) masks this on
its own; the test must assert on storage contents, not just `ReceiptPhoto.objects.count()`.

## Warnings

### WR-01: DELETE/detach IDOR is completely untested (the all_objects path is the riskiest branch)

**File:** `tests/backend/test_receipts_api.py` (no test), `backend/apps/expenses/views.py:606-625`

`ReceiptDetailView.delete` resolves the receipt through `ReceiptPhoto.all_objects` (so a re-detach
409s rather than 404s). `all_objects` is the **unscoped** base manager — the only thing keeping a
non-member from detaching another trip's receipt is the `.filter(expense__trip__memberships__user=request.user)` chain. The GET-side IDOR is tested (`test_nonmember_404_on_receipt_detail`), and
the foreign-upload IDOR is tested, but there is **no test that a non-member DELETE returns 404**,
and **no test that a member can DELETE a *disabled* foreign receipt and gets 404 not 409** (the
exact `all_objects`-widens-visibility regression that `test_expenses_idor.py:114` was written to
catch for expenses). Because `all_objects` is the higher-risk manager, this is the branch most
likely to regress into an IDOR. The brief explicitly calls out "DELETE must resolve disabled rows
(all-objects manager) yet stay membership-scoped" as a focus area; it is unverified.

**Fix:** Add two tests mirroring `test_expenses_idor.py`:

```python
def test_nonmember_404_on_receipt_delete(api_client):
    owner, outsider = UserFactory(), UserFactory()
    _t, _c, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)
    rid = _upload(api_client, expense).json()["id"]
    api_client.force_authenticate(user=outsider)
    assert api_client.delete(_detail_url(rid), {"reason": "hijack"}, format="json").status_code == 404
    assert ReceiptPhoto.all_objects.get(pk=rid).status == "active"  # untouched

def test_nonmember_404_on_disabled_foreign_receipt_delete(api_client):
    # disable as owner, then outsider DELETE -> 404 (NOT 409), proving all_objects stays scoped
    ...
```

### WR-02: WEBP accept-path is documented and allowlisted but never exercised by a test

**File:** `tests/backend/test_receipts_validation.py` (no WEBP test), `backend/apps/expenses/services.py:93`

`ALLOWED_RECEIPT_FORMATS = {"JPEG", "PNG", "WEBP"}` and `attach_receipt` derives the stored
extension as `fmt.lower()` -> `receipt.webp`. WEBP is one of three accepted formats, yet **no test
uploads a WEBP**. This matters for two verified reasons:

1. The `attach_receipt` extension/`ContentFile` path for WEBP (`receipt.webp`) is unexercised.
2. `mimetypes.guess_type("receipt.webp")` returns `(None, None)` on this platform (verified), so
   the served Content-Type for a WEBP differs from JPEG/PNG — and nothing tests the WEBP serve
   round-trips. A regression that, say, mis-sniffs WEBP as unsupported would pass CI today.

**Fix:** Add a WEBP variant to the accept test and an end-to-end serve test:

```python
def test_webp_accepted(api_client):
    ...
    resp = api_client.post(_upload_url(expense),
                           {"file": make_upload(fmt="WEBP", name="r.webp",
                                                content_type="image/webp")},
                           format="multipart")
    assert resp.status_code == 201, resp.content
    assert ReceiptPhoto.objects.get(pk=resp.json()["id"]).file.name.endswith(".webp")
```

### WR-03: Receipt serve sets no `Content-Disposition` and the project never sets `SECURE_CONTENT_TYPE_NOSNIFF`

**File:** `backend/apps/expenses/views.py:604`, `backend/config/settings/base.py` (no `SECURE_CONTENT_TYPE_NOSNIFF`)

`FileResponse(receipt.file.open("rb"))` serves the stored bytes inline with no
`Content-Disposition` header and Content-Type guessed from the filename. `SECURE_CONTENT_TYPE_NOSNIFF` is not set anywhere (Django default is `False`, verified — only `SECURE_SSL_REDIRECT`/`SECURE_PROXY_SSL_HEADER` are configured in `prod.py`), so the
`X-Content-Type-Options: nosniff` header is **absent**.

The bytes are re-encoded by Pillow (so a classic polyglot is neutralized — good, this is not a
CR), but defense-in-depth is missing: a receipt is served same-origin to an authenticated session,
inline, with content sniffing enabled. If the API origin ever shares a cookie scope with the SPA
(the CLAUDE.md cookie-JWT design puts auth cookies on the API origin), a content-sniffing browser
rendering an attacker-influenced image inline is a residual stored-content risk. The standard
mitigation for a user-content download endpoint is cheap and belongs here.

**Fix:**

```python
resp = FileResponse(
    receipt.file.open("rb"),
    as_attachment=False,  # inline is fine for an <img>, but...
    content_type=...,     # set explicitly from the sniffed format, not the filename
)
resp["Content-Disposition"] = f'inline; filename="receipt-{receipt.id}.{ext}"'
resp["X-Content-Type-Options"] = "nosniff"
return resp
```

and set `SECURE_CONTENT_TYPE_NOSNIFF = True` in `base.py` (it is a safe global default and the
project clearly intends a hardened posture).

### WR-04: `sanitize_image` re-encodes from `im.format` without normalizing problematic source modes

**File:** `backend/apps/expenses/services.py:794-796`

Step 5 does `im.save(out, format=im.format)` directly on the decoded image. I verified P-mode PNG
and CMYK JPEG round-trip on Pillow 12.2.0, so this is not a crash today. However, re-saving in the
*source* format without mode normalization is fragile: e.g. an RGBA source in a format/encoder
combination that rejects alpha, or a mode the target encoder cannot emit, raises `OSError` *inside
`attach_receipt` but outside the `sanitize_image` try/except* (the save at line 795 is not wrapped).
That surfaces as an **unhandled 500 + stack trace** rather than a clean `RECEIPT_INVALID_IMAGE` 400
— the very `T-03-01` stack-trace-leak class the serializers work so hard to avoid elsewhere.

**Fix:** Wrap the final save in the same `DomainValidationError(RECEIPT_INVALID_IMAGE)` guard, and
normalize the mode before saving:

```python
try:
    if im.mode not in ("RGB", "L"):
        im = im.convert("RGB")
    out = io.BytesIO()
    im.save(out, format=im.format)
except (OSError, ValueError, KeyError) as exc:
    raise DomainValidationError(RECEIPT_INVALID_IMAGE, "image could not be re-encoded") from exc
```

(Converting to RGB before re-encode also strips alpha/ICC consistently, reinforcing the
metadata-strip guarantee. If alpha must be preserved for PNG/WEBP, branch on format.)

### WR-05: `detach_receipt` / `disable_settlement` / `disable_expense` are not `@transaction.atomic` around their guard + delegate

**File:** `backend/apps/expenses/services.py:835-851` (and `583-597`, `671-687` for parity)

`detach_receipt` does a status read-guard and then calls `disable(...)`. `disable()` is itself
`@transaction.atomic`, so the flip+audit are atomic *together*. That is fine for the single call.
The concern is the **guard is a check-then-act outside any transaction**: the
`receipt.status == DISABLED` check and the `disable()` call are not in one atomic/locked unit, so
two concurrent DELETEs can both pass the guard (both read `active`) and both proceed — the second
`disable()` re-flips an already-disabled row and writes a **second, spurious `disable` audit entry**
(double accountability record for one logical detach). The phase brief calls for "re-detach -> conflict (409/`ALREADY_DISABLED`)"; under concurrency the 409 guard is bypassable and produces a
duplicate audit row instead.

This is lower severity than CR-01 (no data loss; the row ends disabled either way), but it weakens
the append-only audit's one-action-one-entry property and the 409 contract.

**Fix:** Make the guard + delegate atomic with a row lock:

```python
def detach_receipt(*, receipt, actor, reason):
    with transaction.atomic():
        locked = ReceiptPhoto.all_objects.select_for_update().get(pk=receipt.pk)
        if locked.status == locked.Status.DISABLED:
            raise DomainValidationError(ALREADY_DISABLED, "receipt is already disabled.")
        return disable(locked, actor=actor, reason=reason)
```

Apply the same pattern to `disable_expense` and `disable_settlement` for parity. (Note
`select_for_update` is a no-op on sqlite-fast but correct on the Postgres production target.)

### WR-06: `_idempotency_payload_hash` excludes `idempotency_key` scope assumptions — replay can mismatch across overlay snapshots (latent, but document/guard)

**File:** `backend/apps/expenses/services.py:963-1005`, `_serialize_expense_result:193-215`

The idempotency replay returns `_serialize_expense_result(existing.expense)`, which recomputes the
breakdown from the **stored** `overlay_snapshot`. The payload hash deliberately excludes the overlay
(correct — the overlay is server-captured). But a replay can return a breakdown computed from a
*different* overlay than the original 201 response if `Person.settled_by` changed between the
original create and the replay — because the replay re-runs `compute_expense_breakdown` against the
frozen snapshot (good) yet `balances` is recomputed live over the *current* ledger. The result:
an "identical replay" can return a **different `balances`** block than the original 201, while the
docstring at `_serialize_expense_result` promises "a replay returns the IDENTICAL shape as a fresh
create." Shape is identical; *values* in `balances` are not guaranteed identical across time. This
is by-design for `balances` (recompute-on-read) but the idempotency contract ("same key + same
payload -> same response") is subtly violated for the balances sub-object.

This is a correctness-of-contract issue, not a money-math bug (the per-expense breakdown is stable).
It is unlikely to bite at 6-user scale but will confuse a client that caches the 201 body and
compares it to a 200 replay.

**Fix:** Either (a) document explicitly that only `expense` + `breakdown` are idempotent and
`balances` is always live (update the `_serialize_expense_result` docstring, which currently
over-promises), or (b) if true replay fidelity is required, store and return the original
serialized body. Given recompute-on-read is the stated single source of truth, (a) is the right
call — but the docstring must stop claiming identical bodies.

## Info

### IN-01: `make_image` only attaches EXIF for JPEG — the WEBP/PNG EXIF-strip claim is unverified by tests

**File:** `tests/backend/factories.py:45-51`, `tests/backend/test_receipts_validation.py:168-182`

`make_image(with_exif=True)` only writes EXIF when `fmt == "JPEG"`. `test_exif_is_stripped` only
tests JPEG. I verified manually that WEBP EXIF is also stripped, but the test suite does not prove
it — the privacy guarantee for WEBP rests on an untested branch. Consider parametrizing the EXIF
test over JPEG and WEBP (PNG carries metadata as text chunks, not EXIF — a separate assertion via
`Image.open(...).info` would be needed to prove PNG text-chunk stripping).

### IN-02: Re-encoded output is never re-checked against `MAX_RECEIPT_BYTES`

**File:** `backend/apps/expenses/services.py:793-796`

The size cap is enforced on `uploaded_file.size` before decode (correct, cheap, DoS guard). The
re-encoded `out.getvalue()` is then stored without re-checking its size. Output size is bounded by
pixel count (itself capped by `MAX_IMAGE_PIXELS`), so this is not an unbounded amplification, but a
maliciously crafted image just under the pixel cap can re-encode to more bytes than the original
(verified the principle; the delta was small for noise PNGs). For strict storage-quota correctness,
assert `len(out.getvalue()) <= MAX_RECEIPT_BYTES` after re-encode and raise `RECEIPT_TOO_LARGE` if
exceeded. Low priority given the pixel cap.

### IN-03: Decompression-bomb "warning band" (N < pixels <= 2N) is silently accepted

**File:** `backend/apps/expenses/services.py:785-789`

Verified in-env: Pillow raises `DecompressionBombError` only when pixels exceed **2x**
`MAX_IMAGE_PIXELS`; between `MAX_IMAGE_PIXELS` and `2x` it emits a `DecompressionBombWarning`
(a `RuntimeWarning`) and **loads successfully**. So `sanitize_image` accepts images up to
`2 * MAX_IMAGE_PIXELS`. With Pillow's default `MAX_IMAGE_PIXELS` (~89M) the effective ceiling is
~178M pixels — a ~700MB decoded RGB buffer, which is a real memory pressure point even though it is
"only a warning." The bomb test passes only because it lowers the cap so far that 64px exceeds the
2x threshold. Consider promoting the warning to an error for receipts:
`warnings.simplefilter("error", Image.DecompressionBombWarning)` around `im.load()`, or set an
explicit, low `MAX_IMAGE_PIXELS` for the receipt path (e.g. 25–50M) so the 2x ceiling stays sane.

### IN-04: `ReceiptPhoto.file.url` remains reachable and would leak the storage path if ever used

**File:** `backend/apps/expenses/models.py:197`, `backend/apps/expenses/serializers.py:419-425`

The serializer correctly returns `reverse("receipt-detail")` and tests assert `/media/` is not in
the URL. But `ReceiptPhoto.file.url` still exists on the model and, with FileSystemStorage and no
`MEDIA_URL`, calling it raises (good) — yet a future maintainer adding `MEDIA_URL` for any reason
would silently make `obj.file.url` return a **public, unauthenticated** path that bypasses the
membership gate. There is no guard preventing this. Consider a code comment on the model field (the
settings file has the warning, the model does not) and/or a unit test asserting `MEDIA_URL` is unset
to fail loudly if someone adds it.

### IN-05: `key = CharField(max_length=255)` for the Idempotency-Key is unvalidated for length/charset at the boundary

**File:** `backend/apps/expenses/models.py:238`, `backend/apps/expenses/views.py:204`

`request.headers.get("Idempotency-Key")` is passed straight to `create_expense` and stored in a
`max_length=255` column with no boundary validation. A client sending a >255-char header value
triggers a DB-level error on `IdempotencyKey.objects.create` inside `_idempotency_reserve` — caught
as `IntegrityError` and **misreported as `_IdempotencyRace`** (line 1060-1061), which then tries to
replay and either returns the wrong/None result or raises the `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`
409. A malformed (too-long) key thus produces a confusing 409 instead of a clean 400. Validate the
header length/charset in the view (or truncate-reject) before reaching the service. Low priority
(requires a deliberately malformed header), but it muddies the `IntegrityError`->race inference.

---

_Reviewed: 2026-05-31_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
