"""Moving a PAYER NODE onto someone else's wallet after the ledger already names them.

``settled_by`` is live trip config and re-pointing it is free — TRIP-03 says so and
``test_person_write_api.py`` proves it. But every expense freezes its own overlay snapshot
(CC-23), so a person who paid or ate BEFORE the change keeps carrying that balance on their own
wallet, while ``SettlementSerializer`` refuses to record any transfer naming a dependent. The
result is a debt the balances screen keeps offering and the API keeps rejecting: unpayable, and
un-hideable, for the rest of the trip.

The guard is the twin of ``assert_person_not_in_ledger`` (which refuses to REMOVE someone the
ledger still names) and of ``assert_alcohol_flag_removable``: free before the first recorded
expense, refused after it. Only the NULL -> payer direction is guarded — promoting a dependent
back to self-settling adds a wallet instead of taking one away, and nothing depends on its absence.
"""

import datetime
from decimal import Decimal

import pytest
from apps.expenses.services import create_expense, disable_expense, setup_trip
from apps.trips.models import Person, Trip
from apps.trips.services import PAYER_IN_LEDGER

from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


# --------------------------------------------------------------------------- #
# Helpers — the finding's own cast: Женя (payer), Галя (via Женя), Solo (payer).
# --------------------------------------------------------------------------- #
def _cast(owner):
    result = setup_trip(
        actor=owner,
        name="Greek Island",
        currency="EUR",
        participants=[
            {"display_name": "Женя"},
            {"display_name": "Галя", "settled_by_index": 0},
            {"display_name": "Solo"},
        ],
    )
    trip = Trip.objects.get(pk=result["trip"]["id"])
    persons = list(Person.objects.filter(trip=trip).order_by("id"))
    return trip, persons


def _dinner(trip, owner, persons, payer, *, total="90.00"):
    """One bill the whole cast ate, fronted by ``payer`` — freezes an overlay snapshot."""
    result, _created = create_expense(
        trip=trip,
        actor=owner,
        category=trip.categories.get(name="Еда"),
        date=TODAY,
        total=Decimal(total),
        title="",
        participations=[{"person": p.id, "ate": True, "drank": False} for p in persons],
        alcohol=[],
        payments=[{"payer": payer.id, "amount": Decimal(total)}],
    )
    return result


# --------------------------------------------------------------------------- #
# The finding: the PATCH that creates the unpayable debt is refused
# --------------------------------------------------------------------------- #
def test_patch_settled_by_refused_once_the_ledger_names_the_payer(api_client):
    """Solo fronted a bill; re-pointing Solo at another wallet -> 400, nothing persisted."""
    owner = UserFactory()
    trip, persons = _cast(owner)
    zhenya, _galya, solo = persons
    _dinner(trip, owner, persons, payer=solo)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{solo.id}/", {"settled_by": zhenya.id}, format="json"
    )

    assert resp.status_code == 400, resp.content
    assert PAYER_IN_LEDGER in resp.content.decode()
    # The live graph is untouched — Solo still holds their own wallet.
    assert Person.objects.get(pk=solo.id).settled_by_id is None


def test_the_debt_stays_settleable_end_to_end(api_client):
    """The property the guard exists for: every edge the balances screen offers can be recorded.

    Before the guard this ran PATCH -> 200, and then the settlement the balances screen links to
    came back 400 «payer(s) [N] settle via someone else», with no other transfer able to close it
    either (the payer node the error suggests IS the debtor).
    """
    owner = UserFactory()
    trip, persons = _cast(owner)
    zhenya, _galya, solo = persons
    _dinner(trip, owner, persons, payer=solo)
    api_client.force_authenticate(user=owner)

    api_client.patch(f"/api/persons/{solo.id}/", {"settled_by": zhenya.id}, format="json")

    balances = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    assert balances["edges"], balances
    for edge in balances["edges"]:
        resp = api_client.post(
            "/api/settlements/",
            {
                "trip": trip.id,
                "from_payer": edge["debtor"],
                "to_payer": edge["creditor"],
                "amount": edge["amount"],
                "date": TODAY,
            },
            format="json",
        )
        assert resp.status_code == 201, (edge, resp.content)


def test_guard_also_fires_for_a_participant_who_never_paid(api_client):
    """Carrying a SHARE is enough — the frozen snapshot rolls it onto their own wallet."""
    owner = UserFactory()
    trip, persons = _cast(owner)
    zhenya, _galya, solo = persons
    _dinner(trip, owner, persons, payer=zhenya)  # Solo only ate
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{solo.id}/", {"settled_by": zhenya.id}, format="json"
    )

    assert resp.status_code == 400, resp.content


# --------------------------------------------------------------------------- #
# What the guard must NOT block — reconfiguration is still free where it is safe
# --------------------------------------------------------------------------- #
def test_patch_settled_by_still_free_for_someone_the_ledger_never_named(api_client):
    """A bill between the others leaves a latecomer's wallet freely re-pointable (TRIP-03)."""
    owner = UserFactory()
    trip, persons = _cast(owner)
    zhenya, galya, solo = persons
    _dinner(trip, owner, [zhenya, galya], payer=zhenya)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{solo.id}/", {"settled_by": zhenya.id}, format="json"
    )

    assert resp.status_code == 200, resp.content
    assert Person.objects.get(pk=solo.id).settled_by_id == zhenya.id


def test_promoting_a_dependent_back_to_self_settling_stays_free(api_client):
    """The reverse direction ADDS a wallet — no edge can become unpayable, so it is not guarded."""
    owner = UserFactory()
    trip, persons = _cast(owner)
    zhenya, galya, _solo = persons
    _dinner(trip, owner, persons, payer=zhenya)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/persons/{galya.id}/", {"settled_by": None}, format="json")

    assert resp.status_code == 200, resp.content
    assert Person.objects.get(pk=galya.id).settled_by_id is None


def test_rename_is_never_blocked_by_the_ledger(api_client):
    """A payer deep in the ledger can still be renamed — the guard is about wallets only."""
    owner = UserFactory()
    trip, persons = _cast(owner)
    _zhenya, _galya, solo = persons
    _dinner(trip, owner, persons, payer=solo)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/persons/{solo.id}/", {"display_name": "Соло"}, format="json")

    assert resp.status_code == 200, resp.content
    assert Person.objects.get(pk=solo.id).display_name == "Соло"


def test_a_soft_deleted_expense_does_not_lock_the_wallet(api_client):
    """ACTIVE ledger only — a tombstoned bill contributes no balance, so it may not lock config.

    Same tradeoff ``assert_person_not_in_ledger`` documents: refusing on a corrected-away expense
    would make the roster permanently unreconfigurable after any correction.
    """
    owner = UserFactory()
    trip, persons = _cast(owner)
    zhenya, _galya, solo = persons
    result = _dinner(trip, owner, persons, payer=solo)
    from apps.expenses.models import Expense

    disable_expense(
        expense=Expense.objects.get(pk=result["expense"]["id"]),
        actor=owner,
        reason="wrong bill, re-entered",
    )
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{solo.id}/", {"settled_by": zhenya.id}, format="json"
    )

    assert resp.status_code == 200, resp.content
