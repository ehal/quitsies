"""Expense API matrix — composite create, CC-rejection, money-as-string, idempotency, lifecycle.

This module drives the REAL ``/api/expenses/`` surface through DRF's APIClient (the thin
view -> fat ``apps.expenses.services`` -> pure engine path). It proves, at the HTTP layer:

  * the guided composite ``POST`` (one flat serializer + ``create_expense``) returns the
    engine-computed breakdown + balances as decimal STRINGS (CC-38);
  * every engine arithmetic rejection surfaces as ``400 {code, detail}`` with the EXACT
    stable code from ``domain/errors.py`` (never a string-matched message) AND nothing
    persists (the atomic write rolls back);
  * cursor-paginated history over active + disabled (flagged) rows;
  * the per-expense breakdown detail;
  * edit (audited), soft-delete (reason + actor) and restore, with the re-disable 409 guard;
  * any trip member (not just the owner) can add/edit (MEMBER-02);
  * Idempotency-Key replay yields no duplicate.

The validation split is locked (03-RESEARCH lines 416-418): the SERIALIZER checks
shape/types + same-trip ids + alcohol-coherence; the ENGINE checks arithmetic. The
arithmetic-rejection tests therefore assert the engine code via the Plan-01 global handler.

ALL assertions are unmarked (sqlite-fast) — they are correctness + security checks and MUST
NOT be gated behind ``@pytest.mark.postgres`` (CLAUDE.md rule; the same precedent as
test_person_write_api.py).
"""

import datetime
from decimal import Decimal

import pytest

from apps.expenses.serializers import ExpenseWriteSerializer
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


# --------------------------------------------------------------------------- #
# Shared builders
# --------------------------------------------------------------------------- #
def _trip_owned_by(owner, name="Greek Island"):
    """A trip whose owner (a member) is ``owner`` — via create_trip so the owner Membership
    exists (membership scoping is what every expense route gates on)."""
    return create_trip(name=name, created_by=owner)


def _food_category(trip, name="Food", supports_alcohol=True):
    return Category.objects.create(trip=trip, name=name, supports_alcohol=supports_alcohol)


def _person(trip, name):
    return Person.objects.create(trip=trip, display_name=name)


# --------------------------------------------------------------------------- #
# Task 1 — ExpenseWriteSerializer (shape/types + same-trip ids + alcohol coherence)
# --------------------------------------------------------------------------- #
def test_serializer_accepts_valid_composite_payload():
    """A valid composite payload is_valid() and validated_data carries the nested lists."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [
            {"person": a.id, "ate": True, "drank": True},
            {"person": b.id, "ate": True, "drank": False},
        ],
        "alcohol": [{"kind": "volume", "unit_price": "10.00", "qty": "1"}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip})
    assert s.is_valid(), s.errors
    data = s.validated_data
    assert len(data["participations"]) == 2
    assert len(data["payments"]) == 1
    assert len(data["alcohol"]) == 1
    # DecimalField parses money to Decimal in validated_data (the service converts to minor units).
    assert data["total"] == Decimal("30.00")
    assert data["payments"][0]["payer"] == a.id


def test_serializer_alcohol_default_empty_list():
    """``alcohol`` is optional and defaults to an empty list (a plain non-alcohol bill)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip, supports_alcohol=False)
    a = _person(trip, "Женя")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "12.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "12.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip})
    assert s.is_valid(), s.errors
    assert s.validated_data["alcohol"] == []


def test_serializer_rejects_cross_trip_payer_400():
    """A payments[].payer belonging to ANOTHER trip fails serializer validation (CR-01).

    This is the highest-value new threat (T-03-12): a foreign id must never reach the
    service / produce a cross-trip create.
    """
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    cat = _food_category(trip_a)
    a = _person(trip_a, "A-person")
    foreign = _person(trip_b, "B-payer")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": foreign.id, "amount": "30.00"}],  # foreign payer!
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip_a})
    assert not s.is_valid()
    # The error is keyed to the cross-trip reference (payments).
    assert "payments" in s.errors


def test_serializer_rejects_cross_trip_person_400():
    """A participations[].person from ANOTHER trip fails serializer validation (CR-01)."""
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    cat = _food_category(trip_a)
    a = _person(trip_a, "A-payer")
    foreign = _person(trip_b, "B-person")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": foreign.id, "ate": True}],  # foreign participant!
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip_a})
    assert not s.is_valid()
    assert "participations" in s.errors


def test_serializer_rejects_cross_trip_category_400():
    """A category from ANOTHER trip fails serializer validation (CR-01)."""
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    foreign_cat = _food_category(trip_b)
    a = _person(trip_a, "A-payer")

    payload = {
        "category": foreign_cat.id,  # foreign category!
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip_a})
    assert not s.is_valid()
    assert "category" in s.errors


def test_serializer_rejects_alcohol_on_nonalcohol_category_400():
    """Alcohol lines present but the category does not support alcohol -> 400 (Pitfall 4b).

    A clean serializer rejection, NOT a silent engine drop.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip, name="Store", supports_alcohol=False)
    a = _person(trip, "Женя")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": a.id, "ate": True, "drank": True}],
        "alcohol": [{"kind": "volume", "unit_price": "10.00", "qty": "1"}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip})
    assert not s.is_valid()
    assert "alcohol" in s.errors


def test_serializer_does_not_check_arithmetic():
    """The serializer is shape/ids/coherence ONLY — it does NOT check Σpayments==total.

    A payments-mismatch payload (Σ != total) with otherwise-valid same-trip ids passes the
    serializer (the engine rejects the arithmetic later, surfaced as 400 by the handler).
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip)
    a = _person(trip, "Женя")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "5.00"}],  # Σ != total — engine's job, not serializer's
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip})
    assert s.is_valid(), s.errors  # serializer accepts; arithmetic is rejected by the engine.
