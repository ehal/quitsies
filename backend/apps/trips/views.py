"""Trip-scoped DRF viewsets — the access-control spine (AUTH-04, TRIP-04).

Every viewset here mixes in :class:`apps.common.mixins.TripScopedQuerysetMixin` (scopes
``get_queryset()`` by trip membership — the IDOR fix that covers LIST endpoints, which DRF
object permissions do NOT — RESEARCH Pattern 3 / Pitfall 10) and sets
``permission_classes = [IsAuthenticated, IsTripMember]`` (the default
``IsAuthenticated`` from 02-01 makes unauthenticated requests 401; ``IsTripMember`` covers
detail/write object access).

``get_object`` is deliberately NOT overridden: the scoped queryset already 404s non-members
on detail/write, and overriding ``get_object`` without calling
``self.check_object_permissions`` would skip the object permission (DRF #5232). If a future
override is ever added, it MUST call ``self.check_object_permissions(request, obj)``.
"""

from rest_framework import viewsets
from rest_framework.permissions import IsAuthenticated

from apps.common.mixins import TripScopedQuerysetMixin
from apps.common.permissions import IsTripMember

from .models import Person, Trip
from .serializers import PersonSerializer, TripSerializer
from .services import create_trip


class TripViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    """CRUD over the requesting user's trips only.

    ``queryset`` uses the default (active-only) manager — disabled trips are already hidden.
    ``trip_lookup = "memberships__user"`` scopes the list/detail to trips the user is a
    member of. ``perform_create`` delegates to the ``create_trip`` service so a new trip and
    its owner Membership are created atomically (TRIP-01/TRIP-04) — the creator is never left
    without membership of their own trip.
    """

    queryset = Trip.objects.all()
    serializer_class = TripSerializer
    trip_lookup = "memberships__user"
    permission_classes = [IsAuthenticated, IsTripMember]

    def perform_create(self, serializer):
        trip = create_trip(
            name=serializer.validated_data["name"],
            created_by=self.request.user,
            currency=serializer.validated_data.get("currency", "EUR"),
        )
        # Bind the created instance so DRF serializes the real row in the 201 response.
        serializer.instance = trip


class PersonViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    """CRUD over Persons belonging to the requesting user's trips only.

    ``trip_lookup = "trip__memberships__user"`` (the mixin default) scopes by the Person's
    trip membership. A non-member sees ``[]`` on the list and 404 on a detail of another
    trip's Person.
    """

    queryset = Person.objects.all()
    serializer_class = PersonSerializer
    trip_lookup = "trip__memberships__user"
    permission_classes = [IsAuthenticated, IsTripMember]
