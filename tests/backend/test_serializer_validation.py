"""Serializer-level field validation: currency allowlist (WR-05) + blank names (IN-04).

These drive the real /api/trips/ and /api/persons/ endpoints to prove the field guards run
on the API write path (the model layer has no currency/blank guard, so the serializer is the
enforcement point). Pure logic — no Postgres required, so unmarked.
"""

import pytest

from apps.trips.models import Person, Trip
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# WR-05 — currency allowlist
# --------------------------------------------------------------------------- #
def test_create_trip_junk_currency_rejected_400(authenticated_client):
    """A junk 3-letter code (XXX) is rejected 400 — the old length-only check passed it."""
    resp = authenticated_client.post(
        "/api/trips/", {"name": "Trip", "currency": "XXX"}, format="json"
    )
    assert resp.status_code == 400, resp.content
    assert "currency" in resp.json()


def test_create_trip_numeric_currency_rejected_400(authenticated_client):
    """A numeric '123' code is rejected (not alphabetic)."""
    resp = authenticated_client.post(
        "/api/trips/", {"name": "Trip", "currency": "123"}, format="json"
    )
    assert resp.status_code == 400, resp.content
    assert "currency" in resp.json()


def test_create_trip_known_currency_lowercased_ok(authenticated_client):
    """A known 2-minor-unit code is accepted and normalised to upper-case (gbp -> GBP)."""
    resp = authenticated_client.post(
        "/api/trips/", {"name": "London", "currency": "gbp"}, format="json"
    )
    assert resp.status_code == 201, resp.content
    assert resp.json()["currency"] == "GBP"


def test_create_trip_non_2decimal_currency_rejected_400(authenticated_client):
    """JPY (0 minor units) is rejected: the v1 money path is hardcoded to exponent 2, so a
    non-2-decimal code would be split on the wrong scale (TRIP-4). The allowlist no longer
    whitelists codes the money path provably cannot handle."""
    resp = authenticated_client.post(
        "/api/trips/", {"name": "Tokyo", "currency": "JPY"}, format="json"
    )
    assert resp.status_code == 400, resp.content
    assert "currency" in resp.json()


# --------------------------------------------------------------------------- #
# IN-04 — whitespace-only names rejected
# --------------------------------------------------------------------------- #
def test_create_trip_whitespace_name_rejected_400(authenticated_client):
    """A whitespace-only trip name is rejected 400 (no blank-looking trips)."""
    resp = authenticated_client.post(
        "/api/trips/", {"name": "   "}, format="json"
    )
    assert resp.status_code == 400, resp.content
    assert "name" in resp.json()


def test_create_person_whitespace_display_name_rejected_400(api_client):
    """A whitespace-only Person display_name is rejected 400, nothing persisted."""
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "   "},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "display_name" in resp.json()
    assert not Person.objects.filter(trip=trip).exists()


def test_create_trip_name_is_stripped(authenticated_client):
    """A name with surrounding whitespace is stored stripped."""
    resp = authenticated_client.post(
        "/api/trips/", {"name": "  Greek Island  "}, format="json"
    )
    assert resp.status_code == 201, resp.content
    trip = Trip.objects.get(pk=resp.json()["id"])
    assert trip.name == "Greek Island"
