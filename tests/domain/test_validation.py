"""Validation-guard fixtures for ``domain.split.split_expense`` (CORNER-CASES §1.7).

Invalid arithmetic input must raise ``DomainValidationError`` carrying the EXACT stable
``code`` (the service layer maps each code to HTTP 400 without string-matching the message).
Each rejection fixture asserts BOTH ``pytest.raises(DomainValidationError)`` AND
``exc.value.code == <constant>``.

The benign cluster pins exactly where guards do NOT fire:

* **CC-49** — an alcohol line resolving to 0 (count=0) over empty drinkers is benign (the
  ``alcohol>0 requires a drinker`` guard keys off the RESOLVED component, not raw line inputs).
* **CC-55** — a zero-total expense with participants and a 0 (or absent) payment is accepted
  as a valid no-op (the participant guard checks ``total > 0``, not ``>= 0``).
"""

from __future__ import annotations

from decimal import Decimal

import pytest
from domain.errors import (
    ALCOHOL_EXCEEDS_TOTAL,
    ALCOHOL_LINE_INVALID,
    ALCOHOL_REQUIRES_DRINKER,
    FOOD_REQUIRES_EATER,
    NEGATIVE_TOTAL,
    NO_PARTICIPANTS,
    PAYMENT_AMOUNT_NOT_POSITIVE,
    PAYMENTS_SUM_MISMATCH,
    DomainValidationError,
)
from domain.split import split_expense
from domain.types import (
    AlcoholLineInput,
    AlcoholMode,
    ExpenseInput,
    ParticipationInput,
    PaymentInput,
)

D = Decimal
P = ParticipationInput


# --------------------------------------------------------------------------- #
# Rejections (reject, don't absorb) — each asserts the EXACT .code
# --------------------------------------------------------------------------- #


def test_cc46_negative_total_rejected() -> None:
    """CC-46: total < 0 -> NEGATIVE_TOTAL (refunds are a v2 separate-entry concern)."""
    e = ExpenseInput(
        total_minor=-10000,
        is_food=True,
        participations=(P(1, True, False), P(2, True, False), P(3, True, False)),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=1, amount_minor=-10000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == NEGATIVE_TOTAL


def test_cc09_alcohol_positive_but_no_drinker_rejected() -> None:
    """CC-09: resolved alcohol component > 0 with empty drinker set -> ALCOHOL_REQUIRES_DRINKER."""
    e = ExpenseInput(
        total_minor=5000,
        is_food=True,
        participations=(
            P(1, True, False),
            P(2, True, False),
            P(3, True, False),
            P(4, True, False),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=1000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=5000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == ALCOHOL_REQUIRES_DRINKER


def test_cc11_alcohol_exceeds_total_rejected() -> None:
    """CC-11: resolved alcohol (5000) > total (4000) -> ALCOHOL_EXCEEDS_TOTAL (food < 0)."""
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(P(1, True, True), P(2, True, True)),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=5000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == ALCOHOL_EXCEEDS_TOTAL


def test_cc10_boundary_alcohol_equals_total_is_accepted() -> None:
    """CC-10/CC-11 boundary: alcohol == total is ALLOWED (food = 0); not rejected."""
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(P(1, True, True), P(2, True, True)),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=4000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    shares = split_expense(e)  # must NOT raise
    assert shares == {1: 2000, 2: 2000}
    assert sum(shares.values()) == 4000


def test_cc11_boundary_alcohol_total_plus_one_is_first_rejected() -> None:
    """CC-11 boundary: alcohol == total + 1 is the FIRST rejected value -> ALCOHOL_EXCEEDS_TOTAL."""
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(P(1, True, True), P(2, True, True)),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=4001, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == ALCOHOL_EXCEEDS_TOTAL


def test_cc17_payments_underpayment_rejected() -> None:
    """CC-17: sum(payments) 9000 != total 10000 -> PAYMENTS_SUM_MISMATCH."""
    e = ExpenseInput(
        total_minor=10000,
        is_food=True,
        participations=(P(1, True, False), P(2, True, False)),
        alcohol_lines=(),
        payments=(
            PaymentInput(payer_person_id=1, amount_minor=6000),
            PaymentInput(payer_person_id=2, amount_minor=3000),
        ),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == PAYMENTS_SUM_MISMATCH


def test_cc51_payments_overpayment_rejected() -> None:
    """CC-51: sum(payments) 12000 != total 10000 -> PAYMENTS_SUM_MISMATCH (symmetric with CC-17)."""
    e = ExpenseInput(
        total_minor=10000,
        is_food=True,
        participations=(P(1, True, False), P(2, True, False)),
        alcohol_lines=(),
        payments=(
            PaymentInput(payer_person_id=1, amount_minor=7000),
            PaymentInput(payer_person_id=2, amount_minor=5000),
        ),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == PAYMENTS_SUM_MISMATCH


def test_cc52_positive_total_with_empty_payments_rejected() -> None:
    """CC-52: positive total but no payment rows -> PAYMENTS_SUM_MISMATCH (sum 0 != total)."""
    e = ExpenseInput(
        total_minor=5000,
        is_food=True,
        participations=(P(1, True, False), P(2, True, False), P(3, True, False)),
        alcohol_lines=(),
        payments=(),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == PAYMENTS_SUM_MISMATCH


def test_cc53_negative_payment_line_rejected_even_when_sum_matches() -> None:
    """CC-53: a negative payment line (A 12000, B -2000, sum 10000) -> PAYMENT_AMOUNT_NOT_POSITIVE.

    The INV-3 sum check is necessary but NOT sufficient; per-line sign must also be enforced.
    """
    e = ExpenseInput(
        total_minor=10000,
        is_food=True,
        participations=(P(1, True, False), P(2, True, False)),
        alcohol_lines=(),
        payments=(
            PaymentInput(payer_person_id=1, amount_minor=12000),
            PaymentInput(payer_person_id=2, amount_minor=-2000),
        ),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == PAYMENT_AMOUNT_NOT_POSITIVE


def test_cc53_zero_payment_line_rejected_even_when_sum_matches() -> None:
    """CC-53: a zero payment line (A 10000, B 0, sum 10000) -> PAYMENT_AMOUNT_NOT_POSITIVE."""
    e = ExpenseInput(
        total_minor=10000,
        is_food=True,
        participations=(P(1, True, False), P(2, True, False)),
        alcohol_lines=(),
        payments=(
            PaymentInput(payer_person_id=1, amount_minor=10000),
            PaymentInput(payer_person_id=2, amount_minor=0),
        ),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == PAYMENT_AMOUNT_NOT_POSITIVE


def test_cc34_positive_total_no_participants_rejected() -> None:
    """CC-34: positive total but no participants at all -> NO_PARTICIPANTS (resolved set empty)."""
    e = ExpenseInput(
        total_minor=5000,
        is_food=True,
        participations=(),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=1, amount_minor=5000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == NO_PARTICIPANTS


def test_cc72_everyone_toggled_off_with_positive_food_rejected() -> None:
    """CC-72: rows exist but all ate=false (resolved eaters empty), food>0 -> FOOD_REQUIRES_EATER.

    Validation evaluates the RESOLVED eater set, not len(participations) > 0.
    """
    e = ExpenseInput(
        total_minor=5000,
        is_food=True,
        participations=(
            P(1, False, False),
            P(2, False, False),
            P(3, False, False),
            P(4, False, False),
        ),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=1, amount_minor=5000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == FOOD_REQUIRES_EATER


# --------------------------------------------------------------------------- #
# CR-03 / WR-02 — negative or non-integral alcohol line is rejected, not absorbed
# --------------------------------------------------------------------------- #


def test_cr03_negative_by_volume_unit_price_rejected() -> None:
    """CR-03: a negative by-volume unit price would resolve to a negative component.

    Without the guard, alcohol = -1000, food = total - (-1000) = 5000 > the 4000 bill, with
    negative alcohol shares — INV-2 and "no negative shares" (CC-11 / §1.7) both violated.
    The line is rejected with ALCOHOL_LINE_INVALID.
    """
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(P(1, True, True), P(2, True, True)),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_VOLUME, unit_price_minor=1000, qty=D("-1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == ALCOHOL_LINE_INVALID


def test_cr03_negative_by_volume_qty_rejected() -> None:
    """CR-03: a negative by-volume quantity also resolves to a negative component -> reject."""
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(P(1, True, True), P(2, True, True)),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_VOLUME, unit_price_minor=-1000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == ALCOHOL_LINE_INVALID


def test_cr03_negative_by_item_price_rejected() -> None:
    """CR-03: a negative by-item price (the exact REVIEW repro shape) is rejected."""
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(P(1, True, True), P(2, True, True)),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=-1000, qty=D("1")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == ALCOHOL_LINE_INVALID


def test_wr02_by_item_fractional_qty_rejected() -> None:
    """WR-02: a by-item count of 2.9 must NOT silently truncate to 2 -> ALCOHOL_LINE_INVALID.

    A by-item quantity is a whole count of shots/bottles; a fractional value is malformed
    input and a silent int() truncation is a money-determining-quantity corruption.
    """
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(P(1, True, True), P(2, True, True)),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=1000, qty=D("2.9")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == ALCOHOL_LINE_INVALID


def test_cr03_zero_price_zero_qty_lines_remain_benign() -> None:
    """CR-03 boundary: a 0-price / 0-qty line is NON-negative, so it stays benign (CC-49).

    The new guard rejects only strictly-negative inputs; a line resolving to 0 over an empty
    drinker set must still be accepted (the resolved-component guard governs — CC-49).
    """
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(
            P(1, True, False),
            P(2, True, False),
            P(3, True, False),
            P(4, True, False),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=0, qty=D("3")),
            AlcoholLineInput(mode=AlcoholMode.BY_VOLUME, unit_price_minor=1000, qty=D("0")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    shares = split_expense(e)  # must NOT raise
    assert shares == {1: 1000, 2: 1000, 3: 1000, 4: 1000}
    assert sum(shares.values()) == 4000


# --------------------------------------------------------------------------- #
# Benign cluster — pins exactly where guards do NOT fire
# --------------------------------------------------------------------------- #


def test_cc49_resolved_zero_alcohol_line_is_benign() -> None:
    """CC-49: an alcohol line resolving to 0 (count=0) over empty drinkers is benign — no reject.

    Contrast CC-09 (alcohol 1000 > 0, empty drinkers -> reject). The guard keys off the
    RESOLVED component (0 here), so food = 4000 splits over the 4 eaters.
    """
    e = ExpenseInput(
        total_minor=4000,
        is_food=True,
        participations=(
            P(1, True, False),
            P(2, True, False),
            P(3, True, False),
            P(4, True, False),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=1000, qty=D("0")),
        ),
        payments=(PaymentInput(payer_person_id=1, amount_minor=4000),),
    )
    shares = split_expense(e)  # must NOT raise
    assert shares == {1: 1000, 2: 1000, 3: 1000, 4: 1000}
    assert sum(shares.values()) == 4000


def test_cc55_zero_total_with_participants_accepted_as_no_op() -> None:
    """CC-55: total 0 with participants and a 0 payment -> all-zero shares (guard checks total>0).

    A 0.00 expense (comped dish / free walking tour) is an accepted, audit-logged no-op.
    """
    e = ExpenseInput(
        total_minor=0,
        is_food=True,
        participations=(P(1, True, False), P(2, True, False), P(3, True, False)),
        alcohol_lines=(),
        payments=(),
    )
    shares = split_expense(e)  # must NOT raise
    assert shares == {1: 0, 2: 0, 3: 0}
    assert sum(shares.values()) == 0


def test_cc55_zero_total_with_explicit_zero_payment_rejected_as_non_positive() -> None:
    """CC-55 variant: a zero total with an EXPLICIT 0 payment line is still a non-positive line.

    The benign no-op path is the EMPTY payment set (CC-55 proper). An explicit 0-amount payment
    line violates the per-line ``> 0`` guard regardless of total — pin the distinction.
    """
    e = ExpenseInput(
        total_minor=0,
        is_food=True,
        participations=(P(1, True, False),),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=1, amount_minor=0),),
    )
    with pytest.raises(DomainValidationError) as exc:
        split_expense(e)
    assert exc.value.code == PAYMENT_AMOUNT_NOT_POSITIVE
