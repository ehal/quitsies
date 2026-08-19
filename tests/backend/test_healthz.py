"""Executable spec for the operational probe ``GET /api/healthz/`` (deploy finding D-09).

Two independent watchers depend on this endpoint's exact behaviour once the stack runs
unattended on a VPS: the ``web`` container healthcheck in ``docker-compose.prod.yml`` and the
external uptime monitor. Each of the properties below is one way the probe could silently
become useless while still *looking* fine:

  * it must not require auth (a monitor has no credentials) — and must not be *broken* by a
    stale one, so a garbage ``tbp-access`` cookie must not turn it into a 401;
  * it must actually touch the database, and report 503 when the DB is gone — a probe that only
    proves "python is running" would stay green through exactly the outage it exists to catch;
  * it must never be throttled (a 30s poll must not consume an anon bucket and start 429-ing);
  * it must not be cached (it passes through nginx AND Caddy);
  * under production settings it must be exempt from SECURE_SSL_REDIRECT, because the container
    healthcheck probes it over plain loopback http with no X-Forwarded-Proto — without the
    exemption every probe 301s, the container is marked unhealthy forever, and a healthy app
    gets restart-looped.

ALL assertions are UNMARKED (sqlite-fast) per the CLAUDE.md rule — operational correctness must
be verified on every default ``pytest`` run, not behind the Postgres marker.
"""

import pathlib

import pytest
from django.db.utils import OperationalError
from django.test import override_settings

pytestmark = pytest.mark.django_db

HEALTHZ = "/api/healthz/"


class _BrokenConnection:
    """Stand-in for ``django.db.connection`` whose cursor acquisition fails.

    Mirrors what the real driver does when Postgres is down or the connection pool is
    exhausted: the failure surfaces at ``cursor()``, before any SQL is sent.
    """

    def cursor(self):
        raise OperationalError("could not connect to server: Connection refused")


# --------------------------------------------------------------------------- #
# Happy path
# --------------------------------------------------------------------------- #
def test_healthz_is_public_and_reports_ok(api_client):
    """An UNAUTHENTICATED GET returns 200 with the exact minimal body."""
    response = api_client.get(HEALTHZ)

    assert response.status_code == 200
    # Exact body, not a subset: the probe must never start leaking version/settings/counts.
    assert response.json() == {"status": "ok", "database": "ok"}


def test_healthz_ignores_a_stale_or_garbage_auth_cookie(api_client):
    """A junk ``tbp-access`` cookie must not turn the probe into a 401.

    ``authentication_classes = []`` is what guarantees this: with the project-default
    ``JWTCookieAuthentication`` still attached, an undecodable cookie raises before the view
    runs, and the monitor would report the site down because *one browser* had a stale cookie.
    """
    api_client.cookies["tbp-access"] = "not-a-jwt"

    response = api_client.get(HEALTHZ)

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_healthz_is_not_cacheable(api_client):
    """``never_cache`` — a cached 200 would keep reporting health after the database died."""
    response = api_client.get(HEALTHZ)

    cache_control = response.headers["Cache-Control"]
    assert "no-store" in cache_control
    assert "no-cache" in cache_control


# --------------------------------------------------------------------------- #
# Failure path — the whole point of probing the DB
# --------------------------------------------------------------------------- #
def test_healthz_reports_503_when_the_database_is_unreachable(api_client, monkeypatch):
    """DB down -> 503, so the container healthcheck fails and Docker can recycle the worker."""
    monkeypatch.setattr("apps.common.views.connection", _BrokenConnection())

    response = api_client.get(HEALTHZ)

    assert response.status_code == 503
    assert response.json() == {"status": "error", "database": "unavailable"}


def test_healthz_logs_the_driver_error_when_the_database_is_unreachable(
    api_client, monkeypatch, caplog
):
    """The 503 branch must leave a breadcrumb — it is the operator's only clue at 03:00.

    Asserts the driver's own message is captured (``logger.exception``), not just a generic
    "unavailable" string: knowing *why* the DB is unreachable is the difference between a
    restart and a two-hour debug from a phone.
    """
    monkeypatch.setattr("apps.common.views.connection", _BrokenConnection())

    with caplog.at_level("ERROR", logger="apps.common.views"):
        api_client.get(HEALTHZ)

    assert "healthz: database probe failed" in caplog.text
    assert "Connection refused" in caplog.text


# --------------------------------------------------------------------------- #
# Throttling
# --------------------------------------------------------------------------- #
def test_healthz_is_never_throttled(api_client):
    """70 consecutive probes stay 200 — past the ``anon: 60/min`` bucket.

    ``throttle_classes = []`` REPLACES the DRF defaults (AnonRateThrottle + ScopedRateThrottle).
    Without it a 30s healthcheck plus a 3-minute uptime poll plus any real anonymous traffic
    could tip the shared anon bucket, and the monitor would page for a 429 that means nothing.
    """
    codes = {api_client.get(HEALTHZ).status_code for _ in range(70)}

    assert codes == {200}


# --------------------------------------------------------------------------- #
# Production SSL-redirect exemption
# --------------------------------------------------------------------------- #
@override_settings(
    SECURE_SSL_REDIRECT=True,
    SECURE_PROXY_SSL_HEADER=("HTTP_X_FORWARDED_PROTO", "https"),
    SECURE_REDIRECT_EXEMPT=[r"^api/healthz/$"],
)
def test_healthz_is_exempt_from_the_https_redirect_while_other_routes_are_not(api_client):
    """Over plain http (no X-Forwarded-Proto) healthz answers 200 while a normal route 301s.

    This is the container-healthcheck hop: ``python -c urlopen('http://127.0.0.1:8000/...')``
    from inside the web container, where nothing has terminated TLS.
    """
    assert api_client.get(HEALTHZ).status_code == 200
    # Control: without the exemption this is what every path does under prod settings.
    assert api_client.get("/api/trips/").status_code == 301


def test_prod_settings_declare_the_healthz_redirect_exemption():
    """Pin the exemption in ``config/settings/prod.py`` itself, not just in an override.

    The test above proves the REGEX works; this proves prod actually ships it. Deleting the
    setting would otherwise fail silently — the app would be perfectly healthy while Docker
    restart-looped it, and no test would notice.
    """
    prod_py = pathlib.Path(__file__).resolve().parents[2] / "backend/config/settings/prod.py"
    source = prod_py.read_text(encoding="utf-8")

    assert "SECURE_REDIRECT_EXEMPT" in source
    assert r"^api/healthz/$" in source
