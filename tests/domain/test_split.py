"""Split + alcohol-sub-split fixtures for ``domain.split.split_expense``.

Exact-value, integer-minor-unit assertions drawn directly from the verified CORNER-CASES
contract (§1.4 guided food-entry flow, §3.2 alcohol cluster, §3.1 component rounding). Every
accepting case asserts:

* **INV-1** ``sum(per-individual share) == e.total_minor`` (exact ``==``, never a tolerance —
  a tolerance is a confession that a cent drifted, PITFALLS Pitfall 5).
* **INV-2** ``food_component + alcohol_component == total`` AND each component's shares sum to
  that component exactly.

The highest-leverage fixtures here:

* **CC-08** — the alcohol penny lands on the lowest-id DRINKER in the GLOBAL ``person_id``
  space, not a local ``0..k`` index.
* **CC-43 / CC-48** — food and alcohol are rounded INDEPENDENTLY then summed; the per-person
  total legitimately diverges from a single grand-total split (CC-48 must be 3335/3333/3333,
  never 3334/3334/3333). The only bug is DOUBLE-rounding the per-person sum.
* **CC-47c** — multiple alcohol lines aggregate to ONE component BEFORE the single split;
  per-line rounding would drift.
* **CC-73..CC-78** — personal line items (own dish on a shared bill, Ф2): charged WHOLE to
  their owner, subtracted from the shared-food component, and NEVER routed through
  ``apply_rounding`` — the shared food keeps rounding exactly as it did before the dish existed.
"""

from __future__ import annotations

from decimal import Decimal

from domain.money import apply_rounding, resolve_volume_line_minor
from domain.split import _equal_weights, split_expense
from domain.types import (
    AlcoholLineInput,
    AlcoholMode,
    ExpenseInput,
    ParticipationInput,
    PaymentInput,
    PersonalItemInput,
)

D = Decimal
P = ParticipationInput  # P(person_id, ate, drank)


def _components(e: ExpenseInput) -> tuple[int, int, int]:
    """Recompute (food, alcohol, personal) the way the engine resolves them, for INV-2.

    alcohol = 0 when not is_food; else Σ(line). A by-volume line resolves through the SAME
    production primitive the engine uses (``resolve_volume_line_minor`` — ROUND_HALF_UP), NOT a
    truncating ``int(price*qty)`` that silently diverged from the engine for the CC-45b
    fractional-cent case (TESTS-QUALITY-4); a by-item line is ``price * int(qty)``.

    personal = Σ(personal item), summed here as plain integers and NOT gated on ``is_food``
    (D2 — a dish on a store bill is honoured, never dropped). Shared food is what is left:
    ``total - alcohol - personal`` (Ф2).
    """
    personal = sum(item.amount_minor for item in e.personal_items)
    if not e.is_food:
        return e.total_minor - personal, 0, personal
    alcohol = 0
    for line in e.alcohol_lines:
        if line.mode is AlcoholMode.BY_VOLUME:
            alcohol += resolve_volume_line_minor(line.unit_price_minor, line.qty)
        else:
            alcohol += line.unit_price_minor * int(line.qty)
    return e.total_minor - alcohol - personal, alcohol, personal


def _assert_invariants(e: ExpenseInput, shares: dict[int, int]) -> None:
    """INV-1 (Σ shares == total) and a GENUINE per-component INV-2 (TESTS-QUALITY-4).

    INV-2 here is NOT the tautology ``(total - alcohol) + alcohol == total``: it re-splits each
    component over its RESOLVED set through the engine's canonical allocator and asserts each sums
    to its component INDEPENDENTLY (the CC-48 independent-rounding guarantee), and that the engine's
    per-person grand total reconstructs from the two components.
    """
    assert sum(shares.values()) == e.total_minor  # INV-1
    food, alcohol, personal = _components(e)
    assert food + alcohol + personal == e.total_minor  # the layers partition the bill
    assert food >= 0
    assert alcohol >= 0
    assert personal >= 0
    # Genuine INV-2: each SHARED component's shares sum to it exactly, independently.
    eaters = {p.person_id for p in e.participations if p.ate}
    drinkers = {p.person_id for p in e.participations if p.drank}
    food_shares = apply_rounding(_equal_weights(food, eaters), food)
    alcohol_shares = apply_rounding(_equal_weights(alcohol, drinkers), alcohol)
    assert sum(food_shares.values()) == food
    assert sum(alcohol_shares.values()) == alcohol
    # Personal items are EXACT per owner — summed, never routed through the allocator (INV-9).
    personal_shares: dict[int, int] = {}
    for item in e.personal_items:
        personal_shares[item.person_id] = (
            personal_shares.get(item.person_id, 0) + item.amount_minor
        )
    assert sum(personal_shares.values()) == personal
    # The engine's per-person total is the independent sum of the three layers (CC-43/CC-48/Ф2).
    for p in e.participations:
        assert shares[p.person_id] == (
            food_shares.get(p.person_id, 0)
            + alcohol_shares.get(p.person_id, 0)
            + personal_shares.get(p.person_id, 0)
        )


# --------------------------------------------------------------------------- #
# Alcohol sub-split: food on eaters, alcohol on drinkers (rounded independently)
# --------------------------------------------------------------------------- #


def test_cc07_by_volume_drinkers_differ_from_eaters() -> None:
    """CC-07: food 9000 over 4 eaters, alcohol by-volume 3000 over 2 drinkers (divides evenly)."""
    e = ExpenseInput(
        total_minor=12000,
        is_food=True,
        participations=(
            P(1, True, True),  # A: eats + drinks
            P(2, True, True),  # B: eats + drinks
            P(3, True, False),  # C: eats only
            P(4, True, False),  # D: eats only
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_VOLUME, unit_price_minor=1500, qty=D("2")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=12000),),
    )
    shares = split_expense(e)
    assert shares == {1: 3750, 2: 3750, 3: 2250, 4: 2250}
    _assert_invariants(e, shares)


def test_cc08_by_item_alcohol_penny_on_lowest_id_global_drinker() -> None:
    """CC-08: alcohol 4000 by-item over drinkers {A,B,C}; penny on lowest-id GLOBAL drinker A.

    The alcohol tie-break MUST sort drinkers by their real person_id (global id space), not a
    local 0..k index. food 5000 over 5 eaters divides evenly.
    """
    e = ExpenseInput(
        total_minor=9000,
        is_food=True,
        participations=(
            P(1, True, True),  # A
            P(2, True, True),  # B
            P(3, True, True),  # C
            P(4, True, False),  # D (eats only)
            P(5, True, False),  # E (eats only)
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=2000, qty=D("2")),
        ),
        payments=(PaymentInput(payer_person_id=2, amount_minor=9000),),
    )
    shares = split_expense(e)
    # alcohol 4000/3 -> A 1334, B 1333, C 1333 (penny on A, the lowest-id drinker)
    # food 5000/5 -> 1000 each
    assert shares == {1: 2334, 2: 2333, 3: 2333, 4: 1000, 5: 1000}
    _assert_invariants(e, shares)


def test_cc08_alcohol_tiebreak_is_global_not_local_index() -> None:
    """CC-08 reinforced: drinkers with HIGH global ids — penny still on the lowest of THEM.

    If the engine used a local 0..k index the penny would land on the first-listed drinker;
    with the global id space it lands on id 10 (the lowest actual drinker id).
    """
    e = ExpenseInput(
        total_minor=9000,
        is_food=True,
        participations=(
            P(30, True, True),  # listed first, but highest id
            P(20, True, True),
            P(10, True, True),  # lowest drinker id -> gets the penny
            P(4, True, False),
            P(5, True, False),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=2000, qty=D("2")),
        ),
        payments=(PaymentInput(payer_person_id=4, amount_minor=9000),),
    )
    shares = split_expense(e)
    # alcohol 4000/3 -> id10 1334, id20 1333, id30 1333 (penny on id10, the LOWEST drinker id);
    # food 5000/5 -> 1000 each. id10/20/30 eat+drink, id4/5 eat only.
    assert shares == {10: 2334, 20: 2333, 30: 2333, 4: 1000, 5: 1000}
    # The penny is on id10 (lowest global drinker id), NOT the first-listed drinker id30:
    assert shares[10] - shares[20] == 1
    _assert_invariants(e, shares)


def test_cc13_drinker_who_did_not_eat_owes_alcohol_only() -> None:
    """CC-13: D drank but ate=false -> owes alcohol share only, zero food."""
    e = ExpenseInput(
        total_minor=8000,
        is_food=True,
        participations=(
            P(1, True, True),  # A: eats + drinks
            P(2, True, False),  # B: eats only
            P(3, True, False),  # C: eats only
            P(4, False, True),  # D: drinks only (ate=false)
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=2000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=2, amount_minor=8000),),
    )
    shares = split_expense(e)
    # food 6000/3 -> 2000 each (A,B,C); alcohol 2000/2 -> 1000 each (A,D)
    assert shares == {1: 3000, 2: 2000, 3: 2000, 4: 1000}
    _assert_invariants(e, shares)


def test_cc49b_present_participant_who_neither_ate_nor_drank_gets_zero() -> None:
    """CC-49b: E (ate=false, drank=false) gets 0 and counts toward NEITHER denominator."""
    e = ExpenseInput(
        total_minor=8000,
        is_food=True,
        participations=(
            P(1, True, True),  # A
            P(2, True, False),  # B (eats)
            P(3, True, False),  # C (eats)
            P(4, False, True),  # D (drinks)
            P(5, False, False),  # E (neither)
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=2000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=2, amount_minor=8000),),
    )
    shares = split_expense(e)
    # food 6000/3 -> 2000 (A,B,C); alcohol 2000/2 -> 1000 (A,D); E 0
    assert shares == {1: 3000, 2: 2000, 3: 2000, 4: 1000, 5: 0}
    _assert_invariants(e, shares)


# --------------------------------------------------------------------------- #
# Independent component rounding (the double-rounding trap — CC-43 / CC-48)
# --------------------------------------------------------------------------- #


def test_cc43_both_components_carry_a_remainder_same_id() -> None:
    """CC-43: food 668 + alcohol 334 over A,B,C — both cents stack on A -> 335/334/333.

    Independent rounding: food 668/3 -> A 223, B 222, C 222; alcohol 334/3 -> A 112, B 111,
    C 111. Per-person sum A 335 (MORE than a single-split ceiling of 334). The only bug is
    DOUBLE-rounding (round a component then re-round the per-person sum).
    """
    e = ExpenseInput(
        total_minor=1002,
        is_food=True,
        participations=(
            P(1, True, True),
            P(2, True, True),
            P(3, True, True),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=334, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=1002),),
    )
    shares = split_expense(e)
    assert shares == {1: 335, 2: 334, 3: 333}
    _assert_invariants(e, shares)


def test_cc48_everyone_drank_diverges_from_single_split() -> None:
    """CC-48: bill 10001, alcohol 3334 food 6667, all eat+drink -> A 3335,B 3333,C 3333.

    A single split 10001/3 would give 3334/3334/3333 — DIFFERENT. Component-wise rounding is
    the spec; the engine MUST produce 3335/3333/3333.
    """
    e = ExpenseInput(
        total_minor=10001,
        is_food=True,
        participations=(
            P(1, True, True),
            P(2, True, True),
            P(3, True, True),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=3334, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=10001),),
    )
    shares = split_expense(e)
    assert shares == {1: 3335, 2: 3333, 3: 3333}
    # Explicitly NOT the single-split result:
    assert shares != {1: 3334, 2: 3334, 3: 3333}
    _assert_invariants(e, shares)


def test_cc12_everyone_drank_equals_single_split_only_when_alcohol_divides_evenly() -> None:
    """CC-12: alcohol 3000 (divides evenly), food 7000 -> 3334/3333/3333 (== a single split).

    Holds ONLY because alcohol carries no remainder; the weak invariant (each component sums
    exactly) is what is asserted, NOT "equals a single split" (CC-48 proves they diverge).
    """
    e = ExpenseInput(
        total_minor=10000,
        is_food=True,
        participations=(
            P(1, True, True),
            P(2, True, True),
            P(3, True, True),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=3000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=10000),),
    )
    shares = split_expense(e)
    assert shares == {1: 3334, 2: 3333, 3: 3333}
    _assert_invariants(e, shares)


# --------------------------------------------------------------------------- #
# Multiple alcohol lines aggregate to ONE component BEFORE the single split
# --------------------------------------------------------------------------- #


def test_cc15_multiple_lines_by_volume_plus_by_item_summed() -> None:
    """CC-15: by-volume 1200 + by-item 1200 = alcohol 2400, food 7600 (component divides evenly)."""
    e = ExpenseInput(
        total_minor=10000,
        is_food=True,
        participations=(
            P(1, True, True),
            P(2, True, True),
            P(3, True, False),
            P(4, True, False),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_VOLUME, unit_price_minor=1200, qty=D("1")),
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=300, qty=D("4")),
        ),
        payments=(PaymentInput(payer_person_id=3, amount_minor=10000),),
    )
    shares = split_expense(e)
    # alcohol 2400/2 -> 1200 (A,B); food 7600/4 -> 1900 each
    assert shares == {1: 3100, 2: 3100, 3: 1900, 4: 1900}
    _assert_invariants(e, shares)


def test_cc47c_combined_lines_rounded_once_not_per_line() -> None:
    """CC-47c: lines 200 + 200 = 400 over A,B,C -> A 134,B 133,C 133 (round ONCE on the sum).

    Per-line rounding (200/3 = 67,67,66 twice) would give A 134, B 134, C 132 — DIFFERENT.
    The engine MUST aggregate lines BEFORE the single largest-remainder pass.
    """
    e = ExpenseInput(
        total_minor=400,
        is_food=True,
        participations=(
            P(1, False, True),
            P(2, False, True),
            P(3, False, True),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=200, qty=D("1")),
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=200, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=400),),
    )
    shares = split_expense(e)
    assert shares == {1: 134, 2: 133, 3: 133}
    # Explicitly NOT the per-line-then-sum (wrong) result:
    assert shares != {1: 134, 2: 134, 3: 132}
    _assert_invariants(e, shares)


# --------------------------------------------------------------------------- #
# By-volume quantization + by-volume == by-item equivalence
# --------------------------------------------------------------------------- #


def test_cc45b_by_volume_fractional_cent_quantizes_before_split() -> None:
    """CC-45b: 1333/L x 1.5L = 1999.5 -> ROUND_HALF_UP -> 2000 BEFORE the split."""
    e = ExpenseInput(
        total_minor=10000,
        is_food=True,
        participations=(
            P(1, True, True),
            P(2, True, True),
            P(3, True, False),
            P(4, True, False),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_VOLUME, unit_price_minor=1333, qty=D("1.5")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=10000),),
    )
    shares = split_expense(e)
    # alcohol quantizes to 2000; 2000/2 -> 1000 (A,B); food 8000/4 -> 2000 each
    assert shares == {1: 3000, 2: 3000, 3: 2000, 4: 2000}
    _assert_invariants(e, shares)


def test_cc46c_by_volume_equals_by_item_for_same_resolved_amount() -> None:
    """CC-46c: same alcohol component (2000) entered two ways yields IDENTICAL shares."""
    parts = (
        P(1, True, True),
        P(2, True, True),
        P(3, True, False),
    )
    pay = (PaymentInput(payer_person_id=1, amount_minor=9000),)
    by_volume = ExpenseInput(
        total_minor=9000,
        is_food=True,
        participations=parts,
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_VOLUME, unit_price_minor=1000, qty=D("2")),
        ),
        payments=pay,
    )
    by_item = ExpenseInput(
        total_minor=9000,
        is_food=True,
        participations=parts,
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=1000, qty=D("2")),
        ),
        payments=pay,
    )
    out_v = split_expense(by_volume)
    out_i = split_expense(by_item)
    # food 7000/3 -> A 2334, B 2333, C 2333; alcohol 2000/2 -> 1000 (A,B)
    assert out_v == {1: 3334, 2: 3333, 3: 2333}
    assert out_v == out_i  # entry mode must not leak into the split
    _assert_invariants(by_volume, out_v)
    _assert_invariants(by_item, out_i)


# --------------------------------------------------------------------------- #
# Alcohol == total / food 0 edges, and the non-food (no alcohol path) category
# --------------------------------------------------------------------------- #


def test_cc10_alcohol_equals_total_food_zero() -> None:
    """CC-10: entire bill is alcohol (food 0); non-drinking eaters owe nothing."""
    e = ExpenseInput(
        total_minor=6000,
        is_food=True,
        participations=(
            P(1, True, True),
            P(2, True, True),
            P(3, True, False),
            P(4, True, False),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=6000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=6000),),
    )
    shares = split_expense(e)
    # food 0/4 -> 0 each; alcohol 6000/2 -> 3000 (A,B)
    assert shares == {1: 3000, 2: 3000, 3: 0, 4: 0}
    _assert_invariants(e, shares)


def test_cc46b_alcohol_equals_total_with_remainder_among_drinkers() -> None:
    """CC-46b: bill 6001 all alcohol; 6001/3 -> A 2001, B 2000, C 2000; food set empty -> 0."""
    e = ExpenseInput(
        total_minor=6001,
        is_food=True,
        participations=(
            P(1, False, True),
            P(2, False, True),
            P(3, False, True),
            P(4, False, False),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=6001, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=6001),),
    )
    shares = split_expense(e)
    assert shares == {1: 2001, 2: 2000, 3: 2000, 4: 0}
    _assert_invariants(e, shares)


def test_cc40_empty_eater_set_alcohol_only_food_zero_over_nobody() -> None:
    """CC-40: nobody ate (food 0 over empty eater set) but there ARE drinkers -> no error."""
    e = ExpenseInput(
        total_minor=2400,
        is_food=True,
        participations=(
            P(1, False, True),
            P(2, False, True),
            P(3, False, True),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=2400, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=2400),),
    )
    shares = split_expense(e)
    assert shares == {1: 800, 2: 800, 3: 800}
    _assert_invariants(e, shares)


def test_cc39_non_food_category_skips_alcohol_path() -> None:
    """CC-39: is_food=False -> food = total, plain equal split, NO alcohol path."""
    e = ExpenseInput(
        total_minor=17500,
        is_food=False,
        participations=(
            P(1, True, False),
            P(2, True, False),
            P(3, True, False),
            P(4, True, False),
            P(5, True, False),
        ),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=3, amount_minor=17500),),
    )
    shares = split_expense(e)
    # 17500/5 -> 3500 each
    assert shares == {1: 3500, 2: 3500, 3: 3500, 4: 3500, 5: 3500}
    _assert_invariants(e, shares)


def test_cc60_overlay_crossing_alcohol_and_food_sets_per_individual() -> None:
    """CC-60: payer drinks only, dependent eats only — per-individual shares before any roll-up.

    Женя (id1) ate=false drank=true -> alcohol 1000; Галя (id2) ate=true drank=false ->
    food 2000; Толя (id3) eats+drinks -> food 2000 + alcohol 1000 = 3000.
    """
    e = ExpenseInput(
        total_minor=6000,
        is_food=True,
        participations=(
            P(1, False, True),  # Женя: drinks only
            P(2, True, False),  # Галя: eats only
            P(3, True, True),  # Толя: both
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=2000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=3, amount_minor=6000),),
    )
    shares = split_expense(e)
    # food 4000/2 -> 2000 (Галя, Толя); alcohol 2000/2 -> 1000 (Женя, Толя)
    assert shares == {1: 1000, 2: 2000, 3: 3000}
    _assert_invariants(e, shares)


# --------------------------------------------------------------------------- #
# Personal line items (Ф2): the third money layer — exact, whole, never allocated
# --------------------------------------------------------------------------- #

PI = PersonalItemInput  # PI(person_id, amount_minor)


def test_cc73_dish_owner_not_an_eater_pays_only_the_dish() -> None:
    """CC-73: the flagship Ф2 bill — total 186.40 = food 108.00 + dish 24.40 + alcohol 54.00.

    Юля (id 6) did not eat the shared food but had her own dish: she pays 2440 and nothing else.
    The five eaters split 10800 -> 2160 each; the two drinkers split 5400 -> 2700 each. This is
    the exact reconciliation the brief names (108/5 + 24.40 + 54/2 = 186.40).
    """
    e = ExpenseInput(
        total_minor=18640,
        is_food=True,
        participations=(
            P(1, True, True),  # eats + drinks
            P(2, True, False),
            P(3, True, True),  # eats + drinks
            P(4, True, False),
            P(5, True, False),
            P(6, False, False),  # Юля: her own dish only
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=5400, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=18640),),
        personal_items=(PI(person_id=6, amount_minor=2440),),
    )
    shares = split_expense(e)
    assert shares == {1: 4860, 2: 2160, 3: 4860, 4: 2160, 5: 2160, 6: 2440}
    # The dish owner pays EXACTLY the dish — not a cent of the shared food.
    assert shares[6] == 2440
    _assert_invariants(e, shares)


def test_cc74_dish_owner_also_drank() -> None:
    """CC-74: the layers are independent — a dish owner who drank pays dish + alcohol share.

    Same bill as CC-73, but Юля (id 6) drank: she owes 2440 (dish) + 2700 (alcohol) = 5140 and
    still no shared food. Nothing about the dish changes the alcohol allocation.
    """
    e = ExpenseInput(
        total_minor=18640,
        is_food=True,
        participations=(
            P(1, True, True),
            P(2, True, False),
            P(3, True, False),
            P(4, True, False),
            P(5, True, False),
            P(6, False, True),  # Юля: her own dish + a drink
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=5400, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=18640),),
        personal_items=(PI(person_id=6, amount_minor=2440),),
    )
    shares = split_expense(e)
    # food 10800/5 -> 2160 each; alcohol 5400/2 -> 2700 each (ids 1 and 6); dish 2440 on id 6.
    assert shares == {1: 4860, 2: 2160, 3: 2160, 4: 2160, 5: 2160, 6: 5140}
    assert shares[6] == 2440 + 2700
    _assert_invariants(e, shares)


def test_cc75_multiple_items_same_person_sum() -> None:
    """CC-75: «Ещё блюдо» — several dishes for one person SUM exactly, with no re-rounding.

    Two dishes (1234 + 767 = 2001) leave a shared-food component of 7999 over two eaters, which
    does NOT divide evenly: 4000 / 3999 with the cent on the lowest-id eater. Had the dishes been
    folded into the food component and co-rounded, every number here would differ — that is the
    double-rounding trap this fixture pins shut.
    """
    e = ExpenseInput(
        total_minor=10000,
        is_food=True,
        participations=(
            P(1, True, False),
            P(2, True, False),
            P(3, False, False),  # owns both dishes, ate nothing shared
        ),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=1, amount_minor=10000),),
        personal_items=(
            PI(person_id=3, amount_minor=1234),
            PI(person_id=3, amount_minor=767),
        ),
    )
    shares = split_expense(e)
    assert shares == {1: 4000, 2: 3999, 3: 2001}
    assert shares[3] == 1234 + 767  # summed exactly, never re-rounded
    _assert_invariants(e, shares)


def test_cc76_personal_items_only_expense() -> None:
    """CC-76: a bill that is nothing but dishes — food is 0, nobody ate, and NOTHING is rejected.

    This is what pins the guard ORDER. The personal bound (guard 4) runs before the per-component
    participant guards (guard 5), so the shared-food component is already 0 by the time
    FOOD_REQUIRES_EATER is evaluated — and that guard fires only on ``food > 0``, so a
    dishes-only bill is legitimately accepted with an empty eater set (as CC-40 does for alcohol).
    """
    e = ExpenseInput(
        total_minor=2440,
        is_food=True,
        participations=(
            P(1, False, False),  # owns the dish
            P(2, False, False),  # present, consumed nothing, owns nothing -> 0
        ),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=2, amount_minor=2440),),
        personal_items=(PI(person_id=1, amount_minor=2440),),
    )
    shares = split_expense(e)  # must NOT raise FOOD_REQUIRES_EATER
    assert shares == {1: 2440, 2: 0}
    _assert_invariants(e, shares)


def test_cc76b_alcohol_plus_personal_exactly_equal_total_is_accepted() -> None:
    """CC-76 boundary: ``alcohol + personal == total`` is ALLOWED (shared food lands on 0).

    The mirror of the CC-10 alcohol boundary, one layer up: only strictly EXCEEDING the bill is
    PERSONAL_EXCEEDS_TOTAL.
    """
    e = ExpenseInput(
        total_minor=5000,
        is_food=True,
        participations=(
            P(1, False, True),
            P(2, False, True),
            P(3, False, False),  # dish owner
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=2000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=5000),),
        personal_items=(PI(person_id=3, amount_minor=3000),),
    )
    shares = split_expense(e)  # must NOT raise
    assert shares == {1: 1000, 2: 1000, 3: 3000}
    _assert_invariants(e, shares)


def test_cc77_personal_items_survive_non_food_category() -> None:
    """CC-77 (D2): ``is_food=False`` skips the ALCOHOL path but must still honour dishes.

    The alcohol line below resolves to 0 because the category cannot carry drinks (CC-39) — but
    the dish is money on the bill and is charged in full to its owner. Silently dropping it would
    make 500 minor units vanish from the returned dict, and no other guard would notice.
    """
    e = ExpenseInput(
        total_minor=5000,
        is_food=False,
        participations=(
            P(1, True, False),
            P(2, True, False),
            P(3, False, False),  # dish owner on a store bill
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=1000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=2, amount_minor=5000),),
        personal_items=(PI(person_id=3, amount_minor=500),),
    )
    shares = split_expense(e)
    # alcohol 0 (non-food category); dish 500 honoured; shared food 4500/2 -> 2250 each.
    assert shares == {1: 2250, 2: 2250, 3: 500}
    _assert_invariants(e, shares)


def test_cc78_dish_does_not_re_round_food() -> None:
    """CC-78: the shared food rounds EXACTLY as it would without the dish (independent layers).

    Food 1000 over three eaters is indivisible: the cent goes to the lowest-id EATER (id 10) —
    and NOT to the dish owner (id 5), even though 5 is the lowest id on the bill. The same
    expense with the dish removed produces byte-identical eater shares, which is what "the dish
    never passes through apply_rounding" means operationally.
    """
    with_dish = ExpenseInput(
        total_minor=1500,
        is_food=True,
        participations=(
            P(5, False, False),  # dish owner: LOWEST id on the bill, but not an eater
            P(10, True, False),
            P(20, True, False),
            P(30, True, False),
        ),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=10, amount_minor=1500),),
        personal_items=(PI(person_id=5, amount_minor=500),),
    )
    without_dish = ExpenseInput(
        total_minor=1000,
        is_food=True,
        participations=with_dish.participations,
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=10, amount_minor=1000),),
    )
    shares = split_expense(with_dish)
    baseline = split_expense(without_dish)

    assert shares == {5: 500, 10: 334, 20: 333, 30: 333}
    assert baseline == {5: 0, 10: 334, 20: 333, 30: 333}
    # The eaters' shares are untouched by the dish; the cent stayed on the lowest-id EATER.
    assert {pid: shares[pid] for pid in (10, 20, 30)} == {
        pid: baseline[pid] for pid in (10, 20, 30)
    }
    assert shares[10] - shares[20] == 1
    _assert_invariants(with_dish, shares)
    _assert_invariants(without_dish, baseline)
