"""Guided trip-setup endpoint (TRIP-02) + default-category seeding + MEMBER-02 invited users.

All UNMARKED (sqlite-fast) — correctness assertions that MUST run on every default ``pytest``.
``POST /api/trips/setup/`` configures a brand-new trip (owner = requester) + its participants +
the payer overlay + currency + the four default categories (Food alcohol-capable; Store/Excursion
not) in ONE atomic transaction. Covers:

  * guided setup atomic (TRIP-02): the response returns the created trip + persons + categories;
    the overlay is wired (a dependent's ``settled_by`` resolves to another new person).
  * overlay validated: a setup wiring a participant to a non-self-settling payer (a CHAIN) ->
    400 OVERLAY_INVALID and NOTHING persisted (the atomic rollback).
  * default categories: exactly Food/Store/Excursion exist with the correct supports_alcohol flags.
  * MEMBER-01 / CR-03 consent: guided setup creates ONLY managed (login-less) Persons; it does NOT
    account-link a registered ``user`` id (that would be unsolicited membership injection). A
    stray ``user`` key is ignored — no Person is linked to that account and no Membership is
    granted. Linking a registered user is a separate, consented step (MEMBER-02).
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
    # Ф6 seeds a FOURTH default, «Жильё» — see the kinds assertion in the sibling test.
    assert len(data["categories"]) == 4


# --------------------------------------------------------------------------- #
# Default categories — exactly Food/Store/Excursion/Housing, only Food supports_alcohol
# --------------------------------------------------------------------------- #
def test_setup_seeds_the_default_categories(api_client):
    """After setup, exactly the four seeds exist with the correct supports_alcohol flags."""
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
    assert cats == {
        "Еда": True,
        "Магазин": False,
        "Экскурсия": False,
        # Ф6 — the fourth default. Alcohol-free like the other two non-food seeds; what makes it
        # different is its `kind`, asserted in tests/backend/test_bookings_api.py.
        "Жильё": False,
    }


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
# MEMBER-01 / CR-03 — guided setup creates ONLY managed persons; no account-linking
# --------------------------------------------------------------------------- #
def test_setup_creates_managed_persons_only(api_client):
    """All setup participants are managed (login-less) Persons — no ``user`` FK is ever set."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)

    body = {
        "name": "Managed Trip",
        "currency": "EUR",
        "participants": [
            {"display_name": "P1"},
            {"display_name": "P2"},
        ],
    }
    resp = api_client.post("/api/trips/setup/", body, format="json")
    assert resp.status_code == 201, resp.content
    trip = Trip.objects.get(id=resp.json()["trip"]["id"])

    # Every created Person is managed (user is None) — none is account-linked.
    for p in resp.json()["persons"]:
        assert p["user"] is None
    assert not Person.objects.filter(trip=trip).exclude(user=None).exists()

    # Only the owner is a member (the create_trip owner Membership) — setup grants no others.
    assert list(Membership.objects.filter(trip=trip).values_list("user_id", "role")) == [
        (owner.id, "owner")
    ]


def test_setup_does_not_account_link_arbitrary_user(api_client):
    """CR-03 (consent): a stray ``user`` id in the payload is IGNORED — it must NOT silently
    attach a stranger's account to the requester's trip nor grant them a Membership."""
    owner = UserFactory()
    victim = UserFactory()  # an arbitrary other account the attacker tries to inject.
    api_client.force_authenticate(user=owner)

    body = {
        "name": "Injection Attempt",
        "currency": "EUR",
        "participants": [
            {"display_name": "Owner-person"},
            # An attacker tries to attach the victim's account by raw id.
            {"display_name": "Victim", "user": victim.id},
        ],
    }
    resp = api_client.post("/api/trips/setup/", body, format="json")
    assert resp.status_code == 201, resp.content
    trip = Trip.objects.get(id=resp.json()["trip"]["id"])

    # The "Victim" participant exists as a MANAGED person — NOT linked to the victim's account.
    by_name = {p["display_name"]: p for p in resp.json()["persons"]}
    assert by_name["Victim"]["user"] is None
    assert not Person.objects.filter(trip=trip, user=victim).exists()

    # The victim is NOT a member of the attacker's trip (no unsolicited membership injection).
    assert not Membership.objects.filter(trip=trip, user=victim).exists()

    # And the victim cannot reach the trip's scoped surface — a non-member 404s (not 200).
    api_client.force_authenticate(user=victim)
    assert api_client.get(f"/api/trips/{trip.id}/balances/").status_code == 404


def test_setup_nonexistent_user_id_does_not_500(api_client):
    """A non-existent ``user`` id must NOT raise a foreign-key 500 (T-03-01) — it is ignored,
    the setup succeeds, and the participant is a plain managed person."""
    owner = UserFactory()
    api_client.force_authenticate(user=owner)

    body = {
        "name": "Bad-id Trip",
        "currency": "EUR",
        "participants": [
            {"display_name": "P1", "user": 999999},  # no such user id
        ],
    }
    resp = api_client.post("/api/trips/setup/", body, format="json")
    # Clean success (the id is ignored), never a 500 stack-trace leak.
    assert resp.status_code == 201, resp.content
    trip = Trip.objects.get(id=resp.json()["trip"]["id"])
    assert not Person.objects.filter(trip=trip).exclude(user=None).exists()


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
