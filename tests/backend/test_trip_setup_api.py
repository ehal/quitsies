"""Guided trip-setup endpoint (TRIP-02) + default-category seeding + MEMBER-02 invited users.

All UNMARKED (sqlite-fast) — correctness assertions that MUST run on every default ``pytest``.
``POST /api/trips/setup/`` configures a brand-new trip (owner = requester) + its participants +
the payer overlay + currency + the three default categories (Food alcohol-capable; Store/Excursion
not) in ONE atomic transaction. Covers:

  * guided setup atomic (TRIP-02): the response returns the created trip + persons + categories;
    the overlay is wired (a dependent's ``settled_by`` resolves to another new person).
  * overlay validated: a setup wiring a participant to a non-self-settling payer (a CHAIN) ->
    400 OVERLAY_INVALID and NOTHING persisted (the atomic rollback).
  * default categories: exactly Food/Store/Excursion exist with the correct supports_alcohol flags.
  * MEMBER-02: a managed participant (no user) and an invited registered user (user FK) both work;
    the invited user gets a Membership so they can later add/edit expenses.
"""

import pytest

from apps.trips.models import Category, Membership, Person, Trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# TRIP-02 — guided setup creates trip + persons + overlay + categories atomically
# --------------------------------------------------------------------------- #
def test_guided_setup_creates_trip_persons_overlay_categories(api_client):
    """POST /api/trips/setup/ creates the trip (owner=requester), persons, overlay, categories."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)

    # A 6-person/3-payer shape in miniature: B-dep rolls up onto B (settled_by_index 1).
    body = {
        "name": "Greek Island",
        "currency": "EUR",
        "participants": [
            {"display_name": "A"},                          # idx 0 — self-settling
            {"display_name": "B"},                          # idx 1 — self-settling payer
            {"display_name": "B-dep", "settled_by_index": 1},  # idx 2 — rolls up onto B
        ],
    }
    resp = api_client.post("/api/trips/setup/", body, format="json")
    assert resp.status_code == 201, resp.content
    data = resp.json()

    # The trip is created, owned by the requester (owner Membership via create_trip).
    trip = Trip.objects.get(id=data["trip"]["id"])
    assert trip.name == "Greek Island"
    assert trip.currency == "EUR"
    assert trip.created_by_id == owner.id
    assert Membership.objects.filter(trip=trip, user=owner, role="owner").exists()

    # Three persons, with the overlay wired (B-dep.settled_by == B).
    assert len(data["persons"]) == 3
    by_name = {p["display_name"]: p for p in data["persons"]}
    b_id = by_name["B"]["id"]
    assert by_name["B-dep"]["settled_by"] == b_id
    assert by_name["A"]["settled_by"] is None
    bdep = Person.objects.get(id=by_name["B-dep"]["id"])
    assert bdep.settled_by_id == b_id

    # Three default categories returned + persisted.
    assert len(data["categories"]) == 3


# --------------------------------------------------------------------------- #
# Default categories — exactly Food/Store/Excursion, only Food supports_alcohol
# --------------------------------------------------------------------------- #
def test_setup_seeds_three_default_categories(api_client):
    """After setup, exactly Food/Store/Excursion exist with the correct supports_alcohol flags."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/trips/setup/",
        {"name": "T", "currency": "EUR", "participants": [{"display_name": "A"}]},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    trip = Trip.objects.get(id=resp.json()["trip"]["id"])

    cats = {c.name: c.supports_alcohol for c in Category.objects.filter(trip=trip)}
    assert cats == {"Food": True, "Store": False, "Excursion": False}


def test_setup_defaults_currency_to_eur(api_client):
    """Currency is optional and defaults to EUR (TRIP-01 server default)."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)
    resp = api_client.post(
        "/api/trips/setup/",
        {"name": "T", "participants": [{"display_name": "A"}]},  # no currency
        format="json",
    )
    assert resp.status_code == 201, resp.content
    assert Trip.objects.get(id=resp.json()["trip"]["id"]).currency == "EUR"


# --------------------------------------------------------------------------- #
# Overlay validated — a chain rolls the WHOLE setup back (OVERLAY_INVALID -> 400)
# --------------------------------------------------------------------------- #
def test_setup_chain_overlay_rejected_and_rolled_back(api_client):
    """A setup wiring a chain (C -> B -> A) -> 400 OVERLAY_INVALID; nothing persisted (rollback)."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)

    trips_before = Trip.objects.count()
    persons_before = Person.objects.count()

    body = {
        "name": "Chain Trip",
        "currency": "EUR",
        "participants": [
            {"display_name": "A"},                          # idx 0 — self-settling
            {"display_name": "B", "settled_by_index": 0},   # idx 1 — B -> A
            {"display_name": "C", "settled_by_index": 1},   # idx 2 — C -> B (a CHAIN: B is not self-settling)
        ],
    }
    resp = api_client.post("/api/trips/setup/", body, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "OVERLAY_INVALID"

    # Atomic rollback: no trip, no persons, no categories were persisted.
    assert Trip.objects.count() == trips_before
    assert Person.objects.count() == persons_before
    assert not Trip.objects.filter(name="Chain Trip").exists()


def test_setup_out_of_range_settled_by_index_400(api_client):
    """An out-of-range settled_by_index -> 400 at the serializer (clean, not a 500)."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)
    body = {
        "name": "T",
        "participants": [
            {"display_name": "A"},
            {"display_name": "B", "settled_by_index": 9},  # out of range
        ],
    }
    resp = api_client.post("/api/trips/setup/", body, format="json")
    assert resp.status_code == 400, resp.content
    assert not Trip.objects.filter(name="T").exists()


def test_setup_blank_name_400(api_client):
    """A blank trip name -> 400 (data-quality guard), nothing persisted."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)
    resp = api_client.post(
        "/api/trips/setup/",
        {"name": "   ", "participants": [{"display_name": "A"}]},
        format="json",
    )
    assert resp.status_code == 400, resp.content


# --------------------------------------------------------------------------- #
# MEMBER-02 — managed participant + invited registered user (gets a Membership)
# --------------------------------------------------------------------------- #
def test_setup_invited_user_gets_membership(api_client):
    """A managed participant and an invited registered user both work; the invited user is a member."""
    owner = UserFactory()
    invited = UserFactory()
    api_client.force_authenticate(user=owner)

    body = {
        "name": "Trip with invite",
        "currency": "EUR",
        "participants": [
            {"display_name": "Owner-person"},                  # managed (no user)
            {"display_name": "Invited", "user": invited.id},   # invited registered user
        ],
    }
    resp = api_client.post("/api/trips/setup/", body, format="json")
    assert resp.status_code == 201, resp.content
    trip = Trip.objects.get(id=resp.json()["trip"]["id"])

    # The managed participant has no user; the invited participant carries the user FK.
    by_name = {p["display_name"]: p for p in resp.json()["persons"]}
    assert by_name["Owner-person"]["user"] is None
    assert by_name["Invited"]["user"] == invited.id

    # MEMBER-02: the invited registered user is now a trip member (can later add/edit).
    assert Membership.objects.filter(trip=trip, user=invited, role="member").exists()

    # And they can actually reach the trip's scoped surface (e.g. balances) as a member.
    api_client.force_authenticate(user=invited)
    assert api_client.get(f"/api/trips/{trip.id}/balances/").status_code == 200


def test_setup_requires_authentication(api_client):
    """An unauthenticated setup request is 401 (IsAuthenticated)."""
    resp = api_client.post(
        "/api/trips/setup/",
        {"name": "T", "participants": [{"display_name": "A"}]},
        format="json",
    )
    assert resp.status_code == 401


def test_setup_requires_at_least_one_participant(api_client):
    """An empty participants list -> 400 (a trip needs at least one participant)."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)
    resp = api_client.post(
        "/api/trips/setup/",
        {"name": "T", "participants": []},
        format="json",
    )
    assert resp.status_code == 400, resp.content
