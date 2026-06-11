"""Cross-trip isolation / IDOR test matrix (AUTH-04, TRIP-04).

These tests drive the REAL trip/person endpoints through DRF's APIClient and prove the
IDOR defense the phase hangs on (RESEARCH Pattern 3 / Pitfall 10):

  * DRF object-level permissions are NOT applied to LIST endpoints, so scoping
    ``get_queryset()`` by trip membership (``TripScopedQuerysetMixin``) is the only correct
    enforcement point. A non-member therefore gets ``[]`` on a list — NOT another trip's data.
  * On a DETAIL of another trip's object the scoped queryset yields a 404 (the object is
    simply not in the member's queryset) — never a 200 leak.
  * An unauthenticated request is rejected with 401 (default ``IsAuthenticated``).

The matrix below asserts both the negative cases (non-member ``[]``/404, writes blocked,
unauthenticated 401) AND a positive control (a member DOES see their own trip) so a
blanket-deny bug cannot pass silently.

At least one test exercises the genuine cookie-login path from 02-02 (``_login`` helper)
in addition to ``force_authenticate``, to prove the real auth wiring scopes correctly.
"""

import pytest

from apps.trips.models import Category, Membership, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _make_trip_with_data(owner):
    """Create a trip owned by ``owner`` plus a Person and a Category in it."""
    trip = create_trip(name="Greek Island", created_by=owner)
    person = Person.objects.create(trip=trip, display_name="Женя")
    Category.objects.create(trip=trip, name="Food")
    return trip, person


def _login(api_client, user, password="pw"):
    """Authenticate ``api_client`` via the real 02-02 cookie-login endpoint.

    Sets the ``tbp-access`` / ``tbp-refresh`` httpOnly cookies on the client; subsequent
    requests are authenticated by ``JWTCookieAuthentication`` exactly as a browser would be.
    """
    resp = api_client.post(
        "/api/auth/login/",
        {"email": user.email, "password": password},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    return api_client


# --------------------------------------------------------------------------- #
# Positive control — a member sees their own trip (catches a blanket-deny bug)
# --------------------------------------------------------------------------- #
def test_member_sees_own_trip(api_client):
    """A trip owner sees their trip on the list and 200 on the detail (cookie-login path)."""
    owner = UserFactory()
    trip, _person = _make_trip_with_data(owner)
    _login(api_client, owner)

    list_resp = api_client.get("/api/trips/")
    assert list_resp.status_code == 200
    # SCALE-PAGINATION: the list is now a {next,previous,results} envelope, not a bare array. The
    # explicit `results` key assertion is the regression guard — a revert to a bare array fails here.
    body = list_resp.json()
    assert "results" in body
    ids = [row["id"] for row in body["results"]]
    assert trip.id in ids

    detail_resp = api_client.get(f"/api/trips/{trip.id}/")
    assert detail_resp.status_code == 200
    assert detail_resp.json()["id"] == trip.id


# --------------------------------------------------------------------------- #
# TRIP-01 / TRIP-04 — create a trip via the endpoint (EUR default + owner membership)
# --------------------------------------------------------------------------- #
def test_create_trip_via_api_makes_eur_owner(authenticated_client, user):
    """POST /api/trips/ with {name} creates an EUR trip with the creator as owner."""
    resp = authenticated_client.post("/api/trips/", {"name": "Tokyo"}, format="json")
    assert resp.status_code == 201, resp.content
    body = resp.json()
    assert body["name"] == "Tokyo"
    assert body["currency"] == "EUR"  # default currency (TRIP-01)
    # The creator is now an owner Membership of the new trip (TRIP-04 / create_trip service).
    assert Membership.objects.filter(
        trip_id=body["id"], user=user, role="owner"
    ).exists()


# --------------------------------------------------------------------------- #
# AUTH-04 / TRIP-04 — non-member cannot access another user's trip
# --------------------------------------------------------------------------- #
def test_nonmember_cannot_access_trip(api_client):
    """User B (not a member of A's trip) gets [] on list and 404 on A's detail.

    This is THE list-view IDOR check (Pitfall 10): object permissions do not run on the
    list endpoint, so the empty list must come from queryset scoping, not object perms.
    """
    user_a = UserFactory()
    user_b = UserFactory()
    trip_a, _person = _make_trip_with_data(user_a)

    api_client.force_authenticate(user=user_b)

    # LIST: B sees none of A's trips (no leak). The paginated envelope's results is empty — the
    # membership scope is applied BEFORE pagination, so the page never leaks another user's rows.
    list_resp = api_client.get("/api/trips/")
    assert list_resp.status_code == 200
    assert list_resp.json()["results"] == []

    # DETAIL: A's trip is not in B's scoped queryset -> EXACTLY 404 (never a 200 leak).
    # Asserting exactly 404 (not "in (403, 404)") proves the queryset scoping is the gate:
    # get_object() 404s the non-member before IsTripMember.has_object_permission runs
    # (WR-03 — the permission's own behavior is unit-tested in test_permissions.py).
    detail_resp = api_client.get(f"/api/trips/{trip_a.id}/")
    assert detail_resp.status_code == 404


def test_nonmember_cannot_access_persons(api_client):
    """User B gets [] on the persons list and 404 on A's person detail (PersonViewSet scope).

    The PersonViewSet scopes by ``trip__memberships__user``; B is in no trip, so the list is
    empty and A's person 404s — the same IDOR guarantee applied to a trip-CHILD model.
    """
    user_a = UserFactory()
    user_b = UserFactory()
    _trip_a, person_a = _make_trip_with_data(user_a)

    api_client.force_authenticate(user=user_b)

    list_resp = api_client.get("/api/persons/")
    assert list_resp.status_code == 200
    assert list_resp.json()["results"] == []

    detail_resp = api_client.get(f"/api/persons/{person_a.id}/")
    assert detail_resp.status_code == 404


def test_member_sees_own_persons(api_client):
    """Positive control for persons: A sees A's person on the list and 200 on the detail."""
    owner = UserFactory()
    _trip, person = _make_trip_with_data(owner)
    api_client.force_authenticate(user=owner)

    list_resp = api_client.get("/api/persons/")
    assert list_resp.status_code == 200
    # Envelope-shape proof (regression guard) + the positive membership assertion.
    body = list_resp.json()
    assert "results" in body
    assert person.id in [row["id"] for row in body["results"]]

    detail_resp = api_client.get(f"/api/persons/{person.id}/")
    assert detail_resp.status_code == 200
    assert detail_resp.json()["id"] == person.id


# --------------------------------------------------------------------------- #
# AUTH-04 — non-member writes are blocked and never mutate A's data
# --------------------------------------------------------------------------- #
def test_nonmember_write_blocked(api_client):
    """User B's PATCH/DELETE on A's trip and person return 404/403 and mutate nothing.

    The scoped queryset means A's objects are not in B's queryset, so an unsafe request
    resolves to 404 (or 403 if object perms run first) — never a successful mutation.
    """
    user_a = UserFactory()
    user_b = UserFactory()
    trip_a, person_a = _make_trip_with_data(user_a)
    original_trip_name = trip_a.name
    original_person_name = person_a.display_name

    api_client.force_authenticate(user=user_b)

    # PATCH A's trip — blocked.
    trip_patch = api_client.patch(
        f"/api/trips/{trip_a.id}/", {"name": "Hijacked"}, format="json"
    )
    assert trip_patch.status_code in (403, 404)

    # DELETE A's trip — blocked.
    trip_delete = api_client.delete(f"/api/trips/{trip_a.id}/")
    assert trip_delete.status_code in (403, 404)

    # PATCH A's person — blocked.
    person_patch = api_client.patch(
        f"/api/persons/{person_a.id}/", {"display_name": "Hijacked"}, format="json"
    )
    assert person_patch.status_code in (403, 404)

    # DELETE A's person — blocked.
    person_delete = api_client.delete(f"/api/persons/{person_a.id}/")
    assert person_delete.status_code in (403, 404)

    # Nothing was mutated: A's rows are unchanged (read via the unscoped manager).
    trip_a.refresh_from_db()
    person_a.refresh_from_db()
    assert trip_a.name == original_trip_name
    assert person_a.display_name == original_person_name


# --------------------------------------------------------------------------- #
# AUTH-04 — unauthenticated access is 401
# --------------------------------------------------------------------------- #
def test_unauthenticated_401(api_client):
    """An unauthenticated request to a trip endpoint is rejected with 401.

    The default ``IsAuthenticated`` permission (02-01) rejects credential-less requests
    before any queryset scoping runs.
    """
    list_resp = api_client.get("/api/trips/")
    assert list_resp.status_code == 401

    persons_resp = api_client.get("/api/persons/")
    assert persons_resp.status_code == 401
