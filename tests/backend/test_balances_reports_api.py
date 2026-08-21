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
from decimal import Decimal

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


# --------------------------------------------------------------------------- #
# Ф2 (phase 2) — personal line items through the trip-level balances + reports fold.
#
# ``compute_trip_balances`` is hand-rolled (it splices settlements in POST-engine) and therefore
# bypasses ``compute_balances``' own INV-4/INV-5 guards — it replicates them with an explicit
# raise. Dishes are the first new money layer to reach that fold since it was written, so these
# tests prove the conservation still holds ACROSS a multi-expense ledger with a settlement in it,
# not just inside one expense. UNMARKED (sqlite-fast) — correctness assertions.
# --------------------------------------------------------------------------- #
def _dish_trip(owner):
    """A 4-person trip where Юля settles through Тимофей, plus a food category."""
    trip = create_trip(name="Greek Island", created_by=owner)
    food = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    zhenya = Person.objects.create(trip=trip, display_name="Женя")
    tolya = Person.objects.create(trip=trip, display_name="Толя")
    timofey = Person.objects.create(trip=trip, display_name="Тимофей")
    yulya = Person.objects.create(trip=trip, display_name="Юля", settled_by=timofey)
    return trip, food, {"Женя": zhenya, "Толя": tolya, "Тимофей": timofey, "Юля": yulya}


def test_balances_recompute_with_dishes_sums_to_zero(api_client):
    """INV-4 across the whole ledger: with dishes AND a settlement folded in, the per-payer
    balances still sum to exactly zero and each pair carries at most one edge (INV-5).

    The fold raises an ``AssertionError`` (an explicit raise — ``python -O`` strips ``assert``)
    if either invariant breaks, so a silent conservation bug would surface as a 500 here rather
    than as a wrong number on the trip.
    """
    owner = UserFactory()
    trip, food, p = _dish_trip(owner)
    api_client.force_authenticate(user=owner)

    # Bill 1 — 60.00: Юля's own 20.00 dish + 40.00 shared food over the other three (13.34/13.33/
    # 13.33 — an indivisible remainder, so the dish coexists with a real largest-remainder cent).
    b1 = api_client.post(
        "/api/expenses/",
        {
            "trip": trip.id, "category": food.id, "date": TODAY, "total": "60.00",
            "participations": [
                {"person": p["Женя"].id, "ate": True},
                {"person": p["Толя"].id, "ate": True},
                {"person": p["Тимофей"].id, "ate": True},
                {"person": p["Юля"].id, "ate": False},
            ],
            "personal_items": [{"person": p["Юля"].id, "title": "рыба", "amount": "20.00"}],
            "payments": [{"payer": p["Женя"].id, "amount": "60.00"}],
        },
        format="json",
    )
    assert b1.status_code == 201, b1.content

    # Bill 2 — 30.00, no dishes at all, split over everyone (the mixed-ledger case).
    b2 = api_client.post(
        "/api/expenses/",
        {
            "trip": trip.id, "category": food.id, "date": TODAY, "total": "30.00",
            "participations": [
                {"person": q.id, "ate": True} for q in p.values()
            ],
            "payments": [{"payer": p["Толя"].id, "amount": "30.00"}],
        },
        format="json",
    )
    assert b2.status_code == 201, b2.content

    # A real transfer on top — settlements fold in POST-engine, so they exercise the hand-rolled
    # half of the conservation check.
    s = api_client.post(
        "/api/settlements/",
        {
            "trip": trip.id,
            "from_payer": p["Тимофей"].id,
            "to_payer": p["Женя"].id,
            "amount": "10.00",
            "date": TODAY,
        },
        format="json",
    )
    assert s.status_code == 201, s.content

    balances = api_client.get(f"/api/trips/{trip.id}/balances/")
    assert balances.status_code == 200, balances.content
    data = balances.json()

    # INV-4: the whole ledger conserves money to the cent.
    assert sum(Decimal(row["balance"]) for row in data["per_payer"]) == Decimal("0.00")
    # INV-5: at most one edge per unordered pair, every amount strictly positive.
    pairs = [frozenset((e["debtor"], e["creditor"])) for e in data["edges"]]
    assert len(pairs) == len(set(pairs))
    assert all(Decimal(e["amount"]) > 0 for e in data["edges"])
    # Юля holds no balance of her own — her dish sits on Тимофей's node.
    assert p["Юля"].id not in {row["payer"] for row in data["per_payer"]}
    # And that node really carries the dish: 20.00 (dish) + 13.33..13.34 (bill 2) is what he owes,
    # net of the 10.00 he already transferred — the point is only that it is a real, signed number.
    by_payer = {row["payer"]: Decimal(row["balance"]) for row in data["per_payer"]}
    assert by_payer[p["Тимофей"].id] < 0


def test_soft_deleting_a_dish_bill_reopens_the_pair(api_client):
    """CC-25/CC-67 with dishes: soft-deleting the bill that carried the dish removes its whole
    contribution — the dish does not linger on the owner's payer node."""
    from apps.expenses.models import Expense

    owner = UserFactory()
    trip, food, p = _dish_trip(owner)
    api_client.force_authenticate(user=owner)

    created = api_client.post(
        "/api/expenses/",
        {
            "trip": trip.id, "category": food.id, "date": TODAY, "total": "40.00",
            "participations": [
                {"person": p["Женя"].id, "ate": True},
                {"person": p["Юля"].id, "ate": False},
            ],
            "personal_items": [{"person": p["Юля"].id, "amount": "16.00"}],
            "payments": [{"payer": p["Женя"].id, "amount": "40.00"}],
        },
        format="json",
    ).json()
    eid = created["expense"]["id"]

    # Тимофей (Юля's payer node) owes Женя exactly the dish.
    before = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    assert before["edges"] == [
        {"debtor": p["Тимофей"].id, "creditor": p["Женя"].id, "amount": "16.00"}
    ]

    assert api_client.delete(
        f"/api/expenses/{eid}/", {"reason": "не тот чек"}, format="json"
    ).status_code == 204
    after = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    assert after["edges"] == []
    assert after["per_payer"] == []
    # The row (and its dish) still exist — soft-delete only, never a hard delete.
    assert Expense.all_objects.get(id=eid).personal_items.count() == 1


def test_reports_by_payer_carries_the_dish_charge(api_client):
    """RPT-02 with dishes: the rolled-up CHARGE per payer includes the dish, whole, on the
    owner's settling payer — and ``by_category`` still sums the stored totals unchanged."""
    owner = UserFactory()
    trip, food, p = _dish_trip(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/expenses/",
        {
            "trip": trip.id, "category": food.id, "date": TODAY, "total": "60.00",
            "participations": [
                {"person": p["Женя"].id, "ate": True},
                {"person": p["Толя"].id, "ate": True},
                {"person": p["Юля"].id, "ate": False},
            ],
            "personal_items": [{"person": p["Юля"].id, "amount": "24.00"}],
            "payments": [{"payer": p["Женя"].id, "amount": "60.00"}],
        },
        format="json",
    )
    assert resp.status_code == 201, resp.content

    report = api_client.get(f"/api/trips/{trip.id}/reports/").json()
    bypayer = _by_payer(report)
    # 60.00 − 24.00 dish = 36.00 shared food over Женя + Толя = 18.00 each.
    assert bypayer[p["Женя"].id] == "18.00"
    assert bypayer[p["Толя"].id] == "18.00"
    # Юля's dish rolls up WHOLE onto Тимофей, who ate nothing on this bill.
    assert bypayer[p["Тимофей"].id] == "24.00"
    assert p["Юля"].id not in bypayer
    assert sum(Decimal(v) for v in bypayer.values()) == Decimal("60.00")
    # by_category is untouched by the dish — it sums the STORED total, not the split.
    assert _by_category(report)[food.id]["total"] == "60.00"
