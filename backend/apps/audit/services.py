"""Reusable audit + soft-delete service primitives (no signals).

``write_audit`` and ``disable`` are the two primitives Phase-3 endpoints (AUDIT-01/02) will
call; the user-facing endpoint itself is NOT built here. Both are wrapped in
``transaction.atomic()`` so a status flip is never persisted without its audit row, and an
audit row is never persisted half-written (Pitfall 11 / T-02-15).

They raise the engine's ``DomainValidationError`` with stable codes (the same error contract
``domain/`` uses), so the Phase-3 service layer maps audit/permission failures to HTTP the
same way it maps arithmetic-guard failures.
"""

from django.db import transaction

from domain.errors import DomainValidationError

from .models import AuditLogEntry

#: write_audit/disable got a None actor or blank reason for an accountable mutation
#: (disable/edit). actor + reason are required for accountability (T-02-11).
AUDIT_ACTOR_REASON_REQUIRED = "AUDIT_ACTOR_REASON_REQUIRED"

#: disable() called with a blank/empty reason. A disable must always carry a reason
#: (the accountability requirement — AUDIT-02 foundation).
REASON_REQUIRED = "REASON_REQUIRED"

#: actions that mutate an accountable row and therefore require actor + reason.
#: "enable" (restore/un-delete) re-activates a ledger row and materially changes the computed
#: balances — it is the inverse of "disable" and just as accountable, so it must also carry a
#: non-null actor + non-blank reason (AUDIT-1/EXP-1). Omitting it let restore_expense/
#: restore_settlement re-activate a row with a blank reason, contradicting their own docstrings.
_ACCOUNTABLE_ACTIONS = ("disable", "edit", "enable")


def _trip_of(obj):
    """Resolve the Trip an auditable object belongs to.

    A Trip IS its own trip (it has no ``.trip`` attribute); every trip-child (Person,
    Category, Membership, ...) exposes ``obj.trip``. Keeping this generic lets ``disable()``
    work uniformly on the tenant root and its children (the Trip-disable case is the bug a
    naive ``obj.trip`` would hit).
    """
    from apps.trips.models import Trip

    return obj if isinstance(obj, Trip) else obj.trip


def serialize_snapshot(obj):
    """Return a plain jsonb-safe dict of a model's concrete (non-relational) fields.

    Captures local field VALUES (FKs as ``<name>_id`` ints, others as their stored value),
    skipping reverse relations and m2m — a small, stable before/after snapshot suitable for
    a ``jsonb`` column. Already-JSON-native structures (a ``JSONField`` list/dict — e.g.
    ``Expense.overlay_snapshot``, a ``[[person_id, payer_id], ...]`` array) are preserved AS-IS so
    the append-only history keeps them queryable/structured rather than degrading them to a Python
    repr string (ACCOUNTS-AUDIT-COMMON-3). Genuinely non-JSON values (Decimal, date/datetime, UUID)
    are coerced to ``str`` so the snapshot round-trips on both sqlite-fast and Postgres jsonb.
    """
    snapshot = {}
    for field in obj._meta.concrete_fields:
        value = getattr(obj, field.attname)
        if value is None or isinstance(value, (str, int, float, bool)):
            snapshot[field.attname] = value
        elif isinstance(value, (list, dict)):
            # Already JSON-native (e.g. overlay_snapshot) — preserve the structure, do not str() it.
            snapshot[field.attname] = value
        else:
            snapshot[field.attname] = str(value)
    return snapshot


@transaction.atomic
def write_audit(*, trip, actor, action, target, before, after, reason=""):
    """Persist one append-only ``AuditLogEntry``.

    For accountable actions (``disable``/``edit``) the actor must be non-null and the reason
    non-blank, else ``DomainValidationError(AUDIT_ACTOR_REASON_REQUIRED)``. ``target_type`` is
    the model's ``label_lower`` (e.g. ``"trips.person"``); ``target_id`` is its pk.
    """
    if action in _ACCOUNTABLE_ACTIONS and (actor is None or not (reason or "").strip()):
        raise DomainValidationError(
            AUDIT_ACTOR_REASON_REQUIRED,
            f"actor and reason are required for an audited '{action}'.",
        )
    return AuditLogEntry.objects.create(
        trip=trip,
        actor=actor,
        action=action,
        target_type=target._meta.label_lower,
        target_id=target.pk,
        before=before,
        after=after,
        reason=reason,
    )


@transaction.atomic
def disable(obj, *, actor, reason):
    """Soft-delete ``obj``: flip status -> disabled, save, and write a disable audit entry.

    Requires a non-blank ``reason`` (``DomainValidationError(REASON_REQUIRED)``). Captures a
    before-snapshot, flips ``status`` (saving only that field), then writes the audit entry
    with both snapshots — all inside one transaction so the flip and the audit row commit
    together (T-02-15). Returns the disabled ``obj``.
    """
    if not reason or not reason.strip():
        raise DomainValidationError(
            REASON_REQUIRED,
            "A reason is required to disable a row.",
        )
    before = serialize_snapshot(obj)
    obj.status = obj.Status.DISABLED
    obj.save(update_fields=["status"])
    after = serialize_snapshot(obj)
    write_audit(
        trip=_trip_of(obj),
        actor=actor,
        action="disable",
        target=obj,
        before=before,
        after=after,
        reason=reason,
    )
    return obj
