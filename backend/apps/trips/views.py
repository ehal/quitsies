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

from django.shortcuts import get_object_or_404
from rest_framework import status as http_status
from rest_framework import viewsets
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.audit.services import disable
from apps.common.mixins import TripScopedQuerysetMixin
from apps.common.permissions import IsTripMember
from apps.common.queryparams import coerce_trip_pk_or_404, parse_optional_trip_filter
from domain.errors import DomainValidationError

from .models import Person, Trip
from .pagination import TripListPagination
from .serializers import PersonSerializer, TripSerializer
from .services import PAYER_HAS_DEPENDENTS, create_trip


class _SoftDeleteDestroyMixin:
    """Route DELETE through the audited soft-delete primitive instead of a HARD delete.

    A plain ``ModelViewSet`` wires DELETE to ``DestroyModelMixin`` -> ``instance.delete()``,
    a true row removal — violating the project's "soft-delete only (no hard deletes); every
    create/edit/disable writes an append-only AuditLogEntry with actor + required reason" rule
    (TRIP-1). This override flips ``status`` -> disabled and writes the disable audit row via
    ``apps.audit.services.disable`` (the same primitive ExpenseViewSet uses), returning 204. A
    blank reason raises ``REASON_REQUIRED`` -> 400 via the global handler. An already-disabled
    row is hidden by the active-only scoped queryset, so a re-DELETE simply 404s.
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


class TripViewSet(_SoftDeleteDestroyMixin, TripScopedQuerysetMixin, viewsets.ModelViewSet):
    """CRUD over the requesting user's trips only.

    ``queryset`` uses the default (active-only) manager — disabled trips are already hidden.
    ``trip_lookup = "memberships__user"`` scopes the list/detail to trips the user is a
    member of. ``perform_create`` delegates to the ``create_trip`` service so a new trip and
    its owner Membership are created atomically (TRIP-01/TRIP-04) — the creator is never left
    without membership of their own trip.
    """

    # Deterministic default ordering so page boundaries are stable across requests (the membership
    # scope is applied on top by TripScopedQuerysetMixin.get_queryset).
    queryset = Trip.objects.all().order_by("id")
    serializer_class = TripSerializer
    trip_lookup = "memberships__user"
    permission_classes = [IsAuthenticated, IsTripMember]
    pagination_class = TripListPagination  # {next,previous,results} envelope (page_size 50)

    def perform_create(self, serializer):
        trip = create_trip(
            name=serializer.validated_data["name"],
            created_by=self.request.user,
            currency=serializer.validated_data.get("currency", "EUR"),
        )
        # Bind the created instance so DRF serializes the real row in the 201 response.
        serializer.instance = trip


class PersonViewSet(_SoftDeleteDestroyMixin, TripScopedQuerysetMixin, viewsets.ModelViewSet):
    """CRUD over Persons belonging to the requesting user's trips only.

    ``trip_lookup = "trip__memberships__user"`` (the mixin default) scopes by the Person's
    trip membership. A non-member sees ``[]`` on the list and 404 on a detail of another
    trip's Person.

    CREATE (CR-02): ``trip`` is read-only in the serializer (a client must not mass-assign a
    Person into an arbitrary trip — RESEARCH Pattern 3 IDOR write hole). The target trip is
    taken from the request payload's ``trip`` but resolved through the membership-scoped
    queryset, so a non-member who names a foreign ``trip`` gets a 404 (never a successful
    cross-trip create, never the old NOT-NULL 500). ``perform_create`` then binds ``trip``
    server-side. The resolved trip is also handed to the serializer via ``get_serializer_context``
    so the overlay guard (CR-01) validates ``settled_by`` against the correct trip on create.
    """

    # Deterministic default ordering so page boundaries are stable; get_queryset() below layers the
    # membership scope + the additive ?trip= narrowing on top (order_by survives a later .filter()).
    queryset = Person.objects.all().order_by("id")
    serializer_class = PersonSerializer
    trip_lookup = "trip__memberships__user"
    permission_classes = [IsAuthenticated, IsTripMember]
    pagination_class = TripListPagination  # {next,previous,results} envelope (page_size 50)

    def get_queryset(self):
        """Membership scope (IDOR guard) + an ADDITIVE ``?trip=`` narrowing (mirrors CategoryViewSet).

        ``super().get_queryset()`` resolves to ``TripScopedQuerysetMixin`` (``_SoftDeleteDestroyMixin``
        defines no ``get_queryset``), keeping the membership scope as the IDOR guard in EVERY branch.
        When the ``?trip=`` query param is present we narrow by ``trip_id`` so a user who belongs to
        ≥2 trips sees only the requested trip's Persons (the participant-leak fix); without it the
        scope is unchanged. The filter carries no ``?trip=`` on pk-based detail actions
        (retrieve/update/destroy/restore), so it is a no-op there.
        """
        qs = super().get_queryset()
        # A non-integer ?trip= is a clean 400 (parse_optional_trip_filter), never a 500 from
        # filter(trip_id="abc"); a missing/empty value leaves the membership scope unchanged (TRIPS-2).
        trip_id = parse_optional_trip_filter(self.request.query_params.get("trip"))
        if trip_id is not None:
            qs = qs.filter(trip_id=trip_id)
        return qs

    def _scoped_trip(self):
        """Resolve the create-target trip from the request, membership-checked (cached).

        The client specifies ``trip`` in the payload; we look it up through the trips the
        requesting user is a member of, so a foreign/unknown ``trip`` 404s before any insert.
        A missing ``trip`` also 404s (you must name the trip you are adding a Person to). The
        result is cached on the instance so the lookup runs once per request despite
        ``get_serializer_context`` and ``perform_create`` both needing it.
        """
        if not hasattr(self, "_scoped_trip_cache"):
            # Missing/malformed ``trip`` -> 404 (TRIPS-2): coerce_trip_pk_or_404 raises Http404 on
            # None/''/non-int, so a non-numeric ``trip`` no longer 500s in get_object_or_404(pk=...).
            trip_id = coerce_trip_pk_or_404(self.request.data.get("trip"))
            self._scoped_trip_cache = get_object_or_404(
                Trip.objects.filter(memberships__user=self.request.user).distinct(),
                pk=trip_id,
            )
        return self._scoped_trip_cache

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        # On create the serializer needs the resolved trip both to bind it and to validate
        # settled_by against the right trip (CR-01). On update, trip comes from the instance.
        # Guarded by getattr(request) so drf-spectacular schema generation (no request) is safe.
        if getattr(self, "action", None) == "create" and getattr(self, "request", None) is not None:
            ctx["trip"] = self._scoped_trip()
        return ctx

    def perform_create(self, serializer):
        # trip is read-only in the serializer; bind the membership-checked trip server-side.
        serializer.save(trip=self._scoped_trip())

    def perform_destroy(self, instance):
        """Refuse to disable a payer that still has ACTIVE dependents (TRIPS-1).

        ``validate_overlay``/``Person.clean`` already block *demoting* a payer-with-dependents on
        the PATCH path; this is the symmetric DELETE guard. Disabling such a payer would leave its
        active dependents pointing at a now-disabled, roster-invisible payer node that the ledger
        still rolls charges onto — money attributed to a person the UI/balances/reports can no
        longer name, breaking the core "who owes whom" guarantee. Re-home or self-settle each
        dependent first. ``dependents`` is the ACTIVE-only reverse manager (tombstones excluded).
        The ``DomainValidationError`` maps to a clean 400 via the global handler (same contract as
        ``OVERLAY_INVALID``); only then do we delegate to the audited soft-delete.
        """
        if instance.dependents.exists():
            raise DomainValidationError(
                PAYER_HAS_DEPENDENTS,
                "Cannot disable a payer that still has dependents; "
                "re-home or self-settle each dependent first.",
            )
        super().perform_destroy(instance)
