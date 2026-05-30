"""Trip-scoped queryset mixin — the IDOR defense.

DRF object permissions are NOT applied to list endpoints (verified DRF behavior,
Pitfall 3/10), so scoping ``get_queryset()`` by trip membership is the only correct
enforcement point for list views. A non-member therefore gets an empty list on a list
endpoint and a 404 on a detail endpoint — never another trip's data. Pair this mixin
with :class:`apps.common.permissions.IsTripMember` on every domain viewset (AUTH-04 /
TRIP-04). The concrete wiring against the Trip/Membership models (02-03) is exercised
in 02-04's isolation tests.
"""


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
