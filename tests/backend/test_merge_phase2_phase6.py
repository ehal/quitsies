"""THE MERGE GUARD: Ф2's personal line items and Ф6's bookings on the SAME expense.

Ф2 (personal items) and Ф6 (bookings) were built on parallel branches and merged blind. Both
touch the composite write path — the serializer's field list, the service signature, the child
rows persisted inside ``_create_expense_atomic``, the audit's ``_serialize_children``, and the
idempotency payload hash — and neither branch's own suite exercises the other's feature. That is
exactly the shape of merge in which one side survives as dead code: the file parses, every test on
each side passes in isolation, and the combined behaviour is silently gone.

This file exists so that cannot happen quietly. Every test here asserts BOTH features at once on a
single bill: a €240 catamaran held with a €50 deposit, on which Юля also rented her own mask for
€10 and skipped the shared part. If either feature is dropped in a future merge, these fail — the
personal layer collapses into the shared split, or the ``booking`` block goes missing, and the
numbers below stop adding up.

THE ARITHMETIC, once, so the assertions read as checks rather than as magic:

    total (what was actually paid)              = €50.00   ← the deposit, NOT the price
      personal (Юля's mask, charged to her whole) = €10.00
      shared food (over the 5 who took part)      = €40.00 → €8.00 each, exactly
    per-payer charge: Женя 16.00 · Толя 16.00 · Тимофей 18.00 (his 8.00 + Юля's 10.00) = 50.00
    Женя fronted the whole €50 → +34.00 owed to him; the other two owe 16.00 / 18.00.
"""

import datetime
from decimal import Decimal

import pytest

from apps.expenses.models import Booking, PersonalItem
from apps.trips.models import Category

from tests.backend.factories import (
    CategoryFactory,
    MembershipFactory,
    PersonFactory,
    TripFactory,
)

pytestmark = pytest.mark.django_db

TODAY = datetime.date(2026, 8, 21)
DUE = datetime.date(2026, 8, 25)


# --------------------------------------------------------------------------- #
# Fixtures — the trip six (three payer nodes, each with one dependent).
# --------------------------------------------------------------------------- #
@pytest.fixture
def trip(user):
    t = TripFactory(created_by=user)
    MembershipFactory(user=user, trip=t)
    return t


@pytest.fixture
def people(trip):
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


def _body(trip, people, category, *, paid="50.00", price="240.00", dish="10.00"):
    """The one payload that carries BOTH features: a booking AND a personal item.

    Юля has ``ate=False`` — she skipped the shared part and rented her own mask instead. That is
    what makes the shared layer divide by FIVE and the arithmetic in the module docstring come out
    in whole cents, so a failure here is a real regression and never a rounding wobble.
    """
    participations = [
        {"person": p.id, "ate": p is not people["yulya"], "drank": False}
        for p in people.values()
    ]
    return {
        "trip": trip.id,
        "category": category.id,
        "title": "Катамаран",
        "date": str(TODAY),
        "total": paid,
        "participations": participations,
        "alcohol": [],
        "payments": [{"payer": people["zhenya"].id, "amount": paid, "paid_on": str(TODAY)}],
        # Ф2 and Ф6, side by side in one request.
        "personal_items": [
            {"person": people["yulya"].id, "title": "Прокат маски", "amount": dish}
        ],
        "booking": {"full_price": price, "due_date": str(DUE)},
    }


def _by(rows, key, value_key):
    return {row[key]: row[value_key] for row in rows}


def _balance_of(balances, person):
    for row in balances["per_payer"]:
        if row["payer"] == person.id:
            return row["balance"]
    return None


# =========================================================================== #
# 1. One create carries both features, and the three layers still sum to the total.
# =========================================================================== #
def test_one_expense_carries_a_booking_and_a_personal_item(
    authenticated_client, trip, people, excursion
):
    resp = authenticated_client.post(
        "/api/expenses/", _body(trip, people, excursion), format="json"
    )
    assert resp.status_code == 201, resp.content
    data = resp.json()

    # --- Ф6 is alive: the ledger holds the DEPOSIT, the booking holds the price. ---
    assert data["expense"]["total"] == "50.00"
    assert data["booking"] is not None, "Ф6 dropped: no booking block on a booking expense"
    assert data["booking"]["full_price"] == "240.00"
    assert data["booking"]["paid"] == "50.00"
    assert data["booking"]["remaining"] == "190.00"
    assert data["booking"]["status"] == Booking.STATUS_BOOKED
    assert Booking.objects.filter(expense_id=data["expense"]["id"]).exists()

    # --- Ф2 is alive: the dish is echoed, and it is its own component of the bill. ---
    assert data["personal_items"] == [
        {"person": people["yulya"].id, "title": "Прокат маски", "amount": "10.00"}
    ], "Ф2 dropped: the personal item did not survive the write"
    bd = data["breakdown"]
    assert bd["personal_component"] == "10.00"
    assert bd["food_component"] == "40.00"  # 50.00 total − 10.00 personal − 0 alcohol
    assert bd["alcohol_component"] == "0.00"
    # The partition invariant, stated as an assertion rather than trusted.
    assert (
        Decimal(bd["food_component"])
        + Decimal(bd["alcohol_component"])
        + Decimal(bd["personal_component"])
        == Decimal(data["expense"]["total"])
    )

    # --- And the two features agree about the SAME five people. ---
    per_individual = _by(bd["per_individual"], "person", "amount")
    assert per_individual[people["zhenya"].id] == "8.00"
    assert per_individual[people["galya"].id] == "8.00"
    assert per_individual[people["yulya"].id] == "10.00"  # her mask ONLY — she shared nothing
    assert sum(Decimal(v) for v in per_individual.values()) == Decimal("50.00")

    charge = _by(bd["per_payer_charge"], "payer", "amount")
    assert charge[people["timofey"].id] == "18.00"  # his 8.00 + Юля's 10.00, undiluted
    assert charge[people["zhenya"].id] == "16.00"
    assert charge[people["tolya"].id] == "16.00"

    balances = data["balances"]
    assert _balance_of(balances, people["zhenya"]) == "34.00"  # fronted 50, owes 16
    assert _balance_of(balances, people["tolya"]) == "-16.00"
    assert _balance_of(balances, people["timofey"]) == "-18.00"
    assert sum(Decimal(r["balance"]) for r in balances["per_payer"]) == Decimal("0.00")


# =========================================================================== #
# 2. «Внести остаток» re-splits €240 — and the dish is STILL exact afterwards.
# =========================================================================== #
def test_settling_the_booking_re_splits_without_diluting_the_dish(
    authenticated_client, trip, people, excursion
):
    """The sharpest cross-feature claim: Ф6's settle re-runs the engine, and Ф2's layer survives it.

    ``settle_booking`` adds a Payment, moves ``expense.total``, drops the request's cached children
    and re-validates. If the personal items were not re-read from the relation on that path, the
    €10 mask would silently melt into the shared split and Юля's own charge would drop below it.
    """
    created = authenticated_client.post(
        "/api/expenses/", _body(trip, people, excursion), format="json"
    ).json()
    expense_id = created["expense"]["id"]

    resp = authenticated_client.post(
        f"/api/expenses/{expense_id}/booking/settle/",
        {"amount": "190.00", "payer": people["tolya"].id, "paid_on": str(DUE)},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    body = resp.json()

    assert body["expense"]["total"] == "240.00"
    assert body["booking"]["status"] == Booking.STATUS_PAID
    assert body["booking"]["remaining"] == "0.00"

    # The dish did NOT move — it is an exact charge, not a share.
    assert body["breakdown"]["personal_component"] == "10.00"
    assert body["breakdown"]["food_component"] == "230.00"  # 240 − 10
    assert body["personal_items"][0]["amount"] == "10.00"

    per_individual = _by(body["breakdown"]["per_individual"], "person", "amount")
    assert per_individual[people["zhenya"].id] == "46.00"  # 230.00 / 5
    assert per_individual[people["yulya"].id] == "10.00"  # still only her mask
    assert sum(Decimal(v) for v in per_individual.values()) == Decimal("240.00")

    balances = body["balances"]
    assert _balance_of(balances, people["zhenya"]) == "-42.00"  # 50 paid − 92 charged
    assert _balance_of(balances, people["tolya"]) == "98.00"  # 190 paid − 92 charged
    assert _balance_of(balances, people["timofey"]) == "-56.00"  # 46 + Юля's 10
    assert sum(Decimal(r["balance"]) for r in balances["per_payer"]) == Decimal("0.00")


# =========================================================================== #
# 3. The composite EDIT replaces both children, and neither erases the other.
# =========================================================================== #
def test_edit_replaces_the_dish_and_updates_the_booking_in_one_request(
    authenticated_client, trip, people, excursion
):
    """Ф2's children are hard-replaced; Ф6's booking is updated IN PLACE. Both, in one PUT.

    The two update strategies are deliberately different (a booking carries lifecycle state an edit
    must not reset), which is precisely why they have to be exercised together: an edit that
    recreated the booking would reset its status, and an edit that forgot to delete the old dish
    would leave an orphan inflating Тимофей's node forever.
    """
    created = authenticated_client.post(
        "/api/expenses/", _body(trip, people, excursion), format="json"
    ).json()
    expense_id = created["expense"]["id"]

    edited = dict(
        _body(trip, people, excursion, dish="16.00", price="260.00"),
        reason="уточнили цену и прокат",
    )
    resp = authenticated_client.put(
        f"/api/expenses/{expense_id}/", edited, format="json"
    )
    assert resp.status_code == 200, resp.content
    body = resp.json()

    # Ф2: exactly ONE dish row, at the new price — replaced, not appended.
    assert PersonalItem.objects.filter(expense_id=expense_id).count() == 1
    assert body["personal_items"] == [
        {"person": people["yulya"].id, "title": "Прокат маски", "amount": "16.00"}
    ]
    assert body["breakdown"]["personal_component"] == "16.00"
    assert body["breakdown"]["food_component"] == "34.00"  # 50 − 16

    # Ф6: the price moved, and the booking is still the SAME row in its original state.
    assert body["booking"]["full_price"] == "260.00"
    assert body["booking"]["status"] == Booking.STATUS_BOOKED
    assert Booking.objects.filter(expense_id=expense_id).count() == 1


# =========================================================================== #
# 4. The audit's child snapshot carries BOTH — the EXP-2 hole, twice over.
# =========================================================================== #
def test_the_edit_audit_records_both_the_dish_and_the_booking(
    authenticated_client, trip, people, excursion
):
    """``_serialize_children`` exists because a split-only edit leaves the parent identical.

    Ф2 and Ф6 each reopened that hole through a new door — a dish and a booking can both change a
    lot of money while ``total``, ``participations`` and ``payments`` stay byte-identical. This
    asserts the append-only log can still reconstruct the previous state of each.
    """
    from apps.audit.models import AuditLogEntry

    created = authenticated_client.post(
        "/api/expenses/", _body(trip, people, excursion), format="json"
    ).json()
    expense_id = created["expense"]["id"]

    authenticated_client.put(
        f"/api/expenses/{expense_id}/",
        dict(_body(trip, people, excursion, dish="16.00", price="260.00"), reason="уточнили"),
        format="json",
    )

    entry = AuditLogEntry.objects.filter(
        action="edit", target_type="expenses.expense", target_id=expense_id
    ).latest("id")
    before, after = entry.before["_children"], entry.after["_children"]

    assert [row["amount"] for row in before["personal_items"]] == ["10.00"]
    assert [row["amount"] for row in after["personal_items"]] == ["16.00"]
    assert before["booking"]["full_price"] == "240.00"
    assert after["booking"]["full_price"] == "260.00"


# =========================================================================== #
# 5. The idempotency hash discriminates on BOTH — a retry that fixes either is not a replay.
# =========================================================================== #
@pytest.mark.parametrize(
    "changed, label",
    [({"dish": "16.00"}, "the dish price"), ({"price": "260.00"}, "the booking price")],
)
def test_a_resubmit_that_corrects_either_feature_is_a_conflict_not_a_replay(
    authenticated_client, trip, people, excursion, changed, label
):
    """Both features are part of the LOGICAL payload, so both must be in the hash.

    The screen keeps the Idempotency-Key alive across a failed attempt, so "fix it and retry" is
    the normal path. If either field were left out of ``_idempotency_payload_hash``, the corrected
    resubmit would match the stored hash, replay the ORIGINAL expense and report success over
    unchanged data — the silent failure this whole file is about, in its purest form.
    """
    headers = {"HTTP_IDEMPOTENCY_KEY": "merge-guard-key"}
    first = authenticated_client.post(
        "/api/expenses/", _body(trip, people, excursion), format="json", **headers
    )
    assert first.status_code == 201, first.content

    # The IDENTICAL payload still replays (200, same expense) — the key still works.
    replay = authenticated_client.post(
        "/api/expenses/", _body(trip, people, excursion), format="json", **headers
    )
    assert replay.status_code == 200, replay.content
    assert replay.json()["expense"]["id"] == first.json()["expense"]["id"]

    # ... and a payload that differs only in `label` is a 409, not a silent replay.
    conflict = authenticated_client.post(
        "/api/expenses/",
        _body(trip, people, excursion, **changed),
        format="json",
        **headers,
    )
    assert conflict.status_code == 409, f"a corrected {label} replayed instead of conflicting"
    assert conflict.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
