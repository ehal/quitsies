---
phase: 01-calculation-domain-engine
reviewed: 2026-05-30T00:00:00Z
depth: deep
files_reviewed: 8
files_reviewed_list:
  - domain/money.py
  - domain/split.py
  - domain/rollup.py
  - domain/netting.py
  - domain/orchestrators.py
  - domain/types.py
  - domain/errors.py
  - domain/__init__.py
findings:
  critical: 3
  warning: 5
  info: 4
  total: 12
status: resolved
resolution:
  resolved_at: 2026-05-30
  critical_fixed: 3
  warning_fixed: 5
  info_fixed: 2
  info_skipped: 2
  gates: "237 tests pass; 100% domain coverage; domain purity KEPT; AST no-float green; ruff + mypy clean"
  commits:
    - "e27cbcf fix(01): guard apply_rounding against negative totals + ROUND_FLOOR (CR-02)"
    - "9a2d75b fix(01): reject negative/non-integral alcohol lines (CR-03, WR-02, WR-05)"
    - "a0debdc fix(01): reject ambiguous multi-payer multi-debtor netting (CR-01, WR-04)"
    - "6cfd5cc fix(01): promote INV-4/INV-5 conservation asserts to explicit raises (WR-01)"
    - "d929477 fix(01): reject duplicate person_id in PayerOverlay at construction (WR-03)"
    - "39fbf7a fix(01): update stale __init__ docstring to reflect full public API (IN-03)"
---

# Phase 1: Code Review Report — Calculation Domain Engine

**Reviewed:** 2026-05-30
**Depth:** deep (cross-file: call chains money→split→rollup→netting→orchestrators, plus contract check against CORNER-CASES.md)
**Files Reviewed:** 8 (`domain/*.py`)
**Status:** issues_found

## Summary

This is high-quality, well-documented, money-critical code. The core requirements are met and provably so: the Hamilton allocator's tie-break is correct (`remainder DESC → person_id ASC`, verified against CC-44), there is no `float` anywhere in the money path (AST guard + manual confirmation), minor units are scale-agnostic (no hardcoded ÷100), components are rounded independently with no double-rounding, pennies are assigned at the individual level before roll-up, and the overlay is read only from the passed snapshot. All 220 tests pass. The example catalog (CC-01..CC-72) is faithfully encoded.

The defects below are **gaps in the validation/primitive boundary and one genuine specification-divergence in the netting decomposition** that the test suite does not exercise because every catalog fixture happens to avoid the dangerous shapes (single-creditor *or* single-debtor expenses only; non-negative resolved components only). The adversarial concern is precisely that real production input — which the Phase-3 service layer will feed straight into these functions — is not bounded to the catalog's safe shapes.

The single most important finding is **CR-01**: a multi-payer *and* multi-debtor expense makes `net_balances` invent a proportional debtor→creditor allocation. This is non-unique and is conceptually the exact "debt-simplification invents edges between non-transacting parties" anti-feature that CC-50 declares out of scope for v1 — only applied inside one expense instead of across the ledger. No fixture pins it, and the team's own 01-04 SUMMARY admits the decomposition is "unique for the catalog's single-creditor / single-debtor cases" without saying what happens otherwise.

## Critical Issues

### CR-01: Multi-payer + multi-debtor expense invents non-unique proportional "who owes whom" edges

**Status:** RESOLVED (a0debdc) — adopted option 1 (reject as ambiguous in v1). `_decompose_expense` now does exact integer decomposition for the two unique shapes (single creditor / single debtor) and raises `DomainValidationError(AMBIGUOUS_MULTI_PAYER_NETTING)` for >=2 creditors AND >=2 debtors. The proportional `apply_rounding` allocation is removed entirely. New Hypothesis `valid_multipayer_expense` strategy + property test (WR-04) asserts the invariant. **Logic-level change — recommend human confirmation of the spec decision.**
**File:** `domain/netting.py:53-65` (`_decompose_expense`)
**Issue:**
`net_balances` decomposes each expense's per-payer balance map into directed `(debtor, creditor)` obligations by splitting *each debtor's deficit across all creditors in proportion to credit*. When an expense has a single creditor or a single debtor (every catalog case: CC-16/31/61/62/64/69 are multi-payer but single-debtor) this is unique and correct. But when an expense has **≥2 creditors AND ≥2 debtors** — fully reachable via a multi-payer split — the proportional allocation manufactures edges that correspond to no real direct obligation, and the result is not uniquely determined by the facts.

Demonstrated (single expense, A pays 6000 / B pays 4000, eaters A,B,C,D equal → balances `{1:+3500, 2:+1500, 3:-2500, 4:-2500}`):
```
net_balances([{1:3500, 2:1500, 3:-2500, 4:-2500}])
  -> {(3,1):1750, (3,2):750, (4,1):1750, (4,2):750}
```
C and D are each charged a proportional slice toward *both* payers. The "C owes B 750" edge has no factual basis — it is exactly the kind of synthesized edge between under-transacting parties that CC-50 and the threat register (T-01-12) declare out of scope. The §1.6 contract defines the canonical answer as "sum the signed **direct** obligations per pair," and direct obligations are only well-defined for single-creditor/single-debtor decompositions. The implementation silently substitutes a *proportional simplification* for the undefined multi/multi case.

This ships a subtly different product than specified, on the engine's headline feature, and the answer changes if the proportional rounding tie-breaks differently — i.e. it is not deterministic-by-specification, only deterministic-by-accident-of-`apply_rounding`.

**Fix:** Decide and pin the multi/multi semantics explicitly. Two defensible options:
1. **Reject as ambiguous in v1** (matches the "don't invent edges" stance): raise a typed `DomainValidationError` when an expense's per-payer balance map has ≥2 creditors and ≥2 debtors, deferring true multi-payer-multi-debtor netting to v2 alongside `simplify_debts`.
2. **Define a canonical, documented decomposition** (e.g. each debtor settles creditors in a fixed `person_id` order, fully paying the lowest-id creditor first — a deterministic *waterfall*, not a proportional spread) and add catalog fixtures (a net-new CC) that pin the exact edges.

Either way, add a property test asserting the chosen invariant for randomly generated multi-payer-multi-debtor expenses; today the Hypothesis `valid_expense` strategy only ever emits a single payer (`conftest.py:169-173`), so this whole branch is untested.

---

### CR-02: `apply_rounding` silently violates INV-1 on negative totals (truncation ≠ floor)

**Status:** RESOLVED (e27cbcf) — applied BOTH suggested fixes: floor via `Decimal.to_integral_value(ROUND_FLOOR)` (correct for both signs; identical to `int()` on the supported non-negative domain) AND an explicit `total_minor < 0` guard raising `DomainValidationError(NEGATIVE_TOTAL)`, consistent with `split_expense`'s existing stance. Regression tests added.
**File:** `domain/money.py:55-57`
**Issue:**
The docstring and code assume `int(share)` is the floor. That is true only for non-negative Decimals; for negatives `int()` truncates *toward zero*. `apply_rounding` is a public, re-exported primitive (`__init__.py:62`) with no guard of its own. Fed a negative total it produces a result that does **not** sum to the total — the cardinal INV-1 violation this engine exists to prevent:
```
apply_rounding({1:D('-3333.33'),2:D('-3333.33'),3:D('-3333.34')}, -10000)
  -> {1:-3332, 2:-3332, 3:-3333}   # sum == -9997, NOT -10000
```
`split_expense` guards negative totals upstream (`split.py:101`) so the *current* call sites are safe, but (a) the primitive is exported for direct use and the service layer / future callers may call it directly, and (b) this is a latent landmine the moment any negative path is added (refunds are explicitly a v2 feature — CC-46). A money primitive that silently loses 3 cents on a negative input is a data-integrity defect.

**Fix:** Make the primitive defend its own contract. Either floor correctly with `math.floor` semantics on Decimal:
```python
from decimal import ROUND_FLOOR
floors = {pid: int(share.to_integral_value(rounding=ROUND_FLOOR)) for pid, share in ideal_shares.items()}
```
(works for both signs) **and/or** assert the documented precondition explicitly:
```python
if total_minor < 0:
    raise ValueError("apply_rounding requires total_minor >= 0 (floor-then-distribute is undefined for negatives)")
```
Add a unit test asserting the guard fires / the floor is correct for a negative input.

---

### CR-03: Negative alcohol quantity / unit price bypasses every guard and produces food > total and negative shares

**Status:** RESOLVED (9a2d75b) — new error code `ALCOHOL_LINE_INVALID`. `_resolve_alcohol_component` now validates each line (price >= 0, qty >= 0, by-item qty whole — the latter also closing WR-02). `resolve_volume_line_minor` defends its own domain (WR-05). 0-price/0-qty lines stay benign (CC-49 preserved). Rejection + benign-boundary tests added.
**File:** `domain/split.py:62-67` (`_resolve_alcohol_component`) and `split.py:122-156`
**Issue:**
`_resolve_alcohol_component` never constrains a line to be non-negative. A negative `qty` (by-volume) or negative `unit_price_minor` resolves to a **negative** alcohol component, which then sails through both guards:
- `alcohol_component > e.total_minor` is false (a negative is `< total`), and
- `alcohol_component > 0` is false, so `ALCOHOL_REQUIRES_DRINKER` never fires.

Then `food_component = total − (negative) > total`. Demonstrated:
```
ExpenseInput(total_minor=4000, is_food=True,
  participations=(P(1,T,T), P(2,T,T)),
  alcohol_lines=(AlcoholLineInput(BY_VOLUME, 1000, Decimal('-1')),),  # component = -1000
  payments=(Pay(1,4000),))
-> food_component = 5000  (exceeds the 4000 bill)
-> per-individual shares {1:2000, 2:2000}; alcohol shares are {1:-500, 2:-500}
```
INV-1 happens to hold by luck (food overshoot cancels the negative alcohol), but INV-2 is violated (`food (5000) > total (4000)`, `alcohol (-1000) < 0`, negative alcohol shares), directly contradicting the contract's "no negative shares ever" (CC-11) and `food ≥ 0` / `0 ≤ alcohol ≤ total` (§1.7). The catalog asserts `0 <= alcohol_component <= e.total_minor` in `test_properties.py:86`, but no fixture or strategy ever generates a negative line, so the guard gap is invisible.

**Fix:** Validate line inputs at resolution time and bound the component below by 0:
```python
for line in e.alcohol_lines:
    if line.unit_price_minor < 0 or line.qty < 0:
        raise DomainValidationError(ALCOHOL_LINE_NEGATIVE, f"alcohol line must be non-negative (got price={line.unit_price_minor}, qty={line.qty})")
```
Add a new error code `ALCOHOL_LINE_NEGATIVE` to `errors.py` and a rejection fixture. (A simpler belt-and-braces guard `alcohol_component < 0 → reject` also closes it.)

## Warnings

### WR-01: INV-4 / INV-5 invariants are enforced only by `assert`, stripped under `python -O`

**Status:** RESOLVED (6cfd5cc) — both asserts promoted to explicit `if cond: raise AssertionError(...)` guards that survive `python -O` (verified: the INV-4 guard fires under `-O` with `__debug__=False`). Two monkeypatched tests force each guard, keeping branch coverage at 100%.
**File:** `domain/orchestrators.py:127, 133`
**Issue:** The two load-bearing safety nets (`Σ balances == 0` and "one edge per pair") are `assert` statements. Python run with `-O` (a common production flag) strips all asserts, so in an optimized deployment these invariants are silently *not* checked — the engine would emit money-non-conserving balances with no error. For a money engine, the conservation check should not be opt-out.
**Fix:** Promote to explicit raises if these are meant to be runtime guarantees:
```python
if sum(accumulated.values()) != 0:
    raise AssertionError("INV-4 violated: per-payer balances must sum to 0")
```
or move them behind a clearly test-only path. At minimum, document that the engine must not run under `-O`.

### WR-02: By-item alcohol line silently truncates a fractional `qty`

**Status:** RESOLVED (9a2d75b, bundled with CR-03) — a by-item `qty` must now be a non-negative whole number (`line.qty == int(line.qty)`), else `ALCOHOL_LINE_INVALID`. `2.9` no longer silently truncates to `2`. Test added.
**File:** `domain/split.py:66` (`line.unit_price_minor * int(line.qty)`)
**Issue:** For `BY_ITEM`, `qty` is cast with `int()`, truncating toward zero. A by-item count is supposed to be a whole number, but nothing enforces it: `qty=Decimal('2.9')` silently becomes 2, and `qty=Decimal('-1')` becomes -1 (feeding CR-03). A silent truncation of a money-determining quantity is a correctness hazard — wrong input should be rejected, not rounded down.
**Fix:** Validate that a by-item `qty` is a non-negative integer (`line.qty == int(line.qty) and line.qty >= 0`), else raise a typed error.

### WR-03: `PayerOverlay.resolve` is O(n) linear scan with no duplicate/cycle protection

**Status:** RESOLVED (d929477) — `PayerOverlay.__post_init__` now rejects a duplicate `person_id` key with `DomainValidationError(OVERLAY_DUPLICATE_PERSON)` (the silent-mis-settlement half). Documented that `settled_by` is a single-level / terminal map (no chaining); acyclicity is left to the service layer to avoid rejecting legitimate single-level inputs. Tests added (duplicate rejected; many distinct persons under one payer stays valid).
**File:** `domain/types.py:97-100`
**Issue:** `resolve` linearly scans `settled_by` and returns the *first* matching `pid`. Two issues: (1) a duplicate `person_id` in the tuple silently uses the first entry (last-write semantics differ from a dict); (2) a 2-cycle (`(1,2),(2,1)`) is not detected — `resolve(1)=2`, `resolve(2)=1`, so a chained/cyclic overlay would mis-settle. The contract treats `settled_by` as a function (one payer per person, no chaining: "a participant's payer need not participate" but is itself a terminal node). Nothing enforces that.
**Fix:** Either build a dict once and reject duplicate keys at construction (`__post_init__` validating uniqueness), or document that `settled_by` is assumed to be a deduplicated, acyclic, single-level map (the service layer's responsibility) and assert it. A construction-time check is cheap and turns a silent mis-settlement into a loud error.

### WR-04: Hypothesis `valid_expense` strategy never generates multi-payer expenses

**Status:** RESOLVED (a0debdc, bundled with CR-01) — new `valid_multipayer_expense` strategy partitions the total across 1..k payers (reaching the multi/multi shape `valid_expense` could never produce). New property test asserts the CR-01 invariant: `compute_balances` either decomposes uniquely (INV-4/INV-5 hold) or raises exactly `AMBIGUOUS_MULTI_PAYER_NETTING`, never inventing an edge.
**File:** `tests/domain/conftest.py:169-175`
**Issue:** `valid_expense` always emits exactly one payer covering the full total. Consequently every property test (INV-4/5/6/7/8) and the netting properties only ever see single-payer expenses, so the multi-payer netting decomposition (CR-01) and multi-payer aggregation are entirely unexercised by the randomized suite. The example catalog has multi-payer cases but all single-debtor. The "provably correct" claim has a hole exactly where the subtlest bug lives.
**Fix:** Extend the strategy to optionally split the total across 1..k payers (each amount > 0, summing to total), then add a property test asserting the chosen CR-01 invariant.

### WR-05: `resolve_volume_line_minor` has no non-negativity / sane-range contract

**Status:** RESOLVED (9a2d75b, bundled with CR-03) — `resolve_volume_line_minor` now rejects a negative `unit_price_minor` or `qty` with `ALCOHOL_LINE_INVALID` (defense-in-depth at the primitive seam; the sole caller already validates). Test added.
**File:** `domain/money.py:91-92`
**Issue:** Companion to CR-03/WR-02 at the primitive level: the quantizer accepts any `unit_price_minor: int` and any `qty: Decimal` and will happily return a negative or absurd value. As an exported-adjacent helper it should defend its own domain rather than rely on every caller pre-validating.
**Fix:** Add a precondition guard (`unit_price_minor >= 0 and qty >= 0`) or document the precondition and ensure the single caller (`_resolve_alcohol_component`) enforces it (see CR-03 fix).

## Info

### IN-01: `to_minor` rounds a sub-minor-unit major amount instead of rejecting it

**Status:** SKIPPED — out of fix scope (info-level, non-trivial behavioral change). `to_minor` is a boundary helper the pure engine never calls internally, and ROUND_HALF_UP is the documented mode. Rejecting residual precision changes a documented contract and is best decided at the Phase-3 serializer boundary. Deferred.
**File:** `domain/money.py:111-112`
**Issue:** `to_minor(Decimal('12.345'), 2)` silently rounds to `1235` (ROUND_HALF_UP) rather than flagging that the caller passed more precision than the currency supports. For an EUR amount that is arguably user error worth surfacing. Low severity because this is a boundary helper the pure engine doesn't call internally, and ROUND_HALF_UP is the documented mode.
**Fix:** Consider an exact-conversion variant or a flag to reject residual precision; at minimum document that `to_minor` rounds.

### IN-02: `_decompose_expense` is a private helper but its proportional behavior is undocumented at the contract level

**Status:** RESOLVED (a0debdc, via CR-01) — the proportional behavior no longer exists. The `_decompose_expense` docstring (and the module docstring) now explicitly document the two unique shapes (single creditor / single debtor) and the multi/multi rejection, so the multi/multi behavior is no longer undocumented.
**File:** `domain/netting.py:37-65`
**Issue:** The docstring says the decomposition "is unique" for single-creditor/single-debtor expenses but does not state what it does in the multi/multi case (the CR-01 gap). A reader can't tell from the docstring that multi/multi yields an invented proportional spread.
**Fix:** Document the multi/multi behavior explicitly (once CR-01 is resolved, document the chosen rule).

### IN-03: `__init__.py` docstring is stale ("Wave 0 ... establishes only the DTO contract")

**Status:** RESOLVED (39fbf7a) — module docstring rewritten to describe the complete Wave-0..4 public API surface (DTOs, error contract, money primitives, engine).
**File:** `domain/__init__.py:12-13`
**Issue:** The module docstring still describes the Wave-0 state ("Wave 0 (this plan) establishes only the DTO contract ... the public re-exports of the orchestrators land in later waves"), but the file already re-exports the full Wave-1..4 surface. Minor doc drift.
**Fix:** Update the docstring to reflect the complete public API.

### IN-04: Duplicate participation rows for the same `person_id` silently collapse

**Status:** SKIPPED — out of fix scope (info-level, non-trivial). The reviewer notes this is benign for arithmetic (the split still sums to total) and acceptable for a pure engine if the service layer guarantees uniqueness. Adding a construction-time guard is a behavioral change best paired with the analogous Phase-3 input validation; deferred. (Note: the related WR-03 PayerOverlay duplicate-key guard WAS added, as it caused a silent mis-settlement rather than a benign collapse.)
**File:** `domain/split.py:132-133, 168-171`
**Issue:** If two `ParticipationInput` rows share a `person_id`, the `eaters`/`drinkers` sets dedup them and the final dict comprehension last-writes the same value, so the split still sums to total (verified). This is benign for arithmetic but means malformed input (a person listed twice) is silently accepted rather than rejected. Acceptable for a pure engine if the service layer guarantees uniqueness, but worth a documented precondition.
**Fix:** Document that `participations` must have unique `person_id`s, or add a construction-time/early guard.

---

_Reviewed: 2026-05-30_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
