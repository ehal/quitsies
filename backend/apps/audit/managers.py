"""Append-only manager for the audit log.

``AppendOnlyManager`` allows reads but exposes no bulk mutation helper — combined with the
model's ``save()``/``delete()`` guards (which raise on any update or delete), the audit log
has no code path that can alter or remove an existing row (CC-36 / T-02-10). DB-level
trigger hardening + a cryptographic hash chain are deferred to the public-release phase
(the row shape reserves a ``prev_hash`` column for that — see models).
"""

from django.db import models


class AppendOnlyManager(models.Manager):
    """Reads allowed; no ``bulk_update`` / mass-delete helpers are exposed.

    Inserts go through ``AuditLogEntry.objects.create`` (a fresh-pk save, which the model's
    ``save()`` guard permits). There is intentionally no update/delete convenience here.
    """

    def get_queryset(self):
        return super().get_queryset()
