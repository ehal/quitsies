# Corner-Case Catalog — Authoritative Calculation Contract

**Domain:** Shared-expense / group-trip budget tracker ("who owes whom")
**Status:** Authoritative. This is the ground-truth fixture catalog that seeds the backend
test matrix (example-based tests + Hypothesis property tests). Every case below is a
mandatory or recommended assertion.
**Reconciled:** 2026-05-30 — draft catalog merged with 7 adversarial lens-critic verdicts,
all arithmetic re-verified in integer minor units.
**Extended:** 2026-08-21 (Ф2) — **personal line items** («отдельные блюда»: one participant's own
dish on a shared bill, charged wholly to them). The bill now partitions into THREE layers instead
of two, so **INV-1 and INV-2 are restated below** and **INV-9** is new; the cluster is catalogued
as **CC-73..CC-78** in §3.8. Nothing in CC-01..CC-72 changed value: an expense with no dishes
resolves a personal component of 0 and re-splits byte-identically.

> **How to read a case.** Each case has a stable ID, a scenario, a worked example in
> integer **minor units** (cents for EUR), the EXACT expected result including which person
> receives each leftover cent, the invariants it exercises, and a one-line implementation/test
> hint. IDs are stable: corrected draft cases keep their `CC-NN` id; net-new cases use `CC-41+`.
> A `b`/`c` suffix (CC-47b, CC-76b) is a sibling case that belongs beside its parent rather than
> at the end of the numbering.

---

## 1. Verified Calculation Contract

### 1.1 The Invariants (assert everywhere)

| ID | Name | Statement |
|----|------|-----------|
| **INV-1** | shares sum to total | For one expense, `sum(per-individual share) == expense.total` exactly, in integer minor units. No cent lost or created, and no share is ever negative. **Restated for Ф2:** a participant who neither ate nor drank is charged **exactly the sum of their own personal items** — 0 when they own none. The old wording ("a non-consumer gets 0") is now the *special case*, not the invariant; stating it this way is strictly stronger, because conservation alone can be satisfied by quietly smearing a dish across the eaters. |
| **INV-2** | sub-split conservation | `food_component + alcohol_component + personal_component == bill_total` — **the bill partitions into three layers since Ф2** — AND within each component the per-person shares sum to that component exactly. The two SHARED components are allocated INDEPENDENTLY through `apply_rounding`; the personal component is a plain per-owner integer sum that never enters the allocator. Holds across multiple alcohol lines aggregated into one component, and across multiple dishes summed per owner. |
| **INV-3** | payments balance the bill | `sum(payment amounts) == expense.total` exactly. Under- AND over-payment are invalid input, **rejected**, never silently absorbed. Each payment amount must individually be `> 0`. |
| **INV-4** | global zero-sum | Across the trip, `sum(all payer balances) == 0` after every create, edit, and soft-delete. Money is conserved. |
| **INV-5** | pairwise antisymmetry | `net(A→B) == −net(B→A)`; exactly one signed number per unordered payer pair. Pairwise NET (opposing direct obligations cancel), never gross opposing edges. |
| **INV-6** | determinism | Identical input set → identical balances AND identical penny assignment, regardless of input order, process, or machine. Recompute is idempotent. |
| **INV-7** | recompute == incremental | Balance from full recompute over the immutable **active** ledger equals the running/incremental balance. Recompute-from-active is the single source of truth; any cache is derived. |
| **INV-8** | soft-delete neutrality | A soft-deleted expense contributes exactly 0 to all balances, yet remains fully visible in history/audit (struck-through, with deleter actor + required reason) and is fully reversible. No hard deletes. |
| **INV-9** | personal items land whole | A personal line item is charged **wholly and exactly** to its owner: for every participant, `share − food_share − alcohol_share == Σ(their own items)`, exact `==`. A dish never passes through `apply_rounding`, so it can neither be diluted across the eaters nor move a cent between layers; and it rolls up **whole** onto the owner's `settled_by` payer node, because roll-up is plain integer addition over already-final individual shares. Ф2. |

### 1.2 Money type

Integer **minor units** throughout the engine. `Decimal` only for intermediate ratios
(set context precision ≥ 28). **Never `float`.** The engine treats `total_minor` as an
**opaque integer of unspecified scale** — no hardcoded "÷100" / "2 decimal places" anywhere
in split/round math (decimal-place formatting is a display concern). Money crosses the API as
exact decimal **strings**, never JSON numbers (prevents JS float re-parse).

### 1.3 Largest-remainder (Hamilton) rounding — the canonical primitive

`apply_rounding(ideal_shares: Mapping[id, Decimal], total_minor: int) -> dict[id, int]`:

1. `floor` every ideal share to an integer minor unit.
2. `remainder = total_minor − sum(floors)` (`0 ≤ remainder < n` for an equal split; equals the
   count of cents still unallocated).
3. Distribute `remainder` cents, **one each**, to the shares with the **largest fractional
   parts**.
4. **Deterministic tie-break:** sort candidates by **(fractional remainder DESC, then stable
   `person_id` ASC)**. Fractional remainder is the PRIMARY key; `id` ASC is ONLY the
   secondary tie-break.
5. Distribute **exactly `remainder` cents** — stop after `remainder`, never give everyone a
   cent, never wrap modulo n.

Properties this guarantees: `sum(out) == total_minor` exactly (INV-1); determinism under input
shuffle (INV-6); `apply_rounding(0, ids)` → all zeros; `apply_rounding(t, [])` → `{}` (empty,
no divide-by-zero); for an equal split over `n` ids, exactly `remainder` lowest ids get +1.

> **Where unequal fractional parts arise:** a *single* equal split always produces TIED
> fractions (so `id` ASC governs). Genuinely unequal fractions arise only when summing two
> independently-rounded components onto the same person (food over eaters + alcohol over
> drinkers). The remainder-DESC primary key is exercised by CC-44, not by any single equal
> split.

### 1.4 Guided food-entry decision flow

```
Expense category = Food/restaurant?
 ├── no  → plain equal split over selected participants (Store/Excursion path; NO alcohol path; food = total)
 └── yes → Who ate? (default-all toggles; deselect no-shows → ate=false)
            │
            └── Alcohol on this bill?  (y/n toggle)
                 ├── no  → food = total; split over eaters
                 └── yes → Who drank?  (default-all; deselect abstainers → drank=true subset)
                           │
                           └── Entry method per alcohol line:
                                ├── by-volume → unit_price(per L or per 0.5L) × qty  (integer-cents math)
                                └── by-item   → unit_price × count
                           Σ(all alcohol lines) = alcohol_component (resolved to integer cents ONCE)
                           food_component = total − alcohol_component
                           food split over EATERS; alcohol split over DRINKERS; rounded INDEPENDENTLY; summed per person.
```

`ate` and `drank` are **independent** per-individual booleans. Eaters = `count(ate=true)`;
drinkers = `count(drank=true)`. A person may be neither (present, consumed nothing → share 0),
either, or both.

**Personal line items (Ф2) are a third, orthogonal layer.** Clearing someone's `ate` used to mean
"they consumed nothing" — but the real taverna case is "she did not share the table's food, she
had her own dish". So a personal item names an owner and an amount, is subtracted from the bill
**before** the shared food is derived (`food = total − alcohol − personal`), and is charged to its
owner in full. It is deliberately NOT gated on the food/non-food category: a dish on a store bill
is unusual but is still money on that bill, and silently dropping it would make the amount vanish
from the split with no exception raised. Several dishes for one person simply sum. The dish never
touches the allocator (§1.3) — see INV-9 and §3.8.

### 1.5 Roll-up rule (participation vs settlement are distinct)

- **Participation is per-individual** (`ate?`/`drank?` per expense). Each *participating
  individual* gets a per-individual share, **rounded at the individual level**.
- **Settlement rolls up:** each individual's share is added onto their `settled_by` payer node
  (`roll_up_to_payers`). The set of distinct `settled_by` targets = the **economic subjects**
  (payers who actually owe / are owed).
- **Penny assignment happens at the individual level BEFORE roll-up.** A couple/family node is
  the SUM of its members' (already-rounded) individual shares.
- **A personal item rolls up whole** (Ф2). It is folded into its owner's individual share before
  roll-up, and roll-up is plain integer addition, so the dish arrives at `settled_by(owner)` with
  no re-rounding and no cent theft — which is exactly why `rollup.py` needed no change to support
  the feature. In the flagship "one spouse pays for the pair" case, Юля's €24.40 dish lands
  entirely on Тимофей's node (INV-9, CC-73).
- Payer need not participate; a participant's payer need not participate. A 0-share dependent
  contributes 0 to its payer node.
- **Overlay is snapshotted per expense at creation.** Later trip-config changes never rewrite
  historical balances. The engine receives a `PayerOverlay` argument per computation and never
  reads live global state.

### 1.6 Balance & settlement model

- Each payer (economic subject) carries one signed balance: `balance = Σ(paid) − Σ(rolled-up
  shares)`. Positive = is owed; negative = owes. `Σ balances == 0` (INV-4).
- **"Who owes whom" = pairwise-from-ledger NET (canonical for v1).** For each unordered payer
  pair, sum the *signed direct obligations* across all active expenses → one antisymmetric
  number per pair (INV-5). This is order-free, never invents an edge between two payers who
  never shared an expense, and matches the PROJECT mental model ("Толя owes Женя directly").
- **Global debt-simplification (greedy largest-debtor→largest-creditor matching) is OUT OF
  SCOPE for v1** (PROJECT.md / ARCHITECTURE.md `simplify_debts` = v2). It can invent edges
  between non-transacting parties. See CC-37 and CC-50 for the resolution of this dispute.

### 1.7 Validation guards (reject, don't absorb)

- `alcohol_component > 0` requires ≥ 1 drinker (evaluated on the **resolved** integer
  component, not raw line inputs).
- `alcohol_component ≤ bill_total` (so `food_component ≥ 0`). `alcohol == total` is allowed
  (food = 0); `alcohol == total + 1` is the first rejected value.
- `sum(payments) == total` exactly; each payment amount `> 0`; at least one payment on a
  positive total.
- A **positive** food component requires ≥ 1 eater; a positive alcohol component requires ≥ 1
  drinker. A **zero** component over an empty set is permitted (no divide-by-zero). The
  participant guard is applied **per component**, not to the whole expense.
- `total ≥ 0` (negative totals / refunds rejected in v1 — see CC-46).
- **Personal line items (Ф2)**, evaluated in this order and **before** the participant guards:
  - each `amount_minor > 0` (`PERSONAL_ITEM_NOT_POSITIVE`, CC-73b). A 0 row is meaningless; a
    negative one is a hidden credit that would push the shared-food component *above* the bill.
  - the owner must have a `Participation` row on the same expense
    (`PERSONAL_ITEM_UNKNOWN_PERSON`, CC-73c) — **the load-bearing guard of the whole feature.**
    The split builds its output by iterating participation rows, so an orphan dish's money never
    enters the result: INV-1 breaks *silently*, with no cent visibly missing anywhere. It is an
    explicit `raise`, never an `assert` (`python -O` strips asserts).
  - `alcohol_component + personal_component ≤ total` (`PERSONAL_EXCEEDS_TOTAL`, CC-76b), so
    shared food stays ≥ 0. Equality is allowed (a bill of nothing but dishes and drinks);
    `total + 1` is the first rejected value. This is kept **separate** from
    `ALCOHOL_EXCEEDS_TOTAL` so a dish-driven overflow reports a dish-accurate code instead of
    blaming the drinks; an alcohol-only overflow still reports the alcohol code even when the
    bill also carries dishes.
  - **Guard order is load-bearing.** The personal bound runs *after* the alcohol bound and
    *before* the per-component participant guards: a dishes-only bill then has `food == 0` by the
    time `FOOD_REQUIRES_EATER` is evaluated, so it is correctly accepted with an empty eater set
    (CC-76). Running it later would let food go negative and trip `NEGATIVE_TOTAL` deep inside
    the allocator, with a message naming neither dishes nor drinks. One knock-on: an expense
    carrying a dish and **no participation rows at all** now reports
    `PERSONAL_ITEM_UNKNOWN_PERSON` rather than CC-34's `NO_PARTICIPANTS` — both reject, and the
    dish code names the actual defect.

---

## 2. Corrections Applied (summary of critic verdicts acted upon)

| Case | Verdict | Correction applied |
|------|---------|--------------------|
| **CC-06** | error | Relabeled. Title/scenario claimed "unequal fractional parts → cent by remainder size" but every example used TIED equal weights. Kept the (correct) `1000/7` fixture as a *tied-fractions remainder-distribution* test; moved the genuine remainder-DESC demonstration to new **CC-44**. |
| **CC-12** | error | Numbers kept (alcohol divides evenly here, so only food carries a cent → `3334/3333/3333`). **Rationale corrected:** "everyone-drank reduces to a single split" is FALSE in general. Component-wise rounding is the spec and can legitimately differ from a single split (verified: `100.01` → `3335/3333/3333`, not `3334/3334/3333`). The "3334/3334/3332 — WRONG" claim was itself wrong. New **CC-48** pins the divergent case. |
| **CC-33** | ambiguous | Numbers kept. Softened the claim: independent-per-component rounding is the chosen *model*, not a correctness theorem over single-grand-total rounding (both preserve INV-1; they assign pennies differently). The ONLY true bug is DOUBLE-rounding. Added supplement **CC-43** (food 668 + alcohol 334 → `335/334/333`) where both components carry a remainder. |
| **CC-37** | ambiguous | **Resolved:** greedy largest-debtor→largest-creditor matching IS debt-simplification (v2, out of scope). Canonical v1 = pairwise-from-ledger NET. CC-37 retained ONLY as a documented v2 "settlement suggestion" example, explicitly flagged out-of-scope; its arithmetic is correct but its narration also did not follow its own stated algorithm. New **CC-50** demonstrates the divergence. |
| **CC-08, CC-14, CC-15** | correct (+notes) | Added explicit notes: alcohol tie-break uses the GLOBAL `person_id` space (not a local 0..k index); by-volume `price×qty` is integer-cents math; lines aggregate to one component BEFORE rounding. Genuinely-fractional / drift-exposing variants moved to new cases CC-42, CC-45, CC-47. |
| **CC-17** | correct (gap) | Only worked the under-payment branch. Over-payment given its own fixture **CC-51**; per-line negative/zero payment given **CC-53**; empty payment set given **CC-52**. |
| **CC-28, CC-39** | correct (prose) | Worked-example prose cleaned (removed embedded "...wait recompute" stream-of-consciousness); final numbers unchanged. |
| **CC-09, CC-11, CC-40** | correct (+notes) | Guards key off the **resolved** integer alcohol component, not raw line inputs (qty=0/price=0 line resolves to 0 → benign, see **CC-49**). |

13 draft errors/ambiguities flagged by critics; all corrected. Cases verified arithmetically
correct as written: CC-01, CC-02, CC-03, CC-04, CC-05, CC-07, CC-10, CC-13, CC-16, CC-18,
CC-19, CC-20, CC-21, CC-22, CC-23, CC-24, CC-25, CC-26, CC-27, CC-29, CC-30, CC-31, CC-32,
CC-34, CC-35, CC-36, CC-38.

---

## 3. Cases by Category

### 3.1 Rounding (largest-remainder / Hamilton)

#### CC-03 — 100.00 split 3 ways (classic remainder)
- **Scenario:** Bill not evenly divisible; the single leftover cent assigned deterministically.
- **Worked example:** `10000` cents, eaters A(id1), B(id2), C(id3) equal. `10000/3 = 3333.33…`;
  floors `3333` each (sum 9999); remainder 1; all fractions tied at 0.333 → id ASC → A.
- **Expected:** A `3334`, B `3333`, C `3333` (sum 10000). Payer A: `10000−3334 = +6666`;
  B `−3333`, C `−3333`. B owes A `33.33`, C owes A `33.33`.
- **Invariants:** INV-1, INV-4, INV-6.
- **Test hint:** The extra cent must be exactly one cent on id=1; a set/dict-order impl picks a
  random person.

#### CC-04 — 0.01 split among 3 (fewer cents than people)
- **Scenario:** Total minor units < participant count; most participants get 0.
- **Worked example:** `1` cent, 3 eaters A(1),B(2),C(3). Floors 0 each; remainder 1; tied → A.
- **Expected:** A `1`, B `0`, C `0` (sum 1). Deterministic: A always.
- **Invariants:** INV-1, INV-6.
- **Test hint:** Loop must distribute exactly `remainder` (=1), not one each; no crash, no
  over-allocation.

#### CC-05 — 0.05 split among 3 (multiple leftover cents, all tied)
- **Scenario:** Leftover cents > 1 but < participants; all fractional parts tied.
- **Worked example:** `5` cents, A(1),B(2),C(3). Floors 1 each (sum 3); remainder 2; tied → two
  lowest ids A,B.
- **Expected:** A `2`, B `2`, C `1` (sum 5).
- **Invariants:** INV-1, INV-6.
- **Test hint:** Two cents among three tied → two lowest ids; off-by-one puts a cent on C.

#### CC-06 — Tied-fraction remainder distributed to `remainder` lowest ids (RELABELED)
- **Scenario:** Equal split where remainder is most-but-not-all participants; verifies exactly
  `remainder` lowest ids get +1 under TIED fractions. (Originally mistitled "unequal fractional
  parts"; the real unequal-fraction case is CC-44.)
- **Worked example:** `1000` cents, 7 eaters ids 1..7 equal. `1000/7 = 142.857`; floors 142
  (sum 994); remainder 6; all fractions tied at 0.857 → ids 1–6 get +1.
- **Expected:** ids 1–6 = `143`, id 7 = `142` (sum 1000).
- **Invariants:** INV-1, INV-6.
- **Test hint:** Only the highest id is shorted; proves the loop distributes exactly `remainder`
  units in id order.

#### CC-35 — Large group, large remainder (exhaustive distribution)
- **Scenario:** Many participants where remainder spans several lowest ids.
- **Worked example:** `10000` cents, 7 eaters ids 1..7. `10000/7 = 1428.57`; floors 1428 (sum
  9996); remainder 4; fractions tied → ids 1–4 get +1.
- **Expected:** ids 1–4 = `1429`, ids 5–7 = `1428` (sum `4·1429 + 3·1428 = 10000`).
- **Invariants:** INV-1, INV-6.
- **Test hint:** Exactly `remainder`=4 lowest ids get the cent — classic off-by-one guard.

#### CC-41 — Remainder == n−1 (off-by-one upper bound)
- **Scenario:** All but one participant get the extra cent — the boundary where a loop running
  one iteration too many wraps onto the shorted participant.
- **Worked example:** `7` cents over 4 eaters ids 1,2,3,4. Floors 1 (sum 4); remainder 3 (=n−1);
  lowest 3 ids get +1.
- **Expected:** A `2`, B `2`, C `2`, D `1` (sum 7).
- **Invariants:** INV-1, INV-6.
- **Test hint:** A loop distributing `remainder+1` or wrapping mod n would give D a 2nd cent or
  push the total to 8.

#### CC-42 — Very large group (N=51), remainder distribution at scale
- **Scenario:** Beyond the small worked sizes; verifies the loop scales and never over/under-
  allocates.
- **Worked example:** `10000` cents over 51 eaters ids 1..51. `10000//51 = 196` (sum 9996);
  remainder 4 → ids 1–4 get +1.
- **Expected:** ids 1–4 = `197`, ids 5–51 = `196` (sum `4·197 + 47·196 = 10000`). Byte-identical
  under input shuffle.
- **Invariants:** INV-1, INV-6.
- **Test hint:** Good Hypothesis anchor — generalize to random `(total, n)` asserting sum and
  that exactly `remainder` lowest ids are bumped.

#### CC-44 — Unequal fractional remainders: remainder DESC dominates id ASC (NEW)
- **Scenario:** Direct `apply_rounding` test on UNEQUAL ideal shares so the PRIMARY key
  (fractional remainder DESC) fires instead of the id-ASC secondary. The behavior CC-06
  *promised* but never exercised.
- **Worked example:** `apply_rounding({1: 2.20, 2: 2.30, 3: 2.50}, total_minor=7)`. Floors
  2,2,2 (sum 6); remainder 1; fractions `0.20 / 0.30 / 0.50` (UNEQUAL) → largest is id3.
- **Expected:** `{1: 2, 2: 2, 3: 3}` (sum 7). If id-ASC had wrongly dominated, id1 would get it
  → WRONG. Companion (top-tie): `apply_rounding({1: 2.50, 2: 2.50, 3: 2.00}, 7)` → fractions
  `0.50/0.50/0.00` tied at top → id ASC → `{1: 3, 2: 2, 3: 2}`.
- **Invariants:** INV-1, INV-6.
- **Test hint:** Proves remainder DESC is PRIMARY, id ASC is ONLY the tie-break. The most
  important rounding fixture for the tie-break logic.

#### CC-43 — Both food and alcohol components carry a remainder, same id (NEW)
- **Scenario:** Both components leave a remainder and the id-ASC tie-break sends both cents to
  the same lowest id; per-person total still sums exactly. (Pins CC-33's chosen behavior, which
  CC-33's own exact-alcohol input could not.)
- **Worked example:** Bill `1002`; food `668`, alcohol `334`; eaters = drinkers = A(1),B(2),C(3).
  Food `668/3` → A `223`, B `222`, C `222`. Alcohol `334/3` → A `112`, B `111`, C `111`.
- **Expected:** A `335`, B `334`, C `333` (sum 1002; food 668 + alc 334 = 1002). Note A receives
  335 — MORE than a single-split ceiling of 334; this is correct under component-wise rounding.
- **Invariants:** INV-1, INV-2, INV-6.
- **Test hint:** Asserts independent component rounding; the only bug is DOUBLE-rounding (round
  a component then re-round the per-person sum).

#### CC-48 — Everyone-drank where BOTH components carry a remainder (≠ single split) (NEW)
- **Scenario:** Corrects CC-12's false "equals a single split" claim. All eat and drink; both
  components leave a remainder stacking on the lowest id.
- **Worked example:** Bill `10001`; alcohol `3334`, food `6667`; eaters = drinkers = A(1),B(2),
  C(3). Food `6667/3` → A `2223`, B `2222`, C `2222`. Alcohol `3334/3` → A `1112`, B `1111`,
  C `1111`.
- **Expected:** A `3335`, B `3333`, C `3333` (sum 10001; food 6667 + alc 3334 = 10001). A single
  split `10001/3` would give `3334/3334/3333` — **DIFFERENT**. The engine MUST produce
  `3335/3333/3333`.
- **Invariants:** INV-1, INV-2, INV-6.
- **Test hint:** Documents that component-wise rounding is the spec and single-split equivalence
  is NOT an invariant. Assert the exact triple.

#### CC-27 — Determinism under input shuffle (identical penny assignment)
- **Scenario:** Same expense, participants in different orders → byte-identical shares incl. the
  same person getting the leftover cent.
- **Worked example:** `1000` cents, 3 eaters ids 7, 2, 5. Runs A=[7,2,5], B=[2,5,7], C=[5,7,2].
  `1000/3` → floors 333; remainder 1; tied → lowest id = 2.
- **Expected:** ALL runs: id2 `334`, id5 `333`, id7 `333` (sum 1000). The +1 is on id=2 in every
  run regardless of input order.
- **Invariants:** INV-1, INV-6.
- **Test hint:** Hypothesis: `permutations(participants)` → identical output dict. Tie-break must
  be stable id ASC, not first-in-list / dict / queryset order.

#### CC-47 — `apply_rounding` determinism primitive test (shuffled keys & types) (NEW)
- **Scenario:** Focused property test on the `apply_rounding` primitive itself (CC-27 tests at
  the split level): same `ideal_shares` with keys in different insertion orders / iterable types
  → identical output incl. remainder assignment.
- **Worked example:** `apply_rounding(1000, ids)` for ids inserted [3,1,2], [2,3,1], [1,2,3] (all
  tied) → ALL `{1:334, 2:333, 3:333}`. With unequal fractions `{5:2.5, 9:2.5, 1:2.0}` total 7
  (rem 1, top tie 0.5 between ids 5 and 9 → id ASC picks 5) over all 6 permutations → ALL
  `{1:2, 5:3, 9:2}` (sum 7).
- **Expected:** Output independent of key insertion order and iterable type; idempotent on
  re-run.
- **Invariants:** INV-1, INV-6.
- **Test hint:** Feed `dict`, `OrderedDict`, list-of-tuples; assert equal.

#### CC-29 — Non-2-decimal currency (3-decimal minor units, forward-compat)
- **Scenario:** Engine works in opaque integer minor units; a 3-decimal currency must not break
  on a hardcoded "cents=2dp" assumption.
- **Worked example:** `total_minor = 1000` (i.e. 1.000 unit, minor = 1/1000), 3 participants
  ids 1,2,3. `1000/3` → floors 333 (sum 999); remainder 1; tied → id1.
- **Expected:** `334/333/333` minor units (sum 1000). No `/100` internally.
- **Invariants:** INV-1, INV-6.
- **Test hint:** Largest-remainder operates purely on integer minor units of unspecified scale.

#### CC-54 — Zero-decimal currency (minor == major unit, JPY/ISK-like) (NEW)
- **Scenario:** The 0-decimal direction (CC-29 only covered 3-decimal) — the one most likely to
  expose a hardcoded ÷100.
- **Worked example:** `total_minor = 100` (100 yen), 3 eaters ids 1,2,3. `100//3 = 33` (sum 99);
  remainder 1 → id1.
- **Expected:** `34/33/33` (sum 100). Serialized as `'34'`, `'33'`, `'33'` (0 decimals).
- **Invariants:** INV-1, INV-6.
- **Test hint:** A stray ÷100 turns 100 minor units into 1.00 and mis-splits.

#### CC-45 — Zero-total expense over a NON-empty participant set (NEW)
- **Scenario:** A legitimately zero-amount line (comped item) split over a non-empty set.
  Distinct from CC-34 (positive total, empty set → reject) and CC-40 (zero food over EMPTY
  eater set).
- **Worked example:** `apply_rounding(0, ids=[1,2,3,4])`: base 0, remainder 0, nothing to
  distribute.
- **Expected:** `{1:0, 2:0, 3:0, 4:0}` (sum 0). No phantom cent; no divide-by-zero (denominator
  non-zero).
- **Invariants:** INV-1.
- **Test hint:** A bug computing remainder via Decimal floor mismatch could yield a spurious +1;
  assert no id is bumped.

#### CC-55 — Zero-amount EXPENSE end-to-end (total == 0, accepted no-op) (NEW)
- **Scenario:** A 0.00 expense (free walking tour, comped dish) with participants selected and a
  0 payment. Decision: **accept** (valid audit-logged no-op), do NOT reject.
- **Worked example:** Bill `0`, Food, no alcohol, eaters A(1),B(2),C(3), payment A pays 0.
- **Expected:** Shares 0 each (sum 0). Balances all 0 (INV-4). No "who owes whom" edges.
- **Invariants:** INV-1, INV-4.
- **Test hint:** The "positive total requires ≥1 participant" guard must be conditioned on
  `total > 0`, NOT `total ≥ 0`, so a 0 expense with participants is not wrongly rejected.

### 3.2 Alcohol sub-split (food on eaters, alcohol on drinkers)

#### CC-07 — Alcohol by-volume: drinkers ≠ eaters
- **Scenario:** Food over eaters, alcohol (price/L × qty) over a different smaller drinker set.
- **Worked example:** Bill `12000`. Alcohol by-volume `15.00/L × 2L = 3000`. Food `9000`.
  Eaters A,B,C,D (4); drinkers A,B (2). Food `9000/4 = 2250` each; alcohol `3000/2 = 1500` each.
  Payer A pays 12000.
- **Expected:** A `3750`, B `3750`, C `2250`, D `2250` (sum 12000; food 9000 + alc 3000 = 12000).
  A: `+8250`; B `−3750`, C `−2250`, D `−2250`. (Divides evenly; no rounding stressed.)
- **Invariants:** INV-1, INV-2, INV-4.
- **Test hint:** Food and alcohol over DIFFERENT sets, rounded independently then summed per
  person; non-drinking eaters owe only food.

#### CC-08 — Alcohol by-item: price × count
- **Scenario:** Alcohol as discrete items (bottles/shots), price × count, over drinkers.
- **Worked example:** Bill `9000`. Alcohol by-item `2 × 20.00 = 4000`. Food `5000`. Eaters
  A,B,C,D,E (5); drinkers A,B,C (3). Food `5000/5 = 1000` each (exact). Alcohol `4000/3` → floors
  1333 (sum 3999); remainder 1; tied → drinker id1 (A). Payer B pays 9000.
- **Expected:** Alcohol A `1334`, B `1333`, C `1333` (sum 4000). Per-person A `2334`, B `2333`,
  C `2333`, D `1000`, E `1000` (sum 9000; food 5000 + alc 4000 = 9000). B: `+6667`; A `−2334`,
  C `−2333`, D `−1000`, E `−1000`.
- **Invariants:** INV-1, INV-2, INV-4.
- **Test hint:** Penny lands on the lowest-id DRINKER (A), not an eater. **The alcohol tie-break
  must sort drinkers by their real `person_id` in the GLOBAL id space, not a local 0..k index.**

#### CC-13 — Drinker who did NOT eat (drank only)
- **Scenario:** A person joins only for drinks; owes alcohol, zero food.
- **Worked example:** Bill `8000`. Alcohol `2000`, food `6000`. Eaters A,B,C (ate=true);
  drinkers A,D (D ate=false). Food `6000/3 = 2000` each; alcohol `2000/2 = 1000` each. Payer B
  pays 8000.
- **Expected:** A `3000`, B `2000`, C `2000`, D `1000` (sum 8000; food 6000 + alc 2000 = 8000).
  B: `+6000`; A `−3000`, C `−2000`, D `−1000`.
- **Invariants:** INV-1, INV-2, INV-4.
- **Test hint:** D (ate=false) excluded from the 3-eater food denominator, included in the
  2-drinker alcohol denominator. Conflating ate/drank into one set mis-splits both.

#### CC-49b — Present participant who neither ate nor drank gets 0 (NEW)
- **Scenario:** A participation row with `ate=false, drank=false` (present at table, consumed
  nothing) must receive 0 and count toward NEITHER denominator.
- **Worked example:** Bill `8000`; alcohol `2000`, food `6000`. Rows: A(eat,drink), B(eat),
  C(eat), D(drink), E(neither). Eaters {A,B,C} → `6000/3 = 2000`; drinkers {A,D} →
  `2000/2 = 1000`.
- **Expected:** A `3000`, B `2000`, C `2000`, D `1000`, E `0` (sum 8000; food 6000 + alc 2000 =
  8000).
- **Invariants:** INV-1, INV-2.
- **Test hint:** E must not be silently added to either denominator (would mis-divide both
  components).

#### CC-10 — Alcohol == bill total (food component 0)
- **Scenario:** Entire bill is alcohol; food base 0; non-drinking eaters owe nothing.
- **Worked example:** Bill `6000`. Alcohol `6000`, food `0`. Eaters A,B,C,D (4); drinkers A,B
  (2). Food `0/4 = 0` each; alcohol `6000/2 = 3000` each. Payer A pays 6000.
- **Expected:** A `3000`, B `3000`, C `0`, D `0` (sum 6000; food 0 + alc 6000 = 6000). A: `+3000`;
  B `−3000`.
- **Invariants:** INV-1, INV-2, INV-4.
- **Test hint:** Largest-remainder over a 0 total returns all zeros, no error.

#### CC-46b — Alcohol == bill total WITH a remainder among drinkers (NEW)
- **Scenario:** Food 0 but alcohol does not divide evenly among drinkers — the penny path on an
  alcohol-only bill (CC-10 used an even split).
- **Worked example:** Bill `6001`. Alcohol `6001`, food `0`. Eaters A,B,C,D (4) → 0 each.
  Drinkers A(1),B(2),C(3): `6001/3` → floors 2000 (sum 6000); remainder 1; tied → A. Payer A
  pays 6001.
- **Expected:** A `2001`, B `2000`, C `2000`, D `0` (sum 6001; food 0 + alc 6001 = 6001). A:
  `+4000`; B `−2000`, C `−2000`.
- **Invariants:** INV-1, INV-2, INV-4.
- **Test hint:** Largest-remainder runs on the alcohol component even when the food set is empty.

#### CC-40 — Empty eater set with alcohol-only (food 0 over nobody)
- **Scenario:** Nobody ate (food set empty) but there ARE drinkers — food = 0 over empty set,
  alcohol over drinkers.
- **Worked example:** Bill `2400`, all alcohol by-item `2400`, food `0`. Eaters: none. Drinkers
  A,B,C (3) → `2400/3 = 800` each. Payer A pays 2400.
- **Expected:** A `800`, B `800`, C `800` (sum 2400; food 0 + alc 2400 = 2400). A: `+1600`;
  B `−800`, C `−800`.
- **Invariants:** INV-1, INV-2, INV-4.
- **Test hint:** `apply_rounding(0, ids=[])` must return `{}` (zero over empty = OK). The
  participant guard applies PER component: the expense as a whole has participants (the
  drinkers).

#### CC-12 — Everyone drank == plain split (only because alcohol divides evenly)
- **Scenario:** All eaters also drink. Here it *happens* to equal a plain split because alcohol
  divides evenly; this is NOT a general invariant (see CC-48).
- **Worked example:** Bill `10000`. Alcohol `3000`, food `7000`. Eaters = drinkers = A,B,C (3).
  Food `7000/3` → A `2334`, B `2333`, C `2333`. Alcohol `3000/3 = 1000` each (exact).
- **Expected:** A `3334`, B `3333`, C `3333` (sum 10000; food 7000 + alc 3000 = 10000). Equals a
  plain `10000/3` split ONLY because alcohol carries no remainder.
- **Invariants:** INV-1, INV-2.
- **Test hint:** Correct invariant is the WEAK one (each component sums exactly), NOT "equals a
  single split." Pair with CC-48, which proves they diverge when both components have a
  remainder.

#### CC-14 — By-volume half-litre pricing (0.5L units)
- **Scenario:** House wine priced per 0.5L carafe; quantity in half-litres.
- **Worked example:** Bill `7300`. Alcohol by-volume `6.00 per 0.5L × 3 = 1800` (computed
  `600 × 3` in integer cents). Food `5500`. Eaters A,B,C,D,E (5); drinkers A,B,C (3). Food
  `5500/5 = 1100`; alcohol `1800/3 = 600`. Payer A pays 7300.
- **Expected:** A,B,C `1700`; D,E `1100` (sum 7300; food 5500 + alc 1800 = 7300). A: `+5600`.
- **Invariants:** INV-1, INV-2, INV-4.
- **Test hint:** `price × qty` is integer-cents multiplication, never float (`600·3 = 1800`).
  (Whole-cent inputs here — the fractional-cent path is CC-45b/CC-47b below.)

#### CC-45b — By-volume yielding a FRACTIONAL cent (component quantization) (NEW)
- **Scenario:** Non-round per-litre price × fractional-litre qty → raw amount not a whole number
  of minor units; must quantize to integer cents with ONE documented mode BEFORE the split.
- **Worked example:** Bill `10000`. Alcohol by-volume `13.33/L (1333 cents/L) × 1.5L = 1999.5`
  cents → quantize ROUND_HALF_UP → `2000`. Food `8000`. Eaters A,B,C,D (4) → `2000` each;
  drinkers A,B (2) → `1000` each.
- **Expected:** A `3000`, B `3000`, C `2000`, D `2000` (sum 10000; food 8000 + alc 2000 = 10000).
- **Invariants:** INV-1, INV-2, INV-6.
- **Test hint:** The quantization mode must be pinned (PITFALLS Pitfall 4: ROUND_HALF_UP) and
  applied identically for by-volume and an equivalent by-item entry. Truncating `1999.5 → 1999`
  would shift food to 8001 — INV-2 still holds but the result diverges and is non-reproducible.

#### CC-47b — By-volume float trap (integer/Decimal math, never `float`) (NEW)
- **Scenario:** `price × qty` computed in float risks `0.29 × 7 = 2.0299999999999998` →
  truncates to 202 cents instead of 203. Must be integer-cents or Decimal.
- **Worked example:** Alcohol by-volume `0.29/unit (29 cents) × 7 = 203` cents via integer math.
  Bill `5000`; alcohol 203, food 4797 over 3 eaters.
- **Expected:** alcohol component exactly `203`; INV-2: `4797 + 203 = 5000`.
- **Invariants:** INV-1, INV-2, INV-6.
- **Test hint:** Assert the component equals the integer product, not a float-derived value. Grep
  test for `float(` in the alcohol path.

#### CC-15 — Multiple alcohol lines (by-volume + by-item) summed
- **Scenario:** Several alcohol entries on one bill aggregate to the alcohol component.
- **Worked example:** Bill `10000`. Line1 by-volume `12.00/L × 1L = 1200`; line2 by-item
  `3.00 × 4 = 1200`. Alcohol `2400`, food `7600`. Eaters A,B,C,D (4) → `1900`; drinkers A,B (2)
  → `1200`. Payer C pays 10000.
- **Expected:** A `3100`, B `3100`, C `1900`, D `1900` (sum 10000; food 7600 + alc 2400 = 10000).
  C: `+8100`.
- **Invariants:** INV-1, INV-2, INV-4.
- **Test hint:** Lines aggregate to ONE component BEFORE splitting; rounding applied once to the
  combined component, never per line.

#### CC-47c — Combined alcohol lines leave a remainder (round ONCE on the sum) (NEW)
- **Scenario:** Per-line rounding would drift; summing-then-rounding-once is exact. (CC-15's
  combined component divided evenly and could not distinguish the two strategies.)
- **Worked example:** Alcohol line1 `200` + line2 `200` = `400`; drinkers A(1),B(2),C(3).
  Combined-then-round: `400/3` → floors 133 (sum 399); remainder 1 → A `134`, B `133`, C `133`.
  Per-line-then-sum (WRONG): `200/3` = 67,67,66 twice → A 134, B 134, C 132 — DIFFERENT (B
  over-charged, C short).
- **Expected:** A `134`, B `133`, C `133` (sum 400). Engine MUST aggregate lines BEFORE the
  single largest-remainder pass.
- **Invariants:** INV-1, INV-2, INV-6.
- **Test hint:** Assert combined-rounding output, and that it differs from per-line rounding.

#### CC-46c — by-volume and by-item produce IDENTICAL output for same resolved amount (NEW)
- **Scenario:** Same alcohol component entered two ways must yield byte-identical shares/penny
  assignment (entry mode is a UI detail and must not leak into the split).
- **Worked example:** Bill `9000`. Method A by-volume `10.00/L × 2L = 2000`; Method B by-item
  `2 bottles × 10.00 = 2000`. Both → alcohol 2000, food 7000. Eaters A,B,C (3) → `7000/3` →
  A `2334`, B `2333`, C `2333`. Drinkers A,B (2) → `1000` each.
- **Expected:** Both methods: A `3334`, B `3333`, C `2333` (sum 9000; food 7000 + alc 2000 =
  9000). `Method-A output == Method-B output` exactly.
- **Invariants:** INV-2, INV-6.
- **Test hint:** PITFALLS Pitfall 7 demands the two entry methods reconcile to the same
  component; assert equality directly.

#### CC-09 — Alcohol > 0 but NO drinkers selected (degenerate → reject)
- **Scenario:** Alcohol amount entered but nobody selected as drinker — invalid.
- **Worked example:** Bill `5000`. Alcohol by-item `1000`. Eaters A,B,C,D. Drinkers `{}`.
- **Expected:** **REJECT** at validation: `'alcohol_amount > 0 requires at least one drinker'`.
  No divide-by-zero; alcohol must NOT silently fall onto eaters. Not persisted.
- **Invariants:** INV-2.
- **Test hint:** Guard keys off the RESOLVED integer alcohol component (see CC-49), not raw line
  inputs.

#### CC-11 — Alcohol > bill total (invalid — negative food → reject)
- **Scenario:** Entered alcohol exceeds the bill → food would be negative.
- **Worked example:** Bill `4000`. Alcohol by-item `5000`. Food = `−1000`.
- **Expected:** **REJECT:** `'alcohol component (5000) cannot exceed bill total (4000)'`. `food
  ≥ 0` must hold. Boundary: `alcohol == total` is allowed (CC-10); `alcohol == total + 1` is the
  first rejected value.
- **Invariants:** INV-2.
- **Test hint:** Check on the resolved/quantized alcohol component vs total.

#### CC-49 — Guard evaluated on RESOLVED component, not raw line (qty=0 / price=0) (NEW)
- **Scenario:** An alcohol line present but resolving to 0 (qty=0 / price=0 / count=0) is benign;
  the `alcohol>0 requires drinkers` guard must key off the resolved component.
- **Worked example:** Bill `4000`. Alcohol line by-item unit_price `10.00`, count `0` → resolved
  alcohol = `0`. Drinkers `{}` (empty). Eaters A,B,C,D (4). Because alcohol == 0, NO rejection;
  food = 4000, `4000/4 = 1000` each.
- **Expected:** 1000 each (sum 4000; food 4000 + alc 0 = 4000). No false-positive rejection.
- **Invariants:** INV-1, INV-2.
- **Test hint:** Contrast CC-09 (alcohol 1000 > 0, empty drinkers → reject). Pins exactly where
  the guard fires.

### 3.3 Participation & roll-up (payer overlay)

#### CC-01 — Canonical: 250 eaten by 5 of 6, paid by lone eater
- **Scenario:** Shared table; one person opts out; the lone eater pays the whole bill; couples
  settle as one payer each.
- **Worked example:** Persons: Женя+Галя (settled_by=Женя), Толя+Вика (settled_by=Толя),
  Тимофей+Юля (settled_by=Тимофей). Bill `25000`, Food, no alcohol. Eaters: Женя, Галя, Толя,
  Вика, Тимофей. Юля ate=false. Payment: Тимофей 25000. `25000/5 = 5000` each (exact).
- **Expected:** Shares 5000 each for the 5 eaters; Юля `0` (sum 25000). Roll-up: Женя `10000`,
  Толя `10000`, Тимофей `5000` (Юля's 0 share adds nothing to Тимофей's node). Balances: Тимофей
  `25000 − 5000 = +20000`; Женя `−10000`; Толя `−10000` (sum 0). Женя owes Тимофей `100.00`,
  Толя owes Тимофей `100.00`.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Payer's own share nets out (owed 200, not 250). Opted-out person gets exactly 0
  even though her payer is active.

#### CC-18 — Payer is not a participant (paid but didn't eat)
- **Scenario:** Someone pays but did not take part — pure creditor.
- **Worked example:** Dinner `9000`. Payer Женя (ate=false). Eaters Толя, Вика, Тимофей (3, self-
  settled). `9000/3 = 3000` each. Женя share 0.
- **Expected:** Толя 3000, Вика 3000, Тимофей 3000, Женя 0 (sum 9000). Женя `+9000`; each eater
  `−3000`. Each eater owes Женя `30.00`.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Payment credited independently of participation; full 90 credited despite zero
  participation.

#### CC-19 — Dependent participates, payer (settled_by) does NOT
- **Scenario:** Wife eats; her settling husband skips. Her share still rolls to him.
- **Worked example:** Галя (settled_by=Женя). Meal `6000`. Eaters Галя, Толя, Вика (3); Женя
  ate=false; Вика settled_by=Толя. `6000/3 = 2000` each. Payer Толя pays 6000.
- **Expected:** Per-individual Галя 2000, Толя 2000, Вика 2000 (sum 6000). Roll-up: Женя node
  `2000` (absent but carries Галя's share); Толя node `2000+2000 = 4000`. Толя `6000−4000 =
  +2000`; Женя `−2000`. Женя owes Толя `20.00`.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Женя is NOT in the participant set yet must carry Галя's share. A naive "only
  charge participants" rule drops it.

#### CC-20 — Payer participates, dependent does NOT
- **Scenario:** Husband eats, wife opts out; only his share on his node.
- **Worked example:** Женя (payer), Галя (settled_by=Женя). Meal `5000`. Eaters Женя, Толя (2);
  Галя ate=false. `5000/2 = 2500` each. Payer Толя pays 5000.
- **Expected:** Женя 2500, Толя 2500, Галя 0 (sum 5000). Женя node `2500` (Галя 0 adds nothing).
  Толя `+2500`; Женя `−2500`. Женя owes Толя `25.00`.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Галя's absence must not zero Женя's own share, and her 0 must not inflate the
  node.

#### CC-21 — Everyone-for-themselves (overlay = identity)
- **Scenario:** No couples; every person self-settles; roll-up is identity.
- **Worked example:** 4 solos A,B,C,D self-settled. Meal `10000` equal. `10000/4 = 2500` each.
  Payer A pays 10000.
- **Expected:** 2500 each (sum 10000). A `+7500`; B,C,D each `−2500`. Each of B,C,D owes A
  `25.00`.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Identity roll-up is the base case; must not special-case "find the couple."

#### CC-22 — Family of 4 → 1 payer (large dependent group)
- **Scenario:** Four persons settle under one payer; generalizes past couples.
- **Worked example:** Family P (payer), C1,C2,C3 (settled_by=P); solo X. Meal `10000`. Eaters
  P,C1,C2,C3,X (5) → `2000` each. Payer X pays 10000.
- **Expected:** P node `2000·4 = 8000`; X `2000`. X `10000−2000 = +8000`; P `−8000`. P owes X
  `80.00`.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Overlay scales past 2; the payer node aggregates all dependents' shares.

#### CC-24 — Couple double-weight + remainder (penny rolls into node)
- **Scenario:** Both couple members eat; their two individual shares (one carrying a cent) sum
  onto the payer.
- **Worked example:** Женя(id1, payer)+Галя(id2, settled_by=Женя), both eat; solo Толя(id3).
  Meal `10000`, 3 eaters. `10000/3` → Женя 3334, Галя 3333, Толя 3333. Payer Толя pays 10000.
- **Expected:** Roll-up Женя node `3334+3333 = 6667`; Толя `3333`. Толя `10000−3333 = +6667`;
  Женя `−6667`. Женя owes Толя `66.67`.
- **Invariants:** INV-1, INV-4, INV-5, INV-6.
- **Test hint:** Penny assigned at INDIVIDUAL level (id1) BEFORE roll-up; couple node ends at
  6667 (not 6666/6668).

#### CC-56 — Two dependents of one payer both eat; BOTH cents stack on the node (NEW)
- **Scenario:** A node has two dependents who both eat and both receive a remainder cent at the
  individual level; both cents aggregate onto the single payer node.
- **Worked example:** Bill `10007`, 5 eaters: D1(id1,→P), D2(id2,→P), S3(id3), S4(id4), S5(id5),
  equal. `10007/5 = 2001.4` → floors 2001 (sum 10005); remainder 2; fractions tied at 0.4 → ids
  1,2 get +1. Per-individual D1 `2002`, D2 `2002`, S3/S4/S5 `2001`. Payer S3 pays 10007.
- **Expected:** P node `2002+2002 = 4004`; S3/S4/S5 each `2001`. S3 `10007−2001 = +8006`; P
  `−4004`; S4 `−2001`; S5 `−2001` (sum 0).
- **Invariants:** INV-1, INV-4, INV-6.
- **Test hint:** Catches penny assignment mistakenly done on the merged payer NODE (which would
  give P only +1 of 2). Correct order: Hamilton over 5 INDIVIDUALS, THEN roll up.

#### CC-57 — settled_by target is neither participant nor payer (absent third-party node) (NEW)
- **Scenario:** A dependent C eats and settles under P; P neither eats nor pays and is otherwise
  absent — P materializes as a balance node purely via C's rolled-up share. (Distinct from CC-19,
  where the absent payer's spouse pays.)
- **Worked example:** Meal `9000`. Eaters C(settled_by=P), Толя(self), Вика(self) — 3. P: ate=
  false, pays nothing. Payer Толя pays 9000. `9000/3 = 3000` each.
- **Expected:** P node `3000`, Толя `3000`, Вика `3000`. Толя `9000−3000 = +6000`; P `−3000`;
  Вика `−3000` (sum 0). P owes Толя `30.00`, Вика owes Толя `30.00`. P appears as a debtor
  despite not participating or paying.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** The engine must include settled_by targets in the balance set the moment a
  dependent's share rolls onto them.

#### CC-58 — Payer is participant AND sole payer with a co-eating dependent (NEW)
- **Scenario:** Женя both eats and pays; dependent Галя also eats; solo Толя eats. Женя's own
  share + Галя's share sit on his node and net against his payment without a self-edge.
- **Worked example:** Meal `9000`, eaters Женя(id1,payer), Галя(id2,→Женя), Толя(id3,self).
  `9000/3 = 3000` each. Женя node `3000+3000 = 6000`. Женя pays 9000.
- **Expected:** Женя `9000−6000 = +3000`; Толя `−3000` (sum 0). Толя owes Женя `30.00`. No self-
  edge.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Payer's own share AND dependent's share subtracted from his payment within ONE
  node; a double-count bug gives +6000 or 0 instead of +3000.

#### CC-59 — Cross-couple partial participation (one spouse from each couple opts out) (NEW)
- **Scenario:** Two couples; only Женя (couple 1) and Вика (couple 2) eat; spouses opt out. A
  third party pays. Each couple node carries only its one participating member's share.
- **Worked example:** Couples Женя(id1)+Галя(id2,→Женя), Толя(id3,self/payer of couple 2)+
  Вика(id4,→Толя). Meal `8000`, eaters Женя and Вика only. `8000/2 = 4000` each. Payer
  Тимофей(id5) pays 8000.
- **Expected:** Женя node `4000` (Галя 0); Толя node `4000` (Вика's share; Толя himself ate=
  false). Тимофей `+8000`; Женя `−4000`; Толя `−4000` (sum 0). Женя owes Тимофей `40.00`; Толя
  owes Тимофей `40.00` (Толя charged via his wife despite opting out).
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** One node whose own person abstains but a dependent eats (Толя), and one whose
  person eats but dependent abstains (Женя), both ending at 4000.

#### CC-60 — Overlay × alcohol-set crossing within a couple (NEW)
- **Scenario:** Within a couple, the dependent eats only, the payer drinks only; their two shares
  come from DIFFERENT components yet both roll onto the same node.
- **Worked example:** Bill `6000`: alcohol `2000`, food `4000`. Couple Женя(id1,payer; ate=false,
  drank=true), Галя(id2,→Женя; ate=true, drank=false). Solo Толя(id3; eats and drinks). Eaters
  {Галя,Толя} → `4000/2 = 2000`; drinkers {Женя,Толя} → `2000/2 = 1000`. Payer Толя pays 6000.
- **Expected:** Per-individual Женя `1000` (alcohol), Галя `2000` (food), Толя `3000` (sum 6000;
  food 4000 + alc 2000 = 6000). Женя node `1000+2000 = 3000`; Толя `3000`. Толя `+3000`; Женя
  `−3000`. Женя owes Толя `30.00`.
- **Invariants:** INV-1, INV-2, INV-4, INV-5.
- **Test hint:** One node accumulates one member's alcohol share + another member's food share;
  roll-up must happen AFTER summing the two components per individual.

#### CC-23 — Mid-trip overlay change must NOT rewrite historical balances
- **Scenario:** Who-settles-for-whom reconfigured after expenses exist; past expenses use the
  overlay SNAPSHOT taken at creation.
- **Worked example:** E1 created when Галя.settled_by=Женя: Галя's `2000` rolled to Женя. Later
  trip config changes Галя.settled_by=self. Recompute E1.
- **Expected:** E1 STILL rolls Галя's 2000 to Женя (per-expense snapshot governs). The config
  change affects only expenses created AFTER it. Historical balances unchanged.
- **Invariants:** INV-6, INV-7.
- **Test hint:** Roll-up must read the per-expense overlay snapshot, never live trip config. The
  service layer passes a `PayerOverlay` snapshot into `roll_up_to_payers`.

### 3.4 Multi-payer

#### CC-16 — Two payers split one supermarket bill
- **Scenario:** Two people each tap a card for parts of one purchase.
- **Worked example:** `10000`. Payments Женя(id1) 6000, Толя(id2) 4000 (sum 10000). Split equally
  over Женя, Толя, Тимофей(id3). `10000/3` → Женя 3334, Толя 3333, Тимофей 3333.
- **Expected:** Женя `6000−3334 = +2666`; Толя `4000−3333 = +667`; Тимофей `0−3333 = −3333` (sum
  0). Тимофей owes Женя `26.66` and Толя `6.67` (sum 33.33). Decomposition unique (single
  debtor).
- **Invariants:** INV-1, INV-3, INV-4, INV-5.
- **Test hint:** Each payer's contribution netted against their own share independently.

#### CC-30 — Single eater == single payer (self-expense)
- **Scenario:** One person both pays and is the only participant — net zero.
- **Worked example:** Женя buys `2500` souvenir; sole participant and sole payer Женя.
- **Expected:** Share 2500; balance `2500−2500 = 0`. All other payers 0 (sum 0). No debt edges.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Payer == sole participant nets to exactly 0; empty edge list is correct (no self-
  edge). Rounding path must handle n=1, remainder 0.

#### CC-31 — Multi-payer + couple roll-up + alcohol combined (composite)
- **Scenario:** Two payers, a couple, an alcohol sub-split, non-divisible food — all at once.
- **Worked example:** Bill `20000`. Alcohol by-item `3000`; food `17000`. Persons Женя(payer)+
  Галя(→Женя), Толя(self), Тимофей(self). Eaters Женя,Галя,Толя,Тимофей (4); drinkers
  Женя,Толя,Тимофей (3; Галя didn't drink). Payments Женя 12000 + Толя 8000 (sum 20000). Food
  `17000/4 = 4250` each (exact); alcohol `3000/3 = 1000` each (exact).
- **Expected:** Per-individual Женя `5250`, Галя `4250`, Толя `5250`, Тимофей `5250` (sum 20000;
  food 17000 + alc 3000 = 20000). Roll-up Женя node `5250+4250 = 9500`; Толя `5250`; Тимофей
  `5250`. Балances Женя `12000−9500 = +2500`; Толя `8000−5250 = +2750`; Тимофей `0−5250 = −5250`
  (sum 0). Тимофей (sole debtor) owes Женя `25.00` and Толя `27.50` (sum 52.50).
- **Invariants:** INV-1, INV-2, INV-3, INV-4, INV-5.
- **Test hint:** Every mechanic at once; many sign/double-count opportunities. The single-debtor
  decomposition is forced/unique.

#### CC-61 — Multi-payer: one payer participates, one is a non-participant (NEW)
- **Scenario:** Composite of CC-16 + CC-18 — of two payers, one ate and one did not, in the SAME
  expense.
- **Worked example:** Dinner `12000`. Eaters A,B,C (self-settled) → `4000` each; X ate=false.
  Payments X 8000, A 4000 (sum 12000).
- **Expected:** Shares A 4000, B 4000, C 4000, X 0 (sum 12000). X `8000−0 = +8000`; A `4000−4000
  = 0` (NO edge); B `−4000`; C `−4000` (sum 0). B owes X `40.00`, C owes X `40.00`. A in no edge.
- **Invariants:** INV-1, INV-3, INV-4, INV-5.
- **Test hint:** A participating payer who paid exactly his share nets to 0; the non-participating
  payer is a pure creditor.

#### CC-62 — Payer paid LESS than own share — still a net debtor (NEW)
- **Scenario:** A participant pays part of the bill below his own share; despite paying he OWES.
- **Worked example:** Bill `9000`. Eaters A,B,C (self) → `3000` each. Payments A 1000, B 8000
  (sum 9000).
- **Expected:** A `1000−3000 = −2000` (still owes); B `8000−3000 = +5000`; C `0−3000 = −3000`
  (sum 0). A owes B `20.00`, C owes B `30.00` (sum 50 = B's credit).
- **Invariants:** INV-1, INV-3, INV-4, INV-5.
- **Test hint:** A sign/offset bug could show A as a creditor or square.

#### CC-63 — Duplicate payer lines for the same payer aggregate before netting (NEW)
- **Scenario:** The same person appears in two Payment rows (two card taps); contributions must
  SUM into one payer balance.
- **Worked example:** Bill `10000`. Payments [A 3000, A 2000, B 5000] (sum 10000). Eaters A,B
  (self) → `5000` each.
- **Expected:** A's total payment `3000+2000 = 5000`. A `5000−5000 = 0`; B `5000−5000 = 0` (sum
  0). No edges.
- **Invariants:** INV-3, INV-4.
- **Test hint:** Balances keyed per PAYER, not per Payment row; a per-row bug mis-nets.

#### CC-64 — Single payer prepays an indivisible bill; own share carries a cent (NEW)
- **Scenario:** One participant prepays the entire non-divisible bill; his own share gets a
  remainder cent; owed = total − rounded share.
- **Worked example:** Bill `10001`. Eaters A(id1),B(id2),C(id3) self-settled. `10001/3` → floors
  3333 (sum 9999); remainder 2; fractions tied at 0.667 → ids 1,2. Shares A 3334, B 3334, C 3333.
  Payment A pays 10001.
- **Expected:** A `10001−3334 = +6667`; B `−3334`; C `−3333` (sum 0). B owes A `33.34`, C owes A
  `33.33`. A is owed `66.67`, not 66.68.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Penny assignment interacts with single-payer netting; assert A owed exactly
  6667.

#### CC-17 — Payments do NOT sum to total — UNDERpayment (invalid → reject)
- **Scenario:** Payments sum to less than the bill.
- **Worked example:** Bill `10000`. Payments A 6000, B 3000 (sum 9000 ≠ 10000).
- **Expected:** **REJECT:** `'sum(payments) 9000 must equal expense total 10000'`. Not persisted;
  the missing 1000 is not auto-assigned to anyone.
- **Invariants:** INV-3.
- **Test hint:** Pair with CC-51 (over-payment).

#### CC-51 — Payments do NOT sum to total — OVERpayment (invalid → reject) (NEW)
- **Scenario:** Payments sum to more than the bill (double-counted tip).
- **Worked example:** Bill `10000`. Payments A 7000, B 5000 (sum 12000).
- **Expected:** **REJECT:** `'sum(payments) 12000 must equal expense total 10000'`. Surplus not
  credited, not auto-refunded, not clamped. Symmetric with CC-17.
- **Invariants:** INV-3.
- **Test hint:** Guard rejects on BOTH directions.

#### CC-52 — Positive total with zero payments (empty payment set → reject) (NEW)
- **Scenario:** Positive total but no Payment rows. `sum(payments) = 0 ≠ total`.
- **Worked example:** Bill `5000`. Participants A,B,C all ate=true. Payments `[]`.
- **Expected:** **REJECT:** `'sum(payments) 0 must equal expense total 5000'`. Not persisted; no
  phantom "unpaid" balance.
- **Invariants:** INV-3.
- **Test hint:** Distinct from CC-34 (zero participants) — here participants are well-defined but
  no payer is set.

#### CC-53 — Negative or zero individual payment amount (INV-3 sum is necessary, not sufficient) (NEW)
- **Scenario:** A payment line with a negative or zero amount that still makes `sum == total`.
- **Worked example:** Bill `10000`. Payments A 12000, B −2000 (sum 10000 — passes the sum check
  naively). Also: A 10000, B 0.
- **Expected:** **REJECT:** `'each payment amount must be > 0'`. The INV-3 sum check is necessary
  but not sufficient; per-line sign/zero validity must also be enforced (a zero line is rejected
  or stripped).
- **Invariants:** INV-3.
- **Test hint:** Catches a phantom-debtor channel where the sum passes but a payment is
  nonsensical.

### 3.5 Netting & settlement (pairwise-from-ledger NET)

#### CC-02 — Canonical netting: two days cancel to zero on one pair
- **Scenario:** Two expenses; one pair's mutual debts cancel exactly while a third payer
  accumulates from both.
- **Worked example:** Payers P1=Женя, P2=Толя, P3=Тимофей (self-settled). E1: Женя pays `30000`,
  eaters Женя/Толя/Тимофей → 10000 each (Женя +20000, Толя −10000, Тимофей −10000). E2: Тимофей
  pays `30000`, same eaters → 10000 each (Тимофей +20000, Женя −10000, Толя −10000). Aggregate:
  Женя `+10000`, Толя `−20000`, Тимофей `+10000` (sum 0).
- **Expected:** Pairwise-from-ledger: Женя↔Тимофей nets to **0** (E1 leg Тимофей→Женя 10000
  cancels E2 leg Женя→Тимофей 10000); Толя owes Женя `100.00` and Толя owes Тимофей `100.00`. NOT
  shown as gross opposing 100s.
- **Invariants:** INV-4, INV-5, INV-7.
- **Test hint:** Mandatory regression fixture. The Женя↔Тимофей pair must display a single 0, not
  two opposing edges.

#### CC-32 — Three-way netting that does NOT fully cancel
- **Scenario:** Circular-ish debts among three payers netting to partial balances.
- **Worked example:** E1: A pays `9000`, eaters A,B,C → 3000 each (A +6000, B −3000, C −3000).
  E2: B pays `3000`, eaters B,C → 1500 each (B +1500, C −1500). E3: C pays `1200`, eaters A,C →
  600 each (C +600, A −600). Aggregate A `+5400`, B `−1500`, C `−3900` (sum 0).
- **Expected:** A `+54.00`, B `−15.00`, C `−39.00`. Pairwise (A is sole creditor → unique): B owes
  A `15.00`; C owes A `39.00`; B↔C net 0.
- **Invariants:** INV-4, INV-5, INV-7.
- **Test hint:** Partial netting; one creditor collects from two debtors. Unique because A is the
  single creditor.

#### CC-50 — Pairwise-from-ledger vs greedy decomposition divergence (chained debt) (NEW — resolves CC-37)
- **Scenario:** Two expenses chain a debt through an intermediary who ends net-zero. The two
  "pairwise net" definitions give DIFFERENT edge sets; this case pins the canonical one.
- **Worked example:** Payers A(id1),B(id2),C(id3) self-settled. E1: A pays `10000`, eaters A,B →
  5000 each (B owes A 5000). E2: B pays `10000`, eaters B,C → 5000 each (C owes B 5000).
  Aggregate balances A `+5000`, B `0`, C `−5000` (sum 0).
- **Expected (canonical v1, pairwise-from-ledger):** B owes A `50.00` AND C owes B `50.00` (two
  edges); A↔C = 0. B has both an incoming 50 and an outgoing 50 (net 0 but NOT edgeless in the
  per-pair view).
- **Out of scope (v2 greedy simplification):** would invent "C owes A `50.00`" — an edge between
  A and C who NEVER transacted, with B edgeless. **This is debt-simplification and is NOT v1.**
- **Invariants:** INV-4, INV-5, INV-7.
- **Test hint:** Canonical "who owes whom" = sum signed direct obligations per unordered pair from
  the active ledger; never collapse to per-payer net then re-decompose.

#### CC-65 — Pure creditor across many expenses (NEW)
- **Scenario:** One person funds every expense, never owes; pure-creditor balance; sign stability.
- **Worked example:** Payer P(id1) ate=false on every expense. E1: P pays `6000`, eaters Q(id2),
  R(id3) → 3000 each. E2: P pays `9000`, eaters Q,R,S(id4) → 3000 each. P paid 15000, owed 0 →
  `+15000`. Q `−6000`, R `−6000`, S `−3000` (sum 0).
- **Expected:** P `+150.00`. Pairwise-from-ledger: Q owes P `60.00`, R owes P `60.00`, S owes P
  `30.00` (sum 150). Every edge points toward P; P has no outgoing edge.
- **Invariants:** INV-4, INV-5, INV-6.
- **Test hint:** Sign of a never-debtor must be stable regardless of expense input order.

#### CC-66 — Pair with mutual debts that PARTIALLY net (directional residual) (NEW)
- **Scenario:** Two payers each owe the other on different days; amounts differ; the pair nets to
  one non-zero signed residual with the larger debtor staying the debtor.
- **Worked example:** A(id1),B(id2). E1: A pays `10000`, eaters A,B → 5000 each (B owes A 5000).
  E2: B pays `6000`, eaters A,B → 3000 each (A owes B 3000). Balances A `+2000`, B `−2000`
  (sum 0).
- **Expected:** Exactly ONE edge: B owes A `20.00` (residual `5000 − 3000`; B was the larger
  debtor). NOT two gross edges.
- **Invariants:** INV-4, INV-5, INV-6.
- **Test hint:** Antisymmetry collapses opposing direct obligations into one residual with the
  correct direction.

### 3.6 Audit & soft-delete

#### CC-25 — Soft-delete: deleted expense contributes 0 but stays in history
- **Scenario:** An expense soft-deleted with actor+reason; balances recompute as if it never
  existed; it remains visible struck-through.
- **Worked example:** E1: Женя pays `10000`, eaters Толя+Тимофей → 5000 each (Женя +10000, Толя
  −5000, Тимофей −5000). E2: Толя pays `6000`, eaters Толя+Тимофей → 3000 each (Толя +3000,
  Тимофей −3000). Soft-delete E1 (actor=Женя, reason='duplicate').
- **Expected:** Active = {E2}. Балances Толя `+30.00`, Тимофей `−30.00`, Женя `0` (sum 0). E1
  shown struck-through with deleter + reason. Re-activating E1 restores prior balances.
- **Invariants:** INV-4, INV-6, INV-7, INV-8.
- **Test hint:** Deleted drops from recompute (contributes 0) yet stays in history. Balance never
  decremented mutably.

#### CC-26 — Soft-delete then re-add equivalent (edit = supersede; no drift)
- **Scenario:** Edit modeled as soft-delete old + create new; balances reflect only the new
  version.
- **Worked example:** E1 total `10000` (Тимофей owes Женя 100). Edit to `12000`: soft-delete E1
  (reason='amount correction') + create E1' total 12000, same participants.
- **Expected:** Active = {E1'}. Женя `+120.00`, Тимофей `−120.00` (sum 0). NOT 220.
- **Invariants:** INV-4, INV-7, INV-8.
- **Test hint:** Recompute-from-active makes the old version contribute 0 automatically; no delta
  double-apply.

#### CC-28 — INV-7: full recompute == incremental over many operations
- **Scenario:** After N create/delete operations, recompute from scratch equals the running
  result.
- **Worked example:** Create E1 (Женя +100/Толя −100), E2 (Толя pays 50, eater Тимофей owes 50 →
  Толя +50, Тимофей −50), delete E1, create E3 (Тимофей pays 30, eater Женя owes 30 → Тимофей
  +30, Женя −30). Active = {E2, E3}.
- **Expected:** Толя `+50.00`, Тимофей `−50.00+30.00 = −20.00`, Женя `−30.00` (sum 0). Full
  recompute == incremental. E1 contributes 0.
- **Invariants:** INV-4, INV-7, INV-8.
- **Test hint:** Catches accumulation/rounding-drift across operations.

#### CC-36 — Audit log immutability: edit produces a new entry, never mutates
- **Scenario:** Edit/delete writes an append-only audit entry with required actor + reason;
  original facts and prior audit entries never mutated.
- **Worked example:** E1 created (audit #1: create, actor=Женя). Женя soft-deletes E1 with
  reason='wrong amount' (audit #2: disable, actor=Женя, reason required). Attempt to edit/delete
  #1.
- **Expected:** Audit log `[#1 create, #2 disable]` append-only; #1 never altered. `disable`
  REQUIRES non-null actor + non-blank reason (rejected if missing). No UPDATE/DELETE path for
  audit rows. E1 keeps status=disabled, original total intact. Recompute treats E1 as 0.
- **Invariants:** INV-8.
- **Test hint:** Nullable actor/reason is the bug; the audit table must be append-only by
  construction.

#### CC-67 — Soft-delete un-cancels a previously netted pair (NEW)
- **Scenario:** The headline soft-delete×netting case: two expenses had netted a pair to 0
  (CC-02 setup); deleting one leg re-opens the pair.
- **Worked example:** Reuse CC-02. Before delete (E1+E2 active): Женя `+100`, Толя `−200`, Тимофей
  `+100`; Женя↔Тимофей = 0. Soft-delete E1 (actor+reason). Active = {E2}.
- **Expected:** Recompute over {E2}: Женя `−100.00`, Толя `−100.00`, Тимофей `+200.00` (sum 0).
  Pairwise NOW: Женя owes Тимофей `100.00` AND Толя owes Тимофей `100.00` — the Женя↔Тимофей pair
  is no longer 0. E1 stays struck-through with deleter+reason.
- **Invariants:** INV-4, INV-7, INV-8.
- **Test hint:** Prior netting is not "remembered"; recompute-from-active is the sole source of
  truth.

#### CC-68 — Un-delete restores exact balances even after an intervening expense (NEW)
- **Scenario:** Delete E1, add E2 while E1 is disabled, then un-delete E1 (new append-only audit
  entry). Final == never-deleted result.
- **Worked example:** E1: Женя pays 100, sole eater Толя owes 100 (Женя +10000, Толя −10000).
  Disable E1; add E2: Толя pays 40, sole eater Тимофей owes 40 (Толя +4000, Тимофей −4000).
  Un-delete E1. Active = {E1, E2}.
- **Expected:** Женя `+100.00`, Толя `−10000+4000 = −60.00`, Тимофей `−40.00` (sum 0) — byte-
  identical to never-deleting E1. Audit log `[create E1, disable E1, create E2, enable E1]`
  append-only; no prior entry mutated.
- **Invariants:** INV-4, INV-7, INV-8.
- **Test hint:** Reversibility composes with intervening activity; recompute (not a stored delta)
  is authoritative.

#### CC-69 — Soft-delete of a MULTI-PAYER expense contributes 0 to ALL payers (NEW)
- **Scenario:** A multi-payer expense is soft-deleted; both payers' credits AND every debtor's
  charge drop to 0 on recompute. (Draft delete cases were all single-payer.)
- **Worked example:** E1 multi-payer: total `10000`, payments Женя 6000 + Толя 4000, eaters
  Женя/Толя/Тимофей → 3334/3333/3333 (Женя +2666, Толя +667, Тимофей −3333). E2: Тимофей pays
  3000, eaters Тимофей/Женя → 1500 each (Тимофей +1500, Женя −1500). Both active: Женя +1166,
  Толя +667, Тимофей −1833 (sum 0). Soft-delete E1. Active = {E2}.
- **Expected:** Женя `−15.00`, Толя `0.00`, Тимофей `+15.00` (sum 0). Both Женя's +26.66 and
  Толя's +6.67 credits vanish entirely; E1 struck-through with deleter+reason.
- **Invariants:** INV-3, INV-4, INV-8.
- **Test hint:** Soft-delete neutrality on the multi-payer path.

#### CC-70 — Edit changes the PARTICIPANT SET (not just the total) (NEW)
- **Scenario:** An edit removes a participant; modeled as supersede + recompute; old per-share
  figures must not linger.
- **Worked example:** E1 total `9000`, eaters Толя/Вика/Тимофей (3) → 3000 each, payer Женя (non-
  eater): Женя +9000, others −3000. Edit drops Вика (reason 'Вика did not eat'): soft-delete E1,
  create E1' total 9000, eaters Толя/Тимофей (2) → 4500 each, payer Женя. Active = {E1'}.
- **Expected:** Женя `+90.00`, Толя `−45.00`, Тимофей `−45.00`, Вика `0.00` (sum 0). The old
  30/30/30 split does not survive; E1 struck-through.
- **Invariants:** INV-4, INV-8.
- **Test hint:** Recompute-from-active handles structural edits, not just amount edits.

#### CC-71 — INV-4 holds in the deleted state; double-disable is idempotent (NEW)
- **Scenario:** After a soft-delete, `Σ balances == 0` must still hold, and disabling an already-
  disabled expense must not double-apply.
- **Worked example:** E1: Женя pays 50, eaters Женя/Толя → 2500 each (Женя +2500, Толя −2500).
  E2: Толя pays 50, eaters Толя/Женя → 2500 each (Толя +2500, Женя −2500). Both active → Женя 0,
  Толя 0. Soft-delete E1 → active = {E2}: Толя `+25.00`, Женя `−25.00` (sum 0). Disable E1 AGAIN.
- **Expected:** Балances UNCHANGED (Толя +25.00, Женя −25.00, sum 0). The second disable is either
  rejected ('already disabled') or appends another audit entry without altering balances or
  mutating prior entries.
- **Invariants:** INV-4, INV-7, INV-8.
- **Test hint:** Recompute is set-membership based, so re-disabling an inactive expense is a no-op
  on balances — idempotent by construction.

### 3.7 Participation / category edges & data integrity

#### CC-34 — Positive total with zero participants (undefined split → reject)
- **Scenario:** Positive total but no participants selected.
- **Worked example:** Bill `5000`. Participants: none (all ate=false, no drinkers). Payer A pays
  5000.
- **Expected:** **REJECT:** `'an expense with a positive total must have at least one
  participant'`. No divide-by-zero; not persisted.
- **Invariants:** INV-1.
- **Test hint:** Contrast CC-30 (one participant), CC-45/CC-55 (zero total), CC-40 (food 0 over
  empty eaters = OK).

#### CC-72 — Everyone opts out via toggles on a positive bill (resolved set, not list length) (NEW)
- **Scenario:** Reaches CC-34's failure mode through the guided-toggle UX: Participation rows
  exist (all `ate=false`, `drank=false`), no alcohol lines, positive food. Validation must
  evaluate the RESOLVED eater/drinker sets, not `len(participations) > 0`.
- **Worked example:** Bill `5000`, no alcohol, 4 Participation rows all ate=false. Resolved eater
  set `{}` but food component `5000 > 0`.
- **Expected:** **REJECT:** `'a positive-total expense must have at least one eater (or, if
  alcohol>0, at least one drinker)'`. Not persisted.
- **Invariants:** INV-1.
- **Test hint:** Completes the 2×2: {food>0, alc>0} × {eaters empty, drinkers empty}. food>0 +
  no eaters → reject; food==0 + no eaters → OK (CC-40); alc>0 + no drinkers → reject (CC-09).

#### CC-39 — Excursion/rental category: equal split, no alcohol path
- **Scenario:** Non-food category must NOT invoke the alcohol sub-split; plain equal split.
- **Worked example:** Boat rental `17500`, category Excursions. Participants Женя,Галя,Толя,Вика,
  Тимофей (5; Юля opts out). No alcohol lines. `17500/5 = 3500` each. Couples: Галя→Женя,
  Вика→Толя. Payer Толя pays 17500.
- **Expected:** Shares 3500 each for the 5; Юля 0 (sum 17500). Roll-up: Женя node `3500+3500 =
  7000`; Толя node `3500+3500 = 7000`; Тимофей `3500`. Толя `17500−7000 = +10500`; Женя `−7000`;
  Тимофей `−3500` (sum 0). Женя owes Толя `70.00`, Тимофей owes Толя `35.00`.
- **Invariants:** INV-1, INV-4, INV-5.
- **Test hint:** Non-food categories skip alcohol (food = total). Couple roll-up still applies.

#### CC-38 — Decimal serialization boundary (money as strings, no float)
- **Scenario:** Engine outputs integer cents; API serializes as exact decimal strings; client
  never float-parses.
- **Worked example:** Share `3333` → `'33.33'`; `5250` → `'52.50'`; `1` → `'0.01'`; total `25000`
  → `'250.00'`.
- **Expected:** API returns money fields as STRINGS, not JSON numbers. Reconstructed sum of string
  shares == total string exactly. No `FloatField`, no `float()` in the money path.
- **Invariants:** INV-1.
- **Test hint:** DRF `COERCE_DECIMAL_TO_STRING = True`. Grep test for `FloatField`/`float(` in
  money modules; assert response money fields are JSON strings.

#### CC-46 — Negative-total expense / refund (total < 0 → reject in v1) (NEW)
- **Scenario:** A refund entered as a negative amount. Largest-remainder over a negative total is
  undefined under floor-then-distribute (floor pushes shares more negative; `−10000/3` floored =
  `−3334` each = `−10002`, violating INV-1).
- **Worked example:** Bill `−10000`, 3 eaters.
- **Expected (v1 decision):** **REJECT:** `'expense total must be >= 0; model a refund as a
  separate entry, not a negative split'`. PROJECT/CC-11 assert "no negative shares ever," so the
  consistent v1 choice is reject. (If signed splitting is ever needed it must be a documented,
  explicit ceil-then-remove specification — not silent flooring.)
- **Invariants:** INV-1.
- **Test hint:** Pin the decision so a future refund feature is a named design task, not a silent
  flooring bug.

### 3.8 Personal line items — own dish on a shared bill (Ф2)

The third money layer. Everything in this cluster turns on one rule: **a dish is exact.** It is
subtracted from the bill before the shared food is derived, added to its owner's share as a plain
integer, and **never routed through `apply_rounding`** — because co-rounding a dish together with
the shared-food component would reintroduce precisely the double-rounding trap CC-43 / CC-48 exist
to close. Operationally that means the shared food rounds *identically* whether or not a dish is
present on the bill (CC-78).

#### CC-73 — Dish owner did not eat: pays exactly their dish (NEW — the flagship Ф2 case)
- **Scenario:** Six at a taverna. One person does not share the table's food but orders her own
  dish; two of the others drink. This is the bill the brief names.
- **Worked example:** Bill `18640`, Food. Persons 1..6. Eaters 1,2,3,4,5; drinkers 1,3; person 6
  (Юля) `ate=false, drank=false` and owns ONE personal item `2440`. Alcohol by-item `5400 × 1`.
  Payment: person 1 pays `18640`. Resolve: alcohol `5400`, personal `2440`, shared food
  `18640 − 5400 − 2440 = 10800`. Food `10800/5 = 2160` each (exact); alcohol `5400/2 = 2700` each
  (exact).
- **Expected:** 1 `4860`, 2 `2160`, 3 `4860`, 4 `2160`, 5 `2160`, 6 `2440` (sum `18640`). The dish
  owner pays the dish and **not one cent of the shared food**. With the couples overlay, Юля's
  `2440` rolls up whole onto Тимофей's payer node.
- **Invariants:** INV-1, INV-2, INV-9.
- **Test hint:** This is the acceptance arithmetic `108.00/5 + 24.40 + 54.00/2 == 186.40`. Pair it
  with the dish-free regression — ANY expense carrying `personal_items=()` must resolve a personal
  component of 0 and split byte-identically to its pre-Ф2 result, which is what keeps every one of
  CC-01..CC-72 valid unchanged.

#### CC-73b — Dish amount not strictly positive (reject) (NEW)
- **Scenario:** A dish row carrying `0` or a negative amount.
- **Worked example:** Bill `10000`, eaters 1,2, one personal item on person 2 with
  `amount_minor ∈ {0, −1, −2440}`.
- **Expected:** **REJECT:** `PERSONAL_ITEM_NOT_POSITIVE` — `'each personal item amount must be
  > 0'`. Not persisted. A `0` row is meaningless; the NEGATIVE one is the dangerous shape —
  `food = total − alcohol − (−x)` would push the shared-food component **above** the bill total
  and hand the eaters a share of money nobody spent (the CR-03 negative-alcohol-line shape, one
  layer up).
- **Invariants:** INV-1, INV-2.
- **Test hint:** Parametrize `{0, −1}` at minimum; the boundary is *strictly* positive, so `0`
  must reject and `1` must pass.

#### CC-73c — Dish owner has no participation row (reject) (NEW — highest-value guard)
- **Scenario:** A personal item names someone who is not on the expense at all.
- **Worked example:** Bill `18640`, participation rows for persons 1..5 only, one personal item
  for person `6` of `2440`.
- **Expected:** **REJECT:** `PERSONAL_ITEM_UNKNOWN_PERSON`. Not persisted. **Why this is the
  most important rejection in the feature:** the split builds its result dict by iterating the
  participation rows, so an orphan dish is never written into the output — the `2440` simply does
  not exist, `sum(shares)` comes out `2440` short of the bill, and **no exception is raised
  anywhere.** INV-1 breaks silently, with real money unaccounted for on a real restaurant bill.
- **Invariants:** INV-1, INV-9.
- **Test hint:** Assert BOTH halves — the rejection, *and* that the identical numbers reconcile
  the moment person 6 gains a (`ate=false`) participation row — so the test proves the guard is
  rejecting a genuinely broken input rather than merely being conservative. The check must be an
  explicit `raise`, never an `assert`: `python -O` strips asserts and would disable it in an
  optimized deployment (the WR-01 precedent). Guard it on the client side too, and still keep it
  here — the server is the one that must not be fooled.

#### CC-74 — Dish owner also drank (layers are independent) (NEW)
- **Scenario:** The person with her own dish also had a drink. The three layers must not interact.
- **Worked example:** CC-73's bill, but drinkers are 1 and 6; eaters 1..5; person 6 still
  `ate=false` and owns the `2440` dish. Food `10800/5 = 2160`; alcohol `5400/2 = 2700` (ids 1, 6).
- **Expected:** 1 `4860`, 2 `2160`, 3 `2160`, 4 `2160`, 5 `2160`, 6 `5140` (sum `18640`), where
  `5140 == 2440 + 2700` exactly. The dish changes nothing about the alcohol allocation.
- **Invariants:** INV-1, INV-2, INV-9.
- **Test hint:** Assert the decomposition (`2440 + 2700`), not just the total — that is what pins
  independence rather than a coincidence of arithmetic.

#### CC-75 — Several dishes for one person SUM exactly (NEW)
- **Scenario:** «Ещё блюдо» — the UI allows any number of dishes per person; they sum, with no
  re-rounding.
- **Worked example:** Bill `10000`, no alcohol. Eaters 1,2; person 3 `ate=false` and owns TWO
  items `1234` and `767` (Σ `2001`). Shared food `10000 − 2001 = 7999` over two eaters:
  `7999/2 = 3999.5`; floors `3999` each (sum 7998); remainder 1; tied → id ASC → person 1.
- **Expected:** 1 `4000`, 2 `3999`, 3 `2001` (sum `10000`). Person 3's share is `1234 + 767`
  exactly.
- **Invariants:** INV-1, INV-2, INV-9.
- **Test hint:** The deliberately odd `7999` is the point: had the dishes been folded into the
  food component and co-rounded, every number here would differ. This fixture is the padlock on
  the double-rounding trap.

#### CC-76 — Dishes-only bill: food 0 over an empty eater set is ACCEPTED (NEW)
- **Scenario:** Everyone ordered separately; nothing was shared. Food is 0 and nobody ate.
- **Worked example:** Bill `2440`, Food category. Two participation rows, both
  `ate=false, drank=false`; person 1 owns a `2440` dish; person 2 pays `2440`.
- **Expected:** 1 `2440`, 2 `0` (sum `2440`). **No rejection** — `FOOD_REQUIRES_EATER` fires only
  on `food > 0`, exactly as CC-40 permits alcohol-only bills with no eaters.
- **Invariants:** INV-1, INV-2.
- **Test hint:** This is what pins the **guard order**. The personal bound must run before the
  per-component participant guards, so food is already 0 when `FOOD_REQUIRES_EATER` is evaluated.
  Reorder them and this bill is rejected — or worse, food goes negative and the failure surfaces
  as `NEGATIVE_TOTAL` from inside the allocator.

#### CC-76b — `alcohol + personal == total` accepted; `+1` is the first rejection (NEW)
- **Scenario:** The non-shared layers exactly consume the bill; then one cent more.
- **Worked example (accept):** Bill `5000`. Drinkers 1,2; person 3 `ate=false` owns a `3000`
  dish; alcohol by-item `2000 × 1`. Shared food `5000 − 2000 − 3000 = 0` over an empty eater set.
  → 1 `1000`, 2 `1000`, 3 `3000` (sum `5000`).
- **Worked example (reject):** the same bill with the dish at `3001` → `2000 + 3001 > 5000`.
- **Expected:** **REJECT:** `PERSONAL_EXCEEDS_TOTAL` — `'alcohol (2000) + personal items (3001)
  cannot exceed bill total (5000)'`. Mirrors the CC-10 / CC-11 alcohol boundary one layer up:
  equality allowed, `total + 1` is the first rejected value. Dishes alone above the bill (no
  alcohol at all) reject with the same code; alcohol alone above the bill still reports
  `ALCOHOL_EXCEEDS_TOTAL` even when the expense also carries dishes.
- **Invariants:** INV-1, INV-2.
- **Test hint:** Also pins CC-55 meeting Ф2 — a `0.00` bill carrying a `1`-cent dish is
  `PERSONAL_EXCEEDS_TOTAL`, **not** the accepted comped-bill no-op. CC-55 stays a no-op only
  while there is genuinely no money on the bill.

#### CC-77 — Non-food category still honours dishes (NEW — decision D2)
- **Scenario:** A store/excursion bill with a personal item. The alcohol path is skipped for such
  categories (CC-39); the dish path must NOT be.
- **Worked example:** Bill `5000`, `is_food=false`. Eaters 1,2; person 3 owns a `500` dish. An
  alcohol line is present but resolves to `0` because the category cannot carry drinks. Shared
  food `5000 − 0 − 500 = 4500` over two → `2250` each.
- **Expected:** 1 `2250`, 2 `2250`, 3 `500` (sum `5000`). The v2 UI will not offer dishes on store
  categories, but the engine must not depend on the UI's manners.
- **Invariants:** INV-1, INV-2, INV-9.
- **Test hint:** The failure mode is silence: gating dishes on `is_food` the way alcohol is gated
  would make `500` vanish from the returned dict and no guard would notice. The two item-level
  guards (CC-73b / CC-73c) must run on non-food categories too.

#### CC-78 — A dish never passes through `apply_rounding` (NEW)
- **Scenario:** The shared food must round exactly as it would if the dish did not exist.
- **Worked example:** Bill `1500`, Food. Person `5` owns a `500` dish and `ate=false` — she holds
  the **lowest id on the bill**. Eaters are 10, 20, 30. Shared food `1000/3 = 333.33…`; floors
  `333` (sum 999); remainder 1; tied → lowest-id **eater** → person 10. Compare against the same
  expense with the dish removed and the total at `1000`.
- **Expected:** 5 `500`, 10 `334`, 20 `333`, 30 `333` (sum `1500`); the dish-free baseline is
  5 `0`, 10 `334`, 20 `333`, 30 `333`. The eaters' shares are **byte-identical** across the two.
- **Invariants:** INV-1, INV-2, INV-6, INV-9.
- **Test hint:** The dish owner is deliberately the lowest id on the expense, so an implementation
  that swept dishes into the food allocation would hand *her* the leftover cent and the diff would
  be visible in one number. "The dish never enters the allocator" means exactly this equality.

---

## 4. Mandatory Regression Fixtures (seed the test suite)

These MUST become automated tests before any UI. Example-based unless marked (property).

**Canonical acceptance fixtures (from PROJECT.md — the contract with the user):**
- **CC-01** — 250€ eaten by 5 of 6, paid by lone eater → Тимофей owed 200; couples roll up.
- **CC-02** — two-day netting → Женя↔Тимофей cancel to 0; Толя owes 100 + 100.

**Rounding core (the algorithm IS the product):**
- **CC-03** (`100/3` → `33.34/33.33/33.33`, exact sum), **CC-04** (`0.01/3`), **CC-05** (`0.05/3`),
  **CC-06**/**CC-35**/**CC-41**/**CC-42** (remainder distribution incl. n−1 and large-N).
- **CC-44** (property + example) — **unequal fractions: remainder DESC beats id ASC.** Highest-
  risk tie-break correctness fixture.
- **CC-27** & **CC-47** (property) — determinism under input shuffle, identical penny assignment.
- **CC-43** / **CC-48** — both food & alcohol carry a remainder; per-person ≠ single split.
- **CC-29** / **CC-54** — 3-decimal and 0-decimal currencies (no hardcoded ÷100).
- **CC-45** / **CC-55** — zero total over non-empty set / zero-amount expense accepted.

**Alcohol sub-split (high-risk cluster):**
- **CC-07**, **CC-08** (penny on lowest-id DRINKER in the GLOBAL id space), **CC-13**, **CC-49b**,
  **CC-10**/**CC-46b** (alcohol == total, even & with remainder), **CC-40** (food 0 over empty
  eaters), **CC-12**/**CC-48** (everyone-drank reduction & its limit).
- **CC-45b** / **CC-47b** / **CC-47c** — fractional-cent by-volume quantization; float trap;
  combined-line round-once.
- **CC-46c** — by-volume == by-item for the same resolved amount.
- **Validation rejects:** **CC-09** (alcohol>0, no drinkers), **CC-11** (alcohol>total), **CC-49**
  (resolved-0 line is benign).

**Payer overlay (all four participation×settlement permutations + scaling):**
- **CC-18**, **CC-19**, **CC-20**, **CC-21**, **CC-22**, **CC-24**, **CC-56**, **CC-57**, **CC-58**,
  **CC-59**, **CC-60**, and **CC-23** (overlay snapshot — historical balances frozen).

**Multi-payer:**
- **CC-16**, **CC-30** (self-expense, no edges), **CC-31** (composite), **CC-61**, **CC-62**,
  **CC-63** (duplicate payer lines aggregate), **CC-64** (single-payer + remainder).
- **Validation rejects:** **CC-17** (under), **CC-51** (over), **CC-52** (empty), **CC-53**
  (negative/zero line).

**Netting / settlement:**
- **CC-32**, **CC-50** (pairwise-from-ledger vs greedy — canonical-definition guard), **CC-65**,
  **CC-66**.

**Audit / soft-delete:**
- **CC-25**, **CC-26**, **CC-28** (INV-7), **CC-36** (immutability + required actor/reason),
  **CC-67** (un-cancel pair), **CC-68** (un-delete reversibility), **CC-69** (multi-payer delete),
  **CC-70** (participant-set edit), **CC-71** (INV-4 in deleted state + idempotent re-disable).

**Personal line items (Ф2):**
- **CC-73** (the flagship reconciliation), **CC-74** (independent layers), **CC-75** (dishes sum),
  **CC-76** (dishes-only bill accepted — guard order), **CC-77** (honoured on a non-food category),
  **CC-78** (shared food rounds identically with and without the dish).
- **Validation rejects:** **CC-73b** (amount ≤ 0), **CC-73c** (orphan owner — the silent-INV-1
  hole), **CC-76b** (`alcohol + personal > total`, and the `== total` boundary that is accepted).
- **The dish-free regression:** an expense with no personal items must re-split byte-identically
  to its pre-Ф2 result. Cheap to write, and it is the guard that lets CC-01..CC-72 stay valid.

**Cross-cutting property tests (Hypothesis):**
- INV-1: `sum(split_expense(e)) == e.total` for random valid expenses.
- INV-4: `sum(net_balances)`-equivalent `== 0` after random create/delete sequences — including
  over a ledger where **every** expense carries a dish, which is what proves the roll-up and
  netting modules needed no change.
- INV-6: shuffle participants/payments/**personal items**/expense order → identical balances AND
  penny assignment.
- INV-7: incremental running balance == fresh recompute over the active set.
- INV-9: `share − food_share − alcohol_share == Σ(own dishes)` per person, exact — over a strategy
  that ALWAYS emits at least one dish, so the property cannot pass vacuously; and the same
  identity re-checked through `compute_expense_breakdown` on the owner's settling payer node.
- No negative shares; a non-consumer gets exactly their own dishes (0 when they own none);
  `food + alcohol + personal == total`.

**Most dangerous / highest-leverage for implementation:**
1. **CC-44** — remainder-DESC vs id-ASC. The single subtlest tie-break bug; a wrong sort key
   silently mis-assigns pennies and only shows on unequal-fraction inputs (which the draft never
   exercised).
2. **CC-50 / CC-37 resolution** — "pairwise net" definition. Greedy decomposition (v2
   simplification) invents edges between non-transacting payers and is OUT OF SCOPE. Getting this
   wrong ships a different product than the user asked for.
3. **CC-48 / CC-43 / CC-33** — component-wise rounding is the spec; it legitimately diverges from
   a single grand-total split. Do NOT round the per-person grand total; do NOT double-round.
4. **CC-56 / CC-24** — penny assignment happens at the INDIVIDUAL level BEFORE roll-up; the couple
   node is the sum of already-rounded individual shares (two cents can stack on one node).
5. **CC-08** — alcohol tie-break must use the GLOBAL `person_id` space, not a local 0..k index.
6. **CC-23** — overlay snapshotted per expense; reading live config silently rewrites history.
7. **CC-67 / CC-25** — balances RECOMPUTED from the active ledger, never mutated; soft-delete is a
   set-membership change, and a previously netted pair re-opens when a leg is deleted.
8. **CC-19** — a dependent's share rolls to an absent payer; "only charge participants" drops it.
9. **CC-38** — money serialized as strings; a correct engine still leaks float at the API edge.
10. **CC-73c** — the orphan dish owner. The only failure in this whole catalog that loses money
    with **no exception and no visibly missing cent**: the amount never enters the output dict at
    all. Every other rejection here is loud. Guard it in the engine with an explicit `raise`, and
    guard it again in the client payload — but never *instead of* the engine.
11. **CC-78 / CC-75** — a dish must never be co-rounded with the shared food. It is the CC-43 /
    CC-48 double-rounding trap wearing a new hat, and it reads as "correct" right up until two
    people compare their halves of a bill that does not divide evenly.

---

## 5. Open Questions / Decisions Needed

1. **Zero-amount expense (CC-55):** recommended decision is **accept** as a valid audit-logged
   no-op (the `positive total requires ≥1 participant` guard must check `total > 0`, not `≥ 0`).
   Confirm this is desired vs rejecting 0.00 lines.
2. **Negative total / refund (CC-46):** recommended v1 decision is **reject**; model refunds as a
   separate entry/negative payment in a future phase. Confirm — if refunds are needed in v1, a
   signed-rounding specification (ceil-then-remove) must be written explicitly.
3. **Component quantization rounding mode (CC-45b):** recommended **ROUND_HALF_UP** (PITFALLS
   Pitfall 4), applied identically to by-volume and by-item resolution. Confirm the mode and that
   it is documented once and reused.
4. **Re-disable semantics (CC-71):** does a second `disable` on an already-disabled expense
   **reject** ('already disabled') or **append a benign no-op audit entry**? Either is correct for
   balances; pick one for the audit log's shape.
5. **Idempotency / duplicate submission & concurrency** (PITFALLS Pitfall 11): out of the pure-
   engine scope (these are service/API-layer concerns), so no engine fixture here — but they need
   an API-phase test (idempotency key dedupe; `transaction.atomic` around expense + children +
   audit; order-independent recompute under concurrent writes). Flagged so it is not forgotten.
6. **Expense date vs submission timestamp** (PITFALLS Pitfall 13): money/netting are date-agnostic
   (order-independent, INV-6), so no engine fixture — but history grouping ("day 1 / day 2") must
   use a stable user-chosen calendar date, not server insertion time, so all viewers agree across
   timezones. An API/data-model-phase test, not an engine one.
