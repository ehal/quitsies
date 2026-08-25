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

from dj_rest_auth.jwt_auth import get_refresh_view, unset_jwt_cookies
from dj_rest_auth.registration.views import RegisterView
from dj_rest_auth.views import LoginView, UserDetailsView
from django.contrib.auth import get_user_model
from django.db.models import Q
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework.parsers import MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from .serializers import UserDetailsSerializer, UserPhotoUploadSerializer
from .services import clear_user_photo, revoke_all_sessions, set_user_photo

User = get_user_model()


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


# =========================================================================== #
# Ф4 — the profile photo: one write endpoint on "me", one auth-gated read endpoint per user.
#
# THIN views over ``apps.accounts.services`` (CLAUDE.md "thin views -> fat services"): all image
# validation, the square-crop/resize derivative, the storage naming and the old-file cleanup live
# in the service, so the bot and the future mobile app reach the identical gate.
# =========================================================================== #
class UserPhotoUploadView(APIView):
    """``POST/DELETE /api/auth/user/photo/`` — set or clear the CALLER'S OWN profile photo.

    THERE IS NO ``user`` PARAMETER, and that is the authorization design rather than an omission:
    the subject is always ``request.user``, so "may I change this person's photo?" is a question
    that cannot be asked, let alone answered wrongly. It mirrors ``claim_person`` ("you may only
    claim yourself") — consent is structural, not checked.

    ``POST`` takes multipart ``file`` and returns the full ``UserDetailsSerializer`` body, so the
    client gets the new ``photo_url`` (with its fresh cache-busting suffix) in the same round trip
    and can repaint without a follow-up GET. ``DELETE`` clears it and returns the same shape, for
    the same reason. A rejected image surfaces as the uniform ``400 {code, detail}`` via the
    global handler — no ``try/except`` here.
    """

    parser_classes = [MultiPartParser]
    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    # The "avatar" scope exists because decoding and re-encoding an image is expensive — NOT
    # because this is the most expensive authenticated request in the API. It is not: the avatar
    # is downscaled to 512x512 before re-encoding, while the receipt upload re-encodes at full
    # resolution in the original format, which measures 1.3x-6.7x this endpoint at each one's own
    # limits. See the rate table in config/settings/base.py; the receipt has its own scope.
    throttle_scope = "avatar"

    @extend_schema(
        request={"multipart/form-data": UserPhotoUploadSerializer},
        responses=UserDetailsSerializer,
    )
    def post(self, request):
        """Validate that a ``file`` field is present, then hand it to the authoritative gate."""
        s = UserPhotoUploadSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        user = set_user_photo(user=request.user, uploaded_file=s.validated_data["file"])
        return Response(UserDetailsSerializer(user).data)

    @extend_schema(responses=UserDetailsSerializer)
    def delete(self, request):
        """Remove the photo — the avatar falls back to the Ф1 duet. Idempotent (200 either way)."""
        user = clear_user_photo(user=request.user)
        return Response(UserDetailsSerializer(user).data)


class UserPhotoView(APIView):
    """``GET /api/users/{pk}/photo/`` — stream a user's photo to someone entitled to see it.

    THE GATE: you may see a photo if it is YOURS, or if you and its owner share at least one trip.
    That is the narrowest rule that still makes the feature work — the photo has to render on the
    balances of every trip you are both in — and it is expressed as a queryset filter rather than
    an ``if``, so "not entitled" and "does not exist" are the same branch: a 404 leaks nothing
    about which accounts exist (the T-04-11 pattern the receipt endpoint set).

    The URL is keyed on the USER id, not on a photo id, because that is the only identifier a
    Person row can hand a client. The cache-busting ``?v=`` suffix that ``photo_url_for`` appends
    is deliberately NOT validated here: it exists to make the URL change when the bytes change,
    and refusing a stale one would only break the very cache entries it is there to retire.
    """

    permission_classes = [IsAuthenticated]

    # An APIView streaming bytes has no serializer to guess, so drf-spectacular would drop the
    # route from the schema entirely (as it still does for ReceiptDetailView). Declaring the
    # response keeps it in the contract the bot and the mobile app read.
    @extend_schema(responses={(200, "image/jpeg"): OpenApiTypes.BINARY})
    def get(self, request, pk):
        """Stream the stored JPEG. Not-yours-and-not-a-trip-mate, or no photo -> 404."""
        owner = get_object_or_404(
            User.objects.filter(
                Q(pk=request.user.pk) | Q(memberships__trip__memberships__user=request.user)
            )
            .exclude(photo="")
            .distinct(),
            pk=pk,
        )
        # Always JPEG: ``sanitize_avatar`` re-encodes every upload, so unlike the receipt endpoint
        # there is no stored-extension lookup to get wrong.
        resp = FileResponse(owner.photo.open("rb"), content_type="image/jpeg")
        resp["Content-Disposition"] = f'inline; filename="avatar-{owner.pk}.jpg"'
        # Belt-and-braces for inline user content served same-origin to an authed session; the
        # bytes are already Pillow-re-encoded, so this closes the sniffing angle too (WR-03).
        resp["X-Content-Type-Options"] = "nosniff"
        # PRIVATE, and cacheable for a day. Private because the response was authorized for one
        # session and must never be replayed to another viewer by an intermediary; a day because
        # the URL itself carries a ``?v=`` derived from the stored filename, so replacing the
        # photo produces a DIFFERENT url rather than stale bytes at the same one. Without this the
        # busiest screen in the app (a balances list of six avatars) re-fetches every face on
        # every navigation.
        resp["Cache-Control"] = "private, max-age=86400"
        return resp


# =========================================================================== #
# «Выйти на всех устройствах» — the recovery that changing a password is NOT.
# =========================================================================== #
class RevokeAllSessionsView(APIView):
    """``POST /api/auth/sessions/revoke/`` — blacklist EVERY refresh token this account holds.

    THE COMPANION TO THE PASSWORD CHANGE, AND DELIBERATELY A SEPARATE ACTION. Changing a password
    evicts nobody: a SimpleJWT refresh token is not derived from the password hash and
    ``LOGOUT_ON_PASSWORD_CHANGE`` is False, which is exactly what makes the profile's change-password
    flow usable — the person fixing a forgotten password keeps the session they are fixing it from.
    The cost of that choice is that «кажется, в моём аккаунте кто-то чужой» had no answer at all.
    This is that answer, and keeping the two apart means neither has to compromise for the other.

    IT LOGS THE CALLER OUT TOO, on purpose. «All devices» that quietly spared the one device asking
    would be the one guarantee nobody can verify — and if the caller is the person who was
    compromised, the attacker's session is indistinguishable from theirs. Signing everyone out and
    back in with a fresh password is the only state that can be reasoned about.

    WHAT IT CANNOT DO, so the copy must not promise it: an ACCESS token already minted stays valid
    until it expires (``ACCESS_TOKEN_LIFETIME``, 15 minutes) because JWTs are verified by signature,
    not by a lookup. Blacklisting kills the ability to MINT more, so the eviction completes within
    that window rather than instantly.
    """

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    # The logout scope, not the login one: this is a sibling of logout (authenticated, acts only on
    # the caller's own account), and DRF keys a scoped throttle on the USER for authenticated
    # requests. Borrowing "login" would have read as anti-guessing protection on a route where
    # guessing is not a thing, and the emergency lever should not share a budget with sign-in.
    throttle_scope = "dj_rest_auth"

    @extend_schema(
        request=None,
        responses={200: OpenApiTypes.OBJECT},
        description=(
            "Blacklist every outstanding refresh token for the authenticated account and clear "
            "this response's auth cookies. Ends the caller's session as well."
        ),
    )
    def post(self, request):
        revoked = revoke_all_sessions(request.user)
        response = Response({"revoked": revoked})
        # Same helper dj-rest-auth's own logout uses, so the cookie names, paths and domain come
        # from one place and cannot drift apart.
        unset_jwt_cookies(response)
        return response
