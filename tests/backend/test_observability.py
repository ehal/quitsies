"""Error reporting must be a TRUE no-op without a DSN, and must never leak (Wave 2).

``config.observability.init_sentry`` sits in the production settings module, which means it runs
before anything else in a deploy. Two classes of failure matter enough to pin:

  1. IT MUST DO NOTHING WITHOUT A DSN. Local development, the whole test suite and every
     `docker compose up` run with no ``SENTRY_DSN``. If this ever imported the SDK, opened a
     socket or started a thread unconditionally, it would slow or break the three environments
     that are not production in order to serve the one that is.
  2. TWO KWARGS ARE SECURITY DECISIONS. ``send_default_pii=False`` and
     ``max_request_body_size="never"`` are hard-coded, not env-driven, and the second one is
     load-bearing: MEMBER-02 deliberately carries invitation tokens in POST BODIES so a token can
     never reach an access log, and Sentry's default body capture would post those same tokens to
     a third party on any 500 during an accept. A future "let's make this configurable" is exactly
     what these assertions exist to stop.

No database, no marker — plain unit tests over a pure function (sqlite-fast, unmarked, per the
CLAUDE.md rule that correctness checks run on every default ``pytest``).
"""

import pathlib

import environ
import pytest

from config.observability import init_sentry


def _env(**values):
    """A django-environ Env reading ONLY the given values (never the developer's real .env)."""
    env = environ.Env()
    env.ENVIRON = dict(values)
    return env


# --------------------------------------------------------------------------- #
# 1. The no-op contract
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("dsn", [None, "", "   ", "\t\n"])
def test_no_dsn_initialises_nothing(dsn, monkeypatch):
    """Missing / empty / whitespace DSN -> returns False and never calls ``sentry_sdk.init``.

    Whitespace is included deliberately: ``SENTRY_DSN=`` in a ``.env`` and a stray space are the
    two ways this actually goes wrong, and a whitespace DSN would otherwise be truthy and hand the
    SDK garbage at boot.
    """
    import sentry_sdk

    calls = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: calls.append(kw))

    env = _env() if dsn is None else _env(SENTRY_DSN=dsn)
    assert init_sentry(env) is False
    assert calls == []


def test_a_real_dsn_initialises_once(monkeypatch):
    """A configured DSN -> exactly one ``init`` call, carrying that DSN."""
    import sentry_sdk

    calls = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: calls.append(kw))
    monkeypatch.setattr(sentry_sdk, "set_tag", lambda *a, **k: None)

    dsn = "https://public@o0.ingest.sentry.io/1"
    assert init_sentry(_env(SENTRY_DSN=dsn)) is True
    assert len(calls) == 1
    assert calls[0]["dsn"] == dsn


# --------------------------------------------------------------------------- #
# 2. The two settings that are NOT preferences
# --------------------------------------------------------------------------- #
def test_pii_and_request_bodies_are_never_sent(monkeypatch):
    """``send_default_pii`` False and ``max_request_body_size`` "never" — unconditionally.

    Env vars that LOOK like they should flip them are set here on purpose: the point is that they
    cannot. Request-body capture is the sharp one — invitation tokens travel in POST bodies.
    """
    import sentry_sdk

    calls = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: calls.append(kw))
    monkeypatch.setattr(sentry_sdk, "set_tag", lambda *a, **k: None)

    init_sentry(
        _env(
            SENTRY_DSN="https://public@o0.ingest.sentry.io/1",
            SENTRY_SEND_DEFAULT_PII="true",
            SENTRY_MAX_REQUEST_BODY_SIZE="always",
            SENTRY_REQUEST_BODIES="always",
        )
    )
    assert calls[0]["send_default_pii"] is False
    assert calls[0]["max_request_body_size"] == "never"


def test_tracing_is_off_unless_asked_for(monkeypatch):
    """``traces_sample_rate`` defaults to 0.0 and is env-overridable (it IS a preference)."""
    import sentry_sdk

    calls = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: calls.append(kw))
    monkeypatch.setattr(sentry_sdk, "set_tag", lambda *a, **k: None)

    init_sentry(_env(SENTRY_DSN="https://public@o0.ingest.sentry.io/1"))
    assert calls[0]["traces_sample_rate"] == 0.0

    calls.clear()
    init_sentry(
        _env(SENTRY_DSN="https://public@o0.ingest.sentry.io/1", SENTRY_TRACES_SAMPLE_RATE="0.25")
    )
    assert calls[0]["traces_sample_rate"] == pytest.approx(0.25)


# --------------------------------------------------------------------------- #
# 3. The wiring itself
# --------------------------------------------------------------------------- #
def test_prod_settings_call_init_sentry():
    """``config/settings/prod.py`` actually calls it — and dev/base deliberately do not.

    A text pin (same mechanism as ``test_healthz.py``'s settings assertions): importing prod.py
    here would require SECRET_KEY / ALLOWED_HOSTS / CSRF_TRUSTED_ORIGINS, which is the whole point
    of that module. Cheap, and it catches the one refactor that silently disables reporting.
    """
    root = pathlib.Path(__file__).resolve().parents[2]
    prod = (root / "backend/config/settings/prod.py").read_text(encoding="utf-8")
    assert "init_sentry(env)" in prod

    for module in ("base.py", "dev.py"):
        text = (root / "backend/config/settings" / module).read_text(encoding="utf-8")
        # Local tracebacks reported to a shared project are noise, and dev's looser cookie/host
        # rules produce errors that say nothing about production.
        assert "init_sentry" not in text, f"{module} must not initialise Sentry"
