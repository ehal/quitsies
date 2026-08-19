"""Thin admin registration for inspection ONLY.

Read-only admin so trip data is inspectable in dev/prod without exposing the per-object Delete
button, the "Delete selected" bulk hard-delete, or unaudited field edits (AUDIT-2). All
disabling/auditing goes through the service primitives (02-03), never the admin.
"""

from django.contrib import admin

from apps.common.admin import ReadOnlyAdmin

from .models import Category, Invitation, Membership, Person, Trip


@admin.register(Trip)
class TripAdmin(ReadOnlyAdmin):
    list_display = ("id", "name", "currency", "status", "created_by", "created_at")
    list_filter = ("status", "currency")
    search_fields = ("name",)


@admin.register(Membership)
class MembershipAdmin(ReadOnlyAdmin):
    list_display = ("id", "user", "trip", "role")
    list_filter = ("role",)


@admin.register(Person)
class PersonAdmin(ReadOnlyAdmin):
    list_display = ("id", "display_name", "trip", "user", "settled_by", "status")
    list_filter = ("status",)
    search_fields = ("display_name",)


@admin.register(Category)
class CategoryAdmin(ReadOnlyAdmin):
    list_display = ("id", "name", "trip", "status")
    list_filter = ("status",)


@admin.register(Invitation)
class InvitationAdmin(ReadOnlyAdmin):
    """Inspection only — and note what is NOT listed: ``token_hash``.

    Read-only admin cannot mint, accept or revoke an invite (those are service calls that must
    write an audit row), so this exists purely to answer "who did I invite and did they join?".
    The digest column is omitted because it has no operational use and its presence would invite
    someone to paste it somewhere.
    """

    list_display = (
        "id",
        "trip",
        "person",
        "created_by",
        "created_at",
        "expires_at",
        "accepted_by",
        "accepted_at",
        "status",
    )
    list_filter = ("status",)
