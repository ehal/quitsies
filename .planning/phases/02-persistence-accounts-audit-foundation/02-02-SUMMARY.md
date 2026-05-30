---
phase: 02-persistence-accounts-audit-foundation
plan: 02
subsystem: auth
tags: [dj-rest-auth, simplejwt, allauth, cookie-jwt, httponly, token-blacklist, csrf, drf, pytest-django]

# Dependency graph
requires:
  - phase: 02-persistence-accounts-audit-foundation
    plan: 01
    provides: "Custom email User (accounts.User), verified REST_AUTH/SIMPLE_JWT/allauth-65 settings block referencing apps.accounts.serializers.{RegisterSerializer,UserDetailsSerializer}, token_blacklist app + rotation, pytest-django api_client/UserFactory fixtures"
provides:
  - "Email-only RegisterSerializer (allauth-backed; strips username; clean-400 duplicate-email guard) at the REST_AUTH-referenced path"
  - "UserDetailsSerializer (explicit fields=[id,email], never __all__) at the REST_AUTH-referenced path"
  - "Mounted cookie-JWT auth surface: POST /api/auth/{login,logout,registration}/, GET /api/auth/user/, POST /api/auth/token/refresh/"
  - "allauth.socialaccount installed (hard import dependency of dj_rest_auth.registration)"
  - "Proof tests: register/login/cookie-flags/authenticated-request/session-survival/logout-blacklist/CSRF-gate"
affects: [02-03 data model + audit, 02-04 trip-scoped viewsets, Phase 5 SPA cookie+CSRF client]

# Tech tracking
tech-stack:
  added: []
  patterns: [email-only-register-serializer-override, explicit-fields-userdetails-serializer, cookie-jwt-integration-tests-over-real-endpoints, refresh-cookie-session-survival, logout-refresh-blacklist-proof]

key-files:
  created:
    - backend/apps/accounts/serializers.py
    - backend/apps/accounts/urls.py
    - tests/backend/test_auth.py
  modified:
    - backend/config/urls.py
    - backend/config/settings/base.py

key-decisions:
  - "Added allauth.socialaccount to INSTALLED_APPS — dj_rest_auth.registration.serializers imports allauth.socialaccount.providers.oauth2 unconditionally at module top; without the app installed, mounting registration.urls raises ImproperlyConfigured. Email registration only is still the v1 surface (Rule 3 blocking fix)."
  - "RegisterSerializer.validate_email explicitly rejects an existing-User email — with ACCOUNT_EMAIL_VERIFICATION='none' the base only rejects a *verified* duplicate (EmailAddress.is_verified), so a second signup would otherwise slip past validation and surface the DB UNIQUE constraint as an uncaught IntegrityError (HTTP 500) instead of a clean 400 (Rule 1/2, T-02-05)."
  - "Auth URLs aggregated in apps/accounts/urls.py and mounted once at api/auth/ in config/urls.py, rather than two includes in config/urls.py — keeps the auth surface in the accounts app (matches the must-have artifact) and the project urls minimal; the api/ router stays a 02-04 placeholder."
  - "RegisterSerializer.get_cleaned_data drops the username key entirely (returns only email + password1) so allauth's save_user never tries to set a non-existent field on the email-only User."

requirements-completed: [AUTH-01, AUTH-02, AUTH-03]

# Metrics
duration: 6min
completed: 2026-05-30
---

# Phase 2 Plan 02: Cookie-JWT Auth (Register / Login / Logout) Summary

**Email-only registration + dj-rest-auth login/logout/user mounted at /api/auth/ over the verified cookie-JWT stack: httpOnly tbp-access/tbp-refresh cookies (SameSite=Lax), refresh-cookie session survival, and a real logout that clears both cookies AND blacklists the refresh token — all proven by 10 integration tests driving the real endpoints.**

## Performance

- **Duration:** ~6 min
- **Started:** 2026-05-30T16:54:17Z
- **Completed:** 2026-05-30T17:00:40Z
- **Tasks:** 2 (both TDD)
- **Files modified:** 5 (3 created, 2 modified)

## Accomplishments
- `RegisterSerializer` subclasses dj-rest-auth's allauth-backed registration serializer, strips `username`, and adds a clean-400 duplicate-email guard — registration is `email`/`password1`/`password2` only, matching `ACCOUNT_SIGNUP_FIELDS`. allauth still owns email normalization, password validation, and user creation (no hand-rolled registration).
- `UserDetailsSerializer` exposes exactly `id` + `email` via an explicit `fields` list (never `__all__`) — the mass-assignment guard (T-02-09).
- The full cookie-JWT auth surface is mounted at `/api/auth/`: `login`, `logout`, `user`, `token/refresh`, and `registration` — the proven dj-rest-auth library views, wired against the custom email User.
- 10 integration tests drive the real endpoints (not `force_authenticate`) and prove: register (+duplicate rejection +username ignored), login sets `tbp-access`/`tbp-refresh`, the access cookie is httpOnly + SameSite=Lax, an authenticated cookie request reaches `/api/auth/user/` (and 401 when unauthenticated), the refresh cookie mints a fresh access token across a simulated restart, logout clears both cookies and blacklists the captured refresh, and the CSRF gate fires on a cookie-authed unsafe request without a token.
- Gates green: full backend suite 18 tests (8 scaffold + 10 auth), `makemigrations --check` clean, `import-linter` `domain purity KEPT`.

## Task Commits

Each task was committed atomically (TDD RED → GREEN):

1. **RED — failing register/login tests** - `eb12791` (test)
2. **Task 1: Email-only register/user serializers + dj-rest-auth URL mounts (GREEN)** - `1d14013` (feat)
3. **Task 2: Auth integration tests — cookie flags, session survival, logout blacklist** - `637cd15` (test)

## Files Created/Modified
- `backend/apps/accounts/serializers.py` (created) — `RegisterSerializer` (`username = None`, `validate_email` duplicate guard, `get_cleaned_data` drops username) + `UserDetailsSerializer` (`fields=[id,email]`, all read-only). Class paths match the `REST_AUTH["REGISTER_SERIALIZER"]`/`["USER_DETAILS_SERIALIZER"]` strings set in 02-01.
- `backend/apps/accounts/urls.py` (created) — aggregates `dj_rest_auth.urls` + `dj_rest_auth.registration.urls`.
- `backend/config/urls.py` (modified) — mounts `api/auth/` → `apps.accounts.urls`; the `api/` router stays a 02-04 placeholder.
- `backend/config/settings/base.py` (modified) — added `allauth.socialaccount` to `INSTALLED_APPS` (hard import dependency of `dj_rest_auth.registration`).
- `tests/backend/test_auth.py` (created) — 10 integration tests over the real cookie-JWT endpoints.

## Decisions Made
- **`allauth.socialaccount` is a hard install dependency of `dj_rest_auth.registration`.** Its registration serializers `import allauth.socialaccount.providers.oauth2.client` at module top; without the app installed, importing/mounting `registration.urls` raises `allauth.socialaccount not installed, yet its models are imported`. Email registration remains the only v1 surface (no social providers configured) — the app is installed purely to satisfy the import.
- **Explicit duplicate-email rejection in the serializer.** Under `ACCOUNT_EMAIL_VERIFICATION="none"` the base `validate_email` only rejects a *verified* duplicate, so a second signup slipped to the DB and raised `IntegrityError` (500). The override checks the User table and raises a DRF `ValidationError` → clean 400 (T-02-05).
- **Single `api/auth/` mount via the accounts app** keeps the auth surface inside `apps.accounts` (the plan's must-have artifact) and `config/urls.py` minimal.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Installed `allauth.socialaccount`**
- **Found during:** Task 1 (GREEN — first run after mounting `registration.urls`).
- **Issue:** `dj_rest_auth.registration` imports `allauth.socialaccount.providers.oauth2` unconditionally at module top. With only `allauth` + `allauth.account` installed (the verified 02-01 block), mounting the registration URLs raised `ImproperlyConfigured: allauth.socialaccount not installed, yet its models are imported`.
- **Fix:** Added `"allauth.socialaccount"` to `INSTALLED_APPS` (between `allauth.account` and `corsheaders`), with a comment explaining it is an import dependency, not a v1 feature.
- **Files modified:** backend/config/settings/base.py
- **Verification:** Registration imports and runs; `makemigrations --check` clean (socialaccount ships its own migrations, no new project migrations); backend suite + purity gate green.
- **Committed in:** `1d14013` (Task 1).

**2. [Rule 1/2 - Bug/Missing Critical] Duplicate-email returns 400, not 500 (T-02-05)**
- **Found during:** Task 1 (GREEN — `test_register_rejects_duplicate_email` raised `IntegrityError`).
- **Issue:** With `ACCOUNT_EMAIL_VERIFICATION="none"`, the base `validate_email` does not reject an *unverified* existing email, so a duplicate signup reached the DB `UNIQUE` constraint and surfaced as an uncaught `IntegrityError` (HTTP 500) — a correctness gap and a poor security signal for the registration boundary.
- **Fix:** `RegisterSerializer.validate_email` normalizes via `super().validate_email`, then rejects any email already attached to a User with a DRF `ValidationError` (clean 400).
- **Files modified:** backend/apps/accounts/serializers.py
- **Verification:** `test_register_rejects_duplicate_email` passes (400, single User row).
- **Committed in:** `1d14013` (Task 1).

---

**Total deviations:** 2 auto-fixed (1 blocking, 1 bug/missing-critical). No scope creep — every change stays within the plan's declared files plus the single settings line required for the registration import; all must-have truths/artifacts/key-links hold.

## TDD Gate Compliance
- Task 1 followed RED (`eb12791`, failing register/login at 404) → GREEN (`1d14013`, serializers + URL mounts). Both gate commits present.
- Task 2's deliverable is the test file itself (`files: tests/backend/test_auth.py`); its tests passed on first run because the underlying behavior (cookie flags, refresh, logout blacklist, CSRF) is dj-rest-auth/SimpleJWT library behavior already enabled by the 02-01 settings + Task 1 wiring. **Fail-fast check applied:** I probed the blacklist path directly — a refresh token is accepted (200) before logout and returns 401 `"Token is blacklisted"` after logout — confirming the logout-blacklist test exercises a real invalidation, not a vacuous pass.

## Threat Model Coverage
| Threat ID | Disposition | Where proven |
|-----------|-------------|--------------|
| T-02-05 (duplicate/weak email at register) | mitigated | allauth normalization + `validate_email` duplicate guard; `test_register_rejects_duplicate_email` |
| T-02-06 (XSS token theft) | mitigated | `JWT_AUTH_HTTPONLY=True`; `test_cookie_flags` asserts access cookie httpOnly |
| T-02-07 (CSRF on cookie-authed unsafe req) | mitigated | `JWT_AUTH_COOKIE_USE_CSRF=True` + SameSite=Lax; `test_logout_csrf_enforced_when_checked` |
| T-02-08 (refresh replay after logout) | mitigated | `token_blacklist` + rotation; `test_logout_blacklists_refresh` |
| T-02-09 (mass assignment via UserDetailsSerializer) | mitigated | explicit `fields=[id,email]`, read-only; `test_authenticated_request_with_cookie` asserts key set |

## Known Stubs
None for this plan. (`config/urls.py` still carries the commented `api/` router placeholder for 02-04 — intentional, the trip routers land then.)

## User Setup Required
None — no external service or secret is required. Tests run on sqlite-fast; the auth flow is fully exercised without Postgres or SMTP (`ACCOUNT_EMAIL_VERIFICATION="none"`).

## Next Phase Readiness
- **02-03 (data model + audit):** the auth surface is live; trip/person/category models can rely on `request.user` resolved via `JWTCookieAuthentication`.
- **02-04 (trip-scoped viewsets):** the `api/` router placeholder is still open in `config/urls.py`; cookie + CSRF wiring is proven, so SPA-facing viewsets in Phase 5 inherit a working credentialed-cookie path.
- No blockers. Backend suite (18 tests), `makemigrations --check`, and `import-linter domain purity` are all green.

## Self-Check: PASSED

All 3 created files + 2 modified files exist on disk; all 3 plan commits (`eb12791`, `1d14013`, `637cd15`) are present in git history. Gates: `pytest tests/backend` green (18 tests), `import-linter` `domain purity KEPT`, `makemigrations --check` exits 0. Must-have artifact constraints satisfied (serializers.py 80 lines ≥ 20 + `class RegisterSerializer`; urls.py contains `dj_rest_auth`; config/urls.py contains `api/auth/`; test_auth.py 227 lines ≥ 60 + `def test_register`).

---
*Phase: 02-persistence-accounts-audit-foundation*
*Completed: 2026-05-30*
