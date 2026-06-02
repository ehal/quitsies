"""Append-only manager for the audit log.

``AppendOnlyManager`` allows reads and INSERTs but raises on every BULK mutation
(``update`` / ``delete`` / ``bulk_update``). Combined with the model's instance-level
``save()``/``delete()`` guards, the audit log has NO code path — instance OR QuerySet,
including reverse relations such as ``trip.audit_entries.all().delete()`` — that can alter
or remove an existing row (CC-36 / T-02-10). The instance guards alone were insufficient:
``QuerySet.update()``/``QuerySet.delete()`` do NOT call ``Model.save()``/``Model.delete()``,
so they bypassed them entirely (ACCOUNTS-AUDIT-COMMON-1). DB-level trigger hardening + a
cryptographic hash chain are deferred to the public-release phase (the row shape reserves a
``prev_hash`` column for that — see models).
"""

from django.db import IntegrityError, models


class AppendOnlyQuerySet(models.QuerySet):
    """A QuerySet whose bulk-mutation methods raise — closing the ``update()``/``delete()`` hole.

    ``QuerySet.update()`` and ``QuerySet.delete()`` operate at the SQL level and never invoke the
    model's instance ``save()``/``delete()`` guards, so without this an
    ``AuditLogEntry.objects.filter(...).update(...)`` / ``.delete()`` (and the same via a reverse
    relation like ``trip.audit_entries.all().delete()``) silently mutated/erased audit rows.
    Raising here closes that vector for every queryset the manager hands out, including related
    managers. INSERTs (``objects.create`` / ``bulk_create`` — a fresh-pk write) stay allowed.
    """

    def update(self, *args, **kwargs):
        raise IntegrityError(
            "AuditLogEntry is append-only; bulk updates are forbidden (CC-36)."
        )

    def delete(self, *args, **kwargs):
        raise IntegrityError(
            "AuditLogEntry is append-only; bulk deletes are forbidden (CC-36)."
        )

    def bulk_update(self, *args, **kwargs):
        raise IntegrityError(
            "AuditLogEntry is append-only; bulk updates are forbidden (CC-36)."
        )


class AppendOnlyManager(models.Manager.from_queryset(AppendOnlyQuerySet)):
    """Reads + inserts allowed; every bulk-mutation helper raises (via ``AppendOnlyQuerySet``).

    Inserts go through ``AuditLogEntry.objects.create`` (a fresh-pk save the model's ``save()``
    guard permits). ``update``/``delete``/``bulk_update`` raise ``IntegrityError`` at both the
    manager and queryset level.
    """
