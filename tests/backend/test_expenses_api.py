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


# --------------------------------------------------------------------------- #
# Task 3 — the CC-rejection matrix: every engine code -> 400 {code} + nothing persists
#
# Each test asserts status 400 AND resp.json()["code"] == "<EXACT_CODE>" (the Plan-01 global
# handler body — never a string-matched message) AND that NO expense persisted (the atomic
# write rolled back). Codes are referenced from domain/errors.py via their literal strings.
# All unmarked (sqlite-fast): correctness + security checks (CLAUDE.md — never @pytest.mark.postgres).
# --------------------------------------------------------------------------- #
def _assert_rejected(client, trip, body, code):
    """POST ``body`` and assert a 400 with the exact engine ``code`` and no expense persisted."""
    from apps.expenses.models import Expense

    before = Expense.all_objects.filter(trip=trip).count()
    resp = client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == code, resp.content
    after = Expense.all_objects.filter(trip=trip).count()
    assert after == before, "a rejected expense must NOT persist (atomic rollback)"


def test_reject_payments_mismatch(authenticated_client, user):
    """Σpayments != total -> PAYMENTS_SUM_MISMATCH (CC-17/51/53)."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "5.00"}],  # Σ=5 != 30
    }
    _assert_rejected(authenticated_client, trip, body, "PAYMENTS_SUM_MISMATCH")


def test_reject_payment_amount_not_positive(authenticated_client, user):
    """A zero payment line -> PAYMENT_AMOUNT_NOT_POSITIVE (CC-53) (fires before the sum check)."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "0.00"}],  # not strictly positive
    }
    _assert_rejected(authenticated_client, trip, body, "PAYMENT_AMOUNT_NOT_POSITIVE")


def test_reject_negative_payment_amount_400_not_500(authenticated_client, user):
    """CR-01: a NEGATIVE payment amount -> clean 400 PAYMENT_AMOUNT_NOT_POSITIVE, NOT a 500.

    The serializer ``validate_amount`` guard rejects ``amount < 0`` BEFORE any persist, so the
    ``ck_payment_amount_nonneg`` DB CHECK never fires an unhandled IntegrityError (T-03-01). The
    uniform engine code is returned, and nothing persists (atomic rollback / pre-persist 400).
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "-5.00"}],  # NEGATIVE — the CR-01 500 window.
    }
    _assert_rejected(authenticated_client, trip, body, "PAYMENT_AMOUNT_NOT_POSITIVE")


def test_edit_negative_payment_amount_400_not_500(authenticated_client, user):
    """WR-03: a NEGATIVE payment amount on EDIT (PATCH) -> clean 400, original rows unchanged.

    The edit path persists child rows before re-validating too, so the same CR-01 500 window
    exists on edit. The serializer ``validate_amount`` guard (re-run on update) closes it; the
    original expense's child rows are unchanged (the rejection rolls back / never persists).
    """
    from apps.expenses.models import Expense, Payment

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")

    created = _create_expense_via_api(authenticated_client, trip, cat, a, [a], total="30.00")
    eid = created["expense"]["id"]
    original_amount = Payment.objects.get(expense_id=eid).amount

    edit_body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "-5.00"}],  # NEGATIVE on edit.
        "reason": "trying a negative",
    }
    resp = authenticated_client.patch(f"/api/expenses/{eid}/", edit_body, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "PAYMENT_AMOUNT_NOT_POSITIVE", resp.content
    # The original child rows are unchanged (rollback) — still exactly one payment at 30.00.
    assert Expense.objects.get(id=eid).payments.count() == 1
    assert Payment.objects.get(expense_id=eid).amount == original_amount


def test_reject_alcohol_no_drinker(authenticated_client, user):
    """Alcohol component > 0 with no drinker -> ALCOHOL_REQUIRES_DRINKER (CC-11/CC-09)."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True, "drank": False}],  # no drinker
        "alcohol": [{"kind": "volume", "unit_price": "10.00", "qty": "1"}],  # alcohol=10 > 0
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "ALCOHOL_REQUIRES_DRINKER")


def test_reject_alcohol_exceeds_total(authenticated_client, user):
    """Alcohol component > bill total -> ALCOHOL_EXCEEDS_TOTAL (CC-11)."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "5.00",
        "participations": [{"person": a.id, "ate": True, "drank": True}],
        "alcohol": [{"kind": "volume", "unit_price": "10.00", "qty": "1"}],  # alcohol=10 > total 5
        "payments": [{"payer": a.id, "amount": "5.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "ALCOHOL_EXCEEDS_TOTAL")


def test_reject_no_participants(authenticated_client, user):
    """Positive total with zero participations -> NO_PARTICIPANTS (CC-34)."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [],  # none at all
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "NO_PARTICIPANTS")


def test_reject_food_requires_eater(authenticated_client, user):
    """Rows exist but all toggled off, food > 0 -> FOOD_REQUIRES_EATER (CC-72)."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": False, "drank": False}],  # row present, no eater
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "FOOD_REQUIRES_EATER")


def test_reject_negative_total(authenticated_client, user):
    """total < 0 -> NEGATIVE_TOTAL (CC-46) (clean 400 at the serializer boundary, not a 500)."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "-30.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "NEGATIVE_TOTAL")


def test_reject_alcohol_line_invalid(authenticated_client, user):
    """A by-item alcohol line with a non-whole qty -> ALCOHOL_LINE_INVALID (CR-03/WR-02)."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [{"person": a.id, "ate": True, "drank": True}],
        "alcohol": [{"kind": "item", "unit_price": "10.00", "qty": "2.5"}],  # by-item count not whole
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "ALCOHOL_LINE_INVALID")


def test_reject_ambiguous_multipayer(authenticated_client, user):
    """A single expense netting to >=2 creditors AND >=2 debtors -> AMBIGUOUS_MULTI_PAYER_NETTING.

    4 equal eaters (charge 25 each on 100); A and B each pay 50 -> A,B creditors(+25),
    C,D debtors(-25): the debtor->creditor decomposition is not unique (CC-50).
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "A")
    b = _person(trip, "B")
    c = _person(trip, "C")
    d = _person(trip, "D")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "100.00",
        "participations": [{"person": p.id, "ate": True} for p in (a, b, c, d)],
        "payments": [{"payer": a.id, "amount": "50.00"}, {"payer": b.id, "amount": "50.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "AMBIGUOUS_MULTI_PAYER_NETTING")


# --------------------------------------------------------------------------- #
# Task 3 — money-as-string (CC-38) on create + breakdown + balances
# --------------------------------------------------------------------------- #
def test_money_is_string_everywhere(authenticated_client, user):
    """Every money value on the create response (expense.total + breakdown + balances) is a STRING.

    The COERCE_DECIMAL_TO_STRING contract + the service's str(from_minor(...)) — never a JSON
    number (which JS would float-parse). Asserts on the breakdown amounts AND the balances edges.
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    # a pays the whole 30; both eat -> b owes a 15 (an edge with a money amount).
    body = _valid_expense_body(trip, cat, a, [a, b], total="30.00")
    resp = authenticated_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 201, resp.content
    data = resp.json()

    assert isinstance(data["expense"]["total"], str)
    for row in data["breakdown"]["per_individual"]:
        assert isinstance(row["amount"], str), row
    for row in data["breakdown"]["per_payer_charge"]:
        assert isinstance(row["amount"], str), row
    for row in data["breakdown"]["per_payer_balance"]:
        assert isinstance(row["amount"], str), row
    for row in data["balances"]["per_payer"]:
        assert isinstance(row["balance"], str), row
    for edge in data["balances"]["edges"]:
        assert isinstance(edge["amount"], str), edge
    # And specifically NOT a number anywhere.
    assert not isinstance(data["expense"]["total"], (int, float))


# --------------------------------------------------------------------------- #
# Task 3 — idempotency replay (A4 / Pitfall 7)
# --------------------------------------------------------------------------- #
def test_idempotency_replay_same_key_no_duplicate(authenticated_client, user):
    """Two POSTs with the SAME key + payload -> ONE Expense, 201 then 200, byte-identical body,
    and EXACTLY ONE audit row (the replay writes ZERO new audit rows) — G2/G4."""
    from apps.audit.models import AuditLogEntry
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = _valid_expense_body(trip, cat, a, [a], total="30.00")

    r1 = authenticated_client.post("/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="abc-123")
    assert r1.status_code == 201, r1.content  # fresh create -> 201 (G2)
    r2 = authenticated_client.post("/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="abc-123")
    assert r2.status_code == 200, r2.content  # idempotent replay -> 200 (G2)

    # Exactly ONE expense persisted, and the replay references the same id (no duplicate).
    assert Expense.objects.filter(trip=trip).count() == 1
    eid = r1.json()["expense"]["id"]
    assert r2.json()["expense"]["id"] == eid
    # The replay body is BYTE-IDENTICAL to the original (re-serialized from the same expense).
    assert r1.content == r2.content
    # EXACTLY ONE create audit row for that expense — the replay wrote ZERO new audit rows (G4).
    assert (
        AuditLogEntry.objects.filter(
            target_type="expenses.expense", target_id=eid, action="create"
        ).count()
        == 1
    )


def test_idempotency_same_key_different_payload_409(authenticated_client, user):
    """G1: the SAME key reused with a DIFFERENT payload -> 409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
    no second expense created, the original untouched."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    first_body = _valid_expense_body(trip, cat, a, [a], total="30.00")
    r1 = authenticated_client.post("/api/expenses/", first_body, format="json", HTTP_IDEMPOTENCY_KEY="dup-key")
    assert r1.status_code == 201, r1.content

    # SAME key, DIFFERENT logical payload (different total + participants + payment).
    different_body = _valid_expense_body(trip, cat, b, [a, b], total="50.00")
    r2 = authenticated_client.post("/api/expenses/", different_body, format="json", HTTP_IDEMPOTENCY_KEY="dup-key")
    assert r2.status_code == 409, r2.content
    assert r2.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH", r2.content

    # Still exactly ONE expense (the original); the mismatched second request created nothing.
    assert Expense.objects.filter(trip=trip).count() == 1
    assert Expense.objects.get(trip=trip).total == Decimal("30.00")


def test_idempotency_reorders_payload_still_replays(authenticated_client, user):
    """G1: the same logical payload with rows in a DIFFERENT order hashes identically -> a 200
    replay (no duplicate, no spurious 409). Proves the canonical hash is order-insensitive."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    body1 = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [
            {"person": a.id, "ate": True, "drank": False},
            {"person": b.id, "ate": True, "drank": False},
        ],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    # Same content, participations listed in the OTHER order.
    body2 = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [
            {"person": b.id, "ate": True, "drank": False},
            {"person": a.id, "ate": True, "drank": False},
        ],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    r1 = authenticated_client.post("/api/expenses/", body1, format="json", HTTP_IDEMPOTENCY_KEY="order-key")
    assert r1.status_code == 201, r1.content
    r2 = authenticated_client.post("/api/expenses/", body2, format="json", HTTP_IDEMPOTENCY_KEY="order-key")
    assert r2.status_code == 200, r2.content  # reordered == same logical payload -> replay, not 409
    assert Expense.objects.filter(trip=trip).count() == 1


def test_idempotency_softdeleted_original_returns_conflict(authenticated_client, user):
    """EXPENSES-SERVICES-3: create with key K, soft-delete that expense, re-submit with K -> 409.

    Echoing the soft-deleted (tombstoned) expense as a 200 would falsely tell the client "your
    re-submit succeeded" while the expense contributes nothing to the ledger. The corrected
    contract surfaces a 409 (IDEMPOTENCY_KEY_PAYLOAD_MISMATCH) instructing the client to rotate
    the key; the tombstone is NOT resurrected and NO duplicate is created.
    """
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = _valid_expense_body(trip, cat, a, [a], total="30.00")

    r1 = authenticated_client.post("/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="soft-key")
    assert r1.status_code == 201, r1.content
    eid = r1.json()["expense"]["id"]

    # Soft-delete the expense (the IdempotencyKey row still points at it — it is not hard-deleted).
    delete = authenticated_client.delete(f"/api/expenses/{eid}/", {"reason": "wrong"}, format="json")
    assert delete.status_code in (200, 204), delete.content
    assert Expense.all_objects.get(id=eid).status == "disabled"

    # Re-submit with the SAME key + payload -> 409 (the key maps to a now-deleted expense).
    r2 = authenticated_client.post("/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="soft-key")
    assert r2.status_code == 409, r2.content
    assert r2.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
    # Still exactly ONE expense ever (no duplicate), and it is STILL disabled (NOT resurrected).
    assert Expense.all_objects.filter(trip=trip).count() == 1
    assert Expense.all_objects.get(id=eid).status == "disabled"


def test_idempotency_different_key_creates_two(authenticated_client, user):
    """A different key (or none) -> a second expense (the key scopes the dedupe)."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = _valid_expense_body(trip, cat, a, [a], total="30.00")

    authenticated_client.post("/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="key-1")
    authenticated_client.post("/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="key-2")
    assert Expense.objects.filter(trip=trip).count() == 2
