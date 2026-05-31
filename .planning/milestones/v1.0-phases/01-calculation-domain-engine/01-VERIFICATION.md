---
phase: 01-calculation-domain-engine
verified: 2026-05-30T00:00:00Z
status: passed
score: 19/19 must-haves verified
overrides_applied: 0
---

# Phase 1: Calculation Domain Engine — Verification Report

**Phase Goal:** A pure Python `domain/` package computes splits, alcohol sub-splits, payer roll-up, largest-remainder rounding, and pairwise-from-ledger net balances entirely in integer minor units — proven correct against the full verified corner-case contract (CORNER-CASES.md) and invariants INV-1..INV-8 before any I/O exists.
**Verified:** 2026-05-30
**Status:** PASSED
**Re-verification:** No — initial verification

---

## Goal Achievement

### Observable Truths (Roadmap Success Criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| SC-1 | Every CC-01..CC-72 fixture (incl. rejection cases) passes as an automated parametrized test asserting exact per-person/per-payer minor-unit values and penny assignment | VERIFIED | 81 tests in `test_corner_cases.py`; all pass. Parametrize ids embed `ccNN` tokens. All major catalog groups represented: rounding (CC-03..47), alcohol sub-split (CC-07..47c), payer overlay (CC-01..59), multi-payer (CC-16..64), netting (CC-02..66), soft-delete (CC-25..71), validation rejects (CC-09..72). |
| SC-2 | Hypothesis property tests prove INV-1..INV-8 over randomized valid inputs | VERIFIED | `test_properties.py` has 11 `@given`-decorated properties (>= 8 required). INV-1..INV-8 each have a property. CR-01 (multi-payer) has a dedicated strategy and property. All pass. |
| SC-3 | "Who owes whom" is pairwise-from-ledger net — antisymmetric, no invented edges between non-transacting payers, not greedy debt-simplification | VERIFIED | CC-50 explicit test passes: edges `{B->A 5000, C->B 5000}`, and `frozenset({A,C})` asserted absent. `simplify_debts` raises `NotImplementedError`. `_decompose_expense` rejects multi-creditor/multi-debtor with `AMBIGUOUS_MULTI_PAYER_NETTING`. |
| SC-4 | Money is integer minor units of opaque scale throughout; CI/import guard fails if domain imports Django or uses float in money path | VERIFIED | `lint-imports` exits 0 ("domain purity KEPT"). AST float guard (`test_purity.py`) passes on all 6 domain files. No `float` call, float literal, or annotation found. `to_minor`/`from_minor` use explicit `exponent` arg (no hardcoded ÷100). CC-29 and CC-54 both pass in test catalog. |
| SC-5 | Open decisions pinned by tests: zero-total accepted (CC-55), negative total rejected (CC-46), by-volume is ROUND_HALF_UP (CC-45b), tie-break is remainder-DESC then person_id-ASC (CC-44) | VERIFIED | `test_cc55_zero_total_expense_accepted_no_op` passes. `cc46_negative_total` rejection test passes. `cc45b_byvolume_fractional_cent_round_half_up` passes (1333*1.5=2000). `cc44_unequal_remainder_desc` passes ({1:2,2:2,3:3} for 2.20/2.30/2.50 -> 7). |

**Score:** 5/5 roadmap success criteria verified

---

### Must-Haves from PLAN Frontmatter (all plans, merged)

| # | Must-Have Truth | Source Plan | Status | Evidence |
|---|----------------|------------|--------|----------|
| 1 | `pytest tests/domain` runs green on the scaffold suite (framework wired) | 01-01 | VERIFIED | 237 tests pass in 112.70s |
| 2 | lint-imports passes with the forbidden-Django contract active | 01-01 | VERIFIED | "domain purity KEPT" — 1 kept, 0 broken |
| 3 | Frozen DTOs (ExpenseInput, ParticipationInput, AlcoholLineInput, PaymentInput, PayerOverlay, Edge) are importable and immutable | 01-01 | VERIFIED | `@dataclass(frozen=True, slots=True)` on all 6 DTOs; `test_scaffold.py` tests freeze |
| 4 | DomainValidationError carries a stable code attribute | 01-01 | VERIFIED | `DomainValidationError.__init__` sets `self.code = code` |
| 5 | apply_rounding sums to total_minor exactly for every input (no cent lost or created) | 01-02 | VERIFIED | INV-1 asserted on every catalog row; Hypothesis property `test_inv1_shares_sum_to_total_no_negatives` passes |
| 6 | Tie-break is remainder DESC primary, person_id ASC secondary (CC-44 passes) | 01-02 | VERIFIED | `cc44_unequal_remainder_desc` and `cc44_companion_top_tie_id_asc` both pass |
| 7 | Engine works in opaque integer minor units with no hardcoded ÷100 (CC-29, CC-54 pass) | 01-02 | VERIFIED | `cc29_three_decimal_currency` (1000/3 -> 334/333/333) and `cc54_zero_decimal_currency` (100/3 -> 34/33/33) pass |
| 8 | By-volume fractional-cent quantization uses ROUND_HALF_UP exactly once (CC-45b) | 01-02 | VERIFIED | `cc45b_byvolume_fractional_cent_round_half_up` passes; `ROUND_HALF_UP` confirmed in `money.py` |
| 9 | By-volume price×qty uses integer/Decimal math, never float (CC-47b) | 01-02 | VERIFIED | `cc47b_byvolume_float_trap_integer_math` passes (29*7=203, not 202); AST guard confirms no float |
| 10 | Food/alcohol components rounded INDEPENDENTLY; CC-43/CC-48 pass | 01-03 | VERIFIED | `cc48_everyone_drank_both_components_remainder` passes (3335/3333/3333, not 3334/3334/3333); `cc43_both_components_remainder_same_id` passes |
| 11 | Alcohol lines aggregate to one integer component BEFORE single split (CC-47c); by-volume==by-item for same resolved amount (CC-46c) | 01-03 | VERIFIED | `cc47c_combined_lines_round_once` passes (400/3 -> 134/133/133); `test_cc46c_byvolume_equals_byitem_for_same_resolved_amount` passes |
| 12 | Alcohol tie-break uses the GLOBAL person_id (CC-08) | 01-03 | VERIFIED | `cc08_byitem_penny_on_lowest_id_drinker` passes — penny on id=1 (lowest-id global drinker) |
| 13 | Pennies assigned at INDIVIDUAL level BEFORE roll-up (CC-24/CC-56) | 01-03 | VERIFIED | `cc24_couple_double_weight_remainder` (node 6667 = 3334+3333) and `cc56_two_dependents_both_cents_stack` (node P=4004, both cents) pass |
| 14 | Roll-up reads per-expense PayerOverlay snapshot; absent settled_by targets materialize as nodes (CC-19/CC-23/CC-57) | 01-03 | VERIFIED | `cc57_absent_settled_by_target_materializes` and `test_cc23_overlay_snapshot_does_not_rewrite_history` pass; `roll_up_to_payers` only reads passed overlay |
| 15 | compute_expense_breakdown turns one ExpenseInput+overlay into per-person shares, per-payer charges, and per-payer balances (Σpaid − Σcharge) | 01-04 | VERIFIED | `test_multipayer_catalog` and `test_payer_overlay_catalog` pass (CC-16: {1:2666, 2:667, 3:-3333}; Σ=0) |
| 16 | net_balances is pairwise-from-ledger: sum signed direct obligations per unordered pair; opposing legs cancel (CC-02); partial residual keeps larger debtor (CC-66) | 01-04 | VERIFIED | `cc02_two_day_cancel_one_pair` (Женя↔Тимофей nets to 0), `cc66_partial_net_keeps_larger_debtor` both pass |
| 17 | Pairwise-from-ledger is NOT greedy (CC-50); simplify_debts is a no-logic stub | 01-04 | VERIFIED | `cc50_chained_debt_no_a_c_edge` passes (B->A + C->B; no A<->C); `simplify_debts` raises `NotImplementedError` |
| 18 | compute_balances is a pure fold over the ACTIVE ledger; soft-delete = excluded entry; recompute == incremental (CC-25/CC-67/CC-68/CC-28) | 01-04 | VERIFIED | All soft-delete tests (CC-25/26/28/67/68/69/70/71) pass; INV-7 property passes |
| 19 | Coverage on domain/ is 100% (fail_under=100 gate passes); lint-imports clean; AST purity guard green | 01-05 | VERIFIED | `--cov-fail-under=100` passed: 100% coverage on all 8 domain files (233 stmts, 0 miss, 78 branches, 0 partial) |

**Score:** 19/19 must-haves verified

---

### Required Artifacts

| Artifact | Expected | Status | Details |
|----------|----------|--------|---------|
| `domain/__init__.py` | Public API re-exports for all waves | VERIFIED | Exports all 6 public functions + DTOs + error codes |
| `domain/types.py` | Frozen DTOs + PayerOverlay.resolve + ExpenseBreakdown | VERIFIED | 151 lines; `@dataclass(frozen=True, slots=True)` on all 6 DTOs + Edge + ExpenseBreakdown |
| `domain/errors.py` | DomainValidationError + 10 error codes | VERIFIED | 62 lines; 10 error constants including the post-review additions (ALCOHOL_LINE_INVALID, AMBIGUOUS_MULTI_PAYER_NETTING, OVERLAY_DUPLICATE_PERSON) |
| `domain/money.py` | `apply_rounding`, `to_minor`, `from_minor`, `resolve_volume_line_minor` | VERIFIED | 176 lines; all 4 functions present; ROUND_HALF_UP confirmed; ROUND_FLOOR used for negative-safe floor |
| `domain/split.py` | `split_expense` with food/alcohol sub-split + guards | VERIFIED | 211 lines; 2 `apply_rounding` calls (food + alcohol independent); no float |
| `domain/rollup.py` | `roll_up_to_payers` | VERIFIED | 55 lines; 0 `apply_rounding` calls (confirmed); reads only passed overlay |
| `domain/netting.py` | `net_balances` (pairwise) + `simplify_debts` stub | VERIFIED | 153 lines; rejects multi-creditor/multi-debtor with AMBIGUOUS_MULTI_PAYER_NETTING; stub raises NotImplementedError |
| `domain/orchestrators.py` | `compute_expense_breakdown` + `compute_balances` | VERIFIED | 146 lines; calls `split_expense` and `roll_up_to_payers`; INV-4/INV-5 enforced with explicit `raise AssertionError` (not stripped by `-O`) |
| `tests/domain/test_corner_cases.py` | Full CC-01..CC-72 parametrized catalog | VERIFIED | 81 tests collected; all pass; every test id embeds `ccNN` token |
| `tests/domain/test_properties.py` | Hypothesis @given properties for INV-1..INV-8 | VERIFIED | 11 `@given` decorators; zero `approx`/`tolerance` uses (exact == only) |
| `pyproject.toml` | pytest config + coverage fail_under=100 | VERIFIED | `tool.pytest.ini_options` and `fail_under = 100` present |
| `.importlinter` | Forbidden-Django purity contract | VERIFIED | "domain purity KEPT" |

---

### Key Link Verification

| From | To | Via | Status | Details |
|------|----|-----|--------|---------|
| `domain/split.py` | `domain.money.apply_rounding` | independent food + alcohol rounding calls | WIRED | `grep -c "apply_rounding" domain/split.py` = 2 (two independent calls) |
| `domain/rollup.py` | `domain.types.PayerOverlay.resolve` | per-expense overlay snapshot lookup | WIRED | `resolve` called in the accumulation loop |
| `domain/orchestrators.py` | `domain.split.split_expense` | per-expense breakdown pipeline | WIRED | `split_expense(e)` at line 74 |
| `domain/orchestrators.py` | `domain.rollup.roll_up_to_payers` | individual shares → payer nodes | WIRED | `roll_up_to_payers(per_individual, overlay)` at line 75 |
| `domain/netting.py` | `domain.types.Edge` | one antisymmetric edge per transacting pair | WIRED | `Edge(debtor_payer_id=..., creditor_payer_id=..., amount_minor=...)` in `net_balances` |
| `domain/money.py` | `decimal.ROUND_HALF_UP` | quantize the by-volume fractional-cent line | WIRED | `from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal` at top of money.py |
| `tests/domain/test_corner_cases.py` | `domain` (all public functions) | parametrized fixture catalog | WIRED | Imports `apply_rounding`, `compute_balances`, `compute_expense_breakdown`, `split_expense` from `domain` |
| `tests/domain/test_properties.py` | `tests/domain/conftest.py` strategies | `@given(valid_expense())` etc. | WIRED | Imports `valid_expense`, `valid_expense_with_components`, `valid_ledger`, `valid_multipayer_expense`, `expense_with_nonpositive_payment` |

---

### Data-Flow Trace (Level 4)

Not applicable — this is a pure computation library with no I/O, external services, or data stores. All data flows via in-process function arguments and return values. The test suite itself constitutes the data source.

---

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Public API (all 6 functions) importable from `domain` | `python -c "from domain import apply_rounding, split_expense, roll_up_to_payers, net_balances, compute_expense_breakdown, compute_balances"` | exit 0 | PASS |
| CC-44 tie-break (remainder DESC beats id ASC) | `pytest tests/domain/test_corner_cases.py -k cc44_unequal` | 1 passed | PASS |
| CC-50 pairwise-not-greedy (no A<->C edge invented) | `pytest tests/domain/test_corner_cases.py -k cc50` | 1 passed | PASS |
| CC-24/CC-56 penny-before-rollup | `pytest tests/domain/test_corner_cases.py -k "cc24 or cc56"` | 2 passed | PASS |
| CC-43/CC-48 independent rounding | `pytest tests/domain/test_corner_cases.py -k "cc43 or cc48"` | 2 passed | PASS |
| 100% branch coverage + fail_under gate | `pytest tests/domain --cov=domain --cov-fail-under=100` | exit 0; 100% coverage | PASS |
| Domain purity (no Django imports) | `python -c "from importlinter.cli import lint_imports; lint_imports()"` | "domain purity KEPT — 1 kept, 0 broken" | PASS |
| No float in money path (AST guard) | `pytest tests/domain/test_purity.py` | 6 passed | PASS |
| Full test suite | `pytest tests/domain` | 237 passed | PASS |
| simplify_debts is a no-logic v2 stub | `python -c "from domain import simplify_debts; simplify_debts([])"` | raises NotImplementedError | PASS |

---

### Requirements Coverage

| Requirement | Source Plan(s) | Description | Status | Evidence |
|-------------|---------------|-------------|--------|----------|
| CALC-01 | 01-03, 01-04 | Per-participant share computed and rolled up to payer | SATISFIED | `split_expense` + `roll_up_to_payers` pipeline; CC-01/CC-24/CC-56/CC-57 all pass |
| CALC-02 | 01-04 | Per-payer balances + pairwise "who owes whom" net view | SATISFIED | `compute_expense_breakdown` + `net_balances`; CC-02/CC-16/CC-50/CC-66 pass |
| CALC-03 | 01-01, 01-02 | All money in exact minor units; largest-remainder rounding with deterministic tie-break | SATISFIED | 100% coverage gate passes; AST + import-linter purity guards pass; CC-44/CC-29/CC-54 pass |
| CALC-04 | 01-04 | Balances net across expenses; mutual debts cancel | SATISFIED | CC-02 (cancel to 0) and CC-66 (partial residual) pass; Hypothesis INV-4 property passes |
| CALC-05 | 01-04, 01-05 | Recompute from active ledger; INV-1..INV-8 always hold | SATISFIED | 11 Hypothesis properties for INV-1..INV-8 all pass; soft-delete tests (CC-25/67/68) pass |
| CALC-06 | 01-01, 01-05 | Automated tests cover all CORNER-CASES.md scenarios + property tests for invariants | SATISFIED | 81 parametrized tests in `test_corner_cases.py` + 11 `@given` properties; 237 total tests pass |

All 6 CALC-xx requirements: SATISFIED. No orphaned requirements for Phase 1.

---

### Anti-Patterns Found

| File | Pattern | Severity | Impact |
|------|---------|----------|--------|
| None | — | — | No TBD/FIXME/XXX/TODO markers found in any `domain/` file. No `return null`/stub patterns. No float literals or `float()` calls in the money path. |

The `simplify_debts` stub (`raises NotImplementedError`) is a deliberate v2 deferral, not a stub anti-pattern — it is documented, tested, and the deferral is explicit in the error message and docstring. This is consistent with the PLAN's specified behavior.

---

### Probe Execution

No probe scripts declared or conventionally present for this phase. Step 7c: SKIPPED (pure library — no CLI entry points, no migration scripts, no runnable probe scripts; the test suite is the complete verification mechanism).

---

### Human Verification Required

None. The engine is fully automated and deterministic. All phase success criteria are verifiable programmatically and have been verified. The 01-05-PLAN.md explicitly states: "the engine is fully automated/deterministic — VALIDATION.md records zero manual-only verifications. No `<human-check>` needed; the full suite + coverage + purity gates are the phase sign-off."

---

## Gaps Summary

No gaps. All 19 must-haves verified, all 5 roadmap success criteria verified, all 6 CALC-xx requirements satisfied, all 237 tests pass with 100% branch coverage, domain purity contract held, AST float guard passes.

**Post-review note:** The REVIEW.md identified 3 critical issues (CR-01..03) and 5 warnings (WR-01..05), all of which were resolved before this verification (commits e27cbcf through 39fbf7a). The 237-test count reflects the expanded test suite including the post-review additions (negative total guard, alcohol line validation, ambiguous multi-payer netting, duplicate overlay rejection, INV-4/INV-5 explicit raises). The REVIEW status is `resolved` with gates confirmed.

---

_Verified: 2026-05-30_
_Verifier: Claude (gsd-verifier)_
