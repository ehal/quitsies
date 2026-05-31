# Phase 5: Responsive React Web App - Research

**Researched:** 2026-05-31
**Domain:** Greenfield React 19 SPA (Vite 8 + TS) consuming an existing Django/DRF cookie-JWT API; Style Dictionary v5 token pipeline; zero client money math
**Confidence:** HIGH (backend contract read from source + verified OpenAPI schema; stack versions verified on npm registry; design system read verbatim)

## Summary

This phase builds the first user-facing surface: a responsive React SPA that consumes the Phase 2–4 Django/DRF API and **holds zero money math**. Everything the SPA needs already exists server-side — the research below maps the *exact* request/response field names, status codes, error-code catalog, auth cookie/CSRF mechanism, and the `Idempotency-Key` contract by reading `backend/apps/{expenses,trips,accounts}/*.py` and `config/settings/base.py` directly, then generating and inspecting the drf-spectacular OpenAPI schema (2188 lines, 26 paths). The single most important deliverable is the **reconciliation table** (§"Design-Doc → Real-API Reconciliation"): the Open Design docs describe an idealized API (`POST /trips/:id/expenses`, `422`, a rich `SplitResult`, server-grouped history days, a per-person food/alcohol breakdown) that **does not match the real backend** (`POST /api/expenses/` with `trip` in the body, domain errors are `400 {code, detail}` not `422`, history is a *flat* cursor list of bare `ExpenseRead` rows, the breakdown is `{per_individual, per_payer_charge, per_payer_balance}` with no per-person food/alcohol split). The frontend's data layer must adapt every one of these.

The design pipeline is mandatory (Success Criterion #4): `design/tokens.json` (W3C DTCG) → a **custom Style Dictionary v5 `name`-transform** that emits the *exact flat variable names* `design-system.css` already consumes (`space.4`→`--sp-4`, `radius.md`→`--r-md`, `shadow.e1`→`--e1`, `color.semantic.fg-muted`→`--fg-muted`). tokens.json is **missing** several values the hand-tuned CSS uses (`surface-raised`, `accent-ring`) and has **value drift** on others (`ease-spring`, `bg`, `credit`, `debit`); these must be added/aligned to a build-input copy so the generated `tokens.css` reproduces the look, verified against `design/balances.html`.

**Primary recommendation:** Build a thin typed API client (`src/api/`) with hand-written **zod** DTOs derived from the real serializers (not the design docs, not OpenAPI codegen), an axios instance with `withCredentials: true` + a CSRF-header interceptor + a single 401→refresh-once→`/login` interceptor, and TanStack Query keys/invalidation per CONTEXT. Port `design-system.css` verbatim (drop its `:root`), generate `tokens.css` from the SD pipeline, and build thin React wrappers over the CSS classes. Enforce "no client money math" with a Vitest assertion suite. All amounts are server strings rendered via `Intl.NumberFormat` through a single `Money` component.

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Stack (project CLAUDE.md is binding):**
- **Vite 8 + React 19.2 + TypeScript 5.x** (design manual says React 18 — IGNORE, follow the project's React 19). **react-router-dom 7**, **@tanstack/react-query 5**, **axios 1** (`withCredentials`), **react-hook-form 7.76 + zod 4 + @hookform/resolvers 5**, **style-dictionary 5**. Node 22 (confirmed locally; satisfies Vite 8).
- **No UI component library / no Tailwind/MUI/Chakra/shadcn** — thin React wrappers over `design-system.css` classes only.
- **Icons:** hand-port the inline line-SVGs from the mockups into a small `Icon` module (single 1.75 stroke, Lucide/Feather style, no emoji). Zero icon dependency.

**Design pipeline (Success Criterion #4 — Style Dictionary is mandatory):**
- **Style Dictionary is the source of truth for the `:root` CSS variables.** `design/tokens.json` (W3C DTCG) → a custom SD config with a name transform emitting the exact flat names `design-system.css` consumes → output `frontend/src/styles/tokens.css`.
- **Reconcile token gaps:** add the missing entries (`surface-raised`, `accent-ring`, slightly different `ease-spring`, value drift on `bg`/`credit`/`debit`) to a copied build-input `tokens.json` and align values so generated `tokens.css` reproduces the hand-tuned look (verify against `design/balances.html`).
- **`design-system.css` keeps its component-class vocabulary** (ported verbatim to `frontend/src/styles/design-system.css`), with its `:root` block removed — `tokens.css` imported first, then `design-system.css`.
- SD runs as an `npm run tokens` prebuild step; the **generated `tokens.css` is committed**.

**API integration (target the REAL backend, not the design's idealized shape):**
- Auth (cookie-JWT, httpOnly): `POST /api/auth/login/` · `POST /api/auth/logout/` · `GET /api/auth/user/` · `POST /api/auth/token/refresh/` · `POST /api/auth/registration/` (email-only).
- Trips/persons: `/api/trips/` (CRUD) · `/api/persons/` (CRUD) · `POST /api/trips/setup/` (guided two-pass atomic setup) · `GET /api/trips/<id>/balances/` · `GET /api/trips/<id>/reports/`.
- Expenses/settlements: `/api/expenses/` (composite POST returns `{expense, breakdown, balances}`; list = cursor history over active+disabled, status-flagged; supports an `Idempotency-Key` header) · `POST /api/expenses/<id>/restore/` · `/api/settlements/` (CRUD) · `POST /api/settlements/<id>/restore/`.
- Receipts: `POST /api/expenses/<id>/receipts/` (multipart) · `GET /api/receipts/<id>/` (auth-gated serve).
- **Errors:** domain rejections surface as **`400 {code, detail}`** (NOT 422); serializer validation surfaces as DRF 400 with field errors. `401` → refresh-then-login; `403` → "no access to this trip"; `5xx`/network → retryable.
- **DTO validation:** hand-write **zod** schemas for consumed DTOs and parse API responses at the boundary. zod is the single source of TS DTO types. OpenAPI-typegen is optional reference only.

**Auth & money & state:**
- axios `withCredentials: true`; interceptor attaches CSRF header on unsafe methods and, on `401`, attempts `POST /api/auth/token/refresh/` **once** then redirects to `/login`. **No JWT in JS storage** (httpOnly cookies only).
- **Money:** a `Money` component using `Intl.NumberFormat`; amounts arrive as **strings** (DRF `coerce_to_string`) parsed for **display only** — never `float`, never client arithmetic. Minor units are **data-driven** from the trip, not hardcoded to 2.
- **Server state:** TanStack Query. Query keys: `['trips']`, `['trip', id]`, `['balances', id]`, `['history', id]`, `['reports', id]`, `['expense', id, expenseId]`, `['receipt', receiptId]`. Mutations invalidate the affected keys. **No Redux.**
- **Local state:** the add-expense survey is a **`useReducer` state machine** (branching A→H, visible-step renumbering, tally echo). All other local state is component-level.

**Routing, scope & enabling surfaces:**
- **react-router-dom 7** with the design manual §7 routes. A `ProtectedRoute` guard; an active-trip provider; `/trips/:id` → redirect to `…/balances`.
- **Full SPA scope** (all 10 product screens + the states gallery). Settle-up reachable from a balances edge.

**Backend availability, testing & Docker:**
- Backend is Dockerized and **not running locally**. Frontend dev uses a **Vite proxy** `/api → http://localhost:8000`. Component dev + tests use **mocked API responses / fixtures** seeded with the verbatim Greek-trip sample data. **Live end-to-end API integration is deferred to HUMAN-UAT.** Build, typecheck, and unit/component tests **do run locally** (Node 22 present).
- **Frontend tests (Vitest + RTL):** cover the survey reducer, the tally echo, zod DTO parsing, `Money` formatting, route guards, and error-state mapping. A test asserts no split/net/roll-up is derived client-side.
- **Docker:** add a `frontend` service to `docker-compose.yml` (multi-stage Node build → static serve); **full Docker smoke deferred to HUMAN-UAT**.

### Claude's Discretion
- All grey areas were resolved autonomously to the recommended option in CONTEXT.md. Remaining discretion: exact component file layout, CSS Module split, fixture organization, the precise zod schema module structure — provided they honor the locked decisions above.

### Deferred Ideas (OUT OF SCOPE)
- Live end-to-end API integration smoke → HUMAN-UAT. Frontend Docker image smoke → HUMAN-UAT. Playwright E2E → optional follow-up. Dark mode → later (tokens already semantic). OpenAPI → TS client codegen → optional later. MEMBER-02 "invite registered users" invite UI → backend endpoint backlogged. Telegram bot / native mobile → future milestones.
- **From the design manual §6 (do NOT build):** debt-simplification / "minimize transfers"; auto-resolving ambiguous multi-payer (it is rejected → return user to payer step, never auto-decompose); multi-currency/FX; OCR; in-app real payments; generic shares/%/weights UI; recurring expenses; comments/chat; push management; trip-wide activity feed; CSV/PDF export; forgot-password / email-verification / "remember me" / token-paste auth.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| **EXP-02** | On entry all participants are pre-selected (toggle chips); user can exclude any participant — participation is per-individual | The add-expense survey reducer (`included` map, default all-true; toggling off cascades to ate/drank/payer). Maps to the real composite `POST /api/expenses/` `participations: [{person, ate, drank}]`. See §"add-expense" and §"Validation Architecture" REQ-EXP-02. |
| **HIST-01** | View the full chronological history of all expenses for a trip | `GET /api/expenses/?trip=<id>` → `PaginatedExpenseReadList` cursor feed (active+disabled, `-date,-id`). **DIVERGENCE:** real feed is a flat list of bare `ExpenseRead` rows — NO server day-grouping, NO settlements merged, NO payer label/participant count/alcohol amount. Frontend must group/enrich client-side (non-monetary derivation only). See §"history" reconciliation. |
| **HIST-02** | Open any expense to see its full breakdown (who ate/drank/paid, food/alcohol split, per-payer shares) | `GET /api/expenses/<id>/` → `{expense, breakdown, balances}` where `breakdown = {per_individual, per_payer_charge, per_payer_balance}`. **DIVERGENCE:** real breakdown has NO per-person food/alcohol decomposition and NO audit endpoint. "Who ate/drank/paid" must be reconstructed (see §"expense-detail" reconciliation). |
| **RPT-01** | View spend summaries by category for a trip | `GET /api/trips/<id>/reports/` → `by_category: [{category, name, total}]`. **DIVERGENCE:** no server-provided `pct`/bar fraction or `count` — the chart `--v` fraction must be derived as a non-monetary ratio of displayed strings, OR rendered without percentages. See §"reports". |
| **RPT-02** | View spend summaries by person/payer for a trip | `GET /api/trips/<id>/reports/` → `by_payer: [{payer, total}]` (rolled-up charge). Net balance per payer comes from `GET /api/trips/<id>/balances/` `per_payer: [{payer, balance}]`. The reports "Чистый баланс" column composes both queries. See §"reports". |
</phase_requirements>

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Split / share / roll-up / netting math | **API / Backend** (Django domain engine) | — | Core invariant: client does ZERO money math (CLAUDE.md, design manual §5). Already proven in Phase 1–3. |
| Authentication / session | **API / Backend** (dj-rest-auth cookie-JWT) | Browser (cookie storage, httpOnly) | Tokens are httpOnly cookies — the browser stores but cannot read them (XSS-safe). SPA only sends `withCredentials`. |
| CSRF protection | **API / Backend** (`JWT_AUTH_COOKIE_USE_CSRF`) | Browser/SPA (echo cookie → header) | Backend issues the CSRF cookie; SPA reads it and echoes it as a header on unsafe methods. |
| Idempotency of expense create | **API / Backend** (`IdempotencyKey` model + unique constraint) | SPA (generate + send `Idempotency-Key` header) | Race-safe dedupe is server-owned; SPA only generates a stable key per submit attempt. |
| Money string → display formatting | **Browser / SPA** (`Intl.NumberFormat`) | — | Display only. Backend sends decimal strings; SPA formats for the locale/currency. No arithmetic. |
| Add-expense survey branching / renumber / tally echo | **Browser / SPA** (`useReducer`) | — | Pure UI state machine. The tally is the ONLY permitted client arithmetic (typed payer sum vs typed total). |
| History day-grouping, payer-label enrichment | **Browser / SPA** (non-monetary derivation) | API (raw rows) | Real API returns flat rows; grouping by date and labeling by person is structural, not monetary. |
| Server-state cache / invalidation | **Browser / SPA** (TanStack Query) | API (source of truth) | Standard server-state caching; mutations invalidate affected keys to re-fetch server truth. |
| Token CSS variables | **Build step** (Style Dictionary, committed output) | SPA (imports `tokens.css`) | SD is the source of `:root`; generated CSS is committed so day-to-day dev/build never re-runs SD. |
| Static asset serving (prod) | **CDN / Static** (multi-stage Docker → static serve) | — | SPA assets served separately from the Django API (whitenoise serves Django's own static only). |

## Standard Stack

> **All versions verified against the npm registry on 2026-05-31.** Pin the resolvable versions below. The project CLAUDE.md table is BINDING; where the design manual disagrees (React 18), follow the project (React 19).

### Core
| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| `vite` | 8.0.14 | Build/dev server, dev proxy | Project stack table; CRA is dead. Node 22 satisfies `engines: ^20.19 \|\| >=22.12`. `[VERIFIED: npm registry]` |
| `react` / `react-dom` | 19.2.6 | UI runtime | Project stack table (overrides design manual's React 18). `[VERIFIED: npm registry]` |
| `typescript` | 5.x | Type safety | CONTEXT pins 5.x line; do NOT adopt 6.0.3 yet (very new — toolchain lag risk; the project table says "pin 5.x initially"). `[CITED: ./CLAUDE.md]` |
| `@vitejs/plugin-react` | 6.0.2 | React fast-refresh + JSX in Vite | Peer `vite: ^8.0.0`. **NOTE:** v6 lists `babel-plugin-react-compiler` + `@rolldown/plugin-babel` as peers — install only if enabling the React Compiler; otherwise plain plugin-react works. `[VERIFIED: npm registry]` |
| `react-router-dom` | 7.16.0 | Client routing, `ProtectedRoute`, redirects | Project stack table. `[VERIFIED: npm registry]` |
| `@tanstack/react-query` | 5.100.14 | Server-state cache/invalidation | Project stack table; peer `react: ^18 \|\| ^19`. **No Redux.** `[VERIFIED: npm registry]` |
| `axios` | 1.16.1 | HTTP client (`withCredentials`, interceptors) | Project stack table; central interceptor simplifies CSRF + 401→refresh. `[VERIFIED: npm registry]` |

### Supporting
| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| `react-hook-form` | 7.77.0 | Forms (add-expense, login, create-trip, settle) | Peer `react: ^16.8 \|\| ^17 \|\| ^18 \|\| ^19`. CONTEXT pins 7.76; 7.77 is the current 7.x patch — resolvable and compatible. `[VERIFIED: npm registry]` |
| `zod` | 4.4.3 | DTO schema validation + TS types (single source) | Parse API responses at the boundary ("don't trust the wire"). `[VERIFIED: npm registry]` |
| `@hookform/resolvers` | 5.4.0 | Bridge RHF ↔ zod 4 | Peer `react-hook-form: ^7.55.0`. v5 line targets zod 4 (v3/v4 target zod 3 — mismatch breaks types). `[VERIFIED: npm registry]` |
| `style-dictionary` | 5.4.2 | Compile tokens.json → tokens.css (`npm run tokens`) | The design-handoff seam (Success Criterion #4). ESM, async API. `[VERIFIED: npm registry]` |

### Testing
| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| `vitest` | 4.1.7 | Test runner (Vite-native) | Engines `^20 \|\| ^22 \|\| >=24` — Node 22 OK. Reuses the Vite config/transform pipeline. `[VERIFIED: npm registry]` |
| `@testing-library/react` | 16.3.2 | Component testing | Peer `react/react-dom: ^18 \|\| ^19` + `@testing-library/dom: ^10`. `[VERIFIED: npm registry]` |
| `@testing-library/dom` | 10.x | Required peer of RTL 16 (must install explicitly) | RTL 16 no longer bundles dom — install it directly. `[VERIFIED: npm registry]` |
| `@testing-library/user-event` | 14.6.1 | Realistic user interactions (chip toggles, typing) | Pairs with RTL for the survey/tally tests. `[VERIFIED: npm registry]` |
| `@testing-library/jest-dom` | 6.9.1 | DOM matchers (`toBeInTheDocument`, etc.) | Wire via a Vitest setup file. `[VERIFIED: npm registry]` |
| `jsdom` | 29.1.1 | DOM environment for Vitest | `environment: 'jsdom'` in the Vitest config. (29.1.1 IS the npm `latest` — not stale.) `[VERIFIED: npm registry]` |
| `msw` | 2.14.6 | Mock Service Worker — intercept fetch/XHR in tests | Mock the real API shapes (the reconciled DTOs) for component tests; alternative to hand fixtures. `[VERIFIED: npm registry]` |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Hand-written zod DTOs | `openapi-typescript` codegen from `/api/schema/` | CONTEXT locks hand-written zod (the surface is bounded + the singleton/composite endpoints are APIViews that drf-spectacular can't fully infer — see §"OpenAPI gaps"). Codegen is optional reference only, never the runtime gate. |
| MSW for test API | Plain fixture objects + mocked `apiClient` | Both viable. MSW exercises the axios layer (interceptors, parsing) end-to-end; fixtures are lighter. CONTEXT permits "MSW or fixtures". Recommend MSW for the api-client/interceptor tests, fixtures for pure-logic (reducer/tally) tests. |
| `Intl.NumberFormat` decomposition | A money-formatting lib (e.g. dinero.js) | REJECTED — a money lib invites client arithmetic (the banned pattern). `Intl.NumberFormat` + string display only is the correct minimal tool. |

**Installation:**
```bash
# in frontend/ (create with: npm create vite@latest frontend -- --template react-ts)
npm install react@19.2.6 react-dom@19.2.6 react-router-dom@7.16.0 @tanstack/react-query@5.100.14 axios@1.16.1 react-hook-form@7.77.0 zod@4.4.3 @hookform/resolvers@5.4.0
npm install -D vite@8.0.14 @vitejs/plugin-react@6.0.2 typescript@5 style-dictionary@5.4.2 vitest@4.1.7 jsdom@29.1.1 @testing-library/react@16.3.2 @testing-library/dom@10 @testing-library/user-event@14.6.1 @testing-library/jest-dom@6.9.1 msw@2.14.6
```

**Version verification performed:** every package above was confirmed present + current via `npm view <pkg> version` on 2026-05-31 (npm 10.9.3, Node 22.18.0). Repos and creation dates were cross-checked (all are long-established: react 2011, vite 2020, @tanstack/react-query 2022, zod 2020, style-dictionary 2017, vitest 2021, msw 2018).

## Package Legitimacy Audit

> Run on 2026-05-31. **slopcheck 0.6.1 is installed but defaulted to the PyPI registry, NOT npm** — so its `[SLOP]` verdicts for `style-dictionary`, `react-dom`, `react-router-dom`, `react-hook-form`, `jsdom`, `@tanstack/react-query`, `@testing-library/react`, `@hookform/resolvers`, `msw` are **FALSE POSITIVES**: these are npm packages that (correctly) do not exist on PyPI. This is exactly the documented cross-ecosystem confusion vector — the authoritative check for a Node phase is the **npm registry**, performed below. The `[SUS] vitest≈pytest` verdict is likewise a PyPI typosquat heuristic, irrelevant on npm.

| Package | Registry | Age (created) | Source Repo | npm verify | Disposition |
|---------|----------|---------------|-------------|-----------|-------------|
| vite | npm | 2020-04-21 | github.com/vitejs/vite | 8.0.14 ✓ | Approved |
| react / react-dom | npm | 2011-10-26 | github.com/facebook/react | 19.2.6 ✓ | Approved |
| react-router-dom | npm | 2016-12-14 | github.com/remix-run/react-router | 7.16.0 ✓ | Approved |
| @tanstack/react-query | npm | 2022-07-19 | github.com/TanStack/query | 5.100.14 ✓ | Approved |
| axios | npm | 2014-08-29 | github.com/axios/axios | 1.16.1 ✓ | Approved |
| react-hook-form | npm | 2019-03-20 | github.com/react-hook-form/react-hook-form | 7.77.0 ✓ | Approved |
| zod | npm | 2020-03-07 | github.com/colinhacks/zod | 4.4.3 ✓ | Approved |
| @hookform/resolvers | npm | 2020-05-20 | github.com/react-hook-form/resolvers | 5.4.0 ✓ | Approved |
| style-dictionary | npm | 2017-03-07 | github.com/style-dictionary/style-dictionary | 5.4.2 ✓ | Approved |
| typescript | npm | (Microsoft) | github.com/microsoft/TypeScript | 5.x ✓ | Approved |
| @vitejs/plugin-react | npm | (vitejs) | github.com/vitejs/vite-plugin-react | 6.0.2 ✓ | Approved (see React-Compiler peer note) |
| vitest | npm | 2021-12-03 | github.com/vitest-dev/vitest | 4.1.7 ✓ | Approved |
| @testing-library/react | npm | (testing-library) | github.com/testing-library/react-testing-library | 16.3.2 ✓ | Approved |
| @testing-library/dom | npm | (testing-library) | github.com/testing-library/dom-testing-library | 10.x ✓ | Approved |
| @testing-library/user-event | npm | (testing-library) | github.com/testing-library/user-event | 14.6.1 ✓ | Approved |
| @testing-library/jest-dom | npm | (testing-library) | github.com/testing-library/jest-dom | 6.9.1 ✓ | Approved |
| jsdom | npm | 2011-11-21 | github.com/jsdom/jsdom | 29.1.1 ✓ | Approved |
| msw | npm | 2018-11-18 | github.com/mswjs/msw | 2.14.6 ✓ | Approved |

**Packages removed due to slopcheck [SLOP] verdict:** none (all [SLOP] verdicts were PyPI cross-ecosystem false positives; every package is verified on the correct registry, npm).
**Packages flagged as suspicious [SUS]:** none on the correct registry (the `vitest≈pytest` [SUS] was a PyPI typosquat heuristic, not applicable to npm).

*All packages are established, widely-used, and verified on the npm registry with linked source repos. The planner does NOT need a `checkpoint:human-verify` per package — npm verification succeeded for every one. (Had npm verification been unavailable, all would be `[ASSUMED]`.)*

## Architecture Patterns

### System Architecture Diagram

```
                         ┌─────────────────────────────────────────────┐
   USER (browser)        │              React SPA (Vite 8)              │
        │                │                                              │
        ▼                │  ┌────────────┐   ┌──────────────────────┐  │
  route change ─────────►│  │ Router 7    │──►│ ProtectedRoute guard  │  │
                         │  │ (routes §7) │   │ (auth? else /login)   │  │
                         │  └────────────┘   └──────────┬───────────┘  │
                         │                              ▼               │
                         │                   ┌──────────────────────┐  │
                         │   ActiveTrip ◄────►│ Screen component      │  │
                         │   provider        │ (balances / add-exp / │  │
                         │   (trip name,     │  history / reports …)  │  │
                         │    currency,      └─────┬──────────┬───────┘  │
                         │    minorUnits)         │          │          │
                         │                  reads │   mutates│          │
                         │                        ▼          ▼          │
                         │            ┌──────────────────────────────┐  │
                         │            │  TanStack Query cache         │  │
                         │            │  keys: ['trips'] ['trip',id]  │  │
                         │            │  ['balances',id] ['history',id│  │
                         │            │  ['reports',id] ['expense',…] │  │
                         │            └──────────────┬───────────────┘  │
                         │                           ▼                  │
                         │            ┌──────────────────────────────┐  │
                         │            │  api/ client (axios)          │  │
                         │            │  withCredentials:true         │  │
                         │            │  req:  CSRF header on unsafe   │  │
                         │            │  resp: zod.parse(DTO)          │  │
                         │            │  401 → refresh-once → /login   │  │
                         │            └──────────────┬───────────────┘  │
   Money string ◄────────│  Money(<str>) via Intl.NumberFormat          │
   (display only)        └──────────────────────────┼───────────────────┘
                                                     │  /api/*  (Vite proxy → :8000 in dev;
                                                     │           same-origin / CORS in prod)
                                                     ▼
                         ┌─────────────────────────────────────────────┐
                         │   Django + DRF API (Phase 2–4, EXISTING)     │
                         │   cookie-JWT (tbp-access/tbp-refresh)         │
                         │   domain engine = ONLY money math            │
                         │   /api/auth/* /api/trips/* /api/expenses/*    │
                         │   /api/settlements/* /api/receipts/*          │
                         │   errors → 400 {code,detail} | 401 | 403 |409 │
                         └─────────────────────────────────────────────┘
```

Trace the primary use case (add an expense): user fills survey → reducer holds local state → submit transforms reducer state into the real composite payload → api client POSTs `/api/expenses/` with `Idempotency-Key` → server computes + returns `{expense, breakdown, balances}` → success invalidates `['balances',id]`/`['history',id]`/`['reports',id]` → navigate to detail/balances → screens re-fetch server truth → `Money` formats the returned strings.

### Recommended Project Structure
```
frontend/
├── package.json
├── vite.config.ts            # plugin-react + dev proxy /api → :8000 + Vitest config
├── tsconfig.json
├── style-dictionary.config.mjs   # custom name transform → tokens.css (Success Criterion #4)
├── tokens.build.json         # COPY of design/tokens.json + reconciled gaps (build input)
├── index.html
└── src/
    ├── main.tsx              # QueryClientProvider + RouterProvider + imports styles
    ├── styles/
    │   ├── tokens.css        # GENERATED by SD (committed) — :root vars
    │   └── design-system.css # PORTED verbatim from design/, :root block REMOVED
    ├── api/
    │   ├── client.ts         # axios instance: withCredentials, CSRF + 401-refresh interceptors
    │   ├── csrf.ts           # read CSRF cookie, attach header on unsafe methods
    │   ├── dto.ts            # hand-written zod schemas (the REAL shapes) + inferred TS types
    │   ├── auth.ts           # login/logout/register/refresh/user
    │   ├── trips.ts          # trips, persons, setup, balances, reports
    │   ├── expenses.ts       # composite create (Idempotency-Key), list (cursor), detail, edit, delete, restore
    │   ├── settlements.ts    # CRUD + restore
    │   └── receipts.ts       # upload (multipart), serve-url
    ├── app/
    │   ├── ProtectedRoute.tsx
    │   ├── ActiveTripProvider.tsx
    │   └── routes.tsx
    ├── components/           # primitives (thin wrappers over design-system.css)
    │   ├── AppShell.tsx  Money.tsx  Button.tsx  Card.tsx  Field.tsx  Chip.tsx
    │   ├── Avatar.tsx  DebtEdge.tsx  Row.tsx  Sheet.tsx  Toast.tsx  Skeleton.tsx
    │   ├── EmptyState.tsx  ErrorState.tsx  Banner.tsx  Segmented.tsx  Status.tsx
    │   ├── Tag.tsx  Reconcile.tsx  Icon.tsx (inline line-SVG set)
    │   └── *.module.css      # screen-local CSS only (never redefine tokens)
    ├── features/             # screens
    │   ├── auth/ trips/ balances/ add-expense/ expense-detail/ history/ reports/ settle/
    │   └── add-expense/surveyReducer.ts   # the A→H state machine (heavily tested)
    ├── lib/
    │   ├── money.ts          # formatMoney(value:string, currency, minorUnits) — DISPLAY ONLY
    │   ├── idempotency.ts     # stable key per submit attempt
    │   └── errors.ts          # map {code}/status → UI (401/403/5xx/domain-code→step)
    └── test/
        ├── setup.ts          # jest-dom + MSW server
        ├── fixtures/         # verbatim Greek-trip sample data (reconciled to REAL shapes)
        └── handlers.ts       # MSW handlers returning the REAL DTO shapes
```

### Pattern 1: axios cookie-JWT client (CSRF + single 401→refresh→login)
**What:** One axios instance with `withCredentials: true`; a request interceptor that copies the CSRF cookie into the header on unsafe methods; a response interceptor that, on the *first* 401, calls the refresh endpoint once and retries, else redirects to `/login`.
**When to use:** the single shared client for all `/api/*` calls.
**Key backend facts (verified from `config/settings/base.py`):**
- Cookies: `JWT_AUTH_COOKIE = "tbp-access"`, `JWT_AUTH_REFRESH_COOKIE = "tbp-refresh"`, `JWT_AUTH_HTTPONLY = True` (JS cannot read them — only send via `withCredentials`).
- CSRF: `JWT_AUTH_COOKIE_USE_CSRF = True` → DRF enforces CSRF on cookie-authed **unsafe** requests (POST/PUT/PATCH/DELETE). Django's CSRF cookie is `csrftoken` by default, sent in the `X-CSRFToken` header. `[CITED: config/settings/base.py REST_AUTH]`
- CORS: `CORS_ALLOW_CREDENTIALS = True`, `CORS_ALLOWED_ORIGINS = ["http://localhost:5173"]` (default). The Vite dev proxy makes requests same-origin (`/api` → `:8000`), so CORS is largely moot in dev; it matters if the SPA ever calls the API cross-origin. `[CITED: config/settings/base.py]`
- Refresh: `POST /api/auth/token/refresh/` mints a fresh access cookie from the refresh cookie (no body needed when the refresh cookie is present). Access TTL 15 min, refresh 7 days, `ROTATE_REFRESH_TOKENS=True`, `BLACKLIST_AFTER_ROTATION=True` (a logged-out/rotated refresh returns 401 "Token is blacklisted"). `[CITED: config/settings/base.py SIMPLE_JWT]`

```typescript
// src/api/client.ts  — Source: derived from config/settings/base.py REST_AUTH/SIMPLE_JWT
import axios from "axios";
function readCookie(name: string): string | null {
  const m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
  return m ? decodeURIComponent(m[1]) : null;
}
export const api = axios.create({ baseURL: "/api", withCredentials: true });

api.interceptors.request.use((cfg) => {
  const method = (cfg.method ?? "get").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS", "TRACE"].includes(method)) {
    const csrf = readCookie("csrftoken");           // Django default CSRF cookie name
    if (csrf) cfg.headers["X-CSRFToken"] = csrf;     // DRF default header name
  }
  return cfg;
});

let refreshing: Promise<void> | null = null;
api.interceptors.response.use(undefined, async (error) => {
  const { response, config } = error;
  if (response?.status === 401 && !config.__retried) {
    config.__retried = true;
    try {
      refreshing ??= api.post("/auth/token/refresh/").then(() => undefined).finally(() => (refreshing = null));
      await refreshing;
      return api(config);                            // retry ONCE with the new access cookie
    } catch {
      window.location.assign("/login");              // refresh failed → session expired
    }
  }
  return Promise.reject(error);
});
```
> **Note:** the access cookie is httpOnly, so the SPA cannot pre-empt expiry — it discovers expiry via a 401 and refreshes reactively. That is the intended cookie-JWT flow. `[ASSUMED]` for the exact CSRF cookie/header names (Django defaults `csrftoken`/`X-CSRFToken`) — verify the response sets `csrftoken` during HUMAN-UAT; if a custom `CSRF_COOKIE_NAME`/`CSRF_HEADER_NAME` is ever configured, adjust. (base.py sets no override, so defaults apply.)

### Pattern 2: zod DTOs derived from the REAL serializers (not the design docs)
**What:** Hand-write zod schemas that mirror the verified serializer output; `apiClient` calls `Schema.parse(response.data)` at the boundary. zod's `z.infer` gives the TS types — single source.
**When to use:** every response the SPA consumes. Money fields are `z.string()` (DRF `COERCE_DECIMAL_TO_STRING`), never `z.number()`.
```typescript
// src/api/dto.ts — Source: verified from OpenAPI schema + services._serialize_* + compute_trip_*
import { z } from "zod";

export const StatusEnum = z.enum(["active", "disabled"]);            // SoftDeleteModel.status

export const Trip = z.object({                                       // GET /api/trips/, /api/trips/:id
  id: z.number(), name: z.string(), currency: z.string(),            // ISO-4217 code, e.g. "EUR"
  status: StatusEnum, created_at: z.string(),
});

export const Person = z.object({                                     // GET /api/persons/
  id: z.number(), trip: z.number(), display_name: z.string(),
  user: z.number().nullable(), settled_by: z.number().nullable(),    // null = self-settling (payer node)
  status: StatusEnum,
});

export const ExpenseRead = z.object({                                // list rows + restore body
  id: z.number(), trip: z.number(), category: z.number(),
  date: z.string(), total: z.string(),                               // MONEY = string
  status: StatusEnum, created_by: z.number(), created_at: z.string(),
});

// Composite create / detail: services._serialize_expense_result
export const Breakdown = z.object({
  per_individual:     z.array(z.object({ person: z.number(), amount: z.string() })),
  per_payer_charge:   z.array(z.object({ payer: z.number(),  amount: z.string() })),
  per_payer_balance:  z.array(z.object({ payer: z.number(),  amount: z.string() })),
});
export const ExpenseResult = z.object({
  expense: z.object({ id: z.number(), trip: z.number(), category: z.number(),
                      date: z.string(), total: z.string(), status: StatusEnum }),
  breakdown: Breakdown,
  balances:  z.lazy(() => Balances),
});

export const Balances = z.object({                                   // GET /api/trips/:id/balances
  per_payer: z.array(z.object({ payer: z.number(), balance: z.string() })),
  edges:     z.array(z.object({ debtor: z.number(), creditor: z.number(), amount: z.string() })),
});

export const Reports = z.object({                                    // GET /api/trips/:id/reports
  by_category: z.array(z.object({ category: z.number(), name: z.string(), total: z.string() })),
  by_payer:    z.array(z.object({ payer: z.number(), total: z.string() })),
});

export const Settlement = z.object({                                 // /api/settlements
  id: z.number(), trip: z.number(), from_payer: z.number(), to_payer: z.number(),
  amount: z.string(), date: z.string(), status: StatusEnum,
  created_by: z.number(), created_at: z.string(),
});

export const ReceiptRead = z.object({                                // upload 201 + serve meta
  id: z.number(), expense: z.number(), url: z.string(),              // url = reverse('receipt-detail') — auth-gated
  status: StatusEnum, uploaded_by: z.number(), created_at: z.string(),
});

export const Jwt = z.object({                                        // POST /api/auth/login response
  access: z.string(), refresh: z.string(),                           // also delivered as httpOnly cookies
  user: z.object({ id: z.number(), email: z.string() }),
});

export const Paginated = <T extends z.ZodTypeAny>(row: T) => z.object({
  next: z.string().nullable(), previous: z.string().nullable(), results: z.array(row),
});
export type TripT = z.infer<typeof Trip>; /* …infer the rest similarly… */
```

### Pattern 3: TanStack Query keys + post-mutation invalidation
**What:** the CONTEXT-locked key scheme; each mutation invalidates the keys its write affects.
```typescript
// keys: ['trips'] ['trip',id] ['balances',id] ['history',id] ['reports',id]
//       ['expense',tripId,expenseId] ['receipt',receiptId]
// On composite expense create/edit/delete/restore → invalidate balances+history+reports (+ the expense key)
qc.invalidateQueries({ queryKey: ["balances", tripId] });
qc.invalidateQueries({ queryKey: ["history", tripId] });
qc.invalidateQueries({ queryKey: ["reports", tripId] });
// On settlement create/delete/restore → invalidate balances + history
// On receipt upload/detach → invalidate ['expense', tripId, expenseId]
// History uses useInfiniteQuery (cursor): getNextPageParam reads the `next` URL's cursor param.
```
**When to use:** every mutation. (Balances/reports recompute on read server-side, so invalidation is sufficient — no optimistic money.)

### Pattern 4: the `Money` component (display only; decompose Intl output)
**What:** a single renderer; never does arithmetic. Splits the formatted string into `.cur` / integer / `.minor` spans to match `balances.html`.
```typescript
// src/lib/money.ts + components/Money.tsx — Source: design/balances.html lines 175-250
// balances.html renders:  <span class="cur">+€</span>142<span class="minor">.50</span>
export function formatParts(value: string, currency: string, minorUnits: number) {
  const n = Number(value);                              // parse the SERVER string for DISPLAY only
  const nf = new Intl.NumberFormat("ru-RU", {           // ru locale per Cyrillic copy; or trip locale
    style: "currency", currency,
    minimumFractionDigits: minorUnits, maximumFractionDigits: minorUnits,
  });
  // decompose into symbol / integer / fraction so .cur and .minor can be subordinate spans
  // (use nf.formatToParts(n) to extract 'currency', integer digits, 'decimal'+'fraction')
  return nf.formatToParts(n);
}
// <Money value="142.50" currency="EUR" minorUnits={2} variant="lg" signed kind="credit" />
//   → <span class="money lg credit"><span class="cur">+€</span>142<span class="minor">.50</span></span>
```
> Minor units are **data-driven from the trip**, never hardcoded to 2 (CLAUDE.md). v1 backend always uses exponent 2 (EUR-only — `services._exponent_for` returns 2), but the SPA must read `minorUnits` from trip context so it is forward-compatible. Since the real `Trip` DTO has **no `minorUnits` field** (only `currency`), derive minor units from the currency on the client (a small ISO-4217 map) OR default to 2 for EUR — see Open Question #2.

### Pattern 5: add-expense survey reducer → real composite payload transform
**What:** the A→H survey state (design shape) must be transformed into the **real** `POST /api/expenses/` body at submit. This is the single highest-divergence point.
```typescript
// Design reducer state (per add-expense.md):
//   included: Record<MemberId,bool>, ate: Record<MemberId,bool>, drank: Record<MemberId,bool>,
//   alcoholLines: {mode:'by-volume'|'by-item', unitPrice, qty}[], payers: {memberId, amount}[]
//
// REAL backend body (ExpenseWriteSerializer — verified):
//   { trip: number,                         // REQUIRED in body (NOT a URL param)
//     category: number, date: "YYYY-MM-DD", total: "decimal-string",
//     participations: [{ person, ate, drank }],   // ONE row per included person
//     alcohol: [{ kind: "volume"|"item", unit_price, qty }],   // NOTE "kind", "volume"/"item"
//     payments: [{ payer, amount }] }
//
// Transform at submit:
const body = {
  trip: tripId,
  category: state.categoryId,
  date: state.date,
  total: state.total,                                  // string
  participations: members.filter(m => state.included[m.id]).map(m => ({
    person: m.id, ate: !!state.ate[m.id], drank: !!state.drank[m.id],
  })),
  alcohol: state.alcoholLines.map(l => ({
    kind: l.mode === "by-volume" ? "volume" : "item",  // map design 'by-volume'→'volume'
    unit_price: l.unitPrice, qty: l.qty,
  })),
  payments: state.payers.map(p => ({ payer: p.memberId, amount: p.amount })),
};
// Header: Idempotency-Key: <stable uuid for this submit attempt>
```
**Key divergences the reducer transform must handle:**
- Design `participants/ate/drank` are **3 separate `MemberId[]` arrays**; the API wants **one `participations` row per person** carrying both `ate` and `drank` booleans. A person who is `included` but neither ate nor drank is still a participation row (`ate:false, drank:false`).
- Design `alcoholLines[].mode` is `'by-volume'|'by-item'`; API `alcohol[].kind` is `'volume'|'item'`.
- Design `payers[].memberId`/`amount`; API `payments[].payer`/`amount`.
- `trip` goes in the **body**, not the path.

### Anti-Patterns to Avoid
- **Any client money math beyond the tally echo.** No deriving shares, food/alcohol components, roll-ups, balances, percentages, or day totals. The tally (`total − Σ typed payer amounts`) is the ONLY exception (design manual §5). A Vitest test must assert this (see Validation Architecture).
- **Parsing money as `number` over the wire / `z.number()` for amounts.** Always `z.string()`; `Number()` only inside `Money` for `Intl` formatting, never for arithmetic that feeds a displayed total.
- **Trusting the design docs' API shapes.** `POST /trips/:id/expenses`, `422`, `SplitResult`, `{days, nextCursor}`, `minorUnits`/`members`/`payerNodes` on Trip — none exist. Code against the reconciliation table.
- **Putting JWT in localStorage/sessionStorage.** httpOnly cookies only (CLAUDE.md). The SPA never touches the token.
- **Redefining tokens in component CSS.** Import `tokens.css` then `design-system.css`; screen-local CSS Modules add layout only.
- **`scrollIntoView`.** Banned (design manual §5 — breaks the embedded preview). Use refs + `window.scrollTo` with offset.
- **Re-running Style Dictionary on every build.** SD runs via `npm run tokens`; the generated `tokens.css` is committed and imported. (Optionally a `prebuild` hook, but the commit is the contract.)

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Money split/share/roll-up/netting | Any client calculation | The server (`/api/expenses/`, `/balances/`, `/reports/`) | Core invariant; the proven domain engine is the single source of truth. Two sources drift. |
| Token → CSS variables | A hand-edited `tokens.css` | Style Dictionary v5 custom name transform | Success Criterion #4 makes SD the source of `:root`; hand-editing defeats the handoff seam. |
| Currency formatting | A custom decimal formatter | `Intl.NumberFormat` (+ `formatToParts`) | Locale/currency/minor-unit correct; decomposition gives the `.cur`/`.minor` spans for free. No arithmetic. |
| Server-state cache + refetch | `useEffect` + `useState` fetching | TanStack Query | Caching, invalidation, cursor infinite-query, loading/error states — all standard. CONTEXT locks it. |
| Form state + validation | Manual `useState` per field | react-hook-form + zod (`@hookform/resolvers`) | The add-expense survey + settle + create-trip have real branching validation; RHF is uncontrolled/perf. |
| DTO runtime validation | `as` casts / trusting JSON | zod `.parse()` at the boundary | "Don't trust the wire" (CLAUDE.md). zod doubles as the TS type source. |
| Mock API for tests | Hand-rolled fetch stubs | MSW (or fixtures for pure logic) | MSW exercises the axios/interceptor/zod path with the REAL shapes; closest to production. |
| Idempotency key | Per-render random | A stable per-submit-attempt UUID (`crypto.randomUUID()`) held in form state | Re-sending the same attempt must replay (200), not duplicate; a fresh key per *attempt*, not per render. |
| Icons | An icon dependency | Hand-ported inline line-SVGs (`Icon` module) | CONTEXT: guarantees pixel-match to mockups, zero dependency, single 1.75 stroke. |

**Key insight:** in this domain the backend already owns everything hard (correctness, auth, idempotency, audit, soft-delete). The frontend's entire job is *faithful display + faithful data-shape adaptation + zero math*. The biggest risk is not a missing library — it is silently coding against the design docs' idealized API instead of the real one.

## Design-Doc → Real-API Reconciliation

> **This table is the most important output for the planner.** The Open Design docs (`DESIGN-BUILD-MANUAL.md` §9, `docs/screens/*.md`) describe an idealized API. The frontend's `api/` layer must adapt every row below. Real shapes verified from `backend/apps/**` source + the generated OpenAPI schema.

| Concern | Design-doc shape (IGNORE) | REAL backend shape (CODE TO THIS) | Adaptation |
|---------|---------------------------|-----------------------------------|------------|
| **Create expense** | `POST /trips/:id/expenses`, body `{participants:[], ate:[], drank:[], alcoholLines:[{mode,unitPrice,qty}], payers:[{memberId,amount}]}` | `POST /api/expenses/`, body `{trip, category, date, total, participations:[{person,ate,drank}], alcohol:[{kind,unit_price,qty}], payments:[{payer,amount}]}` | Reducer→payload transform (Pattern 5). `trip` in body; merge ate/drank into participation rows; `mode→kind`, `by-volume→volume`. |
| **Create response** | `SplitResult = {foodComponent, alcoholComponent, perPersonShares[], perPayerCharge[], reconciliation}` | `{expense, breakdown:{per_individual, per_payer_charge, per_payer_balance}, balances:{per_payer, edges}}` | No `foodComponent`/`alcoholComponent`/per-person food-vs-alcohol split. `per_individual[].amount` = each person's total share. See "expense detail" below. |
| **Validation errors** | `422` field-scoped | **`400`** two shapes: (a) domain `{code, detail}` from the global handler; (b) DRF serializer `{field: [msgs]}` | `errors.ts` must branch on 400: if body has `code` → domain-code mapping; else field-keyed map. NEVER expect 422. |
| **Ambiguous multi-payer** | `422` "ambiguous" → return to payer step | `400 {code: "AMBIGUOUS_MULTI_PAYER_NETTING", detail}` from the engine | Map that exact `code` → re-focus payer step (G), never auto-decompose. (Code name `[ASSUMED]` — see Open Q#4; verify against `domain/errors.py`.) |
| **History** | `GET /trips/:id/history?cursor` → `{days:[{dayKey, dayNumber, dateLabel, tally, rows:[expense|transfer]}], nextCursor}` with `paidByLabel, participantCount, alcoholAmount`, settlements merged | `GET /api/expenses/?trip=:id&cursor=` → `PaginatedExpenseReadList = {next, previous, results:[ExpenseRead]}` (flat; bare rows; `-date,-id`; active+disabled). **Settlements are a SEPARATE feed** `GET /api/settlements/?trip=:id`. | Client groups rows by `date` (non-monetary). NO server day-tally, NO payer label, NO participant count, NO alcohol amount on a list row — these need the detail call or are dropped from the list view. Settlements must be fetched + merged client-side if a unified ledger is desired (see Open Q#5). |
| **Expense detail** | `GET /trips/:id/expenses/:id` → `SplitResult` with `perPersonShares[]:{memberId, food, alcohol, share}` + an audit endpoint `GET …/audit` | `GET /api/expenses/:id/` → `{expense, breakdown:{per_individual:[{person,amount}], per_payer_charge:[{payer,amount}], per_payer_balance:[{payer,amount}]}, balances}`. **No `/audit` endpoint exists.** | `per_individual` gives each person's *total* share (no food/alcohol split per person). "Who ate / who drank" comes from the row's `participations` — **but the GET detail does NOT return participations/payments/alcohol child rows** (only the breakdown). To show "who ate/drank/paid" the SPA needs them; the detail response lacks them (see Open Q#3 — likely needs a backend addition OR the SPA reconstructs from the create-time data). Audit panel: drop (no endpoint). |
| **Reports** | `GET /trips/:id/reports` → `{total, byCategory:[{category, amount, pct, count, comped}], byPayer:[{payerId, name, paid, net}]}` | `GET /api/trips/:id/reports/` → `{by_category:[{category, name, total}], by_payer:[{payer, total}]}` | No `total` (sum client-side? NO — that's money math; instead omit or read from a future field), no `pct`/`count`/`comped`, no `net`/`name` on payer. The "Чистый баланс" column = `GET /balances/` `per_payer[].balance`. The chart `--v` fraction: see Open Q#1. Payer `name` = join with `GET /persons/`. |
| **Balances** | `{perPayer:[{payerId, net}], edges:[{fromPayerId, toPayerId, amount}]}` | `{per_payer:[{payer, balance}], edges:[{debtor, creditor, amount}]}` | Field renames: `payerId→payer`, `net→balance`, `fromPayerId→debtor`, `toPayerId→creditor`. All strings. Empty `edges` ⇒ all-settled. |
| **Settlement create** | `POST /trips/:id/settlements`, `{fromPayerId, toPayerId, amount, date?, note?}` | `POST /api/settlements/`, `{trip, from_payer, to_payer, amount, date}` (date REQUIRED; **no `note` field**) | `trip` in body; field renames; **`date` is required** (DateField, not optional); drop `note` (not in the model). |
| **Delete expense** | `DELETE` with `{reason}`, `422` if missing | `DELETE /api/expenses/:id/` with `{reason}` in body → 204; blank reason → `400 {code:"REASON_REQUIRED"...}` (or `AUDIT_ACTOR_REASON_REQUIRED`); re-delete → **`409 {code:"ALREADY_DISABLED"}`** | Send `reason` in the DELETE body. Handle 409 (re-disable conflict) distinctly from 400 (blank reason). |
| **Restore** | `POST …/restore` | `POST /api/expenses/:id/restore/` (and `/api/settlements/:id/restore/`); restore-of-active → **`409 {code:"NOT_DISABLED"}`** | Reason optional (defaults "restore"). Handle 409. |
| **Receipt upload** | `POST …/receipt` multipart | `POST /api/expenses/:id/receipts/` multipart field name **`file`** → 201 `ReceiptRead` | Multipart `file`; the response `url` is the **auth-gated** `GET /api/receipts/:id/` — render via that (never a public media path). |
| **Auth login** | `POST /auth/login` `{email, password}` → `{user, session}` or `401` | `POST /api/auth/login/` `{email, password}` → `JWT {access, refresh, user}` + sets `tbp-access`/`tbp-refresh` httpOnly cookies. Wrong creds → `400` (DRF non-field error), NOT 401 | **Login failure is 400** (DRF validation), not 401 — `errors.ts` must treat a login-endpoint 400 as "invalid credentials" inline. (Session-expiry 401 from *authed* routes is the different 401 that triggers refresh→/login.) `[VERIFIED: OpenAPI schema + dj-rest-auth]` |
| **Register** | `POST /auth/register` `{name, email, password}` → `201` or `422`/`409` | `POST /api/auth/registration/` `{email, password1, password2}` (email-only; **no `name`**, **no username**) → 201 (sets cookies); duplicate email → `400` | Drop `name`; send `password1`+`password2`; duplicate-email is `400` field error. `[VERIFIED: accounts/serializers.py + OpenAPI]` |
| **User** | implied | `GET /api/auth/user/` → `{id, email}` | The auth-bootstrap call for `ProtectedRoute` ("am I logged in?"). 401 → not authed. |
| **Trip fields** | `Trip {id, name, currency, minorUnits, members[], payerNodes[]}` | `Trip {id, name, currency, status, created_at}` (NO `minorUnits`, NO `members`, NO `payerNodes`) | Members = `GET /api/persons/?trip=:id`; payer nodes = persons with `settled_by === null`; minorUnits = derive from `currency` (Open Q#2). |
| **Guided trip setup** | part of `POST /trips` | `POST /api/trips/setup/` `{name, currency, participants:[{display_name, settled_by_index?}]}` → 201 `{trip, persons, categories}`. Plain `POST /api/trips/` only creates a bare trip (no persons). | Use `/api/trips/setup/` for create-trip (it builds persons+overlay+categories atomically). `settled_by_index` is an INDEX into the participants array (not an id). |

## Style Dictionary v5 Pipeline (Success Criterion #4 — MANDATORY)

### The name collisions (token path → required flat CSS var)
`design-system.css` consumes flat names that the **default** SD `name/kebab` transform would NOT produce (kebab joins the *full* path: `space.4` → `--space-4`, not `--sp-4`). A **custom `name`-type transform** is required to emit the exact names. Verified mappings (from `tokens.json` paths vs `design-system.css` `:root`):

| tokens.json path | default kebab would emit | REQUIRED flat name | Notes |
|------------------|--------------------------|---------------------|-------|
| `space.1`…`space.16` | `--space-1` | `--sp-1` … `--sp-16` | prefix `sp`, last segment |
| `radius.sm/md/lg/xl/pill` | `--radius-md` | `--r-sm` `--r-md` `--r-lg` `--r-xl` `--r-pill` | prefix `r` |
| `shadow.e1/e2/e3` | `--shadow-e1` | `--e1` `--e2` `--e3` | last segment only, no prefix |
| `color.semantic.bg` | `--color-semantic-bg` | `--bg` | last segment only |
| `color.semantic.fg-muted` | `--color-semantic-fg-muted` | `--fg-muted` | last segment |
| `color.semantic.surface-sunken` | `--color-semantic-surface-sunken` | `--surface-sunken` | last segment |
| `color.semantic.accent` / `-hover/-press/-weak` | `--color-semantic-accent` | `--accent` `--accent-hover` `--accent-press` `--accent-weak` | last segment |
| `color.semantic.credit/-weak`, `debit/-weak`, `danger/-weak` | … | `--credit` `--credit-weak` `--debit` `--debit-weak` `--danger` `--danger-weak` | last segment |
| `color.semantic.on-accent` | … | `--on-accent` | last segment |
| `type.family.display/body/mono` | `--type-family-display` | `--font-display` `--font-body` `--font-mono` | rename `family.X` → `font-X` |
| `motion.duration.fast/base/slow` | `--motion-duration-fast` | `--dur-fast` `--dur-base` `--dur-slow` | rename `duration.X` → `dur-X` |
| `motion.easing.out/inout/spring` | `--motion-easing-out` | `--ease-out` `--ease-inout` `--ease-spring` | rename `easing.X` → `ease-X` |
| `size.container/rail/shell-max` | `--size-container` | `--container` `--rail-w` `--shell-max` | `rail`→`rail-w`; last segment otherwise |

**Strategy:** rather than per-token branching, give each semantic token a DTCG extension or rely on a transform that (a) for `color.semantic.*` / `shadow.*` uses the last path segment; (b) for `space.*` prefixes `sp-`; (c) for `radius.*` prefixes `r-`; (d) renames the `type.family/motion.duration/motion.easing/size` groups explicitly. A small lookup keyed on `token.path[0]` + last segment is simplest and most legible. The transform receives the token and returns the bare name (SD prepends `--` for `css/variables`).

### Tokens MISSING from tokens.json (the hand-tuned CSS uses them — ADD to build-input copy)
| CSS var used by design-system.css | In tokens.json? | Value in CSS | Action |
|-----------------------------------|-----------------|--------------|--------|
| `--surface-raised` | **NO** | `oklch(100% 0 0)` | Add `color.semantic.surface-raised` = `{color.primitive.white}`. |
| `--accent-ring` | **NO** | `oklch(64% 0.170 34 / 0.32)` | Add `color.semantic.accent-ring`. (tokens has `accent-weak` but not `-ring`.) |

### Tokens with VALUE DRIFT (tokens.json ≠ design-system.css :root — align the build-input copy to the CSS)
| Var | tokens.json value | design-system.css value | Resolution |
|-----|-------------------|-------------------------|------------|
| `--ease-spring` | `[0.34, 1.56, 0.64, 1]` | `cubic-bezier(0.34, 1.4, 0.64, 1)` | Align to **1.4** (the hand-tuned CSS is the look of record; verify against balances.html sheet animation). |
| `--bg` | `oklch(99% 0.004 75)` (warmgray.0) | `oklch(98.5% 0.004 75)` | Align to the CSS value (98.5%). |
| `--credit` | teal.600 `oklch(47% 0.075 172)` | `oklch(46% 0.082 172)` | Align to the CSS value. |
| `--debit` | amber.600 `oklch(60% 0.120 60)` | `oklch(56% 0.130 52)` | Align to the CSS value. |
| `--credit-weak` | `oklch(95% 0.03 175)` | `oklch(95.5% 0.030 174)` | Align to the CSS value. |
| `--debit-weak` | `oklch(96% 0.035 72)` | `oklch(96% 0.038 64)` | Align to the CSS value. |
| `--fg` | warmgray.900 `oklch(22% 0.011 48)` | `oklch(23% 0.012 50)` | Align to the CSS value. |
| `--surface-sunken` | warmgray.50 `oklch(97.5% 0.005 75)` | `oklch(97% 0.005 75)` | Align to the CSS value. |
| `--border` | warmgray.200 `oklch(90% 0.007 70)` | `oklch(91% 0.006 70)` | Align to the CSS value. |
| `--accent-weak` | accent.50 `oklch(96.5% 0.024 42)` | `oklch(96.5% 0.024 42)` | Matches. |

> **Resolution rule:** `design-system.css` is the visually-validated artifact (the mockups were tuned against it). Align the **build-input copy** of tokens.json to the CSS values, generate `tokens.css`, then **diff the generated `:root` against the original `design-system.css` `:root`** and eyeball `balances.html` rendered with the generated vars. The generated `tokens.css` must reproduce the look pixel-for-pixel. (Do NOT edit the original `design/tokens.json` — copy it to `frontend/tokens.build.json`.)

### Build wiring
```javascript
// frontend/style-dictionary.config.mjs — Source: styledictionary.com v5 API
import StyleDictionary from "style-dictionary";

StyleDictionary.registerTransform({
  name: "name/tbp-flat",
  type: "name",
  transform: (token /*, config */) => {
    const [group] = token.path;
    const last = token.path[token.path.length - 1];
    if (group === "space")  return `sp-${last}`;
    if (group === "radius") return `r-${last}`;
    if (group === "size")   return last === "rail" ? "rail-w" : last; // container, shell-max
    if (group === "type" && token.path[1] === "family")   return `font-${last}`;
    if (group === "motion" && token.path[1] === "duration") return `dur-${last}`;
    if (group === "motion" && token.path[1] === "easing")   return `ease-${last}`;
    return last; // color.semantic.*, shadow.* → bare semantic name (bg, fg-muted, e1, accent-ring…)
  },
});

const sd = new StyleDictionary({
  source: ["tokens.build.json"],                 // the reconciled COPY, not design/tokens.json
  platforms: {
    css: {
      // base 'css' group minus its name/kebab, plus our custom name transform:
      transforms: ["attribute/cti", "color/css", "size/rem", "name/tbp-flat"],
      buildPath: "src/styles/",
      files: [{ destination: "tokens.css", format: "css/variables",
                options: { outputReferences: true } }],   // keep semantic→primitive references
    },
  },
});
await sd.buildAllPlatforms();   // ESM, async (v5)
```
```jsonc
// package.json
"scripts": {
  "tokens": "node style-dictionary.config.mjs",   // regenerate src/styles/tokens.css (committed)
  "dev": "vite", "build": "tsc -b && vite build", "test": "vitest"
}
```
> **`design-system.css` port:** copy `design/design-system.css` → `frontend/src/styles/design-system.css` and **delete its `:root { … }` block** (lines 21–73). Import order in `main.tsx`: `tokens.css` FIRST, then `design-system.css`. Everything from line 75 down (the component classes + media queries) is ported verbatim. The Google-Fonts `@import` for Plus Jakarta Sans stays (consider self-hosting woff2 as a non-blocking follow-up per UI-SPEC §Registry Safety).
> `[CITED: styledictionary.com/reference/api + /hooks/transforms/predefined]` — verify the exact built-in transform names in the `css` group at build time (`attribute/cti`, `color/css`, `size/rem` are the v5 css-group members; if `size/rem` rebases dimensions undesirably, use the value verbatim — the OKLCH colors and px sizes should pass through unchanged).

## Common Pitfalls

### Pitfall 1: Coding against the design docs' API instead of the real backend
**What goes wrong:** the SPA expects `422`, `SplitResult`, `POST /trips/:id/expenses`, server-grouped history, per-person food/alcohol — all absent. Errors silently mis-handle; the history screen has no data shape to render; the breakdown can't show food vs alcohol per person.
**Why it happens:** the Open Design handoff is internally consistent and detailed, so it reads as authoritative; the real API was built independently in Phase 2–4.
**How to avoid:** treat the Reconciliation table as the contract. Build `api/dto.ts` from the real serializers. Add a Vitest test that parses real fixtures (not design-shaped ones) through the zod DTOs.
**Warning signs:** any `422` handling; any `z.number()` for money; any reference to `SplitResult`/`foodComponent`/`perPersonShares`/`minorUnits` field/`payerNodes` field/`note` on settlement.

### Pitfall 2: Two 401s conflated (login-failure vs session-expiry)
**What goes wrong:** a wrong-password login triggers the refresh→/login interceptor (infinite bounce or wrong UX), or a real session-expiry shows an inline "invalid credentials" banner.
**Why it happens:** dj-rest-auth login returns **400** for bad credentials (DRF validation), while *authed* endpoints return **401** when the access cookie is expired. They're different.
**How to avoid:** the refresh interceptor must EXCLUDE the auth endpoints (`/auth/login/`, `/auth/registration/`, `/auth/token/refresh/`) — a 401/400 from those is surfaced to the form, never refreshed. Only a 401 from a protected route triggers refresh-once.
**Warning signs:** `/login` redirect loop; refresh called on the login request itself.

### Pitfall 3: Idempotency key generated per render
**What goes wrong:** React re-renders mint a new key, so a retry of the *same* submit creates a duplicate expense (the 200-replay never triggers).
**Why it happens:** `crypto.randomUUID()` in render body.
**How to avoid:** generate the key once per *submit attempt* (e.g. on form mount or first submit), store it in form state / a ref; reuse it across retries of that attempt; mint a new one only after a successful create or an explicit reset. A same-key/different-payload resubmit returns **409 `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`** — surface as a conflict, not a field error.
**Warning signs:** duplicate expenses on double-click; 409 on a legitimate edit-then-resubmit.

### Pitfall 4: Money parsed as float / client arithmetic creeping in
**What goes wrong:** `Number("186.40") + Number("23.80")` for a "day total" or a "remaining after split" — float drift + a banned second source of truth.
**Why it happens:** the history/reports/detail screens *look* like they need sums; the design mockups hardcode demo totals.
**How to avoid:** never sum money strings. Day totals are NOT available from the real list endpoint — either omit them or add a backend field later (Open Q#5). Reports `total` is not returned — omit it (do not sum `by_category`). The ONLY arithmetic is the tally echo (`total − Σ typed payer amounts`, on user-typed values, for live feedback). A Vitest test asserts no money summation in the money/display path.
**Warning signs:** any `reduce((a,b)=>a+Number(b.amount),0)` over server amounts; a `total` rendered that the API didn't return.

### Pitfall 5: CSRF header missing on unsafe requests
**What goes wrong:** every POST/PUT/PATCH/DELETE returns 403 "CSRF Failed" because `JWT_AUTH_COOKIE_USE_CSRF=True`.
**Why it happens:** cookie-JWT still requires CSRF on unsafe methods; the SPA must echo the `csrftoken` cookie into `X-CSRFToken`.
**How to avoid:** the request interceptor (Pattern 1) attaches the header on unsafe methods. The CSRF cookie is NOT httpOnly (Django default), so JS can read it. Ensure the SPA has made at least one GET first so Django has set `csrftoken` (a GET to `/api/auth/user/` on bootstrap suffices).
**Warning signs:** 403 on the first POST; "CSRF Failed: CSRF cookie not set".

### Pitfall 6: Vite proxy not configured → CORS/credentials errors in dev
**What goes wrong:** the SPA on `:5173` calls `http://localhost:8000/api/...` cross-origin; cookies don't attach or CORS preflight fails.
**Why it happens:** no dev proxy; absolute API URLs.
**How to avoid:** `vite.config.ts` → `server.proxy["/api"] = { target: "http://localhost:8000", changeOrigin: true }`; the axios `baseURL` is `/api` (relative). Then dev is same-origin and cookies/CSRF "just work". (CORS_ALLOWED_ORIGINS already lists `:5173` as a backstop.)
**Warning signs:** preflight 403; `Set-Cookie` ignored by the browser.

### Pitfall 7: History list lacks the fields the design row needs
**What goes wrong:** `ExpenseRow` wants `paidByLabel`, `participantCount`, `alcoholAmount`, day `tally` — the list returns only `{id, trip, category, date, total, status, created_by, created_at}`.
**Why it happens:** design assumed an enriched, server-grouped feed.
**How to avoid:** render the list from what exists (category name via `/persons`+`/categories` join or a category map, date, total, status). Group by `date` client-side (non-monetary). Drop per-row payer/participant/alcohol meta on the LIST (it's available on the detail screen via the breakdown). If a richer list is required, that's a backend change — flag it (Open Q#5), don't fake it client-side.
**Warning signs:** undefined `paidByLabel`; summing day tallies client-side.

### Pitfall 8: Expense detail can't show "who ate / who drank / who paid"
**What goes wrong:** HIST-02 requires the breakdown (who ate/drank/paid, food/alcohol split, per-payer shares); the detail GET returns `{expense, breakdown:{per_individual, per_payer_charge, per_payer_balance}, balances}` — it has per-person *total* shares and per-payer charges, but **NOT** the participation rows (who ate/drank), the payment rows (who paid), the alcohol lines, or a per-person food-vs-alcohol split.
**Why it happens:** `_serialize_expense_result` serializes the *computed* breakdown, not the input child rows.
**How to avoid:** flag as Open Q#3. The cleanest fix is a small backend addition: have the expense detail also return `participations`/`payments`/`alcohol` (the input rows) so the SPA can render "кто ел / кто пил / кто платил". The per-person food/alcohol split (`perPersonShares[].food/.alcohol`) is NOT computed by the engine's public breakdown — the SPA must either omit that column or the backend must expose it. **Do not reconstruct it client-side (money math).**
**Warning signs:** an empty "кто ел" panel; deriving food/alcohol per person on the client.

## Code Examples

### Vite config (dev proxy + Vitest)
```typescript
// frontend/vite.config.ts — Source: vitejs.dev + vitest.dev
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": { target: "http://localhost:8000", changeOrigin: true } } },
  test: { environment: "jsdom", globals: true, setupFiles: "./src/test/setup.ts" },
});
```

### ProtectedRoute (auth bootstrap via GET /api/auth/user/)
```typescript
// src/app/ProtectedRoute.tsx — Source: GET /api/auth/user/ → 200 {id,email} | 401
import { Navigate, Outlet } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
export function ProtectedRoute() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["me"], retry: false,
    queryFn: async () => (await api.get("/auth/user/")).data,  // 401 → isError
  });
  if (isLoading) return null;                  // or a splash skeleton
  if (isError || !data) return <Navigate to="/login" replace />;
  return <Outlet />;
}
```

### Error mapping (the 400 branch is load-bearing)
```typescript
// src/lib/errors.ts — Source: exceptions.custom_exception_handler + DRF + _conflict_or_reraise
export type UiError =
  | { kind: "domain"; code: string; detail: string }   // 400 {code, detail}
  | { kind: "fields"; fields: Record<string, string[]> } // 400 DRF serializer errors
  | { kind: "conflict"; code: string }                 // 409 ALREADY_DISABLED / NOT_DISABLED / IDEMPOTENCY_KEY_PAYLOAD_MISMATCH
  | { kind: "forbidden" }                               // 403 → "no access to this trip"
  | { kind: "unauthorized" }                            // 401 → (interceptor handles refresh/redirect)
  | { kind: "retry" };                                  // 5xx / network
export function toUiError(e: any): UiError {
  const s = e?.response?.status; const d = e?.response?.data;
  if (s === 409 && d?.code) return { kind: "conflict", code: d.code };
  if (s === 400 && d?.code)  return { kind: "domain", code: d.code, detail: d.detail };
  if (s === 400)             return { kind: "fields", fields: d ?? {} };
  if (s === 403)             return { kind: "forbidden" };
  if (s === 401)             return { kind: "unauthorized" };
  return { kind: "retry" };
}
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| CRA | Vite 8 | CRA deprecated | Use Vite (project table). |
| Style Dictionary v3 `.extend()` + sync `buildAllPlatforms()` | v5 `new StyleDictionary(config)` + `await sd.buildAllPlatforms()` (ESM, async) | SD v4/v5 | The config + build call are async ESM; `registerTransform({type:'name', transform})` (was `transformer`). `[CITED: styledictionary.com/reference/api]` |
| RTL bundles dom | RTL 16 requires explicit `@testing-library/dom@^10` peer | RTL 16 | Install `@testing-library/dom` directly. `[VERIFIED: npm registry]` |
| JWT in localStorage | httpOnly cookie JWT | project decision | SPA never reads the token; refresh is reactive on 401. |

**Deprecated/outdated:**
- The design manual's "React 18" recommendation — overridden by the project's React 19 (CONTEXT).
- The design docs' `422`/`SplitResult`/idealized API — superseded by the real `400 {code,detail}` + `{expense,breakdown,balances}` (Reconciliation table).

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | CSRF cookie/header names are Django defaults `csrftoken` / `X-CSRFToken` (base.py sets no override) | Pattern 1 / Pitfall 5 | If a custom name were configured, every unsafe request 403s. base.py shows no override, so LOW risk; confirm at HUMAN-UAT. |
| A2 | The ambiguous-multi-payer domain code is `AMBIGUOUS_MULTI_PAYER_NETTING` | Reconciliation / Open Q#4 | Wrong code → the survey can't route the ambiguous error back to the payer step. MUST verify against `domain/errors.py` (not read this session). |
| A3 | The exact blank-reason code on DELETE is `REASON_REQUIRED` (or `AUDIT_ACTOR_REASON_REQUIRED`) | Reconciliation | Wrong code → mis-mapped delete-reason error. Both names appear in services/audit; verify against `apps/audit/services.py`. |
| A4 | `minorUnits` should be derived from `currency` client-side (no Trip field exists; v1 is EUR=2) | Pattern 4 / Open Q#2 | If a non-EUR trip is ever created, the SPA must know its minor units; backend `_exponent_for` hardcodes 2 for v1, so EUR-only is safe now. |
| A5 | Login invalid-credentials is HTTP 400 (DRF non-field error), not 401 | Reconciliation / Pitfall 2 | If it were 401, the interceptor would mis-handle it. dj-rest-auth/SimpleJWT typically 400s on bad creds via the serializer; confirm at HUMAN-UAT. |
| A6 | The design's per-person food/alcohol split + audit endpoint do not exist and need a backend addition (or are dropped) | Pitfall 8 / Open Q#3 | If the planner assumes they exist, HIST-02's "food/alcohol per person" + audit panel can't be built. Verified ABSENT in `services.py`/`urls.py`. |
| A7 | The `ru-RU` locale is appropriate for `Intl.NumberFormat` (Cyrillic UI copy) | Pattern 4 | A wrong locale changes grouping/decimal glyphs; the design wants `€` symbol + tabular nums — verify the formatted parts match `balances.html` (`+€142.50`). |

**If this table is empty:** it is not — A1–A7 need confirmation. A2/A3 (domain codes) and A6 (missing breakdown fields) are the highest-value items for the planner and discuss-phase to resolve, because they may require a small backend addition or change which UI columns are buildable.

## Open Questions

1. **Reports chart bar fraction (`--v`) without a server-provided percentage.**
   - What we know: `GET /reports/` returns `by_category:[{category,name,total}]` only — no `pct`, no `count`, no grand `total`.
   - What's unclear: the design's `ReportChart` wants a 0..1 fraction per bar; computing `amount/maxAmount` client-side is a *ratio of money strings* — arguably not "money math" (no currency arithmetic, just a visual scale), but it touches money values.
   - Recommendation: treat a bar-length ratio as a **presentation scale** (allowed — it's not deriving an owed amount), computed from the displayed totals as `Number(total)/Number(maxTotal)`; OR omit percentages and show absolute bars only. Flag for discuss-phase: is a max-relative bar fraction acceptable, or should the backend add `pct`? (Recommend the former — it's display scaling, not ledger math.)

2. **`minorUnits` source.** Trip DTO has no `minorUnits`; backend is EUR=2 only. Recommendation: derive from `currency` via a tiny ISO-4217 map (EUR→2), default 2. Confirm no non-2 currency is creatable in v1 (the allowlist includes JPY=0 but `_exponent_for` returns 2 regardless — so JPY would mis-split; v1 is EUR-only in practice).

3. **Expense detail "who ate/drank/paid" + per-person food/alcohol.** The detail GET returns the computed breakdown but NOT the participation/payment/alcohol input rows, and the engine breakdown has no per-person food/alcohol split. Recommendation: a small backend addition to `_serialize_expense_result` to include `participations`/`payments`/`alcohol` input rows (cheap, no math) so HIST-02's "кто ел/пил/платил" is buildable; the per-person food-vs-alcohol column should be dropped OR the engine breakdown extended (larger). Decide in discuss-phase.

4. **Exact ambiguous-multi-payer domain code.** Needed to route that 400 back to the payer step. Verify the constant in `domain/errors.py` (not read this session) — `[ASSUMED]` `AMBIGUOUS_MULTI_PAYER_NETTING`.

5. **Unified history ledger (expenses + settlements + day tallies).** The design shows one chronological feed with day tallies and settle-up transfer rows merged. Real API has two separate cursor feeds (`/expenses/`, `/settlements/`) and no day tally. Recommendation for v1: render the expense history (HIST-01) from `/expenses/` grouped by date client-side; show settlements either as a separate section or merged client-side by date; **no day-tally** (omit, or add a backend field later). Confirm scope in discuss-phase.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | Vite build, Vitest, SD | ✓ | 22.18.0 | — |
| npm | install | ✓ | 10.9.3 | — |
| Vite dev server | local dev | ✓ (Node 22) | 8.0.14 | — |
| Vitest + jsdom | unit/component tests | ✓ (run locally) | 4.1.7 / 29.1.1 | — |
| Style Dictionary | token build (`npm run tokens`) | ✓ (Node 22) | 5.4.2 | — |
| Django API (running) | live integration smoke | ✗ (Dockerized, daemon not running locally) | — | MSW / fixtures for tests; live smoke → HUMAN-UAT |
| Docker daemon | `frontend` compose service smoke | ✗ (not running locally) | — | `docker compose config` validates; full smoke → HUMAN-UAT |

**Missing dependencies with no fallback:** none that block local build/test (Node 22 present; build, typecheck, Vitest all run locally).
**Missing dependencies with fallback:** the running Django API (→ MSW/fixtures locally; live integration deferred to HUMAN-UAT, mirroring Phase 4's deferred Docker smoke) and the Docker daemon (→ `docker compose config` only; image smoke deferred to HUMAN-UAT).

## Validation Architecture

> `workflow.nyquist_validation` is `true` in config.json → this section is REQUIRED and drives VALIDATION.md.

### Test Framework
| Property | Value |
|----------|-------|
| Framework | Vitest 4.1.7 + @testing-library/react 16.3.2 + jsdom 29.1.1 (+ user-event 14, jest-dom 6, MSW 2.14) |
| Config file | `frontend/vite.config.ts` (`test:` block) + `frontend/src/test/setup.ts` (jest-dom + MSW server) — **none — see Wave 0** (greenfield) |
| Quick run command | `cd frontend && npx vitest run <file> -t "<name>"` (or `npm test -- <file>`) |
| Full suite command | `cd frontend && npm test -- --run` (plus `npx tsc -b --noEmit` for typecheck) |

### Phase Requirements → Test Map
| Req ID | Behavior (observable, proves the requirement) | Test Type | Automated Command | File Exists? |
|--------|-----------------------------------------------|-----------|-------------------|-------------|
| **EXP-02** | All participants pre-selected (chips `is-on`); toggling a chip off sets `included=false`, removes that member from the ate/drank lists (renders "не участвует"), drops them from payer `<select>` options, and reassigns a chosen-but-excluded payer | unit (reducer) + component (RTL+user-event) | `npx vitest run src/features/add-expense/surveyReducer.test.ts` | ❌ Wave 0 |
| **EXP-02** | Submit transforms reducer state → real composite body: `participations:[{person,ate,drank}]` (one row per included), `alcohol:[{kind,unit_price,qty}]` (`by-volume→volume`), `payments:[{payer,amount}]`, `trip` in body | unit (transform) | `npx vitest run src/features/add-expense/toPayload.test.ts` | ❌ Wave 0 |
| **HIST-01** | History renders the cursor feed (`PaginatedExpenseReadList`) grouped by `date`; soft-deleted rows (`status:"disabled"`) render struck-through with a Restore control; `next` cursor drives infinite query; restore mutation invalidates `['history']`+`['balances']` | component (RTL + MSW) | `npx vitest run src/features/history/History.test.tsx` | ❌ Wave 0 |
| **HIST-02** | Expense detail renders server breakdown verbatim: `per_individual` per-person shares, `per_payer_charge`, `per_payer_balance`; €0.00 comped renders as a calm row; soft-deleted opens with struck-through + Restore (NOT delete) | component (RTL + MSW) | `npx vitest run src/features/expense-detail/ExpenseDetail.test.tsx` | ❌ Wave 0 |
| **RPT-01** | By-category tab renders `by_category:[{category,name,total}]` as table rows; a €0.00 category renders as a calm `.zero` row (not an error); bar `--v` is a presentation ratio (no owed-amount math) | component (RTL + MSW) | `npx vitest run src/features/reports/Reports.test.tsx -t "by category"` | ❌ Wave 0 |
| **RPT-02** | By-person tab lists the 3 payer nodes (`settled_by===null`) with "Оплатил" from `by_payer[].total` and "Чистый баланс" from `balances.per_payer[].balance`; non-payers fold under their payer; settled = grey not error | component (RTL + MSW) | `npx vitest run src/features/reports/Reports.test.tsx -t "by person"` | ❌ Wave 0 |
| **CORE (no client money math)** | A guard test asserts the money/display path performs no summation/derivation of server amounts: `Money` only formats a single string; the tally is the only arithmetic; no `reduce`/`+` over `.amount`/`.total`/`.balance` in `lib/money.ts` or screen render | unit (assertion / static) | `npx vitest run src/lib/money.test.ts -t "no money math"` | ❌ Wave 0 |
| **CORE (tally echo — the ONLY permitted arithmetic)** | `remaining = total − Σ payer amounts` (on typed strings); classifies `exact` (\|remaining\|<half-minor-unit), `under` (>0), `over` (<0); excluded-payer cascade re-runs it | unit | `npx vitest run src/features/add-expense/tally.test.ts` | ❌ Wave 0 |
| **CORE (zod DTO parsing — don't trust the wire)** | Real-shaped fixtures parse cleanly through `api/dto.ts`; a malformed/legacy-shaped (e.g. `422`/`SplitResult`) payload fails parse | unit | `npx vitest run src/api/dto.test.ts` | ❌ Wave 0 |
| **CORE (Money formatting + minor units)** | `formatParts("142.50","EUR",2)` → `+€ / 142 / .50` parts (credit, signed); minor-units variant (e.g. 0) formats without a fraction; never `float` arithmetic | unit | `npx vitest run src/lib/money.test.ts` | ❌ Wave 0 |
| **CORE (route guards)** | `ProtectedRoute` redirects to `/login` when `GET /auth/user/` 401s; renders children when 200 | component (RTL + MSW) | `npx vitest run src/app/ProtectedRoute.test.tsx` | ❌ Wave 0 |
| **CORE (error-state mapping)** | `toUiError`: 401→unauthorized, 403→forbidden ("no access"), 5xx/network→retry, 400+code→domain (survey-step map), 400 fields→fields, 409→conflict; login-endpoint 400 → invalid-credentials inline (NOT refresh) | unit | `npx vitest run src/lib/errors.test.ts` | ❌ Wave 0 |
| **CORE (CSRF + 401-refresh interceptor)** | request interceptor adds `X-CSRFToken` on unsafe methods; response 401 (protected route) → refresh-once → retry; refresh failure → `/login`; auth-endpoint 401/400 NOT refreshed | unit (MSW) | `npx vitest run src/api/client.test.ts` | ❌ Wave 0 |
| **CORE (token pipeline parity — Success Criterion #4)** | `npm run tokens` regenerates `tokens.css`; the generated `:root` contains every flat var design-system.css references (`--sp-4`, `--r-md`, `--e1`, `--fg-muted`, `--accent-ring`, `--surface-raised`, `--ease-spring`…) and is byte-stable | build assertion | `cd frontend && npm run tokens && git diff --exit-code src/styles/tokens.css` | ❌ Wave 0 |

### Sampling Rate
- **Per task commit:** the quick run for the file(s) touched (`npx vitest run <file>`), plus `npx tsc -b --noEmit` if types changed.
- **Per wave merge:** full Vitest suite (`npm test -- --run`) + typecheck + `npm run build` (the build must succeed; it runs locally on Node 22) + `npm run tokens && git diff --exit-code src/styles/tokens.css` (token parity).
- **Phase gate:** full suite green + build green + token parity before `/gsd-verify-work`. Live API integration + Docker image smoke are **deferred HUMAN-UAT** (daemon/backend not local) — captured in `05-HUMAN-UAT.md` mirroring Phase 4.

### Wave 0 Gaps
- [ ] `frontend/` scaffold (`npm create vite@latest frontend -- --template react-ts`) + the pinned install set.
- [ ] `frontend/vite.config.ts` — plugin-react + dev proxy `/api → :8000` + Vitest (`jsdom`, `globals`, setupFiles).
- [ ] `frontend/src/test/setup.ts` — `@testing-library/jest-dom` + MSW `server` (`beforeAll/afterEach/afterAll`).
- [ ] `frontend/src/test/handlers.ts` + `frontend/src/test/fixtures/` — MSW handlers + the verbatim Greek-trip data **reconciled to the REAL DTO shapes** (Trip without minorUnits/members; balances `{per_payer,edges}`; flat history feed; `{expense,breakdown,balances}` detail; reports `{by_category,by_payer}`).
- [ ] `frontend/style-dictionary.config.mjs` + `frontend/tokens.build.json` (reconciled copy) — and the first committed `src/styles/tokens.css`.
- [ ] `frontend/src/api/dto.ts` — the zod DTOs (the parse-the-wire gate) before any screen consumes data.
- [ ] Test files listed in the map above (created RED-first per Nyquist where practical — the reducer/tally/dto/money/errors tests are pure and ideal for TDD).
- [ ] Framework install: included in the `npm install -D …` set above.

*(There is no existing frontend test infrastructure — this is greenfield; Wave 0 establishes all of it.)*

## Security Domain

> `security_enforcement` is `true`, `security_asvs_level: 1`. Most server-side controls (authn, authz/IDOR, input validation, crypto) are owned by the EXISTING Phase 2–4 backend and are out of scope to re-implement here; the SPA's security surface is the browser/transport boundary.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control (SPA side) |
|---------------|---------|-----------------------------|
| V2 Authentication | yes | httpOnly cookie JWT (SPA never reads/stores the token); `withCredentials`; reactive refresh-once on 401. Backend owns issuance/rotation/blacklist. |
| V3 Session Management | yes | Server-set httpOnly `tbp-access`/`tbp-refresh`; `SameSite=Lax`; `Secure` in prod (`JWT_AUTH_SECURE`). SPA does NOT manage session lifetime beyond the refresh interceptor. |
| V4 Access Control | yes (display) | Backend enforces trip-membership IDOR (404 for non-members on list+detail). SPA must render 403 → "no access" and never assume client-side authorization; it only *displays* what the API returns. |
| V5 Input Validation | yes | zod on inbound DTOs ("don't trust the wire") + RHF/zod on forms (mirror server, server authoritative). Backend re-validates everything. |
| V6 Cryptography | no | No client-side crypto (tokens are server-managed; `crypto.randomUUID()` for idempotency keys is not security crypto). Never hand-roll. |
| V7 Error/Logging | yes | Map errors to safe UI messages; never render raw server stack traces (the backend already suppresses them — `custom_exception_handler` falls through to DRF default, no leak). |
| V12 Files/Resources | yes | Receipts are served ONLY via the auth-gated `GET /api/receipts/:id/` (the `ReceiptRead.url`); the SPA must render images from that endpoint, NEVER construct a public media path (no public `MEDIA_URL` exists). |
| V14 Config | yes | Vite dev proxy keeps dev same-origin; prod serves the SPA separately; never embed secrets in the bundle (there are none — auth is cookie-based). |

### Known Threat Patterns for React SPA + cookie-JWT

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| XSS token theft | Information Disclosure | httpOnly cookies (token unreachable by JS); React escapes by default; no `dangerouslySetInnerHTML` for server text; do not put auth tokens in localStorage. |
| CSRF on unsafe requests | Tampering | `JWT_AUTH_COOKIE_USE_CSRF=True` + SPA echoes `csrftoken`→`X-CSRFToken` on POST/PUT/PATCH/DELETE; `SameSite=Lax` cookies. |
| IDOR via crafted ids | Elevation / Info Disclosure | Backend membership-scopes every queryset (404 for non-members); SPA renders 403/404 honestly, never exposes another trip's data by guessing ids. |
| Receipt media path leak | Information Disclosure | Render receipts only via the auth-gated endpoint URL from `ReceiptRead.url`; never a public/static media URL (none exists). |
| Open redirect on `?next=`/login return | Tampering | If a login-return param is honored (expense-detail spec mentions `login?next=`), validate it is a same-origin relative path before navigating. |
| Duplicate expense via double-submit | (integrity) | Stable per-attempt `Idempotency-Key`; server dedupes (200 replay) / 409 on payload mismatch. |
| Float money drift | (integrity) | Money as strings end-to-end; `Intl.NumberFormat` for display only; zero client arithmetic (enforced by a Vitest guard test). |

## Sources

### Primary (HIGH confidence)
- `backend/apps/expenses/{serializers,views,services,exceptions,urls,pagination,models}.py` — exact composite payload, `{expense,breakdown,balances}` shape, `compute_trip_balances`/`compute_trip_reports` output, cursor pagination (`-date,-id`), Idempotency-Key contract, 409 conflict codes, receipt endpoints.
- `backend/apps/trips/{serializers,views,urls,models}.py` — Trip/Person fields, `settled_by` overlay (null=payer node), `/api/trips/setup/` payload (`settled_by_index`), IDOR scoping.
- `backend/apps/accounts/{urls,serializers}.py` — `/api/auth/*` surface, email-only registration (`password1/2`, no username/name).
- `backend/config/settings/base.py` + `dev.py` — `REST_AUTH` (cookie names `tbp-access`/`tbp-refresh`, `JWT_AUTH_COOKIE_USE_CSRF`), `SIMPLE_JWT` (15min/7day, rotate+blacklist), `CORS_ALLOWED_ORIGINS=["http://localhost:5173"]`, `COERCE_DECIMAL_TO_STRING`, `EXCEPTION_HANDLER`.
- `backend/config/urls.py` — route mounting (`api/auth/`, `api/` expenses-before-trips).
- Generated OpenAPI schema (`python manage.py spectacular`, 2188 lines) — verified ExpenseRead/Trip/Person/Settlement/ReceiptRead/JWT/Login/Register field types + `readOnly` flags + the 26 paths; confirmed singleton/composite endpoints are APIViews (codegen can't fully infer them → hand-written zod is correct).
- `design/{tokens.json, design-system.css, SPEC.md, DESIGN-BUILD-MANUAL.md, README.md, balances.html}` + `design/docs/screens/{index,add-expense,balances,history,reports,expense-detail,login,create-trip,settle-up}.md` — design system, name-collision/value-drift evidence, per-screen component/state/validation specs, verbatim Greek-trip sample data.
- npm registry (`npm view`, 2026-05-31) — all package versions, peer deps, engines, repos, creation dates.

### Secondary (MEDIUM confidence)
- `styledictionary.com/reference/api` + `/reference/hooks/transforms/predefined` — v5 ESM async API, `registerTransform({type:'name'})`, `css/variables` format, `outputReferences`, built-in transform-group members.

### Tertiary (LOW confidence — flagged for validation)
- Domain error-code constant names not read this session (`AMBIGUOUS_MULTI_PAYER_NETTING`, `REASON_REQUIRED` vs `AUDIT_ACTOR_REASON_REQUIRED`) — `[ASSUMED]`; verify against `domain/errors.py` + `apps/audit/services.py` (Assumptions A2/A3).
- Login invalid-credentials being HTTP 400 — `[ASSUMED]` from dj-rest-auth/SimpleJWT behavior; confirm at HUMAN-UAT (A5).
- CSRF cookie/header names being Django defaults — `[ASSUMED]` (base.py sets no override; A1).

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH — every version verified on npm with peer-dep + engine checks; all repos established.
- Backend API contract: HIGH — read from source + cross-checked against the generated OpenAPI schema; the few gaps (audit endpoint, per-person food/alcohol split, history enrichment) are explicitly flagged, not guessed.
- Design pipeline (Style Dictionary): HIGH on the name collisions / missing tokens / value drift (read from the two files directly); MEDIUM on the exact v5 transform-group member list (documented but verify the css-group members at build time).
- Architecture / patterns: HIGH — derived from verified settings + CONTEXT locks.
- Pitfalls / Validation: HIGH — each maps to a concrete verified backend behavior and a runnable test.

**Research date:** 2026-05-31
**Valid until:** 2026-06-30 (stable backend contract; npm versions move faster — re-verify pins if planning slips >2 weeks).
