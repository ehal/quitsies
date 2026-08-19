"""Trip-domain API router (mounted at ``api/`` by config/urls.py).

A DRF ``DefaultRouter`` registers the trip-scoped viewsets:

    /api/trips/                    -> TripViewSet   (list/create/retrieve/update/destroy)
    /api/persons/                  -> PersonViewSet (list/create/retrieve/update/destroy)
    /api/persons/{id}/claim/       -> PersonViewSet.claim (@action) — "this participant is me"

Plus the invitation surface (MEMBER-02), appended as explicit ``path()`` routes:

    /api/trips/{id}/invitations/       -> list pending (GET) / mint (POST)
    /api/trips/{id}/invitations/{pk}/  -> revoke (DELETE, audited soft-delete)
    /api/invitations/preview/          -> PUBLIC; what a logged-out link-holder is shown
    /api/invitations/accept/           -> authenticated; the consent boundary

The two ``invitations/`` singletons take the token in the request BODY rather than the URL, so
a live credential never lands in the gunicorn/nginx/Caddy access logs — see
``InvitationTokenSerializer``. That is also why they are POSTs even though preview is a read.

Route ordering is safe by construction: ``trips/<int:trip_id>/invitations/`` is multi-segment
and can never be captured by the router's single-segment ``trips/<pk>/`` detail pattern, and
``invitations/...`` is a namespace no other app registers.

All trip-scoped routes are membership-scoped (TripScopedQuerysetMixin + IsTripMember) and
require authentication; the sole deliberate exception is the invitation preview. The
``api/auth/`` surface (02-02) is mounted separately and is untouched here.
"""

from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import (
    InvitationAcceptView,
    InvitationPreviewView,
    PersonViewSet,
    TripInvitationDetailView,
    TripInvitationsView,
    TripViewSet,
)

router = DefaultRouter()
router.register("trips", TripViewSet, basename="trip")
router.register("persons", PersonViewSet, basename="person")

urlpatterns = router.urls + [
    path(
        "trips/<int:trip_id>/invitations/",
        TripInvitationsView.as_view(),
        name="trip-invitations",
    ),
    path(
        "trips/<int:trip_id>/invitations/<int:pk>/",
        TripInvitationDetailView.as_view(),
        name="trip-invitation-detail",
    ),
    path("invitations/preview/", InvitationPreviewView.as_view(), name="invitation-preview"),
    path("invitations/accept/", InvitationAcceptView.as_view(), name="invitation-accept"),
]
