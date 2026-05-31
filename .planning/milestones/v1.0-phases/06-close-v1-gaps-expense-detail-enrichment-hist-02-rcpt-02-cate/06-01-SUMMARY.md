---
phase: 06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate
plan: 01
subsystem: testing
tags: [domain-engine, money-math, hypothesis, dataclass, food-alcohol-split, hist-02]

# Dependency graph
requires:
  - phase: 01-calc-engine
    provides: "ExpenseBreakdown DTO + compute_expense_breakdown orchestrator + split.py component math (_resolve_alcohol_component) + valid_expense_with_components strategy + INV-2 property"
provides:
  - "ExpenseBreakdown.food_component + alcohol_component (integer minor units) — the engine half of HIST-02"
  - "compute_expense_breakdown now populates the two component fields (food = total − alcohol, INV-2)"
  - "Hypothesis property test_breakdown_surfaces_components_exactly proving exact-equality + food+alcohol==total"
affects: [06-02 detail-enrichment service, 06-frontend dto.ts ExpenseDetail, SharesTable BreakdownExtras]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Option-B recompute: surface engine-internal values by re-resolving via _resolve_alcohol_component (engine→engine import) instead of widening split_expense's signature — smallest blast radius, split_expense stays byte-identical"
    - "New frozen-DTO fields carry integer defaults (=0) so slots+defaults keep existing direct constructions valid on Python 3.11.9"

key-files:
  created: []
  modified:
    - "domain/types.py — ExpenseBreakdown extended with food_component + alcohol_component int fields"
    - "domain/orchestrators.py — compute_expense_breakdown recomputes + passes the two components"
    - "tests/domain/test_properties.py — test_breakdown_surfaces_components_exactly Hypothesis property"

key-decisions:
  - "Option B (recompute in the orchestrator via the engine-internal _resolve_alcohol_component) over Option A (change split_expense's return signature) — keeps split_expense byte-identical so the entire existing engine suite + 100% coverage gate are untouched; the engine→engine import is allowed by single-engine-importer (it only forbids apps.expenses.* from reaching the engine)"
  - "New DTO fields defaulted to 0 (int) — direct ExpenseBreakdown(...) constructions in tests stay valid; money stays integer minor units (never a string at the engine layer — stringification is the service's job in Plan 02)"

patterns-established:
  - "Surface-already-computed-then-discarded engine values via a pure re-resolve in the orchestrator (no duplication of the aggregation loop outside domain.split — forbidden by CLAUDE.md single-source-of-truth)"
  - "Component invariants proven by exact-equality Hypothesis property (food == resolved int; alcohol == resolved int; food+alcohol==total), never a fuzzy/near compare"

requirements-completed: [HIST-02]

# Metrics
duration: 6min
completed: 2026-05-31
---

# Phase 6 Plan 01: Surface food/alcohol components on ExpenseBreakdown (engine half of HIST-02) Summary

**Threaded the food/alcohol split the engine already computes (and discarded) onto the frozen `ExpenseBreakdown` DTO as two integer-minor-unit fields, populated by a pure re-resolve in `compute_expense_breakdown`, proven exact by a Hypothesis property — `split_expense` byte-identical, domain coverage still 100%, both import-linter contracts KEPT.**

## Performance

- **Duration:** 6 min
- **Started:** 2026-05-31T19:40:46Z
- **Completed:** 2026-05-31T19:46:39Z
- **Tasks:** 2
- **Files modified:** 3

## Accomplishments
- Extended the frozen, slotted `ExpenseBreakdown` DTO with `food_component` + `alcohol_component` (integer minor units, defaulted to 0), updating its docstring bullets to match.
- `compute_expense_breakdown` now re-resolves the alcohol side via the engine-internal `domain.split._resolve_alcohol_component` and derives `food = total − alcohol` (INV-2, exact by construction), passing both into the `ExpenseBreakdown(...)` construction — `split_expense` left byte-identical (Option B, smallest blast radius).
- Added the `test_breakdown_surfaces_components_exactly` Hypothesis property over `valid_expense_with_components`, asserting `bd.food_component`/`bd.alcohol_component` equal the resolved integers and `food + alcohol == total_minor` (exact equality only).
- Held every gate: 237/237 engine tests green, domain coverage 100% (`fail_under=100`), purity gate green (no float / no Django), both import-linter contracts KEPT.

## Task Commits

Each task was committed atomically:

1. **Task 1: Extend ExpenseBreakdown + populate components in compute_expense_breakdown** - `5962c25` (feat)
2. **Task 2: Hypothesis property — components exact-equality + food+alcohol==total** - `5f35d6f` (test)

_Note: This plan's frontmatter ordered the implementation (Task 1) before the property (Task 2) by design — Option-B recompute requires the new fields to exist before the Task-2 property can reference them. Task 2 is the GREEN executable spec for the new behavior; Task 1's acceptance ran the existing engine suite green (no behavior change to split_expense). The new property both proves the behavior and covers the two new orchestrator lines so the 100% gate holds._

## TDD Gate Compliance

This is a per-task `tdd="true"` task within an `execute`-type plan (not a plan-level `type: tdd`). Per the plan's explicit task-ordering note, the field-adding implementation (Task 1, `feat`) necessarily precedes the property (Task 2, `test`) because Option-B recompute requires the fields to exist before the test can reference `bd.food_component`. There is therefore one `feat` commit (the new behavior) followed by one `test` commit (its proof). The property was confirmed to PASS against the landed implementation (1 passed, 11 deselected) and to be load-bearing for the `fail_under=100` coverage gate (orchestrators.py + types.py both report 100% only with the new property present). No RED-before-GREEN sequencing was possible here without first changing `split_expense`'s signature — the wider blast radius the plan deliberately rejected.

## Files Created/Modified
- `domain/types.py` - Added `food_component: int = 0` and `alcohol_component: int = 0` to the frozen `@dataclass(frozen=True, slots=True) ExpenseBreakdown`; extended the class docstring with one bullet per new field.
- `domain/orchestrators.py` - Imported `_resolve_alcohol_component` alongside `split_expense`; after `per_payer_balance`, re-resolved `alcohol_component` and derived `food_component = e.total_minor - alcohol_component`, passing both into `ExpenseBreakdown(...)`; updated the `Returns:` docstring.
- `tests/domain/test_properties.py` - Added the `test_breakdown_surfaces_components_exactly` Hypothesis property (same `@_SETTINGS`/`@given(case=valid_expense_with_components())` convention as the existing INV properties).

## Decisions Made
- **Option B over Option A (locked by CONTEXT/RESEARCH, executed verbatim):** recompute the components in the orchestrator rather than change `split_expense`'s return type. `split_expense` is a re-exported public engine symbol consumed by `compute_balances` + several property tests; changing its signature would ripple into `test_split.py`, `test_properties.py` (INV-1/2/3/6), and `compute_balances`. The re-resolve is pure and is only reached for valid inputs (`split_expense(e)` validates and raises first), so there is no behavior or correctness difference — only a single extra pure integer aggregation per breakdown (acceptable at v1 scale).
- **No second alcohol-aggregation loop in the service layer (deferred to Plan 02):** the component math stays entirely inside `domain.split`; the future `services._serialize_expense_result` will only `str(from_minor(...))`-serialize `breakdown.food_component`/`alcohol_component` — duplicating the aggregation outside `domain/` is forbidden by CLAUDE.md single-source-of-truth and the `single-engine-importer` contract.

## Deviations from Plan

None - plan executed exactly as written.

## Issues Encountered
None. The `valid_expense_with_components` strategy, the `compute_expense_breakdown`/`PayerOverlay` imports, and the strategy import were all already present in `tests/domain/test_properties.py` (the file consumes them for the existing INV-2 property), so the new property reused them verbatim with zero new imports. Git emitted benign LF→CRLF line-ending warnings on the Windows host (not errors).

## User Setup Required
None - no external service configuration required. This plan touches only the pure `domain/` engine (no I/O, no new dependencies, no migrations).

## Next Phase Readiness
- The engine half of HIST-02 is done: `ExpenseBreakdown` now carries `food_component` + `alcohol_component` as integer minor units, ready for Plan 02 (`06-02`) to `from_minor → str`-serialize them inside `_serialize_expense_result` (nested under `breakdown`).
- Contract for Plan 02 / the frontend reconcile: the components are integer minor units at the engine layer; the service must stringify them (`str(from_minor(breakdown.food_component, exponent))`) so the wire shape stays decimal-string (CC-38), matching the `dto.ts` `z.string()` invariant. NO money math may leak into the service or the SPA.
- No blockers. Remaining Phase 6 plans: 06-02 (detail enrichment service), categories endpoint, frontend reconcile (Pitfall 1 — align `BreakdownExtras`/`ExpenseDetail` field-for-field), docs reconciliation.

## Self-Check: PASSED

- FOUND: `.planning/phases/06-close-v1-gaps-.../06-01-SUMMARY.md`
- FOUND: `domain/types.py`, `domain/orchestrators.py`, `tests/domain/test_properties.py`
- FOUND: commit `5962c25` (Task 1, feat), commit `5f35d6f` (Task 2, test)
- Gates: 237/237 engine tests green; domain coverage 100% (`fail_under=100`); purity gate green; import-linter 2 contracts kept, 0 broken.

---
*Phase: 06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate*
*Completed: 2026-05-31*
