"""Production settings.

DEBUG off, secure cookies, ALLOWED_HOSTS from env. SECRET_KEY and DATABASE_URL must
be provided via the environment (T-02-01); there is no insecure default in prod.
"""

from .base import *  # noqa: F401,F403
from .base import env

DEBUG = False

SECRET_KEY = env("SECRET_KEY")  # required — fail loudly if missing in prod
ALLOWED_HOSTS = env.list("ALLOWED_HOSTS")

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
