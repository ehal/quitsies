"""Regression fixtures for the MON-1 and MON-2 code-review findings.

MON-1 (correctness, high): a payment made by a DEPENDENT (a person whose ``settled_by``
points at another) must be credited to their settling payer node — payments are resolved
through the SAME per-expense overlay as the charge roll-up. Before the fix, ``_aggregate_payments``
keyed on the raw payer id while charges keyed on ``overlay.resolve(...)``, so the flagship
"3 couples, one spouse pays for the pair" case produced wrong who-owes-whom edges (a spouse
appearing to owe their own partner) and an ordinary "each spouse pays their half" expense even
tripped ``AMBIGUOUS_MULTI_PAYER_NETTING``.

MON-2 (correctness, medium): ``apply_rounding`` is the canonical division primitive and must
never SILENTLY fail to conserve the total. Ideal shares that do not sum into ``[total - n, total]``
(remainder < 0 or > n) are rejected with ``IDEAL_SHARES_MISMATCH`` instead of under/over-distributing.
"""

from __future__ import annotations

from decimal import Decimal

import pytest
from domain.errors import IDEAL_SHARES_MISMATCH, DomainValidationError
from domain.money import apply_rounding
from domain.orchestrators import compute_balances, compute_expense_breakdown
from domain.types import (
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
)


def _part(person_id: int) -> ParticipationInput:
    return ParticipationInput(person_id=person_id, ate=True, drank=False)


def _pay(payer_person_id: int, amount_minor: int) -> PaymentInput:
    return PaymentInput(payer_person_id=payer_person_id, amount_minor=amount_minor)


# Two married couples: 1 pays for 2 (2->1), 3 pays for 4 (4->3). The flagship payer structure.
_TWO_COUPLES = PayerOverlay(settled_by=((2, 1), (4, 3)))


# --------------------------------------------------------------------------- #
# MON-1 (a) — a DEPENDENT pays the whole bill -> credit rolls onto their payer node
# --------------------------------------------------------------------------- #


def test_mon1_dependent_pays_whole_bill_credits_settling_payer() -> None:
    """Person 2 (a dependent of 1) pays the entire 10000 bill all four ate.

    Charges roll up to nodes 1 and 3 (5000 each). Person 2's 10000 payment must credit node 1
    (their payer), NOT person 2 as a standalone node. Correct result: node 1 is owed 5000 by
    node 3 — NOT person 1 owing their own spouse.
    """
    e = ExpenseInput(
        total_minor=10000,
        is_food=False,
        participations=(_part(1), _part(2), _part(3), _part(4)),
        alcohol_lines=(),
        payments=(_pay(2, 10000),),
    )
    balances = dict(compute_expense_breakdown(e, _TWO_COUPLES).per_payer_balance)
    assert balances == {1: 5000, 3: -5000}
    assert sum(balances.values()) == 0  # INV-4

    _accum, edges = compute_balances([(e, _TWO_COUPLES)])
    assert len(edges) == 1
    edge = edges[0]
    assert (edge.debtor_payer_id, edge.creditor_payer_id, edge.amount_minor) == (3, 1, 5000)


# --------------------------------------------------------------------------- #
# MON-1 (b) — each spouse pays their couple's half -> couples self-settle, no ambiguity
# --------------------------------------------------------------------------- #


def test_mon1_each_spouse_pays_half_self_settles_no_ambiguity() -> None:
    """Dependents 2 and 4 each pay 5000 (their couple's half) — a perfectly ordinary expense.

    Before MON-1 this tripped AMBIGUOUS_MULTI_PAYER_NETTING (2 creditors + 2 debtors). After:
    each payment resolves to its payer node, so both couples net to exactly zero — no edges.
    """
    e = ExpenseInput(
        total_minor=10000,
        is_food=False,
        participations=(_part(1), _part(2), _part(3), _part(4)),
        alcohol_lines=(),
        payments=(_pay(2, 5000), _pay(4, 5000)),
    )
    balances = dict(compute_expense_breakdown(e, _TWO_COUPLES).per_payer_balance)
    assert balances == {1: 0, 3: 0}
    assert sum(balances.values()) == 0  # INV-4

    _accum, edges = compute_balances([(e, _TWO_COUPLES)])
    assert edges == []


# --------------------------------------------------------------------------- #
# MON-2 — apply_rounding rejects ideal shares that cannot conserve the total
# --------------------------------------------------------------------------- #


def test_mon2_apply_rounding_rejects_non_conserving_ideal_shares() -> None:
    """Ideal shares summing to 2 cannot distribute a total of 10 (remainder 8 > n=2)."""
    with pytest.raises(DomainValidationError) as exc:
        apply_rounding({1: Decimal("1"), 2: Decimal("1")}, 10)
    assert exc.value.code == IDEAL_SHARES_MISMATCH


def test_mon2_apply_rounding_rejects_over_summing_ideal_shares() -> None:
    """Ideal shares summing to 20 cannot distribute a total of 10 (remainder -10 < 0)."""
    with pytest.raises(DomainValidationError) as exc:
        apply_rounding({1: Decimal("10"), 2: Decimal("10")}, 10)
    assert exc.value.code == IDEAL_SHARES_MISMATCH


def test_mon2_apply_rounding_still_conserves_a_valid_equal_split() -> None:
    """The valid contract is unchanged: an equal split of 10 over 3 still sums to 10."""
    out = apply_rounding(
        {1: Decimal(10) / 3, 2: Decimal(10) / 3, 3: Decimal(10) / 3}, 10
    )
    assert sum(out.values()) == 10
    assert out == {1: 4, 2: 3, 3: 3}  # largest-remainder, person_id ASC tie-break
