---
phase: 02-persistence-accounts-audit-foundation
verified: 2026-05-30T00:00:00Z
status: human_needed
score: 12/12 must-haves verified
overrides_applied: 0
human_verification:
  - test: "Run `docker compose up -d`, wait for db healthcheck to pass, then `docker compose exec web python manage.py migrate --check` (expect No changes detected) and open http://localhost:8000/api/schema/ in a browser"
    expected: "Migration check reports no changes; /api/schema/ returns HTTP 200 with the OpenAPI schema JSON"
    why_human: "Docker daemon is absent on the dev Windows host; `docker compose config` syntax is verified (exit 0) and the Dockerfile/entrypoint are present, but a live stack boot cannot be automated here"
---

# Phase 2: Persistence, Accounts & Audit Foundation — Verification Report

**Phase Goal:** Durable, accountable storage + identity — Django models (custom email User, Trip, Membership, Person + settled_by overlay, Category, append-only AuditLogEntry), soft-delete managers, JWT cookie auth, trip-scoped access control, Docker Compose (web + Postgres 16).
**Verified:** 2026-05-30
**Status:** human_needed (all automated gates PASS; one manual Docker smoke outstanding)
**Re-verification:** No — initial verification

---

## Gate Results (Automated)

All four mandatory gates ran on Python 3.11.9, sqlite-fast (Postgres daemon not available locally):

| Gate | Command | Result |
|------|---------|--------|
| Full test suite | `python -m pytest tests -m "not postgres" -q` | **313 passed, 1 deselected** (exit 0) |
| Domain purity | `python -m importlinter` | **1 kept, 0 broken** — "domain purity KEPT" (exit 0) |
| No pending migrations | `cd backend && python manage.py makemigrations --check` | **"No changes detected"** (exit 0) |
| Compose syntax | `docker compose config` | **Valid** — both services parsed, exit 0 |

The 1 deselected test is `test_audit_before_after_jsonb`, correctly marked `@pytest.mark.postgres` per the planning DB strategy (JSONB round-trip fidelity deferred to CI/Postgres).

---

## Observable Truths

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | Custom email User (no username, USERNAME_FIELD=email) migrated as accounts 0001_initial; AUTH_USER_MODEL set before first migration | VERIFIED | `backend/apps/accounts/models.py` has `USERNAME_FIELD = "email"`, no username field; `0001_initial.py` `migrations.CreateModel` for User; `settings/base.py:111` `AUTH_USER_MODEL = "accounts.User"` |
| 2 | SoftDeleteModel.objects returns only active rows; all_objects returns everything | VERIFIED | `common/managers.py` `SoftDeleteManager.get_queryset()` filters `status="active"`; `common/models.py` has `objects = SoftDeleteManager()` and `all_objects = models.Manager()`; `test_softdelete.py` exercises both paths |
| 3 | Trip/Membership/Person/Category exist, are trip-scoped, soft-deletable; migrations clean | VERIFIED | `trips/models.py` — Trip, Membership, Person, Category all present; Trip/Person subclass SoftDeleteModel; migrations `0001_initial` for trips and audit; `makemigrations --check` exits 0 |
| 4 | Person.user is nullable (managed person with no login) — MEMBER-01 | VERIFIED | `trips/models.py:88-94` `user = ForeignKey(null=True, blank=True, on_delete=SET_NULL)` |
| 5 | Person.settled_by defaults to null (self-settling); validate_overlay rejects cross-trip payer and chains; reconfig is free (TRIP-03) | VERIFIED | `trips/services.py:24-55` `validate_overlay()` checks same-trip and single-level; `test_overlay.py` + `test_person_write_api.py` exercise all paths including API write path (CR-01 fix); `test_settled_by_reconfig_is_free` in test_overlay.py |
| 6 | POST /api/persons/ binds trip server-side, is membership-scoped; no more HTTP 500 on missing trip (CR-02) | VERIFIED | `views.py:74-102` `_scoped_trip()` uses `get_object_or_404(Trip.objects.filter(memberships__user=self.request.user))`; `perform_create` binds trip; `test_person_write_api.py` tests: member 201, non-member 404, missing trip 404 not 500 |
| 7 | PersonSerializer.validate() enforces overlay (same-trip + single-level) on API write path (CR-01) | VERIFIED | `trips/serializers.py:109-141` `validate()` builds a transient probe Person and runs `validate_overlay()`; maps `DomainValidationError` to DRF 400; `test_person_write_api.py` proves cross-trip 400, chain 400, self-pointer 400, valid payer 201/200 |
| 8 | AuditLogEntry is append-only — save() on existing pk raises IntegrityError; delete() raises IntegrityError | VERIFIED | `audit/models.py:67-77` overrides both methods to raise `IntegrityError`; `test_audit.py:test_audit_append_only_save_raises` and `test_audit_append_only_delete_raises` pass |
| 9 | write_audit()/disable() enforce actor+reason for accountable actions; disable() flips status and writes before/after | VERIFIED | `audit/services.py:62-114`; `test_audit.py:test_disable_flips_status_and_writes_audit`, `test_write_audit_disable_requires_actor_and_reason`, `test_disable_requires_reason` all pass |
| 10 | TripScopedQuerysetMixin scopes list views; non-member gets [] on list and 404 on detail; unauthenticated gets 401 (AUTH-04, IDOR) | VERIFIED | `common/mixins.py:23-25` filters `{self.trip_lookup: self.request.user}`; `views.py` uses it on both TripViewSet and PersonViewSet; `test_isolation.py` proves: non-member [] on trips list, [] on persons list, 404 on details, writes blocked, 401 unauthenticated |
| 11 | Cookie-JWT auth: register, login sets httpOnly tbp-access/tbp-refresh, logout clears+blacklists, session survives refresh | VERIFIED | `accounts/serializers.py` RegisterSerializer + UserDetailsSerializer; `settings/base.py:138-149` REST_AUTH block with `JWT_AUTH_HTTPONLY=True`, `JWT_AUTH_SAMESITE="Lax"`, `ROTATE_REFRESH_TOKENS=True`, `BLACKLIST_AFTER_ROTATION=True`; `test_auth.py` all 8 tests pass including blacklist proof |
| 12 | docker compose config is valid (web py3.13-slim + db postgres:16.4, migrate-on-start, healthcheck, named volume) | VERIFIED | `docker-compose.yml` parses cleanly; `docker compose config` exit 0; Dockerfile uses `python:3.13-slim`; `entrypoint.sh` runs `migrate --noinput` then gunicorn |

**Score:** 12/12 truths verified

---

## Required Artifacts

| Artifact | Status | Notes |
|----------|--------|-------|
| `backend/apps/accounts/models.py` | VERIFIED | Custom User, USERNAME_FIELD=email, no username, 29 lines |
| `backend/apps/accounts/migrations/0001_initial.py` | VERIFIED | CreateModel User, dependency on auth.0012 |
| `backend/apps/common/models.py` | VERIFIED | SoftDeleteModel abstract with Status choices, dual managers |
| `backend/apps/common/managers.py` | VERIFIED | SoftDeleteManager filters `status="active"` |
| `backend/apps/common/mixins.py` | VERIFIED | TripScopedQuerysetMixin with trip_lookup, get_queryset |
| `backend/apps/common/permissions.py` | VERIFIED | IsTripMember with has_object_permission, lazy model import |
| `backend/config/settings/base.py` | VERIFIED | AUTH_USER_MODEL, allauth-65 keys, REST_AUTH, SIMPLE_JWT, 201 lines |
| `backend/apps/trips/models.py` | VERIFIED | Trip, Membership, Person (settled_by), Category, 150 lines |
| `backend/apps/trips/services.py` | VERIFIED | validate_overlay + create_trip atomic |
| `backend/apps/trips/views.py` | VERIFIED | TripViewSet + PersonViewSet with TripScopedQuerysetMixin + IsTripMember |
| `backend/apps/trips/serializers.py` | VERIFIED | TripSerializer + PersonSerializer with overlay validate() guard |
| `backend/apps/audit/models.py` | VERIFIED | AuditLogEntry append-only save/delete override, JSONField |
| `backend/apps/audit/services.py` | VERIFIED | write_audit + disable with atomic + DomainValidationError |
| `backend/apps/audit/migrations/0001_initial.py` | VERIFIED | JSONField present |
| `docker-compose.yml` | VERIFIED | postgres:16.4, web, healthcheck, named volume, env_file |
| `docker/Dockerfile` | VERIFIED | python:3.13-slim |
| `docker/entrypoint.sh` | VERIFIED | migrate --noinput then gunicorn |
| `tests/backend/conftest.py` | VERIFIED | api_client, user, authenticated_client fixtures |
| `tests/backend/factories.py` | VERIFIED | UserFactory |
| `tests/backend/test_isolation.py` | VERIFIED | IDOR matrix, 7 tests, all pass |
| `tests/backend/test_person_write_api.py` | VERIFIED | CR-01/CR-02 regression matrix, 14 tests, all pass |
| `tests/backend/test_auth.py` | VERIFIED | 8 auth tests including blacklist proof |
| `tests/backend/test_permissions.py` | VERIFIED | IsTripMember unit tests |
| `pyproject.toml` | VERIFIED | DJANGO_SETTINGS_MODULE, pythonpath=["backend"] |

---

## Key Link Verification

| From | To | Via | Status |
|------|----|-----|--------|
| `settings/base.py` | `accounts.User` | `AUTH_USER_MODEL = "accounts.User"` (line 111) | WIRED |
| `common/managers.py` | status field | `filter(status=ACTIVE_STATUS)` with `ACTIVE_STATUS = "active"` | WIRED |
| `pyproject.toml` | `config.settings.dev` | `DJANGO_SETTINGS_MODULE = "config.settings.dev"` | WIRED |
| `trips/views.py` | `TripScopedQuerysetMixin` | Mixin in both TripViewSet and PersonViewSet class inheritance | WIRED |
| `trips/views.py` | `IsTripMember` | `permission_classes = [IsAuthenticated, IsTripMember]` on both viewsets | WIRED |
| `config/urls.py` | `apps.trips.urls` | `path("api/", include("apps.trips.urls"))` | WIRED |
| `config/urls.py` | `dj_rest_auth.urls` | `path("api/auth/", include("apps.accounts.urls"))` | WIRED |
| `settings/base.py` | `RegisterSerializer` | `REST_AUTH["REGISTER_SERIALIZER"] = "apps.accounts.serializers.RegisterSerializer"` | WIRED |
| `trips/serializers.py` | `validate_overlay` | `from .services import validate_overlay` used in `PersonSerializer.validate()` | WIRED |
| `audit/services.py` | `AuditLogEntry.objects.create` | Direct call in `write_audit()`; `disable()` calls `write_audit()` | WIRED |
| `trips/models.py` | `SoftDeleteModel` | `class Trip(SoftDeleteModel)`, `class Person(SoftDeleteModel)`, `class Category(SoftDeleteModel)` | WIRED |
| `trips/models.py` | `settings.AUTH_USER_MODEL` | Membership.user, Person.user, Trip.created_by all FK to `settings.AUTH_USER_MODEL` | WIRED |
| `docker-compose.yml` | `docker/entrypoint.sh` | web service `ENTRYPOINT ["/app/entrypoint.sh"]` in Dockerfile; entrypoint runs migrate+gunicorn | WIRED |

---

## Post-Review Fixes Spot-Checked

| Fix | What Was Checked | Result |
|-----|-----------------|--------|
| CR-01: PersonSerializer.validate() enforces overlay | `serializers.py:109-141` — builds transient probe, runs `validate_overlay()`, maps to DRF 400; `test_person_write_api.py` exercises cross-trip, chain, self-pointer all return 400 | CONFIRMED |
| CR-02: POST /api/persons/ binds trip server-side | `views.py:74-102` `_scoped_trip()` membership-gates trip lookup; `perform_create` binds trip; missing/foreign trip returns 404 not 500 | CONFIRMED |
| AuditLogEntry append-only | `audit/models.py:67-77` overrides save() and delete() to raise IntegrityError | CONFIRMED |
| TripScopedQuerysetMixin scopes list views | `common/mixins.py:23-25` + both viewsets mix it in; `test_isolation.py` proves [] for non-member on list | CONFIRMED |

---

## Requirements Coverage

| Requirement | Plan | Description | Status |
|-------------|------|-------------|--------|
| AUTH-01 | 02-01, 02-02 | User can register with email + password | SATISFIED |
| AUTH-02 | 02-02 | User can log in and stay logged in (httpOnly JWT cookie) | SATISFIED |
| AUTH-03 | 02-02 | User can log out | SATISFIED |
| AUTH-04 | 02-04 | Only authenticated members can view/modify trip data | SATISFIED |
| TRIP-01 | 02-03, 02-04 | User can create a trip with name + currency (default EUR) | SATISFIED |
| TRIP-03 | 02-03 | User can reconfigure overlay without altering historical expenses (live overlay only) | SATISFIED — Phase 2 models live overlay only; no per-expense snapshot exists here |
| TRIP-04 | 02-04 | User can list their trips; trips are fully isolated | SATISFIED |
| MEMBER-01 | 02-03 | Participant may link to a User or be managed/login-less | SATISFIED |
| MEMBER-03 | 02-03 | Each participant has a settled_by payer (default self), configurable per trip | SATISFIED |
| MEMBER-04 | 02-03 | Overlay supports arbitrary 1-payer+N-dependents shapes | SATISFIED |
| AUDIT-03 | 02-03 | Immutable append-only audit log (actor, timestamp, before/after, reason) | SATISFIED |
| DEL-01 | 02-04 | Backend runs via Docker Compose (web + Postgres) | PARTIALLY SATISFIED — compose file valid and syntax verified; live docker compose up smoke deferred to human verification |

---

## Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Full test suite green | `python -m pytest tests -m "not postgres" -q` | 313 passed, 1 deselected | PASS |
| Domain purity intact | `python -m importlinter` | "domain purity KEPT, 1 kept 0 broken" | PASS |
| No pending migrations | `cd backend && python manage.py makemigrations --check` | "No changes detected" | PASS |
| Compose file syntax | `docker compose config` | exit 0, both services parsed | PASS |
| No deprecated allauth keys | grep on `backend/config/settings/` | Only appears in a comment (not as a setting assignment); no active deprecated key | PASS |
| No FK to auth.User | grep on `backend/apps/` | No matches — all FKs use `settings.AUTH_USER_MODEL` | PASS |

---

## Anti-Patterns Scan

| File | Pattern | Severity | Verdict |
|------|---------|----------|---------|
| `audit/services.py:serialize_snapshot` | Coerces non-primitive values to `str()` | INFO | Accepted (deferred WR-04 from review) — no money/datetime fields in Phase 2; forward-looking concern tracked for Phase 3 |
| `settings/base.py:27` | `SECRET_KEY` dev default | INFO | Accepted (deferred IN-02 from review) — `prod.py` overrides with no-default env(); production safe |
| `requirements.txt` | DRF pin `~=3.16` lags RESEARCH `3.17` | INFO | Accepted (deferred IN-01 from review) — not a correctness bug |
| No TBD/FIXME/XXX markers | grep across all phase files | — | CLEAN |

No unresolved BLOCKER-class anti-patterns. All deferred items were explicitly accepted in 02-REVIEW.md.

---

## Human Verification Required

### 1. Docker Compose Live Smoke (DEL-01 end-to-end)

**Test:** On a host with Docker daemon running: `docker compose up -d`, wait for the `db` service healthcheck to pass (postgres:16.4 `pg_isready`), then run `docker compose exec web python manage.py migrate --check` and open `http://localhost:8000/api/schema/` in a browser.

**Expected:** `migrate --check` reports "No changes detected"; `/api/schema/` returns HTTP 200 with the OpenAPI schema JSON (drf-spectacular). No container restart loops. Gunicorn workers are serving.

**Why human:** Docker daemon is not running on this Windows 10 dev host. `docker compose config` (syntax validation) exits 0 and is verified automated. All constituent files are present and correct (Dockerfile, entrypoint.sh, docker-compose.yml with postgres:16.4, healthcheck, named volume, env_file). The only unverifiable piece is whether the image builds and the services start cleanly end-to-end — that requires a running Docker daemon.

---

## Gaps Summary

No automated gaps. The only outstanding item is the DEL-01 live smoke (Docker daemon absent on dev host), which the PLAN explicitly designates as a human-check and VALIDATION.md marks Manual-Only. This was the design intent and does not reflect a defect in the delivered artifacts.

---

_Verified: 2026-05-30_
_Verifier: Claude (gsd-verifier)_
_Gates: pytest 313 passed | importlinter KEPT | makemigrations clean | docker compose config valid_
