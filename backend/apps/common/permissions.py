"""Trip membership permission (object-level AND view-level).

``IsTripMember`` enforces trip membership at two DRF hook points:

* ``has_object_permission`` — for CRUD viewsets, resolves the trip from the object under
  access (the object itself if it is a Trip, else ``obj.trip``) and checks the requester has
  a Membership. DRF calls this only when a view runs ``check_object_permissions(obj)`` (e.g.
  ``ModelViewSet`` detail/write via ``get_object``).
* ``has_permission`` — for the nested singleton ``APIView``s (``/api/trips/{trip_id}/balances|
  reports/``), which resolve the trip directly with ``get_object_or_404`` and NEVER call
  ``check_object_permissions`` — so ``has_object_permission`` alone would be a silent no-op
  there (WR-01). When the URLconf supplies a ``trip_id`` kwarg, ``has_permission`` resolves
  that trip and, for a non-member (or unknown id), raises ``Http404`` — the SAME 404 the views'
  own membership-scoped ``get_object_or_404`` returns. This makes the permission a REAL second
  enforcement layer (a refactor dropping the queryset scoping is still caught here) WITHOUT
  changing the no-existence-leak contract: a stranger gets 404, never a 403 that would confirm
  the trip exists (T-03-17). The two layers agree on 404.

This complements :class:`apps.common.mixins.TripScopedQuerysetMixin` (which covers LIST
endpoints — DRF object perms do not — Pitfall 10). For collection routes with no ``trip_id``
kwarg (the flat ``/api/expenses/`` etc.), ``has_permission`` returns ``True`` and the
membership-scoped queryset remains the list-IDOR guard, exactly as before.

Trip and Membership are defined in apps.trips in 02-03. They are imported lazily via
``django.apps.apps.get_model`` so this module imports cleanly in Wave 0 — before the trips
models exist. The concrete membership check is exercised in 02-04's isolation tests.
"""

from django.http import Http404
from rest_framework import permissions
from rest_framework.exceptions import PermissionDenied

#: The Membership role stamped on whoever created the trip (``trips.services.create_trip``).
#: Duplicated as a bare string rather than imported, for the same reason the model lookups below
#: go through ``apps.get_model``: this module must import cleanly before ``apps.trips`` exists.
ROLE_OWNER = "owner"


def is_trip_owner(user, trip) -> bool:
    """True when ``user`` holds the ``owner`` Membership of ``trip``.

    THE ROLE WAS MODELLED IN 02-03 AND READ NOWHERE. ``create_trip`` has always stamped
    ``role="owner"`` on the creator and ``accept_invitation`` ``role="member"`` on everyone else,
    but until this function a grep for ``"owner"`` across the whole backend returned exactly one
    line — the one that writes it. So «кто здесь главный» was recorded and never asked, and the
    destructive trip-level operations were open to every member of the trip.

    Ownership is read from the Membership row and from nothing else. ``Trip.created_by`` looks
    like a second answer, and deliberately is not consulted: two sources for one fact drift, and
    the Membership is the row every access decision in this codebase already turns on.
    """
    from django.apps import apps

    Membership = apps.get_model("trips", "Membership")
    return Membership.objects.filter(trip=trip, user=user, role=ROLE_OWNER).exists()


def assert_trip_owner(user, trip):
    """Raise DRF ``PermissionDenied`` (403) unless ``user`` owns ``trip``.

    403, NOT 404 — and that is not a slip of the no-existence-leak contract (T-03-17). The caller
    reaching this line has ALREADY passed the membership-scoped queryset, so they are a member and
    already know the trip exists; there is nothing left to hide from them, and answering 404 would
    tell a member their own trip had vanished. A stranger never gets here at all: the scoped
    queryset 404s them first, which is exactly why this check belongs after ``get_object()`` and
    not in a ``has_permission`` hook.
    """
    if not is_trip_owner(user, trip):
        raise PermissionDenied(
            "Only the trip owner can do this. Ask whoever created the trip."
        )


class IsTripMember(permissions.BasePermission):
    """Allow access only to users who are members of the trip.

    Enforces at BOTH the view level (``has_permission``, for the nested ``trip_id`` singletons)
    and the object level (``has_object_permission``, for CRUD viewset detail/write).
    """

    def _is_member(self, request, trip):
        from django.apps import apps

        Membership = apps.get_model("trips", "Membership")
        return Membership.objects.filter(trip=trip, user=request.user).exists()

    def has_permission(self, request, view):
        """Enforce membership on views that name the trip in the URL (the nested singletons).

        Resolves a ``trip_id`` URL kwarg to its Trip and asserts the requester is a member — the
        REAL enforcement on ``BalancesView`` / ``ReportsView`` (WR-01), which never invoke
        ``check_object_permissions``. When there is no ``trip_id`` kwarg (a collection route like
        ``/api/expenses/``), returns ``True`` and the membership-scoped queryset stays the
        list-IDOR guard.

        For a non-member, or a missing/unknown ``trip_id``, raises ``Http404`` rather than
        returning ``False`` — returning ``False`` would surface as a 403 that LEAKS the trip's
        existence to a stranger, whereas the views' own ``get_object_or_404`` returns 404. Raising
        404 keeps both layers in agreement and preserves the no-existence-leak contract (T-03-17).
        Authentication is enforced separately (``IsAuthenticated`` runs first -> 401 for unauth).
        """
        trip_id = getattr(view, "kwargs", {}).get("trip_id")
        if trip_id is None:
            return True

        from django.apps import apps

        Trip = apps.get_model("trips", "Trip")
        trip = Trip.objects.filter(pk=trip_id).first()
        if trip is None or not self._is_member(request, trip):
            # 404 (not 403) — never confirm a foreign trip's existence to a non-member.
            raise Http404("trip not found")
        return True

    def has_object_permission(self, request, view, obj):
        from django.apps import apps

        Trip = apps.get_model("trips", "Trip")

        trip = obj if isinstance(obj, Trip) else obj.trip
        return self._is_member(request, trip)
