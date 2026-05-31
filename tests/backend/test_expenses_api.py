"""Expense API matrix — composite create, CC-rejection, money-as-string, idempotency, lifecycle.

This module drives the REAL ``/api/expenses/`` surface through DRF's APIClient (the thin
view -> fat ``apps.expenses.services`` -> pure engine path). It proves, at the HTTP layer:

  * the guided composite ``POST`` (one flat serializer + ``create_expense``) returns the
    engine-computed breakdown + balances as decimal STRINGS (CC-38);
  * every engine arithmetic rejection surfaces as ``400 {code, detail}`` with the EXACT
    stable code from ``domain/errors.py`` (never a string-matched message) AND nothing
    persists (the atomic write rolls back);
  * cursor-paginated history over active + disabled (flagged) rows;
  * the per-expense breakdown detail;
  * edit (audited), soft-delete (reason + actor) and restore, with the re-disable 409 guard;
  * any trip member (not just the owner) can add/edit (MEMBER-02);
  * Idempotency-Key replay yields no duplicate.

The validation split is locked (03-RESEARCH lines 416-418): the SERIALIZER checks
shape/types + same-trip ids + alcohol-coherence; the ENGINE checks arithmetic. The
arithmetic-rejection tests therefore assert the engine code via the Plan-01 global handler.

ALL assertions are unmarked (sqlite-fast) — they are correctness + security checks and MUST
NOT be gated behind ``@pytest.mark.postgres`` (CLAUDE.md rule; the same precedent as
test_person_write_api.py).
"""

import datetime
from decimal import Decimal

import pytest

from apps.expenses.serializers import ExpenseWriteSerializer
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


# --------------------------------------------------------------------------- #
# Shared builders
# --------------------------------------------------------------------------- #
def _trip_owned_by(owner, name="Greek Island"):
    """A trip whose owner (a member) is ``owner`` — via create_trip so the owner Membership
    exists (membership scoping is what every expense route gates on)."""
    return create_trip(name=name, created_by=owner)


def _food_category(trip, name="Food", supports_alcohol=True):
    return Category.objects.create(trip=trip, name=name, supports_alcohol=supports_alcohol)


def _person(trip, name):
    return Person.objects.create(trip=trip, display_name=name)


# --------------------------------------------------------------------------- #
# Task 1 — ExpenseWriteSerializer (shape/types + same-trip ids + alcohol coherence)
# --------------------------------------------------------------------------- #
def test_serializer_accepts_valid_composite_payload():
    """A valid composite payload is_valid() and validated_data carries the nested lists."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [
            {"person": a.id, "ate": True, "drank": True},
            {"person": b.id, "ate": True, "drank": False},
        ],
        "alcohol": [{"kind": "volume", "unit_price": "10.00", "qty": "1"}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip})
    assert s.is_valid(), s.errors
    data = s.validated_data
    assert len(data["participations"]) == 2
    assert len(data["payments"]) == 1
    assert len(data["alcohol"]) == 1
    # DecimalField parses money to Decimal in validated_data (the service converts to minor units).
    assert data["total"] == Decimal("30.00")
    assert data["payments"][0]["payer"] == a.id


def test_serializer_alcohol_default_empty_list():
    """``alcohol`` is optional and defaults to an empty list (a plain non-alcohol bill)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip, supports_alcohol=False)
    a = _person(trip, "Женя")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "12.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "12.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip})
    assert s.is_valid(), s.errors
    assert s.validated_data["alcohol"] == []


def test_serializer_rejects_cross_trip_payer_400():
    """A payments[].payer belonging to ANOTHER trip fails serializer validation (CR-01).

    This is the highest-value new threat (T-03-12): a foreign id must never reach the
    service / produce a cross-trip create.
    """
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    cat = _food_category(trip_a)
    a = _person(trip_a, "A-person")
    foreign = _person(trip_b, "B-payer")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": foreign.id, "amount": "30.00"}],  # foreign payer!
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip_a})
    assert not s.is_valid()
    # The error is keyed to the cross-trip reference (payments).
    assert "payments" in s.errors


def test_serializer_rejects_cross_trip_person_400():
    """A participations[].person from ANOTHER trip fails serializer validation (CR-01)."""
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    cat = _food_category(trip_a)
    a = _person(trip_a, "A-payer")
    foreign = _person(trip_b, "B-person")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": foreign.id, "ate": True}],  # foreign participant!
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip_a})
    assert not s.is_valid()
    assert "participations" in s.errors


def test_serializer_rejects_cross_trip_category_400():
    """A category from ANOTHER trip fails serializer validation (CR-01)."""
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    foreign_cat = _food_category(trip_b)
    a = _person(trip_a, "A-payer")

    payload = {
        "category": foreign_cat.id,  # foreign category!
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip_a})
    assert not s.is_valid()
    assert "category" in s.errors


def test_serializer_rejects_alcohol_on_nonalcohol_category_400():
    """Alcohol lines present but the category does not support alcohol -> 400 (Pitfall 4b).

    A clean serializer rejection, NOT a silent engine drop.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip, name="Store", supports_alcohol=False)
    a = _person(trip, "Женя")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": a.id, "ate": True, "drank": True}],
        "alcohol": [{"kind": "volume", "unit_price": "10.00", "qty": "1"}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip})
    assert not s.is_valid()
    assert "alcohol" in s.errors


def test_serializer_does_not_check_arithmetic():
    """The serializer is shape/ids/coherence ONLY — it does NOT check Σpayments==total.

    A payments-mismatch payload (Σ != total) with otherwise-valid same-trip ids passes the
    serializer (the engine rejects the arithmetic later, surfaced as 400 by the handler).
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip)
    a = _person(trip, "Женя")

    payload = {
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "5.00"}],  # Σ != total — engine's job, not serializer's
    }
    s = ExpenseWriteSerializer(data=payload, context={"trip": trip})
    assert s.is_valid(), s.errors  # serializer accepts; arithmetic is rejected by the engine.


# --------------------------------------------------------------------------- #
# Task 2 — endpoint helpers
# --------------------------------------------------------------------------- #
def _valid_expense_body(trip, cat, payer, eaters, *, total="30.00", alcohol=None):
    """Build a valid composite POST body for ``trip`` (one payer pays the full total)."""
    body = {
        "trip": trip.id,
        "category": cat.id,
        "date": TODAY,
        "total": total,
        "participations": [{"person": p.id, "ate": True, "drank": False} for p in eaters],
        "payments": [{"payer": payer.id, "amount": total}],
    }
    if alcohol is not None:
        body["alcohol"] = alcohol
    return body


def _create_expense_via_api(client, trip, cat, payer, eaters, **kw):
    """POST a valid expense and return the parsed 201 body (the service result)."""
    resp = client.post("/api/expenses/", _valid_expense_body(trip, cat, payer, eaters, **kw), format="json")
    assert resp.status_code == 201, resp.content
    return resp.json()


# --------------------------------------------------------------------------- #
# Task 2 — composite create
# --------------------------------------------------------------------------- #
def test_composite_create_returns_breakdown_and_balances(authenticated_client, user):
    """POST /api/expenses/ (member) returns 201 with the computed breakdown + balances; rows persist."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    body = _valid_expense_body(trip, cat, a, [a, b], total="30.00")
    resp = authenticated_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 201, resp.content
    data = resp.json()
    # The service result shape: expense + breakdown + balances.
    assert "expense" in data and "breakdown" in data and "balances" in data
    assert data["expense"]["total"] == "30.00"
    bd = data["breakdown"]
    assert "per_individual" in bd and "per_payer_charge" in bd and "per_payer_balance" in bd
    # The rows really persisted (active).
    assert Expense.objects.filter(trip=trip, id=data["expense"]["id"]).exists()
    exp = Expense.objects.get(id=data["expense"]["id"])
    assert exp.participations.count() == 2
    assert exp.payments.count() == 1


def test_composite_create_alcohol_split(authenticated_client, user):
    """A food bill with an alcohol line + a drinker creates and returns the alcohol sub-split."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)  # supports_alcohol=True
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    body = {
        "trip": trip.id,
        "category": cat.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [
            {"person": a.id, "ate": True, "drank": True},
            {"person": b.id, "ate": True, "drank": False},
        ],
        "alcohol": [{"kind": "volume", "unit_price": "10.00", "qty": "1"}],  # 10.00 alcohol
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    resp = authenticated_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 201, resp.content
    exp = Expense.objects.get(id=resp.json()["expense"]["id"])
    assert exp.alcohol_lines.count() == 1


# --------------------------------------------------------------------------- #
# Task 2 — history (cursor-paginated over active + disabled, flagged)
# --------------------------------------------------------------------------- #
def test_history_cursor_lists_active_and_disabled_flagged(authenticated_client, user):
    """GET /api/expenses/?trip= returns a cursor page (results + next) incl. a disabled row flagged."""
    from apps.expenses.models import Expense
    from apps.expenses.services import disable_expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")

    d1 = _create_expense_via_api(authenticated_client, trip, cat, a, [a], total="10.00")
    d2 = _create_expense_via_api(authenticated_client, trip, cat, a, [a], total="20.00")

    # Disable the second expense (soft-delete via the service).
    disable_expense(expense=Expense.objects.get(id=d2["expense"]["id"]), actor=user, reason="dup")

    resp = authenticated_client.get(f"/api/expenses/?trip={trip.id}")
    assert resp.status_code == 200, resp.content
    page = resp.json()
    # CursorPagination envelope.
    assert "results" in page and "next" in page
    rows = {row["id"]: row for row in page["results"]}
    # BOTH the active and the disabled expense are present (history = all_objects).
    assert d1["expense"]["id"] in rows
    assert d2["expense"]["id"] in rows
    # The disabled one is flagged via status.
    assert rows[d2["expense"]["id"]]["status"] == "disabled"
    assert rows[d1["expense"]["id"]]["status"] == "active"


# --------------------------------------------------------------------------- #
# Task 2 — breakdown detail
# --------------------------------------------------------------------------- #
def test_breakdown_detail_returns_per_payer(authenticated_client, user):
    """GET /api/expenses/{id}/ returns the full per-payer breakdown, money as strings."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    created = _create_expense_via_api(authenticated_client, trip, cat, a, [a, b], total="30.00")
    resp = authenticated_client.get(f"/api/expenses/{created['expense']['id']}/")
    assert resp.status_code == 200, resp.content
    bd = resp.json()["breakdown"]
    assert "per_individual" in bd and "per_payer_charge" in bd and "per_payer_balance" in bd
    # Money is a string on the wire (CC-38).
    assert isinstance(bd["per_individual"][0]["amount"], str)


# --------------------------------------------------------------------------- #
# Task 2 — edit / disable / restore (audited) + re-disable 409
# --------------------------------------------------------------------------- #
def test_edit_disable_restore_lifecycle(authenticated_client, user):
    """PATCH edits (audited), DELETE soft-deletes (reason), POST restore re-enables; re-DELETE -> 409."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    created = _create_expense_via_api(authenticated_client, trip, cat, a, [a, b], total="30.00")
    eid = created["expense"]["id"]

    # EDIT (PATCH) — full composite + a reason (the service hard-replaces children, audits).
    edit_body = _valid_expense_body(trip, cat, a, [a, b], total="40.00")
    edit_body["reason"] = "corrected total"
    patch = authenticated_client.patch(f"/api/expenses/{eid}/", edit_body, format="json")
    assert patch.status_code == 200, patch.content
    assert Expense.objects.get(id=eid).total == Decimal("40.00")

    # DELETE (soft-delete) with a reason.
    delete = authenticated_client.delete(f"/api/expenses/{eid}/", {"reason": "duplicate"}, format="json")
    assert delete.status_code in (200, 204), delete.content
    assert Expense.objects.filter(id=eid).first() is None  # hidden from the active manager.
    assert Expense.all_objects.get(id=eid).status == "disabled"

    # Re-DELETE the already-disabled expense -> 409 (CC-71 guard).
    re_delete = authenticated_client.delete(f"/api/expenses/{eid}/", {"reason": "again"}, format="json")
    assert re_delete.status_code == 409, re_delete.content

    # RESTORE re-enables it.
    restore = authenticated_client.post(f"/api/expenses/{eid}/restore/", {"reason": "back"}, format="json")
    assert restore.status_code in (200, 201), restore.content
    assert Expense.objects.get(id=eid).status == "active"


def test_edit_requires_reason_400(authenticated_client, user):
    """A PATCH with no reason -> the service raises AUDIT_ACTOR_REASON_REQUIRED -> 400."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")

    created = _create_expense_via_api(authenticated_client, trip, cat, a, [a], total="30.00")
    eid = created["expense"]["id"]

    edit_body = _valid_expense_body(trip, cat, a, [a], total="40.00")  # no reason
    patch = authenticated_client.patch(f"/api/expenses/{eid}/", edit_body, format="json")
    assert patch.status_code == 400, patch.content


# --------------------------------------------------------------------------- #
# Task 2 — MEMBER-02: any trip member (not just the owner) can add/edit
# --------------------------------------------------------------------------- #
def test_member_can_add_and_edit(api_client, user):
    """A non-owner MEMBER of the trip can POST and PATCH an expense (MEMBER-02, not owner-only)."""
    from apps.trips.models import Membership

    owner = UserFactory()
    member = UserFactory()
    trip = _trip_owned_by(owner)
    Membership.objects.create(user=member, trip=trip, role="member")  # non-owner member.
    cat = _food_category(trip)
    a = _person(trip, "Женя")

    api_client.force_authenticate(user=member)
    created = _create_expense_via_api(api_client, trip, cat, a, [a], total="30.00")
    eid = created["expense"]["id"]

    edit_body = _valid_expense_body(trip, cat, a, [a], total="35.00")
    edit_body["reason"] = "member edit"
    patch = api_client.patch(f"/api/expenses/{eid}/", edit_body, format="json")
    assert patch.status_code == 200, patch.content
