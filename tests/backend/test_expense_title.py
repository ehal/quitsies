"""Executable spec for the expense title (UX-08) — the field that makes history navigable.

Every history row previously read «Еда · 2026-08-20 · €120.00» and nothing else, so after a week
of a 6-person trip there was no way to find "that dinner at the taverna", no way to tell two
identical-looking rows apart, and a duplicate entry was invisible. The title is deliberately:

  * OPTIONAL — a nameless bill is a legitimate choice, and the field had to be additive so no
    existing client, payload or row breaks;
  * always a STRING on the wire, never null, so no client needs a branch for "unnamed";
  * trimmed, so whitespace does not masquerade as a name;
  * carried through the composite CREATE, the EDIT, and both read shapes (list + detail), because
    a title that survives creation but is silently dropped on the first edit is worse than none.

ALL assertions are UNMARKED (sqlite-fast) per the CLAUDE.md rule.
"""

import datetime

import pytest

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


def test_title_round_trips_through_create(api_client):
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/expenses/",
        _payload(trip, category, a, b, title="Таверна у порта"),
        format="json",
    )

    assert resp.status_code == 201, resp.content
    assert resp.json()["expense"]["title"] == "Таверна у порта"
    assert Expense.objects.get(pk=resp.json()["expense"]["id"]).title == "Таверна у порта"


def test_title_is_optional_and_defaults_to_an_empty_string(api_client):
    """Additive: a payload from before this field still works, and reads back as "" not null."""
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post("/api/expenses/", _payload(trip, category, a, b), format="json")

    assert resp.status_code == 201, resp.content
    assert resp.json()["expense"]["title"] == ""


def test_title_is_trimmed(api_client):
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/expenses/", _payload(trip, category, a, b, title="  Паром  "), format="json"
    )

    assert resp.json()["expense"]["title"] == "Паром"


def test_an_overlong_title_is_a_clean_400(api_client):
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/expenses/", _payload(trip, category, a, b, title="x" * 121), format="json"
    )

    assert resp.status_code == 400, resp.content
    assert "title" in resp.json()


def test_the_list_row_carries_the_title(api_client):
    """The history list is the whole point — the label must be on the ROW, not only the detail."""
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)
    api_client.post(
        "/api/expenses/", _payload(trip, category, a, b, title="Ужин в таверне"), format="json"
    )

    listed = api_client.get(f"/api/expenses/?trip={trip.id}")

    assert listed.status_code == 200, listed.content
    rows = listed.json()["results"]
    assert [row["title"] for row in rows] == ["Ужин в таверне"]


def test_editing_can_rename_and_can_clear(api_client):
    """A title that survives creation but is dropped on the first edit is worse than none."""
    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)
    created = api_client.post(
        "/api/expenses/", _payload(trip, category, a, b, title="Ужин"), format="json"
    )
    expense_id = created.json()["expense"]["id"]

    renamed = api_client.put(
        f"/api/expenses/{expense_id}/",
        _payload(trip, category, a, b, title="Ужин в таверне", reason="уточнил название"),
        format="json",
    )
    assert renamed.status_code == 200, renamed.content
    assert renamed.json()["expense"]["title"] == "Ужин в таверне"

    cleared = api_client.put(
        f"/api/expenses/{expense_id}/",
        _payload(trip, category, a, b, reason="убрал название"),
        format="json",
    )
    assert cleared.status_code == 200, cleared.content
    assert cleared.json()["expense"]["title"] == ""
    assert Expense.objects.get(pk=expense_id).title == ""


def test_the_title_change_is_captured_in_the_audit_snapshots(api_client):
    """The before/after snapshots must show the rename, or the audit log understates the edit."""
    from apps.audit.models import AuditLogEntry

    owner = UserFactory()
    trip, category, a, b = _trip_with_roster(owner)
    api_client.force_authenticate(user=owner)
    created = api_client.post(
        "/api/expenses/", _payload(trip, category, a, b, title="Ужин"), format="json"
    )
    expense_id = created.json()["expense"]["id"]

    api_client.put(
        f"/api/expenses/{expense_id}/",
        _payload(trip, category, a, b, title="Ужин в таверне", reason="уточнил название"),
        format="json",
    )

    edit = AuditLogEntry.objects.filter(
        trip=trip, target_type="expenses.expense", target_id=expense_id, action="edit"
    ).latest("created_at")
    assert edit.before["title"] == "Ужин"
    assert edit.after["title"] == "Ужин в таверне"
