"""Shared admin base — inspection-only (no mutation via the Django admin).

The project's hard rule is "soft-delete only (no hard deletes); every create/edit/disable writes
an append-only AuditLogEntry with actor + required reason". The default ``admin.ModelAdmin``
exposes the per-object Delete button, the "Delete selected" bulk action (real hard DELETEs), and
direct field edits — every one of which bypasses ``status``-flip + audit + reason (AUDIT-2). The
admin docstrings already claim "inspection only"; ``ReadOnlyAdmin`` ENFORCES that.
"""

from django.contrib import admin


class ReadOnlyAdmin(admin.ModelAdmin):
    """Register soft-delete / ledger models read-only: list + read-only detail, NO mutation.

    Add / change / delete (incl. the "Delete selected" bulk action) are all disabled so the
    Django admin can never hard-delete a row or apply an unaudited field edit. Inspection still
    works: ``has_view_permission`` (Django default) keeps the list and a read-only detail view for
    a user with view/change perms (a superuser has both). All mutation goes through the audited
    service primitives instead.
    """

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
