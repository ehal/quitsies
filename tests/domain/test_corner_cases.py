"""The CALC-06 proof artifact — the CC-01..CC-72 catalog of CORNER-CASES.md as parametrized tables.

This module is the user-facing contract: *"every fixture in CORNER-CASES.md passes."* It walks
CC-01..CC-72 (including every rejection case from §4 "Mandatory Regression Fixtures") as rows in
parametrized tables, asserting the EXACT per-person / per-payer integer minor-unit values, penny
assignment (which id receives each leftover cent — INV-6), and rejection codes.

WHERE THE Ф2 CASES LIVE — read this before concluding a case is unproven. The catalog grew on
2026-08-21 with the personal-line-item cluster («отдельные блюда»): CC-73..CC-78 plus the siblings
CC-73b, CC-73c and CC-76b, and INV-9. Those fixtures are real and green, but they are NOT in this
module — they were written beside the function each one exercises, for failure locality:

* ``tests/domain/test_split.py`` — CC-73 (``test_cc73_dish_owner_not_an_eater_pays_only_the_dish``,
  the flagship ``108.00/5 + 24.40 + 54.00/2 == 186.40`` reconciliation), CC-74, CC-75, CC-76,
  CC-76b's ACCEPTED ``alcohol + personal == total`` boundary, CC-77 and CC-78. These keep the
  lowercase ``ccNN`` token in their function names, so ``pytest -k cc73`` still selects across the
  whole suite exactly as the per-CC acceptance commands expect.
* ``tests/domain/test_validation.py`` — the rejection guards, named by defect rather than by case
  id (select them with ``pytest -k personal``): CC-73b ``PERSONAL_ITEM_NOT_POSITIVE``, CC-73c
  ``PERSONAL_ITEM_UNKNOWN_PERSON`` (the orphan owner — the one failure in the whole catalog that
  breaks INV-1 *silently*), CC-76b's rejected side ``PERSONAL_EXCEEDS_TOTAL`` with its
  ``total + 1`` boundary, and the dish-free regression pinning a no-dish expense to its pre-Ф2
  result — the fixture that lets every CC-01..CC-72 row below stay valid unchanged.
* ``tests/domain/test_properties.py`` — INV-9 over generated inputs, through both ``split_expense``
  and the payer roll-up.

So the split is deliberate, but it makes any "the ENTIRE catalog lives here" claim a half-truth —
which is why this docstring names the other three modules instead. ENGINE.md's CC-01..CC-78 /
INV-1..INV-9 claim is honest; the proof for the tail simply lives one file over.

Cases are grouped by the public function under test (the §3 categories), but they live in ONE
cohesive catalog module (RESEARCH "Structure Rationale" — the catalog is the deliverable). Every
parametrize id embeds the lowercase ``ccNN`` token so ``pytest -k ccNN`` selects each case (the
per-CC acceptance commands depend on this). Earlier waves already encoded many of these fixtures
in their per-module files for failure locality; this module is the consolidated walk-through.

One reconciliation carried forward from Wave 3 (01-04 SUMMARY, deviation #1): CC-32's catalog
worked-"expected" edges silently used the AGGREGATE-net decomposition that CC-50 — the explicitly
authoritative canonical guard — forbids. B and C transacted directly in E2, so the canonical
per-expense direct-obligation summation surfaces a real B<->C edge. We follow the canonical engine
behavior (CC-50 wins) and document it on the CC-32 row, never contradicting the proven fixture.
"""

from __future__ import annotations

from decimal import Decimal

import pytest

from domain import (
    ALCOHOL_EXCEEDS_TOTAL,
    ALCOHOL_REQUIRES_DRINKER,
    FOOD_REQUIRES_EATER,
    NEGATIVE_TOTAL,
    NO_PARTICIPANTS,
    PAYMENT_AMOUNT_NOT_POSITIVE,
    PAYMENTS_SUM_MISMATCH,
    AlcoholLineInput,
    AlcoholMode,
    DomainValidationError,
    Edge,
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
    apply_rounding,
    compute_balances,
    compute_expense_breakdown,
    split_expense,
)

D = Decimal


# --------------------------------------------------------------------------- #
# Terse builders (mirror the conftest builders; kept local so each catalog row
# is a one-liner). ate-default True, drank-default False.
# --------------------------------------------------------------------------- #


def _p(person_id: int, *, ate: bool = True, drank: bool = False) -> ParticipationInput:
    return ParticipationInput(person_id=person_id, ate=ate, drank=drank)


def _pay(payer_person_id: int, amount_minor: int) -> PaymentInput:
    return PaymentInput(payer_person_id=payer_person_id, amount_minor=amount_minor)


def _ov(*pairs: tuple[int, int]) -> PayerOverlay:
    return PayerOverlay(settled_by=tuple(pairs))


def _item(unit_price_minor: int, count: int) -> AlcoholLineInput:
    return AlcoholLineInput(
        mode=AlcoholMode.BY_ITEM, unit_price_minor=unit_price_minor, qty=D(count)
    )


def _vol(unit_price_minor: int, qty: Decimal) -> AlcoholLineInput:
    return AlcoholLineInput(mode=AlcoholMode.BY_VOLUME, unit_price_minor=unit_price_minor, qty=qty)


def _expense(
    total: int,
    *,
    is_food: bool = True,
    participations: tuple[ParticipationInput, ...],
    alcohol_lines: tuple[AlcoholLineInput, ...] = (),
    payments: tuple[PaymentInput, ...],
) -> ExpenseInput:
    return ExpenseInput(
        total_minor=total,
        is_food=is_food,
        participations=participations,
        alcohol_lines=alcohol_lines,
        payments=payments,
    )


def _balances(e: ExpenseInput, overlay: PayerOverlay) -> dict[int, int]:
    return dict(compute_expense_breakdown(e, overlay).per_payer_balance)


def _charge(e: ExpenseInput, overlay: PayerOverlay) -> dict[int, int]:
    return dict(compute_expense_breakdown(e, overlay).per_payer_charge)


def _edge_map(edges: list[Edge]) -> dict[tuple[int, int], int]:
    return {(e.debtor_payer_id, e.creditor_payer_id): e.amount_minor for e in edges}


def _pairs(edges: list[Edge]) -> set[frozenset[int]]:
    return {frozenset((e.debtor_payer_id, e.creditor_payer_id)) for e in edges}


# =========================================================================== #
# §3.1 Rounding (largest-remainder / Hamilton) — direct apply_rounding contract.
# Each row: (ideal_shares mapping, total_minor, expected dict). Equal-split rows
# pass tied fractions (id-ASC governs); CC-44 passes UNEQUAL fractions so the
# remainder-DESC PRIMARY key fires.
# =========================================================================== #

_ROUNDING_CASES: list[tuple[dict[int, Decimal], int, dict[int, int]]] = [
    # CC-03 — 100.00 / 3: one leftover cent, all tied -> lowest id (1).
    ({1: D(10000) / 3, 2: D(10000) / 3, 3: D(10000) / 3}, 10000, {1: 3334, 2: 3333, 3: 3333}),
    # CC-04 — 0.01 / 3: fewer cents than people; only id1 bumped.
    ({1: D(1) / 3, 2: D(1) / 3, 3: D(1) / 3}, 1, {1: 1, 2: 0, 3: 0}),
    # CC-05 — 0.05 / 3: two leftover cents, all tied -> two lowest ids.
    ({1: D(5) / 3, 2: D(5) / 3, 3: D(5) / 3}, 5, {1: 2, 2: 2, 3: 1}),
    # CC-06 — 1000 / 7 (tied): remainder 6 -> ids 1..6 get +1, only id7 shorted.
    ({i: D(1000) / 7 for i in range(1, 8)}, 1000, {1: 143, 2: 143, 3: 143, 4: 143, 5: 143, 6: 143, 7: 142}),  # noqa: E501
    # CC-35 — 10000 / 7: remainder 4 -> ids 1..4 get +1.
    ({i: D(10000) / 7 for i in range(1, 8)}, 10000, {1: 1429, 2: 1429, 3: 1429, 4: 1429, 5: 1428, 6: 1428, 7: 1428}),  # noqa: E501
    # CC-41 — remainder == n-1 (7 over 4): off-by-one upper bound, only id4 shorted.
    ({1: D(7) / 4, 2: D(7) / 4, 3: D(7) / 4, 4: D(7) / 4}, 7, {1: 2, 2: 2, 3: 2, 4: 1}),
    # CC-42 — N=51, 10000 minor: remainder 4 -> ids 1..4 get +1, rest 196.
    (
        {i: D(10000) / 51 for i in range(1, 52)},
        10000,
        {i: (197 if i <= 4 else 196) for i in range(1, 52)},
    ),
    # CC-44 — UNEQUAL fractions: remainder-DESC dominates id-ASC (the most important tie-break).
    ({1: D("2.20"), 2: D("2.30"), 3: D("2.50")}, 7, {1: 2, 2: 2, 3: 3}),
    # CC-44 companion (top-tie): fractions 0.50/0.50/0.00 tied at top -> id ASC picks id1.
    ({1: D("2.50"), 2: D("2.50"), 3: D("2.00")}, 7, {1: 3, 2: 2, 3: 2}),
    # CC-29 — 3-decimal currency (opaque minor units, no /100): 1000/3 -> 334/333/333.
    ({1: D(1000) / 3, 2: D(1000) / 3, 3: D(1000) / 3}, 1000, {1: 334, 2: 333, 3: 333}),
    # CC-54 — 0-decimal currency (JPY-like): 100/3 -> 34/33/33.
    ({1: D(100) / 3, 2: D(100) / 3, 3: D(100) / 3}, 100, {1: 34, 2: 33, 3: 33}),
    # CC-45 — zero total over a NON-empty set: all zeros, no phantom cent.
    ({1: D(0), 2: D(0), 3: D(0), 4: D(0)}, 0, {1: 0, 2: 0, 3: 0, 4: 0}),
    # CC-47 companion — unequal-fraction primitive (top tie 0.5 between ids 5 & 9 -> id5).
    ({5: D("2.5"), 9: D("2.5"), 1: D("2.0")}, 7, {1: 2, 5: 3, 9: 2}),
]

_ROUNDING_IDS = [
    "cc03_100_over_3",
    "cc04_one_cent_over_3",
    "cc05_five_cents_over_3",
    "cc06_1000_over_7_tied",
    "cc35_10000_over_7",
    "cc41_remainder_n_minus_1",
    "cc42_n51_at_scale",
    "cc44_unequal_remainder_desc",
    "cc44_companion_top_tie_id_asc",
    "cc29_three_decimal_currency",
    "cc54_zero_decimal_currency",
    "cc45_zero_total_nonempty_set",
    "cc47_unequal_fraction_primitive",
]


@pytest.mark.parametrize(("ideal", "total", "expected"), _ROUNDING_CASES, ids=_ROUNDING_IDS)
def test_rounding_catalog(ideal: dict[int, Decimal], total: int, expected: dict[int, int]) -> None:
    """§3.1: apply_rounding distributes exactly ``remainder`` cents with the canonical tie-break."""
    out = apply_rounding(ideal, total)
    assert out == expected
    assert sum(out.values()) == total  # INV-1


def test_cc40_apply_rounding_empty_set_returns_empty() -> None:
    """CC-40 primitive: ``apply_rounding(_, {})`` -> {} (zero over empty, no divide-by-zero)."""
    assert apply_rounding({}, 0) == {}


@pytest.mark.parametrize(
    "ids",
    [[3, 1, 2], [2, 3, 1], [1, 2, 3]],
    ids=["cc47_order_312", "cc47_order_231", "cc47_order_123"],
)
def test_cc47_apply_rounding_deterministic_under_key_order(ids: list[int]) -> None:
    """CC-47: apply_rounding output is independent of key insertion order (INV-6)."""
    ideal = {pid: D(1000) / 3 for pid in ids}
    assert apply_rounding(ideal, 1000) == {1: 334, 2: 333, 3: 333}


# =========================================================================== #
# §3.1 (end-to-end) zero-amount EXPENSE accepted as a no-op (CC-55).
# =========================================================================== #


def test_cc55_zero_total_expense_accepted_no_op() -> None:
    """CC-55: a 0.00 expense with participants and NO payment -> all-zero shares & balances."""
    e = _expense(0, participations=(_p(1), _p(2), _p(3)), payments=())
    shares = split_expense(e)
    assert shares == {1: 0, 2: 0, 3: 0}
    assert sum(shares.values()) == 0  # INV-1
    balances, edges = compute_balances([(e, _ov())])
    assert balances == {1: 0, 2: 0, 3: 0}
    assert sum(balances.values()) == 0  # INV-4
    assert edges == []  # no "who owes whom" edges


# =========================================================================== #
# §3.2 Alcohol sub-split (food on EATERS, alcohol on DRINKERS), rounded
# independently then summed per individual. Each row drives split_expense and
# asserts the EXACT per-individual share dict; INV-2 (food + alcohol == total)
# is asserted by construction of the row.
# =========================================================================== #

_AlcRow = tuple[ExpenseInput, dict[int, int]]

_ALCOHOL_CASES: list[_AlcRow] = [
    # CC-07 — by-volume, drinkers (A,B) != eaters (A,B,C,D). Divides evenly.
    (
        _expense(
            12000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True),
                _p(4, ate=True),
            ),
            alcohol_lines=(_vol(1500, D(2)),),  # 15.00/L * 2L = 3000
            payments=(_pay(1, 12000),),
        ),
        {1: 3750, 2: 3750, 3: 2250, 4: 2250},
    ),
    # CC-08 — by-item 2*20.00=4000; drinkers A,B,C; penny on lowest-id DRINKER (A=1).
    (
        _expense(
            9000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True, drank=True),
                _p(4, ate=True),
                _p(5, ate=True),
            ),
            alcohol_lines=(_item(2000, 2),),
            payments=(_pay(2, 9000),),
        ),
        {1: 2334, 2: 2333, 3: 2333, 4: 1000, 5: 1000},
    ),
    # CC-13 — drinker D did NOT eat; food over {A,B,C}, alcohol over {A,D}.
    (
        _expense(
            8000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True),
                _p(3, ate=True),
                _p(4, ate=False, drank=True),
            ),
            alcohol_lines=(_item(2000, 1),),
            payments=(_pay(2, 8000),),
        ),
        {1: 3000, 2: 2000, 3: 2000, 4: 1000},
    ),
    # CC-49b — present participant E neither ate nor drank -> 0, counts toward neither denominator.
    (
        _expense(
            8000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True),
                _p(3, ate=True),
                _p(4, ate=False, drank=True),
                _p(5, ate=False, drank=False),
            ),
            alcohol_lines=(_item(2000, 1),),
            payments=(_pay(2, 8000),),
        ),
        {1: 3000, 2: 2000, 3: 2000, 4: 1000, 5: 0},
    ),
    # CC-10 — alcohol == total (food 0); non-drinking eaters owe 0.
    (
        _expense(
            6000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True),
                _p(4, ate=True),
            ),
            alcohol_lines=(_item(6000, 1),),
            payments=(_pay(1, 6000),),
        ),
        {1: 3000, 2: 3000, 3: 0, 4: 0},
    ),
    # CC-46b — alcohol == total WITH a remainder among 3 drinkers; penny on A.
    (
        _expense(
            6001,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True, drank=True),
                _p(4, ate=True),
            ),
            alcohol_lines=(_item(6001, 1),),
            payments=(_pay(1, 6001),),
        ),
        {1: 2001, 2: 2000, 3: 2000, 4: 0},
    ),
    # CC-40 — empty eater set, alcohol-only over drinkers A,B,C (food 0 over nobody).
    (
        _expense(
            2400,
            participations=(
                _p(1, ate=False, drank=True),
                _p(2, ate=False, drank=True),
                _p(3, ate=False, drank=True),
            ),
            alcohol_lines=(_item(2400, 1),),
            payments=(_pay(1, 2400),),
        ),
        {1: 800, 2: 800, 3: 800},
    ),
    # CC-12 — everyone drank; equals a plain split ONLY because alcohol divides evenly.
    (
        _expense(
            10000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True, drank=True),
            ),
            alcohol_lines=(_item(3000, 1),),
            payments=(_pay(1, 10000),),
        ),
        {1: 3334, 2: 3333, 3: 3333},
    ),
    # CC-48 — everyone drank, BOTH components carry a remainder -> 3335/3333/3333 (!= single split).
    (
        _expense(
            10001,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True, drank=True),
            ),
            alcohol_lines=(_item(3334, 1),),
            payments=(_pay(1, 10001),),
        ),
        {1: 3335, 2: 3333, 3: 3333},
    ),
    # CC-40b/CC-43-style: both components carry a remainder, same lowest id -> 335/334/333.
    (
        _expense(
            1002,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True, drank=True),
            ),
            alcohol_lines=(_item(334, 1),),
            payments=(_pay(1, 1002),),
        ),
        {1: 335, 2: 334, 3: 333},
    ),
    # CC-14 — by-volume half-litre pricing 6.00/0.5L * 3 = 1800; food over 5, alcohol over 3.
    (
        _expense(
            7300,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True, drank=True),
                _p(4, ate=True),
                _p(5, ate=True),
            ),
            alcohol_lines=(_vol(600, D(3)),),
            payments=(_pay(1, 7300),),
        ),
        {1: 1700, 2: 1700, 3: 1700, 4: 1100, 5: 1100},
    ),
    # CC-45b — by-volume FRACTIONAL cent quantized ROUND_HALF_UP: 1333 * 1.5 = 1999.5 -> 2000.
    (
        _expense(
            10000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True),
                _p(4, ate=True),
            ),
            alcohol_lines=(_vol(1333, D("1.5")),),
            payments=(_pay(1, 10000),),
        ),
        {1: 3000, 2: 3000, 3: 2000, 4: 2000},
    ),
    # CC-47b — by-volume float trap: 29 cents * 7 = 203 (integer/Decimal, never 202).
    (
        _expense(
            5000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True, drank=True),
            ),
            alcohol_lines=(_vol(29, D(7)),),  # -> 203 (NOT 202: integer/Decimal, never float)
            payments=(_pay(1, 5000),),
        ),
        # food 4797 over 3 -> 1599 each (exact); alcohol 203 over 3 -> 68/68/67 (remainder 2).
        {1: 1667, 2: 1667, 3: 1666},
    ),
    # CC-15 — multiple alcohol lines (by-volume 1200 + by-item 1200) -> component 2400.
    (
        _expense(
            10000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True),
                _p(4, ate=True),
            ),
            alcohol_lines=(_vol(1200, D(1)), _item(300, 4)),
            payments=(_pay(3, 10000),),
        ),
        {1: 3100, 2: 3100, 3: 1900, 4: 1900},
    ),
    # CC-47c — combined alcohol lines (200 + 200 = 400) rounded ONCE: A 134, B 133, C 133.
    (
        _expense(
            4000,
            participations=(
                _p(1, ate=True, drank=True),
                _p(2, ate=True, drank=True),
                _p(3, ate=True, drank=True),
            ),
            alcohol_lines=(_item(200, 1), _item(200, 1)),
            payments=(_pay(1, 4000),),
        ),
        # food 3600/3 = 1200 each; alcohol 400/3 -> 134/133/133.
        {1: 1334, 2: 1333, 3: 1333},
    ),
    # CC-60 — overlay x alcohol-set crossing: dependent eats only, payer drinks only.
    (
        _expense(
            6000,
            participations=(
                _p(1, ate=False, drank=True),  # Женя (payer) drinks only
                _p(2, ate=True, drank=False),  # Галя (->Женя) eats only
                _p(3, ate=True, drank=True),  # Толя
            ),
            alcohol_lines=(_item(2000, 1),),
            payments=(_pay(3, 6000),),
        ),
        # food 4000 over {2,3} -> 2000 each; alcohol 2000 over {1,3} -> 1000 each.
        {1: 1000, 2: 2000, 3: 3000},
    ),
]

_ALCOHOL_IDS = [
    "cc07_byvolume_drinkers_ne_eaters",
    "cc08_byitem_penny_on_lowest_id_drinker",
    "cc13_drinker_did_not_eat",
    "cc49b_neither_ate_nor_drank_zero",
    "cc10_alcohol_equals_total_food_zero",
    "cc46b_alcohol_equals_total_with_remainder",
    "cc40_empty_eater_set_alcohol_only",
    "cc12_everyone_drank_equals_split_even_alcohol",
    "cc48_everyone_drank_both_components_remainder",
    "cc43_both_components_remainder_same_id",
    "cc14_byvolume_half_litre",
    "cc45b_byvolume_fractional_cent_round_half_up",
    "cc47b_byvolume_float_trap_integer_math",
    "cc15_multiple_alcohol_lines_summed",
    "cc47c_combined_lines_round_once",
    "cc60_overlay_alcohol_set_crossing_per_individual",
]


@pytest.mark.parametrize(("expense", "expected"), _ALCOHOL_CASES, ids=_ALCOHOL_IDS)
def test_alcohol_subsplit_catalog(expense: ExpenseInput, expected: dict[int, int]) -> None:
    """§3.2: food over eaters + alcohol over drinkers, rounded independently, summed per person."""
    shares = split_expense(expense)
    assert shares == expected
    assert sum(shares.values()) == expense.total_minor  # INV-1 / INV-2 (components sum to total)


def test_cc46c_byvolume_equals_byitem_for_same_resolved_amount() -> None:
    """CC-46c: same alcohol component entered by-volume vs by-item -> byte-identical shares."""
    parts = (_p(1, ate=True, drank=True), _p(2, ate=True, drank=True), _p(3, ate=True))
    by_volume = _expense(
        9000, participations=parts, alcohol_lines=(_vol(1000, D(2)),), payments=(_pay(1, 9000),)
    )
    by_item = _expense(
        9000, participations=parts, alcohol_lines=(_item(1000, 2),), payments=(_pay(1, 9000),)
    )
    shares_volume = split_expense(by_volume)
    shares_item = split_expense(by_item)
    assert shares_volume == shares_item == {1: 3334, 2: 3333, 3: 2333}  # INV-6: entry mode neutral


# =========================================================================== #
# §3.3 Participation & roll-up (payer overlay). Each row drives
# compute_expense_breakdown and asserts the EXACT per-payer BALANCE map (Σ==0,
# INV-4) plus, where the catalog pins it, the per-payer CHARGE (roll-up node).
# (expense, overlay, expected_balance, expected_charge | None)
# =========================================================================== #

_OvRow = tuple[ExpenseInput, PayerOverlay, dict[int, int], dict[int, int] | None]

_OVERLAY_CASES: list[_OvRow] = [
    # CC-01 — 250 eaten by 5 of 6, paid by lone eater Тимофей(5); couples roll up.
    (
        _expense(
            25000,
            participations=(
                _p(1),  # Женя
                _p(2),  # Галя ->1
                _p(3),  # Толя
                _p(4),  # Вика ->3
                _p(5),  # Тимофей
                _p(6, ate=False),  # Юля ->5 opted out
            ),
            payments=(_pay(5, 25000),),
        ),
        _ov((2, 1), (4, 3), (6, 5)),
        {1: -10000, 3: -10000, 5: 20000},
        {1: 10000, 3: 10000, 5: 5000},
    ),
    # CC-18 — payer Женя(1) did not eat; pure creditor. Eaters Толя/Вика/Тимофей self-settled.
    (
        _expense(
            9000,
            participations=(_p(1, ate=False), _p(3), _p(4), _p(5)),
            payments=(_pay(1, 9000),),
        ),
        _ov(),
        {1: 9000, 3: -3000, 4: -3000, 5: -3000},
        None,
    ),
    # CC-19 — dependent Галя(2->1) eats, payer Женя(1) does not; share rolls to absent Женя.
    (
        _expense(
            6000,
            participations=(_p(2), _p(3), _p(4)),  # Галя, Толя, Вика(->3)
            payments=(_pay(3, 6000),),
        ),
        _ov((2, 1), (4, 3)),
        {1: -2000, 3: 2000},
        {1: 2000, 3: 4000},
    ),
    # CC-20 — payer Женя(1) eats, dependent Галя(2->1) opts out; only his own share on node.
    (
        _expense(
            5000,
            participations=(_p(1), _p(3), _p(2, ate=False)),
            payments=(_pay(3, 5000),),
        ),
        _ov((2, 1)),
        {1: -2500, 3: 2500},
        {1: 2500, 3: 2500},
    ),
    # CC-21 — everyone-for-themselves (identity overlay): roll-up is identity.
    (
        _expense(10000, participations=(_p(1), _p(2), _p(3), _p(4)), payments=(_pay(1, 10000),)),
        _ov(),
        {1: 7500, 2: -2500, 3: -2500, 4: -2500},
        {1: 2500, 2: 2500, 3: 2500, 4: 2500},
    ),
    # CC-22 — family of 4 (C1,C2,C3 -> P=1), solo X(5) pays. Node 1 aggregates 4 shares.
    (
        _expense(
            10000,
            participations=(_p(1), _p(2), _p(3), _p(4), _p(5)),
            payments=(_pay(5, 10000),),
        ),
        _ov((2, 1), (3, 1), (4, 1)),
        {1: -8000, 5: 8000},
        {1: 8000, 5: 2000},
    ),
    # CC-24 — couple double-weight + remainder; penny at INDIVIDUAL level rolls into node 6667.
    (
        _expense(10000, participations=(_p(1), _p(2), _p(3)), payments=(_pay(3, 10000),)),
        _ov((2, 1)),
        {1: -6667, 3: 6667},
        {1: 6667, 3: 3333},
    ),
    # CC-56 — two dependents (1,2 -> P) both eat & both get a cent; BOTH cents stack on node P.
    (
        _expense(
            10007,
            participations=(_p(1), _p(2), _p(3), _p(4), _p(5)),
            payments=(_pay(3, 10007),),
        ),
        _ov((1, 100), (2, 100)),  # P = id 100
        {100: -4004, 3: 8006, 4: -2001, 5: -2001},
        {100: 4004, 3: 2001, 4: 2001, 5: 2001},
    ),
    # CC-57 — settled_by target P(100) neither participates nor pays; materializes via dependent.
    (
        _expense(
            9000,
            participations=(_p(1), _p(3), _p(4)),  # C(1->100), Толя(3), Вика(4)
            payments=(_pay(3, 9000),),
        ),
        _ov((1, 100)),
        {100: -3000, 3: 6000, 4: -3000},
        {100: 3000, 3: 3000, 4: 3000},
    ),
    # CC-58 — payer Женя(1) eats AND pays, co-eating dependent Галя(2->1); no self-edge.
    (
        _expense(9000, participations=(_p(1), _p(2), _p(3)), payments=(_pay(1, 9000),)),
        _ov((2, 1)),
        {1: 3000, 3: -3000},
        {1: 6000, 3: 3000},
    ),
    # CC-59 — cross-couple partial participation; Женя & Вика eat, spouses opt out; Тимофей pays.
    (
        _expense(
            8000,
            participations=(
                _p(1),  # Женя eats
                _p(2, ate=False),  # Галя ->1 opts out
                _p(3, ate=False),  # Толя ->self opts out
                _p(4),  # Вика ->3 eats
                _p(5, ate=False),  # Тимофей pays, did not eat
            ),
            payments=(_pay(5, 8000),),
        ),
        _ov((2, 1), (4, 3)),
        {1: -4000, 3: -4000, 5: 8000},
        {1: 4000, 3: 4000, 5: 0},
    ),
]

_OVERLAY_IDS = [
    "cc01_canonical_250_eaten_by_5_of_6",
    "cc18_payer_not_participant_pure_creditor",
    "cc19_dependent_eats_payer_absent",
    "cc20_payer_eats_dependent_opts_out",
    "cc21_everyone_for_themselves_identity",
    "cc22_family_of_4_one_payer",
    "cc24_couple_double_weight_remainder",
    "cc56_two_dependents_both_cents_stack",
    "cc57_absent_settled_by_target_materializes",
    "cc58_payer_eats_and_pays_co_dependent",
    "cc59_cross_couple_partial_participation",
]


@pytest.mark.parametrize(
    ("expense", "overlay", "expected_balance", "expected_charge"),
    _OVERLAY_CASES,
    ids=_OVERLAY_IDS,
)
def test_payer_overlay_catalog(
    expense: ExpenseInput,
    overlay: PayerOverlay,
    expected_balance: dict[int, int],
    expected_charge: dict[int, int] | None,
) -> None:
    """§3.3: per-individual penny BEFORE roll-up; the node is a plain sum (never re-rounded)."""
    breakdown = compute_expense_breakdown(expense, overlay)
    assert dict(breakdown.per_payer_balance) == expected_balance
    assert sum(b for _, b in breakdown.per_payer_balance) == 0  # INV-4
    if expected_charge is not None:
        assert dict(breakdown.per_payer_charge) == expected_charge


def test_cc23_overlay_snapshot_does_not_rewrite_history() -> None:
    """CC-23: each expense uses its OWN per-expense overlay snapshot; later config never rewrites.

    E1 was created when Галя(2).settled_by = Женя(1). A later config flips Галя to self-settle.
    Recomputing E1 under its ORIGINAL snapshot still rolls Галя's 2000 to Женя; the new config
    only governs expenses created AFTER it (here a second snapshot for a hypothetical E2).
    """
    e1 = _expense(6000, participations=(_p(2), _p(3), _p(4)), payments=(_pay(3, 6000),))
    snapshot_at_creation = _ov((2, 1), (4, 3))  # Галя -> Женя at E1's creation
    later_config = _ov((4, 3))  # Галя now self-settles (id 2 absent -> resolves to herself)

    charge_historical = _charge(e1, snapshot_at_creation)
    charge_under_new = _charge(e1, later_config)

    # Under E1's own snapshot Галя's share rolls to Женя (node 1 carries 2000).
    assert charge_historical == {1: 2000, 3: 4000}
    # The new config would put Галя's share on herself — but it must NOT govern the historical E1.
    assert charge_under_new == {2: 2000, 3: 4000}
    assert charge_historical != charge_under_new  # the snapshot is decisive (history frozen)


# =========================================================================== #
# §3.4 Multi-payer — per-payer balances (Σ==0). Driven through
# compute_expense_breakdown. (expense, expected_balance)
# =========================================================================== #

_MultiRow = tuple[ExpenseInput, dict[int, int]]

_MULTIPAYER_CASES: list[_MultiRow] = [
    # CC-16 — two payers split one bill; single debtor.
    (
        _expense(
            10000,
            is_food=False,
            participations=(_p(1), _p(2), _p(3)),
            payments=(_pay(1, 6000), _pay(2, 4000)),
        ),
        {1: 2666, 2: 667, 3: -3333},
    ),
    # CC-30 — sole eater == sole payer -> net 0.
    (
        _expense(2500, is_food=False, participations=(_p(1),), payments=(_pay(1, 2500),)),
        {1: 0},
    ),
    # CC-31 — composite multi-payer + couple + alcohol (overlay applied below).
    # handled separately because it needs an overlay; see test_cc31 below.
    # CC-61 — one payer participates (nets 0), one is a non-participating creditor.
    (
        _expense(
            12000,
            is_food=False,
            participations=(_p(1), _p(2), _p(3), _p(9, ate=False)),
            payments=(_pay(9, 8000), _pay(1, 4000)),
        ),
        {9: 8000, 1: 0, 2: -4000, 3: -4000},
    ),
    # CC-62 — payer paid LESS than own share -> still a net debtor.
    (
        _expense(
            9000,
            is_food=False,
            participations=(_p(1), _p(2), _p(3)),
            payments=(_pay(1, 1000), _pay(2, 8000)),
        ),
        {1: -2000, 2: 5000, 3: -3000},
    ),
    # CC-63 — duplicate payer lines aggregate per payer before netting.
    (
        _expense(
            10000,
            is_food=False,
            participations=(_p(1), _p(2)),
            payments=(_pay(1, 3000), _pay(1, 2000), _pay(2, 5000)),
        ),
        {1: 0, 2: 0},
    ),
    # CC-64 — single payer prepays indivisible bill; owed exactly 6667 (not 6668).
    (
        _expense(
            10001,
            is_food=False,
            participations=(_p(1), _p(2), _p(3)),
            payments=(_pay(1, 10001),),
        ),
        {1: 6667, 2: -3334, 3: -3333},
    ),
]

_MULTIPAYER_IDS = [
    "cc16_two_payers_one_bill",
    "cc30_self_expense_nets_zero",
    "cc61_participating_payer_nets_zero",
    "cc62_paid_less_than_share_still_debtor",
    "cc63_duplicate_payer_lines_aggregate",
    "cc64_single_payer_indivisible_owed_6667",
]


@pytest.mark.parametrize(("expense", "expected"), _MULTIPAYER_CASES, ids=_MULTIPAYER_IDS)
def test_multipayer_catalog(expense: ExpenseInput, expected: dict[int, int]) -> None:
    """§3.4: payments aggregate per payer; balance = paid − charge over the UNION of keys (Σ==0)."""
    balances = _balances(expense, _ov())
    assert balances == expected
    assert sum(balances.values()) == 0  # INV-4


def test_cc31_composite_multipayer_couple_alcohol() -> None:
    """CC-31: bill 20000 (alcohol 3000), couple 2->1, payments {1:12000,3:8000} -> exact bal."""
    e = _expense(
        20000,
        is_food=True,
        participations=(
            _p(1, ate=True, drank=True),  # Женя
            _p(2, ate=True, drank=False),  # Галя (->1) did not drink
            _p(3, ate=True, drank=True),  # Толя
            _p(4, ate=True, drank=True),  # Тимофей
        ),
        alcohol_lines=(_item(3000, 1),),
        payments=(_pay(1, 12000), _pay(3, 8000)),
    )
    balances = _balances(e, _ov((2, 1)))
    assert balances == {1: 2500, 3: 2750, 4: -5250}
    assert sum(balances.values()) == 0  # INV-4 / INV-2 / INV-3 composite


# =========================================================================== #
# §3.5 Netting & settlement (pairwise-from-ledger NET). Each row is a list of
# ACTIVE (expense, overlay) pairs driven through compute_balances; assert the
# EXACT edge map and the aggregate balances. CC-32 follows the canonical CC-50
# per-expense summation (see module docstring + Wave-3 deviation note).
# (ledger, expected_balances, expected_edge_map, forbidden_pairs)
# =========================================================================== #


def _eq(total: int, eaters: tuple[int, ...], payer: int) -> tuple[ExpenseInput, PayerOverlay]:
    """A non-food equal-split expense over ``eaters`` fully paid by ``payer`` (self-settled)."""
    return (
        _expense(
            total,
            is_food=False,
            participations=tuple(_p(pid) for pid in eaters),
            payments=(_pay(payer, total),),
        ),
        _ov(),
    )


_NetRow = tuple[
    list[tuple[ExpenseInput, PayerOverlay]],
    dict[int, int],
    dict[tuple[int, int], int],
    list[frozenset[int]],
]

_NETTING_CASES: list[_NetRow] = [
    # CC-02 — two days cancel one pair to 0; Толя owes Женя 100 AND Тимофей 100.
    (
        [_eq(30000, (1, 2, 3), 1), _eq(30000, (1, 2, 3), 3)],
        {1: 10000, 2: -20000, 3: 10000},
        {(2, 1): 10000, (2, 3): 10000},
        [frozenset((1, 3))],  # Женя<->Тимофей nets to 0 -> no edge
    ),
    # CC-32 — three-way partial netting via CANONICAL per-expense summation (CC-50 rule).
    # Catalog "expected" used aggregate-net ({B->A 1500, C->A 3900}); CC-50 forbids that path,
    # so B<->C surfaces as a real edge (they transacted in E2). Aggregate balances unchanged.
    (
        [_eq(9000, (1, 2, 3), 1), _eq(3000, (2, 3), 2), _eq(1200, (1, 3), 3)],
        {1: 5400, 2: -1500, 3: -3900},
        {(2, 1): 3000, (3, 1): 2400, (3, 2): 1500},
        [],  # all transacting pairs are real; nothing forbidden
    ),
    # CC-50 — chained debt: B owes A AND C owes B; NEVER an A<->C edge (the canonical guard).
    (
        [_eq(10000, (1, 2), 1), _eq(10000, (2, 3), 2)],
        {1: 5000, 2: 0, 3: -5000},
        {(2, 1): 5000, (3, 2): 5000},
        [frozenset((1, 3))],  # A and C never transacted -> no edge
    ),
    # CC-66 — opposing debts partially net to ONE residual; larger debtor (B) stays debtor.
    (
        [_eq(10000, (1, 2), 1), _eq(6000, (1, 2), 2)],
        {1: 2000, 2: -2000},
        {(2, 1): 2000},
        [],
    ),
]

_NETTING_IDS = [
    "cc02_two_day_cancel_one_pair",
    "cc32_three_way_partial_per_expense_summation",
    "cc50_chained_debt_no_a_c_edge",
    "cc66_partial_net_keeps_larger_debtor",
]


@pytest.mark.parametrize(
    ("ledger", "expected_balances", "expected_edges", "forbidden_pairs"),
    _NETTING_CASES,
    ids=_NETTING_IDS,
)
def test_netting_catalog(
    ledger: list[tuple[ExpenseInput, PayerOverlay]],
    expected_balances: dict[int, int],
    expected_edges: dict[tuple[int, int], int],
    forbidden_pairs: list[frozenset[int]],
) -> None:
    """§3.5: pairwise-from-ledger NET — sum signed DIRECT obligations per pair (CC-50 canonical)."""
    balances, edges = compute_balances(ledger)
    assert balances == expected_balances
    assert sum(balances.values()) == 0  # INV-4
    assert _edge_map(edges) == expected_edges
    for pair in forbidden_pairs:
        assert pair not in _pairs(edges)  # INV-5 / CC-50: no invented edge
    # INV-5: at most one antisymmetric edge per unordered pair.
    assert len(_pairs(edges)) == len(edges)


def test_cc65_pure_creditor_across_many_expenses() -> None:
    """CC-65: P(1) funds every expense -> every edge points TO P; sign stable under order."""
    e1 = (
        _expense(6000, is_food=False, participations=(_p(2), _p(3)), payments=(_pay(1, 6000),)),
        _ov(),
    )
    e2 = (
        _expense(
            9000, is_food=False, participations=(_p(2), _p(3), _p(4)), payments=(_pay(1, 9000),)
        ),
        _ov(),
    )
    balances, edges = compute_balances([e1, e2])
    assert balances == {1: 15000, 2: -6000, 3: -6000, 4: -3000}  # sum 0
    assert _edge_map(edges) == {(2, 1): 6000, (3, 1): 6000, (4, 1): 3000}
    assert all(e.creditor_payer_id == 1 for e in edges)  # P has no outgoing edge
    # INV-6: shuffling expense order yields identical balances and edges.
    rev_balances, rev_edges = compute_balances([e2, e1])
    assert rev_balances == balances
    assert _edge_map(rev_edges) == _edge_map(edges)


# =========================================================================== #
# §3.6 Audit & soft-delete — recompute over the ACTIVE subset (soft-delete is
# set-membership; the engine reads no status flag). CC-36's audit-immutability
# is a Phase-2 concern; the ENGINE-side check is "deleted entry contributes 0 =
# excluded from the active set" (INV-8). Each test computes balances over the
# active subset the caller passes.
# =========================================================================== #


def test_cc25_softdelete_excluded_entry_contributes_zero() -> None:
    """CC-25: delete E1 -> active {E2}: Толя +30, Тимофей -30; E1 contributes 0 (INV-8)."""
    e1 = _eq(10000, (2, 3), 1)  # Женя(1) pays, eaters Толя(2),Тимофей(3)
    e2 = (
        _expense(6000, is_food=False, participations=(_p(2), _p(3)), payments=(_pay(2, 6000),)),
        _ov(),
    )
    active, edges = compute_balances([e2])  # caller drops E1 (soft-delete = set-membership)
    assert active == {2: 3000, 3: -3000}
    assert _edge_map(edges) == {(3, 2): 3000}
    both, _ = compute_balances([e1, e2])  # with E1 present the picture differs
    assert both == {1: 10000, 2: -2000, 3: -8000}


def test_cc26_edit_as_supersede_reflects_only_new_version() -> None:
    """CC-26: edit = soft-delete old + create new; active {E1'} reflects only the new total."""
    e1_prime = (
        _expense(12000, is_food=False, participations=(_p(2),), payments=(_pay(1, 12000),)),
        _ov(),
    )
    balances, edges = compute_balances([e1_prime])
    assert balances == {1: 12000, 2: -12000}  # 120.00, NOT 220.00 (old E1 contributes 0)
    assert _edge_map(edges) == {(2, 1): 12000}


def test_cc28_full_recompute_equals_incremental() -> None:
    """CC-28: after create/delete/create, recompute over active {E2,E3} == catalog (INV-7)."""
    e2 = (
        _expense(5000, is_food=False, participations=(_p(3),), payments=(_pay(2, 5000),)),
        _ov(),
    )
    e3 = (
        _expense(3000, is_food=False, participations=(_p(1),), payments=(_pay(3, 3000),)),
        _ov(),
    )
    balances, _ = compute_balances([e2, e3])  # E1 deleted -> absent
    assert balances == {2: 5000, 3: -2000, 1: -3000}
    assert sum(balances.values()) == 0  # INV-4


def test_cc67_softdelete_reopens_a_previously_netted_pair() -> None:
    """CC-67: CC-02 setup, delete E1 -> Женя<->Тимофей pair re-opens (no longer 0)."""
    e1 = _eq(30000, (1, 2, 3), 1)
    e2 = _eq(30000, (1, 2, 3), 3)
    _, before = compute_balances([e1, e2])
    assert frozenset((1, 3)) not in _pairs(before)  # netted to 0 while both active
    balances, edges = compute_balances([e2])  # delete E1
    assert balances == {1: -10000, 2: -10000, 3: 20000}
    assert _edge_map(edges) == {(1, 3): 10000, (2, 3): 10000}
    assert frozenset((1, 3)) in _pairs(edges)  # the pair re-opened


def test_cc68_undelete_restores_exact_balances_after_intervening_expense() -> None:
    """CC-68: un-delete E1 with an intervening E2 -> byte-identical to never-deleting (INV-7/8)."""
    e1 = (
        _expense(10000, is_food=False, participations=(_p(2),), payments=(_pay(1, 10000),)),
        _ov(),
    )
    e2 = (
        _expense(4000, is_food=False, participations=(_p(3),), payments=(_pay(2, 4000),)),
        _ov(),
    )
    balances, _ = compute_balances([e1, e2])  # E1 un-deleted -> both active
    assert balances == {1: 10000, 2: -6000, 3: -4000}  # sum 0


def test_cc69_softdelete_multipayer_zeroes_all_payers() -> None:
    """CC-69: delete a MULTI-PAYER expense -> both its payers' credits vanish (INV-8)."""
    e1 = (
        _expense(
            10000,
            is_food=False,
            participations=(_p(1), _p(2), _p(3)),
            payments=(_pay(1, 6000), _pay(2, 4000)),
        ),
        _ov(),
    )
    e2 = (
        _expense(3000, is_food=False, participations=(_p(3), _p(1)), payments=(_pay(3, 3000),)),
        _ov(),
    )
    both, _ = compute_balances([e1, e2])
    assert both == {1: 1166, 2: 667, 3: -1833}
    balances, edges = compute_balances([e2])  # delete the multi-payer E1
    assert balances == {3: 1500, 1: -1500}  # both Женя's +2666 and Толя's +667 gone
    assert _edge_map(edges) == {(1, 3): 1500}


def test_cc70_edit_changing_participant_set_recomputes_cleanly() -> None:
    """CC-70: edit drops a participant -> recompute over {E1'}; old 30/30/30 split is gone."""
    e1_prime = (
        _expense(9000, is_food=False, participations=(_p(2), _p(3)), payments=(_pay(1, 9000),)),
        _ov(),
    )
    balances, edges = compute_balances([e1_prime])
    assert balances == {1: 9000, 2: -4500, 3: -4500}  # 45/45, not the old 30/30/30
    assert _edge_map(edges) == {(2, 1): 4500, (3, 1): 4500}


def test_cc71_sigma_zero_in_deleted_state_and_redisable_idempotent() -> None:
    """CC-71: Σ==0 in the deleted state; re-disable (same active set) is idempotent (INV-4/8)."""
    e1 = (
        _expense(5000, is_food=False, participations=(_p(1), _p(2)), payments=(_pay(1, 5000),)),
        _ov(),
    )
    e2 = (
        _expense(5000, is_food=False, participations=(_p(2), _p(1)), payments=(_pay(2, 5000),)),
        _ov(),
    )
    both, _ = compute_balances([e1, e2])
    assert both == {1: 0, 2: 0}  # netted flat
    once, _ = compute_balances([e2])  # delete E1
    assert once == {2: 2500, 1: -2500}
    assert sum(once.values()) == 0  # INV-4 in the deleted state
    twice, _ = compute_balances([e2])  # re-disable an already-absent E1 -> idempotent
    assert twice == once


# =========================================================================== #
# §3.7 Participation / category edges & non-food category.
# =========================================================================== #


def test_cc39_excursion_category_skips_alcohol_path() -> None:
    """CC-39: a non-food (Excursion) category does a plain equal split (no alcohol path)."""
    e = _expense(
        17500,
        is_food=False,
        participations=(_p(1), _p(2), _p(3), _p(4), _p(5), _p(6, ate=False)),
        # an alcohol line is IGNORED on a non-food expense (is_food=False -> component 0).
        alcohol_lines=(_item(9999, 1),),
        payments=(_pay(3, 17500),),
    )
    overlay = _ov((2, 1), (4, 3), (6, 5))  # couples: Галя->Женя, Вика->Толя, Юля->Тимофей
    breakdown = compute_expense_breakdown(e, overlay)
    assert dict(breakdown.per_individual) == {1: 3500, 2: 3500, 3: 3500, 4: 3500, 5: 3500, 6: 0}
    assert dict(breakdown.per_payer_balance) == {1: -7000, 3: 10500, 5: -3500}
    assert sum(b for _, b in breakdown.per_payer_balance) == 0  # INV-4


def test_cc38_money_serializes_as_exact_strings() -> None:
    """CC-38: integer minor units convert to exact decimal STRINGS (no float at the API edge)."""
    from domain import from_minor

    assert str(from_minor(3333, 2)) == "33.33"
    assert str(from_minor(5250, 2)) == "52.50"
    assert str(from_minor(1, 2)) == "0.01"
    assert str(from_minor(25000, 2)) == "250.00"
    # Reconstructed sum of string shares equals the total string exactly.
    shares = [from_minor(3334, 2), from_minor(3333, 2), from_minor(3333, 2)]
    assert sum(shares) == from_minor(10000, 2)


# =========================================================================== #
# Validation rejects — each asserts pytest.raises(DomainValidationError) AND
# exc.value.code == the catalog's code. (expense, expected_code).
# CC-09/CC-11/CC-17/CC-34/CC-46/CC-51/CC-52/CC-53/CC-72.
# =========================================================================== #

_RejectRow = tuple[ExpenseInput, str]

_REJECTION_CASES: list[_RejectRow] = [
    # CC-46 — negative total rejected.
    (
        _expense(
            -10000,
            participations=(_p(1), _p(2), _p(3)),
            payments=(_pay(1, -10000),),
        ),
        NEGATIVE_TOTAL,
    ),
    # CC-09 — resolved alcohol > 0 with NO drinker.
    (
        _expense(
            5000,
            participations=(_p(1), _p(2), _p(3), _p(4)),
            alcohol_lines=(_item(1000, 1),),
            payments=(_pay(1, 5000),),
        ),
        ALCOHOL_REQUIRES_DRINKER,
    ),
    # CC-11 — resolved alcohol (5000) > total (4000).
    (
        _expense(
            4000,
            participations=(_p(1, ate=True, drank=True), _p(2, ate=True, drank=True)),
            alcohol_lines=(_item(5000, 1),),
            payments=(_pay(1, 4000),),
        ),
        ALCOHOL_EXCEEDS_TOTAL,
    ),
    # CC-17 — payments under the total.
    (
        _expense(
            10000,
            participations=(_p(1), _p(2)),
            payments=(_pay(1, 6000), _pay(2, 3000)),
        ),
        PAYMENTS_SUM_MISMATCH,
    ),
    # CC-51 — payments over the total.
    (
        _expense(
            10000,
            participations=(_p(1), _p(2)),
            payments=(_pay(1, 7000), _pay(2, 5000)),
        ),
        PAYMENTS_SUM_MISMATCH,
    ),
    # CC-52 — positive total with an empty payment set.
    (
        _expense(5000, participations=(_p(1), _p(2), _p(3)), payments=()),
        PAYMENTS_SUM_MISMATCH,
    ),
    # CC-53 — negative payment line that still sums to total.
    (
        _expense(
            10000,
            participations=(_p(1), _p(2)),
            payments=(_pay(1, 12000), _pay(2, -2000)),
        ),
        PAYMENT_AMOUNT_NOT_POSITIVE,
    ),
    # CC-53 variant — zero payment line that still sums to total.
    (
        _expense(
            10000,
            participations=(_p(1), _p(2)),
            payments=(_pay(1, 10000), _pay(2, 0)),
        ),
        PAYMENT_AMOUNT_NOT_POSITIVE,
    ),
    # CC-34 — positive total with NO participants at all.
    (
        _expense(5000, participations=(), payments=(_pay(1, 5000),)),
        NO_PARTICIPANTS,
    ),
    # CC-72 — rows exist but all toggled off (resolved eaters empty), food > 0.
    (
        _expense(
            5000,
            participations=(
                _p(1, ate=False),
                _p(2, ate=False),
                _p(3, ate=False),
                _p(4, ate=False),
            ),
            payments=(_pay(1, 5000),),
        ),
        FOOD_REQUIRES_EATER,
    ),
]

_REJECTION_IDS = [
    "cc46_negative_total",
    "cc09_alcohol_positive_no_drinker",
    "cc11_alcohol_exceeds_total",
    "cc17_payments_underpayment",
    "cc51_payments_overpayment",
    "cc52_positive_total_empty_payments",
    "cc53_negative_payment_line",
    "cc53_zero_payment_line",
    "cc34_positive_total_no_participants",
    "cc72_everyone_toggled_off_food_positive",
]


@pytest.mark.parametrize(("expense", "expected_code"), _REJECTION_CASES, ids=_REJECTION_IDS)
def test_validation_rejection_catalog(expense: ExpenseInput, expected_code: str) -> None:
    """Validation rejects (reject, don't absorb): assert both the exception AND the exact code."""
    with pytest.raises(DomainValidationError) as exc:
        split_expense(expense)
    assert exc.value.code == expected_code


# =========================================================================== #
# Benign cluster — pins exactly where guards do NOT fire (CC-49 / CC-10 boundary).
# =========================================================================== #


def test_cc49_resolved_zero_alcohol_line_is_benign() -> None:
    """CC-49: an alcohol line resolving to 0 (count=0) over empty drinkers is benign (no reject)."""
    e = _expense(
        4000,
        participations=(_p(1), _p(2), _p(3), _p(4)),
        alcohol_lines=(_item(1000, 0),),  # count 0 -> resolved component 0
        payments=(_pay(1, 4000),),
    )
    shares = split_expense(e)  # must NOT raise
    assert shares == {1: 1000, 2: 1000, 3: 1000, 4: 1000}
    assert sum(shares.values()) == 4000


def test_cc10_boundary_alcohol_equals_total_accepted() -> None:
    """CC-10/CC-11 boundary: alcohol == total is ALLOWED (food = 0), the first rejected is +1."""
    e = _expense(
        4000,
        participations=(_p(1, ate=True, drank=True), _p(2, ate=True, drank=True)),
        alcohol_lines=(_item(4000, 1),),
        payments=(_pay(1, 4000),),
    )
    shares = split_expense(e)
    assert shares == {1: 2000, 2: 2000}
    assert sum(shares.values()) == 4000
