---
phase: 05-responsive-react-web-app
plan: 03
subsystem: api
tags: [axios, csrf, jwt-refresh, msw, zod, tanstack-query, vitest, fixtures, react, contract]

# Dependency graph
requires:
  - phase: 05-responsive-react-web-app (05-01)
    provides: "frontend/ Vite 8 + React 19 + TS scaffold, Vitest jsdom harness (vitest run), msw 2.14.6 + axios 1.16.1 installed, dev proxy /api -> :8000, src/test/setup.ts (jest-dom only)"
  - phase: 05-responsive-react-web-app (05-02)
    provides: "api/dto.ts zod schemas (money z.string(), real snake_case, Paginated<T>); lib/errors.ts (toUiError/isLoginCredentialsError); lib/idempotency.ts (newIdempotencyKey)"
  - phase: 02/03/04 (backend contract)
    provides: "the REAL DRF routes/serializers + services dict-builders (cookie names tbp-access/tbp-refresh, JWT_AUTH_COOKIE_USE_CSRF, /api/auth/token/refresh/, setup_trip {trip,persons,categories}, cursor pagination on expenses+settlements)"
provides:
  - "frontend/src/api/csrf.ts — readCookie + Django default csrftoken/X-CSRFToken constants + isUnsafeMethod (safe-method allowlist)"
  - "frontend/src/api/client.ts — the single axios instance: baseURL /api, withCredentials; request interceptor attaches X-CSRFToken on unsafe methods; response interceptor refreshes ONCE on a protected 401 (shared promise dedupes concurrent) then retries, redirects /login on refresh failure, EXCLUDES auth endpoints (login/registration/token-refresh) from refresh (Pitfall 2); setRedirectToLogin test seam"
  - "frontend/src/api/queryKeys.ts — the CONTEXT-locked TanStack key factory (trips/trip/balances/history/reports/expense/receipt/me/persons/settlements) as readonly tuples"
  - "frontend/src/api/{auth,trips,expenses,settlements,receipts}.ts — typed wrappers for every consumed route, each zod-parsing the response at the boundary with the REAL field names"
  - "frontend/src/test/{setup.ts (jest-dom + shared MSW server lifecycle), handlers.ts (MSW 2.x handlers per consumed route), fixtures/greek-trip.ts (verbatim Greek-trip data reconciled to the REAL DTOs + all-settled + €0.00 + legacy negative)}"
  - "api/dto.ts additions: Category + TripSetupResult (the REDUCED setup body shape) + inferred types"
affects: [all later wave-2/wave-3 UI plans, balances, add-expense, history, reports, settle, auth, expense-detail, receipts, ProtectedRoute]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Axios cookie-JWT transport: ONE shared instance (baseURL /api, withCredentials). A request interceptor echoes the non-httpOnly csrftoken cookie into X-CSRFToken on unsafe methods only (GET/HEAD/OPTIONS/TRACE carry none). A response interceptor refreshes ONCE on a protected 401 via a single shared in-flight promise (concurrent 401s dedupe to one refresh), retries the original, and on refresh failure redirects /login — auth endpoints (login/registration/token-refresh) are excluded so a login 400/401 is surfaced, never refreshed (Pitfall 2)."
    - "Typed endpoint wrappers: one thin async fn per consumed route, each Schema.parse(res.data) at the boundary (don't trust the wire, T-05-09); REAL field names only (participations rows carrying ate+drank, alcohol[].kind volume/item, payments[].payer, from_payer/to_payer, password1/password2, no note, no register display field); trip in the BODY for the flat router; Idempotency-Key header on the composite POST; receipts served ONLY via the auth-gated /api/receipts/:id/ path (T-05-10)."
    - "Reduced-shape setup DTO: POST /api/trips/setup/ returns {trip(no created_at), persons(no trip/status), categories} — its own TripSetupResult schema, NOT the full Trip/Person DTOs (which would over-require fields the setup body omits)."
    - "Cursor-list wrappers return z.infer of the constructed Paginated(Row) schema (ExpensePageT/SettlementPageT) — NOT the hand-written PaginatedT<T> (whose required next: string|null mismatched zod's inferred optional)."
    - "MSW harness: a SINGLE shared server (src/test/handlers.ts) whose lifecycle is owned by setup.ts (listen/reset/close, onUnhandledRequest:bypass); tests override per-case via server.use(...). A second file-local setupServer conflicts with the shared one (handler resolution across two interceptor servers is non-deterministic) — so client.test.ts uses the shared server. Handler URLs use the */api/... wildcard host (the relative /api baseURL resolves against the jsdom origin)."
    - "Fixtures are typed via the inferred DTO types AND asserted to parse through the zod schema (build-time + test-time drift guard); money is ALWAYS a string; a legacy/design-shaped (perPayer/payerId/net, money-as-number) payload FAILS Balances.safeParse."

key-files:
  created:
    - frontend/src/api/csrf.ts
    - frontend/src/api/client.ts
    - frontend/src/api/client.test.ts
    - frontend/src/api/queryKeys.ts
    - frontend/src/api/auth.ts
    - frontend/src/api/trips.ts
    - frontend/src/api/expenses.ts
    - frontend/src/api/settlements.ts
    - frontend/src/api/receipts.ts
    - frontend/src/test/handlers.ts
    - frontend/src/test/fixtures/greek-trip.ts
    - frontend/src/test/fixtures/greek-trip.test.ts
  modified:
    - frontend/src/test/setup.ts
    - frontend/src/api/dto.ts
    - .planning/phases/05-responsive-react-web-app/05-VALIDATION.md

key-decisions:
  - "The 401-refresh redirect is routed through an injectable setRedirectToLogin seam (default window.location.assign('/login')) so the test asserts the redirect INTENT with a spy — jsdom cannot perform a real navigation, and the plan explicitly permits injecting a redirect callback."
  - "client.test.ts uses the SHARED MSW server (server.use per-test) instead of a second file-local setupServer: once setup.ts started the global server, two stacked interceptor servers resolved handlers non-deterministically (the global token/refresh 200 shadowed the test's 401). Importing the shared server and prepending per-test overrides is deterministic and reset by setup.ts's afterEach."
  - "Cursor-paginated list wrappers (listExpenses/listSettlements) return z.infer<typeof Paginated(Row)> (ExpensePageT/SettlementPageT) rather than the 05-02 hand-written PaginatedT<T>: PaginatedT declares next: string|null (required) but zod infers next?: string from the .nullable() field, a TS2322 mismatch. Inferring from the actual schema is the single source of truth and typechecks."
  - "TripSetupResult is a dedicated reduced schema (trip without created_at; persons without trip/status; categories {id,name,supports_alcohol}) added to dto.ts, mirroring services.setup_trip's verbatim 201 body (L1019-1034) — reusing the full Trip/Person DTOs would wrongly require created_at/trip/status the setup body omits. Screens re-fetch full rows from the list endpoints."
  - "listSettlements returns Paginated(Settlement) (the REAL SettlementViewSet.pagination_class = LedgerCursorPagination), not a plain array, even though the plan/fixtures phrasing said 'a Settlement[] feed' — the wrapper must parse the real wire. /trips/ and /persons/ stay plain arrays (no DEFAULT_PAGINATION_CLASS)."
  - "Comments in settlements.ts/auth.ts were reworded so the acceptance greps for the absent fields (settlement `note`, register `name`) return ZERO matches even in prose — the deliberate absence is described without using the literal banned token (mirrors the 05-02 multi-line money-object precedent)."

patterns-established:
  - "One shared axios client is the ONLY HTTP entry; every wrapper imports `api` from client.ts and parses through a zod DTO. No screen calls axios directly."
  - "queryKeys factory returns `as const` readonly tuples so TanStack Query matches them structurally for partial invalidation (balances/history/reports after an expense mutation)."
  - "Shared MSW server + reconciled Greek-trip fixtures back ALL later component tests; fixtures double as the build-time/test-time contract guard via the inferred-type + .parse assertion."

requirements-completed: ["EXP-02", "HIST-01", "HIST-02", "RPT-01", "RPT-02"]

# Metrics
duration: 20min
completed: 2026-05-31
---

# Phase 5 Plan 03: API Client + Endpoint Wrappers + MSW Test Harness Summary

**The SPA's shared axios cookie-JWT client (X-CSRFToken on unsafe methods + a single 401→refresh-once→retry→/login interceptor that excludes auth endpoints), typed zod-parsing wrappers for every consumed route, the CONTEXT-locked TanStack query-key factory, and the Wave-0 MSW harness — `setup.ts` + handlers returning the REAL DTO shapes + the verbatim Greek-trip fixtures reconciled to those shapes (incl. all-settled + €0.00 + a legacy negative).**

## Performance

- **Duration:** 20 min
- **Started:** 2026-05-31T17:24:00Z (approx; after 05-04 metadata commit)
- **Completed:** 2026-05-31T14:44:00Z
- **Tasks:** 3
- **Files modified:** 15 (12 created + 3 modified, all under `frontend/` except the VALIDATION flag flip)

## Accomplishments
- **`api/csrf.ts` + `api/client.ts`** — the single shared axios instance (`baseURL:/api`, `withCredentials`). A request interceptor attaches `X-CSRFToken` from the `csrftoken` cookie on unsafe methods only; a response interceptor refreshes **once** on a protected 401 via one shared in-flight promise (concurrent 401s dedupe to a single refresh), retries the original request, redirects `/login` on refresh failure, and **excludes** `/auth/login/` `/auth/registration/` `/auth/token/refresh/` from the refresh path (Pitfall 2). `client.test.ts` (MSW) proves all four behaviors across 10 cases.
- **`api/queryKeys.ts`** — the CONTEXT-locked key factory (`trips`/`trip`/`balances`/`history`/`reports`/`expense`/`receipt`/`me`/`persons`/`settlements`) as `as const` readonly tuples.
- **`api/{auth,trips,expenses,settlements,receipts}.ts`** — a typed wrapper per consumed route, each `Schema.parse(res.data)` at the boundary, using the REAL field names: `login`/`logout`/`getUser`/`refresh`/`register` (email+`password1`/`password2`); `listTrips`/`getTrip`/`setupTrip`(→`{trip,persons,categories}`)/`listPersons`(`?trip=`)/`getBalances`/`getReports`; `createExpense`(+`Idempotency-Key`)/`listExpenses`(cursor)/`getExpense`/`editExpense`/`deleteExpense`(`{reason}`)/`restoreExpense`; `listSettlements`(cursor)/`createSettlement`(`from_payer`/`to_payer`)/`restoreSettlement`; `uploadReceipt`(multipart `file`)/`receiptUrl`(auth-gated `/api/receipts/:id/`).
- **`test/setup.ts` + `test/handlers.ts` + `test/fixtures/greek-trip.ts`** — `setup.ts` wires jest-dom + the shared MSW server lifecycle (`beforeAll listen`/`afterEach reset`/`afterAll close`). `handlers.ts` returns the fixtures for every consumed route (`setupServer(...handlers)` exported). The Greek-trip fixtures (6 people → 3 payer nodes + 3 dependents) are shaped to the REAL DTOs — `Balances {per_payer,edges}` (money strings) + an all-settled (`edges:[]`) variant, a flat `Paginated(ExpenseRead)` history with a `disabled` row, an `ExpenseResult {expense,breakdown,balances}` detail, `Reports {by_category(incl €0.00),by_payer}`, a settlement feed, a `ReceiptRead`, and a legacy/design-shaped negative payload. `greek-trip.test.ts` asserts every fixture parses through its DTO and the legacy payload fails `safeParse`.
- **Full verification green:** full Vitest suite **144/144** (9 files; no 05-01/05-02 regression); `tsc -b --noEmit` exit 0; `npm run build` exit 0. Wave 0 test infrastructure is complete → `05-VALIDATION.md` `nyquist_compliant: true`, `wave_0_complete: true`.

## Task Commits

Each task was committed atomically (local-only — never pushed):

1. **Task 1: axios client (csrf.ts + client.ts) + MSW client test** - `762af42` (feat)
2. **Task 2: typed endpoint wrappers + queryKeys.ts (zod-parsed)** - `b2ec5a7` (feat)
3. **Task 3: Vitest setup + MSW handlers + reconciled Greek-trip fixtures** - `5628fdd` (feat)

**Plan metadata:** committed with this SUMMARY (docs: complete plan).

## Files Created/Modified
- `frontend/src/api/csrf.ts` - readCookie + csrftoken/X-CSRFToken constants + isUnsafeMethod.
- `frontend/src/api/client.ts` - the shared axios instance + CSRF and single-401-refresh interceptors + setRedirectToLogin seam.
- `frontend/src/api/client.test.ts` - MSW proof of CSRF-on-POST, one-refresh-on-401+retry, concurrent dedupe, refresh-fail→login, auth-endpoint-not-refreshed (uses the shared server).
- `frontend/src/api/queryKeys.ts` - the CONTEXT-locked TanStack key factory.
- `frontend/src/api/auth.ts` - login/logout/getUser/refresh/register wrappers (zod-parsed body).
- `frontend/src/api/trips.ts` - listTrips/getTrip/setupTrip/listPersons/getBalances/getReports.
- `frontend/src/api/expenses.ts` - createExpense(Idempotency-Key)/listExpenses(cursor)/getExpense/editExpense/deleteExpense/restoreExpense + ExpenseWriteBody.
- `frontend/src/api/settlements.ts` - listSettlements(cursor)/createSettlement/restoreSettlement + SettlementWriteBody.
- `frontend/src/api/receipts.ts` - uploadReceipt(multipart)/receiptUrl(auth-gated serve path).
- `frontend/src/test/handlers.ts` - MSW 2.x handlers per consumed route + the shared `server`.
- `frontend/src/test/fixtures/greek-trip.ts` - the reconciled Greek-trip fixtures (+ all-settled, €0.00, legacy negative).
- `frontend/src/test/fixtures/greek-trip.test.ts` - fixtures parse through the DTOs; legacy payload fails safeParse.
- `frontend/src/test/setup.ts` - jest-dom + the shared MSW server lifecycle (MODIFIED).
- `frontend/src/api/dto.ts` - added Category + TripSetupResult schemas + inferred types (MODIFIED).
- `.planning/phases/05-responsive-react-web-app/05-VALIDATION.md` - nyquist_compliant/wave_0_complete → true (MODIFIED).

## Decisions Made
See `key-decisions` frontmatter. Most consequential: (1) `client.test.ts` uses the **shared** MSW server, not a second file-local one, because two stacked interceptor servers resolve handlers non-deterministically once `setup.ts` started the global server; (2) the 401→login redirect is routed through an injectable `setRedirectToLogin` seam so the test asserts intent without a real jsdom navigation; (3) cursor-list wrappers return `z.infer<typeof Paginated(Row)>` (not the 05-02 `PaginatedT<T>`, whose required `next` mismatched zod's inferred optional); (4) `TripSetupResult` is a dedicated reduced schema mirroring `setup_trip`'s real 201 body, not the full Trip/Person DTOs.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Cursor-list wrappers' return type `PaginatedT<T>` mismatched the zod-inferred shape**
- **Found during:** Task 2 (`listExpenses`/`listSettlements`)
- **Issue:** Annotating the wrappers `Promise<PaginatedT<ExpenseReadT>>` failed `tsc` (TS2322): the 05-02 hand-written `PaginatedT<T>` declares `next: string | null` (required), but `Paginated(Row).parse(...)` infers `next?: string` (optional, from `z.string().nullable()`). The hand-written generic and the schema disagreed.
- **Fix:** Build the page schema as a `const` (`ExpensePage`/`SettlementPage = Paginated(Row)`) and return its `z.infer` (`ExpensePageT`/`SettlementPageT`) — inferring from the actual schema is the single source of truth and typechecks.
- **Files modified:** frontend/src/api/expenses.ts, frontend/src/api/settlements.ts
- **Verification:** `npx tsc -b --noEmit` exit 0.
- **Committed in:** `b2ec5a7` (Task 2 commit)

**2. [Rule 3 - Blocking] A second file-local MSW server in client.test.ts conflicted with the shared server**
- **Found during:** Task 3 (after `setup.ts` started the shared server)
- **Issue:** `client.test.ts` (written in Task 1) ran its own `setupServer()`. Once Task 3's `setup.ts` started the global shared server, both interceptor servers were active and handler resolution across them was non-deterministic — the shared `*/api/auth/token/refresh/` 200 handler shadowed the test's per-case 401, failing 4 of 10 client tests.
- **Fix:** Refactored `client.test.ts` to import the **shared** `server` from `../test/handlers` and register per-test handlers via `server.use(...)` (setup.ts owns listen/reset/close). Removed the file-local `setupServer`/`beforeAll`/`afterAll`.
- **Files modified:** frontend/src/api/client.test.ts
- **Verification:** `npx vitest run src/api/client.test.ts` 10/10; full suite 144/144.
- **Committed in:** `5628fdd` (Task 3 commit — the client.test.ts refactor was part of wiring the shared harness)

**3. [Rule 2 - Missing Critical] TripSetupResult + Category DTOs were absent (needed for the setup wrapper to parse)**
- **Found during:** Task 2 (`setupTrip`)
- **Issue:** `POST /api/trips/setup/` returns a REDUCED body (`{trip(no created_at), persons(no trip/status), categories}`, verified verbatim from `services.setup_trip` L1019-1034). No DTO existed for it, and reusing the full `Trip`/`Person` schemas would wrongly reject the setup body (it omits `created_at`/`trip`/`status`).
- **Fix:** Added `Category` and `TripSetupResult` zod schemas (+ inferred types) to `api/dto.ts`; `setupTrip` parses through `TripSetupResult`. No existing DTO/test changed.
- **Files modified:** frontend/src/api/dto.ts
- **Verification:** `tsc -b --noEmit` exit 0; existing dto.test.ts still 100% green within the 144-test suite.
- **Committed in:** `b2ec5a7` (Task 2 commit)

---

**Total deviations:** 3 auto-fixed (1 type-mismatch bug, 1 blocking test-harness conflict, 1 missing-critical DTO).
**Impact on plan:** All three were necessary to make the plan's own `<verify>`/acceptance gates pass. No scope creep, no backend/domain/Python files touched, no contract change (the new DTO mirrors the real setup body verbatim). All code under `frontend/` except the VALIDATION flag flip the plan's verification step mandated.

## Issues Encountered
- **MSW + axios under jsdom:** axios uses the XHR adapter under jsdom; MSW 2.x intercepts it, but handler URLs must use the `*/api/...` wildcard host because the relative `/api` baseURL resolves against the (non-`localhost`) jsdom origin. Verified with a throwaway smoke test before writing the suite.
- **Two MSW servers:** see Deviation 2 — the resolution is "one shared server, per-test `server.use`".

## User Setup Required
None - no external service configuration required. (Live end-to-end API integration + the Docker frontend image smoke remain deferred HUMAN-UAT per VALIDATION.md; this wave's tests run entirely against MSW.)

## Next Phase Readiness
- **Wave 0 is complete.** Every later 05-* screen plan can now: call a typed wrapper from `api/*.ts` (responses zod-parsed), key its queries via `queryKeys`, and run its component tests against the shared MSW server with the reconciled Greek-trip fixtures.
- The axios client's CSRF + 401-refresh contract is proven; `ProtectedRoute` (a later plan) can rely on `GET /auth/user/` 401 → refresh/redirect behavior.
- No blockers. (The receipt serve handler returns metadata as a stand-in; a real byte-stream is exercised only at HUMAN-UAT.)

## Self-Check: PASSED

(see appended verification below)

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
