# Phase 2: Persistence, Accounts & Audit Foundation - Research

**Researched:** 2026-05-30
**Domain:** Django 5.2 LTS + DRF backend introduced beside a pure `domain/` engine — custom email-login users, JWT cookie auth, trip-scoped multi-tenant data model, append-only audit, soft-delete managers, Docker Compose (web + Postgres 16).
**Confidence:** HIGH (auth config + version pins verified by introspecting installed package sources and PyPI on 2026-05-30; data-model/soft-delete/audit patterns derived from locked CONTEXT decisions + the existing `domain/` contract; Docker topology MEDIUM).

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Data model & soft-delete**
- New `backend/` Django project + apps alongside the repo-root `domain/` package; `domain/` stays Django-free and is imported by backend services (keep the import-linter purity contract intact).
- Custom `User` with email as `USERNAME_FIELD` (no username); the rest per ARCHITECTURE.md: Trip, Membership, Person (self-FK `settled_by`, default self), Category, AuditLogEntry.
- `SoftDeleteModel` base with a `status` field (active/disabled); default manager `objects` returns active rows, `all_objects` returns everything. Disabled rows are never hard-deleted.
- Money/currency: Trip carries an ISO-4217 currency code; money columns use `DecimalField`; conversion to integer minor units is done at the service layer via `domain.money.to_minor/from_minor` (no float, no ÷100 hardcode).
- Every domain row carries `trip_id` for isolation.

**Auth & access**
- httpOnly-cookie JWT via `dj-rest-auth` + `djangorestframework-simplejwt` (+ `django-allauth` for registration), one scheme that will also serve the future bot/mobile clients.
- Email is the identity; no separate username.
- Trip-scoped access: every domain `get_queryset` is scoped by trip membership (not just object permissions, which don't cover list views — PITFALLS IDOR finding). Membership is a through-model (User↔Trip, with role).
- `Person.user` is a nullable FK — a participant may link to a registered user or be a "managed" login-less person. Invitation is light in v1 (add by email / generate a Membership); full invite-acceptance flow can harden later.

**Audit log & immutability**
- Audit entries are written by explicit service-layer calls (NOT Django signals) so the actor, required reason, and precise before/after JSONB snapshots are captured per operation.
- `AuditLogEntry(trip, actor, action, target_type, target_id, before JSONB, after JSONB, reason, created_at)`.
- v1 immutability is app-layer append-only: there is no UPDATE/DELETE code path for audit rows, and the manager forbids it (CC-36). DB-trigger / row-level hardening is deferred to the public-release phase.
- A service primitive `disable(obj, actor, reason)` flips status → disabled and writes an audit entry; reason is required. (The user-facing endpoint is Phase 3.)

**Docker & environment**
- `docker-compose.yml`: `web` (Django) + `db` (Postgres 16, psycopg3). Migrations applied on startup.
- Docker image uses Python 3.13-slim (the target); local dev stays on 3.11.9 (the pure engine has no 3.13-only need). Pin deps so both work.
- Env-based settings (django-environ or equivalent): `SECRET_KEY`, `DATABASE_URL`, `DEBUG`, JWT/cookie settings; `.env.example` provided.
- Standard Django migrations, one app per bounded concern.

### Claude's Discretion
- Exact directory/app names under `backend/` (recommendation below: `config/`, `apps/accounts`, `apps/trips`, `apps/audit`, `apps/common`).
- `AbstractBaseUser` vs `AbstractUser` for the custom user (recommendation below: `AbstractBaseUser` + `PermissionsMixin`).
- How `settled_by` validation (same-trip, no chains) is enforced (recommendation: model `clean()` + a `Meta.constraints` self-exclusion + service-layer acyclic check).
- Whether the reusable trip-scope mechanism is a base `ViewSet`, a mixin, or both (recommendation: a `TripScopedQuerysetMixin` + an `IsTripMember` permission, used together).

### Deferred Ideas (OUT OF SCOPE)
- Expense/Payment/Participation/AlcoholLine models + guided entry API + balances + history → Phase 3.
- Receipt upload → Phase 4.
- DB-trigger / cryptographic audit hardening (hash chain) → public-release phase (v1 is app-layer append-only). **Note:** design the `AuditLogEntry` row shape now so a `prev_hash` column can be added later without a painful migration (PITFALLS Pitfall 9).
- Full invitation-acceptance UX → later (v1 keeps membership light).
- Soft-delete *endpoints* (AUDIT-01 / AUDIT-02) → Phase 3. Only the model + `disable()` service primitive land here.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| AUTH-01 | Register with email + password | `dj-rest-auth` registration (allauth-backed) + custom email-only User + `RegisterSerializer` override (§Auth Config). |
| AUTH-02 | Log in + stay logged in (httpOnly JWT cookie) | `REST_AUTH` cookie keys verified from installed source (§Auth Config); SimpleJWT lifetimes + rotation. |
| AUTH-03 | Log out | `dj-rest-auth` `LogoutView` clears JWT cookies + blacklists refresh (requires `token_blacklist` app) (§Auth Config). |
| AUTH-04 | Only authenticated trip members can view/modify trip data | `TripScopedQuerysetMixin` (scopes `get_queryset` by membership) + `IsTripMember` object permission (§Pattern 3, IDOR). |
| TRIP-01 | Create a trip with name + single currency (default EUR) | `Trip` model: `name`, `currency` (ISO-4217 CharField, default `"EUR"`), `created_by` (§Data Model). |
| TRIP-03 | Reconfigure participants/overlay without altering recorded expenses | Overlay lives on `Person.settled_by` (current trip config); snapshot-per-expense is Phase 3, but the model must let config change freely now (§Data Model, CC-23). |
| TRIP-04 | List trips + switch; trips fully isolated | Trip-scoped querysets + per-row `trip_id`; isolation tests (§Validation Architecture). |
| MEMBER-01 | Participant optionally linked to a user, or managed (no login) | `Person.user` nullable FK to `User` (§Data Model). |
| MEMBER-03 | Each participant has a `settled_by` payer (default self), per-trip | `Person.settled_by` self-FK, defaults to self; same-trip + no-chain validation (§Pattern 2). |
| MEMBER-04 | Overlay supports arbitrary "1 payer + N dependents", scales to 4/7/8/9… | Generic self-FK overlay, no "Couple" entity (ARCHITECTURE Anti-Pattern 4). |
| AUDIT-03 | Immutable append-only audit log of every create/edit/delete; no hard deletes | `AuditLogEntry` + append-only manager + service-layer write helper (§Pattern 4, CC-36). |
| DEL-01 | Backend runs locally via Docker Compose (web + Postgres) | `docker-compose.yml` web + db + entrypoint migrate (§Docker). |
</phase_requirements>

## Summary

This phase wraps the proven, Django-free `domain/` engine in a Django 5.2 LTS + DRF 3.17 backend without breaking the import-linter purity contract. The single hardest structural constraint is layering: `domain/` may not import Django, but `backend/` may import `domain/`. The contract is already enforced by `.importlinter` (root package `domain`, `include_external_packages = True`, forbidden `django`/`rest_framework`). Because the contract roots on `domain` and only forbids `domain` from importing Django, **adding a sibling `backend/` package does not break it** — but the planner must keep `backend/` out of `domain`'s root_packages and verify `lint-imports` still passes after the new code lands. The cleanest layout keeps `domain/` at the repo root untouched and adds `backend/` beside it, with backend services importing the stable seam re-exported from `domain/__init__.py` (DTOs, `to_minor`/`from_minor`, engine functions).

The auth stack is the most config-sensitive area, and **training knowledge here is stale** in two specific ways that were verified against the installed package sources on 2026-05-30: (1) `dj-rest-auth` 7.2.0 defaults `JWT_AUTH_HTTPONLY=True` already, and CSRF for cookie JWT is handled by its own `JWTCookieAuthentication` class via `JWT_AUTH_COOKIE_USE_CSRF`; (2) `django-allauth` 65.x has **deprecated** `ACCOUNT_AUTHENTICATION_METHOD`, `ACCOUNT_EMAIL_REQUIRED`, and `ACCOUNT_USERNAME_REQUIRED` in favor of `ACCOUNT_LOGIN_METHODS` (a frozenset) and `ACCOUNT_SIGNUP_FIELDS` (a list). Plans that copy older blog config will emit deprecation warnings or silently mis-configure email login. The exact verified config is in §Auth Config below.

The data model is multi-tenant by `trip_id` on every domain row, with a `SoftDeleteModel` base (`status` field, dual managers), an append-only `AuditLogEntry`, and a custom email User. Money columns are `DecimalField`; all minor-unit conversion goes through `domain.money` at the service layer. The reusable IDOR defense — a `TripScopedQuerysetMixin` that filters `get_queryset()` by membership — is the security spine, because DRF object permissions do not cover list endpoints (verified DRF behavior, PITFALLS Pitfall 10).

**Primary recommendation:** Custom `AbstractBaseUser`+`PermissionsMixin` email user → models with `trip_id` everywhere + `SoftDeleteModel` base + append-only `AuditLogEntry` → service-layer `disable()`/`write_audit()` primitives (no signals) → `TripScopedQuerysetMixin` + `IsTripMember` for every domain viewset → `dj-rest-auth` cookie-JWT with the verified `REST_AUTH`/allauth-65 config → Docker Compose web (py3.13-slim) + db (postgres:16) with migrate-on-start. Pin all versions; this is a fresh project so set `AUTH_USER_MODEL` in the **first** migration of the accounts app.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Email/password registration | API / Backend (dj-rest-auth + allauth) | — | Identity belongs to the backend; allauth owns account lifecycle. |
| JWT issuance + httpOnly cookie delivery | API / Backend (dj-rest-auth + SimpleJWT) | Browser (cookie store) | Token minting is server-side; the cookie is just transport. No client-side token logic (XSS). |
| Trip-scoped authorization | API / Backend (DRF `get_queryset` + permission) | Database (`trip_id` index) | Object perms don't cover lists; queryset scoping is the only correct enforcement point. |
| Money decimal ↔ minor-unit conversion | Service layer (`domain.money`) | Database (`numeric`/`DecimalField`) | Engine is scale-agnostic; conversion happens at the ORM⇄DTO seam, never in views or DB. |
| Split / roll-up / netting math | Pure Domain (`domain/`) | — | Already built and proven (Phase 1); backend never recomputes money. |
| Audit write (actor/reason/before-after) | Service layer (explicit call) | Database (append-only table) | Locked: explicit calls, not signals, to capture actor + reason per operation. |
| Soft-delete (status flip) | Service layer (`disable()`) | Database (`status` column + default manager) | Default manager hides disabled rows so the flag is never forgotten. |
| Persistence / migrations | Database (Postgres 16 via psycopg3) | — | System of record; `CHECK`/`UniqueConstraint` enforce invariants. |

## Standard Stack

### Core

| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| Django | 5.2.x LTS (latest 5.2.14) | Web framework, ORM, migrations, admin | LTS to Apr 2028; custom-user + constraints + transactions are the ledger backbone. Locked. `[VERIFIED: PyPI 2026-05-30]` |
| djangorestframework | 3.17.x (latest 3.17.1; 3.16.1 installed locally) | API layer (serializers, viewsets, permissions) | DRF 3.16+ supports Django 5.2 + Py 3.13. `[VERIFIED: PyPI 2026-05-30]` |
| psycopg | 3.3.x (latest 3.3.4) | Postgres driver | Current driver; native `Decimal`↔`numeric`. Use `ENGINE: django.db.backends.postgresql`. `[VERIFIED: PyPI 2026-05-30]` |
| PostgreSQL | 16.x | Datastore | `numeric` money, `jsonb` before/after audit, partial unique indexes for soft-delete. Locked. `[ASSUMED]` (image tag, confirm `postgres:16` at compose time) |

### Supporting

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| dj-rest-auth | 7.2.0 | Login/logout/registration + httpOnly cookie JWT wiring | All AUTH-01..03. `[VERIFIED: PyPI 2026-05-30]` |
| djangorestframework-simplejwt | 5.5.1 | JWT issuance/refresh/blacklist | JWT engine under dj-rest-auth; `token_blacklist` app for real logout. `[VERIFIED: PyPI 2026-05-30]` |
| django-allauth | 65.18.0 | Account/email backbone for dj-rest-auth registration | Registration only in v1; email verification optional. **65.x renamed settings — see §Auth Config.** `[VERIFIED: PyPI 2026-05-30]` |
| django-environ | 0.13.0 | 12-factor env config | Read `DATABASE_URL`, `SECRET_KEY`, `DEBUG`, JWT cookie flags. `[VERIFIED: PyPI 2026-05-30]` |
| django-cors-headers | 4.9.0 | CORS for the SPA origin | Needed for Phase 5 SPA; add now so the cookie + CORS pair is correct. `[VERIFIED: PyPI 2026-05-30]` |
| drf-spectacular | 0.29.0 (0.28.0 installed) | OpenAPI 3 schema | API is the 3-surface contract; generate the spec now. Optional in P2 but cheap. `[VERIFIED: PyPI 2026-05-30]` |
| whitenoise | 6.12.0 | Static serving (admin, spectacular UI) | Avoids nginx for Django static in the container. `[VERIFIED: PyPI 2026-05-30]` |
| gunicorn | 26.0.0 (23.0.0 installed) | WSGI server in the container | Production process model; `runserver` is fine for pure local dev. `[VERIFIED: PyPI 2026-05-30]` |

### Testing

| Library | Version | Purpose |
|---------|---------|---------|
| pytest | 9.0.x (9.0.3 installed) | Runner. `[VERIFIED: PyPI 2026-05-30]` |
| pytest-django | 4.12.0 | `db` fixture, settings, `--reuse-db`. `[VERIFIED: PyPI 2026-05-30]` |
| factory_boy | 3.3.3 | Model factories (User/Trip/Person/Membership). `[VERIFIED: PyPI 2026-05-30]` |
| pytest-cov / coverage[toml] | latest / 7.14.x | Coverage glue (already in `requirements-dev.txt`). `[VERIFIED: PyPI 2026-05-30]` |

> Hypothesis stays scoped to `domain/` (already at 100%); Phase 2's new tests are example-based pytest-django tests (auth flows, isolation, audit, soft-delete). No new property tests required here.

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| `AbstractBaseUser`+`PermissionsMixin` | `AbstractUser` | `AbstractUser` keeps `username` (must be nulled/removed) and brings fields you don't want for an email-only identity. For a fresh email-login project, `AbstractBaseUser` is cleaner and is the documented pattern for "email as the unique identifier." Recommended: `AbstractBaseUser`. |
| dj-rest-auth cookie JWT | Hand-rolled SimpleJWT views | dj-rest-auth gives login/logout/registration + the verified cookie wiring; hand-rolling re-implements CSRF + cookie deletion (error-prone). Locked: dj-rest-auth. |
| django-environ | pydantic-settings | pydantic-settings adds validation but more weight; django-environ is Django-idiomatic and lighter. Locked-ish: django-environ acceptable. |
| Service-layer audit writes | Django signals | Signals can't reliably carry actor + reason and fire on bulk ops you don't want logged. Locked: explicit service calls. |

**Installation:**
```bash
pip install \
  "Django~=5.2" "djangorestframework~=3.17" "psycopg[binary]~=3.3" \
  "dj-rest-auth~=7.2" "djangorestframework-simplejwt~=5.5" "django-allauth~=65.18" \
  "django-environ" "django-cors-headers~=4.9" "drf-spectacular~=0.29" \
  "whitenoise~=6.12" "gunicorn~=26.0"

pip install "pytest~=9.0" "pytest-django~=4.12" "factory_boy~=3.3" "pytest-cov" "coverage[toml]~=7.14"
```

> **Image note (CONTEXT decision):** `psycopg[binary]` is fine in dev and the container for v1; for a leaner production image later switch to `psycopg[c]` + system libpq. Pin all of the above so they resolve identically on local Python 3.11.9 and the 3.13-slim image — every package above advertises 3.10–3.14 support.

## Package Legitimacy Audit

> Run via `slopcheck install … ` on 2026-05-30. slopcheck 0.6.1; all 14 backend packages returned `[OK]` on PyPI. Versions cross-checked with `pip index versions`.

| Package | Registry | Age | Source Repo | slopcheck | Disposition |
|---------|----------|-----|-------------|-----------|-------------|
| Django | PyPI | 19+ yrs | github.com/django/django | [OK] | Approved |
| djangorestframework | PyPI | 14+ yrs | github.com/encode/django-rest-framework | [OK] | Approved |
| psycopg | PyPI | mature | github.com/psycopg/psycopg | [OK] | Approved |
| dj-rest-auth | PyPI | 5+ yrs | github.com/iMerica/dj-rest-auth | [OK] | Approved |
| djangorestframework-simplejwt | PyPI | 7+ yrs | github.com/jazzband/djangorestframework-simplejwt | [OK] | Approved |
| django-allauth | PyPI | 13+ yrs | github.com/pennersr/django-allauth | [OK] | Approved |
| drf-spectacular | PyPI | 5+ yrs | github.com/tfranzel/drf-spectacular | [OK] | Approved |
| django-cors-headers | PyPI | 11+ yrs | github.com/adamchainz/django-cors-headers | [OK] | Approved |
| django-environ | PyPI | 10+ yrs | github.com/joke2k/django-environ | [OK] | Approved |
| Pillow | PyPI | mature | github.com/python-pillow/Pillow | [OK] | Approved (defer to Phase 4) |
| gunicorn | PyPI | mature | github.com/benoitc/gunicorn | [OK] | Approved |
| whitenoise | PyPI | mature | github.com/evansd/whitenoise | [OK] | Approved |
| pytest-django | PyPI | mature | github.com/pytest-dev/pytest-django | [OK] | Approved |
| factory_boy | PyPI | mature | github.com/FactoryBoy/factory_boy | [OK] | Approved |

**Packages removed due to slopcheck [SLOP] verdict:** none
**Packages flagged as suspicious [SUS]:** none

> All package names above were discovered from the project's own verified STACK.md and official docs/source, then confirmed by slopcheck `[OK]` + `pip index versions`. No `postinstall`-equivalent concern in the Python ecosystem; build deps (Faker via factory_boy, pyjwt via simplejwt) resolved cleanly.

## Architecture Patterns

### System Architecture Diagram

```
HTTP request (browser / future bot / mobile)
        │  JWT in httpOnly cookie (web) OR Authorization: Bearer (bot/mobile)
        ▼
┌─────────────────────────────────────────────────────────────┐
│ DRF AUTHENTICATION                                            │
│  JWTCookieAuthentication (cookie) + JWTAuthentication (header)│
│  + SessionAuthentication (Django admin only)                 │
└───────────────┬─────────────────────────────────────────────┘
                │ request.user resolved
                ▼
┌─────────────────────────────────────────────────────────────┐
│ TRIP-SCOPED VIEWSET                                           │
│  get_queryset() ── filter(trip__memberships__user=request.user)
│       │            ← THE IDOR defense (covers list + detail)  │
│  permission_classes = [IsAuthenticated, IsTripMember]         │
└───────────────┬─────────────────────────────────────────────┘
                │ scoped queryset / validated input
                ▼
┌─────────────────────────────────────────────────────────────┐
│ SERVICE LAYER (apps/*/services.py)  — Django-aware            │
│  transaction.atomic():                                        │
│    • load ORM rows ──► build domain DTOs (PayerOverlay, …)    │
│    • call domain engine (split/rollup/net) [Phase 3]          │
│    • disable(obj, actor, reason)  ──┐                         │
│    • write_audit(action, before, after, actor, reason) ──┐    │
└───────────────┬───────────────────────────────────────┬─┬───┘
                │ DTOs (no ORM leaks down)               │ │
                ▼                                        │ │
┌──────────────────────────────┐                        │ │
│ PURE DOMAIN (domain/)         │  ◄── import-isolated   │ │
│  NO Django. money/split/      │      (no upward import)│ │
│  rollup/netting/orchestrators │                        │ │
└──────────────────────────────┘                        │ │
                                                         ▼ ▼
┌─────────────────────────────────────────────────────────────┐
│ POSTGRES 16                                                   │
│  SoftDeleteModel rows (status=active|disabled) — default mgr  │
│      hides disabled.  AuditLogEntry — append-only, before/after│
│      jsonb. Every domain row carries trip_id (indexed).       │
└─────────────────────────────────────────────────────────────┘
```

### Recommended Project Structure

```
trip-budget-planner/            # repo root (unchanged: domain/ stays here)
├── domain/                     # ★ PURE — untouched; .importlinter roots on this
├── backend/                    # ★ NEW — Django; may import domain, never imported by it
│   ├── manage.py
│   ├── config/                 # Django project package
│   │   ├── settings/
│   │   │   ├── base.py         # env-driven; INSTALLED_APPS, REST_FRAMEWORK, REST_AUTH, SIMPLE_JWT, allauth
│   │   │   ├── dev.py          # DEBUG=True, console email, relaxed cookie secure
│   │   │   └── prod.py         # DEBUG=False, secure cookies, ALLOWED_HOSTS from env
│   │   ├── urls.py             # /api/auth/* (dj-rest-auth) + /api/ (routers)
│   │   ├── wsgi.py
│   │   └── asgi.py
│   └── apps/
│       ├── common/             # SoftDeleteModel, SoftDeleteManager, TripScopedQuerysetMixin, IsTripMember
│       ├── accounts/           # User, UserManager, AUTH_USER_MODEL; auth serializers
│       ├── trips/              # Trip, Membership, Person (settled_by), Category + services
│       └── audit/             # AuditLogEntry, AppendOnlyManager, write_audit(), disable()
├── tests/
│   ├── domain/                 # existing pure tests (unchanged)
│   └── backend/                # ★ NEW — pytest-django: auth, isolation, audit, soft-delete
├── docker/                     # Dockerfile + entrypoint.sh (migrate then gunicorn)
├── docker-compose.yml
├── .env.example
├── pyproject.toml              # add [tool.pytest.ini_options] DJANGO_SETTINGS_MODULE for backend tests
└── .importlinter               # extend: keep domain rooted; optionally add backend→domain layering contract
```

> **Layering tip:** the simplest correct move is to leave `.importlinter` exactly as-is (it already guarantees `domain` never imports Django). Optionally add a second contract that *also* roots on `backend` and forbids nothing harmful, or a `layers` contract `backend` > `domain`. The mandatory check is: after `backend/` exists, `lint-imports` still reports the `domain purity` contract KEPT. Run it as a phase gate.

### Pattern 1: Custom email User (AbstractBaseUser)
**What:** Email-only identity, no username, set as `AUTH_USER_MODEL` before the first migration.
**When to use:** AUTH-01/02. This is the fresh-project email-login pattern.
**Example:**
```python
# backend/apps/accounts/models.py
# Source: docs.djangoproject.com/en/5.2/topics/auth/customizing/#a-full-example  [CITED]
from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.db import models

class UserManager(BaseUserManager):
    use_in_migrations = True

    def create_user(self, email, password=None, **extra):
        if not email:
            raise ValueError("Email is required")
        user = self.model(email=self.normalize_email(email), **extra)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, email, password=None, **extra):
        extra.setdefault("is_staff", True)
        extra.setdefault("is_superuser", True)
        return self.create_user(email, password, **extra)

class User(AbstractBaseUser, PermissionsMixin):
    email = models.EmailField(unique=True)
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    date_joined = models.DateTimeField(auto_now_add=True)

    objects = UserManager()
    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = []          # email is USERNAME_FIELD, so it is implicitly required

    def __str__(self):
        return self.email
```
```python
# backend/config/settings/base.py
AUTH_USER_MODEL = "accounts.User"   # MUST be set before accounts' first migration
```
**Critical:** Setting `AUTH_USER_MODEL` after any migration exists is extremely painful. The accounts app's `0001_initial` must create this model. Plan accounts as the first app migrated.

### Pattern 2: Person.settled_by self-FK with same-trip + no-chain validation
**What:** Generic payer overlay. `settled_by` defaults to self; must reference a same-trip Person; the graph is flat (a payer's `settled_by` is itself — single-level, matches `domain.PayerOverlay.resolve` which does NOT chain).
**When to use:** MEMBER-03/04, TRIP-03.
**Example:**
```python
# backend/apps/trips/models.py
class Person(SoftDeleteModel):
    trip = models.ForeignKey("trips.Trip", on_delete=models.PROTECT, related_name="persons")
    display_name = models.CharField(max_length=120)
    user = models.ForeignKey("accounts.User", null=True, blank=True, on_delete=models.SET_NULL,
                             related_name="persons")           # MEMBER-01: nullable = managed person
    settled_by = models.ForeignKey("self", null=True, blank=True, on_delete=models.PROTECT,
                                   related_name="dependents")  # null == settles for self (CC-21)

    def clean(self):
        # same-trip: settled_by must belong to the same trip
        if self.settled_by_id and self.settled_by.trip_id != self.trip_id:
            raise ValidationError({"settled_by": "Payer must be in the same trip."})
        # no chains: the payer must itself be self-settling (single-level, CC-23/CC-57 model)
        if self.settled_by_id and self.settled_by.settled_by_id not in (None, self.settled_by_id):
            raise ValidationError({"settled_by": "Payer chains are not allowed (single-level only)."})
```
**Notes:**
- `null settled_by` == self-settling (mirrors `PayerOverlay.resolve` returning `person_id` when absent). The service layer that builds the `PayerOverlay` DTO for Phase 3 must translate `null → self` consistently.
- Add a DB-level guard via `Meta.constraints` where feasible (same-trip is hard to express as a pure `CheckConstraint` across FKs; keep it in `clean()` + service validation). A no-self-as-own-dependent-cycle check belongs in the service `validate_overlay()` that walks the graph before save.
- **TRIP-03 (overlay reconfig must not rewrite history):** the model lets `settled_by` change freely. The *snapshot-per-expense* guarantee (CC-23) is enforced in **Phase 3** when an Expense stores its own `PayerOverlay` snapshot. Phase 2 must NOT couple historical balances to live `Person.settled_by`. Document this seam for the planner.

### Pattern 3: TripScopedQuerysetMixin + IsTripMember (the IDOR fix)
**What:** Every domain viewset scopes `get_queryset()` by trip membership. This covers list endpoints, which DRF object permissions do NOT (verified DRF behavior — PITFALLS Pitfall 10).
**When to use:** AUTH-04, TRIP-04. Every viewset touching trip data.
**Example:**
```python
# backend/apps/common/mixins.py
class TripScopedQuerysetMixin:
    """Scope the queryset to trips the requesting user is a member of.
    Non-members get an empty list (list) and 404 (detail) — never another trip's data."""
    trip_lookup = "trip__memberships__user"   # override per model (Trip itself uses "memberships__user")

    def get_queryset(self):
        qs = super().get_queryset()
        return qs.filter(**{self.trip_lookup: self.request.user}).distinct()

# backend/apps/common/permissions.py
class IsTripMember(permissions.BasePermission):
    def has_object_permission(self, request, view, obj):
        trip = obj if isinstance(obj, Trip) else obj.trip
        return Membership.objects.filter(trip=trip, user=request.user).exists()
```
```python
# usage
class TripViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    queryset = Trip.objects.all()        # default manager already hides disabled trips
    trip_lookup = "memberships__user"
    permission_classes = [IsAuthenticated, IsTripMember]
```
**Critical:** If you override `get_object()` anywhere, call `self.check_object_permissions(request, obj)` explicitly — DRF skips it otherwise (DRF issue #5232). Prefer not overriding `get_object`; the scoped queryset already 404s non-members.

### Pattern 4: SoftDeleteModel + dual managers + append-only audit
**What:** Base model with `status`; `objects` returns active, `all_objects` returns everything. Audit is a separate append-only table written by an explicit service helper.
**When to use:** AUDIT-03, DEL semantics, every soft-deletable domain model.
**Example:**
```python
# backend/apps/common/models.py
class SoftDeleteManager(models.Manager):
    def get_queryset(self):
        return super().get_queryset().filter(status=Status.ACTIVE)

class SoftDeleteModel(models.Model):
    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        DISABLED = "disabled", "Disabled"
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.ACTIVE, db_index=True)

    objects = SoftDeleteManager()     # default: active only (so the flag is never forgotten)
    all_objects = models.Manager()    # escape hatch: history/audit views, recompute-from-active explicit

    class Meta:
        abstract = True
```
```python
# backend/apps/audit/models.py
class AppendOnlyManager(models.Manager):
    def get_queryset(self):
        return super().get_queryset()  # reads allowed

class AuditLogEntry(models.Model):
    trip = models.ForeignKey("trips.Trip", on_delete=models.PROTECT, related_name="audit_entries")
    actor = models.ForeignKey("accounts.User", null=True, on_delete=models.PROTECT)  # null only for system events; required for user disable/edit
    action = models.CharField(max_length=16)          # "create" | "disable" | "enable" | "edit"
    target_type = models.CharField(max_length=64)     # e.g. "trips.Person"
    target_id = models.BigIntegerField()
    before = models.JSONField(null=True)              # jsonb snapshot
    after = models.JSONField(null=True)
    reason = models.TextField(blank=True)             # NON-blank required for disable/edit (enforced in service)
    created_at = models.DateTimeField(auto_now_add=True)
    # FUTURE (deferred): prev_hash = models.CharField(..., null=True)  — design row shape now (PITFALLS Pitfall 9)

    objects = AppendOnlyManager()

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise IntegrityError("AuditLogEntry is append-only; updates are forbidden (CC-36).")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise IntegrityError("AuditLogEntry is append-only; deletes are forbidden (CC-36).")
```
```python
# backend/apps/audit/services.py
@transaction.atomic
def write_audit(*, trip, actor, action, target, before, after, reason=""):
    if action in ("disable", "edit") and (actor is None or not reason.strip()):
        raise DomainValidationError("AUDIT_ACTOR_REASON_REQUIRED", "actor and reason are required")
    return AuditLogEntry.objects.create(
        trip=trip, actor=actor, action=action,
        target_type=f"{target._meta.label_lower}", target_id=target.pk,
        before=before, after=after, reason=reason,
    )

@transaction.atomic
def disable(obj, *, actor, reason):
    if not reason or not reason.strip():
        raise DomainValidationError("REASON_REQUIRED", "A reason is required to disable a row.")
    before = serialize_snapshot(obj)              # plain dict for jsonb
    obj.status = obj.Status.DISABLED
    obj.save(update_fields=["status"])
    write_audit(trip=obj.trip, actor=actor, action="disable",
                target=obj, before=before, after=serialize_snapshot(obj), reason=reason)
    return obj
```
**Notes:**
- `disable()` and `write_audit()` are the reusable primitives Phase 3 endpoints call. The user-facing disable *endpoint* is Phase 3 (AUDIT-01/02); only these primitives land here.
- Overriding `save()`/`delete()` is the app-layer append-only guard. The model-manager + the absence of any update/delete code path is the v1 enforcement (DB triggers deferred).
- `actor` is nullable at the DB level (system events) but **required by the service** for `disable`/`edit` — this matches CC-36 ("nullable actor/reason is the bug" means the *write path* must enforce it, which the service does).

### Anti-Patterns to Avoid
- **Modeling "Couple" as an entity** — use generic `Person.settled_by` (ARCHITECTURE Anti-Pattern 4). Already designed.
- **Writing audit via Django signals** — can't carry actor/reason reliably; locked to explicit service calls.
- **`get_queryset` returning `.all()` on domain viewsets** — the IDOR hole. Always scope by membership.
- **Setting `AUTH_USER_MODEL` after migrations exist** — make it the very first migration.
- **Putting any money math or `float()` in serializers/views** — money stays in `domain/`; conversion only via `domain.money.to_minor/from_minor`.
- **Hard-coding `decimal_places=2` reasoning into the domain seam** — Trip carries currency + scale; conversion uses the explicit exponent arg.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| JWT issuance + httpOnly cookie + CSRF for cookie auth | Custom SimpleJWT views + manual `set_cookie` | dj-rest-auth `LoginView`/`LogoutView` + `JWTCookieAuthentication` | dj-rest-auth already deletes cookies on logout, blacklists refresh, and runs the CSRF check; rolling it invites cookie/CSRF bugs. |
| Email/password registration | Custom register endpoint | dj-rest-auth registration + allauth | allauth owns email normalization, duplicate detection, optional verification. |
| Password hashing / validators | Anything | Django's built-in `set_password` + `AUTH_PASSWORD_VALIDATORS` | Argon2/PBKDF2 handled; never store/compare plaintext. |
| Env config parsing | `os.environ` + manual casts | django-environ (`env.db()`, `env.bool()`) | Typed parsing of `DATABASE_URL`, bools, lists; fewer footguns. |
| Soft-delete "hide disabled" everywhere | `filter(status='active')` scattered in every view | `SoftDeleteModel.objects` default manager | One place; impossible to forget the flag (the classic soft-delete bug). |
| Money decimal↔cents | `int(amount*100)` / `÷100` | `domain.money.to_minor/from_minor(exponent)` | Scale-agnostic, ROUND_HALF_UP-pinned, no float — already proven in Phase 1. |

**Key insight:** Phase 2 is mostly *wiring proven libraries correctly*, not building algorithms. The only genuinely custom code is the trip-scope mixin, the soft-delete/audit primitives, and the overlay validation — all thin. The money engine is done; do not re-implement any of it in Django.

## Common Pitfalls

### Pitfall 1: Stale allauth settings (deprecated in 65.x)
**What goes wrong:** Plans copy `ACCOUNT_AUTHENTICATION_METHOD = "email"`, `ACCOUNT_EMAIL_REQUIRED = True`, `ACCOUNT_USERNAME_REQUIRED = False` from older tutorials. allauth 65.x has **deprecated** all three.
**Why it happens:** Training data and most blog posts predate the rename.
**How to avoid:** Use the new names (verified from installed `allauth/account/app_settings.py` 65.18.0):
```python
ACCOUNT_LOGIN_METHODS = {"email"}                 # replaces ACCOUNT_AUTHENTICATION_METHOD
ACCOUNT_SIGNUP_FIELDS = ["email*", "password1*", "password2*"]  # replaces EMAIL_REQUIRED/USERNAME_REQUIRED; "*" = required
ACCOUNT_USER_MODEL_USERNAME_FIELD = None          # custom user has no username
ACCOUNT_EMAIL_VERIFICATION = "none"               # or "optional" — v1 keeps it simple
```
**Warning signs:** Deprecation warnings on startup; registration accepting/expecting a username.

### Pitfall 2: AUTH_USER_MODEL set too late
**What goes wrong:** A migration runs against the default `auth.User`, then switching `AUTH_USER_MODEL` forces a destructive reset.
**How to avoid:** Custom `User` + `AUTH_USER_MODEL = "accounts.User"` exist *before* `makemigrations` is ever run. accounts must be the first app with an initial migration. Verify with a fresh DB.
**Warning signs:** `InconsistentMigrationHistory`; FK to `auth.User` anywhere.

### Pitfall 3: IDOR via unscoped list endpoints
**What goes wrong:** `permission_classes=[IsTripMember]` on a list view does nothing — DRF doesn't run object perms on lists — so `get_queryset().all()` leaks every trip.
**How to avoid:** `TripScopedQuerysetMixin` on every domain viewset (Pattern 3). Test: a non-member gets `[]` on list and 404 on detail.
**Warning signs:** A list test returning another user's trip; `.all()` in `get_queryset`.

### Pitfall 4: CSRF mismatch on cookie JWT
**What goes wrong:** With cookie-delivered JWT, unsafe methods need CSRF protection; misconfiguring `JWT_AUTH_COOKIE_USE_CSRF` vs the SPA's CSRF header causes 403s or, worse, an open CSRF hole.
**How to avoid (verified defaults):** `JWT_AUTH_HTTPONLY=True` (default), set `JWT_AUTH_COOKIE_USE_CSRF=True` so `JWTCookieAuthentication.enforce_csrf` runs on cookie-authenticated unsafe requests; the SPA (Phase 5) sends the `X-CSRFToken` header from the `csrftoken` cookie. `SESSION_LOGIN=False` for the API (keep SessionAuthentication only for admin). Document the cookie names explicitly (`JWT_AUTH_COOKIE="tbp-access"`, `JWT_AUTH_REFRESH_COOKIE="tbp-refresh"`).
**Warning signs:** SPA POSTs 403 with "CSRF Failed"; or unsafe requests succeed cross-origin without a CSRF token.

### Pitfall 5: Logout doesn't actually invalidate the refresh token
**What goes wrong:** Logout clears the cookie but the refresh token still works until expiry.
**How to avoid:** Install `rest_framework_simplejwt.token_blacklist` in `INSTALLED_APPS`, set `SIMPLE_JWT = {"ROTATE_REFRESH_TOKENS": True, "BLACKLIST_AFTER_ROTATION": True}`, and run its migration. dj-rest-auth's `LogoutView` (POST) blacklists the refresh and deletes both cookies when `USE_JWT=True`.
**Warning signs:** A blacklisted/old refresh token still mints access tokens after logout.

### Pitfall 6: psycopg3 ENGINE / jsonb expectations
**What goes wrong:** Using `django.db.backends.postgresql_psycopg2` or assuming a separate jsonb backend.
**How to avoid:** `ENGINE = "django.db.backends.postgresql"` (psycopg3 is auto-detected by Django 5.2). `models.JSONField` maps to native `jsonb` on Postgres — exactly what `AuditLogEntry.before/after` need. No extra package.
**Warning signs:** ImportError for psycopg2; JSONField stored as text.

### Pitfall 7: import-linter contract breaks silently
**What goes wrong:** A backend module gets accidentally imported by `domain/` (e.g., a stray test helper), or someone adds `backend` to the contract's root and Django imports trip the forbidden check.
**How to avoid:** Keep `.importlinter` rooted on `domain` only; run `lint-imports` as a phase gate after `backend/` lands. The contract should still report `domain purity` KEPT.
**Warning signs:** `lint-imports` BROKEN; any `from backend` inside `domain/`.

## Code Examples

### Verified REST_AUTH / SIMPLE_JWT / allauth settings block
```python
# backend/config/settings/base.py
# Sources: dj_rest_auth 7.2.0 app_settings.py + allauth 65.18.0 account/app_settings.py
#          (introspected from installed sources, 2026-05-30)  [VERIFIED: installed package source]

INSTALLED_APPS = [
    "django.contrib.admin", "django.contrib.auth", "django.contrib.contenttypes",
    "django.contrib.sessions", "django.contrib.messages", "django.contrib.staticfiles",
    "rest_framework",
    "rest_framework.authtoken",                 # dj-rest-auth dependency
    "rest_framework_simplejwt.token_blacklist", # real logout (Pitfall 5)
    "dj_rest_auth",
    "dj_rest_auth.registration",
    "allauth", "allauth.account",
    "corsheaders",
    "drf_spectacular",
    # local apps
    "apps.common", "apps.accounts", "apps.trips", "apps.audit",
]

AUTH_USER_MODEL = "accounts.User"
SITE_ID = 1                                     # allauth requires django.contrib.sites if used

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "dj_rest_auth.jwt_auth.JWTCookieAuthentication",   # cookie (web)
        "rest_framework_simplejwt.authentication.JWTAuthentication",  # header (bot/mobile)
        "rest_framework.authentication.SessionAuthentication",        # admin only
    ),
    "DEFAULT_PERMISSION_CLASSES": ("rest_framework.permissions.IsAuthenticated",),
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "COERCE_DECIMAL_TO_STRING": True,           # money as strings on the wire (PITFALLS Pitfall 1)
}

REST_AUTH = {
    "USE_JWT": True,
    "JWT_AUTH_COOKIE": "tbp-access",
    "JWT_AUTH_REFRESH_COOKIE": "tbp-refresh",
    "JWT_AUTH_HTTPONLY": True,                  # default True in 7.2.0; explicit for clarity
    "JWT_AUTH_SAMESITE": "Lax",
    "JWT_AUTH_SECURE": env.bool("JWT_COOKIE_SECURE", default=True),  # False in dev over http
    "JWT_AUTH_COOKIE_USE_CSRF": True,           # enforce CSRF on cookie-authed unsafe requests
    "SESSION_LOGIN": False,                     # API is token-only; admin keeps its own session
    "REGISTER_SERIALIZER": "apps.accounts.serializers.RegisterSerializer",  # email-only override
    "USER_DETAILS_SERIALIZER": "apps.accounts.serializers.UserDetailsSerializer",
}

from datetime import timedelta
SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=15),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
}

# allauth 65.x — NEW setting names (Pitfall 1)
ACCOUNT_LOGIN_METHODS = {"email"}
ACCOUNT_SIGNUP_FIELDS = ["email*", "password1*", "password2*"]
ACCOUNT_USER_MODEL_USERNAME_FIELD = None
ACCOUNT_EMAIL_VERIFICATION = "none"

AUTHENTICATION_BACKENDS = [
    "django.contrib.auth.backends.ModelBackend",
    "allauth.account.auth_backends.AuthenticationBackend",
]
```

### URLs
```python
# backend/config/urls.py
urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/", include("dj_rest_auth.urls")),                    # login, logout, user, token refresh
    path("api/auth/registration/", include("dj_rest_auth.registration.urls")),
    path("api/", include("apps.trips.urls")),                          # routers: trips, persons, members, categories
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
]
```

### Docker entrypoint (migrate-on-start)
```bash
#!/usr/bin/env sh
# docker/entrypoint.sh
set -e
python manage.py migrate --noinput
exec gunicorn config.wsgi:application --bind 0.0.0.0:8000 --workers 3
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| `ACCOUNT_AUTHENTICATION_METHOD="email"` + `ACCOUNT_EMAIL_REQUIRED` + `ACCOUNT_USERNAME_REQUIRED` | `ACCOUNT_LOGIN_METHODS={"email"}` + `ACCOUNT_SIGNUP_FIELDS=[...]` | allauth ~64/65 | Stale config emits deprecation warnings; plans must use new names. |
| `django.db.backends.postgresql_psycopg2` + psycopg2 | `django.db.backends.postgresql` + psycopg3 | Django 4.2+/5.x | Single backend string; psycopg3 auto-detected. |
| JWT in localStorage | httpOnly cookie JWT (dj-rest-auth) | — (security best practice) | Immune to XSS token theft; CSRF handled by `JWT_AUTH_COOKIE_USE_CSRF`. |
| Audit via signals | Explicit service-layer audit writes | project decision | Captures actor + reason per operation. |

**Deprecated/outdated:**
- `django-rest-auth` (original) → `dj-rest-auth` fork. Already locked.
- `AbstractUser` with blanked username for email login → `AbstractBaseUser` for fresh projects.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `postgres:16` is the intended image tag (CONTEXT says "Postgres 16") | Standard Stack / Docker | Low — pin a specific minor (`postgres:16.4`) at compose time for reproducibility. |
| A2 | Python `3.13-slim` image works with all pinned deps (all advertise 3.10–3.14) | Docker | Low — verify image builds in the docker smoke test; fall back to `3.12-slim` if any wheel lags. |
| A3 | `ACCOUNT_EMAIL_VERIFICATION="none"` is acceptable for v1 (no SMTP) | Auth Config | Low — CONTEXT keeps invitation light; switch to "optional" + console email backend if desired. Confirm with user. |
| A4 | Single-level `settled_by` (no chains) is enforced app-side; DB CHECK across FK trips is impractical | Pattern 2 | Medium — if stronger DB guarantees are wanted, a deferred trigger is needed (deferred to public release alongside audit triggers). |
| A5 | gunicorn in the container is wanted for v1 (vs `runserver`) | Docker | Low — `runserver` is simpler for pure local dev; gunicorn matches the future VPS. Either is fine. |
| A6 | `SITE_ID=1` + `django.contrib.sites` only needed if allauth requires it for the chosen flows | Auth Config | Low — recent allauth can run without sites for email-only; verify at implementation, add if `makemigrations`/startup demands it. |

## Open Questions

1. **Should email verification be on for v1?**
   - What we know: CONTEXT keeps invitation/membership light; no SMTP configured.
   - What's unclear: whether registration should require a verified email.
   - Recommendation: `ACCOUNT_EMAIL_VERIFICATION="none"` for v1 (or `"optional"` with Django console email backend in dev). Confirm in discuss/plan.

2. **DB-level append-only hardening timing.**
   - What we know: locked to app-layer append-only for v1; DB triggers deferred to public release.
   - What's unclear: whether to add a `prev_hash` column now (cheap) for forward-compat.
   - Recommendation: add the nullable `prev_hash` column shape now (no population), per PITFALLS Pitfall 9, so the future hash chain is a non-breaking change. Flagged as discretion.

3. **Where does the `PayerOverlay` snapshot live?**
   - What we know: TRIP-03/CC-23 require historical balances frozen against overlay edits; the engine reads only the passed snapshot.
   - What's unclear: the snapshot is an Expense field — that's Phase 3, not Phase 2.
   - Recommendation: Phase 2 models the *live* overlay on `Person.settled_by` only; the planner must not bind historical state to it. The snapshot column is a Phase 3 concern. Documented as a seam.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Python (local) | tests, migrations | ✓ | 3.11.9 (target 3.13 in image) | — |
| Django + DRF + auth stack | all backend code | ✓ (installed during research) | Django 5.2.6 local; pin ~5.2 | — |
| psycopg3 | DB driver | ✓ | 3.3.4 | — |
| PostgreSQL 16 | datastore | ✗ locally | — | Runs in Docker `db` service; local tests can use the Docker DB or a local Postgres. SQLite is NOT a valid fallback (jsonb + constraints differ). |
| Docker / docker-compose | DEL-01 | ? (not probed; Windows host) | — | Required for DEL-01; if absent, install Docker Desktop. No code fallback — DEL-01 is a Docker requirement. |

**Missing dependencies with no fallback:**
- Docker (for DEL-01) and a running Postgres 16. Tests that hit the DB require Postgres; the planner should make the docker-compose `db` service the test DB target, or document a locally-installed Postgres 16.

**Missing dependencies with fallback:**
- None that preserve correctness — do NOT substitute SQLite for the audit `jsonb` / constraint tests.

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Framework | pytest 9.0.x + pytest-django 4.12.0 + factory_boy 3.3.3 |
| Config file | `pyproject.toml` `[tool.pytest.ini_options]` — add `DJANGO_SETTINGS_MODULE = "config.settings.dev"` and a backend testpath; keep the existing domain testpath. **See Wave 0.** |
| Quick run command | `pytest tests/backend -x -q` (needs Postgres; use `--reuse-db`) |
| Full suite command | `pytest -q` (domain pure tests + backend DB tests) |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| AUTH-01 | Register with email/password creates a User | integration (APIClient) | `pytest tests/backend/test_auth.py::test_register_email_creates_user -x` | ❌ Wave 0 |
| AUTH-02 | Login sets httpOnly access+refresh cookies; authed request succeeds | integration | `pytest tests/backend/test_auth.py::test_login_sets_httponly_cookies -x` | ❌ Wave 0 |
| AUTH-02 | Cookie is httpOnly + correct samesite/secure flags | integration | `pytest tests/backend/test_auth.py::test_cookie_flags -x` | ❌ Wave 0 |
| AUTH-03 | Logout clears cookies and blacklists refresh (old refresh fails) | integration | `pytest tests/backend/test_auth.py::test_logout_blacklists_refresh -x` | ❌ Wave 0 |
| AUTH-04 / TRIP-04 | Non-member gets `[]` on list and 404 on detail of another trip | integration | `pytest tests/backend/test_isolation.py::test_nonmember_cannot_access_trip -x` | ❌ Wave 0 |
| AUTH-04 | Unauthenticated request is 401 | integration | `pytest tests/backend/test_isolation.py::test_unauthenticated_401 -x` | ❌ Wave 0 |
| TRIP-01 | Create trip with name + default-EUR currency | integration | `pytest tests/backend/test_trips.py::test_create_trip_default_eur -x` | ❌ Wave 0 |
| TRIP-03 | Changing Person.settled_by does not require/alter recorded data (model-level) | unit (model) | `pytest tests/backend/test_overlay.py::test_settled_by_reconfig_is_free -x` | ❌ Wave 0 |
| MEMBER-01 | Person.user nullable — managed person with no login | unit (model) | `pytest tests/backend/test_persons.py::test_managed_person_no_user -x` | ❌ Wave 0 |
| MEMBER-03 | settled_by defaults to self (null) and resolves to self | unit (model) | `pytest tests/backend/test_overlay.py::test_settled_by_default_self -x` | ❌ Wave 0 |
| MEMBER-03 | settled_by must be same-trip; cross-trip rejected | unit (model.clean) | `pytest tests/backend/test_overlay.py::test_settled_by_same_trip_only -x` | ❌ Wave 0 |
| MEMBER-03 | No chains — payer must be self-settling (single-level) | unit | `pytest tests/backend/test_overlay.py::test_no_settled_by_chains -x` | ❌ Wave 0 |
| MEMBER-04 | Arbitrary 1-payer+N-dependents overlay (e.g., family of 4) is valid | unit | `pytest tests/backend/test_overlay.py::test_family_of_four_overlay -x` | ❌ Wave 0 |
| AUDIT-03 | disable() flips status and writes an audit entry with actor+reason | unit (service) | `pytest tests/backend/test_audit.py::test_disable_writes_audit -x` | ❌ Wave 0 |
| AUDIT-03 | disable() without reason is rejected | unit | `pytest tests/backend/test_audit.py::test_disable_requires_reason -x` | ❌ Wave 0 |
| AUDIT-03 (CC-36) | AuditLogEntry.save() on existing pk raises; delete() raises | unit | `pytest tests/backend/test_audit.py::test_audit_append_only -x` | ❌ Wave 0 |
| DEL-01 soft-delete | Default manager hides disabled rows; all_objects shows them | unit (manager) | `pytest tests/backend/test_softdelete.py::test_default_manager_hides_disabled -x` | ❌ Wave 0 |
| DEL-01 | Migrations apply cleanly on a fresh DB | integration | `python manage.py migrate --check` / `pytest --create-db` smoke | ❌ Wave 0 |
| DEL-01 | docker-compose up brings web healthy after migrate | smoke (manual/CI) | `docker compose up -d && docker compose exec web python manage.py migrate --check` | ❌ Wave 0 (note: documented smoke, not a pytest) |
| purity | import-linter still KEPT after backend/ exists | gate | `lint-imports` | ✅ (`.importlinter` exists) |

### Sampling Rate
- **Per task commit:** `pytest tests/backend -x -q --reuse-db` (fast; reuses the test DB) + `lint-imports`.
- **Per wave merge:** `pytest -q` (full: domain + backend) and `python manage.py migrate --check`.
- **Phase gate:** Full suite green + `lint-imports` KEPT + a docker-compose smoke (web reaches healthy after migrate) before `/gsd-verify-work`.

### Wave 0 Gaps
- [ ] `pyproject.toml` — add `DJANGO_SETTINGS_MODULE`, backend testpath, and `pythonpath = ["backend"]` so `config`/`apps` import in tests.
- [ ] `tests/backend/conftest.py` — `api_client` fixture, `authenticated_client` fixture, factory fixtures.
- [ ] `tests/backend/factories.py` — `UserFactory`, `TripFactory`, `MembershipFactory`, `PersonFactory`, `CategoryFactory` (factory_boy).
- [ ] `tests/backend/test_auth.py`, `test_isolation.py`, `test_trips.py`, `test_overlay.py`, `test_persons.py`, `test_audit.py`, `test_softdelete.py` — covers AUTH/TRIP/MEMBER/AUDIT/DEL.
- [ ] Postgres availability for the test DB (Docker `db` service or local PG16).
- [ ] factory_boy install (already verified `[OK]`); pytest-django already present.

## Security Domain

> `security_enforcement: true`, `security_asvs_level: 1`, `security_block_on: high` (config.json). This phase introduces authentication and access control — security is central.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes | Django password hashing (`set_password` + `AUTH_PASSWORD_VALIDATORS`); allauth registration; SimpleJWT short access + rotating refresh + blacklist on logout. |
| V3 Session Management | yes | httpOnly JWT cookies (`JWT_AUTH_HTTPONLY=True`), `SameSite=Lax`, `Secure` in prod; refresh rotation + blacklist (real logout). |
| V4 Access Control | yes | `TripScopedQuerysetMixin` (queryset scoping — the IDOR fix that covers list views) + `IsTripMember` object permission + `IsAuthenticated` default. |
| V5 Input Validation | yes | DRF serializers validate all input; `Person.clean()` validates overlay (same-trip, no chains); reason required for disable. |
| V6 Cryptography | partial | No hand-rolled crypto. JWT signing handled by SimpleJWT (HS256 with `SECRET_KEY` from env). `SECRET_KEY` never committed (django-environ). Audit hash-chain (HMAC/SHA-256) deferred to public release. |
| V7 Error/Logging | partial | Append-only `AuditLogEntry` is the security-relevant log (actor, action, reason, timestamps). |

### Known Threat Patterns for Django/DRF + cookie JWT

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| IDOR / cross-trip data access via list endpoints | Information Disclosure / Elevation | Scope `get_queryset()` by membership (object perms don't cover lists); non-member → `[]`/404. |
| IDOR on detail/write when `get_object()` overridden | Elevation | Call `self.check_object_permissions(request, obj)` explicitly (DRF #5232); prefer scoped queryset. |
| XSS token theft | Information Disclosure | httpOnly cookie JWT — token unreadable by JS. No localStorage tokens. |
| CSRF on cookie-authed unsafe requests | Tampering | `JWT_AUTH_COOKIE_USE_CSRF=True` + SPA `X-CSRFToken` header; `SameSite=Lax`. |
| Refresh token replay after logout | Spoofing | `token_blacklist` app + rotation + blacklist-after-rotation; logout blacklists refresh. |
| Audit tampering | Repudiation / Tampering | App-layer append-only (manager + `save`/`delete` guards, no update/delete path); DB trigger + hash chain deferred. |
| SQL injection | Tampering | Django ORM parameterizes; no raw SQL in this phase. |
| Secret leakage | Information Disclosure | `SECRET_KEY`/DB creds from env via django-environ; `.env` gitignored; `.env.example` only. |
| Mass assignment via serializer | Tampering | Explicit serializer `fields`; never `fields = "__all__"` on models with `trip`/`status`/`created_by`. |

## Sources

### Primary (HIGH confidence)
- Installed `dj_rest_auth/app_settings.py` + `jwt_auth.py` + `views.py` (v7.2.0) — verified JWT cookie keys, defaults (`JWT_AUTH_HTTPONLY=True`, `SESSION_LOGIN=True` default, `JWT_AUTH_COOKIE_USE_CSRF=False` default), `JWTCookieAuthentication.enforce_csrf`, logout blacklist path. Introspected 2026-05-30.
- Installed `allauth/account/app_settings.py` (v65.18.0) — verified `ACCOUNT_LOGIN_METHODS`/`ACCOUNT_SIGNUP_FIELDS` supersede deprecated `ACCOUNT_AUTHENTICATION_METHOD`/`EMAIL_REQUIRED`/`USERNAME_REQUIRED`. Introspected 2026-05-30.
- PyPI via `pip index versions` (2026-05-30): Django 5.2.14 (5.2 LTS), DRF 3.17.1, psycopg 3.3.4, dj-rest-auth 7.2.0, simplejwt 5.5.1, allauth 65.18.0, drf-spectacular 0.29.0, django-cors-headers 4.9.0, django-environ 0.13.0, Pillow 12.2.0, gunicorn 26.0.0, whitenoise 6.12.0, pytest 9.0.3, pytest-django 4.12.0, factory_boy 3.3.3.
- slopcheck 0.6.1 `install` scan — all 14 backend packages `[OK]` on PyPI (2026-05-30).
- Repo files: `.importlinter`, `domain/__init__.py`, `domain/types.py`, `domain/money.py`, `domain/rollup.py`, `pyproject.toml`, `requirements-dev.txt` — the existing seam and purity contract.
- Project research: `.planning/research/{STACK,ARCHITECTURE,PITFALLS,CORNER-CASES}.md` (HIGH — project source of truth; versions there verified above).

### Secondary (MEDIUM confidence)
- Django 5.2 custom-user docs (`AbstractBaseUser` full example, `AUTH_USER_MODEL` timing) — `[CITED: docs.djangoproject.com/en/5.2/topics/auth/customizing/]` (pattern is stable across 4.x/5.x).
- DRF permissions behavior (object perms not applied to list views; `check_object_permissions` when overriding `get_object`) — DRF docs + issue #5232, via PITFALLS.md (HIGH there).

### Tertiary (LOW confidence)
- `postgres:16` / `python:3.13-slim` exact tags — image availability assumed, to confirm at compose time (Assumptions A1/A2).

## Metadata

**Confidence breakdown:**
- Standard stack + versions: HIGH — verified on PyPI + slopcheck on research date.
- Auth config (REST_AUTH/SIMPLE_JWT/allauth): HIGH — introspected from installed package sources, not training data; the allauth-65 deprecation is the key correction.
- Data model + soft-delete + audit patterns: HIGH — derived from locked CONTEXT + the existing `domain/` contract + Django docs.
- IDOR / trip-scope pattern: HIGH — verified DRF behavior (PITFALLS Pitfall 10).
- Docker topology: MEDIUM — standard pattern; image tags assumed, smoke-test at execution.

**Research date:** 2026-05-30
**Valid until:** ~2026-06-29 (30 days; stable LTS stack — re-verify allauth/dj-rest-auth minor bumps if planning slips).
