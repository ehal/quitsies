---
phase: 05-responsive-react-web-app
plan: 05
subsystem: ui
tags: [react, react-router, react-query, react-hook-form, zod, auth, routing, vite, vitest, msw]

# Dependency graph
requires:
  - phase: 05-03
    provides: axios cookie-JWT client (setRedirectToLogin seam), typed auth/trips wrappers (getUser/login/register/getTrip/listPersons), queryKeys factory, MSW handlers + Greek-trip fixtures
  - phase: 05-04
    provides: primitive components (Banner/Button/Field/Input/Segmented) + AppShell chrome
  - phase: 05-02
    provides: lib/money.ts deriveMinorUnits (data-driven minor units), lib/errors.ts isLoginCredentialsError + toUiError, zod DTOs
provides:
  - "main.tsx app bootstrap: QueryClientProvider + SessionProvider + RouterProvider (tokens.css before design-system.css)"
  - "routes.tsx: react-router-dom 7 createBrowserRouter table (public auth + ProtectedRoute-gated trip tree; /trips/:id -> balances redirect; screen placeholders for waves 5-7)"
  - "ProtectedRoute: GET /api/auth/user/ auth-bootstrap guard (401 -> /login, 200 -> Outlet)"
  - "SessionProvider + useSession(): shared ['me'] probe exposing the signed-in user"
  - "ActiveTripProvider + useActiveTrip(): trip/persons context -> {currency, minorUnits, payerNodes (settled_by===null), switchTrip}"
  - "AuthPage (the ONE shell-free screen): login <-> register, RHF+zod, inline invalid-credentials, ?next= open-redirect guard"
affects: [05-06, 05-07, 05-08, 05-09, 05-10, 05-11, 05-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Auth-bootstrap gate: ProtectedRoute renders null while ['me'] loads, Navigate /login on isError/!data, Outlet on success (retry:false; the reactive 401-refresh stays in the axios client)"
    - "ActiveTripProvider derives presentation-only facts (minorUnits via deriveMinorUnits, payerNodes via settled_by===null) — ZERO money math in the SPA"
    - "Route-as-mode auth: /login vs /register selects AuthPage mode; the Segmented toggle navigates so deep-links + back/forward behave"
    - "Two-401 discipline at the form: a LOGIN 400 is inline invalid-credentials (isLoginCredentialsError), never a refresh/redirect (Pitfall 2)"
    - "Trip-context layout route mounts ActiveTripProvider once for /trips/:tripId/* and renders screens via Outlet (context, not chrome — each screen composes its own AppShell active-nav)"

key-files:
  created:
    - frontend/src/app/routes.tsx
    - frontend/src/app/ProtectedRoute.tsx
    - frontend/src/app/ProtectedRoute.test.tsx
    - frontend/src/app/SessionProvider.tsx
    - frontend/src/app/ActiveTripProvider.tsx
    - frontend/src/features/auth/AuthPage.tsx
    - frontend/src/features/auth/authSchemas.ts
    - frontend/src/features/auth/AuthPage.test.tsx
    - frontend/src/features/auth/AuthPage.module.css
  modified:
    - frontend/src/main.tsx

key-decisions:
  - "SessionProvider wraps RouterProvider and shares the ['me'] cache key with ProtectedRoute — the guard + the provider issue ONE network call (TanStack dedupes by key)"
  - "The trip-context layout route supplies ActiveTripProvider CONTEXT only, not AppShell chrome — each screen composes its own AppShell so the per-screen active-nav contract (controlled, not URL-derived) is preserved"
  - "Register submits EXACTLY {email,password1,password2} — no name field (allauth ACCOUNT_SIGNUP_FIELDS has no display-name home); the mockup's Имя input is intentionally dropped"
  - "?next= is honored only when same-origin RELATIVE (single leading /, not //, no scheme); otherwise default to /trips (open-redirect guard, T-05-15)"
  - "Wave-5..7 screens are <div data-screen> placeholders in the route table so the IA is reachable + the table typechecks now; each is replaced by its real screen in its own plan"

patterns-established:
  - "Auth-bootstrap guard via useQuery(queryKeys.me(), getUser, retry:false)"
  - "Context providers (Session/ActiveTrip) expose a useX() hook that throws outside its provider"
  - "Router-driven test rigs: MemoryRouter + a sentinel destination route asserts navigation intent without a real jsdom navigation"

requirements-completed: ["EXP-02", "HIST-01", "HIST-02", "RPT-01", "RPT-02"]

# Metrics
duration: 8min
completed: 2026-05-31
---

# Phase 5 Plan 5: App Providers, Routing, ProtectedRoute & AuthPage Summary

**Wired the SPA skeleton — QueryClient + Router bootstrap, a GET /api/auth/user/ ProtectedRoute gate, Session + ActiveTrip context providers (data-driven minorUnits + payerNodes), and the shell-free login/register AuthPage (RHF+zod, inline invalid-credentials, open-redirect-guarded ?next=).**

## Performance

- **Duration:** 8 min
- **Started:** 2026-05-31T14:49:31Z
- **Completed:** 2026-05-31T14:57:21Z
- **Tasks:** 3
- **Files modified:** 10 (9 created, 1 modified)

## Accomplishments

- **App bootstrap (main.tsx):** `QueryClientProvider` (shared QueryClient, `refetchOnWindowFocus:false`, 30s staleTime) → `SessionProvider` → `RouterProvider`, with the load-bearing `tokens.css` → `design-system.css` import order preserved.
- **Route table (routes.tsx):** `createBrowserRouter` per DESIGN-BUILD-MANUAL §7 — public shell-free `/login` + `/register` → `AuthPage`; a `ProtectedRoute`-gated tree (`/` → `/trips`, `/trips`, `/trips/new`); a `/trips/:tripId/*` trip-context layout (`ActiveTripProvider`) with `index → balances` redirect plus `balances`, `expenses/new`, `expenses/:expenseId`, `history`, `reports`, `settle`. Waves 5-7 screens are placeholder `<div>`s.
- **ProtectedRoute:** `useQuery(['me'], getUser, {retry:false})` → null while loading, `<Navigate to="/login" replace/>` on 401/!data, `<Outlet/>` on 200. Proven by an MSW test exercising both the 401-redirect and 200-render paths (+ a no-flash-before-resolve case).
- **SessionProvider / ActiveTripProvider:** `useSession()` exposes the signed-in user from the shared `['me']` probe; `useActiveTrip()` exposes `{trip, persons, currency, minorUnits = deriveMinorUnits(currency), payerNodes = persons.filter(settled_by===null), switchTrip}` — presentation only, no money math.
- **AuthPage (shell-free):** mode from the route path, Segmented toggle navigates; RHF + `@hookform/resolvers` zod; login `{email,password}` / register `{email,password1,password2}` (no `name`); a login 400 renders the inline «Неверный email или пароль» Banner via `isLoginCredentialsError` (never a refresh); success clears the cache and navigates to a same-origin-validated `?next=` else `/trips`. Tests assert the creds-inline + no-redirect path and the exact register body (no `name`).

## Task Commits

Each task was committed atomically:

1. **Task 1: main.tsx providers + routes.tsx + SessionProvider + ActiveTripProvider** - `c26c0c1` (feat)
2. **Task 2: ProtectedRoute guard + test** - `046585b` (test) — the guard itself shipped in `c26c0c1`; this commit adds `ProtectedRoute.test.tsx`
3. **Task 3: AuthPage (login<->register, shell-free) + zod schemas + tests** - `6e9cedf` (feat)

**Plan metadata:** _(this commit)_ (docs: complete plan)

## Files Created/Modified

- `frontend/src/main.tsx` (modified) - App bootstrap: QueryClient + QueryClientProvider + SessionProvider + RouterProvider; style import order preserved.
- `frontend/src/app/routes.tsx` - react-router-dom 7 route table; ProtectedRoute-gated trip tree + trip-context layout; screen placeholders for waves 5-7.
- `frontend/src/app/ProtectedRoute.tsx` - GET /api/auth/user/ auth-bootstrap guard.
- `frontend/src/app/ProtectedRoute.test.tsx` - RTL+MSW: 401→/login, 200→Outlet, no-flash.
- `frontend/src/app/SessionProvider.tsx` - SessionProvider + useSession() over the shared ['me'] query.
- `frontend/src/app/ActiveTripProvider.tsx` - ActiveTripProvider + useActiveTrip() (currency/minorUnits/payerNodes/switchTrip).
- `frontend/src/features/auth/AuthPage.tsx` - shell-free login/register page.
- `frontend/src/features/auth/authSchemas.ts` - zod login + register schemas (no name).
- `frontend/src/features/auth/AuthPage.test.tsx` - login 200/400 + register mismatch/body tests.
- `frontend/src/features/auth/AuthPage.module.css` - screen-local auth grid/brand/reveal layout.

## Decisions Made

- **One `['me']` call for both the guard and the provider** — SessionProvider and ProtectedRoute share `queryKeys.me()`, so TanStack dedupes them into a single GET /api/auth/user/.
- **Layout route = context, not chrome** — `/trips/:tripId` mounts `ActiveTripProvider` and renders `<Outlet/>`; each screen still composes its own `AppShell` so the controlled active-nav contract (05-04) holds per screen.
- **No `name` on register** — the body is exactly the three allauth fields; the design's "Имя" input has no backend home and is dropped (consistent with the 05-03 register wrapper).
- **`?next=` open-redirect guard** — honored only for a same-origin relative path (single leading `/`, rejecting `//` and any scheme), else `/trips`.
- **Wave-5..7 placeholders** — the not-yet-built screens are `<div data-screen=…>` stubs so the table typechecks and the IA is navigable now; each is swapped for its real screen in its own plan.

## Deviations from Plan

None - plan executed exactly as written. (Two no-op refinements were made purely to satisfy explicit acceptance criteria: an `AppShell`-mentioning comment in `AuthPage.tsx` was reworded so the "grep `AppShell` returns NO match" criterion holds, and the `?next=` guard is documented inline — neither changes behavior.)

**Total deviations:** 0 auto-fixed.
**Impact on plan:** No bugs, missing-critical, blockers, or architectural changes encountered. No scope creep.

## Known Stubs

| File | Lines | Stub | Reason (intentional) |
|------|-------|------|----------------------|
| `frontend/src/app/routes.tsx` | route table | `<Placeholder screen="trips\|create-trip\|balances\|add-expense\|expense-detail\|history\|reports\|settle">` (`<div data-screen=…/>`) | Plan-mandated: "reference lightweight placeholder route elements (a `<div/>` stub) so the table typechecks; later plans replace the stubs with the real screens." Each screen is built in its own Wave-5..7 plan (05-06..05-11) and 05-12. The auth routes already mount the REAL AuthPage. |

These stubs are required to make the IA reachable before the screens exist; they do not block this plan's goal (boot the app + gate auth + provide trip context + ship the auth screen).

## Verification

- `npx tsc -b --noEmit` → exit 0.
- `npx vitest run` (full suite) → **151 passed (11 files)** — was 144/9 before this plan; +7 (3 ProtectedRoute + 4 AuthPage).
- `npx vitest run src/app/ProtectedRoute.test.tsx src/features/auth/AuthPage.test.tsx` → 7 passed.
- `npm run build` (tsc -b && vite build) → exit 0 (241 modules; CSS 22.77 kB / JS 472.81 kB).
- Token parity (`tokens.parity.test.ts`) → 45 passed (no token changes).
- No `scrollIntoView`, no `dangerouslySetInnerHTML`, no JWT in JS storage (httpOnly cookies via `withCredentials`).

## Threat surface

All four plan threats are addressed: T-05-14 (server-authoritative ProtectedRoute gate), T-05-15 (same-origin-relative `?next=` guard), T-05-16 (login 400 inline, no refresh), T-05-17 (React escaping, no `dangerouslySetInnerHTML`, no JWT in JS). No new security surface beyond the plan's threat model.

## Issues Encountered

None.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- **Ready for 05-06..05-12 (the screens).** The routing/context skeleton is in place: each Wave-5..7 plan replaces its `<Placeholder screen="…">` in `routes.tsx` with the real screen and composes `AppShell` with the correct `active` nav + `hrefFor` (trip-id-aware) + page-head.
- **Contracts the screens MUST use:**
  - `useActiveTrip()` (from `app/ActiveTripProvider`) → `{tripId, trip, persons, currency, minorUnits, payerNodes, isLoading, switchTrip}`. Pass `currency`/`minorUnits` into `<Money>`; build payer pickers from `payerNodes`.
  - `useSession()` (from `app/SessionProvider`) → `{user, isLoading}` for the `AppShell` rail foot (`accountName`/`accountEmail`).
  - `AppShell` props (05-04): `active` (the screen's NavItem), `variant` (`default`/`rootless`/`form-back`), `hrefFor` (must build `/trips/:tripId/...` links), `title`/`subtitle`, `tripName`/`currency`/`tripMeta`.
  - The trip-context layout already mounts `ActiveTripProvider` for `/trips/:tripId/*` — screens just call `useActiveTrip()`; they do NOT re-fetch the trip/persons.
- No blockers.

## Self-Check: PASSED

- All 9 created files + the SUMMARY exist on disk.
- All 3 task commits found in git log (`c26c0c1`, `046585b`, `6e9cedf`).
- All task acceptance criteria + the plan-level verification (full Vitest 151/151, `tsc -b --noEmit` 0, `npm run build` 0, token parity 45/45) re-confirmed green.

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
