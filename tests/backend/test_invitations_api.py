"""Executable spec for the consented invitation flow + person-claiming (MEMBER-02).

MEMBER-02 was the single ``[~]`` partial requirement left by v1.0: there was no route of any
kind — API or admin — to give a second registered account access to a trip, so the product was
effectively single-operator. This suite is the contract for the flow that closes it, and it is
written around the two things that make an invite dangerous if done casually:

  * **Consent (CR-03).** Guided setup deliberately refuses to attach a registered ``user`` to a
    Person, because naming someone else's account in your own payload is unsolicited membership
    injection. The same hole was still open on the flat Person endpoint (``user`` was a writable
    serializer field). Both paths must now attach ONLY the requesting account.
  * **A bearer credential in a chat message.** The token is the whole access-control decision for
    an unauthenticated endpoint, so: unguessable, hashed at rest, single-use, expiring, revocable,
    and — the subtle one — indistinguishable in failure, so the public preview cannot be used as
    an oracle for which trips exist or which links were revoked.

ALL assertions are UNMARKED (sqlite-fast) per the CLAUDE.md rule: access-control and correctness
checks must run on every default ``pytest``, never gated behind the Postgres marker.
"""

import pytest
from django.utils import timezone

from apps.audit.models import AuditLogEntry
from apps.audit.services import disable
from apps.trips.models import Invitation, Membership, Person
from apps.trips.services import (
    INVITATION_TTL,
    claim_person,
    create_invitation,
    hash_invitation_token,
)
from tests.backend.factories import (
    MembershipFactory,
    PersonFactory,
    TripFactory,
    UserFactory,
)

pytestmark = pytest.mark.django_db

PREVIEW = "/api/invitations/preview/"
ACCEPT = "/api/invitations/accept/"


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _trip_with_owner():
    """A trip plus the owner Membership its creator would have had from ``create_trip``."""
    owner = UserFactory()
    trip = TripFactory(created_by=owner)
    MembershipFactory(user=owner, trip=trip, role="owner")
    return trip, owner


def _invite(trip, owner, person=None):
    return create_invitation(trip=trip, created_by=owner, person=person)


# --------------------------------------------------------------------------- #
# Minting
# --------------------------------------------------------------------------- #
def test_member_mints_an_invite_and_the_raw_token_is_never_stored(api_client):
    """201 returns the token exactly once; the DB holds only its SHA-256."""
    trip, owner = _trip_with_owner()
    galya = PersonFactory(trip=trip, display_name="Галя")
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        f"/api/trips/{trip.id}/invitations/", {"person": galya.id}, format="json"
    )

    assert resp.status_code == 201, resp.content
    body = resp.json()
    token = body["token"]
    assert body["invite_path"] == f"/invite/{token}"
    assert body["person"] == galya.id
    assert body["person_display_name"] == "Галя"

    stored = Invitation.objects.get(pk=body["id"])
    # The credential itself is unrecoverable from the row: only the digest was persisted.
    assert stored.token_hash == hash_invitation_token(token)
    assert token not in stored.token_hash
    assert stored.expires_at > timezone.now()


def test_minted_tokens_are_unique_and_high_entropy(api_client):
    """Two invites never collide, and the token is not a guessable short id."""
    trip, owner = _trip_with_owner()

    tokens = {_invite(trip, owner)[1] for _ in range(5)}

    assert len(tokens) == 5
    assert all(len(t) >= 40 for t in tokens)


def test_non_member_cannot_mint_an_invite_for_a_foreign_trip(api_client):
    """404, never 403 — a stranger must not learn the trip exists (T-03-17)."""
    trip, _owner = _trip_with_owner()
    stranger = UserFactory()
    api_client.force_authenticate(user=stranger)

    resp = api_client.post(f"/api/trips/{trip.id}/invitations/", {}, format="json")

    assert resp.status_code == 404, resp.content
    assert not Invitation.objects.exists()


def test_cannot_bind_an_invite_to_another_trips_person(api_client):
    """The person id is resolved through THIS trip's roster, so a foreign id 404s."""
    trip, owner = _trip_with_owner()
    other_trip, _other_owner = _trip_with_owner()
    foreign = PersonFactory(trip=other_trip)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        f"/api/trips/{trip.id}/invitations/", {"person": foreign.id}, format="json"
    )

    assert resp.status_code == 404, resp.content
    assert not Invitation.objects.exists()


def test_pending_list_excludes_accepted_and_revoked(api_client):
    """The management list shows only invites the inviter can still act on."""
    trip, owner = _trip_with_owner()
    pending, _ = _invite(trip, owner)
    accepted, accepted_token = _invite(trip, owner)
    revoked, _ = _invite(trip, owner)

    invitee = UserFactory()
    api_client.force_authenticate(user=invitee)
    assert api_client.post(ACCEPT, {"token": accepted_token}, format="json").status_code == 200
    disable(revoked, actor=owner, reason="changed my mind")

    api_client.force_authenticate(user=owner)
    listed = api_client.get(f"/api/trips/{trip.id}/invitations/")

    assert listed.status_code == 200
    assert [row["id"] for row in listed.json()] == [pending.id]


# --------------------------------------------------------------------------- #
# The public preview — the only unauthenticated route in the domain surface
# --------------------------------------------------------------------------- #
def test_preview_is_public_and_reveals_only_the_trip_and_the_slot(api_client):
    """An anonymous holder sees what they need to recognise the link — and nothing else.

    Notably NOT the inviter's e-mail: the caller is unauthenticated by definition, so a leaked
    link would otherwise hand personal data to whoever found it.
    """
    trip, owner = _trip_with_owner()
    galya = PersonFactory(trip=trip, display_name="Галя")
    _inv, token = _invite(trip, owner, person=galya)

    resp = api_client.post(PREVIEW, {"token": token}, format="json")

    assert resp.status_code == 200, resp.content
    assert set(resp.json()) == {"trip_name", "currency", "person_display_name", "expires_at"}
    assert resp.json()["trip_name"] == trip.name
    assert resp.json()["person_display_name"] == "Галя"


def test_preview_cannot_be_used_as_an_oracle(api_client):
    """Unknown, revoked, expired and already-used tokens are BYTE-IDENTICAL failures.

    This is the property that stops the public endpoint answering "does this trip exist?" or
    "was this link revoked?" for anyone who ever saw a token.
    """
    trip, owner = _trip_with_owner()

    _unknown = "totally-made-up-token-value"

    revoked, revoked_token = _invite(trip, owner)
    disable(revoked, actor=owner, reason="revoked")

    expired, expired_token = _invite(trip, owner)
    Invitation.objects.filter(pk=expired.pk).update(
        expires_at=timezone.now() - INVITATION_TTL
    )

    used, used_token = _invite(trip, owner)
    api_client.force_authenticate(user=UserFactory())
    api_client.post(ACCEPT, {"token": used_token}, format="json")
    api_client.force_authenticate(user=None)

    bodies = []
    for token in (_unknown, revoked_token, expired_token, used_token):
        resp = api_client.post(PREVIEW, {"token": token}, format="json")
        assert resp.status_code == 400, (token, resp.content)
        assert resp.json()["code"] == "INVITATION_INVALID"
        bodies.append(resp.json())

    assert bodies[0] == bodies[1] == bodies[2] == bodies[3]


def test_preview_rejects_a_missing_token_without_a_500(api_client):
    """A malformed body is a clean serializer 400, not an exception."""
    resp = api_client.post(PREVIEW, {}, format="json")
    assert resp.status_code == 400, resp.content


# --------------------------------------------------------------------------- #
# Accepting — the consent boundary
# --------------------------------------------------------------------------- #
def test_accepting_creates_membership_and_links_the_named_person(api_client):
    """The whole point: the invitee gets access AND resolves to a participant.

    The Person link is what makes the SPA's personal-balance hero render — it resolves the
    viewer as ``persons.find(p => p.user === userId)``, which could never match before, because
    guided setup creates every Person unlinked.
    """
    trip, owner = _trip_with_owner()
    galya = PersonFactory(trip=trip, display_name="Галя")
    _inv, token = _invite(trip, owner, person=galya)
    invitee = UserFactory()
    api_client.force_authenticate(user=invitee)

    resp = api_client.post(ACCEPT, {"token": token}, format="json")

    assert resp.status_code == 200, resp.content
    assert resp.json()["id"] == trip.id
    assert Membership.objects.filter(trip=trip, user=invitee, role="member").exists()
    galya.refresh_from_db()
    assert galya.user_id == invitee.id
    # And the invitee can now actually read the trip through the normal scoped surface.
    assert api_client.get(f"/api/trips/{trip.id}/").status_code == 200


def test_accept_requires_authentication(api_client):
    """401 — the Membership must be created by the invitee's OWN authenticated request (CR-03)."""
    trip, owner = _trip_with_owner()
    _inv, token = _invite(trip, owner)

    resp = api_client.post(ACCEPT, {"token": token}, format="json")

    assert resp.status_code == 401, resp.content
    assert Membership.objects.filter(trip=trip).count() == 1  # just the owner


def test_an_invite_is_single_use(api_client):
    """The second accept fails, and grants nothing."""
    trip, owner = _trip_with_owner()
    _inv, token = _invite(trip, owner)
    first, second = UserFactory(), UserFactory()

    api_client.force_authenticate(user=first)
    assert api_client.post(ACCEPT, {"token": token}, format="json").status_code == 200

    api_client.force_authenticate(user=second)
    resp = api_client.post(ACCEPT, {"token": token}, format="json")

    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "INVITATION_INVALID"
    assert not Membership.objects.filter(trip=trip, user=second).exists()


def test_a_revoked_invite_cannot_be_accepted(api_client):
    trip, owner = _trip_with_owner()
    inv, token = _invite(trip, owner)
    disable(inv, actor=owner, reason="sent to the wrong chat")
    invitee = UserFactory()
    api_client.force_authenticate(user=invitee)

    resp = api_client.post(ACCEPT, {"token": token}, format="json")

    assert resp.status_code == 400
    assert resp.json()["code"] == "INVITATION_INVALID"
    assert not Membership.objects.filter(trip=trip, user=invitee).exists()


def test_an_expired_invite_cannot_be_accepted(api_client):
    trip, owner = _trip_with_owner()
    inv, token = _invite(trip, owner)
    Invitation.objects.filter(pk=inv.pk).update(expires_at=timezone.now() - INVITATION_TTL)
    invitee = UserFactory()
    api_client.force_authenticate(user=invitee)

    resp = api_client.post(ACCEPT, {"token": token}, format="json")

    assert resp.status_code == 400
    assert resp.json()["code"] == "INVITATION_INVALID"
    assert not Membership.objects.filter(trip=trip, user=invitee).exists()


def test_following_your_own_link_does_not_burn_it(api_client):
    """An already-member caller gets a distinct error and the invite stays PENDING.

    Consuming it would silently waste a single-use link on a no-op, which is exactly the sort
    of thing that happens when the inviter tests their own URL before sending it.
    """
    trip, owner = _trip_with_owner()
    inv, token = _invite(trip, owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(ACCEPT, {"token": token}, format="json")

    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "INVITATION_ALREADY_MEMBER"
    inv.refresh_from_db()
    assert inv.accepted_at is None


def test_accepting_skips_a_person_someone_else_claimed_but_still_grants_access(api_client):
    """A race on the Person slot must not cost the invitee their membership."""
    trip, owner = _trip_with_owner()
    galya = PersonFactory(trip=trip)
    _inv, token = _invite(trip, owner, person=galya)

    squatter = UserFactory()
    MembershipFactory(user=squatter, trip=trip)
    claim_person(person=galya, user=squatter)

    invitee = UserFactory()
    api_client.force_authenticate(user=invitee)
    resp = api_client.post(ACCEPT, {"token": token}, format="json")

    assert resp.status_code == 200, resp.content
    assert Membership.objects.filter(trip=trip, user=invitee).exists()
    galya.refresh_from_db()
    assert galya.user_id == squatter.id  # unchanged — first claim wins


# --------------------------------------------------------------------------- #
# Revocation
# --------------------------------------------------------------------------- #
def test_revoking_requires_a_reason_and_is_a_soft_delete(api_client):
    """Symmetric with every other DELETE here: blank reason -> 400 REASON_REQUIRED."""
    trip, owner = _trip_with_owner()
    inv, _token = _invite(trip, owner)
    api_client.force_authenticate(user=owner)
    url = f"/api/trips/{trip.id}/invitations/{inv.id}/"

    blank = api_client.delete(url, {}, format="json")
    assert blank.status_code == 400, blank.content
    assert blank.json()["code"] == "REASON_REQUIRED"

    ok = api_client.delete(url, {"reason": "wrong person"}, format="json")
    assert ok.status_code == 204, ok.content

    # Soft-deleted, not removed: hidden from the ACTIVE manager, still present in all_objects.
    assert not Invitation.objects.filter(pk=inv.pk).exists()
    assert Invitation.all_objects.filter(pk=inv.pk, status="disabled").exists()


def test_non_member_cannot_revoke(api_client):
    trip, owner = _trip_with_owner()
    inv, _token = _invite(trip, owner)
    api_client.force_authenticate(user=UserFactory())

    resp = api_client.delete(
        f"/api/trips/{trip.id}/invitations/{inv.id}/", {"reason": "x"}, format="json"
    )

    assert resp.status_code == 404, resp.content
    assert Invitation.objects.filter(pk=inv.pk).exists()


# --------------------------------------------------------------------------- #
# Claiming — "this participant is me"
# --------------------------------------------------------------------------- #
def test_person_user_is_read_only_on_the_write_api(api_client):
    """The CR-03 hole is closed: naming another account in a Person payload does nothing.

    Before this, ``PersonSerializer`` listed ``user`` in ``fields`` but not in
    ``read_only_fields``, so any member could POST/PATCH an arbitrary registered account onto a
    Person in their own trip — attaching a stranger with no consent from that account.
    """
    trip, owner = _trip_with_owner()
    victim = UserFactory()
    api_client.force_authenticate(user=owner)

    created = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Не Галя", "user": victim.id},
        format="json",
    )
    assert created.status_code == 201, created.content
    assert created.json()["user"] is None
    assert Person.objects.get(pk=created.json()["id"]).user_id is None

    patched = api_client.patch(
        f"/api/persons/{created.json()['id']}/", {"user": victim.id}, format="json"
    )
    assert patched.status_code == 200, patched.content
    assert Person.objects.get(pk=created.json()["id"]).user_id is None


def test_claim_attaches_the_calling_account_and_only_that_one(api_client):
    trip, owner = _trip_with_owner()
    me = PersonFactory(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=owner)

    resp = api_client.post(f"/api/persons/{me.id}/claim/", {}, format="json")

    assert resp.status_code == 200, resp.content
    assert resp.json()["user"] == owner.id
    me.refresh_from_db()
    assert me.user_id == owner.id


def test_claim_is_idempotent(api_client):
    trip, owner = _trip_with_owner()
    me = PersonFactory(trip=trip)
    api_client.force_authenticate(user=owner)

    assert api_client.post(f"/api/persons/{me.id}/claim/", {}, format="json").status_code == 200
    again = api_client.post(f"/api/persons/{me.id}/claim/", {}, format="json")

    assert again.status_code == 200, again.content


def test_claim_refuses_a_participant_someone_else_occupies(api_client):
    trip, owner = _trip_with_owner()
    taken = PersonFactory(trip=trip)
    other = UserFactory()
    MembershipFactory(user=other, trip=trip)
    claim_person(person=taken, user=other)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(f"/api/persons/{taken.id}/claim/", {}, format="json")

    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "PERSON_ALREADY_CLAIMED"
    taken.refresh_from_db()
    assert taken.user_id == other.id


def test_claim_refuses_a_caller_already_linked_in_this_trip(api_client):
    """One account maps to at most one participant per trip, or "your balance" is ambiguous."""
    trip, owner = _trip_with_owner()
    first = PersonFactory(trip=trip)
    second = PersonFactory(trip=trip)
    claim_person(person=first, user=owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(f"/api/persons/{second.id}/claim/", {}, format="json")

    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "USER_ALREADY_LINKED"
    second.refresh_from_db()
    assert second.user_id is None


def test_non_member_cannot_claim_a_participant(api_client):
    """404 from the scoped queryset — the claim body never runs."""
    trip, _owner = _trip_with_owner()
    person = PersonFactory(trip=trip)
    api_client.force_authenticate(user=UserFactory())

    resp = api_client.post(f"/api/persons/{person.id}/claim/", {}, format="json")

    assert resp.status_code == 404, resp.content
    person.refresh_from_db()
    assert person.user_id is None


# --------------------------------------------------------------------------- #
# Accountability
# --------------------------------------------------------------------------- #
def test_the_whole_lifecycle_is_audited(api_client):
    """Create, accept, claim and revoke each leave an append-only entry with an actor."""
    trip, owner = _trip_with_owner()
    galya = PersonFactory(trip=trip)
    inv, token = _invite(trip, owner, person=galya)
    invitee = UserFactory()

    api_client.force_authenticate(user=invitee)
    api_client.post(ACCEPT, {"token": token}, format="json")

    revoked, _revoked_token = _invite(trip, owner)
    disable(revoked, actor=owner, reason="not needed")

    entries = AuditLogEntry.objects.filter(trip=trip, target_type="trips.invitation")
    by_action = {e.action for e in entries}
    assert {"create", "edit", "disable"} <= by_action

    created_row = entries.get(action="create", target_id=inv.pk)
    assert created_row.actor_id == owner.id
    # The credential must never be copied into the audit snapshot in the clear.
    assert token not in str(created_row.after)

    # Accepting also audits the Person link, attributed to the invitee who consented.
    person_edit = AuditLogEntry.objects.get(
        trip=trip, target_type="trips.person", target_id=galya.pk, action="edit"
    )
    assert person_edit.actor_id == invitee.id
    assert person_edit.after["user_id"] == invitee.id
