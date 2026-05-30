"""Person.settled_by payer-overlay validation (MEMBER-03, MEMBER-04, TRIP-03).

The overlay is the LIVE trip config — a generic self-FK "1 payer + N dependents"
structure (NO "Couple" entity). It mirrors domain.PayerOverlay.resolve: null settled_by
== self-settling; the graph is single-level (a payer is itself self-settling — no chains).

CRITICAL boundary (TRIP-03 / CC-23): the overlay here is the live config only. There is
NO per-expense snapshot field in Phase 2 — reconfiguring settled_by binds no history.
The snapshot lives on the Expense in Phase 3.
"""

import pytest
from django.core.exceptions import ValidationError

from apps.trips.models import Person, Trip
from apps.trips.services import validate_overlay
from domain.errors import DomainValidationError

pytestmark = pytest.mark.django_db


def _trip(user, name="Greek Island"):
    return Trip.objects.create(name=name, created_by=user)


def test_settled_by_default_self(user):
    """MEMBER-03: settled_by defaults to null == self-settling."""
    trip = _trip(user)
    p = Person.objects.create(trip=trip, display_name="Solo")
    assert p.settled_by_id is None
    # validate_overlay accepts a self-settling (null) person.
    validate_overlay(p)  # no raise


def test_settled_by_same_trip_payer_ok(user):
    """A same-trip, self-settling payer is a valid settled_by target."""
    trip = _trip(user)
    payer = Person.objects.create(trip=trip, display_name="Payer")
    dependent = Person.objects.create(trip=trip, display_name="Dependent", settled_by=payer)
    dependent.full_clean()  # clean() passes
    validate_overlay(dependent)  # no raise
    assert dependent.settled_by_id == payer.id


def test_settled_by_same_trip_only(user):
    """MEMBER-03: a cross-trip payer is rejected (trip isolation)."""
    trip_a = _trip(user, "Trip A")
    trip_b = _trip(user, "Trip B")
    foreign_payer = Person.objects.create(trip=trip_b, display_name="Foreign")
    dependent = Person.objects.create(trip=trip_a, display_name="Dependent", settled_by=foreign_payer)
    with pytest.raises(ValidationError):
        dependent.full_clean()
    with pytest.raises(DomainValidationError):
        validate_overlay(dependent)


def test_no_settled_by_chains(user):
    """MEMBER-03: payer chains are rejected — single-level only (no A->B->C)."""
    trip = _trip(user)
    top = Person.objects.create(trip=trip, display_name="Top")
    mid = Person.objects.create(trip=trip, display_name="Mid", settled_by=top)
    bottom = Person.objects.create(trip=trip, display_name="Bottom", settled_by=mid)
    # bottom points at mid, but mid is itself a dependent -> a chain.
    with pytest.raises(ValidationError):
        bottom.full_clean()
    with pytest.raises(DomainValidationError):
        validate_overlay(bottom)


def test_family_of_four_overlay(user):
    """MEMBER-04: 4 Persons -> 1 self-settling payer validates, no Couple entity."""
    trip = _trip(user)
    dad = Person.objects.create(trip=trip, display_name="Dad")
    Person.objects.create(trip=trip, display_name="Mom", settled_by=dad)
    Person.objects.create(trip=trip, display_name="Kid1", settled_by=dad)
    Person.objects.create(trip=trip, display_name="Kid2", settled_by=dad)
    for p in Person.objects.filter(trip=trip):
        p.full_clean()
        validate_overlay(p)
    assert dad.dependents.count() == 3


def test_no_couple_model_exists():
    """ARCHITECTURE Anti-Pattern 4: the overlay is generic — no Couple entity."""
    import apps.trips.models as trips_models

    assert not hasattr(trips_models, "Couple")
