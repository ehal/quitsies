"""Development settings.

Defaults to the docker-compose Postgres ``DATABASE_URL`` but supports a fast local
SQLite run for the example-based scaffold suite: set ``DJANGO_TEST_DB=sqlite-fast``
(the default here) and the DB switches to an in-file SQLite so tests run without a
running Postgres. JSONB-fidelity tests are marked ``@pytest.mark.postgres`` and run
against the Docker Postgres only (a full ``docker compose up`` is the manual smoke).
"""

from django.core.exceptions import ImproperlyConfigured

from .base import *  # noqa: F401,F403
from .base import ALLOWED_HOSTS, BASE_DIR, env

DEBUG = env.bool("DEBUG", default=True)

# CONFIG-INFRA-5: fail fast against accidentally exposing a DEBUG=True dev stack to the public.
# The active tunnel deploy (docs/DEPLOY.md Option A) runs THESE dev settings behind a public
# ngrok/cloudflare URL; with DEBUG=True a 500 leaks the full traceback, settings (including
# SECRET_KEY) and SQL. If a public tunnel host is in ALLOWED_HOSTS while DEBUG is on, refuse to
# start so the operator must either set DEBUG=False (host .env) or run config.settings.prod.
# Targeted at the documented tunnel providers so purely-local hosts (localhost / LAN IPs) are
# unaffected — this never fires during local development or the sqlite-fast test suite.
_PUBLIC_TUNNEL_MARKERS = ("ngrok", "trycloudflare", "loca.lt", "cfargotunnel")
if DEBUG:
    _public = [
        h for h in ALLOWED_HOSTS if any(m in h.lower() for m in _PUBLIC_TUNNEL_MARKERS)
    ]
    if _public:
        raise ImproperlyConfigured(
            "Refusing to run with DEBUG=True while a public tunnel host is in ALLOWED_HOSTS "
            f"({_public}): DEBUG over a public URL leaks tracebacks, settings (incl. SECRET_KEY) "
            "and SQL on any 500. Set DEBUG=False in the environment, or run "
            "config.settings.prod for the public deploy (docs/DEPLOY.md)."
        )

# Cookie security relaxed over plain http in dev.
REST_AUTH["JWT_AUTH_SECURE"] = env.bool("JWT_COOKIE_SECURE", default=False)  # noqa: F405

# Console email backend — no SMTP in dev.
EMAIL_BACKEND = "django.core.mail.backends.console.EmailBackend"

# Fast local test DB. sqlite-fast (the default) lets the scaffold suite run without
# a running Postgres; switch to "postgres" to exercise the docker-compose db locally.
DJANGO_TEST_DB = env("DJANGO_TEST_DB", default="sqlite-fast")
if DJANGO_TEST_DB == "sqlite-fast":
    DATABASES = {  # noqa: F405
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": BASE_DIR / "db.sqlite3",
        }
    }
