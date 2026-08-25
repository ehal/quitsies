"""Accounts auth URL surface (02-02).

Aggregates the dj-rest-auth endpoints so ``config/urls.py`` can mount the whole auth
surface under a single ``api/auth/`` prefix:

    POST   /api/auth/login/                 -> sets tbp-access / tbp-refresh cookies
    POST   /api/auth/logout/                -> clears cookies + blacklists refresh
    GET    /api/auth/user/                  -> the authenticated user (UserDetailsSerializer)
    POST   /api/auth/token/refresh/         -> mints a fresh access token from the refresh cookie
    POST   /api/auth/registration/          -> email-only registration (RegisterSerializer)
    POST   /api/auth/user/photo/            -> set the caller's profile photo (multipart, Ф4)
    DELETE /api/auth/user/photo/            -> clear it (back to the duet fallback)

Cookie wiring (httpOnly, SameSite, blacklist-on-logout) is configured by ``REST_AUTH`` /
``SIMPLE_JWT`` in settings (02-01); these views are the proven dj-rest-auth library views
(RESEARCH "Don't Hand-Roll").
"""

from django.urls import include, path, re_path

from .views import (
    CsrfSeedingUserDetailsView,
    RevokeAllSessionsView,
    ThrottledLoginView,
    ThrottledRegisterView,
    ThrottledTokenRefreshView,
    UserPhotoUploadView,
)

urlpatterns = [
    # GET /api/auth/user/ — overrides dj-rest-auth's identical view with a CSRF-cookie-seeding
    # variant. Declared BEFORE the include so it wins URL RESOLUTION for `user/`; it is the SPA's
    # bootstrap probe, so this is where the `csrftoken` cookie gets planted for the whole session.
    # No `name=` here: the library include below keeps the canonical `rest_user_details` name (so
    # reverse() still resolves — to the same /api/auth/user/ path) and we avoid a duplicate-name
    # registration. Request resolution still hits THIS view because it is matched first.
    #
    # ALL overrides use re_path(r"^…/?$") — the OPTIONAL-slash form (AUDIT-AUTH-THROTTLE-1). A plain
    # path("login/") matches ONLY the trailing-slash URL, so the no-slash "/api/auth/login" fell
    # through to dj_rest_auth's own re_path(r"login/?$") library view (the looser 30/min dj_rest_auth
    # scope), letting a credential-stuffer drop the slash to triple the login budget. Anchored
    # optional-slash regexes win BOTH forms for our throttled views.
    # Ф4: the profile photo, on the "me" surface. Declared BEFORE the `user/?$` route because
    # that pattern is anchored and would not match this longer path anyway — the order here is
    # for the reader, so the two halves of /api/auth/user/ sit together.
    re_path(r"^user/photo/?$", UserPhotoUploadView.as_view(), name="user-photo-upload"),
    re_path(r"^user/?$", CsrfSeedingUserDetailsView.as_view()),
    # Rate-limited auth overrides (CONFIG-INFRA-1) — declared BEFORE the wholesale includes so they
    # win URL resolution (both slash and no-slash) for login/registration/token-refresh. No `name=`
    # so the library's canonical url names stay unique; request resolution hits these first. The
    # includes still serve logout/, password/, token/verify/, and the registration verify-email paths.
    # «Выйти на всех устройствах» — the eviction a password change deliberately is NOT (see the
    # view). Declared before the library includes for the same optional-slash reason as the rest.
    re_path(r"^sessions/revoke/?$", RevokeAllSessionsView.as_view(), name="revoke-all-sessions"),
    re_path(r"^login/?$", ThrottledLoginView.as_view()),
    re_path(r"^registration/?$", ThrottledRegisterView.as_view()),
    re_path(r"^token/refresh/?$", ThrottledTokenRefreshView.as_view()),
    # login, logout, user, password, token refresh
    path("", include("dj_rest_auth.urls")),
    # email-only registration (allauth-backed)
    path("registration/", include("dj_rest_auth.registration.urls")),
]
