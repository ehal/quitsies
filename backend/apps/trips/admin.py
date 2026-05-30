"""Thin admin registration for inspection.

Read-leaning admin so trip data is inspectable in dev. Disabling/auditing go through the
service primitives (02-03), not the admin — the admin is for inspection only.
"""

from django.contrib import admin

from .models import Category, Membership, Person, Trip


@admin.register(Trip)
class TripAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "currency", "status", "created_by", "created_at")
    list_filter = ("status", "currency")
    search_fields = ("name",)


@admin.register(Membership)
class MembershipAdmin(admin.ModelAdmin):
    list_display = ("id", "user", "trip", "role")
    list_filter = ("role",)


@admin.register(Person)
class PersonAdmin(admin.ModelAdmin):
    list_display = ("id", "display_name", "trip", "user", "settled_by", "status")
    list_filter = ("status",)
    search_fields = ("display_name",)


@admin.register(Category)
class CategoryAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "trip", "status")
    list_filter = ("status",)
