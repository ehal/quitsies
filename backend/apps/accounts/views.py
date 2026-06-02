"""Accounts auth views.

Currently a single thin override: a CSRF-cookie-seeding variant of dj-rest-auth's
``UserDetailsView``. The SPA runs on cookie-JWT with ``JWT_AUTH_COOKIE_USE_CSRF=True``,
so DRF enforces CSRF on every cookie-authed UNSAFE request and the axios client echoes the
``csrftoken`` cookie in the ``X-CSRFToken`` header. But *something* has to PLANT that cookie:
the dj-rest-auth login/user views never call ``get_token()``, so the ``csrftoken`` cookie was
never set and every mutation (trip setup, expense create, settle, delete) failed CSRF with
"CSRF cookie not set" once the Origin check passed.

``GET /api/auth/user/`` is the bootstrap probe the SPA fires on EVERY app load (ProtectedRoute /
SessionProvider). Decorating it with ``ensure_csrf_cookie`` therefore guarantees the ``csrftoken``
cookie is present before any mutation — for a fresh login AND a returning session alike. The
decorator calls ``get_token(request)`` at the start of ``dispatch`` (before authentication), so the
cookie is set even on a 401 (an expired-access cold start), which is exactly what the client-side
refresh-aware bootstrap needs so its subsequent ``POST /auth/token/refresh/`` carries a CSRF token.
"""

from dj_rest_auth.jwt_auth import get_refresh_view
from dj_rest_auth.registration.views import RegisterView
from dj_rest_auth.views import LoginView, UserDetailsView
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework.throttling import ScopedRateThrottle


@method_decorator(ensure_csrf_cookie, name="dispatch")
class CsrfSeedingUserDetailsView(UserDetailsView):
    """``dj_rest_auth`` user-detail view that also plants the ``csrftoken`` cookie.

    Identical behaviour to the library view (same serializer, same auth/permission classes);
    the only addition is the ``ensure_csrf_cookie`` decorator so the bootstrap probe doubles as
    the CSRF-cookie seed. ``get_token`` runs in ``dispatch`` before auth, so the cookie is set on
    both the authenticated 200 and the unauthenticated 401.
    """


# --------------------------------------------------------------------------- #
# Rate-limited auth views (CONFIG-INFRA-1).
# --------------------------------------------------------------------------- #
# Thin subclasses of the proven dj-rest-auth library views that add a ScopedRateThrottle so the
# brute-force / credential-stuffing / registration-abuse surface is bounded. Behaviour is
# otherwise identical (same serializers/auth); only the throttle is added. The scope names map to
# REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"] (login / register / refresh) in settings. Routed BEFORE
# the wholesale dj-rest-auth includes in urls.py so they win URL resolution (no name= so the
# library's canonical url names stay unique — same pattern as CsrfSeedingUserDetailsView).
class ThrottledLoginView(LoginView):
    """``POST /api/auth/login/`` with a tight per-IP throttle (online password-guessing defense)."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "login"


class ThrottledRegisterView(RegisterView):
    """``POST /api/auth/registration/`` with a per-IP throttle (account-creation-abuse defense)."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "register"


class ThrottledTokenRefreshView(get_refresh_view()):
    """``POST /api/auth/token/refresh/`` with a per-IP throttle (refresh-hammering backstop)."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "refresh"
