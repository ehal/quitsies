"""Soft-delete abstract base.

A concrete model inheriting :class:`SoftDeleteModel` gets a ``status`` field and two
managers: ``objects`` (active-only, the default — so the flag is never forgotten) and
``all_objects`` (everything, the escape hatch for history/audit views). Disabling a row
flips ``status`` to ``disabled`` (service-layer ``disable()``, 02-03); rows are never
hard-deleted (DEL-01 / AUDIT-03).
"""

from django.db import models

from .managers import SoftDeleteManager


class SoftDeleteModel(models.Model):
    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        DISABLED = "disabled", "Disabled"

    status = models.CharField(
        max_length=8,
        choices=Status.choices,
        default=Status.ACTIVE,
        db_index=True,
    )

    objects = SoftDeleteManager()  # default: active only
    all_objects = models.Manager()  # escape hatch: history / audit / recompute

    class Meta:
        abstract = True
