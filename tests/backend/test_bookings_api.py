"""Ф6 — bookings end to end: the €240/€50 case, both cancellations, the stay, and the guards.

THE ONE CLAIM THIS FILE EXISTS TO PROVE: a booking moves the balances by what was PAID and by
nothing else. Every other test here is downstream of that — the full payment recomputes from the
new total, a refund takes the whole thing back out, a burn leaves the loss where it fell, and the
deposit on a villa never touches a share at all.

The trip is the fixture six: Женя (payer) + Галя, Толя + Вика, Тимофей + Юля — three payer nodes,
three dependents, which is what makes the roll-up visible in the assertions (a €50 deposit split
six ways lands as €16.68 / €16.66 / €16.66 on the three wallets, not as six equal rows).
"""

import datetime
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.audit.models import AuditLogEntry
from apps.expenses.models import Booking, Expense, ExpenseMessage, Payment
from apps.trips.models import Category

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
# Fixtures — the six-person trip + the two Ф6 category kinds.
# --------------------------------------------------------------------------- #
@pytest.fixture
def trip(user):
    """A trip the ``user`` fixture is a member of."""
    t = TripFactory(created_by=user)
    MembershipFactory(user=user, trip=t)
    return t


@pytest.fixture
def people(trip):
    """The fixture six: three payer nodes, each with one dependent."""
    zhenya = PersonFactory(trip=trip, display_name="Женя")
    galya = PersonFactory(trip=trip, display_name="Галя", settled_by=zhenya)
    tolya = PersonFactory(trip=trip, display_name="Толя")
    vika = PersonFactory(trip=trip, display_name="Вика", settled_by=tolya)
    timofey = PersonFactory(trip=trip, display_name="Тимофей")
    yulya = PersonFactory(trip=trip, display_name="Юля", settled_by=timofey)
    return {
        "zhenya": zhenya,
        "galya": galya,
        "tolya": tolya,
        "vika": vika,
        "timofey": timofey,
        "yulya": yulya,
    }


@pytest.fixture
def excursion(trip):
    return CategoryFactory(trip=trip, name="Экскурсия", kind=Category.KIND_BOOKING)


@pytest.fixture
def housing(trip):
    return CategoryFactory(trip=trip, name="Жильё", kind=Category.KIND_STAY)


@pytest.fixture
def plain(trip):
    return CategoryFactory(trip=trip, name="Магазин", kind=Category.KIND_PLAIN)


def all_six(people):
    """Every participant, all of them sharing the bill (a booking asks no «кто ел»)."""
    return [{"person": p.id, "ate": True, "drank": False} for p in people.values()]


def book_catamaran(client, trip, people, category, *, paid="50.00", price="240.00", due=DUE):
    """POST the Э1 booking: a €240 catamaran held with a €50 deposit from Женя."""
    return client.post(
        "/api/expenses/",
        {
            "trip": trip.id,
            "category": category.id,
            "title": "Катамаран",
            "date": str(TODAY),
            # The expense total is the DEPOSIT — that is the whole point.
            "total": paid,
            "participations": all_six(people),
            "alcohol": [],
            "payments": [{"payer": people["zhenya"].id, "amount": paid, "paid_on": str(TODAY)}],
            "booking": {"full_price": price, "due_date": str(due)},
        },
        format="json",
    )


def balance_of(payload, person):
    """The signed per-payer balance for ``person`` in a balances payload, or None."""
    for row in payload["per_payer"]:
        if row["payer"] == person.id:
            return row["balance"]
    return None


# =========================================================================== #
# Э1/Э2 — the booking moves the balances by the deposit, and nothing else.
# =========================================================================== #
class TestBookingSharesFromPayments:
    def test_created_booking_records_the_deposit_not_the_price(
        self, authenticated_client, trip, people, excursion
    ):
        resp = book_catamaran(authenticated_client, trip, people, excursion)
        assert resp.status_code == 201, resp.json()
        body = resp.json()

        # The LEDGER holds €50 — the money that actually moved.
        assert body["expense"]["total"] == "50.00"
        # The BOOKING holds the price, the remainder and the projection, all server-computed.
        assert body["booking"]["full_price"] == "240.00"
        assert body["booking"]["paid"] == "50.00"
        assert body["booking"]["remaining"] == "190.00"
        assert body["booking"]["status"] == "booked"
        assert body["booking"]["projected_per_head"] == "40.00"

    def test_the_card_reports_the_deadline_with_the_right_SIGN(
        self, authenticated_client, trip, people, excursion
    ):
        """``days_left`` on the CARD, which nothing asserted — only the reminders banner did.

        ``days_left(due, today)`` takes two arguments of the same type, so swapping them is a
        one-character regression the compiler cannot see and the whole suite used to survive: the
        card would read «просрочено на 4 дня» about a booking due on Tuesday, and «осталось 2 дня»
        about one that lapsed on Saturday. Both directions are pinned, and the expectation is
        computed rather than written down, so the assertion cannot drift with the fixture dates.
        """
        future = timezone.localdate() + datetime.timedelta(days=4)
        body = book_catamaran(
            authenticated_client, trip, people, excursion, due=future
        ).json()
        assert body["booking"]["due_date"] == str(future)
        assert body["booking"]["days_left"] == 4

        past = timezone.localdate() - datetime.timedelta(days=3)
        overdue = book_catamaran(
            authenticated_client, trip, people, excursion, due=past
        ).json()
        # NEGATIVE, not zero and not 3: an overdue deadline must read as overdue.
        assert overdue["booking"]["days_left"] == -3

    def test_balances_move_by_exactly_the_deposit(
        self, authenticated_client, trip, people, excursion
    ):
        """The acceptance criterion in one assertion: €50 in, €50 divided, €190 nowhere."""
        body = book_catamaran(authenticated_client, trip, people, excursion).json()
        balances = body["balances"]

        # Женя fronted €50 and is charged his couple's share of it (2/6 of 50.00 = 16.68 after
        # largest-remainder), so he is owed 50.00 − 16.68 = 33.32. Nothing anywhere is 190 or 240.
        assert balance_of(balances, people["zhenya"]) == "33.32"
        assert balance_of(balances, people["tolya"]) == "-16.66"
        assert balance_of(balances, people["timofey"]) == "-16.66"
        # A dependent holds no balance of their own — the roll-up put it on their payer.
        assert balance_of(balances, people["galya"]) is None

        # And the conservation invariant the whole ledger rests on.
        assert sum(Decimal(row["balance"]) for row in balances["per_payer"]) == Decimal("0.00")

    def test_full_payment_recomputes_the_split_from_the_full_price(
        self, authenticated_client, trip, people, excursion
    ):
        """«Внести остаток» → the SAME engine divides €240 where it divided €50. No re-split code."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": "190.00", "payer": people["tolya"].id, "paid_on": "2026-08-25"},
            format="json",
        )
        assert resp.status_code == 200, resp.json()
        body = resp.json()

        assert body["expense"]["total"] == "240.00"
        assert body["booking"]["status"] == "paid"
        assert body["booking"]["remaining"] == "0.00"
        # €240 over six is exactly €40 each => €80 per couple. Женя put down 50, Толя 190.
        assert balance_of(body["balances"], people["zhenya"]) == "-30.00"  # 50 paid − 80 charged
        assert balance_of(body["balances"], people["tolya"]) == "110.00"  # 190 paid − 80 charged
        assert balance_of(body["balances"], people["timofey"]) == "-80.00"

    def test_the_remainder_may_be_paid_by_any_member(
        self, authenticated_client, trip, people, excursion, api_client
    ):
        """A DIFFERENT member settles: the payment lands on THEIR wallet, not the deposit-payer's."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        other = UserFactory()
        MembershipFactory(user=other, trip=trip)
        api_client.force_authenticate(user=other)

        resp = api_client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": "190.00", "payer": people["timofey"].id},
            format="json",
        )
        assert resp.status_code == 200, resp.json()
        assert balance_of(resp.json()["balances"], people["timofey"]) == "110.00"

    def test_a_partial_settlement_leaves_the_booking_open(
        self, authenticated_client, trip, people, excursion
    ):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": "100.00", "payer": people["tolya"].id},
            format="json",
        )
        assert resp.status_code == 200
        assert resp.json()["booking"]["status"] == "booked"
        assert resp.json()["booking"]["remaining"] == "90.00"

    def test_paying_past_the_price_is_rejected(
        self, authenticated_client, trip, people, excursion
    ):
        """A clamp would let a mistyped amount record more than the booking is worth."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": "190.01", "payer": people["tolya"].id},
            format="json",
        )
        assert resp.status_code == 400
        assert resp.json()["code"] == "BOOKING_OVERPAID"
        # Nothing persisted: still one payment, still €50.
        assert Expense.objects.get(pk=expense_id).total == Decimal("50.00")
        assert Payment.objects.filter(expense_id=expense_id).count() == 1

    def test_settling_a_paid_booking_is_a_conflict(
        self, authenticated_client, trip, people, excursion
    ):
        """Two members tapping «Внести остаток» at once: the loser gets a 409, not a duplicate."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]
        authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": "190.00", "payer": people["tolya"].id},
            format="json",
        )
        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": "190.00", "payer": people["tolya"].id},
            format="json",
        )
        assert resp.status_code == 409
        assert resp.json()["code"] == "BOOKING_CLOSED"

    def test_settling_an_ordinary_expense_is_a_clean_400(
        self, authenticated_client, trip, people, plain
    ):
        resp = authenticated_client.post(
            "/api/expenses/",
            {
                "trip": trip.id,
                "category": plain.id,
                "date": str(TODAY),
                "total": "30.00",
                "participations": all_six(people),
                "alcohol": [],
                "payments": [{"payer": people["zhenya"].id, "amount": "30.00"}],
            },
            format="json",
        )
        expense_id = resp.json()["expense"]["id"]
        settle = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": "10.00", "payer": people["zhenya"].id},
            format="json",
        )
        assert settle.status_code == 400
        assert settle.json()["code"] == "BOOKING_ABSENT"


# =========================================================================== #
# Э4 — the two cancellations.
# =========================================================================== #
class TestCancellation:
    def test_refund_takes_the_whole_thing_out_of_the_balances(
        self, authenticated_client, trip, people, excursion
    ):
        """«Вернули»: shares drop to zero, the deposit returns, the row stays in history."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/cancel/",
            {"outcome": "refunded", "reason": "шторм, катамараны не выходят"},
            format="json",
        )
        assert resp.status_code == 200, resp.json()
        body = resp.json()

        assert body["booking"]["status"] == "cancelled"
        assert body["booking"]["cancel_outcome"] == "refunded"
        # The expense is soft-deleted, so it contributes nothing: every wallet is back to zero.
        assert body["expense"]["status"] == "disabled"
        assert body["balances"]["per_payer"] == []
        assert body["balances"]["edges"] == []
        # NOT hard-deleted — the row is still there, tombstoned.
        assert Expense.all_objects.filter(pk=expense_id).exists()

    def test_refund_leaves_a_trail_with_the_reason(
        self, authenticated_client, trip, people, excursion
    ):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]
        authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/cancel/",
            {"outcome": "refunded", "reason": "шторм"},
            format="json",
        )
        entries = AuditLogEntry.objects.filter(
            target_type="expenses.expense", target_id=expense_id
        ).order_by("id")
        # create → edit (the cancellation itself) → disable (the soft-delete the refund implies).
        assert [e.action for e in entries] == ["create", "edit", "disable"]
        assert all(e.reason == "шторм" for e in entries if e.action in ("edit", "disable"))
        # The booking's before/after is IN the trail (it lives under _children, not on the parent).
        edit = entries.get(action="edit")
        assert edit.before["_children"]["booking"]["status"] == "booked"
        assert edit.after["_children"]["booking"]["cancel_outcome"] == "refunded"

    def test_burn_leaves_the_loss_split_across_the_participants(
        self, authenticated_client, trip, people, excursion
    ):
        """«Сгорела»: the €50 stays split six ways and Женя is still owed his neighbours' shares."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]
        before = created["balances"]

        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/cancel/",
            {"outcome": "burned", "reason": "не вернули предоплату"},
            format="json",
        )
        assert resp.status_code == 200, resp.json()
        body = resp.json()

        assert body["booking"]["cancel_outcome"] == "burned"
        # The expense is UNTOUCHED as far as the ledger is concerned — the loss is real.
        assert body["expense"]["status"] == "active"
        assert body["expense"]["total"] == "50.00"
        assert body["balances"] == before
        assert balance_of(body["balances"], people["zhenya"]) == "33.32"

    def test_cancelling_twice_is_a_conflict(
        self, authenticated_client, trip, people, excursion
    ):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]
        authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/cancel/",
            {"outcome": "burned", "reason": "х"},
            format="json",
        )
        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/cancel/",
            {"outcome": "burned", "reason": "х"},
            format="json",
        )
        assert resp.status_code == 409
        assert resp.json()["code"] == "BOOKING_CLOSED"

    def test_a_blank_reason_is_refused(self, authenticated_client, trip, people, excursion):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]
        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/cancel/",
            {"outcome": "refunded", "reason": "   "},
            format="json",
        )
        assert resp.status_code == 400
        assert Booking.objects.get(expense_id=expense_id).status == Booking.STATUS_BOOKED


# =========================================================================== #
# Ж1/Ж2 — the stay: nights, per-night, and a deposit that is not a share.
# =========================================================================== #
class TestStay:
    def book_villa(self, client, trip, people, housing, **overrides):
        payload = {
            "trip": trip.id,
            "category": housing.id,
            "title": "Вилла в Ханье",
            "date": str(TODAY),
            "total": "216.00",
            "participations": all_six(people),
            "alcohol": [],
            "payments": [{"payer": people["tolya"].id, "amount": "216.00"}],
            "booking": {
                "full_price": "720.00",
                "due_date": "2026-08-20",
                "check_in": "2026-08-20",
                "check_out": "2026-08-26",
                "address": "Chania, Theotokopoulou 43",
                "listing_url": "booking.com/villa-chania-old-town",
                "deposit_amount": "200.00",
                "deposit_holder": people["tolya"].id,
            },
        }
        payload["booking"].update(overrides.pop("booking", {}))
        payload.update(overrides)
        return client.post("/api/expenses/", payload, format="json")

    def test_nights_and_per_night_are_computed_server_side(
        self, authenticated_client, trip, people, housing
    ):
        body = self.book_villa(authenticated_client, trip, people, housing).json()
        assert body["booking"]["nights"] == 6  # 20.08 -> 26.08 is six nights, not seven days
        assert body["booking"]["per_night"] == "120.00"  # 720 / 6
        assert body["booking"]["projected_per_head"] == "120.00"  # 720 / 6 people

    def test_the_deposit_is_not_in_the_split_and_not_in_the_total(
        self, authenticated_client, trip, people, housing
    ):
        """THE ACCEPTANCE CRITERION: «залог не влияет на доли»."""
        body = self.book_villa(authenticated_client, trip, people, housing).json()
        assert body["expense"]["total"] == "216.00"  # the deposit is NOT added to it
        assert body["booking"]["deposit"]["amount"] == "200.00"
        # €216 over six is exactly €36 — the €200 deposit appears nowhere in anybody's share.
        assert all(row["amount"] == "36.00" for row in body["breakdown"]["per_individual"])
        # Толя fronted 216 and is charged 72 => +144. The deposit does not move that by a cent.
        assert balance_of(body["balances"], people["tolya"]) == "144.00"

    def test_returning_the_deposit_is_recorded_and_moves_no_balance(
        self, authenticated_client, trip, people, housing
    ):
        created = self.book_villa(authenticated_client, trip, people, housing).json()
        expense_id = created["expense"]["id"]

        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/deposit-return/", {}, format="json"
        )
        assert resp.status_code == 200, resp.json()
        assert resp.json()["booking"]["deposit"]["returned_at"] is not None
        # The balances are byte-identical — the deposit never entered them.
        assert resp.json()["balances"] == created["balances"]
        # ...and the fact is in the trail.
        assert AuditLogEntry.objects.filter(
            target_type="expenses.expense", target_id=expense_id, action="edit"
        ).exists()

    def test_returning_twice_is_a_conflict(self, authenticated_client, trip, people, housing):
        created = self.book_villa(authenticated_client, trip, people, housing).json()
        expense_id = created["expense"]["id"]
        authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/deposit-return/", {}, format="json"
        )
        resp = authenticated_client.post(
            f"/api/expenses/{expense_id}/booking/deposit-return/", {}, format="json"
        )
        assert resp.status_code == 409
        assert resp.json()["code"] == "DEPOSIT_ALREADY_RETURNED"

    def test_returning_a_deposit_that_was_never_recorded(
        self, authenticated_client, trip, people, excursion
    ):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        resp = authenticated_client.post(
            f"/api/expenses/{created['expense']['id']}/booking/deposit-return/", {}, format="json"
        )
        assert resp.status_code == 400
        assert resp.json()["code"] == "DEPOSIT_ABSENT"

    def test_a_check_out_before_check_in_is_rejected(
        self, authenticated_client, trip, people, housing
    ):
        resp = self.book_villa(
            authenticated_client,
            trip,
            people,
            housing,
            booking={"check_in": "2026-08-26", "check_out": "2026-08-20"},
        )
        assert resp.status_code == 400
        assert resp.json()["code"] == "STAY_DATES_INVALID"

    @pytest.mark.parametrize(
        "hostile",
        [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "  javascript:alert(1)",
            # Browsers strip tabs and newlines out of a URL before resolving it, so these two are
            # LIVE javascript: URLs. A guard that only stripped SPACES waved them straight through.
            "java\nscript:alert(1)",
            "java\tscript:alert(1)",
            "java script:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "file:///etc/passwd",
        ],
    )
    def test_a_hostile_listing_url_is_refused(
        self, authenticated_client, trip, people, housing, hostile
    ):
        """The listing is rendered as an href, so a javascript: scheme is stored XSS."""
        resp = self.book_villa(
            authenticated_client, trip, people, housing, booking={"listing_url": hostile}
        )
        assert resp.status_code == 400, hostile

    def test_a_scheme_less_listing_url_is_stored_as_typed(
        self, authenticated_client, trip, people, housing
    ):
        """«booking.com/villa-chania-old-town» is what people paste — refusing it would be silly."""
        resp = self.book_villa(authenticated_client, trip, people, housing)
        assert resp.status_code == 201, resp.json()
        assert resp.json()["booking"]["listing_url"] == "booking.com/villa-chania-old-town"

    def test_half_a_deposit_is_refused(self, authenticated_client, trip, people, housing):
        """An amount with nobody holding it cannot render «висит на …»."""
        resp = self.book_villa(
            authenticated_client, trip, people, housing, booking={"deposit_holder": None}
        )
        assert resp.status_code == 400


# =========================================================================== #
# Coherence guards — the entry shape is a category FLAG, and it is enforced.
# =========================================================================== #
class TestCoherence:
    def test_a_booking_on_a_plain_category_is_refused(
        self, authenticated_client, trip, people, plain
    ):
        resp = book_catamaran(authenticated_client, trip, people, plain)
        assert resp.status_code == 400
        assert resp.json()["code"] == "BOOKING_NOT_ALLOWED"

    def test_stay_fields_on_a_booking_category_are_refused(
        self, authenticated_client, trip, people, excursion
    ):
        resp = authenticated_client.post(
            "/api/expenses/",
            {
                "trip": trip.id,
                "category": excursion.id,
                "date": str(TODAY),
                "total": "50.00",
                "participations": all_six(people),
                "alcohol": [],
                "payments": [{"payer": people["zhenya"].id, "amount": "50.00"}],
                "booking": {"full_price": "240.00", "check_in": "2026-08-20", "check_out": "2026-08-26"},
            },
            format="json",
        )
        assert resp.status_code == 400
        assert resp.json()["code"] == "STAY_NOT_ALLOWED"

    def test_a_category_carrying_bookings_cannot_be_demoted(
        self, authenticated_client, trip, people, excursion
    ):
        book_catamaran(authenticated_client, trip, people, excursion)
        resp = authenticated_client.patch(
            f"/api/categories/{excursion.id}/", {"kind": "plain"}, format="json"
        )
        assert resp.status_code == 400
        assert resp.json()["code"] == "CATEGORY_KIND_LOCKED"

    def test_promoting_a_category_is_always_allowed(self, authenticated_client, trip, plain):
        resp = authenticated_client.patch(
            f"/api/categories/{plain.id}/", {"kind": "stay"}, format="json"
        )
        assert resp.status_code == 200
        assert resp.json()["kind"] == "stay"

    def test_a_new_trip_is_seeded_with_the_housing_category(self, authenticated_client):
        resp = authenticated_client.post(
            "/api/trips/setup/",
            {"name": "Крит", "currency": "EUR", "participants": [{"display_name": "Женя"}]},
            format="json",
        )
        assert resp.status_code == 201
        seeded = {c["name"]: c["kind"] for c in resp.json()["categories"]}
        assert seeded == {
            "Еда": "plain",
            "Магазин": "plain",
            "Экскурсия": "booking",
            "Жильё": "stay",
        }


# =========================================================================== #
# Э3 / Ж2 — what the balances screen is told.
# =========================================================================== #
class TestReminders:
    def test_one_open_booking_is_a_full_row(
        self, authenticated_client, trip, people, excursion
    ):
        book_catamaran(authenticated_client, trip, people, excursion)
        resp = authenticated_client.get(f"/api/trips/{trip.id}/reminders/")
        assert resp.status_code == 200
        body = resp.json()
        assert len(body["bookings"]) == 1
        row = body["bookings"][0]
        assert row["title"] == "Катамаран"
        assert row["remaining"] == "190.00"
        assert row["due_date"] == str(DUE)
        # days_left is signed and relative to the SERVER's today — assert the arithmetic, not a
        # frozen number, so the test does not rot the day after it is written. ``localdate()``,
        # not ``date.today()``: under USE_TZ the two differ either side of midnight UTC, and the
        # service computes with the former.
        assert row["days_left"] == (DUE - timezone.localdate()).days
        assert body["outstanding_total"] == "190.00"

    def test_several_bookings_collapse_into_one_total(
        self, authenticated_client, trip, people, excursion, housing
    ):
        """«2 брони ждут остатка — €694.00» — the sum is the SERVER's, never the client's."""
        book_catamaran(authenticated_client, trip, people, excursion)
        TestStay().book_villa(authenticated_client, trip, people, housing)
        body = authenticated_client.get(f"/api/trips/{trip.id}/reminders/").json()
        assert len(body["bookings"]) == 2
        assert body["outstanding_total"] == "694.00"  # 190.00 + 504.00

    def test_a_settled_booking_drops_out(self, authenticated_client, trip, people, excursion):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        authenticated_client.post(
            f"/api/expenses/{created['expense']['id']}/booking/settle/",
            {"amount": "190.00", "payer": people["tolya"].id},
            format="json",
        )
        body = authenticated_client.get(f"/api/trips/{trip.id}/reminders/").json()
        assert body["bookings"] == []
        assert body["outstanding_total"] == "0.00"

    def test_a_cancelled_booking_drops_out(self, authenticated_client, trip, people, excursion):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        authenticated_client.post(
            f"/api/expenses/{created['expense']['id']}/booking/cancel/",
            {"outcome": "burned", "reason": "шторм"},
            format="json",
        )
        assert authenticated_client.get(f"/api/trips/{trip.id}/reminders/").json()["bookings"] == []

    def test_a_non_member_gets_nothing(self, api_client, trip, people, excursion):
        outsider = UserFactory()
        api_client.force_authenticate(user=outsider)
        assert api_client.get(f"/api/trips/{trip.id}/reminders/").status_code == 404


# =========================================================================== #
# Ж2 — the discussion thread and its single pin.
# =========================================================================== #
class TestThread:
    @pytest.fixture
    def booked(self, authenticated_client, trip, people, excursion):
        return book_catamaran(authenticated_client, trip, people, excursion).json()["expense"]["id"]

    def test_a_message_is_visible_to_another_member(
        self, authenticated_client, api_client, trip, people, booked
    ):
        """THE ACCEPTANCE CRITERION: «сообщение видно второму участнику»."""
        authenticated_client.post(
            f"/api/expenses/{booked}/messages/", {"text": "Выезд до 15:00"}, format="json"
        )
        other = UserFactory()
        MembershipFactory(user=other, trip=trip)
        api_client.force_authenticate(user=other)

        resp = api_client.get(f"/api/expenses/{booked}/messages/")
        assert resp.status_code == 200
        assert [m["text"] for m in resp.json()] == ["Выезд до 15:00"]

    def test_a_non_member_cannot_read_or_write_the_thread(self, api_client, booked):
        outsider = UserFactory()
        api_client.force_authenticate(user=outsider)
        assert api_client.get(f"/api/expenses/{booked}/messages/").status_code == 404
        assert (
            api_client.post(
                f"/api/expenses/{booked}/messages/", {"text": "x"}, format="json"
            ).status_code
            == 404
        )

    def test_an_empty_message_is_refused(self, authenticated_client, booked):
        resp = authenticated_client.post(
            f"/api/expenses/{booked}/messages/", {"text": "   "}, format="json"
        )
        assert resp.status_code == 400

    def test_the_author_is_resolved_to_a_trip_participant(
        self, authenticated_client, trip, people, user, booked
    ):
        """The bubble renders in PARTICIPANT terms — name and duet colour are keyed by Person."""
        people["zhenya"].user = user
        people["zhenya"].save(update_fields=["user"])
        resp = authenticated_client.post(
            f"/api/expenses/{booked}/messages/", {"text": "ключи в боксе"}, format="json"
        )
        assert resp.json()["author_person"] == people["zhenya"].id
        assert resp.json()["author_name"] == "Женя"

    def test_pinning_replaces_the_previous_pin(self, authenticated_client, booked):
        """«Пин один активный на расход» — enforced, not merely intended."""
        first = authenticated_client.post(
            f"/api/expenses/{booked}/messages/", {"text": "первое"}, format="json"
        ).json()
        second = authenticated_client.post(
            f"/api/expenses/{booked}/messages/", {"text": "второе"}, format="json"
        ).json()

        authenticated_client.post(
            f"/api/expenses/{booked}/messages/pin/",
            {"message": first["id"], "pin_at": "2026-08-26T09:00:00Z"},
            format="json",
        )
        authenticated_client.post(
            f"/api/expenses/{booked}/messages/pin/",
            {"message": second["id"], "pin_at": "2026-08-27T09:00:00Z"},
            format="json",
        )

        pinned = ExpenseMessage.objects.filter(expense_id=booked, pin_at__isnull=False)
        assert [m.id for m in pinned] == [second["id"]]

    def test_repinning_the_same_message_just_moves_the_date(self, authenticated_client, booked):
        msg = authenticated_client.post(
            f"/api/expenses/{booked}/messages/", {"text": "выезд"}, format="json"
        ).json()
        for when in ("2026-08-26T09:00:00Z", "2026-08-28T09:00:00Z"):
            resp = authenticated_client.post(
                f"/api/expenses/{booked}/messages/pin/",
                {"message": msg["id"], "pin_at": when},
                format="json",
            )
            assert resp.status_code == 200, resp.json()
        assert ExpenseMessage.objects.get(pk=msg["id"]).pin_at.day == 28

    def test_unpinning_is_idempotent(self, authenticated_client, booked):
        msg = authenticated_client.post(
            f"/api/expenses/{booked}/messages/", {"text": "выезд"}, format="json"
        ).json()
        authenticated_client.post(
            f"/api/expenses/{booked}/messages/pin/",
            {"message": msg["id"], "pin_at": "2026-08-26T09:00:00Z"},
            format="json",
        )
        for _ in range(2):
            resp = authenticated_client.post(
                f"/api/expenses/{booked}/messages/pin/",
                {"message": msg["id"], "pin_at": None},
                format="json",
            )
            assert resp.status_code == 200
        assert ExpenseMessage.objects.get(pk=msg["id"]).pin_at is None

    def test_a_message_from_another_expense_cannot_be_pinned(
        self, authenticated_client, trip, people, excursion, booked
    ):
        """Naming a foreign message id must not pin it onto this expense (the CR-01 class)."""
        other_expense = book_catamaran(
            authenticated_client, trip, people, excursion
        ).json()["expense"]["id"]
        foreign = authenticated_client.post(
            f"/api/expenses/{other_expense}/messages/", {"text": "чужое"}, format="json"
        ).json()

        resp = authenticated_client.post(
            f"/api/expenses/{booked}/messages/pin/",
            {"message": foreign["id"], "pin_at": "2026-08-26T09:00:00Z"},
            format="json",
        )
        assert resp.status_code == 404
        assert ExpenseMessage.objects.get(pk=foreign["id"]).pin_at is None

    def test_a_due_pin_surfaces_in_the_reminders(
        self, authenticated_client, trip, user, people, booked
    ):
        """THE ACCEPTANCE CRITERION: «пин показывает баннер в назначенный день»."""
        people["zhenya"].user = user
        people["zhenya"].save(update_fields=["user"])
        msg = authenticated_client.post(
            f"/api/expenses/{booked}/messages/", {"text": "Выезд до 15:00"}, format="json"
        ).json()

        # A pin dated in the FUTURE is not a banner yet.
        authenticated_client.post(
            f"/api/expenses/{booked}/messages/pin/",
            {"message": msg["id"], "pin_at": "2099-01-01T09:00:00Z"},
            format="json",
        )
        assert authenticated_client.get(f"/api/trips/{trip.id}/reminders/").json()["pins"] == []

        # Move it to a moment that has passed → it surfaces, naming who pinned it.
        authenticated_client.post(
            f"/api/expenses/{booked}/messages/pin/",
            {"message": msg["id"], "pin_at": "2020-01-01T09:00:00Z"},
            format="json",
        )
        pins = authenticated_client.get(f"/api/trips/{trip.id}/reminders/").json()["pins"]
        assert len(pins) == 1
        assert pins[0]["text"] == "Выезд до 15:00"
        assert pins[0]["pinned_by"] == "Женя"
        assert pins[0]["expense"] == booked


# =========================================================================== #
# Edit — the booking survives a full-replace edit without losing its lifecycle.
# =========================================================================== #
class TestEdit:
    def test_editing_the_price_keeps_the_recorded_payments_and_the_status(
        self, authenticated_client, trip, people, excursion
    ):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        resp = authenticated_client.put(
            f"/api/expenses/{expense_id}/",
            {
                "trip": trip.id,
                "category": excursion.id,
                "title": "Катамаран",
                "date": str(TODAY),
                "total": "50.00",
                "reason": "хозяин поднял цену",
                "participations": all_six(people),
                "alcohol": [],
                "payments": [
                    {"payer": people["zhenya"].id, "amount": "50.00", "paid_on": str(TODAY)}
                ],
                "booking": {"full_price": "260.00", "due_date": str(DUE)},
            },
            format="json",
        )
        assert resp.status_code == 200, resp.json()
        assert resp.json()["booking"]["full_price"] == "260.00"
        assert resp.json()["booking"]["remaining"] == "210.00"
        assert resp.json()["booking"]["status"] == "booked"
        # The recorded payment date survived the full replace.
        assert resp.json()["payments"][0]["paid_on"] == str(TODAY)

    def test_dropping_the_booking_block_removes_it(
        self, authenticated_client, trip, people, excursion
    ):
        """An edit that omits the block turns the booking back into an ordinary expense."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        resp = authenticated_client.put(
            f"/api/expenses/{expense_id}/",
            {
                "trip": trip.id,
                "category": excursion.id,
                "date": str(TODAY),
                "total": "50.00",
                "reason": "оказалось, это была полная цена",
                "participations": all_six(people),
                "alcohol": [],
                "payments": [{"payer": people["zhenya"].id, "amount": "50.00"}],
            },
            format="json",
        )
        assert resp.status_code == 200, resp.json()
        assert resp.json()["booking"] is None
        assert not Booking.objects.filter(expense_id=expense_id).exists()
        # ...and the removed booking is recoverable from the append-only trail.
        edit = AuditLogEntry.objects.filter(
            target_type="expenses.expense", target_id=expense_id, action="edit"
        ).latest("id")
        assert edit.before["_children"]["booking"]["full_price"] == "240.00"

    def test_editing_the_price_below_what_was_paid_is_rejected(
        self, authenticated_client, trip, people, excursion
    ):
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]
        resp = authenticated_client.put(
            f"/api/expenses/{expense_id}/",
            {
                "trip": trip.id,
                "category": excursion.id,
                "date": str(TODAY),
                "total": "50.00",
                "reason": "опечатка",
                "participations": all_six(people),
                "alcohol": [],
                "payments": [{"payer": people["zhenya"].id, "amount": "50.00"}],
                "booking": {"full_price": "40.00"},
            },
            format="json",
        )
        assert resp.status_code == 400
        assert resp.json()["code"] == "BOOKING_OVERPAID"
        assert Booking.objects.get(expense_id=expense_id).full_price == Decimal("240.00")


# =========================================================================== #
# The history feed row can describe a booking honestly.
# =========================================================================== #
class TestFeedRow:
    def test_the_row_carries_the_price_and_the_status(
        self, authenticated_client, trip, people, excursion
    ):
        book_catamaran(authenticated_client, trip, people, excursion)
        rows = authenticated_client.get(f"/api/expenses/?trip={trip.id}").json()["results"]
        row = next(r for r in rows if r["title"] == "Катамаран")
        # The row's own `total` is the deposit; without `booking.full_price` the feed would be
        # telling the reader the catamaran cost fifty euros.
        assert row["total"] == "50.00"
        assert row["booking"] == {
            "status": "booked",
            "cancel_outcome": None,
            "full_price": "240.00",
        }

    def test_an_ordinary_expense_carries_none(self, authenticated_client, trip, people, plain):
        authenticated_client.post(
            "/api/expenses/",
            {
                "trip": trip.id,
                "category": plain.id,
                "title": "Рынок",
                "date": str(TODAY),
                "total": "30.00",
                "participations": all_six(people),
                "alcohol": [],
                "payments": [{"payer": people["zhenya"].id, "amount": "30.00"}],
            },
            format="json",
        )
        rows = authenticated_client.get(f"/api/expenses/?trip={trip.id}").json()["results"]
        assert next(r for r in rows if r["title"] == "Рынок")["booking"] is None


# =========================================================================== #
# Idempotency on «Внести остаток» (review finding 21)
#
# THE DEFECT THIS CLASS EXISTS TO PIN: this route writes real money — a Payment row and a moved
# ``expense.total`` — and it had NO dedupe at all. A double tap, or one retried request after a
# timeout, booked the SAME €50 twice, and the ledger then reported a payment nobody made. The
# only reason the suite did not already show it is that the tests all settle the FULL remainder,
# where the second call happens to be caught by BOOKING_CLOSED; a PARTIAL settle — the normal
# case for a group paying an excursion down in instalments — went through twice unopposed.
# =========================================================================== #
class TestSettleIdempotency:
    def _settle(self, client, expense_id, people, *, amount="50.00", key=None, payer="tolya"):
        return client.post(
            f"/api/expenses/{expense_id}/booking/settle/",
            {"amount": amount, "payer": people[payer].id},
            format="json",
            **({"HTTP_IDEMPOTENCY_KEY": key} if key else {}),
        )

    def test_a_repeated_partial_settle_under_one_key_books_the_money_once(
        self, authenticated_client, trip, people, excursion
    ):
        """Two identical POSTs, one Idempotency-Key: one Payment, one moved total, same body back."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        first = self._settle(authenticated_client, expense_id, people, key="tap-1")
        assert first.status_code == 200, first.json()
        second = self._settle(authenticated_client, expense_id, people, key="tap-1")
        # A replay is not a different outcome to the caller — the settle has always answered 200.
        assert second.status_code == 200, second.json()

        # THE MONEY: €50 deposit + ONE €50 instalment. Not €150.
        assert first.json()["expense"]["total"] == "100.00"
        assert second.json()["expense"]["total"] == "100.00"
        assert Expense.objects.get(pk=expense_id).total == Decimal("100.00")
        assert Payment.objects.filter(expense_id=expense_id).count() == 2
        assert second.json()["booking"]["paid"] == "100.00"
        assert second.json()["booking"]["remaining"] == "140.00"

        # And the replay wrote no second audit row: the trail says the money moved once.
        settle_edits = AuditLogEntry.objects.filter(
            target_type="expenses.expense", target_id=expense_id, action="edit"
        )
        assert settle_edits.count() == 1

    def test_without_a_key_the_duplicate_still_writes_twice(
        self, authenticated_client, trip, people, excursion
    ):
        """The contract is OPT-IN, and this pins that reading rather than leaving it implied.

        Dedupe is a header the client sends, exactly as it is on the composite create; a caller
        that sends no key is asking for two instalments and gets two. Written down so that a
        future change which starts deduping keyless requests has to argue with a test — silently
        collapsing two deliberate €50 instalments into one is its own money bug.
        """
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        assert self._settle(authenticated_client, expense_id, people).status_code == 200
        assert self._settle(authenticated_client, expense_id, people).status_code == 200
        assert Expense.objects.get(pk=expense_id).total == Decimal("150.00")
        assert Payment.objects.filter(expense_id=expense_id).count() == 3

    def test_the_same_key_over_a_different_amount_is_a_conflict(
        self, authenticated_client, trip, people, excursion
    ):
        """Retry-after-correction must NOT replay the original — it is a different request.

        The sheet keeps the key alive across a failed attempt, so «fix the amount and tap again»
        is the normal path. Replaying the original would answer «готово» over the €50 the user
        just corrected to €60.
        """
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        assert self._settle(
            authenticated_client, expense_id, people, amount="50.00", key="tap-2"
        ).status_code == 200
        clash = self._settle(
            authenticated_client, expense_id, people, amount="60.00", key="tap-2"
        )
        assert clash.status_code == 409
        assert clash.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
        # Nothing moved on the rejected retry.
        assert Expense.objects.get(pk=expense_id).total == Decimal("100.00")
        assert Payment.objects.filter(expense_id=expense_id).count() == 2

    def test_the_same_key_over_a_different_payer_is_a_conflict(
        self, authenticated_client, trip, people, excursion
    ):
        """The payer is the field most likely to be corrected on a retry, and getting it wrong
        moves real money onto the wrong wallet — so it is in the hash like every other field."""
        created = book_catamaran(authenticated_client, trip, people, excursion).json()
        expense_id = created["expense"]["id"]

        assert self._settle(
            authenticated_client, expense_id, people, key="tap-3", payer="tolya"
        ).status_code == 200
        clash = self._settle(
            authenticated_client, expense_id, people, key="tap-3", payer="timofey"
        )
        assert clash.status_code == 409
        assert clash.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"

    def test_the_key_does_not_leak_across_bookings_in_the_same_trip(
        self, authenticated_client, trip, people, excursion
    ):
        """The key is scoped to the TRIP, not the route, so the expense id is part of the payload.

        Without it, a client reusing one key for two different bookings would get the FIRST
        booking's detail back and believe the second was settled.
        """
        first_id = book_catamaran(authenticated_client, trip, people, excursion).json()["expense"]["id"]
        second_id = book_catamaran(authenticated_client, trip, people, excursion).json()["expense"]["id"]

        assert self._settle(authenticated_client, first_id, people, key="shared").status_code == 200
        clash = self._settle(authenticated_client, second_id, people, key="shared")
        assert clash.status_code == 409
        assert clash.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
        # The second booking is untouched — still the bare deposit.
        assert Expense.objects.get(pk=second_id).total == Decimal("50.00")
