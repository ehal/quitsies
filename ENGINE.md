# Calculation Domain Engine

The pure Python `domain/` package is the **correctness core** of the Trip Budget Planner:
it answers *"who owes whom, and how much"* for a group's shared trip spending. It computes
expense splits, the food/alcohol sub-split, payer roll-up, largest-remainder (Hamilton)
rounding, and pairwise-from-ledger net balances — entirely in integer minor units, with
**no Django** and **no `float`** — and is proven correct against the verified
`.planning/research/CORNER-CASES.md` contract (CC-01..CC-72, invariants INV-1..INV-8).

## Placement decision: repo-root `domain/` (Phase-2 wrap path)

The engine lives at **repo-root `domain/`** with a **single repo-root `pyproject.toml`**
(research assumption A5 + Open Question 1). ARCHITECTURE.md ultimately targets
`backend/domain/`; because Phase 1 is greenfield with no `backend/` yet, the engine is
created at repo root now.

**Phase-2 wrap path:** when the Django project is introduced, Phase 2 either
(a) moves the package under `backend/domain/`, or (b) adds `backend/` alongside and puts
`domain/` on the import path. EITHER layout is fine as long as `domain/` remains a
**standalone importable package with no upward (Django) imports**. The purity contract
(below) enforces this mechanically so the wrap stays clean.

## Python version: develop on 3.11, target 3.13 in CI/Docker

Local development and tests run on **Python 3.11.9** (the only interpreter installed on
this machine; `uv`/`poetry`/`py` launcher are absent). CI/Docker target **Python 3.13**
for production parity (research Open Question 2).

The pure engine has **no 3.13-only requirement**: it uses only stdlib features present in
3.11+ (`@dataclass(frozen=True, slots=True)` needs 3.10+; `dict`/`tuple` generics need
3.9+). All dev/test tooling (pytest 9, hypothesis 6.155, import-linter 2.11, mypy 2.1,
ruff 0.15) supports Python 3.10–3.14, so the engine and tests run identically on 3.11 and
3.13. `requires-python = ">=3.11"`. Do NOT introduce 3.12+/3.13-only syntax (e.g. PEP 695
type aliases) without first provisioning a 3.13 interpreter.

Tooling is driven by `pip` + `requirements-dev.txt` (no `uv`/`poetry`):

```bash
python -m pip install -r requirements-dev.txt
```

## Public API surface (built across Waves 1-4)

The engine is split by concern (locked module layout). The public functions re-exported
from `domain/__init__.py` form the stable seam the future Django service layer consumes:

| Function | Module | Responsibility |
|----------|--------|----------------|
| `apply_rounding` | `domain/money.py` | Largest-remainder (Hamilton) allocator — the single canonical primitive. Tie-break: fractional remainder DESC → `person_id` ASC (CC-44). |
| `split_expense` | `domain/split.py` | Food over eaters + alcohol over drinkers, rounded as INDEPENDENT components, summed per individual (CC-43/CC-48). |
| `roll_up_to_payers` | `domain/rollup.py` | Collapse already-rounded per-individual shares onto each individual's `settled_by` payer node. Penny is assigned at the individual level BEFORE roll-up (CC-24/CC-56). |
| `net_balances` | `domain/netting.py` | Pairwise-from-ledger NET "who owes whom" — sum signed direct obligations per unordered payer pair (CC-50). NOT greedy debt-simplification. |
| `compute_expense_breakdown` | orchestrator | One expense → per-person + per-payer shares. |
| `compute_balances` | orchestrator | Whole-trip pairwise net — a pure fold over the ACTIVE ledger (soft-delete = exclusion). |

> `simplify_debts` (global debt-minimization) is OUT OF SCOPE for v1 (v2/SIMP-01) — not implemented.

## Money rule: integer minor units, never `float`

- Money is an **opaque integer of unspecified scale** (minor units). There is **no
  hardcoded `÷100` / "2 decimal places"** anywhere in split/round math — the engine is
  scale-agnostic and works for 0-, 2-, and 3-decimal currencies (CC-29/CC-54).
- `Decimal` is used only for intermediate ratios (context precision ≥ 28) and for the
  ROUND_HALF_UP quantization of a fractional-cent by-volume alcohol line (CC-45b).
- **`float` is banned in the money path** (`0.29 * 7 == 2.0299999999999998` — CC-47b).
- Decimal↔minor-unit conversion (`to_minor`/`from_minor`) is a thin boundary helper called
  by the Phase-3 service layer; the pure engine stays scale-agnostic.

## Two-part purity contract (live in Wave 0, gates every later wave)

1. **import-linter** (`.importlinter`, run via `lint-imports`) — a `forbidden` contract
   named *"domain purity"*: `domain` may not import `django` or `rest_framework`. This is
   the no-Django boundary that lets the future Django repo wrap the engine one-directionally.
2. **AST guard** (`tests/domain/test_purity.py`) — walks the AST of `domain/money.py` and
   `domain/split.py` and fails on any `float(` call, float literal, or `float` annotation in
   the money path. import-linter checks imports; this catches the `float` trap that imports
   cannot. Both halves are present from Wave 0 and become enforcing automatically when the
   money path arrives in Waves 1-2.

Coverage target: ~100% on `domain/` (`fail_under = 100` in `pyproject.toml`).
