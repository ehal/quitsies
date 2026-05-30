"""Root URL configuration.

Minimal for Wave 0 — admin only. The auth routes (``api/auth/`` via dj-rest-auth)
are wired in 02-02 and the trip/person/category routers (``api/``) in 02-04.
"""

from django.contrib import admin
from django.urls import path

urlpatterns = [
    path("admin/", admin.site.urls),
    # path("api/auth/", include("dj_rest_auth.urls")),                       # 02-02
    # path("api/auth/registration/", include("dj_rest_auth.registration.urls")),  # 02-02
    # path("api/", include("apps.trips.urls")),                             # 02-04
]
