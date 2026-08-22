"""Cookie-JWT auth integration tests (02-02).

These drive the real dj-rest-auth endpoints over the cookie path (NOT
``force_authenticate``) so the httpOnly-cookie JWT flow is genuinely exercised:
register -> login (httpOnly cookies) -> authenticated request -> refresh (session
survives) -> logout (cookies cleared + refresh blacklisted).

Cookie names match the verified ``REST_AUTH`` block (02-01): ``tbp-access`` /
``tbp-refresh``. Tests run on sqlite-fast (default) — no JSONB here.

CSRF note (Pitfall 4): ``JWT_AUTH_COOKIE_USE_CSRF=True`` makes
``JWTCookieAuthentication`` enforce CSRF on cookie-authenticated *unsafe* requests.
DRF's ``APIClient`` defaults to ``enforce_csrf_checks=False``, so the test client does
not run Django's CSRF middleware — the cookie-auth happy path is exercised end to end
without a CSRF token. ``test_logout_csrf_enforced_when_checked`` proves the CSRF gate is
live by flipping a client into ``enforce_csrf_checks=True`` and asserting the unsafe
logout is rejected without the ``X-CSRFToken`` header.
"""

from django.contrib.auth import get_user_model
from rest_framework.test import APIClient

import pytest

User = get_user_model()

REGISTER_URL = "/api/auth/registration/"
LOGIN_URL = "/api/auth/login/"
LOGOUT_URL = "/api/auth/logout/"
USER_URL = "/api/auth/user/"
TOKEN_REFRESH_URL = "/api/auth/token/refresh/"

ACCESS_COOKIE = "tbp-access"
REFRESH_COOKIE = "tbp-refresh"

EMAIL = "newuser@example.com"
PASSWORD = "Sup3r-Str0ng-Pass!"


def _register(client, email=EMAIL, password=PASSWORD):
    return client.post(
        REGISTER_URL,
        {"email": email, "password1": password, "password2": password},
        format="json",
    )


def _login(client, email=EMAIL, password=PASSWORD):
    return client.post(
        LOGIN_URL,
        {"email": email, "password": password},
        format="json",
    )


# --------------------------------------------------------------------------- #
# Registration (AUTH-01)
# --------------------------------------------------------------------------- #
@pytest.mark.django_db
def test_register_email_creates_user(api_client):
    """POST registration with email+password creates a User and accepts no username."""
    resp = _register(api_client)

    assert resp.status_code in (200, 201), resp.content
    user = User.objects.get(email=EMAIL)
    # Email-only identity: there is no username attribute/field on the custom User.
    assert not hasattr(user, "username")
    assert user.check_password(PASSWORD)


@pytest.mark.django_db
def test_register_rejects_duplicate_email(api_client):
    """A second registration with the same email is rejected (allauth uniqueness)."""
    first = _register(api_client)
    assert first.status_code in (200, 201), first.content

    second = _register(APIClient())
    assert second.status_code == 400, second.content
    assert User.objects.filter(email=EMAIL).count() == 1


@pytest.mark.django_db
def test_register_does_not_accept_username(api_client):
    """The email-only serializer exposes no ``username`` input field."""
    resp = api_client.post(
        REGISTER_URL,
        {
            "username": "someuser",
            "email": "other@example.com",
            "password1": PASSWORD,
            "password2": PASSWORD,
        },
        format="json",
    )
    # Registration still succeeds (username ignored, not required) and no username persists.
    assert resp.status_code in (200, 201), resp.content
    created = User.objects.get(email="other@example.com")
    assert not hasattr(created, "username")


# --------------------------------------------------------------------------- #
# Login (AUTH-02)
# --------------------------------------------------------------------------- #
@pytest.mark.django_db
def test_login_sets_jwt_cookies(api_client):
    """POST login returns 200 and sets both the access and refresh cookies."""
    _register(api_client)
    resp = _login(api_client)

    assert resp.status_code == 200, resp.content
    assert ACCESS_COOKIE in resp.cookies
    assert REFRESH_COOKIE in resp.cookies
    assert resp.cookies[ACCESS_COOKIE].value  # non-empty token


@pytest.mark.django_db
def test_cookie_flags(api_client):
    """The access cookie is httpOnly + SameSite=Lax (Secure=False in dev) — XSS defense.

    httpOnly means the token is unreadable by JS (T-02-06). dev settings relax Secure so
    the cookie works over plain http; prod flips it on.
    """
    _register(api_client)
    resp = _login(api_client)

    access = resp.cookies[ACCESS_COOKIE]
    refresh = resp.cookies[REFRESH_COOKIE]
    assert access["httponly"], "access cookie must be httpOnly (unreadable by JS)"
    assert refresh["httponly"], "refresh cookie must be httpOnly"
    assert access["samesite"] == "Lax"
    # dev: JWT_AUTH_SECURE=False (http). The cookie's Secure attribute is therefore unset.
    assert not access["secure"]


@pytest.mark.django_db
def test_authenticated_request_with_cookie(api_client):
    """A request carrying the access cookie reaches an IsAuthenticated endpoint (200)."""
    _register(api_client)
    _login(api_client)
    # The login response set the cookies on this client's jar; they ride along automatically.

    resp = api_client.get(USER_URL)

    assert resp.status_code == 200, resp.content
    assert resp.data["email"] == EMAIL
    # UserDetailsSerializer exposes exactly the profile surface — and NOTHING with privilege in
    # it. The set is asserted whole rather than by absence so a field added to the serializer has
    # to come past this line: `display_name` and `photo_url` arrived with Ф4 and did, which is the
    # point. `is_staff`/`is_superuser`/`password` are not merely absent, they are unrepresentable.
    assert set(resp.data.keys()) == {"id", "email", "display_name", "photo_url"}


@pytest.mark.django_db
def test_unauthenticated_user_endpoint_is_401(api_client):
    """Without the access cookie the protected user endpoint rejects the request."""
    resp = api_client.get(USER_URL)
    assert resp.status_code in (401, 403), resp.content


@pytest.mark.django_db
def test_session_survives_restart(api_client):
    """The refresh cookie mints a fresh access token (persistence across a 'restart').

    Simulates the SPA reopening after the short-lived access token would have expired:
    only the refresh cookie is needed to obtain a new access token — BEFORE logout.
    """
    _register(api_client)
    _login(api_client)

    # Simulate a "restart": drop the access cookie, keep only the refresh cookie, as a
    # browser would after the access token expired but the longer-lived refresh persists.
    del api_client.cookies[ACCESS_COOKIE]

    resp = api_client.post(TOKEN_REFRESH_URL, {}, format="json")

    assert resp.status_code == 200, resp.content
    # A fresh access cookie was minted from the refresh cookie alone.
    assert ACCESS_COOKIE in resp.cookies
    assert resp.cookies[ACCESS_COOKIE].value


@pytest.mark.django_db
def test_logout_blacklists_refresh(api_client):
    """Logout clears both cookies AND blacklists the refresh (Pitfall 5 / T-02-08).

    A refresh token captured before logout must be dead afterwards: re-presenting it to
    the refresh endpoint fails, proving logout is a real invalidation, not just a cookie
    wipe.
    """
    _register(api_client)
    login = _login(api_client)
    captured_refresh = login.cookies[REFRESH_COOKIE].value
    assert captured_refresh

    logout = api_client.post(LOGOUT_URL, {}, format="json")
    assert logout.status_code == 200, logout.content
    # Both cookies are cleared (deletion = empty value in the response Set-Cookie).
    assert logout.cookies[ACCESS_COOKIE].value == ""
    assert logout.cookies[REFRESH_COOKIE].value == ""

    # Replay the captured refresh on a fresh client (body carries it; the cookie serializer
    # falls back to the request body when the cookie is absent). It must be blacklisted.
    replay = APIClient()
    replay.cookies[REFRESH_COOKIE] = captured_refresh
    resp = replay.post(TOKEN_REFRESH_URL, {"refresh": captured_refresh}, format="json")
    assert resp.status_code in (401, 403), (
        f"a logged-out refresh token must be dead, got {resp.status_code}: {resp.content}"
    )


@pytest.mark.django_db
def test_logout_csrf_enforced_when_checked():
    """CSRF is live on cookie-authed unsafe requests (Pitfall 4 / T-02-07).

    ``JWT_AUTH_COOKIE_USE_CSRF=True`` makes ``JWTCookieAuthentication`` enforce CSRF when
    the request is authenticated via the cookie. A client with CSRF checks enabled and no
    ``X-CSRFToken`` header is rejected on the unsafe logout POST — proving the gate exists
    (the SPA in Phase 5 supplies the header from the ``csrftoken`` cookie).
    """
    setup = APIClient()
    _register(setup)
    _login(setup)

    # A CSRF-enforcing client carrying the auth cookies but no CSRF token.
    csrf_client = APIClient(enforce_csrf_checks=True)
    csrf_client.cookies = setup.cookies
    resp = csrf_client.post(LOGOUT_URL, {}, format="json")
    assert resp.status_code == 403, (
        f"cookie-authed unsafe request without CSRF token must be 403, got {resp.status_code}"
    )
