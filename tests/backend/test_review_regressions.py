"""Regression tests for the code-review backend findings (TRIP-1/2/3, AUDIT-1).

Each pins a fix the prior suite left a gap for (the review flagged these as untested):
* TRIP-1 — an owner's DELETE soft-deletes (status flip + audit) instead of hard-deleting.
* TRIP-2 — demoting a payer that still has dependents is rejected (no silent 2-level chain).
* TRIP-3 — a dependent-of-a-dependent chain in setup_trip is rejected regardless of input order.
* AUDIT-1 — an ``action="enable"`` (restore) audit requires actor + non-blank reason.
"""

import pytest

from apps.audit.models import AuditLogEntry
from apps.audit.services import AUDIT_ACTOR_REASON_REQUIRED, write_audit
from apps.expenses.services import setup_trip
from apps.trips.models import Person, Trip
from apps.trips.services import create_trip
from domain.errors import DomainValidationError

from tests.backend.factories import UserFactory


# --------------------------------------------------------------------------- #
# TRIP-1 — DELETE soft-deletes (no hard delete, audited)
# --------------------------------------------------------------------------- #
def test_owner_delete_trip_soft_deletes_and_audits(db, api_client):
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(f"/api/trips/{trip.id}/", {"reason": "cancelled"}, format="json")

    assert resp.status_code == 204, resp.content
    # The row STILL EXISTS (soft-delete) — only status flipped + an audit row written.
    refreshed = Trip.all_objects.get(pk=trip.id)
    assert refreshed.status == Trip.Status.DISABLED
    assert AuditLogEntry.objects.filter(
        trip=trip, action="disable", target_type="trips.trip", target_id=trip.id
    ).exists()


def test_owner_delete_trip_blank_reason_rejected_400(db, api_client):
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(f"/api/trips/{trip.id}/", {"reason": "   "}, format="json")

    assert resp.status_code == 400, resp.content
    assert Trip.all_objects.get(pk=trip.id).status == Trip.Status.ACTIVE  # nothing changed


def test_owner_delete_person_soft_deletes(db, api_client):
    owner = UserFactory()
    result = setup_trip(
        actor=owner, name="Greek", currency="EUR", participants=[{"display_name": "Solo"}]
    )
    person_id = result["persons"][0]["id"]
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(f"/api/persons/{person_id}/", {"reason": "left trip"}, format="json")

    assert resp.status_code == 204, resp.content
    assert Person.all_objects.get(pk=person_id).status == Person.Status.DISABLED


# --------------------------------------------------------------------------- #
# TRIP-2 — demoting a payer that still has dependents is rejected
# --------------------------------------------------------------------------- #
def test_demote_payer_with_dependents_rejected_400(db, api_client):
    owner = UserFactory()
    # P (payer), D -> P (dependent), Q (another payer).
    result = setup_trip(
        actor=owner,
        name="Couples",
        currency="EUR",
        participants=[
            {"display_name": "P"},
            {"display_name": "D", "settled_by_index": 0},
            {"display_name": "Q"},
        ],
    )
    p_id, _d_id, q_id = (p["id"] for p in result["persons"])
    api_client.force_authenticate(user=owner)

    # Demote P to settle via Q while D still points at P -> would create D->P->Q chain.
    resp = api_client.patch(f"/api/persons/{p_id}/", {"settled_by": q_id}, format="json")

    assert resp.status_code == 400, resp.content
    # The live graph is unchanged (P still self-settling).
    assert Person.all_objects.get(pk=p_id).settled_by_id is None


# --------------------------------------------------------------------------- #
# TRIP-3 — setup_trip rejects a chain regardless of participant ordering
# --------------------------------------------------------------------------- #
def test_setup_trip_forward_chain_rejected_and_rolled_back(db):
    owner = UserFactory()
    # Forward reference order: p1 -> p2 (not yet wired), p2 -> p0. The committed graph would be
    # 1->2->0, a 2-level chain — inline validation used to MISS this ordering (TRIP-3).
    with pytest.raises(DomainValidationError) as exc:
        setup_trip(
            actor=owner,
            name="Chain",
            currency="EUR",
            participants=[
                {"display_name": "A"},
                {"display_name": "B", "settled_by_index": 2},
                {"display_name": "C", "settled_by_index": 0},
            ],
        )
    assert exc.value.code == "OVERLAY_INVALID"
    # Whole setup rolled back — no trip persisted.
    assert not Trip.all_objects.filter(name="Chain").exists()


# --------------------------------------------------------------------------- #
# AUDIT-1 — restore/"enable" is an accountable action (actor + reason required)
# --------------------------------------------------------------------------- #
def test_enable_audit_requires_actor_and_reason(db):
    trip = create_trip(name="t", created_by=UserFactory())
    with pytest.raises(DomainValidationError) as exc:
        write_audit(
            trip=trip, actor=None, action="enable", target=trip, before=None, after=None, reason=""
        )
    assert exc.value.code == AUDIT_ACTOR_REASON_REQUIRED
