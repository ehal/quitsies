"""Focused unit tests for IsTripMember.has_object_permission (WR-03).

Because ``TripScopedQuerysetMixin`` scopes ``get_queryset()`` to the member's trips,
``get_object()`` 404s a non-member BEFORE ``has_object_permission`` ever runs — so the
permission is belt-and-suspenders defense-in-depth that the end-to-end isolation tests
cannot distinguish from queryset scoping. These tests exercise the permission directly so a
regression that silently broke or removed ``IsTripMember`` is caught (it is no longer pure
dead code from the suite's point of view).
"""

import pytest

from apps.common.permissions import IsTripMember
from apps.trips.models import Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


class _Req:
    """A minimal stand-in for the DRF request object (only ``.user`` is read)."""

    def __init__(self, user):
        self.user = user


def test_is_trip_member_true_for_member_on_trip():
    """A member of the trip passes has_object_permission on the Trip itself."""
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    assert IsTripMember().has_object_permission(_Req(owner), None, trip) is True


def test_is_trip_member_false_for_nonmember_on_trip():
    """A non-member is denied has_object_permission on the Trip itself."""
    owner = UserFactory()
    outsider = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    assert IsTripMember().has_object_permission(_Req(outsider), None, trip) is False


def test_is_trip_member_resolves_trip_child_via_obj_trip():
    """For a trip-CHILD (Person) the permission resolves the trip via ``obj.trip``.

    A member of the person's trip is allowed; a non-member is denied — proving the
    ``obj if isinstance(obj, Trip) else obj.trip`` resolution works for children too.
    """
    owner = UserFactory()
    outsider = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    person = Person.objects.create(trip=trip, display_name="Женя")

    assert IsTripMember().has_object_permission(_Req(owner), None, person) is True
    assert IsTripMember().has_object_permission(_Req(outsider), None, person) is False
