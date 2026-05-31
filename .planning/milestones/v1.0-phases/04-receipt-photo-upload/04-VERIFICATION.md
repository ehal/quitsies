---
phase: 04-receipt-photo-upload
verified: 2026-05-31T12:00:00Z
status: human_needed
score: 9/9 must-haves verified
overrides_applied: 0
human_verification:
  - test: "Upload a real receipt via the running Docker stack, take the container down, bring it back up, and confirm the file still serves"
    expected: "GET /api/receipts/{id}/ returns 200 with the original bytes after a docker compose down/up cycle — proving the named `media` volume at /app/backend/media persists across container restarts"
    why_human: "Docker daemon is absent on the dev Windows host. docker compose config validates the file; build/up cannot run locally. This is the only remaining verification gap."
  - test: "Confirm CR-01 orphan-file cleanup and WR-05 select_for_update guard on Postgres (production target)"
    expected: "On Postgres: (a) when write_audit raises after the storage write, attach_receipt leaves NEITHER a row NOR a file on disk; (b) two concurrent DELETE /api/receipts/{id}/ requests result in exactly one disable audit entry, not two — the select_for_update row-lock serializes them. Both are already tested on sqlite-fast but select_for_update is a no-op on sqlite."
    why_human: "Postgres daemon not running locally. Tests test_attach_receipt_failed_db_write_leaves_no_orphan_file and test_detach_softdeletes_and_audits pass on sqlite-fast and the logic is implemented; full confirmation requires the Postgres target."
---

# Phase 4: Receipt Photo Upload Verification Report

**Phase Goal:** An optional receipt photo can be attached to and viewed for any expense, stored via a pluggable backend (local filesystem in v1) behind auth-gated media, with validation and EXIF stripping — additive and isolatable from the rest of the API.
**Verified:** 2026-05-31
**Status:** human_needed
**Re-verification:** No — initial verification

---

## Goal Achievement

### Observable Truths

| #  | Truth | Status | Evidence |
|----|-------|--------|----------|
| 1  | A trip member can attach an optional photo via a multipart/form-data endpoint, separate from the JSON create payload, with Pillow validation and EXIF stripping | VERIFIED | `ReceiptUploadView` at `POST /api/expenses/{expense_id}/receipts/` with `parser_classes=[MultiPartParser]`; `sanitize_image` in services.py (lines 760-837) runs size→verify→sniff→bomb-guard→EXIF-strip in order; `test_member_uploads_receipt` and `test_exif_is_stripped` both pass |
| 2  | The attached receipt is retrievable by an authorized trip member; non-members cannot access another trip's media | VERIFIED | `ReceiptDetailView.get` resolves via `ReceiptPhoto.objects.filter(expense__trip__memberships__user=request.user).distinct()`; `test_member_views_receipt` (200, byte-identical body), `test_nonmember_404_on_receipt_detail` (404), `test_unauthenticated_401` (401) all pass |
| 3  | Storage is a pluggable FileField so the S3 switch is config-only with no domain-layer changes | VERIFIED (with documented deviation) | Django-native `STORAGES["receipts"]` alias in `base.py` (not django-storages for v1, per RESEARCH A1 pre-approval); `FileField(storage=_receipt_storage)` with a callable that re-resolves per access; v2 swaps `BACKEND` to `"storages.backends.s3.S3Storage"` — model and endpoints unchanged. The ROADMAP phrase "django-storages FileField" expressed the *goal* (config-only S3 swap) which the native alias satisfies without the dependency. |
| 4  | Receipts are never reachable via a public MEDIA_URL; the auth-gated FileResponse view is the only read path | VERIFIED | `grep -rn "static(.*MEDIA_URL" backend/config/` returns nothing; `ReceiptDetailView.get` is the sole read path; `test_serializer_returns_authgated_url` asserts `/media/` is absent from the returned URL; `SECURE_CONTENT_TYPE_NOSNIFF = True` set in `base.py` |
| 5  | Validation gate runs: size cap (10 MB) → Pillow verify → sniff Image.format against {JPEG,PNG,WEBP} → load() bomb guard → EXIF strip; stable RECEIPT_* codes returned | VERIFIED | `sanitize_image` in services.py follows the documented order exactly; `test_non_image_rejected` (RECEIPT_INVALID_IMAGE), `test_disallowed_format_rejected` (RECEIPT_UNSUPPORTED_FORMAT), `test_oversize_rejected` (RECEIPT_TOO_LARGE), `test_decompression_bomb_rejected`, `test_format_sniffed_not_from_header` all pass |
| 6  | Receipts are soft-deleted (not hard-deleted) with a required reason and an append-only audit entry; re-detach is 409; blank reason is 400 | VERIFIED | `detach_receipt` at services.py:901 wraps `select_for_update` + `disable()` delegation; `test_detach_softdeletes_and_audits` asserts status=disabled, AuditLogEntry action=disable, 409 on re-detach, 400 on blank reason |
| 7  | The feature is additive and isolatable: domain purity preserved (import-linter KEPT); existing Phase 1-3 suite green | VERIFIED | `python -c "... lint_imports() ..."` exits 0: "2 contracts KEPT, 0 broken"; full suite `442 passed, 0 failed` |
| 8  | IDOR: a foreign expense_id is 404 before any byte is read; a non-member DELETE of another trip's receipt (including disabled) is 404 | VERIFIED | `test_nonmember_404_on_foreign_upload` (nothing persisted), `test_nonmember_404_on_receipt_delete`, `test_nonmember_404_on_disabled_foreign_receipt_delete` all pass; DELETE branch uses `all_objects` with membership filter |
| 9  | The 201 response body's `url` resolves to `/api/receipts/{id}/` via `reverse("receipt-detail")`; the serializer never exposes `obj.file.url` or a storage path | VERIFIED | `ReceiptReadSerializer.get_url` at serializers.py:425 calls `reverse("receipt-detail", args=[obj.id])`; `grep -cE "obj\.file\.url" serializers.py` = 0; `test_serializer_returns_authgated_url` passes |

**Score:** 9/9 truths verified

---

### Required Artifacts

| Artifact | Expected | Status | Details |
|----------|----------|--------|---------|
| `backend/apps/expenses/models.py` | `ReceiptPhoto(SoftDeleteModel)` with callable-storage FileField + trip property | VERIFIED | Class at line 180; `file = models.FileField(storage=_receipt_storage, upload_to="%Y/%m/")`; `@property def trip(self): return self.expense.trip` at line 207; no money field |
| `backend/config/settings/base.py` | `STORAGES["receipts"]` alias + private MEDIA_ROOT/RECEIPTS_ROOT + `DATA_UPLOAD_MAX_MEMORY_SIZE` | VERIFIED | Lines 209-228: `MEDIA_ROOT`, `RECEIPTS_ROOT`, `STORAGES["receipts"]` = FileSystemStorage, `DATA_UPLOAD_MAX_MEMORY_SIZE = 11 * 1024 * 1024`; `SECURE_CONTENT_TYPE_NOSNIFF = True` added (WR-03 fix) |
| `backend/apps/expenses/migrations/0004_receiptphoto.py` | Additive CreateModel migration | VERIFIED | Single `CreateModel` operation; references `apps.expenses.models._receipt_storage` callable; `makemigrations --check --dry-run` exits 0 |
| `tests/backend/factories.py` | `make_image()` / `make_upload()` helpers + `ReceiptPhotoFactory` | VERIFIED | `make_image` at line 37, `make_upload` at line 55, `ReceiptPhotoFactory` at line 187 |
| `tests/backend/test_receipts_api.py` | 12 tests: happy-path + IDOR + mass-assign + audit + WR-01 delete IDOR | VERIFIED | 12 tests collected and green; includes 2 WR-01 additions (test_nonmember_404_on_receipt_delete, test_nonmember_404_on_disabled_foreign_receipt_delete) |
| `tests/backend/test_receipts_validation.py` | 11 tests: sniff allowlist + size cap + bomb + EXIF-strip + WR-02/03 WEBP + CR-01 orphan | VERIFIED | 11 tests collected and green; includes WR-02/03 additions (test_webp_accepted, WEBP round-trip, JPEG/PNG content-type) and CR-01 additions (orphan test + positive control) |
| `requirements.txt` | `Pillow~=12.2` pinned; no django-storages; no python-magic | VERIFIED | `Pillow~=12.2` present; no django-storages; no python-magic |
| `backend/apps/expenses/services.py` | `sanitize_image`, `attach_receipt`, `detach_receipt`, RECEIPT_* constants | VERIFIED | All three functions present; constants at lines 80/84/89; mode normalization + error guard added (WR-04); orphan cleanup on rollback added (CR-01); select_for_update in detach_receipt (WR-05) |
| `backend/apps/expenses/serializers.py` | `ReceiptUploadSerializer` (plain Serializer, FileField) + `ReceiptReadSerializer` (all read-only, auth-gated URL) | VERIFIED | Both classes present; `reverse("receipt-detail")` at line 425; no `obj.file.url`; all fields read-only confirmed by inline verify |
| `backend/apps/expenses/views.py` | `ReceiptUploadView` (MultiPartParser, scoped expense → attach_receipt) + `ReceiptDetailView` (FileResponse + detach, WR-03 headers) | VERIFIED | Both views present after TripSetupView; `parser_classes=[MultiPartParser]`; `FileResponse` with explicit `Content-Disposition` + `X-Content-Type-Options: nosniff`; `_CONTENT_TYPE_BY_EXT` map for WEBP fix (WR-02); `all_objects` on DELETE, `objects` on GET |
| `backend/apps/expenses/urls.py` | Routes named `receipt-upload` / `receipt-detail` appended | VERIFIED | Both `path()` calls present at lines 47-52; `name="receipt-detail"` is load-bearing for `reverse()` in serializer |
| `docker-compose.yml` | Named `media` volume mounted at `/app/backend/media` | VERIFIED | `volumes: [media:/app/backend/media]` on `web`; `media:` in top-level `volumes:` block; deferred UAT comment present |

---

### Key Link Verification

| From | To | Via | Status | Details |
|------|----|-----|--------|---------|
| `models.py ReceiptPhoto.file` | `STORAGES["receipts"]` | callable `_receipt_storage()` returning `storages["receipts"]` | VERIFIED | `_receipt_storage()` at models.py:36-38; migration references `apps.expenses.models._receipt_storage`; runtime verify prints `OK FileSystemStorage` |
| `models.py ReceiptPhoto.trip` | `self.expense.trip` | `@property` at models.py:207 | VERIFIED | `return self.expense.trip` confirmed; `disable()` / `_trip_of()` resolve correctly without a trip column |
| `services.py attach_receipt` | `apps.audit.services.write_audit / disable` | atomic create + audit; detach delegates to `disable()` | VERIFIED | `write_audit(...)` at services.py:881-889; `disable(locked, actor=actor, reason=reason)` at services.py:928 |
| `serializers.py ReceiptReadSerializer.get_url` | `receipt-detail` route | `reverse("receipt-detail", args=[obj.id])` | VERIFIED | Line 425 confirmed; `reverse("receipt-detail", args=[1])` resolves to `/api/receipts/1/` |
| `views.py ReceiptUploadView` | `services.attach_receipt` | thin view: resolve scoped expense → `attach_receipt(expense, actor, request.FILES["file"])` | VERIFIED | `attach_receipt(expense=expense, actor=request.user, uploaded_file=s.validated_data["file"])` at views.py:563 |
| `views.py ReceiptDetailView.get` | `FileResponse(receipt.file.open("rb"))` | membership-scoped `get_object_or_404` then stream | VERIFIED | `FileResponse(receipt.file.open("rb"), content_type=content_type)` at views.py:624 |
| `urls.py receipt-detail` | `serializers.py ReceiptReadSerializer.get_url` | `reverse("receipt-detail")` resolves this path | VERIFIED | `path("receipts/<int:pk>/", ..., name="receipt-detail")` at urls.py:52 |

---

### Data-Flow Trace (Level 4)

| Artifact | Data Variable | Source | Produces Real Data | Status |
|----------|--------------|--------|--------------------|--------|
| `ReceiptDetailView.get` | `receipt.file` | `ReceiptPhoto.objects.filter(...)` DB query + `FileField.open("rb")` | Yes — reads actual bytes from FileSystemStorage | FLOWING |
| `ReceiptUploadView.post` | `s.validated_data["file"]` | `request.FILES["file"]` from multipart | Yes — passes real uploaded bytes through `sanitize_image` | FLOWING |
| `ReceiptReadSerializer` | `url` field | `reverse("receipt-detail", args=[obj.id])` + `obj.id` from DB row | Yes — real DB-persisted receipt ID | FLOWING |

---

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| `STORAGES["receipts"]` resolves to FileSystemStorage at runtime | `python -c "... storages['receipts']; print('OK', type(s).__name__)"` | `OK FileSystemStorage` | PASS |
| `makemigrations --check --dry-run` exits 0 | `python backend/manage.py makemigrations --check --dry-run expenses` | `No changes detected` | PASS |
| `reverse("receipt-detail")` and `reverse("receipt-upload")` resolve | `python -c "... reverse('receipt-detail', args=[1]); ..."` | `/api/receipts/1/` and `/api/expenses/1/receipts/` | PASS |
| Both serializers instantiate with correct fields, all read-only | `python -c "... print('OK both serializers')"` | `OK both serializers` | PASS |
| Receipt test matrix (23 tests) green on sqlite-fast | `python -m pytest tests/backend/test_receipts_api.py tests/backend/test_receipts_validation.py` | `23 passed` | PASS |
| Full backend + domain suite green (no Phase 1-3 regression) | `python -m pytest tests/` | `442 passed, 0 failed` | PASS |
| Import-linter: both contracts KEPT | `PYTHONPATH=backend python -c "... lint_imports() ..."` | `2 kept, 0 broken` | PASS |

---

### Probe Execution

Step 7c: SKIPPED — no `scripts/*/tests/probe-*.sh` files found in the repository; the phase plans declare no probes.

---

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
|-------------|------------|-------------|--------|----------|
| RCPT-01 | 04-01, 04-02, 04-03 | User can attach an optional receipt photo to an expense | SATISFIED | `ReceiptUploadView` + `attach_receipt` + migration; `test_member_uploads_receipt`, `test_multiple_receipts_per_expense`, full validation matrix — all green |
| RCPT-02 | 04-01, 04-03 | User can view the receipt photo attached to an expense | SATISFIED | `ReceiptDetailView.get` (FileResponse stream) + auth-gated URL from `ReceiptReadSerializer`; `test_member_views_receipt`, `test_serializer_returns_authgated_url` — all green |

Both Phase 4 requirements are satisfied. No orphaned Phase 4 requirements.

---

### Anti-Patterns Found

| File | Line | Pattern | Severity | Impact |
|------|------|---------|----------|--------|
| — | — | No TBD/FIXME/XXX markers found in Phase 4 files | — | None |
| — | — | No `return null`/stub implementations | — | None |
| — | — | No `pytest.mark.postgres` or `pytest.mark.skip` on receipt tests | — | None (all run unmarked on sqlite-fast, satisfying CLAUDE.md rule) |

**Observation (not a gap):** The autouse `InMemoryStorage` override in the test files does not rebind the already-instantiated `FileField.storage` (Django resolves the callable once at import time and caches the instance). As a result, CR-01 storage-content tests (`test_attach_receipt_failed_db_write_leaves_no_orphan_file`, `test_attach_receipt_success_persists_file_on_storage`) operate on the real `FileSystemStorage` at `backend/media/` rather than the in-memory backend. The test logic compensates by using a before/after delta on `_files_under(storage)` rather than asserting an absolute empty set. This is a test-hygiene observation, not a goal gap — `backend/media/` is gitignored, the delta approach is robust, and both tests pass.

---

### Human Verification Required

#### 1. Docker media volume persistence across container restart

**Test:** With the Docker stack running (`docker compose up -d`), upload a receipt via `POST /api/expenses/{id}/receipts/` and confirm a `200` on `GET /api/receipts/{id}/`. Then run `docker compose down && docker compose up -d` and issue the same `GET` again.
**Expected:** The file still serves (200, byte-identical body) after the restart — proving the named `media` volume at `/app/backend/media` persists across `docker compose down/up`.
**Why human:** Docker daemon is absent on the dev Windows host. `docker compose config` validates the compose file structure. The actual mount (`media:/app/backend/media`) and its in-container path were derived from `BASE_DIR` + `Dockerfile WORKDIR /app/backend` and are correct in the file — but build/up/down cannot be exercised locally.

#### 2. Postgres confirmation: CR-01 orphan cleanup under transaction rollback

**Test:** Run `test_attach_receipt_failed_db_write_leaves_no_orphan_file` against the Postgres backend (`DJANGO_TEST_DB=postgres`).
**Expected:** Pass — same as on sqlite-fast. The orphan-cleanup guard (`receipt.file.storage.delete(stored_name)` in the `except Exception` block) is a Django-level file operation not dependent on the DB engine.
**Why human:** Postgres daemon not running locally. The test passes on sqlite-fast and the code is engine-agnostic, but the Postgres confirmation closes the loop on the v1 production target.

#### 3. Postgres confirmation: WR-05 select_for_update prevents duplicate audit on concurrent DELETE

**Test:** Issue two concurrent `DELETE /api/receipts/{id}/` requests to a Postgres-backed server and assert exactly one `AuditLogEntry` with `action="disable"` for the receipt.
**Expected:** Exactly one disable audit entry — the row lock serializes the two requests; the second reads `status == DISABLED` and returns 409 without calling `disable()` again.
**Why human:** `select_for_update` is a documented no-op on sqlite-fast (Django SQLite backend ignores it). The logic is implemented and the unit test for the sequential case passes. Concurrency confirmation requires Postgres.

---

### Gaps Summary

No gaps. All 9 must-have truths are VERIFIED. All required artifacts exist, are substantive, and are wired. All key links are confirmed. The test matrix is green (23/23 receipt tests, 442/442 full suite). Both import-linter contracts are KEPT. The three human verification items are all operational-environment questions (Docker volume persistence, Postgres transaction semantics) — none represent unimplemented code.

The only ROADMAP wording nuance is Success Criteria #3 ("django-storages FileField"). The implementation uses the Django-native `STORAGES["receipts"]` alias with a callable — achieving the same config-only S3 switch goal with zero new dependency. This deviation was pre-approved in RESEARCH A1 and is fully documented in SUMMARY.md key-decisions. It is not a gap.

---

_Verified: 2026-05-31_
_Verifier: Claude (gsd-verifier)_
