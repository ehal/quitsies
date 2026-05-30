---
phase: 02-persistence-accounts-audit-foundation
plan: 04
subsystem: api
tags: [drf, viewsets, router, serializers, idor, trip-scope, docker-compose, postgres, gunicorn]

# Dependency graph
requires:
  - phase: 02-persistence-accounts-audit-foundation (02-01)
    provides: "TripScopedQuerysetMixin (list-endpoint IDOR fix) + IsTripMember object permission; default IsAuthenticated; COERCE_DECIMAL_TO_STRING; requirements.txt runtime pins"
  - phase: 02-persistence-accounts-audit-foundation (02-02)
    provides: "Cookie-JWT auth (api/auth/login|logout|user|registration); authenticated_client/UserFactory fixtures; JWTCookieAuthentication so the genuine cookie-login path scopes correctly"
  - phase: 02-persistence-accounts-audit-foundation (02-03)
    provides: "Trip/Membership/Person/Category models + create_trip() atomic Trip+owner-Membership service to serialize and scope"
provides:
  - "TripViewSet/PersonViewSet: trip-membership-scoped (TripScopedQuerysetMixin) + [IsAuthenticated, IsTripMember]; perform_create delegates to create_trip (atomic Trip + owner Membership)"
  - "TripSerializer/PersonSerializer with EXPLICIT fields (no __all__); created_by/status/trip server-set read-only (mass-assignment guard, T-02-19)"
  - "DRF DefaultRouter mounting /api/trips/ + /api/persons/ at api/ (alongside the untouched api/auth/); api/schema/ via drf-spectacular"
  - "Cross-trip IDOR test matrix proving non-member [] on list + 404 on detail (the list-view IDOR Pitfall 10), writes blocked, unauthenticated 401, plus positive controls"
  - "Docker Compose stack: web (python:3.13-slim, migrate-on-start, gunicorn) + db (postgres:16.4, pg_isready healthcheck, named volume); secrets via env_file only (T-02-20); migrate before serve (T-02-21)"
  - "manage.py puts the repo root on sys.path so `import domain` resolves from backend/ (matches the container PYTHONPATH=/app)"
affects: [Phase 3 expense/payment viewsets reuse the trip-scope + serializer-explicit-fields pattern, Phase 3 AUDIT-01/02 disable endpoints, Phase 5 SPA consumes /api/trips + /api/persons + /api/schema, VPS deploy reuses docker/]

# Tech tracking
tech-stack:
  added: []
  patterns: [trip-scoped DRF ModelViewSet (mixin + IsTripMember), explicit-fields serializer mass-assignment guard, service-delegating perform_create, cross-trip IDOR test matrix (list []/detail 404/401 + positive control), Docker migrate-on-start entrypoint, healthcheck-gated web service, env_file required:false optional secrets, .gitattributes LF for *.sh]

key-files:
  created:
    - backend/apps/trips/serializers.py
    - backend/apps/trips/views.py
    - backend/apps/trips/urls.py
    - docker/Dockerfile
    - docker/entrypoint.sh
    - docker-compose.yml
    - .dockerignore
    - .gitattributes
    - tests/backend/test_isolation.py
  modified:
    - backend/config/urls.py
    - backend/manage.py

key-decisions:
  - "TripViewSet.perform_create delegates to the 02-03 create_trip service (atomic Trip + owner Membership) and binds serializer.instance to the returned Trip, rather than letting ModelViewSet's default save() persist a Trip without a Membership — a trip is never left without its owner (the through-model the scope mixin filters on)"
  - "Serializers declare explicit fields and mark created_by/status/trip read-only (never __all__) so a client cannot forge ownership, undelete a soft-deleted row, or move a Person into another trip (T-02-19)"
  - "get_object is NOT overridden on either viewset — the scoped queryset already 404s non-members on detail/write, and overriding get_object without check_object_permissions would skip the object permission (DRF #5232 / Pitfall 10)"
  - "manage.py adds the repo root to sys.path (Rule 3 fix) so `cd backend && python manage.py ...` resolves `import domain`; this matches the container's PYTHONPATH=/app where domain/ sits beside backend/"
  - "docker-compose web uses config.settings.dev + DJANGO_TEST_DB=postgres for the local stack (relaxed cookie-secure over plain http, points DB at the db service) rather than prod (which mandates https/SECRET_KEY); prod settings remain available via DJANGO_SETTINGS_MODULE override for the VPS deploy"
  - "env_file marked required:false (Compose long-form) so `docker compose config` validates and the stack boots before a developer copies .env.example -> .env; the environment: defaults cover a local run, while a real deploy still supplies a unique SECRET_KEY"
  - ".gitattributes forces LF on *.sh so the committed entrypoint.sh has Unix line endings — a CRLF shebang ('/usr/bin/env: sh\\r') would break container start (Rule 2 correctness fix)"

patterns-established:
  - "Trip-scoped viewset: (TripScopedQuerysetMixin, ModelViewSet) + trip_lookup + [IsAuthenticated, IsTripMember]; the canonical shape every Phase-3 domain viewset copies"
  - "Mass-assignment guard: ModelSerializer with explicit fields + read_only_fields for server-set columns; never fields='__all__'"
  - "IDOR test matrix: non-member [] on list (the object-perms-don't-cover-lists check) + 404 on detail + 404/403 on write + 401 unauthenticated + positive control (catches blanket-deny)"
  - "Docker: migrate-on-start entrypoint (set -e; migrate; collectstatic; gunicorn) + healthcheck-gated db dependency; secrets only via env_file"

requirements-completed: [AUTH-04, TRIP-04, DEL-01]

# Metrics
duration: 14min
completed: 2026-05-30
---

# Phase 2 Plan 04: Trip-Scoped Viewsets + IDOR Matrix + Docker Compose Summary

**Trip-membership-scoped DRF viewsets (TripScopedQuerysetMixin + IsTripMember) wired through a router, a cross-trip IDOR test matrix proving non-members get [] on lists and 404 on details (the list-view IDOR fix object perms don't cover), and a bootable Docker Compose stack (web py3.13-slim migrate-on-start + Postgres 16) — the phase's access-control loop closed and the deployable stack shipped.**

## Performance

- **Duration:** ~14 min
- **Started:** 2026-05-30T17:24:37Z
- **Completed:** 2026-05-30T17:38:00Z
- **Tasks:** 3
- **Files modified:** 11 (9 created, 2 modified)

## Accomplishments
- **IDOR closed on LIST and DETAIL (AUTH-04 / TRIP-04):** `TripViewSet`/`PersonViewSet` mix in `TripScopedQuerysetMixin` (scopes `get_queryset()` by trip membership — the only correct enforcement point for list endpoints, which DRF object perms do NOT cover, Pitfall 10) and set `[IsAuthenticated, IsTripMember]`. A non-member gets `[]` on `/api/trips/` and `/api/persons/` and `404` on another trip's detail; writes are blocked (404/403) and never mutate the owner's data; an unauthenticated request is `401`.
- **Trip creation via API (TRIP-01/TRIP-04):** `POST /api/trips/ {name}` creates an EUR-default trip with the creator as an `owner` Membership, because `perform_create` delegates to the 02-03 `create_trip` atomic service — a trip is never persisted without its owner.
- **Mass-assignment guard (T-02-19):** Both serializers use explicit `fields` (never `__all__`) with `created_by`/`status`/`trip` read-only, so a client cannot forge the creator, undelete a row, or move a Person into another trip.
- **Router wiring:** A DRF `DefaultRouter` mounts `/api/trips/` + `/api/persons/` at `api/` alongside the untouched `api/auth/` (02-02); `api/schema/` serves the OpenAPI 3 spec via drf-spectacular.
- **Deployable stack (DEL-01):** `docker-compose.yml` defines `web` (built from `docker/Dockerfile`, python:3.13-slim, migrate-on-start via `entrypoint.sh`, gunicorn) + `db` (postgres:16.4, `pg_isready` healthcheck, named `pgdata` volume); `web` waits for `db` healthy (T-02-21) and reads secrets from `env_file` only, never baked into the image (T-02-20). `docker compose config` is valid; `makemigrations --check` is clean.
- **Gates green:** 290 tests pass (237 domain + 53 backend), 1 postgres-marked JSONB test deselected on sqlite-fast, `domain purity` import-linter KEPT, `makemigrations --check` exit 0.

## Task Commits

Each task was committed atomically (Tasks 1-2 followed RED -> GREEN; config TDD mode off so RED+GREEN combined per task):

1. **Task 1: Trip/Person serializers + trip-scoped viewsets + router wiring** - `e355353` (feat)
2. **Task 2: cross-trip IDOR test matrix (list []/detail 404/writes blocked/401)** - `42e2668` (test)
3. **Task 3: Docker Compose stack (web py3.13-slim + Postgres 16, migrate-on-start)** - `5c90f3e` (feat)

**Plan metadata:** final docs commit — see below.

## Files Created/Modified
- `backend/apps/trips/serializers.py` - `TripSerializer` (explicit fields id/name/currency/status/created_at; status/created_at/id read-only; currency normalised to a 3-letter ISO code) + `PersonSerializer` (explicit fields; trip/status/id read-only — T-02-19).
- `backend/apps/trips/views.py` - `TripViewSet` (`trip_lookup="memberships__user"`, `perform_create` -> `create_trip`) + `PersonViewSet` (`trip_lookup="trip__memberships__user"`); both `[IsAuthenticated, IsTripMember]`; `get_object` deliberately not overridden (DRF #5232).
- `backend/apps/trips/urls.py` - `DefaultRouter` registering `trips` + `persons`.
- `backend/config/urls.py` - mounts `api/` (apps.trips.urls) + `api/schema/` (drf-spectacular); the `api/auth/` line from 02-02 left untouched.
- `backend/manage.py` - puts the repo root on `sys.path` so `import domain` resolves from `backend/` (Rule 3 fix; matches container PYTHONPATH=/app).
- `docker/Dockerfile` - python:3.13-slim, installs requirements.txt, copies domain/ + backend/, PYTHONPATH=/app, WORKDIR backend, gunicorn entrypoint, expose 8000.
- `docker/entrypoint.sh` - `set -e`; `migrate --noinput`; `collectstatic --noinput`; `exec gunicorn config.wsgi:application --bind 0.0.0.0:8000 --workers 3` (T-02-21).
- `docker-compose.yml` - `db` (postgres:16.4 + pg_isready healthcheck + pgdata volume) + `web` (build, env_file .env required:false, dev settings + DJANGO_TEST_DB=postgres, depends_on db service_healthy, ports 8000:8000); secrets via env_file only (T-02-20).
- `.dockerignore` - excludes .git/.env/.planning/docs/.claude/caches/sqlite/staticfiles from the build context (T-02-20).
- `.gitattributes` - forces LF on *.sh so the container entrypoint has a clean Unix shebang.
- `tests/backend/test_isolation.py` - the IDOR matrix: member positive control (trip + person, via the real cookie-login path), EUR+owner create, nonmember [] on both lists, 404 on both details, writes blocked (404/403) with no mutation, unauthenticated 401.

## Decisions Made
- **`perform_create` delegates to `create_trip`.** ModelViewSet's default `perform_create` would `serializer.save()` a bare Trip with no Membership, leaving the creator unable to see their own trip (the scope mixin filters on Membership). Delegating to the 02-03 atomic service and binding `serializer.instance` keeps Trip + owner Membership atomic and returns the real row in the 201.
- **Explicit serializer fields + read-only server-set columns.** `created_by`/`status`/`trip` are never client-writable, defeating mass assignment (T-02-19); `currency` defaults to EUR and is validated to a 3-letter ISO code.
- **`get_object` left un-overridden.** The scoped queryset already 404s non-members on detail/write; overriding `get_object` without `check_object_permissions` is the DRF #5232 IDOR footgun, so it is intentionally avoided.
- **Local docker stack uses dev settings + Postgres.** `config.settings.dev` (relaxed cookie-secure over plain http) with `DJANGO_TEST_DB=postgres` points the DB at the `db` service; prod settings (https/SECRET_KEY-required) stay available via a `DJANGO_SETTINGS_MODULE` override for the VPS deploy. `postgres:16.4` is pinned for reproducibility (A1).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `manage.py` could not import `domain` from inside `backend/`**
- **Found during:** Task 3 (running the plan's own `cd backend && python manage.py makemigrations --check`)
- **Issue:** `manage.py` only had `backend/` on `sys.path`, but `backend/apps/trips/views.py` -> `services.py` imports `domain.errors`. Running the command from inside `backend/` raised `ModuleNotFoundError: No module named 'domain'`, so the plan's automated Task-3 gate failed as written.
- **Fix:** `manage.py` now inserts the repo root (its parent's parent) into `sys.path`, so `import domain` resolves regardless of cwd — mirroring the container's `PYTHONPATH=/app` (where `domain/` sits beside `backend/`).
- **Files modified:** backend/manage.py (outside the plan's `files_modified`, but required for the plan's own verify command)
- **Verification:** `cd backend && python manage.py makemigrations --check` -> "No changes detected", exit 0.
- **Committed in:** 5c90f3e (Task 3 commit)

**2. [Rule 2 - Missing Critical] `.gitattributes` LF for `*.sh` (container entrypoint integrity)**
- **Found during:** Task 3 (git warned `LF will be replaced by CRLF` on `docker/entrypoint.sh`)
- **Issue:** On this Windows host git would store/checkout `entrypoint.sh` with CRLF; a CRLF shebang inside the Linux container fails at start with `/usr/bin/env: 'sh\r': No such file or directory`, breaking migrate-on-start (DEL-01).
- **Fix:** Added `.gitattributes` forcing `text eol=lf` on `*.sh` (and `docker/entrypoint.sh` explicitly) and re-normalised the staged file; verified the index stores it LF-only.
- **Files modified:** .gitattributes (new; not in the plan's `files_modified`, but a correctness requirement for DEL-01)
- **Verification:** `git show :docker/entrypoint.sh` contains no CRLF.
- **Committed in:** 5c90f3e (Task 3 commit)

**3. [Rule 3 - Blocking] `env_file` marked `required: false` so `docker compose config` validates without `.env`**
- **Found during:** Task 3 (`.env` is gitignored/per-developer and absent in the repo)
- **Issue:** A bare `env_file: [.env]` makes `docker compose config` (and `up`) hard-fail when `.env` is missing, so the automated compose-validity gate could not pass in a clean checkout.
- **Fix:** Used the Compose long-form `env_file: [{path: .env, required: false}]` so `.env` is loaded if present but absence does not break validation; the `environment:` defaults cover a local run and `.env.example` documents the real values.
- **Files modified:** docker-compose.yml
- **Verification:** `docker compose config` valid (services `db`, `web`) with no `.env` present.
- **Committed in:** 5c90f3e (Task 3 commit)

---

**Total deviations:** 3 auto-fixed (2 blocking, 1 missing-critical)
**Impact on plan:** All three were necessary to make the plan's own automated gates pass on a clean Windows checkout (manage.py domain import, compose-config validity) or to keep DEL-01 correct (entrypoint LF). The two files outside `files_modified` (`backend/manage.py`, `.gitattributes`) are infrastructure-correctness fixes, not scope creep. All must-have truths/artifacts/key-links hold; the threat-model mitigations (T-02-16..21) are all implemented.

## Deferred / Manual Verification

**Docker full-up smoke (human-check, auto-approved in autonomous mode — Manual-Only per VALIDATION.md):**
- `docker compose config` (client-side schema validation) is **automated and PASSES** — both `db` and `web` services parse, the healthcheck/volume/depends_on graph is valid.
- A live `docker compose up` / `docker build` could **not** run here: the Docker **daemon is not running** on this Windows host (the `docker compose` CLI v5.1.1 is present, but `docker build` fails with `failed to connect to the docker API ... dockerDesktopLinuxEngine`). Per the execution constraints, the plan is NOT blocked on a full up — that is the documented human-check.
- **To complete DEL-01 end-to-end on a host with the Docker daemon running:**
  1. `cp .env.example .env` and set a unique `SECRET_KEY`.
  2. `docker compose up -d` and wait for `db` to report healthy.
  3. `docker compose exec web python manage.py migrate --check` -> expect "No changes detected".
  4. Open `http://localhost:8000/api/schema/` (and/or `/admin/`) and confirm it responds.

## Issues Encountered
- A benign `UserWarning: No directory at: ...backend/staticfiles/` is emitted by the auth tests (whitenoise + admin static with no collected static in the sqlite-fast test run). Pre-existing (02-02/02-03), not introduced here; the container's `entrypoint.sh` runs `collectstatic` so the directory exists at runtime. Logged, not fixed (out of scope).

## Known Stubs
None. The viewsets/serializers/router wire real behavior end-to-end (proven by the live-endpoint IDOR matrix); the Docker stack is complete and config-valid. The only remaining verification is the live `docker compose up` smoke, deferred above because the Docker daemon is down on this host (not a stub — the artifacts are correct and config-validated).

## User Setup Required
To run the stack locally on a host with Docker: `cp .env.example .env`, set a unique `SECRET_KEY`, then `docker compose up -d`. No other external service configuration is required.

## Next Phase Readiness
- **Phase 3 (expenses/balances/history)** can add Expense/Payment/Participation/AlcoholLine viewsets following the exact trip-scoped pattern established here (`TripScopedQuerysetMixin` + `IsTripMember` + explicit-fields serializers + service-delegating `perform_create`), reuse `/api/` router registration, and call the 02-03 `write_audit()`/`disable()` primitives from the AUDIT-01/02 endpoints.
- **Phase 5 (SPA)** consumes `/api/trips/`, `/api/persons/`, and `/api/schema/` with the cookie-JWT auth from 02-02; CORS + credentialed cookies are already configured.
- No blockers. Full suite (290) + purity gate + `makemigrations --check` + `docker compose config` all green; the live docker-up smoke is the only deferred (daemon-down) verification.

## Self-Check: PASSED

All 12 sampled files (9 created + 2 modified + the SUMMARY) exist on disk; all 3 task commits (`e355353`, `42e2668`, `5c90f3e`) are present in git history. Gates: 290 tests green (237 domain + 53 backend, 1 postgres-marked deselected), `domain purity` import-linter KEPT, `makemigrations --check` exit 0, `docker compose config` valid, no accidental file deletions.

---
*Phase: 02-persistence-accounts-audit-foundation*
*Completed: 2026-05-30*
