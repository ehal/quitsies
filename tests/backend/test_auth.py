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
