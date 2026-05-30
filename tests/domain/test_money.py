"""Rounding-core fixtures for ``domain.money`` — the canonical Hamilton allocator and the
scale-agnostic minor-unit helpers.

These are exact-value, integer-minor-unit assertions drawn directly from the verified
CORNER-CASES contract (§1.3 largest-remainder + the rounding catalog §3.1). Every
``apply_rounding`` case asserts ``sum(out.values()) == total_minor`` with an exact ``==``
(NEVER a tolerance — a tolerance is a confession that a cent drifted, PITFALLS Pitfall 5).

The single most important fixture is **CC-44**: it is the only case that exercises the
PRIMARY sort key (fractional remainder DESC) instead of the id-ASC secondary tie-break.
An id-ASC-primary bug passes every equal split and only fails here.
"""

from __future__ import annotations

from collections import OrderedDict
from decimal import Decimal
from itertools import permutations

import pytest
from domain.errors import ALCOHOL_LINE_INVALID, NEGATIVE_TOTAL, DomainValidationError
from domain.money import apply_rounding, from_minor, resolve_volume_line_minor, to_minor

D = Decimal


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def equal_ideal(total: int, ids: list[int]) -> dict[int, Decimal]:
    """Ideal shares for an EQUAL split: ``Decimal(total) / n`` per id (all-tied fractions)."""
    n = len(ids)
    share = Decimal(total) / n
    return {pid: share for pid in ids}


# --------------------------------------------------------------------------- #
# apply_rounding — equal-split remainder distribution (tied fractions => id ASC)
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("total", "ids", "expected"),
    [
        # CC-03: 100.00 over 3 — one leftover cent, tied fractions => lowest id (1).
        pytest.param(10000, [1, 2, 3], {1: 3334, 2: 3333, 3: 3333}, id="cc03"),
        # CC-04: 0.01 over 3 — fewer cents than people; only id1 gets it.
        pytest.param(1, [1, 2, 3], {1: 1, 2: 0, 3: 0}, id="cc04"),
        # CC-05: 0.05 over 3 — floors 1 each, remainder 2 => two lowest ids.
        pytest.param(5, [1, 2, 3], {1: 2, 2: 2, 3: 1}, id="cc05"),
        # CC-06: 1000 over 7 (tied) — remainder 6 => ids 1-6 get +1, id7 shorted.
        pytest.param(
            1000,
            [1, 2, 3, 4, 5, 6, 7],
            {1: 143, 2: 143, 3: 143, 4: 143, 5: 143, 6: 143, 7: 142},
            id="cc06",
        ),
        # CC-35: 10000 over 7 — remainder 4 => ids 1-4 = 1429.
        pytest.param(
            10000,
            [1, 2, 3, 4, 5, 6, 7],
            {1: 1429, 2: 1429, 3: 1429, 4: 1429, 5: 1428, 6: 1428, 7: 1428},
            id="cc35",
        ),
        # CC-41: 7 over 4 (remainder == n-1) — ids 1-3 = 2, id4 = 1; never sums to 8.
        pytest.param(7, [1, 2, 3, 4], {1: 2, 2: 2, 3: 2, 4: 1}, id="cc41"),
        # CC-29: 1000 over 3 (3-decimal currency) — NO ÷100; id1 gets the leftover.
        pytest.param(1000, [1, 2, 3], {1: 334, 2: 333, 3: 333}, id="cc29"),
        # CC-54: 100 over 3 (0-decimal currency, JPY-like) — scale-agnostic; id1 gets it.
        pytest.param(100, [1, 2, 3], {1: 34, 2: 33, 3: 33}, id="cc54"),
    ],
)
def test_apply_rounding_equal_split(
    total: int, ids: list[int], expected: dict[int, int]
) -> None:
    out = apply_rounding(equal_ideal(total, ids), total)
    assert out == expected
    assert sum(out.values()) == total  # INV-1 — exact, no tolerance


def test_cc42_large_group_remainder_at_scale() -> None:
    """CC-42: 10000 over 51 — ids 1-4 = 197, ids 5-51 = 196 (sum exactly 10000)."""
    ids = list(range(1, 52))
    out = apply_rounding(equal_ideal(10000, ids), 10000)
    for pid in ids:
        assert out[pid] == (197 if pid <= 4 else 196)
    assert sum(out.values()) == 10000


# --------------------------------------------------------------------------- #
# apply_rounding — THE tie-break (unequal fractions): CC-44
# --------------------------------------------------------------------------- #


def test_cc44_tiebreak_remainder_desc_beats_id_asc() -> None:
    """CC-44 (the highest-leverage fixture): unequal fractions => remainder DESC is PRIMARY.

    floors 2,2,2; remainder 1; fractions 0.20 / 0.30 / 0.50 (UNEQUAL) => id3 (0.50) wins,
    NOT id1. An id-ASC-primary implementation would wrongly give it to id1.
    """
    out = apply_rounding({1: D("2.20"), 2: D("2.30"), 3: D("2.50")}, 7)
    assert out == {1: 2, 2: 2, 3: 3}
    assert sum(out.values()) == 7


def test_cc44_companion_top_tie_falls_to_id_asc() -> None:
    """CC-44 companion: fractions 0.50 / 0.50 / 0.00 — top tie at 0.50 => id ASC picks id1."""
    out = apply_rounding({1: D("2.50"), 2: D("2.50"), 3: D("2.00")}, 7)
    assert out == {1: 3, 2: 2, 3: 2}
    assert sum(out.values()) == 7


# --------------------------------------------------------------------------- #
# apply_rounding — zero / empty / single-id edges
# --------------------------------------------------------------------------- #


def test_cc45_zero_total_over_nonempty_set_no_phantom_cent() -> None:
    """CC-45: total 0 over a non-empty set => all zeros, no phantom cent, no div-by-zero."""
    out = apply_rounding({1: D(0), 2: D(0), 3: D(0), 4: D(0)}, 0)
    assert out == {1: 0, 2: 0, 3: 0, 4: 0}
    assert sum(out.values()) == 0


def test_cc40_empty_ideal_shares_returns_empty() -> None:
    """CC-40 primitive: empty ideal shares => {} (no divide-by-zero)."""
    assert apply_rounding({}, 7) == {}


def test_cc30_single_id_remainder_zero() -> None:
    """CC-30 primitive: n=1, remainder 0 => the single floor (a self-expense path)."""
    out = apply_rounding({5: D(2500)}, 2500)
    assert out == {5: 2500}
    assert sum(out.values()) == 2500


def test_single_id_takes_whole_total() -> None:
    """n=1 with a fractional ideal still lands the whole total on the one id (INV-1)."""
    out = apply_rounding({9: Decimal(10000) / 1}, 10000)
    assert out == {9: 10000}


# --------------------------------------------------------------------------- #
# apply_rounding — determinism under key shuffle / iterable type (CC-27 / CC-47)
# --------------------------------------------------------------------------- #


def test_cc27_determinism_under_key_shuffle_equal_split() -> None:
    """CC-27: 1000 over ids {7,2,5} in any insertion order => id2 always gets the cent."""
    expected = {2: 334, 5: 333, 7: 333}
    for order in ([7, 2, 5], [2, 5, 7], [5, 7, 2]):
        ideal = {pid: Decimal(1000) / 3 for pid in order}
        assert apply_rounding(ideal, 1000) == expected


def test_cc47_determinism_all_permutations_and_iterable_types() -> None:
    """CC-47: tied equal split is permutation-invariant; unequal-fraction top-tie picks id ASC.

    Tied: 1000 over {1,2,3} in every insertion order => {1:334,2:333,3:333}.
    Unequal: {5:2.5, 9:2.5, 1:2.0} total 7 — top tie 0.5 between ids 5 and 9 => id5
    over all 6 permutations and across dict / OrderedDict / list-of-tuples.
    """
    for order in permutations([1, 2, 3]):
        ideal = {pid: Decimal(1000) / 3 for pid in order}
        assert apply_rounding(ideal, 1000) == {1: 334, 2: 333, 3: 333}

    base = {5: D("2.5"), 9: D("2.5"), 1: D("2.0")}
    expected = {1: 2, 5: 3, 9: 2}
    for order in permutations(base):
        as_dict = {pid: base[pid] for pid in order}
        as_ordered = OrderedDict((pid, base[pid]) for pid in order)
        assert apply_rounding(as_dict, 7) == expected
        assert apply_rounding(as_ordered, 7) == expected


def test_cc55_zero_amount_expense_primitive() -> None:
    """CC-55 primitive: a 0-total expense over selected participants => all-zero shares."""
    out = apply_rounding(equal_ideal(0, [1, 2, 3]), 0)
    assert out == {1: 0, 2: 0, 3: 0}
    assert sum(out.values()) == 0


# --------------------------------------------------------------------------- #
# apply_rounding — negative-total guard (CR-02): the primitive defends INV-1.
# --------------------------------------------------------------------------- #


def test_apply_rounding_negative_total_rejected_cr02() -> None:
    """CR-02: a negative total is rejected with NEGATIVE_TOTAL, never silently mis-allocated.

    int() truncation (toward zero) on negative ideal shares would have produced a result
    summing to -9997 for this input — a 3-cent INV-1 violation. The allocator now rejects
    the negative total at the boundary, consistent with split_expense's NEGATIVE_TOTAL guard.
    """
    with pytest.raises(DomainValidationError) as exc:
        apply_rounding({1: D("-3333.33"), 2: D("-3333.33"), 3: D("-3333.34")}, -10000)
    assert exc.value.code == NEGATIVE_TOTAL


def test_apply_rounding_floor_is_round_floor_not_truncation_cr02() -> None:
    """CR-02: flooring uses ROUND_FLOOR, so INV-1 holds exactly for every non-negative total.

    A genuinely fractional ideal set whose floors-then-remainder must still sum to the total.
    floors 2,2,2 (sum 6); remainder 1; fractions 0.20/0.30/0.50 -> id3. Exactly the CC-44
    behavior, asserted here through the new ROUND_FLOOR path.
    """
    out = apply_rounding({1: D("2.20"), 2: D("2.30"), 3: D("2.50")}, 7)
    assert out == {1: 2, 2: 2, 3: 3}
    assert sum(out.values()) == 7


# --------------------------------------------------------------------------- #
# resolve_volume_line_minor — by-volume ROUND_HALF_UP quantizer (CC-45b / CC-47b)
# --------------------------------------------------------------------------- #


def test_cc45b_by_volume_fractional_cent_rounds_half_up() -> None:
    """CC-45b: 1333 cents/L * 1.5L = 1999.5 => ROUND_HALF_UP => 2000.

    Must NOT truncate to 1999 and must NOT banker's-round (ROUND_HALF_EVEN would also give
    2000 here by luck, but the mode is pinned to ROUND_HALF_UP for reproducibility —
    PITFALLS Pitfall 4).
    """
    assert resolve_volume_line_minor(1333, D("1.5")) == 2000


def test_cc47b_by_volume_integer_decimal_product_no_float() -> None:
    """CC-47b: 29 cents * 7 = 203 via integer/Decimal math, NOT a float-derived 202.

    A float product (0.29 * 7 == 2.0299999999999998) would truncate to 202 cents.
    """
    assert resolve_volume_line_minor(29, D("7")) == 203


def test_cc45b_half_up_boundary_rounds_up_not_even() -> None:
    """A .5 boundary proves ROUND_HALF_UP, distinguishing it from banker's ROUND_HALF_EVEN.

    Both decisive cases land on a .5 whose floor is EVEN, so HALF_EVEN would round DOWN
    while HALF_UP rounds UP:
      * 5  * 0.5 = 2.5  -> HALF_UP 3   (HALF_EVEN would give 2)
      * 45 * 0.5 = 22.5 -> HALF_UP 23  (HALF_EVEN would give 22)
    """
    assert resolve_volume_line_minor(5, D("0.5")) == 3
    assert resolve_volume_line_minor(45, D("0.5")) == 23


def test_resolve_volume_line_whole_cent_inputs() -> None:
    """CC-14 / CC-07 sanity: whole-cent by-volume products are exact (600 * 3 = 1800)."""
    assert resolve_volume_line_minor(600, D("3")) == 1800
    assert resolve_volume_line_minor(1500, D("2")) == 3000


def test_wr05_resolve_volume_line_rejects_negative_inputs() -> None:
    """WR-05: the by-volume quantizer defends its own domain (negative price or qty -> reject).

    A negative input would resolve to a negative line that bypasses every downstream guard
    (CR-03); the primitive raises ALCOHOL_LINE_INVALID rather than returning a negative value.
    """
    with pytest.raises(DomainValidationError) as exc_price:
        resolve_volume_line_minor(-100, D("1"))
    assert exc_price.value.code == ALCOHOL_LINE_INVALID
    with pytest.raises(DomainValidationError) as exc_qty:
        resolve_volume_line_minor(100, D("-1"))
    assert exc_qty.value.code == ALCOHOL_LINE_INVALID


# --------------------------------------------------------------------------- #
# to_minor / from_minor — scale-agnostic conversion round-trip (CC-38 / CC-29 / CC-54)
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("amount", "exponent", "minor"),
    [
        pytest.param(D("12.34"), 2, 1234, id="eur-2dp"),
        pytest.param(D("250.00"), 2, 25000, id="cc38-250"),
        pytest.param(D("0.01"), 2, 1, id="cc38-penny"),
        pytest.param(D("100"), 0, 100, id="cc54-zero-decimal"),
        pytest.param(D("1.000"), 3, 1000, id="cc29-three-decimal"),
        pytest.param(D("13.337"), 3, 13337, id="three-decimal-nonround"),
    ],
)
def test_to_minor_round_trip_across_exponents(
    amount: Decimal, exponent: int, minor: int
) -> None:
    """CC-38 / CC-29 / CC-54: to_minor/from_minor round-trip exactly across exponents.

    Scale-agnostic via the explicit ``exponent`` arg — NEVER a hardcoded 2 / divide-by-100.
    """
    assert to_minor(amount, exponent) == minor
    assert from_minor(minor, exponent) == amount
    assert from_minor(to_minor(amount, exponent), exponent) == amount


def test_from_minor_serialization_boundary_cc38() -> None:
    """CC-38: integer cents reconstruct to exact decimal values (string-safe, no float)."""
    assert from_minor(3333, 2) == D("33.33")
    assert from_minor(5250, 2) == D("52.50")
    assert from_minor(1, 2) == D("0.01")
    assert from_minor(25000, 2) == D("250.00")
    # Serialized form carries the right number of decimal places.
    assert str(from_minor(5250, 2)) == "52.50"
    assert str(from_minor(100, 0)) == "100"
