"""Root URL configuration.

Admin + the cookie-JWT auth surface (``api/auth/`` via dj-rest-auth, wired in 02-02) +
the trip/person routers (``api/`` via apps.trips.urls, wired in 02-04) + the OpenAPI
schema (``api/schema/`` via drf-spectacular) + the operational ``api/healthz/`` probe.
"""

from django.contrib import admin
from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView

from apps.accounts.views import UserPhotoView
from apps.common.views import HealthzView

urlpatterns = [
    path("admin/", admin.site.urls),
    # Operational probe — declared FIRST so it can never be shadowed by a router prefix, and
    # kept OUTSIDE the `api/` includes because it is infrastructure, not trip domain. The only
    # unauthenticated route in the API surface (apps.common.views documents why).
    path("api/healthz/", HealthzView.as_view(), name="healthz"),
    # Cookie-JWT auth: login, logout, user, token refresh + email-only registration (02-02).
    path("api/auth/", include("apps.accounts.urls")),
    # Ф4: the auth-gated avatar read. Mounted at the API root rather than under `api/auth/`
    # because it is not an auth operation — it serves ANOTHER person's photo (to a viewer who
    # shares a trip with them), and `api/auth/` is the surface for acting on your own session.
    # `name="user-photo"` is load-bearing: ``services.photo_url_for`` reverses it, and that is
    # what keeps every serialized photo URL pointing at the membership gate.
    path(
        "api/users/<int:pk>/photo/",
        UserPhotoView.as_view(),
        name="user-photo",
    ),
    # Expense surface: /api/expenses/, /api/settlements/ + the nested/explicit trip routes
    # (/api/trips/setup/, /api/trips/<id>/balances|reports/) (03-03/03-04). Mounted BEFORE the
    # trips router so the EXPLICIT literal route `trips/setup/` and the `<int:trip_id>` nested
    # singletons resolve to these views first — the trips DefaultRouter's `trips/<pk>/` detail
    # route (pk = `[^/.]+`) would otherwise capture pk="setup" and 405 a POST (a single-segment
    # collision; the multi-segment `trips/<id>/balances/` paths never collide with `trips/<pk>/$`).
    path("api/", include("apps.expenses.urls")),
    # Trip-scoped domain routers: /api/trips/, /api/persons/ (02-04).
    path("api/", include("apps.trips.urls")),
    # Ф5 — shared shopping lists: /api/shopping/lists/, /api/shopping/items/. Its OWN prefix, so
    # none of its routes can ever collide with the two `api/` routers above.
    path("api/shopping/", include("apps.shopping.urls")),
    # OpenAPI 3 schema (the 3-surface API contract).
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
]
