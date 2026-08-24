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


# --------------------------------------------------------------------------- #
# Ф2 (phase 2) — personal line items («Отдельные блюда») over the real HTTP surface.
#
# A dish is charged WHOLLY to one participant (and thence to that participant's settling payer):
# ``total = shared food + alcohol + Σ dishes``. The engine owns every rule; these tests prove the
# HTTP seam carries them — the wire shape, the boundary rejections, the idempotency hash, the
# backwards compatibility of an omitted key, and the one genuinely NEW behaviour a dish unlocks
# (an expense that used to net fine can now become an ambiguous multi-payer split).
#
# All UNMARKED (sqlite-fast) — correctness assertions, never gated behind @pytest.mark.postgres.
# --------------------------------------------------------------------------- #
def _greek_taverna(user):
    """The flagship fixture: 3 married couples on a Greek island, one spouse settles for the pair.

    Returns ``(trip, category, people)`` where ``people`` is a dict of display name -> Person.
    Женя / Толя / Тимофей are self-settling payer NODES; Аня / Оля / Юля roll up onto them.
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)  # supports_alcohol=True
    zhenya = _person(trip, "Женя")
    tolya = _person(trip, "Толя")
    timofey = _person(trip, "Тимофей")
    anya = Person.objects.create(trip=trip, display_name="Аня", settled_by=zhenya)
    olya = Person.objects.create(trip=trip, display_name="Оля", settled_by=tolya)
    yulya = Person.objects.create(trip=trip, display_name="Юля", settled_by=timofey)
    return trip, cat, {
        "Женя": zhenya,
        "Толя": tolya,
        "Тимофей": timofey,
        "Аня": anya,
        "Оля": olya,
        "Юля": yulya,
    }


def _taverna_body(trip, cat, p, *, with_dish=True):
    """The 186.40 taverna bill. With the dish: 108.00 shared food + 24.40 Юля + 54.00 alcohol."""
    body = {
        "trip": trip.id,
        "category": cat.id,
        "date": TODAY,
        "total": "186.40",
        "participations": [
            {"person": p["Женя"].id, "ate": True, "drank": True},
            {"person": p["Аня"].id, "ate": True, "drank": False},
            {"person": p["Толя"].id, "ate": True, "drank": True},
            {"person": p["Оля"].id, "ate": True, "drank": False},
            {"person": p["Тимофей"].id, "ate": True, "drank": False},
            # Юля did not eat the shared meze — she ordered her own dish instead.
            {"person": p["Юля"].id, "ate": not with_dish, "drank": False},
        ],
        "alcohol": [{"kind": "item", "unit_price": "54.00", "qty": "1"}],
        "payments": [
            {"payer": p["Женя"].id, "amount": "100.00"},
            {"payer": p["Толя"].id, "amount": "86.40"},
        ],
    }
    if with_dish:
        body["personal_items"] = [
            {"person": p["Юля"].id, "title": "Отдельно: Юля", "amount": "24.40"}
        ]
    return body


def _by_person(rows, key="person"):
    return {row[key]: row["amount"] for row in rows}


def test_create_with_personal_item_returns_component_and_rows(authenticated_client, user):
    """THE flagship case: 108.00/5 + 24.40 + 54.00/2 == 186.40, and Юля's dish lands whole on
    Тимофей's payer node.

    Everything below is the SERVER's arithmetic read back off the wire as decimal strings — the
    client never does money math (CLAUDE.md). The three components are independent: the dish is
    exact (it never passes through the largest-remainder allocator), the alcohol splits over the
    two drinkers, and only what is left is shared food over the five eaters.
    """
    from apps.expenses.models import Expense, PersonalItem

    trip, cat, p = _greek_taverna(user)
    resp = authenticated_client.post(
        "/api/expenses/", _taverna_body(trip, cat, p), format="json"
    )
    assert resp.status_code == 201, resp.content
    data = resp.json()

    # --- 1. The three components, as exact decimal STRINGS (CC-38), summing to the bill. ---
    bd = data["breakdown"]
    assert bd["food_component"] == "108.00"
    assert bd["alcohol_component"] == "54.00"
    assert bd["personal_component"] == "24.40"
    assert isinstance(bd["personal_component"], str)
    assert (
        Decimal(bd["food_component"])
        + Decimal(bd["alcohol_component"])
        + Decimal(bd["personal_component"])
        == Decimal("186.40")
    )

    # --- 2. Per-individual shares: 108.00/5 = 21.60 each, 54.00/2 = 27.00 each, dish exact. ---
    per_individual = _by_person(bd["per_individual"])
    assert per_individual[p["Женя"].id] == "48.60"      # 21.60 food + 27.00 alcohol
    assert per_individual[p["Толя"].id] == "48.60"      # 21.60 food + 27.00 alcohol
    assert per_individual[p["Аня"].id] == "21.60"
    assert per_individual[p["Оля"].id] == "21.60"
    assert per_individual[p["Тимофей"].id] == "21.60"
    assert per_individual[p["Юля"].id] == "24.40"       # her dish ONLY — she ate no shared food
    assert sum(Decimal(v) for v in per_individual.values()) == Decimal("186.40")

    # --- 3. THE flagship assertion: the dish rolls up WHOLE onto Тимофей's payer node. ---
    charge = _by_person(bd["per_payer_charge"], key="payer")
    assert charge[p["Тимофей"].id] == "46.00"           # his own 21.60 + Юля's 24.40, undiluted
    assert charge[p["Женя"].id] == "70.20"              # 48.60 + Аня's 21.60
    assert charge[p["Толя"].id] == "70.20"              # 48.60 + Оля's 21.60
    # Юля holds no balance of her own — she settles through Тимофей.
    assert p["Юля"].id not in charge

    # --- 4. The dish rows are ECHOED from the stored children (never derived from the shares). ---
    assert data["personal_items"] == [
        {"person": p["Юля"].id, "title": "Отдельно: Юля", "amount": "24.40"}
    ]
    expense = Expense.objects.get(id=data["expense"]["id"])
    assert PersonalItem.objects.filter(expense=expense).count() == 1
    stored = PersonalItem.objects.get(expense=expense)
    assert stored.person_id == p["Юля"].id
    assert stored.amount == Decimal("24.40")
    assert stored.trip_id == trip.id  # the denormalized trip FK is populated like every sibling

    # --- 5. And the trip nets: Тимофей owes Женя 29.80 and Толя 16.20 (Σ 46.00). ---
    edges = {(e["debtor"], e["creditor"]): e["amount"] for e in data["balances"]["edges"]}
    assert edges[(p["Тимофей"].id, p["Женя"].id)] == "29.80"
    assert edges[(p["Тимофей"].id, p["Толя"].id)] == "16.20"
    assert len(edges) == 2


def test_create_without_personal_items_is_unchanged(authenticated_client, user):
    """BACKWARDS COMPATIBILITY: omitting ``personal_items`` yields the pre-Ф2 response plus
    ``personal_component: "0.00"`` and ``personal_items: []`` — nothing else moves.

    Proved two ways, because "unchanged" is the claim that matters most to every existing client:
    the key sets are exactly the old ones plus the two new names, and the whole response is
    BYTE-IDENTICAL to the same bill posted with an explicit empty list (modulo the expense id).
    """
    from apps.expenses.models import PersonalItem

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    body = _valid_expense_body(trip, cat, a, [a, b], total="30.00")
    assert "personal_items" not in body
    resp = authenticated_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 201, resp.content
    data = resp.json()

    # The two additive fields, always present so no client needs a branch.
    assert data["breakdown"]["personal_component"] == "0.00"
    assert data["personal_items"] == []
    assert not PersonalItem.objects.filter(trip=trip).exists()

    # The pre-Ф2 shape is intact: the same top-level and breakdown keys, plus exactly the new ones.
    #
    # WIDENED at the Ф2-onto-Ф6 merge, deliberately and with the same reasoning as the breakdown
    # note below. Two keys arrived from branches that landed while Ф2 was in flight:
    #   * "shopping" (Ф5) — the archived shopping list an expense came from, ``None`` by hand;
    #   * "booking"  (Ф6) — the prepayment overlay, ``None`` for an ordinary bill.
    # Both are additive and both are ALWAYS present, so a client that ignores them is unaffected —
    # which is exactly the claim this test makes, now over five names instead of three.
    #
    # WIDENED AGAIN at review-3: "receipts" — every ACTIVE receipt, newest first. RCPT-01 is 0..N
    # by design (a multi-page bill), and publishing only ``receipt`` hid the rest: a retried upload
    # left a receipt no surface mentioned, and detaching the visible one put the twin on the card
    # instead of clearing it. ``receipt`` is now the HEAD of that list and is otherwise unchanged,
    # so the additive claim this test makes still holds.
    assert set(data) == {
        "expense", "breakdown", "participations", "payments", "alcohol_lines",
        "receipt", "receipts", "balances", "personal_items", "shopping", "booking",
    }
    # Nothing attached yet -> the list is empty and the head is None, and they agree.
    assert data["receipts"] == [] and data["receipt"] is None
    # ... and they really are the null-shaped ones on a plain hand-entered bill.
    assert data["shopping"] is None
    assert data["booking"] is None
    # The exact key set, deliberately — this assertion is what tells us the response SHAPE moved,
    # and it has already earned its keep twice: Ф3 landed `per_payer_paid` and the two per-head
    # display nominals while Ф2 was in flight, and Ф5/Ф6 landed "shopping" and "booking" at the
    # top level; this is the test that noticed at each merge.
    # Adding a key here is a decision, not a formality: every client parses this body, and zod
    # strips what it was not told about, so a field nobody adds to dto.ts is a field that silently
    # does not exist.
    assert set(data["breakdown"]) == {
        "per_individual", "per_payer_charge", "per_payer_balance", "per_payer_paid",
        "food_component", "alcohol_component", "personal_component",
        "food_per_eater", "alcohol_per_drinker",
    }
    # The math is the classic even split — a dishless bill is untouched by Ф2.
    assert data["breakdown"]["food_component"] == "30.00"
    assert {row["amount"] for row in data["breakdown"]["per_individual"]} == {"15.00"}

    # And an explicit empty list produces the IDENTICAL body (only the new expense id differs).
    explicit = dict(body, personal_items=[])
    resp2 = authenticated_client.post("/api/expenses/", explicit, format="json")
    assert resp2.status_code == 201, resp2.content
    other = resp2.json()
    other["expense"]["id"] = data["expense"]["id"]
    # (balances legitimately move — a SECOND identical bill now exists; compare the stable half.)
    assert other["expense"] == data["expense"]
    assert other["breakdown"] == data["breakdown"]
    assert other["personal_items"] == data["personal_items"] == []


def test_migration_0008_is_additive_over_http(authenticated_client, user):
    """A bill filed with no dishes still RETRIEVES, EDITS and BALANCES exactly as before.

    The HTTP half of B2's ORM-level additivity proof: migration 0008 adds a table and a boolean,
    and an expense that predates the feature must keep round-tripping through every verb. An
    absent row set is the DTO's empty-tuple default, so the split is byte-identical.
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    created = _create_expense_via_api(authenticated_client, trip, cat, a, [a, b], total="30.00")
    eid = created["expense"]["id"]

    # RETRIEVE is unchanged (and carries the additive fields as their zero values).
    got = authenticated_client.get(f"/api/expenses/{eid}/").json()
    assert got["breakdown"] == created["breakdown"]
    assert got["personal_items"] == []

    # EDIT with no personal_items key at all: still a full valid replace, still no dishes.
    edit_body = dict(_valid_expense_body(trip, cat, a, [a, b], total="40.00"), reason="fix total")
    edited = authenticated_client.put(f"/api/expenses/{eid}/", edit_body, format="json")
    assert edited.status_code == 200, edited.content
    assert edited.json()["breakdown"]["personal_component"] == "0.00"
    assert edited.json()["breakdown"]["food_component"] == "40.00"
    assert edited.json()["personal_items"] == []

    # BALANCES are the plain even split: b owes a 20.00.
    balances = authenticated_client.get(f"/api/trips/{trip.id}/balances/").json()
    assert balances["edges"] == [{"debtor": b.id, "creditor": a.id, "amount": "20.00"}]


def test_personal_item_foreign_person_rejected(authenticated_client, user):
    """CR-01: a dish owned by a person from ANOTHER trip is a 400 at the serializer boundary.

    The same cross-trip class as ``participations[].person`` / ``payments[].payer`` (T-03-12) —
    a foreign id must never reach ``PersonalItem.objects.create`` and persist a cross-trip row.
    """
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user, "Trip A")
    other = _trip_owned_by(user, "Trip B")
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    foreign = _person(other, "Чужой")

    body = _valid_expense_body(trip, cat, a, [a], total="30.00")
    body["personal_items"] = [{"person": foreign.id, "amount": "10.00"}]
    resp = authenticated_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 400, resp.content
    # Keyed to the offending field so the SPA can route the error to the dish section.
    assert "personal_items" in resp.json()
    assert not Expense.all_objects.filter(trip=trip).exists()


def test_personal_item_negative_amount_rejected_400_not_500(authenticated_client, user):
    """A NEGATIVE dish amount is a clean 400 ``PERSONAL_ITEM_NOT_POSITIVE`` — never a 500.

    Persist-then-validate means the row would otherwise INSERT before the engine ran and trip
    ``ck_personalitem_amount_nonneg`` as an unhandled IntegrityError (T-03-01). The serializer's
    boundary guard closes that window with the ENGINE's own code, so the rejection matrix stays
    uniform.
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = _valid_expense_body(trip, cat, a, [a], total="30.00")
    body["personal_items"] = [{"person": a.id, "amount": "-1.00"}]
    _assert_rejected(authenticated_client, trip, body, "PERSONAL_ITEM_NOT_POSITIVE")


def test_personal_item_zero_amount_rejected_by_the_engine(authenticated_client, user):
    """A ZERO dish is rejected too — by the ENGINE, with the same code.

    The DB CHECK is ``amount >= 0``, so a 0.00 row INSERTs happily; the serializer only guards the
    ``< 0`` DB-CHECK window. The engine's ``PERSONAL_ITEM_NOT_POSITIVE`` is what catches this, and
    the client cannot tell the two layers apart — which is the point.
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    body = _valid_expense_body(trip, cat, a, [a], total="30.00")
    body["personal_items"] = [{"person": a.id, "amount": "0.00"}]
    _assert_rejected(authenticated_client, trip, body, "PERSONAL_ITEM_NOT_POSITIVE")


def test_personal_item_owner_without_participation_rejected(authenticated_client, user):
    """An IN-TRIP person with no participation row -> 400 ``PERSONAL_ITEM_UNKNOWN_PERSON``.

    The highest-value guard in the whole feature: ``split_expense`` keys its output on the
    participation rows, so an orphan dish's money would vanish from the result with NO exception
    and break INV-1 silently. The serializer deliberately does NOT pre-empt this (it is an
    arithmetic-shape question about this expense, not a cross-trip data-quality one).
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    ghost = _person(trip, "Юля")  # in the trip, but not on this bill
    body = _valid_expense_body(trip, cat, a, [a], total="30.00")
    body["personal_items"] = [{"person": ghost.id, "amount": "10.00"}]
    _assert_rejected(authenticated_client, trip, body, "PERSONAL_ITEM_UNKNOWN_PERSON")


def test_personal_plus_alcohol_exceeding_total_rejected(authenticated_client, user):
    """``alcohol + Σ dishes > total`` -> 400 ``PERSONAL_EXCEEDS_TOTAL`` (the shared food would
    go negative). The alcohol-only overflow keeps its own historical code — proved below."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [
            {"person": a.id, "ate": True, "drank": True},
            {"person": b.id, "ate": True, "drank": False},
        ],
        "alcohol": [{"kind": "item", "unit_price": "20.00", "qty": "1"}],   # 20.00
        "personal_items": [{"person": b.id, "amount": "15.00"}],            # + 15.00 > 30.00
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "PERSONAL_EXCEEDS_TOTAL")


def test_alcohol_alone_over_total_still_reports_the_alcohol_code(authenticated_client, user):
    """Guard ordering, pinned at the HTTP layer: when the ALCOHOL alone already exceeds the
    total, the code is still ``ALCOHOL_EXCEEDS_TOTAL`` even though a dish is present.

    Collapsing the two bounds into one check would report a misleading code for an alcohol-driven
    overflow — and every pre-Ф2 client that switches on the code would silently mis-route it.
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [
            {"person": a.id, "ate": True, "drank": True},
            {"person": b.id, "ate": True, "drank": False},
        ],
        "alcohol": [{"kind": "item", "unit_price": "40.00", "qty": "1"}],  # 40.00 > 30.00 alone
        "personal_items": [{"person": b.id, "amount": "1.00"}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    _assert_rejected(authenticated_client, trip, body, "ALCOHOL_EXCEEDS_TOTAL")


def test_personal_item_survives_a_non_food_category(authenticated_client, user):
    """D2: a dish is honoured on a category that does NOT support alcohol — never silently dropped.

    The alcohol path short-circuits on ``is_food``; the personal path must not, because a dropped
    dish makes money vanish from the split with no exception. The v2 form will not offer dishes on
    a store bill, but the API must not depend on the client's restraint.
    """
    trip = _trip_owned_by(user)
    store = _food_category(trip, name="Магазин", supports_alcohol=False)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")
    body = {
        "trip": trip.id, "category": store.id, "date": TODAY, "total": "30.00",
        "participations": [
            {"person": a.id, "ate": True},
            {"person": b.id, "ate": False},
        ],
        "personal_items": [{"person": b.id, "amount": "12.00"}],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    resp = authenticated_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 201, resp.content
    bd = resp.json()["breakdown"]
    assert bd["personal_component"] == "12.00"
    assert bd["alcohol_component"] == "0.00"
    assert bd["food_component"] == "18.00"
    assert _by_person(bd["per_individual"])[b.id] == "12.00"


def test_idempotency_key_differing_only_by_dish_is_a_conflict(authenticated_client, user):
    """PINS the idempotency hash: a same-key resubmit that ONLY corrects a dish is a 409, never a
    silent replay of the original bill.

    The screen keeps one Idempotency-Key alive across a failed attempt, so "fix the dish and press
    the button again" is the NORMAL retry path. If dishes were left out of the payload hash, the
    corrected resubmit would match the stored hash, replay the ORIGINAL expense and report success
    — the user sees «Расход добавлен» and the wrong number stands. This exact bug has shipped in
    this codebase once already, for ``title``.
    """
    from apps.expenses.models import Expense, PersonalItem

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    body = _valid_expense_body(trip, cat, a, [a, b], total="30.00")
    body["participations"] = [
        {"person": a.id, "ate": True, "drank": False},
        {"person": b.id, "ate": False, "drank": False},
    ]
    body["personal_items"] = [{"person": b.id, "amount": "10.00"}]
    r1 = authenticated_client.post(
        "/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="dish-key"
    )
    assert r1.status_code == 201, r1.content

    # Same key, same everything — EXCEPT the dish price. This is a DIFFERENT request.
    corrected = dict(body, personal_items=[{"person": b.id, "amount": "12.00"}])
    r2 = authenticated_client.post(
        "/api/expenses/", corrected, format="json", HTTP_IDEMPOTENCY_KEY="dish-key"
    )
    assert r2.status_code == 409, r2.content
    assert r2.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
    assert Expense.all_objects.filter(trip=trip).count() == 1
    # The ORIGINAL dish is untouched — nothing was silently replayed or overwritten.
    assert PersonalItem.objects.get(trip=trip).amount == Decimal("10.00")

    # A resubmit with the IDENTICAL dish still replays cleanly (200, no duplicate).
    r3 = authenticated_client.post(
        "/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="dish-key"
    )
    assert r3.status_code == 200, r3.content
    assert r3.json()["expense"]["id"] == r1.json()["expense"]["id"]
    assert Expense.all_objects.filter(trip=trip).count() == 1


def test_idempotency_dish_ordering_still_replays(authenticated_client, user):
    """Two dishes listed in a different ORDER are the SAME logical payload -> replay, not 409."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")
    c = _person(trip, "Юля")
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
        "participations": [
            {"person": a.id, "ate": True},
            {"person": b.id, "ate": False},
            {"person": c.id, "ate": False},
        ],
        "personal_items": [
            {"person": b.id, "title": "стейк", "amount": "8.00"},
            {"person": c.id, "title": "салат", "amount": "6.00"},
        ],
        "payments": [{"payer": a.id, "amount": "30.00"}],
    }
    r1 = authenticated_client.post(
        "/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY="order-key"
    )
    assert r1.status_code == 201, r1.content

    reordered = dict(body, personal_items=list(reversed(body["personal_items"])))
    r2 = authenticated_client.post(
        "/api/expenses/", reordered, format="json", HTTP_IDEMPOTENCY_KEY="order-key"
    )
    assert r2.status_code == 200, r2.content
    assert Expense.all_objects.filter(trip=trip).count() == 1


def test_dish_can_flip_expense_to_ambiguous_netting(authenticated_client, user):
    """A REAL behavioural change: a dish concentrated on one person can turn a bill that used to
    net fine into an ambiguous multi-payer split, which v1 REJECTS.

    Same bill both times — 120.00, two payers (108.00 + 12.00), four people. Without a dish the
    charge is 30.00 each: one creditor (A) and three debtors, which decomposes uniquely. Add C's
    90.00 dish and the shared food collapses to 30.00 over the three remaining eaters (10.00
    each) — now B's 12.00 payment OVERSHOOTS his 10.00 charge, so B joins A as a creditor while C
    and D are debtors. Two creditors AND two debtors has no unique who-owes-whom decomposition
    (CC-50), so the engine refuses rather than inventing an edge between non-transacting payers.

    Pinned deliberately: this rejects bills that were previously accepted, and it is much better
    discovered here than at a taverna table in late August.
    """
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Толя")
    c = _person(trip, "Тимофей")
    d = _person(trip, "Юля")

    def _body(with_dish):
        body = {
            "trip": trip.id, "category": cat.id, "date": TODAY, "total": "120.00",
            "participations": [
                {"person": a.id, "ate": True},
                {"person": b.id, "ate": True},
                {"person": c.id, "ate": not with_dish},
                {"person": d.id, "ate": True},
            ],
            "payments": [
                {"payer": a.id, "amount": "108.00"},
                {"payer": b.id, "amount": "12.00"},
            ],
        }
        if with_dish:
            body["personal_items"] = [{"person": c.id, "amount": "90.00"}]
        return body

    # WITHOUT the dish: one creditor, three debtors -> accepted, nets uniquely.
    ok = authenticated_client.post("/api/expenses/", _body(False), format="json")
    assert ok.status_code == 201, ok.content
    charge = _by_person(ok.json()["breakdown"]["per_payer_charge"], key="payer")
    assert set(charge.values()) == {"30.00"}
    creditors = [
        row for row in ok.json()["breakdown"]["per_payer_balance"] if Decimal(row["amount"]) > 0
    ]
    assert len(creditors) == 1

    # Clean the ledger so the rejection assertion counts only the second attempt.
    Expense.all_objects.filter(trip=trip).update(status=Expense.Status.DISABLED)

    # WITH the dish: two creditors AND two debtors -> AMBIGUOUS_MULTI_PAYER_NETTING (400).
    _assert_rejected(
        authenticated_client, trip, _body(True), "AMBIGUOUS_MULTI_PAYER_NETTING"
    )


def test_edit_can_add_change_and_remove_a_dish(authenticated_client, user):
    """The composite edit is a FULL replace for dishes too: add one, re-price it, then drop it.

    Dropping is the sharp edge — an omitted ``personal_items`` key on an edit means "this bill has
    no dishes", so a missed delete in the hard-replace block would leave an ORPHAN dish inflating
    one person's share on every subsequent edit, forever.
    """
    from apps.expenses.models import PersonalItem

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    a = _person(trip, "Женя")
    b = _person(trip, "Тимофей")

    created = _create_expense_via_api(authenticated_client, trip, cat, a, [a, b], total="30.00")
    eid = created["expense"]["id"]
    assert created["breakdown"]["personal_component"] == "0.00"

    def _edit(personal_items, ate_b):
        body = {
            "trip": trip.id, "category": cat.id, "date": TODAY, "total": "30.00",
            "participations": [
                {"person": a.id, "ate": True},
                {"person": b.id, "ate": ate_b},
            ],
            "payments": [{"payer": a.id, "amount": "30.00"}],
            "reason": "правка блюда",
        }
        if personal_items is not None:
            body["personal_items"] = personal_items
        r = authenticated_client.put(f"/api/expenses/{eid}/", body, format="json")
        assert r.status_code == 200, r.content
        return r.json()

    # ADD a dish -> exactly one row, the component follows.
    added = _edit([{"person": b.id, "title": "стейк", "amount": "12.00"}], ate_b=False)
    assert added["breakdown"]["personal_component"] == "12.00"
    assert added["breakdown"]["food_component"] == "18.00"
    assert PersonalItem.objects.filter(expense_id=eid).count() == 1

    # RE-PRICE it -> still exactly one row (replaced, not appended).
    repriced = _edit([{"person": b.id, "title": "стейк", "amount": "20.00"}], ate_b=False)
    assert repriced["breakdown"]["personal_component"] == "20.00"
    assert PersonalItem.objects.filter(expense_id=eid).count() == 1
    assert PersonalItem.objects.get(expense_id=eid).amount == Decimal("20.00")

    # DROP it by omitting the key entirely -> zero rows, no orphan.
    dropped = _edit(None, ate_b=True)
    assert dropped["breakdown"]["personal_component"] == "0.00"
    assert dropped["personal_items"] == []
    assert PersonalItem.objects.filter(expense_id=eid).count() == 0
    assert PersonalItem.all_objects.filter(expense_id=eid).count() == 0


def test_dish_money_is_string_on_the_wire(authenticated_client, user):
    """CC-38 for the new fields: the dish amount and the personal component are decimal STRINGS,
    never JSON numbers (which JS would float-parse straight out of the money path)."""
    trip, cat, p = _greek_taverna(user)
    data = authenticated_client.post(
        "/api/expenses/", _taverna_body(trip, cat, p), format="json"
    ).json()
    assert isinstance(data["breakdown"]["personal_component"], str)
    for row in data["personal_items"]:
        assert isinstance(row["amount"], str), row
        assert not isinstance(row["amount"], (int, float))
        assert isinstance(row["title"], str), row


def test_serializer_personal_items_default_empty_list():
    """``personal_items`` is optional -> ``[]`` when absent; ``title`` defaults to blank (D1)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    cat = _food_category(trip)
    a = _person(trip, "Женя")

    base = {
        "category": cat.id,
        "date": TODAY,
        "total": "12.00",
        "participations": [{"person": a.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "12.00"}],
    }
    s = ExpenseWriteSerializer(data=base, context={"trip": trip})
    assert s.is_valid(), s.errors
    assert s.validated_data["personal_items"] == []

    # An untitled dish validates and carries the blank default (title is display-only — D1).
    s2 = ExpenseWriteSerializer(
        data=dict(base, personal_items=[{"person": a.id, "amount": "3.00"}]),
        context={"trip": trip},
    )
    assert s2.is_valid(), s2.errors
    assert s2.validated_data["personal_items"] == [
        {"person": a.id, "title": "", "amount": Decimal("3.00")}
    ]


# --------------------------------------------------------------------------- #
# Ф2 §9 / B4 — the undo path: the system reason + feed visibility (decision D3)
#
# The write toast's «Отменить» is a REAL server delete, not a client-side five-second buffer:
# it DELETEs the expense with the system reason «отменено сразу после записи» and asks for the
# row to leave the history feed. Two halves are pinned below, and the second matters as much as
# the first: an ORDINARY delete must be COMPLETELY unaffected — its tombstone keeps rendering in
# the feed, struck through, with its restore button, because ``ExpenseViewSet.get_queryset``
# deliberately uses ``all_objects`` for ``list`` exactly so it can.
#
# There is NO reason enum here and none was added: ``AuditLogEntry.reason`` has always been free
# text, so the "system reason" is a client-supplied constant string. These tests therefore pin
# that string round-tripping VERBATIM (Cyrillic included) into the append-only log — not a code.
#
# The trace exists and NOTHING reads it: there is no audit read API at all (no serializer, no
# viewset, no URL). Deliberately out of scope for phase 2 — the tests assert the row at the ORM
# level because that is the only place it is observable.
# --------------------------------------------------------------------------- #
#: What the toast sends as the free-text delete reason (F8 owns the client-side constant).
UNDO_REASON = "отменено сразу после записи"


def _feed_ids(client, trip=None):
    """The expense ids the HISTORY FEED renders — i.e. what the ``list`` action returns."""
    url = "/api/expenses/" if trip is None else f"/api/expenses/?trip={trip.id}"
    resp = client.get(url)
    assert resp.status_code == 200, resp.content
    return [row["id"] for row in resp.json()["results"]]


def _feed_rows(client, trip):
    """The feed keyed by expense id (for asserting the rendered ``status`` flag)."""
    resp = client.get(f"/api/expenses/?trip={trip.id}")
    assert resp.status_code == 200, resp.content
    return {row["id"]: row for row in resp.json()["results"]}


def test_undo_hides_expense_from_feed_but_keeps_audit_trace(authenticated_client, user):
    """«Отменить» -> the row leaves the feed, while the trace and the money stay correct.

    Five claims, tested together because they are one behaviour:
      1. ``DELETE {reason, hide_from_feed: true}`` is a 204 and flips BOTH ``status`` and the flag;
      2. the expense is GONE from the history feed — with and without the ``?trip=`` narrowing —
         while the untouched bill next to it is still there;
      3. the append-only disable audit EXISTS, with the actor and the VERBATIM system reason
         («след остаётся в истории правок»);
      4. that audit row is shaped exactly like any other soft-delete's — the hide is written
         AFTER ``disable()`` on purpose and is deliberately not re-audited;
      5. balances stop counting the bill (a disabled expense contributes 0, as it always has).
    """
    from apps.audit.models import AuditLogEntry
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")
    timofey = _person(trip, "Тимофей")

    kept = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya, timofey], total="30.00"
    )["expense"]["id"]
    undone = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya, timofey], total="18.40"
    )["expense"]["id"]

    # Both bills count BEFORE the undo: Тимофей owes half of each (15.00 + 9.20).
    before_edges = authenticated_client.get(f"/api/trips/{trip.id}/balances/").json()["edges"]
    assert before_edges == [
        {"debtor": timofey.id, "creditor": zhenya.id, "amount": "24.20"}
    ]

    resp = authenticated_client.delete(
        f"/api/expenses/{undone}/",
        {"reason": UNDO_REASON, "hide_from_feed": True},
        format="json",
    )
    assert resp.status_code == 204, resp.content

    # 1. Both the soft-delete AND the hide landed (one transaction).
    row = Expense.all_objects.get(id=undone)
    assert row.status == "disabled"
    assert row.hidden_from_feed is True

    # 2. Gone from the feed — narrowed by trip and unnarrowed alike. The other bill is untouched.
    assert undone not in _feed_ids(authenticated_client, trip)
    assert undone not in _feed_ids(authenticated_client)
    assert kept in _feed_ids(authenticated_client, trip)
    # And gone from the detail read too, exactly as any soft-deleted expense already was.
    assert authenticated_client.get(f"/api/expenses/{undone}/").status_code == 404

    # 3. The trace: ONE append-only disable row, the acting user, the system reason VERBATIM.
    entries = list(
        AuditLogEntry.objects.filter(
            action="disable", target_type="expenses.expense", target_id=undone
        )
    )
    assert len(entries) == 1
    entry = entries[0]
    assert entry.actor_id == user.id
    assert entry.reason == UNDO_REASON  # the Cyrillic string survives the round trip untranslated

    # 4. The audit row is INDISTINGUISHABLE in shape from an ordinary delete's: the snapshots
    #    bracket the status flip, and ``hidden_from_feed`` is False in BOTH because the flag is
    #    written after ``disable()`` and is presentation-only (it moves no money, so it is not an
    #    accountable event of its own — the disable already carries the actor and the reason).
    assert entry.before["status"] == "active"
    assert entry.after["status"] == "disabled"
    assert entry.before["hidden_from_feed"] is False
    assert entry.after["hidden_from_feed"] is False

    # 5. The money: only the 30.00 bill is left, so the edge halves to 15.00.
    after_edges = authenticated_client.get(f"/api/trips/{trip.id}/balances/").json()["edges"]
    assert after_edges == [{"debtor": timofey.id, "creditor": zhenya.id, "amount": "15.00"}]


def test_ordinary_delete_still_appears_struck_through(authenticated_client, user):
    """A plain DELETE is COMPLETELY unchanged by D3 — the regression guard on the existing feed.

    ``get_queryset`` uses ``all_objects`` on ``list`` SO THAT the history feed can render a
    soft-deleted row struck through with a restore button. Hiding the toast-undo must not take
    that away. Both no-flag shapes are exercised side by side — the key omitted entirely, and an
    explicit ``false`` — because a client may legitimately send either.
    """
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")

    omitted = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="10.00"
    )["expense"]["id"]
    explicit_false = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="20.00"
    )["expense"]["id"]

    assert (
        authenticated_client.delete(
            f"/api/expenses/{omitted}/", {"reason": "дубль"}, format="json"
        ).status_code
        == 204
    )
    assert (
        authenticated_client.delete(
            f"/api/expenses/{explicit_false}/",
            {"reason": "дубль", "hide_from_feed": False},
            format="json",
        ).status_code
        == 204
    )

    rows = _feed_rows(authenticated_client, trip)
    for eid in (omitted, explicit_false):
        # STILL IN THE FEED, flagged disabled — this is what HistoryRow strikes through.
        assert eid in rows, "an ordinary soft-delete must keep appearing in the history feed"
        assert rows[eid]["status"] == "disabled"
        assert Expense.all_objects.get(id=eid).hidden_from_feed is False
        # The wire shape did NOT grow a field: the flag is server-side only. Every row the feed
        # renders has it False by construction (hidden rows are filtered out), so emitting it
        # would be a constant.
        assert "hidden_from_feed" not in rows[eid]

    # ...and the restore button behind those rows still works.
    restore = authenticated_client.post(
        f"/api/expenses/{omitted}/restore/", {"reason": "вернули"}, format="json"
    )
    assert restore.status_code == 200, restore.content
    assert Expense.objects.get(id=omitted).status == "active"
    assert _feed_rows(authenticated_client, trip)[omitted]["status"] == "active"


def test_restoring_an_undone_expense_returns_it_to_the_feed(authenticated_client, user):
    """A restore UN-HIDES — otherwise an undone-then-restored bill is a ghost on the ledger.

    ``restore`` resolves through ``all_objects`` and is NOT filtered by the feed exclusion, so a
    hidden row is still reachable by id (that is the whole reason the exclusion is scoped to the
    ``list`` action). Restoring it clears ``hidden_from_feed`` IN THE SAME SAVE as the status
    flip, so the enable audit's before/after record the un-hide exactly. Without this the
    expense would be ACTIVE — moving real money in every balance — and invisible in the feed,
    with no UI able to bring it back.
    """
    from apps.audit.models import AuditLogEntry
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")
    timofey = _person(trip, "Тимофей")

    eid = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya, timofey], total="30.00"
    )["expense"]["id"]
    authenticated_client.delete(
        f"/api/expenses/{eid}/",
        {"reason": UNDO_REASON, "hide_from_feed": True},
        format="json",
    )
    assert eid not in _feed_ids(authenticated_client, trip)

    restore = authenticated_client.post(
        f"/api/expenses/{eid}/restore/", {"reason": "передумали"}, format="json"
    )
    assert restore.status_code == 200, restore.content

    row = Expense.objects.get(id=eid)
    assert row.status == "active"
    assert row.hidden_from_feed is False
    assert _feed_rows(authenticated_client, trip)[eid]["status"] == "active"
    # The money is back too.
    assert authenticated_client.get(f"/api/trips/{trip.id}/balances/").json()["edges"] == [
        {"debtor": timofey.id, "creditor": zhenya.id, "amount": "15.00"}
    ]

    enable = AuditLogEntry.objects.get(
        action="enable", target_type="expenses.expense", target_id=eid
    )
    # The un-hide IS audited — unlike the hide, it rides in the same save as the status flip, so
    # recording it costs nothing and the snapshots would otherwise be wrong.
    assert enable.before["status"] == "disabled"
    assert enable.before["hidden_from_feed"] is True
    assert enable.after["status"] == "active"
    assert enable.after["hidden_from_feed"] is False


def test_re_deleting_an_undone_expense_is_still_a_409(authenticated_client, user):
    """A hidden row must still RESOLVE on ``destroy`` — 409 ALREADY_DISABLED, never a 404.

    ``destroy`` shares ``all_objects`` with ``list`` and ``restore``; the feed exclusion is
    scoped to ``list`` alone precisely so this stays true. A 404 here would wrongly tell a member
    that their own expense does not exist (the CC-71 guard).
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")

    eid = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]
    authenticated_client.delete(
        f"/api/expenses/{eid}/",
        {"reason": UNDO_REASON, "hide_from_feed": True},
        format="json",
    )

    again = authenticated_client.delete(
        f"/api/expenses/{eid}/", {"reason": "ещё раз"}, format="json"
    )
    assert again.status_code == 409, again.content
    assert again.json()["code"] == "ALREADY_DISABLED"


def test_undo_with_a_blank_reason_hides_nothing(authenticated_client, user):
    """No reason -> 400 REASON_REQUIRED, and NOTHING happened: still active, still in the feed.

    The hide is written after ``disable()``, inside the same ``transaction.atomic`` — so the
    accountability guard still fires FIRST and the whole call rolls back. A reasonless "undo"
    cannot quietly hide a live expense from the group.
    """
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")

    eid = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]

    resp = authenticated_client.delete(
        f"/api/expenses/{eid}/", {"hide_from_feed": True}, format="json"
    )
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "REASON_REQUIRED"

    row = Expense.objects.get(id=eid)
    assert row.status == "active"
    assert row.hidden_from_feed is False
    assert eid in _feed_ids(authenticated_client, trip)


def test_garbage_hide_from_feed_does_not_fail_the_delete(authenticated_client, user):
    """An unparseable flag means "do not hide" — never a 400 that leaves the bill ACTIVE.

    ``hide_from_feed`` is presentation, not money. The failure mode of a mis-parse must be a
    tombstone that is still visible (self-correcting, one tap from being deleted properly), not
    an aborted delete.
    """
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")

    eid = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]

    resp = authenticated_client.delete(
        f"/api/expenses/{eid}/",
        {"reason": UNDO_REASON, "hide_from_feed": "конечно"},
        format="json",
    )
    assert resp.status_code == 204, resp.content
    assert Expense.all_objects.get(id=eid).status == "disabled"
    assert Expense.all_objects.get(id=eid).hidden_from_feed is False
    assert eid in _feed_ids(authenticated_client, trip)


def test_wants_feed_hidden_coerces_totally():
    """``_wants_feed_hidden`` is TOTAL: every input maps to a bool, nothing raises.

    Real booleans (what the JSON SPA sends) pass through; the strings a form-encoded or
    query-string client sends are recognised case-insensitively and trimmed. Everything else —
    absent, null, a bare number, a word — is False. A bare JSON ``1`` is deliberately NOT a
    boolean here: the one client that sends this field sends ``true``.
    """
    from apps.expenses.views import _wants_feed_hidden

    assert _wants_feed_hidden(True) is True
    assert _wants_feed_hidden("true") is True
    assert _wants_feed_hidden("True") is True
    assert _wants_feed_hidden("  TRUE  ") is True
    assert _wants_feed_hidden("1") is True

    assert _wants_feed_hidden(False) is False
    assert _wants_feed_hidden(None) is False
    assert _wants_feed_hidden("") is False
    assert _wants_feed_hidden("false") is False
    assert _wants_feed_hidden("0") is False
    assert _wants_feed_hidden("да") is False
    assert _wants_feed_hidden(1) is False
    assert _wants_feed_hidden({"hide": True}) is False


# --------------------------------------------------------------------------- #
# Ф2 review — WHO may hide, and for HOW LONG (the D3 authorisation matrix)
#
# D3 authorised exactly ONE thing: a record the AUTHOR un-did seconds after writing it. The
# wire flag alone cannot express that — ``destroy`` is guarded only by IsAuthenticated +
# IsTripMember, so ANY member can send ``hide_from_feed`` about ANY expense in the trip. The
# rule is therefore re-established in ``disable_expense`` and pinned here across all four
# quadrants of (author?) x (inside the window?).
#
# What is at stake is TAMPER-EVIDENCE, not tidiness: ``apps.audit`` has no serializers, views
# or urls, so the append-only log is unreadable by every client. The struck-through tombstone
# in the feed IS how "soft-delete only, with actor + reason" is observable by the group. An
# unrestricted hide would let one member erase another's bill from every surface that exists.
# --------------------------------------------------------------------------- #
def _backdate(expense_id, minutes):
    """Push an expense's ``created_at`` ``minutes`` into the past.

    ``created_at`` is ``auto_now_add``, so a plain ``.save()`` would overwrite it — a queryset
    ``.update()`` is the only way to model an expense written a while ago without sleeping.
    """
    from apps.expenses.models import Expense
    from django.utils import timezone

    Expense.all_objects.filter(id=expense_id).update(
        created_at=timezone.now() - datetime.timedelta(minutes=minutes)
    )


def _member_of(trip):
    """A second USER who is a member of ``trip`` — a legitimate actor, just not the author."""
    from apps.trips.models import Membership

    other = UserFactory()
    Membership.objects.create(user=other, trip=trip, role="member")
    return other


def _undo(client, expense_id, reason=None):
    """Send the toast's «Отменить» DELETE (reason + ``hide_from_feed: true``)."""
    return client.delete(
        f"/api/expenses/{expense_id}/",
        {"reason": UNDO_REASON if reason is None else reason, "hide_from_feed": True},
        format="json",
    )


def _one_disable_audit(expense_id):
    """The single append-only disable row for ``expense_id`` (asserts there is exactly one)."""
    from apps.audit.models import AuditLogEntry

    entries = list(
        AuditLogEntry.objects.filter(
            action="disable", target_type="expenses.expense", target_id=expense_id
        )
    )
    assert len(entries) == 1, entries
    return entries[0]


def test_author_inside_the_window_may_hide_their_own_undo(authenticated_client, user):
    """QUADRANT 1 (the ONLY authorised one): my own record, seconds old -> it leaves the feed."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")

    eid = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]

    assert _undo(authenticated_client, eid).status_code == 204
    assert Expense.all_objects.get(id=eid).hidden_from_feed is True
    assert eid not in _feed_ids(authenticated_client, trip)


def test_author_outside_the_window_gets_a_visible_tombstone(authenticated_client, user):
    """QUADRANT 2: my own record, but written long ago -> an ORDINARY soft-delete, still 204.

    Past ``UNDO_HIDE_WINDOW`` this is no longer an undo — it is a deletion of history the group
    has plausibly already read, and it must leave the struck-through row with its restore button.
    Crucially the DELETE still SUCCEEDS: refusing it with a 400 would leave the expense ACTIVE on
    the ledger because the client asked for a presentation nicety it was not entitled to.
    """
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")

    eid = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]
    _backdate(eid, minutes=10)

    resp = _undo(authenticated_client, eid, reason="передумал через неделю")
    assert resp.status_code == 204, resp.content

    row = Expense.all_objects.get(id=eid)
    assert row.status == "disabled"
    assert row.hidden_from_feed is False, "an expired undo must NOT erase the row from the feed"
    rows = _feed_rows(authenticated_client, trip)
    assert eid in rows and rows[eid]["status"] == "disabled"

    # ...and the tombstone is still restorable, which is the whole point of leaving it visible.
    restore = authenticated_client.post(
        f"/api/expenses/{eid}/restore/", {"reason": "вернули"}, format="json"
    )
    assert restore.status_code == 200, restore.content


def test_another_member_cannot_hide_a_fresh_expense_they_did_not_write(
    authenticated_client, user
):
    """QUADRANT 3 — THE SECURITY CASE: a member undoing SOMEBODY ELSE'S seconds-old bill.

    Timing is not authorisation. Without the author check, the fastest member in the trip could
    erase any expense written near them, and — because there is no audit read API — nobody could
    ever demonstrate it had existed. The delete still lands, visibly, with their name on it.
    """
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")
    other = _member_of(trip)

    eid = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]

    authenticated_client.force_authenticate(user=other)  # a legitimate member, NOT the author.
    resp = _undo(authenticated_client, eid, reason="кажется, дубль")
    assert resp.status_code == 204, resp.content

    row = Expense.all_objects.get(id=eid)
    assert row.status == "disabled"
    assert row.hidden_from_feed is False, "one member must not erase another's expense"

    # Visible to the deleter AND to the author — the tombstone is the group's evidence.
    assert _feed_rows(authenticated_client, trip)[eid]["status"] == "disabled"
    authenticated_client.force_authenticate(user=user)
    assert _feed_rows(authenticated_client, trip)[eid]["status"] == "disabled"


def test_another_member_cannot_hide_an_old_expense_either(authenticated_client, user):
    """QUADRANT 4: neither the author nor inside the window -> plainly an ordinary delete."""
    from apps.expenses.models import Expense

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")
    other = _member_of(trip)

    eid = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]
    _backdate(eid, minutes=10)

    authenticated_client.force_authenticate(user=other)
    assert _undo(authenticated_client, eid, reason="убрали старое").status_code == 204

    row = Expense.all_objects.get(id=eid)
    assert row.status == "disabled"
    assert row.hidden_from_feed is False
    assert eid in _feed_ids(authenticated_client, trip)


def test_the_undo_window_boundary_is_the_named_constant_not_a_magic_number(
    authenticated_client, user
):
    """The window is ``services.UNDO_HIDE_WINDOW`` — asserted at both sides of ITS edge.

    Pinning the boundary against the constant (rather than a literal) means retuning the window
    is a one-line change that cannot silently drift out of sync with its tests. Both probes sit
    a second either side of the same edge, so this fails if the comparison ever flips to ``>=``
    on the wrong side or the constant is ignored entirely.
    """
    from apps.expenses.models import Expense
    from apps.expenses.services import UNDO_HIDE_WINDOW

    assert UNDO_HIDE_WINDOW > datetime.timedelta(seconds=5), (
        "the window must be tolerant of a slow network and a retry, not just the toast's 5s"
    )

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")
    edge_minutes = UNDO_HIDE_WINDOW.total_seconds() / 60

    just_inside = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="10.00"
    )["expense"]["id"]
    _backdate(just_inside, minutes=edge_minutes - (1 / 60))
    assert _undo(authenticated_client, just_inside).status_code == 204
    assert Expense.all_objects.get(id=just_inside).hidden_from_feed is True

    just_outside = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="20.00"
    )["expense"]["id"]
    _backdate(just_outside, minutes=edge_minutes + (1 / 60))
    assert _undo(authenticated_client, just_outside).status_code == 204
    assert Expense.all_objects.get(id=just_outside).hidden_from_feed is False


def test_the_disable_audit_row_is_identical_in_every_quadrant(authenticated_client, user):
    """The append-only trace does not depend on whether the hide was authorised.

    Whatever the feed does, the accountable event is the same event: ONE ``action="disable"``
    row, the acting user, the verbatim reason, snapshots bracketing the status flip, and
    ``hidden_from_feed`` False on BOTH sides (the flag is written after ``disable()`` and is
    presentation-only). Downgrading an unauthorised hide must not perturb any of that — the
    audit log is the one surface where all four quadrants are indistinguishable.
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")
    other = _member_of(trip)

    def _fresh(total):
        return _create_expense_via_api(
            authenticated_client, trip, cat, zhenya, [zhenya], total=total
        )["expense"]["id"]

    # (author?, inside window?) -> expense id, acting user, reason.
    authorised = _fresh("10.00")
    expired = _fresh("20.00")
    _backdate(expired, minutes=10)
    foreign_fresh = _fresh("30.00")
    foreign_old = _fresh("40.00")
    _backdate(foreign_old, minutes=10)

    quadrants = [
        (authorised, user, UNDO_REASON),
        (expired, user, "поздняя отмена"),
        (foreign_fresh, other, "чужая свежая"),
        (foreign_old, other, "чужая старая"),
    ]
    for eid, actor, reason in quadrants:
        authenticated_client.force_authenticate(user=actor)
        assert _undo(authenticated_client, eid, reason=reason).status_code == 204

    for eid, actor, reason in quadrants:
        entry = _one_disable_audit(eid)
        assert entry.actor_id == actor.id, eid
        assert entry.reason == reason, eid  # the Cyrillic reason survives verbatim
        assert entry.before["status"] == "active", eid
        assert entry.after["status"] == "disabled", eid
        assert entry.before["hidden_from_feed"] is False, eid
        assert entry.after["hidden_from_feed"] is False, eid


# --------------------------------------------------------------------------- #
# Ф2 review — ``?include_hidden=1``: the undo must be reversible FROM THE APP
#
# ``restore_expense`` clears the flag correctly, but before this param nothing could REACH a
# hidden row: ``list`` excluded it, ``retrieve`` 404s (it is disabled), and there is no audit
# read API. Once the 5-second toast unmounted, the only way back was Django admin — i.e.
# «Отменить» was a one-tap permanently destructive action on a 5-second timer, on a phone, for
# a bill that may have taken a minute to enter. The param re-admits ONLY the requesting user's
# OWN hidden rows, so the group feed is untouched.
# --------------------------------------------------------------------------- #
def test_the_author_can_see_their_hidden_row_with_include_hidden(authenticated_client, user):
    """The author gets the row back WITH the param and not without it — same request otherwise."""
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")

    kept = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]
    undone = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="18.40"
    )["expense"]["id"]
    assert _undo(authenticated_client, undone).status_code == 204

    assert undone not in _feed_ids(authenticated_client, trip)

    resp = authenticated_client.get(f"/api/expenses/?trip={trip.id}&include_hidden=1")
    assert resp.status_code == 200, resp.content
    rows = {row["id"]: row for row in resp.json()["results"]}
    assert undone in rows, "the author must be able to reach their own undone bill"
    assert rows[undone]["status"] == "disabled"  # so a client can offer «Восстановить»
    assert kept in rows, "the param is ADDITIVE — the ordinary feed is still there"

    # And the row it re-admits is genuinely restorable from there.
    restore = authenticated_client.post(
        f"/api/expenses/{undone}/restore/", {"reason": "всё-таки было"}, format="json"
    )
    assert restore.status_code == 200, restore.content
    assert undone in _feed_ids(authenticated_client, trip)


def test_include_hidden_never_exposes_another_members_hidden_row(authenticated_client, user):
    """The escape hatch is scoped to the REQUESTER's own rows — it is not a group-wide unhide.

    Otherwise it would hand back exactly the visibility the author check just took away: any
    member could read every undone bill in the trip by appending a query param.
    """
    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")
    other = _member_of(trip)

    mine = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]
    assert _undo(authenticated_client, mine).status_code == 204

    authenticated_client.force_authenticate(user=other)
    plain = _feed_ids(authenticated_client, trip)
    with_param = [
        row["id"]
        for row in authenticated_client.get(
            f"/api/expenses/?trip={trip.id}&include_hidden=1"
        ).json()["results"]
    ]
    assert mine not in plain
    assert mine not in with_param, "include_hidden must not unhide somebody else's undo"
    assert with_param == plain, "the group feed is byte-identical with or without the param"


def test_include_hidden_is_off_by_default_and_totally_coerced(authenticated_client, user):
    """Absent/garbage/false ``include_hidden`` is exactly today's feed — never a 400, never a leak.

    Same total coercion as the DELETE flag: a query param is always a string, and an
    unrecognised one must degrade to the safe default rather than fail the history screen.
    """
    from apps.expenses.views import _wants_hidden_included

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")

    undone = _create_expense_via_api(
        authenticated_client, trip, cat, zhenya, [zhenya], total="30.00"
    )["expense"]["id"]
    assert _undo(authenticated_client, undone).status_code == 204

    for qs in ("", "&include_hidden=0", "&include_hidden=false", "&include_hidden=конечно"):
        resp = authenticated_client.get(f"/api/expenses/?trip={trip.id}{qs}")
        assert resp.status_code == 200, (qs, resp.content)
        assert undone not in [row["id"] for row in resp.json()["results"]], qs

    assert _wants_hidden_included("1") is True
    assert _wants_hidden_included("true") is True
    assert _wants_hidden_included("TRUE") is True
    assert _wants_hidden_included(None) is False
    assert _wants_hidden_included("0") is False
    assert _wants_hidden_included("да") is False


# --------------------------------------------------------------------------- #
# Ф2 review — the EDIT-side rollback twin (the create side was already pinned)
# --------------------------------------------------------------------------- #
def test_engine_rejected_edit_rolls_back_the_dish_hard_replace(authenticated_client, user):
    """An edit the ENGINE rejects must leave ALL FOUR original child relations intact.

    ``edit_expense`` DELETES every payment, participation, alcohol line and dish before it
    re-validates through the engine (persist-then-validate). Its ``@transaction.atomic`` is
    therefore the only thing standing between an invalid edit and the irrecoverable destruction
    of the original split — and unlike the create side, nothing pinned it.

    The trigger has to be an ENGINE rejection specifically: the existing edit-rollback test uses
    a negative payment, which the SERIALIZER catches before the service is even called, so the
    hard-replace never runs and the atomic block is never exercised.
    ``PERSONAL_ITEM_UNKNOWN_PERSON`` is deliberately left to the engine (it is an
    arithmetic-shape question), so it is the one that reaches step 4 with the children
    already deleted.
    """
    from apps.expenses.models import AlcoholLine, Participation, Payment, PersonalItem

    trip = _trip_owned_by(user)
    cat = _food_category(trip)
    zhenya = _person(trip, "Женя")
    timofey = _person(trip, "Тимофей")
    yulia = _person(trip, "Юля")
    ghost = _person(trip, "Призрак")  # in the trip, never on this bill

    # A bill carrying ALL FOUR child relations: 2 payments, 3 participations, 1 alcohol line,
    # 1 dish. 100.00 = 20.00 alcohol + 30.00 dish + 50.00 shared food.
    body = {
        "trip": trip.id, "category": cat.id, "date": TODAY, "total": "100.00",
        "participations": [
            {"person": zhenya.id, "ate": True, "drank": True},
            {"person": timofey.id, "ate": True, "drank": True},
            {"person": yulia.id, "ate": True, "drank": False},
        ],
        "alcohol": [{"kind": "item", "unit_price": "20.00", "qty": "1"}],
        "personal_items": [{"person": yulia.id, "title": "Отдельно: Юля", "amount": "30.00"}],
        "payments": [
            {"payer": zhenya.id, "amount": "70.00"},
            {"payer": timofey.id, "amount": "30.00"},
        ],
    }
    resp = authenticated_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 201, resp.content
    eid = resp.json()["expense"]["id"]

    def _children():
        return (
            sorted(Payment.objects.filter(expense_id=eid).values_list("payer_id", "amount")),
            sorted(
                Participation.objects.filter(expense_id=eid).values_list(
                    "person_id", "ate", "drank"
                )
            ),
            sorted(
                AlcoholLine.objects.filter(expense_id=eid).values_list(
                    "kind", "unit_price", "qty"
                )
            ),
            sorted(
                PersonalItem.objects.filter(expense_id=eid).values_list(
                    "person_id", "title", "amount"
                )
            ),
        )

    original = _children()
    assert [len(rel) for rel in original] == [2, 3, 1, 1], original

    # The SAME payload, except the dish is now owned by somebody with no participation row.
    bad = dict(body)
    bad["personal_items"] = [{"person": ghost.id, "amount": "30.00"}]
    bad["reason"] = "переписали блюдо"
    patch = authenticated_client.patch(f"/api/expenses/{eid}/", bad, format="json")
    assert patch.status_code == 400, patch.content
    assert patch.json()["code"] == "PERSONAL_ITEM_UNKNOWN_PERSON", patch.content

    # THE CLAIM: the hard-replace rolled back whole. Not "an expense still exists" — every
    # original child row, with its original values, in all four relations.
    assert _children() == original, "an engine-rejected edit destroyed the original split"

    # Soft-delete is set membership, so a "rolled back" delete must not leave tombstones either:
    # the deleted-and-recreated rows would otherwise reappear as disabled ghosts.
    assert PersonalItem.all_objects.filter(expense_id=eid).count() == 1
    assert Payment.all_objects.filter(expense_id=eid).count() == 2

    # And the bill still computes: the rejection left no half-written state behind it.
    detail = authenticated_client.get(f"/api/expenses/{eid}/")
    assert detail.status_code == 200, detail.content
    assert detail.json()["expense"]["total"] == "100.00"
