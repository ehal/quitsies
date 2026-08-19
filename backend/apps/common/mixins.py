"""Trip-scoped queryset mixin — the IDOR defense.

DRF object permissions are NOT applied to list endpoints (verified DRF behavior,
Pitfall 3/10), so scoping ``get_queryset()`` by trip membership is the only correct
enforcement point for list views. A non-member therefore gets an empty list on a list
endpoint and a 404 on a detail endpoint — never another trip's data. Pair this mixin
with :class:`apps.common.permissions.IsTripMember` on every domain viewset (AUTH-04 /
TRIP-04). The concrete wiring against the Trip/Membership models (02-03) is exercised
in 02-04's isolation tests.

Also hosts :class:`SoftDeleteDestroyMixin` — the shared "DELETE means audited soft-delete"
override every trip-scoped ``ModelViewSet`` mixes in (Trip, Person, Category).
"""

from rest_framework import status as http_status
from rest_framework.response import Response

from apps.audit.services import disable


class TripScopedQuerysetMixin:
    """Scope a DRF viewset's queryset to trips the requesting user is a member of.

    ``trip_lookup`` is the ORM path from the model to the membership's user. It defaults
    to ``"trip__memberships__user"`` for trip-child models (Person, Category, ...) and is
    overridden to ``"memberships__user"`` on the Trip viewset itself.
    """

    trip_lookup = "trip__memberships__user"

    def get_queryset(self):
        qs = super().get_queryset()
        return qs.filter(**{self.trip_lookup: self.request.user}).distinct()


class SoftDeleteDestroyMixin:
    """Route a viewset's DELETE through the audited soft-delete primitive, never a hard delete.

    A plain ``ModelViewSet`` wires DELETE to ``DestroyModelMixin`` -> ``instance.delete()``, a true
    row removal — violating the project's "soft-delete only; every disable writes an append-only
    AuditLogEntry with actor + required reason" rule (TRIP-1). This override flips ``status`` ->
    disabled and writes the disable audit row via :func:`apps.audit.services.disable`, returning
    204. A blank reason raises ``REASON_REQUIRED`` -> 400 via the global handler. An
    already-disabled row is hidden by the active-only scoped queryset, so a re-DELETE simply 404s.

    Lives in ``common`` because three viewsets need it (Trip, Person, Category) across two apps —
    an ``apps.expenses`` viewset importing a private mixin out of ``apps.trips.views`` would be a
    view-layer cross-app dependency for no reason.
    """

    def perform_destroy(self, instance):
        disable(
            instance,
            actor=self.request.user,
            reason=self.request.data.get("reason", ""),
        )

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        self.perform_destroy(instance)  # REASON_REQUIRED propagates -> 400 (global handler)
        return Response(status=http_status.HTTP_204_NO_CONTENT)
