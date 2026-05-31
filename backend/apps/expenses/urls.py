"""Expense API router (mounted at ``api/`` by config/urls.py).

A DRF ``DefaultRouter`` registers the trip-scoped expense viewset:

    /api/expenses/              -> ExpenseViewSet (list/create/retrieve/update/destroy)
    /api/expenses/{id}/restore/ -> ExpenseViewSet.restore (@action)

FLAT router routes (Pitfall 8 / Open Question 2): ``trip`` is resolved from the payload/query
via ``_scoped_trip``, consistent with Phase-2's ``/api/persons/``. The nested singleton reads
(``/api/trips/{id}/balances|reports/``) are Plan 04's concern. All routes are
trip-membership-scoped (TripScopedQuerysetMixin + IsTripMember) and require authentication.
"""

from rest_framework.routers import DefaultRouter

from .views import ExpenseViewSet

router = DefaultRouter()
router.register("expenses", ExpenseViewSet, basename="expense")

urlpatterns = router.urls
