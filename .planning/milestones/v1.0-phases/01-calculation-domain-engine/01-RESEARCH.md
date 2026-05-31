# Phase 1: Calculation Domain Engine - Research

**Researched:** 2026-05-30
**Domain:** Pure Python financial-allocation engine (integer minor-unit money math, largest-remainder rounding, pairwise netting) + property-based test harness
**Confidence:** HIGH — the calculation contract is already fully specified and arithmetically verified in `CORNER-CASES.md`; this research covers only HOW to implement and test it. Implementation mechanics verified against official docs (Python `decimal`, Hypothesis, import-linter) and PyPI registry.

## Summary

This phase builds the correctness core of the product: a pure Python `domain/` package that computes expense splits, the food/alcohol sub-split, payer roll-up, largest-remainder (Hamilton) rounding, and pairwise-from-ledger net balances — entirely in integer minor units, with zero Django and zero `float`. The calculation RULES are already locked and arithmetically verified in `CORNER-CASES.md` (72 cases, invariants INV-1..INV-8, the Hamilton algorithm with its exact tie-break, the guided food-entry flow, and the roll-up rule). This research does not re-derive any rule; it answers how to structure the package, implement the algorithms faithfully, and prove them.

The work decomposes cleanly along the locked module layout: `money.py` (the single canonical Hamilton allocator + minor-unit helpers), `split.py` (`split_expense` incl. alcohol sub-split), `rollup.py` (`roll_up_to_payers`), `netting.py` (`net_balances` pairwise-from-ledger), `types.py` (frozen-dataclass DTOs), `errors.py` (typed domain exceptions), plus two orchestrators (`compute_expense_breakdown`, `compute_balances`). The single hardest-and-highest-leverage piece is the Hamilton allocator with the **remainder DESC → person_id ASC** tie-break (CC-44), because a wrong sort key silently mis-assigns pennies and only manifests on unequal-fraction inputs. The second is the discipline that pennies are assigned at the INDIVIDUAL level BEFORE roll-up (CC-24/CC-56), that food and alcohol are rounded as INDEPENDENT components with no double-rounding (CC-43/CC-48), and that "who owes whom" is pairwise-from-ledger, NOT greedy debt-simplification (CC-50).

The test harness is the deliverable's proof: every named `CORNER-CASES.md` fixture becomes a parametrized pytest case (satisfies CALC-06), and Hypothesis property tests assert INV-1..INV-8 over randomly generated valid expenses, ledgers, and overlays. A CI purity guard — `import-linter` for the no-Django boundary plus an AST-based guard test for no-`float`-in-money-path — fails the build if the purity contract is violated. Coverage target is ~100% on `domain/`.

**Primary recommendation:** Build `money.py`'s `apply_rounding` first with CC-44/CC-47/CC-27 as the proving fixtures, then layer `split` → `rollup` → `netting` → orchestrators on top, encoding every `CORNER-CASES.md` fixture as a parametrized test and INV-1..INV-8 as Hypothesis properties, all gated by an `import-linter` contract and a no-`float` guard test. Keep `domain/` a standalone importable package that the eventual Django repo (Phase 2) wraps without coupling.

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Engine API surface & module layout**
- `domain/` package split by concern: `money.py` (minor-unit + largest-remainder allocator), `split.py` (expense split incl. alcohol sub-split), `rollup.py` (participant→payer roll-up), `netting.py` (pairwise-from-ledger net balances), `types.py` (DTOs), `errors.py` (domain exceptions).
- Public functions: `apply_rounding`, `split_expense`, `roll_up_to_payers`, `net_balances`, plus orchestrators `compute_expense_breakdown` (one expense → per-person + per-payer shares) and `compute_balances(ledger)` (whole-trip pairwise net).
- DTOs are frozen `@dataclass(frozen=True)`, immutable and typed; no Django; pydantic (if any) lives only at the API layer, never in `domain/`.
- The engine takes explicit stable integer ids (e.g. `person_id`) and never relies on input ordering — required for deterministic penny assignment (INV-6).

**Money representation at the boundary**
- Internal unit is integer **minor units** of opaque scale; the engine works only in `int` with no hardcoded ÷100 (passes CC-29, CC-54 for 0-decimal currencies).
- Decimal↔minor-unit conversion lives in a thin `money.to_minor`/`from_minor` helper (per-currency exponent), called by the service layer (Phase 3). The pure engine stays scale-agnostic.
- Quantization for the by-volume alcohol line uses `ROUND_HALF_UP` (CC-45b).
- A single canonical largest-remainder (Hamilton) allocator is used everywhere, with tie-break `remainder DESC → person_id ASC` (CC-44).

**Validation & error style**
- Invalid input raises typed domain exceptions (`DomainValidationError` carrying a stable `code`); the Phase-3 service layer maps these to HTTP 400.
- Zero-total expense is accepted as a valid no-op (all-zero shares) — CC-55.
- Negative / refund total is rejected in v1 with a clear error code; signed-refund support is deferred to v2 — CC-46.
- Core arithmetic invariants are validated inside the engine (pure, testable); auth/permission/cross-cutting validation belongs to the service layer (Phase 3).

**Test harness organization**
- pytest under `tests/domain/`: one module per concern plus `test_corner_cases.py` parametrized over the catalog.
- All canonical + high-risk `CORNER-CASES.md` cases (incl. CC-08, CC-19, CC-23-input-form, CC-24, CC-43, CC-44, CC-45b, CC-46, CC-48, CC-50, CC-54, CC-55, CC-56, CC-66) are encoded as parametrized fixtures — this satisfies CALC-06.
- Hypothesis strategies generate random valid participants/amounts/overlays/drinkers/eaters and assert INV-1..INV-8 (sum-conservation, food+alcohol=total, no negative shares, excluded=0, Σbalances=0, shuffle-stability, recompute==incremental).
- A CI purity guard (automated test and/or import-linter) fails the build if anything under `domain/` imports Django or uses `float` in the money path; coverage target ~100% on `domain/`.

### Claude's Discretion

The CONTEXT.md `## Claude's Discretion` section was not present as a distinct heading; the locked decisions above are exhaustive for the engineering choices. Within those, the following are open to the planner's/implementer's judgement (research recommendations given in the relevant sections below):
- Exact DTO field names and the precise shape of `AlcoholLineInput` (mode encoding, qty/volume typing).
- Whether `apply_rounding` accepts `Mapping[int, Decimal]` ideal shares or `(total, weights)` — research recommends the `Mapping[id, Decimal]` signature from `CORNER-CASES.md` §1.3.
- Internal helper decomposition within each module.
- Project packaging form (standalone `pyproject.toml` for `domain/` vs. a single repo `pyproject.toml`) — research recommends a single repo `pyproject.toml` now with `domain/` as a top-level importable package, see Architecture Patterns.
- Test parametrization mechanics (table-driven `@pytest.mark.parametrize` vs. fixture files).

### Deferred Ideas (OUT OF SCOPE)

- Global debt-simplification (minimize transfers) — v2 (SIMP-01); engine exposes only pairwise-from-ledger net in v1. (Do NOT implement `simplify_debts`; a stub signature is acceptable but no logic.)
- Signed refunds / negative totals — v2; negative total is REJECTED in v1 (CC-46).
- Multi-currency conversion — v2; engine is single-scale per computation.
- All persistence, ORM, HTTP/API, auth, UI, receipt handling, settle-up persistence (Phase 2/3). The engine treats a settle-up as just another signed ledger entry input; storage is out of scope here.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| CALC-01 | System computes each participant's share and rolls it up to that participant's payer | `split_expense` (food on eaters, alcohol on drinkers) + `roll_up_to_payers` (penny at individual level BEFORE roll-up). Patterns: Architecture Pattern 2 & 3. Fixtures CC-01, CC-18..CC-24, CC-56..CC-60. |
| CALC-02 | System maintains per-payer balances and a pairwise "who owes whom" net view | `net_balances` pairwise-from-ledger + `compute_balances(ledger)` orchestrator. Pattern 4. Fixtures CC-02, CC-32, CC-50, CC-65, CC-66. |
| CALC-03 | All money in exact minor units (no floats); shares sum to total via largest-remainder with deterministic tie-break | `apply_rounding` Hamilton allocator, integer minor units, tie-break remainder DESC → id ASC. Pattern 1. Fixtures CC-03..CC-06, CC-35, CC-41..CC-48, CC-54, CC-55. Purity guard enforces no `float`. |
| CALC-04 | Balances net across expenses (взаимозачёт) — mutual debts cancel | Pairwise-from-ledger aggregation across active expenses; antisymmetric collapse. Fixtures CC-02 (cancel to 0), CC-66 (partial residual), CC-32. |
| CALC-05 | Balances recomputed from active ledger (never stored mutably); INV-1..INV-8 hold | `compute_balances` is a pure fold over the active ledger list; soft-delete = set-membership (excluded entry). Hypothesis INV-7 property. Fixtures CC-28, CC-67, CC-68, CC-71. |
| CALC-06 | Engine has automated tests covering all CORNER-CASES.md scenarios incl. property-based invariant tests | `tests/domain/test_corner_cases.py` parametrized over the catalog + Hypothesis property modules for INV-1..INV-8. Validation Architecture section maps every fixture. |
</phase_requirements>

## Architectural Responsibility Map

This phase is a single tier (pure domain library), so the "tier" axis is about *which module owns which capability* and where the boundary to the future Django repo sits.

| Capability | Primary Tier/Module | Secondary | Rationale |
|------------|--------------------|-----------|-----------|
| Largest-remainder allocation (Hamilton) | `domain/money.py` | — | Single canonical primitive reused by split, rollup-internal, netting. CALC-03. |
| Decimal↔minor-unit conversion helpers | `domain/money.py` (`to_minor`/`from_minor`) | service layer (Phase 3) calls them | Engine stays scale-agnostic; conversion is a boundary concern but the helper *lives* in money.py per CONTEXT. |
| Food/alcohol split per individual | `domain/split.py` (`split_expense`) | `money.apply_rounding` | Owns component decomposition (food = total − alcohol) and independent rounding. CALC-01. |
| Per-individual → payer roll-up | `domain/rollup.py` (`roll_up_to_payers`) | — | Collapses already-rounded individual shares onto `settled_by` nodes. CALC-01. |
| Pairwise net "who owes whom" | `domain/netting.py` (`net_balances`) | — | Pairwise-from-ledger, antisymmetric. CALC-02/04. |
| Whole-trip recompute | `domain/netting.py` or `domain/__init__.py` (`compute_balances`) | split, rollup, netting | Pure fold over active ledger. CALC-05. |
| Input validation (arithmetic guards) | `domain/errors.py` (exceptions) raised from `split`/orchestrators | — | Typed `DomainValidationError(code=...)`; auth/permission validation is NOT here (Phase 3). |
| DTO contract (the seam to Django) | `domain/types.py` (frozen dataclasses) | — | Phase 2 models / Phase 3 services serialize to/from these. The import-isolation boundary. |
| Purity enforcement | CI: `import-linter` contract + `tests/domain/test_purity.py` | — | Guarantees the reuse + provability properties. |

**Boundary to the future Django repo (so Phase 2 can wrap without coupling):** `domain/` is a top-level importable package with NO upward imports. Django code (Phase 2 `apps/*`, Phase 3 `services.py`) imports *from* `domain`, never the reverse. The service layer translates ORM rows ⇄ DTOs. This is the ARCHITECTURE.md layering, enforced mechanically by the purity guard.

## Standard Stack

This is a pure-Python phase. No new runtime libraries are introduced — the engine uses only the Python standard library (`decimal`, `dataclasses`, `enum`, `fractions` if chosen). All additions are **dev/test tooling**.

### Core (runtime — stdlib only)
| Module | Version | Purpose | Why Standard |
|--------|---------|---------|--------------|
| `decimal` (stdlib) | Python 3.13 stdlib | Intermediate ratios for ideal shares + `ROUND_HALF_UP` quantization of by-volume alcohol lines | `[CITED: docs.python.org/3/library/decimal.html]` Exact decimal arithmetic; the only correct way to compute fractional ideal shares without `float`. Set context precision ≥ 28 (CORNER-CASES §1.2). |
| `dataclasses` (stdlib) | Python 3.13 stdlib | Frozen, immutable, typed DTOs | `@dataclass(frozen=True)` is the locked DTO mechanism; hashable + comparable for test assertions. |
| `fractions.Fraction` (stdlib, optional) | Python 3.13 stdlib | Alternative to Decimal for exact ideal-share ratios | `[CITED: docs.python.org/3/library/fractions.html]` Exact rational arithmetic; avoids any quantization in the floor step. Either Fraction or integer `(total*weight)//Σw` works; research recommends integer floor for the allocator (no rounding mode needed) and Decimal only for the by-volume quantization. |

### Supporting (dev / test — verified on PyPI 2026-05-30)
| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| pytest | 9.0.3 | Test runner, parametrization, fixtures | All example-based + corner-case fixtures. `[VERIFIED: PyPI]` |
| hypothesis | 6.155.1 | Property-based testing of INV-1..INV-8 | The proof harness — random valid expenses/ledgers/overlays. `[VERIFIED: PyPI]` `[CITED: hypothesis.readthedocs.io]` |
| coverage[toml] | 7.x (7.14.1 per STACK; 7.10.x locally) | ~100% coverage gate on `domain/` | CI gate. `[VERIFIED: PyPI]` |
| pytest-cov | 4.1.0+ (latest) | coverage ↔ pytest glue (`--cov`) | Convenience for `--cov=domain`. `[VERIFIED: PyPI]` |
| import-linter | 2.11 | CI purity guard: forbid `import django` (and ORM) inside `domain/` | `lint-imports` runs the `forbidden`/`independence` contract in CI. `[VERIFIED: PyPI]` `[CITED: import-linter.readthedocs.io]` Supports Python 3.10–3.14. |
| ruff | 0.15.15 | Lint + format; can also flag banned constructs | Optional but recommended; can enforce style + a custom `flake8-forbidden` style rule. `[VERIFIED: PyPI]` |
| mypy | 2.1.0 | Static type-check the typed DTOs + function signatures | Optional but recommended for the typed engine contract. `[VERIFIED: PyPI]` (mypy 2.0/2.1 is a genuine May-2026 release; now depends on `librt` + `ast-serialize` — confirmed via official Mypy blog and `mypyc/*` repos.) |

> **factory_boy is NOT needed in Phase 1.** STACK.md lists it for building ORM-backed test objects (Trips/Expenses). The pure domain engine takes plain DTOs, so Phase 1 tests construct DTOs directly (or via small plain-Python builder helpers) and generate them with Hypothesis. Defer `factory_boy` to Phase 2/3 where Django models exist. `[ASSUMED — judgement from scope; flag if planner wants factory_boy helpers for DTOs]`

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| integer floor `(total*weight)//Σw` in allocator | `Decimal` ideal shares then `int()` floor | Decimal needs a pinned context + careful floor; integer math is exact with no rounding mode. Use Decimal ONLY for the by-volume fractional-cent quantization (CC-45b). |
| `import-linter` for purity | bespoke `grep`/AST test only | import-linter gives a declarative, reviewable contract and a browser UI; pair it WITH an AST guard test for the `float` ban (import-linter checks imports, not `float()` calls). Use both. |
| frozen `@dataclass` DTOs | pydantic models | CONTEXT locks: pydantic only at API layer, never in `domain/`. Frozen dataclasses keep the engine dependency-free and hashable. |
| `Fraction` for ideal shares | `Decimal` | Both exact; Fraction needs no context/precision config. Pick one and apply consistently; document in `money.py`. |

**Installation (dev/test tooling only):**
```bash
pip install \
  "pytest~=9.0" "pytest-cov" \
  "hypothesis~=6.155" "coverage[toml]~=7.14" \
  "import-linter~=2.11" "ruff~=0.15" "mypy~=2.1"
```
(No runtime dependencies. `domain/` imports only the stdlib.)

**Version verification (performed 2026-05-30):**
- pytest 9.0.3 — `[VERIFIED: PyPI]` (WebFetch pypi.org/pypi/pytest/json), Python 3.10–3.14.
- hypothesis 6.155.1 — `[VERIFIED: PyPI]`, Python 3.10–3.14, Production/Stable.
- import-linter 2.11 — `[VERIFIED: PyPI]` released 2026-03-06, Python 3.10–3.14, source github.com/seddonym/import-linter.
- mypy 2.1.0 — `[VERIFIED: PyPI]` (genuine release per mypy-lang.blogspot.com 2026-05).
- ruff 0.15.15 — `[VERIFIED: PyPI]`.
- coverage 7.14.1 / pytest-cov latest — `[VERIFIED: PyPI per STACK.md]`.

## Package Legitimacy Audit

> Run via `slopcheck install -e pypi ...` (slopcheck 0.6.1) on 2026-05-30. The 0.6.1 CLI has no `--json` flag; output parsed from the human-readable report. All dev/test packages only.

| Package | Registry | Age | Downloads | Source Repo | slopcheck | Disposition |
|---------|----------|-----|-----------|-------------|-----------|-------------|
| pytest | PyPI | ~15 yrs | very high | github.com/pytest-dev/pytest | [OK] | Approved |
| hypothesis | PyPI | ~10 yrs | high | github.com/HypothesisWorks/hypothesis | [OK] | Approved |
| coverage | PyPI | ~15 yrs | very high | github.com/nedbat/coveragepy | [OK] | Approved |
| pytest-cov | PyPI | ~12 yrs | very high | github.com/pytest-dev/pytest-cov | [OK] (no source repo field linked on PyPI) | Approved |
| import-linter | PyPI | ~7 yrs | moderate | github.com/seddonym/import-linter | [OK] (no source repo field linked on PyPI; verified via docs) | Approved |
| mypy | PyPI | ~12 yrs | very high | github.com/python/mypy | [OK] | Approved |
| ruff | PyPI | ~3 yrs | very high | github.com/astral-sh/ruff | [OK] | Approved |

**Packages removed due to slopcheck [SLOP] verdict:** none.
**Packages flagged as suspicious [SUS]:** none. (slopcheck noted "No source repository linked" for `import-linter` and `pytest-cov` on PyPI — informational only, both are long-established and verified via official docs/repos; not a [SUS] verdict.)

slopcheck verdict: **7 packages scanned, 7 OK.** No postinstall scripts apply (PyPI). All packages are dev/test tooling; the runtime engine has zero external dependencies.

## Architecture Patterns

### System Architecture Diagram

Data flow through the pure engine for the two orchestrators:

```
                          ┌─────────────────────── compute_expense_breakdown(ExpenseInput, PayerOverlay) ───────────────────────┐
                          │                                                                                                       │
ExpenseInput ─────────────▶ validate guards (errors.py)                                                                          │
  total_minor (int)       │   total ≥ 0 ? (else reject CC-46)                                                                     │
  participations[]        │   Σpayments == total ? each > 0 ? (else reject CC-17/51/52/53)                                        │
  alcohol_lines[]         │   resolve alcohol_component (int) ← Σ lines (by-volume: ROUND_HALF_UP quantize per line) CC-45b/47b   │
  payments[]              │   alcohol_component ≤ total ? (else reject CC-11)   food = total − alcohol                            │
                          │   food>0 ⇒ ≥1 eater ? (else reject CC-72)   alcohol>0 ⇒ ≥1 drinker ? (else reject CC-09)             │
                          │        │                                                                                              │
                          │        ▼                                                                                              │
                          │   split_expense (split.py)                                                                           │
                          │     ideal_food[eater_id]  = Decimal(food)  * weight / Σw   ──┐                                        │
                          │     ideal_alc[drinker_id] = Decimal(alc)   * weight / Σw   ──┤                                        │
                          │        food_shares  = apply_rounding(ideal_food,  food)  ───┼──▶ money.apply_rounding (Hamilton)      │
                          │        alc_shares   = apply_rounding(ideal_alc,   alc)   ───┘     floor → remainder → distribute      │
                          │     per_individual[id] = food_shares[id] + alc_shares[id]          (remainder DESC → id ASC)          │
                          │        (rounded INDEPENDENTLY then summed; NO double-round) CC-43/48                                  │
                          │        │  Σ per_individual == total  (INV-1)                                                          │
                          │        ▼                                                                                              │
                          │   roll_up_to_payers (rollup.py)                                                                       │
                          │     payer_charge[overlay[id]] += per_individual[id]   (penny already on individual; node = SUM) CC-24/56
                          │        │                                                                                              │
                          │        ▼                                                                                              │
                          │   payer balances for THIS expense: balance[payer] = Σpaid_by(payer) − payer_charge[payer]            │
                          └────────┼──────────────────────────────────────────────────────────────────────────────────────────┘
                                   │  (per-expense signed obligations)
                                   ▼
        compute_balances(ledger = tuple[ExpenseInput+overlay, ...])   ← only ACTIVE entries passed in (soft-delete = exclude)
                                   │
                                   ▼
        net_balances (netting.py)  — pairwise-from-ledger:
          for each active expense, derive signed direct obligation per unordered payer pair;
          SUM signed obligations per pair across all expenses  →  one antisymmetric number per pair (INV-5)
          (NEVER per-payer net then re-decompose; NEVER greedy simplify) CC-50
                                   │
                                   ▼
        list[Edge(debtor_payer_id, creditor_payer_id, amount_minor)]   Σ balances == 0 (INV-4)
```

A reader can trace the canonical case (CC-01: 250 eaten by 5 of 6, paid by lone eater) input-to-output by following the arrows: ExpenseInput → guards pass → split 25000/5 = 5000 each (Юля=0) → roll up to {Женя:10000, Толя:10000, Тимофей:5000} → balances {Тимофей:+20000, Женя:−10000, Толя:−10000} → edges {Женя→Тимофей 10000, Толя→Тимофей 10000}.

### Recommended Project Structure

```
trip-budget-planner/                # repo root (greenfield)
├── pyproject.toml                  # single project file: [project] deps (none for runtime),
│                                   #   [tool.pytest], [tool.coverage], [tool.ruff], [tool.mypy]
├── .importlinter                   # OR [tool.importlinter] in pyproject — purity contract
├── domain/                         # ★ PURE — no `import django`, no `float` in money path
│   ├── __init__.py                 #   re-export public API; may host compute_* orchestrators
│   ├── money.py                    #   apply_rounding (Hamilton), to_minor/from_minor helpers
│   ├── split.py                    #   split_expense (food on eaters, alcohol on drinkers)
│   ├── rollup.py                   #   roll_up_to_payers
│   ├── netting.py                  #   net_balances (pairwise), compute_balances(ledger)
│   ├── types.py                    #   frozen-dataclass DTOs: ExpenseInput, ParticipationInput,
│   │                               #     AlcoholLineInput, PaymentInput, PayerOverlay, Edge, Breakdown
│   └── errors.py                   #   DomainValidationError(code), error code constants
└── tests/
    └── domain/
        ├── conftest.py             #   shared DTO builders / Hypothesis strategies
        ├── test_money.py           #   apply_rounding unit + CC-03..06,35,41..48,54,55
        ├── test_split.py           #   split_expense + alcohol cluster CC-07..15,40,45b..49
        ├── test_rollup.py          #   roll_up_to_payers CC-18..24,56..60
        ├── test_netting.py         #   net_balances CC-02,32,50,65,66
        ├── test_validation.py      #   rejects CC-09,11,17,34,46,51,52,53,72
        ├── test_corner_cases.py    #   ★ parametrized over the FULL catalog (CALC-06)
        ├── test_properties.py      #   ★ Hypothesis INV-1..INV-8
        └── test_purity.py          #   AST guard: no `float(` / float literals in money path
```

> **Note on the future Django repo:** ARCHITECTURE.md places the engine at `backend/domain/`. Phase 1 is greenfield, so the planner may create the engine at repo-root `domain/` now and have Phase 2 introduce the `backend/` Django project alongside it (engine moves under `backend/domain/` or `backend/` adds it to the path). EITHER layout is fine as long as `domain/` remains a standalone importable package with no upward imports. Recommend documenting the chosen path so Phase 2 wraps it cleanly. `[ASSUMED — confirm repo-root vs backend/ placement with planner]`

### Structure Rationale
- **`money.py` first.** `apply_rounding` is the single canonical primitive every other module depends on. Build and prove it before anything consumes it.
- **One module per concern** mirrors the locked layout and keeps each function pure and independently testable.
- **`test_corner_cases.py` is the CALC-06 artifact** — a single parametrized table that walks the entire catalog; per-module test files give finer-grained failure locality.
- **`test_purity.py` + `.importlinter`** together enforce the two-part purity contract (no Django import; no `float` in money path).

### Pattern 1: Largest-remainder (Hamilton) allocator — the canonical primitive
**What:** Floor every ideal share to an integer, then distribute the leftover minor units one-each to the largest fractional remainders, tie-broken by `person_id` ASC.
**When to use:** Everywhere money is divided — food over eaters, alcohol over drinkers. Never hand-roll a second rounding path (Don't Hand-Roll).
**Exact contract (from CORNER-CASES §1.3, verified):**
- Signature: `apply_rounding(ideal_shares: Mapping[int, Decimal], total_minor: int) -> dict[int, int]`.
- `floor` every ideal share to int minor units.
- `remainder = total_minor − sum(floors)` (`0 ≤ remainder < n` for an equal split).
- Distribute `remainder` cents, ONE each, to the largest fractional parts.
- **Tie-break: sort candidates by (fractional remainder DESC, then person_id ASC).** Fractional remainder is PRIMARY; id ASC is ONLY the secondary tie-break.
- Distribute EXACTLY `remainder` cents — stop after `remainder`; never give everyone a cent; never wrap modulo n.
- Edge guarantees: `apply_rounding(0, ids)` → all zeros (CC-45); `apply_rounding(total, {})` → `{}` (empty, no divide-by-zero — CC-40); n=1, remainder 0 (CC-30).

**Reference implementation sketch** (integer-floor variant, no rounding mode needed — recommended):
```python
# Source: CORNER-CASES.md §1.3 (verified contract). Sketch only — implementer writes the module.
from decimal import Decimal

def apply_rounding(ideal_shares: dict[int, Decimal], total_minor: int) -> dict[int, int]:
    if not ideal_shares:
        return {}                                   # CC-40: empty set → {} (no div-by-zero)
    floors = {pid: int(share) for pid, share in ideal_shares.items()}   # int() truncates ≥0 ideals = floor
    remainder = total_minor - sum(floors.values())  # 0 ≤ remainder < n  (CC-45: 0 ⇒ no bump)
    # PRIMARY key: fractional part DESC; SECONDARY tie-break: person_id ASC  (CC-44)
    order = sorted(
        ideal_shares,
        key=lambda pid: (-(ideal_shares[pid] - floors[pid]), pid),
    )
    out = dict(floors)
    for pid in order[:remainder]:                    # EXACTLY `remainder` bumps (CC-04/05/41)
        out[pid] += 1
    return out
```
**Edge behaviors this pins:** indivisible 1-cent across N goes to the lowest id (CC-04); two tied cents to the two lowest ids (CC-05); n−1 remainder shorts only the highest id (CC-41); unequal fractions let the largest fraction win regardless of id (CC-44 — `{1:2.20,2:2.30,3:2.50}` total 7 → id3 gets the cent). **Components are rounded independently and summed; never re-round the per-person sum (no double-rounding) — CC-43/CC-48.**

> Ideal shares for an equal split are all-tied fractions, so id ASC governs; genuinely unequal fractions only arise when summing two independently-rounded components onto one person (food+alcohol) — but the allocator MUST still implement the DESC-primary key because `apply_rounding` is also called with explicitly-weighted ideal shares in tests (CC-44/CC-47). Keep the DESC key; CC-44 is the proving fixture.

### Pattern 2: `split_expense` — food/alcohol sub-split
**What:** Resolve the integer alcohol component first, then `food = total − alcohol`; split alcohol over drinkers and food over eaters as INDEPENDENT `apply_rounding` calls; sum the two per individual.
**When to use:** Every expense. Non-food categories (Store/Excursion) take the alcohol-free path: `food = total`, split over eaters (CC-39).
**Sequence (from CORNER-CASES §1.4, verified):**
1. Resolve `alcohol_component`: sum all alcohol lines. By-volume = `unit_price × qty` (integer-cents; quantize a fractional-cent product ONCE with `ROUND_HALF_UP` — CC-45b); by-item = `unit_price × count`. **Aggregate ALL lines to one integer component BEFORE splitting (round once on the sum, not per line — CC-47c).** Never `float` (CC-47b).
2. Guards: `alcohol_component ≤ total` (CC-11); `alcohol>0 ⇒ ≥1 drinker` keyed on the RESOLVED component (CC-09/CC-49); `food>0 ⇒ ≥1 eater` on the resolved eater set, not list length (CC-72). `food == 0` over empty eaters is OK (CC-40); `total == 0` over a non-empty set is OK (CC-55).
3. `food = total − alcohol_component`.
4. `food_shares = apply_rounding(ideal over EATERS, food)`; `alc_shares = apply_rounding(ideal over DRINKERS, alcohol)`.
5. `per_individual[id] = food_shares.get(id, 0) + alc_shares.get(id, 0)` for all participants; a person present but neither ate nor drank → 0, in NEITHER denominator (CC-49b).
**Invariants asserted:** INV-1 (`Σ per_individual == total`), INV-2 (`Σfood + Σalc == total`, each component sums exactly). The alcohol tie-break uses the GLOBAL `person_id`, not a local 0..k index (CC-08).

### Pattern 3: `roll_up_to_payers` — penny at individual level BEFORE roll-up
**What:** Collapse the already-rounded per-individual shares onto each individual's `settled_by` payer node by summation.
**When to use:** After `split_expense`, before computing balances.
**Critical ordering:** Hamilton runs over INDIVIDUALS; THEN roll up. A couple/family node is the SUM of its members' already-rounded shares — two pennies can stack on one node (CC-24 couple ends at 6667; CC-56 two dependents both bumped → node +2). NEVER assign pennies on the merged node (that gives the node only +1 of 2 — the CC-56 bug).
**Overlay semantics:** the engine receives a `PayerOverlay` (snapshot) per computation and never reads live global state. Mid-trip overlay changes do not rewrite history (CC-23) — that is guaranteed by passing the per-expense snapshot in. A `settled_by` target that neither participates nor pays still materializes as a balance node the moment a dependent's share rolls onto it (CC-57).

### Pattern 4: `net_balances` — pairwise-from-ledger NET (NOT greedy)
**What:** For each unordered payer pair, sum the SIGNED direct obligations across all active expenses → one antisymmetric number per pair.
**When to use:** `compute_balances(ledger)`. The ledger passed in contains ONLY active expenses (soft-delete = exclusion; CC-25/67).
**The canonical definition (CORNER-CASES §1.6, CC-50 — the highest-risk product decision):**
- Per expense, each payer has `balance = Σpaid − Σrolled-up-charge`. Derive the direct obligation between each debtor/creditor pair *for that expense*, then SUM signed obligations per unordered pair across the ledger.
- Opposing direct obligations on the same pair CANCEL (CC-02: Женя↔Тимофей nets to 0; CC-66: partial residual keeps the larger debtor as debtor).
- **DO NOT** collapse to per-payer net and re-decompose; **DO NOT** run greedy largest-debtor→largest-creditor matching (that is debt-simplification, v2, and invents edges between non-transacting payers — CC-50 shows B owes A AND C owes B, NOT C owes A).
- `simplify_debts` is OUT OF SCOPE (v2/SIMP-01) — do not implement.

### Anti-Patterns to Avoid
- **Two rounding code paths:** any second place that divides money without calling `apply_rounding`. One canonical allocator only.
- **Rounding the per-person grand total:** re-rounding `food_share + alc_share` (double-rounding). Round each component once; sum the rounded results (CC-43/48).
- **Penny on the merged payer node:** assigning the remainder after roll-up. Penny is individual-level, pre-roll-up (CC-24/56).
- **Greedy debt-simplification masquerading as "pairwise net":** invents non-transacting edges (CC-50). v1 = pairwise-from-ledger only.
- **`float` anywhere in the money path:** `total/n`, `float(...)`, a `0.29*7` product. Integer/Decimal only (CC-47b). Guard test enforces.
- **Relying on input ordering / dict iteration for tie-breaks:** breaks INV-6. Sort by explicit `(fraction DESC, id ASC)` (CC-27/47).
- **Hardcoded ÷100 / "2 decimals":** breaks 0- and 3-decimal currencies (CC-29/54). The engine is scale-agnostic; conversion lives in `to_minor`/`from_minor`.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Sum-preserving division | Independent `round(total/n, 2)` per share | The single `apply_rounding` Hamilton primitive | Independent rounding loses/creates cents → INV-1 fails (Pitfall 2). Largest-remainder is the documented correct technique. |
| Exact fractional ratios | `float` division | `Decimal` (context ≥28) or integer `(total*w)//Σw` | Floats can't represent cents; `0.1+0.2≠0.3` (Pitfall 1). |
| Property-based invariant testing | Hand-written random loops with `random.seed` | Hypothesis strategies + `@given` | Hypothesis shrinks failing cases to minimal counterexamples and explores edge inputs you won't think of (Pitfall 3 determinism). |
| No-Django boundary enforcement | A bespoke `grep` in a shell script | `import-linter` `forbidden` contract (`lint-imports`) | Declarative, reviewable, CI-friendly, handles transitive imports; grep misses `from django.x import y` variants. |
| Quantization of fractional-cent alcohol | Bare `.quantize(Decimal("1"))` (banker's default) | `.quantize(Decimal("1"), rounding=ROUND_HALF_UP)` explicitly | Python's default is ROUND_HALF_EVEN; an unpinned mode is non-reproducible (Pitfall 4, CC-45b). |

**Key insight:** In money-allocation code, the dangerous bugs are silent (a vanished cent, a non-deterministic penny, a float drift of `-0.00000000004`). They pass casual manual testing and only surface as user-visible disputes. The defense is a single canonical, exhaustively-tested allocator plus property tests that assert the invariants over thousands of generated inputs — not careful hand-rolling.

## Common Pitfalls

### Pitfall 1: Wrong tie-break sort key (the subtlest, highest-leverage bug)
**What goes wrong:** Implementing the tie-break as id-ASC-primary (or first-in-list, or dict order) instead of `fraction DESC` primary. Equal splits produce all-tied fractions, so an id-only sort *looks* correct on every equal-split fixture — the bug is invisible until unequal fractions appear (food+alcohol summed onto one person).
**Why it happens:** The draft catalog itself originally lacked an unequal-fraction fixture; equal splits never exercise the primary key.
**How to avoid:** Make `(−fraction, id)` the sort key. Prove it with CC-44 (`{1:2.20,2:2.30,3:2.50}` total 7 → `{1:2,2:2,3:3}`) and its companion top-tie case. CC-44 is the single most important rounding fixture.
**Warning signs:** A rounding test suite that only contains equal splits; the cent always landing on the lowest id even when another share has a larger fraction.

### Pitfall 2: Penny assigned after roll-up instead of before
**What goes wrong:** Running Hamilton over payer nodes (couples) instead of individuals gives a node only +1 cent when two of its members each deserved +1 (CC-56 → node should be +2).
**Why it happens:** Roll-up feels like "the unit that owes," so devs split over payers.
**How to avoid:** Hamilton over individuals → sum already-rounded shares onto nodes. Prove with CC-24 (couple → 6667) and CC-56 (two dependents both bumped → node +2).
**Warning signs:** A couple node ending at an even split of its combined ideal instead of the sum of two individually-rounded shares.

### Pitfall 3: Double-rounding the food+alcohol sum
**What goes wrong:** Rounding the food component, rounding the alcohol component, then re-rounding `food_share+alc_share` to "tidy up." Produces a different (wrong) triple than independent component rounding (CC-48 → must be `3335/3333/3333`, not `3334/3334/3333`).
**How to avoid:** Round each component exactly once via `apply_rounding`; the per-person total is a plain integer sum, never re-rounded. Prove with CC-43 and CC-48.
**Warning signs:** Any `apply_rounding`/`quantize`/`round` call on a per-person grand total.

### Pitfall 4: "Pairwise net" implemented as greedy simplification
**What goes wrong:** Collapsing to per-payer net balances then matching largest debtor to largest creditor invents an edge between two payers who never shared an expense (CC-50: would emit "C owes A" with B edgeless, instead of "B owes A" + "C owes B").
**How to avoid:** Sum signed direct obligations per unordered pair from the active ledger; never re-decompose per-payer net. Prove with CC-50 (the canonical-definition guard) and CC-02 (cancel-to-0).
**Warning signs:** A `simplify`/`minimize transfers` function; an edge between payers with no shared expense.

### Pitfall 5: `float` leaking into the money path
**What goes wrong:** `0.29 * 7 = 2.0299999999999998` truncates to 202 cents instead of 203 (CC-47b); sums drift by fractions of a cent; INV-1/INV-4 silently break.
**How to avoid:** Integer or Decimal only. Add the `test_purity.py` AST guard that fails on any `float(` call or float literal in `domain/money.py` and `domain/split.py`. Prove component equals the integer product (CC-47b).
**Warning signs:** A `float(` cast in calc code; a test asserting `sum(shares)` with a tolerance instead of `==` (a confession that drift exists).

### Pitfall 6: Hardcoded ÷100 breaking non-2-decimal currencies
**What goes wrong:** A stray `/100` turns 100 minor units (100 yen) into 1.00 and mis-splits (CC-54); a 3-decimal currency breaks on a "cents=2dp" assumption (CC-29).
**How to avoid:** The engine works only in opaque integer minor units; NO scale constant inside split/round math. Decimal↔minor conversion lives only in `to_minor`/`from_minor`. Prove with CC-29 and CC-54.
**Warning signs:** Any literal `100`/`Decimal("0.01")` inside the allocator or split; serialization assuming 2 dp.

## Code Examples

Verified patterns sourced from the contract and official docs.

### Largest-remainder allocator (the canonical primitive)
See **Pattern 1** sketch above. Source: `CORNER-CASES.md` §1.3 (arithmetically verified).

### ROUND_HALF_UP quantization of a fractional-cent by-volume line (CC-45b)
```python
# Source: docs.python.org/3/library/decimal.html (rounding modes) + CORNER-CASES.md CC-45b
from decimal import Decimal, ROUND_HALF_UP

def resolve_volume_line_minor(unit_price_minor: int, qty: Decimal) -> int:
    # 1333 cents/L × Decimal("1.5") = 1999.5 → ROUND_HALF_UP → 2000  (NEVER float, NEVER truncate)
    raw = Decimal(unit_price_minor) * qty
    return int(raw.quantize(Decimal("1"), rounding=ROUND_HALF_UP))
```

### Frozen DTO design (CONTEXT-locked shape, refined from ARCHITECTURE.md)
```python
# Source: ARCHITECTURE.md §"The Calculation Engine" + CONTEXT decisions. Field names are Claude's discretion.
from dataclasses import dataclass
from decimal import Decimal
from enum import Enum

@dataclass(frozen=True, slots=True)
class ParticipationInput:
    person_id: int
    ate: bool
    drank: bool

class AlcoholMode(Enum):
    BY_VOLUME = "volume"
    BY_ITEM = "item"

@dataclass(frozen=True, slots=True)
class AlcoholLineInput:
    mode: AlcoholMode
    unit_price_minor: int           # integer minor units
    qty: Decimal                    # litres (by-volume) or count (by-item); Decimal, never float

@dataclass(frozen=True, slots=True)
class PaymentInput:
    payer_person_id: int
    amount_minor: int

@dataclass(frozen=True, slots=True)
class ExpenseInput:
    total_minor: int
    is_food: bool                                       # non-food ⇒ skip alcohol path (CC-39)
    participations: tuple[ParticipationInput, ...]
    alcohol_lines: tuple[AlcoholLineInput, ...]
    payments: tuple[PaymentInput, ...]

@dataclass(frozen=True, slots=True)
class PayerOverlay:
    settled_by: tuple[tuple[int, int], ...]             # (person_id, payer_person_id) pairs; tuple ⇒ hashable/immutable
    # helper method resolve(person_id) -> payer_person_id (default self)

@dataclass(frozen=True, slots=True)
class Edge:
    debtor_payer_id: int
    creditor_payer_id: int
    amount_minor: int
```
> Use `tuple[...]` (not `list`) for collection fields so the dataclass stays frozen/hashable. For `PayerOverlay`, prefer a tuple of pairs (or a `frozenset`) over `Mapping` so the DTO is hashable; expose a `resolve()` method. `[ASSUMED — exact field names/typing are Claude's discretion; confirm at plan time]`

### Typed domain error (CONTEXT-locked style)
```python
# Source: CONTEXT.md "Validation & error style"
class DomainValidationError(Exception):
    def __init__(self, code: str, message: str):
        self.code = code            # stable code → Phase 3 maps to HTTP 400
        super().__init__(message)

# Example codes (CORNER-CASES guard messages):
# "ALCOHOL_REQUIRES_DRINKER" (CC-09), "ALCOHOL_EXCEEDS_TOTAL" (CC-11),
# "PAYMENTS_SUM_MISMATCH" (CC-17/51/52), "PAYMENT_AMOUNT_NOT_POSITIVE" (CC-53),
# "NO_PARTICIPANTS" (CC-34/72), "NEGATIVE_TOTAL" (CC-46)
```

### Hypothesis property test for INV-1 (sum conservation)
```python
# Source: hypothesis.readthedocs.io (strategies + @given). Sketch.
from hypothesis import given, strategies as st

@st.composite
def valid_equal_split(draw):
    total = draw(st.integers(min_value=0, max_value=10_000_000))
    n = draw(st.integers(min_value=1, max_value=60))
    ids = draw(st.lists(st.integers(0, 10_000), min_size=n, max_size=n, unique=True))
    return total, ids

@given(valid_equal_split())
def test_inv1_shares_sum_to_total(case):
    total, ids = case
    ideal = {pid: Decimal(total) / len(ids) for pid in ids}
    shares = apply_rounding(ideal, total)
    assert sum(shares.values()) == total          # INV-1, exact ==, no tolerance
    assert all(v >= 0 for v in shares.values())    # no negative shares
```

## Runtime State Inventory

Not applicable — this is a **greenfield** phase creating the first source code. There is no existing stored data, live service config, OS-registered state, secrets, or build artifacts to migrate. (Verified: repo contains only `.planning/`, `.git/`, `CLAUDE.md`; no `domain/`, no `pyproject.toml`, no installed package state — `ls` of repo root and phase dir confirms.)

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| Independent per-share rounding + reconcile | Largest-remainder (Hamilton) over integer minor units | Established apportionment technique | The only approach that makes `Σshares==total` exact by construction. Already the locked decision. |
| `float`/`FloatField` for money | Integer minor units + `Decimal` intermediates | Long-standing best practice | Eliminates drift; enforced by purity guard. |
| Bespoke import-boundary grep | `import-linter` declarative contracts (v2.11, 2026-03) | Tool matured to 2.x | Reviewable CI contract for the no-Django boundary. |
| `mypy` 1.x | `mypy` 2.0/2.1 (May 2026; native parser, `librt`, `ast-serialize` deps) | 2026-05 | If using mypy, expect the new transitive deps; functionally a faster type checker. Optional in this phase. |

**Deprecated/outdated:** none relevant to a pure stdlib engine. (Django/DRF/auth state-of-art is Phase 2+ concern, already captured in STACK.md.)

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | factory_boy is not needed in Phase 1 (DTOs built directly / via Hypothesis) | Standard Stack | Low — if planner wants DTO builder helpers, add small plain-Python builders; no ORM factory needed. |
| A2 | Engine placed at repo-root `domain/` now; Phase 2 introduces `backend/` | Project Structure | Low-Medium — wrong placement is a cheap move later, but agreeing now avoids a Phase 2 refactor. |
| A3 | `PayerOverlay` uses tuple-of-pairs/frozenset (hashable) rather than `Mapping` | Code Examples | Low — internal DTO shape; both work; tuple keeps frozen-dataclass hashable. |
| A4 | Integer-floor allocator variant (vs Decimal-floor) recommended | Pattern 1 | Low — both pass the contract; integer floor avoids a rounding-mode decision in the allocator. |
| A5 | A single repo `pyproject.toml` (not a separately-published `domain` package) | Project Structure | Low — packaging form; standalone importability is what matters for Phase 2. |
| A6 | mypy/ruff are recommended-but-optional for this phase | Standard Stack | Low — they raise quality; not required by any locked decision. CONTEXT mentions "ruff/mypy as relevant." |
| A7 | Settle-up handled as a signed ledger entry input is out of Phase 1 scope (input shape only matters in Phase 3) | User Constraints | Low — CONTEXT explicitly defers settle-up persistence; engine just needs to accept signed obligations in `compute_balances` if/when fed. |

**Note:** All calculation RULES (algorithm, tie-break, guards, expected outputs) are `[VERIFIED]` against the arithmetically-checked `CORNER-CASES.md` contract — those are NOT assumptions. The assumptions above are purely about implementation packaging/tooling choices left to discretion.

## Open Questions

1. **Repo-root `domain/` vs `backend/domain/` placement (A2).**
   - What we know: ARCHITECTURE.md targets `backend/domain/`; Phase 1 is greenfield with no `backend/` yet.
   - What's unclear: whether to create `backend/` now or at Phase 2.
   - Recommendation: create engine at repo-root `domain/` with a single `pyproject.toml`; Phase 2 either moves it under `backend/` or adds `backend/` alongside. Document the choice in the plan.

2. **Local Python is 3.11.9; STACK targets 3.13.**
   - What we know: only Python 3.11.9 is installed on this machine; `uv`/`poetry` absent; `py` launcher absent. All chosen tooling (pytest 9, hypothesis 6.155, import-linter 2.11, mypy 2.1, ruff) supports Python 3.10–3.14, so the engine and tests run identically on 3.11 and 3.13.
   - What's unclear: whether the planner expects 3.13 to be installed before execution, or whether 3.11 local dev + 3.13 CI is acceptable.
   - Recommendation: the pure engine uses only stdlib features present in 3.11+ (frozen dataclasses with `slots=True` need 3.10+; `dict`/`tuple` generics need 3.9+) — safe to develop on 3.11 and target 3.13 in CI/Docker. If a 3.12+/3.13-only syntax is desired (e.g. PEP 695 type aliases), confirm a 3.13 interpreter is installed first. Flag as an environment item (see Environment Availability).

3. **Re-disable semantics (CC-71) and settle-up signed-entry shape.**
   - What we know: these are service/API-layer concerns (Phase 3); the engine's `compute_balances` is a pure fold over whatever active ledger it's handed.
   - What's unclear: not a Phase 1 blocker.
   - Recommendation: Phase 1 only needs `compute_balances` to be a pure function of the active-entry list; soft-delete idempotency and settle-up persistence are Phase 3. No engine fixture beyond CC-71's "recompute over the active set" property.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Python interpreter | Running engine + tests | ✓ | 3.11.9 (local); STACK targets 3.13 | Develop on 3.11 (all tooling supports 3.10–3.14); install 3.13 for CI/Docker parity |
| pip | Installing dev/test tooling | ✓ | 24.0 | — |
| git | Version control / commit docs | ✓ | 2.54.0 | — |
| pytest | Test runner | ✓ (installed during research) | 9.x available; 7.4.3 was pre-present | `pip install pytest~=9.0` |
| hypothesis | Property tests | ✓ (verified on PyPI; installed) | 6.155.1 | — |
| import-linter | Purity guard | ✓ (verified on PyPI; installed) | 2.11 | AST/grep guard test as backup |
| coverage / pytest-cov | Coverage gate | ✓ | 7.x / latest | — |
| mypy / ruff | Type-check / lint (optional) | ✓ (verified on PyPI; installed) | 2.1.0 / 0.15.15 | Skippable; not required by any locked decision |
| uv / poetry | Dependency management (optional) | ✗ | — | Use `pip` + `requirements-dev.txt` or `pyproject.toml` + `pip install -e .` |

**Missing dependencies with no fallback:** none — the engine is pure stdlib; every test tool is available or pip-installable.
**Missing dependencies with fallback:**
- Python 3.13 not locally installed → develop/test on 3.11 (full tooling support), provision 3.13 in CI/Docker for parity. The pure engine has no 3.13-only requirement unless the implementer opts into 3.12+/3.13-only syntax.
- `uv`/`poetry` absent → use `pip` with a `pyproject.toml`/`requirements-dev.txt`.

## Validation Architecture

> `workflow.nyquist_validation` is `true` in config.json — this section is included.

### Test Framework
| Property | Value |
|----------|-------|
| Framework | pytest 9.x + Hypothesis 6.155.x |
| Config file | `pyproject.toml` (`[tool.pytest.ini_options]`, `[tool.coverage.run]`) + `.importlinter` (or `[tool.importlinter]`) — to be created in Wave 0 |
| Quick run command | `pytest tests/domain -x -q` |
| Full suite command | `pytest tests/domain --cov=domain --cov-report=term-missing --cov-fail-under=100 && lint-imports` |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| CALC-03 | Hamilton allocator sums exactly; tie-break remainder DESC → id ASC; no float | unit + property | `pytest tests/domain/test_money.py -x` | ❌ Wave 0 |
| CALC-03 | Tie-break correctness on UNEQUAL fractions | example | `pytest tests/domain/test_money.py -k cc44 -x` | ❌ Wave 0 |
| CALC-03 | 0-decimal & 3-decimal currency (no ÷100) | example | `pytest tests/domain/test_money.py -k "cc29 or cc54" -x` | ❌ Wave 0 |
| CALC-01 | Food/alcohol split, independent rounding, no double-round | unit | `pytest tests/domain/test_split.py -x` | ❌ Wave 0 |
| CALC-01 | Alcohol tie-break on GLOBAL person_id | example | `pytest tests/domain/test_split.py -k cc08 -x` | ❌ Wave 0 |
| CALC-01 | Roll-up; penny at individual level BEFORE roll-up | unit | `pytest tests/domain/test_rollup.py -x` | ❌ Wave 0 |
| CALC-01 | Two dependents both bumped stack on node | example | `pytest tests/domain/test_rollup.py -k cc56 -x` | ❌ Wave 0 |
| CALC-02 | Pairwise net "who owes whom" | unit | `pytest tests/domain/test_netting.py -x` | ❌ Wave 0 |
| CALC-02/04 | Pairwise-from-ledger NOT greedy (canonical guard) | example | `pytest tests/domain/test_netting.py -k cc50 -x` | ❌ Wave 0 |
| CALC-04 | Mutual debts cancel; partial residual | example | `pytest tests/domain/test_netting.py -k "cc02 or cc66" -x` | ❌ Wave 0 |
| CALC-05 | Recompute over active ledger == incremental | property | `pytest tests/domain/test_properties.py -k inv7 -x` | ❌ Wave 0 |
| CALC-03/01 | Validation rejects (negative total, alcohol>total, payment mismatch, no participants) | unit | `pytest tests/domain/test_validation.py -x` | ❌ Wave 0 |
| CALC-06 | FULL CORNER-CASES catalog parametrized | example (table) | `pytest tests/domain/test_corner_cases.py -x` | ❌ Wave 0 |
| CALC-06 | INV-1..INV-8 property tests | property | `pytest tests/domain/test_properties.py -x` | ❌ Wave 0 |
| (all) | Purity: no Django import in domain/ | contract | `lint-imports` | ❌ Wave 0 |
| (all) | Purity: no `float(` / float literal in money path | guard test | `pytest tests/domain/test_purity.py -x` | ❌ Wave 0 |

### Invariant → Validation Map (INV-1..INV-8)
| Invariant | Statement | Validated by |
|-----------|-----------|--------------|
| INV-1 | `Σ per-individual share == total` exact | `test_properties.py::test_inv1`; every split fixture |
| INV-2 | `food + alcohol == total`, each component sums exactly | `test_properties.py::test_inv2`; CC-07/08/12/13/43/48 |
| INV-3 | `Σ payments == total`; each payment > 0 | `test_validation.py`; CC-17/51/52/53/63 |
| INV-4 | `Σ payer balances == 0` | `test_properties.py::test_inv4`; CC-01/02/16/31 etc. |
| INV-5 | `net(A→B) == −net(B→A)`; one edge per pair | `test_netting.py`; CC-02/32/50/66 |
| INV-6 | determinism + identical penny assignment under shuffle | `test_properties.py::test_inv6` (shuffle strategy); CC-27/47 |
| INV-7 | recompute-from-active == incremental | `test_properties.py::test_inv7`; CC-28/68 |
| INV-8 | soft-deleted contributes 0, reversible | `compute_balances(active_only)` over membership sets; CC-25/67/69/71 |

### Sampling Rate
- **Per task commit:** `pytest tests/domain -x -q` (fast feedback on the modules touched).
- **Per wave merge:** `pytest tests/domain --cov=domain --cov-fail-under=100 && lint-imports`.
- **Phase gate:** full suite green + `lint-imports` clean + `test_purity.py` green before `/gsd-verify-work`.

### Wave 0 Gaps
- [ ] `pyproject.toml` — `[project]`, `[tool.pytest.ini_options]`, `[tool.coverage.run] source=["domain"]`, `[tool.ruff]`, `[tool.mypy]`.
- [ ] `.importlinter` (or `[tool.importlinter]`) — `forbidden` contract: `domain` must not import `django`, `rest_framework`, or any `*.models`.
- [ ] `tests/domain/conftest.py` — shared DTO builders + Hypothesis composite strategies (valid expense, valid ledger, valid overlay).
- [ ] `tests/domain/test_purity.py` — AST walk of `domain/money.py` + `domain/split.py` failing on `float(`/float literals.
- [ ] Framework install: `pip install pytest~=9.0 pytest-cov hypothesis~=6.155 coverage[toml]~=7.14 import-linter~=2.11 ruff~=0.15 mypy~=2.1`.
- [ ] (env) Confirm/provision Python 3.13 for CI/Docker parity (local dev OK on 3.11).

## Security Domain

> `security_enforcement` is `true`, `security_asvs_level` is 1. This is a pure computation library with NO I/O, network, auth, persistence, or untrusted-input deserialization. Most ASVS categories do not apply at this tier; they apply to Phase 2 (persistence/auth) and Phase 3 (API). The relevant control here is input validation of arithmetic inputs.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | no | No auth in a pure engine (Phase 2/3). |
| V3 Session Management | no | No sessions (Phase 2/3). |
| V4 Access Control | no | No access control in the engine; trip-membership/IDOR is Phase 3 (Pitfall 10). |
| V5 Input Validation | yes | Typed `DomainValidationError(code)` guards: reject negative total (CC-46), alcohol>total (CC-11), payment-sum mismatch (CC-17/51/52), non-positive payment (CC-53), no participants on positive total (CC-34/72), alcohol>0 with no drinkers (CC-09). Validate the RESOLVED component/sets, not raw inputs. |
| V6 Cryptography | no | No crypto in v1 engine. (Audit hash-chain is a Phase 2 tamper-evidence concern, deferred per PITFALLS Pitfall 9 — never hand-roll; that is a later phase.) |
| V7 Error Handling/Logging | partial | Engine raises typed exceptions with stable codes; no logging of secrets (none exist). Service layer (Phase 3) maps to HTTP and logs. |
| V11 Business Logic | yes | The invariants INV-1..INV-8 ARE the business-logic integrity controls: money conserved (INV-4), no negative shares, no phantom/lost cents (INV-1), deterministic (INV-6). Enforced by property tests. |

### Known Threat Patterns for this tier

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Phantom/lost cent (integrity) | Tampering | Largest-remainder allocator + INV-1/INV-4 assertions; exact `==` (no tolerance). |
| Non-deterministic penny (repudiation / unfairness) | Repudiation | Explicit `(fraction DESC, id ASC)` tie-break; INV-6 shuffle property (CC-27/47). |
| Division-by-zero / negative-share crash on degenerate input | Denial of Service | Per-component participant guards; `apply_rounding({}, t) → {}`; reject negative total (CC-46). |
| Float drift corrupting balances | Tampering | No `float` in money path; purity guard test + integer/Decimal only (CC-47b). |
| Greedy simplification inventing non-transacting debt edges | Integrity (wrong product) | Pairwise-from-ledger only; `simplify_debts` out of scope (CC-50). |

**Note:** The heavyweight security surface (authn/z, IDOR, receipt-upload abuse, audit tamper-evidence, concurrency/idempotency) is documented in PITFALLS.md and lands in Phase 2/3 — explicitly out of scope for this pure engine. No engine fixture for those; flagged so they are not forgotten.

## Sources

### Primary (HIGH confidence)
- `.planning/research/CORNER-CASES.md` — THE verified calculation contract (INV-1..INV-8, Hamilton algorithm + tie-break, 72 cases, mandatory regression fixtures). Arithmetically re-verified 2026-05-30. The spec; all calculation rules are VERIFIED against it.
- `.planning/research/ARCHITECTURE.md` — pure `domain/` layer design, function signatures, DTO approach, build order, import-isolation boundary.
- `.planning/research/STACK.md` — Python 3.13, pytest/Hypothesis/coverage, integer-cents money rule, no-float rule, versions verified against PyPI/npm 2026-05-30.
- `.planning/research/PITFALLS.md` — money/float/rounding/netting/determinism failure modes; invariant→phase mapping.
- `.planning/phases/01-calculation-domain-engine/01-CONTEXT.md` — locked engineering decisions.
- docs.python.org/3/library/decimal.html — `Decimal`, `quantize`, rounding modes (ROUND_HALF_UP vs default ROUND_HALF_EVEN). `[CITED]`
- import-linter.readthedocs.io + github.com/seddonym/import-linter — `forbidden`/`independence` contracts, v2.11. `[CITED]`
- hypothesis.readthedocs.io — `@given`, `@st.composite`, strategies. `[CITED]`

### Secondary (MEDIUM confidence)
- PyPI JSON API (WebFetch, 2026-05-30): pytest 9.0.3, hypothesis 6.155.1, import-linter 2.11, mypy 2.1.0, ruff 0.15.15. `[VERIFIED: PyPI]`
- slopcheck 0.6.1 install-check (2026-05-30): 7/7 dev packages [OK] on PyPI.
- mypy-lang.blogspot.com (2026-05) + github.com/mypyc/librt, github.com/mypyc/ast_serialize — confirmed mypy 2.0/2.1 is a genuine release with new transitive deps.

### Tertiary (LOW confidence)
- None — all claims are either VERIFIED against the contract/registry or CITED from official docs.

## Metadata

**Confidence breakdown:**
- Calculation rules / algorithms: HIGH — fully specified and arithmetically verified in CORNER-CASES.md; not re-derived.
- Standard stack (tooling): HIGH — versions verified on PyPI 2026-05-30; slopcheck clean; all support Python 3.10–3.14.
- Architecture / module layout: HIGH — locked in CONTEXT, consistent with ARCHITECTURE.md.
- Pitfalls: HIGH — drawn from PITFALLS.md + the catalog's "most dangerous" list.
- Packaging/placement details: MEDIUM — left to discretion; recommendations flagged as assumptions (A1–A7).

**Research date:** 2026-05-30
**Valid until:** ~2026-06-29 (30 days — stable stdlib + mature tooling; the contract is frozen). Re-verify tooling versions only if dependency install fails.
