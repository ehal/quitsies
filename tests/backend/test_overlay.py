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


def test_settled_by_reconfig_is_free(user):
    """TRIP-03 / CC-23: changing settled_by is free and binds/alters NO history.

    The overlay here is the LIVE trip config only — Phase 2 has NO per-expense snapshot
    field, so reconfiguring a person's payer touches nothing historical. We prove (a) the
    reconfig succeeds repeatedly and validates, and (b) no model in the trips/audit apps
    couples a recorded balance/snapshot to settled_by (the snapshot is a Phase-3 Expense
    field, deliberately absent now).
    """
    trip = _trip(user)
    payer_a = Person.objects.create(trip=trip, display_name="PayerA")
    payer_b = Person.objects.create(trip=trip, display_name="PayerB")
    dependent = Person.objects.create(trip=trip, display_name="Dependent")

    # self-settling -> A -> B -> back to self, each step is free and valid.
    validate_overlay(dependent)

    dependent.settled_by = payer_a
    dependent.full_clean()
    dependent.save(update_fields=["settled_by"])
    validate_overlay(dependent)

    dependent.settled_by = payer_b
    dependent.full_clean()
    dependent.save(update_fields=["settled_by"])
    validate_overlay(dependent)

    dependent.settled_by = None
    dependent.full_clean()
    dependent.save(update_fields=["settled_by"])
    validate_overlay(dependent)

    # No snapshot/historical-balance coupling exists in Phase 2: assert the trips models
    # carry NO per-expense overlay snapshot field (that is the Phase-3 CC-23 boundary).
    person_fields = {f.name for f in Person._meta.get_fields()}
    assert "overlay_snapshot" not in person_fields
    assert "settled_by_snapshot" not in person_fields
    # And there is no Expense model in Phase 2 at all (it arrives in Phase 3).
    import apps.trips.models as trips_models

    assert not hasattr(trips_models, "Expense")


def test_six_person_three_payer_overlay(user):
    """MEMBER-04: the PROJECT.md 6-person / 3-payer (3 couples) shape validates.

    Three self-settling payers, each with one dependent spouse — an arbitrary
    1-payer+N-dependents overlay, no Couple entity, single-level.
    """
    trip = _trip(user)
    couples = []
    for i in range(3):
        payer = Person.objects.create(trip=trip, display_name=f"Spouse{i}A")
        spouse = Person.objects.create(
            trip=trip, display_name=f"Spouse{i}B", settled_by=payer
        )
        couples.append((payer, spouse))

    for payer, spouse in couples:
        payer.full_clean()
        validate_overlay(payer)  # payer self-settles
        spouse.full_clean()
        validate_overlay(spouse)  # dependent points at a same-trip self-settling payer
        assert payer.dependents.count() == 1

    assert Person.objects.filter(trip=trip).count() == 6
    # Exactly 3 self-settling payer nodes (settled_by is null).
    assert Person.objects.filter(trip=trip, settled_by__isnull=True).count() == 3
