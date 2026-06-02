"""Regression tests for the 2026-06-02 full-project code review (round 1 fixes).

Each test pins a confirmed finding's corrected behavior so a future change cannot silently
reintroduce it. All UNMARKED (sqlite-fast) — these are correctness / security / data-integrity
assertions that must run on every default ``pytest`` (the test_expenses_idor.py precedent).

Findings covered here (see docs/reviews/2026-06-02-round1.md):
  EXPENSES-SERVICES-1  settlement folded in the resolved-payer-node key space + dependent guard
  EXPENSES-SERVICES-2  restore is a locked check-then-act (no stale double-enable)
  EXPENSES-SERVICES-4  balances/reports are constant-query (no per-expense N+1)
  EXPENSES-SERVICES-5  attach_receipt deletes the orphan file on a failed write
  EXPENSES-API-1       malformed/empty ?trip= -> 400/200, never 500
  TRIPS-1              disabling a payer with active dependents -> 400
  TRIPS-2              malformed trip on person create -> 404 (not 500)
  TRIPS-3              guided-setup name/display_name length -> 400 (not Postgres 500)
  ACCOUNTS-AUDIT-COMMON-1  audit log append-only against bulk QuerySet update/delete
  ACCOUNTS-AUDIT-COMMON-2  restore requires a real reason (accountable enable)
  ACCOUNTS-AUDIT-COMMON-3  serialize_snapshot preserves JSON list/dict structure
  CONFIG-INFRA-1       auth endpoints are throttled
"""

import datetime
from decimal import Decimal

import pytest
from django.db import IntegrityError, connection
from django.test.utils import CaptureQueriesContext

from apps.audit.models import AuditLogEntry
from apps.audit.services import serialize_snapshot, write_audit
from apps.expenses.models import Expense, Participation, Payment, Settlement
from apps.expenses.services import (
    NOT_DISABLED,
    compute_trip_balances,
    disable_expense,
    restore_expense,
)
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from domain.errors import DomainValidationError
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


# --------------------------------------------------------------------------- #
# Helpers.
# --------------------------------------------------------------------------- #
def _couple_trip(owner):
    """A trip with payer P1, dependent D (settled_by=P1), and a second payer P2."""
    trip = create_trip(name="Greek Island", created_by=owner)
    cat = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    p1 = Person.objects.create(trip=trip, display_name="P1")
    dep = Person.objects.create(trip=trip, display_name="Dep", settled_by=p1)
    p2 = Person.objects.create(trip=trip, display_name="P2")
    return trip, cat, p1, dep, p2


def _add_expense(trip, cat, owner, *, eater, payer, total="30.00"):
    """One expense: ``eater`` ate, ``payer`` paid the whole ``total`` (both via ORM)."""
    e = Expense.objects.create(
        trip=trip, category=cat, date=datetime.date.today(), total=total,
        overlay_snapshot=[[p.id, p.settled_by_id] for p in trip.persons.all() if p.settled_by_id],
        created_by=owner,
    )
    Payment.objects.create(expense=e, trip=trip, payer=payer, amount=total)
    Participation.objects.create(expense=e, trip=trip, person=eater, ate=True, drank=False)
    return e


# --------------------------------------------------------------------------- #
# EXPENSES-SERVICES-1 — settlement key space (resolved payer node) + dependent guard.
# --------------------------------------------------------------------------- #
def test_settlement_from_dependent_is_rejected(api_client):
    """A settlement naming a DEPENDENT payer is a clean 400 (not a phantom-edge bad row)."""
    owner = UserFactory()
    trip, _cat, p1, dep, p2 = _couple_trip(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": dep.id, "to_payer": p2.id, "amount": "10.00", "date": TODAY},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    # The reverse direction (to_payer is the dependent) is rejected too.
    resp2 = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": p2.id, "to_payer": dep.id, "amount": "10.00", "date": TODAY},
        format="json",
    )
    assert resp2.status_code == 400, resp2.content
    # A settlement between two PAYER NODES is accepted.
    ok = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": p1.id, "to_payer": p2.id, "amount": "10.00", "date": TODAY},
        format="json",
    )
    assert ok.status_code == 201, ok.content


def test_settlement_fold_resolves_dependent_to_payer_node(owner=None):
    """Defense-in-depth: a historical dependent-keyed Settlement (ORM-inserted, bypassing the
    serializer guard) folds onto the dependent's PAYER NODE, never the dependent itself."""
    owner = UserFactory()
    trip, _cat, p1, dep, p2 = _couple_trip(owner)
    # Insert a dependent-keyed settlement directly (simulating a row predating the guard).
    Settlement.objects.create(
        trip=trip, from_payer=dep, to_payer=p2, amount=Decimal("10.00"),
        date=datetime.date.today(), created_by=owner,
    )
    balances = compute_trip_balances(trip)
    per_payer = {row["payer"]: row["balance"] for row in balances["per_payer"]}
    # The dependent is NOT a balance node; the credit landed on its payer node P1.
    assert dep.id not in per_payer
    assert per_payer.get(p1.id) == "10.00"
    assert per_payer.get(p2.id) == "-10.00"


# --------------------------------------------------------------------------- #
# TRIPS-1 — disabling a payer with active dependents is refused.
# --------------------------------------------------------------------------- #
def test_disable_payer_with_dependents_is_rejected(api_client):
    owner = UserFactory()
    trip, _cat, p1, dep, _p2 = _couple_trip(owner)
    api_client.force_authenticate(user=owner)

    # P1 still has an active dependent -> DELETE is refused with a clean 400.
    resp = api_client.delete(f"/api/persons/{p1.id}/", {"reason": "cleanup"}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "PAYER_HAS_DEPENDENTS"
    assert Person.objects.filter(id=p1.id).exists()  # still active

    # Re-home the dependent (self-settle), THEN P1 can be disabled.
    dep.settled_by = None
    dep.save(update_fields=["settled_by"])
    ok = api_client.delete(f"/api/persons/{p1.id}/", {"reason": "cleanup"}, format="json")
    assert ok.status_code == 204, ok.content
    assert Person.all_objects.get(id=p1.id).status == "disabled"


def test_disable_childless_person_still_works(api_client):
    owner = UserFactory()
    trip, _cat, _p1, dep, _p2 = _couple_trip(owner)
    api_client.force_authenticate(user=owner)
    # A dependent (no dependents of its own) disables fine.
    resp = api_client.delete(f"/api/persons/{dep.id}/", {"reason": "left the trip"}, format="json")
    assert resp.status_code == 204, resp.content


# --------------------------------------------------------------------------- #
# TRIPS-2 / EXPENSES-API-1 — malformed ?trip= / trip is a clean 4xx, never a 500.
# --------------------------------------------------------------------------- #
def test_malformed_trip_query_is_400_not_500(api_client):
    owner = UserFactory()
    trip, _cat, _p1, _dep, _p2 = _couple_trip(owner)
    api_client.force_authenticate(user=owner)

    for url in (
        "/api/expenses/?trip=abc",
        "/api/settlements/?trip=abc",
        "/api/categories/?trip=abc",
        "/api/persons/?trip=abc",
    ):
        assert api_client.get(url).status_code == 400, url
    # An empty ?trip= is treated as "no narrowing" (200), not a 500.
    assert api_client.get("/api/expenses/?trip=").status_code == 200
    # A malformed ?trip= on a detail URL is also a clean 400 (the filter runs in get_queryset).
    e = _add_expense(trip, _cat, owner, eater=_p1, payer=_p2)
    assert api_client.get(f"/api/expenses/{e.id}/?trip=abc").status_code == 400


def test_person_create_with_malformed_trip_is_404(api_client):
    owner = UserFactory()
    api_client.force_authenticate(user=owner)
    assert api_client.post(
        "/api/persons/", {"display_name": "X", "trip": "abc"}, format="json"
    ).status_code == 404
    assert api_client.post(
        "/api/persons/", {"display_name": "X"}, format="json"
    ).status_code == 404


# --------------------------------------------------------------------------- #
# TRIPS-3 — guided-setup name/display_name length is a clean 400.
# --------------------------------------------------------------------------- #
def test_setup_overlong_name_is_400(api_client):
    owner = UserFactory()
    api_client.force_authenticate(user=owner)
    resp = api_client.post(
        "/api/trips/setup/",
        {"name": "x" * 201, "currency": "EUR", "participants": [{"display_name": "A"}]},
        format="json",
    )
    assert resp.status_code == 400, resp.content


def test_setup_overlong_display_name_is_400(api_client):
    owner = UserFactory()
    api_client.force_authenticate(user=owner)
    resp = api_client.post(
        "/api/trips/setup/",
        {"name": "Trip", "currency": "EUR", "participants": [{"display_name": "y" * 121}]},
        format="json",
    )
    assert resp.status_code == 400, resp.content


# --------------------------------------------------------------------------- #
# ACCOUNTS-AUDIT-COMMON-1 — audit log is append-only against BULK ORM vectors too.
# --------------------------------------------------------------------------- #
def test_audit_log_bulk_update_delete_forbidden():
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    person = Person.objects.create(trip=trip, display_name="P")
    write_audit(trip=trip, actor=owner, action="create", target=person, before=None,
                after=serialize_snapshot(person), reason="")
    assert AuditLogEntry.objects.count() == 1

    with pytest.raises(IntegrityError):
        AuditLogEntry.objects.filter(trip=trip).update(reason="TAMPERED")
    with pytest.raises(IntegrityError):
        AuditLogEntry.objects.filter(trip=trip).delete()
    with pytest.raises(IntegrityError):
        trip.audit_entries.all().delete()  # reverse-relation vector
    # The row is untouched and inserts still work.
    assert AuditLogEntry.objects.get(trip=trip).reason == ""
    write_audit(trip=trip, actor=owner, action="create", target=trip, before=None,
                after=serialize_snapshot(trip), reason="")
    assert AuditLogEntry.objects.count() == 2


# --------------------------------------------------------------------------- #
# ACCOUNTS-AUDIT-COMMON-2 — restore requires a real (non-blank) reason.
# --------------------------------------------------------------------------- #
def test_restore_requires_reason(api_client):
    owner = UserFactory()
    trip, cat, p1, _dep, p2 = _couple_trip(owner)
    e = _add_expense(trip, cat, owner, eater=p1, payer=p2)
    api_client.force_authenticate(user=owner)
    assert api_client.delete(f"/api/expenses/{e.id}/", {"reason": "oops"}, format="json").status_code == 204

    # Restore with NO reason -> 400 (accountable enable), not a silent 'restore' default.
    no_reason = api_client.post(f"/api/expenses/{e.id}/restore/", {}, format="json")
    assert no_reason.status_code == 400, no_reason.content
    assert no_reason.json()["code"] == "AUDIT_ACTOR_REASON_REQUIRED"
    # With a reason it succeeds.
    ok = api_client.post(f"/api/expenses/{e.id}/restore/", {"reason": "mistaken delete"}, format="json")
    assert ok.status_code == 200, ok.content


# --------------------------------------------------------------------------- #
# ACCOUNTS-AUDIT-COMMON-3 — serialize_snapshot keeps JSON list/dict structure.
# --------------------------------------------------------------------------- #
def test_serialize_snapshot_preserves_json_structure():
    owner = UserFactory()
    trip, cat, p1, _dep, p2 = _couple_trip(owner)
    e = Expense.objects.create(
        trip=trip, category=cat, date=datetime.date.today(), total=Decimal("30.00"),
        overlay_snapshot=[[1, 2], [3, 4]], created_by=owner,
    )
    snap = serialize_snapshot(e)
    assert snap["overlay_snapshot"] == [[1, 2], [3, 4]]
    assert isinstance(snap["overlay_snapshot"], list)  # NOT the repr string "[[1, 2], [3, 4]]"
    # Decimal still degrades to a string (it is not JSON-native).
    assert snap["total"] == "30.00"


# --------------------------------------------------------------------------- #
# EXPENSES-SERVICES-2 — restore is a locked check-then-act (no stale double-enable).
# --------------------------------------------------------------------------- #
def test_restore_locked_reread_blocks_stale_double_restore():
    owner = UserFactory()
    trip, cat, p1, _dep, p2 = _couple_trip(owner)
    e = _add_expense(trip, cat, owner, eater=p1, payer=p2)
    disable_expense(expense=e, actor=owner, reason="x")

    # Two stale instances both still see DISABLED (the view passes an unlocked get_object()).
    stale_a = Expense.all_objects.get(pk=e.pk)
    stale_b = Expense.all_objects.get(pk=e.pk)
    restore_expense(expense=stale_a, actor=owner, reason="first")
    with pytest.raises(DomainValidationError) as exc:
        restore_expense(expense=stale_b, actor=owner, reason="second")
    assert exc.value.code == NOT_DISABLED
    # Exactly ONE enable audit entry was written for the one logical restore.
    assert AuditLogEntry.objects.filter(
        target_type="expenses.expense", target_id=e.id, action="enable"
    ).count() == 1


# --------------------------------------------------------------------------- #
# EXPENSES-SERVICES-4 — balances/reports are constant-query (no per-expense N+1).
# --------------------------------------------------------------------------- #
def test_balances_query_count_is_constant_in_ledger_size():
    owner = UserFactory()
    trip, cat, p1, _dep, p2 = _couple_trip(owner)
    for _ in range(2):
        _add_expense(trip, cat, owner, eater=p1, payer=p2)
    with CaptureQueriesContext(connection) as ctx2:
        compute_trip_balances(trip)
    q2 = len(ctx2)

    for _ in range(4):  # grow the ledger to 6 expenses
        _add_expense(trip, cat, owner, eater=p1, payer=p2)
    with CaptureQueriesContext(connection) as ctx6:
        compute_trip_balances(trip)
    q6 = len(ctx6)

    # Query count must NOT grow with the number of expenses (was ~4/expense before the prefetch).
    assert q2 == q6, f"N+1 regression: {q2} queries at 2 expenses, {q6} at 6"


# --------------------------------------------------------------------------- #
# EXPENSES-SERVICES-5 — attach_receipt deletes the orphan file if the write fails.
# --------------------------------------------------------------------------- #
def test_attach_receipt_cleans_orphan_on_failure(monkeypatch):
    from apps.expenses import services
    from apps.expenses.models import ReceiptPhoto
    from tests.backend.factories import ExpenseFactory, make_upload

    owner = UserFactory()
    expense = ExpenseFactory(created_by=owner)

    def _boom(**kwargs):
        raise IntegrityError("simulated audit failure inside the atomic block")

    monkeypatch.setattr(services, "write_audit", _boom)
    with pytest.raises(IntegrityError):
        services.attach_receipt(
            expense=expense, actor=owner, uploaded_file=make_upload(fmt="PNG")
        )
    # The DB row rolled back AND no orphan receipt row remains.
    assert ReceiptPhoto.all_objects.filter(expense=expense).count() == 0


# --------------------------------------------------------------------------- #
# CONFIG-INFRA-1 — auth endpoints are throttled (login scope = 10/min).
# --------------------------------------------------------------------------- #
def test_login_endpoint_is_throttled(api_client):
    # 10 attempts are allowed; the 11th is rate-limited (cache.clear() in conftest gives this
    # test a fresh budget). Bad credentials still consume a slot (the throttle precedes the view).
    statuses = []
    for _ in range(11):
        resp = api_client.post(
            "/api/auth/login/", {"email": "nobody@example.com", "password": "x"}, format="json"
        )
        statuses.append(resp.status_code)
    assert 429 in statuses, f"expected a 429 within 11 login attempts, got {statuses}"
