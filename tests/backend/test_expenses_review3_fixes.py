"""Round-3 code-review fixes, backend/expenses zone — «кто это сделал» for money.

FOUR HOLES, ONE SENTENCE: the ledger records WHAT moved and WHOSE wallet it landed on, but not
WHO put the line there — and where it does record it (the audit log), no API serves it, so no
human ever sees it.

* finding 8 — ``Payment`` carried no actor at all. «Внести остаток» credits the payer the caller
  NAMES, which need not be the caller: Женя can book €190 onto Толя's wallet and nothing on any
  surface says Женя did it. The audit row (``_audit_booking_edit``) does carry the actor, so the
  tamper-evidence principle held — but the audit log has no read endpoint, so the fact was
  unreachable by the group it exists for.
* finding 16 — ``Booking.deposit_returned_by`` was already a column and already written; it just
  never reached the wire, so «Залог вернули» named no one. €200 is the one money fact in the whole
  app nobody watched happen, and anyone can assert it.
* finding 10 — ``restore_settlement`` revives a transfer that may name a person pruned while it was
  a tombstone. ``restore_expense`` closed exactly this hole (``_revive_named_persons``, f809680);
  the settlement half was never done, so the restored row printed a bare id in the balances and
  could not be edited, paid or removed.
* findings 17/25 — the detail comment claimed «v1 attaches at most one active receipt» while
  nothing enforced it and ``test_multiple_receipts_per_expense`` proves the opposite by design
  (RCPT-01 is 0..N — multi-page bills). Two active receipts meant one visible and one invisible
  twin, and «Открепить» surfaced the twin instead of removing the receipt.

Every assertion is UNMARKED (sqlite-fast): these are correctness checks, which CLAUDE.md forbids
gating behind the postgres marker.
"""

import datetime
import io

import pytest
from django.core.files.storage import InMemoryStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image

from apps.audit.models import AuditLogEntry
from apps.expenses.models import Booking, Payment, ReceiptPhoto
from apps.trips.models import Category, Person

from tests.backend.factories import (
    CategoryFactory,
    MembershipFactory,
    PersonFactory,
    TripFactory,
    UserFactory,
)

pytestmark = pytest.mark.django_db

TODAY = datetime.date(2026, 8, 21)
DUE = datetime.date(2026, 8, 25)


# --------------------------------------------------------------------------- #
# Fixtures — the fixture six, plus a SECOND logged-in member, which is the whole
# point: every scenario below is «кто-то другой записал», not «я записал».
# --------------------------------------------------------------------------- #
@pytest.fixture
def trip(user):
    t = TripFactory(created_by=user)
    MembershipFactory(user=user, trip=t)
    return t


@pytest.fixture
def cast(trip):
    zhenya = PersonFactory(trip=trip, display_name="Женя")
    galya = PersonFactory(trip=trip, display_name="Галя", settled_by=zhenya)
    tolya = PersonFactory(trip=trip, display_name="Толя")
    return {"zhenya": zhenya, "galya": galya, "tolya": tolya}


@pytest.fixture
def other_member(trip, cast):
    """A second member of the same trip, LINKED to Толя's roster row.

    Linked on purpose: the card names people by their roster ``display_name``, so an actor the
    roster knows must surface as «Толя» and not as a user id nobody can read.
    """
    u = UserFactory()
    MembershipFactory(user=u, trip=trip)
    cast["tolya"].user = u
    cast["tolya"].save(update_fields=["user"])
    return u


@pytest.fixture
def excursion(trip):
    return CategoryFactory(trip=trip, name="Экскурсия", kind=Category.KIND_BOOKING)


@pytest.fixture
def housing(trip):
    return CategoryFactory(trip=trip, name="Жильё", kind=Category.KIND_STAY)


def all_three(cast):
    return [{"person": p.id, "ate": True, "drank": False} for p in cast.values()]


def book_catamaran(client, trip, cast, category):
    """€240 catamaran held with a €50 deposit fronted by Женя."""
    return client.post(
        "/api/expenses/",
        {
            "trip": trip.id,
            "category": category.id,
            "title": "Катамаран",
            "date": str(TODAY),
            "total": "50.00",
            "participations": all_three(cast),
            "alcohol": [],
            "payments": [{"payer": cast["zhenya"].id, "amount": "50.00", "paid_on": str(TODAY)}],
            "booking": {"full_price": "240.00", "due_date": str(DUE)},
        },
        format="json",
    )


# =========================================================================== #
# Finding 8 — the payment row names the person who RECORDED it, and says so.
# =========================================================================== #
class TestPaymentCarriesItsActor:
    def test_settling_the_remainder_records_who_did_it_not_only_who_is_credited(
        self, authenticated_client, api_client, trip, cast, excursion, other_member, user
    ):
        """Толя's wallet is credited €190; the row must also say Толя's ACCOUNT filed it.

        Before this fix the two facts were indistinguishable on every surface: a ``Payment`` had
        ``payer`` and nothing else, so «Женя записал €190 на кошелёк Толи» and «Толя записал €190
        на свой кошелёк» produced byte-identical ledgers.
        """
        created = book_catamaran(authenticated_client, trip, cast, excursion).json()
        expense_id = created["expense"]["id"]

        api_client.force_authenticate(user=other_member)
        resp = api_client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": "190.00", "payer": cast["tolya"].id, "paid_on": "2026-08-25"},
            format="json",
        )
        assert resp.status_code == 200, resp.content

        remainder = Payment.objects.get(expense_id=expense_id, amount="190.00")
        assert remainder.recorded_by_id == other_member.id
        # The deposit row still belongs to whoever filed the CREATE — not to the settler.
        deposit = Payment.objects.get(expense_id=expense_id, amount="50.00")
        assert deposit.recorded_by_id == user.id

        # ...and the fact reaches the wire, named, so a card can print «внёс Толя».
        rows = {row["amount"]: row for row in resp.json()["payments"]}
        assert rows["190.00"]["recorded_by"] == {"user": other_member.id, "name": "Толя"}
        assert rows["50.00"]["recorded_by"]["user"] == user.id

    def test_an_actor_the_roster_does_not_name_still_travels_as_an_id(
        self, authenticated_client, trip, cast, excursion, user
    ):
        """A member with no roster row is not nameless — the fact must not vanish for lack of a name."""
        created = book_catamaran(authenticated_client, trip, cast, excursion).json()
        row = created["payments"][0]
        assert row["recorded_by"]["user"] == user.id
        # No Person links to this account, and the account set no display name -> None, never a
        # crash and never a leaked e-mail address.
        assert row["recorded_by"]["name"] is None


# =========================================================================== #
# Finding 16 — «Вернули залог» names the person who claimed it.
# =========================================================================== #
class TestReturnedDepositNamesItsClaimant:
    def test_the_card_says_who_marked_the_deposit_returned(
        self, authenticated_client, api_client, trip, cast, housing, other_member
    ):
        created = authenticated_client.post(
            "/api/expenses/",
            {
                "trip": trip.id,
                "category": housing.id,
                "title": "Вилла",
                "date": str(TODAY),
                "total": "600.00",
                "participations": all_three(cast),
                "alcohol": [],
                "payments": [{"payer": cast["zhenya"].id, "amount": "600.00"}],
                "booking": {
                    "full_price": "600.00",
                    "check_in": str(TODAY),
                    "check_out": "2026-08-27",
                    "deposit_amount": "200.00",
                    "deposit_holder": cast["zhenya"].id,
                },
            },
            format="json",
        )
        assert created.status_code == 201, created.content
        expense_id = created.json()["expense"]["id"]
        # Nobody has claimed it yet.
        assert created.json()["booking"]["deposit"]["returned_by"] is None

        api_client.force_authenticate(user=other_member)
        resp = api_client.post(f"/api/expenses/{expense_id}/booking/deposit-return/")
        assert resp.status_code == 200, resp.content

        deposit = resp.json()["booking"]["deposit"]
        assert deposit["returned_at"] is not None
        assert deposit["returned_by"] == {"user": other_member.id, "name": "Толя"}
        # The column was always written; this pins that it is also what the wire says.
        assert Booking.objects.get(expense_id=expense_id).deposit_returned_by_id == other_member.id


# =========================================================================== #
# Finding 10 — restoring a transfer brings back the names it pays.
# =========================================================================== #
class TestRestoredSettlementRevivesItsNames:
    def test_restore_brings_back_a_payer_pruned_while_the_transfer_was_a_tombstone(
        self, authenticated_client, trip, cast
    ):
        """The exact hole ``_revive_named_persons`` closed for expenses, left open for transfers.

        ``assert_person_not_in_ledger`` counts ACTIVE settlements only (the default manager), so a
        soft-deleted transfer does not hold its people — deliberately, so a mistaken entry can be
        corrected. Restoring it must therefore bring the names back, or the ledger holds an ACTIVE
        row naming a person the roster does not have.
        """
        zhenya, tolya = cast["zhenya"], cast["tolya"]
        created = authenticated_client.post(
            "/api/settlements/",
            {
                "trip": trip.id,
                "from_payer": tolya.id,
                "to_payer": zhenya.id,
                "amount": "30.00",
                "date": str(TODAY),
            },
            format="json",
        )
        assert created.status_code == 201, created.content
        sid = created.json()["id"]

        assert authenticated_client.delete(
            f"/api/settlements/{sid}/", {"reason": "ошиблись"}, format="json"
        ).status_code == 204
        # Now the roster lets Толя go — only a tombstone names him.
        assert authenticated_client.delete(
            f"/api/persons/{tolya.id}/", {"reason": "уехал раньше"}, format="json"
        ).status_code == 204
        tolya.refresh_from_db()
        assert tolya.status == Person.Status.DISABLED

        restored = authenticated_client.post(
            f"/api/settlements/{sid}/restore/", {"reason": "всё-таки был"}, format="json"
        )
        assert restored.status_code == 200, restored.content

        tolya.refresh_from_db()
        assert tolya.status == Person.Status.ACTIVE, (
            "an ACTIVE transfer must never name a person the roster does not have"
        )
        # ...and the revival is accountable, exactly like the expense half.
        assert AuditLogEntry.objects.filter(
            action="enable", target_type="trips.person", target_id=tolya.id
        ).exists()

    def test_a_person_the_transfer_never_named_stays_pruned(
        self, authenticated_client, trip, cast
    ):
        """Revival is scoped to the row's own names — a restore is not a roster amnesty."""
        zhenya, tolya = cast["zhenya"], cast["tolya"]
        spare = PersonFactory(trip=trip, display_name="Запасной")
        created = authenticated_client.post(
            "/api/settlements/",
            {
                "trip": trip.id,
                "from_payer": tolya.id,
                "to_payer": zhenya.id,
                "amount": "30.00",
                "date": str(TODAY),
            },
            format="json",
        )
        sid = created.json()["id"]
        authenticated_client.delete(
            f"/api/settlements/{sid}/", {"reason": "ошиблись"}, format="json"
        )
        authenticated_client.delete(
            f"/api/persons/{spare.id}/", {"reason": "не поехал"}, format="json"
        )

        authenticated_client.post(
            f"/api/settlements/{sid}/restore/", {"reason": "всё-таки был"}, format="json"
        )
        spare.refresh_from_db()
        assert spare.status == Person.Status.DISABLED


# =========================================================================== #
# Findings 17/25 — every active receipt is visible, so «Открепить» removes one
# rather than revealing the next.
# =========================================================================== #
@pytest.fixture(autouse=True)
def _isolated_receipt_storage(monkeypatch):
    """Swap the FIELD's storage (never ``@override_settings(STORAGES=...)`` — see the model)."""
    field = ReceiptPhoto._meta.get_field("file")
    monkeypatch.setattr(field, "storage", InMemoryStorage())


def _png_bytes():
    buf = io.BytesIO()
    Image.new("RGB", (12, 12), "white").save(buf, format="PNG")
    return buf.getvalue()


def _upload(client, expense_id, name):
    return client.post(
        f"/api/expenses/{expense_id}/receipts/",
        {"file": SimpleUploadedFile(name, _png_bytes(), content_type="image/png")},
        format="multipart",
    )


class TestEveryActiveReceiptIsVisible:
    def test_a_second_upload_is_not_an_invisible_twin(
        self, authenticated_client, trip, cast, excursion
    ):
        """A retried upload used to leave a receipt no surface mentioned — and «Открепить» then
        put it on the card instead of clearing it."""
        created = book_catamaran(authenticated_client, trip, cast, excursion).json()
        expense_id = created["expense"]["id"]
        assert created["receipts"] == []

        first = _upload(authenticated_client, expense_id, "p1.png")
        assert first.status_code == 201, first.content
        second = _upload(authenticated_client, expense_id, "p2.png")
        assert second.status_code == 201, second.content

        detail = authenticated_client.get(f"/api/expenses/{expense_id}/").json()
        ids = [r["id"] for r in detail["receipts"]]
        assert ids == [second.json()["id"], first.json()["id"]], (
            "both active receipts must be listed, newest first"
        )
        # ``receipt`` stays the head of that list — one rule, not a second pick.
        assert detail["receipt"]["id"] == ids[0]

        # Detaching the visible one leaves the OTHER one visible — which is the whole bug — but
        # the card was already showing it, so nothing appears out of nowhere.
        assert authenticated_client.delete(
            f"/api/receipts/{ids[0]}/", {"reason": "дубль"}, format="json"
        ).status_code == 204
        after = authenticated_client.get(f"/api/expenses/{expense_id}/").json()
        assert [r["id"] for r in after["receipts"]] == [ids[1]]
        assert after["receipt"]["id"] == ids[1]
