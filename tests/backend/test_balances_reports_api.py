"""Spend reports (RPT-01 by-category, RPT-02 by-payer) + the pure overlay round-trip (CC-23).

All UNMARKED (sqlite-fast) — correctness assertions that MUST run on every default ``pytest``
(CLAUDE.md rule; the jsonb-FIDELITY proof is deferred to test_overlay_snapshot_jsonb.py, the
postgres-marked file). Covers:

  * RPT-01 (by_category): expenses in two categories -> ``by_category`` sums each category's
    ACTIVE-expense totals (money as strings); a soft-deleted expense is excluded.
  * RPT-02 (by_payer): ``by_payer`` is the rolled-up CHARGE per payer across the ACTIVE ledger
    (a dependent's share rolls up onto its payer via the frozen overlay snapshot — CC-23); a
    soft-deleted expense is excluded.
  * reports IDOR (T-03-17): a non-member gets 404 on ``GET .../reports/``; unauth 401.
  * overlay_snapshot pure round-trip (CC-23): ``_overlay_from_snapshot(_capture_overlay_snapshot(trip))``
    reconstructs a valid PayerOverlay on sqlite-fast (pure logic — never gated behind postgres).
"""

import datetime

import pytest

from apps.expenses.models import Expense, Participation, Payment
from apps.expenses.services import _capture_overlay_snapshot, _overlay_from_snapshot
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _persist_expense(trip, category, *, total, persons_ate, payer, overlay_snapshot=None):
    """Persist an expense where everyone in ``persons_ate`` ate equally and ``payer`` paid the whole total."""
    expense = Expense.objects.create(
        trip=trip, category=category, date=datetime.date.today(), total=total,
        overlay_snapshot=overlay_snapshot or [], created_by=trip.created_by,
    )
    Payment.objects.create(expense=expense, trip=trip, payer=payer, amount=total)
    for p in persons_ate:
        Participation.objects.create(expense=expense, trip=trip, person=p, ate=True, drank=False)
    return expense


def _by_category(report):
    return {row["category"]: row for row in report["by_category"]}


def _by_payer(report):
    return {row["payer"]: row["total"] for row in report["by_payer"]}


# --------------------------------------------------------------------------- #
# RPT-01 — spend-by-category sums each category's active-expense totals
# --------------------------------------------------------------------------- #
def test_reports_by_category(api_client):
    """Two categories with different spend -> by_category sums each (money as strings)."""
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    food = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    store = Category.objects.create(trip=trip, name="Store", supports_alcohol=False)
    a = Person.objects.create(trip=trip, display_name="A")
    # Two food bills (30 + 20 = 50) and one store bill (12).
    _persist_expense(trip, food, total="30.00", persons_ate=[a], payer=a)
    _persist_expense(trip, food, total="20.00", persons_ate=[a], payer=a)
    _persist_expense(trip, store, total="12.00", persons_ate=[a], payer=a)
    api_client.force_authenticate(user=owner)

    report = api_client.get(f"/api/trips/{trip.id}/reports/").json()
    bycat = _by_category(report)
    assert bycat[food.id]["name"] == "Food"
    assert bycat[food.id]["total"] == "50.00"
    assert bycat[store.id]["total"] == "12.00"
    # Money is a STRING on the wire (CC-38).
    assert isinstance(bycat[food.id]["total"], str)


def test_reports_by_category_excludes_softdeleted(api_client):
    """A soft-deleted expense drops out of by_category (active ledger only — CC-25)."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    food = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    keep = _persist_expense(trip, food, total="30.00", persons_ate=[a], payer=a)
    drop = _persist_expense(trip, food, total="20.00", persons_ate=[a], payer=a)
    api_client.force_authenticate(user=owner)

    # Soft-delete one of the two food bills via the API.
    assert api_client.delete(f"/api/expenses/{drop.id}/", {"reason": "wrong"}, format="json").status_code == 204

    report = api_client.get(f"/api/trips/{trip.id}/reports/").json()
    bycat = _by_category(report)
    # Only the surviving 30.00 bill counts.
    assert bycat[food.id]["total"] == "30.00"
    assert keep.id  # (referenced for clarity)


# --------------------------------------------------------------------------- #
# RPT-02 — spend-by-payer is the rolled-up charge per payer across the active ledger
# --------------------------------------------------------------------------- #
def test_reports_by_payer_rolled_up_charge(api_client):
    """by_payer = the rolled-up charge per payer (a dependent rolls up onto its payer — CC-23)."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    food = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    b = Person.objects.create(trip=trip, display_name="B")        # self-settling
    b_dep = Person.objects.create(trip=trip, display_name="B-dep", settled_by=b)  # rolls up to B

    # A 30 bill split equally among A, B, B-dep (10 each). B-dep's 10 rolls up onto B, so the
    # CHARGE is {A: 10, B: 20}. The frozen overlay snapshot records B-dep -> B.
    snapshot = _capture_overlay_snapshot(trip)
    _persist_expense(trip, food, total="30.00", persons_ate=[a, b, b_dep], payer=a, overlay_snapshot=snapshot)
    api_client.force_authenticate(user=owner)

    report = api_client.get(f"/api/trips/{trip.id}/reports/").json()
    bypayer = _by_payer(report)
    assert bypayer[a.id] == "10.00"
    assert bypayer[b.id] == "20.00"
    # B-dep does NOT appear as a payer (their charge rolled up onto B).
    assert b_dep.id not in bypayer
    assert isinstance(report["by_payer"][0]["total"], str)


def test_reports_by_payer_excludes_softdeleted(api_client):
    """A soft-deleted expense drops out of by_payer too (active ledger only)."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    food = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    keep = _persist_expense(trip, food, total="30.00", persons_ate=[a], payer=a)
    drop = _persist_expense(trip, food, total="50.00", persons_ate=[a], payer=a)
    api_client.force_authenticate(user=owner)

    api_client.delete(f"/api/expenses/{drop.id}/", {"reason": "dup"}, format="json")
    report = api_client.get(f"/api/trips/{trip.id}/reports/").json()
    bypayer = _by_payer(report)
    # Only the surviving 30.00 bill's charge counts (A consumed 30 on the kept bill).
    assert bypayer[a.id] == "30.00"
    assert keep.id


# --------------------------------------------------------------------------- #
# Reports IDOR (T-03-17) — non-member 404, unauth 401
# --------------------------------------------------------------------------- #
def test_reports_nonmember_404(api_client):
    """A non-member gets 404 on the reports singleton (membership-scoped trip resolution)."""
    owner = UserFactory()
    outsider = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    api_client.force_authenticate(user=outsider)
    assert api_client.get(f"/api/trips/{trip.id}/reports/").status_code == 404


def test_reports_unauthenticated_401(api_client):
    """An unauthenticated request to the reports route is 401."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    assert api_client.get(f"/api/trips/{trip.id}/reports/").status_code == 401


# --------------------------------------------------------------------------- #
# overlay_snapshot pure round-trip (CC-23) — UNMARKED, runs on sqlite-fast
# --------------------------------------------------------------------------- #
def test_overlay_snapshot_pure_round_trip():
    """_overlay_from_snapshot(_capture_overlay_snapshot(trip)) reconstructs a valid PayerOverlay.

    Pure capture/restore logic — the CC-23 correctness assertion that MUST run on the default
    sqlite-fast run (never gated behind @pytest.mark.postgres). The jsonb byte-fidelity proof is
    deferred to test_overlay_snapshot_jsonb.py.
    """
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    b = Person.objects.create(trip=trip, display_name="B")              # self-settling payer
    b_dep = Person.objects.create(trip=trip, display_name="B-dep", settled_by=b)  # rolls up to B
    Person.objects.create(trip=trip, display_name="A")                  # self-settling (omitted)

    snapshot = _capture_overlay_snapshot(trip)
    # Only the non-null pair (B-dep -> B) is captured; self-settling persons are absent.
    assert snapshot == [[b_dep.id, b.id]]

    overlay = _overlay_from_snapshot(snapshot)
    # The reconstructed overlay resolves B-dep onto B and a self-settling person onto themselves.
    assert overlay.resolve(b_dep.id) == b.id
    assert overlay.resolve(b.id) == b.id
    assert overlay.resolve(99999) == 99999  # an unknown person self-settles (PayerOverlay default)
