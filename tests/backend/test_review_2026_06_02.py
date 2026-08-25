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
from django.core.files.storage import InMemoryStorage
from django.db import IntegrityError, connection
from django.test.utils import CaptureQueriesContext

from apps.audit.models import AuditLogEntry
from apps.audit.services import serialize_snapshot, write_audit
from apps.expenses.models import (
    Expense,
    Participation,
    Payment,
    ReceiptPhoto,
    Settlement,
)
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


def test_settlement_folds_at_face_value_frozen_against_overlay_change():
    """EXPENSES-SERVICES-1 (round-2 / CC-23): a settlement folds at FACE VALUE on the payer-node
    ids it names, and is NOT re-interpreted when settled_by is reconfigured later (frozen history).

    A round-1 defense added a LIVE-overlay resolve to the settlement fold; round-2 found it broke
    CC-23 (a later settled_by change silently moved a recorded transfer onto a different node). This
    pins the corrected behavior: the transfer stays keyed on the ids it was recorded with.
    """
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    a = Person.objects.create(trip=trip, display_name="A")  # payer node
    b = Person.objects.create(trip=trip, display_name="B")  # payer node
    c = Person.objects.create(trip=trip, display_name="C")  # payer node
    Settlement.objects.create(
        trip=trip, from_payer=a, to_payer=b, amount=Decimal("10.00"),
        date=datetime.date.today(), created_by=owner,
    )
    before = {row["payer"]: row["balance"] for row in compute_trip_balances(trip)["per_payer"]}
    assert before == {a.id: "10.00", b.id: "-10.00"}

    # Demote A to settle via C (A has no dependents, so this is allowed). The HISTORICAL settlement
    # must NOT be re-keyed onto C — it stays at face value on A (CC-23). A live-overlay fold would
    # move A's +10 onto C and invent a C node.
    a.settled_by = c
    a.save(update_fields=["settled_by"])
    after = {row["payer"]: row["balance"] for row in compute_trip_balances(trip)["per_payer"]}
    assert after == before  # unchanged — frozen at face value, not re-resolved through live config
    assert c.id not in after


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
def _count_storage_files(storage, path=""):
    """Recursively count files in a Storage (``upload_to="%Y/%m/"`` means they are two deep).

    The child path is joined with a SEPARATOR. The version this replaces concatenated
    ``f"{path}{d}/"``, which turns ("2026", "08") into "202608/" and raises on the second level —
    a bug that could only stay invisible because the storage it walked was always empty.
    """
    dirs, files = storage.listdir(path)
    total = len(files)
    for d in dirs:
        total += _count_storage_files(storage, f"{path}/{d}" if path else d)
    return total


@pytest.fixture
def receipt_storage(monkeypatch):
    """A fresh in-memory store bound to ``ReceiptPhoto.file`` — THE FIELD, not ``STORAGES``.

    This fixture replaces an ``@override_settings(STORAGES={... "receipts": InMemoryStorage ...})``
    that could never work, and the difference is the whole point of the two tests below.
    ``FileField.__init__`` calls the storage callable ONCE, while the class body executes at
    import, and keeps the returned instance for the life of the process; a setting swapped later
    in a test never reaches it. So the old test wrote its bytes through the REAL
    ``FileSystemStorage`` into ``backend/media/receipts`` while counting files in a substituted
    in-memory alias that nothing ever wrote to — both of its assertions read an empty store and
    held whether or not the orphan cleanup existed. Patching the field's ``storage`` attribute is
    the object the write actually goes through, which is what gives the count teeth (the same
    remedy tests/backend/test_receipts_api.py applies module-wide).
    """
    field = ReceiptPhoto._meta.get_field("file")
    storage = InMemoryStorage()
    monkeypatch.setattr(field, "storage", storage)
    return storage


def test_attach_receipt_stores_the_file_in_the_field_storage(receipt_storage):
    """The POSITIVE control for the test below: prove the counter sees a real write.

    Without this, a passing "no orphan is left behind" assertion is indistinguishable from
    counting a store nothing writes to — which is exactly how the previous version of that test
    stayed green for months while the bytes went to disk.
    """
    from apps.expenses import services
    from tests.backend.factories import ExpenseFactory, make_upload

    owner = UserFactory()
    expense = ExpenseFactory(created_by=owner)
    assert _count_storage_files(receipt_storage) == 0

    receipt = services.attach_receipt(
        expense=expense, actor=owner, uploaded_file=make_upload(fmt="PNG")
    )

    assert _count_storage_files(receipt_storage) == 1
    assert receipt_storage.exists(receipt.file.name)


def test_attach_receipt_cleans_orphan_on_failure(monkeypatch, receipt_storage):
    """EXPENSES-SERVICES-5 (round-3): on a failed write the orphan FILE is deleted, not just the
    DB row. The round-2 version asserted that against a storage the code never wrote to, so it
    passed with the cleanup removed just as it did with the cleanup present — it pinned nothing.
    Counting the FIELD's storage is what makes the assertion mean what it says."""
    from apps.expenses import services
    from tests.backend.factories import ExpenseFactory, make_upload

    owner = UserFactory()
    expense = ExpenseFactory(created_by=owner)
    assert _count_storage_files(receipt_storage) == 0  # clean slate

    def _boom(**kwargs):
        raise IntegrityError("simulated audit failure inside the atomic block")

    monkeypatch.setattr(services, "write_audit", _boom)
    with pytest.raises(IntegrityError):
        services.attach_receipt(
            expense=expense, actor=owner, uploaded_file=make_upload(fmt="PNG")
        )
    # The DB row rolled back AND the just-written orphan file was storage.delete-d (the ES-5 fix).
    assert ReceiptPhoto.all_objects.filter(expense=expense).count() == 0
    assert _count_storage_files(receipt_storage) == 0, "orphan receipt file was not cleaned up"


# --------------------------------------------------------------------------- #
# CONFIG-INFRA-1 — auth endpoints are throttled (login scope = 10/min).
# --------------------------------------------------------------------------- #
def _rate(scope: str) -> int:
    """The configured per-minute allowance for a throttle scope.

    Read rather than hardcoded: the login budget is a PRODUCT number (it has to fit a group behind
    one café NAT) and it has already moved once. A test that pins the number argues about the wrong
    thing and goes red on a deliberate change; what these tests are for is that the ROUTE is bound
    to the tight scope at all.
    """
    from django.conf import settings

    rate = settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"][scope]
    count, _, period = rate.partition("/")
    assert period == "min", f"{scope} is not a per-minute rate ({rate}); this helper assumes minutes"
    return int(count)


def test_login_endpoint_is_throttled(api_client):
    # The budget is allowed in full; one attempt past it is rate-limited (cache.clear() in conftest
    # gives this test a fresh budget). Bad credentials still consume a slot — the throttle runs
    # before the view.
    limit = _rate("login")
    statuses = []
    for _ in range(limit + 1):
        resp = api_client.post(
            "/api/auth/login/", {"email": "nobody@example.com", "password": "x"}, format="json"
        )
        statuses.append(resp.status_code)
    assert 429 in statuses, f"expected a 429 within {limit + 1} login attempts, got {statuses}"


def test_settlement_put_patch_is_405_not_500(api_client):
    """FRESH-BACKEND (round 2): a settlement has no edit path; PUT/PATCH must be a clean 405, not a
    500 (the un-overridden DRF update would run SettlementSerializer without context['trip'])."""
    owner = UserFactory()
    trip, _cat, p1, _dep, p2 = _couple_trip(owner)
    s = Settlement.objects.create(
        trip=trip, from_payer=p1, to_payer=p2, amount=Decimal("5.00"),
        date=datetime.date.today(), created_by=owner,
    )
    api_client.force_authenticate(user=owner)
    body = {"trip": trip.id, "from_payer": p1.id, "to_payer": p2.id, "amount": "6.00", "date": TODAY}
    assert api_client.put(f"/api/settlements/{s.id}/", body, format="json").status_code == 405
    assert api_client.patch(f"/api/settlements/{s.id}/", {"amount": "6.00"}, format="json").status_code == 405


def test_login_no_trailing_slash_is_also_throttled(api_client):
    """AUDIT-AUTH-THROTTLE-1: the NO-trailing-slash /api/auth/login must hit the tight `login`
    scope, not fall through to the looser dj-rest-auth library view. Otherwise a credential-stuffer
    drops one character and buys a bigger budget."""
    limit = _rate("login")
    # THE PRECONDITION THAT MAKES THE ASSERTION BELOW MEAN ANYTHING, and it is not hypothetical:
    # raising `login` to exactly the library rate left this test passing while proving nothing,
    # because at `limit + 1` attempts BOTH scopes 429. It is asserted rather than commented so the
    # next person to move the number is told, instead of quietly losing the guard.
    assert limit < _rate("dj_rest_auth"), (
        "the login scope must stay strictly tighter than dj_rest_auth's, or a fall-through to the "
        "library view is indistinguishable from the override working"
    )
    statuses = [
        api_client.post(
            "/api/auth/login", {"email": "nobody@example.com", "password": "x"}, format="json"
        ).status_code
        for _ in range(limit + 1)
    ]
    assert 429 in statuses, f"no-slash login must be throttled at the login scope, got {statuses}"


def test_throttled_auth_routes_resolve_both_slash_forms():
    """AUDIT-AUTH-THROTTLE-1: both slash and no-slash forms resolve to the Throttled* subclasses."""
    from django.urls import resolve

    from apps.accounts.views import (
        ThrottledLoginView,
        ThrottledRegisterView,
        ThrottledTokenRefreshView,
    )

    assert resolve("/api/auth/login").func.cls is ThrottledLoginView
    assert resolve("/api/auth/login/").func.cls is ThrottledLoginView
    assert resolve("/api/auth/registration").func.cls is ThrottledRegisterView
    assert resolve("/api/auth/token/refresh").func.cls is ThrottledTokenRefreshView


def test_receipt_upload_rate_is_a_deployment_knob_not_only_a_code_fallback():
    """Round-3 (finding 1). ``ReceiptUploadThrottle`` deliberately falls back to a hard-coded rate
    when the scope has no entry, so that deleting the setting cannot turn the limit OFF. That
    safety net was doing the ACTUAL work: ``DEFAULT_THROTTLE_RATES`` had no ``receipt`` key at all,
    so the only way to re-tune the receipt limit on a running box was to edit and redeploy code —
    while every neighbouring scope (login, register, avatar, ...) is settings-driven."""
    from rest_framework.settings import api_settings

    from apps.expenses.views import ReceiptUploadThrottle

    assert "receipt" in api_settings.DEFAULT_THROTTLE_RATES, (
        "the receipt scope must carry its rate in DEFAULT_THROTTLE_RATES, next to the others"
    )
    assert api_settings.DEFAULT_THROTTLE_RATES["receipt"] == "12/min"
    assert ReceiptUploadThrottle().get_rate() == "12/min"


def test_receipt_rate_can_be_retuned_from_settings_alone():
    """The point of the key above: a deployment turns the knob without touching code."""
    from django.test import override_settings
    from rest_framework.settings import api_settings

    from apps.expenses.views import ReceiptUploadThrottle

    tightened = dict(api_settings.DEFAULT_THROTTLE_RATES, receipt="3/min")
    with override_settings(REST_FRAMEWORK={"DEFAULT_THROTTLE_RATES": tightened}):
        assert ReceiptUploadThrottle().get_rate() == "3/min"
