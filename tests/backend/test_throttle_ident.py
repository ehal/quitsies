"""A forged ``X-Forwarded-For`` must not buy a fresh throttle bucket.

The auth rate limits are the ONLY defence this app has against online password guessing — the
cookie-JWT design (httpOnly, rotation, blacklist) does nothing about someone trying a thousand
passwords. So the question "what identifies a client?" is a security question, not plumbing.

DRF answers it in ``BaseThrottle.get_ident``, and its default (``NUM_PROXIES = None``) is to use
the WHOLE ``X-Forwarded-For`` header as the bucket key. Both proxies in the deployed topology
APPEND rather than replace — nginx's ``$proxy_add_x_forwarded_for`` and Caddy's ``reverse_proxy``
— so whatever the client prepends survives all the way to Django. With the default, varying one
header per request hands the caller an unlimited number of buckets and every published rate
becomes decorative.

``NUM_PROXIES`` fixes that by reading the address the last TRUSTED proxy saw. These tests pin both
halves of the contract: the forged prefix is ignored, and the real client address is still what
distinguishes two genuinely different callers.

THE VALUE IS A DEPLOYMENT FACT, so the tests exercise the SETTING rather than a hardcoded number:
the chain they build has ``NUM_PROXIES`` trusted hops, whatever it is configured to. The default
(1) matches a plain ``docker compose up`` — nginx only. The prod overlay adds Caddy in front, so
``.env.prod.example`` sets 2; a separate test pins that, because getting it wrong is silent in
both directions (too low collapses every user into one bucket, too high re-opens the hole).

Unmarked (sqlite-fast) — this is a security assertion and must run on every default ``pytest``.
"""

import pathlib

import pytest
from django.core.cache import cache
from rest_framework.settings import api_settings
from rest_framework.test import APIRequestFactory
from rest_framework.throttling import ScopedRateThrottle

pytestmark = pytest.mark.django_db

#: The proxies configured as trusted. Every chain below is built to match, so these tests keep
#: meaning if the deployment topology (and therefore the setting) ever changes.
TRUSTED = api_settings.NUM_PROXIES or 1  # tolerate the UNSET (vulnerable) value so the
#: assertions below fail with a readable message instead of a collection error.
#: What each trusted proxy appends on its way in — the values are irrelevant, only the count is.
PROXY_HOPS = ", ".join(f"172.18.0.{n}" for n in range(1, TRUSTED))


def _chain(client_ip, forged=""):
    """The ``X-Forwarded-For`` Django receives when ``client_ip`` sends ``forged`` as a prefix."""
    parts = [p for p in (forged, client_ip, PROXY_HOPS) if p]
    return ", ".join(parts)


def _ident(xff, remote_addr="172.18.0.5"):
    """The throttle bucket key DRF would use for a request carrying ``xff``."""
    request = APIRequestFactory().post(
        "/api/auth/login/",
        HTTP_X_FORWARDED_FOR=xff,
        REMOTE_ADDR=remote_addr,
    )
    # DRF's throttles read the underlying HttpRequest for these two, so the plain WSGIRequest the
    # factory builds is exactly what get_ident sees in production.
    return ScopedRateThrottle().get_ident(request)


def test_num_proxies_is_configured_at_all():
    """An unset ``NUM_PROXIES`` is the vulnerable configuration — pin that it is set.

    This is the assertion that would have caught the original hole: the rates were all present and
    correct, and none of them worked.
    """
    assert api_settings.NUM_PROXIES is not None
    assert api_settings.NUM_PROXIES >= 1


def test_a_forged_prefix_does_not_change_the_bucket():
    """Two requests from ONE client that prepend different junk share a throttle bucket.

    This is the attack: `curl -H 'X-Forwarded-For: <random>'` in a loop. With the DRF default each
    line here would produce a different key and the login limit would never fire.
    """
    real_client = "203.0.113.7"

    first = _ident(_chain(real_client, forged="1.2.3.4"))
    second = _ident(_chain(real_client, forged="9.9.9.9"))
    third = _ident(_chain(real_client, forged="evil, another"))

    assert first == second == third == real_client


def test_two_different_clients_still_get_different_buckets():
    """The positive control: the fix must not collapse everyone into one bucket.

    Over-counting proxies would do exactly that — a whole café behind one NAT is one thing, but
    every user of the app sharing one login budget would be a self-inflicted denial of service.
    """
    assert _ident(_chain("203.0.113.7")) != _ident(_chain("198.51.100.2"))


def test_no_forwarded_header_falls_back_to_the_peer_address():
    """A direct request (no proxy in front) buckets on REMOTE_ADDR, as before."""
    request = APIRequestFactory().post("/api/auth/login/", REMOTE_ADDR="192.0.2.11")
    assert ScopedRateThrottle().get_ident(request) == "192.0.2.11"


def test_the_login_throttle_actually_fires_despite_a_varying_forged_header(client):
    """End to end: the published login rate holds against the forged-header attack.

    Drives the REAL endpoint through the REAL middleware/throttle stack, varying the forged prefix
    on every attempt, and requires a 429 before the attempt budget is exhausted many times over.
    """
    cache.clear()
    statuses = []
    for attempt in range(40):
        resp = client.post(
            "/api/auth/login/",
            data={"email": "victim@example.com", "password": f"guess-{attempt}"},
            content_type="application/json",
            HTTP_X_FORWARDED_FOR=_chain(
                "203.0.113.7", forged=f"{attempt}.{attempt}.{attempt}.{attempt}"
            ),
            REMOTE_ADDR="172.18.0.5",
        )
        statuses.append(resp.status_code)
        if resp.status_code == 429:
            break

    assert 429 in statuses, (
        "the login throttle never fired across 40 attempts from one client — a forged "
        f"X-Forwarded-For is still buying a fresh bucket (statuses: {sorted(set(statuses))})"
    )


def test_the_production_overlay_trusts_exactly_its_two_proxies():
    """``.env.prod.example`` must set NUM_PROXIES=2 — Caddy in front of nginx.

    A text pin, because the number is only ever wrong in a deployment file and both directions of
    wrong are silent: too low and every user of the app shares one login budget (a self-inflicted
    denial of service the first time two people sign in), too high and the forged-header hole this
    module exists to close is back.
    """
    root = pathlib.Path(__file__).resolve().parents[2]
    template = (root / ".env.prod.example").read_text(encoding="utf-8")
    assert "NUM_PROXIES=2" in template


@pytest.mark.django_db
def test_login_budget_fits_a_group_behind_one_nat():
    """The login bucket is per-IP, and this app is used by GROUPS sharing one.

    Six people on a trip install the app the same evening from the same café. At 10/min a couple of
    mistyped passwords between them exhausted the budget for EVERYBODY, and the person who typed
    theirs correctly was the one refused — a rate limit firing at the wrong target.

    Pinned as a floor rather than an exact value: the number may rise again, and a test that breaks
    on an increase would be arguing the wrong way. What must never happen is a silent DROP back
    under what one group needs in its first minute.
    """
    from django.conf import settings

    rate = settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]["login"]
    count, _, period = rate.partition("/")
    assert period == "min", f"the group-size reasoning below assumes a per-minute window, got {rate}"
    # Six people, and room for a couple of fumbled attempts each.
    assert int(count) >= 24, (
        f"login rate {rate} is below what six people behind one NAT need to sign in together"
    )
