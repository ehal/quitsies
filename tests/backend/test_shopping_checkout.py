"""«Мы на кассе» — the one shopping path that touches money (Ф5, Л4/Л5).

What the checkout must do, atomically: mint a «Магазин» expense whose split the ENGINE computed,
freeze the bought rows onto it as the bill's composition, carry the unbought rows to a fresh list,
and archive the old one against the expense. What it must never do: mint a second expense for the
same receipt, split money itself, or leave half of that behind on a rejection.

Money is asserted as STRINGS off the API (CC-38) and the per-person shares are read from the
ENGINE's breakdown — this suite never computes an expected share by dividing in Python, which
would just be the same bug written twice.
"""

import datetime
from decimal import Decimal

import pytest
from apps.expenses.models import Expense
from apps.shopping.models import ListItem, ShoppingList
from apps.shopping.services import (
    add_items,
    create_list,
    serialize_list,
    serialize_list_detail,
    set_item_checked,
)
from apps.trips.models import Category, Membership, Person
from apps.trips.services import create_trip
from django.utils import timezone

from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

LISTS = "/api/shopping/lists/"


# --------------------------------------------------------------------------- #
# Builders — the fixture trip: 3 payers + 3 dependents (the Greek-island shape).
# --------------------------------------------------------------------------- #
def _trip_with_roster(owner):
    trip = create_trip(name="Греция", created_by=owner)
    zhenya = Person.objects.create(trip=trip, display_name="Женя", user=owner)
    galya = Person.objects.create(trip=trip, display_name="Галя", settled_by=zhenya)
    tolya = Person.objects.create(trip=trip, display_name="Толя")
    vika = Person.objects.create(trip=trip, display_name="Вика", settled_by=tolya)
    return trip, {"zhenya": zhenya, "galya": galya, "tolya": tolya, "vika": vika}


def _stocked_list(trip, owner, *, bought=("Хлеб", "Фета"), left=("Кофе",), alcohol=()):
    """A list with some rows already in the basket, some still open, some flagged alcohol."""
    shopping_list = create_list(trip=trip, actor=owner, name="Супермаркет")
    rows = add_items(
        shopping_list=shopping_list,
        actor=owner,
        items=[
            *({"title": t, "is_alcohol": False} for t in bought),
            *({"title": t, "is_alcohol": True} for t in alcohol),
            *({"title": t, "is_alcohol": False} for t in left),
        ],
    )
    in_basket = [r for r in rows if r.title in set(bought) | set(alcohol)]
    for row in in_basket:
        set_item_checked(item=row, actor=owner, is_checked=True)
    return shopping_list, rows, in_basket


def _checkout(client, shopping_list, **payload):
    return client.post(f"{LISTS}{shopping_list.id}/checkout/", payload, format="json")


# --------------------------------------------------------------------------- #
# The happy path.
# --------------------------------------------------------------------------- #
def test_checkout_creates_the_expense_and_returns_the_engine_breakdown(
    authenticated_client, user
):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user)

    resp = _checkout(
        authenticated_client,
        shopping_list,
        total="64.30",
        payer=people["vika"].id,
        item_ids=[r.id for r in basket],
    )
    assert resp.status_code == 201
    body = resp.json()

    expense = body["expense"]["expense"]
    assert expense["total"] == "64.30", "money crosses the wire as a string"
    assert expense["title"] == "Супермаркет"
    assert Category.objects.get(pk=expense["category"]).name == "Магазин"

    # Everybody in the trip shares a store bill — «участвуют все», no «кто ел».
    shares = body["expense"]["breakdown"]["per_individual"]
    assert {row["person"] for row in shares} == {p.id for p in people.values()}
    # The engine did the dividing; we only check it conserved the receipt.
    assert sum(Decimal(row["amount"]) for row in shares) == Decimal("64.30")


def test_the_payer_is_whoever_stood_at_the_till_even_if_they_settle_through_someone(
    authenticated_client, user
):
    """Вика платит, но кошелёк — Толин: the payment is hers, the roll-up is his."""
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user)

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="30.00",
        payer=people["vika"].id,
        item_ids=[r.id for r in basket],
    ).json()

    # Ф6 widened the echoed payment row with `paid_on` (a booking's payments land on different
    # days). NULL here — a checkout is one payment on the expense's own date. Review-3 widened it
    # again with `recorded_by`: the ACCOUNT that filed the row, next to `payer`, the WALLET it
    # credits — at a checkout those really are two different people, which is the whole point.
    assert body["expense"]["payments"] == [
        {
            "payer": people["vika"].id,
            "amount": "30.00",
            "paid_on": None,
            # Женя is the ROSTER name of the account that pressed «Мы на кассе» — Вика's money,
            # Женя's keystroke, Толя's wallet. Three different people in one row.
            "recorded_by": {"user": user.id, "name": "Женя"},
        }
    ]
    paid = {row["payer"]: row["amount"] for row in body["expense"]["breakdown"]["per_payer_paid"]}
    assert paid[people["tolya"].id] == "30.00", "the wallet that fronted it is Толя's"
    assert people["vika"].id not in paid, "a dependent is not a wallet"


def test_alcohol_goes_only_to_the_people_it_was_bought_for(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, alcohol=("Пиво",))

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="64.30",
        payer=people["vika"].id,
        item_ids=[r.id for r in basket],
        alcohol_total="9.60",
        alcohol_persons=[people["zhenya"].id, people["tolya"].id],
    ).json()

    breakdown = body["expense"]["breakdown"]
    assert breakdown["alcohol_component"] == "9.60"
    assert breakdown["food_component"] == "54.70"
    assert breakdown["alcohol_per_drinker"] == "4.80"
    # The two drinkers carry the alcohol on top of their share of the rest. Asserted as a
    # SEPARATION, not as equality between the two drinkers: largest-remainder puts the odd cent of
    # an uneven component on one of them, and an equality assertion here would be asserting that
    # the engine loses a cent somewhere else.
    shares = {row["person"]: Decimal(row["amount"]) for row in breakdown["per_individual"]}
    drinkers = [shares[people["zhenya"].id], shares[people["tolya"].id]]
    others = [shares[people["galya"].id], shares[people["vika"].id]]
    assert min(drinkers) > max(others)
    assert max(drinkers) - min(drinkers) <= Decimal("0.01")
    assert max(others) - min(others) <= Decimal("0.01")
    assert sum(shares.values()) == Decimal("64.30")


def test_alcohol_turns_the_store_category_alcohol_capable_without_rewriting_history(
    authenticated_client, user
):
    """Flipping supports_alcohol ON is safe: an existing store bill has no alcohol line."""
    trip, people = _trip_with_roster(user)
    store = Category.objects.create(trip=trip, name="Магазин", supports_alcohol=False)

    # A store expense recorded BEFORE the flip.
    earlier, _rows, basket = _stocked_list(trip, user)
    _checkout(
        authenticated_client,
        earlier,
        total="20.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    )
    before = authenticated_client.get(
        f"/api/expenses/{Expense.objects.get(total=Decimal('20.00')).id}/"
    ).json()["breakdown"]["per_individual"]

    # Now a receipt WITH alcohol flips the flag.
    later, _rows2, basket2 = _stocked_list(trip, user, alcohol=("Узо",))
    _checkout(
        authenticated_client,
        later,
        total="40.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket2],
        alcohol_total="10.00",
        alcohol_persons=[people["tolya"].id],
    )
    store.refresh_from_db()
    assert store.supports_alcohol is True

    after = authenticated_client.get(
        f"/api/expenses/{Expense.objects.get(total=Decimal('20.00')).id}/"
    ).json()["breakdown"]["per_individual"]
    assert after == before, "the earlier bill's split must not move"


# --------------------------------------------------------------------------- #
# The list side: composition, carry-over, archive.
# --------------------------------------------------------------------------- #
def test_leftovers_move_to_a_new_dated_list_and_the_old_one_is_archived(
    authenticated_client, user
):
    trip, people = _trip_with_roster(user)
    shopping_list, rows, basket = _stocked_list(
        trip, user, bought=("Хлеб", "Фета"), left=("Кофе", "Йогурты")
    )

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="12.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
        date="2026-08-22",
    ).json()

    archived = body["list"]
    assert archived["state"] == "archived"
    assert archived["expense"] == body["expense"]["expense"]["id"]
    assert [row["title"] for row in archived["items"]] == ["Хлеб", "Фета"]
    assert all(row["is_checked"] for row in archived["items"])

    carried = body["new_list"]
    assert carried["name"] == "Супермаркет · 22.08"
    assert [row["title"] for row in carried["items"]] == ["Кофе", "Йогурты"]
    assert all(not row["is_checked"] for row in carried["items"])
    assert carried["open_count"] == 2
    # The carried rows are the SAME rows, moved — not copies (a copy would double the badge).
    assert {row["id"] for row in carried["items"]} == {
        r.id for r in rows if r.title in {"Кофе", "Йогурты"}
    }


def test_nothing_left_over_means_no_second_list(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, bought=("Хлеб",), left=())

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="3.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    ).json()
    assert body["new_list"] is None
    assert ShoppingList.objects.filter(trip=trip).count() == 1


def test_unticking_at_the_till_carries_that_row_over_instead_of_billing_it(
    authenticated_client, user
):
    """«Купленное — можно поправить»: a row dropped at the till is not part of the receipt."""
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, bought=("Хлеб", "Фета"), left=())
    kept, dropped = basket[0], basket[1]

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="3.00",
        payer=people["tolya"].id,
        item_ids=[kept.id],
    ).json()

    assert [row["title"] for row in body["list"]["items"]] == [kept.title]
    assert [row["title"] for row in body["new_list"]["items"]] == [dropped.title]
    assert body["new_list"]["items"][0]["is_checked"] is False


def test_the_expense_card_carries_the_composition(authenticated_client, user):
    """Л5 — «Что купили · из списка „Супермаркет" · архив»."""
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, alcohol=("Пиво",))

    created = _checkout(
        authenticated_client,
        shopping_list,
        total="64.30",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
        alcohol_total="9.60",
        alcohol_persons=[people["tolya"].id],
    ).json()

    detail = authenticated_client.get(
        f"/api/expenses/{created['expense']['expense']['id']}/"
    ).json()
    shopping = detail["shopping"]
    assert shopping["list"] == shopping_list.id
    assert shopping["list_name"] == "Супермаркет"
    assert shopping["state"] == "archived"
    assert [row["title"] for row in shopping["items"]] == ["Хлеб", "Фета", "Пиво"]
    assert [row["is_alcohol"] for row in shopping["items"]] == [False, False, True]


def test_a_hand_entered_expense_has_no_composition(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    category = Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    created = authenticated_client.post(
        "/api/expenses/",
        {
            "trip": trip.id,
            "category": category.id,
            "date": datetime.date.today().isoformat(),
            "total": "10.00",
            "participations": [{"person": people["tolya"].id, "ate": True}],
            "alcohol": [],
            "payments": [{"payer": people["tolya"].id, "amount": "10.00"}],
        },
        format="json",
    ).json()
    assert created["shopping"] is None


# --------------------------------------------------------------------------- #
# Rejections — and the "nothing persists" guarantee.
# --------------------------------------------------------------------------- #
def test_a_second_checkout_is_a_409_not_a_duplicate_expense(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user)
    payload = {
        "total": "9.00",
        "payer": people["tolya"].id,
        "item_ids": [r.id for r in basket],
    }

    assert _checkout(authenticated_client, shopping_list, **payload).status_code == 201
    again = _checkout(authenticated_client, shopping_list, **payload)
    assert again.status_code == 409
    assert again.json()["code"] == "SHOPPING_LIST_ALREADY_ARCHIVED"
    assert Expense.objects.filter(trip=trip).count() == 1


def test_a_checkout_with_nothing_bought_is_rejected(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, _basket = _stocked_list(trip, user)
    resp = _checkout(
        authenticated_client,
        shopping_list,
        total="9.00",
        payer=people["tolya"].id,
        item_ids=[],
    )
    assert resp.status_code == 400
    assert Expense.objects.filter(trip=trip).count() == 0


def test_an_item_from_another_list_is_rejected(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user)
    other, other_rows, _ = _stocked_list(trip, user, bought=("Молоко",), left=())

    resp = _checkout(
        authenticated_client,
        shopping_list,
        total="9.00",
        payer=people["tolya"].id,
        item_ids=[basket[0].id, other_rows[0].id],
    )
    assert resp.status_code == 400
    assert resp.json()["code"] == "SHOPPING_ITEM_NOT_IN_LIST"
    assert Expense.objects.filter(trip=trip).count() == 0


def test_alcohol_with_nobody_to_drink_it_is_the_engines_rejection_and_persists_nothing(
    authenticated_client, user
):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, alcohol=("Пиво",))

    resp = _checkout(
        authenticated_client,
        shopping_list,
        total="64.30",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
        alcohol_total="9.60",
        alcohol_persons=[],
    )
    assert resp.status_code == 400
    assert resp.json()["code"] == "ALCOHOL_REQUIRES_DRINKER"
    assert Expense.objects.filter(trip=trip).count() == 0
    shopping_list.refresh_from_db()
    assert shopping_list.archived_at is None, "a rejected checkout archives nothing"
    assert ShoppingList.objects.filter(trip=trip).count() == 1, "and carries nothing over"
    # ... and it does not leave the category alcohol-capable either. That flip is the one side
    # effect of a checkout that outlives the expense it was made for, so "persists nothing" has to
    # cover it explicitly rather than by trusting the atomic block from a distance.
    assert not Category.objects.filter(trip=trip, name="Магазин").exists()


def test_alcohol_over_the_receipt_is_rejected_and_persists_nothing(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, alcohol=("Пиво",))

    resp = _checkout(
        authenticated_client,
        shopping_list,
        total="10.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
        alcohol_total="99.00",
        alcohol_persons=[people["tolya"].id],
    )
    assert resp.status_code == 400
    assert resp.json()["code"] == "ALCOHOL_EXCEEDS_TOTAL"
    assert Expense.objects.filter(trip=trip).count() == 0
    shopping_list.refresh_from_db()
    assert shopping_list.archived_at is None


def test_a_payer_from_another_trip_is_rejected(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    other_trip, other_people = _trip_with_roster(UserFactory())
    shopping_list, _rows, basket = _stocked_list(trip, user)

    resp = _checkout(
        authenticated_client,
        shopping_list,
        total="9.00",
        payer=other_people["tolya"].id,
        item_ids=[r.id for r in basket],
    )
    assert resp.status_code == 400
    assert Expense.objects.filter(trip=trip).count() == 0
    assert Expense.objects.filter(trip=other_trip).count() == 0


def test_an_archived_list_is_read_only(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, left=())
    _checkout(
        authenticated_client,
        shopping_list,
        total="9.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    )

    added = authenticated_client.post(
        f"{LISTS}{shopping_list.id}/items/", {"items": [{"title": "Ещё"}]}, format="json"
    )
    assert added.status_code == 400
    assert added.json()["code"] == "SHOPPING_LIST_ARCHIVED_READONLY"

    unticked = authenticated_client.patch(
        f"/api/shopping/items/{basket[0].id}/", {"is_checked": False}, format="json"
    )
    assert unticked.status_code == 400
    assert unticked.json()["code"] == "SHOPPING_LIST_ARCHIVED_READONLY"


def test_a_stranger_cannot_check_out_someone_elses_list(api_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user)

    api_client.force_authenticate(user=UserFactory())
    resp = _checkout(
        api_client,
        shopping_list,
        total="9.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    )
    assert resp.status_code == 404
    assert Expense.objects.filter(trip=trip).count() == 0


def test_checkout_is_audited_against_the_list_and_the_expense(authenticated_client, user):
    from apps.audit.models import AuditLogEntry

    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user)
    created = _checkout(
        authenticated_client,
        shopping_list,
        total="9.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    ).json()

    entries = AuditLogEntry.objects.filter(trip=trip)
    assert entries.filter(
        target_type="shopping.shoppinglist", target_id=shopping_list.id, action="edit"
    ).exists()
    assert entries.filter(
        target_type="expenses.expense",
        target_id=created["expense"]["expense"]["id"],
        action="create",
    ).exists()


def test_the_carried_list_inherits_the_alcohol_default(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list = create_list(trip=trip, actor=user, name="Винный магазин", is_alcohol=True)
    rows = add_items(
        shopping_list=shopping_list,
        actor=user,
        items=[{"title": "Узо"}, {"title": "Рецина"}],
    )
    set_item_checked(item=rows[0], actor=user, is_checked=True)

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="12.00",
        payer=people["tolya"].id,
        item_ids=[rows[0].id],
        alcohol_total="12.00",
        alcohol_persons=[people["tolya"].id],
    ).json()
    assert body["new_list"]["is_alcohol"] is True


def test_a_long_list_name_still_fits_the_carry_over_list(authenticated_client, user):
    """80 chars + « · 22.08» is 88 — Postgres would reject the row outright."""
    trip, people = _trip_with_roster(user)
    long_name = "Ш" * 80
    shopping_list = create_list(trip=trip, actor=user, name=long_name)
    rows = add_items(
        shopping_list=shopping_list,
        actor=user,
        items=[{"title": "Хлеб"}, {"title": "Кофе"}],
    )
    set_item_checked(item=rows[0], actor=user, is_checked=True)

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="3.00",
        payer=people["tolya"].id,
        item_ids=[rows[0].id],
        date="2026-08-22",
    ).json()

    carried = body["new_list"]["name"]
    assert len(carried) <= 80
    assert carried.endswith(" · 22.08"), "the DATE survives; the base name is what gets trimmed"


def test_the_store_category_is_created_once_even_from_two_tills(authenticated_client, user):
    """The savepoint case: a concurrent create loses the unique constraint, not the checkout."""
    trip, people = _trip_with_roster(user)
    first, _r1, basket1 = _stocked_list(trip, user, left=())
    second, _r2, basket2 = _stocked_list(trip, user, bought=("Молоко",), left=())

    assert (
        _checkout(
            authenticated_client,
            first,
            total="5.00",
            payer=people["tolya"].id,
            item_ids=[r.id for r in basket1],
        ).status_code
        == 201
    )
    assert (
        _checkout(
            authenticated_client,
            second,
            total="6.00",
            payer=people["tolya"].id,
            item_ids=[r.id for r in basket2],
        ).status_code
        == 201
    )
    assert Category.objects.filter(trip=trip, name="Магазин").count() == 1


def test_the_default_date_is_today(authenticated_client, user):
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user)
    body = _checkout(
        authenticated_client,
        shopping_list,
        total="9.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    ).json()
    assert body["expense"]["expense"]["date"] == timezone.localdate().isoformat()


# --------------------------------------------------------------------------- #
# The 201 body — it must describe the world AFTER the whole transaction, not halfway through it.
# --------------------------------------------------------------------------- #
def test_the_checkout_body_carries_the_composition_it_just_created(authenticated_client, user):
    """The one response «Что купили» exists for must not be the one response missing it.

    ``create_expense`` serializes the expense the moment it is created — before the list is
    attached to it — so a body built from that snapshot says ``shopping: null`` while the SAME body
    says ``list.expense == <that id>``. A client seeding its cache from the 201 would then render a
    store bill with no composition.
    """
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, alcohol=("Пиво",))

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="64.30",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
        alcohol_total="9.60",
        alcohol_persons=[people["tolya"].id],
    ).json()

    composition = body["expense"]["shopping"]
    assert composition is not None
    assert composition["list"] == shopping_list.id
    assert composition["list_name"] == "Супермаркет"
    assert composition["state"] == "archived"
    assert [row["title"] for row in composition["items"]] == ["Хлеб", "Фета", "Пиво"]
    # The body agrees with itself: the expense names the list, the list names the expense.
    assert body["list"]["expense"] == body["expense"]["expense"]["id"]
    # ... and it says the same thing the card says on the next GET.
    detail = authenticated_client.get(
        f"/api/expenses/{body['expense']['expense']['id']}/"
    ).json()
    assert detail["shopping"] == composition


def test_serializing_a_list_ignores_rows_cached_on_the_object_it_was_handed():
    """``serialize_list_detail`` reads rows from the DB — never from the caller's prefetch cache.

    The checkout MOVES the unbought rows onto a carry-over list and the response then serializes
    the list they left. Right now the view survives that only by accident of depth: ``checkout``
    re-reads the row under ``select_for_update``, so the object it hands back happens to be a
    clean one. Nothing states that, and nothing would break loudly if a future refactor kept the
    caller's instance — or if ``serialize_list_detail`` were called from anywhere else with a
    prefetched list, which one ``prefetch_related("items")`` in ``get_queryset`` makes routine.

    So the guarantee is pinned where it belongs: on the serializer, with an object whose cache is
    deliberately stale. A list that reports rows it no longer owns is a receipt claiming goods
    that were never bought.
    """
    owner = UserFactory()
    trip, _people = _trip_with_roster(owner)
    shopping_list = create_list(trip=trip, actor=owner, name="Супермаркет")
    add_items(
        shopping_list=shopping_list,
        actor=owner,
        items=[{"title": t, "is_alcohol": False} for t in ("Хлеб", "Фета", "Кофе")],
    )
    elsewhere = create_list(trip=trip, actor=owner, name="Рынок")

    # The instance a view would hold: its rows were read BEFORE the move.
    cached = ShoppingList.objects.prefetch_related("items").get(pk=shopping_list.pk)
    assert [i.title for i in cached.items.all()] == ["Хлеб", "Фета", "Кофе"]
    ListItem.objects.filter(shopping_list=shopping_list, title="Кофе").update(
        shopping_list=elsewhere
    )

    payload = serialize_list_detail(cached, viewer=owner)
    assert [row["title"] for row in payload["items"]] == ["Хлеб", "Фета"]
    assert payload["total_count"] == 2
    # The card shape re-counts for itself too, when nobody hands it counts.
    assert serialize_list(cached)["total_count"] == 2


def test_the_checkout_body_reads_the_rows_that_stayed(authenticated_client, user):
    """End to end: the archived list in the 201 shows what went through the till, nothing else."""
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(
        trip, user, bought=("Хлеб", "Фета"), left=("Кофе", "Йогурты")
    )

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="12.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    ).json()

    archived = body["list"]
    assert [row["title"] for row in archived["items"]] == ["Хлеб", "Фета"]
    assert archived["total_count"] == 2
    assert archived["open_count"] == 0
    assert [row["title"] for row in body["new_list"]["items"]] == ["Кофе", "Йогурты"]


# --------------------------------------------------------------------------- #
# The list card after its expense is deleted — a link that goes nowhere is worse than no link.
# --------------------------------------------------------------------------- #
def test_the_card_stops_claiming_a_live_expense_once_that_expense_is_deleted(
    authenticated_client, user
):
    """The receipt was voided at the till and the expense soft-deleted: the card must say so.

    The list stays archived (it is the frozen composition of a bill that still exists in history),
    but the arrow it draws leads to a 404 — the expense detail is ACTIVE-only. Shopping is the one
    screen in the app that links to an expense without knowing its status, so the status travels
    with the id.
    """
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, left=())

    body = _checkout(
        authenticated_client,
        shopping_list,
        total="12.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    ).json()
    expense_id = body["expense"]["expense"]["id"]
    assert body["list"]["expense_status"] == "active"

    deleted = authenticated_client.delete(
        f"/api/expenses/{expense_id}/", {"reason": "чек аннулировали на кассе"}, format="json"
    )
    assert deleted.status_code == 204

    card = next(
        row
        for row in authenticated_client.get(f"{LISTS}?trip={trip.id}").json()
        if row["id"] == shopping_list.id
    )
    assert card["expense"] == expense_id
    assert card["expense_status"] == "disabled"
    assert card["state"] == "archived"
    # The Л2 screen says the same thing, and so does a restore: the tombstone lasts exactly as
    # long as the deletion does.
    detail = authenticated_client.get(f"{LISTS}{shopping_list.id}/").json()
    assert detail["expense_status"] == "disabled"

    restored = authenticated_client.post(
        f"/api/expenses/{expense_id}/restore/", {"reason": "вернули"}, format="json"
    )
    assert restored.status_code == 200
    assert authenticated_client.get(f"{LISTS}{shopping_list.id}/").json()["expense_status"] == (
        "active"
    )


def test_a_list_that_never_became_an_expense_carries_no_expense_status(
    authenticated_client, user
):
    trip, _people = _trip_with_roster(user)
    shopping_list = create_list(trip=trip, actor=user, name="Рынок")

    card = next(
        row
        for row in authenticated_client.get(f"{LISTS}?trip={trip.id}").json()
        if row["id"] == shopping_list.id
    )
    assert card["expense"] is None
    assert card["expense_status"] is None


# --------------------------------------------------------------------------- #
# The freeze has FOUR doors (round-3 finding 5).
# --------------------------------------------------------------------------- #
def test_an_archived_list_cannot_be_deleted_either(authenticated_client, user):
    """Three writes are refused «cannot change» and the fourth used to remove the whole thing.

    An archived list IS the frozen composition of a created expense — the «Что купили» panel reads
    its rows LIVE (``expenses.services._serialize_shopping_composition``) through the ACTIVE-only
    manager. So a soft-delete of the list is not a tidy-up, it is the composition disappearing from
    a bill that still claims to have one: Женя, who cannot rename the archived list and cannot
    untick a row on it, could still make the evidence vanish with one DELETE.
    """
    trip, people = _trip_with_roster(user)
    shopping_list, _rows, basket = _stocked_list(trip, user, left=())
    body = _checkout(
        authenticated_client,
        shopping_list,
        total="40.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    ).json()
    expense_id = body["expense"]["expense"]["id"]

    resp = authenticated_client.delete(
        f"{LISTS}{shopping_list.id}/",
        {"reason": "спорим о том, что покупали"},
        format="json",
    )
    assert resp.status_code == 400
    assert resp.json()["code"] == "SHOPPING_LIST_ARCHIVED_READONLY"
    assert ShoppingList.objects.filter(pk=shopping_list.pk).exists()

    # ... and the bill still shows what it contained.
    detail = authenticated_client.get(f"/api/expenses/{expense_id}/").json()
    assert detail["shopping"] is not None
    assert [row["title"] for row in detail["shopping"]["items"]] == ["Хлеб", "Фета"]


def test_an_active_list_is_still_deletable(authenticated_client, user):
    """The freeze must not become a ban: a live list is somebody's mistake to remove."""
    trip, _people = _trip_with_roster(user)
    shopping_list, _rows, _basket = _stocked_list(trip, user)

    resp = authenticated_client.delete(
        f"{LISTS}{shopping_list.id}/", {"reason": "создал по ошибке"}, format="json"
    )
    assert resp.status_code == 204
    assert not ShoppingList.objects.filter(pk=shopping_list.pk).exists()
    assert ShoppingList.all_objects.get(pk=shopping_list.pk).status == "disabled"


# --------------------------------------------------------------------------- #
# «магазин» vs «Магазин» — the store category is resolved by MEANING (round-3 finding 12).
# --------------------------------------------------------------------------- #
def test_the_store_category_is_resolved_case_insensitively(authenticated_client, user):
    """Two ordinary taps in settings — remove «Магазин», create «магазин» — must not break a till.

    Both taps are allowed today: ``_assert_category_name_free`` compares against ACTIVE rows only,
    and the removed «Магазин» is a tombstone. The checkout then looked its category up by an EXACT
    name and found nothing, so it tried to CREATE a second «Магазин» next to the live «магазин».
    On Postgres that create is refused (``CATEGORY_NAME_TAKEN``) and the receipt dies with a 400;
    on sqlite the ``iexact`` guard does not fold Cyrillic at all, so it silently succeeds and the
    trip ends up with two active categories meaning the same thing — which is what this unmarked
    test pins. The fix folds case in PYTHON, so both backends answer the same way.
    """
    trip, people = _trip_with_roster(user)
    # The settings round-trip, exactly as a person does it.
    removed = Category.objects.create(trip=trip, name="Магазин")
    removed.status = Category.Status.DISABLED
    removed.save(update_fields=["status"])
    lowercase = Category.objects.create(trip=trip, name="магазин")

    shopping_list, _rows, basket = _stocked_list(trip, user, left=())
    resp = _checkout(
        authenticated_client,
        shopping_list,
        total="40.00",
        payer=people["tolya"].id,
        item_ids=[r.id for r in basket],
    )

    assert resp.status_code == 201, resp.json()
    assert resp.json()["expense"]["expense"]["category"] == lowercase.id
    assert Category.objects.filter(trip=trip).count() == 1
