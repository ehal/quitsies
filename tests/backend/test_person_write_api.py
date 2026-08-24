"""Person create/update via the REAL API — the CR-01/CR-02 regression matrix.

These tests drive ``/api/persons/`` through DRF's APIClient (NOT ``full_clean()`` /
``validate_overlay()`` on a model instance, which is exactly the path the API bypassed —
see WR-02). They PROVE the two BLOCKER fixes on the trip-domain write path:

  * CR-02 — ``POST /api/persons/`` actually creates a Person (201), with ``trip`` bound
    server-side and membership-checked. A non-member naming a foreign trip gets a 404
    (never the old NOT-NULL 500, never a cross-trip create). A missing ``trip`` is a 404.
  * CR-01 — the same-trip + single-level ``settled_by`` overlay invariants are enforced on
    BOTH create and update: a cross-trip payer, a multi-level chain, and an explicit
    self-pointer are each rejected with a 400 and never persisted. A valid same-trip
    self-settling payer is accepted.

All assertions here are pure logic / access-control bugs, reproducible on sqlite-fast — so
NONE of these are gated behind ``@pytest.mark.postgres``. They must run on every default
``pytest`` run (the gap that let CR-01/CR-02 ship silently, WR-01). The Postgres-fidelity
tests (JSONB) stay marked separately; these isolation/overlay assertions do NOT require a
running Postgres.
"""

import pytest

from apps.audit.models import AuditLogEntry
from apps.trips.models import Person, Trip
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _trip_owned_by(owner, name="Greek Island"):
    """A trip whose owner (a member) is ``owner`` — uses the create_trip service so the
    owner Membership exists (membership scoping is what the write path gates on)."""
    return create_trip(name=name, created_by=owner)


# --------------------------------------------------------------------------- #
# CR-02 — Person create via API works, trip is bound server-side & membership-scoped
# --------------------------------------------------------------------------- #
def test_member_creates_person_201(api_client):
    """A member POSTs a Person to THEIR trip -> 201, trip bound, self-settling by default."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Женя"},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    body = resp.json()
    assert body["display_name"] == "Женя"
    # trip is bound server-side to the named (membership-checked) trip.
    assert body["trip"] == trip.id
    # default self-settling (CC-21).
    assert body["settled_by"] is None
    # the row really exists in that trip.
    person = Person.objects.get(pk=body["id"])
    assert person.trip_id == trip.id


def test_nonmember_cannot_create_person_in_foreign_trip(api_client):
    """A user POSTing a Person into a trip they don't belong to gets 404 — never a
    cross-trip create, never the old NOT-NULL 500 (CR-02 IDOR write hole)."""
    owner = UserFactory()
    outsider = UserFactory()
    trip = _trip_owned_by(owner)
    api_client.force_authenticate(user=outsider)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Intruder"},
        format="json",
    )
    assert resp.status_code == 404, resp.content
    # Nothing was created in the owner's trip.
    assert not Person.objects.filter(trip=trip, display_name="Intruder").exists()


def test_create_person_without_trip_is_404_not_500(api_client):
    """A POST with no ``trip`` is a 404 (you must name a trip you belong to) — never a 500.

    This is the direct regression for the original bug: ``trip`` unset previously hit
    ``NOT NULL constraint failed: trips_person.trip_id`` and returned an unhandled 500.
    """
    owner = UserFactory()
    _trip_owned_by(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"display_name": "Orphan"},
        format="json",
    )
    assert resp.status_code == 404, resp.content
    assert resp.status_code != 500


def test_create_person_into_unknown_trip_is_404(api_client):
    """A POST naming a non-existent trip id is a 404 (membership-scoped lookup)."""
    owner = UserFactory()
    _trip_owned_by(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": 999_999, "display_name": "Ghost"},
        format="json",
    )
    assert resp.status_code == 404, resp.content


# --------------------------------------------------------------------------- #
# CR-01 — overlay validation is enforced on CREATE (same-trip + single-level)
# --------------------------------------------------------------------------- #
def test_create_person_cross_trip_settled_by_rejected_400(api_client):
    """Creating a Person whose ``settled_by`` is a person in ANOTHER trip -> 400, not persisted.

    The cross-trip reference is the trip-isolation breach CR-01 describes (MEMBER-03).
    """
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    foreign_payer = Person.objects.create(trip=trip_b, display_name="Foreign Payer")
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip_a.id, "display_name": "Dependent", "settled_by": foreign_payer.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    assert not Person.objects.filter(trip=trip_a, display_name="Dependent").exists()


def test_create_person_chain_settled_by_rejected_400(api_client):
    """Creating a Person pointing at a payer that is ITSELF a dependent (a chain) -> 400.

    A two-level chain (new -> mid -> top) breaks the single-level invariant the Phase-3
    roll-up relies on (CC-23). Rejected, not persisted.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    top = Person.objects.create(trip=trip, display_name="Top")
    mid = Person.objects.create(trip=trip, display_name="Mid", settled_by=top)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Bottom", "settled_by": mid.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    assert not Person.objects.filter(trip=trip, display_name="Bottom").exists()


def test_create_person_same_trip_self_settling_payer_ok(api_client):
    """Creating a Person pointing at a same-trip SELF-settling payer -> 201 (valid single-level)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Payer")  # self-settling
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/",
        {"trip": trip.id, "display_name": "Dependent", "settled_by": payer.id},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    assert resp.json()["settled_by"] == payer.id


# --------------------------------------------------------------------------- #
# CR-01 — overlay validation is enforced on UPDATE (PATCH/PUT)
# --------------------------------------------------------------------------- #
def test_patch_cross_trip_settled_by_rejected_400(api_client):
    """PATCHing ``settled_by`` to a person in ANOTHER trip -> 400, original unchanged.

    This is the exact live-repro from CR-01: previously a 200 OK that persisted a cross-trip
    reference. Now a clean 400.
    """
    owner = UserFactory()
    trip_a = _trip_owned_by(owner, "Trip A")
    trip_b = _trip_owned_by(owner, "Trip B")
    p_a = Person.objects.create(trip=trip_a, display_name="A-person")
    foreign = Person.objects.create(trip=trip_b, display_name="B-person")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{p_a.id}/",
        {"settled_by": foreign.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    p_a.refresh_from_db()
    assert p_a.settled_by_id is None  # the bad reference was never persisted.


def test_patch_chain_settled_by_rejected_400(api_client):
    """PATCHing ``settled_by`` so it forms a two-level chain (bottom -> mid -> top) -> 400.

    The other CR-01 live-repro: previously a 200 OK building a forbidden chain.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    top = Person.objects.create(trip=trip, display_name="Top")
    mid = Person.objects.create(trip=trip, display_name="Mid", settled_by=top)
    bottom = Person.objects.create(trip=trip, display_name="Bottom")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{bottom.id}/",
        {"settled_by": mid.id},  # mid is itself a dependent -> chain.
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    bottom.refresh_from_db()
    assert bottom.settled_by_id is None


def test_patch_self_pointer_settled_by_rejected_400(api_client):
    """PATCHing ``settled_by`` to the person THEMSELVES -> 400 (use null for self-settling)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    p = Person.objects.create(trip=trip, display_name="Solo")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{p.id}/",
        {"settled_by": p.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "settled_by" in resp.json()
    p.refresh_from_db()
    assert p.settled_by_id is None


def test_patch_same_trip_self_settling_payer_ok(api_client):
    """PATCHing ``settled_by`` to a valid same-trip self-settling payer -> 200, persisted."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Payer")
    dependent = Person.objects.create(trip=trip, display_name="Dependent")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{dependent.id}/",
        {"settled_by": payer.id},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.settled_by_id == payer.id


def test_patch_settled_by_back_to_null_ok(api_client):
    """A dependent can be reset to self-settling via PATCH settled_by=null -> 200 (reconfig is free, TRIP-03)."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Payer")
    dependent = Person.objects.create(trip=trip, display_name="Dependent", settled_by=payer)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{dependent.id}/",
        {"settled_by": None},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.settled_by_id is None


def test_patch_unrelated_field_keeps_valid_overlay_ok(api_client):
    """PATCHing only display_name (settled_by omitted) keeps the existing valid payer -> 200.

    Proves the overlay guard does not spuriously reject a write that leaves a valid stored
    payer untouched (the ``settled_by`` omitted branch of validate()).
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Payer")
    dependent = Person.objects.create(trip=trip, display_name="Dependent", settled_by=payer)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{dependent.id}/",
        {"display_name": "Renamed"},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.display_name == "Renamed"
    assert dependent.settled_by_id == payer.id  # overlay untouched, still valid.


# --------------------------------------------------------------------------- #
# IDOR matrix extension — the Person WRITE path (settled_by cross-trip via a member)
# --------------------------------------------------------------------------- #
def test_member_cannot_reference_own_person_into_another_trip(api_client):
    """A user who is a member of BOTH trip A and trip B cannot wire a trip-A person's
    settled_by to a trip-B person — the same-trip guard holds even for a fully-authorized
    member (the authorized-member-rejected case WR-02 says is missing).

    This extends the IDOR matrix to the write path: membership alone is not enough; the
    cross-trip data reference is rejected regardless of the actor's access.
    """
    member = UserFactory()
    trip_a = _trip_owned_by(member, "A")
    trip_b = _trip_owned_by(member, "B")  # same member owns both -> fully authorized.
    a_person = Person.objects.create(trip=trip_a, display_name="A-person")
    b_person = Person.objects.create(trip=trip_b, display_name="B-person")
    api_client.force_authenticate(user=member)

    # PATCH a trip-A person to settle via a trip-B person — rejected despite full access.
    resp = api_client.patch(
        f"/api/persons/{a_person.id}/",
        {"settled_by": b_person.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    a_person.refresh_from_db()
    assert a_person.settled_by_id is None

    # And the create-side equivalent: a new trip-A person referencing a trip-B payer -> 400.
    resp = api_client.post(
        "/api/persons/",
        {"trip": trip_a.id, "display_name": "New-A", "settled_by": b_person.id},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert not Person.objects.filter(trip=trip_a, display_name="New-A").exists()


# --------------------------------------------------------------------------- #
# Server-side ?trip= list filtering — a two-trip user gets only the requested trip's persons
# --------------------------------------------------------------------------- #
def test_person_list_trip_filter_isolates_to_requested_trip(api_client):
    """A user in BOTH trip A and B gets ONLY A's persons on GET /api/persons/?trip=A.

    Before the additive ?trip= narrowing the list was scoped by membership alone, so a multi-trip
    user saw every trip's persons (leaking into participant counts / payer pickers). The membership
    scope (IDOR guard) is preserved — the filter only narrows within the user's own trips.
    """
    member = UserFactory()
    trip_a = _trip_owned_by(member, "A")
    trip_b = _trip_owned_by(member, "B")  # same member owns both -> fully authorized.
    a_person = Person.objects.create(trip=trip_a, display_name="A-person")
    b_person = Person.objects.create(trip=trip_b, display_name="B-person")
    api_client.force_authenticate(user=member)

    resp = api_client.get(f"/api/persons/?trip={trip_a.id}")
    assert resp.status_code == 200, resp.content
    # SCALE-PAGINATION: persons list is now a {next,previous,results} envelope — the ?trip= narrowing
    # is applied to the membership-scoped queryset BEFORE pagination, so the page holds only A's rows.
    ids = {row["id"] for row in resp.json()["results"]}
    assert a_person.id in ids
    assert b_person.id not in ids


# =========================================================================== #
# The audit trail for roster and trip edits.
#
# CLAUDE.md's rule is "every create/edit/disable writes an append-only AuditLogEntry with actor +
# required reason". DELETE always went through the audited soft-delete, but CREATE and PATCH went
# straight through DRF's default `serializer.save()` and left NO trace — a gap that was invisible
# while nothing in the UI called them, and stopped being invisible the moment the trip-settings
# screen shipped.
#
# It matters for this product specifically: a rename changes whose name appears on every past
# expense, and re-pointing `settled_by` changes who future bills roll up onto. Both are exactly
# what a group argues about afterwards, and the audit log is the only thing that can answer it.
# =========================================================================== #
def test_creating_a_person_writes_a_create_audit_row(api_client):
    """POST /api/persons/ -> 201 AND an ``action="create"`` row naming the actor."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/persons/", {"trip": trip.id, "display_name": "Костя"}, format="json"
    )
    assert resp.status_code == 201, resp.content

    entry = AuditLogEntry.objects.get(
        trip=trip, action="create", target_type="trips.person", target_id=resp.json()["id"]
    )
    assert entry.actor_id == owner.id
    assert entry.before is None
    assert entry.after["display_name"] == "Костя"


def test_renaming_a_person_writes_an_edit_audit_row_with_before_and_after(api_client):
    """PATCH display_name -> an ``edit`` row carrying BOTH names.

    The before/after pair is the whole point: "Женя" appearing on a bill they say they never
    shared is answerable only if the log records what the name used to be.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{person.id}/", {"display_name": "Евгений"}, format="json"
    )
    assert resp.status_code == 200, resp.content

    entry = AuditLogEntry.objects.get(
        trip=trip, action="edit", target_type="trips.person", target_id=person.id
    )
    assert entry.actor_id == owner.id
    assert entry.before["display_name"] == "Женя"
    assert entry.after["display_name"] == "Евгений"
    assert entry.reason  # accountable actions carry a non-blank reason


def test_repointing_the_payer_overlay_is_audited(api_client):
    """PATCH settled_by -> an ``edit`` row recording the old and new payer."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Женя")
    dependent = Person.objects.create(trip=trip, display_name="Галя")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/persons/{dependent.id}/", {"settled_by": payer.id}, format="json"
    )
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.settled_by_id == payer.id

    entry = AuditLogEntry.objects.get(
        trip=trip, action="edit", target_type="trips.person", target_id=dependent.id
    )
    assert entry.before["settled_by_id"] is None
    assert entry.after["settled_by_id"] == payer.id


def test_clearing_the_payer_overlay_is_not_mistaken_for_absence(api_client):
    """PATCH ``settled_by: null`` must actually SELF-SETTLE the person, and be audited.

    ``None`` is a meaningful value here, not "argument omitted" — so the service takes a sentinel
    default. Without that distinction a plain rename would silently detach every dependent from
    their payer, which moves real money.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Женя")
    dependent = Person.objects.create(trip=trip, display_name="Галя", settled_by=payer)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/persons/{dependent.id}/", {"settled_by": None}, format="json")
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.settled_by_id is None

    entry = AuditLogEntry.objects.get(
        trip=trip, action="edit", target_type="trips.person", target_id=dependent.id
    )
    assert entry.before["settled_by_id"] == payer.id
    assert entry.after["settled_by_id"] is None


def test_a_rename_does_not_detach_the_payer(api_client):
    """PATCH display_name ALONE leaves ``settled_by`` exactly as it was, and audits one change.

    This is the regression the sentinel exists to prevent: a rename that quietly re-routes who
    pays for whom would change the balances without anyone touching the overlay.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Женя")
    dependent = Person.objects.create(trip=trip, display_name="Галя", settled_by=payer)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/persons/{dependent.id}/", {"display_name": "Галина"}, format="json")
    assert resp.status_code == 200, resp.content
    dependent.refresh_from_db()
    assert dependent.display_name == "Галина"
    assert dependent.settled_by_id == payer.id


def test_a_no_op_patch_writes_no_audit_row(api_client):
    """Re-submitting the same values is accepted and records nothing.

    An audit entry that records no change is noise in the one log that has to stay readable.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/persons/{person.id}/", {"display_name": "Женя"}, format="json")
    assert resp.status_code == 200, resp.content
    assert not AuditLogEntry.objects.filter(
        action="edit", target_type="trips.person", target_id=person.id
    ).exists()


def test_renaming_a_trip_is_audited(api_client):
    """PATCH /api/trips/:id/ -> the new name is stored and an ``edit`` row records both."""
    owner = UserFactory()
    trip = _trip_owned_by(owner, name="Greek Island")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/trips/{trip.id}/", {"name": "Наксос"}, format="json")
    assert resp.status_code == 200, resp.content
    assert resp.json()["name"] == "Наксос"
    trip.refresh_from_db()
    assert trip.name == "Наксос"

    entry = AuditLogEntry.objects.get(
        trip=trip, action="edit", target_type="trips.trip", target_id=trip.id
    )
    assert entry.before["name"] == "Greek Island"
    assert entry.after["name"] == "Наксос"


def test_renaming_a_trip_cannot_change_its_currency(api_client):
    """A PATCH naming a different currency renames but leaves the currency alone.

    The currency is the scale every stored amount was split on; changing it after the fact would
    silently reinterpret the whole ledger. ``rename_trip`` only ever writes ``name``.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/trips/{trip.id}/", {"name": "Наксос", "currency": "USD"}, format="json"
    )
    assert resp.status_code == 200, resp.content
    trip.refresh_from_db()
    assert trip.name == "Наксос"
    assert trip.currency == "EUR"


def test_a_non_member_cannot_rename_a_trip(api_client):
    """The membership scope still governs the audited path -> 404, nothing written."""
    owner = UserFactory()
    outsider = UserFactory()
    trip = _trip_owned_by(owner, name="Greek Island")
    api_client.force_authenticate(user=outsider)

    resp = api_client.patch(f"/api/trips/{trip.id}/", {"name": "Взлом"}, format="json")
    assert resp.status_code == 404
    trip.refresh_from_db()
    assert trip.name == "Greek Island"
    assert not AuditLogEntry.objects.filter(target_type="trips.trip", action="edit").exists()
    assert Trip.objects.filter(name="Взлом").count() == 0


# =========================================================================== #
# Removing a participant who is still in the ACTIVE ledger.
#
# The roster is active-only but the LEDGER is not. Before this guard, one tap on «Убрать» left
# `compute_trip_balances` still emitting the removed person's id, so the core «кто кому должен»
# answer degraded to «#42 должен Жене €31.07» — and the edit screen, which rebuilds participation
# from the ACTIVE roster, would silently drop their share from any bill edited afterwards and
# re-split it over whoever remained. Money moving because someone was tidied out of a list.
# =========================================================================== #
def _expense_with(trip, owner, *people, drank=False):
    """One €30 expense in ``trip`` shared by ``people``, paid in full by the first of them."""
    from decimal import Decimal

    from apps.expenses.models import Expense, Participation, Payment
    from apps.trips.models import Category

    category = Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    expense = Expense.objects.create(
        trip=trip,
        category=category,
        date="2026-05-02",
        total=Decimal("30.00"),
        created_by=owner,
    )
    for person in people:
        Participation.objects.create(
            expense=expense, trip=trip, person=person, ate=True, drank=drank
        )
    Payment.objects.create(
        expense=expense, trip=trip, payer=people[0], amount=Decimal("30.00")
    )
    return expense


def test_cannot_remove_a_participant_who_is_in_a_recorded_expense(api_client):
    """DELETE a person with an active Participation -> 400 ``PERSON_IN_LEDGER``, nothing changes."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Женя")
    eater = Person.objects.create(trip=trip, display_name="Тимофей")
    _expense_with(trip, owner, payer, eater)
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(f"/api/persons/{eater.id}/", {"reason": "чистка"}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "PERSON_IN_LEDGER"
    eater.refresh_from_db()
    assert eater.status == Person.Status.ACTIVE


def test_cannot_remove_a_participant_who_only_paid(api_client):
    """A payer with no participation row is still in the ledger — the guard covers Payment too."""
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    payer = Person.objects.create(trip=trip, display_name="Женя")
    eater = Person.objects.create(trip=trip, display_name="Тимофей")
    # `payer` fronted the bill but did not eat: no Participation row, one Payment row.
    from decimal import Decimal

    from apps.expenses.models import Expense, Participation, Payment
    from apps.trips.models import Category

    category = Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    expense = Expense.objects.create(
        trip=trip, category=category, date="2026-05-02", total=Decimal("30.00"), created_by=owner
    )
    Participation.objects.create(expense=expense, trip=trip, person=eater, ate=True)
    Payment.objects.create(expense=expense, trip=trip, payer=payer, amount=Decimal("30.00"))
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(f"/api/persons/{payer.id}/", {"reason": "чистка"}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "PERSON_IN_LEDGER"


def test_cannot_remove_a_participant_who_is_in_a_settlement(api_client):
    """A transfer counts as the ledger too, in either direction."""
    from decimal import Decimal

    from apps.expenses.models import Settlement

    owner = UserFactory()
    trip = _trip_owned_by(owner)
    a = Person.objects.create(trip=trip, display_name="Женя")
    b = Person.objects.create(trip=trip, display_name="Толя")
    Settlement.objects.create(
        trip=trip,
        from_payer=b,
        to_payer=a,
        amount=Decimal("50.00"),
        date="2026-05-04",
        created_by=owner,
    )
    api_client.force_authenticate(user=owner)

    for person in (a, b):
        resp = api_client.delete(
            f"/api/persons/{person.id}/", {"reason": "чистка"}, format="json"
        )
        assert resp.status_code == 400, resp.content
        assert resp.json()["code"] == "PERSON_IN_LEDGER"


def test_a_participant_with_no_ledger_rows_can_still_be_removed(api_client):
    """The positive control: someone added by mistake and never used is free to remove.

    Without this the guard would be indistinguishable from "the roster is immutable", which is
    exactly the state UX-05 existed to fix.
    """
    owner = UserFactory()
    trip = _trip_owned_by(owner)
    keep = Person.objects.create(trip=trip, display_name="Женя")
    typo = Person.objects.create(trip=trip, display_name="Тимофйе")
    _expense_with(trip, owner, keep)
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(f"/api/persons/{typo.id}/", {"reason": "опечатка"}, format="json")
    assert resp.status_code == 204, resp.content
    typo.refresh_from_db()
    assert typo.status == Person.Status.DISABLED


# =========================================================================== #
# review-3 finding 18 — the roster guard was check-then-act with nothing holding the row
#
# ``assert_person_not_in_ledger`` asks "does any ACTIVE expense name this person?" and the answer
# was read with no transaction open at all: ``disable()`` opened its own, afterwards. So two
# requests arriving together — «записать счёт» naming Оля and «убрать Олю» — could both pass. The
# delete reads a ledger that does not mention her yet; the create writes a Participation charging
# her a share; the trip is left with an ACTIVE expense whose share belongs to somebody the roster
# no longer has. Exactly the state the guard exists to make impossible, reached by timing.
#
# The row lock that closes it is a Postgres effect and a no-op on sqlite-fast, so what is pinned
# here is the half that IS observable everywhere and that the fix is built on: the check and the
# status flip now happen inside ONE transaction, on a row re-read under that transaction. Without
# that, no lock anywhere could help — there would be no transaction to hold one in.
# =========================================================================== #
@pytest.mark.django_db(transaction=True)
def test_the_roster_guard_and_the_status_flip_happen_in_one_transaction(api_client, monkeypatch):
    """``transaction=True`` on purpose: the ordinary ``db`` fixture wraps every test in an atomic
    block of its own, which would make ``in_atomic_block`` True no matter what the view does."""
    from django.db import connection

    from apps.expenses import services as expense_services

    owner = UserFactory()
    trip = _trip_owned_by(owner)
    keep = Person.objects.create(trip=trip, display_name="Женя")
    typo = Person.objects.create(trip=trip, display_name="Тимофйе")
    _expense_with(trip, owner, keep)
    api_client.force_authenticate(user=owner)

    seen = {}
    real_guard = expense_services.assert_person_not_in_ledger

    def spy(person):
        # The view imports the name INSIDE perform_destroy, so it resolves this attribute at call
        # time and the patch is seen.
        seen["in_atomic_block"] = connection.in_atomic_block
        seen["pk"] = person.pk
        return real_guard(person)

    monkeypatch.setattr(expense_services, "assert_person_not_in_ledger", spy)

    resp = api_client.delete(f"/api/persons/{typo.id}/", {"reason": "опечатка"}, format="json")

    assert resp.status_code == 204, resp.content
    assert seen["pk"] == typo.id
    assert seen["in_atomic_block"] is True, (
        "the ledger guard ran outside a transaction — the window between the check and the "
        "status flip is exactly the one a concurrent expense write slips through"
    )
    typo.refresh_from_db()
    assert typo.status == Person.Status.DISABLED
