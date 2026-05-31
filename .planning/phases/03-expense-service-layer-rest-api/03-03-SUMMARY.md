---
phase: 03-expense-service-layer-rest-api
plan: 03
subsystem: api
tags: [django, drf, viewset, serializer, idor, cursor-pagination, idempotency, decimal, soft-delete, audit, import-linter]

# Dependency graph
requires:
  - phase: 03-expense-service-layer-rest-api (plan 02)
    provides: "apps.expenses.services — create_expense/edit_expense/disable_expense/restore_expense/_serialize_expense_result/compute_trip_balances (the sole engine importer, atomic + audited, race-safe idempotency, CC-23 frozen overlay snapshot)"
  - phase: 03-expense-service-layer-rest-api (plan 01)
    provides: "5 ledger models, the global DomainValidationError->400 {code,detail} handler, LedgerCursorPagination, single-engine-importer import-linter contract, expense factories"
  - phase: 02-backend-foundation
    provides: "TripScopedQuerysetMixin (list-scope IDOR) + IsTripMember (detail/write); _scoped_trip cached membership-checked resolver; explicit-fields/read-only serializer discipline; create_trip; cookie-JWT auth (IsAuthenticated -> 401)"
  - phase: 01-calculation-engine
    provides: "domain.errors stable codes (the rejection-matrix contract) — imported as the shared seam, never the engine modules"
provides:
  - "ExpenseWriteSerializer — flat composite (plain Serializer): shape/types + same-trip ids (CR-01) + alcohol-coherence + a NEGATIVE_TOTAL boundary guard; NO arithmetic (engine's job)"
  - "ExpenseReadSerializer — explicit fields, trip/created_by/status read-only, status exposed for the history flag, money as strings"
  - "ExpenseViewSet — thin composite POST (create_expense), cursor history over active+disabled (flagged), per-payer breakdown detail, edit (audited), soft-delete (DELETE+reason), restore (@action), re-disable/restore-active -> 409"
  - "/api/expenses/ flat router surface (mounted in config/urls.py)"
  - "The expense IDOR + cross-trip-reference + mass-assignment + CC-rejection API test matrices"
affects: [03-04-balances-history-reports, 04-receipts, 05-react-web]

# Tech tracking
tech-stack:
  added: []  # zero new packages (uses the existing Phase-2/3 stack)
  patterns:
    - "Thin view -> fat service: the view resolves the membership-scoped trip, validates shape/ids/coherence, then hands **validated_data to create_expense/edit_expense; ALL arithmetic + persistence + audit live in the service"
    - "The view never imports the domain engine — it calls services.* (incl. the module-level _serialize_expense_result, which owns the engine call); single-engine-importer stays KEPT"
    - "Validation split locked: serializer = shape/types + same-trip ids (CR-01) + alcohol-coherence + negative-total boundary guard; engine = arithmetic (Σpayments==total, alcohol/drinker, …) surfaced as 400 {code,detail} by the global handler"
    - "Action-aware manager selection in get_queryset: list/restore/destroy use all_objects (must resolve disabled rows); retrieve/update use objects (active) — membership-scoped in every branch so IDOR holds regardless of manager"
    - "409 carve-out: the soft-delete/restore guard codes (ALREADY_DISABLED/NOT_DISABLED) are caught in the view and returned as 409; every OTHER DomainValidationError is re-raised to the global 400 handler (the view never swallows a non-conflict error)"

key-files:
  created:
    - backend/apps/expenses/serializers.py
    - backend/apps/expenses/views.py
    - backend/apps/expenses/urls.py
    - tests/backend/test_expenses_api.py
    - tests/backend/test_expenses_idor.py
  modified:
    - backend/config/urls.py

key-decisions:
  - "Composite create overrides create() (not perform_create): the flat ExpenseWriteSerializer is NOT a ModelSerializer, so the view validates it then calls create_expense and returns the service's {expense,breakdown,balances} dict directly as 201"
  - "Category id -> instance resolved in the view (_service_kwargs): the serializer carries category as an int (already validated same-trip); the service expects a Category instance, so the view resolves it from the scoped trip's categories"
  - "Edit is a full composite replace for both PUT and PATCH: edit_expense hard-replaces child rows and requires the full composite + a reason, so partial_update delegates to the same full-validate update() path (a PATCH is not a sparse field update here)"
  - "get_queryset uses all_objects for list/restore/destroy (Rule 1 fix): with objects-only, restore — which by definition targets a disabled expense — would 404 before the service ran, and a re-disable would 404 instead of returning the CC-71 409; membership scoping in every branch keeps IDOR intact"
  - "NEGATIVE_TOTAL guarded in the serializer (Rule 1/2 fix): a negative total persisted FIRST in create_expense (persist-then-validate) and tripped the model's ck_expense_total_nonneg DB CHECK, surfacing as an unhandled 500 + stack-trace leak (T-03-01) before the engine's NEGATIVE_TOTAL guard ran; the serializer raises DomainValidationError(NEGATIVE_TOTAL) for a uniform clean 400 {code}"

patterns-established:
  - "_scoped_trip copied verbatim incl. self._scoped_trip_cache: trip resolved from payload OR query param, membership-checked, 404s a foreign/missing trip before any insert; one membership query per request despite get_serializer_context + create both calling it"
  - "Rejection-matrix test shape: each engine code asserted as resp.json()['code'] == '<EXACT_CODE>' (never a string-matched message) AND Expense.all_objects.filter(trip=).count() unchanged (atomic rollback proven)"
  - "money_is_string (CC-38): assert isinstance(...,str) on expense.total + every breakdown amount + every balances per_payer/edges amount — the wire never carries a money number"
  - "Expense IDOR matrix: non-member [] on list (object perms don't cover lists), 404 on detail/PATCH/DELETE/restore + on foreign create, 401 unauth on every route, cross-trip payer/person/category 400 (nothing persisted), forged created_by/status ignored"

requirements-completed: [EXP-01, EXP-03, EXP-04, FOOD-01, FOOD-02, FOOD-03, FOOD-04, PAY-01, PAY-02, AUDIT-01, AUDIT-02, MEMBER-02]

# Metrics
duration: 14min
completed: 2026-05-31
---

# Phase 3 Plan 03: Expense REST API (Composite Surface) Summary

**A thin `/api/expenses/` DRF surface over the Wave-2 service — a guided composite POST that returns the engine-computed split + balances as decimal strings, cursor history over active+disabled (flagged), per-payer breakdown detail, edit/soft-delete/restore with a 409 re-disable guard, every engine rejection surfaced as a 400 `{code}`, and the cross-trip IDOR matrix green on list + detail — with the views provably NOT importing the engine.**

## Performance

- **Duration:** ~14 min
- **Started:** 2026-05-31T06:34:25Z
- **Completed:** 2026-05-31T06:48:42Z
- **Tasks:** 3
- **Files modified:** 6 (5 created, 1 modified)

## Accomplishments
- **The user-observable expense capability shipped** — one composite `POST /api/expenses/` (a flat `ExpenseWriteSerializer` + the `create_expense` service, NOT writable-nested) creates an expense with category/date/total/participations/alcohol/payments and returns the engine-computed `{expense, breakdown, balances}` (money as decimal strings, CC-38). Phase 5 (React) consumes exactly this shape.
- **Every engine rejection is a 400 `{code, detail}` with the EXACT code, and nothing persists** — the full CC-rejection matrix (`PAYMENTS_SUM_MISMATCH`, `PAYMENT_AMOUNT_NOT_POSITIVE`, `ALCOHOL_REQUIRES_DRINKER`, `ALCOHOL_EXCEEDS_TOTAL`, `NO_PARTICIPANTS`, `FOOD_REQUIRES_EATER`, `NEGATIVE_TOTAL`, `ALCOHOL_LINE_INVALID`, `AMBIGUOUS_MULTI_PAYER_NETTING`) each asserts `resp.json()["code"]` AND an unchanged `all_objects` count (atomic rollback proven). The view carries NO `try/except` for arithmetic — the Plan-01 global handler maps it.
- **Cursor history + breakdown detail + lifecycle** — `GET /api/expenses/?trip=` is cursor-paginated over `all_objects` (active + disabled rows flagged via `status`); `GET /api/expenses/{id}/` returns the full `per_individual`/`per_payer_charge`/`per_payer_balance` breakdown; `PATCH`/`PUT` edits (audited), `DELETE` soft-deletes with a required reason, `POST /{id}/restore/` re-enables, and a re-`DELETE` of a disabled expense returns 409 (CC-71).
- **The IDOR + cross-trip-reference matrix is green on the expense surface** (the highest-value security domain, block_on: high) — a non-member gets `[]` on the list (object perms don't cover lists — Pitfall 10) and `404` on detail/PATCH/DELETE/restore + on a foreign create; unauth is `401` on every route; a cross-trip `payer`/`person`/`category` reference is `400` (nothing persisted); forged `created_by`/`status` are ignored. Any trip MEMBER (not just the owner) can add/edit (MEMBER-02).
- **The architecture invariant held under test** — the views/serializers do NOT import the domain engine (they call `services.*` + `domain.errors`, the shared seam); `import-linter` reports BOTH `domain purity` and `only expenses.services imports the engine` KEPT. Full backend suite **140 passed**, `makemigrations --check` exit 0.

## Task Commits

Each task was committed atomically (local-only, never pushed):

1. **Task 1: ExpenseWriteSerializer (flat composite) + ExpenseReadSerializer (status flag) + same-trip/alcohol-coherence validation** — `f5a5dff` (feat)
2. **Task 2: ExpenseViewSet (composite create, cursor history, breakdown detail, edit/disable/restore) + urls** — `e37fa54` (feat)
3. **Task 3: API CC-rejection matrix (9 codes -> 400 {code}) + money-as-string + idempotency replay + IDOR matrix** — `6cd1660` (feat)

_Note: TDD tasks 1-2 were committed as single feat commits (implementation + their shared test slice together, each green at its commit) — the 03-01/03-02 convention. Task 3 is test-led with the one serializer NEGATIVE_TOTAL guard folded into its commit (the guard is what makes the negative-total rejection test pass cleanly)._

## Files Created/Modified
- `backend/apps/expenses/serializers.py` — `ExpenseWriteSerializer` (plain `Serializer` + `_ParticipationField`/`_AlcoholLineField`/`_PaymentField`; `validate()` = same-trip `category`/`person`/`payer` guard (CR-01) + alcohol-coherence (Pitfall 4b); `validate_total` = NEGATIVE_TOTAL boundary guard; NO arithmetic) + `ExpenseReadSerializer` (explicit fields, `trip`/`created_by`/`status` read-only, `status` exposed, money as strings).
- `backend/apps/expenses/views.py` — `ExpenseViewSet(TripScopedQuerysetMixin, ModelViewSet)`: `[IsAuthenticated, IsTripMember]` + `LedgerCursorPagination`; cached membership-checked `_scoped_trip`; `create()` -> `create_expense` (idempotency from header); `retrieve()` -> `_serialize_expense_result`; `update()`/`partial_update()` -> `edit_expense`; `destroy()` -> `disable_expense`; `@action restore` -> `restore_expense`; `_conflict_or_reraise` maps `ALREADY_DISABLED`/`NOT_DISABLED` -> 409 and re-raises everything else to the 400 handler; action-aware `get_queryset` (all_objects for list/restore/destroy, objects otherwise, membership-scoped in every branch).
- `backend/apps/expenses/urls.py` — `DefaultRouter` registering `/api/expenses/` (flat routes, Pitfall 8).
- `backend/config/urls.py` — added `path("api/", include("apps.expenses.urls"))` after the trips mount.
- `tests/backend/test_expenses_api.py` — 24 tests: serializer (valid/alcohol-default/cross-trip×3/alcohol-on-nonalcohol/no-arithmetic), endpoints (composite create + alcohol split, cursor history active+disabled flagged, breakdown detail, edit/disable/restore lifecycle + re-disable 409, edit-requires-reason 400, MEMBER-02), the 9-code CC-rejection matrix, `money_is_string`, 2 idempotency tests.
- `tests/backend/test_expenses_idor.py` — 11 tests: member-sees-own positive control, non-member `[]`/404/foreign-create-404, unauth 401 (every route), cross-trip payer/person/category 400, mass-assignment ignored.

## Decisions Made
- **Composite create overrides `create()`** (not `perform_create`) — the flat write serializer is not a `ModelSerializer`, so the view validates it, calls `create_expense`, and returns the service's `{expense, breakdown, balances}` dict directly as the 201 body (the SPA reads it as-is).
- **Category id → instance in the view** — `_service_kwargs` resolves `validated_data["category"]` (an int, already validated same-trip by the serializer) to a `Category` instance from the scoped trip, because `create_expense`/`edit_expense` assign `category=` an instance.
- **Edit is a full composite replace for PUT and PATCH** — `edit_expense` hard-replaces child rows and requires the full composite + a reason; `partial_update` delegates to the same full-validate `update()` path (a PATCH here is not a sparse field update).
- **`_serialize_expense_result` reused for the detail body** — keeps the view thin (no engine import) and gives the detail endpoint the identical `{expense, breakdown, balances}` shape as create, money as decimal strings.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug / Rule 2 - Missing Critical] NEGATIVE_TOTAL surfaced as an unhandled 500 (stack-trace leak) instead of a clean 400**
- **Found during:** Task 3 (wiring the CC-rejection matrix — empirically probing each code's live status)
- **Issue:** `create_expense` is persist-then-validate inside `transaction.atomic()` (a Wave-2 intentional design). A negative `total` therefore reaches `Expense.objects.create(total=...)` FIRST and trips the model's `ck_expense_total_nonneg` DB CHECK, raising `sqlite3.IntegrityError` — which is NOT a `DomainValidationError`, so the global handler passes it through to the DRF default as an **unhandled 500 with a stack-trace leak (T-03-01)** BEFORE the engine's own `NEGATIVE_TOTAL` guard could ever run. The plan's must-have ("negative total → 400 {code}") and the rejection-matrix acceptance criterion would have been unmeetable.
- **Fix:** Added `validate_total` to `ExpenseWriteSerializer` raising `DomainValidationError(NEGATIVE_TOTAL, …)` at the HTTP boundary (a pure FIELD-domain / data-quality guard — the same class as the blank-name guard, NOT engine arithmetic that needs resolved components). The global handler catches it from `is_valid(raise_exception=True)` and emits the SAME uniform `{code, detail}` 400 the engine path produces, keeping the matrix's `resp.json()["code"]` assertion uniform. This is defense-in-depth (serializer 400 / DB CHECK / engine guard all enforce `total >= 0`), not arithmetic duplication.
- **Files modified:** `backend/apps/expenses/serializers.py`
- **Verification:** A live POST with `total: "-30.00"` returns `400 {"code": "NEGATIVE_TOTAL", ...}` (probed); the `test_reject_negative_total` matrix test passes; `import-linter` both contracts still KEPT (the serializer imports `domain.errors`, the shared seam — never an engine module).
- **Committed in:** `6cd1660` (Task 3 commit)

**2. [Rule 1 - Bug] `restore` / re-disable unreachable: the active-only scoped queryset 404'd disabled rows before the service could run**
- **Found during:** Task 2 (the edit/disable/restore lifecycle test — re-DELETE returned 404, not 409)
- **Issue:** The plan's `get_queryset` sketch used `Expense.objects` (active-only) for every non-list action. But `restore` operates BY DEFINITION on a *disabled* expense, and a re-`DELETE` (to exercise the CC-71 409 guard) also targets a disabled expense — both `get_object()` calls 404'd before `restore_expense`/`disable_expense` ever ran, making restore permanently unreachable and a re-disable return 404 instead of 409.
- **Fix:** `get_queryset` selects `all_objects` for the `list`/`restore`/`destroy` actions (they must resolve a disabled row — the history flag, the restore target, the re-disable guard) and the default `objects` (active) for `retrieve`/`update`. Membership scoping (`filter(trip__memberships__user=...)`) is applied in EVERY branch, so the `all_objects` branch never widens visibility beyond the user's own trips — the IDOR guarantee holds regardless of manager (proven by the IDOR matrix: a non-member still gets 404 on restore/DELETE of a foreign disabled expense).
- **Files modified:** `backend/apps/expenses/views.py`
- **Verification:** `test_edit_disable_restore_lifecycle` (restore re-enables, re-DELETE -> 409) passes; `test_nonmember_404_on_detail_and_writes` (incl. restore) confirms the membership scope still 404s a non-member on the all_objects actions.

---

**Total deviations:** 2 auto-fixed (Deviation 1: bug + missing-critical security; Deviation 2: bug).
**Impact on plan:** Both are mechanical corrections that make the plan's own stated intent actually hold at the HTTP layer (a clean 400 for a negative total rather than a 500 leak; a reachable restore + a real 409 re-disable guard). No scope creep — the endpoint surface, the service calls, the validation split, the response shapes, and the security matrix are exactly as planned. The plan explicitly sanctioned both the 409-in-view mapping and using `all_objects` for the history; Deviation 2 extends `all_objects` to restore/destroy for the same reason the plan applied it to list.

## Issues Encountered
- **Empirically probing engine-code status before asserting** — rather than assume each rejection's HTTP status, a throwaway pytest probe confirmed `PAYMENT_AMOUNT_NOT_POSITIVE` (zero line) and `AMBIGUOUS_MULTI_PAYER_NETTING` (4 eaters, 2×50 payers) both produce clean 400s, and surfaced the NEGATIVE_TOTAL 500 (Deviation 1). The probe file was removed before committing.
- **Terminal capture of the long full-suite run** — the full backend suite (~2m20s) was run in the background and its exit code + summary line read from the output file (140 passed, both contracts KEPT). No impact on correctness.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- **Wave 4 (03-04 balances/history/reports)** can now mount the nested singleton reads (`/api/trips/{id}/balances|reports/`) using the same `TripScopedQuerysetMixin`/`IsTripMember` spine and `compute_trip_balances(trip)` (already returns `{per_payer, edges}` decimal strings); the `/api/expenses/` history list + breakdown detail established here are the per-expense reads it complements. The flat-router convention is settled (Pitfall 8 / Open Question 2); 04 adds the nested singletons.
- **Phase 5 (React web)** has the exact composite-POST request body + the `{expense, breakdown, balances}` response (money as strings) it consumes; the `status` flag on the read serializer drives the disabled-row history UI.
- **Carried open concern (unchanged):** the per-expense `overlay_snapshot` JSONB round-trip fidelity still needs a `@pytest.mark.postgres` test in a later wave (Postgres `jsonb` int-vs-str-key) — the pure capture/restore logic is covered unmarked on sqlite-fast (CC-23 proven in 03-02), and this plan adds no new JSONB surface.

## Self-Check: PASSED

---
*Phase: 03-expense-service-layer-rest-api*
*Completed: 2026-05-31*
