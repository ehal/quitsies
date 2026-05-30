"""Soft-delete manager behavior (DEL-01 / AUDIT-03 history foundation, T-02-13).

The default ``objects`` manager on a SoftDeleteModel hides ``status=disabled`` rows so the
flag is never silently forgotten (the classic soft-delete bug); ``all_objects`` is the
explicit escape hatch that reveals everything (history/audit views — INV-8 foundation).

Status is flipped via the audit service ``disable()`` primitive (not a hand-set status), so
these tests exercise the real disable path that Phase-3 endpoints will call.
"""

import pytest

from apps.audit.services import disable
from apps.trips.models import Person, Trip

pytestmark = pytest.mark.django_db


def _trip(user):
    return Trip.objects.create(name="Greek Island", created_by=user)


def test_default_manager_hides_disabled(user):
    """Person.objects excludes a disabled row; all_objects includes it."""
    trip = _trip(user)
    keep = Person.objects.create(trip=trip, display_name="Keep")
    drop = Person.objects.create(trip=trip, display_name="Drop")
    disable(drop, actor=user, reason="duplicate")

    active_ids = set(Person.objects.values_list("id", flat=True))
    all_ids = set(Person.all_objects.values_list("id", flat=True))

    assert keep.id in active_ids
    assert drop.id not in active_ids  # hidden by the default manager
    assert {keep.id, drop.id} <= all_ids  # both visible via all_objects


def test_trip_default_manager_hides_disabled(user):
    """The same default-manager hiding applies to Trip (also a SoftDeleteModel)."""
    trip = _trip(user)
    disable(trip, actor=user, reason="abandoned")
    assert not Trip.objects.filter(id=trip.id).exists()
    assert Trip.all_objects.filter(id=trip.id).exists()


def test_disabled_still_visible_in_history(user):
    """A disabled Person stays fully retrievable via all_objects (history visibility)."""
    trip = _trip(user)
    person = Person.objects.create(trip=trip, display_name="Grandpa")
    disable(person, actor=user, reason="left the trip")

    retrieved = Person.all_objects.get(id=person.id)
    assert retrieved.status == Person.Status.DISABLED
    assert retrieved.display_name == "Grandpa"  # data intact, not destroyed
