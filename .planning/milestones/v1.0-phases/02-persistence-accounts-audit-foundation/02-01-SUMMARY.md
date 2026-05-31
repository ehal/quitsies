---
phase: 02-persistence-accounts-audit-foundation
plan: 01
subsystem: infra
tags: [django, drf, dj-rest-auth, simplejwt, allauth, django-environ, psycopg3, pytest-django, factory_boy, import-linter]

# Dependency graph
requires:
  - phase: 01-calculation-domain-engine
    provides: "Django-free domain/ engine + .importlinter purity contract (backend/ wraps it without being imported by it)"
provides:
  - "Bootable Django backend/ project (config split settings base/dev/prod) beside the untouched domain/ engine"
  - "Custom email-login User (accounts.User, no username) migrated FIRST as accounts 0001_initial; AUTH_USER_MODEL never set late"
  - "SoftDeleteModel abstract base with dual managers (objects=active-only, all_objects=everything)"
  - "TripScopedQuerysetMixin (the IDOR fix covering list endpoints) + IsTripMember object permission"
  - "Verified REST_AUTH/SIMPLE_JWT cookie-JWT + allauth-65 settings block (no deprecated keys)"
  - "pytest-django wiring (DJANGO_SETTINGS_MODULE + pythonpath=[backend] + postgres marker) + UserFactory + api/authenticated_client fixtures"
affects: [02-02 cookie-JWT auth, 02-03 data model + audit/disable primitives, 02-04 trip-scoped viewsets + Docker, Phase 3 service layer]

# Tech tracking
tech-stack:
  added: [Django 5.2, djangorestframework 3.16, dj-rest-auth 7.2, djangorestframework-simplejwt 5.5, django-allauth 65.18, django-environ 0.13, psycopg[binary] 3.3, django-cors-headers 4.9, drf-spectacular 0.28, whitenoise 6.12, gunicorn 23.0, pytest-django 4.12, factory_boy 3.3]
  patterns: [split-settings env config, custom AbstractBaseUser email identity, soft-delete dual-manager base, trip-scoped get_queryset mixin, lazy apps.get_model in permissions, sqlite-fast vs postgres-marked test split]

key-files:
  created:
    - backend/config/settings/base.py
    - backend/config/settings/dev.py
    - backend/config/settings/prod.py
    - backend/manage.py
    - backend/apps/accounts/models.py
    - backend/apps/accounts/managers.py
    - backend/apps/accounts/migrations/0001_initial.py
    - backend/apps/common/models.py
    - backend/apps/common/managers.py
    - backend/apps/common/mixins.py
    - backend/apps/common/permissions.py
    - tests/backend/conftest.py
    - tests/backend/factories.py
    - tests/backend/test_scaffold.py
    - requirements.txt
    - .env.example
  modified:
    - pyproject.toml
    - requirements-dev.txt
    - .gitignore

key-decisions:
  - "Backend runtime stack pinned to the installed-and-resolvable versions on local Python 3.11.9 (DRF ~=3.16, drf-spectacular ~=0.28, gunicorn ~=23.0) rather than the plan's aspirational ~=3.17/~=0.29/~=26.0 — the RESEARCH Standard Stack table itself records these as 'installed locally', and the plan's own constraint requires pins to resolve on 3.11.9"
  - "accounts app skeleton (__init__ + apps.py) created in Task 1 so the app registry populates; the User model + migration land in Task 2 — AUTH_USER_MODEL=accounts.User makes the model a hard prerequisite for any settings load"
  - "SoftDeleteManager filters on the literal 'active' (ACTIVE_STATUS), the single source of truth mirrored by SoftDeleteModel.Status.ACTIVE.value — avoids a manager<->model circular import"
  - "dev.py defaults to DJANGO_TEST_DB=sqlite-fast so the scaffold suite runs without a running Postgres; JSONB-fidelity tests are deferred to 02-03 behind @pytest.mark.postgres"
  - "django.contrib.sites + SITE_ID=1 included (allauth admin autodiscover resolves get_user_model at ready(); sites kept for allauth compatibility per RESEARCH A6)"

patterns-established:
  - "Split settings: base.py (env-driven shared) + dev.py (DEBUG, console email, sqlite-fast) + prod.py (secure cookies, required SECRET_KEY)"
  - "Custom email User: AbstractBaseUser+PermissionsMixin, USERNAME_FIELD=email, UserManager.create_user via set_password (no plaintext)"
  - "Soft-delete base: objects (active-only default manager) + all_objects (escape hatch); abstract, db_index on status"
  - "Trip-scope: TripScopedQuerysetMixin.get_queryset filters by membership (covers lists); IsTripMember covers detail/write via lazy apps.get_model"
  - "Backend tests: pythonpath=[backend], force-authenticate fixtures, UserFactory with post_generation password hashing"

requirements-completed: [AUTH-01, DEL-01]

# Metrics
duration: 9min
completed: 2026-05-30
---

# Phase 2 Plan 01: Backend Scaffold, Custom User, Soft-Delete & Trip-Scope Foundation Summary

**Bootable Django backend/ beside the pure domain/ engine: custom email User migrated first (AUTH_USER_MODEL=accounts.User), SoftDeleteModel dual-manager base, TripScopedQuerysetMixin + IsTripMember IDOR defense, verified cookie-JWT/allauth-65 settings, and a green pytest-django scaffold with the import-linter purity gate intact.**

## Performance

- **Duration:** ~9 min
- **Started:** 2026-05-30T16:41:31Z
- **Completed:** 2026-05-30T16:50:00Z
- **Tasks:** 3
- **Files modified:** 33 (30 created, 3 modified)

## Accomplishments
- Django `backend/` project stands up beside an untouched `domain/`; settings import cleanly, `makemigrations --check` is clean, and the `domain purity` import-linter contract is still KEPT (13 files / 33 deps analyzed).
- Custom email-only `User` (`AbstractBaseUser` + `PermissionsMixin`, no username) owns `accounts/0001_initial` — `AUTH_USER_MODEL = "accounts.User"` is never set late (Pitfall 2 / T-02-03), passwords hashed via `set_password` (T-02-02).
- `SoftDeleteModel` abstract base with `objects` (active-only) + `all_objects` (everything), plus the reusable `TripScopedQuerysetMixin` (list-endpoint IDOR fix) and `IsTripMember` object permission — all importable in Wave 0 before the trips models exist.
- Verified `REST_AUTH`/`SIMPLE_JWT` cookie-JWT + allauth-65 settings block copied from RESEARCH (no deprecated `ACCOUNT_AUTHENTICATION_METHOD`/`EMAIL_REQUIRED`/`USERNAME_REQUIRED` keys); pytest-django wired and the 8-test scaffold suite green.

## Task Commits

Each task was committed atomically:

1. **Task 1: Scaffold backend project, env settings, pytest-django wiring** - `f19804a` (feat)
2. **Task 2: Custom email User (migrated first), SoftDeleteModel + dual managers, trip-scope mixin + IsTripMember** - `26f5bb8` (feat)
3. **Task 3: Backend test fixtures, factories, soft-delete + purity scaffold tests** - `90733d1` (test)

**Plan metadata:** (final docs commit — see below)

## Files Created/Modified
- `backend/config/settings/base.py` - Env-driven shared settings: INSTALLED_APPS (4 local apps + dj_rest_auth + token_blacklist + allauth), verified REST_FRAMEWORK/REST_AUTH/SIMPLE_JWT/allauth-65 block, AUTH_USER_MODEL, COERCE_DECIMAL_TO_STRING, postgresql ENGINE.
- `backend/config/settings/dev.py` - DEBUG, console email, JWT_AUTH_SECURE=False, DJANGO_TEST_DB=sqlite-fast switch.
- `backend/config/settings/prod.py` - DEBUG off, required SECRET_KEY, secure cookies, SSL redirect.
- `backend/manage.py`, `backend/config/{urls,wsgi,asgi}.py` - Project entrypoints; urls admin-only with auth/router placeholders for 02-02/02-04.
- `backend/apps/accounts/{models,managers}.py` + `migrations/0001_initial.py` - Custom email User + UserManager (use_in_migrations); migration creates accounts.User (not a FK to auth.User).
- `backend/apps/common/{models,managers}.py` - SoftDeleteModel + SoftDeleteManager (filters status=active).
- `backend/apps/common/{mixins,permissions}.py` - TripScopedQuerysetMixin + IsTripMember (lazy apps.get_model).
- `backend/apps/{common,accounts,trips,audit}/apps.py` - AppConfigs (BigAutoField).
- `tests/backend/conftest.py` - api_client, db-backed user, authenticated_client fixtures.
- `tests/backend/factories.py` - UserFactory (post_generation password hashing); abstract Trip/Membership/Person/Category stubs (wired 02-03).
- `tests/backend/test_scaffold.py` - 8 Wave-0 gate tests (settings, email-login+hashing, soft-delete manager, factory password, no deprecated allauth keys, import-linter purity).
- `pyproject.toml` - Added DJANGO_SETTINGS_MODULE, pythonpath=[backend], postgres marker; domain pytest/coverage gate untouched.
- `requirements.txt` - New backend runtime stack (pinned to resolve on 3.11.9).
- `requirements-dev.txt` - Appended pytest-django + factory_boy.
- `.env.example` - Documents SECRET_KEY/DATABASE_URL/DEBUG/ALLOWED_HOSTS/JWT_COOKIE_SECURE (no real secrets).
- `.gitignore` - Excludes .env/.env.* (keeps .env.example) + backend/db.sqlite3 + staticfiles (T-02-01).

## Decisions Made
- **Version pins follow what resolves locally.** The plan's `~=3.17`/`~=0.29`/`~=26.0` for DRF/drf-spectacular/gunicorn would not match the installed-and-verified 3.16.1/0.28.0/23.0.0 on Python 3.11.9, and the plan explicitly requires "all pins must resolve on local Python 3.11.9". RESEARCH's Standard Stack table already records these exact installed versions, so the lockfile pins to them (Rule 3 — blocking-issue fix).
- **accounts package skeleton in Task 1.** `AUTH_USER_MODEL = "accounts.User"` makes the User model a hard prerequisite for any settings import (admin autodiscover calls `get_user_model()` at `ready()`), so the accounts `__init__.py` + `apps.py` were created with Task 1's scaffold and the model/migration with Task 2 — keeping each task's verification honest.
- **Literal-`"active"` filter in SoftDeleteManager** to avoid a manager↔model circular import; `ACTIVE_STATUS` is asserted equal to `SoftDeleteModel.Status.ACTIVE.value` in the scaffold test.
- **sqlite-fast default for dev/tests** per the planning constraint; Postgres JSONB-fidelity tests are deferred behind `@pytest.mark.postgres` (none defined yet — 02-03).
- **`django.contrib.sites` + `SITE_ID=1` retained** for allauth compatibility (RESEARCH A6); settings load and `makemigrations --check` are both clean with it.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Backend runtime version pins aligned to installed/resolvable versions**
- **Found during:** Task 1 (requirements.txt authoring)
- **Issue:** The plan listed `djangorestframework~=3.17`, `drf-spectacular~=0.29`, `gunicorn~=26.0`, but the installed-and-verified versions on local Python 3.11.9 are 3.16.1, 0.28.0, 23.0.0; the `~=3.17`/`~=0.29`/`~=26.0` pins would not resolve against what is installed, violating the plan's own "all pins must resolve on local Python 3.11.9" constraint.
- **Fix:** Pinned `djangorestframework~=3.16`, `drf-spectacular~=0.28`, `gunicorn~=23.0` (the versions RESEARCH's Standard Stack table records as installed). All other pins match the plan.
- **Files modified:** requirements.txt
- **Verification:** Settings import OK, backend suite green, importlinter KEPT — all against the installed versions.
- **Committed in:** f19804a (Task 1 commit)

**2. [Rule 2 - Missing Critical] Gitignore .env (secret leakage prevention, T-02-01)**
- **Found during:** Task 1 (.env.example creation)
- **Issue:** The threat model (T-02-01) requires `.env` to be gitignored, but `.gitignore` had no `.env` rule — a real `.env` with `SECRET_KEY`/DB creds could be committed.
- **Fix:** Added `.env` / `.env.*` (with `!.env.example` allowlist) plus `backend/db.sqlite3` and `backend/staticfiles/` to `.gitignore`.
- **Files modified:** .gitignore
- **Verification:** `.env.example` is the only env file tracked; `git status` shows no `.env`.
- **Committed in:** f19804a (Task 1 commit)

**3. [Rule 3 - Blocking] Stub factories made abstract so factory_boy does not resolve missing models at import**
- **Found during:** Task 3 (running the scaffold suite)
- **Issue:** factory_boy resolves a string `Meta.model = "trips.Trip"` eagerly at class-definition time, so the Trip/Membership/Person/Category stub factories raised `LookupError: App 'trips' doesn't have a 'Trip' model` on import (the trips models are 02-03).
- **Fix:** Declared the stub factories `abstract = True` and recorded the intended target in `_target_model`; factory_boy then defers model resolution until 02-03 supplies concrete Meta + fields.
- **Files modified:** tests/backend/factories.py
- **Verification:** `pytest tests/backend` imports cleanly and is green.
- **Committed in:** 90733d1 (Task 3 commit)

**4. [Rule 1 - Bug] UserFactory password persistence + factory_boy save-deprecation**
- **Found during:** Task 3 (running the scaffold suite)
- **Issue:** `factory.PostGenerationMethodCall("set_password", "pw")` emitted a `DeprecationWarning` (factory_boy will stop auto-saving after postgen hooks), risking the hashed password not being persisted for the 02-02 login tests.
- **Fix:** Replaced with an explicit `@factory.post_generation` hook that calls `set_password` and `save()`, plus `skip_postgeneration_save = True` in Meta — persists the hash and removes the warning.
- **Files modified:** tests/backend/factories.py
- **Verification:** `test_user_factory_sets_known_password` asserts `check_password("pw")` is True; suite green with no warnings.
- **Committed in:** 90733d1 (Task 3 commit)

**5. [Rule 1 - Bug] Soft-delete manager assertion uses local_managers (abstract model)**
- **Found during:** Task 3 (running the scaffold suite)
- **Issue:** `SoftDeleteModel.objects` raises `AttributeError: Manager isn't available; SoftDeleteModel is abstract` — Django blocks manager attribute access on abstract models, so the planned assertion failed.
- **Fix:** Asserted against `SoftDeleteModel._meta.local_managers` (inspecting the declared `objects`/`all_objects` manager types) instead of attribute access.
- **Files modified:** tests/backend/test_scaffold.py
- **Verification:** `test_default_manager_hides_disabled` green.
- **Committed in:** 90733d1 (Task 3 commit)

---

**Total deviations:** 5 auto-fixed (2 blocking, 1 missing-critical, 2 bugs)
**Impact on plan:** All auto-fixes were necessary for the scaffold to install, import, and test cleanly on the local environment, or to satisfy the threat model. No scope creep — every file remains within the plan's declared `files_modified` set, and all must-have truths/artifacts/key-links hold.

## Issues Encountered
- `python -m importlinter` is not directly runnable (the package has no `__main__`); the canonical gate in this environment is `python -c "from importlinter.cli import lint_imports; import sys; sys.exit(lint_imports())"` (the scaffold test uses the same subprocess form). Reports `domain purity KEPT`, exit 0.
- The accounts skeleton ordering (Task 1 app config, Task 2 model) was required because admin autodiscover resolves `get_user_model()` at app `ready()` — settings cannot import at all while `AUTH_USER_MODEL` points at a missing model.

## Known Stubs
- `tests/backend/factories.py` — `TripFactory`/`MembershipFactory`/`PersonFactory`/`CategoryFactory` are abstract placeholders (no `Meta.model`/fields). **Intentional Wave-0 seam:** the trips models are built in 02-03, which will give each factory a concrete model + fields. Not used or asserted on anywhere in this plan.
- `backend/config/urls.py` — commented placeholders for `api/auth/` (02-02) and `api/` routers (02-04). **Intentional:** admin-only is correct for Wave 0; auth/trip routes mount in later waves.

## User Setup Required
None - no external service configuration required for Wave 0. (Docker Compose + a running Postgres 16 arrive in 02-04; the scaffold suite runs on sqlite-fast.)

## Next Phase Readiness
- **02-02 (cookie-JWT auth)** can build the email-only `RegisterSerializer`/`UserDetailsSerializer` (already referenced by `REST_AUTH`) and mount `dj_rest_auth` URLs against the custom User; `authenticated_client`/`UserFactory` fixtures are ready.
- **02-03 (data model + audit)** can subclass `SoftDeleteModel`, fill the stub factories, and import `TripScopedQuerysetMixin`/`IsTripMember`; `IsTripMember`'s lazy `apps.get_model("trips", ...)` is waiting for those models.
- **02-04 (viewsets + Docker)** has the trip-scope primitives and the postgres test marker ready; it adds the cross-trip IDOR matrix (Postgres) and docker-compose.
- No blockers. The `domain purity` gate, `makemigrations --check`, and the backend scaffold suite are all green.

## Self-Check: PASSED

All 14 sampled created files exist on disk; all 3 task commits (`f19804a`, `26f5bb8`, `90733d1`) are present in git history. Gates: `pytest tests/backend` green (8 tests), `domain` suite green (237 tests), `import-linter` domain purity KEPT, `makemigrations --check` exits 0.

---
*Phase: 02-persistence-accounts-audit-foundation*
*Completed: 2026-05-30*
