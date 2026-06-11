"""Production settings.

DEBUG off, secure cookies, ALLOWED_HOSTS from env. SECRET_KEY and DATABASE_URL must
be provided via the environment (T-02-01); there is no insecure default in prod.
"""

from .base import *  # noqa: F401,F403
from .base import DATABASES, env

DEBUG = False

SECRET_KEY = env("SECRET_KEY")  # required — fail loudly if missing in prod
ALLOWED_HOSTS = env.list("ALLOWED_HOSTS")

# SCALE-CONN-MAX-AGE: persistent DB connections. Django's default CONN_MAX_AGE is 0 (a fresh connect
# per request — base.py builds DATABASES via env.db() with no CONN_MAX_AGE, so it inherits that 0).
# 60s reuse cuts per-request connect overhead under load while staying well under typical Postgres
# idle timeouts. Env-overridable: a deploy fronted by a connection pooler (pgbouncer transaction
# mode, which multiplexes per-statement) should set CONN_MAX_AGE=0 so Django does not pin a backend.
DATABASES["default"]["CONN_MAX_AGE"] = env.int("CONN_MAX_AGE", default=60)

# CONFIG-INFRA-3: fail loud if CSRF_TRUSTED_ORIGINS is unset in prod, mirroring SECRET_KEY /
# ALLOWED_HOSTS — never silently inherit base.py's dev ``http://localhost:5173`` default, which
# would 403 ("Origin checking failed") every SPA mutation against the real origin with no
# diagnostic. A prod deploy MUST list its real SPA origin(s) (scheme included).
CSRF_TRUSTED_ORIGINS = env.list("CSRF_TRUSTED_ORIGINS")
# CORS is unused in the documented single-origin nginx prod topology (the SPA and API share an
# origin), so it gets a safe EMPTY default rather than inheriting base.py's dev localhost — set it
# only if a split-origin deploy is ever used.
CORS_ALLOWED_ORIGINS = env.list("CORS_ALLOWED_ORIGINS", default=[])

# Secure transport / cookies.
REST_AUTH["JWT_AUTH_SECURE"] = env.bool("JWT_COOKIE_SECURE", default=True)  # noqa: F405
SECURE_SSL_REDIRECT = env.bool("SECURE_SSL_REDIRECT", default=True)
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

# HSTS (INF-1) — tell the browser to use HTTPS for the next year, closing the SSL-strip /
# first-request-downgrade window that SECURE_SSL_REDIRECT alone leaves open (Django's
# `check --deploy` W004). Long max-age is env-overridable so staging can use a short value;
# preload + includeSubDomains are appropriate for a ledger app intended to go public.
SECURE_HSTS_SECONDS = env.int("SECURE_HSTS_SECONDS", default=31536000)
SECURE_HSTS_INCLUDE_SUBDOMAINS = env.bool("SECURE_HSTS_INCLUDE_SUBDOMAINS", default=True)
SECURE_HSTS_PRELOAD = env.bool("SECURE_HSTS_PRELOAD", default=True)
