"""A2 settlement-sign pinning — THE #1 settlement bug (Pitfall 2 / 03-RESEARCH A2).

A settlement "X paid Y amount Z" must REDUCE what X owes Y. In the per-payer balance
convention (positive = is owed, negative = owes), X's position improves by +Z and Y's worsens
by -Z. ``compute_trip_balances`` folds settlements as ``{from_payer: +amt, to_payer: -amt}``
maps post-engine (the engine has NO settlement input — a 2-payer/2-party ExpenseInput is the
ambiguous shape the engine rejects), then re-nets via ``net_balances``.

These fixtures PIN the sign before it becomes locked behavior:

* a settlement of the EXACT outstanding amount CLEARS the pairwise edge (debt gone), and
* OVER-settling FLIPS the edge (the over-payer is now the creditor).

Getting the sign backwards would make settling GROW the debt or settle the wrong party. All
assertions run unmarked on sqlite-fast (a correctness check is never gated behind
``@pytest.mark.postgres``).
"""

from decimal import Decimal

import pytest

from apps.expenses import services
from apps.expenses.models import Settlement
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


def _trip_where_a_owes_b(amount="30.00"):
    """Build a trip where payer A owes payer B exactly ``amount`` via one expense.

    B pays the whole bill for {A, B} split equally, so A owes B half. We size the bill so A's
    debt equals ``amount`` (bill = 2 * amount, split 2 ways).
    Returns ``(owner, trip, A, B)``.
    """
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    category = Category.objects.create(trip=trip, name="Food", supports_alcohol=False)
    a = Person.objects.create(trip=trip, display_name="A")
    b = Person.objects.create(trip=trip, display_name="B")

    bill = Decimal(amount) * 2  # split equally over {A, B} -> each owes `amount`
    services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-05-31",
        total=bill,
        participations=[
            {"person": a.id, "ate": True, "drank": False},
            {"person": b.id, "ate": True, "drank": False},
        ],
        alcohol=[],
        payments=[{"payer": b.id, "amount": bill}],  # B fronts the whole bill
    )
    return owner, trip, a, b


def test_exact_settlement_clears_the_edge():
    """A owes B 30; record "A paid B 30"; the A<->B edge DISAPPEARS (debt cleared)."""
    owner, trip, a, b = _trip_where_a_owes_b("30.00")

    # Sanity: before any settlement, A owes B 30.
    before = services.compute_trip_balances(trip)
    assert before["edges"] == [{"debtor": a.id, "creditor": b.id, "amount": "30.00"}]

    # A pays B exactly 30 (from_payer=A improves A's position by +30).
    Settlement.objects.create(
        trip=trip, from_payer=a, to_payer=b, amount=Decimal("30.00"),
        date="2026-05-31", created_by=owner,
    )

    after = services.compute_trip_balances(trip)
    assert after["edges"] == []  # the debt is fully cleared — NO residual edge


def test_over_settlement_flips_the_edge():
    """A owes B 30; record "A paid B 35"; the edge FLIPS — B now owes A 5."""
    owner, trip, a, b = _trip_where_a_owes_b("30.00")

    Settlement.objects.create(
        trip=trip, from_payer=a, to_payer=b, amount=Decimal("35.00"),
        date="2026-05-31", created_by=owner,
    )

    after = services.compute_trip_balances(trip)
    # Over-settling by 5 flips the edge: B is now the debtor, A the creditor.
    assert after["edges"] == [{"debtor": b.id, "creditor": a.id, "amount": "5.00"}]


def test_partial_settlement_reduces_the_edge():
    """A owes B 30; record "A paid B 10"; the edge SHRINKS to A owes B 20 (same direction)."""
    owner, trip, a, b = _trip_where_a_owes_b("30.00")

    Settlement.objects.create(
        trip=trip, from_payer=a, to_payer=b, amount=Decimal("10.00"),
        date="2026-05-31", created_by=owner,
    )

    after = services.compute_trip_balances(trip)
    assert after["edges"] == [{"debtor": a.id, "creditor": b.id, "amount": "20.00"}]


def test_disabled_settlement_does_not_reduce_the_edge():
    """A disabled settlement contributes 0 — the full debt re-opens (settlements are soft-
    deletable + only the ACTIVE set is folded)."""
    owner, trip, a, b = _trip_where_a_owes_b("30.00")
    settlement = Settlement.objects.create(
        trip=trip, from_payer=a, to_payer=b, amount=Decimal("30.00"),
        date="2026-05-31", created_by=owner,
    )
    # With the settlement active, the edge is cleared.
    assert services.compute_trip_balances(trip)["edges"] == []

    # Soft-delete the settlement -> it contributes 0; the original debt re-opens.
    from apps.audit.services import disable

    disable(settlement, actor=owner, reason="entered by mistake")
    reopened = services.compute_trip_balances(trip)
    assert reopened["edges"] == [{"debtor": a.id, "creditor": b.id, "amount": "30.00"}]
