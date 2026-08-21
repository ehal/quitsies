"""Per-expense breakdown fixtures for ``domain.orchestrators.compute_expense_breakdown``.

``compute_expense_breakdown`` composes the Wave-2 primitives into the per-expense pipeline:
``split_expense`` (per-individual shares) -> ``roll_up_to_payers`` (per-payer charges) ->
per-payer balance = ``Σ(payments to that payer) − charge[payer]`` for ONE expense.

Every accepting fixture asserts ``Σ per-payer balances == 0`` (INV-4): money is conserved
because ``Σ paid == total == Σ charge``. Exact per-payer balances are drawn from the verified
contract (§1.6 balance model + §3.4 multi-payer):

* **CC-16** — two payers split one bill; single debtor; balances {1:+2666, 2:+667, 3:-3333}.
* **CC-30** — sole eater == sole payer -> balance 0, no debt.
* **CC-31** — composite (multi-payer + couple roll-up + alcohol) -> exact balances.
* **CC-61** — a participating payer who paid exactly his share nets to 0; the non-participating
  payer is a pure creditor.
* **CC-62** — a payer who paid LESS than his own share is still a net debtor.
* **CC-63** — duplicate payer lines for the same payer aggregate BEFORE netting.
* **CC-64** — a single payer prepays an indivisible bill; his own share carries a cent;
  owed == total − rounded share (exactly 6667, not 6668).
"""

from __future__ import annotations

from decimal import Decimal

import pytest
from domain.orchestrators import compute_balances, compute_expense_breakdown
from domain.types import (
    AlcoholLineInput,
    AlcoholMode,
    Edge,
    ExpenseBreakdown,
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
)

from domain import orchestrators


def _part(person_id: int, *, ate: bool = True, drank: bool = False) -> ParticipationInput:
    return ParticipationInput(person_id=person_id, ate=ate, drank=drank)


def _pay(payer_person_id: int, amount_minor: int) -> PaymentInput:
    return PaymentInput(payer_person_id=payer_person_id, amount_minor=amount_minor)


def _overlay(*pairs: tuple[int, int]) -> PayerOverlay:
    return PayerOverlay(settled_by=tuple(pairs))


def _balances(e: ExpenseInput, overlay: PayerOverlay) -> dict[int, int]:
    """Run the breakdown and return its per-payer balance map (the headline output)."""
    return dict(compute_expense_breakdown(e, overlay).per_payer_balance)


# --------------------------------------------------------------------------- #
# CC-16 — two payers split one supermarket bill (single debtor, unique)
# --------------------------------------------------------------------------- #


def test_cc16_two_payers_split_one_bill() -> None:
    """CC-16: payments {1:6000, 2:4000}, split over 1,2,3 -> {1:+2666, 2:+667, 3:-3333}."""
    e = ExpenseInput(
        total_minor=10000,
        is_food=False,
        participations=(_part(1), _part(2), _part(3)),
        alcohol_lines=(),
        payments=(_pay(1, 6000), _pay(2, 4000)),
    )
    balances = _balances(e, _overlay())
    # Shares 10000/3 -> {1:3334, 2:3333, 3:3333}; balance = paid − charge.
    assert balances == {1: 2666, 2: 667, 3: -3333}
    assert sum(balances.values()) == 0  # INV-4


# --------------------------------------------------------------------------- #
# CC-30 — single eater == single payer (self-expense, net zero)
# --------------------------------------------------------------------------- #


def test_cc30_sole_eater_is_sole_payer_nets_to_zero() -> None:
    """CC-30: Женя buys a 2500 souvenir alone and pays it -> balance 0, no edges."""
    e = ExpenseInput(
        total_minor=2500,
        is_food=False,
        participations=(_part(1),),
        alcohol_lines=(),
        payments=(_pay(1, 2500),),
    )
    balances = _balances(e, _overlay())
    assert balances == {1: 0}
    assert sum(balances.values()) == 0  # INV-4


# --------------------------------------------------------------------------- #
# CC-31 — composite: multi-payer + couple roll-up + alcohol sub-split
# --------------------------------------------------------------------------- #


def test_cc31_composite_multipayer_couple_alcohol() -> None:
    """CC-31: bill 20000 (alcohol 3000), couple 2->1, payments {1:12000, 2(=Толя):8000}.

    Per-individual: Женя 5250, Галя 4250, Толя 5250, Тимофей 5250. Roll-up to payer nodes
    (couple 2->1 means Галя settles under Женя=1): node 1 = 5250+4250 = 9500; Толя(3) 5250;
    Тимофей(4) 5250. Balances: Женя +2500, Толя +2750, Тимофей -5250.
    """
    e = ExpenseInput(
        total_minor=20000,
        is_food=True,
        # ids: Женя=1 (eat+drink), Галя=2 (eat only), Толя=3 (eat+drink), Тимофей=4 (eat+drink)
        participations=(
            _part(1, ate=True, drank=True),
            _part(2, ate=True, drank=False),
            _part(3, ate=True, drank=True),
            _part(4, ate=True, drank=True),
        ),
        alcohol_lines=(
            AlcoholLineInput(mode=AlcoholMode.BY_ITEM, unit_price_minor=3000, qty=Decimal(1)),
        ),
        payments=(_pay(1, 12000), _pay(3, 8000)),
    )
    overlay = _overlay((2, 1))  # Галя settles under Женя
    balances = _balances(e, overlay)
    assert balances == {1: 2500, 3: 2750, 4: -5250}
    assert sum(balances.values()) == 0  # INV-4


# --------------------------------------------------------------------------- #
# CC-61 — one payer participates, one is a pure (non-participating) creditor
# --------------------------------------------------------------------------- #


def test_cc61_participating_payer_nets_zero_nonparticipant_is_creditor() -> None:
    """CC-61: eaters A,B,C -> 4000 each; X ate=false. Payments X 8000, A 4000.

    A paid exactly his share -> 0 (no edge); X is a pure creditor +8000; B,C each -4000.
    """
    e = ExpenseInput(
        total_minor=12000,
        is_food=False,
        participations=(
            _part(1),  # A
            _part(2),  # B
            _part(3),  # C
            _part(9, ate=False),  # X ate nothing
        ),
        alcohol_lines=(),
        payments=(_pay(9, 8000), _pay(1, 4000)),
    )
    balances = _balances(e, _overlay())
    assert balances == {9: 8000, 1: 0, 2: -4000, 3: -4000}
    assert sum(balances.values()) == 0  # INV-4


# --------------------------------------------------------------------------- #
# CC-62 — payer paid LESS than his own share -> still a net debtor
# --------------------------------------------------------------------------- #


def test_cc62_payer_paid_less_than_own_share_is_still_debtor() -> None:
    """CC-62: eaters A,B,C -> 3000 each. Payments A 1000, B 8000 -> A -2000, B +5000, C -3000."""
    e = ExpenseInput(
        total_minor=9000,
        is_food=False,
        participations=(_part(1), _part(2), _part(3)),
        alcohol_lines=(),
        payments=(_pay(1, 1000), _pay(2, 8000)),
    )
    balances = _balances(e, _overlay())
    assert balances == {1: -2000, 2: 5000, 3: -3000}
    assert sum(balances.values()) == 0  # INV-4


# --------------------------------------------------------------------------- #
# CC-63 — duplicate payer lines aggregate per payer BEFORE netting
# --------------------------------------------------------------------------- #


def test_cc63_duplicate_payer_lines_aggregate_before_netting() -> None:
    """CC-63: payments [A 3000, A 2000, B 5000] -> A paid 5000; eaters A,B 5000 each -> all 0."""
    e = ExpenseInput(
        total_minor=10000,
        is_food=False,
        participations=(_part(1), _part(2)),
        alcohol_lines=(),
        payments=(_pay(1, 3000), _pay(1, 2000), _pay(2, 5000)),
    )
    balances = _balances(e, _overlay())
    assert balances == {1: 0, 2: 0}  # A's two lines summed to 5000 == his share
    assert sum(balances.values()) == 0  # INV-4


# --------------------------------------------------------------------------- #
# CC-64 — single payer prepays an indivisible bill; own share carries a cent
# --------------------------------------------------------------------------- #


def test_cc64_single_payer_indivisible_own_share_carries_cent() -> None:
    """CC-64: bill 10001, eaters A,B,C; A pays all. Shares 3334/3334/3333.

    A owed = 10001 − 3334 = 6667 (NOT 6668). B -3334, C -3333.
    """
    e = ExpenseInput(
        total_minor=10001,
        is_food=False,
        participations=(_part(1), _part(2), _part(3)),
        alcohol_lines=(),
        payments=(_pay(1, 10001),),
    )
    breakdown = compute_expense_breakdown(e, _overlay())
    balances = dict(breakdown.per_payer_balance)
    assert balances == {1: 6667, 2: -3334, 3: -3333}
    assert balances[1] == 6667  # owed exactly 6667, never 6668
    assert sum(balances.values()) == 0  # INV-4


# --------------------------------------------------------------------------- #
# Breakdown exposes the intermediate views (shares + charges), not just balances
# --------------------------------------------------------------------------- #


def test_breakdown_exposes_shares_and_charges() -> None:
    """The result exposes per_individual (from split) and per_payer_charge (from roll-up)."""
    e = ExpenseInput(
        total_minor=10000,
        is_food=False,
        participations=(_part(1), _part(2), _part(3)),
        alcohol_lines=(),
        payments=(_pay(1, 6000), _pay(2, 4000)),
    )
    b = compute_expense_breakdown(e, _overlay())
    assert dict(b.per_individual) == {1: 3334, 2: 3333, 3: 3333}  # INV-1: sums to 10000
    assert dict(b.per_payer_charge) == {1: 3334, 2: 3333, 3: 3333}  # identity overlay
    assert sum(dict(b.per_individual).values()) == e.total_minor  # INV-1


# --------------------------------------------------------------------------- #
# WR-01 — INV-4 / INV-5 conservation guards are explicit raises (survive `-O`),
#          not `assert`s. These force the guard via a non-conserving stub so the
#          load-bearing money-conservation check is proven to fire.
# --------------------------------------------------------------------------- #


def test_wr01_inv4_violation_raises_not_silently_passed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """WR-01: a non-conserving per-expense balance must raise (INV-4), not slip through under -O.

    The guard is unreachable on valid input (the fold always conserves), so we stub
    ``compute_expense_breakdown`` to return a balance whose Σ != 0 and assert the explicit
    raise fires — proving the conservation check is not an `assert` that `python -O` strips.
    """
    e = ExpenseInput(
        total_minor=10000,
        is_food=False,
        participations=(_part(1), _part(2)),
        alcohol_lines=(),
        payments=(_pay(1, 10000),),
    )

    def _broken_breakdown(_e: ExpenseInput, _o: PayerOverlay) -> ExpenseBreakdown:
        # Σ balances == 7 != 0 -> money not conserved.
        return ExpenseBreakdown(
            per_individual=((1, 10000),),
            per_payer_charge=((1, 10000),),
            per_payer_balance=((1, 7),),
        )

    monkeypatch.setattr(orchestrators, "compute_expense_breakdown", _broken_breakdown)
    with pytest.raises(AssertionError, match="INV-4"):
        compute_balances([(e, _overlay())])


def test_wr01_inv5_violation_raises_not_silently_passed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """WR-01: more than one edge per unordered pair must raise (INV-5), not slip through under -O.

    Stub ``net_balances`` to return two edges on the SAME unordered pair (1,2). The balance fold
    still conserves (the real breakdown runs), so INV-4 passes and we reach the INV-5 guard.
    """
    e = ExpenseInput(
        total_minor=10000,
        is_food=False,
        participations=(_part(1), _part(2)),
        alcohol_lines=(),
        payments=(_pay(1, 10000),),
    )

    def _duplicate_pair_edges(_balances: object) -> list[Edge]:
        return [
            Edge(debtor_payer_id=2, creditor_payer_id=1, amount_minor=5000),
            Edge(debtor_payer_id=1, creditor_payer_id=2, amount_minor=1),
        ]

    monkeypatch.setattr(orchestrators, "net_balances", _duplicate_pair_edges)
    with pytest.raises(AssertionError, match="INV-5"):
        compute_balances([(e, _overlay())])


# --------------------------------------------------------------------------- #
# per_payer_paid — the Σ(paid) half of the balance, exposed rather than discarded
# --------------------------------------------------------------------------- #
def test_per_payer_paid_is_keyed_by_RESOLVED_payer_node_not_by_who_handed_over_the_cash() -> None:
    """A dependent's payment belongs to the wallet it settles through.

    This is the field the expense card reads to say «заплатил €X» / «не платил». Keyed on the raw
    payment row it would say «не платил» under a wallet whose own balance says it is owed money —
    the card contradicting itself on the one screen whose job is showing the math.
    """
    # Галя (2) settles through Женя (1); Галя physically pays the whole 120.00 bill for four.
    e = ExpenseInput(
        total_minor=12000,
        is_food=True,
        participations=(
            ParticipationInput(1, ate=True, drank=False),
            ParticipationInput(2, ate=True, drank=False),
            ParticipationInput(3, ate=True, drank=False),
            ParticipationInput(4, ate=True, drank=False),
        ),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=2, amount_minor=12000),),
    )
    overlay = PayerOverlay(settled_by=((2, 1), (4, 3)))

    b = compute_expense_breakdown(e, overlay)
    paid = dict(b.per_payer_paid)

    # The money is credited to Женя's wallet, not to Галя as a node of her own.
    assert paid == {1: 12000}
    assert 2 not in paid
    # And it is exactly the term the signed balance subtracted the charge from.
    charge = dict(b.per_payer_charge)
    for payer, balance in b.per_payer_balance:
        assert balance == paid.get(payer, 0) - charge.get(payer, 0)


def test_per_payer_paid_sums_two_payments_from_the_same_wallet() -> None:
    """Both spouses paying is ONE wallet fronting the total, not two half-payers (CC-63)."""
    e = ExpenseInput(
        total_minor=15000,
        is_food=True,
        participations=(
            ParticipationInput(1, ate=True, drank=False),
            ParticipationInput(2, ate=True, drank=False),
        ),
        alcohol_lines=(),
        payments=(
            PaymentInput(payer_person_id=1, amount_minor=10000),
            PaymentInput(payer_person_id=2, amount_minor=5000),
        ),
    )
    overlay = PayerOverlay(settled_by=((2, 1),))

    assert dict(compute_expense_breakdown(e, overlay).per_payer_paid) == {1: 15000}


def test_per_payer_paid_is_empty_for_a_comped_bill_nobody_paid_for() -> None:
    """A €0.00 row has no payments, so no wallet fronted anything — an empty tuple, not a zero."""
    e = ExpenseInput(
        total_minor=0,
        is_food=True,
        participations=(ParticipationInput(1, ate=True, drank=False),),
        alcohol_lines=(),
        payments=(),
    )
    assert compute_expense_breakdown(e, PayerOverlay(settled_by=())).per_payer_paid == ()
