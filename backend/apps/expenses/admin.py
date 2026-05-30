"""Thin admin registration for inspection.

Read-leaning admin so ledger data is inspectable in dev. Disabling/auditing go through the
service primitives (Phase 2/3), not the admin — the admin is for inspection only.
"""

from django.contrib import admin

from .models import AlcoholLine, Expense, Participation, Payment, Settlement


@admin.register(Expense)
class ExpenseAdmin(admin.ModelAdmin):
    list_display = ("id", "trip", "category", "date", "total", "status", "created_by")
    list_filter = ("status",)


@admin.register(Payment)
class PaymentAdmin(admin.ModelAdmin):
    list_display = ("id", "expense", "payer", "amount", "trip", "status")
    list_filter = ("status",)


@admin.register(Participation)
class ParticipationAdmin(admin.ModelAdmin):
    list_display = ("id", "expense", "person", "ate", "drank", "trip", "status")
    list_filter = ("status",)


@admin.register(AlcoholLine)
class AlcoholLineAdmin(admin.ModelAdmin):
    list_display = ("id", "expense", "kind", "unit_price", "qty", "trip", "status")
    list_filter = ("status", "kind")


@admin.register(Settlement)
class SettlementAdmin(admin.ModelAdmin):
    list_display = ("id", "trip", "from_payer", "to_payer", "amount", "date", "status")
    list_filter = ("status",)
