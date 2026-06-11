"""Person create/update via the REAL API — the CR-01/CR-02 regression matrix.

These tests drive ``/api/persons/`` through DRF's APIClient (NOT ``full_clean()`` /
``validate_overlay()`` on a model instance, which is exactly the path the API bypassed —
see WR-02). They PROVE the two BLOCKER fixes on the trip-domain write path:

  * CR-02 — ``POST /api/persons/`` actually creates a Person (201), with ``trip`` bound
    server-side and membership-checked. A non-member naming a foreign trip gets a 404
    (never the old NOT-NULL 500, never a cross-trip create). A missing ``trip`` is a 404.
  * CR-01 — the same-trip + single-level ``settled_by`` overlay invariants are enforced on
    BOTH create and update: a cross-trip payer, a multi-level chain, and an explicit
    self-pointer are each rejected with a 400 and never persisted. A valid same-trip
    self-settling payer is accepted.

All assertions here are pure logic / access-control bugs, reproducible on sqlite-fast — so
NONE of these are gated behind ``@pytest.mark.postgres``. They must run on every default
``pytest`` run (the gap that let CR-01/CR-02 ship silently, WR-01). The Postgres-fidelity
tests (JSONB) stay marked separately; these isolation/overlay assertions do NOT require a
running Postgres.
"""

import pytest

from apps.trips.models import Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _trip_owned_by(owner, name="Greek Island"):
    """A trip whose owner (a member) is ``owner`` — uses the create_trip service so the
    owner Membership exists (membership scoping is what the write path gates on)."""
    return create_trip(name=name, created_by=owner)


# --------------------------------------------------------------------------- #
# CR-02 — Person create via API works, trip is bound server-side & membership-scoped
# --------------------------------------------------------------------------- #
def test_member_creates_person_201(api_client):
    """A member POSTs a Person to THEIR trip -> 201, trip bound, self-settling by default."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Женя"},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    body = resp.json()
    assert body["display_name"] == "Женя"
    # trip is bound server-side to the named (membership-checked) trip.
    assert body["trip"] == trip.id
    # default self-settling (CC-21).
    assert body["settled_by"] is None
    # the row really exists in that trip.
    person = Person.objects.get(pk=body["id"])
    assert person.trip_id == trip.id


def test_nonmember_cannot_create_person_in_foreign_trip(api_client):
    """A user POSTing a Person into a trip they don't belong to gets 404 — never a
    cross-trip create, never the old NOT-NULL 500 (CR-02 IDOR write hole)."""
    owner = UserFactory()
    outsider = UserFactory()
    trip = _trip_owned_by(owner)
    api_client.force_authenticate(user=outsider)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Intruder"},
        format="json",
    )
    assert resp.status_code == 404, resp.content
    # Nothing was created in the owner's trip.
    assert not Person.objects.filter(trip=trip, display_name="Intruder").exists()


def test_create_person_without_trip_is_404_not_500(api_client):
    """A POST with no ``trip`` is a 404 (you must name a trip you belong to) — never a 500.

    This is the direct regression for the original bug: ``trip`` unset previously hit
    ``NOT NULL constraint failed: trips_person.trip_id`` and returned an unhandled 500.
    """
    owner = UserFactory()
    _trip_owned_by(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"display_name": "Orphan"},
        format="json",
    )
    assert resp.status_code == 404, resp.content
    assert resp.status_code != 500


def test_create_person_into_unknown_trip_is_404(api_client):
    """A POST naming a non-existent trip id is a 404 (membership-scoped lookup)."""
    owner = UserFactory()
    _trip_owned_by(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": 999_999, "display_name": "Ghost"},
        format="json",
    )
    assert resp.status_code == 404, resp.content


# --------------------------------------------------------------------------- #
# CR-01 — overlay validation is enforced on CREATE (same-trip + single-level)
# --------------------------------------------------------------------------- #
def test_create_person_cross_trip_settled_by_rejected_400(api_client):
    """Creating a Person whose ``settled_by`` is a person in ANOTHER trip -> 400, not persisted.

    The cross-trip reference is the trip-isolation breach CR-01 describes (MEMBER-03).
    """
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    foreign_payer = Person.objects.create(trip=trip_b, display_name="Foreign Payer")
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip_a.id, "display_name": "Dependent", "settled_by": foreign_payer.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    assert not Person.objects.filter(trip=trip_a, display_name="Dependent").exists()


def test_create_person_chain_settled_by_rejected_400(api_client):
    """Creating a Person pointing at a payer that is ITSELF a dependent (a chain) -> 400.

    A two-level chain (new -> mid -> top) breaks the single-level invariant the Phase-3
    roll-up relies on (CC-23). Rejected, not persisted.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    top = Person.objects.create(trip=trip, display_name="Top")
    mid = Person.objects.create(trip=trip, display_name="Mid", settled_by=top)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Bottom", "settled_by": mid.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    assert not Person.objects.filter(trip=trip, display_name="Bottom").exists()


def test_create_person_same_trip_self_settling_payer_ok(api_client):
    """Creating a Person pointing at a same-trip SELF-settling payer -> 201 (valid single-level)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Payer")  # self-settling
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Dependent", "settled_by": payer.id},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    assert resp.json()["settled_by"] == payer.id


# --------------------------------------------------------------------------- #
# CR-01 — overlay validation is enforced on UPDATE (PATCH/PUT)
# --------------------------------------------------------------------------- #
def test_patch_cross_trip_settled_by_rejected_400(api_client):
    """PATCHing ``settled_by`` to a person in ANOTHER trip -> 400, original unchanged.

    This is the exact live-repro from CR-01: previously a 200 OK that persisted a cross-trip
    reference. Now a clean 400.
    """
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    p_a = Person.objects.create(trip=trip_a, display_name="A-person")
    foreign = Person.objects.create(trip=trip_b, display_name="B-person")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{p_a.id}/",
        {"settled_by": foreign.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    p_a.refresh_from_db()
    assert p_a.settled_by_id is None  # the bad reference was never persisted.


def test_patch_chain_settled_by_rejected_400(api_client):
    """PATCHing ``settled_by`` so it forms a two-level chain (bottom -> mid -> top) -> 400.

    The other CR-01 live-repro: previously a 200 OK building a forbidden chain.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    top = Person.objects.create(trip=trip, display_name="Top")
    mid = Person.objects.create(trip=trip, display_name="Mid", settled_by=top)
    bottom = Person.objects.create(trip=trip, display_name="Bottom")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{bottom.id}/",
        {"settled_by": mid.id},  # mid is itself a dependent -> chain.
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    bottom.refresh_from_db()
    assert bottom.settled_by_id is None


def test_patch_self_pointer_settled_by_rejected_400(api_client):
    """PATCHing ``settled_by`` to the person THEMSELVES -> 400 (use null for self-settling)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    p = Person.objects.create(trip=trip, display_name="Solo")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{p.id}/",
        {"settled_by": p.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    p.refresh_from_db()
    assert p.settled_by_id is None


def test_patch_same_trip_self_settling_payer_ok(api_client):
    """PATCHing ``settled_by`` to a valid same-trip self-settling payer -> 200, persisted."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Payer")
    dependent = Person.objects.create(trip=trip, display_name="Dependent")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{dependent.id}/",
        {"settled_by": payer.id},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.settled_by_id == payer.id


def test_patch_settled_by_back_to_null_ok(api_client):
    """A dependent can be reset to self-settling via PATCH settled_by=null -> 200 (reconfig is free, TRIP-03)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Payer")
    dependent = Person.objects.create(trip=trip, display_name="Dependent", settled_by=payer)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{dependent.id}/",
        {"settled_by": None},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.settled_by_id is None


def test_patch_unrelated_field_keeps_valid_overlay_ok(api_client):
    """PATCHing only display_name (settled_by omitted) keeps the existing valid payer -> 200.

    Proves the overlay guard does not spuriously reject a write that leaves a valid stored
    payer untouched (the ``settled_by`` omitted branch of validate()).
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Payer")
    dependent = Person.objects.create(trip=trip, display_name="Dependent", settled_by=payer)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{dependent.id}/",
        {"display_name": "Renamed"},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.display_name == "Renamed"
    assert dependent.settled_by_id == payer.id  # overlay untouched, still valid.


# --------------------------------------------------------------------------- #
# IDOR matrix extension — the Person WRITE path (settled_by cross-trip via a member)
# --------------------------------------------------------------------------- #
def test_member_cannot_reference_own_person_into_another_trip(api_client):
    """A user who is a member of BOTH trip A and trip B cannot wire a trip-A person's
    settled_by to a trip-B person — the same-trip guard holds even for a fully-authorized
    member (the authorized-member-rejected case WR-02 says is missing).

    This extends the IDOR matrix to the write path: membership alone is not enough; the
    cross-trip data reference is rejected regardless of the actor's access.
    """
    member = UserFactory()
    trip_a = _trip_owned_by(member, "A")
    trip_b = _trip_owned_by(member, "B")  # same member owns both -> fully authorized.
    a_person = Person.objects.create(trip=trip_a, display_name="A-person")
    b_person = Person.objects.create(trip=trip_b, display_name="B-person")
    api_client.force_authenticate(user=member)

    # PATCH a trip-A person to settle via a trip-B person — rejected despite full access.
    resp = api_client.patch(
        f"/api/persons/{a_person.id}/",
        {"settled_by": b_person.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    a_person.refresh_from_db()
    assert a_person.settled_by_id is None

    # And the create-side equivalent: a new trip-A person referencing a trip-B payer -> 400.
    resp = api_client.post(
        "/api/persons/",
        {"trip": trip_a.id, "display_name": "New-A", "settled_by": b_person.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert not Person.objects.filter(trip=trip_a, display_name="New-A").exists()


# --------------------------------------------------------------------------- #
# Server-side ?trip= list filtering — a two-trip user gets only the requested trip's persons
# --------------------------------------------------------------------------- #
def test_person_list_trip_filter_isolates_to_requested_trip(api_client):
    """A user in BOTH trip A and B gets ONLY A's persons on GET /api/persons/?trip=A.

    Before the additive ?trip= narrowing the list was scoped by membership alone, so a multi-trip
    user saw every trip's persons (leaking into participant counts / payer pickers). The membership
    scope (IDOR guard) is preserved — the filter only narrows within the user's own trips.
    """
    member = UserFactory()
    trip_a = _trip_owned_by(member, "A")
    trip_b = _trip_owned_by(member, "B")  # same member owns both -> fully authorized.
    a_person = Person.objects.create(trip=trip_a, display_name="A-person")
    b_person = Person.objects.create(trip=trip_b, display_name="B-person")
    api_client.force_authenticate(user=member)

    resp = api_client.get(f"/api/persons/?trip={trip_a.id}")
    assert resp.status_code == 200, resp.content
    # SCALE-PAGINATION: persons list is now a {next,previous,results} envelope — the ?trip= narrowing
    # is applied to the membership-scoped queryset BEFORE pagination, so the page holds only A's rows.
    ids = {row["id"] for row in resp.json()["results"]}
    assert a_person.id in ids
    assert b_person.id not in ids
