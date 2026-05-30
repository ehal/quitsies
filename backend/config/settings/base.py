"""Base Django settings for the Trip Budget Planner backend.

Env-driven via django-environ. Secrets (SECRET_KEY, DB creds) are read from the
environment only; commit ``.env.example`` (no real values), never ``.env`` (T-02-01).

The verified REST_AUTH / SIMPLE_JWT / allauth-65 block below was introspected from the
installed package sources on 2026-05-30 (RESEARCH §"Verified ... settings block"). Do NOT
substitute the deprecated allauth keys (ACCOUNT_AUTHENTICATION_METHOD / ACCOUNT_EMAIL_REQUIRED
/ ACCOUNT_USERNAME_REQUIRED) — they are removed in allauth 65.x (Pitfall 1).
"""

from datetime import timedelta
from pathlib import Path

import environ

# backend/config/settings/base.py -> backend/
BASE_DIR = Path(__file__).resolve().parent.parent.parent

env = environ.Env(
    DEBUG=(bool, False),
    ALLOWED_HOSTS=(list, ["localhost", "127.0.0.1"]),
    JWT_COOKIE_SECURE=(bool, True),
)

# SECURITY: read from env only; never hardcode a real key (T-02-01).
SECRET_KEY = env("SECRET_KEY", default="insecure-dev-key-override-via-env")
DEBUG = env.bool("DEBUG", default=False)
ALLOWED_HOSTS = env.list("ALLOWED_HOSTS", default=["localhost", "127.0.0.1"])

# --------------------------------------------------------------------------- #
# Applications
# --------------------------------------------------------------------------- #
INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.contrib.sites",  # required by allauth (SITE_ID below)
    "rest_framework",
    "rest_framework.authtoken",  # dj-rest-auth dependency
    "rest_framework_simplejwt.token_blacklist",  # real logout (Pitfall 5)
    "dj_rest_auth",
    "dj_rest_auth.registration",
    "allauth",
    "allauth.account",
    # dj_rest_auth.registration imports allauth.socialaccount unconditionally (its
    # registration serializers import allauth.socialaccount.providers.oauth2 at module
    # top), so the app must be installed even though v1 only uses email registration.
    "allauth.socialaccount",
    "corsheaders",
    "drf_spectacular",
    # local apps
    "apps.common",
    "apps.accounts",
    "apps.trips",
    "apps.audit",
    "apps.expenses",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "allauth.account.middleware.AccountMiddleware",  # required by allauth 65.x
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

# --------------------------------------------------------------------------- #
# Database — psycopg3 auto-detected by the postgresql backend (Pitfall 6).
# DATABASE_URL is read from env (django-environ); dev.py may override for sqlite-fast.
# --------------------------------------------------------------------------- #
DATABASES = {
    "default": env.db(
        "DATABASE_URL",
        default="postgres://tbp:tbp@localhost:5432/tbp",
    ),
}
DATABASES["default"]["ENGINE"] = "django.db.backends.postgresql"

# --------------------------------------------------------------------------- #
# Auth — custom email User. AUTH_USER_MODEL MUST be set before accounts'
# first migration (Pitfall 2 / T-02-03).
# --------------------------------------------------------------------------- #
AUTH_USER_MODEL = "accounts.User"
SITE_ID = 1

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

# --------------------------------------------------------------------------- #
# DRF
# --------------------------------------------------------------------------- #
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "dj_rest_auth.jwt_auth.JWTCookieAuthentication",  # cookie (web)
        "rest_framework_simplejwt.authentication.JWTAuthentication",  # header (bot/mobile)
        "rest_framework.authentication.SessionAuthentication",  # admin only
    ),
    "DEFAULT_PERMISSION_CLASSES": ("rest_framework.permissions.IsAuthenticated",),
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "COERCE_DECIMAL_TO_STRING": True,  # money as strings on the wire (Pitfall 1)
    # Global handler maps DomainValidationError -> 400 {code, detail} wherever it surfaces
    # (service / audit primitive / overlay reconstruction); non-domain errors fall through to
    # the DRF default — no stack-trace leak (T-03-01). Pagination is applied PER-VIEW
    # (LedgerCursorPagination on the history list only), never as a global default.
    "EXCEPTION_HANDLER": "apps.expenses.exceptions.custom_exception_handler",
}

# --------------------------------------------------------------------------- #
# dj-rest-auth cookie JWT — keys verified from dj_rest_auth 7.2.0 source.
# --------------------------------------------------------------------------- #
REST_AUTH = {
    "USE_JWT": True,
    "JWT_AUTH_COOKIE": "tbp-access",
    "JWT_AUTH_REFRESH_COOKIE": "tbp-refresh",
    "JWT_AUTH_HTTPONLY": True,  # default True in 7.2.0; explicit for clarity
    "JWT_AUTH_SAMESITE": "Lax",
    "JWT_AUTH_SECURE": env.bool("JWT_COOKIE_SECURE", default=True),  # False in dev over http
    "JWT_AUTH_COOKIE_USE_CSRF": True,  # enforce CSRF on cookie-authed unsafe requests
    "SESSION_LOGIN": False,  # API is token-only; admin keeps its own session
    "REGISTER_SERIALIZER": "apps.accounts.serializers.RegisterSerializer",  # email-only (02-02)
    "USER_DETAILS_SERIALIZER": "apps.accounts.serializers.UserDetailsSerializer",  # 02-02
}

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=15),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
}

# allauth 65.x — NEW setting names (Pitfall 1). Do not reintroduce the deprecated keys.
ACCOUNT_LOGIN_METHODS = {"email"}
ACCOUNT_SIGNUP_FIELDS = ["email*", "password1*", "password2*"]
ACCOUNT_USER_MODEL_USERNAME_FIELD = None
ACCOUNT_EMAIL_VERIFICATION = "none"

AUTHENTICATION_BACKENDS = [
    "django.contrib.auth.backends.ModelBackend",
    "allauth.account.auth_backends.AuthenticationBackend",
]

SPECTACULAR_SETTINGS = {
    "TITLE": "Trip Budget Planner API",
    "DESCRIPTION": "Shared-expense tracker for group trips.",
    "VERSION": "0.1.0",
    "SERVE_INCLUDE_SCHEMA": False,
}

# --------------------------------------------------------------------------- #
# CORS — the SPA origin (Phase 5). Credentials required for cookie JWT.
# --------------------------------------------------------------------------- #
CORS_ALLOW_CREDENTIALS = True
CORS_ALLOWED_ORIGINS = env.list("CORS_ALLOWED_ORIGINS", default=["http://localhost:5173"])

# --------------------------------------------------------------------------- #
# I18N / TZ
# --------------------------------------------------------------------------- #
LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

# --------------------------------------------------------------------------- #
# Static files
# --------------------------------------------------------------------------- #
STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
