---
phase: 04-receipt-photo-upload
plan: 01
subsystem: api
tags: [receipts, pillow, django-storages-seam, file-upload, soft-delete, audit, idor, tdd-red]

# Dependency graph
requires:
  - phase: 02-accounts-trips-audit
    provides: SoftDeleteModel + objects/all_objects managers, write_audit()/disable() primitives, IsTripMember + TripScopedQuerysetMixin, AuditLogEntry (append-only)
  - phase: 03-expense-ledger
    provides: apps.expenses ledger models (Expense FK target), DomainValidationError->400 global handler, _conflict_or_reraise 409 carve-out, test_settlements_api / test_expenses_idor analogs
provides:
  - "STORAGES['receipts'] alias bound to a private-rooted FileSystemStorage (S3 swap is settings-only; django-storages deferred)"
  - "Private MEDIA_ROOT/RECEIPTS_ROOT with NO public MEDIA_URL route"
  - "DATA_UPLOAD_MAX_MEMORY_SIZE raised to 11 MB so the Wave-2 10 MB service cap is the binding limit"
  - "Pillow~=12.2 pinned (the only new runtime dependency)"
  - "ReceiptPhoto(SoftDeleteModel): callable-storage FileField + trip property (derives expense.trip), no money field"
  - "Migration 0004_receiptphoto (additive CreateModel)"
  - "make_image()/make_upload() Pillow test helpers + ReceiptPhotoFactory"
  - "The complete 16-test RCPT-01/02 + security matrix (RED) — the executable spec for Waves 2-3"
affects: [04-02-receipt-service, 04-03-receipt-views, receipt upload, receipt serve, ReceiptUploadView, ReceiptDetailView, attach_receipt, detach_receipt, sanitize_image]

# Tech tracking
tech-stack:
  added: [Pillow~=12.2]
  patterns:
    - "Django-native STORAGES[alias] seam (callable storage) instead of django-storages for v1 — settings-only S3 switch, zero new dependency"
    - "trip as a @property (not a column) so the Phase-2 _trip_of()/disable()/write_audit() primitives resolve unchanged for a model whose trip is derived via a parent FK"
    - "autouse @override_settings(InMemoryStorage) fixture (NOT pytestmark) so uploads never touch disk and the callable alias re-resolves (Pitfall 3)"

key-files:
  created:
    - backend/apps/expenses/migrations/0004_receiptphoto.py
    - tests/backend/test_receipts_api.py
    - tests/backend/test_receipts_validation.py
  modified:
    - backend/config/settings/base.py
    - requirements.txt
    - backend/apps/expenses/models.py
    - tests/backend/factories.py

key-decisions:
  - "Storage seam is the Django-native STORAGES['receipts'] alias bound via a callable (_receipt_storage); django-storages is NOT installed for v1 (RESEARCH A1). The CONTEXT/ROADMAP 'django-storages FileField, S3 config-only' intent is met by the native seam with zero new dependency — v2 swaps one BACKEND string, model/endpoints unchanged."
  - "ReceiptPhoto.trip is a @property returning self.expense.trip (no trip column), so the Phase-2 disable()/write_audit() primitives that call _trip_of(obj) work without modification."
  - "Receipts are never reachable via a public MEDIA_URL — MEDIA_ROOT/RECEIPTS_ROOT are private and no static(MEDIA_URL,...) route exists; the Wave-3 auth-gated ReceiptDetailView is the only read path."
  - "DATA_UPLOAD_MAX_MEMORY_SIZE raised to 11 MB so the Wave-2 service-level 10 MB cap is the binding limit (clean RECEIPT_TOO_LARGE 400, not an opaque RequestDataTooBig); FILE_UPLOAD_MAX_MEMORY_SIZE left at default so large files spill to a temp file."
  - "The two receipt test files are intentionally RED — written first (Nyquist) as the executable spec; Wave 2 (service+serializers) and Wave 3 (views+urls) turn them green. No tests were skipped/deleted to make them pass."

patterns-established:
  - "STORAGES[alias] callable-storage seam: bind FileField storage to a module-level callable returning storages[alias] so @override_settings re-resolves it in tests"
  - "Derived-trip property: a trip-child whose trip lives on a parent FK exposes a `trip` @property to satisfy the audit/soft-delete primitives uniformly"
  - "InMemoryStorage autouse fixture for upload tests (sqlite-fast, no disk I/O)"

requirements-completed: [RCPT-01, RCPT-02]

# Metrics
duration: 15min
completed: 2026-05-31
---

# Phase 4 Plan 01: Receipt Foundation + RED Test Matrix Summary

**Django-native STORAGES['receipts'] callable-storage seam + private media roots + 11 MB upload ceiling + Pillow~=12.2 pin + ReceiptPhoto(SoftDeleteModel) with a derived `trip` property + migration 0004, plus the complete 16-test RCPT-01/02 + security matrix written RED as the Wave-2/3 spec.**

## Performance

- **Duration:** 15 min
- **Started:** 2026-05-31T10:08:27Z
- **Completed:** 2026-05-31T10:23:48Z
- **Tasks:** 3
- **Files modified:** 7 (3 created, 4 modified)

## Accomplishments

- **Storage seam (no new dependency):** Extended the existing `STORAGES` dict with a `"receipts"` `FileSystemStorage` alias rooted at a private `RECEIPTS_ROOT`, bound to the model via a callable so the S3 switch is a settings-only change and tests can inject `InMemoryStorage`. django-storages stays deferred (RESEARCH A1).
- **Private media + raised upload ceiling:** Added private `MEDIA_ROOT`/`RECEIPTS_ROOT` with NO public `MEDIA_URL` route, and raised `DATA_UPLOAD_MAX_MEMORY_SIZE` to 11 MB so the Wave-2 10 MB service cap owns rejection with a clean `RECEIPT_TOO_LARGE` 400.
- **`ReceiptPhoto` model + migration:** `ReceiptPhoto(SoftDeleteModel)` with a callable-storage `FileField` (`upload_to="%Y/%m/"`), a PROTECT `expense` FK (`related_name="receipts"`), server-set `uploaded_by`, `created_at`, a `trip` property (`return self.expense.trip`), an `idx_receiptphoto_expense` index, and explicitly NO money field. Migration `0004_receiptphoto` generated additively.
- **Pillow pinned:** `Pillow~=12.2` added to `requirements.txt` (the only new runtime dep; no django-storages/python-magic).
- **Complete RED test matrix (the spec):** `make_image()`/`make_upload()` Pillow helpers + `ReceiptPhotoFactory`, and the full 16-test RCPT-01/02 + IDOR/auth/mass-assign/audit/validation matrix across two new files, all unmarked on sqlite-fast with an `InMemoryStorage` autouse override.

## Task Commits

Each task was committed atomically:

1. **Task 1: Storage seam (settings) + Pillow pin** — `5e7bcb2` (feat)
2. **Task 2: ReceiptPhoto model + trip property + migration** — `03e1f18` (feat)
3. **Task 3: Test infrastructure + the complete receipt test matrix (RED)** — `e4b4b2f` (test)

**Plan metadata:** see the `docs(04-01)` commit that carries this SUMMARY.

## Files Created/Modified

- `backend/config/settings/base.py` — added private `MEDIA_ROOT`/`RECEIPTS_ROOT`, the `STORAGES["receipts"]` `FileSystemStorage` alias, and `DATA_UPLOAD_MAX_MEMORY_SIZE = 11 * 1024 * 1024`.
- `requirements.txt` — appended `Pillow~=12.2`.
- `backend/apps/expenses/models.py` — added the `_receipt_storage()` callable + the `ReceiptPhoto(SoftDeleteModel)` model (callable-storage FileField, `trip` property, no money field).
- `backend/apps/expenses/migrations/0004_receiptphoto.py` — additive `CreateModel` for `ReceiptPhoto` (generated by makemigrations).
- `tests/backend/factories.py` — added `make_image()`/`make_upload()` Pillow helpers and `ReceiptPhotoFactory`.
- `tests/backend/test_receipts_api.py` — 10-test happy-path/IDOR/auth/mass-assign/audit matrix (RED).
- `tests/backend/test_receipts_validation.py` — 6-test sniff/size/bomb/EXIF rejection matrix (RED).

## Decisions Made

See the `key-decisions` frontmatter above. The single notable divergence from a literal CONTEXT reading is the **storage approach** (Django-native `STORAGES` alias rather than installing django-storages for v1); this was the pre-approved RESEARCH A1 recommendation and meets the CONTEXT intent (settings-only S3 switch, no hardcoded paths) with zero new dependency.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `pytestmark` list with an `override_settings` object broke test collection**
- **Found during:** Task 3 (writing the two test files)
- **Issue:** The plan's wording suggested wrapping the module in `@override_settings(...)`; I initially put it in `pytestmark = [pytest.mark.django_db, override_settings(...)]`. pytest rejects this at collection time (`TypeError: got <override_settings object> instead of Mark`) — `pytestmark` accepts only pytest marks, so both files errored on `--collect-only` (NOT the intended RED failure).
- **Fix:** Replaced the bad `pytestmark` entry with `pytestmark = pytest.mark.django_db` plus a module-level `@pytest.fixture(autouse=True)` that enters `override_settings(STORAGES=_RECEIPTS_INMEMORY)` as a context manager. This still relies on the callable-storage seam (Pitfall 3), keeps `InMemoryStorage` at module level (acceptance grep satisfied), and applies the override to every test.
- **Files modified:** tests/backend/test_receipts_api.py, tests/backend/test_receipts_validation.py
- **Verification:** `--collect-only` now lists all 16 tests with no ImportError; the suite is RED for the right reason (missing endpoints, 404 on the upload URL).
- **Committed in:** e4b4b2f (Task 3 commit)

**2. [Rule 1 - Bug] ruff violations (F401 unused import, I001 import order, E501 long docstrings)**
- **Found during:** Task 3 (the repo enforces ruff via `[tool.ruff.lint]` select E/F/I/UP/B, line-length 100)
- **Issue:** The new test files had an unused `make_image` import in the api file, unsorted import blocks, and several docstring lines >100 chars — a lint gate (and the repo's quality bar) would flag these.
- **Fix:** `ruff check --fix` resolved the import order + removed the unused import (the api file now imports only `make_upload`; the validation file legitimately uses `make_image` for the GIF case); manually shortened the long docstrings under 100 chars. `ruff check` is now clean on all three touched files.
- **Files modified:** tests/backend/test_receipts_api.py, tests/backend/test_receipts_validation.py, tests/backend/factories.py
- **Verification:** `python -m ruff check tests/backend/test_receipts_api.py tests/backend/test_receipts_validation.py tests/backend/factories.py` -> "All checks passed!"
- **Committed in:** e4b4b2f (Task 3 commit)

---

**Total deviations:** 2 auto-fixed (1 blocking, 1 bug). **Impact:** Both were mechanical correctness fixes inside Task 3's own new files (no scope creep, no change to the test intent or the RCPT-01/02/security contract). The storage-injection mechanism (autouse fixture) is the idiomatic pytest-django equivalent of the plan's `@override_settings` intent.

## RED State (the Wave-2/3 green target)

Per the Wave-1 RED plan, the two receipt test files are intentionally **RED** — they assert the real RCPT-01/02 + security behaviors against endpoints/services that do not exist yet. Running `python -m pytest tests/backend/test_receipts_api.py tests/backend/test_receipts_validation.py -q` fails all 16 (the upload URL `404`s because no view is wired). They collect cleanly and fail for the right reason (missing endpoints), NOT import errors.

**RED tests Wave 2 (service + serializers) and Wave 3 (views + urls) must turn green:**

`test_receipts_api.py` (10):
- `test_member_uploads_receipt` (RCPT-01)
- `test_multiple_receipts_per_expense` (RCPT-01, 0..N)
- `test_member_views_receipt` (RCPT-02)
- `test_serializer_returns_authgated_url` (RCPT-02)
- `test_nonmember_404_on_receipt_detail` (IDOR serve)
- `test_nonmember_404_on_foreign_upload` (IDOR upload)
- `test_unauthenticated_401` (auth)
- `test_mass_assignment_ignored` (forged uploaded_by/status)
- `test_detach_softdeletes_and_audits` (detach=disable+audit, re-detach 409, blank-reason 400)
- `test_upload_writes_create_audit` (create audit)

`test_receipts_validation.py` (6):
- `test_non_image_rejected` (RECEIPT_INVALID_IMAGE)
- `test_disallowed_format_rejected` (RECEIPT_UNSUPPORTED_FORMAT)
- `test_format_sniffed_not_from_header` (sniff, not header — accepted)
- `test_oversize_rejected` (RECEIPT_TOO_LARGE, clean 400)
- `test_decompression_bomb_rejected` (MAX_IMAGE_PIXELS guard)
- `test_exif_is_stripped` (getexif() empty on stored bytes)

The expected error codes Wave 2 must raise (as `DomainValidationError`, mapped to 400 by the global handler): `RECEIPT_INVALID_IMAGE`, `RECEIPT_UNSUPPORTED_FORMAT`, `RECEIPT_TOO_LARGE`. The detach path must reuse `disable()` (`REASON_REQUIRED` 400 on blank reason) and the `_conflict_or_reraise` 409 carve-out (`ALREADY_DISABLED`). The serializer's `url` must be `/api/receipts/{id}/` (auth-gated), never a media path. Audit entries query `target_type="expenses.receiptphoto"`.

## Issues Encountered

None beyond the two auto-fixed deviations above. Both import-linter contracts (domain purity + single-engine-importer) stay KEPT — `domain/` is untouched. The existing Phase 2-3 backend suite is fully green (182 tests pass) with the additive model + settings change; `makemigrations --check` is clean.

## User Setup Required

None — no external service configuration required (v1 receipt storage is the local filesystem; no S3 bucket, no secrets). The real Docker volume-persistence smoke remains deferred manual UAT (Docker daemon absent locally) and is tracked at the phase level, not in this plan.

## Next Phase Readiness

- **Ready for 04-02** (receipt service + serializers): the model, migration, storage alias, raised upload ceiling, and the RED service-contract tests (`RECEIPT_*` codes, EXIF-strip, size cap, sniff allowlist, create/disable audit) are all in place. Implement `sanitize_image`/`attach_receipt`/`detach_receipt` in `apps.expenses.services` + `ReceiptUploadSerializer`/`ReceiptReadSerializer`.
- **Then 04-03** (views + urls): `ReceiptUploadView` (MultiPartParser, membership-scoped expense resolve) + `ReceiptDetailView` (FileResponse, membership-scoped receipt resolve) + the two `path()`s; reuse `_conflict_or_reraise` for the detach 409.
- **No blockers.** `domain/` purity preserved; receipts are pure I/O in `apps.expenses` and import only `domain.errors.DomainValidationError` once the service lands.

## Self-Check: PASSED

- Created files exist on disk: `0004_receiptphoto.py`, `test_receipts_api.py`, `test_receipts_validation.py` — all FOUND.
- Task commits exist: `5e7bcb2`, `03e1f18`, `e4b4b2f` — all FOUND in `git log`.
- `makemigrations --check --dry-run` exits 0; import-linter 2 contracts KEPT; existing Phase 2-3 suite 182/182 green; the 16 new receipt tests collect and are RED by design.

---
*Phase: 04-receipt-photo-upload*
*Completed: 2026-05-31*
