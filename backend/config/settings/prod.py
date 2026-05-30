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
