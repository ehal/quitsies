---
phase: 03-expense-service-layer-rest-api
plan: 04
subsystem: api
tags: [django, drf, viewset, apiview, settlement, balances, reports, recompute-on-read, idor, guided-setup, decimal, soft-delete, audit, import-linter, jsonb]

# Dependency graph
requires:
  - phase: 03-expense-service-layer-rest-api (plan 03)
    provides: "ExpenseViewSet (the IDOR spine + the 409 carve-out + action-aware get_queryset to mirror), the flat /api/expenses/ router + config/urls.py mount, the cross-trip IDOR test matrix conventions"
  - phase: 03-expense-service-layer-rest-api (plan 02)
    provides: "apps.expenses.services — the SOLE engine importer: compute_trip_balances (recompute-on-read + the A2 settlement fold already built), _build_expense_input / _capture_overlay_snapshot / _overlay_from_snapshot, the atomic+audited lifecycle pattern, _exponent_for / from_minor money serialization"
  - phase: 03-expense-service-layer-rest-api (plan 01)
    provides: "5 ledger models incl. Settlement (SoftDeleteModel), the global DomainValidationError->400 {code} handler, LedgerCursorPagination, the single-engine-importer import-linter contract, expense+settlement factories"
  - phase: 02-backend-foundation
    provides: "create_trip (atomic trip + owner Membership) + validate_overlay (same-trip + single-level acyclic, OVERLAY_INVALID); TripScopedQuerysetMixin + IsTripMember; the membership-scoped _scoped_trip resolver; explicit-fields/read-only serializer discipline; cookie-JWT auth (IsAuthenticated -> 401)"
  - phase: 01-calculation-engine
    provides: "compute_expense_breakdown.per_payer_charge (rolled-up charge per payer, for spend-by-payer); domain.errors stable codes (the shared seam)"
provides:
  - "SettlementViewSet — create (same-trip payer guard CR-01) / cursor history (active+disabled flagged) / soft-delete (reason -> 409 re-disable) / restore; SETTLE-01/02 reduces the balance edge end-to-end"
  - "BalancesView(APIView) — GET /api/trips/{id}/balances/ recomputes who-owes-whom from the active ledger on EVERY read (folds the per-expense overlay snapshot + active settlements), money as decimal strings"
  - "ReportsView(APIView) + compute_trip_reports — GET /api/trips/{id}/reports/ returns by_category (summed Decimal totals) + by_payer (rolled-up per-payer charge) from the active ledger (disabled excluded)"
  - "TripSetupView(APIView) + setup_trip — POST /api/trips/setup/ atomically creates trip + persons + payer overlay + currency + the three default categories (Food alcohol-capable); invited registered users get a Membership (MEMBER-02); a chain overlay -> 400 rollback"
  - "The settlement/balances/reports/setup IDOR + cross-trip-reference + mass-assignment test matrices + the deferred postgres jsonb-fidelity test for overlay_snapshot"
affects: [04-receipts, 05-react-web]

# Tech tracking
tech-stack:
  added: []  # zero new packages (uses the existing Phase-2/3 stack)
  patterns:
    - "Nested singleton reads as APIView (not router): BalancesView/ReportsView resolve the trip membership-scoped from a trip_id URL kwarg (get_object_or_404 over Trip.objects.filter(memberships__user=request.user)) so a non-member 404s the singleton — the IDOR guarantee on the nested read (T-03-17)"
    - "Settlement lifecycle mirrors the expense lifecycle: create_settlement/disable_settlement(re-disable 409)/restore_settlement, persistence+audit ONLY — the balance maths (A2 sign) lives unchanged in compute_trip_balances, and a disabled settlement drops out automatically (objects manager = ACTIVE only)"
    - "Reports money stays exact: by_category SUMS stored Decimal major-unit totals (Decimal->str, no minor-unit round-trip for a plain sum, no float); by_payer accumulates the rolled-up per_payer_charge in INTEGER minor units then from_minor->str"
    - "Guided setup is a CREATE-new-trip APIView with permission_classes=[IsAuthenticated] ONLY (not IsTripMember — there is no pre-existing trip to be a member of); the new trip's owner Membership comes from create_trip inside the atomic setup_trip"
    - "The 409 carve-out hoisted to a module-level _conflict_or_reraise shared by ExpenseViewSet + SettlementViewSet (was a staticmethod on ExpenseViewSet) — the soft-delete/restore guard codes (ALREADY_DISABLED/NOT_DISABLED) map to 409, every other DomainValidationError re-raised to the global 400 handler"

key-files:
  created:
    - tests/backend/test_settlements_api.py
    - tests/backend/test_balances_reports_api.py
    - tests/backend/test_trip_setup_api.py
    - tests/backend/test_overlay_snapshot_jsonb.py
  modified:
    - backend/apps/expenses/services.py
    - backend/apps/expenses/serializers.py
    - backend/apps/expenses/views.py
    - backend/apps/expenses/urls.py
    - backend/config/urls.py

key-decisions:
  - "BalancesView/ReportsView are APIView singletons mounted at nested path()s with a trip_id kwarg (not router actions) — the trip is resolved through the user's memberships so the nested read 404s a non-member; compute_trip_balances/compute_trip_reports are returned directly (the SPA reads them as-is, money as decimal strings)"
  - "SettlementSerializer is a ModelSerializer with explicit fields; from_payer/to_payer are PrimaryKeyRelatedField (resolve to Person instances), and validate() asserts both belong to the scoped trip (CR-01/T-03-18) + from_payer != to_payer — a cross-trip payer or a self-transfer is a clean 400, never a persisted bad row"
  - "setup_trip reuses create_trip + validate_overlay verbatim (never reimplemented): a two-pass person create (first persist, then wire+validate settled_by by index) inside one @transaction.atomic, so a chain/cross-trip overlay raises OVERLAY_INVALID and rolls the WHOLE setup back; the three default categories (Food=True, Store/Excursion=False) are seeded last"
  - "Settlement restore included for parity (Open Question 3: create+soft-delete+restore) — restore_settlement mirrors restore_expense (action=enable audit, restore-of-active -> NOT_DISABLED 409)"

patterns-established:
  - "Recompute-on-read IDOR singleton: GET /api/trips/{id}/balances|reports/ — membership-scoped trip resolution 404s a non-member (T-03-17); 401 unauth; the active-ledger fold/aggregation is the single source of truth (no stored mutable column)"
  - "Settlement end-to-end edge proof: build 'A owes B X' via an expense, POST 'A paid B X' -> the A<->B edge clears; over-settle flips the edge (A2); soft-delete re-opens it (CC-67); all asserted on decimal-string amounts (CC-38)"
  - "Guided-setup rollback proof: a chain overlay (C->B->A) returns 400 OVERLAY_INVALID with Trip/Person counts unchanged (the atomic rollback persisted nothing)"
  - "MEMBER-02 invited-user proof: an invited registered user becomes a role=member Membership via setup and can then reach the trip's scoped surface (200 on balances)"

requirements-completed: [SETTLE-01, SETTLE-02, RPT-01, RPT-02, TRIP-02, MEMBER-02]

# Metrics
duration: 39min
completed: 2026-05-31
---

# Phase 3 Plan 04: Settlements, Balances, Reports & Guided Setup Summary

**Closed the remaining Phase-3 surface — the Settlement lifecycle (create/history/soft-delete/restore) that reduces the balance edge end-to-end, the recompute-on-read `/balances/` and `/reports/` (by-category + by-payer) singletons that fold the active ledger fresh on every read, and the atomic `/trips/setup/` guided endpoint that builds a trip + participants + payer overlay + currency + the three default categories in one call — all IDOR-scoped, money as decimal strings, views provably not importing the engine.**

## Performance

- **Duration:** ~39 min
- **Started:** 2026-05-31T06:50Z
- **Completed:** 2026-05-31T07:29Z
- **Tasks:** 3
- **Files modified:** 9 (4 created tests, 5 modified)

## Accomplishments
- **Settle-up shipped end-to-end (SETTLE-01/02, Success-4)** — `POST /api/settlements/` records "A paid B X" (same-trip payer guard CR-01), it appears in the cursor history (active + disabled flagged), and `GET /api/trips/{id}/balances/` shows the A<->B edge CLEARED. The full lifecycle holds: an over-settle FLIPS the edge (the A2 sign), a `DELETE` (reason required) soft-deletes it so it contributes 0 and the edge RE-OPENS (CC-67), a re-`DELETE` is a 409, and `restore` re-enables it. The balance maths was already built in Wave 2 — this plan added only the persistence/audit lifecycle + the API surface.
- **Recompute-on-read balances + reports (Success-2, RPT-01/02, Success-5)** — `GET /api/trips/{id}/balances/` recomputes who-owes-whom from the ACTIVE ledger on EVERY read (no stored mutable column), folding each expense's FROZEN overlay snapshot + active settlements; `GET /api/trips/{id}/reports/` returns `by_category` (summed stored Decimal totals) and `by_payer` (the rolled-up per-payer charge), both excluding soft-deleted expenses. A soft-deleted expense drops out of every aggregation; money is decimal strings throughout (no `float(` in the reports code — grep-verified).
- **Guided trip-setup atomic (TRIP-02 + MEMBER-02, Success-5)** — `POST /api/trips/setup/` creates the trip (owner = requester), its participant Persons with the payer overlay wired by index, the currency, and EXACTLY the three default categories (Food `supports_alcohol=True`; Store/Excursion `False`) in one `@transaction.atomic`. It reuses `create_trip` + `validate_overlay` verbatim, so a chain/cross-trip overlay raises `OVERLAY_INVALID` -> 400 and rolls the WHOLE setup back (Trip/Person counts unchanged); an invited registered user becomes a `role=member` Membership and can then reach the trip.
- **The IDOR + cross-trip + mass-assignment matrices are green on the new surface** (block_on: high) — a non-member gets `[]` on the settlement list, `404` on settlement detail/DELETE/restore and on the balances/reports singletons, `401` unauth on every route; a cross-trip `from_payer`/`to_payer` is `400`; a self-transfer is `400`; forged `created_by`/`status` are ignored.
- **The architecture invariant held** — the views/serializers do NOT import the domain engine (they call `services.*` + `domain.errors`, the shared seam); `import-linter` reports BOTH `domain purity` and `only expenses.services imports the engine` KEPT. Full backend suite **170 passed**; domain+backend combined **263 passed**; `makemigrations --check` exit 0. The deferred `@pytest.mark.postgres` overlay-snapshot jsonb-fidelity test is added (runs green on sqlite-fast too; exercised against Postgres at milestone close).

## Task Commits

Each task was committed atomically (local-only, never pushed):

1. **Task 1: Settlement lifecycle (create/history/soft-delete/restore) + recompute-on-read balances endpoint** — `88c6920` (feat)
2. **Task 2: Spend reports (by-category + by-payer) + ReportsView + jsonb fidelity test** — `ed8c6bf` (feat)
3. **Task 3: Guided trip-setup endpoint (TRIP-02) + default-category seeding** — `19d4b67` (feat)

_Note: TDD tasks 1-3 were each committed as a single `feat` commit (implementation + its test slice together, each green at its commit) — the 03-01/02/03 convention. The Task-3 `config/urls.py` routing fix (a Rule-3 blocking deviation) is folded into the Task-3 commit because it is what makes the `trips/setup/` POST reachable at all._

## Files Created/Modified
- `backend/apps/expenses/services.py` — added `create_settlement`/`disable_settlement`/`restore_settlement` (the settlement lifecycle, mirroring the expense lifecycle; the A2 fold in `compute_trip_balances` already drops disabled settlements), `compute_trip_reports` (by_category Decimal-sum + by_payer rolled-up-charge accumulation in minor units), and `setup_trip` (two-pass atomic trip+persons+overlay+categories, reusing `create_trip`+`validate_overlay`). New imports: `Category/Membership/Person` (trips.models), `create_trip/validate_overlay` (trips.services), `Settlement` (.models), `Decimal`.
- `backend/apps/expenses/serializers.py` — `SettlementSerializer` (explicit fields; `trip`/`status`/`created_by` read-only; `validate()` = same-trip `from_payer`/`to_payer` CR-01 + distinct) and `TripSetupSerializer`/`_SetupParticipantField` (name + currency allowlist mirroring `TripSerializer` + participants with optional `user`/`settled_by_index`; range/self-pointer/non-empty guards).
- `backend/apps/expenses/views.py` — `SettlementViewSet` (mirrors `ExpenseViewSet`: IDOR spine, `all_objects` for list/restore/destroy, create -> `create_settlement`, destroy -> `disable_settlement` 409 guard, `@action restore`), `BalancesView`/`ReportsView` (APIView singletons, membership-scoped trip from `trip_id` kwarg), `TripSetupView` (APIView, `[IsAuthenticated]` only, POST -> `setup_trip`). Hoisted `_conflict_or_reraise` to module level (shared by both viewsets).
- `backend/apps/expenses/urls.py` — registered the `settlements` router route + appended the nested `trips/setup/`, `trips/<int:trip_id>/balances/`, `trips/<int:trip_id>/reports/` paths.
- `backend/config/urls.py` — mounted `apps.expenses.urls` BEFORE `apps.trips.urls` (the Rule-3 routing fix below).
- `tests/backend/test_settlements_api.py` — 13 tests: settlement clears/over-settles/re-opens the edge end-to-end, recompute-on-read after settlement + expense soft-delete, soft-delete + 409 + restore lifecycle, delete-requires-reason 400, IDOR ([]/404/401), cross-trip payer 400, self-settle 400, mass-assignment ignored.
- `tests/backend/test_balances_reports_api.py` — 7 tests: by_category sum + softdelete-excluded, by_payer rolled-up charge + softdelete-excluded, reports IDOR 404/401, money-as-string, the UNMARKED pure overlay capture/restore round-trip (CC-23).
- `tests/backend/test_overlay_snapshot_jsonb.py` — 1 `@pytest.mark.postgres` test: the byte-faithful jsonb round-trip proof for `Expense.overlay_snapshot` (array-of-pairs avoids the int-vs-str-key trap, Pitfall 6).
- `tests/backend/test_trip_setup_api.py` — 9 tests: atomic create (trip+persons+overlay+categories), exactly-three default categories with correct `supports_alcohol`, currency default, chain-overlay -> 400 OVERLAY_INVALID + full rollback, out-of-range index 400, blank-name 400, invited user gets Membership + can reach the trip, unauth 401, empty-participants 400.

## Decisions Made
- **Singletons as `APIView` at nested `path()`s** — `BalancesView`/`ReportsView` resolve the trip membership-scoped from the `trip_id` kwarg (`get_object_or_404(Trip.objects.filter(memberships__user=request.user))`), so a non-member 404s the singleton (T-03-17) and the response is `compute_trip_balances`/`compute_trip_reports` returned directly as decimal strings.
- **`SettlementSerializer.validate()` owns the same-trip guard** — `from_payer`/`to_payer` resolve to `Person` instances (default `PrimaryKeyRelatedField`); the cross-trip membership of those instances is asserted here (CR-01/T-03-18), plus `from_payer != to_payer`. Arithmetic (the A2 sign, the fold) stays in `compute_trip_balances`.
- **`by_category` sums stored Decimal totals directly** — these are stored major-unit values, not split results, so a plain `Decimal` sum serialized as a string is exact with no minor-unit round-trip needed; `by_payer` does go through integer minor units because it accumulates per-expense rolled-up charges.
- **`setup_trip` is a two-pass atomic build** — first persist all Persons (so indices resolve), then wire each `settled_by` by index and `validate_overlay` it (a chain raises and rolls back), grant invited users a Membership, and seed the three default categories last; reuses `create_trip` for the trip + owner Membership.
- **`_conflict_or_reraise` hoisted to module level** — the 409 carve-out is identical for expenses and settlements, so it became one shared module-level function (removing the `ExpenseViewSet` staticmethod) rather than duplicating the logic on `SettlementViewSet`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `POST /api/trips/setup/` 405'd — the trips router's `trips/<pk>/` detail route captured `pk="setup"`**
- **Found during:** Task 3 (running the guided-setup test suite — every setup POST returned `405 Method Not Allowed`)
- **Issue:** `config/urls.py` mounted `apps.trips.urls` BEFORE `apps.expenses.urls`, both at `api/`. The trips `DefaultRouter` generates `^trips/(?P<pk>[^/.]+)/$` for the `TripViewSet` detail route, whose `pk` pattern matches the literal segment `setup` — so Django resolved `trips/setup/` to the TripViewSet detail route (which has no `post`), returning 405 before my explicit `path("trips/setup/", ...)` was ever reached. The plan assumed `trips/setup/` would route to `TripSetupView`, so the must-have (guided setup creates a trip) was unmeetable as written.
- **Fix:** Mounted `apps.expenses.urls` BEFORE `apps.trips.urls` in `config/urls.py` so the EXPLICIT literal `trips/setup/` route (and the `<int:trip_id>` nested singletons) resolve first. The collision is single-segment-only: `trips/<id>/balances|reports/` are multi-segment and never match the trips router's single-segment `trips/<pk>/$`; the trips `trips/` (list) and `trips/<pk>/` (detail, non-`setup`) routes still resolve via the trips include. Documented inline in `config/urls.py`.
- **Files modified:** `backend/config/urls.py`
- **Verification:** All 9 `test_trip_setup_api.py` tests pass; the trips/persons surface is unaffected (`test_isolation.py` + `test_person_write_api.py` = 21 tests still green; full backend suite 170 passed).
- **Committed in:** `19d4b67` (Task 3 commit)

---

**Total deviations:** 1 auto-fixed (Rule 3 - blocking routing collision).
**Impact on plan:** A mechanical URL-ordering correction that makes the plan's own intent (a reachable `trips/setup/` POST) actually hold; the URL shape, the view, the service, the response, and the security matrix are exactly as planned. No scope creep — the explicit-route-first ordering is the standard Django remedy for a router-vs-literal collision, and the trips surface is provably unaffected.

## Issues Encountered
- **Validating the settlement edge math against an assumed fixture** — the helper builds "A owes B exactly X" via a single B-paid bill both ate (so A's share rolls up to A and B is the sole creditor -> one A->B edge of total/2); the over-settle and soft-delete-reopen assertions were verified empirically green on the first run, confirming the A2 sign + CC-67 re-open behaviour the Wave-2 fold already established.
- **Background full-suite output buffering** — `pytest -q` buffers its progress dots, so the backgrounded full-suite runs showed no interim content; the definitive green (170 passed) was confirmed by re-running the suite in the foreground. No impact on correctness.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- **Phase 3 is COMPLETE** — all five Phase-3 success criteria are met across Plans 01-04: the composite expense create + CC-rejection matrix (Success-1, Plan 03), recompute-on-read balances (Success-2, this plan), edit/soft-delete/restore (Success-3, Plan 03), settle-up reducing the edge (Success-4, this plan), and cursor history + breakdowns + spend reports + guided setup (Success-5, Plans 03-04).
- **Phase 4 (receipts)** attaches an optional photo per expense via a separate `multipart/form-data` endpoint — the expense + settlement surfaces, the trip-scoped IDOR spine, and the audit/soft-delete primitives are all in place; receipts are additive and isolatable.
- **Phase 5 (React web)** has the full read contract it consumes: `GET /api/trips/{id}/balances/` (`{per_payer, edges}`), `GET /api/trips/{id}/reports/` (`{by_category, by_payer}`), `POST /api/trips/setup/` (the guided survey), and `/api/settlements/` (the settle-up entry) — all money as decimal strings, all IDOR-scoped. The `status` flag on the read serializers drives the disabled-row history UI.
- **Carried open concern (unchanged):** the `@pytest.mark.postgres` overlay-snapshot jsonb-fidelity test (and the audit before/after jsonb test) must be run against the Docker/CI Postgres before milestone close (03-VALIDATION Manual-Only Verifications) — both pass on sqlite-fast and the array-of-pairs shape is designed to round-trip jsonb byte-faithfully (Pitfall 6).

## Self-Check: PASSED

All created files exist on disk (4 test files + SUMMARY), all three task commits (`88c6920`, `ed8c6bf`, `19d4b67`) are present in git history, and the key artifacts are verifiable (`class BalancesView`, `def setup_trip`, the `pytest.mark.postgres` marker). Both import-linter contracts KEPT; `makemigrations --check` clean; full backend suite 170 passed; domain+backend 263 passed.

---
*Phase: 03-expense-service-layer-rest-api*
*Completed: 2026-05-31*
