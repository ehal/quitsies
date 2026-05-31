---
phase: 04-receipt-photo-upload
plan: 03
subsystem: api
tags: [receipts, drf, fileresponse, multipart, idor, soft-delete, docker-volume, tdd-green]

# Dependency graph
requires:
  - phase: 04-receipt-photo-upload (04-02)
    provides: "attach_receipt / detach_receipt services + RECEIPT_*/ALREADY_DISABLED codes, ReceiptUploadSerializer + ReceiptReadSerializer (url via reverse('receipt-detail')), the receipt-detail route-name contract"
  - phase: 04-receipt-photo-upload (04-01)
    provides: "ReceiptPhoto(SoftDeleteModel) + objects/all_objects managers + trip property, STORAGES['receipts'] callable seam, private MEDIA_ROOT (no public MEDIA_URL), 16-test RCPT-01/02 RED matrix"
  - phase: 03-expense-ledger
    provides: "apps.expenses.views THIN-view + IDOR-spine pattern (membership-scoped get_object_or_404, 404-not-403), module-level _conflict_or_reraise 409 carve-out, DomainValidationError->400 global handler, BalancesView/TripSetupView singleton-APIView precedent"
provides:
  - "ReceiptUploadView (APIView, MultiPartParser, IsAuthenticated): POST /api/expenses/{expense_id}/receipts/ — resolves the expense membership-scoped (foreign id -> 404 before any byte), validates the multipart file field, calls attach_receipt, returns 201 with the auth-gated ReceiptReadSerializer body"
  - "ReceiptDetailView (APIView, IsAuthenticated): GET /api/receipts/{pk}/ streams via FileResponse over the ACTIVE manager (non-member/unknown -> 404); DELETE detaches via all_objects (re-detach -> 409) reusing _conflict_or_reraise"
  - "Two appended routes named receipt-upload + receipt-detail (the receipt-detail name satisfies ReceiptReadSerializer.get_url's reverse())"
  - "docker-compose named `media` volume mounted at /app/backend/media on web so receipts survive a container restart"
  - "RCPT-01 (attach) and RCPT-02 (view) as observable, membership-gated capabilities — the full 16-test receipt matrix GREEN on sqlite-fast"
affects: [05-react-web, receipt upload UI, receipt thumbnail display, telegram-bot receipt entry]

# Tech tracking
tech-stack:
  added: []  # no new dependency — Pillow was pinned in 04-01
  patterns:
    - "Singleton-APIView for a non-CRUD file endpoint: ReceiptUploadView/ReceiptDetailView are bare APIViews mounted at appended path()s (mirrors BalancesView/TripSetupView), NOT a router register — the upload is nested under an expense, the serve is a single resource with a bespoke FileResponse body"
    - "FileResponse as the ONLY receipt read path: GET streams receipt.file.open('rb') through the auth+membership gate; there is no public static(MEDIA_URL,...) route, so the storage bytes never leak past the trip-membership check (T-04-14)"
    - "Manager choice encodes the lifecycle guarantee: GET uses ReceiptPhoto.objects (ACTIVE — a detached receipt 404s on read) while DELETE uses ReceiptPhoto.all_objects (a re-detach RESOLVES the disabled row and 409s, never a 404 that would hide a member's own disabled receipt) — membership scoping applied in BOTH branches so IDOR holds regardless of manager (the ExpenseViewSet._ALL_OBJECTS_ACTIONS reasoning)"
    - "Inline multipart schema: @extend_schema(request={'multipart/form-data': ReceiptUploadSerializer}) documents the upload body WITHOUT flipping the global COMPONENT_SPLIT_REQUEST — drf-spectacular generates the schema with no error and no global side-effect"

key-files:
  created: []
  modified:
    - backend/apps/expenses/views.py
    - backend/apps/expenses/urls.py
    - docker-compose.yml
    - .gitignore

key-decisions:
  - "The docker-compose media volume mounts at /app/backend/media, NOT /app/media as the plan loosely sketched. The container MEDIA_ROOT is BASE_DIR/'media'; BASE_DIR resolves to the Django project root (backend/config/settings/base.py -> three parents up = backend/), and the Dockerfile sets WORKDIR /app/backend with PYTHONPATH=/app, so MEDIA_ROOT in the container is /app/backend/media. The plan explicitly said 'confirm against docker/Dockerfile WORKDIR; use the path that matches MEDIA_ROOT in the container' — so the correct path was used (a /app/media mount would have been a dangling volume the app never writes to)."
  - "Both receipt views are permission_classes=[IsAuthenticated] ONLY (no IsTripMember): neither route carries a trip_id kwarg for IsTripMember.has_permission to resolve, so it would no-op. The membership-scoped queryset (Expense.objects.filter(trip__memberships__user=...) for upload; ReceiptPhoto.<manager>.filter(expense__trip__memberships__user=...) for serve/detach) IS the real IDOR guard, yielding 404 (not 403) for a foreign/unknown id — the same shape RESEARCH Pattern 4 / the PATTERNS note prescribe."
  - "The upload view runs ReceiptUploadSerializer.is_valid() only to prove a `file` field is present (a missing file -> a clean 400); the AUTHORITATIVE image validation (size/verify/sniff/bomb/EXIF) stays single-sourced in attach_receipt -> sanitize_image. A RECEIPT_* DomainValidationError surfaces as a uniform 400 {code, detail} via the Plan-01 global handler, so the upload view carries NO try/except (mirrors ExpenseViewSet's no-arithmetic-try/except rule) — the detach view's lone try/except is only to route ALREADY_DISABLED -> 409 via _conflict_or_reraise."
  - "Task 3 changed no code: all three phase-merge gates passed first run (full suite 435/435, both import-linter contracts KEPT, drf-spectacular exits 0). The 'errors' drf-spectacular prints for ReceiptDetailView are the SAME benign 'unable to guess serializer' graceful-fallback notices already emitted for the Phase-3 bare APIViews (BalancesView/ReportsView/TripSetupView) — generation-without-error (exit 0) is the gate, and ReceiptUploadView's inline multipart @extend_schema resolved with no error."
  - "backend/media/ added to .gitignore (Rule 2/3): running the suite/schema against the real FileSystemStorage backend fills MEDIA_ROOT with receipt files (most tests use the InMemoryStorage override, but some code paths hit disk); these are private user media and must never enter the audit-tracked repo (T-04 trust boundary). In Docker the dir is the named `media` volume, not repo content. Mirrors the existing backend/staticfiles/ exclusion."

patterns-established:
  - "Receipt views are THIN over the 04-02 service: parse multipart -> resolve membership-scoped target (404) -> call attach_receipt/detach_receipt -> return status; zero image/validation/audit logic in the view, no engine import (single-engine-importer KEPT)"
  - "FileResponse-only serve + manager-encoded lifecycle (objects for read, all_objects for detach) + membership scoping in every branch — the receipt analogue of the Phase-3 expense/settlement IDOR spine"
  - "Named Docker volume for private media at the container MEDIA_ROOT (path derived from BASE_DIR + Dockerfile WORKDIR, not assumed) — receipts survive a restart; the real up/down persistence smoke is a DEFERRED HUMAN-UAT item (daemon absent locally)"

requirements-completed: [RCPT-01, RCPT-02]

# Metrics
duration: 44min
completed: 2026-05-31
---

# Phase 4 Plan 03: Receipt Views + Routes + Media Volume Summary

**Two THIN receipt views over the 04-02 service — `ReceiptUploadView` (multipart POST, membership-scoped expense resolve -> `attach_receipt`, 201 with the auth-gated `url`) and `ReceiptDetailView` (`FileResponse` stream on GET via the ACTIVE manager, soft-delete DELETE via `all_objects` with the `_conflict_or_reraise` 409) — plus the two appended routes (`receipt-upload` / load-bearing `receipt-detail`) and a named docker-compose `media` volume at `/app/backend/media`, turning the entire 16-test RCPT-01/02 + security matrix GREEN (full suite 435/435) with both import-linter contracts KEPT.**

## Performance

- **Duration:** 44 min
- **Started:** 2026-05-31T10:58:44Z
- **Completed:** 2026-05-31T11:42:56Z
- **Tasks:** 3
- **Files modified:** 4 (0 created, 4 modified)

## Accomplishments

- **`ReceiptUploadView` (RCPT-01, attach):** an `APIView` with `parser_classes=[MultiPartParser]` and `permission_classes=[IsAuthenticated]`. It resolves the target expense MEMBERSHIP-SCOPED (`Expense.objects.filter(trip__memberships__user=request.user).distinct()`) so a foreign/unknown `expense_id` is **404 before any byte is read** (T-04-12 — nothing processed/persisted), validates the multipart `file` field via `ReceiptUploadSerializer`, calls `attach_receipt`, and returns **201** with `ReceiptReadSerializer(receipt).data` so the body carries the auth-gated `url`. No `try/except` — a `RECEIPT_*` rejection surfaces as a uniform 400 via the global handler; forged `uploaded_by`/`status` are ignored because the service server-sets them (T-04-15).
- **`ReceiptDetailView` (RCPT-02, serve + detach):** an `APIView` (`IsAuthenticated`). **GET** resolves the receipt membership-scoped over the ACTIVE manager and streams it via `FileResponse(receipt.file.open("rb"))` — the ONLY read path (no public `MEDIA_URL`; T-04-14); a non-member/unknown id is **404** (existence never leaked — T-04-11, never 403/200). **DELETE** resolves over `all_objects` (membership-scoped), reads the `reason`, calls `detach_receipt`, and returns **204**; a re-detach 409s (`ALREADY_DISABLED` via `_conflict_or_reraise`) and a blank reason 400s (`REASON_REQUIRED` re-raised to the global handler) — the exact `SettlementViewSet.destroy` shape.
- **Two routes appended** to `apps.expenses.urls` after the nested singletons: `expenses/<int:expense_id>/receipts/` (`name="receipt-upload"`) and `receipts/<int:pk>/` (**`name="receipt-detail"`** — the load-bearing contract `ReceiptReadSerializer.get_url` reverses). `reverse()` resolves them to `/api/expenses/1/receipts/` and `/api/receipts/1/`. No `config/urls.py` change needed (the `<int:...>` routes are single-namespace and never collide with the trips router).
- **docker-compose named `media` volume:** mounted at `/app/backend/media` on the `web` service (the container `MEDIA_ROOT`, derived from `BASE_DIR` + the Dockerfile `WORKDIR /app/backend`) with a top-level `media:` volume next to `pgdata`, so an uploaded receipt survives a container restart. `docker compose config` validates the file; the real up/down persistence smoke is the single DEFERRED HUMAN-UAT item (daemon absent locally).
- **Full-suite + purity + schema gate (Task 3, no code change):** `python -m pytest -q` is **435 passed / 0 failed / 0 errors** (the 16 receipt tests now green + all pre-existing Phase 1-3 tests, no regression); both import-linter contracts (`domain purity`, `only expenses.services imports the engine`) report **KEPT** (`domain/` never touched); `python backend/manage.py spectacular` exits **0** (the multipart endpoint documents inline, no `COMPONENT_SPLIT_REQUEST` side-effect).

## Task Commits

Each task was committed atomically:

1. **Task 1: ReceiptUploadView + ReceiptDetailView (thin views)** — `1f17ed6` (feat)
2. **Task 2: Append receipt routes + docker-compose media volume** — `7d460e7` (feat)
3. **Task 3: Full-suite + purity + schema gate** — no code change (all gates passed first run); the gitignore correctness fix below was committed as `f45a11f` (chore)

**Plan metadata:** see the `docs(04-03)` commit that carries this SUMMARY.

## Files Created/Modified

- `backend/apps/expenses/views.py` — added imports (`FileResponse`, `MultiPartParser`, `ReceiptPhoto`, `ReceiptReadSerializer`/`ReceiptUploadSerializer`, `attach_receipt`/`detach_receipt`) and the two new `APIView` classes (`ReceiptUploadView`, `ReceiptDetailView`) in a new "Phase 4 — receipt photos" section after `TripSetupView`. Reuses the existing module-level `_conflict_or_reraise` for the detach 409. No engine import.
- `backend/apps/expenses/urls.py` — added `ReceiptDetailView`/`ReceiptUploadView` to the `.views` import and appended the two `path()`s (`receipt-upload`, `receipt-detail`) after the nested singletons.
- `docker-compose.yml` — added the `web` `volumes:` block (`media:/app/backend/media`), the top-level `media:` named volume, and a deferred receipt-persistence entry in the Manual-smoke comment block.
- `.gitignore` — added `backend/media/` (private receipt runtime storage; mirrors the `backend/staticfiles/` rule) — see Deviations.

## Decisions Made

See the `key-decisions` frontmatter above. The single notable shape decision is the **media volume mount path `/app/backend/media`** (not the plan's loose `/app/media`): the container `MEDIA_ROOT` is `BASE_DIR/"media"` and `BASE_DIR` resolves to `/app/backend` (settings module depth) under the Dockerfile's `WORKDIR /app/backend` — the plan explicitly directed confirming this against the Dockerfile and using the path that matches `MEDIA_ROOT`, so the correct path was used (a `/app/media` mount would never receive the app's writes).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2/3 - Missing Critical / Blocking] `backend/media/` was not gitignored — private receipt runtime files leaked into untracked status**
- **Found during:** Task 3 (full-suite + schema gate)
- **Issue:** Running the test suite and the drf-spectacular schema generation exercises code paths that hit the REAL `FileSystemStorage` backend (most tests use the `InMemoryStorage` override, but not every path does), filling `backend/media/receipts/...` with receipt image files. `backend/media/` was NOT in `.gitignore`, so these private user-media artifacts showed up as untracked and were one `git add` away from being committed into the audit-tracked repo — a data-hygiene / trust-boundary problem (T-04: receipt media is private and must never enter git).
- **Fix:** Added `backend/media/` to `.gitignore` (next to the existing `backend/staticfiles/` Django-local-artifact rule), with a comment explaining it is private media that lives on the Docker named `media` volume, not in the repo. Verified `git check-ignore backend/media/` now matches and the dir no longer appears in `git status`.
- **Files modified:** `.gitignore`
- **Verification:** `git check-ignore backend/media/` -> matched (ignored); `git status --short` no longer lists `backend/media/`.
- **Committed in:** `f45a11f` (chore — standalone, distinct from the view/route code commits)

---

**Total deviations:** 1 auto-fixed (1 missing-critical/blocking data-hygiene fix). **Impact:** Prevents accidental commit of private receipt media into the audit-tracked repo; no scope creep (a one-line `.gitignore` addition mirroring an existing rule). The three plan tasks themselves were implemented exactly as written — Task 3 required no code change because all gates passed on the first run.

## Issues Encountered

- **drf-spectacular "errors" on bare APIViews are benign graceful-fallback notices, not failures.** The schema run prints `Error [ReceiptDetailView]: unable to guess serializer ... Ignoring view for now` — but this is the IDENTICAL message already emitted for the Phase-3 bare APIViews (`BalancesView`, `ReportsView`, `TripSetupView`); drf-spectacular handles it gracefully, the command exits 0, and the schema file generates. Per the plan, generation-without-error (exit 0) is the gate (accuracy is cosmetic in v1). Critically, `ReceiptUploadView` produced NO error — its inline `@extend_schema(request={"multipart/form-data": ReceiptUploadSerializer}, responses=ReceiptReadSerializer)` resolved correctly, confirming `COMPONENT_SPLIT_REQUEST` was neither needed nor flipped (only a cosmetic "Defaulting to string" warning on the `get_url` SerializerMethodField, which IS the intended string URL).
- **The benign LF->CRLF git warning** appeared on each commit (Windows working-copy line-ending normalization on the existing files) — no content impact.

## Threat Coverage

All mitigations in the plan's `<threat_model>` are implemented and proven by the now-green matrix:
- **T-04-11** (IDOR on serve): `ReceiptDetailView.get` resolves through `ReceiptPhoto.objects.filter(expense__trip__memberships__user=...)` -> foreign/unknown id is 404 (`test_nonmember_404_on_receipt_detail`). ✓
- **T-04-12** (IDOR on upload): `ReceiptUploadView.post` resolves the expense via `Expense.objects.filter(trip__memberships__user=...)` -> foreign `expense_id` is 404 before any byte, nothing persisted (`test_nonmember_404_on_foreign_upload`). ✓
- **T-04-13** (unauth access): `permission_classes=[IsAuthenticated]` on both -> 401 before resolution (`test_unauthenticated_401`). ✓
- **T-04-14** (public media bypass): `FileResponse` view is the ONLY read path; no `static(MEDIA_URL,...)` route; the serializer exposes only `reverse('receipt-detail')`. ✓
- **T-04-15** (mass-assignment): the service server-sets `uploaded_by`/`status`; the upload view ignores forged form fields (`test_mass_assignment_ignored`). ✓
- **T-04-16** (untracked detach): DELETE -> `detach_receipt` -> `disable()` writes an append-only disable audit (actor + required reason); re-detach 409, no hard delete (`test_detach_softdeletes_and_audits`). ✓
- **T-04-SC** (Pillow transitive): no new package installed in this plan (Pillow pinned in 04-01) -> no `[ASSUMED]/[SUS]` package, no blocking human checkpoint. ✓

No new threat surface beyond the register — the two endpoints are exactly the surface the threat model enumerates.

## User Setup Required

None — `user_setup: []`; v1 receipt storage is the local filesystem / a Docker named volume (no S3 bucket, no secrets).

## Deferred Items

| Category | Item | Why | Tracked |
|----------|------|-----|---------|
| Docker UAT | Real receipt-media volume persistence across `docker compose up`/`down` (upload -> down -> up -> still serves) | Docker daemon absent on the dev Windows host; `docker compose config` validates the file but build/up cannot run locally | Comment block in `docker-compose.yml` (Manual smoke) + carried to the phase HUMAN-UAT doc |

## Next Phase Readiness

- **Phase 04 (receipt-photo-upload) is COMPLETE** — all three plans (04-01 foundation+RED, 04-02 service+serializers, 04-03 views+routes+volume) are executed. RCPT-01 (attach) and RCPT-02 (view) are now observable, membership-gated capabilities; the full 16-test receipt matrix is GREEN and the full backend+domain suite is 435/435.
- **Ready for the phase HUMAN-UAT** (end-of-phase verify mode): the sole manual item is the Docker volume-persistence smoke (deferred above).
- **Ready for Phase 05 (React web)** — the receipt upload + auth-gated serve endpoints exist for the UI to consume — though Phase 05 remains BLOCKED on the external Open Design token handoff (unchanged, pre-existing blocker).
- **No blockers introduced.** `domain/` purity preserved; both import-linter contracts KEPT; OpenAPI schema generates; no new dependency.

## Self-Check: PASSED

- Modified files exist on disk: `backend/apps/expenses/views.py`, `backend/apps/expenses/urls.py`, `docker-compose.yml`, `.gitignore` — all FOUND.
- Task commits exist in `git log`: `1f17ed6` (Task 1), `7d460e7` (Task 2), `f45a11f` (deviation fix) — all FOUND.
- Gates re-confirmed: full suite **435 passed / 0 failed / 0 errors** (JUnit XML parsed); import-linter **2 contracts KEPT, 0 broken**; `spectacular` exits **0**; `reverse('receipt-detail')` -> `/api/receipts/1/` and `reverse('receipt-upload')` -> `/api/expenses/1/receipts/`; `docker compose config` validates with the `media` volume.

---
*Phase: 04-receipt-photo-upload*
*Completed: 2026-05-31*
