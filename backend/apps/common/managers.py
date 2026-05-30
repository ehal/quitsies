"""Soft-delete manager.

``SoftDeleteManager.get_queryset`` filters to active rows only, so the default
``objects`` manager on a :class:`SoftDeleteModel` can never silently include disabled
rows (the classic soft-delete bug). The literal ``"active"`` is the single source of
truth shared with ``SoftDeleteModel.Status.ACTIVE`` — filtering on the string avoids a
manager -> model import cycle.
"""

from django.db import models

# Source of truth for the active status value; mirrored by
# SoftDeleteModel.Status.ACTIVE. Kept as a literal here to avoid importing the model
# (which would import this manager) — a circular import.
ACTIVE_STATUS = "active"


class SoftDeleteManager(models.Manager):
    """Default manager that returns only active (non-disabled) rows."""

    def get_queryset(self):
        return super().get_queryset().filter(status=ACTIVE_STATUS)
