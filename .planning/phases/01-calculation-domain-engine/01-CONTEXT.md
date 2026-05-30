# Phase 1: Calculation Domain Engine - Context

**Gathered:** 2026-05-30
**Status:** Ready for planning
**Mode:** Smart discuss (autonomous)

<domain>
## Phase Boundary

A pure Python `domain/` package that computes expense splits, the alcohol sub-split, payer roll-up, largest-remainder rounding, and pairwise-from-ledger net balances — entirely in integer minor units, with zero Django and zero floats — and is proven correct against the full verified `CORNER-CASES.md` contract (CC-01..CC-72) and invariants INV-1..INV-8 before any persistence, API, or UI exists.

In scope: the pure calc engine (`apply_rounding`, `split_expense`, `roll_up_to_payers`, `net_balances`, plus `compute_expense_breakdown` and `compute_balances` orchestrators), its DTOs, and an exhaustive test suite (example fixtures + Hypothesis property tests + CI purity guard).

Out of scope: Django models, persistence, ORM, HTTP/API, auth, UI, receipt handling, settle-up persistence (the engine treats a settle-up as just another signed ledger entry input; storage is Phase 2/3).
</domain>

<decisions>
## Implementation Decisions

### Engine API surface & module layout
- `domain/` package split by concern: `money.py` (minor-unit + largest-remainder allocator), `split.py` (expense split incl. alcohol sub-split), `rollup.py` (participant→payer roll-up), `netting.py` (pairwise-from-ledger net balances), `types.py` (DTOs), `errors.py` (domain exceptions).
- Public functions: `apply_rounding`, `split_expense`, `roll_up_to_payers`, `net_balances`, plus orchestrators `compute_expense_breakdown` (one expense → per-person + per-payer shares) and `compute_balances(ledger)` (whole-trip pairwise net).
- DTOs are frozen `@dataclass(frozen=True)`, immutable and typed; no Django; pydantic (if any) lives only at the API layer, never in `domain/`.
- The engine takes explicit stable integer ids (e.g. `person_id`) and never relies on input ordering — required for deterministic penny assignment (INV-6).

### Money representation at the boundary
- Internal unit is integer **minor units** of opaque scale; the engine works only in `int` with no hardcoded ÷100 (passes CC-29, CC-54 for 0-decimal currencies).
- Decimal↔minor-unit conversion lives in a thin `money.to_minor`/`from_minor` helper (per-currency exponent), called by the service layer (Phase 3). The pure engine stays scale-agnostic.
- Quantization for the by-volume alcohol line uses `ROUND_HALF_UP` (CC-45b).
- A single canonical largest-remainder (Hamilton) allocator is used everywhere, with tie-break `remainder DESC → person_id ASC` (CC-44).

### Validation & error style
- Invalid input raises typed domain exceptions (`DomainValidationError` carrying a stable `code`); the Phase-3 service layer maps these to HTTP 400.
- Zero-total expense is accepted as a valid no-op (all-zero shares) — CC-55.
- Negative / refund total is rejected in v1 with a clear error code; signed-refund support is deferred to v2 — CC-46.
- Core arithmetic invariants are validated inside the engine (pure, testable); auth/permission/cross-cutting validation belongs to the service layer (Phase 3).

### Test harness organization
- pytest under `tests/domain/`: one module per concern plus `test_corner_cases.py` parametrized over the catalog.
- All canonical + high-risk `CORNER-CASES.md` cases (incl. CC-08, CC-19, CC-23-input-form, CC-24, CC-43, CC-44, CC-45b, CC-46, CC-48, CC-50, CC-54, CC-55, CC-56, CC-66) are encoded as parametrized fixtures — this satisfies CALC-06.
- Hypothesis strategies generate random valid participants/amounts/overlays/drinkers/eaters and assert INV-1..INV-8 (sum-conservation, food+alcohol=total, no negative shares, excluded=0, Σbalances=0, shuffle-stability, recompute==incremental).
- A CI purity guard (automated test and/or import-linter) fails the build if anything under `domain/` imports Django or uses `float` in the money path; coverage target ~100% on `domain/`.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- None yet — greenfield. This phase creates the first source code.

### Established Patterns
- Stack & conventions are defined in `.planning/research/STACK.md` (Python 3.13, pytest + Hypothesis + factory_boy, integer-cents money) and `.planning/research/ARCHITECTURE.md` (pure `domain/` layer, function signatures, DTO approach).

### Integration Points
- `domain/` will be imported by the Phase-3 service layer (ORM⇄DTO bridge). The engine defines the DTO contract that Phase 2 models and Phase 3 services serialize to/from.

</code_context>

<specifics>
## Specific Ideas

- The authoritative spec is `.planning/research/CORNER-CASES.md` — the "Verified Calculation Contract" section (INV-1..INV-8, the Hamilton algorithm + tie-break, the guided food-entry flow, the rollup rule) and "Mandatory Regression Fixtures" drive the test suite directly.
- Highest-risk behaviors to nail: tie-break ordering (CC-44), pairwise-net-from-ledger not greedy simplification (CC-50), independent component rounding with no double-rounding (CC-43/CC-48), pennies assigned at the individual level before roll-up (CC-24/CC-56), alcohol tie-break on the global person_id (CC-08), and overlay snapshot semantics consumed as input (CC-23).

</specifics>

<deferred>
## Deferred Ideas

- Global debt-simplification (minimize transfers) — v2 (SIMP-01); engine exposes only pairwise-from-ledger net in v1.
- Signed refunds / negative totals — v2.
- Multi-currency conversion — v2; engine is single-scale per computation.

</deferred>
