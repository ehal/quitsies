"""Append-only audit log (AUDIT-03 / CC-36).

Every accountable mutation (create / disable / edit) is recorded as one immutable
``AuditLogEntry`` written by an EXPLICIT service call (never a signal — locked CONTEXT
decision), so the actor, the required reason, and precise before/after JSONB snapshots are
captured per operation.

V1 tamper-evidence is APP-LAYER append-only (T-02-10):
    * ``save()`` raises ``IntegrityError`` when the row already has a pk — no instance updates.
    * ``delete()`` always raises ``IntegrityError`` — no instance deletes.
    * :class:`apps.audit.managers.AppendOnlyManager` (built on ``AppendOnlyQuerySet``) raises on
      ``update`` / ``delete`` / ``bulk_update`` too, so the BULK-ORM vectors
      (``objects.filter(...).update()/.delete()`` and reverse relations like
      ``trip.audit_entries.all().delete()``) cannot bypass the instance guards (ACCOUNTS-AUDIT-COMMON-1).
There is no code path (instance or QuerySet) that mutates an audit row. DB-trigger hardening +
a cryptographic hash chain are DEFERRED to the public-release phase; the row shape already
reserves a future ``prev_hash`` column (commented below) so that hardening is a
NON-BREAKING additive migration (Pitfall 9).

``before``/``after`` are ``JSONField`` — native ``jsonb`` on Postgres (Pitfall 6). The
JSONB round-trip fidelity is proven by a ``@pytest.mark.postgres`` test (02-03 Task 3);
the append-only + reason guards run on sqlite-fast.
"""

from django.conf import settings
from django.db import IntegrityError, models

from .managers import AppendOnlyManager


class AuditLogEntry(models.Model):
    """One immutable audit record. Append-only: no update or delete code path exists."""

    trip = models.ForeignKey(
        "trips.Trip",
        on_delete=models.PROTECT,
        related_name="audit_entries",
    )
    # Nullable at the DB level for system-originated events; the SERVICE requires a non-null
    # actor for disable/edit (write_audit guard) — CC-36's "nullable actor is the bug" is
    # enforced on the write path, not relaxed at the column.
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="audit_entries",
    )
    action = models.CharField(max_length=16)  # "create" | "disable" | "enable" | "edit"
    target_type = models.CharField(max_length=64)  # e.g. "trips.person" (label_lower)
    target_id = models.BigIntegerField()
    before = models.JSONField(null=True)  # native jsonb on Postgres
    after = models.JSONField(null=True)
    reason = models.TextField(blank=True)  # required for disable/edit (enforced in service)
    created_at = models.DateTimeField(auto_now_add=True)
    # FUTURE (deferred to public release): prev_hash = models.CharField(max_length=64,
    #   null=True, blank=True) — reserves the row shape for the tamper-evident hash chain
    #   (Pitfall 9) so adding it later is a non-breaking additive migration. Do NOT implement
    #   the chain in Phase 2.

    objects = AppendOnlyManager()

    class Meta:
        indexes = [
            models.Index(fields=["trip"], name="idx_audit_trip"),
            models.Index(fields=["target_type", "target_id"], name="idx_audit_target"),
            # SCALE-AUDIT-INDEX: enables time-range audit queries (created_at__gte=...) without a
            # full scan as the append-only log grows. No behavior change.
            models.Index(fields=["created_at"], name="idx_audit_created_at"),
        ]
        ordering = ["created_at", "id"]

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise IntegrityError(
                "AuditLogEntry is append-only; updates are forbidden (CC-36)."
            )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise IntegrityError(
            "AuditLogEntry is append-only; deletes are forbidden (CC-36)."
        )

    def __str__(self):
        return f"{self.action} {self.target_type}#{self.target_id} @ {self.created_at:%Y-%m-%d}"
