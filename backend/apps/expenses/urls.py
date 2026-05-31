"""Expense API router (mounted at ``api/`` by config/urls.py).

A DRF ``DefaultRouter`` registers the trip-scoped expense + settlement viewsets:

    /api/expenses/                -> ExpenseViewSet (list/create/retrieve/update/destroy)
    /api/expenses/{id}/restore/   -> ExpenseViewSet.restore (@action)
    /api/settlements/             -> SettlementViewSet (list/create/destroy)
    /api/settlements/{id}/restore/ -> SettlementViewSet.restore (@action)

FLAT router routes (Pitfall 8 / Open Question 2): ``trip`` is resolved from the payload/query
via ``_scoped_trip``, consistent with Phase-2's ``/api/persons/``. The NESTED singleton reads
(``/api/trips/{id}/balances|reports/`` + the guided ``/api/trips/setup/``) are appended below as
plain ``path()`` views with a ``trip_id`` kwarg (Plan 04). All routes are trip-membership-scoped
(TripScopedQuerysetMixin + IsTripMember, or membership-scoped trip resolution on the singletons)
and require authentication.
"""

from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import (
    BalancesView,
    ExpenseViewSet,
    ReportsView,
    SettlementViewSet,
    TripSetupView,
)

router = DefaultRouter()
router.register("expenses", ExpenseViewSet, basename="expense")
router.register("settlements", SettlementViewSet, basename="settlement")

# Nested singleton reads + the guided trip-setup CREATE (Plan 04) — appended AFTER the router
# routes; do not clobber them. ``trips/setup/`` is listed before the ``trips/<int:trip_id>/...``
# patterns; an ``<int:trip_id>`` converter never matches the literal "setup", so order is safe
# either way, but the explicit-route-first ordering keeps intent obvious.
urlpatterns = router.urls + [
    path("trips/setup/", TripSetupView.as_view(), name="trip-setup"),
    path("trips/<int:trip_id>/balances/", BalancesView.as_view(), name="trip-balances"),
    path("trips/<int:trip_id>/reports/", ReportsView.as_view(), name="trip-reports"),
]
