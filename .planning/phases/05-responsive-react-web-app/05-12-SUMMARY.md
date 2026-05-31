---
phase: 05-responsive-react-web-app
plan: 12
subsystem: ui
tags: [react, react-router, vite, vitest, msw, a11y, docker, nginx, states]

# Dependency graph
requires:
  - phase: 05-05
    provides: routes.tsx skeleton (ProtectedRoute-gated tree + ActiveTripProvider /trips/:tripId/* layout + AuthPage); the Placeholder stubs this plan replaces
  - phase: 05-06
    provides: TripsPage, CreateTripPage (the trip list + create screens)
  - phase: 05-07
    provides: BalancesPage (home + /trips/:tripId redirect target), SettlePage (the balances-edge → settle router-state {from,to,amt} contract), AllSettled
  - phase: 05-08
    provides: AddExpensePage (the composite expense-entry screen)
  - phase: 05-09
    provides: ExpenseDetailPage (the "show the math" detail screen)
  - phase: 05-10
    provides: HistoryPage (the chronological ledger)
  - phase: 05-11
    provides: ReportsPage (by_category + by_payer + net balances)
  - phase: 05-04
    provides: state primitives (Skeleton/EmptyState/Banner/ErrorState/Status/Card/Button/Chip), AppShell
  - phase: 05-01
    provides: Style-Dictionary tokens pipeline (npm run tokens → tokens.css) + the parity test
provides:
  - "routes.tsx: every screen wired into the route table (placeholders gone); the whole app is in the module graph so `npm run build` exercises every screen"
  - "routes.test.tsx: a lightweight RTL+MSW routing smoke (createMemoryRouter): /login → shell-free AuthPage, /balances → BalancesPage, /trips/:id → redirect to balances"
  - "SessionExpiredCard: the 401 session-expired surface (.card.flat lock card, «Войти снова» → /login, optional countdown auto-redirect, prefers-reduced-motion-aware)"
  - "states.test.tsx: proves the six cross-cutting readings (loading/empty/all-settled/retryable-error/403/session-expired) are visually + behaviorally distinct"
  - "a11y.sweep.test.tsx: a static phase gate — NO real .scrollIntoView( call (T-05-39) and NO dangerouslySetInnerHTML= prop (T-05-40) across src/, focusable+named interactive controls, token-parity re-check"
  - "frontend Docker image (multi-stage node:22 build → nginx static serve + /api proxy) + an append-only docker-compose `frontend` service"
affects: [05-verify, milestone-v1]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Eager route wiring: every screen is a direct import in routes.tsx (no lazy/Suspense) so the production build pulls the WHOLE app into the module graph (a build is now a full-app smoke)"
    - "Routing smoke via createMemoryRouter over the EXPORTED `routes` tree (same elements, controllable initialEntries), wrapped to mirror main.tsx's provider order (QueryClientProvider → SessionProvider → RouterProvider) so screens that call useSession() resolve"
    - "State-distinctness test: render every cross-cutting reading and assert UNIQUE identity (alert role vs calm card vs warm invitation vs celebrated success; unique headline copy) so the readings can never collapse into one"
    - "Static design-ban gate: a Node fs walk of src/ that matches USAGE (`.scrollIntoView(` call / `dangerouslySetInnerHTML=` prop) not prose, self-excludes the scanner file, and lists offenders by path:line"
    - "Single-origin SPA container: nginx serves the built dist/ with a history fallback (try_files $uri /index.html) and reverse-proxies /api → web:8000 (httpOnly cookie-JWT stays first-party, no CORS)"

key-files:
  created:
    - frontend/src/app/routes.test.tsx
    - frontend/src/components/SessionExpiredCard.tsx
    - frontend/src/components/states.test.tsx
    - frontend/src/a11y.sweep.test.tsx
    - frontend/Dockerfile
    - frontend/nginx.conf
    - frontend/.dockerignore
  modified:
    - frontend/src/app/routes.tsx
    - frontend/src/components/index.ts
    - frontend/src/features/expense-detail/ExpenseDetailPage.module.css
    - docker-compose.yml

key-decisions:
  - "Eager screen imports in routes.tsx (no React.lazy): the plan made lazy optional; eager imports guarantee the whole app is in the module graph so `npm run build` is a true full-app smoke (and the 279-module bundle at 6-user scale needs no code-split — the chunk-size note is advisory)"
  - "Exported the `routes` array (alongside the existing `router`) so the smoke test rebuilds the EXACT route tree with createMemoryRouter; main.tsx still consumes `router` unchanged"
  - "SessionExpiredCard is a NEW dedicated component (not reusing ErrorState variant='expired'): the plan + states.md require a distinct 401 surface with «Войти снова» → /login and a self-contained countdown auto-redirect; it honors prefers-reduced-motion by SKIPPING the JS timer (the shared CSS media query already freezes any animation)"
  - "The a11y sweep matches USAGE not mentions (`.scrollIntoView(` / `dangerouslySetInnerHTML=`) and self-excludes: comments that DOCUMENT the ban (the screens say «NEVER scrollIntoView») must not trip the gate, but a real call/prop must"
  - "docker-compose frontend service is strictly APPEND-ONLY (19 insertions, 0 deletions) — web/db services + pgdata/media volumes byte-unchanged; the full image smoke stays DEFERRED HUMAN-UAT (UAT-2, no daemon on the dev host) while `docker compose config` validates the wiring"

patterns-established:
  - "Route table exposes its tree (`export const routes`) for test reuse; the BrowserRouter (`router`) is built from it"
  - "Phase-closing static gates run as Vitest tests (Node fs walk of src/) — design bans become executable, fail by naming offender path:line"

requirements-completed: ["EXP-02", "HIST-01", "HIST-02", "RPT-01", "RPT-02"]

# Metrics
duration: 19min
completed: 2026-05-31
---

# Phase 5 Plan 12: Integration Close — Routes Wiring, Cross-Cutting States & Docker Frontend Summary

**Wired every wave-5 screen into `routes.tsx` (placeholders gone → the whole app is in the build's module graph), shipped the 401 SessionExpiredCard plus a six-state distinctness test and a static a11y/responsive sweep (no `scrollIntoView`/no server-text `innerHTML` + token parity), and appended an append-only multi-stage nginx `frontend` docker-compose service.**

## Performance

- **Duration:** 19 min
- **Started:** 2026-05-31T16:48:00Z
- **Completed:** 2026-05-31T17:07:30Z
- **Tasks:** 3
- **Files modified:** 11 (7 created, 4 modified)

## Accomplishments

- **Every screen reachable (Task 1):** replaced all eight wave-5 `<Placeholder>` route elements in `routes.tsx` with the real screens (AuthPage, TripsPage, CreateTripPage, BalancesPage, AddExpensePage, ExpenseDetailPage, HistoryPage, ReportsPage, SettlePage), under the existing `ProtectedRoute` + `ActiveTripProvider` layout. The `/trips/:tripId/*` subtree mounts under the real `ActiveTripProvider` so each screen's `useActiveTrip()` resolves; the balances-edge → settle router `state` `{from,to,amt}` contract is preserved (SettlePage shares the same provider). A lightweight `routes.test.tsx` (createMemoryRouter over the exported tree) proves `/login` mounts the shell-free AuthPage, `/balances` mounts BalancesPage, and `/trips/:id` redirects to balances. The full app (279 modules, up from 241) is now in the production module graph — `npm run build` exercises every screen.
- **Cross-cutting states (Task 2):** a dedicated `SessionExpiredCard` (the 401 calm `.card.flat` lock card with «Войти снова» → `/login` + an optional auto-redirect countdown, `prefers-reduced-motion`-aware), re-exported from the components barrel. `states.test.tsx` renders all six canonical readings and asserts each is distinct (loading skeleton with `aria-busy` and no digits, warm `EmptyState` invitation, celebrated `AllSettled`, retryable `ErrorState` alert, no-retry 403 alert, calm session-expired card) — no two collapse into one. `a11y.sweep.test.tsx` statically forbids any real `.scrollIntoView(` call (T-05-39) or `dangerouslySetInnerHTML=` prop (T-05-40) across all of `src/`, asserts Button/Chip are focusable + named, and re-checks token parity.
- **Docker parity (Task 3, deferrable/last):** a multi-stage `frontend/Dockerfile` (node:22 → `npm ci` + `npm run tokens` + `npm run build`, then nginx:alpine serving `dist/`), `frontend/nginx.conf` (SPA history fallback `try_files $uri /index.html` + `/api` reverse-proxy to `http://web:8000`), `frontend/.dockerignore`, and an **append-only** `frontend` service in `docker-compose.yml` (`build ./frontend`, `depends_on: web`, `5173:80`). `docker compose config` validates (exit 0); the full image smoke stays deferred HUMAN-UAT (UAT-2).

## Task Commits

Each task was committed atomically:

1. **Task 1: wire all screens into routes.tsx + routing smoke test** — `dd1c056` (feat)
2. **Task 2: SessionExpiredCard + cross-cutting states test + a11y sweep** — `5ea7833` (feat)
3. **Task 3 (deferrable, last): frontend Dockerfile + nginx + append-only compose service** — `7be7a84` (chore)

**Plan metadata:** _(this commit)_ (docs: complete plan)

## Files Created/Modified

- `frontend/src/app/routes.tsx` (modified) — every screen imported + mounted in place of the wave-5 placeholders; exports the `routes` tree for the smoke test; `router` built from it.
- `frontend/src/app/routes.test.tsx` — RTL+MSW routing smoke (createMemoryRouter): /login → AuthPage, /balances → BalancesPage, /trips/:id → balances redirect.
- `frontend/src/components/SessionExpiredCard.tsx` — the 401 session-expired surface (lock card, «Войти снова» → /login, countdown, reduced-motion-aware).
- `frontend/src/components/index.ts` (modified) — re-exports SessionExpiredCard.
- `frontend/src/components/states.test.tsx` — the six-state distinctness proof.
- `frontend/src/a11y.sweep.test.tsx` — static no-scrollIntoView / no-server-text-innerHTML gate + focusable-controls + token-parity re-check.
- `frontend/src/features/expense-detail/ExpenseDetailPage.module.css` (modified) — comment-only fix: a stray `*/` inside the prose `.stack-*/.t-*` had prematurely closed the CSS comment.
- `frontend/Dockerfile` — multi-stage node:22 build → nginx:alpine static serve.
- `frontend/nginx.conf` — SPA history fallback + /api proxy_pass to web:8000.
- `frontend/.dockerignore` — node_modules/dist/env out of the build context.
- `docker-compose.yml` (modified) — APPEND-ONLY frontend service (web/db/volumes untouched).

## Decisions Made

- **Eager (not lazy) screen imports** in `routes.tsx` — the plan made `React.lazy` optional; eager imports guarantee the whole app is in the module graph so `npm run build` is a genuine full-app smoke. At 6-user scale the 575 kB JS bundle needs no code-splitting (the chunk-size warning is advisory; build exit 0).
- **Exported the `routes` array** alongside the existing `router` so the smoke test rebuilds the exact tree via `createMemoryRouter`; `main.tsx` keeps importing `router` unchanged.
- **A dedicated SessionExpiredCard** (not reusing `ErrorState variant="expired"`) — states.md + the plan require a distinct 401 surface with its own «Войти снова» → /login affordance and a self-contained countdown; reduced-motion is honored by skipping the JS timer (the shared CSS already freezes animation).
- **The sweep matches usage, not prose, and self-excludes** — screens legitimately *document* the ban in comments («NEVER scrollIntoView»); the gate must only trip on a real `.scrollIntoView(` call or `dangerouslySetInnerHTML=` prop.
- **docker-compose change is strictly append-only** (19 insertions, 0 deletions); the full image smoke stays deferred HUMAN-UAT.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed a stray `*/` in ExpenseDetailPage.module.css that broke the production build**
- **Found during:** Task 1 (wiring — `npm run build`)
- **Issue:** Wiring `ExpenseDetailPage` put its CSS module into the production module graph for the first time (the route was previously a placeholder, so vite never parsed this file). The opening comment's prose `.card/.section-label/.stack-*/.t-*/.field/` contains the literal `*/` (inside `.stack-*/`), which **prematurely closed the CSS comment**; everything after it parsed as live CSS and a later apostrophe (`screen's`) tripped PostCSS «Unclosed string» at 7:26 — `npm run build` failed.
- **Fix:** Comment-only edit — changed the prose glob tokens `.stack-*/.t-*` to `.stack-x/.t-x` so the comment no longer embeds a `*/` terminator. Zero CSS-rule changes.
- **Files modified:** frontend/src/features/expense-detail/ExpenseDetailPage.module.css
- **Verification:** `npm run build` exits 0 (279 modules transformed); a tree-wide grep confirms this was the only `*/`-in-comment occurrence under `frontend/src`.
- **Committed in:** `dd1c056` (Task 1 commit)

---

**Total deviations:** 1 auto-fixed (1 bug).
**Impact on plan:** The fix was required for the plan's core acceptance criterion (`npm run build` exit 0 with every screen in the module graph). It is a comment-only change with no behavioral effect and no scope creep — all work stayed inside `frontend/`.

## Threat Flags

None — no new security surface beyond the plan's threat model. The router gates protected routes behind `ProtectedRoute` (unchanged), the nginx `/api` proxy is the only new network path (documented, single-origin), and the docker-compose edit is append-only (secrets stay in `.env`, never in the SPA bundle). The four registered threats are mitigated: T-05-39 (no `scrollIntoView` — sweep gate), T-05-40 (no server-text `dangerouslySetInnerHTML` — sweep gate), T-05-41 (append-only compose, validated), T-05-42 (SessionExpiredCard surfaces 401 → /login).

## Issues Encountered

- **a11y sweep self-matching (resolved during Task 2):** the first scanner draft matched bare substrings, so it flagged (a) screen comments that *document* the ban («NEVER scrollIntoView») and (b) the scanner's own source. Resolved by matching the usage form (`.scrollIntoView(` / `dangerouslySetInnerHTML=`) and excluding the scanner file from the walk — the gate now trips only on real usage. A test-authoring refinement; no product code was at fault (the codebase has zero real `scrollIntoView` calls / server-text `innerHTML`).

## User Setup Required

None — no external service configuration required. (The frontend Docker image smoke is DEFERRED HUMAN-UAT — see `05-HUMAN-UAT.md` UAT-2; the SPA dev flow uses the Vite proxy, which already works.)

## Next Phase Readiness

- **Phase 5 is code-complete and ready for `/gsd-verify-work`.** The full Vitest suite is green (295/295, 29 files), `tsc -b --noEmit` exits 0, `npm run build` exits 0 (full app in the module graph), token parity holds (`npm run tokens` → clean `git diff`), and `docker compose config` validates.
- **Deferred HUMAN-UAT (05-HUMAN-UAT.md):** UAT-1 (SPA ↔ live API end-to-end) and UAT-2 (frontend Docker image build + up + serve + /api proxy) remain manual — the Docker daemon and a live backend are absent on the dev host. The `frontend` service + Dockerfile are now in place so UAT-2 is runnable on a Docker host.
- **No blockers.** All 12 plans of Phase 5 now have summaries.

## Self-Check: PASSED

- All 7 created files + the 4 modified files exist on disk (verified below).
- All 3 task commits found in git log (`dd1c056`, `5ea7833`, `7be7a84`).
- Plan-level verification re-confirmed green: full Vitest 295/295 (29 files), `tsc -b --noEmit` 0, `npm run build` 0 (279 modules), token parity clean, `docker compose config` 0 (services: db/frontend/web; volumes: media/pgdata).
- Acceptance criteria all PASS: all 9 screens wired + no Placeholder/data-screen in routes.tsx; SessionExpiredCard «Войти снова» + barrel re-export; states.test 6 distinct states; a11y.sweep no-scrollIntoView/no-innerHTML + parity; Dockerfile node:22 + npm run build + npm run tokens; nginx try_files + proxy_pass; compose frontend present, web/db/pgdata/media unchanged (append-only, 0 deletions).
- Scope clean: no backend/, domain/, or Python-tests files touched; the docker-compose change is append-only.

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
