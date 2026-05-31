"""Accounts auth URL surface (02-02).

Aggregates the dj-rest-auth endpoints so ``config/urls.py`` can mount the whole auth
surface under a single ``api/auth/`` prefix:

    POST   /api/auth/login/                 -> sets tbp-access / tbp-refresh cookies
    POST   /api/auth/logout/                -> clears cookies + blacklists refresh
    GET    /api/auth/user/                  -> the authenticated user (UserDetailsSerializer)
    POST   /api/auth/token/refresh/         -> mints a fresh access token from the refresh cookie
    POST   /api/auth/registration/          -> email-only registration (RegisterSerializer)

Cookie wiring (httpOnly, SameSite, blacklist-on-logout) is configured by ``REST_AUTH`` /
``SIMPLE_JWT`` in settings (02-01); these views are the proven dj-rest-auth library views
(RESEARCH "Don't Hand-Roll").
"""

from django.urls import include, path

from .views import CsrfSeedingUserDetailsView

urlpatterns = [
    # GET /api/auth/user/ — overrides dj-rest-auth's identical view with a CSRF-cookie-seeding
    # variant. Declared BEFORE the include so it wins URL resolution for `user/`; it is the SPA's
    # bootstrap probe, so this is where the `csrftoken` cookie gets planted for the whole session.
    path("user/", CsrfSeedingUserDetailsView.as_view(), name="rest_user_details"),
    # login, logout, user, password, token refresh
    path("", include("dj_rest_auth.urls")),
    # email-only registration (allauth-backed)
    path("registration/", include("dj_rest_auth.registration.urls")),
]
