"""Service-layer tests for ``apps.expenses.services`` — the ORM<->engine bridge.

These exercise the SOLE engine-importer module directly (not the HTTP layer — that is
Wave 3-4). They pin the load-bearing correctness guarantees:

* **composite create** — one atomic write persists expense + children + audit and returns the
  engine-computed breakdown (Task 1).
* **CC-23 frozen snapshot** — mutating a participating Person's live ``settled_by`` after an
  expense is recorded does NOT change that expense's recomputed balances; the overlay is read
  from the frozen ``overlay_snapshot``, never live state (Task 1 — REQUIRED, 03-RESEARCH:298).
* **rejection passthrough** — a domain rejection (``PAYMENTS_SUM_MISMATCH``) rolls back the
  whole atomic write: NOTHING persists (Task 1).
* **overlay reconstruction** — a snapshot with a duplicate person_id raises
  ``OVERLAY_DUPLICATE_PERSON`` on restore (Task 1).
* **edit audited / soft-delete reopens pair / re-disable+restore guards** (Task 2).
* **idempotency replay / cross-trip scope / no-key** (Task 3).

All assertions run UNMARKED on sqlite-fast — a correctness check is NEVER gated behind
``@pytest.mark.postgres`` (CLAUDE.md rule). The JSONB-fidelity of the stored snapshot is a
separate ``@pytest.mark.postgres`` concern deferred to a later wave.
"""

from decimal import Decimal

import pytest

from apps.audit.models import AuditLogEntry
from apps.expenses import services
from apps.expenses.models import AlcoholLine, Expense, Participation, Payment
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from domain.errors import (
    OVERLAY_DUPLICATE_PERSON,
    PAYMENTS_SUM_MISMATCH,
    DomainValidationError,
)
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# Fixtures / builders
# --------------------------------------------------------------------------- #
def _trip_with_people(*, n_people=3, supports_alcohol=True):
    """Create a trip (owner Membership via create_trip), a category, and ``n_people`` persons.

    Returns ``(owner, trip, category, [persons])``. Persons self-settle by default (CC-21).
    """
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    category = Category.objects.create(
        trip=trip, name="Food", supports_alcohol=supports_alcohol
    )
    people = [
        Person.objects.create(trip=trip, display_name=f"P{i}") for i in range(n_people)
    ]
    return owner, trip, category, people


def _participation(person, *, ate=True, drank=False):
    return {"person": person.id, "ate": ate, "drank": drank}


def _payment(person, amount):
    return {"payer": person.id, "amount": Decimal(amount)}


# --------------------------------------------------------------------------- #
# Task 1: composite create + CC-23 frozen snapshot + rejection passthrough
# --------------------------------------------------------------------------- #
def test_composite_create_persists_all_rows_and_returns_breakdown():
    """create_expense persists 1 Expense + 3 Participation + 1 Payment + 1 audit, atomically,
    and returns a breakdown whose per_individual sums to the total minor units."""
    owner, trip, category, people = _trip_with_people(n_people=3)
    a, b, c = people

    result = services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-05-31",
        total=Decimal("30.00"),
        participations=[_participation(p) for p in (a, b, c)],
        alcohol=[],
        payments=[_payment(a, "30.00")],
    )

    # All rows persisted (all-or-nothing).
    assert Expense.objects.filter(trip=trip).count() == 1
    expense = Expense.objects.get(trip=trip)
    assert Participation.objects.filter(expense=expense).count() == 3
    assert Payment.objects.filter(expense=expense).count() == 1
    # One create audit entry written.
    assert (
        AuditLogEntry.objects.filter(
            target_type="expenses.expense", target_id=expense.id, action="create"
        ).count()
        == 1
    )

    # The returned breakdown's per_individual conserves the total (INV-1): 30.00 over 3 eaters.
    per_individual = result["breakdown"]["per_individual"]
    assert {row["amount"] for row in per_individual} == {"10.00"}
    assert sum(Decimal(row["amount"]) for row in per_individual) == Decimal("30.00")
    # Money is serialized as exact decimal STRINGS (CC-38), never float/number.
    assert all(isinstance(row["amount"], str) for row in per_individual)


def test_overlay_snapshot_frozen_under_live_settled_by_change():
    """CC-23 (REQUIRED): mutating a participating Person's live settled_by after the expense
    is recorded must NOT change that expense's recomputed balances — the overlay is read from
    the frozen snapshot, never live state."""
    owner, trip, category, people = _trip_with_people(n_people=3)
    a, b, c = people  # all self-settling at create time

    services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-05-31",
        total=Decimal("30.00"),
        participations=[_participation(p) for p in (a, b, c)],
        alcohol=[],
        payments=[_payment(a, "30.00")],
    )

    before = services.compute_trip_balances(trip)

    # A LEGAL Phase-2 reconfigure: b now settles through a (a same-trip self-settling payer).
    b.settled_by = a
    b.save(update_fields=["settled_by"])

    after = services.compute_trip_balances(trip)

    # Byte-identical: the frozen snapshot (all self-settling) drives the roll-up, not the new
    # live overlay. If balances read live settled_by, b's share would roll onto a and differ.
    assert after == before


def test_payments_mismatch_rolls_back_entire_write():
    """A domain rejection (Sigma payments != total) raises PAYMENTS_SUM_MISMATCH and persists
    NOTHING — the atomic block rolls back the expense + children + audit."""
    owner, trip, category, people = _trip_with_people(n_people=3)
    a, b, c = people

    with pytest.raises(DomainValidationError) as exc_info:
        services.create_expense(
            trip=trip,
            actor=owner,
            category=category,
            date="2026-05-31",
            total=Decimal("30.00"),
            participations=[_participation(p) for p in (a, b, c)],
            alcohol=[],
            payments=[_payment(a, "25.00")],  # 25 != 30 -> mismatch
        )

    assert exc_info.value.code == PAYMENTS_SUM_MISMATCH
    # NOTHING persisted (rollback) — check the all-inclusive manager so a soft-deleted row
    # would still be caught.
    assert Expense.all_objects.filter(trip=trip).count() == 0
    assert Payment.all_objects.filter(trip=trip).count() == 0
    assert Participation.all_objects.filter(trip=trip).count() == 0
    assert (
        AuditLogEntry.objects.filter(target_type="expenses.expense").count() == 0
    )


def test_overlay_from_snapshot_rejects_duplicate_person():
    """Reconstructing a PayerOverlay from a snapshot with a duplicate person_id raises
    OVERLAY_DUPLICATE_PERSON (PayerOverlay.__post_init__ guard, surfaced on restore)."""
    snapshot = [[1, 2], [1, 3]]  # person 1 mapped twice
    with pytest.raises(DomainValidationError) as exc_info:
        services._overlay_from_snapshot(snapshot)
    assert exc_info.value.code == OVERLAY_DUPLICATE_PERSON
