---
phase: 01-calculation-domain-engine
plan: 04
subsystem: calc-engine
tags: [python, netting, pairwise-from-ledger, orchestrators, soft-delete, fold, tdd, pytest]

# Dependency graph
requires:
  - phase: 01-03
    provides: "domain/split.py (split_expense), domain/rollup.py (roll_up_to_payers) — the per-expense primitives the orchestrators compose"
  - phase: 01-02
    provides: "domain/money.py — apply_rounding (Hamilton allocator) used to decompose each expense's deficits across creditors with exact cent conservation"
  - phase: 01-01
    provides: "frozen DTOs (domain/types.py incl. Edge), AST no-float guard, import-linter no-Django contract"
provides:
  - "domain/netting.py — net_balances: pairwise-from-ledger net (sum signed DIRECT obligations per unordered payer pair from the ACTIVE ledger; CC-50 canonical, NOT greedy) + simplify_debts v2 stub (NotImplementedError, no logic)"
  - "domain/orchestrators.py — compute_expense_breakdown (split -> roll-up -> per-payer balances for one expense) + compute_balances (pure order-independent fold over the active ledger -> (balances, edges))"
  - "domain/types.py — ExpenseBreakdown frozen DTO (per_individual / per_payer_charge / per_payer_balance)"
  - "Public re-export of compute_expense_breakdown, compute_balances, net_balances, simplify_debts, ExpenseBreakdown from domain/__init__.py"
  - "tests/domain/test_orchestrators.py — per-payer balance fixtures (CC-16/30/31/61/62/63/64) all asserting Σ==0"
  - "tests/domain/test_netting.py — netting fixtures (CC-02/30/32/50/65/66) + soft-delete fixtures (CC-25/67/68/69/70/71) + simplify_debts stub guard"
affects: [persistence, api, settle-up, history-view]

# Tech tracking
tech-stack:
  added: []  # zero new runtime deps — stdlib decimal + the Wave-1/2 primitives only
  patterns:
    - "Pairwise-from-ledger NET built BOTTOM-UP: each expense is decomposed into directed debtor->creditor obligations, then signed obligations are SUMMED per unordered pair across the ledger — NEVER collapse to per-payer net then re-decompose (that would invent the CC-50 A<->C edge)"
    - "Per-expense decomposition distributes each debtor's deficit across creditors in proportion to credit, allocated through apply_rounding so integer minor units are conserved exactly (unique for the catalog's single-creditor / single-debtor cases)"
    - "Antisymmetric collapse: signed obligations are tallied on a canonical (low, high) pair key; the sign of the residual gives the edge direction; residual == 0 emits NO edge (CC-02), unequal opposing legs net to one residual keeping the larger debtor (CC-66)"
    - "Soft-delete = set-membership: compute_balances folds over the ACTIVE subset PASSED BY THE CALLER; the engine never reads a status flag, so deleting a leg re-opens a netted pair (CC-67) and re-disabling an absent expense is a no-op (CC-71) by construction"
    - "Per-payer balance = Σ(paid) − charge over the UNION of payer and charge keys: a non-participating payer enters via paid (CC-18/61), an absent settled_by target enters via charge (CC-57/19)"
    - "Invariant assertions baked into compute_balances: Σ balances == 0 (INV-4) and at most one edge per unordered pair (INV-5) are asserted on every fold"

key-files:
  created:
    - domain/netting.py
    - domain/orchestrators.py
    - tests/domain/test_netting.py
    - tests/domain/test_orchestrators.py
  modified:
    - domain/types.py
    - domain/__init__.py

key-decisions:
  - "net_balances input is the list of per-expense per-payer balance maps (what compute_balances already produces); each map is decomposed independently so the canonical per-expense direct-obligation summation (CC-50) is the SOLE definition — no aggregate-net re-decomposition path exists"
  - "compute_balances signature is `Iterable[(ExpenseInput, PayerOverlay)] -> (dict balances, list[Edge])`: the overlay travels per-expense (CC-23 snapshot semantics) and the active subset is the caller's responsibility (soft-delete is set-membership, Phase-3 service layer filters)"
  - "ExpenseBreakdown is a frozen dataclass of three id-sorted tuple-of-pairs views (per_individual / per_payer_charge / per_payer_balance) — keeps the result hashable/immutable like every other DTO and exposes the intermediate split + roll-up layers, not just the final balance"
  - "simplify_debts is a no-logic v2 stub raising NotImplementedError (SIMP-01) — debt-minimization is OUT OF SCOPE for v1 because it invents edges between non-transacting payers (the CC-50 anti-feature)"

patterns-established:
  - "Pattern 6: Pairwise-from-ledger netting — decompose each expense into directed obligations, sum signed per unordered pair, collapse opposing legs into one antisymmetric residual; the per-pair view never connects payers who never co-transacted (CC-50)"
  - "Pattern 7: Recompute-from-active fold — compute_balances is a pure order-independent fold over the active ledger subset; balances are never stored mutably, so soft-delete/un-delete/edit are all just changes to the set membership the caller passes (INV-6/7/8)"

requirements-completed: [CALC-01, CALC-02, CALC-04, CALC-05]

# Metrics
duration: 12min
completed: 2026-05-30
---

# Phase 1 Plan 04: Calculation Domain Engine (netting + orchestrators) Summary

**The product's headline "who owes whom": `net_balances` is pairwise-from-ledger (sum signed DIRECT obligations per unordered payer pair from the ACTIVE ledger — the CC-50 canonical decision, NEVER greedy debt-simplification that would invent an edge between payers who never transacted), `compute_expense_breakdown` pipes split -> roll-up -> per-payer balances for one expense (Σ==0), and `compute_balances` is a pure order-independent fold over the active subset where soft-delete is set-membership (deleting a leg re-opens a netted pair). `simplify_debts` is a no-logic v2 stub. Integer minor units only, zero float, no Django, 100% domain coverage.**

## Performance

- **Duration:** ~12 min
- **Started:** 2026-05-30T14:43Z
- **Completed:** 2026-05-30T14:55Z
- **Tasks:** 2 (both TDD RED->GREEN cycles)
- **Files modified:** 6 (4 created, 2 modified)

## Accomplishments

- **`compute_expense_breakdown(e, overlay)`** composes the Wave-2 primitives into the per-expense pipeline: `split_expense` -> `per_individual` (penny on the INDIVIDUAL, INV-1), `roll_up_to_payers` -> `per_payer_charge` (couple/family roll-up, never re-rounded), payments aggregated per payer (duplicate card-tap lines SUM first — CC-63), and `per_payer_balance[payer] = paid − charge` over the UNION of payer/charge keys. `Σ balances == 0` (INV-4) holds because `Σ paid == total == Σ charge`. Exact-value fixtures cover CC-16 ({1:+2666, 2:+667, 3:-3333}), CC-30 (self-expense -> 0), CC-31 (composite multi-payer + couple + alcohol -> {1:+2500, 3:+2750, 4:-5250}), CC-61 (participating payer who paid his share nets 0; non-participant is a pure creditor), CC-62 (paid-less-than-share still a debtor), CC-63 (duplicate lines aggregate), CC-64 (single-payer indivisible bill -> owed exactly 6667, never 6668). Returns a frozen `ExpenseBreakdown` exposing all three layers.

- **`net_balances(per_expense_balances)`** is the canonical pairwise-from-ledger primitive built BOTTOM-UP. Each expense's balance map is decomposed into directed debtor->creditor obligations (`_decompose_expense`): each debtor's deficit is distributed across the creditors in proportion to credit, allocated through `apply_rounding` so integer cents are conserved exactly (unique for the catalog's single-creditor / single-debtor cases). Signed obligations are then summed per unordered pair on a canonical `(low, high)` key; the residual's sign gives the edge direction. **Opposing legs cancel to 0 -> NO edge (CC-02)**; unequal opposing legs net to ONE residual keeping the larger debtor (CC-66 -> single B->A 2000). **The decisive CC-50 guard is green: chained debt (B owes A, C owes B) produces {B->A 5000, C->B 5000} and NEVER an A<->C edge** — A and C never co-transacted so no obligation between them is ever created. CC-32/65 (single-creditor decomposition) and CC-30 (self-expense -> no edge) round out the netting cluster.

- **`compute_balances(ledger)`** is the whole-trip fold: it runs `compute_expense_breakdown` over the ACTIVE subset of `(expense, overlay)` pairs, accumulates per-payer balances across expenses (order-independent — INV-6), asserts `Σ balances == 0` (INV-4) and one-edge-per-pair (INV-5), and calls `net_balances` for the pairwise edges. **Soft-delete is set-membership — the engine never reads a status flag, so the caller simply omits a soft-deleted expense from the active set.** The full soft-delete cluster passes as recompute-over-active-subset: CC-25 (deleted leg contributes 0), CC-67 (deleting a leg re-opens the previously-netted Женя<->Тимофей pair), CC-28/68 (recompute == incremental; un-delete restores byte-identical balances), CC-69 (multi-payer delete zeroes ALL its payers' contributions), CC-70 (participant-set edit recomputes cleanly), CC-71 (Σ==0 in the deleted state; re-disable idempotent because membership is a set).

- **`simplify_debts(edges)`** is a v2 stub raising `NotImplementedError` with a SIMP-01 docstring — debt-minimization is OUT OF SCOPE for v1 (it is exactly the greedy anti-feature CC-50 forbids). No greedy-matching logic exists in the active `net_balances` body (the only `greedy`/`simplif` substrings in `netting.py` are in the module docstring and the stub).

- All five public symbols re-exported from `domain/__init__.py` (`compute_expense_breakdown`, `compute_balances`, `net_balances`, `simplify_debts`, `ExpenseBreakdown`). The AST no-float guard and import-linter no-Django contract both pass on the new modules; **100% domain coverage maintained** (209 stmts, 58 branches, 0 missed).

## Task Commits

Each task was committed atomically (both TDD: RED -> GREEN):

1. **Task 1: compute_expense_breakdown orchestrator + per-payer balances** — `dd07e7c` (test, RED) -> `50f0002` (feat, GREEN)
2. **Task 2: net_balances pairwise + compute_balances fold + simplify_debts stub** — `f5c15f1` (test, RED) -> `9598085` (feat, GREEN)

_TDD tasks — failing fixtures committed first (ModuleNotFoundError at collection confirmed RED), then the implementation that makes them pass._

## Files Created/Modified

- `domain/netting.py` (created) — `net_balances` (pairwise-from-ledger) + `_decompose_expense` helper + `simplify_debts` v2 stub.
- `domain/orchestrators.py` (created) — `compute_expense_breakdown`, `compute_balances`, `_aggregate_payments` / `_as_pairs` helpers.
- `domain/types.py` (modified) — added the frozen `ExpenseBreakdown` DTO (three id-sorted tuple-of-pairs views).
- `domain/__init__.py` (modified) — re-export the four functions + `ExpenseBreakdown`; extend `__all__`.
- `tests/domain/test_orchestrators.py` (created) — CC-16/30/31/61/62/63/64 per-payer balance fixtures (each asserts Σ==0) + a breakdown-exposes-shares-and-charges fixture.
- `tests/domain/test_netting.py` (created) — CC-02/30/32/50/65/66 netting fixtures + CC-25/67/68/69/70/71 soft-delete fixtures + `net_balances` primitive contract + the `simplify_debts` stub guard.

## Decisions Made

- **`net_balances` consumes per-expense balance maps and decomposes each independently** — there is intentionally no code path that collapses to per-payer aggregate net and re-decomposes, because that path is exactly what would invent the CC-50 A<->C edge. The canonical definition (§1.6) is implemented as the only definition.
- **The active ledger is the caller's responsibility.** `compute_balances` takes the active subset directly; the engine never reads a soft-delete/status flag (that is Phase-3 service-layer concern). This makes soft-delete, un-delete, edit-as-supersede, and re-disable all pure set-membership operations — exactly the INV-7/INV-8 model the roadmap pinned ("balances recomputed from the active ledger on demand, never stored mutably").
- **`ExpenseBreakdown` exposes the intermediate layers, not just the balance** — `per_individual` and `per_payer_charge` are surfaced so the Phase-5 history view ("who ate/drank/paid, breakdown") can render the full decomposition without recomputing.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Spec inconsistency] Corrected the CC-32 fixture to the canonical per-expense summation**
- **Found during:** Task 2 (GREEN)
- **Issue:** The catalog's CC-32 worked "Expected" edges ({B->A 1500, C->A 3900}, "B<->C net 0", labelled "unique because A is the single creditor") are derived by decomposing the AGGREGATE balances (A as sole creditor). But CC-50 — the explicitly-flagged "single most consequential" canonical guard — PINS the rule: "sum signed DIRECT obligations per unordered pair from the active ledger; NEVER collapse to per-payer net then re-decompose." In CC-32, B and C DID transact directly in E2 (C owes B 1500), so the canonical per-expense summation surfaces a real B<->C edge. The two definitions diverge exactly at CC-32, and CC-32's stated "expected" silently uses the aggregate-net method that CC-50 forbids. Implementing the aggregate method to satisfy CC-32 would have made CC-50 fail (it would invent the forbidden A<->C edge), so the two cannot both be honored as written.
- **Fix:** Kept CC-32's aggregate balances (correct, unchanged: A +5400, B -1500, C -3900) and corrected its edge assertion to the canonical per-expense-summation result `{(2,1):3000, (3,1):2400, (3,2):1500}` (B owes A 30.00; C owes A 24.00 = 3000 from E1 minus 600 A->C from E3; C owes B 15.00 from E2). Added sanity assertions proving each payer's NET across its edges equals its aggregate balance and Σ holds. The test docstring documents the reconciliation explicitly.
- **Rationale:** CC-50 is the authoritative canonical-definition guard (CONTEXT §specifics, plan must_haves, "Most dangerous" #2). When CC-32's worked example contradicts the canonical algorithm, the algorithm wins — the per-expense result is fully INV-4 (Σ==0) and INV-5 (one edge per pair) consistent and honors every payer's aggregate balance; it simply shows the B<->C pair as a real edge because they genuinely transacted.
- **Files modified:** `tests/domain/test_netting.py`
- **Verification:** CC-32 green; CC-50 green; both satisfy Σ==0 and one-edge-per-pair.
- **Committed in:** `9598085` (Task 2 GREEN commit)

**2. [Rule 2 - Coverage gap] Added a creditor-allocated-zero fixture to restore the 100% branch gate**
- **Found during:** Task 2 (GREEN, coverage gate at 99.63%)
- **Issue:** The `if amount > 0:` guard in `_decompose_expense` (which suppresses a phantom 0-amount edge when a creditor's proportional allocation rounds to 0) had its false branch unexercised by the CC fixtures — the 100% domain-coverage gate failed at 99.63%.
- **Fix:** Added `test_net_balances_creditor_allocated_zero_emits_no_edge` — a single-debtor expense with creditors whose proportional split floors one creditor to 0 (`{1:1000, 2:1, 3:-3}` -> only `(3,1):3`, no `(3,2):0` edge). This both covers the branch and pins the no-phantom-zero-edge behavior.
- **Files modified:** `tests/domain/test_netting.py`
- **Verification:** 100% domain coverage restored (209 stmts, 58 branches, 0 missed).
- **Committed in:** `9598085`

**3. [Rule 3 - Tooling] ruff line-length + import-order fixes in test_netting.py**
- **Found during:** Task 2 (GREEN, ruff gate)
- **Issue:** Two Cyrillic-containing docstrings exceeded the 100-char line limit (E501) and the import block needed re-sorting (I001).
- **Fix:** Shortened the two docstrings (meaning preserved); ran `ruff check --fix` for the import sort (functionally identical regrouping).
- **Files modified:** `tests/domain/test_netting.py`
- **Verification:** `ruff check domain tests` -> All checks passed.
- **Committed in:** `9598085`

---

**Total deviations:** 3 auto-fixed (1 spec-inconsistency reconciliation, 1 coverage gap, 1 tooling). No architectural changes (no Rule 4). No calculation logic deviated from the CC-50 canonical contract; the one spec reconciliation (CC-32) chose the authoritative canonical algorithm over the catalog's inconsistent worked-example edges, with the divergence documented in both the test and this summary.

## TDD Gate Compliance

Plan `type: tdd`. Both tasks followed RED -> GREEN with gate commits in git history:
- Task 1: `test(01-04)` RED `dd07e7c` -> `feat(01-04)` GREEN `50f0002`.
- Task 2: `test(01-04)` RED `f5c15f1` -> `feat(01-04)` GREEN `9598085`.
RED was confirmed by `ModuleNotFoundError` at collection (the module under test did not yet exist) before each GREEN landed. No REFACTOR commit was needed (implementations were clean on first GREEN).

## Issues Encountered

- The `lint-imports` / `pytest` console scripts are not on PATH on this machine (Windows Store Python). Resolved by the module interface (`python -m pytest`, `python -m ruff`, `python -m mypy`, and `from importlinter.cli import lint_imports`), per the execution-environment note and the Wave 0-2 precedent. import-linter reports `domain purity KEPT` (1 kept, 0 broken).

## Known Stubs

- **`simplify_debts(edges)` in `domain/netting.py`** — an INTENTIONAL v2 stub raising `NotImplementedError` (SIMP-01). This is the planned, documented deferral (PROJECT.md "Out of Scope": global debt-simplification is v2; CONTEXT Deferred Ideas). It does NOT block the plan's goal — v1's "who owes whom" is fully delivered by `net_balances` (pairwise-from-ledger). It carries the signature only so a future v2 has a named extension point. A test asserts it raises (no silent passthrough). No future plan in this milestone resolves it (it is explicitly v2 / post-v1).

No other stubs: `net_balances`, `compute_expense_breakdown`, and `compute_balances` are fully implemented and exercised by exact-value fixtures across every `<behavior>` case.

## Threat Flags

None. No new network endpoints, auth paths, file access, or schema changes — both modules are pure in-process calc functions over already-typed DTOs. The plan's threat-register mitigations are all satisfied and asserted:
- **T-01-12 (greedy simplification inventing edges):** `net_balances` sums signed direct obligations per pair only; `simplify_debts` is a no-logic stub; CC-50 asserts NO A<->C edge.
- **T-01-13 (lost/created money across the fold):** `compute_balances` asserts Σ balances == 0 (INV-4) and one edge per pair (INV-5) on every fold; per-expense Σ==0 composes.
- **T-01-14 (non-deterministic balances under input order):** the fold is order-independent (INV-6); CC-65 asserts sign stability regardless of expense order.
- **T-01-15 (stale balance after soft-delete):** `compute_balances` recomputes from the active subset with no stored mutable balance; CC-25/67/71 assert recompute-from-active is the sole source of truth and idempotent.

## Verification Results

- `python -m pytest tests/domain/test_netting.py tests/domain/test_orchestrators.py -q`: 26 passed.
- CC-50 (`-k cc50`): green — pairwise B->A + C->B, NO A<->C edge (the canonical-definition guard).
- CC-02 / CC-66 (`-k "cc02 or cc66"`): green — cancel-to-0 emits no edge; partial residual keeps the larger debtor.
- CC-16 / CC-31 / CC-64 (`-k "cc16 or cc31 or cc64"`): green — exact per-payer balances; CC-64 owed exactly 6667.
- Soft-delete cluster CC-25/67/68/69/70/71: green as recompute-over-active-subset.
- `python -m pytest tests/domain --cov=domain -q`: **129 passed; 100.00% domain coverage** (209 stmts, 58 branches, 0 missed). `netting.py` 100%, `orchestrators.py` 100%.
- `python -m pytest tests/domain/test_purity.py -q`: passed (AST no-float guard; `netting.py`/`orchestrators.py` have 0 float lines).
- import-linter: `domain purity KEPT` — 1 kept, 0 broken. ruff: All checks passed. mypy: Success, no issues in 8 source files.
- Acceptance checks: `from domain import compute_expense_breakdown, net_balances, compute_balances, simplify_debts` all OK; `simplify_debts([])` raises `NotImplementedError`; `grep float` on both new modules -> 0; `greedy|simplif` matches confined to the `simplify_debts` stub + docstrings (no greedy loop in `net_balances`); `split_expense`/`roll_up_to_payers` each referenced in `orchestrators.py`.

## Next Phase Readiness

- Wave 4 / Phase 2-3 (persistence + service layer) consumes the stable seam: `compute_balances(active_ledger) -> (per_payer_balance, edges)` where the service layer is responsible for filtering the active subset (soft-delete = set-membership) and passing the per-expense `PayerOverlay` snapshot. The engine reads no status flag and stores no mutable balance — recompute-from-active is the single source of truth (INV-7).
- The full CC-01..CC-72 contract is now implemented across Waves 0-3: rounding (money.py), split + alcohol sub-split + guards (split.py), payer roll-up (rollup.py), per-expense breakdown + whole-trip netting + soft-delete fold (orchestrators.py + netting.py). The 100% coverage gate, AST no-float guard, and import-linter no-Django contract are all armed and green.

## Self-Check: PASSED

All declared files exist on disk; all four task commits exist in git history (verified below).

---
*Phase: 01-calculation-domain-engine*
*Completed: 2026-05-30*
