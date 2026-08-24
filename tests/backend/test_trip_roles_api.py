"""The trip-level role, enforced — and the way back from a disabled trip (review-3 findings 6/15).

``Membership.role`` has existed since 02-03: ``create_trip`` stamps ``"owner"`` on the creator's
row and ``accept_invitation`` stamps ``"member"`` on everyone else. Until this file, a grep for
``"owner"`` across the whole backend returned exactly ONE line — the one that writes it. The access
policy was modelled and never executed, which meant:

  * ANY member of a trip could ``DELETE /api/trips/{id}/`` and get a 204. Six people's trip list
    empties, ``/balances/`` 404s, and nothing can be recorded against it any more;
  * and NOBODY — the owner included — could undo that, because there was no restore route for a
    Trip at all (``grep "def restore"`` over ``trips/`` was empty). One request, permanent.

The rules pinned here are therefore the ones the data model already declared:

  * disabling a trip is the OWNER's call (a member gets 403 — they already know the trip exists,
    so hiding it behind a 404 would be a lie; a NON-member still gets the 404 the scoped queryset
    has always returned, and learns nothing);
  * a disabled trip can be restored, by its owner, with a reason, and the restore is audited
    ``enable`` exactly like ``restore_expense`` / ``restore_settlement``;
  * a claim of a participant is reversible (finding 15) — by the person who made it, or by the
    trip owner when someone tapped the wrong face. Claiming used to be first-come-forever, and
    since a claimed participant also cannot be removed from the roster, a mis-tap was permanent.

All of it is plain access-control/logic on sqlite-fast, so nothing here is gated behind
``@pytest.mark.postgres``.
"""

import pytest
from apps.audit.models import AuditLogEntry
from apps.trips.models import Membership, Person, Trip
from apps.trips.services import create_trip

from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _trip_with_a_guest(name="Greek Island"):
    """A trip, its owner, and a second account holding an ordinary ``member`` Membership.

    The guest is wired the way ``accept_invitation`` wires one — same table, same role string —
    so these tests exercise the real shape a joined invitee has.
    """
    owner = UserFactory()
    trip = create_trip(name=name, created_by=owner)
    guest = UserFactory()
    Membership.objects.create(user=guest, trip=trip, role="member")
    return trip, owner, guest


# =========================================================================== #
# Finding 6a — who may disable a trip
# =========================================================================== #
def test_a_plain_member_cannot_disable_the_whole_trip(api_client):
    """The headline: a member's DELETE is refused, and the trip is untouched.

    Before the role was enforced this returned 204 and took the trip away from everyone in it.
    """
    trip, _owner, guest = _trip_with_a_guest()
    api_client.force_authenticate(user=guest)

    resp = api_client.delete(f"/api/trips/{trip.id}/", {"reason": "не поеду"}, format="json")

    assert resp.status_code == 403, resp.content
    assert Trip.all_objects.get(pk=trip.id).status == Trip.Status.ACTIVE
    # And nothing was recorded — a refused action is not an audited one.
    assert not AuditLogEntry.objects.filter(target_type="trips.trip", action="disable").exists()


def test_the_owner_still_disables_their_own_trip(api_client):
    """The positive control: enforcement must not turn the operation off for everyone."""
    trip, owner, _guest = _trip_with_a_guest()
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(
        f"/api/trips/{trip.id}/", {"reason": "поездка отменилась"}, format="json"
    )

    assert resp.status_code == 204, resp.content
    assert Trip.all_objects.get(pk=trip.id).status == Trip.Status.DISABLED


def test_a_non_member_still_gets_404_not_403(api_client):
    """The no-existence-leak contract is unchanged: 403 is for members only.

    A 403 to a stranger would confirm the trip exists (T-03-17). The scoped queryset 404s first,
    which is why the owner check has to live where it cannot be reached by a stranger.
    """
    trip, _owner, _guest = _trip_with_a_guest()
    api_client.force_authenticate(user=UserFactory())

    resp = api_client.delete(f"/api/trips/{trip.id}/", {"reason": "x"}, format="json")

    assert resp.status_code == 404, resp.content


# =========================================================================== #
# Finding 6b — the way back
# =========================================================================== #
def test_the_owner_can_restore_a_disabled_trip(api_client):
    """A disabled trip is a tombstone, not a cremation — the owner brings it back, audited."""
    trip, owner, _guest = _trip_with_a_guest()
    api_client.force_authenticate(user=owner)
    assert (
        api_client.delete(f"/api/trips/{trip.id}/", {"reason": "ошибся"}, format="json").status_code
        == 204
    )

    resp = api_client.post(f"/api/trips/{trip.id}/restore/", {"reason": "вернули"}, format="json")

    assert resp.status_code == 200, resp.content
    assert resp.json()["status"] == "active"
    assert Trip.all_objects.get(pk=trip.id).status == Trip.Status.ACTIVE
    entry = AuditLogEntry.objects.get(
        target_type="trips.trip", target_id=trip.id, action="enable"
    )
    assert entry.actor_id == owner.id
    assert entry.reason == "вернули"
    assert entry.before["status"] == "disabled"
    assert entry.after["status"] == "active"


def test_restoring_a_trip_makes_it_visible_to_every_member_again(api_client):
    """What the restore is FOR: the other five people get their trip back in the list."""
    trip, owner, guest = _trip_with_a_guest()
    api_client.force_authenticate(user=owner)
    api_client.delete(f"/api/trips/{trip.id}/", {"reason": "ошибся"}, format="json")

    api_client.force_authenticate(user=guest)
    assert [t["id"] for t in api_client.get("/api/trips/").json()["results"]] == []

    api_client.force_authenticate(user=owner)
    api_client.post(f"/api/trips/{trip.id}/restore/", {"reason": "вернули"}, format="json")

    api_client.force_authenticate(user=guest)
    assert [t["id"] for t in api_client.get("/api/trips/").json()["results"]] == [trip.id]


def test_a_member_cannot_restore_someone_elses_trip(api_client):
    """Restore is the inverse of disable, so it carries the same role requirement."""
    trip, owner, guest = _trip_with_a_guest()
    api_client.force_authenticate(user=owner)
    api_client.delete(f"/api/trips/{trip.id}/", {"reason": "ошибся"}, format="json")

    api_client.force_authenticate(user=guest)
    resp = api_client.post(f"/api/trips/{trip.id}/restore/", {"reason": "верните"}, format="json")

    assert resp.status_code == 403, resp.content
    assert Trip.all_objects.get(pk=trip.id).status == Trip.Status.DISABLED


def test_restoring_an_active_trip_is_a_409_not_a_second_enable_row(api_client):
    """Same guarded no-op contract as ``restore_expense``: NOT_DISABLED -> 409."""
    trip, owner, _guest = _trip_with_a_guest()
    api_client.force_authenticate(user=owner)

    resp = api_client.post(f"/api/trips/{trip.id}/restore/", {"reason": "зачем"}, format="json")

    assert resp.status_code == 409, resp.content
    assert resp.json()["code"] == "NOT_DISABLED"
    assert not AuditLogEntry.objects.filter(target_type="trips.trip", action="enable").exists()


def test_a_trip_restore_needs_a_reason(api_client):
    """An ``enable`` is an accountable action — a blank reason is a 400, symmetric with disable."""
    trip, owner, _guest = _trip_with_a_guest()
    api_client.force_authenticate(user=owner)
    api_client.delete(f"/api/trips/{trip.id}/", {"reason": "ошибся"}, format="json")

    resp = api_client.post(f"/api/trips/{trip.id}/restore/", {"reason": "   "}, format="json")

    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "AUDIT_ACTOR_REASON_REQUIRED"
    assert Trip.all_objects.get(pk=trip.id).status == Trip.Status.DISABLED


def test_a_non_member_cannot_reach_the_restore_route_at_all(api_client):
    """Even for a disabled trip, a stranger gets the 404 — the ``all_objects`` widening on this
    action must never widen VISIBILITY, only status."""
    trip, owner, _guest = _trip_with_a_guest()
    api_client.force_authenticate(user=owner)
    api_client.delete(f"/api/trips/{trip.id}/", {"reason": "ошибся"}, format="json")

    api_client.force_authenticate(user=UserFactory())
    resp = api_client.post(f"/api/trips/{trip.id}/restore/", {"reason": "х"}, format="json")

    assert resp.status_code == 404, resp.content


# =========================================================================== #
# Finding 15 — «это я» is reversible
# =========================================================================== #
def test_a_claimer_can_release_the_participant_they_claimed(api_client):
    """The mis-tap fix: whoever claimed may hand the slot back, and it is audited."""
    trip, owner, _guest = _trip_with_a_guest()
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=owner)
    assert api_client.post(f"/api/persons/{person.id}/claim/", {}, format="json").status_code == 200

    resp = api_client.post(f"/api/persons/{person.id}/unclaim/", {}, format="json")

    assert resp.status_code == 200, resp.content
    assert resp.json()["user"] is None
    person.refresh_from_db()
    assert person.user_id is None
    entry = AuditLogEntry.objects.filter(
        target_type="trips.person", target_id=person.id, action="edit"
    ).latest("id")
    assert entry.actor_id == owner.id
    assert entry.before["user_id"] == owner.id
    assert entry.after["user_id"] is None


def test_released_participant_can_be_claimed_by_the_right_person(api_client):
    """The whole point: after the release the slot is free again, first-come from scratch."""
    trip, owner, guest = _trip_with_a_guest()
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=owner)
    api_client.post(f"/api/persons/{person.id}/claim/", {}, format="json")
    api_client.post(f"/api/persons/{person.id}/unclaim/", {}, format="json")

    api_client.force_authenticate(user=guest)
    resp = api_client.post(f"/api/persons/{person.id}/claim/", {}, format="json")

    assert resp.status_code == 200, resp.content
    person.refresh_from_db()
    assert person.user_id == guest.id


def test_the_trip_owner_can_release_someone_elses_claim(api_client):
    """Someone else tapped your face: the owner is the escape hatch, since the claimer may be
    unable (or unwilling) to undo it themselves."""
    trip, owner, guest = _trip_with_a_guest()
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=guest)
    api_client.post(f"/api/persons/{person.id}/claim/", {}, format="json")

    api_client.force_authenticate(user=owner)
    resp = api_client.post(f"/api/persons/{person.id}/unclaim/", {}, format="json")

    assert resp.status_code == 200, resp.content
    person.refresh_from_db()
    assert person.user_id is None


def test_a_third_member_cannot_release_a_claim_that_is_not_theirs(api_client):
    """Only the holder or the owner. Otherwise «это я» would be as seizable as it was permanent."""
    trip, _owner, guest = _trip_with_a_guest()
    third = UserFactory()
    Membership.objects.create(user=third, trip=trip, role="member")
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=guest)
    api_client.post(f"/api/persons/{person.id}/claim/", {}, format="json")

    api_client.force_authenticate(user=third)
    resp = api_client.post(f"/api/persons/{person.id}/unclaim/", {}, format="json")

    assert resp.status_code == 403, resp.content
    person.refresh_from_db()
    assert person.user_id == guest.id


def test_releasing_an_unclaimed_participant_is_a_quiet_no_op(api_client):
    """Idempotent, mirroring ``claim_person``'s own no-op — and it writes NO audit row, because
    an entry recording no change is noise in the one log that has to stay readable."""
    trip, owner, _guest = _trip_with_a_guest()
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=owner)

    resp = api_client.post(f"/api/persons/{person.id}/unclaim/", {}, format="json")

    assert resp.status_code == 200, resp.content
    assert not AuditLogEntry.objects.filter(
        target_type="trips.person", target_id=person.id, action="edit"
    ).exists()


def test_a_non_member_cannot_release_a_claim(api_client):
    """The scoped queryset 404s a stranger before any of the above runs."""
    trip, owner, _guest = _trip_with_a_guest()
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=owner)
    api_client.post(f"/api/persons/{person.id}/claim/", {}, format="json")

    api_client.force_authenticate(user=UserFactory())
    resp = api_client.post(f"/api/persons/{person.id}/unclaim/", {}, format="json")

    assert resp.status_code == 404, resp.content
