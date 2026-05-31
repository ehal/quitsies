"""Root URL configuration.

Admin + the cookie-JWT auth surface (``api/auth/`` via dj-rest-auth, wired in 02-02) +
the trip/person routers (``api/`` via apps.trips.urls, wired in 02-04) + the OpenAPI
schema (``api/schema/`` via drf-spectacular).
"""

from django.contrib import admin
from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView

urlpatterns = [
    path("admin/", admin.site.urls),
    # Cookie-JWT auth: login, logout, user, token refresh + email-only registration (02-02).
    path("api/auth/", include("apps.accounts.urls")),
    # Expense surface: /api/expenses/, /api/settlements/ + the nested/explicit trip routes
    # (/api/trips/setup/, /api/trips/<id>/balances|reports/) (03-03/03-04). Mounted BEFORE the
    # trips router so the EXPLICIT literal route `trips/setup/` and the `<int:trip_id>` nested
    # singletons resolve to these views first — the trips DefaultRouter's `trips/<pk>/` detail
    # route (pk = `[^/.]+`) would otherwise capture pk="setup" and 405 a POST (a single-segment
    # collision; the multi-segment `trips/<id>/balances/` paths never collide with `trips/<pk>/$`).
    path("api/", include("apps.expenses.urls")),
    # Trip-scoped domain routers: /api/trips/, /api/persons/ (02-04).
    path("api/", include("apps.trips.urls")),
    # OpenAPI 3 schema (the 3-surface API contract).
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
]
