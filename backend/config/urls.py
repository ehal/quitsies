"""Root URL configuration.

Admin + the cookie-JWT auth surface (``api/auth/`` via dj-rest-auth, wired in 02-02).
The trip/person/category routers (``api/``) are wired in 02-04.
"""

from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path("admin/", admin.site.urls),
    # Cookie-JWT auth: login, logout, user, token refresh + email-only registration (02-02).
    path("api/auth/", include("apps.accounts.urls")),
    # path("api/", include("apps.trips.urls")),                             # 02-04
]
