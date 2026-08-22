"""Thin, read-only admin registration for inspection ONLY (mirrors apps.expenses.admin).

Read-only so nothing here can be hard-deleted or edited outside the service primitives — which is
what keeps «что купили» on an archived list a truthful record of what a bill contained.
"""

from django.contrib import admin

from apps.common.admin import ReadOnlyAdmin

from .models import ListItem, ListPresence, ShoppingList


@admin.register(ShoppingList)
class ShoppingListAdmin(ReadOnlyAdmin):
    list_display = ("id", "trip", "name", "is_alcohol", "archived_at", "expense", "status")
    list_filter = ("status", "is_alcohol")


@admin.register(ListItem)
class ListItemAdmin(ReadOnlyAdmin):
    list_display = (
        "id",
        "shopping_list",
        "title",
        "qty_text",
        "is_alcohol",
        "is_checked",
        "trip",
        "status",
    )
    list_filter = ("status", "is_alcohol", "is_checked")


@admin.register(ListPresence)
class ListPresenceAdmin(ReadOnlyAdmin):
    list_display = ("id", "shopping_list", "user", "person", "last_seen_at")
