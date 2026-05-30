"""Development settings.

Defaults to the docker-compose Postgres ``DATABASE_URL`` but supports a fast local
SQLite run for the example-based scaffold suite: set ``DJANGO_TEST_DB=sqlite-fast``
(the default here) and the DB switches to an in-file SQLite so tests run without a
running Postgres. JSONB-fidelity tests are marked ``@pytest.mark.postgres`` and run
against the Docker Postgres only (a full ``docker compose up`` is the manual smoke).
"""

from .base import *  # noqa: F401,F403
from .base import BASE_DIR, env

DEBUG = env.bool("DEBUG", default=True)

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
