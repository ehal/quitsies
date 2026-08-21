# Calculation Domain Engine

The pure Python `domain/` package is the **correctness core** of the Trip Budget Planner:
it answers *"who owes whom, and how much"* for a group's shared trip spending. It computes
expense splits, the food/alcohol/**personal** sub-split, payer roll-up, largest-remainder
(Hamilton) rounding, and pairwise-from-ledger net balances — entirely in integer minor units,
with **no Django** and **no `float`** — and is proven correct against the verified
`.planning/research/CORNER-CASES.md` contract (CC-01..CC-78, invariants INV-1..INV-9).

That proof is three modules, not one, and the split matters if you go looking for a case:
`tests/domain/test_corner_cases.py` walks **CC-01..CC-72** as parametrized tables; the Ф2
personal-item cluster — **CC-73..CC-78** with the siblings CC-73b, CC-73c and CC-76b — is proven
in `tests/domain/test_split.py` and `tests/domain/test_validation.py`, beside the code each case
guards; and `tests/domain/test_properties.py` carries **INV-1..INV-9** over Hypothesis-generated
inputs.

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
from `domain/__init__.py` form the stable seam the future Django service layer consumes. The
two component resolvers are listed as well, marked *internal*: they are reached only through
`split_expense`, and their results reach a caller as `ExpenseBreakdown`'s component fields —
but they are where the sub-split's rules actually live, so a responsibility table that omits
them sends the reader to the wrong file.

| Function | Module | Responsibility |
|----------|--------|----------------|
| `apply_rounding` | `domain/money.py` | Largest-remainder (Hamilton) allocator — the single canonical primitive. Tie-break: fractional remainder DESC → `person_id` ASC (CC-44). |
| `split_expense` | `domain/split.py` | Food over eaters + alcohol over drinkers, rounded as INDEPENDENT components, **plus each personal item added whole to its owner**, summed per individual (CC-43/CC-48, CC-73..CC-78). |
| `_resolve_alcohol_component` | `domain/split.py` | Internal. Resolve every alcohol line to ONE integer component before any split (CC-15/CC-47c); `is_food=False` short-circuits to 0 (CC-39). |
| `_resolve_personal_shares` / `_resolve_personal_component` | `domain/split.py` | Internal. Resolve the personal line items to `owner → Σ amount` (and its sum), validating each item: amount strictly `> 0`, and the owner MUST have a participation row (CC-73b/CC-73c). The *combined* bound `alcohol + personal ≤ total` is applied by `split_expense` itself, separately from the alcohol bound, so a dish-driven overflow reports a dish-accurate code. Deliberately **not** gated on `is_food` (decision D2): unlike alcohol, a dish on a store bill must never be silently dropped. Mirrors the alcohol resolver's arity and purity so the orchestrator can re-resolve it the same way. |
| `roll_up_to_payers` | `domain/rollup.py` | Collapse already-rounded per-individual shares onto each individual's `settled_by` payer node. Penny is assigned at the individual level BEFORE roll-up (CC-24/CC-56). A personal item is already inside its owner's share, so it rolls up whole with no re-rounding — which is why this module needed no change for Ф2 (INV-9). |
| `net_balances` | `domain/netting.py` | Pairwise-from-ledger NET "who owes whom" — sum signed direct obligations per unordered payer pair (CC-50). NOT greedy debt-simplification. |
| `compute_expense_breakdown` | orchestrator | One expense → per-person + per-payer shares, plus the three components (`food_component`, `alcohol_component`, `personal_component`) surfaced for display. |
| `compute_balances` | orchestrator | Whole-trip pairwise net — a pure fold over the ACTIVE ledger (soft-delete = exclusion). |

> `simplify_debts` (global debt-minimization) is OUT OF SCOPE for v1 (v2/SIMP-01) — not implemented.

**DTO note (decision D1):** `PersonalItemInput` carries `person_id` and `amount_minor` and
deliberately **no `title`**. A title is display-only, never enters the money path, and lives on the
ORM row and the serializer instead — which keeps the DTO minimal and keeps `ExpenseInput`'s
equality and hash purely arithmetic.

## Money rule: integer minor units, never `float`

- Money is an **opaque integer of unspecified scale** (minor units). There is **no
  hardcoded `÷100` / "2 decimal places"** anywhere in split/round math — the engine is
  scale-agnostic and works for 0-, 2-, and 3-decimal currencies (CC-29/CC-54).
- `Decimal` is used only for intermediate ratios (context precision ≥ 28) and for the
  ROUND_HALF_UP quantization of a fractional-cent by-volume alcohol line (CC-45b).
- **`float` is banned in the money path** (`0.29 * 7 == 2.0299999999999998` — CC-47b).
- Decimal↔minor-unit conversion (`to_minor`/`from_minor`) is a thin boundary helper called
  by the Phase-3 service layer; the pure engine stays scale-agnostic.

## Exactness rule: personal items never pass through `apply_rounding`

A bill partitions into **three** layers — `food + alcohol + personal == total` (INV-2). The two
SHARED layers are divided among people and therefore must be allocated: each goes through
`apply_rounding` **independently**, over its own resolved set (food over eaters, alcohol over
drinkers). The personal layer is not divided among anyone. A dish belongs to exactly one person,
so its amount is already an exact integer: it is **subtracted from the bill before the shared food
is derived** and then **added to its owner's share as a plain integer**. It never enters the
allocator, and it is never re-rounded afterwards (INV-9).

**Why this is a rule and not an implementation detail.** The allocator's job is to hand out
leftover cents. Anything you route through it can *receive* a cent, and anything routed through it
*alongside* something else changes where that cent lands. Folding a dish into the food component
and rounding them together would therefore do two damaging things at once: it would let a dish
owner collect a cent of shared food they never ate, and it would move the food remainder off the
eater it belongs to. That is exactly the **double-rounding trap** the independent-component design
exists to close (CC-43 / CC-48, PITFALLS Pitfall 3) — the same failure the engine already refuses
to make between food and alcohol, arriving through a new door.

The rule has a directly testable consequence, and that is how it is pinned: **the shared food must
round identically whether or not a dish is present on the bill.** CC-78 asserts it by running the
same expense with and without the dish and comparing the eaters' shares byte for byte, with the
dish owner deliberately holding the lowest `person_id` on the expense — so an implementation that
swept dishes into the food allocation would hand *her* the leftover cent, and the diff would show
up in one number.

Two guards protect the layer's arithmetic and both are `raise`, never `assert` (`python -O` strips
asserts): a dish amount must be strictly positive (a negative one is a hidden credit that inflates
shared food above the bill), and a dish owner **must** have a participation row. That second one is
the load-bearing guard of the whole feature: `split_expense` builds its output by iterating the
participation rows, so an orphan dish's money never enters the result at all — INV-1 breaks
*silently*, with no exception and no visibly missing cent (CC-73c).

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
