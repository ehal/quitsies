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
    # Trip-scoped domain routers: /api/trips/, /api/persons/ (02-04).
    path("api/", include("apps.trips.urls")),
    # Expense surface: /api/expenses/ (composite create, history, breakdown, edit/disable/restore) (03-03).
    path("api/", include("apps.expenses.urls")),
    # OpenAPI 3 schema (the 3-surface API contract).
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
]
