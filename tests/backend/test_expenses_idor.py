"""Cross-trip isolation / IDOR matrix for the EXPENSE surface (T-03-11 / T-03-12 / T-03-13).

Extends the Phase-2 trip/person IDOR matrix (test_isolation.py) to ``/api/expenses/`` — the
highest-value security domain of this phase (03-RESEARCH Security line 738; block_on: high):

  * a NON-MEMBER of trip T gets ``[]`` on ``GET /api/expenses/?trip=T`` (the list is scoped by
    membership — DRF object perms do NOT cover lists, Pitfall 10);
  * a non-member gets ``404`` on the DETAIL / PATCH / DELETE / restore of T's expense (the
    scoped queryset yields nothing — never a 200/leak, never a successful mutation);
  * an UNAUTHENTICATED client gets ``401`` on every expense route;
  * CROSS-TRIP REFERENCE (the CR-01 highest-value new threat, T-03-12): a member of T1 POSTing
    an expense to T1 whose ``payments[].payer`` / ``participations[].person`` / ``category`` is
    an id belonging to T2 -> ``400`` (the serializer same-trip guard), never a cross-trip create,
    nothing persisted;
  * MASS-ASSIGNMENT (T-03-13): a POST forging ``created_by`` / ``status`` / ``trip`` is ignored
    — the created row's ``created_by`` is the request user and ``status`` is active.

ALL assertions are unmarked (sqlite-fast) — correctness + security checks that MUST run on every
default ``pytest`` (CLAUDE.md rule; the same precedent as test_person_write_api.py / test_isolation.py).
"""

import datetime

import pytest

from apps.expenses.models import Expense
from apps.trips.models import Category, Membership, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _trip_with_expense(owner, name="Greek Island"):
    """A trip owned by ``owner`` with one valid persisted expense (via the real API path)."""
    trip = create_trip(name=name, created_by=owner)
    cat = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    expense = Expense.objects.create(
        trip=trip, category=cat, date=datetime.date.today(), total="30.00",
        overlay_snapshot=[], created_by=owner,
    )
    from apps.expenses.models import Participation, Payment

    Payment.objects.create(expense=expense, trip=trip, payer=a, amount="30.00")
    Participation.objects.create(expense=expense, trip=trip, person=a, ate=True, drank=False)
    return trip, cat, a, expense


# --------------------------------------------------------------------------- #
# Positive control — a member sees their own expense (catches a blanket-deny bug)
# --------------------------------------------------------------------------- #
def test_member_sees_own_expense(api_client):
    """A trip member sees their expense on the list and 200 on the detail."""
    owner = UserFactory()
    trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    list_resp = api_client.get(f"/api/expenses/?trip={trip.id}")
    assert list_resp.status_code == 200
    ids = [row["id"] for row in list_resp.json()["results"]]
    assert expense.id in ids

    detail = api_client.get(f"/api/expenses/{expense.id}/")
    assert detail.status_code == 200
    assert detail.json()["expense"]["id"] == expense.id


# --------------------------------------------------------------------------- #
# T-03-11 — a non-member cannot see / mutate another trip's expense
# --------------------------------------------------------------------------- #
def test_nonmember_gets_empty_list(api_client):
    """A non-member gets [] on the expense list (the list-view IDOR check — Pitfall 10)."""
    owner = UserFactory()
    outsider = UserFactory()
    trip, _cat, _a, _expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=outsider)

    resp = api_client.get(f"/api/expenses/?trip={trip.id}")
    assert resp.status_code == 200
    # Object perms do NOT run on lists; the empty page must come from queryset scoping.
    assert resp.json()["results"] == []


def test_nonmember_404_on_detail_and_writes(api_client):
    """A non-member gets 404 on detail / PATCH / DELETE / restore of another trip's expense."""
    owner = UserFactory()
    outsider = UserFactory()
    trip, cat, a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=outsider)

    assert api_client.get(f"/api/expenses/{expense.id}/").status_code == 404

    patch_body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "99.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "99.00"}], "reason": "hijack",
    }
    assert api_client.patch(f"/api/expenses/{expense.id}/", patch_body, format="json").status_code == 404
    assert api_client.delete(f"/api/expenses/{expense.id}/", {"reason": "hijack"}, format="json").status_code == 404
    assert api_client.post(f"/api/expenses/{expense.id}/restore/", {"reason": "x"}, format="json").status_code == 404

    # Nothing was mutated — the expense is unchanged and still active.
    expense.refresh_from_db()
    assert str(expense.total) == "30.00"
    assert expense.status == "active"


def test_nonmember_404_on_disabled_foreign_expense_delete_and_restore(api_client):
    """WR-04: an outsider DELETEing / restoring another trip's DISABLED expense gets 404, NOT 409.

    ``destroy``/``restore`` switch to ``all_objects`` so a disabled row is resolvable (for the
    CC-71 re-disable 409 and the restore target). The membership filter is STILL applied in that
    branch, so a non-member must never resolve a foreign disabled row — they get 404, never the
    409 (which would leak the disabled row's existence to a stranger). Pins that the ``all_objects``
    branch never widens cross-trip visibility for tombstoned rows.
    """
    owner = UserFactory()
    outsider = UserFactory()
    trip, _cat, _a, expense = _trip_with_expense(owner)

    # Owner disables their own expense (now a tombstoned row, resolvable only via all_objects).
    api_client.force_authenticate(user=owner)
    assert api_client.delete(
        f"/api/expenses/{expense.id}/", {"reason": "owner disables"}, format="json"
    ).status_code in (200, 204)

    # The outsider probes DELETE + restore of that DISABLED foreign expense -> 404 both times.
    api_client.force_authenticate(user=outsider)
    assert api_client.delete(
        f"/api/expenses/{expense.id}/", {"reason": "hijack"}, format="json"
    ).status_code == 404
    assert api_client.post(
        f"/api/expenses/{expense.id}/restore/", {"reason": "hijack"}, format="json"
    ).status_code == 404

    # Untouched: still disabled, never resurrected or re-disabled by the outsider.
    expense.refresh_from_db()
    assert expense.status == "disabled"


def test_nonmember_cannot_create_in_foreign_trip(api_client):
    """A non-member POSTing an expense into a foreign trip gets 404 — never a cross-trip create."""
    owner = UserFactory()
    outsider = UserFactory()
    trip, cat, a, _expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=outsider)

    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    resp = api_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 404, resp.content
    # Only the owner's original expense exists in the trip.
    assert Expense.objects.filter(trip=trip).count() == 1


# --------------------------------------------------------------------------- #
# T-03-11 — unauthenticated access is 401 on every expense route
# --------------------------------------------------------------------------- #
def test_unauthenticated_401(api_client):
    """An unauthenticated request to any expense route is 401 (default IsAuthenticated)."""
    owner = UserFactory()
    trip, _cat, _a, expense = _trip_with_expense(owner)

    assert api_client.get(f"/api/expenses/?trip={trip.id}").status_code == 401
    assert api_client.get(f"/api/expenses/{expense.id}/").status_code == 401
    assert api_client.post("/api/expenses/", {}, format="json").status_code == 401
    assert api_client.delete(f"/api/expenses/{expense.id}/").status_code == 401
    assert api_client.post(f"/api/expenses/{expense.id}/restore/", {}, format="json").status_code == 401


# --------------------------------------------------------------------------- #
# T-03-12 — cross-trip reference (CR-01, the highest-value new threat) -> 400
# --------------------------------------------------------------------------- #
def test_cross_trip_payer_reference_400(api_client):
    """A member of T1 POSTing an expense whose payer belongs to T2 -> 400, nothing persisted."""
    member = UserFactory()
    trip_a = create_trip(name="A", created_by=member)
    trip_b = create_trip(name="B", created_by=member)  # same member owns both -> fully authorized.
    cat_a = Category.objects.create(trip=trip_a, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip_a, display_name="A")
    b_payer = Person.objects.create(trip=trip_b, display_name="B-payer")  # foreign payer.
    api_client.force_authenticate(user=member)

    body = {
        "trip": trip_a.id, "category": cat_a.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": b_payer.id, "amount": "30.00"}],  # cross-trip!
    }
    resp = api_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 400, resp.content
    assert "payments" in resp.json()  # serializer field error
    assert Expense.objects.filter(trip=trip_a).count() == 0


def test_cross_trip_person_reference_400(api_client):
    """A participations[].person belonging to T2 -> 400, nothing persisted."""
    member = UserFactory()
    trip_a = create_trip(name="A", created_by=member)
    trip_b = create_trip(name="B", created_by=member)
    cat_a = Category.objects.create(trip=trip_a, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip_a, display_name="A")
    b_person = Person.objects.create(trip=trip_b, display_name="B-person")  # foreign participant.
    api_client.force_authenticate(user=member)

    body = {
        "trip": trip_a.id, "category": cat_a.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": b_person.id, "ate": True}],  # cross-trip!
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    resp = api_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 400, resp.content
    assert "participations" in resp.json()
    assert Expense.objects.filter(trip=trip_a).count() == 0


def test_cross_trip_category_reference_400(api_client):
    """A category belonging to T2 -> 400, nothing persisted."""
    member = UserFactory()
    trip_a = create_trip(name="A", created_by=member)
    trip_b = create_trip(name="B", created_by=member)
    cat_b = Category.objects.create(trip=trip_b, name="Food", supports_alcohol=True)  # foreign cat.
    a = Person.objects.create(trip=trip_a, display_name="A")
    api_client.force_authenticate(user=member)

    body = {
        "trip": trip_a.id, "category": cat_b.id, "date": TODAY, "total": "30.00",  # cross-trip!
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    resp = api_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 400, resp.content
    assert "category" in resp.json()
    assert Expense.objects.filter(trip=trip_a).count() == 0


# --------------------------------------------------------------------------- #
# T-03-13 — mass-assignment: forged created_by / status / trip are ignored
# --------------------------------------------------------------------------- #
def test_mass_assignment_ignored(api_client):
    """A POST forging created_by/status is ignored — created_by is the request user, status active."""
    owner = UserFactory()
    other = UserFactory()
    trip = create_trip(name="A", created_by=owner)
    cat = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    api_client.force_authenticate(user=owner)

    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
        # Forged server-set fields — must be ignored.
        "created_by": other.id,
        "status": "disabled",
    }
    resp = api_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 201, resp.content
    expense = Expense.objects.get(id=resp.json()["expense"]["id"])
    # created_by is the REQUEST user (server-set), not the forged id; status is active.
    assert expense.created_by_id == owner.id
    assert expense.status == "active"


# --------------------------------------------------------------------------- #
# Server-side ?trip= list filtering — a two-trip user gets only the requested trip's expenses
# --------------------------------------------------------------------------- #
def test_expense_list_trip_filter_isolates_to_requested_trip(api_client):
    """A user in BOTH trip A and B gets ONLY A's expenses on GET /api/expenses/?trip=A.

    Before the additive ?trip= narrowing the list was scoped by membership alone, so a multi-trip
    user saw every trip's expenses (leaking into the history feed + breaking cursor pagination). The
    membership scope (IDOR guard) is preserved — the filter only narrows within the user's own trips.
    """
    owner = UserFactory()
    trip_a, _cat_a, _a, exp_a = _trip_with_expense(owner, name="A")
    trip_b, _cat_b, _b, exp_b = _trip_with_expense(owner, name="B")
    api_client.force_authenticate(user=owner)

    resp = api_client.get(f"/api/expenses/?trip={trip_a.id}")
    assert resp.status_code == 200, resp.content
    ids = {row["id"] for row in resp.json()["results"]}
    assert exp_a.id in ids
    assert exp_b.id not in ids
