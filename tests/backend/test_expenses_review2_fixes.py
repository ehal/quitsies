"""Round-2 code-review fixes, backend/expenses zone — findings 1, 2, 3 and 4 of the second pass.

Round 1 fixed three defects that turned out to have opened three more, and every one of them is
the same sentence said twice: MONEY IS BOUND TO A SNAPSHOT THAT STOPPED BEING A SNAPSHOT.

* finding 1 — ``edit_expense`` re-captured ``overlay_snapshot``, so a title fix re-resolved a
  months-old bill through TODAY's «кто за кого платит» graph and moved real money;
* finding 2 — round 1 narrowed ``assert_person_not_in_ledger`` to ACTIVE expenses (so the roster
  stayed prunable after a correction), and ``restore_expense`` then brought a tombstoned expense
  back to life still naming a person the roster no longer had;
* finding 3 — round 1 released the holder of a RETURNED deposit from the same guard, while the
  deposit itself stayed frozen and unremovable — an expense that permanently names a person the
  roster no longer has, and therefore an expense no edit can ever save again;
* finding 4 — the returned-deposit freeze sat BELOW the "the payload dropped the booking" branch,
  so resizing €200 was a 409 and erasing the whole fact was a 200.

Every assertion is UNMARKED (sqlite-fast): these are correctness checks, which CLAUDE.md forbids
gating behind the postgres marker. Numbers are asserted, never just "it sums to zero" — both the
right and the wrong ledger sum to zero.
"""

import datetime
from decimal import Decimal

import pytest
from apps.expenses.models import Booking, Expense
from apps.trips.models import Category, Person

from tests.backend.factories import (
    CategoryFactory,
    MembershipFactory,
    PersonFactory,
    TripFactory,
)

pytestmark = pytest.mark.django_db

TODAY = datetime.date(2026, 8, 21)


# --------------------------------------------------------------------------- #
# Fixtures — the finding's own cast: Женя (wallet), Галя (via Женя), Толя (wallet).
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
def plain(trip):
    return CategoryFactory(trip=trip, name="Магазин", kind=Category.KIND_PLAIN)


@pytest.fixture
def housing(trip):
    return CategoryFactory(trip=trip, name="Жильё", kind=Category.KIND_STAY)


def balances(client, trip):
    resp = client.get(f"/api/trips/{trip.id}/balances/")
    assert resp.status_code == 200, resp.content
    body = resp.json()
    return (
        {row["payer"]: row["balance"] for row in body["per_payer"]},
        [(e["debtor"], e["creditor"], e["amount"]) for e in body["edges"]],
    )


def dinner_payload(trip, plain, participants, payer, total="90.00"):
    return {
        "trip": trip.id,
        "category": plain.id,
        "title": "Ужин",
        "date": str(TODAY),
        "total": total,
        "participations": [
            {"person": p.id, "ate": True, "drank": False} for p in participants
        ],
        "alcohol": [],
        "payments": [{"payer": payer.id, "amount": total}],
    }


# =========================================================================== #
# Finding 1 — the frozen overlay snapshot was re-frozen by every edit.
# =========================================================================== #
class TestTheOverlaySnapshotSurvivesAnEdit:
    """CC-23 promises the overlay is frozen AT WRITE TIME. ``edit_expense`` re-captured it, so
    «поправил опечатку в названии» re-resolved the bill through today's graph — €30 moved from
    one wallet to another, with «typo» as the audited reason and nothing on screen to say so.

    ``assert_person_may_stop_being_a_payer_node`` (round 1) leans on exactly that promise in its
    own docstring while guarding only the NULL -> payer direction; moving a DEPENDENT from one
    payer to another is unguarded, and it was the door the money went through."""

    def _dinner(self, client, trip, cast, plain):
        created = client.post(
            "/api/expenses/",
            dinner_payload(trip, plain, list(cast.values()), cast["tolya"]),
            format="json",
        )
        assert created.status_code == 201, created.content
        return created.json()["expense"]["id"]

    def test_a_title_fix_after_a_repointed_dependent_moves_no_money(
        self, authenticated_client, trip, cast, plain
    ):
        expense_id = self._dinner(authenticated_client, trip, cast, plain)
        zhenya, galya, tolya = cast["zhenya"], cast["galya"], cast["tolya"]

        # €90 for three: 30 each, Галя's 30 rolls onto Женя, Толя fronted the lot.
        per_payer, edges = balances(authenticated_client, trip)
        assert per_payer == {zhenya.id: "-60.00", tolya.id: "60.00"}
        assert edges == [(zhenya.id, tolya.id, "60.00")]

        # Галя is moved off Женя's wallet onto Толя's — live config, allowed.
        repoint = authenticated_client.patch(
            f"/api/persons/{galya.id}/", {"settled_by": tolya.id}, format="json"
        )
        assert repoint.status_code == 200, repoint.content
        # The frozen snapshot holds: recorded money does not move with the graph.
        assert balances(authenticated_client, trip)[0] == {
            zhenya.id: "-60.00",
            tolya.id: "60.00",
        }

        frozen_before = Expense.objects.get(pk=expense_id).overlay_snapshot

        payload = dinner_payload(trip, plain, list(cast.values()), tolya)
        payload["title"] = "Ужин в таверне"
        payload["reason"] = "поправил опечатку"
        edited = authenticated_client.put(
            f"/api/expenses/{expense_id}/", payload, format="json"
        )
        assert edited.status_code == 200, edited.content

        # THE FINDING: this used to answer -30.00 / 30.00.
        per_payer, edges = balances(authenticated_client, trip)
        assert per_payer == {zhenya.id: "-60.00", tolya.id: "60.00"}
        assert edges == [(zhenya.id, tolya.id, "60.00")]
        assert Expense.objects.get(pk=expense_id).overlay_snapshot == frozen_before
        # ...and the response the phone renders says the same thing.
        assert {
            row["payer"]: row["balance"] for row in edited.json()["balances"]["per_payer"]
        } == {zhenya.id: "-60.00", tolya.id: "60.00"}

    def test_a_participant_the_snapshot_never_knew_still_rolls_up(
        self, authenticated_client, trip, cast, plain
    ):
        """The one legitimate extension: a person who did not exist when the bill was written.

        Freezing the snapshot outright would charge them their own wallet — a dependent silently
        promoted to a payer node by nothing but the order of events."""
        zhenya, tolya = cast["zhenya"], cast["tolya"]
        created = authenticated_client.post(
            "/api/expenses/",
            dinner_payload(trip, plain, [zhenya, tolya], tolya, total="60.00"),
            format="json",
        )
        expense_id = created.json()["expense"]["id"]

        # Оля joins the trip AFTER the bill, on Женя's wallet, and is added to it by an edit.
        olya = PersonFactory(trip=trip, display_name="Оля", settled_by=zhenya)
        payload = dinner_payload(trip, plain, [zhenya, tolya, olya], tolya, total="90.00")
        payload["reason"] = "Оля тоже ужинала"
        edited = authenticated_client.put(
            f"/api/expenses/{expense_id}/", payload, format="json"
        )
        assert edited.status_code == 200, edited.content

        per_payer, edges = balances(authenticated_client, trip)
        assert per_payer == {zhenya.id: "-60.00", tolya.id: "60.00"}
        assert edges == [(zhenya.id, tolya.id, "60.00")]
        assert olya.id not in per_payer, "a dependent must never become a payer node"


# =========================================================================== #
# Findings 2 + 3 — one rule: no LIVE row may name a person the roster does not have.
# =========================================================================== #
class TestRestoreBringsBackTheNamesItNeeds:
    """Round 1 made the roster prunable after a correction (the guard counts ACTIVE expenses
    only). ``restore_expense`` then re-activated an expense that still charged a pruned person:
    the balances screen printed «#2 должен Жене €15.00», ``POST /api/settlements/`` answered
    400 «Invalid pk "2"», and the only way out was an edit that silently dropped the share.

    The restore is the moment that reference comes back to life, so the restore is where the
    name comes back — the same reasoning that already makes a restore un-hide a feed-hidden row.
    """

    def _shop_and_delete(self, client, trip, plain, participants, payer):
        created = client.post(
            "/api/expenses/",
            dinner_payload(trip, plain, participants, payer, total="30.00"),
            format="json",
        )
        assert created.status_code == 201, created.content
        expense_id = created.json()["expense"]["id"]
        gone = client.delete(
            f"/api/expenses/{expense_id}/", {"reason": "внесли по ошибке"}, format="json"
        )
        assert gone.status_code == 204, gone.content
        return expense_id

    def test_restoring_an_expense_brings_its_pruned_participant_back(
        self, authenticated_client, trip, cast, plain
    ):
        zhenya = cast["zhenya"]
        olya = PersonFactory(trip=trip, display_name="Оля")
        expense_id = self._shop_and_delete(
            authenticated_client, trip, plain, [zhenya, olya], zhenya
        )

        pruned = authenticated_client.delete(
            f"/api/persons/{olya.id}/", {"reason": "добавили по ошибке"}, format="json"
        )
        assert pruned.status_code == 204, pruned.content

        restored = authenticated_client.post(
            f"/api/expenses/{expense_id}/restore/", {"reason": "всё-таки был"}, format="json"
        )
        assert restored.status_code == 200, restored.content

        # THE FINDING: the ledger charges Оля €15, so Оля must be in the roster to be paid back.
        assert Person.objects.filter(pk=olya.id).exists(), (
            "a restored expense may not charge a name the roster no longer has"
        )
        assert Person.objects.get(pk=olya.id).status == Person.Status.ACTIVE
        listed = authenticated_client.get(f"/api/persons/?trip={trip.id}").json()
        roster = {p["id"] for p in listed.get("results", listed)}
        per_payer, edges = balances(authenticated_client, trip)
        assert per_payer == {zhenya.id: "15.00", olya.id: "-15.00"}
        assert edges == [(olya.id, zhenya.id, "15.00")]
        assert set(per_payer) <= roster, "every balance row must resolve to a roster name"

    def test_the_pruned_payer_of_a_restored_expense_comes_back_too(
        self, authenticated_client, trip, cast, plain
    ):
        """The payer is the other half of the same reference — and the one owed the money."""
        zhenya = cast["zhenya"]
        olya = PersonFactory(trip=trip, display_name="Оля")
        expense_id = self._shop_and_delete(
            authenticated_client, trip, plain, [zhenya, olya], olya
        )
        authenticated_client.delete(
            f"/api/persons/{olya.id}/", {"reason": "добавили по ошибке"}, format="json"
        )

        restored = authenticated_client.post(
            f"/api/expenses/{expense_id}/restore/", {"reason": "всё-таки был"}, format="json"
        )
        assert restored.status_code == 200, restored.content
        assert Person.objects.get(pk=olya.id).status == Person.Status.ACTIVE

    def test_a_restore_that_needs_nobody_back_leaves_the_roster_alone(
        self, authenticated_client, trip, cast, plain
    ):
        """The revival is narrow: only names the restored expense actually carries."""
        zhenya, tolya = cast["zhenya"], cast["tolya"]
        olya = PersonFactory(trip=trip, display_name="Оля")
        expense_id = self._shop_and_delete(
            authenticated_client, trip, plain, [zhenya, tolya], zhenya
        )
        authenticated_client.delete(
            f"/api/persons/{olya.id}/", {"reason": "добавили по ошибке"}, format="json"
        )

        restored = authenticated_client.post(
            f"/api/expenses/{expense_id}/restore/", {"reason": "всё-таки был"}, format="json"
        )
        assert restored.status_code == 200, restored.content
        assert Person.all_objects.get(pk=olya.id).status == Person.Status.DISABLED


class TestAReturnedDepositStillHoldsItsHolder:
    """Round 1 released the holder of a RETURNED deposit («the ledger is done with the name»).
    It is not: the booking row keeps naming them forever, and BOTH doors out are shut —
    ``ExpenseWriteSerializer`` rejects an edit that carries a holder outside the ACTIVE roster
    (400), and the freeze rejects an edit that drops the deposit (409). The villa — the biggest
    expense of the trip — became permanently unsavable.

    So an ACTIVE booking holds its holder however the deposit ended. The escape hatch is the one
    the sibling guard already uses: delete the expense, prune, and a restore brings the name back.
    """

    def _villa(self, client, trip, cast, housing, holder):
        return {
            "trip": trip.id,
            "category": housing.id,
            "title": "Вилла в Ханье",
            "date": str(TODAY),
            "total": "216.00",
            "participations": [
                {"person": p.id, "ate": True, "drank": False} for p in cast.values()
            ],
            "alcohol": [],
            "payments": [{"payer": cast["tolya"].id, "amount": "216.00"}],
            "booking": {
                "full_price": "720.00",
                "due_date": "2026-08-20",
                "deposit_amount": "200.00",
                "deposit_holder": holder.id,
            },
        }

    def _create_and_return(self, client, trip, cast, housing, holder):
        created = client.post(
            "/api/expenses/", self._villa(client, trip, cast, housing, holder), format="json"
        )
        assert created.status_code == 201, created.content
        expense_id = created.json()["expense"]["id"]
        returned = client.post(
            f"/api/expenses/{expense_id}/booking/deposit-return/", {}, format="json"
        )
        assert returned.status_code == 200, returned.content
        return expense_id

    def test_a_returned_deposit_still_holds_its_holder_in_the_roster(
        self, authenticated_client, trip, cast, housing
    ):
        holder = PersonFactory(trip=trip, display_name="Толя-казначей")
        self._create_and_return(authenticated_client, trip, cast, housing, holder)

        resp = authenticated_client.delete(
            f"/api/persons/{holder.id}/", {"reason": "уехал раньше"}, format="json"
        )
        assert resp.status_code == 400, resp.content
        assert resp.json()["code"] == "PERSON_IN_LEDGER"

    def test_and_so_the_villa_stays_editable(
        self, authenticated_client, trip, cast, housing
    ):
        """The property the guard exists for — the failure round 2 actually found."""
        holder = PersonFactory(trip=trip, display_name="Толя-казначей")
        expense_id = self._create_and_return(authenticated_client, trip, cast, housing, holder)
        authenticated_client.delete(
            f"/api/persons/{holder.id}/", {"reason": "уехал раньше"}, format="json"
        )

        payload = self._villa(authenticated_client, trip, cast, housing, holder)
        payload["title"] = "Вилла в Ханье (исправлено)"
        payload["reason"] = "поправил название"
        resp = authenticated_client.put(
            f"/api/expenses/{expense_id}/", payload, format="json"
        )
        assert resp.status_code == 200, resp.content
        assert resp.json()["booking"]["deposit"]["returned_at"] is not None

    def test_deleting_the_expense_is_still_the_way_to_prune_the_holder(
        self, authenticated_client, trip, cast, housing
    ):
        """The roster stays fixable, and the restore brings the name back with the money."""
        holder = PersonFactory(trip=trip, display_name="Толя-казначей")
        expense_id = self._create_and_return(authenticated_client, trip, cast, housing, holder)
        authenticated_client.delete(
            f"/api/expenses/{expense_id}/", {"reason": "внесли по ошибке"}, format="json"
        )

        pruned = authenticated_client.delete(
            f"/api/persons/{holder.id}/", {"reason": "уехал раньше"}, format="json"
        )
        assert pruned.status_code == 204, pruned.content

        restored = authenticated_client.post(
            f"/api/expenses/{expense_id}/restore/", {"reason": "вилла была"}, format="json"
        )
        assert restored.status_code == 200, restored.content
        assert Person.objects.get(pk=holder.id).status == Person.Status.ACTIVE


# =========================================================================== #
# Finding 4 — the freeze was below the branch that erases the whole booking.
# =========================================================================== #
class TestARefundedDepositCannotBeErasedByDroppingTheBooking:
    """Resizing €200 -> €150 on a returned deposit was a 409; erasing the fact entirely was a
    200. And the erasing path is the one the form actually builds: tapping a category that does
    not carry a booking drops the ``booking`` key from the PUT body altogether."""

    def _villa_payload(self, trip, cast, housing, holder, with_booking=True):
        payload = {
            "trip": trip.id,
            "category": housing.id,
            "title": "Вилла в Ханье",
            "date": str(TODAY),
            "total": "300.00",
            "participations": [
                {"person": p.id, "ate": True, "drank": False} for p in cast.values()
            ],
            "alcohol": [],
            "payments": [{"payer": cast["tolya"].id, "amount": "300.00"}],
        }
        if with_booking:
            payload["booking"] = {
                "full_price": "900.00",
                "due_date": "2026-08-20",
                "deposit_amount": "200.00",
                "deposit_holder": holder.id,
            }
        return payload

    def test_switching_the_category_cannot_erase_a_returned_deposit(
        self, authenticated_client, trip, cast, housing, plain
    ):
        holder = cast["tolya"]
        created = authenticated_client.post(
            "/api/expenses/", self._villa_payload(trip, cast, housing, holder), format="json"
        )
        assert created.status_code == 201, created.content
        expense_id = created.json()["expense"]["id"]
        authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/deposit-return/", {}, format="json"
        )

        # Exactly the body ``toPayload`` builds after the category chip is tapped: no booking key.
        payload = self._villa_payload(trip, cast, housing, holder, with_booking=False)
        payload["category"] = plain.id
        payload["reason"] = "не та категория"
        resp = authenticated_client.put(
            f"/api/expenses/{expense_id}/", payload, format="json"
        )

        assert resp.status_code == 409, resp.content
        assert resp.json()["code"] == "DEPOSIT_ALREADY_RETURNED"
        booking = Booking.objects.get(expense_id=expense_id)
        assert booking.deposit_amount == Decimal("200.00")
        assert booking.deposit_holder_id == holder.id
        assert booking.deposit_returned_at is not None
        assert Expense.objects.get(pk=expense_id).category_id == housing.id

    def test_dropping_a_booking_whose_deposit_was_never_returned_still_works(
        self, authenticated_client, trip, cast, housing, plain
    ):
        """The documented correction path — «пользователь свернул Предоплату» — stays open."""
        holder = cast["tolya"]
        created = authenticated_client.post(
            "/api/expenses/", self._villa_payload(trip, cast, housing, holder), format="json"
        )
        expense_id = created.json()["expense"]["id"]

        payload = self._villa_payload(trip, cast, housing, holder, with_booking=False)
        payload["category"] = plain.id
        payload["reason"] = "не та категория"
        resp = authenticated_client.put(
            f"/api/expenses/{expense_id}/", payload, format="json"
        )

        assert resp.status_code == 200, resp.content
        assert not Booking.objects.filter(expense_id=expense_id).exists()

    def test_dropping_a_booking_with_no_deposit_at_all_still_works(
        self, authenticated_client, trip, cast, housing, plain
    ):
        created = authenticated_client.post(
            "/api/expenses/",
            {
                **self._villa_payload(trip, cast, housing, cast["tolya"], with_booking=False),
                "booking": {"full_price": "900.00", "due_date": "2026-08-20"},
            },
            format="json",
        )
        expense_id = created.json()["expense"]["id"]

        payload = self._villa_payload(trip, cast, housing, cast["tolya"], with_booking=False)
        payload["category"] = plain.id
        payload["reason"] = "не та категория"
        resp = authenticated_client.put(
            f"/api/expenses/{expense_id}/", payload, format="json"
        )

        assert resp.status_code == 200, resp.content
        assert not Booking.objects.filter(expense_id=expense_id).exists()


class TestTheOverlayPayerIsAlsoANameTheLedgerUses:
    """The third door into finding 2's disease, found while closing the first two.

    ``assert_person_not_in_ledger`` counted participations, payments, settlements and deposits —
    every place a person appears EXCEPT the one the balances are actually keyed by. A payer node
    can carry a bill without eating it or paying for it: the frozen overlay rolls a dependent's
    share onto them. ``PAYER_HAS_DEPENDENTS`` (trips/views.py) covers only the LIVE graph, so
    re-pointing the dependent elsewhere leaves the wallet named by nothing but the snapshot — and
    a snapshot is permanent now, which is exactly why this had to be closed with it."""

    def test_a_wallet_named_only_by_the_frozen_overlay_cannot_be_pruned(
        self, authenticated_client, trip, cast, plain
    ):
        zhenya, galya, tolya = cast["zhenya"], cast["galya"], cast["tolya"]
        # Женя neither ate nor paid — he only carries Галя's share.
        created = authenticated_client.post(
            "/api/expenses/",
            dinner_payload(trip, plain, [galya, tolya], tolya, total="60.00"),
            format="json",
        )
        assert created.status_code == 201, created.content
        per_payer, _edges = balances(authenticated_client, trip)
        assert per_payer == {zhenya.id: "-30.00", tolya.id: "30.00"}

        # Галя moves onto Толя's wallet: Женя now has no dependents, no shares, no payments.
        repoint = authenticated_client.patch(
            f"/api/persons/{galya.id}/", {"settled_by": tolya.id}, format="json"
        )
        assert repoint.status_code == 200, repoint.content

        resp = authenticated_client.delete(
            f"/api/persons/{zhenya.id}/", {"reason": "уехал раньше"}, format="json"
        )
        assert resp.status_code == 400, resp.content
        assert resp.json()["code"] == "PERSON_IN_LEDGER"
        # ...because the balances still name him, and that debt has to stay payable.
        assert balances(authenticated_client, trip)[0] == {
            zhenya.id: "-30.00",
            tolya.id: "30.00",
        }

    def test_a_wallet_the_frozen_overlay_never_named_is_still_free(
        self, authenticated_client, trip, cast, plain
    ):
        """The guard stays a guard, not a freeze: an unrelated roster name is pruned as before."""
        zhenya, galya, tolya = cast["zhenya"], cast["galya"], cast["tolya"]
        spare = PersonFactory(trip=trip, display_name="Запасной")
        authenticated_client.post(
            "/api/expenses/",
            dinner_payload(trip, plain, [galya, tolya], tolya, total="60.00"),
            format="json",
        )

        resp = authenticated_client.delete(
            f"/api/persons/{spare.id}/", {"reason": "не поехал"}, format="json"
        )
        assert resp.status_code == 204, resp.content

    def test_a_payer_whose_dependent_is_on_no_active_bill_is_still_free(
        self, authenticated_client, trip, cast, plain
    ):
        """The snapshot mentions the whole trip's overlay, not just the part the bill uses —
        so «this snapshot names you» would pin every payer the moment the trip had one expense."""
        zhenya, galya, tolya = cast["zhenya"], cast["galya"], cast["tolya"]
        spare = PersonFactory(trip=trip, display_name="Запасной")
        # A bill Галя (Женя's dependent) is not on at all.
        authenticated_client.post(
            "/api/expenses/",
            dinner_payload(trip, plain, [spare, tolya], tolya, total="60.00"),
            format="json",
        )
        # ...and she moves off his wallet, so the LIVE guard (PAYER_HAS_DEPENDENTS) is out of it.
        authenticated_client.patch(
            f"/api/persons/{galya.id}/", {"settled_by": tolya.id}, format="json"
        )

        resp = authenticated_client.delete(
            f"/api/persons/{zhenya.id}/", {"reason": "уехал раньше"}, format="json"
        )
        assert resp.status_code == 204, resp.content
