"""Shopping-list services — the only place shopping rows are written (Ф5).

Follows the project's "thin views -> fat services" split: the viewset resolves the scoped
trip/list, the serializer validates shape + same-trip ids, and everything here does the writes,
the last-write-wins merge, and the checkout transaction.

THIS MODULE COMPUTES NO MONEY. The checkout hands the receipt total straight to
``apps.expenses.services.create_expense`` — the single ORM<->engine bridge — and never adds,
divides or rounds an amount itself. That is why it may import ``apps.expenses.services`` (a
service calling a service) while the import-linter contract still holds: the engine keeps exactly
one importer.

WHY THE CHECKOUT IS ONE TRANSACTION: it creates an expense, freezes the bought items onto it as
the bill's composition, moves what was not bought into a fresh list, and archives the old one.
Half of that is a lie in every direction — an expense with no composition, a list archived with
no expense, leftovers that exist twice or not at all. So it is one ``transaction.atomic`` block
and a rejection persists nothing.
"""

from datetime import timedelta

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.audit.services import disable, serialize_snapshot, write_audit
from apps.expenses.models import Expense
# The checkout owes its caller a body describing the world AFTER the whole transaction, and
# ``serialize_expense_result`` is the single place that shape is built; rebuilding it here would
# be a second answer free to drift from the card's.
from apps.expenses.services import create_expense, serialize_expense_result
from apps.trips.services import CATEGORY_NAME_TAKEN, create_category, update_category
from domain.errors import DomainValidationError

from .models import ListItem, ListPresence, ShoppingList

# --------------------------------------------------------------------------- #
# Service-level rejection codes (mapped to HTTP by the views / global handler). #
# --------------------------------------------------------------------------- #

#: The list has already been checked out (or archived by hand). A second checkout would mint a
#: DUPLICATE expense for the same receipt, so it is a CONFLICT (409), not a bad request — and the
#: detail names the expense that already exists so the client can offer to open it.
LIST_ALREADY_ARCHIVED = "SHOPPING_LIST_ALREADY_ARCHIVED"

#: ``item_ids`` named a row that is not on this list (or is soft-deleted). Refusing beats silently
#: dropping it: the caller believes it bought something the composition would then not show.
ITEM_NOT_IN_LIST = "SHOPPING_ITEM_NOT_IN_LIST"

#: A checkout with nothing bought. There is no receipt to record, and archiving the list would
#: bury every item behind an expense of €0 that means nothing.
CHECKOUT_NO_ITEMS = "SHOPPING_CHECKOUT_NO_ITEMS"

#: Writing to an archived list. An archived list is the frozen composition of a created expense;
#: adding to it (or re-ticking it) would rewrite what a bill says it contained.
LIST_ARCHIVED_READONLY = "SHOPPING_LIST_ARCHIVED_READONLY"

#: The named payer is not a participant of this trip. The HTTP surface rejects this in the
#: serializer; the code exists so a direct service call cannot mint an expense paid by nobody.
PAYER_NOT_IN_TRIP = "SHOPPING_PAYER_NOT_IN_TRIP"

#: The list was soft-deleted between the view resolving it and the checkout taking its lock. A
#: hair-thin window, but the alternative to naming it is an unhandled DoesNotExist -> 500.
LIST_GONE = "SHOPPING_LIST_GONE"

#: The category a store checkout must file under. Resolved (or created) per trip at checkout time.
STORE_CATEGORY_NAME = "Магазин"

#: How long a heartbeat counts as "in the list". Three missed 15s beats — long enough that a phone
#: waking from a lock screen does not blink out of the presence line, short enough that someone who
#: put the phone away stops claiming to be at the shelf.
PRESENCE_WINDOW = timedelta(seconds=45)


# --------------------------------------------------------------------------- #
# Person resolution (the display half of "who added / who ticked").
# --------------------------------------------------------------------------- #
def person_for(trip, user):
    """The trip participant this user has claimed, or ``None``.

    Nullable on purpose: an invitee who has not pressed «Это я» yet is a real member with no
    Person, and their row must render without an avatar rather than with someone else's.
    """
    if user is None or not getattr(user, "is_authenticated", False):
        return None
    return trip.persons.filter(user=user).first()


# --------------------------------------------------------------------------- #
# Lists.
# --------------------------------------------------------------------------- #
@transaction.atomic
def create_list(*, trip, actor, name, is_alcohol=False):
    """Create a list + its ``create`` audit row (creating a list is a deliberate, named act)."""
    shopping_list = ShoppingList.objects.create(
        trip=trip, name=name, is_alcohol=is_alcohol, created_by=actor
    )
    write_audit(
        trip=trip,
        actor=actor,
        action="create",
        target=shopping_list,
        before=None,
        after=serialize_snapshot(shopping_list),
        reason="",
    )
    return shopping_list


@transaction.atomic
def update_list(*, shopping_list, actor, name=None, is_alcohol=None):
    """Rename a list / flip its alcohol default. Nothing is written when nothing changes."""
    _assert_writable(shopping_list)
    changed = []
    if name is not None and name != shopping_list.name:
        shopping_list.name = name
        changed.append("name")
    if is_alcohol is not None and is_alcohol != shopping_list.is_alcohol:
        shopping_list.is_alcohol = is_alcohol
        changed.append("is_alcohol")
    if not changed:
        return shopping_list
    shopping_list.save(update_fields=[*changed, "updated_at"])
    return shopping_list


def disable_list(*, shopping_list, actor, reason):
    """Soft-delete a list (audited, reason required). Its items stay, hidden with it.

    REFUSED on an archived list, exactly like every other write here. That is not symmetry for its
    own sake: an archived list IS the frozen composition of a created expense, and the «Что купили»
    panel reads its rows LIVE through the ACTIVE-only manager
    (``expenses.services._serialize_shopping_composition``). So a soft-delete does not merely hide
    a list — it removes the composition from a bill that still points at it, which is the one
    outcome the freeze exists to prevent. Without this line the freeze had a door: the three writes
    below answer «cannot change» while DELETE quietly took the whole thing away.
    """
    _assert_writable(shopping_list)
    return disable(shopping_list, actor=actor, reason=reason)


def _assert_writable(shopping_list):
    """Refuse a write to an archived list — it is the frozen composition of a created expense."""
    if shopping_list.is_archived:
        raise DomainValidationError(
            LIST_ARCHIVED_READONLY,
            "this list is archived; it records what an expense contained and cannot change.",
        )


# --------------------------------------------------------------------------- #
# Items.
# --------------------------------------------------------------------------- #
@transaction.atomic
def add_items(*, shopping_list, actor, items):
    """Append rows to a list. ``items`` = ``[{title, qty_text, is_alcohol}, ...]``.

    Bulk by design: the quick-add box is "one line = one item", and a pasted list of eight things
    is ONE action to the person typing it. Not audited (see the models docstring); the row itself
    records who added it.
    """
    _assert_writable(shopping_list)
    now = timezone.now()
    person = person_for(shopping_list.trip, actor)
    created = [
        ListItem.objects.create(
            shopping_list=shopping_list,
            trip=shopping_list.trip,
            title=row["title"],
            qty_text=row.get("qty_text", "") or "",
            # A list tagged «алкоголь» makes its items alcohol by default; an explicit False on the
            # row still wins, because the design lets a person un-flag a single line.
            is_alcohol=bool(row.get("is_alcohol", shopping_list.is_alcohol)),
            added_by=actor,
            added_by_person=person,
            is_checked=False,
            state_at=now,
        )
        for row in items
    ]
    shopping_list.touch()
    return created


@transaction.atomic
def set_item_checked(*, item, actor, is_checked, state_at=None):
    """Tick / untick an item, resolving concurrent writes LAST-WRITE-WINS.

    ``state_at`` is the CLIENT's timestamp for the change, sent by the offline queue when a tick
    made on a plane finally reaches the server. The stored row already carries the clock of its own
    last change, so:

      * a mutation NEWER than the stored state applies (and its author becomes ``checked_by``);
      * a mutation OLDER OR EQUAL is DROPPED and the stored row is returned unchanged.

    Equal timestamps keep the stored row deliberately: two ticks a millisecond-collision apart must
    resolve the same way on every replay, and "the one already committed" is the only tie-break
    that does not depend on arrival order.

    A NO-OP (the state already matches) keeps AUTHORSHIP where it is — a re-delivered queue entry
    must not steal a tick someone else already made — but still advances ``state_at`` when the
    caller sent an explicit, NEWER client clock. Freezing the clock on a no-op breaks the very rule
    this function exists to enforce: the queue collapses «tick, then untick» on one row into ONE
    mutation carrying the LATE stamp, so that mutation routinely lands on a row that already holds
    the requested state. Leave the clock in the past and a tick tapped EARLIER, delivered LATER,
    passes the staleness check and wins — the outcome would then depend on whose phone reconnected
    first, which is exactly what the timestamps are for.
    """
    _assert_writable(item.shopping_list)
    now = timezone.now()
    # A client clock that is ahead of the server's would win every future race, so it is capped at
    # "now": the offline queue may only claim a moment in the PAST.
    effective_at = min(state_at, now) if state_at is not None else now

    if state_at is not None and item.state_at is not None and effective_at <= item.state_at:
        return item  # stale queued write — the stored state is newer and wins.
    if item.is_checked == is_checked:
        # Already in the requested state: authorship stays put, the clock moves. Only an EXPLICIT
        # client stamp advances it — a live tap (``state_at=None``) carries no evidence that the
        # user acted after the stored change, and re-stamping the row from ``now`` on every
        # re-delivery is what would steal the tick.
        if state_at is not None and (item.state_at is None or effective_at > item.state_at):
            item.state_at = effective_at
            item.save(update_fields=["state_at"])
        return item

    person = person_for(item.trip, actor)
    item.is_checked = is_checked
    item.state_at = effective_at
    if is_checked:
        item.checked_by = actor
        item.checked_by_person = person
        item.checked_at = effective_at
    else:
        item.checked_by = None
        item.checked_by_person = None
        item.checked_at = None
    item.save(
        update_fields=[
            "is_checked",
            "state_at",
            "checked_by",
            "checked_by_person",
            "checked_at",
        ]
    )
    item.shopping_list.touch()
    return item


@transaction.atomic
def update_item(*, item, actor, title=None, qty_text=None, is_alcohol=None):
    """Edit a row's text / quantity / alcohol flag. Nothing written when nothing changes.

    AUDITED, and the ONE write on this surface that is — which is not a hole in the Ф5 narrowing
    but the case that narrowing never covered. Ticking a box stays unaudited on purpose (a
    six-person trip taps hundreds a week, and the row itself records whose tick won); REWRITING a
    row is a different act. «Вино · 3 бут» becoming «Вода · 1 бут» is a claim about what the group
    agreed to buy, made over somebody else's line, and an unlogged one is unanswerable.

    THE FIRST AUTHOR IS NOT OVERWRITTEN — the editor is a SECOND face. An earlier round moved
    ``added_by``/``added_by_person`` onto the editor so that a stranger's «Вода · 1 бут» would not
    wear Толя's avatar; that fixed the misattribution by committing the opposite one, because Толя
    really did add the row and the screen then denied it. The rule this product settled on is the
    one the money surface already follows: ``Payment.payer`` (whose money) and
    ``Payment.recorded_by`` (who filed the row) are two columns, both true, neither replacing the
    other. So here too — ``added_by`` stays frozen, ``edited_by`` records who rewrote it, and the
    row can say «добавил Толя · поправил Женя», which is what actually happened.

    STAMPED ON EVERY CONTENT EDIT, including the author's own. The column answers "who last stood
    behind these words", and that is the author when the author edits — the SCREEN suppresses the
    duplicate face, the data does not lie about it. An editor who has not claimed a participant yet
    leaves ``edited_by_person`` NULL and the row shows no second face, the same choice ``add_items``
    makes: better a blank than somebody else's colour. ``edited_by`` (the account) is recorded
    either way, so accountability never depends on having claimed a participant.
    """
    _assert_writable(item.shopping_list)
    before = serialize_snapshot(item)
    changed = []
    if title is not None and title != item.title:
        item.title = title
        changed.append("title")
    if qty_text is not None and qty_text != item.qty_text:
        item.qty_text = qty_text
        changed.append("qty_text")
    if is_alcohol is not None and is_alcohol != item.is_alcohol:
        item.is_alcohol = is_alcohol
        changed.append("is_alcohol")
    if not changed:
        return item

    fields = [*changed]
    if actor is not None:
        item.edited_by = actor
        item.edited_by_person = person_for(item.trip, actor)
        fields += ["edited_by", "edited_by_person"]
    item.save(update_fields=fields)
    write_audit(
        trip=item.trip,
        actor=actor,
        action="edit",
        target=item,
        before=before,
        after=serialize_snapshot(item),
        reason=f"строка списка изменена: {', '.join(changed)}",
    )
    item.shopping_list.touch()
    return item


def disable_item(*, item, actor, reason):
    """Soft-delete one row (audited, reason required) — never a hard delete."""
    _assert_writable(item.shopping_list)
    disabled = disable(item, actor=actor, reason=reason)
    item.shopping_list.touch()
    return disabled


# --------------------------------------------------------------------------- #
# Presence (ephemeral).
# --------------------------------------------------------------------------- #
def heartbeat(*, shopping_list, user):
    """Record that ``user`` has this list open right now (overwrites the previous beat)."""
    person = person_for(shopping_list.trip, user)
    ListPresence.objects.update_or_create(
        shopping_list=shopping_list,
        user=user,
        defaults={"person": person, "last_seen_at": timezone.now()},
    )


def present_person_ids(shopping_list, *, exclude_user=None, now=None):
    """Person ids with a fresh heartbeat on this list — «кто сейчас в списке».

    ``exclude_user`` drops the viewer: the line answers "who ELSE is here", and a presence chip
    for yourself is noise on the one screen where you obviously are.
    """
    now = now or timezone.now()
    qs = shopping_list.presence.filter(
        last_seen_at__gte=now - PRESENCE_WINDOW, person__isnull=False
    )
    if exclude_user is not None:
        qs = qs.exclude(user=exclude_user)
    # ``dict.fromkeys`` de-dupes while keeping order stable (two devices, one participant).
    return list(dict.fromkeys(qs.order_by("person_id").values_list("person_id", flat=True)))


def present_person_ids_by_list(lists, *, exclude_user=None, now=None):
    """``{list_id: [person_id, ...]}`` for many lists in ONE query (the Л1 browse screen).

    The per-list helper above is right for a single list; calling it in a loop is N queries on the
    screen that renders every list a trip has.
    """
    now = now or timezone.now()
    qs = ListPresence.objects.filter(
        shopping_list__in=lists, last_seen_at__gte=now - PRESENCE_WINDOW, person__isnull=False
    )
    if exclude_user is not None:
        qs = qs.exclude(user=exclude_user)
    by_list = {}
    for list_id, person_id in qs.order_by("person_id").values_list(
        "shopping_list_id", "person_id"
    ):
        bucket = by_list.setdefault(list_id, [])
        if person_id not in bucket:  # two devices, one participant
            bucket.append(person_id)
    return by_list


# --------------------------------------------------------------------------- #
# Checkout — the one transaction that turns a list into money.
# --------------------------------------------------------------------------- #
def _find_store_category(trip):
    """The trip's ACTIVE «Магазин» category, matched by MEANING rather than by bytes.

    Case is folded in PYTHON, deliberately, and not with ``name__iexact``: the two databases this
    project runs on disagree about what ``iexact`` means for Cyrillic. Postgres folds it (via
    ``UPPER()``), SQLite's built-in ``LIKE`` folds ASCII only — so the same query answers
    differently on the fast test database and in production, and a bug that lives in the gap
    between them cannot be caught by the suite that is supposed to prove this correct.

    The gap is reachable with two ordinary taps in trip settings: remove «Магазин», create
    «магазин». Both are allowed, because the name-collision guard compares against ACTIVE rows only
    and the removed one is a tombstone. An EXACT lookup then missed the live category and the
    checkout tried to create its own — refused on Postgres (``CATEGORY_NAME_TAKEN`` -> a 400 on a
    perfectly valid receipt), silently duplicated on SQLite. Folding here answers the same way on
    both.

    A trip carries a handful of categories, so this reads them rather than asking the database to
    fold: correctness that does not depend on a collation is worth one small query.
    """
    folded = STORE_CATEGORY_NAME.casefold()
    # ``Category.Meta.ordering = ["id"]`` — the oldest match wins, deterministically.
    return next((c for c in trip.categories.all() if c.name.casefold() == folded), None)


def _store_category(*, trip, actor, needs_alcohol):
    """Resolve (or create) the trip's «Магазин» category, enabling alcohol when the receipt has it.

    Turning ``supports_alcohol`` ON is SAFE for history, unlike turning it off: the engine's
    alcohol path is gated on the flag AND on the presence of alcohol lines
    (``domain.split._resolve_alcohol_component`` returns 0 when there are none), so every store
    expense recorded before this flip has no alcohol line and keeps exactly the split it had. The
    dangerous direction — flipping it OFF once alcohol expenses exist — is refused elsewhere
    (``assert_alcohol_flag_removable``) and is not reachable from here.

    The create is savepointed: two people at two different tills, in a trip that has no «Магазин»
    category yet, would both try to create it and the second would lose the race. It loses it in
    one of TWO ways depending on where the winner's commit landed — before the loser's name check
    (``CATEGORY_NAME_TAKEN``) or after it (``uq_category_trip_name_active`` -> ``IntegrityError``)
    — and both are the same event: the category now exists. Without the savepoint the
    IntegrityError poisons the whole checkout transaction and the second person gets a 500 on a
    receipt that is perfectly valid; without catching the rejection too, they get a 400 instead.
    Either way the recovery is to look again and use what the winner made.
    """
    category = _find_store_category(trip)
    if category is None:
        try:
            with transaction.atomic():
                return create_category(
                    trip=trip,
                    actor=actor,
                    name=STORE_CATEGORY_NAME,
                    supports_alcohol=needs_alcohol,
                )
        except (IntegrityError, DomainValidationError) as exc:
            if isinstance(exc, DomainValidationError) and exc.code != CATEGORY_NAME_TAKEN:
                raise
            category = _find_store_category(trip)
            if category is None:
                raise
    if needs_alcohol and not category.supports_alcohol:
        return update_category(category=category, actor=actor, supports_alcohol=True)
    return category


@transaction.atomic
def checkout(
    *,
    shopping_list,
    actor,
    total,
    payer_id,
    item_ids,
    alcohol_total=None,
    alcohol_person_ids=(),
    title="",
    date=None,
):  # noqa: C901 — one linear transaction; splitting it would hide the ordering it depends on.
    """Turn a list into an expense, in one transaction (Л4).

    1. Refuse a second checkout of the same list (409 — the receipt already became an expense).
    2. Partition the rows: ``item_ids`` is what actually went through the till, the rest is what
       gets carried to the next shop.
    3. Create the expense through ``create_expense`` — category «Магазин», the whole roster
       participating (a store bill is for the household; there is no «кто ел»), the alcohol sum as
       a single by-item line so the engine splits it over exactly the people it was bought for,
       and one payment from whoever stood at the till.
    4. Freeze the bought rows as this expense's composition (they stay on the now-archived list),
       move the leftovers to a fresh «{Имя} · {дата}» list, and archive the old one against the
       expense.

    Returns ``{"expense": <create_expense result>, "list": ShoppingList, "new_list": ShoppingList
    | None}``.
    """
    # LOCK FIRST, then look. Two people can be standing at the same till with the same list open;
    # without the row lock both read "not archived", both create an expense, and the receipt is
    # billed twice — the exact failure the 409 exists to prevent, just moved a few milliseconds
    # earlier. (SQLite has no SELECT ... FOR UPDATE, so this is a no-op on the fast test database
    # and real on the Postgres the app runs against.)
    shopping_list = (
        ShoppingList.objects.select_for_update().filter(pk=shopping_list.pk).first()
    )
    if shopping_list is None:
        raise DomainValidationError(LIST_GONE, "this list is no longer available.")
    if shopping_list.is_archived:
        raise DomainValidationError(
            LIST_ALREADY_ARCHIVED,
            (
                f"list already archived (expense #{shopping_list.expense_id})"
                if shopping_list.expense_id
                else "list already archived"
            ),
        )

    trip = shopping_list.trip
    now = timezone.now()
    day = date or timezone.localdate()

    items = list(shopping_list.items.all())
    by_id = {item.id: item for item in items}
    unknown = [i for i in item_ids if i not in by_id]
    if unknown:
        raise DomainValidationError(
            ITEM_NOT_IN_LIST, f"item(s) {sorted(unknown)} are not on this list."
        )
    bought_ids = set(item_ids)
    bought = [item for item in items if item.id in bought_ids]
    leftovers = [item for item in items if item.id not in bought_ids]
    if not bought:
        raise DomainValidationError(
            CHECKOUT_NO_ITEMS, "nothing was bought — there is no receipt to record."
        )

    alcohol_amount = alcohol_total or 0
    category = _store_category(trip=trip, actor=actor, needs_alcohol=alcohol_amount > 0)

    # The whole ACTIVE roster participates; the alcohol layer narrows to «на кого покупался».
    roster = list(trip.persons.all())
    roster_ids = {person.id for person in roster}
    # Defense in depth: the serializer already rejected a foreign payer, but this service is also
    # callable from the shell and a payer outside the roster would silently produce an expense
    # nobody in the trip paid for.
    if payer_id not in roster_ids:
        raise DomainValidationError(
            PAYER_NOT_IN_TRIP, f"person #{payer_id} is not a participant of this trip."
        )
    drinkers = set(alcohol_person_ids) & roster_ids
    participations = [
        {"person": person.id, "ate": True, "drank": person.id in drinkers} for person in roster
    ]
    # ONE by-item line at qty 1: the receipt gives a SUM, not a price list, and a single line whose
    # unit price IS that sum is the honest way to say so. The engine then owns the split (this
    # module never divides money).
    alcohol_lines = (
        [{"kind": "item", "unit_price": alcohol_total, "qty": 1}] if alcohol_amount > 0 else []
    )

    result, _created = create_expense(
        trip=trip,
        actor=actor,
        category=category,
        date=day,
        total=total,
        title=(title or "").strip() or shopping_list.name,
        participations=participations,
        alcohol=alcohol_lines,
        payments=[{"payer": payer_id, "amount": total}],
        idempotency_key=None,
    )
    expense = Expense.objects.get(pk=result["expense"]["id"])

    # The bought rows ARE the composition — normalise any that were ticked off at the till.
    person = person_for(trip, actor)
    for item in bought:
        if item.is_checked:
            continue
        item.is_checked = True
        item.checked_by = actor
        item.checked_by_person = person
        item.checked_at = now
        item.state_at = now
        item.save(
            update_fields=[
                "is_checked",
                "checked_by",
                "checked_by_person",
                "checked_at",
                "state_at",
            ]
        )

    new_list = None
    if leftovers:
        new_list = create_list(
            trip=trip,
            actor=actor,
            name=_carry_over_name(shopping_list.name, day),
            is_alcohol=shopping_list.is_alcohol,
        )
        for item in leftovers:
            item.shopping_list = new_list
            # They were not bought, so they arrive unticked wherever they were left.
            item.is_checked = False
            item.checked_by = None
            item.checked_by_person = None
            item.checked_at = None
            item.state_at = now
            item.save(
                update_fields=[
                    "shopping_list",
                    "is_checked",
                    "checked_by",
                    "checked_by_person",
                    "checked_at",
                    "state_at",
                ]
            )
        new_list.touch()

    before = serialize_snapshot(shopping_list)
    shopping_list.archived_at = now
    shopping_list.expense = expense
    shopping_list.save(update_fields=["archived_at", "expense", "updated_at"])
    write_audit(
        trip=trip,
        actor=actor,
        action="edit",
        target=shopping_list,
        before=before,
        after=serialize_snapshot(shopping_list),
        reason=f"список закрыт чекаутом — расход #{expense.id}",
    )

    # THE BODY IS RE-SERIALIZED HERE, and that is not a cosmetic re-run. ``create_expense``
    # serialized the expense at the moment it was created — 60 lines above, BEFORE this list was
    # attached to it — so that snapshot carries ``shopping: null`` while the very same response
    # says ``list.expense == <that id>`` and ``list.state == "archived"``. A body that contradicts
    # itself is a trap for the next reader: seeding a client cache from the 201 (the obvious
    # optimisation — it is what every other Ф6 sheet does) would render a store bill with no
    # «Что купили» at all. The order cannot be swapped — the FK needs an id that does not exist
    # before ``create_expense`` — so the snapshot is retaken once the world is finished.
    result = serialize_expense_result(expense)

    return {"expense": result, "list": shopping_list, "new_list": new_list}


def _carry_over_name(base, day):
    """«Супермаркет · 22.08», trimmed so it still fits the column.

    ``name`` is 80 characters. A list already named at (or near) that length plus the eight-
    character date suffix is 88, which Postgres rejects outright — a checkout that fails on a
    receipt because somebody typed a long list name once. The BASE is what gets trimmed, never the
    date, because the date is what distinguishes the new list from the archived one.
    """
    suffix = f" · {day.strftime('%d.%m')}"
    limit = ShoppingList._meta.get_field("name").max_length
    return base[: limit - len(suffix)].rstrip() + suffix


# --------------------------------------------------------------------------- #
# Read serialization (plain dicts — the viewset returns these verbatim).
# --------------------------------------------------------------------------- #
def serialize_item(item):
    return {
        "id": item.id,
        "list": item.shopping_list_id,
        "title": item.title,
        "qty_text": item.qty_text,
        "is_alcohol": item.is_alcohol,
        "added_by_person": item.added_by_person_id,
        # WHO REWROTE IT — a second fact next to the first author, never a replacement (see
        # ``ListItem.edited_by``). NULL on a row nobody has rewritten, and on one whose editor has
        # not claimed a participant. Person ids, like every other «who» on this surface: the
        # roster the screen already holds resolves them to names and duet avatars, so the wire
        # stays one id per fact rather than the expense card's {user, name} actor ref.
        "edited_by_person": item.edited_by_person_id,
        "is_checked": item.is_checked,
        "checked_by_person": item.checked_by_person_id,
        "checked_at": item.checked_at.isoformat() if item.checked_at else None,
        "state_at": item.state_at.isoformat(),
    }


def _expense_status(shopping_list):
    """``"active"`` / ``"disabled"`` for the expense this list became — ``None`` if it never did.

    Shopping is the ONE screen in the app that points at an expense without knowing its status,
    and the expense detail endpoint is ACTIVE-only: delete the bill a checkout minted (the receipt
    was voided at the till, the charge turned out to be personal) and the card keeps drawing an
    arrow to a 404. The history feed already solved this — a disabled row is not navigable, it
    offers «Восстановить» instead — so the status travels with the id and the card can do the same.

    The list is NOT unarchived by that deletion, on purpose: it is the frozen composition of a bill
    that still exists in history, and restoring the expense makes the link live again.

    Read through the forward FK, whose descriptor uses the model's BASE manager, so a soft-deleted
    expense resolves here rather than raising — which is precisely the case worth reporting.
    """
    if shopping_list.expense_id is None:
        return None
    return shopping_list.expense.status


def serialize_list(shopping_list, *, counts=None, present=()):
    """The list CARD shape (Л1): identity, progress, freshness, presence, and the expense it became.

    ``counts`` lets the list endpoint pass annotated totals instead of re-querying per row.
    """
    if counts is None:
        # A FRESH queryset, never ``shopping_list.items`` — see ``serialize_list_detail``.
        rows = ListItem.objects.filter(shopping_list=shopping_list)
        total_count = rows.count()
        open_count = rows.filter(is_checked=False).count()
    else:
        total_count, open_count = counts
    return {
        "id": shopping_list.id,
        "trip": shopping_list.trip_id,
        "name": shopping_list.name,
        "is_alcohol": shopping_list.is_alcohol,
        # A computed word, not a stored one: the two states this screen talks about are «активен»
        # and «архив», and deriving them from archived_at keeps that vocabulary in ONE place.
        "state": "archived" if shopping_list.is_archived else "active",
        "archived_at": (
            shopping_list.archived_at.isoformat() if shopping_list.archived_at else None
        ),
        "expense": shopping_list.expense_id,
        # ... and whether that expense is still alive. NULL when there is none.
        "expense_status": _expense_status(shopping_list),
        "total_count": total_count,
        "open_count": open_count,
        "updated_at": shopping_list.updated_at.isoformat(),
        "present": list(present),
    }


def serialize_list_detail(shopping_list, *, viewer=None, now=None):
    """The list SCREEN shape (Л2): the card plus every row, plus who else is looking at it.

    ROWS ARE READ THROUGH A FRESH QUERYSET, never through ``shopping_list.items.all()``. The
    checkout MOVES the unbought rows onto a carry-over list and then hands this function the very
    ``ShoppingList`` instance the view fetched. ``items.all()`` answers from
    ``_prefetched_objects_cache`` when one exists, so a single ``prefetch_related("items")`` added
    to ``ShoppingListViewSet.get_queryset`` — the routine N+1 pass, and nothing about that line
    looks dangerous — would make the archived list report the leftovers it no longer owns as part
    of the receipt. Correctness here must not rest on an optimisation nobody has written yet.
    """
    items = list(ListItem.objects.filter(shopping_list=shopping_list))
    payload = serialize_list(
        shopping_list,
        counts=(len(items), sum(1 for i in items if not i.is_checked)),
        present=present_person_ids(shopping_list, exclude_user=viewer, now=now),
    )
    payload["items"] = [serialize_item(item) for item in items]
    return payload
