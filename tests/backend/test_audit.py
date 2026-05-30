"""AuditLogEntry append-only guarantee + write_audit()/disable() primitives (AUDIT-03).

Audit is written by EXPLICIT service calls (never signals) so actor + required reason +
before/after snapshots are captured per operation (locked CONTEXT decision). The append-only
guard (save() on an existing pk raises; delete() always raises) is the v1 tamper-evidence
(CC-36 / T-02-10). disable() flips status -> disabled atomically and writes the entry; it
rejects a missing actor or blank reason (T-02-11).
"""

import pytest
from django.db import IntegrityError

from apps.audit.models import AuditLogEntry
from apps.audit.services import disable, write_audit
from apps.trips.models import Person, Trip
from domain.errors import DomainValidationError

pytestmark = pytest.mark.django_db


def _trip_and_person(user):
    trip = Trip.objects.create(name="Greek Island", created_by=user)
    person = Person.objects.create(trip=trip, display_name="Grandpa")
    return trip, person


def test_write_audit_persists_entry(user):
    """write_audit(action='create', ...) creates a row with target_type/id + JSON after."""
    trip, person = _trip_and_person(user)
    entry = write_audit(
        trip=trip,
        actor=user,
        action="create",
        target=person,
        before=None,
        after={"display_name": "Grandpa"},
    )
    assert entry.pk is not None
    assert entry.action == "create"
    assert entry.target_type == "trips.person"
    assert entry.target_id == person.pk
    assert entry.after == {"display_name": "Grandpa"}
    assert entry.before is None


def test_write_audit_disable_requires_actor_and_reason(user):
    """write_audit(action='disable') with no actor or blank reason raises (T-02-11)."""
    trip, person = _trip_and_person(user)
    with pytest.raises(DomainValidationError):
        write_audit(trip=trip, actor=None, action="disable", target=person, before={}, after={}, reason="x")
    with pytest.raises(DomainValidationError):
        write_audit(trip=trip, actor=user, action="disable", target=person, before={}, after={}, reason="")


def test_disable_flips_status_and_writes_audit(user):
    """disable() flips status -> disabled, saves, and writes a disable audit entry."""
    trip, person = _trip_and_person(user)
    disable(person, actor=user, reason="duplicate")
    person.refresh_from_db()
    assert person.status == Person.Status.DISABLED
    entry = AuditLogEntry.objects.get(target_type="trips.person", target_id=person.pk, action="disable")
    assert entry.actor_id == user.id
    assert entry.reason == "duplicate"
    assert entry.before["status"] == Person.Status.ACTIVE
    assert entry.after["status"] == Person.Status.DISABLED


def test_disable_requires_reason(user):
    """disable() with a blank reason raises (reason is required — AUDIT-02 foundation)."""
    trip, person = _trip_and_person(user)
    with pytest.raises(DomainValidationError):
        disable(person, actor=user, reason="")
    person.refresh_from_db()
    assert person.status == Person.Status.ACTIVE  # not flipped


def test_audit_append_only_save_raises(user):
    """CC-36: AuditLogEntry.save() on an existing pk raises (no updates)."""
    trip, person = _trip_and_person(user)
    entry = write_audit(trip=trip, actor=user, action="create", target=person, before=None, after={})
    entry.reason = "tampered"
    with pytest.raises(IntegrityError):
        entry.save()


def test_audit_append_only_delete_raises(user):
    """CC-36: AuditLogEntry.delete() always raises (no deletes)."""
    trip, person = _trip_and_person(user)
    entry = write_audit(trip=trip, actor=user, action="create", target=person, before=None, after={})
    with pytest.raises(IntegrityError):
        entry.delete()


def test_audit_actor_nullable_for_system_events(user):
    """actor is nullable at the DB level (system create events), required only for disable/edit."""
    trip, person = _trip_and_person(user)
    entry = write_audit(trip=trip, actor=None, action="create", target=person, before=None, after={})
    assert entry.actor_id is None


@pytest.mark.postgres
def test_audit_before_after_jsonb(user):
    """JSONB fidelity (Postgres only): before/after round-trip as nested JSON dicts.

    Marked ``@pytest.mark.postgres`` — skipped on the default sqlite-fast run (the planning
    DB strategy) and exercised against the Docker/CI Postgres where ``JSONField`` maps to
    native ``jsonb`` (Pitfall 6). Proves nested structures and types survive a DB round-trip.
    """
    trip, person = _trip_and_person(user)
    before = {"status": "active", "tags": ["a", "b"], "meta": {"n": 1, "ok": True}}
    after = {"status": "disabled", "tags": [], "meta": {"n": 2, "ok": False}}
    entry = write_audit(
        trip=trip,
        actor=user,
        action="edit",
        target=person,
        before=before,
        after=after,
        reason="jsonb fidelity check",
    )
    reloaded = AuditLogEntry.objects.get(pk=entry.pk)
    assert reloaded.before == before
    assert reloaded.after == after
    assert reloaded.before["meta"]["ok"] is True
    assert reloaded.after["tags"] == []
