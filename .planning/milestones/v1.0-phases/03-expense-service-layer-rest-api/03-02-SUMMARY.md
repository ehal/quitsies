---
phase: 03-expense-service-layer-rest-api
plan: 02
subsystem: api
tags: [django, drf, services, domain-engine, decimal, soft-delete, audit, idempotency, import-linter, settlement, hamilton]

# Dependency graph
requires:
  - phase: 01-calculation-engine
    provides: "domain/ engine (compute_expense_breakdown, compute_balances, net_balances, DTOs, to_minor/from_minor, DomainValidationError + codes)"
  - phase: 03-expense-service-layer-rest-api (plan 01)
    provides: "5 ledger models (Expense/Payment/Participation/AlcoholLine/Settlement), Category.supports_alcohol, global DomainValidationError->400 handler, single-engine-importer import-linter contract, expense factories"
  - phase: 02-backend-foundation
    provides: "SoftDeleteModel (objects/all_objects), audit write_audit()/disable()/serialize_snapshot(), create_trip, Person.settled_by overlay"
provides:
  - "apps.expenses.services — THE SOLE domain-engine importer (ORM<->DTO bridge)"
  - "create_expense (atomic composite create + engine validation + create audit + CC-23 frozen overlay snapshot)"
  - "edit_expense (in-place update + before/after edit audit = the version history)"
  - "disable_expense / restore_expense (soft-delete via Phase-2 disable() + net-new enable/restore path, CC-71 guards)"
  - "compute_trip_balances (recompute-on-read over the active ledger + post-engine settlement fold with the A2 sign)"
  - "Optional Idempotency-Key dedupe (IdempotencyKey model + unique(trip,key) + race-safe replay)"
affects: [03-03-expense-api, 03-04-balances-history-reports, 04-receipts, 05-react-web]

# Tech tracking
tech-stack:
  added: []  # zero new packages (uses the existing Phase-2/3 stack)
  patterns:
    - "Thin view -> fat service -> pure engine: services.py owns every atomic multi-row write and is the ONLY module importing the domain calc engine"
    - "ORM->DTO mapper converts every money value through to_minor at the boundary (never float); results serialize via str(from_minor(...)) as exact decimal strings (CC-38)"
    - "CC-23 frozen overlay snapshot: balances read the per-expense overlay_snapshot, never live Person.settled_by"
    - "Settlement fold is post-engine ({from_payer:+amt,to_payer:-amt} single-creditor/single-debtor map re-netted via net_balances) — the engine has no settlement input"
    - "Idempotency-Key reserved INSIDE the atomic write via a nested savepoint; the race loser rolls back the whole duplicate write and replays the winner (no orphan duplicate ever commits)"
    - "single-engine-importer carve-out via ignore_imports on the single services->domain re-export hop (precise: a direct engine import elsewhere still BREAKS the contract)"

key-files:
  created:
    - backend/apps/expenses/services.py
    - backend/apps/expenses/migrations/0002_idempotencykey.py
    - tests/backend/test_expenses_services.py
    - tests/backend/test_settlement_sign.py
  modified:
    - backend/apps/expenses/models.py
    - .importlinter

key-decisions:
  - "create_expense persists-then-validates inside one transaction.atomic() (INTENTIONAL — a DomainValidationError rolls back the inserts; avoids restructuring the ORM->DTO mapper to take pre-ORM fields)"
  - "edit hard-replaces child rows (delete-and-recreate) — the parent before/after audit IS the version history (CC-26), children are detail rows not independently audited"
  - "restore/enable is implemented in the service (no enable primitive exists in apps.audit.services — only disable); action='enable' is a valid audit action"
  - "A2 settlement sign: 'from_payer paid to_payer' improves from_payer's net position (+amt) and worsens to_payer's (-amt); pinned by test_settlement_sign.py (exact clears the edge, over-settle flips, partial shrinks, disabled re-opens)"
  - "Idempotency-Key reservation moved INSIDE the atomic block with a savepoint + _IdempotencyRace sentinel so a concurrent double-submit can never commit an orphan duplicate expense (production/Postgres-correct, not just sqlite-correct)"
  - "import-linter carve-out ignores ONLY the services->domain re-export hop (not domain.errors/types, which stay shared); the violation-probe test confirms a direct engine import elsewhere still BREAKS the contract"

patterns-established:
  - "ORM<->engine bridge: _build_expense_input maps Expense+children to ExpenseInput (is_food=category.supports_alcohol, qty stays Decimal, payments to_minor before the engine sums them)"
  - "_capture_overlay_snapshot / _overlay_from_snapshot: freeze non-null (person_id, payer_id) pairs at write, reconstruct PayerOverlay at read (CC-23) — OVERLAY_DUPLICATE_PERSON surfaces on restore"
  - "_serialize_expense_result module-level helper shared by create + edit + idempotency replay (identical {expense, breakdown, balances} shape; balances always recompute-on-read)"
  - "compute_trip_balances folds compute_expense_breakdown over ACTIVE expenses + folds ACTIVE settlements, then net_balances -> {per_payer, edges} (decimal strings)"

requirements-completed: [EXP-01, EXP-04, FOOD-01, FOOD-02, FOOD-03, FOOD-04, PAY-01, PAY-02, AUDIT-01, AUDIT-02, SETTLE-01]

# Metrics
duration: 22min
completed: 2026-05-31
---

# Phase 3 Plan 02: Expense Service Layer (ORM<->Engine Bridge) Summary

**`apps.expenses.services` — the sole domain-engine importer: an atomic `create_expense`/`edit_expense`/`disable`/`restore` service with a CC-23 frozen overlay snapshot, recompute-on-read balances + a post-engine settlement fold (A2 sign pinned), and race-safe Idempotency-Key dedupe — the correctness seam every Wave 3-4 DRF view will thinly call.**

## Performance

- **Duration:** ~22 min
- **Started:** 2026-05-30T23:55:59Z
- **Completed:** 2026-05-31T00:18:28Z
- **Tasks:** 3
- **Files modified:** 6 (4 created, 2 modified)

## Accomplishments
- **`services.py` is THE SOLE engine importer** — the ORM↔DTO bridge mapping `Expense` + child rows into the engine's frozen DTOs at the integer-minor-unit boundary (`to_minor`/`from_minor`, **never `float`**), with results serialized as exact decimal strings (CC-38). The `single-engine-importer` import-linter contract is carved out for `services` (via `ignore_imports` on the one `services -> domain` re-export hop) and STILL BREAKS on a stray engine import anywhere else (proven).
- **`create_expense`** — one `transaction.atomic()` persists Expense + Payment[] + Participation[] + AlcoholLine[] + a create audit; the engine validates the arithmetic (Σpayments≠total, alcohol-with-no-drinker, no-participants, negative-total, …) and a rejection rolls back the whole write (proven: NOTHING persists on `PAYMENTS_SUM_MISMATCH`).
- **CC-23 frozen snapshot (load-bearing, proven)** — the overlay is captured AS-OF create and frozen on `Expense.overlay_snapshot`; `_overlay_from_snapshot` reads the frozen snapshot, never live `Person.settled_by`. A legal mid-trip `settled_by` reconfigure leaves a recorded expense's recomputed balances byte-identical.
- **`edit_expense`** — atomic in-place update + delete-and-recreate children + a `write_audit(action="edit", before, after, reason)` (the version history, CC-26); re-captures the overlay, re-validates via the engine; a blank reason raises `AUDIT_ACTOR_REASON_REQUIRED`.
- **`disable_expense` / `restore_expense`** — soft-delete reuses the Phase-2 `disable()` primitive (a disabled expense contributes 0 and re-opens a netted pair — CC-25/CC-67, proven); restore is the net-new enable path (`action="enable"`); re-disable (`ALREADY_DISABLED`) and restore-of-active (`NOT_DISABLED`) are guarded for the 409 path (CC-71).
- **A2 settlement sign pinned** — `compute_trip_balances` folds settlements post-engine as `{from_payer:+amt, to_payer:-amt}` (single-creditor/single-debtor → never `AMBIGUOUS_MULTI_PAYER_NETTING`); `test_settlement_sign.py` proves exact-amount clears the edge, over-settle flips it, partial shrinks it, and a disabled settlement re-opens the debt.
- **Idempotency-Key dedupe** — `IdempotencyKey(trip, key, expense)` + `unique(trip, key)`; a duplicate composite POST replays to the SAME expense (no duplicate); the key is scoped to the trip (T-03-08).

## Task Commits

Each task was committed atomically (local-only, never pushed):

1. **Task 1: ORM→engine bridge + atomic create_expense + CC-23 frozen overlay snapshot** — `e5c97bd` (feat)
2. **Task 2: edit_expense (audited) + disable/restore + A2 settlement-sign pinned** — `5fd220d` (feat)
3. **Task 3: Idempotency-Key dedupe (IdempotencyKey model + unique(trip,key) + race-safe replay)** — `3a85738` (feat)

_Note: TDD tasks 1-2 were committed as single feat commits (implementation + their tests together) — the test file is shared across tasks and each task's slice was green at its commit, mirroring the 03-01 convention._

## Files Created/Modified
- `backend/apps/expenses/services.py` — the sole engine importer: `_build_expense_input`, `_capture_overlay_snapshot`/`_overlay_from_snapshot` (CC-23), `_serialize_expense_result`, `compute_trip_balances` (+ settlement fold), `create_expense`/`edit_expense`/`disable_expense`/`restore_expense`, the race-safe idempotency helpers.
- `backend/apps/expenses/models.py` — added `IdempotencyKey` (plain Model, `UniqueConstraint(trip, key)` = `uq_idempotency_trip_key`).
- `backend/apps/expenses/migrations/0002_idempotencykey.py` — generated `CreateModel IdempotencyKey` (depends on expenses 0001 + trips 0002).
- `tests/backend/test_expenses_services.py` — 12 service tests: composite create, CC-23 frozen snapshot, payments-mismatch rollback, overlay-dup rejection, edit-audited, edit-blank-reason, soft-delete-reopens-pair, re-disable guard, restore+enable-audit, 3 idempotency tests.
- `tests/backend/test_settlement_sign.py` — 4 A2 sign fixtures (exact-clears / over-settle-flips / partial-shrinks / disabled-reopens).
- `.importlinter` — carved `apps.expenses.services` out of `single-engine-importer` via `ignore_imports = apps.expenses.services -> domain` (the one re-export hop) + documented why it doesn't weaken the rule for any other module.

## Decisions Made
- **persist-then-validate under `atomic()`** (Task 1) — the engine validates after the inserts; a `DomainValidationError` rolls them back. This differs from the RESEARCH validate-first diagram but is equivalent under `atomic()` and avoids restructuring `_build_expense_input` to take raw pre-ORM fields (the plan explicitly sanctions this; "do not fix it to validate-first").
- **edit hard-replaces children** — delete-and-recreate Payment/Participation/AlcoholLine; the parent before/after audit IS the version history (CONTEXT: "no append-only expense versioning").
- **restore implemented in the service** — there is no `enable`/`restore` primitive in `apps.audit.services` (only `disable`); the service flips status + writes the `action="enable"` audit (a valid action per audit/models.py).
- **import-linter carve-out is the single re-export hop** — `services` reaches the engine indirectly (`services -> domain -> domain.<engine>`); ignoring `services -> domain` exempts that indirect reach while a DIRECT `from domain.orchestrators import …` elsewhere (the probe) is a different edge and still BREAKS. (The plan suggested per-engine-module ignores, but import-linter rejected those as "no matches" because the direct `services -> domain.<engine>` edges don't exist — see Deviation 1.)

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] import-linter carve-out shape: ignore the re-export hop, not per-engine-module direct edges**
- **Found during:** Task 1 (carving services out of the single-engine-importer contract)
- **Issue:** The plan/critical-reminders suggested `ignore_imports` entries of the form `apps.expenses.services -> domain.<each engine module>`. import-linter rejected these with "No matches for ignored import apps.expenses.services -> domain.money" — because `services.py` uses `from domain import (...)` (the package), so the only real graph edges are the INDIRECT chain `apps.expenses.services -> domain` then `domain -> domain.money`. The direct per-module edges the plan listed do not exist.
- **Fix:** Carve out the single first hop `ignore_imports = apps.expenses.services -> domain`. `domain` itself is not a forbidden module (`domain.errors`/`domain.types` stay shared), so dropping that one edge exempts services' indirect engine reach WITHOUT weakening the rule for any other module.
- **Files modified:** `.importlinter`
- **Verification:** `lint_imports()` reports BOTH contracts KEPT; `test_importlinter_single_importer.py` (the violation probe importing `domain.orchestrators` directly) STILL BREAKS the contract. Both pass.
- **Committed in:** `e5c97bd` (Task 1 commit)

**2. [Rule 2 - Missing Critical] Race-safe idempotency reservation (the plan's IntegrityError→get fallback would commit a duplicate on Postgres)**
- **Found during:** Task 3 (wiring the Idempotency-Key replay/insert)
- **Issue:** The plan's literal flow does `IdempotencyKey.objects.create(...)` at the end of the atomic block and, on `IntegrityError`, `return _serialize_expense_result(existing.expense)`. But returning from inside `transaction.atomic()` COMMITS — so on a real concurrent race the just-created **duplicate** Expense + children + audit would commit alongside the replay. Worse, on Postgres an `IntegrityError` poisons the transaction, so the subsequent `.get()` would itself raise ("current transaction is aborted").
- **Fix:** Reserve the `(trip, key)` row INSIDE a nested `transaction.atomic()` savepoint (so the constraint error only rolls back that savepoint, keeping the Postgres connection usable); on conflict raise a private `_IdempotencyRace` sentinel that propagates out of `_create_expense_atomic`'s atomic block — rolling back the whole duplicate write so NO orphan duplicate ever commits — and the outer `create_expense` replays the winner. This is production/Postgres-correct, not just sqlite-correct.
- **Files modified:** `backend/apps/expenses/services.py` (split `create_expense` into an outer replay-on-race wrapper + `_create_expense_atomic`; `_idempotency_reserve` with the savepoint + sentinel)
- **Verification:** All 3 idempotency tests pass (replay-returns-same-expense, key-scoped-to-trip, no-key-creates-two); the fast-path replay + the in-transaction reservation are both exercised. The behavior contract the plan specified (one expense, same identity on replay, cross-trip separate, no-key creates two) holds exactly.
- **Committed in:** `3a85738` (Task 3 commit)

---

**Total deviations:** 2 auto-fixed (1 blocking, 1 missing-critical)
**Impact on plan:** Both are mechanical corrections to make the spec's intent actually hold (the import-linter ignore shape the local graph requires; a concurrency-correct idempotency reservation). No scope creep — the function surface, return shapes, audit semantics, CC-23/CC-25/CC-67/A2 guarantees, and the model/migration are exactly as planned. The idempotency behavior tests assert the plan's exact contract.

## Issues Encountered
- **import-linter indirect-edge semantics** — resolved by ignoring the re-export hop (Deviation 1); the gate still catches a direct engine import elsewhere.
- **Terminal output capture** — `grep`/`tail` over pytest's summary line was intermittently swallowed by the shell; worked around by reading the exit code and re-running with `-o addopts=""` to get the clean `N passed` line. No impact on correctness.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- **Wave 3 (03-03 expense API)** can now build the thin composite `POST` viewset that calls `create_expense(**serializer.validated_data, idempotency_key=request.headers.get("Idempotency-Key"))`, plus edit/disable/restore actions — all the atomic writes + audit + engine validation already live in the service, and the Plan-01 global handler turns service-raised `DomainValidationError` into 400 automatically. The serializer must validate every `person`/`payer`/`category` id is same-trip (the CR-01 class) before calling the service.
- **Wave 4 (03-04 balances/history/reports)** has `compute_trip_balances(trip)` ready (recompute-on-read + settlement fold, `{per_payer, edges}` decimal strings) for the balances endpoint; `_serialize_expense_result`/`_serialize_breakdown` shape the detail/breakdown response.
- **Carried open concern (unchanged):** the per-expense `overlay_snapshot` JSONB round-trip fidelity still needs a `@pytest.mark.postgres` test in a later wave — the pure capture/restore logic is covered unmarked on sqlite-fast here (CC-23 proven), but Postgres `jsonb` fidelity (int-vs-str-key) is deferred to Docker/CI (Phase-2 precedent).

## Self-Check: PASSED

All 4 claimed key files exist on disk; all 3 task commits (`e5c97bd`, `5fd220d`, `3a85738`) are in the git log. Full verification: target tests 16 passed, full backend suite 105 passed, import-linter both contracts KEPT, `makemigrations --check` exit 0.

---
*Phase: 03-expense-service-layer-rest-api*
*Completed: 2026-05-31*
