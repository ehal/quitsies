"""Shopping-list API matrix — lists, rows, the offline merge, presence, and trip isolation (Ф5).

Drives the REAL ``/api/shopping/`` surface through DRF's APIClient (thin view -> fat
``apps.shopping.services``). The checkout transaction has its own module
(``test_shopping_checkout.py``) because it is the one path that touches money.

Everything here is UNMARKED (sqlite-fast): these are correctness + isolation assertions and must
not be gated behind ``@pytest.mark.postgres`` (CLAUDE.md).
"""

from datetime import timedelta

import pytest
from apps.audit.models import AuditLogEntry
from apps.shopping.models import ListItem, ListPresence, ShoppingList
from apps.shopping.services import PRESENCE_WINDOW, add_items, create_list, set_item_checked
from apps.trips.models import Membership, Person
from apps.trips.services import create_trip
from django.utils import timezone

from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

LISTS = "/api/shopping/lists/"


# --------------------------------------------------------------------------- #
# Builders
# --------------------------------------------------------------------------- #
def _trip_for(owner, name="Greek Island"):
    """A trip whose owner is a member (create_trip writes the Membership every route gates on)."""
    return create_trip(name=name, created_by=owner)


def _list(trip, owner, name="Супермаркет", is_alcohol=False):
    return create_list(trip=trip, actor=owner, name=name, is_alcohol=is_alcohol)


def _rows(shopping_list, owner, *titles):
    return add_items(
        shopping_list=shopping_list,
        actor=owner,
        items=[{"title": t, "qty_text": "", "is_alcohol": False} for t in titles],
    )


# --------------------------------------------------------------------------- #
# Lists — create, browse, progress counts.
# --------------------------------------------------------------------------- #
def test_create_list_returns_the_card_shape(authenticated_client, user):
    trip = _trip_for(user)
    resp = authenticated_client.post(
        LISTS, {"trip": trip.id, "name": "Супермаркет", "is_alcohol": False}, format="json"
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["name"] == "Супермаркет"
    assert body["state"] == "active"
    assert (body["total_count"], body["open_count"]) == (0, 0)
    assert body["expense"] is None


def test_list_browse_reports_progress_per_list(authenticated_client, user):
    trip = _trip_for(user)
    shopping_list = _list(trip, user)
    items = _rows(shopping_list, user, "Оливки", "Хлеб", "Вода")
    set_item_checked(item=items[0], actor=user, is_checked=True)

    resp = authenticated_client.get(LISTS, {"trip": trip.id})
    assert resp.status_code == 200
    (card,) = resp.json()
    assert (card["total_count"], card["open_count"]) == (3, 2)


def test_browse_without_a_trip_is_a_404_not_an_unscoped_dump(authenticated_client, user):
    """A missing ``?trip=`` must never fall back to "every list you can see" (CR-02)."""
    _list(_trip_for(user), user)
    assert authenticated_client.get(LISTS).status_code == 404


def test_rename_and_alcohol_flag(authenticated_client, user):
    shopping_list = _list(_trip_for(user), user)
    resp = authenticated_client.patch(
        f"{LISTS}{shopping_list.id}/", {"name": "Рынок", "is_alcohol": True}, format="json"
    )
    assert resp.status_code == 200
    assert resp.json()["name"] == "Рынок"
    shopping_list.refresh_from_db()
    assert shopping_list.is_alcohol is True


def test_delete_is_an_audited_soft_delete_and_needs_a_reason(authenticated_client, user):
    shopping_list = _list(_trip_for(user), user)

    blank = authenticated_client.delete(f"{LISTS}{shopping_list.id}/", {}, format="json")
    assert blank.status_code == 400
    assert blank.json()["code"] == "REASON_REQUIRED"

    ok = authenticated_client.delete(
        f"{LISTS}{shopping_list.id}/", {"reason": "дубль"}, format="json"
    )
    assert ok.status_code == 204
    # The row still EXISTS (soft delete), it is just gone from the active manager.
    assert not ShoppingList.objects.filter(pk=shopping_list.pk).exists()
    assert ShoppingList.all_objects.get(pk=shopping_list.pk).status == "disabled"


# --------------------------------------------------------------------------- #
# Items — bulk add, the alcohol default, the tick.
# --------------------------------------------------------------------------- #
def test_bulk_add_creates_one_row_per_line(authenticated_client, user):
    shopping_list = _list(_trip_for(user), user)
    resp = authenticated_client.post(
        f"{LISTS}{shopping_list.id}/items/",
        {
            "items": [
                {"title": "Молоко", "qty_text": "×2"},
                {"title": "Помидоры", "qty_text": "1 кг"},
                {"title": "Вино белое", "qty_text": "", "is_alcohol": True},
            ]
        },
        format="json",
    )
    assert resp.status_code == 201
    body = resp.json()
    assert [row["title"] for row in body] == ["Молоко", "Помидоры", "Вино белое"]
    assert [row["qty_text"] for row in body] == ["×2", "1 кг", ""]
    assert [row["is_alcohol"] for row in body] == [False, False, True]


def test_items_inherit_the_lists_alcohol_default_but_an_explicit_false_wins(
    authenticated_client, user
):
    """«Винный магазин»: alcohol by default, and the flag is still removable per row."""
    shopping_list = _list(_trip_for(user), user, name="Винный магазин", is_alcohol=True)
    resp = authenticated_client.post(
        f"{LISTS}{shopping_list.id}/items/",
        {"items": [{"title": "Узо"}, {"title": "Вода", "is_alcohol": False}]},
        format="json",
    )
    assert resp.status_code == 201
    assert [row["is_alcohol"] for row in resp.json()] == [True, False]


def test_bulk_add_rejects_an_empty_batch(authenticated_client, user):
    shopping_list = _list(_trip_for(user), user)
    resp = authenticated_client.post(
        f"{LISTS}{shopping_list.id}/items/", {"items": []}, format="json"
    )
    assert resp.status_code == 400


def test_bulk_add_is_capped(authenticated_client, user):
    """A quick-add box is not an insert endpoint for a hundred thousand rows."""
    from apps.shopping.serializers import MAX_BULK_ITEMS

    shopping_list = _list(_trip_for(user), user)
    too_many = [{"title": f"пункт {i}"} for i in range(MAX_BULK_ITEMS + 1)]
    assert (
        authenticated_client.post(
            f"{LISTS}{shopping_list.id}/items/", {"items": too_many}, format="json"
        ).status_code
        == 400
    )
    assert ListItem.objects.filter(shopping_list=shopping_list).count() == 0


def test_tick_records_who_and_untick_clears_it(authenticated_client, user):
    trip = _trip_for(user)
    me = Person.objects.create(trip=trip, display_name="Женя", user=user)
    (item,) = _rows(_list(trip, user), user, "Хлеб")

    ticked = authenticated_client.patch(
        f"/api/shopping/items/{item.id}/", {"is_checked": True}, format="json"
    ).json()
    assert ticked["is_checked"] is True
    assert ticked["checked_by_person"] == me.id
    assert ticked["checked_at"] is not None

    unticked = authenticated_client.patch(
        f"/api/shopping/items/{item.id}/", {"is_checked": False}, format="json"
    ).json()
    assert unticked["is_checked"] is False
    assert unticked["checked_by_person"] is None
    assert unticked["checked_at"] is None


def test_item_delete_is_a_soft_delete_with_a_reason(authenticated_client, user):
    (item,) = _rows(_list(_trip_for(user), user), user, "Хлеб")
    resp = authenticated_client.delete(
        f"/api/shopping/items/{item.id}/", {"reason": "передумали"}, format="json"
    )
    assert resp.status_code == 204
    assert not ListItem.objects.filter(pk=item.pk).exists()
    assert ListItem.all_objects.get(pk=item.pk).status == "disabled"


# --------------------------------------------------------------------------- #
# Last-write-wins — the offline queue's contract.
# --------------------------------------------------------------------------- #
def test_a_stale_queued_tick_loses_to_the_newer_stored_state(authenticated_client, user):
    """A tick made offline at T-1 must NOT overwrite an untick the group made at T."""
    other = UserFactory()
    trip = _trip_for(user)
    Membership.objects.create(user=other, trip=trip)
    them = Person.objects.create(trip=trip, display_name="Толя", user=other)
    (item,) = _rows(_list(trip, user), user, "Хлеб")

    # The newer, already-committed fact: someone else ticked it just now.
    set_item_checked(item=item, actor=other, is_checked=True)
    item.refresh_from_db()
    winner_at = item.state_at

    # The queued mutation, stamped BEFORE that, finally reaches the server.
    stale = (winner_at - timedelta(minutes=5)).isoformat()
    resp = authenticated_client.patch(
        f"/api/shopping/items/{item.id}/",
        {"is_checked": False, "state_at": stale},
        format="json",
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["is_checked"] is True, "the stale offline write must not win"
    assert body["checked_by_person"] == them.id, "authorship stays with the winning tick"


def test_a_newer_queued_tick_wins_and_takes_authorship(authenticated_client, user):
    other = UserFactory()
    trip = _trip_for(user)
    Membership.objects.create(user=other, trip=trip)
    me = Person.objects.create(trip=trip, display_name="Женя", user=user)
    Person.objects.create(trip=trip, display_name="Толя", user=other)
    (item,) = _rows(_list(trip, user), user, "Хлеб")

    set_item_checked(item=item, actor=other, is_checked=True)
    item.refresh_from_db()

    newer = (item.state_at + timedelta(seconds=1)).isoformat()
    body = authenticated_client.patch(
        f"/api/shopping/items/{item.id}/",
        {"is_checked": False, "state_at": newer},
        format="json",
    ).json()
    assert body["is_checked"] is False
    assert body["checked_by_person"] is None
    assert body["checked_by_person"] != me.id


def test_a_client_clock_from_the_future_cannot_win_every_future_race(user):
    """A phone whose clock is a day fast would otherwise own the item forever."""
    trip = _trip_for(user)
    (item,) = _rows(_list(trip, user), user, "Хлеб")
    far_future = timezone.now() + timedelta(days=1)

    set_item_checked(item=item, actor=user, is_checked=True, state_at=far_future)
    item.refresh_from_db()
    assert item.state_at <= timezone.now()


def test_state_at_without_is_checked_is_rejected(authenticated_client, user):
    (item,) = _rows(_list(_trip_for(user), user), user, "Хлеб")
    resp = authenticated_client.patch(
        f"/api/shopping/items/{item.id}/",
        {"state_at": timezone.now().isoformat()},
        format="json",
    )
    assert resp.status_code == 400


def test_a_redelivered_queue_entry_does_not_steal_authorship(user):
    """The same tick arriving twice must not re-stamp the row with the second sender."""
    other = UserFactory()
    trip = _trip_for(user)
    Membership.objects.create(user=other, trip=trip)
    them = Person.objects.create(trip=trip, display_name="Толя", user=other)
    Person.objects.create(trip=trip, display_name="Женя", user=user)
    (item,) = _rows(_list(trip, user), user, "Хлеб")

    set_item_checked(item=item, actor=other, is_checked=True)
    item.refresh_from_db()
    first_at = item.state_at

    set_item_checked(item=item, actor=user, is_checked=True)  # same state, different actor
    item.refresh_from_db()
    assert item.checked_by_person_id == them.id
    assert item.state_at == first_at


def test_a_collapsed_untick_is_not_undone_by_an_older_tick_arriving_later(user):
    """LWW is decided by the MOMENT OF THE TAP, not by whose phone reconnected first.

    The offline queue COLLAPSES «tick, then untick» on one row into a single mutation carrying the
    LATE stamp and the LATE state, so that mutation can land on a row that is already unticked. It
    is a no-op for the STATE — but not for the CLOCK: the person tapped in the present, and a tick
    someone else made EARLIER must not win by arriving afterwards.
    """
    other = UserFactory()
    trip = _trip_for(user)
    Membership.objects.create(user=other, trip=trip)
    Person.objects.create(trip=trip, display_name="Вика", user=other)
    Person.objects.create(trip=trip, display_name="Толя", user=user)
    (item,) = _rows(_list(trip, user), user, "Молоко")
    # The row was last touched long before either of them reached the shelf.
    ListItem.objects.filter(pk=item.pk).update(state_at=timezone.now() - timedelta(minutes=10))
    item.refresh_from_db()

    tolya_at = timezone.now() - timedelta(minutes=2)  # «12:03 — передумал, снимаю»
    set_item_checked(item=item, actor=user, is_checked=False, state_at=tolya_at)
    item.refresh_from_db()
    assert item.state_at == tolya_at

    vika_at = timezone.now() - timedelta(minutes=4)  # «12:02» — tapped EARLIER, delivered LATER
    set_item_checked(item=item, actor=other, is_checked=True, state_at=vika_at)
    item.refresh_from_db()
    assert item.is_checked is False
    assert item.checked_by_person_id is None


def test_a_no_op_tick_moves_the_clock_but_leaves_authorship_with_the_first_tapper(user):
    """Two people tick the same row: the second tick changes nothing visible — except the clock.

    Whoever ticked FIRST keeps the avatar (a re-delivered queue entry must not steal authorship),
    while the clock follows the LAST tap — otherwise an untick made BETWEEN the two ticks comes
    back and wins.
    """
    vika_user, zhenya_user = UserFactory(), UserFactory()
    trip = _trip_for(user)
    Membership.objects.create(user=vika_user, trip=trip)
    Membership.objects.create(user=zhenya_user, trip=trip)
    vika = Person.objects.create(trip=trip, display_name="Вика", user=vika_user)
    Person.objects.create(trip=trip, display_name="Женя", user=zhenya_user)
    Person.objects.create(trip=trip, display_name="Толя", user=user)
    (item,) = _rows(_list(trip, user), user, "Молоко")
    ListItem.objects.filter(pk=item.pk).update(state_at=timezone.now() - timedelta(minutes=10))
    item.refresh_from_db()

    now = timezone.now()
    set_item_checked(
        item=item, actor=vika_user, is_checked=True, state_at=now - timedelta(minutes=4)
    )
    # The same state, tapped later by someone else — a no-op for the row's state.
    set_item_checked(item=item, actor=user, is_checked=True, state_at=now - timedelta(minutes=2))
    item.refresh_from_db()
    assert item.checked_by_person_id == vika.id
    assert item.state_at == now - timedelta(minutes=2)

    # An untick made BETWEEN the two ticks arrives last and must be dropped.
    set_item_checked(
        item=item, actor=zhenya_user, is_checked=False, state_at=now - timedelta(minutes=3)
    )
    item.refresh_from_db()
    assert item.is_checked is True
    assert item.checked_by_person_id == vika.id


# --------------------------------------------------------------------------- #
# The 2-second poll: ETag / 304.
# --------------------------------------------------------------------------- #
def test_detail_carries_an_etag_and_an_unchanged_list_is_a_304(authenticated_client, user):
    shopping_list = _list(_trip_for(user), user)
    _rows(shopping_list, user, "Оливки")

    first = authenticated_client.get(f"{LISTS}{shopping_list.id}/")
    assert first.status_code == 200
    etag = first["ETag"]
    assert etag

    again = authenticated_client.get(f"{LISTS}{shopping_list.id}/", HTTP_IF_NONE_MATCH=etag)
    assert again.status_code == 304
    assert again.content == b""


def test_the_etag_changes_when_a_row_changes(authenticated_client, user):
    shopping_list = _list(_trip_for(user), user)
    (item,) = _rows(shopping_list, user, "Оливки")
    etag = authenticated_client.get(f"{LISTS}{shopping_list.id}/")["ETag"]

    set_item_checked(item=item, actor=user, is_checked=True)

    resp = authenticated_client.get(f"{LISTS}{shopping_list.id}/", HTTP_IF_NONE_MATCH=etag)
    assert resp.status_code == 200
    assert resp.json()["items"][0]["is_checked"] is True


# --------------------------------------------------------------------------- #
# Presence.
# --------------------------------------------------------------------------- #
def test_presence_shows_the_others_and_never_the_viewer(authenticated_client, user):
    other = UserFactory()
    trip = _trip_for(user)
    Membership.objects.create(user=other, trip=trip)
    Person.objects.create(trip=trip, display_name="Женя", user=user)
    them = Person.objects.create(trip=trip, display_name="Толя", user=other)
    shopping_list = _list(trip, user)

    ListPresence.objects.create(
        shopping_list=shopping_list, user=other, person=them, last_seen_at=timezone.now()
    )
    resp = authenticated_client.post(f"{LISTS}{shopping_list.id}/presence/", {}, format="json")
    assert resp.status_code == 200
    assert resp.json()["present"] == [them.id]

    # ... and the viewer's own beat, just recorded by that POST, is not echoed back at them.
    detail = authenticated_client.get(f"{LISTS}{shopping_list.id}/").json()
    assert detail["present"] == [them.id]


def test_a_stale_heartbeat_drops_out_of_presence(authenticated_client, user):
    other = UserFactory()
    trip = _trip_for(user)
    Membership.objects.create(user=other, trip=trip)
    them = Person.objects.create(trip=trip, display_name="Толя", user=other)
    shopping_list = _list(trip, user)

    ListPresence.objects.create(
        shopping_list=shopping_list,
        user=other,
        person=them,
        last_seen_at=timezone.now() - PRESENCE_WINDOW - timedelta(seconds=5),
    )
    assert authenticated_client.get(f"{LISTS}{shopping_list.id}/").json()["present"] == []


# --------------------------------------------------------------------------- #
# Trip isolation (the IDOR spine).
# --------------------------------------------------------------------------- #
def test_a_stranger_sees_no_lists_and_cannot_open_one(api_client, user):
    trip = _trip_for(user)
    shopping_list = _list(trip, user)
    (item,) = _rows(shopping_list, user, "Оливки")

    stranger = UserFactory()
    api_client.force_authenticate(user=stranger)

    assert api_client.get(LISTS, {"trip": trip.id}).status_code == 404
    assert api_client.get(f"{LISTS}{shopping_list.id}/").status_code == 404
    assert (
        api_client.patch(
            f"/api/shopping/items/{item.id}/", {"is_checked": True}, format="json"
        ).status_code
        == 404
    )
    assert (
        api_client.post(
            f"{LISTS}{shopping_list.id}/items/",
            {"items": [{"title": "хак"}]},
            format="json",
        ).status_code
        == 404
    )


def test_unauthenticated_is_401(api_client, user):
    shopping_list = _list(_trip_for(user), user)
    assert api_client.get(f"{LISTS}{shopping_list.id}/").status_code == 401


def test_any_member_can_add_and_tick_not_just_the_owner(api_client, user):
    trip = _trip_for(user)
    member = UserFactory()
    Membership.objects.create(user=member, trip=trip)
    shopping_list = _list(trip, user)
    api_client.force_authenticate(user=member)

    added = api_client.post(
        f"{LISTS}{shopping_list.id}/items/", {"items": [{"title": "Фета"}]}, format="json"
    )
    assert added.status_code == 201
    item_id = added.json()[0]["id"]
    assert (
        api_client.patch(
            f"/api/shopping/items/{item_id}/", {"is_checked": True}, format="json"
        ).status_code
        == 200
    )


# --------------------------------------------------------------------------- #
# Editing somebody else's row (round-3 finding 9).
# --------------------------------------------------------------------------- #
def test_editing_a_row_leaves_an_audit_trail(api_client, user):
    """A rewritten row is an accountable change, and Ф5's audit narrowing never covered it.

    Ticking a box is deliberately not audited (a six-person trip taps hundreds of them a week and
    the row itself records who ticked). REWRITING the text is a different act: «Вино · 3 бут»
    becomes «Вода · 1 бут» and nothing anywhere says it ever said the first thing.
    """
    trip = _trip_for(user)
    tolya_user = UserFactory()
    Membership.objects.create(user=tolya_user, trip=trip)
    Person.objects.create(trip=trip, display_name="Толя", user=tolya_user)
    Person.objects.create(trip=trip, display_name="Женя", user=user)

    shopping_list = _list(trip, tolya_user)
    (item,) = add_items(
        shopping_list=shopping_list,
        actor=tolya_user,
        items=[{"title": "Вино", "qty_text": "3 бут", "is_alcohol": True}],
    )

    api_client.force_authenticate(user=user)
    resp = api_client.patch(
        f"/api/shopping/items/{item.id}/",
        {"title": "Вода", "qty_text": "1 бут", "is_alcohol": False},
        format="json",
    )
    assert resp.status_code == 200

    entry = AuditLogEntry.objects.get(target_type="shopping.listitem", target_id=item.pk)
    assert entry.action == "edit"
    assert entry.actor_id == user.id
    assert entry.reason.strip()
    assert entry.before["title"] == "Вино"
    assert entry.before["qty_text"] == "3 бут"
    assert entry.after["title"] == "Вода"
    assert entry.after["qty_text"] == "1 бут"


def test_a_rewrite_keeps_the_first_author_and_names_the_editor(api_client, user):
    """Толя added the row, Женя rewrote it — and BOTH names survive on the row itself.

    The product-wide rule, already carried by ``Payment.payer`` + ``Payment.recorded_by``: the
    first author of a record stays visible forever, and whoever edited it is a SECOND fact rather
    than a replacement. This surface used to move ``added_by``/``added_by_person`` onto the editor,
    which fixed one misattribution by committing its mirror image — «Вода · 1 бут» stopped wearing
    Толя's face by erasing Толя, who really did put the line on the list.

    Both halves are asserted here on purpose: the author SURVIVED, and the editor is NAMED. Either
    one alone passes for the wrong reason — a row that simply never records an editor keeps its
    author too, and that is not the rule.
    """
    trip = _trip_for(user)
    tolya_user = UserFactory()
    Membership.objects.create(user=tolya_user, trip=trip)
    tolya = Person.objects.create(trip=trip, display_name="Толя", user=tolya_user)
    zhenya = Person.objects.create(trip=trip, display_name="Женя", user=user)

    (item,) = add_items(
        shopping_list=_list(trip, tolya_user),
        actor=tolya_user,
        items=[{"title": "Вино", "qty_text": "3 бут", "is_alcohol": True}],
    )

    api_client.force_authenticate(user=user)
    resp = api_client.patch(
        f"/api/shopping/items/{item.id}/",
        {"title": "Вода", "qty_text": "1 бут", "is_alcohol": False},
        format="json",
    )
    assert resp.status_code == 200

    body = resp.json()
    assert body["added_by_person"] == tolya.id, "the first author must survive a stranger's edit"
    assert body["edited_by_person"] == zhenya.id, "and the editor must be named, not hidden"

    item.refresh_from_db()
    assert item.added_by_id == tolya_user.id
    assert item.edited_by_id == user.id


def test_an_untouched_row_names_no_editor(api_client, user):
    """NULL means «nobody has rewritten this», which is the state of almost every row.

    The column is a recorded fact or nothing — never the author repeated back as though the row
    had been edited by the person who wrote it.
    """
    trip = _trip_for(user)
    tolya = Person.objects.create(trip=trip, display_name="Толя", user=user)
    (item,) = _rows(_list(trip, user), user, "Хлеб")

    api_client.force_authenticate(user=user)
    resp = api_client.get(f"/api/shopping/lists/{item.shopping_list_id}/")
    assert resp.status_code == 200
    (row,) = resp.json()["items"]
    assert row["added_by_person"] == tolya.id
    assert row["edited_by_person"] is None


def test_a_no_op_edit_writes_nothing_and_moves_no_face(api_client, user):
    """The log stays readable: a PATCH that changes nothing is not a change."""
    trip = _trip_for(user)
    tolya_user = UserFactory()
    Membership.objects.create(user=tolya_user, trip=trip)
    tolya = Person.objects.create(trip=trip, display_name="Толя", user=tolya_user)
    Person.objects.create(trip=trip, display_name="Женя", user=user)

    (item,) = add_items(
        shopping_list=_list(trip, tolya_user),
        actor=tolya_user,
        items=[{"title": "Вино", "qty_text": "3 бут", "is_alcohol": True}],
    )

    api_client.force_authenticate(user=user)
    resp = api_client.patch(
        f"/api/shopping/items/{item.id}/", {"title": "Вино"}, format="json"
    )
    assert resp.status_code == 200
    assert resp.json()["added_by_person"] == tolya.id
    # ... and no editor either: nobody rewrote anything, so there is nothing to record.
    assert resp.json()["edited_by_person"] is None
    assert not AuditLogEntry.objects.filter(target_type="shopping.listitem").exists()


def test_ticking_a_box_is_still_not_audited(api_client, user):
    """The narrowing that Ф5 chose on purpose survives the fix — only CONTENT edits are audited."""
    trip = _trip_for(user)
    Person.objects.create(trip=trip, display_name="Женя", user=user)
    (item,) = _rows(_list(trip, user), user, "Хлеб")

    api_client.force_authenticate(user=user)
    assert (
        api_client.patch(
            f"/api/shopping/items/{item.id}/", {"is_checked": True}, format="json"
        ).status_code
        == 200
    )
    assert not AuditLogEntry.objects.filter(target_type="shopping.listitem").exists()
