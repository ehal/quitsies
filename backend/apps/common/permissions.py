"""Trip membership object permission.

``IsTripMember`` resolves the trip from the object under access (the object itself if it
is a Trip, otherwise ``obj.trip``) and checks that the requesting user has a Membership
in that trip. This complements :class:`apps.common.mixins.TripScopedQuerysetMixin`:
the mixin covers list endpoints (which DRF object perms do not), this permission covers
detail/write access (AUTH-04).

Trip and Membership are defined in apps.trips in 02-03. They are imported lazily via
``django.apps.apps.get_model`` inside ``has_object_permission`` so this module imports
cleanly in Wave 0 — before the trips models exist. The concrete membership check is
exercised in 02-04's isolation tests.
"""

from rest_framework import permissions


class IsTripMember(permissions.BasePermission):
    """Allow access only to users who are members of the object's trip."""

    def has_object_permission(self, request, view, obj):
        from django.apps import apps

        Trip = apps.get_model("trips", "Trip")
        Membership = apps.get_model("trips", "Membership")

        trip = obj if isinstance(obj, Trip) else obj.trip
        return Membership.objects.filter(trip=trip, user=request.user).exists()
