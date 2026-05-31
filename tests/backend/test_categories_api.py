"""IDOR + read-only + fields matrix for the CATEGORIES surface (EXP-01 / EXP-03, T-06-03..05).

The executable Nyquist spec for ``GET /api/categories/?trip=<id>`` — the read-only endpoint the
SPA fetches to resolve each trip's REAL category ids + names (removing the latent
``SEEDED_CATEGORY_IDS={food:1,store:2,exc:3}`` guess that posts a FOREIGN category id -> 400 on any
2nd+ trip). Mirrors ``test_expenses_idor.py`` (the same ``api_client`` / ``UserFactory`` /
``create_trip`` analogs):

  * a MEMBER GETs ``?trip=<id>`` -> 200; each row's keys are EXACTLY ``{id, name, supports_alcohol}``
    (explicit serializer fields, never ``__all__`` — T-02-19) and the seeded names are present;
  * a NON-MEMBER GETs ``?trip=<id>`` -> 200 with body ``[]`` (the membership filter eliminates it —
    DRF object perms do NOT cover lists, Pitfall 10; the scoped queryset is the list-IDOR guard, T-06-03);
  * a member GETs ``/api/categories/`` with NO ``?trip=`` -> ``[]`` (never list every trip's categories);
  * a member GETs ``?trip=<foreign trip>`` -> ``[]`` (membership filter eliminates a trip they don't own);
  * ``POST /api/categories/`` -> 405 (``ReadOnlyModelViewSet`` routes only list/retrieve — T-06-04);
  * an UNAUTHENTICATED GET -> 401 (``IsAuthenticated`` — T-06-05).

ALL assertions are UNMARKED (sqlite-fast) — correctness + security checks that MUST run on every
default ``pytest`` (CLAUDE.md rule; the same precedent as ``test_expenses_idor.py`` /
``test_isolation.py``). These are NOT gated behind the Postgres-only marker — they run on the
default sqlite-fast DB so a correctness/IDOR regression is caught on every run.
"""

import pytest

from apps.trips.models import Category
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _trip_with_categories(owner, name="Greek Island"):
    """A trip owned by ``owner`` seeded with the three default-style categories.

    ``create_trip`` makes the trip + the owner Membership (so ``owner`` is a member); we seed the
    categories directly (the endpoint only READS them — there is no v1 create surface).
    """
    trip = create_trip(name=name, created_by=owner)
    Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    Category.objects.create(trip=trip, name="Store", supports_alcohol=False)
    Category.objects.create(trip=trip, name="Excursion", supports_alcohol=False)
    return trip


# --------------------------------------------------------------------------- #
# Positive control — a member sees the trip's categories with EXACTLY the explicit fields
# --------------------------------------------------------------------------- #
def test_member_sees_categories_with_explicit_fields(api_client):
    """A member GETs ``?trip=<id>`` -> 200; rows are EXACTLY ``{id,name,supports_alcohol}``.

    The positive control (catches a blanket-deny bug) + the field-contract assertion: the
    serializer exposes ONLY the three explicit fields (never ``__all__`` — T-02-19), matching the
    frontend ``Category`` zod schema verbatim, and ``supports_alcohol`` is carried through (it drives
    the food/alcohol UI gate).
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.get(f"/api/categories/?trip={trip.id}")
    assert resp.status_code == 200, resp.content
    rows = resp.json()
    assert {row["name"] for row in rows} >= {"Food", "Store", "Excursion"}
    # EXACTLY the explicit fields — no extra leaked columns (never "__all__").
    for row in rows:
        assert set(row) == {"id", "name", "supports_alcohol"}
    # supports_alcohol is carried through (drives the food/alcohol UI gate).
    food = next(r for r in rows if r["name"] == "Food")
    assert food["supports_alcohol"] is True


# --------------------------------------------------------------------------- #
# T-06-03 — list-IDOR: a non-member / missing / foreign trip each get []
# --------------------------------------------------------------------------- #
def test_non_member_gets_empty(api_client):
    """A NON-MEMBER GETs ``?trip=<owner's trip>`` -> 200 with body ``[]`` (never a leak).

    DRF object perms do NOT run on lists (Pitfall 10); the empty body must come from the
    membership-scoped queryset (``trip__memberships__user``) — the real list-IDOR guard (T-06-03).
    """
    owner = UserFactory()
    outsider = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=outsider)

    resp = api_client.get(f"/api/categories/?trip={trip.id}")
    assert resp.status_code == 200
    assert resp.json() == []


def test_missing_trip_param_gets_empty(api_client):
    """A member GETs ``/api/categories/`` with NO ``?trip=`` -> 200 with body ``[]``.

    A missing ``?trip=`` returns ``[]`` rather than listing every trip's categories — the SPA always
    names the trip whose categories it wants (the "you must name a trip" contract).
    """
    owner = UserFactory()
    _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.get("/api/categories/")
    assert resp.status_code == 200
    assert resp.json() == []


def test_foreign_trip_gets_empty(api_client):
    """A member of trip A GETs ``?trip=<trip B owned by someone else>`` -> ``[]``.

    The membership filter eliminates a trip the requester is not a member of, so naming a foreign
    trip id (even a real one) yields ``[]`` — never another trip's categories (T-06-03).
    """
    owner_a = UserFactory()
    owner_b = UserFactory()
    _trip_with_categories(owner_a, name="A")
    trip_b = _trip_with_categories(owner_b, name="B")
    api_client.force_authenticate(user=owner_a)

    resp = api_client.get(f"/api/categories/?trip={trip_b.id}")
    assert resp.status_code == 200
    assert resp.json() == []


# --------------------------------------------------------------------------- #
# T-06-04 — read-only: a write is 405 (ReadOnlyModelViewSet routes only list/retrieve)
# --------------------------------------------------------------------------- #
def test_write_is_405(api_client):
    """``POST /api/categories/`` (authenticated member) -> 405 (read-only surface, no mutation).

    ``ReadOnlyModelViewSet`` has no ``create`` action, so a write is 405 Method Not Allowed
    automatically (no manual method guard) — categories are seeded by ``setup_trip`` and have no v1
    mutation surface (T-06-04).
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/categories/", {"name": "X", "trip": trip.id, "supports_alcohol": False}, format="json"
    )
    assert resp.status_code == 405


# --------------------------------------------------------------------------- #
# T-06-05 — unauthenticated access is 401
# --------------------------------------------------------------------------- #
def test_unauthenticated_is_401(api_client):
    """An UNAUTHENTICATED GET -> 401 (``IsAuthenticated`` runs before the queryset — T-06-05)."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)

    resp = api_client.get(f"/api/categories/?trip={trip.id}")
    assert resp.status_code == 401
