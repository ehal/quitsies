"""Receipt upload/serve API matrix — RCPT-01/02 + IDOR/auth/audit spec (RED until Waves 2-3).

End-to-end spec for the receipt feature, mirroring the Phase-3 settlement/expense precedent:

  * RCPT-01: a member attaches a receipt to their expense (201; row created; ``uploaded_by`` =
    request user; status active; ``file`` stored); 0..N receipts per expense.
  * RCPT-02: a member fetches the receipt via the AUTH-GATED ``/api/receipts/{id}/`` URL (200,
    correct bytes); the upload response exposes that endpoint URL, never a public media path.
  * IDOR (T-03-17/18 precedent): a non-member GET of another trip's receipt -> 404 (not 403/200);
    a member of T1 POSTing to T2's expense -> 404, nothing processed; unauthenticated -> 401.
  * mass-assignment: a POST forging ``uploaded_by`` / ``status`` is ignored (server-set).
  * AUDIT: upload writes an ``action="create"`` audit entry; detach = ``disable()`` (status
    disabled + a required reason) with an append-only audit entry; re-detach -> 409
    ALREADY_DISABLED; a blank reason -> 400 REASON_REQUIRED.

Written RED-first (per Nyquist): the upload/serve endpoints (Wave 3) + the ``attach_receipt`` /
``detach_receipt`` service (Wave 2) do not exist yet, so these FAIL/ERROR until those land. They
are the executable spec the Wave 2/3 plans turn green.

ALL assertions are UNMARKED (sqlite-fast) — correctness + security checks that MUST run on every
default ``pytest`` (CLAUDE.md rule). Storage is overridden to ``InMemoryStorage`` so uploads
never touch disk (callable-storage seam — 04-RESEARCH Pitfall 3).
"""

import datetime

import pytest
from apps.audit.models import AuditLogEntry
from apps.expenses.models import Expense, ReceiptPhoto
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from django.test import override_settings

from tests.backend.factories import UserFactory, make_upload

pytestmark = pytest.mark.django_db

# In-memory receipt storage so uploads never hit the filesystem (callable-storage seam, Pitfall 3).
_RECEIPTS_INMEMORY = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
    "receipts": {"BACKEND": "django.core.files.storage.InMemoryStorage"},
}


@pytest.fixture(autouse=True)
def _inmemory_receipt_storage():
    """Swap STORAGES['receipts'] to InMemoryStorage for every test in this module.

    Applied via an autouse fixture (not ``pytestmark``, which accepts only pytest marks) so the
    ``setting_changed`` signal resets Django's storages registry and the callable
    ``_receipt_storage()`` re-resolves to the in-memory backend (Pitfall 3).
    """
    with override_settings(STORAGES=_RECEIPTS_INMEMORY):
        yield


# --------------------------------------------------------------------------- #
# Helper — a trip owned by ``owner`` with one persisted expense (mirror test_expenses_idor.py).
# --------------------------------------------------------------------------- #
def _trip_with_expense(owner, name="Greek Island"):
    """Build a trip owned by ``owner`` with one valid persisted expense + participant."""
    trip = create_trip(name=name, created_by=owner)
    cat = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    expense = Expense.objects.create(
        trip=trip,
        category=cat,
        date=datetime.date.today(),
        total="30.00",
        overlay_snapshot=[],
        created_by=owner,
    )
    from apps.expenses.models import Participation, Payment

    Payment.objects.create(expense=expense, trip=trip, payer=a, amount="30.00")
    Participation.objects.create(expense=expense, trip=trip, person=a, ate=True, drank=False)
    return trip, cat, a, expense


def _upload_url(expense):
    return f"/api/expenses/{expense.id}/receipts/"


def _detail_url(receipt_id):
    return f"/api/receipts/{receipt_id}/"


def _upload(api_client, expense, **upload_kw):
    """POST a receipt upload (multipart) to ``expense`` and return the response."""
    return api_client.post(
        _upload_url(expense), {"file": make_upload(**upload_kw)}, format="multipart"
    )


# --------------------------------------------------------------------------- #
# RCPT-01 — a member attaches a receipt; 0..N per expense
# --------------------------------------------------------------------------- #
def test_member_uploads_receipt(api_client):
    """A member POSTs a receipt to their expense -> 201; the row is correct + the file is stored."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    resp = _upload(api_client, expense)
    assert resp.status_code == 201, resp.content

    receipt = ReceiptPhoto.objects.get(pk=resp.json()["id"])
    assert receipt.uploaded_by_id == owner.id  # server-set to the request user
    assert receipt.status == "active"
    assert receipt.expense_id == expense.id
    assert receipt.file  # a non-empty stored file


def test_multiple_receipts_per_expense(api_client):
    """Two uploads to the same expense -> two rows (proves 0..N, multi-page bills — RCPT-01)."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    assert _upload(api_client, expense, name="p1.png").status_code == 201
    assert _upload(api_client, expense, name="p2.png").status_code == 201
    assert expense.receipts.count() == 2


# --------------------------------------------------------------------------- #
# RCPT-02 — a member views the receipt via the auth-gated URL
# --------------------------------------------------------------------------- #
def test_member_views_receipt(api_client):
    """After upload, a member GETs /api/receipts/{id}/ -> 200; the body == the stored bytes."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    rid = _upload(api_client, expense).json()["id"]
    stored = ReceiptPhoto.objects.get(pk=rid).file.open("rb").read()

    resp = api_client.get(_detail_url(rid))
    assert resp.status_code == 200
    served = b"".join(resp.streaming_content) if resp.streaming else resp.content
    assert served == stored


def test_serializer_returns_authgated_url(api_client):
    """The upload 201 body's ``url`` is the auth-gated /api/receipts/{id}/, not a media path."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    body = _upload(api_client, expense).json()
    assert body["url"] == _detail_url(body["id"])
    assert "/media/" not in body["url"]


# --------------------------------------------------------------------------- #
# IDOR — non-member 404 on serve + foreign upload; unauthenticated 401
# --------------------------------------------------------------------------- #
def test_nonmember_404_on_receipt_detail(api_client):
    """A non-member GET of another trip's receipt -> 404 (existence never leaked — not 403/200)."""
    owner = UserFactory()
    outsider = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)
    rid = _upload(api_client, expense).json()["id"]

    api_client.force_authenticate(user=outsider)
    assert api_client.get(_detail_url(rid)).status_code == 404


def test_nonmember_404_on_foreign_upload(api_client):
    """A member of T1 POSTing to T2's expense receipts -> 404, nothing processed or persisted."""
    owner = UserFactory()
    outsider = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=outsider)

    resp = _upload(api_client, expense)
    assert resp.status_code == 404, resp.content
    assert ReceiptPhoto.objects.count() == 0


def test_unauthenticated_401(api_client):
    """An unauthenticated client -> 401 on BOTH the upload POST and the serve GET."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)
    rid = _upload(api_client, expense).json()["id"]

    api_client.force_authenticate(user=None)  # unauthenticate
    assert _upload(api_client, expense).status_code == 401
    assert api_client.get(_detail_url(rid)).status_code == 401


# --------------------------------------------------------------------------- #
# Mass-assignment — forged uploaded_by / status are ignored (server-set)
# --------------------------------------------------------------------------- #
def test_mass_assignment_ignored(api_client):
    """A POST forging ``uploaded_by``/``status`` is ignored — uploaded_by is the user, active."""
    owner = UserFactory()
    other = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        _upload_url(expense),
        {
            "file": make_upload(),
            "uploaded_by": other.id,  # forged server-set fields
            "status": "disabled",
        },
        format="multipart",
    )
    assert resp.status_code == 201, resp.content
    receipt = ReceiptPhoto.objects.get(pk=resp.json()["id"])
    assert receipt.uploaded_by_id == owner.id  # server-set, forge ignored
    assert receipt.status == "active"


# --------------------------------------------------------------------------- #
# AUDIT — detach soft-deletes + audits; re-detach 409; blank reason 400. Upload writes create audit.
# --------------------------------------------------------------------------- #
def test_detach_softdeletes_and_audits(api_client):
    """DELETE /api/receipts/{id}/ -> blank-reason 400; reason -> disabled + audit; re-detach 409."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)
    rid = _upload(api_client, expense).json()["id"]

    # A blank reason is rejected first (accountability) -> 400 REASON_REQUIRED, still active.
    blank = api_client.delete(_detail_url(rid), {"reason": "   "}, format="json")
    assert blank.status_code == 400, blank.content
    assert blank.json()["code"] == "REASON_REQUIRED"

    # Detach with a reason -> soft-deleted (status disabled) + an append-only disable audit entry.
    deleted = api_client.delete(_detail_url(rid), {"reason": "wrong page"}, format="json")
    assert deleted.status_code in (200, 204), deleted.content
    receipt = ReceiptPhoto.all_objects.get(pk=rid)
    assert receipt.status == "disabled"
    entry = AuditLogEntry.objects.get(
        target_type="expenses.receiptphoto", target_id=rid, action="disable"
    )
    assert entry.actor_id == owner.id
    assert entry.reason == "wrong page"

    # A re-detach of the already-disabled receipt is a 409 conflict, not a 404/204.
    again = api_client.delete(_detail_url(rid), {"reason": "again"}, format="json")
    assert again.status_code == 409
    assert again.json()["code"] == "ALREADY_DISABLED"


def test_upload_writes_create_audit(api_client):
    """After an upload, an ``action="create"`` audit entry exists for the receipt."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)
    rid = _upload(api_client, expense).json()["id"]

    entry = AuditLogEntry.objects.get(
        target_type="expenses.receiptphoto", target_id=rid, action="create"
    )
    assert entry.target_id == rid


# --------------------------------------------------------------------------- #
# WR-01 — DELETE/detach IDOR: a non-member DELETE is 404 (NOT 403, NOT 409), even on a
# DISABLED foreign receipt. The DELETE path resolves through ``all_objects`` (the unscoped base
# manager), so this is the riskiest branch — it mirrors test_expenses_idor.py's
# test_nonmember_404_on_disabled_foreign_expense_delete_and_restore.
# --------------------------------------------------------------------------- #
def test_nonmember_404_on_receipt_delete(api_client):
    """A non-member DELETE of another trip's (active) receipt -> 404 (not 403/409); row untouched.

    The only thing keeping a stranger from detaching another trip's receipt via the ``all_objects``
    DELETE branch is the ``expense__trip__memberships__user`` filter — this pins it.
    """
    owner = UserFactory()
    outsider = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)
    rid = _upload(api_client, expense).json()["id"]

    api_client.force_authenticate(user=outsider)
    resp = api_client.delete(_detail_url(rid), {"reason": "hijack"}, format="json")
    assert resp.status_code == 404  # existence never leaked — not 403, not a successful 204
    # Untouched: still active, never detached by the outsider.
    assert ReceiptPhoto.all_objects.get(pk=rid).status == "active"


def test_nonmember_404_on_disabled_foreign_receipt_delete(api_client):
    """An outsider DELETEing another trip's DISABLED receipt -> 404, NOT 409 (the all_objects trap).

    The DELETE branch uses ``all_objects`` so a re-detach returns the CC-71 409 to a MEMBER. A
    non-member must NEVER resolve the disabled foreign row — they get 404, never the 409 (which
    would leak the disabled receipt's existence to a stranger). Pins that the ``all_objects`` branch
    never widens cross-trip visibility for tombstoned rows (mirrors test_expenses_idor.py:114).
    """
    owner = UserFactory()
    outsider = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)
    rid = _upload(api_client, expense).json()["id"]

    # Owner detaches their own receipt (now a tombstoned row, resolvable only via all_objects).
    assert api_client.delete(
        _detail_url(rid), {"reason": "owner detaches"}, format="json"
    ).status_code in (200, 204)
    assert ReceiptPhoto.all_objects.get(pk=rid).status == "disabled"

    # The outsider probes DELETE of that DISABLED foreign receipt -> 404 (NOT 409).
    api_client.force_authenticate(user=outsider)
    resp = api_client.delete(_detail_url(rid), {"reason": "hijack"}, format="json")
    assert resp.status_code == 404
    # Still disabled — never re-flipped or re-audited by the outsider.
    assert ReceiptPhoto.all_objects.get(pk=rid).status == "disabled"
