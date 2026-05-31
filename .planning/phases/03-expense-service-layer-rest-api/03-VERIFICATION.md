---
phase: 03-expense-service-layer-rest-api
verified: 2026-05-31T00:00:00Z
status: human_needed
score: 5/5 must-haves verified
overrides_applied: 0
human_verification:
  - test: "Run the @pytest.mark.postgres test: python -m pytest tests/backend/test_overlay_snapshot_jsonb.py -v (requires Docker with Postgres)"
    expected: "test_overlay_snapshot_jsonb_round_trip passes — stored Expense.overlay_snapshot round-trips through Postgres jsonb byte-faithfully; all ids are ints, not str-coerced keys"
    why_human: "No Postgres daemon locally (CLAUDE.md). The sqlite-fast pure-logic round-trip test (in test_balances_reports_api.py) runs and passes; only the DB-wire fidelity path is deferred."
  - test: "Run the full Docker Compose smoke: docker compose up, hit POST /api/trips/setup/ + POST /api/expenses/ + GET /api/trips/{id}/balances/ from curl"
    expected: "Endpoints return 201/200 with money as decimal strings; migrations apply cleanly against Postgres 16; no 500s"
    why_human: "Docker daemon not running locally (CLAUDE.md). All automated tests pass on sqlite-fast; Postgres-specific constraints (jsonb, CHECK) need the real DB."
---

# Phase 3: Expense Service Layer & REST API — Verification Report

**Phase Goal:** A Django-aware service layer bridges ORM rows to the pure engine's DTOs inside atomic transactions and exposes the guided flows over a DRF API: composite expense entry (category, participants, alcohol by-volume/by-item, multi-payer), recomputed balances, full history with breakdowns, soft-delete with actor+reason, settle-up entries, and category/person spend reports.
**Verified:** 2026-05-31
**Status:** human_needed
**Re-verification:** No — initial verification

---

## Goal Achievement

### Observable Truths

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | Composite POST creates expense (category/date/participation/alcohol by-volume\|item/1..N payers) in one atomic transaction, rejects bad arithmetic, returns split+balances, money as decimal strings (SC1) | VERIFIED | `services.py` `_create_expense_atomic` uses `@transaction.atomic`; `compute_expense_breakdown` validates arithmetic and raises `DomainValidationError` rolling back; `str(from_minor(...))` everywhere in serialization; test `test_composite_create_persists_all_rows_and_returns_breakdown` passes, `test_money_is_string_everywhere` passes; all 9 CC-rejection codes tested and pass (PAYMENTS_SUM_MISMATCH, ALCOHOL_REQUIRES_DRINKER, ALCOHOL_EXCEEDS_TOTAL, NO_PARTICIPANTS, FOOD_REQUIRES_EATER, NEGATIVE_TOTAL, ALCOHOL_LINE_INVALID, AMBIGUOUS_MULTI_PAYER_NETTING, PAYMENT_AMOUNT_NOT_POSITIVE) |
| 2 | Balances endpoint recomputes who-owes-whom from the ACTIVE ledger every read, no stored balance column, passing per-expense overlay_snapshot into roll-up (SC2, CC-23) | VERIFIED | `BalancesView.get` calls `compute_trip_balances(trip)` directly; `compute_trip_balances` iterates `trip.expenses.all()` (active manager only) + passes `expense.overlay_snapshot` to `_overlay_from_snapshot`; no `balance` field on any model; `test_overlay_snapshot_frozen_under_live_settled_by_change` proves CC-23; `test_balances_recompute_after_settlement_and_expense_softdelete` passes end-to-end |
| 3 | Edit (superseding audit before/after) + soft-delete (required reason+actor, contributes 0, visible flagged, reversible) — CC-25/26/67/70/71 (SC3) | VERIFIED | `edit_expense` writes `write_audit(action="edit", before, after, reason)` (CC-26); blank reason raises AUDIT_ACTOR_REASON_REQUIRED (tested); `disable_expense` guards re-disable raising ALREADY_DISABLED -> 409 in view (CC-71 tested); `restore_expense` writes `action="enable"` audit; `test_softdelete_reopens_pair` passes (CC-67); `test_re_disable_guarded` passes; `test_restore_reenables_with_enable_audit` passes |
| 4 | Settle-up reduces the corresponding balance + appears in history (SC4, A2 sign) | VERIFIED | `compute_trip_balances` folds `{s.from_payer_id: +amt, s.to_payer_id: -amt}` post-engine (A2 sign pinned); `test_exact_settlement_clears_the_edge` passes; `test_over_settlement_flips_the_edge` passes; `test_partial_settlement_reduces_the_edge` passes; `test_disabled_settlement_does_not_reduce_the_edge` passes; `SettlementViewSet` with `all_objects` for list (history shows disabled flagged) |
| 5 | Cursor-paginated history (active+disabled flagged), per-expense breakdown, by-category + by-person/payer reports, any member can add/edit, guided trip-setup configures participants/overlay/currency (SC5) | VERIFIED | `LedgerCursorPagination(ordering=("-date","-id"), page_size=50)` applied to ExpenseViewSet and SettlementViewSet; `ExpenseViewSet.get_queryset` uses `all_objects` for list action; `retrieve` calls `_serialize_expense_result` returning per_individual/per_payer_charge/per_payer_balance; `compute_trip_reports` returns by_category and by_payer; `TripSetupView` calls `setup_trip` (atomic trip+persons+overlay+categories); `permission_classes=[IsAuthenticated, IsTripMember]` on all viewsets (any member not just owner); all SC5 test suites (test_balances_reports_api.py 7/7, test_trip_setup_api.py 9/9) pass |

**Score: 5/5 truths verified**

---

### Requirement Coverage (all 17 Phase-3 requirement IDs)

| Requirement | Description | Status | Evidence |
|-------------|-------------|--------|----------|
| TRIP-02 | Guided trip-setup survey: participants, payer overlay, currency | SATISFIED | `setup_trip` + `TripSetupView`; `test_trip_setup_api.py` 9/9 pass; overlay chain -> OVERLAY_INVALID rollback proven |
| MEMBER-02 | Add managed participants + invite registered users; any member can add/edit | SATISFIED | `setup_trip` creates Membership for invited users; `IsTripMember` not owner-check; `test_member_can_add_expense` + `test_nonmember_cannot_create_in_foreign_trip` pass |
| EXP-01 | Add expense with category, date, amount | SATISFIED | `Expense` model + composite `POST /api/expenses/` + `create_expense` service |
| EXP-03 | Categorize as Food/Store/Excursion (extensible) | SATISFIED | `Category.supports_alcohol` drives `ExpenseInput.is_food`; three defaults seeded per trip in `setup_trip`; `_food_category(trip, supports_alcohol=True/False)` pattern tested |
| EXP-04 | Edit an expense; change audited; balances recompute | SATISFIED | `edit_expense` + `write_audit(action="edit", before, after, reason)` + recompute-on-read; `test_edit_audited_recaptures_snapshot_and_reflects_new_numbers` passes |
| FOOD-01 | Specify eaters; food splits among eaters | SATISFIED | `Participation.ate` -> `ParticipationInput(ate)` -> engine splits food among eaters |
| FOOD-02 | Indicate alcohol + select drinkers | SATISFIED | `Participation.drank` -> `ParticipationInput(drank)` -> engine splits alcohol among drinkers |
| FOOD-03 | Alcohol by-volume or by-item via toggle | SATISFIED | `AlcoholLine(kind="volume"\|"item")` -> `AlcoholLineInput(mode=AlcoholMode.BY_VOLUME\|BY_ITEM)` |
| FOOD-04 | Alcohol splits among drinkers; food=total−alcohol | SATISFIED | Pure engine guarantee; service maps rows in; `test_reject_alcohol_no_drinker` proves the 400 path |
| PAY-01 | Record who paid | SATISFIED | `Payment(payer, amount)` -> `PaymentInput(payer_person_id, amount_minor)` |
| PAY-02 | Multiple payers; Σpayments = total | SATISFIED | Multiple Payment rows; engine enforces Σ=total (PAYMENTS_SUM_MISMATCH); `test_reject_payments_mismatch` passes |
| SETTLE-01 | Record "X paid Y amount Z" reducing the balance | SATISFIED | `Settlement` model + `create_settlement` + A2 fold in `compute_trip_balances`; `test_settlement_clears_the_edge_end_to_end` passes |
| SETTLE-02 | Settle-up appears in history + net balances | SATISFIED | `SettlementViewSet` with `all_objects` for list; `BalancesView` folds settlements; `test_settlement_appears_in_history` passes |
| AUDIT-01 | Soft-delete: disabled, contributes 0, remains visible | SATISFIED | `disable_expense` + recompute-on-read (active manager excludes disabled); `all_objects` in list; `test_softdelete_reopens_pair` passes (contributes 0, CC-67) |
| AUDIT-02 | Soft-delete requires reason + records who | SATISFIED | `disable(expense, actor=actor, reason=reason)` (Phase-2 primitive); blank reason raises REASON_REQUIRED |
| RPT-01 | Spend summaries by category | SATISFIED | `compute_trip_reports` returns `by_category` summing active expense totals; `test_reports_by_category` passes |
| RPT-02 | Spend summaries by person/payer | SATISFIED | `compute_trip_reports` returns `by_payer` rolled-up charge per payer; `test_reports_by_payer_rolled_up_charge` passes |

**All 17 requirement IDs: SATISFIED**

---

### Required Artifacts

| Artifact | Expected | Status | Details |
|----------|----------|--------|---------|
| `backend/apps/expenses/models.py` | Expense, Payment, Participation, AlcoholLine, Settlement (trip-scoped + SoftDeleteModel), IdempotencyKey | VERIFIED | All 6 classes present; all money fields `DecimalField`; no `FloatField`; related_names "payments"/"participations"/"alcohol_lines"/"settlements" present; `overlay_snapshot = JSONField(default=list)` |
| `backend/apps/expenses/services.py` | ORM<->DTO bridge + create/edit/disable/restore/compute_trip_balances + settlement + setup_trip | VERIFIED | 783 lines; `from domain import ...` (sole engine importer); all 11 public service functions present; `is_food=expense.category.supports_alcohol`; `qty=line.qty` (Decimal preserved); no `float(` in money path |
| `backend/apps/expenses/exceptions.py` | custom_exception_handler mapping DomainValidationError->400 | VERIFIED | `def custom_exception_handler` present; `isinstance(exc, DomainValidationError)` -> `{"code": exc.code, "detail": str(exc)}`; delegates to `drf_default_handler` otherwise |
| `backend/apps/expenses/pagination.py` | LedgerCursorPagination for history feed | VERIFIED | `class LedgerCursorPagination(CursorPagination)` with `ordering = ("-date", "-id")` and `page_size = 50` |
| `backend/apps/expenses/serializers.py` | ExpenseWriteSerializer (flat composite plain Serializer), ExpenseReadSerializer, SettlementSerializer, TripSetupSerializer | VERIFIED | All 4 serializers present; no arithmetic guard in serializers.py; same-trip CR-01 guard in `validate()`; alcohol coherence check for `supports_alcohol`; no `__all__` |
| `backend/apps/expenses/views.py` | ExpenseViewSet, SettlementViewSet, BalancesView, ReportsView, TripSetupView | VERIFIED | All 5 view classes present; `TripScopedQuerysetMixin`; `Expense.all_objects` for list action; `@action(detail=True, methods=["post"])` restore; 409 path for ALREADY_DISABLED/NOT_DISABLED |
| `backend/apps/expenses/urls.py` | settlement router route + nested singleton paths for balances/reports/setup | VERIFIED | `router.register("settlements", ...)` and `router.register("expenses", ...)`; `path("trips/setup/", ...)`, `path("trips/<int:trip_id>/balances/", ...)`, `path("trips/<int:trip_id>/reports/", ...)` |
| `backend/config/settings/base.py` | EXCEPTION_HANDLER wired + apps.expenses installed | VERIFIED | `"EXCEPTION_HANDLER": "apps.expenses.exceptions.custom_exception_handler"` at line 138; `"apps.expenses"` in INSTALLED_APPS at line 60 |
| `backend/config/urls.py` | apps.expenses.urls mounted | VERIFIED | `path("api/", include("apps.expenses.urls"))` present, mounted BEFORE the trips router |
| `.importlinter` | single-engine-importer contract KEPT | VERIFIED | Contract present; `source_modules = apps.expenses.*`; forbids domain.split/rollup/orchestrators/netting/money; `ignore_imports = apps.expenses.services -> domain`; `lint_imports()` exits 0: "Contracts: 2 kept, 0 broken" |
| `tests/backend/test_expenses_scaffold.py` | scaffold + exception handler + pagination tests | VERIFIED | Exists; `python -m pytest tests/backend/test_expenses_scaffold.py` passes |
| `tests/backend/test_importlinter_single_importer.py` | proves a deliberate violation is BROKEN + real tree KEPT | VERIFIED | Exists and passes |
| `tests/backend/test_expenses_services.py` | CC-23 freeze, soft-delete-reopens-pair, edit-audited, idempotency-replay | VERIFIED | 12 tests; all pass; `overlay_snapshot` tested; CC-23 frozen snapshot test present and passing |
| `tests/backend/test_settlement_sign.py` | A2 settlement-sign pinning | VERIFIED | 4 tests (exact-clears, over-settles-flips, partial-reduces, disabled-contributes-0); all pass |
| `tests/backend/test_expenses_api.py` | composite-create + all 9 CC-rejection codes + money-is-string + idempotency | VERIFIED | 26 tests; all pass; all 9 exact codes asserted; `money_is_string_everywhere` passes |
| `tests/backend/test_expenses_idor.py` | cross-trip IDOR matrix + cross-trip-reference 400 | VERIFIED | 9 tests; all pass; non-member [] on list, 404 on detail/write, 401 unauth, cross-trip payer/person/category 400, mass-assignment ignored |
| `tests/backend/test_settlements_api.py` | settlement end-to-end + recompute-on-read + IDOR | VERIFIED | 13 tests; all pass |
| `tests/backend/test_balances_reports_api.py` | RPT-01/02 + IDOR + pure overlay round-trip (unmarked) | VERIFIED | 7 tests; all pass; pure overlay round-trip is UNMARKED (sqlite-fast) |
| `tests/backend/test_overlay_snapshot_jsonb.py` | @pytest.mark.postgres jsonb-fidelity deferred test | VERIFIED (deferred) | `pytestmark = pytest.mark.postgres`; file exists and is correctly structured; passes as "1 passed" with the sqlite-fast fallback; actual Postgres fidelity is a human verification item |
| `tests/backend/test_trip_setup_api.py` | guided setup atomic + overlay validated + default categories + MEMBER-02 | VERIFIED | 9 tests; all pass |

---

### Key Link Verification

| From | To | Via | Status | Details |
|------|----|-----|--------|---------|
| `backend/config/settings/base.py` | `apps.expenses.exceptions.custom_exception_handler` | `REST_FRAMEWORK["EXCEPTION_HANDLER"]` | WIRED | Line 138 of base.py |
| `backend/config/urls.py` | `apps.expenses.urls` | `include("apps.expenses.urls")` | WIRED | Mounted at `api/`, before trips router |
| `backend/apps/expenses/views.py ExpenseViewSet.create` | `apps.expenses.services.create_expense` | `create_expense(trip=..., actor=..., idempotency_key=...)` | WIRED | Line 165 of views.py; `idempotency_key=request.headers.get("Idempotency-Key")` present |
| `backend/apps/expenses/views.py` | `TripScopedQuerysetMixin + IsTripMember` | `class ExpenseViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet)` | WIRED | All viewsets inherit the mixin and declare `permission_classes = [IsAuthenticated, IsTripMember]` |
| `backend/apps/expenses/services.py` | `domain.compute_expense_breakdown / net_balances / to_minor / from_minor` | sole `from domain import ...` block | WIRED | Lines 34-45 of services.py; import-linter contract KEPT (verified) |
| `services.create_expense` | `apps.audit.services.write_audit` | `write_audit(action="create", ...)` | WIRED | Lines 404-413 of services.py |
| `services.compute_trip_balances` | `Expense.objects (active only)` | `trip.expenses.all()` (default manager = ACTIVE) | WIRED | Line 188 of services.py; disabled expenses excluded automatically |
| `BalancesView` | `services.compute_trip_balances` | `return Response(compute_trip_balances(trip))` | WIRED | Line 417 of views.py |
| `ReportsView` | `services.compute_trip_reports` | `return Response(compute_trip_reports(trip))` | WIRED | Line 435 of views.py |
| `TripSetupView` | `services.setup_trip` + `validate_overlay` | `setup_trip(actor=request.user, **s.validated_data)` | WIRED | Line 456 of views.py; `setup_trip` calls `validate_overlay` on each wired person |
| `Expense.overlay_snapshot` -> `_overlay_from_snapshot` | `PayerOverlay` reconstruction at read time | `overlay = _overlay_from_snapshot(expense.overlay_snapshot)` | WIRED | Line 190 of services.py; CC-23 guarantee wired and proven by test |
| `Settlement fold (A2 sign)` | `net_balances` re-net | `{s.from_payer_id: +amt, s.to_payer_id: -amt}` then `net_balances(per_expense_balances)` | WIRED | Lines 197-207 of services.py; A2 sign pinned by test_settlement_sign.py |

---

### Data-Flow Trace (Level 4)

| Artifact | Data Variable | Source | Produces Real Data | Status |
|----------|---------------|--------|--------------------|--------|
| `BalancesView` | `compute_trip_balances(trip)` | `trip.expenses.all()` (ORM) + engine | Yes — iterates live DB rows, calls engine, folds settlements | FLOWING |
| `ExpenseViewSet.retrieve` | `_serialize_expense_result(expense)` | `expense.payments/participations/alcohol_lines.all()` + engine | Yes — loads all child rows from DB, calls compute_expense_breakdown | FLOWING |
| `ReportsView` | `compute_trip_reports(trip)` | `trip.expenses.all()` (ORM) + engine per_payer_charge | Yes — iterates active expenses, aggregates | FLOWING |
| `SettlementViewSet` list | `Settlement.all_objects.filter(...)` | ORM queryset | Yes — real DB rows | FLOWING |

---

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| `python -m pytest tests/backend -q` (170 tests) | All backend tests | exit code 0, 170 passed | PASS |
| Import-linter both contracts KEPT | `python -c "import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())"` | "Contracts: 2 kept, 0 broken" | PASS |
| Migrations clean | `python backend/manage.py makemigrations --check --dry-run` | "No changes detected" (exit 0) | PASS |
| CC-23 frozen snapshot test | `python -m pytest tests/backend/test_expenses_services.py -k overlay_snapshot_frozen -v` | PASSED | PASS |
| A2 settlement sign (exact clears + over-settle flips) | `python -m pytest tests/backend/test_settlement_sign.py -v` | 4 passed | PASS |
| 9 CC-rejection codes each return 400 with exact engine code | `python -m pytest tests/backend/test_expenses_api.py -k reject -v` | 13 passed (includes variants) | PASS |
| money_is_string on all wire amounts (CC-38) | `python -m pytest tests/backend/test_expenses_api.py -k money_is_string -v` | 1 passed | PASS |
| IDOR matrix (non-member [], 404, 401, cross-trip 400) | `python -m pytest tests/backend/test_expenses_idor.py -v` | 9 passed | PASS |
| Postgres jsonb test marked correctly, sqlite-fast passes | `python -m pytest tests/backend/test_overlay_snapshot_jsonb.py -v` | 1 passed (deferred postgres content correct) | PASS |
| No float() calls in money path | `grep -n "float(" backend/apps/expenses/services.py ...` | No hits in production code (comments only) | PASS |
| No TBD/FIXME/XXX markers | `grep -rn "TBD\|FIXME\|XXX" backend/apps/expenses/` | No output | PASS |

---

### Probe Execution

Step 7c: SKIPPED — no `scripts/*/tests/probe-*.sh` files exist for Phase 3. Not a migration/tooling phase; the test suite is the correctness proof.

---

### Requirements Coverage

| Requirement | Phase 3 Plan | Description | Status | Evidence |
|-------------|-------------|-------------|--------|----------|
| TRIP-02 | 03-04 | Guided trip setup | SATISFIED | `setup_trip` + `test_trip_setup_api.py` 9/9 pass |
| MEMBER-02 | 03-03, 03-04 | Any member can add/edit; invited users get Membership | SATISFIED | `IsTripMember` (not owner-only); `Membership.get_or_create` in `setup_trip`; `test_member_can_add_expense` passes |
| EXP-01 | 03-01, 03-03 | Expense with category/date/amount | SATISFIED | `Expense` model + composite POST |
| EXP-03 | 03-01, 03-03 | Extensible categories + food/alcohol gate | SATISFIED | `supports_alcohol` field + three defaults seeded |
| EXP-04 | 03-02, 03-03 | Edit audited + balances recompute | SATISFIED | `edit_expense` + `write_audit(action="edit")` |
| FOOD-01 | 03-02, 03-03 | Eaters; food splits among eaters | SATISFIED | `Participation.ate` -> `ParticipationInput.ate` |
| FOOD-02 | 03-02, 03-03 | Drinkers | SATISFIED | `Participation.drank` -> `ParticipationInput.drank` |
| FOOD-03 | 03-02, 03-03 | Alcohol by-volume/by-item | SATISFIED | `AlcoholLine.kind` -> `AlcoholMode` |
| FOOD-04 | 03-02, 03-03 | food=total-alcohol; exact engine invariant | SATISFIED | Engine enforces (tested via ALCOHOL_REQUIRES_DRINKER rejection) |
| PAY-01 | 03-02, 03-03 | Who paid | SATISFIED | `Payment` model |
| PAY-02 | 03-02, 03-03 | Multiple payers; Σ=total | SATISFIED | PAYMENTS_SUM_MISMATCH rejection tested |
| SETTLE-01 | 03-02, 03-04 | Settle-up reduces balance | SATISFIED | `Settlement` + A2 fold; `test_settlement_clears_the_edge_end_to_end` passes |
| SETTLE-02 | 03-02, 03-04 | Appears in history + net balances | SATISFIED | `all_objects` list + fold in `compute_trip_balances` |
| AUDIT-01 | 03-02, 03-03 | Soft-delete: 0 contribution, visible | SATISFIED | `disable_expense` + recompute-on-read exclusion |
| AUDIT-02 | 03-02, 03-03 | Required reason + actor | SATISFIED | `disable()` enforces REASON_REQUIRED |
| RPT-01 | 03-04 | Spend by category | SATISFIED | `compute_trip_reports` `by_category`; `test_reports_by_category` passes |
| RPT-02 | 03-04 | Spend by person/payer | SATISFIED | `compute_trip_reports` `by_payer`; `test_reports_by_payer_rolled_up_charge` passes |

---

### Anti-Patterns Found

| File | Line | Pattern | Severity | Impact |
|------|------|---------|----------|--------|
| — | — | No TBD/FIXME/XXX markers found | — | — |
| — | — | No FloatField in money path | — | — |
| — | — | No hardcoded empty returns in service functions | — | — |
| — | — | No arithmetic guards in serializers.py (correct — engine's job) | — | — |

No blockers or warnings found in anti-pattern scan.

---

### Domain Purity Check

The `domain/` purity and single-engine-importer contracts were both verified by running import-linter:

```
Analyzed 62 files, 116 dependencies.
domain purity KEPT
only expenses.services imports the engine KEPT
Contracts: 2 kept, 0 broken.
```

`views.py` imports `domain.errors.DomainValidationError` directly (for the 409 carve-out). This is the shared typed-contract module (`domain.errors`/`domain.types`) that is **explicitly unrestricted** by the single-engine-importer contract design — the forbidden modules are only `domain.split`, `domain.rollup`, `domain.orchestrators`, `domain.netting`, and `domain.money`. Import-linter confirms this is KEPT.

---

### Human Verification Required

#### 1. Postgres JSONB round-trip fidelity

**Test:** Start Docker Compose (`docker compose up`), then run: `python -m pytest tests/backend/test_overlay_snapshot_jsonb.py -v`
**Expected:** `test_overlay_snapshot_jsonb_round_trip` PASSES — the stored `Expense.overlay_snapshot` (a list of `[person_id, payer_id]` 2-int arrays) round-trips through Postgres jsonb with all ids remaining `int`, not string-coerced. The `_overlay_from_snapshot` reconstruction produces a valid `PayerOverlay`.
**Why human:** No Postgres daemon running locally (CLAUDE.md). The pure-logic capture/restore round-trip is covered unmarked in `test_balances_reports_api.py` (passes). This test adds the wire-fidelity guarantee that Pitfall 6 (jsonb int-vs-str-key coercion) is actually avoided by the array-of-pairs shape.

#### 2. Docker Compose smoke test

**Test:** `docker compose up` (builds image + starts web + postgres), then curl: `POST /api/auth/register/` -> `POST /api/trips/setup/` -> `POST /api/expenses/` -> `GET /api/trips/{id}/balances/`
**Expected:** All endpoints respond with correct status codes (201/200); money fields in responses are JSON strings; Postgres migrations apply cleanly (migrate runs without errors); `GET /api/trips/{id}/balances/` returns the correct edge structure
**Why human:** Docker daemon not running locally (CLAUDE.md project constraint). All sqlite-fast tests pass; Postgres-specific CHECK constraints (`ck_expense_total_nonneg`, `ck_payment_amount_nonneg`, `ck_settlement_amount_nonneg`) and JSONB column types need the real DB for full smoke.

---

### Gaps Summary

No gaps found. All 5 success criteria verified, all 17 requirement IDs satisfied, all artifacts exist and are substantively implemented and wired, all key links verified, import-linter passes, no float in money path, no debt markers, 170/170 tests pass.

The `human_needed` status is caused by two items that cannot be verified without Docker/Postgres: the jsonb round-trip fidelity test (acknowledged deferred in the PLAN as `@pytest.mark.postgres`) and the Docker smoke test (explicitly listed in `03-VALIDATION.md` as a deferred manual verification). Both are known, scoped deferrals — not gaps.

---

_Verified: 2026-05-31_
_Verifier: Claude (gsd-verifier)_
