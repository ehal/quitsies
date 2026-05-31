# Phase 4: Receipt Photo Upload - Research

**Researched:** 2026-05-31
**Domain:** Django file uploads, image validation/sanitization (Pillow), auth-gated media serving, pluggable storage backends
**Confidence:** HIGH (every recommendation is grounded in the actual installed deps + code signatures, verified empirically in the project's own Python 3.11.9 env)

## Summary

Phase 4 adds an optional, multi-page (`0..N`) receipt photo to any expense via a **separate multipart endpoint** kept out of the JSON expense-create payload. The dominant concerns are security (upload-abuse: content-type spoofing, decompression bombs, malicious images), privacy (EXIF/GPS stripping), and a storage seam that lets v1 use the local filesystem while keeping the S3 switch config-only. All of these are implementable today against the installed stack with **zero new runtime dependencies beyond Pillow** (already installed at 12.2.0; just needs pinning).

The single most important finding: the CONTEXT decision says "`django-storages` FileField", but **`django-storages` is NOT installed and is NOT needed for v1**. Django 5.2's own `STORAGES` setting + `storages` registry already give a fully pluggable, settings-only storage seam (`FileSystemStorage` now, S3 later by changing one settings dict and adding the dep then). Installing `django-storages` now would be premature weight for a feature that has no S3 bucket yet. **Recommendation: plain `FileField` bound to a named storage alias via a `storages["receipts"]` callable; defer `django-storages` to the S3 epoch exactly as `Celery`/`Redis` are deferred.** This honors the CONTEXT *intent* (the seam is settings-only, the model never hardcodes a path) while not over-installing — flagged in the Assumptions Log for the planner.

The second critical finding: **`MEDIA_ROOT`/`MEDIA_URL` are not configured** (`MEDIA_ROOT == ''`, `MEDIA_URL == '/'` — Django defaults). Because serving is auth-gated via a DRF endpoint (`FileResponse`), receipts must NEVER be reachable through a public `MEDIA_URL`. The phase must set a private `MEDIA_ROOT` (a directory NOT mapped to any static/whitenoise URL) and must NOT add a `static(MEDIA_URL, ...)` route — the auth-gated view is the only read path.

**Primary recommendation:** `ReceiptPhoto(expense FK, file=FileField(storage=lambda: storages["receipts"]), uploaded_by, created_at)` as a `SoftDeleteModel`; a `MultiPartParser` upload action at `POST /api/expenses/{expense_id}/receipts/` and an auth-gated `GET /api/receipts/{id}/` (`FileResponse` for FS, signed-URL branch reserved for S3); validate with `Pillow verify()` → reopen → sniff `Image.format` against a `{JPEG,PNG,WEBP}` allowlist → enforce `MAX_IMAGE_PIXELS` → re-encode WITHOUT `exif=` to strip metadata. Pin `Pillow~=12.2` in `requirements.txt`. Test everything unmarked on sqlite-fast using `InMemoryStorage` + `SimpleUploadedFile` + a Pillow-generated tiny image.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Receipt upload (multipart) | API / Backend (DRF view + service) | — | All validation, EXIF-strip, persistence, audit are server-side; the React upload UI (Phase 5) is a thin client of this endpoint. |
| Image validation + sanitization | API / Backend (service) | — | Pillow decode/verify/strip is pure I/O server logic; `domain/` stays untouched (no calculation). |
| Receipt storage | Database/Storage (FileField + storage backend) | CDN/S3 (future) | The bytes live behind a `storages` alias; v1 = local FS volume, v2 = S3 by settings only. |
| Auth-gated serving | API / Backend (FileResponse endpoint) | CDN/S3 signed URL (future) | Trip-membership check MUST run per read; a public `MEDIA_URL` would bypass it. |
| Trip-membership scoping | API / Backend (reuse `IsTripMember` + scoped queryset) | — | Identical IDOR spine to Phases 2-3; receipt scope derives via `receipt.expense.trip`. |
| Soft-delete + audit | API / Backend (reuse `disable()` / `write_audit()`) | — | Receipts are accountable rows (no-hard-delete philosophy); detach = `disable()` + audit entry. |

## Standard Stack

### Core

| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| Pillow | 12.2.0 | Image decode, format sniffing, decompression-bomb guard, EXIF stripping (re-encode) | `[VERIFIED: PyPI]` Installed locally AND latest on PyPI (`pip index versions Pillow` → INSTALLED 12.2.0 / LATEST 12.2.0, 2026-05-31). The canonical Python imaging library; CLAUDE.md already lists it "for receipt image handling". DRF `serializers.ImageField` validation is implemented via Pillow. |
| Django `FileField` + `STORAGES` | Django 5.2.6 (installed) | Pluggable storage seam (FS now, S3 later by settings) | `[VERIFIED: codebase]` `base.py` already defines a `STORAGES` dict; Django 5.2's `storages` registry (`django.core.files.storage.storages`) resolves a named alias — the settings-only switch the CONTEXT wants, with NO new dependency. |
| DRF `MultiPartParser` | DRF 3.16 (installed) | Accept `multipart/form-data` on the upload endpoint | `[VERIFIED: codebase]` `from rest_framework.parsers import MultiPartParser` → `media_type == "multipart/form-data"`. The JSON expense path is untouched; uploads are a separate parser-scoped endpoint. |
| Django `FileResponse` | Django 5.2.6 (installed) | Stream the stored file from the auth-gated read endpoint | `[VERIFIED: codebase]` `from django.http import FileResponse` resolves; streams a file handle (efficient, chunked). The S3 future branch returns a signed URL instead of streaming. |

### Supporting

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| Django `InMemoryStorage` | Django 5.2.6 (installed) | Test-only storage backend (no disk I/O) | `[VERIFIED: codebase]` `from django.core.files.storage import InMemoryStorage` → `django.core.files.storage.memory.InMemoryStorage`. Override `STORAGES["receipts"]` to this in tests (via `@override_settings` or a pytest fixture) so upload/serve tests run entirely in memory on sqlite-fast — no Docker, no real FS, no real S3. |
| Django `SimpleUploadedFile` | Django 5.2.6 (installed) | Construct an in-memory uploaded file in tests | `[VERIFIED: codebase]` `from django.core.files.uploadedfile import SimpleUploadedFile`. Wrap Pillow-generated bytes to POST a fake JPEG/PNG/WEBP (and malformed bytes for the rejection matrix). |

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Plain `FileField` + `storages["receipts"]` alias | `django-storages` `S3Boto3Storage` | `[VERIFIED: PyPI]` django-storages 1.14.6 is latest but **NOT installed**. It is the right tool *when an S3 bucket exists* (the v2/CUR-style epoch). Installing it now adds `boto3` + transitive weight for a backend with no bucket. The `STORAGES` alias seam means adopting it later is: add the dep + change `STORAGES["receipts"]["BACKEND"]` — zero model/endpoint change. **Defer it.** (Mirrors how CLAUDE.md lists `django-storages + S3/MinIO` under "Future-Ready (NOT v1)".) |
| Pillow `Image.format` sniff | `python-magic` (libmagic) byte sniff | `[VERIFIED: PyPI]` python-magic 0.4.27 is latest but **NOT installed**, and on Windows it needs a separate `libmagic` DLL (no wheel ships the binary) — it would break the local PowerShell/3.11.9 dev loop. Pillow already *decodes* the bytes to validate the image, and `Image.format` is the format it actually parsed from the content (not the filename) — that IS content sniffing, and it's strictly stronger than a magic-number peek because the whole image must decode. **Use Pillow; do not add python-magic.** |
| `serializers.ImageField` (validates via Pillow) | Manual Pillow `verify()` in the service | `ImageField` runs `Image.open().verify()` and rejects non-images with a 400, which is a good *first* gate. But it does NOT enforce a format allowlist, a decompression-bomb cap, or EXIF stripping. Recommendation: use a `FileField` (or `ImageField`) for the multipart shape, then do the authoritative validate+sniff+strip in the service (single source of truth, fully testable). |
| `FileField` | `ImageField` | `ImageField` adds width/height columns and an implicit Pillow validation. We don't need dimensions in v1 (no thumbnails), and we do our own stronger validation. A plain `FileField` keeps the model lean; either is defensible. **Recommend `FileField`** to avoid the implicit second validation path and keep the validation single-sourced in the service. |

**Installation:**
```bash
# Add to requirements.txt (runtime). Pillow is already importable locally at 12.2.0.
Pillow~=12.2
# Do NOT add django-storages or python-magic for v1 (see Alternatives Considered).
```

**Version verification (run 2026-05-31, project env):**
- `python -c "import PIL; print(PIL.__version__)"` → `12.2.0` `[VERIFIED: local import]`
- `python -m pip index versions Pillow` → INSTALLED 12.2.0 / LATEST 12.2.0 `[VERIFIED: PyPI]`
- `python -c "from PIL import features; print(features.check('webp'))"` → `True` (WEBP encode/decode available in the installed build) `[VERIFIED: local import]`
- `import storages` → `ModuleNotFoundError` (django-storages absent) `[VERIFIED: local import]`
- `import magic` → `ModuleNotFoundError` (python-magic absent) `[VERIFIED: local import]`

## Package Legitimacy Audit

| Package | Registry | Age | Downloads | Source Repo | slopcheck | Disposition |
|---------|----------|-----|-----------|-------------|-----------|-------------|
| Pillow | PyPI | 15+ yrs (fork of PIL) | ~30M+/wk | github.com/python-pillow/Pillow | n/a (gate not runnable in this build) | Approved — already installed, latest, canonical |

**Packages removed due to slopcheck [SLOP] verdict:** none
**Packages flagged as suspicious [SUS]:** none

`slopcheck` was installed (`pip install slopcheck` succeeded) but its `install` subcommand was not runnable in this environment build. Pillow is verified by direct PyPI inspection: it is the de-facto Python imaging library (CLAUDE.md already names it), already importable at the latest version (12.2.0), and ships as a binary wheel with C extensions (no `postinstall`/network side effects; the npm-style postinstall threat does not apply to a PyPI wheel). It is the ONLY new package this phase adds. Confidence in legitimacy: HIGH.

## Architecture Patterns

### System Architecture Diagram

```
                         UPLOAD (write)
  React/client (Phase 5)
        │  POST /api/expenses/{expense_id}/receipts/   multipart/form-data: file=<bytes>
        ▼
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ ReceiptUploadView  (DRF, parser_classes=[MultiPartParser])               │
  │   IsAuthenticated + membership check: resolve expense via                │
  │   Expense.objects.filter(trip__memberships__user=request.user)          │
  │   .get(pk=expense_id)  → non-member/unknown ⇒ 404 (no existence leak)    │
  └───────────────┬─────────────────────────────────────────────────────────┘
                  │ request.FILES["file"]  (UploadedFile)
                  ▼
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ services.attach_receipt(expense, actor, uploaded_file)                  │
  │   1. size cap  (uploaded_file.size > 10MB ⇒ 400)                         │
  │   2. Pillow verify(): Image.open(f).verify()  ⇒ decodable image?         │
  │   3. reopen + sniff: Image.open(f); fmt = im.format ∈ {JPEG,PNG,WEBP}?   │
  │   4. decompression-bomb guard: im.size vs MAX_IMAGE_PIXELS               │
  │   5. EXIF strip: re-encode decoded pixels WITHOUT exif= → clean bytes    │
  │   6. transaction.atomic():                                              │
  │        ReceiptPhoto.objects.create(expense=, uploaded_by=, file=clean)  │
  │        write_audit(action="create", target=receipt, ...)                │
  └───────────────┬─────────────────────────────────────────────────────────┘
                  ▼
        storages["receipts"]  →  FileSystemStorage(location=RECEIPTS_ROOT)   [v1]
                                 (S3Boto3Storage by settings only            [v2])

                         SERVE (read)
  React/client
        │  GET /api/receipts/{id}/      (the URL the serializer returned — NOT MEDIA_URL)
        ▼
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ ReceiptDetailView  (DRF APIView)                                         │
  │   IsAuthenticated + membership: ReceiptPhoto.objects.filter(            │
  │     expense__trip__memberships__user=request.user).get(pk=id)           │
  │   non-member/unknown ⇒ 404                                              │
  │   FS  branch:  return FileResponse(receipt.file.open("rb"),            │
  │                  content_type=…)   ← streams from private RECEIPTS_ROOT  │
  │   S3  branch:  return Response(302/json {url: signed_url})  [future]    │
  └─────────────────────────────────────────────────────────────────────────┘
```

### Recommended Project Structure

No new app — receipts belong in the existing `apps.expenses` (the FK target lives there; the IDOR spine + audit wiring are reused verbatim). Additive files only:

```
backend/apps/expenses/
├── models.py            # + class ReceiptPhoto(SoftDeleteModel)
├── services.py          # + attach_receipt(), detach_receipt(); + the validate/strip helpers
├── serializers.py       # + ReceiptUploadSerializer (file field), ReceiptReadSerializer (url)
├── views.py             # + ReceiptUploadView / ReceiptDetailView (or @action on ExpenseViewSet)
├── urls.py              # + path('expenses/<int:expense_id>/receipts/', …),
│                        #   path('receipts/<int:pk>/', …)
└── migrations/0004_receiptphoto.py
backend/config/settings/base.py   # + MEDIA_ROOT/RECEIPTS_ROOT (private), STORAGES["receipts"]
tests/backend/
├── factories.py         # + ReceiptPhotoFactory (+ a make_image() helper)
├── test_receipts_api.py # upload/serve happy-path + IDOR + soft-delete/audit
└── test_receipts_validation.py  # the rejection matrix (sniff/size/bomb) + EXIF-stripped assertion
```

### Pattern 1: Storage alias seam (settings-only S3 switch, NO new dependency)

**What:** Bind the `FileField` to a named storage alias resolved at runtime from the `storages` registry. v1 maps the alias to a private `FileSystemStorage`; v2 maps it to S3 by editing settings only.
**When to use:** Whenever the CONTEXT asks for a "pluggable storage backend, S3 config-only" — this is the Django-native way and needs no `django-storages` until S3 lands.

```python
# Source: https://docs.djangoproject.com/en/5.2/ref/settings/#storages  [CITED]
# backend/config/settings/base.py
MEDIA_ROOT = BASE_DIR / "media"            # private root; NOT served via a public URL
RECEIPTS_ROOT = MEDIA_ROOT / "receipts"

STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
    # v1: local FS under a private root. v2: swap BACKEND to
    # "storages.backends.s3.S3Storage" (django-storages) — model/endpoints unchanged.
    "receipts": {
        "BACKEND": "django.core.files.storage.FileSystemStorage",
        "OPTIONS": {"location": str(RECEIPTS_ROOT)},
    },
}

# backend/apps/expenses/models.py
from django.core.files.storage import storages

def _receipt_storage():
    # A callable so the alias is resolved lazily (and re-resolved under @override_settings
    # in tests — a module-level storages["receipts"] would freeze the test backend out).
    return storages["receipts"]

class ReceiptPhoto(SoftDeleteModel):
    file = models.FileField(storage=_receipt_storage, upload_to="%Y/%m/")
```

**Verified:** `storages["default"]` resolves to `FileSystemStorage` and `InMemoryStorage` imports cleanly in the project env (both checked 2026-05-31). The callable-storage form is the documented Django 5.2 pattern.

### Pattern 2: validate → sniff → bomb-guard → EXIF-strip (the security core)

**What:** A single service function that is the authoritative gate. Pillow's `verify()` consumes the stream and must be followed by a re-open; `Image.format` is the format Pillow actually parsed (content sniff, not extension); re-encoding without `exif=` drops all metadata.
**When to use:** Every upload, before any persist.

```python
# Source: https://pillow.readthedocs.io/en/stable/reference/Image.html  [CITED]
# verified empirically against Pillow 12.2.0 in the project env, 2026-05-31
import io
from PIL import Image, UnidentifiedImageError

ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}
MAX_UPLOAD_BYTES = 10 * 1024 * 1024            # 10 MB cap (CONTEXT)
# Pillow's own bomb guard is Image.MAX_IMAGE_PIXELS (default 89,478,485 ≈ 0.5 GP).
# Setting it lower per-upload is belt-and-braces; the default already protects.

def sanitize_image(uploaded_file) -> bytes:
    # 1. size cap (cheap, first) — uploaded_file.size is the Content-Length-derived size
    if uploaded_file.size > MAX_UPLOAD_BYTES:
        raise DomainValidationError(RECEIPT_TOO_LARGE, "file exceeds 10 MB")

    raw = uploaded_file.read()

    # 2. verify() proves the bytes are a real, decodable image; it leaves the image
    #    UNUSABLE afterwards (must re-open). Non-images raise UnidentifiedImageError.
    try:
        Image.open(io.BytesIO(raw)).verify()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise DomainValidationError(RECEIPT_INVALID_IMAGE, "not a decodable image") from exc

    # 3. re-open (verify() consumed it) + sniff the ACTUAL decoded format (not the filename
    #    or the client Content-Type) against the allowlist.
    im = Image.open(io.BytesIO(raw))
    if im.format not in ALLOWED_FORMATS:
        raise DomainValidationError(RECEIPT_UNSUPPORTED_FORMAT, f"format {im.format} not allowed")

    # 4. force a full decode (catches truncated/bomb payloads that verify() alone misses);
    #    DecompressionBombError fires here if pixels exceed 2 * MAX_IMAGE_PIXELS.
    try:
        im.load()
    except (OSError, Image.DecompressionBombError) as exc:
        raise DomainValidationError(RECEIPT_INVALID_IMAGE, "image failed to decode") from exc

    # 5. EXIF/GPS strip: re-encode the decoded pixels WITHOUT passing exif=.
    #    Pillow does NOT carry EXIF across a re-save unless you pass it explicitly.
    out = io.BytesIO()
    save_format = im.format                       # keep the original (allowlisted) format
    im.save(out, format=save_format)              # no exif= ⇒ all metadata dropped
    return out.getvalue()
```

**Empirically verified in the project env (2026-05-31):**
- `Image.open(b"...text...").verify()` → `UnidentifiedImageError` ✓
- A truncated PNG → `OSError` on `verify()` ✓
- A JPEG written WITH EXIF (`Model`, `DateTimeOriginal`) had 2 EXIF entries before; after re-save without `exif=`, `getexif()` returned **0 entries** ✓ (the testable assertion)
- WEBP round-trips through `im.save(out, format="WEBP")` ✓
- `Image.DecompressionBombError` and `Image.MAX_IMAGE_PIXELS` (89,478,485) exist ✓

> Pitfall caught: the older "strip via `Image.new(...).putdata(list(im.getdata()))`" idiom uses `getdata()`, which is **deprecated in Pillow 12 and removed in Pillow 14 (2027-10-15)** — confirmed via `DeprecationWarning` in this env. Use the "re-save without `exif=`" form above (no deprecated call). A `clean.paste(im)` into a fresh `Image.new(im.mode, im.size)` also works and is deprecation-free if you want a defense-in-depth fresh canvas.

### Pattern 3: auth-gated serve — `FileResponse`, never a public `MEDIA_URL`

**What:** A DRF read endpoint resolves the receipt through the membership-scoped queryset, then streams the file. The serializer returns *this endpoint's URL*, never a storage path.
**When to use:** All receipt reads (RCPT-02).

```python
# Source: https://docs.djangoproject.com/en/5.2/ref/request-response/#fileresponse  [CITED]
class ReceiptDetailView(APIView):
    permission_classes = [IsAuthenticated]        # membership enforced in get() via scoped qs

    def get(self, request, pk):
        receipt = get_object_or_404(
            ReceiptPhoto.objects.filter(
                expense__trip__memberships__user=request.user
            ).distinct(),
            pk=pk,
        )  # non-member / unknown ⇒ 404 (existence never leaked)
        # FS backend: stream. (S3 future: return a short-lived signed URL instead.)
        return FileResponse(receipt.file.open("rb"))
```

**Why a public `MEDIA_URL` is forbidden here:** anyone with the URL would bypass the membership check. `MEDIA_ROOT` must point at a directory that is NOT mapped to any URL (no `static(MEDIA_URL, document_root=MEDIA_ROOT)` route, and whitenoise serves `STATIC_ROOT` only — not `MEDIA_ROOT`). The serializer exposes `/api/receipts/{id}/`, computed e.g. via `reverse("receipt-detail", args=[obj.id])` (a `SerializerMethodField`), never `obj.file.url`.

### Pattern 4: nested upload route + flat serve route (matches the Phase-3 precedent)

**What:** Upload is conceptually owned by an expense → nest it under `expenses/<id>/receipts/`. Serve is a flat singleton by receipt id → `receipts/<id>/`. Both appended to the existing `apps.expenses.urls` `path()` list exactly like the Plan-04 balances/reports singletons.
**Why this shape:** The Phase-3 URLconf already mixes a `DefaultRouter` (`/api/expenses/`, `/api/settlements/`) with explicit nested `path()` singletons (`trips/<int:trip_id>/balances/`). Adding two more `path()`s is the established pattern (urls.py docstring: "Nested singleton reads ... appended below as plain `path()` views with a `trip_id` kwarg"). An `<int:...>` converter never collides with the existing literal routes.

```python
# backend/apps/expenses/urls.py — append to the existing urlpatterns list
urlpatterns = router.urls + [
    path("trips/setup/", TripSetupView.as_view(), name="trip-setup"),
    path("trips/<int:trip_id>/balances/", BalancesView.as_view(), name="trip-balances"),
    path("trips/<int:trip_id>/reports/", ReportsView.as_view(), name="trip-reports"),
    # Phase 4 — receipts:
    path("expenses/<int:expense_id>/receipts/", ReceiptUploadView.as_view(), name="receipt-upload"),
    path("receipts/<int:pk>/", ReceiptDetailView.as_view(), name="receipt-detail"),
]
```

> **Mount-order note (verified):** `config/urls.py` mounts `apps.expenses.urls` BEFORE `apps.trips.urls` (Phase-3 CR fix). The new `expenses/<int:expense_id>/receipts/` and `receipts/<int:pk>/` paths are single-namespace and do not collide with the trips router (`/api/trips/`, `/api/persons/`). No mount-order change needed. Decision: keep both receipt views as **`APIView`/`@action`-style explicit `path()`s** (not a router `register`) — the serve endpoint is a singleton stream and the upload endpoint is a single POST, mirroring `BalancesView`/`TripSetupView`, not a CRUD collection.

### Anti-Patterns to Avoid

- **Serving receipts from a public `MEDIA_URL`** (e.g. `static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)` in DEBUG, or whitenoise on the media dir): bypasses the membership gate. The auth-gated `FileResponse` view is the ONLY read path. Do not add a media-serving URL even in dev.
- **Trusting the filename extension or the client `Content-Type` header**: both are attacker-controlled. Sniff via Pillow's decoded `Image.format`.
- **Putting the file field in the JSON `ExpenseWriteSerializer`**: CONTEXT explicitly keeps the upload OUT of the composite create payload. The expense-create path stays JSON-only; receipts are a separate multipart endpoint.
- **Storing the un-stripped original "just in case"**: CONTEXT says v1 stores ONLY the EXIF-stripped image. No original retention.
- **Hard-deleting a detached receipt**: violates the no-hard-delete philosophy. `detach_receipt` = `disable()` + audit, leaving the row (and its file) for accountability.
- **`@override_settings(STORAGES=...)` with a module-level `storages["receipts"]` captured at import time**: the alias would be frozen to the FS backend and tests couldn't inject `InMemoryStorage`. Resolve the storage via a callable (Pattern 1) so the override takes effect.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Verifying bytes are a real image | A custom magic-number table | `Pillow Image.open().verify()` + `im.load()` | Pillow decodes the whole image; a magic-byte peek can be spoofed by a valid header on hostile content. |
| Content-type sniffing | `python-magic` / libmagic | Pillow's decoded `Image.format` | Avoids the libmagic-DLL-on-Windows breakage; the format Pillow *parsed* is the strongest possible sniff. |
| EXIF/GPS removal | Manual byte-surgery on JPEG APP1 segments | Pillow re-encode without `exif=` | Handles JPEG/PNG/WEBP uniformly; byte-surgery is fragile and format-specific. |
| Decompression-bomb defense | Manual pixel-count math before decode | `Image.MAX_IMAGE_PIXELS` (+ `verify()`/`load()`) | Pillow raises `DecompressionBombError` automatically; the default cap (~89 MP) already protects. |
| Pluggable storage | A custom `if USE_S3:` switch in the model | Django `STORAGES` + `storages[alias]` | Native, settings-only, swappable to S3 (django-storages) with zero model change. |
| Streaming a file response | Reading the whole file into a `HttpResponse` body | `FileResponse(file_obj)` | Chunked/efficient; sets sensible headers; handles large files without buffering. |
| Atomic upload + audit | Two separate writes | `transaction.atomic()` + `write_audit()` | The Phase-2/3 primitive: the row and its audit entry commit together or not at all. |
| Soft-delete | A custom `is_deleted` flag | `SoftDeleteModel` + `disable()` | Already supplies `status` + dual managers + the audited `disable()` path. |

**Key insight:** Image upload security is a minefield of subtle bypasses (polyglot files, decompression bombs, EXIF leakage). Pillow, which is *already installed*, solves all of decode-validation, content-sniffing, bomb-defense, and metadata-stripping in a handful of lines. The only net-new code is the *orchestration* (the order: size → verify → sniff → load → strip → persist+audit), which is exactly what the service layer is for.

## Runtime State Inventory

> This is an additive greenfield feature (a new model + endpoints), not a rename/refactor/migration. No existing stored data, live-service config, OS-registered state, secrets, or build artifacts reference a receipt concept yet.

| Category | Items Found | Action Required |
|----------|-------------|------------------|
| Stored data | None — `ReceiptPhoto` is a new table; no rows exist. The migration `0004_receiptphoto` is purely additive (verified: latest migration is `0003_idempotencykey_payload_hash`). | New migration only. |
| Live service config | None — no S3 bucket, no external media service exists in v1 (django-storages not installed). | None. |
| OS-registered state | None — no scheduled tasks/services reference receipts. | None. |
| Secrets/env vars | **New (additive):** v2 S3 would add `AWS_*` env vars, but v1 FS storage needs no secrets. `MEDIA_ROOT`/`RECEIPTS_ROOT` are paths, not secrets. | None for v1; document the future S3 env keys in the S3-epoch note. |
| Build artifacts | None. The Docker image (`python:3.13-slim`) will need Pillow's wheel — pinning `Pillow~=12.2` in `requirements.txt` covers it (manylinux wheel installs cleanly; no system libjpeg/zlib build step needed for the wheel). | Add Pillow to `requirements.txt`. |

**Verified:** `MEDIA_ROOT == ''` and `MEDIA_URL == '/'` in the running config (Django defaults — NOT configured). The docker-compose has only a `pgdata` volume — **no media volume**. So two infra gaps the plan must close: (1) set `MEDIA_ROOT`/`RECEIPTS_ROOT` in settings; (2) add a named `media` volume to the `web` service in `docker-compose.yml` so receipts survive container restarts (the real-persistence smoke is deferred Docker UAT — see Validation Architecture).

## Common Pitfalls

### Pitfall 1: `verify()` leaves the image unusable

**What goes wrong:** Calling `im.verify()` then trying to `im.save()` / `im.load()` on the same object raises or produces garbage.
**Why it happens:** Pillow's `verify()` consumes/invalidates the file pointer by design (it's a cheap integrity check, not a full decode).
**How to avoid:** Always **re-open** from the original bytes after `verify()` (Pattern 2 reopens from a fresh `io.BytesIO(raw)`). Keep `raw` around.
**Warning signs:** `AttributeError`/`OSError` on a second Pillow op against a verified image; a "works once" test that fails when reused.

### Pitfall 2: `DATA_UPLOAD_MAX_MEMORY_SIZE` rejects a 10 MB upload before the view runs

**What goes wrong:** A 10 MB file 400s with a Django `RequestDataTooBig`/`SuspiciousOperation` before your service-level size check ever runs, OR the multipart body is silently capped.
**Why it happens:** **Verified** in the project env: `DATA_UPLOAD_MAX_MEMORY_SIZE == 2621440` (2.5 MB) and `FILE_UPLOAD_MAX_MEMORY_SIZE == 2621440` (2.5 MB) — Django defaults. `DATA_UPLOAD_MAX_MEMORY_SIZE` bounds the *whole request body* (it does NOT exempt file uploads in the way some assume; it counts non-file POST data, but a large multipart still interacts with handler thresholds).
**How to avoid:** Set `DATA_UPLOAD_MAX_MEMORY_SIZE` high enough that the **service-level 10 MB cap** is the binding limit and produces the clean `RECEIPT_TOO_LARGE` 400 (not an opaque Django error). `FILE_UPLOAD_MAX_MEMORY_SIZE` only controls the spool-to-disk threshold (files above it stream to a temp file via `TemporaryFileUploadHandler` — verified both handlers are active), so leaving it at 2.5 MB is fine and actually *good* (large receipts spill to a temp file instead of RAM); the value to raise is `DATA_UPLOAD_MAX_MEMORY_SIZE` to ~11 MB so a legitimately-sized receipt reaches the view and the explicit cap owns the rejection.
**Warning signs:** A 10 MB upload returns a non-`{code,detail}` 400 or a 500; the size-cap test never sees `RECEIPT_TOO_LARGE`.

### Pitfall 3: storage alias frozen at import time defeats test injection

**What goes wrong:** `@override_settings(STORAGES={...InMemoryStorage...})` has no effect; tests still hit the FS.
**Why it happens:** A model-level `file = FileField(storage=storages["receipts"])` resolves the alias **once at class-definition (import) time**.
**How to avoid:** Pass a **callable** (`storage=_receipt_storage` where the function returns `storages["receipts"]`) so it re-resolves per access and honors the override (Pattern 1). Confirmed `InMemoryStorage` is importable in the env.
**Warning signs:** Test files appear on disk under `media/`; cleanup flakiness; `override_settings` ignored.

### Pitfall 4: EXIF survives a naive re-save

**What goes wrong:** The "stripped" image still contains GPS/Model EXIF.
**Why it happens:** Some Pillow save paths *do* carry `info`/`exif` forward if you pass `exif=im.info.get("exif")` or use `im.save(out, exif=...)`. Also `Image.open(...).save(same_path)` can preserve metadata for some plugins.
**How to avoid:** Re-encode the **decoded** image and pass **no** `exif=` argument (Pattern 2). **Verified**: a JPEG with 2 EXIF tags → 0 tags after `im.save(out, format=...)` with no `exif=`. Assert `Image.open(stored_bytes).getexif()` is empty in a test.
**Warning signs:** `getexif()` non-empty on a stored receipt; privacy regression.

### Pitfall 5: leaking existence to non-members (403 instead of 404)

**What goes wrong:** A non-member probing `GET /api/receipts/{id}/` for another trip's receipt gets a 403 (confirming the receipt exists) instead of 404.
**Why it happens:** Using `IsTripMember.has_object_permission` returning `False` → 403, or a non-scoped `get_object_or_404` on `ReceiptPhoto.objects` (all rows).
**How to avoid:** Resolve through the **membership-scoped queryset** (`ReceiptPhoto.objects.filter(expense__trip__memberships__user=request.user)`) so a foreign id is simply not found → 404 — exactly the Phase-3 `BalancesView`/expense-IDOR contract ("never confirm a foreign trip's existence to a non-member", T-03-17). For the nested upload route, resolve the expense the same way (foreign `expense_id` → 404 before any file is read).
**Warning signs:** A 403 anywhere on the receipt routes; an IDOR test expecting 404 getting 403/200.

### Pitfall 6: the upload endpoint accepts arbitrary `expense` cross-trip

**What goes wrong:** A member of T1 uploads to T2's expense by id.
**Why it happens:** Resolving `Expense.objects.get(pk=expense_id)` without the membership filter.
**How to avoid:** `Expense.objects.filter(trip__memberships__user=request.user).get(pk=expense_id)` (or `get_object_or_404` on that scoped qs) → foreign/unknown expense ⇒ 404, no file processed, nothing persisted. Mirrors `_scoped_trip()` and the CR-01 cross-trip guards.
**Warning signs:** A cross-trip upload succeeds or 400s instead of 404ing.

## Code Examples

### Generate a tiny valid image in a test (no fixtures-on-disk)

```python
# Source: Pillow docs + project env (verified 2026-05-31)
import io
from PIL import Image
from django.core.files.uploadedfile import SimpleUploadedFile

def make_image(fmt="PNG", size=(8, 8), color=(0, 128, 255), with_exif=False):
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    if with_exif and fmt == "JPEG":
        exif = Image.Exif(); exif[0x0110] = "TestCamera"; exif[0x9003] = "2020:01:01 12:00:00"
        img.save(buf, format=fmt, exif=exif)
    else:
        img.save(buf, format=fmt)
    return buf.getvalue()

def make_upload(fmt="PNG", name="receipt.png", content_type="image/png", **kw):
    return SimpleUploadedFile(name, make_image(fmt=fmt, **kw), content_type=content_type)
```

### Assert EXIF was stripped from the stored receipt (the testable privacy proof)

```python
# Upload a JPEG that carries EXIF, then read the stored bytes back and assert no EXIF.
def test_exif_is_stripped(authenticated_client, ...):
    # ... POST make_upload(fmt="JPEG", name="r.jpg", content_type="image/jpeg", with_exif=True)
    receipt = ReceiptPhoto.objects.get(pk=resp.json()["id"])
    stored = receipt.file.open("rb").read()
    from PIL import Image; import io
    assert len(dict(Image.open(io.BytesIO(stored)).getexif())) == 0   # verified idiom
```

### drf-spectacular: document the multipart upload body

```python
# Source: https://drf-spectacular.readthedocs.io/en/latest/faq.html  [CITED]
from rest_framework import serializers
from rest_framework.parsers import MultiPartParser
from drf_spectacular.utils import extend_schema

class ReceiptUploadSerializer(serializers.Serializer):
    file = serializers.FileField()        # binary upload; ImageField also valid

class ReceiptUploadView(APIView):
    parser_classes = [MultiPartParser]    # REQUIRED — file fields don't work with JSONParser
    @extend_schema(request=ReceiptUploadSerializer, responses=ReceiptReadSerializer)
    def post(self, request, expense_id): ...
```

> **drf-spectacular caveat (MEDIUM confidence):** the FAQ recommends `SPECTACULAR_SETTINGS["COMPONENT_SPLIT_REQUEST"] = True` for FileField request/response duality. That flag is **global** — it splits request/response components for the *entire* schema, changing every existing component name. Since Phases 2-3 already generate a schema, prefer the **narrower** route: keep `COMPONENT_SPLIT_REQUEST` off and annotate the one endpoint explicitly via `@extend_schema(request={"multipart/form-data": ReceiptUploadSerializer})` (the inline-request form documents the multipart body without the global side-effect). The schema endpoint (`/api/schema/`) generating without error is a Wave-0 smoke; the OpenAPI *accuracy* of the upload body is otherwise not safety-critical (no client is generated in v1).

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| `DEFAULT_FILE_STORAGE = "..."` setting | `STORAGES = {"default": {...}, "<alias>": {...}}` dict + `storages[alias]` registry | Django 4.2 (2023); `DEFAULT_FILE_STORAGE` removed in Django 5.1 | Use `STORAGES` (already in `base.py`). A named alias is the clean S3 seam. |
| `Image.new(...).putdata(list(im.getdata()))` to strip EXIF | Re-encode without `exif=` (or `clean.paste(im)`) | `getdata()` deprecated Pillow 12, **removed Pillow 14 (2027-10-15)** | Avoid `getdata()`; the no-`exif=` re-save is forward-compatible (verified in env). |
| `python-magic` for content sniffing | Pillow's decoded `Image.format` | n/a (project-specific) | No libmagic DLL dependency; stronger guarantee (full decode). |

**Deprecated/outdated:**
- `Image.Image.getdata()`: deprecated in Pillow 12 (live `DeprecationWarning` observed in the project's 12.2.0); removed Pillow 14. Do not use it in the strip idiom.
- `DEFAULT_FILE_STORAGE` / `STATICFILES_STORAGE` settings: removed Django 5.1. The project already uses `STORAGES`.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `django-storages` should be **deferred** (plain `FileField` + `STORAGES` alias for v1), despite CONTEXT saying "`django-storages` FileField". The CONTEXT *intent* (settings-only S3 switch, no hardcoded paths) is fully met by Django-native `STORAGES`; installing django-storages now is premature weight for a feature with no S3 bucket. | Standard Stack / Alternatives | LOW — if the planner/user *wants* django-storages installed now, it's a one-line `requirements.txt` add + `STORAGES["receipts"]["BACKEND"]` change later. The model/endpoint code is identical either way (both use `FileField`). Flagged for the planner to confirm — this is the one place research diverges from a literal CONTEXT reading. |
| A2 | 10 MB cap enforced via a service-level check, with `DATA_UPLOAD_MAX_MEMORY_SIZE` raised to ~11 MB so the explicit cap is the binding limit. | Common Pitfalls 2 | LOW — the exact byte ceiling (10 vs 8 vs 15 MB) is a product choice; CONTEXT says "~10 MB". If the user wants a different cap, change one constant. |
| A3 | Receipt files live in the existing `apps.expenses` app (not a new `apps.receipts`). | Project Structure | LOW — the FK target + IDOR spine + audit are all in `apps.expenses`; a new app would re-import all of it. Reversible but unnecessary. |
| A4 | Serve endpoint streams via `FileResponse` for FS; the S3 signed-URL branch is *reserved but not implemented* in v1 (no bucket exists). | Pattern 3 | LOW — CONTEXT explicitly says "for the future S3 backend, return a signed URL instead", i.e. the S3 branch is future. v1 ships only the FS stream. |
| A5 | `COMPONENT_SPLIT_REQUEST` stays OFF; the multipart body is documented inline per-endpoint. | Code Examples (drf-spectacular) | LOW — schema accuracy of the upload body is cosmetic in v1 (no generated client). If it's wrong, the runtime endpoint is unaffected. |

**Note:** A1 is the single decision the planner/discuss-phase should surface to the user — it is a (well-justified) deviation from a literal CONTEXT reading, not a fabrication. Everything else is verified or a trivial product-tunable.

## Open Questions

1. **Should `detach_receipt` also delete the stored bytes, or keep them (soft-delete only)?**
   - What we know: CONTEXT says "Soft-deletable + audited ... the row remains for accountability." That implies the row stays; it is silent on the *bytes*.
   - What's unclear: whether the physical file should also be retained (accountability/forensics) or purged (storage hygiene/privacy) on detach.
   - Recommendation: **keep the bytes** in v1 (the row + file both remain; `disable()` flips `status`, the file is untouched). This is the strict no-hard-delete reading and is the simplest. A future GC/retention job can purge tombstoned files if storage pressure ever matters (deferred, like Celery). Surface to the user only if privacy-on-delete is a stated requirement.

2. **`ImageField` vs `FileField` on the model.**
   - What we know: `ImageField` adds an implicit Pillow validation + optional width/height fields; we do stronger validation in the service and don't need dimensions in v1.
   - Recommendation: `FileField` (single-sourced validation in the service; leaner model). Trivially swappable. Not user-facing.

3. **Multiple-file upload in one request, or one-file-per-POST?**
   - What we know: model is `0..N` per expense (multi-page bills). CONTEXT shows a single `file`-shaped upload.
   - Recommendation: **one file per POST** (`file=<bytes>`); the client uploads pages sequentially. Simpler validation, simpler audit (one row per call), simpler error reporting. A batch endpoint is an easy additive follow-up if the Phase-5 UX wants it.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Pillow | Image validate/sniff/strip | ✓ | 12.2.0 (installed + latest) | — (must pin in requirements.txt) |
| Django `STORAGES`/`storages` registry | Storage seam | ✓ | Django 5.2.6 | — |
| Django `InMemoryStorage` | Test storage backend | ✓ | Django 5.2.6 | `FileSystemStorage` to a tmp dir |
| Django `FileResponse` | Auth-gated serve | ✓ | Django 5.2.6 | — |
| DRF `MultiPartParser` / `SimpleUploadedFile` | Upload endpoint + tests | ✓ | DRF 3.16 / Django 5.2.6 | — |
| WEBP codec in the Pillow build | WEBP allowlist entry | ✓ | `features.check("webp") == True` | Drop WEBP from the allowlist if a future build lacks it |
| django-storages | (v2 S3 only) | ✗ | — | **Not needed in v1** — `STORAGES` alias seam; add when S3 lands |
| python-magic / libmagic | (rejected approach) | ✗ | — | **Not needed** — Pillow `Image.format` sniff replaces it |
| Docker daemon | Real volume-persistence smoke | ✗ (per CLAUDE.md) | — | Deferred to manual Docker UAT |

**Missing dependencies with no fallback:** none (all v1-required tools are present; Pillow just needs pinning).
**Missing dependencies with fallback:** django-storages and python-magic are intentionally omitted (the design avoids needing them in v1).

## Validation Architecture

> `workflow.nyquist_validation` is enabled (`True` in `.planning/config.json`).

### Test Framework

| Property | Value |
|----------|-------|
| Framework | pytest 9.x + pytest-django 4.12 (`[VERIFIED: requirements-dev.txt]`) |
| Config file | `pyproject.toml` (`[tool.pytest.ini_options]`: `DJANGO_SETTINGS_MODULE="config.settings.dev"`, `pythonpath=["backend"]`, `markers=["postgres: ..."]`) |
| Quick run command | `python -m pytest tests/backend/test_receipts_api.py tests/backend/test_receipts_validation.py -x` |
| Full suite command | `python -m pytest` (defaults to sqlite-fast; `@pytest.mark.postgres` skipped) |

**Test DB:** sqlite-fast is the default (`DJANGO_TEST_DB=sqlite-fast` in `dev.py`). ALL receipt validation/EXIF/auth/IDOR/soft-delete assertions MUST run **unmarked** on sqlite-fast (the CLAUDE.md rule + the Phase-3 precedent in `test_expenses_idor.py` / `test_settlements_api.py`). Storage is overridden to `InMemoryStorage` so no real disk is touched.

### Phase Requirements → Test Map

| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| RCPT-01 | A member can attach a receipt to their expense (201; row created; `uploaded_by`=request user; status active; file stored) | api/unit | `pytest tests/backend/test_receipts_api.py::test_member_uploads_receipt -x` | ❌ Wave 0 |
| RCPT-01 | 0..N receipts per expense (two uploads → two rows on one expense) | api | `pytest tests/backend/test_receipts_api.py::test_multiple_receipts_per_expense -x` | ❌ Wave 0 |
| RCPT-02 | A member can fetch the receipt via the auth-gated URL (200; correct bytes streamed) | api | `pytest tests/backend/test_receipts_api.py::test_member_views_receipt -x` | ❌ Wave 0 |
| RCPT-02 | The serializer returns the auth-gated `/api/receipts/{id}/` URL, NOT a public media path | api | `pytest tests/backend/test_receipts_api.py::test_serializer_returns_authgated_url -x` | ❌ Wave 0 |
| SEC (sniff allowlist) | A `.png`-named file whose bytes are not an image → 400 `RECEIPT_INVALID_IMAGE`, nothing persisted | unit/api | `pytest tests/backend/test_receipts_validation.py::test_non_image_rejected -x` | ❌ Wave 0 |
| SEC (sniff allowlist) | A real GIF/BMP (decodable but not in `{JPEG,PNG,WEBP}`) → 400 `RECEIPT_UNSUPPORTED_FORMAT` | unit/api | `pytest tests/backend/test_receipts_validation.py::test_disallowed_format_rejected -x` | ❌ Wave 0 |
| SEC (sniff allowlist) | An extension/Content-Type lie (`.png` name + `image/png` header but JPEG bytes) is accepted by *sniffed* format, not rejected on the lie — proves we sniff, not trust headers | unit/api | `pytest tests/backend/test_receipts_validation.py::test_format_sniffed_not_from_header -x` | ❌ Wave 0 |
| SEC (size cap) | A >10 MB upload → clean 400 `RECEIPT_TOO_LARGE` (not a 500/opaque Django error), nothing persisted | api | `pytest tests/backend/test_receipts_validation.py::test_oversize_rejected -x` | ❌ Wave 0 |
| SEC (bomb) | A declared-huge-dimensions image (or `MAX_IMAGE_PIXELS` lowered in the test) → 400, no decode-to-OOM | unit | `pytest tests/backend/test_receipts_validation.py::test_decompression_bomb_rejected -x` | ❌ Wave 0 |
| SEC (EXIF) | A JPEG uploaded WITH EXIF/GPS → stored bytes have **0** EXIF entries (`getexif()` empty) | unit/api | `pytest tests/backend/test_receipts_validation.py::test_exif_is_stripped -x` | ❌ Wave 0 |
| SEC (IDOR serve) | Non-member `GET /api/receipts/{id}/` of another trip's receipt → **404** (not 403/200; existence not leaked) | api | `pytest tests/backend/test_receipts_api.py::test_nonmember_404_on_receipt_detail -x` | ❌ Wave 0 |
| SEC (IDOR upload) | Member of T1 `POST`ing to T2's expense receipts → **404**, no file processed, nothing persisted | api | `pytest tests/backend/test_receipts_api.py::test_nonmember_404_on_foreign_upload -x` | ❌ Wave 0 |
| SEC (auth) | Unauthenticated request to upload or serve → **401** | api | `pytest tests/backend/test_receipts_api.py::test_unauthenticated_401 -x` | ❌ Wave 0 |
| SEC (mass-assign) | A POST forging `uploaded_by`/`status` is ignored (server-set) | api | `pytest tests/backend/test_receipts_api.py::test_mass_assignment_ignored -x` | ❌ Wave 0 |
| AUDIT (soft-delete) | Detaching a receipt = `disable()` → status `disabled`, an append-only audit entry written (actor + reason); re-detach → 409 `ALREADY_DISABLED`; blank reason → 400 `REASON_REQUIRED` | api | `pytest tests/backend/test_receipts_api.py::test_detach_softdeletes_and_audits -x` | ❌ Wave 0 |
| AUDIT (create) | Upload writes a `action="create"` audit entry for the receipt | api | `pytest tests/backend/test_receipts_api.py::test_upload_writes_create_audit -x` | ❌ Wave 0 |

### Sampling Rate

- **Per task commit:** `python -m pytest tests/backend/test_receipts_api.py tests/backend/test_receipts_validation.py -x` (the two new files; sqlite-fast, in-memory storage).
- **Per wave merge:** `python -m pytest tests/backend -q` (full backend suite stays green — the additive feature must not regress Phases 2-3).
- **Phase gate:** `python -m pytest` (full suite, including domain) green + `lint-imports` KEPT (the `domain/` purity contract — receipts must not import or be imported by `domain/`; they are pure I/O) before `/gsd-verify-work`.

### Wave 0 Gaps

- [ ] `tests/backend/test_receipts_api.py` — happy-path upload/serve, IDOR (404/401), mass-assignment, soft-delete+audit (covers RCPT-01/02 + the IDOR/audit security behaviors).
- [ ] `tests/backend/test_receipts_validation.py` — the rejection matrix (non-image, disallowed format, header-lie-sniffed, oversize, bomb) + the EXIF-stripped assertion.
- [ ] `tests/backend/factories.py` — add `ReceiptPhotoFactory` + a `make_image()`/`make_upload()` helper (Pillow-generated in-memory bytes; see Code Examples).
- [ ] Test storage override — a fixture or `@override_settings(STORAGES={..."receipts": InMemoryStorage...})` so uploads never touch disk (relies on the callable-storage seam, Pattern 1/Pitfall 3).
- [ ] `requirements.txt` — add `Pillow~=12.2` (it's the only framework install; verify it resolves on 3.11.9 — it already imports at 12.2.0).
- [ ] **Genuinely deferred to manual Docker UAT** (NOT a sqlite-fast gap): real **filesystem volume persistence** across a `docker compose up/down` (a receipt uploaded to the container's `RECEIPTS_ROOT` survives a restart via the new named `media` volume). This requires the Docker daemon, which is absent on the dev host (per CLAUDE.md + `02-HUMAN-UAT.md` precedent). Track it in the phase's HUMAN-UAT doc, mirroring how the overlay-snapshot JSONB fidelity test is deferred behind `@pytest.mark.postgres`. The *logic* (storage write/read, URL generation, all validation) is fully proven in-memory on sqlite-fast; only the literal disk-volume durability is Docker-only.

## Security Domain

> `security_enforcement` is enabled (`True` in `.planning/config.json`). This is a **high-block** domain — file upload is one of the most-abused attack surfaces in web apps (OWASP "Unrestricted File Upload").

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V1 Architecture | yes | Storage seam + auth-gated serve documented; `domain/` purity preserved (receipts are I/O, no calc). |
| V2 Authentication | yes (reuse) | `IsAuthenticated` (cookie/header JWT) on both endpoints — 401 for unauth (existing Phase-2 stack). |
| V4 Access Control | yes | Membership-scoped queryset on upload (`expense__trip__memberships__user`) AND serve (`receipt.expense__trip__memberships__user`) → 404 for non-members (no existence leak — the Phase-3 IDOR contract). |
| V5 Validation/Sanitization | **yes (core)** | Content-type by Pillow sniff (allowlist `{JPEG,PNG,WEBP}`), `verify()`+`load()` decode check, size cap, EXIF strip — all server-side, all tested. |
| V6 Cryptography | no | No crypto in this phase (FS storage; v2 S3 signed URLs would add HMAC-signed URLs via boto3 — deferred). |
| V12 Files & Resources | **yes (core)** | The defining category: untrusted upload, decompression-bomb defense (`MAX_IMAGE_PIXELS`), no public media serving, no path-from-user (Django `upload_to` + storage generate the path; the filename is never trusted for the storage key). |

### Known Threat Patterns for {Django file upload + Pillow}

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Content-type spoof (malware/script named `.png`, or polyglot file) | Spoofing/Tampering | Sniff the **decoded** `Image.format`; never trust filename/extension/`Content-Type` header. Re-encode (the strip step) also neutralizes a polyglot — the output is freshly-written pixels. |
| Decompression bomb (tiny file, billions of pixels → OOM) | DoS | `Image.MAX_IMAGE_PIXELS` (default ~89 MP) raises `DecompressionBombError`; `im.load()` forces the decode that triggers it; size cap bounds the byte side. |
| EXIF/GPS leakage (home coordinates in a receipt photo) | Information Disclosure | Re-encode without `exif=` (verified strips to 0 entries). |
| IDOR on serve/upload (read or write another trip's receipt) | Elevation/Info Disclosure | Membership-scoped queryset → 404 (never 403/200); reuse the Phase-3 `IsTripMember`/scoping spine. |
| Public media URL bypasses auth | Elevation | Private `MEDIA_ROOT` (no URL mapping); auth-gated `FileResponse` is the only read path. No `static(MEDIA_URL,...)`. |
| Path traversal via filename (`../../etc/...` as the stored key) | Tampering | Django `Storage.get_valid_name`/`upload_to` sanitize the key; the client filename never becomes the storage path verbatim. Do not build the path from `uploaded_file.name`. |
| Mass-assignment of `uploaded_by`/`status`/`expense` | Tampering | Explicit serializer fields, server-set `uploaded_by`/`status` read-only (the T-02-19/T-03-13 pattern). |
| Unbounded upload size (DoS) | DoS | Service-level 10 MB cap returning clean `RECEIPT_TOO_LARGE`; `DATA_UPLOAD_MAX_MEMORY_SIZE` tuned so the explicit cap is binding (Pitfall 2). |

## Project Constraints (from CLAUDE.md)

| Directive | How this phase complies |
|-----------|-------------------------|
| Local dev: PowerShell, Python 3.11.9, run tools as modules (`python -m pytest`) | All commands use `python -m pytest`; Pillow 12.2.0 already imports on 3.11.9. |
| sqlite-fast default; Postgres-fidelity behind `@pytest.mark.postgres`; critical assertions MUST also run unmarked | ALL receipt security/IDOR/EXIF/audit tests are unmarked (in-memory storage); only the Docker volume-durability smoke is deferred. |
| Docker daemon not running locally → multipart/media smoke is deferred manual UAT | Real volume persistence tracked in HUMAN-UAT; all logic proven in-memory. |
| `domain/` stays Django-free; import-linter purity gate must stay green | Receipts are pure I/O in `apps.expenses`; they do NOT import `domain/` and `domain/` does not import them. CONTEXT confirms "Keep `domain/` untouched". |
| Money: never `float` | Not applicable — receipts carry no money. (No money field on `ReceiptPhoto`.) |
| Soft-delete only (no hard deletes); every create/edit/disable writes an append-only `AuditLogEntry` with actor + required reason | `ReceiptPhoto` is a `SoftDeleteModel`; upload writes a create audit, detach = `disable()` (actor + reason) + audit. |
| DRF: explicit serializer `fields` (never `__all__`); server-set fields read-only; every domain `get_queryset` scoped by trip membership | `ReceiptReadSerializer`/`ReceiptUploadSerializer` use explicit fields; `uploaded_by`/`status` read-only; both endpoints resolve through a membership-scoped queryset. |
| Thin views → fat services → pure engine | The validate/sniff/strip/persist/audit logic lives in `services.attach_receipt`/`detach_receipt`; views are thin (parse multipart, call service). |
| Git: isolated local repo, commit atomically, never push | (Execution-time directive for the planner/executor.) |

## Sources

### Primary (HIGH confidence)
- **Project codebase** (read 2026-05-31): `backend/config/settings/base.py` (STORAGES, REST_FRAMEWORK, no MEDIA_*), `backend/config/urls.py` (mount order), `backend/apps/expenses/{models,services,serializers,views,urls}.py` (the IDOR spine, audit wiring, flat-router + nested-path precedent), `backend/apps/audit/services.py` (`write_audit`/`disable`/`serialize_snapshot` signatures), `backend/apps/common/{models,mixins,permissions,managers}.py` (`SoftDeleteModel`, `TripScopedQuerysetMixin`, `IsTripMember` incl. `has_permission`), `backend/apps/trips/models.py`, `requirements*.txt`, `pyproject.toml`, `docker-compose.yml`, `tests/backend/{conftest,factories,test_expenses_idor,test_settlements_api,test_overlay_snapshot_jsonb}.py`.
- **Empirical verification in the project env** (Python 3.11.9, 2026-05-31): Pillow 12.2.0 import + `features.check("webp")`; `verify()`→`UnidentifiedImageError`/`OSError`; EXIF written-then-stripped to 0 entries; WEBP round-trip; `getdata()` DeprecationWarning; `DecompressionBombError`/`MAX_IMAGE_PIXELS`; `InMemoryStorage`/`storages`/`FileResponse`/`MultiPartParser`/`SimpleUploadedFile` all import; `MEDIA_ROOT==''`/`MEDIA_URL=='/'`/`DATA_UPLOAD_MAX_MEMORY_SIZE==2621440`/`FILE_UPLOAD_HANDLERS`.
- **PyPI** (`pip index versions`, 2026-05-31): Pillow INSTALLED 12.2.0 / LATEST 12.2.0; django-storages LATEST 1.14.6 (not installed); python-magic LATEST 0.4.27 (not installed).
- Django 5.2 settings docs (STORAGES, FileResponse): https://docs.djangoproject.com/en/5.2/ref/settings/#storages — `[CITED]`
- Pillow docs (Image.verify/open/save/getexif/MAX_IMAGE_PIXELS): https://pillow.readthedocs.io/en/stable/reference/Image.html — `[CITED]`

### Secondary (MEDIUM confidence)
- drf-spectacular FAQ (multipart/FileField/`COMPONENT_SPLIT_REQUEST`/MultiPartParser): https://drf-spectacular.readthedocs.io/en/latest/faq.html — `[CITED]` (the global-side-effect caveat is my reasoning, flagged A5).

### Tertiary (LOW confidence)
- None. Every recommendation is grounded in either the codebase, an empirical check in the project env, or an authoritative doc.

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH — Pillow installed+latest+verified in-env; storage seam is Django-native and confirmed (`storages`/`InMemoryStorage` import); django-storages/python-magic correctly identified as absent and not-needed.
- Architecture: HIGH — the upload/serve/validate/strip patterns are verified empirically; the URL/IDOR/audit/soft-delete patterns are copied from the read Phase-3 code, not assumed.
- Pitfalls: HIGH — each pitfall (verify-reuse, upload-size limit, frozen-alias, EXIF-survival, existence-leak, cross-trip) is either empirically reproduced or directly evidenced by the codebase/settings.
- Security: HIGH — ASVS V5/V12 controls map to verified Pillow behavior; IDOR contract matches the existing T-03-17 precedent.

**Research date:** 2026-05-31
**Valid until:** 2026-06-30 (stable — Django 5.2 LTS + Pillow 12.2 are current; revisit only if Pillow 13/14 lands or an S3 bucket is provisioned, which flips the django-storages decision A1).
