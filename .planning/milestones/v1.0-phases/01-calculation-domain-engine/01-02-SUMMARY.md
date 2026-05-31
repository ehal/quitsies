---
phase: 01-calculation-domain-engine
plan: 02
subsystem: api
tags: [python, decimal, hamilton, largest-remainder, rounding, money, minor-units, round-half-up, pytest]

# Dependency graph
requires:
  - phase: 01-01
    provides: "pyproject + dev tooling, frozen DTOs (domain/types.py), typed errors (domain/errors.py), AST no-float purity guard, import-linter no-Django contract, Hypothesis strategies"
provides:
  - "domain/money.py — the single canonical largest-remainder (Hamilton) allocator apply_rounding (integer-floor variant, tie-break remainder DESC -> id ASC)"
  - "Scale-agnostic minor-unit helpers to_minor/from_minor (per-currency exponent, no hardcoded ÷100)"
  - "By-volume fractional-cent quantizer resolve_volume_line_minor (ROUND_HALF_UP, applied once)"
  - "Public re-export of apply_rounding/to_minor/from_minor from domain/__init__.py"
  - "tests/domain/test_money.py — rounding-core fixtures CC-03..06,27,29,30,35,40,41,42,44,45,45b,47,47b,54,55 + to_minor/from_minor round-trip (CC-38)"
affects: [split, rollup, netting, compute_expense_breakdown, compute_balances, persistence, api]

# Tech tracking
tech-stack:
  added: []  # zero new runtime deps — stdlib decimal only
  patterns:
    - "Single canonical division primitive: every money split routes through apply_rounding (no second rounding path)"
    - "Integer-floor Hamilton allocator needs no rounding mode; Decimal only for the by-volume quantization"
    - "Tie-break sort key (-(fraction), person_id): fractional remainder DESC PRIMARY, person_id ASC SECONDARY (CC-44)"
    - "Scale enters only via explicit per-currency exponent arg (to_minor/from_minor); allocator is scale-blind"
    - "ROUND_HALF_UP pinned for fractional-cent quantization (banker's ROUND_HALF_EVEN default is non-reproducible)"

key-files:
  created:
    - domain/money.py
    - tests/domain/test_money.py
  modified:
    - domain/__init__.py

key-decisions:
  - "Integer-floor allocator variant (RESEARCH A4): int() truncates non-negative ideal shares = floor; no rounding-mode decision inside the allocator"
  - "from_minor builds its quantum dynamically via Decimal(1).scaleb(-exponent) — never a hardcoded Decimal('0.01'), keeping the helper scale-agnostic (CC-29/54)"
  - "resolve_volume_line_minor quantizes price×qty exactly once with ROUND_HALF_UP (CC-45b); the per-line product, not a re-rounded sum"
  - "Added pytest.param ids (cc03/cc29/cc44/cc54...) so corner-case subsets are selectable by -k for the acceptance gates"

patterns-established:
  - "Pattern 1: Canonical Hamilton allocator — sole sum-preserving money-division primitive, proven by CC-44 (the unequal-fraction tie-break)"
  - "Pattern 2: Scale-agnostic minor-unit conversion — exponent is an explicit per-currency arg, no ÷100 in the engine"
  - "Pattern 3: Exact == invariant assertion — every fixture asserts sum(out) == total with no tolerance (PITFALLS Pitfall 5)"

requirements-completed: [CALC-03]

# Metrics
duration: 9min
completed: 2026-05-30
---

# Phase 1 Plan 02: Calculation Domain Engine (money.py) Summary

**Canonical largest-remainder (Hamilton) allocator with the remainder-DESC→id-ASC tie-break (CC-44 green), plus scale-agnostic to_minor/from_minor helpers and a ROUND_HALF_UP by-volume quantizer — integer/Decimal only, zero float, no hardcoded ÷100.**

## Performance

- **Duration:** ~9 min
- **Started:** 2026-05-30T14:15Z
- **Completed:** 2026-05-30T14:24Z
- **Tasks:** 2 (both TDD RED→GREEN cycles)
- **Files modified:** 3 (2 created, 1 modified)

## Accomplishments
- `apply_rounding` — the single canonical largest-remainder allocator: integer-floor distribution with the `(-(fraction), person_id)` sort key. The fractional remainder is the PRIMARY key (DESC via negation), `person_id` is ONLY the secondary tie-break, so CC-44's unequal fractions correctly send the cent to id3 (0.50) over id1, not the other way round.
- Sums to total EXACTLY for every fixture (INV-1, asserted with `==` and no tolerance), is scale-agnostic (CC-29 3-decimal and CC-54 0-decimal both green, no ÷100), and handles empty/zero/n=1 edges without error (CC-40/45/30/55).
- `resolve_volume_line_minor` quantizes a by-volume `price × qty` to integer minor units with `ROUND_HALF_UP`, applied exactly once (CC-45b: 1999.5 → 2000), in Decimal/integer math so the CC-47b float trap (0.29×7 → 202) cannot occur.
- `to_minor`/`from_minor` round-trip exactly across exponents 0/2/3 via an explicit per-currency exponent (CC-38/29/54), with `from_minor` quantizing to the right number of places for string-safe serialization.
- Public re-export of `apply_rounding`/`to_minor`/`from_minor` from `domain/__init__.py`; the AST purity guard now scans the populated `money.py` and passes; 100% domain coverage maintained.

## Task Commits

Each task was committed atomically (both are TDD tasks: RED → GREEN):

1. **Task 1: apply_rounding (Hamilton allocator)** — `c8362c9` (test, RED) → `af94e2f` (feat, GREEN)
2. **Task 2: Minor-unit helpers + ROUND_HALF_UP by-volume quantizer** — `ba2090b` (test, RED) → `fd782f4` (feat, GREEN)

_Note: TDD tasks — failing fixtures committed first, then the implementation that makes them pass._

## Files Created/Modified
- `domain/money.py` (created) — `apply_rounding` (Hamilton allocator), `resolve_volume_line_minor` (ROUND_HALF_UP by-volume quantizer), `to_minor`/`from_minor` (scale-agnostic conversion).
- `tests/domain/test_money.py` (created) — rounding-core fixtures (CC-03..06,27,29,30,35,40,41,42,44,45,47,55), by-volume quantizer fixtures (CC-45b/47b + HALF_UP-vs-HALF_EVEN boundary), and to_minor/from_minor round-trip across exponents (CC-38/29/54).
- `domain/__init__.py` (modified) — re-export `apply_rounding`, `to_minor`, `from_minor` and add them to `__all__`.

## Decisions Made
- **Integer-floor allocator variant** (RESEARCH A4): `int()` truncates a non-negative `Decimal` toward zero, which is the floor; this avoids any rounding-mode decision inside the allocator. Decimal/ROUND_HALF_UP are used only in the by-volume quantizer and the conversion helpers.
- **`from_minor` quantum built dynamically** via `Decimal(1).scaleb(-exponent)` rather than a literal `Decimal("0.01")` — keeps the helper scale-agnostic so a stray 2-decimal assumption cannot leak in (CC-29/54).
- **`pytest.param` ids added** to the equal-split parametrize block (cc03/cc29/cc44/cc54…) so the plan's acceptance-gate subsets (`-k "cc29 or cc54"`, `-k cc44`) actually select and run those exact cases.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Quality] Reworded money.py docstrings to avoid the literal `float`/`100` substrings**
- **Found during:** Task 1 (GREEN, acceptance-criteria grep checks)
- **Issue:** Acceptance criteria require `grep -nE 'float' domain/money.py` and the hardcoded-`100` grep to return zero lines, but explanatory docstrings contained the literal substrings `float` (in "no float") and `÷100` even though no actual `float` type/call/literal nor any `/100` scale operation existed. (Same precedent as Wave 0.)
- **Fix:** Reworded the prose to "no binary IEEE-754 in the money path" and "no hardcoded divide-by-hundred" — meaning preserved, literal substrings removed. The authoritative no-float check remains the AST guard in `test_purity.py` (which scans `money.py` and passes).
- **Files modified:** `domain/money.py`
- **Verification:** both greps now return zero lines; `test_purity.py` green on the populated `money.py`.
- **Committed in:** `af94e2f` (Task 1 GREEN commit)

**2. [Rule 1 - Quality] ruff import-sort on the test file**
- **Found during:** Task 1 (GREEN) and Task 2 (RED)
- **Issue:** ruff flagged I001 (un-sorted import block) after adding the `domain.money` import.
- **Fix:** Ran `ruff check --fix` (import ordering only); no logic change.
- **Files modified:** `tests/domain/test_money.py`
- **Verification:** `ruff check domain tests` → "All checks passed!"
- **Committed in:** `af94e2f`, `ba2090b`

**3. [Rule 1 - Bug] Corrected a non-discriminating HALF_UP boundary assertion in the test**
- **Found during:** Task 2 (RED authoring)
- **Issue:** An initial boundary case used `15 * 0.5 = 7.5`, which rounds to 8 under BOTH ROUND_HALF_UP and ROUND_HALF_EVEN (8 is even) — so it would NOT have distinguished the two modes, defeating the test's purpose.
- **Fix:** Replaced with `45 * 0.5 = 22.5` (HALF_UP → 23, HALF_EVEN → 22), a genuinely discriminating case; kept `5 * 0.5 = 2.5` (HALF_UP → 3, HALF_EVEN → 2).
- **Files modified:** `tests/domain/test_money.py`
- **Verification:** test passes against the ROUND_HALF_UP implementation; the case now fails under HALF_EVEN.
- **Committed in:** `ba2090b` (Task 2 RED commit)

---

**Total deviations:** 3 auto-fixed (2 quality, 1 test-bug). No architectural changes (no Rule 4).
**Impact on plan:** All auto-fixes were necessary to satisfy the literal acceptance-criteria greps, the quality gates, and to make the HALF_UP boundary test actually discriminating. No calculation logic deviated from the verified CORNER-CASES contract; no scope creep (split/rollup/netting correctly deferred to Waves 2-4).

## Issues Encountered
- The `lint-imports`/`pytest` console scripts are not on PATH on this machine (Windows Store Python). Resolved by invoking via the module interface (`python -m pytest`, `python -c "from importlinter.cli import lint_imports; ..."`), as anticipated by the execution-environment note and the Wave 0 precedent.

## Known Stubs
None. `apply_rounding`, `to_minor`, `from_minor`, and `resolve_volume_line_minor` are fully implemented and exercised by exact-value fixtures. `domain/split.py` does not exist yet (Wave 2) — the AST purity guard therefore still SKIPS that one path (1 skipped test), which is the interface-first intent, not a stub in this plan's deliverables.

## Verification Results
- `python -m pytest tests/domain/test_money.py -q`: 29 passed.
- `python -m pytest tests/domain/test_money.py -k cc44 -x -q`: 2 passed (the unequal-fraction tie-break — remainder DESC beats id ASC).
- `python -m pytest tests/domain/test_money.py -k "cc29 or cc54" -x -q`: 2 passed (0-/3-decimal currency, no ÷100).
- `python -m pytest tests/domain/test_money.py -k "cc45b or cc47b" -x -q`: 3 passed (ROUND_HALF_UP once; integer/Decimal product, no float).
- `python -m pytest tests/domain --cov=domain`: 57 passed, 1 skipped; **100.00% domain coverage** (78 stmts, 8 branches, 0 missed).
- `python -m pytest tests/domain/test_purity.py -q`: passed (AST guard now scans `money.py`; no float).
- import-linter: `domain purity KEPT` — 1 kept, 0 broken. ruff: All checks passed. mypy: no issues in 4 source files.
- Acceptance greps: zero `float` lines and zero hardcoded-2dp (`/100` / `Decimal("0.01")`) lines in `domain/money.py`; `ROUND_HALF_UP` present (7 occurrences).
- Inline checks: `apply_rounding({1:2.20,2:2.30,3:2.50},7)=={1:2,2:2,3:3}`, `apply_rounding({},7)=={}`, sum==10000 on a 3333.34/3333.33/3333.33 split; `resolve_volume_line_minor(1333,'1.5')==2000`, `(29,'7')==203`; `from_minor(to_minor('12.34',2),2)=='12.34'`; `to_minor('100',0)==100`.

## Next Phase Readiness
- Wave 2 (`split.py`, `split_expense`) builds directly on `apply_rounding` (food over eaters + alcohol over drinkers, rounded independently then summed) and `resolve_volume_line_minor` (per-line by-volume quantization before aggregation). The AST float-guard activates automatically the moment `split.py` lands.
- The to_minor/from_minor seam is ready for the Phase-3 service layer; the engine itself works in resolved integer minor units, so no Wave-2/3/4 module needs the conversion helpers internally.
- 100% coverage gate is armed — any new domain code must ship with tests or the gate fails.

## Self-Check: PASSED

All declared files exist on disk; all four task commits (`c8362c9`, `af94e2f`, `ba2090b`, `fd782f4`) exist in git history (verified below).

---
*Phase: 01-calculation-domain-engine*
*Completed: 2026-05-30*
