---
phase: 01-calculation-domain-engine
plan: 05
subsystem: testing
tags: [python, pytest, hypothesis, property-testing, corner-cases, coverage, purity, invariants]

# Dependency graph
requires:
  - phase: 01-04
    provides: "the full public engine API (apply_rounding, split_expense, roll_up_to_payers, net_balances, compute_expense_breakdown, compute_balances) + the CC-32 canonical reconciliation under CC-50"
  - phase: 01-03
    provides: "split_expense (food/alcohol sub-split, independent component rounding) + roll_up_to_payers (penny-before-rollup)"
  - phase: 01-02
    provides: "apply_rounding Hamilton allocator (remainder-DESC, id-ASC tie-break) + scale-agnostic to_minor/from_minor"
  - phase: 01-01
    provides: "frozen DTOs, AST no-float purity guard, import-linter no-Django contract, conftest builders + Hypothesis composite strategies"
provides:
  - "tests/domain/test_corner_cases.py — the CALC-06 proof artifact: the ENTIRE CORNER-CASES.md catalog (CC-01..CC-72 incl. every rejection case) as parametrized tables asserting exact minor-unit values, penny assignment, and rejection codes (81 cc-token tests)"
  - "tests/domain/test_properties.py — Hypothesis @given property tests proving INV-1..INV-8 over randomized valid inputs with exact-equality assertions only (11 @given)"
  - "tests/domain/conftest.py — two new composite strategies: valid_expense_with_components (INV-2) + expense_with_nonpositive_payment (INV-3 reject branch)"
  - "Finalized phase gates: domain/ coverage 100% (fail_under=100), lint-imports KEPT, AST float guard green"
affects: [persistence, api, service-layer, history-view, settle-up]

# Tech tracking
tech-stack:
  added: []  # test-only wave; no production code, no new runtime deps. Hypothesis already present from Wave 0.
  patterns:
    - "The catalog IS the deliverable: a single cohesive module groups CC cases by function-under-test into parametrized tables; each parametrize id embeds the lowercase ccNN token so `pytest -k ccNN` selects each fixture"
    - "Rejection rows assert BOTH pytest.raises(DomainValidationError) AND exc.value.code == the catalog code (the service layer maps codes, never message strings)"
    - "Property tests assert exact == only — never a fuzzy/near compare (a tolerance would be a confession of float drift, Pitfall 5); the engine is integer minor units so equality is the only correct relation"
    - "INV-6 determinism is proven by drawing st.permutations of participations/payments/expense-order and asserting byte-identical output (incl. penny assignment), not just equal sums"
    - "When a catalog worked-example 'expected' value conflicts with proven canonical engine behavior (CC-32 vs CC-50, CC-47b alcohol remainder), the catalog row follows the canonical engine and documents the divergence inline — never contradicts an earlier wave's corrected fixture"

key-files:
  created:
    - tests/domain/test_corner_cases.py
    - tests/domain/test_properties.py
  modified:
    - tests/domain/conftest.py

key-decisions:
  - "test_corner_cases.py is ONE cohesive catalog module (per RESEARCH Structure Rationale — the catalog is the CALC-06 artifact), grouped into parametrized tables by function-under-test rather than scattered across the per-module files (which keep their fixtures for failure locality)"
  - "CC-47b's expected per-person split follows canonical engine behavior: 29c x 7 = 203 (the float trap would give 202); food 4797/3 = 1599 each, alcohol 203/3 = 68/68/67 (remainder 2) -> {1667,1667,1666}. The catalog only pins the component == 203 and INV-2; the full triple is the engine's deterministic output, not a hand-quoted catalog value"
  - "CC-32 in the catalog follows the canonical CC-50 per-expense direct-obligation summation ({(2,1):3000,(3,1):2400,(3,2):1500}), carrying forward Wave-3's deviation #1 — the catalog's aggregate-net 'expected' edges are the method CC-50 forbids; B<->C is a real edge because they transacted in E2"
  - "INV-8 (soft-delete neutrality) is modeled as set-membership: a soft-deleted expense is simply omitted from the active set the caller passes; balances over the active set equal balances over the active set with the excluded entry omitted (the engine reads no status flag)"

patterns-established:
  - "Pattern 8: Catalog-as-proof — the full CORNER-CASES.md catalog lives in one parametrized module that IS the user-facing contract ('every fixture passes'); ccNN-token ids make per-case selection mechanical"
  - "Pattern 9: Invariant property suite — one Hypothesis @given per invariant over bounded valid-input strategies with exact-equality assertions; shrinking surfaces any counterexample the worked examples missed"

requirements-completed: [CALC-05, CALC-06]

# Metrics
duration: 14min
completed: 2026-05-30
---

# Phase 1 Plan 05: Calculation Domain Engine (CALC-06 proof — catalog + property suite) Summary

**The CALC-06 proof artifact: the ENTIRE CORNER-CASES.md catalog (CC-01..CC-72 incl. every rejection case) encoded as a single parametrized module asserting exact minor-unit values + penny assignment + rejection codes (81 cc-token tests), plus Hypothesis property tests proving INV-1..INV-8 over randomized valid inputs with exact-equality assertions only (11 @given) — then the phase gates closed: domain/ at 100% coverage, import-linter no-Django KEPT, AST no-float guard green. Test-only wave; zero production code.**

## Performance

- **Duration:** ~14 min
- **Started:** 2026-05-30T15:05Z
- **Completed:** 2026-05-30T15:19Z
- **Tasks:** 2 (both `type=auto`, test-only)
- **Files modified:** 3 (2 created, 1 modified)

## Accomplishments

- **`tests/domain/test_corner_cases.py` (the CALC-06 artifact)** — a single cohesive catalog module walking the ENTIRE CORNER-CASES.md §3 catalog as parametrized tables grouped by function-under-test:
  - **Rounding core** (apply_rounding direct): CC-03/04/05/06/35/41/42/44 (+top-tie companion)/29/54/45/47 (+empty-set CC-40 primitive, +deterministic-under-key-order CC-47, +zero-amount end-to-end CC-55).
  - **Alcohol sub-split** (split_expense): CC-07/08/13/49b/10/46b/40/12/48/43/14/45b/47b/15/47c/60 (+CC-46c by-volume==by-item equality).
  - **Payer overlay** (compute_expense_breakdown): CC-01/18/19/20/21/22/24/56/57/58/59 (+CC-23 per-expense snapshot freezes history).
  - **Multi-payer:** CC-16/30/61/62/63/64 (+CC-31 composite with overlay).
  - **Netting** (compute_balances): CC-02/32/50/66 (+CC-65 pure creditor + order-independence).
  - **Soft-delete:** CC-25/26/28/67/68/69/70/71 as recompute-over-active-subset (INV-8).
  - **Category/serialization:** CC-39 (non-food skips alcohol) + CC-38 (money as exact strings).
  - **Validation rejects** (each asserts the EXACT `.code`): CC-46/09/11/17/51/52/53 (+zero-line variant)/34/72 (+benign CC-49/CC-10-boundary).
  - Every parametrize id embeds the lowercase `ccNN` token; **81 cc-token tests collected** (>= the 70 threshold). The most-dangerous spot-check (cc01/02/44/48/50/56/08/23) and all rejection cases (cc09/11/17/34/46/51/52/53/72) pass.

- **`tests/domain/test_properties.py` (the INV-1..INV-8 proof)** — one `@given` property per invariant over the conftest composite strategies, exact `==` everywhere:
  - **INV-1** Σshares==total, no negative share, non-consumers (neither ate nor drank) get exactly 0.
  - **INV-2** food+alcohol==total and the per-person grand total conserves the bill; components non-negative and bounded.
  - **INV-3** Σpayments==total & each>0 for generated valid expenses; a paired non-positive-line strategy proves the guard REJECTS even when the sum matches (CC-53).
  - **INV-4** Σ per-payer balances==0 over random ledgers.
  - **INV-5** one antisymmetric edge per unordered pair, every amount>0, no self-edge.
  - **INV-6** shuffling participations/payments (per expense) AND expense order (per ledger) yields byte-identical shares, breakdown, balances, and edges (incl. penny assignment).
  - **INV-7** fresh recompute over the active set == the incremental running fold.
  - **INV-8** an excluded (omitted-from-active-set) expense contributes exactly 0; Σ==0 still holds in the activated state. 11 `@given` (one extra for the INV-3 reject branch).

- **`tests/domain/conftest.py`** extended with `valid_expense_with_components` (returns the resolved `(food, alcohol)` integers so INV-2 asserts component conservation without re-deriving) and `expense_with_nonpositive_payment` (sum-matches-but-negative-line for the INV-3 reject branch).

- **Phase gates finalized and green:** `pytest tests/domain --cov=domain --cov-fail-under=100` passes at **100.00%** (209 stmts, 58 branches, 0 missed) with the property tests added; `lint-imports` reports `domain purity KEPT` (1 kept, 0 broken); the AST no-float purity guard passes; ruff and mypy clean on the new test files. Full domain suite: **220 tests green.**

## Task Commits

Each task was committed atomically (test-only wave):

1. **Task 1: Full CORNER-CASES catalog as a parametrized table (CALC-06)** — `c8a9f9b` (test)
2. **Task 2: Hypothesis property tests for INV-1..INV-8 + coverage/purity finalization** — `f89bf3e` (test)

**Plan metadata:** committed separately with this SUMMARY + STATE/ROADMAP/REQUIREMENTS updates.

## Files Created/Modified

- `tests/domain/test_corner_cases.py` (created) — the consolidated CC-01..CC-72 catalog as parametrized tables; the CALC-06 proof artifact (1223 lines).
- `tests/domain/test_properties.py` (created) — Hypothesis `@given` property tests for INV-1..INV-8 (exact `==` only).
- `tests/domain/conftest.py` (modified) — two new composite strategies (`valid_expense_with_components`, `expense_with_nonpositive_payment`).

## Decisions Made

- **The catalog is one cohesive parametrized module, not a per-CC test explosion** — grouped by function-under-test (rounding / alcohol / overlay / multi-payer / netting / soft-delete / validation), each row terse via local builders. This is the CALC-06 artifact per RESEARCH Structure Rationale; the per-module test files from Waves 1-3 keep their own fixtures for failure locality.
- **Canonical engine behavior wins over catalog worked-example arithmetic where they diverge** — CC-32 follows the CC-50 per-expense summation (carrying forward Wave-3 deviation #1, never re-litigated); CC-47b's full per-person triple `{1667,1667,1666}` is the engine's deterministic output (alcohol 203 carries remainder 2), with the catalog pinning only the component `== 203` (the float-trap value) and INV-2.
- **INV-8 is set-membership neutrality** — soft-delete is modeled as the caller omitting the entry from the active subset; no status flag is read, so "excluded" and "contributes 0" are the same fact.

## Deviations from Plan

None - plan executed exactly as written.

Two execution-time computations of catalog "expected" values were resolved in favor of canonical engine behavior (NOT plan deviations — the plan explicitly instructs to follow canonical behavior when a catalog value conflicts):

- **CC-47b per-person split:** the plan/catalog pins the alcohol component `== 203` (the float trap gives 202) and INV-2; my first hand-quoted per-person triple was arithmetically wrong (I miscounted the alcohol remainder as 1, it is 2). Corrected the row to the engine's deterministic `{1667,1667,1666}`. The float-trap intent (203 not 202) is preserved.
- **CC-32 edges:** followed the canonical CC-50 per-expense direct-obligation summation (Wave-3's already-proven reconciliation), with the divergence from the catalog's aggregate-net "expected" documented inline on the row and in the module docstring — exactly as the plan's `<sequential_execution>` note instructs.

---

**Total deviations:** 0 (plan executed as written). Two catalog expected-value computations followed canonical engine behavior per explicit plan instruction.
**Impact on plan:** None — the contract is fully encoded; the two canonical-behavior choices are consistent with the proven Wave-1..3 engine and the CC-50 authoritative rule.

## Issues Encountered

- `pytest --collect-only -q` on this pytest version prints only a summary count (not per-node ids), so the acceptance check's `grep -c "cc"` against `-q` output returned 0. Verified the `>= 70` criterion via `pytest --collect-only` (non-`-q`) `| grep -c -i "cc"` -> **81**.
- `lint-imports` / `pytest` console scripts are not on PATH (Windows, per the execution-environment note). Used the module interface throughout: `python -m pytest`, `python -m ruff`, `python -m mypy`, and `from importlinter.cli import lint_imports`.
- mypy flagged a `# type: ignore[import-not-found]` on the conftest relative import as unused (the import resolves fine) — removed it; mypy on both new test files now passes clean.

## Known Stubs

None introduced. (`simplify_debts` remains the documented v2 stub from Wave 3 — out of scope for this milestone, not touched here.) Every accepting catalog row asserts exact values; every rejection row asserts the exact `.code`.

## Threat Flags

None. Test-only wave over a pure in-process library — no network endpoints, auth paths, file access, or schema changes. The plan's threat-register mitigations are all satisfied and asserted:
- **T-01-16 (phantom/lost cent):** INV-1/INV-2/INV-4 Hypothesis properties assert exact conservation over hundreds of generated inputs; the full catalog asserts exact values.
- **T-01-17 (non-deterministic penny):** INV-6 shuffle property asserts byte-identical output incl. penny assignment; CC-27/CC-47 in the catalog.
- **T-01-18 (money path past the purity gate):** `--cov-fail-under=100` on domain/ + AST float guard + import-linter no-Django run as the phase gate, all green.
- **T-01-19 (stale soft-delete contribution):** INV-7/INV-8 properties assert recompute-from-active == incremental and excluded-entry neutrality; CC-25/67/68/69/70/71 in the catalog.

## Verification Results

- `pytest tests/domain/test_corner_cases.py -q`: green (81 cc-token tests).
- `pytest tests/domain/test_corner_cases.py -k "cc01 or cc02 or cc44 or cc48 or cc50 or cc56 or cc08 or cc23" -x -q`: green (most-dangerous fixtures).
- `pytest tests/domain/test_corner_cases.py -k "cc09 or cc11 or cc17 or cc34 or cc46 or cc51 or cc52 or cc53 or cc72" -x -q`: green (all rejection codes).
- `pytest tests/domain/test_corner_cases.py --collect-only | grep -c -i cc`: **81** (>= 70).
- `pytest tests/domain/test_properties.py -q`: green; `-k "inv1 or inv4 or inv6 or inv7" -x -q`: green; `@given` count = **11** (>= 8); tolerance/approx grep = **0** lines.
- `pytest tests/domain --cov=domain --cov-report=term-missing --cov-fail-under=100`: **220 passed; 100.00% domain coverage** (209 stmts, 58 branches, 0 missed).
- `lint-imports`: `domain purity KEPT` (1 kept, 0 broken). `pytest tests/domain/test_purity.py -q`: green (no float in the money path).
- ruff: All checks passed. mypy (gate `files=["domain"]`): Success, 8 source files; mypy on the two new test files: Success.

## Next Phase Readiness

- **The engine is proven correct against the full verified contract before any I/O exists** — Phase 1 Success Criteria 1 (every CORNER-CASES fixture passes), 2 (INV-1..INV-8 properties), and 4 (~100% coverage + import-linter + AST guard) are all satisfied and mechanically enforced.
- Phase 2/3 (persistence + service layer) inherits a frozen, fully-tested seam: `compute_balances(active_ledger) -> (per_payer_balance, edges)` with the service layer responsible for filtering the active subset (soft-delete = set-membership) and passing the per-expense `PayerOverlay` snapshot. The two purity gates and the 100%-coverage gate are armed and will fail any regression in the engine.

## Self-Check: PASSED

All declared files exist on disk (`tests/domain/test_corner_cases.py`, `tests/domain/test_properties.py`, `tests/domain/conftest.py`, `01-05-SUMMARY.md`); both task commits exist in git history (`c8a9f9b`, `f89bf3e`).

---
*Phase: 01-calculation-domain-engine*
*Completed: 2026-05-30*
