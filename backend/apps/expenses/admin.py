"""Thin admin registration for inspection ONLY.

Read-only admin so ledger data is inspectable without exposing the per-object Delete button, the
"Delete selected" bulk hard-delete, or unaudited field edits (AUDIT-2). All disabling/auditing
goes through the service primitives (Phase 2/3), never the admin.
"""

from django.contrib import admin

from apps.common.admin import ReadOnlyAdmin

from .models import AlcoholLine, Expense, Participation, Payment, PersonalItem, Settlement


@admin.register(Expense)
class ExpenseAdmin(ReadOnlyAdmin):
    # ``hidden_from_feed`` is listed because a toast-undone expense is invisible in the app's
    # history feed by design — the admin is then the only place it can be eyeballed.
    list_display = (
        "id", "trip", "category", "date", "total", "status", "hidden_from_feed", "created_by",
    )
    list_filter = ("status", "hidden_from_feed")


@admin.register(Payment)
class PaymentAdmin(ReadOnlyAdmin):
    list_display = ("id", "expense", "payer", "amount", "trip", "status")
    list_filter = ("status",)


@admin.register(Participation)
class ParticipationAdmin(ReadOnlyAdmin):
    list_display = ("id", "expense", "person", "ate", "drank", "trip", "status")
    list_filter = ("status",)


@admin.register(AlcoholLine)
class AlcoholLineAdmin(ReadOnlyAdmin):
    list_display = ("id", "expense", "kind", "unit_price", "qty", "trip", "status")
    list_filter = ("status", "kind")


@admin.register(PersonalItem)
class PersonalItemAdmin(ReadOnlyAdmin):
    list_display = ("id", "expense", "person", "title", "amount", "trip", "status")
    list_filter = ("status",)


@admin.register(Settlement)
class SettlementAdmin(ReadOnlyAdmin):
    list_display = ("id", "trip", "from_payer", "to_payer", "amount", "date", "status")
    list_filter = ("status",)
