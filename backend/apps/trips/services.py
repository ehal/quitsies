"""Trip service-layer primitives — overlay validation + atomic trip creation.

``validate_overlay`` is the service-tier acyclic guard that complements ``Person.clean()``
(model-tier validation, Pattern 2): it walks the single-level payer graph and raises the
engine's ``DomainValidationError`` (stable code ``OVERLAY_INVALID``) — the same error
contract the Phase-3 service layer maps to HTTP 400 — keeping validation codes consistent
across the domain and persistence layers.

``create_trip`` creates the Trip + its owner Membership in one ``transaction.atomic()`` so a
trip is never left without an owner (Pitfall 11 — partial multi-row write).
"""

import hashlib
import secrets
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from apps.audit.services import serialize_snapshot, write_audit
from domain.errors import DomainValidationError

from .models import Category, Invitation, Membership, Person, Trip

#: settled_by points outside the trip, or forms a chain/cycle (single-level only). The
#: service-tier mirror of Person.clean()'s overlay checks; mapped to HTTP 400 in Phase 3.
OVERLAY_INVALID = "OVERLAY_INVALID"

#: an attempt to disable (soft-delete) a payer Person that still has ACTIVE dependents (TRIPS-1).
#: Disabling it would leave those dependents pointing at a tombstoned, roster-invisible payer node
#: that the ledger still charges — re-home/self-settle each dependent first. The view maps this to
#: HTTP 400 via the global handler (same contract as OVERLAY_INVALID). Symmetric to the demote
#: guard that already lives in Person.clean()/validate_overlay (a payer-with-dependents may neither
#: be demoted via PATCH nor disabled via DELETE without first re-homing its dependents).
PAYER_HAS_DEPENDENTS = "PAYER_HAS_DEPENDENTS"

#: two ACTIVE categories in one trip would carry the same name (case-insensitively). The category
#: name is the ONLY thing the picker and every history row show, so two identical names make an
#: expense's category unreadable — you cannot tell which «Такси» a bill was filed under, and the
#: reports break into two rows that mean the same thing. Mapped to HTTP 400.
CATEGORY_NAME_TAKEN = "CATEGORY_NAME_TAKEN"

#: an attempt to disable the LAST active category of a trip. The add-expense form has no valid
#: choice left afterwards, so the trip can no longer record a single expense — a dead end reachable
#: with one tap and not undoable from the same screen. Mapped to HTTP 400.
CATEGORY_LAST_ACTIVE = "CATEGORY_LAST_ACTIVE"

#: an attempt to re-point a SELF-SETTLING participant at someone else's wallet after the ACTIVE
#: ledger already names them. Every expense freezes its own overlay snapshot (CC-23), so the bills
#: recorded while they held their own wallet keep rolling onto it — while ``SettlementSerializer``
#: refuses any transfer naming a dependent. The balances screen would go on offering an edge that
#: the settlements endpoint answers 400 to: a debt that can be neither paid nor hidden for the rest
#: of the trip. Mapped to HTTP 400. Twin of ``expenses.services.PERSON_IN_LEDGER``.
PAYER_IN_LEDGER = "PAYER_IN_LEDGER"

#: a restore was asked for on a row that is not disabled. THE SAME STABLE STRING
#: ``apps.expenses.services`` uses for the expense/settlement restores — the code is the wire
#: contract three surfaces read, and a client must not have to learn a second spelling of "there
#: was nothing to undo". It is re-declared rather than imported because ``apps.trips`` must not
#: import ``apps.expenses`` at module scope (the dependency runs the other way). Mapped to HTTP 409
#: by the view, like its twins.
NOT_DISABLED = "NOT_DISABLED"

#: The audit reason recorded when a participant's account link is released. Like
#: ``"participant self-claimed"`` on the way in, the service supplies it: the user asked to undo a
#: mis-tap, and a free-text prompt on that would collect empty strings.
PERSON_RELEASED_REASON = "participant link released"

#: Sentinel for "this optional argument was not supplied". Needed wherever ``None`` is itself a
#: meaningful value — ``Person.settled_by=None`` means "settles for themselves", so a plain
#: ``None`` default would make every rename silently detach the person from their payer.
_UNSET = object()


def validate_overlay(person):
    """Validate a Person's live payer overlay: same-trip + single-level (acyclic).

    Mirrors ``domain.PayerOverlay.resolve`` semantics: ``settled_by is None`` means
    self-settling and is always valid. A set payer must belong to the same trip and be
    itself self-settling (no chains, no cycles). Raises ``DomainValidationError`` with
    code ``OVERLAY_INVALID`` otherwise.
    """
    payer = person.settled_by
    if payer is None:
        return  # self-settling — always valid (CC-21).

    if payer.trip_id != person.trip_id:
        raise DomainValidationError(
            OVERLAY_INVALID,
            "settled_by must reference a Person in the same trip.",
        )

    # A person cannot settle for themselves via an explicit self-pointer.
    if payer.pk == person.pk:
        raise DomainValidationError(
            OVERLAY_INVALID,
            "settled_by must not point at the person themselves (use null for self-settling).",
        )

    # Single-level: the payer must itself be self-settling. A payer that points anywhere
    # other than null/itself is a chain (and walking it could reveal a cycle).
    if payer.settled_by_id not in (None, payer.pk):
        raise DomainValidationError(
            OVERLAY_INVALID,
            "Payer chains are not allowed — the overlay is single-level (CC-23).",
        )

    # TRIP-2 — the SYMMETRIC, downward check the add-dependent path missed: a person who is
    # becoming a dependent must not THEMSELVES still have dependents, or the live graph becomes a
    # 2-level chain (their_dependents -> person -> payer). Reachable by demoting an existing payer
    # (PATCH a payer-with-dependents to settle via someone else): without this the single-level
    # invariant is silently broken and PayerOverlay.resolve (which does NOT chain) mis-settles the
    # ledger. ``dependents`` is the ACTIVE-only reverse manager (tombstones don't count); guard
    # ``person.pk`` first — a not-yet-saved Person has no dependents.
    if person.pk and person.dependents.exists():
        raise DomainValidationError(
            OVERLAY_INVALID,
            "A payer that still has dependents cannot settle via someone else "
            "(that would create a payer chain — the overlay is single-level).",
        )


@transaction.atomic
def create_trip(*, name, created_by, currency="EUR"):
    """Create a Trip and its owner Membership atomically.

    Wrapped in ``transaction.atomic()`` so the trip is never persisted without an owner
    Membership (the trip-scoped access through-model). Returns the Trip.
    """
    trip = Trip.objects.create(name=name, currency=currency, created_by=created_by)
    Membership.objects.create(user=created_by, trip=trip, role=Membership.ROLE_OWNER)
    return trip


# --------------------------------------------------------------------------- #
# Invitations (MEMBER-02) — the consented path to a second Membership.
# --------------------------------------------------------------------------- #

#: The token does not resolve to a usable invitation. DELIBERATELY ONE CODE for all four
#: reasons (unknown / revoked / expired / already used): the endpoint is unauthenticated and
#: addressable by anyone holding a string, so distinguishing "revoked" from "never existed"
#: would turn it into an oracle. The user-facing remedy is identical in every case — ask for a
#: new link — so nothing is lost by collapsing them.
INVITATION_INVALID = "INVITATION_INVALID"

#: The accepting user is already a member of this trip. Raised INSTEAD of consuming the
#: invitation, so a mistakenly-followed link is not silently burned.
INVITATION_ALREADY_MEMBER = "INVITATION_ALREADY_MEMBER"

#: Someone tried to claim a Person that another account already occupies. Claiming is
#: first-come; re-assigning a claimed Person is deliberately not an API operation.
PERSON_ALREADY_CLAIMED = "PERSON_ALREADY_CLAIMED"

#: The caller already occupies a different Person in this trip. One account maps to at most one
#: participant per trip — otherwise "which of these is my balance?" has no answer.
USER_ALREADY_LINKED = "USER_ALREADY_LINKED"

#: An invitation named a Person from a different trip.
PERSON_NOT_IN_TRIP = "PERSON_NOT_IN_TRIP"

#: How long a fresh invite stays usable. Sized to outlast a trip's planning window without
#: leaving live links lying in chat history for months.
INVITATION_TTL = timedelta(days=14)

#: 256 bits from ``secrets`` — unguessable, and the reason a plain SHA-256 at rest is enough.
_TOKEN_BYTES = 32


def hash_invitation_token(raw_token):
    """Return the stored form of a raw invite token (SHA-256 hex).

    The raw token exists only in the 201 response and in the link the inviter pastes into a
    chat; the database holds this digest. Lookup therefore hashes the incoming token and
    matches on ``token_hash`` — never a plaintext comparison.
    """
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


@transaction.atomic
def create_invitation(*, trip, created_by, person=None, ttl=INVITATION_TTL):
    """Mint a single-use invite for ``trip`` and return ``(invitation, raw_token)``.

    ``person`` optionally binds the invite to a specific participant, which is what lets the
    invitee's personal balance render once they accept. It must belong to ``trip``
    (``PERSON_NOT_IN_TRIP``) — an invite is never a route to touch another trip's roster.

    The caller is responsible for having membership-checked ``trip``; the view does that
    through the scoped queryset. Writes a ``create`` audit row in the same transaction, with
    the person id but obviously NOT the token.
    """
    if person is not None and person.trip_id != trip.pk:
        raise DomainValidationError(
            PERSON_NOT_IN_TRIP,
            "The invited person must belong to the trip being shared.",
        )

    raw_token = secrets.token_urlsafe(_TOKEN_BYTES)
    invitation = Invitation.objects.create(
        trip=trip,
        person=person,
        token_hash=hash_invitation_token(raw_token),
        created_by=created_by,
        expires_at=timezone.now() + ttl,
    )
    write_audit(
        trip=trip,
        actor=created_by,
        action="create",
        target=invitation,
        before=None,
        after=serialize_snapshot(invitation),
        reason="invitation created",
    )
    return invitation, raw_token


def resolve_invitation(raw_token, *, for_update=False):
    """Resolve a raw token to a USABLE invitation, or raise ``INVITATION_INVALID``.

    Usable means: the row is active (not revoked — the ACTIVE-only default manager already
    excludes revoked rows), not yet accepted, and not past ``expires_at``. Every failure mode
    collapses to the same error for the oracle reason documented on ``INVITATION_INVALID``.

    ``for_update=True`` takes a row lock so two concurrent accepts of the same link cannot both
    pass the "not yet accepted" check and produce two memberships (a no-op on sqlite, real on
    the Postgres the deploy runs).
    """
    if not raw_token or not isinstance(raw_token, str):
        raise DomainValidationError(INVITATION_INVALID, "This invitation link is not valid.")

    qs = Invitation.objects.filter(token_hash=hash_invitation_token(raw_token))
    if for_update:
        qs = qs.select_for_update()
    invitation = qs.first()

    if (
        invitation is None
        or invitation.accepted_at is not None
        or invitation.expires_at <= timezone.now()
    ):
        raise DomainValidationError(
            INVITATION_INVALID,
            "This invitation link is no longer valid — ask for a new one.",
        )
    return invitation


@transaction.atomic
def accept_invitation(*, raw_token, user):
    """Consume an invitation on the INVITEE's own authority. Returns the Trip.

    This is the consent boundary (CR-03): the trip side only ever offered a link; the
    ``Membership`` is created here, by ``user``'s own authenticated request. Three things
    happen atomically, or none do:

      1. a ``Membership`` for ``user`` on the invitation's trip;
      2. if the invite named an unclaimed Person, that Person is linked to ``user`` — so their
         personal balance resolves immediately instead of requiring a second manual step;
      3. the invitation is marked accepted, which is what makes it single-use.

    An already-member caller raises ``INVITATION_ALREADY_MEMBER`` and the invitation is left
    UNCONSUMED, so following your own link by accident does not waste it. A Person that was
    claimed by someone else in the meantime is skipped rather than fatal: the membership is
    still worth granting, and the invitee can claim a different participant.
    """
    invitation = resolve_invitation(raw_token, for_update=True)
    trip = invitation.trip

    if Membership.objects.filter(trip=trip, user=user).exists():
        raise DomainValidationError(
            INVITATION_ALREADY_MEMBER,
            "You are already a member of this trip.",
        )

    Membership.objects.create(user=user, trip=trip, role=Membership.ROLE_MEMBER)

    person = invitation.person
    if person is not None and person.user_id is None and person.status == Person.Status.ACTIVE:
        # Not claimed by anyone else while this link was in flight, and not tombstoned.
        _link_person_to_user(person=person, user=user, reason="invitation accepted")

    before = serialize_snapshot(invitation)
    invitation.accepted_by = user
    invitation.accepted_at = timezone.now()
    invitation.save(update_fields=["accepted_by", "accepted_at"])
    write_audit(
        trip=trip,
        actor=user,
        action="edit",
        target=invitation,
        before=before,
        after=serialize_snapshot(invitation),
        reason="invitation accepted",
    )
    return trip


def _link_person_to_user(*, person, user, reason):
    """Bind ``person.user`` and record the edit. Callers own the transaction + the guards."""
    before = serialize_snapshot(person)
    person.user = user
    person.save(update_fields=["user"])
    write_audit(
        trip=person.trip,
        actor=user,
        action="edit",
        target=person,
        before=before,
        after=serialize_snapshot(person),
        reason=reason,
    )
    return person


@transaction.atomic
def claim_person(*, person, user):
    """Attach ``person`` to ``user`` — the ONLY way ``Person.user`` is ever set from the API.

    Exists because ``Person.user`` used to be a writable serializer field, which let any member
    name any registered account as a participant of their own trip with no consent from that
    account (the same hole CR-03 closed on the guided-setup path). Here the account being
    attached is always ``request.user``: you can only ever claim yourself, so consent is
    structural rather than checked.

    Refuses if the Person is already taken (``PERSON_ALREADY_CLAIMED``) or if the caller
    already occupies another participant in the same trip (``USER_ALREADY_LINKED``) — one
    account maps to at most one participant per trip, or "your balance" is ambiguous.
    The caller is responsible for having membership-scoped ``person``.
    """
    if person.user_id is not None:
        if person.user_id == user.pk:
            return person  # idempotent: claiming the participant you already are is a no-op.
        raise DomainValidationError(
            PERSON_ALREADY_CLAIMED,
            "This participant is already linked to another account.",
        )

    already = (
        Person.objects.filter(trip_id=person.trip_id, user=user).exclude(pk=person.pk).exists()
    )
    if already:
        raise DomainValidationError(
            USER_ALREADY_LINKED,
            "You are already linked to another participant in this trip.",
        )

    return _link_person_to_user(person=person, user=user, reason="participant self-claimed")


@transaction.atomic
def unclaim_person(*, person, actor):
    """Release ``person``'s account link — the undo ``claim_person`` never had.

    Claiming was first-come and FOREVER: ``Person.user`` was set by ``claim_person`` or by
    accepting an invite, and no route anywhere cleared it again. Tap the wrong face on the roster
    and that participant is yours for the rest of the trip — and since a claimed participant is
    also a participant somebody may already have recorded a bill against, they cannot be removed
    either. A mis-tap was unfixable by any means the API offered.

    Idempotent by design, mirroring ``claim_person``'s own no-op on the way in: releasing an
    already-free participant changes nothing and writes NOTHING — an audit row recording no change
    is noise in the one log that has to stay readable.

    WHO may do it is the VIEW's decision, not this function's (the holder, or the trip owner —
    see ``PersonViewSet.unclaim``), the same division ``claim_person`` keeps: the service owns the
    invariants, the view owns the authorization. What the service does own is that the release is
    an audited ``edit`` carrying the acting user, so «кто снял Женю с себя» is answerable — the
    mirror of the ``edit`` row the claim itself writes.
    """
    if person.user_id is None:
        return person
    before = serialize_snapshot(person)
    person.user = None
    person.save(update_fields=["user"])
    write_audit(
        trip=person.trip,
        actor=actor,
        action="edit",
        target=person,
        before=before,
        after=serialize_snapshot(person),
        reason=PERSON_RELEASED_REASON,
    )
    return person


# --------------------------------------------------------------------------- #
# Categories (UX-10) — a trip's OWN vocabulary for what a bill was for.
#
# v1 seeded three fixed categories per trip («Еда»/«Магазин»/«Экскурсия») and exposed no mutation
# surface, so a real trip's lodging, ferry tickets and taxis all landed in «Магазин» — the reports
# screen then answered "where did the money go?" with one meaningless bucket. These three services
# are the write path behind ``/api/categories/``; each is atomic and audited, mirroring the
# invitation/person services above.
#
# ``supports_alcohol`` is the ONE field the ENGINE reads (``ExpenseInput.is_food`` — Pitfall 4): it
# gates the alcohol sub-split. It is therefore a real semantic flag the user is choosing, not a
# label, which is why the UI asks about it explicitly rather than inferring it from the name.
# --------------------------------------------------------------------------- #


def _assert_category_name_free(*, trip, name, exclude_pk=None):
    """Raise ``CATEGORY_NAME_TAKEN`` if another ACTIVE category of ``trip`` already has ``name``.

    Case-insensitive: «такси» and «Такси» are the same category to a human reading a history row,
    so they must not coexist. Only ACTIVE rows collide — a removed category's name is free to reuse
    (its tombstone still names the historical expenses that point at it, which is why the read
    endpoint returns disabled rows too).
    """
    clash = Category.objects.filter(trip=trip, name__iexact=name)
    if exclude_pk is not None:
        clash = clash.exclude(pk=exclude_pk)
    if clash.exists():
        raise DomainValidationError(
            CATEGORY_NAME_TAKEN,
            "A category with this name already exists in this trip.",
        )


@transaction.atomic
def create_category(*, trip, actor, name, supports_alcohol=False, kind=Category.KIND_PLAIN):
    """Create one trip-scoped category + its append-only ``create`` audit row.

    The caller (the viewset) is responsible for having membership-checked ``trip``. ``kind`` (Ф6)
    is the entry SHAPE — plain bill / booking / stay — and defaults to plain, so a category created
    by a pre-Ф6 client behaves exactly as it always did.
    """
    _assert_category_name_free(trip=trip, name=name)
    category = Category.objects.create(
        trip=trip, name=name, supports_alcohol=supports_alcohol, kind=kind
    )
    write_audit(
        trip=trip,
        actor=actor,
        action="create",
        target=category,
        before=None,
        after=serialize_snapshot(category),
        reason="category created",
    )
    return category


@transaction.atomic
def update_category(*, category, actor, name=None, supports_alcohol=None, kind=None):
    """Rename a category, flip its alcohol gate and/or change its entry shape, audited as an ``edit``.

    Every argument is optional so a PATCH of one field leaves the others alone. Nothing is written
    when none actually changes — an audit row that records no change is noise in the one log
    that has to stay readable.

    Flipping ``supports_alcohol`` OFF does NOT rewrite history: each expense froze its own
    ``overlay_snapshot`` at write time, and the engine re-reads ``category.supports_alcohol`` on
    every balance recompute — so an existing food expense with alcohol lines would silently lose
    its alcohol component. That is why the viewset refuses the flip once the category has expenses
    (see ``CategoryViewSet.perform_update``); this service stays a pure, guard-free writer so the
    guard lives in exactly one place.
    """
    before = serialize_snapshot(category)
    changed = []
    if name is not None and name != category.name:
        _assert_category_name_free(trip=category.trip, name=name, exclude_pk=category.pk)
        category.name = name
        changed.append("name")
    if supports_alcohol is not None and supports_alcohol != category.supports_alcohol:
        category.supports_alcohol = supports_alcohol
        changed.append("supports_alcohol")
    # Ф6 — the entry shape. Like the alcohol flag it is a pure writer here; the "can this category
    # still be demoted?" guard lives once, at the viewset (``assert_category_kind_demotable``).
    if kind is not None and kind != category.kind:
        category.kind = kind
        changed.append("kind")

    if not changed:
        return category

    category.save(update_fields=changed)
    write_audit(
        trip=category.trip,
        actor=actor,
        action="edit",
        target=category,
        before=before,
        after=serialize_snapshot(category),
        reason="category updated",
    )
    return category


def assert_not_last_active_category(category):
    """Raise ``CATEGORY_LAST_ACTIVE`` if disabling ``category`` would leave the trip with none.

    Called by the viewset BEFORE the audited soft-delete. Mirrors the frontend's "never exclude the
    last participant" invariant: a state the user can reach with one tap and cannot leave from the
    same screen is a bug, not a permission.
    """
    remaining = Category.objects.filter(trip=category.trip).exclude(pk=category.pk).count()
    if remaining == 0:
        raise DomainValidationError(
            CATEGORY_LAST_ACTIVE,
            "A trip must keep at least one category — expenses cannot be filed without one.",
        )


# --------------------------------------------------------------------------- #
# Roster + trip writes (UX-05). These are audited for the same reason every other write here is:
# CLAUDE.md's rule is "every create/edit/disable writes an append-only AuditLogEntry with actor +
# required reason", and until the trip-settings screen shipped these three had no caller — DELETE
# went through the audited soft-delete, but CREATE and PATCH went straight through DRF's default
# `serializer.save()` and left no trace at all.
#
# That gap is not cosmetic for this product. Renaming a participant changes whose name appears on
# every past expense, and re-pointing `settled_by` changes who future bills roll up onto — both are
# exactly the kind of change a group argues about later ("I never agreed to pay for them"), and the
# audit log is the only thing that can answer it.
#
# The reason is supplied by the service rather than demanded from the user, matching
# `create_invitation` / `_link_person_to_user` above: "create" is not an accountable action (no
# reason required), and for the edits the accountability question is "who did this and in what
# context", which a descriptive constant answers. A free-text prompt on a rename would collect
# empty strings.
# --------------------------------------------------------------------------- #


@transaction.atomic
def create_person(*, trip, actor, display_name, settled_by=None):
    """Create one trip participant + its append-only ``create`` audit row.

    The caller (the viewset) is responsible for having membership-checked ``trip`` and for having
    validated the overlay — the serializer runs ``validate_overlay`` on every write.
    """
    person = Person.objects.create(
        trip=trip, display_name=display_name, settled_by=settled_by
    )
    write_audit(
        trip=trip,
        actor=actor,
        action="create",
        target=person,
        before=None,
        after=serialize_snapshot(person),
        reason="participant added",
    )
    return person


def assert_person_may_stop_being_a_payer_node(person):
    """Raise ``PAYER_IN_LEDGER`` if ``person`` still holds their own wallet in the ACTIVE ledger.

    The twin of ``expenses.services.assert_person_not_in_ledger``: that one refuses to REMOVE
    someone the ledger still names, this one refuses to move their WALLET. Both protect the same
    thing — money already recorded against a person must stay reachable — and both are free before
    the first recorded expense and refused after it, the same bargain ``CATEGORY_ALCOHOL_LOCKED``
    strikes.

    Why the move is not merely cosmetic: every expense freezes its overlay snapshot when it is
    written (CC-23, deliberately — re-resolving old bills through today's graph would silently
    rewrite recorded money), so a bill paid or eaten while this person settled for themselves keeps
    its balance on THEIR payer node. Re-pointing them makes that node a dependent, and
    ``SettlementSerializer`` rejects any transfer whose ``from_payer``/``to_payer`` settles via
    someone else. The balances screen keeps offering the edge, the settlements endpoint keeps
    answering 400, and the error's own advice ("record it against their payer node instead") is
    unusable because that node is the other side of the very same edge.

    ACTIVE ledger only, for the same reason the removal guard gives: a tombstoned expense
    contributes nothing to any balance, and refusing on its account would make the roster
    permanently unreconfigurable after any correction.

    The predicate is spelled out here rather than borrowed from the removal guard because the two
    ask subtly different questions. The sibling looks only at whether the Participation/Payment
    ROWS are active; balances are folded over active EXPENSES, so what matters here is the status
    of the expense those rows hang off — one join further out. (They coincide only while disabling
    an expense also tombstones its children, which is not something this guard should depend on.)
    """
    # Local import: apps.trips must not import apps.expenses at module scope (the DELETE guard in
    # views.py reaches across the same way).
    from apps.expenses.models import Participation, Payment, Settlement

    active = {"expense__status": "active"}
    carries_balance = (
        Participation.objects.filter(person=person, **active).exists()
        or Payment.objects.filter(payer=person, **active).exists()
        or Settlement.objects.filter(from_payer=person).exists()
        or Settlement.objects.filter(to_payer=person).exists()
    )
    if carries_balance:
        raise DomainValidationError(
            PAYER_IN_LEDGER,
            "This participant already appears in recorded expenses or transfers while settling "
            "for themselves, so they can no longer be moved onto someone else's wallet — the "
            "balance already recorded against them could never be transferred away.",
        )


@transaction.atomic
def update_person(*, person, actor, display_name=None, settled_by=_UNSET):
    """Rename a participant and/or re-point their payer overlay, audited as an ``edit``.

    ``settled_by`` uses a sentinel rather than ``None`` as its default, because ``None`` is a
    MEANINGFUL value here — it is how "settles for themselves" is expressed. Defaulting to None
    would make every rename silently detach the person from their payer.

    Writes nothing when nothing changes: an audit row recording no change is noise in the one log
    that has to stay readable.

    Re-pointing a SELF-SETTLING participant is refused once the active ledger already names them
    (``PAYER_IN_LEDGER``) — see the guard above for why that particular move strands money.
    """
    before = serialize_snapshot(person)
    changed = []
    if display_name is not None and display_name != person.display_name:
        person.display_name = display_name
        changed.append("display_name")
    if settled_by is not _UNSET:
        new_payer_id = settled_by.pk if settled_by is not None else None
        if new_payer_id != person.settled_by_id:
            # NULL -> payer is the ONE direction that can strand money: it takes a wallet away,
            # and the frozen snapshots of everything recorded so far keep charging it. The other
            # direction (payer -> NULL) hands a wallet BACK, so no edge can become unsettleable by
            # it, and moving a dependent between payers leaves both nodes' settling status alone —
            # neither is guarded. Demoting a payer that still has dependents is already refused
            # earlier, by validate_overlay/Person.clean.
            if person.settled_by_id is None and new_payer_id is not None:
                assert_person_may_stop_being_a_payer_node(person)
            person.settled_by = settled_by
            changed.append("settled_by")

    if not changed:
        return person

    person.save(update_fields=changed)
    write_audit(
        trip=person.trip,
        actor=actor,
        action="edit",
        target=person,
        before=before,
        after=serialize_snapshot(person),
        reason="participant updated",
    )
    return person


@transaction.atomic
def restore_trip(*, trip, actor, reason):
    """Re-enable a disabled trip + write an ``action="enable"`` audit. The way back that did not
    exist.

    A trip's DELETE has always been the audited soft-delete, so nothing was ever destroyed — but
    with no restore route the tombstone was unreachable: the trip left every member's list, its
    ``/balances/`` answered 404, and the expenses and settlements went on existing as live rows
    hanging off a row nobody could see. One request, permanent, for six people at once. That is the
    "irreversible loss" the project's own delete rule exists to forbid, so the inverse operation is
    part of the rule rather than a nicety.

    Guarded no-op on a trip that is not disabled (``NOT_DISABLED`` -> 409 at the view), and
    concurrency-safe the way ``restore_expense`` is: the row is re-read ``all_objects.
    select_for_update()`` INSIDE the atomic block, so two concurrent restores cannot both pass the
    status check and write a duplicate ``enable`` row (a no-op on sqlite-fast, real on the Postgres
    the deploy runs). The re-read uses ``all_objects`` because a disabled row is invisible to the
    default manager; membership + ownership were already enforced by the view.

    ``reason`` is required and non-blank — ``write_audit`` refuses an accountable ``enable``
    without one, and because that check runs INSIDE this transaction the status flip rolls back
    with it. Restoring a trip is exactly as accountable as removing it.

    THE CHILDREN ARE DELIBERATELY UNTOUCHED. Disabling a Trip never cascaded to its persons,
    categories, expenses or settlements — they stay ACTIVE rows pointing at a disabled parent —
    so bringing the parent back restores precisely the state that was left, with no revival pass
    of the kind ``restore_expense`` needs (that one has to undo a prune the roster guard permits;
    nothing here was ever pruned).
    """
    locked = Trip.all_objects.select_for_update().get(pk=trip.pk)
    if locked.status != locked.Status.DISABLED:
        raise DomainValidationError(
            NOT_DISABLED,
            "only a disabled trip can be restored.",
        )
    before = serialize_snapshot(locked)
    locked.status = locked.Status.ACTIVE
    locked.save(update_fields=["status"])
    write_audit(
        trip=locked,
        actor=actor,
        action="enable",
        target=locked,
        before=before,
        after=serialize_snapshot(locked),
        reason=reason,
    )
    return locked


@transaction.atomic
def rename_trip(*, trip, actor, name):
    """Rename a trip, audited as an ``edit``. Currency is deliberately not touchable here — it is
    the scale every stored amount was split on."""
    if name == trip.name:
        return trip
    before = serialize_snapshot(trip)
    trip.name = name
    trip.save(update_fields=["name"])
    write_audit(
        trip=trip,
        actor=actor,
        action="edit",
        target=trip,
        before=before,
        after=serialize_snapshot(trip),
        reason="trip renamed",
    )
    return trip
