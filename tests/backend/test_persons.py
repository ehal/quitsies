"""Person model behavior (MEMBER-01).

A Person is a trip participant that MAY be linked to a login User or be a "managed"
login-less person (Person.user is nullable). Persons are trip-scoped and soft-deletable.
"""

import pytest

from apps.trips.models import Person, Trip

pytestmark = pytest.mark.django_db


def test_managed_person_no_user(user):
    """MEMBER-01: a Person with user=None is a valid managed (login-less) participant."""
    trip = Trip.objects.create(name="Greek Island", created_by=user)
    p = Person.objects.create(trip=trip, display_name="Grandpa")
    assert p.user_id is None
    assert p.display_name == "Grandpa"
    assert p.trip_id == trip.id


def test_person_can_link_user(user):
    """A Person may optionally link to a registered User."""
    trip = Trip.objects.create(name="Greek Island", created_by=user)
    p = Person.objects.create(trip=trip, display_name="Me", user=user)
    assert p.user_id == user.id


def test_person_user_fk_is_nullable():
    """The user FK is declared nullable at the field level (MEMBER-01)."""
    field = Person._meta.get_field("user")
    assert field.null is True


def test_person_is_soft_deletable(user):
    """Person subclasses SoftDeleteModel — status defaults to active."""
    trip = Trip.objects.create(name="Greek Island", created_by=user)
    p = Person.objects.create(trip=trip, display_name="Grandpa")
    assert p.status == Person.Status.ACTIVE
