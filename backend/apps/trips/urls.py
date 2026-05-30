"""Trip-domain API router (mounted at ``api/`` by config/urls.py).

A DRF ``DefaultRouter`` registers the trip-scoped viewsets:

    /api/trips/            -> TripViewSet   (list/create/retrieve/update/destroy)
    /api/persons/          -> PersonViewSet (list/create/retrieve/update/destroy)

All routes are trip-membership-scoped (TripScopedQuerysetMixin + IsTripMember) and require
authentication (default IsAuthenticated). The ``api/auth/`` surface (02-02) is mounted
separately and is untouched here.
"""

from rest_framework.routers import DefaultRouter

from .views import PersonViewSet, TripViewSet

router = DefaultRouter()
router.register("trips", TripViewSet, basename="trip")
router.register("persons", PersonViewSet, basename="person")

urlpatterns = router.urls
