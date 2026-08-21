"""Executable spec for ``ExpenseRead.payers`` (UX-11) — the field that makes the feed answer
"who paid for this?".

A history row carried a category, a date and a total, and nothing about who fronted the money —
so the single most common question while scrolling ("did I already enter this?", "whose bill is
this?") could only be answered by opening the expense. The design audit called it a small API
debt; this is it, paid.

The field is deliberately:

  * a list of PERSON IDS, never names and never amounts — the client already resolves ids to
    display names everywhere else, and an amount on a list row invites a client-side tally
    (banned: the SPA does no money math);
  * ADDITIVE — always present, so a client built before it existed still parses the row, and a
    row with no payment children simply reads ``[]``;
  * ordered, so two identical feeds never differ by list order;
  * soft-delete aware — the related manager is the active-only default, and a disabled EXPENSE
    still reports its payers (only the expense row is tombstoned, its children are not).

ALL assertions are UNMARKED (sqlite-fast) per the CLAUDE.md rule.
"""

import datetime

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from apps.expenses.models import Expense
from apps.trips.services import create_trip
from tests.backend.factories import CategoryFactory, PersonFactory, UserFactory

pytestmark = pytest.mark.django_db

TODAY = str(datetime.date.today())


def _trip_with_roster(owner):
    trip = create_trip(name="Greek Island", created_by=owner)
    category = CategoryFactory(trip=trip, supports_alcohol=True)
    a = PersonFactory(trip=trip, display_name="Женя")
    b = PersonFactory(trip=trip, display_name="Толя")
    return trip, category, a, b


def _payload(trip, category, a, b, **overrides):
    body = {
        "trip": trip.id,
        "category": category.id,
        "date": TODAY,
        "total": "100.00",
        "participations": [{"person": a.id, "ate": True}, {"person": b.id, "ate": True}],
        "payments": [{"payer": a.id, "amount": "100.00"}],
    }
    body.update(overrides)
    return body


def _row(listed, expense_id):
    return next(r for r in listed.json()["results"] if r["id"] == expense_id)


def test_the_list_row_names_the_payer(api_client):
    """The whole point: the feed answers "who paid" without a detail round-trip."""
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)
    created = api_client.post("/api/expenses/", _payload(trip, category, a, b), format="json")
    assert created.status_code == 201, created.content

    listed = api_client.get(f"/api/expenses/?trip={trip.id}")

    assert listed.status_code == 200, listed.content
    assert [row["payers"] for row in listed.json()["results"]] == [[a.id]]


def test_a_split_bill_lists_every_payer_in_a_stable_order(api_client):
    """Two people fronting one bill is a real case (PAY-02) — both must show, deterministically."""
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)
    created = api_client.post(
        "/api/expenses/",
        _payload(
            trip,
            category,
            a,
            b,
            payments=[{"payer": b.id, "amount": "40.00"}, {"payer": a.id, "amount": "60.00"}],
        ),
        format="json",
    )
    assert created.status_code == 201, created.content

    listed = api_client.get(f"/api/expenses/?trip={trip.id}")

    # Ascending by id regardless of the order the payments were submitted in.
    assert _row(listed, created.json()["expense"]["id"])["payers"] == sorted([a.id, b.id])


def test_editing_the_payers_is_reflected_in_the_feed(api_client):
    """An edit replaces the payment children — the row must follow, not keep the old payer."""
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)
    created = api_client.post("/api/expenses/", _payload(trip, category, a, b), format="json")
    expense_id = created.json()["expense"]["id"]

    edited = api_client.put(
        f"/api/expenses/{expense_id}/",
        _payload(
            trip,
            category,
            a,
            b,
            payments=[{"payer": b.id, "amount": "100.00"}],
            reason="платил на самом деле Толя",
        ),
        format="json",
    )
    assert edited.status_code == 200, edited.content

    listed = api_client.get(f"/api/expenses/?trip={trip.id}")

    assert _row(listed, expense_id)["payers"] == [b.id]


def test_a_soft_deleted_row_still_reports_its_payers(api_client):
    """Disabling flips the EXPENSE, not its children — the tombstone stays readable."""
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)
    created = api_client.post("/api/expenses/", _payload(trip, category, a, b), format="json")
    expense_id = created.json()["expense"]["id"]

    deleted = api_client.delete(
        f"/api/expenses/{expense_id}/", {"reason": "дубль"}, format="json"
    )
    assert deleted.status_code == 204, deleted.content

    listed = api_client.get(f"/api/expenses/?trip={trip.id}")
    row = _row(listed, expense_id)

    assert row["status"] == "disabled"
    assert row["payers"] == [a.id]


def test_the_feed_does_not_go_n_plus_one_over_payers(api_client):
    """The prefetch is the point: MORE rows must not mean MORE queries.

    Asserting a query COUNT would break the day an unrelated query is added or removed; asserting
    that the count is UNCHANGED between a 2-row and a 6-row feed is the actual invariant, and it
    fails loudly the moment someone drops the ``prefetch_related``.
    """
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)

    def feed_queries(rows):
        """Queries taken by ONE list request against a feed of exactly ``rows`` expenses."""
        while Expense.objects.filter(trip=trip).count() < rows:
            api_client.post("/api/expenses/", _payload(trip, category, a, b), format="json")
        # Warm any lazily-built per-request state so the measured call is the feed itself.
        api_client.get(f"/api/expenses/?trip={trip.id}")
        with CaptureQueriesContext(connection) as captured:
            listed = api_client.get(f"/api/expenses/?trip={trip.id}")
        assert listed.status_code == 200, listed.content
        assert len(listed.json()["results"]) == rows
        return len(captured)

    assert feed_queries(2) == feed_queries(6)
