"""The report figures the redesigned Отчёты screen reads (Ф3): a trip-wide total, bill counts and
the per-category alcohol side — plus the expense card's per-head display nominals.

Everything here exists for one reason: the screen needs these numbers and the client is not allowed
to compute money (CLAUDE.md §5). Summing ``by_category`` in the browser for a «Потрачено за поездку»
headline would be the exact antipattern the project bans, and a headline that disagreed with the
rows under it is the most visible way to lose trust in a ledger. So the server adds them up.

All UNMARKED (sqlite-fast): these are correctness assertions, not storage-fidelity ones.
"""

import datetime

import pytest

from apps.expenses.models import AlcoholLine, Expense, Participation, Payment
from apps.expenses.services import _serialize_expense_result
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


def _persist_expense(trip, category, *, total, ate, drank=(), payer, alcohol=None):
    """Persist a bill: ``ate`` eat, ``drank`` drink, ``payer`` fronts the whole total."""
    expense = Expense.objects.create(
        trip=trip,
        category=category,
        date=datetime.date.today(),
        total=total,
        overlay_snapshot=[],
        created_by=trip.created_by,
    )
    Payment.objects.create(expense=expense, trip=trip, payer=payer, amount=total)
    drinkers = set(drank)
    for p in {*ate, *drinkers}:
        Participation.objects.create(
            expense=expense, trip=trip, person=p, ate=p in set(ate), drank=p in drinkers
        )
    if alcohol is not None:
        AlcoholLine.objects.create(
            expense=expense, trip=trip, kind="item", unit_price=alcohol, qty="1"
        )
    # ``create`` leaves the string we passed on the in-memory instance; the engine needs the
    # Decimal the column actually holds.
    expense.refresh_from_db()
    return expense


def _by_category(report):
    return {row["category"]: row for row in report["by_category"]}


# --------------------------------------------------------------------------- #
# grand_total — the trip-wide spend, added up server-side
# --------------------------------------------------------------------------- #
def test_grand_total_is_the_sum_of_the_category_rows(api_client):
    """The hero figure and the rows under it come from the same addition, so they cannot disagree."""
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    food = Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    store = Category.objects.create(trip=trip, name="Магазин", supports_alcohol=False)
    a = Person.objects.create(trip=trip, display_name="A")
    _persist_expense(trip, food, total="186.40", ate=[a], payer=a)
    _persist_expense(trip, store, total="23.80", ate=[a], payer=a)
    _persist_expense(trip, store, total="240.00", ate=[a], payer=a)
    api_client.force_authenticate(user=owner)

    report = api_client.get(f"/api/trips/{trip.id}/reports/").json()

    assert report["grand_total"] == "450.20"
    assert isinstance(report["grand_total"], str)  # money is a STRING on the wire (CC-38)
    assert report["expense_count"] == 3


def test_grand_total_excludes_softdeleted_bills(api_client):
    """A hidden bill leaves the total, exactly as it leaves the rows (active ledger only — CC-25)."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    food = Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    _persist_expense(trip, food, total="30.00", ate=[a], payer=a)
    drop = _persist_expense(trip, food, total="20.00", ate=[a], payer=a)
    api_client.force_authenticate(user=owner)
    api_client.delete(f"/api/expenses/{drop.id}/", {"reason": "дубль"}, format="json")

    report = api_client.get(f"/api/trips/{trip.id}/reports/").json()

    assert report["grand_total"] == "30.00"
    assert report["expense_count"] == 1


def test_empty_ledger_reports_a_scaled_zero(api_client):
    """A trip with nothing in it still answers in the currency's scale — "0.00", not "0"."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    api_client.force_authenticate(user=owner)

    report = api_client.get(f"/api/trips/{trip.id}/reports/").json()

    assert report["grand_total"] == "0.00"
    assert report["expense_count"] == 0
    assert report["by_category"] == []


# --------------------------------------------------------------------------- #
# per-category count + alcohol side
# --------------------------------------------------------------------------- #
def test_category_rows_carry_a_bill_count_and_the_alcohol_side(api_client):
    """«2 счёта, из них алкоголь €54.00» — both read straight off the row."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    food = Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    store = Category.objects.create(trip=trip, name="Магазин", supports_alcohol=False)
    a = Person.objects.create(trip=trip, display_name="A")
    _persist_expense(trip, food, total="186.40", ate=[a], drank=[a], payer=a, alcohol="54.00")
    _persist_expense(trip, food, total="20.00", ate=[a], payer=a)
    _persist_expense(trip, store, total="23.80", ate=[a], payer=a)
    api_client.force_authenticate(user=owner)

    bycat = _by_category(api_client.get(f"/api/trips/{trip.id}/reports/").json())

    assert bycat[food.id]["count"] == 2
    assert bycat[food.id]["alcohol_total"] == "54.00"
    assert bycat[store.id]["count"] == 1
    # A category with no alcohol still carries the field, so no client has to branch on a missing key.
    assert bycat[store.id]["alcohol_total"] == "0.00"


def test_category_row_keeps_its_original_shape(api_client):
    """The addition is ADDITIVE: category/name/total are untouched, so older clients still parse."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    food = Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    _persist_expense(trip, food, total="30.00", ate=[a], payer=a)
    api_client.force_authenticate(user=owner)

    row = _by_category(api_client.get(f"/api/trips/{trip.id}/reports/").json())[food.id]

    assert row["category"] == food.id
    assert row["name"] == "Еда"
    assert row["total"] == "30.00"


# --------------------------------------------------------------------------- #
# per-head display nominals on the expense detail
# --------------------------------------------------------------------------- #
def test_detail_carries_the_per_head_nominal_for_each_layer():
    """«по €22.07 с человека» / «по €27.00 на пившего» arrive as server strings, not as a division
    the browser did. 132.40 over six eaters distributes to 22.07 ×4 + 22.06 ×2 — the nominal is the
    22.07 nobody exceeds."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    food = Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    people = [Person.objects.create(trip=trip, display_name=f"P{i}") for i in range(6)]
    expense = _persist_expense(
        trip,
        food,
        total="186.40",
        ate=people,
        drank=people[:2],
        payer=people[0],
        alcohol="54.00",
    )

    breakdown = _serialize_expense_result(expense)["breakdown"]

    assert breakdown["food_component"] == "132.40"
    assert breakdown["alcohol_component"] == "54.00"
    assert breakdown["food_per_eater"] == "22.07"
    assert breakdown["alcohol_per_drinker"] == "27.00"


def test_detail_omits_the_per_head_nominal_for_a_layer_nobody_is_in():
    """An alcohol-free bill has no «по €X на пившего» to say, so the field is null and the card
    drops the sentence — rather than printing a per-head price for a layer with no members."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    store = Category.objects.create(trip=trip, name="Магазин", supports_alcohol=False)
    people = [Person.objects.create(trip=trip, display_name=f"P{i}") for i in range(4)]
    expense = _persist_expense(trip, store, total="23.80", ate=people, payer=people[0])

    breakdown = _serialize_expense_result(expense)["breakdown"]

    assert breakdown["food_per_eater"] == "5.95"
    assert breakdown["alcohol_per_drinker"] is None


def test_per_head_counts_a_comped_eater_who_owes_nothing():
    """The layer membership is read off the STORED participation rows, never off the shares: a
    €0.00 bill still has six eaters, so the nominal is €0.00 over six — not a missing layer."""
    owner = UserFactory()
    trip = create_trip(name="T", created_by=owner)
    tour = Category.objects.create(trip=trip, name="Экскурсия", supports_alcohol=False)
    people = [Person.objects.create(trip=trip, display_name=f"P{i}") for i in range(6)]
    expense = Expense.objects.create(
        trip=trip,
        category=tour,
        date=datetime.date.today(),
        total="0.00",
        overlay_snapshot=[],
        created_by=owner,
    )
    for p in people:
        Participation.objects.create(expense=expense, trip=trip, person=p, ate=True, drank=False)
    expense.refresh_from_db()

    breakdown = _serialize_expense_result(expense)["breakdown"]

    assert breakdown["food_per_eater"] == "0.00"
    assert breakdown["alcohol_per_drinker"] is None
