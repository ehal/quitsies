"""Base Django settings for the Quitsies backend.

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
    # Ф5 — shared shopping lists. Listed AFTER expenses because its checkout service calls into
    # apps.expenses.services (a service calling a service); app order does not enforce that, but
    # reading the list top-to-bottom should still tell you which way the dependency points.
    "apps.shopping",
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
    # Throttling (CONFIG-INFRA-1): the JWT cookie design (httpOnly, rotation, blacklist) does
    # nothing against ONLINE password guessing, so the auth surface must be rate-limited before
    # the app is exposed publicly (ngrok tunnel today, VPS later). AnonRateThrottle caps any
    # unauthenticated request by IP — it is the per-IP backstop for the dj-rest-auth LIBRARY views
    # we do NOT override (logout, password reset/change, token verify), which run
    # [AnonRateThrottle, ScopedRateThrottle]. login/register/refresh are handled EXCLUSIVELY by
    # their tighter per-scope ScopedRateThrottle on the thin auth-view subclasses
    # (apps.accounts.views/urls): a view-level throttle_classes attribute REPLACES (does not extend)
    # DEFAULT_THROTTLE_CLASSES, so AnonRateThrottle deliberately does not double-cover those three.
    # No global UserRateThrottle: at 6-user scale authenticated app usage is not the threat, and
    # throttling it would add no security while risking false positives. See CACHES note re: multi-worker.
    # WITHOUT THIS, EVERY RATE ABOVE IS ONE HEADER AWAY FROM MEANINGLESS. DRF's
    # ``BaseThrottle.get_ident`` defaults ``NUM_PROXIES`` to None, which makes it use the ENTIRE
    # ``X-Forwarded-For`` value as the throttle bucket key. Both proxies in the deployed topology
    # APPEND rather than replace (nginx's ``$proxy_add_x_forwarded_for``, and Caddy's
    # ``reverse_proxy``), so a client-supplied prefix survives to Django — and an attacker gets a
    # fresh bucket per request just by varying one header, voiding login 10/min, register 20/hour
    # and the invitation scope. Those rates exist precisely because the cookie-JWT design does
    # nothing against online password guessing.
    #
    # With a count, ``get_ident`` reads ``addrs[-NUM_PROXIES]`` — the address the LAST trusted
    # proxy saw — and anything the client prepended is ignored. The value is the number of proxies
    # in front of Django: 2 in the prod overlay (Caddy -> nginx), 1 for a plain
    # ``docker compose up`` (nginx only), 0 for a directly-exposed runserver. It is env-driven
    # because that number is a deployment fact, not a code fact; the default matches the local
    # Docker stack, and .env.prod.example sets 2.
    "NUM_PROXIES": env.int("NUM_PROXIES", default=1),
    "DEFAULT_THROTTLE_CLASSES": (
        "rest_framework.throttling.AnonRateThrottle",
        "rest_framework.throttling.ScopedRateThrottle",
    ),
    "DEFAULT_THROTTLE_RATES": {
        "anon": "60/min",
        # 25, not 10, AND THE REASON IS THE PRODUCT'S OWN SHAPE. The bucket is per-IP (see
        # NUM_PROXIES above), and this app is used by GROUPS — six people on a trip, sitting in one
        # café behind one NAT, install it the same evening and sign in within the same minute. At
        # 10/min a couple of mistyped passwords between them exhausted the budget for everybody,
        # and the person who typed theirs correctly was the one refused. That is not a rate limit
        # doing its job; it is a rate limit fired at the wrong target.
        #
        # What it costs: an attacker guessing one account from one address goes from 14k to 43k
        # attempts a day — a difference that changes nothing, because AUTH_PASSWORD_VALIDATORS
        # already rules out everything a list of 43k guesses contains, and anyone serious rotates
        # addresses anyway. The limit's real job is stopping a naive flood, and 30/min still does.
        #
        # The RIGHT fix is a bucket keyed on the submitted e-mail as well as the address, so six
        # strangers behind one NAT never share a budget while an attacker hammering one account
        # still hits a wall. That is a custom throttle class and it is worth doing; this number is
        # the honest stopgap until then, not a substitute for it.
        #
        # WHY 25 AND NOT 30: it MUST stay strictly below `dj_rest_auth` below. The no-trailing-slash
        # /api/auth/login used to fall through to dj-rest-auth's own looser library view, letting a
        # credential-stuffer drop one character and triple the budget; the override that closed that
        # is guarded by a test which detects the fall-through by RATE. Equalise the two numbers and
        # that test still passes while proving nothing — which is exactly what happened when this
        # line was first raised to 30.
        "login": "25/min",
        "register": "20/hour",
        "refresh": "60/min",
        # dj-rest-auth's own views (logout, password reset/change, MFA) carry a built-in
        # ``throttle_scope`` — with ScopedRateThrottle now global, every such scope MUST have a
        # rate or DRF raises ImproperlyConfigured. These cover the library views we do not override.
        "dj_rest_auth": "30/min",
        "dj_rest_auth_mfa_verify": "10/min",
        # MEMBER-02. The invitation preview is the ONE unauthenticated route in the domain
        # surface, addressable by anyone holding a string, so it is the only place where
        # guessing is even theoretically on the table. The token is 256 bits from `secrets`,
        # which makes brute force absurd on its own; this rate exists so that trying anyway
        # costs an attacker a rate-limited trickle rather than free unlimited attempts, and so
        # the log noise is bounded. Shared with the accept endpoint, which is authenticated but
        # consumes the same tokens.
        "invitation": "20/min",
        # Phase 4. An avatar upload decodes an image and re-encodes it — expensive enough to be
        # worth a scope of its own on a EUR 6/mo VPS shared with Postgres. It is NOT, however, the
        # most expensive authenticated request in the API, whatever this comment used to claim:
        # the avatar is downscaled to 512x512 BEFORE it is re-encoded, whereas a receipt is
        # re-encoded at FULL resolution in its ORIGINAL format. Measured at each endpoint's own
        # limits, one receipt upload costs 1.3x an avatar for a flat 6300x6300 PNG and 6.7x for
        # the same image as WebP — 5.46 s of CPU and roughly 710 MB of peak RSS for a 69 KB
        # request. If a future decision throttles "the expensive one" harder, that endpoint is
        # the receipt (scope below), not this one.
        # Nobody legitimately changes their photo more than a handful of times in a minute, so the
        # rate is generous for a human and still bounds a scripted decode-loop.
        "avatar": "12/min",
        # Phase 7 (finding 38). The receipt upload — see above for why it, not the avatar, is the
        # heavyweight: 10 MB and 40 Mpx allowed against the avatar's 5 MB and 24 Mpx, re-encoded
        # at full resolution. Three concurrent uploads of a small flat WebP are an OOM on a
        # 2 vCPU / 4 GB box running three gunicorn workers next to Postgres. The rate lives HERE,
        # with the others, so a deployment can tighten it without a code change;
        # ``ReceiptUploadThrottle.get_rate`` keeps an identical fallback so deleting this line
        # cannot silently turn the limit off.
        "receipt": "12/min",
    },
}

# --------------------------------------------------------------------------- #
# Cache — backs DRF throttling (CONFIG-INFRA-1).
# --------------------------------------------------------------------------- #
# LocMemCache is per-PROCESS. Under gunicorn --workers N the throttle counters are NOT shared, so
# the EFFECTIVE limit is N x each rate above (still a large improvement over no limit). A shared
# cache (Redis) is the correct production backend for accurate cross-worker throttling and is the
# documented follow-up once the public VPS deploy lands; declared explicitly here for clarity.
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "tbp-default",
    }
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

# TWO defaults are deliberately left alone here; both were proposed as one-line improvements and
# both were measured before being declined. Written down so the next reader does not re-derive it.
#
# 1. OAS_VERSION stays at drf-spectacular's default "3.0.3". The case for "3.1.0" is real: 3.0
#    says a ``requestBody`` on a DELETE *shall be ignored by consumers*, and every audited
#    soft-delete in this API REQUIRES a ``{reason}`` body (see AuditedDeleteAutoSchema), so on 3.1
#    those bodies stop being best-effort. It is also free of route changes and the whole schema
#    generates with zero warnings and zero errors under it — measured, not assumed.
#    What it is NOT free of: drf-spectacular 0.28 converts ``nullable: true`` into 3.1's
#    ``type: [..., "null"]`` inside ``plumbing.append_meta``, and the PAGINATED envelope never goes
#    through it. DRF builds that dict itself (``pagination.get_paginated_response_schema`` hardcodes
#    ``'nullable': True``) and the generator copies it verbatim, so the bump leaves eight fields —
#    ``next``/``previous`` on PaginatedTrip/Person/ExpenseRead/SettlementList — carrying a keyword
#    3.1 does not define. A 3.1 reader ignores it and types them as REQUIRED STRINGS, while the
#    API answers ``null`` on the last page: the exact "documented non-nullable, live null" defect
#    this review round already paid to fix on ``booking``, bought back on four components. Trading
#    a caveat on ten DELETEs for a lie on four list endpoints is not an improvement.
#    Take the bump together with a POSTPROCESSING_HOOK that carries the envelope across (or a
#    drf-spectacular that does it upstream); tests/backend/test_schema_shopping_trips.py
#    ``test_the_page_links_are_documented_nullable_in_the_dialect_the_document_declares`` fails the
#    moment the version moves without it, and passes once it is handled.
#
# 2. COMPONENT_SPLIT_PATCH is not set here and stays unset (the library default, True). It is why
#    the composite expense edit is documented as an all-optional ``PatchedExpenseEditRequest``
#    though PATCH there delegates to PUT and validates the full body — a real inaccuracy, already
#    corrected in prose on that route's ``@extend_schema(description=...)``. Turning the setting off
#    would fix that ONE component and break SIX: PatchedTrip, PatchedPerson, PatchedCategory,
#    PatchedUserDetails, PatchedShoppingListPatch and PatchedItemPatch are all genuinely partial
#    (every field ``required=False``, on purpose — a rename must leave the alcohol default alone),
#    and they would start demanding every field. The defect is one route's, so the fix belongs on
#    that route, not on a global switch.
SPECTACULAR_SETTINGS = {
    "TITLE": "Quitsies API",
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
# CSRF trusted origins — REQUIRED for the cookie-JWT + JWT_AUTH_COOKIE_USE_CSRF story.
# --------------------------------------------------------------------------- #
# Django's CSRF protection (Django 4+) verifies the request ``Origin`` header on every
# cookie-authed UNSAFE method (POST/PUT/PATCH/DELETE). It accepts the origin only if it equals
# ``scheme://request.get_host()`` OR appears in CSRF_TRUSTED_ORIGINS. In the Docker topology the
# browser talks to the SPA origin ``http://localhost:5173`` while nginx proxies to ``web`` with a
# Host that drops the port — so ``get_host()`` reconstructs ``http://localhost`` (no :5173) and the
# browser's ``Origin: http://localhost:5173`` does NOT match, yielding a 403 "Origin checking
# failed" on EVERY mutation (trip setup, expense create, settle, delete). The SPA origins must
# therefore be explicitly trusted. Default mirrors the credentialed CORS origins (same SPA); both
# are env-overridable so a VPS deploy lists its real origin(s). Entries MUST include the scheme.
CSRF_TRUSTED_ORIGINS = env.list("CSRF_TRUSTED_ORIGINS", default=CORS_ALLOWED_ORIGINS)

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

# --------------------------------------------------------------------------- #
# Media — receipt photos (Phase 4). PRIVATE storage, NO public URL.
# --------------------------------------------------------------------------- #
MEDIA_ROOT = BASE_DIR / "media"  # PRIVATE root — NOT mapped to any public URL.
RECEIPTS_ROOT = MEDIA_ROOT / "receipts"
# NB: NO public MEDIA_URL route is set (no ``static(MEDIA_URL, ...)`` anywhere); whitenoise
# serves STATIC_ROOT only. The auth-gated ReceiptDetailView (Wave 3) is the ONLY read path —
# a public media URL would bypass the trip-membership check (RESEARCH §Pattern 3 / Anti-Pattern).

# Receipt storage alias — bound to the FileField via a callable in models.py. The callable keeps
# migrations from freezing a backend; it does NOT make the alias re-resolve per access, and this
# comment used to promise that it did. ``FileField.__init__`` calls it once at import, so
# @override_settings(STORAGES=...) never reaches the field — a test that wants an isolated store
# must patch ``ReceiptPhoto._meta.get_field("file").storage`` instead.
# v2 swaps BACKEND to "storages.backends.s3.S3Storage" (django-storages) — model/endpoints
# unchanged (django-storages is intentionally NOT installed for v1, RESEARCH A1).
STORAGES["receipts"] = {
    "BACKEND": "django.core.files.storage.FileSystemStorage",
    "OPTIONS": {"location": str(RECEIPTS_ROOT)},
}

# Profile photos (Phase 4). A SECOND private alias rather than a subdirectory of the receipt one,
# because the two have different read gates: a receipt is visible to the members of the trip that
# owns its expense, an avatar to everyone who shares ANY trip with its owner. Keeping the roots
# apart means a future storage swap (S3 for receipts, a CDN for avatars, or the reverse) is a
# settings change on one alias and not a re-derivation of who may read what.
AVATARS_ROOT = MEDIA_ROOT / "avatars"
STORAGES["avatars"] = {
    "BACKEND": "django.core.files.storage.FileSystemStorage",
    "OPTIONS": {"location": str(AVATARS_ROOT)},
}

# Raise above the 2.5 MB default so the SERVICE-level 10 MB cap (Wave 2) is the binding limit
# and produces a clean RECEIPT_TOO_LARGE 400 — not an opaque Django RequestDataTooBig
# (Pitfall 2). FILE_UPLOAD_MAX_MEMORY_SIZE stays at its default so large files spill to a temp
# file (desirable — they never buffer wholly in RAM).
DATA_UPLOAD_MAX_MEMORY_SIZE = 11 * 1024 * 1024

# --------------------------------------------------------------------------- #
# Security headers — defense-in-depth (WR-03).
# --------------------------------------------------------------------------- #
# Emit ``X-Content-Type-Options: nosniff`` globally (Django default is False). The receipt serve
# endpoint (ReceiptDetailView) serves user-uploaded image bytes INLINE, same-origin, to an
# authenticated session; with the CLAUDE.md cookie-JWT design putting auth cookies on the API
# origin, a content-sniffing browser rendering an attacker-influenced image inline is a residual
# stored-content risk. The bytes are already Pillow-re-encoded (polyglots neutralized) and the view
# sets the header explicitly too, so this is belt-and-braces — but it is a safe global default for
# the hardened posture this project intends (the prod.py SSL settings already signal that intent).
SECURE_CONTENT_TYPE_NOSNIFF = True

# --------------------------------------------------------------------------- #
# Logging — explicit, because Django's built-in default is SILENT in production.
# --------------------------------------------------------------------------- #
# Django's DEFAULT_LOGGING gates its console handler behind ``require_debug_true`` and routes
# ``django.request`` errors to the ``mail_admins`` handler only. With DEBUG=False and ADMINS=[]
# — the exact production configuration — an unhandled 500 therefore produces NO output anywhere:
# the user sees a bare error page and ``docker compose logs web`` shows nothing. On an unattended
# deploy that is the difference between a five-minute fix and a ruined ledger.
#
# So: log to stderr unconditionally. Under Docker stderr IS the log stream, and the prod overlay
# caps and rotates it (``logging: json-file, max-size 10m, max-file 3``) so this cannot fill the
# disk. Nothing here is prod-specific — dev benefits identically, and the tests capture it.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "standard": {
            "format": "{asctime} {levelname} {name} {message}",
            "style": "{",
        },
    },
    "handlers": {
        "console": {"class": "logging.StreamHandler", "formatter": "standard"},
    },
    "root": {"handlers": ["console"], "level": env("LOG_LEVEL", default="INFO")},
    "loggers": {
        # Unhandled exceptions on the request path — the one logger that must never be silent.
        # ERROR (not WARNING) on purpose: this logger reports 4xx at WARNING too, and a client
        # looping on 401/403 would bury the 5xx tracebacks. 4xx visibility comes from gunicorn's
        # access log instead (`--access-logfile -` in docker/entrypoint.sh), which records the
        # status of every request; this handler exists for the stack traces that log has no room
        # for. The two together are the whole picture.
        "django.request": {"handlers": ["console"], "level": "ERROR", "propagate": False},
        # DisallowedHost / SuspiciousOperation. A misconfigured ALLOWED_HOSTS after a DNS change
        # is otherwise indistinguishable from "the site is down".
        "django.security": {"handlers": ["console"], "level": "WARNING", "propagate": False},
        # Pinned above root on purpose: at DEBUG this logger prints every SQL statement, which
        # would drown the request log the moment someone sets LOG_LEVEL=DEBUG to diagnose.
        "django.db.backends": {"level": "WARNING"},
    },
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
