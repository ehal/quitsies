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

from .models import Invitation, Membership, Person, Trip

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
    Membership.objects.create(user=created_by, trip=trip, role="owner")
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

    Membership.objects.create(user=user, trip=trip, role="member")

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
