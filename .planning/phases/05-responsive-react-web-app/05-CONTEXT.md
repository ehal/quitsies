# Phase 5: Responsive React Web App - Context

**Gathered:** 2026-05-31
**Status:** Ready for planning
**Mode:** Smart discuss (autonomous) — all grey areas resolved with recommended option per the user's "act autonomously, don't stop" directive. The complete Open Design handoff (staged into `design/`) is the visual + interaction source of truth.

<domain>
## Phase Boundary

The first user-facing surface: a **responsive React SPA** that consumes the Phase 2–4 REST API and holds **zero money math**. It renders the full Open Design system — a guided branching expense-entry survey, the directed "who owes whom" balances home, full chronological history with per-expense breakdowns, by-category / by-person reports, plus the enabling surfaces (auth, trip list, guided trip creation, settle-up) and the cross-cutting state gallery (loading / empty / all-settled / error / 403 / session-expired). All styling derives from the Open Design `tokens.json` (W3C DTCG) compiled via **Style Dictionary** into CSS variables, layered with the hand-tuned `design-system.css` component classes.

**In scope** (full product SPA per the design handoff — the user directive is "implement the design"):
- Vite + React 19 + TypeScript scaffold with the design pipeline (Style Dictionary tokens → CSS vars + ported `design-system.css`).
- Cookie-JWT auth flow (login / register) against `/api/auth/*`; protected routing; active-trip context.
- Primitives layer (thin wrappers over `design-system.css`): `AppShell`, `Money`, `Button`, `Card`, `Field`/`Input`/`Select`, `Chip`, `Avatar`, `DebtEdge`, `Row`, `Sheet`, `Toast`, `Skeleton`, `EmptyState`, `ErrorState`, `Banner`, `Segmented`, `Status`, `Tag`, `Reconcile`, inline line-SVG `Icon` set.
- Screens: `/login`⇄`/register`, `/trips`, `/trips/new`, `/trips/:id/balances` (home), `/trips/:id/expenses/new` (hero survey A→H), `/trips/:id/expenses/:id` (show-the-math + receipt states), `/trips/:id/history`, `/trips/:id/reports`, `/trips/:id/settle`.
- Server-state via TanStack Query (fetch/cache/invalidate); forms via react-hook-form + zod; money displayed as server-returned strings via `Intl.NumberFormat` (trip-driven minor units).
- Cross-cutting states on every data route; success toasts; a11y (≥44px targets, `:focus-visible`, `prefers-reduced-motion`, no `scrollIntoView`).
- Frontend tests (Vitest + React Testing Library) over the client logic that exists (survey reducer, tally echo, zod parsing, Money formatting, route guards, error mapping); mocked API (MSW or fixtures).
- Vite dev proxy to the API; a `frontend` docker-compose service for parity.

**Requirement anchors:** EXP-02 (guided expense entry), HIST-01 (chronological history), HIST-02 (per-expense breakdown), RPT-01 (by-category report), RPT-02 (by-person/payer report). Auth, trips list, create-trip, balances, and settle-up are **necessary enabling surfaces** for those anchors to be reachable and usable (the phase goal is "the first user-facing surface — a responsive React SPA that consumes the API").

**Out of scope** (deferred / explicitly rejected — design `DESIGN-BUILD-MANUAL.md` §6):
- Debt-simplification / "minimize transfers" (v1 shows pairwise edges only).
- Auto-resolving the ambiguous multi-payer-multi-debtor case (it is **rejected** with a recoverable error returning the user to the payer step — never auto-decomposed).
- Multi-currency / FX, OCR / scan-to-fill, in-app real payments (settle-up is a recorded claim), Telegram-bot / native-mobile screens, generic shares/%/weights UI, recurring expenses, comments/chat, push management, trip-wide activity feed, CSV/PDF export, forgot-password / email-verification / "remember me" / token-paste auth.
- Dark mode (tokens authored semantically so it can be added later without restructuring; v1 is light only).
- **No client money math** of any kind beyond the single permitted input-echo (typed payer sum vs typed total) for the live tally.
</domain>

<decisions>
## Implementation Decisions

> All resolved autonomously to the recommended option. Each notes the rationale and the source of authority. Where the project `CLAUDE.md` stack table and the Open Design `DESIGN-BUILD-MANUAL.md` differ, the **project CLAUDE.md is authoritative** for this repo.

### Stack (project CLAUDE.md is binding)
- **Vite 8 + React 19.2 + TypeScript 5.x** (design manual says React 18; project stack table says React 19 — follow the project). **react-router-dom 7**, **@tanstack/react-query 5**, **axios 1** (`withCredentials`), **react-hook-form 7.76 + zod 4 + @hookform/resolvers 5**, **style-dictionary 5**. Node 22 (confirmed locally; satisfies Vite 8).
- **No UI component library / no Tailwind/MUI/Chakra** (design manual §3 — they would fight the hand-tuned token system and reintroduce the generic look the brief forbids). Thin React wrappers over `design-system.css` classes only.
- **Icons:** hand-port the inline line-SVGs from the mockups into a small `Icon` module (single 1.75 stroke, Lucide/Feather style, no emoji). Zero icon dependency — guarantees pixel-match to the mockups.

### Design pipeline (satisfies Success Criterion #4 — Style Dictionary is mandatory here)
- **Style Dictionary is the source of truth for the `:root` CSS variables.** `design/tokens.json` (W3C DTCG) → a **custom SD config** with a name transform emitting the *exact flat names* `design-system.css` already consumes (`--bg`, `--surface`, `--fg`, `--fg-muted`, `--accent`, `--accent-hover/-press/-weak/-ring`, `--credit`, `--debit`, `--danger`, `--sp-1..16`, `--r-sm/md/lg/xl/pill`, `--e1/e2/e3`, `--font-display/body/mono`, `--dur-*`, `--ease-*`, `--container`, `--rail-w`, `--shell-max`) → output `frontend/src/styles/tokens.css`.
- **Reconcile token gaps:** `tokens.json` is missing a few values the hand-tuned CSS uses (`surface-raised`, `accent-ring`, slightly different `ease-spring`, and small value drift on `bg`/`credit`/`debit`). Add the missing entries to a copied build-input `tokens.json` and align values so the generated `tokens.css` reproduces the hand-tuned look (verify against `design/balances.html`). **The design manual permits "optionally regenerate CSS from tokens"; the phase success criterion makes it required.**
- **`design-system.css` keeps its component-class vocabulary** (ported verbatim to `frontend/src/styles/design-system.css`), with its `:root` block removed — the generated `tokens.css` is imported first, then `design-system.css`. The look survives the port intact (design manual §4: "build thin React wrappers over these classes — keep the class names").
- SD runs as an `npm run tokens` prebuild step; the **generated `tokens.css` is committed** so day-to-day dev/build doesn't require re-running SD.

### API integration (target the REAL backend, not the design's idealized shape)
- The design docs reference `POST /trips/:id/expenses` + `422` field-scoped errors + a `SplitResult` shape. The **actual** Phase 3/4 API differs and is authoritative:
  - Auth (cookie-JWT, httpOnly): `POST /api/auth/login/` · `POST /api/auth/logout/` · `GET /api/auth/user/` · `POST /api/auth/token/refresh/` · `POST /api/auth/registration/` (email-only).
  - Trips/persons: `/api/trips/` (CRUD) · `/api/persons/` (CRUD) · `POST /api/trips/setup/` (guided two-pass atomic setup) · `GET /api/trips/<id>/balances/` · `GET /api/trips/<id>/reports/`.
  - Expenses/settlements: `/api/expenses/` (composite POST returns `{expense, breakdown, balances}`; list = cursor history over active+disabled, status-flagged; supports an **`Idempotency-Key`** header) · `POST /api/expenses/<id>/restore/` · `/api/settlements/` (CRUD) · `POST /api/settlements/<id>/restore/`.
  - Receipts: `POST /api/expenses/<id>/receipts/` (multipart) · `GET /api/receipts/<id>/` (auth-gated serve).
- **Errors:** domain rejections surface as **`400 {code, detail}`** via the global handler (NOT 422); serializer validation surfaces as DRF 400 with field errors. The UI maps these to the per-step UX the design describes (parse domain `code` for the survey-step mapping; the ambiguous-multi-payer case → its domain code → return focus to the payer step, never auto-decompose). `401` → refresh-then-login; `403` → "no access to this trip"; `5xx`/network → retryable.
- **Planning research MUST extract the exact request/response field names + error codes** from `backend/apps/expenses/serializers.py`, `services.py`, `exceptions.py`, `apps/trips/serializers.py`, `apps/accounts`, and the drf-spectacular OpenAPI schema, then derive the zod DTOs from that ground truth. Do not hardcode the design doc's field names where they differ.
- **DTO validation:** hand-write **zod** schemas for the consumed DTOs (the surface is bounded) and parse API responses at the boundary (project CLAUDE.md: "don't trust the wire"). zod is the single source of TS DTO types. OpenAPI-typegen is optional reference only — not the runtime gate.

### Auth & money & state
- **Auth transport:** axios `withCredentials: true`; an interceptor attaches the CSRF header on unsafe methods (cookie-CSRF is enabled backend-side) and, on `401`, attempts `POST /api/auth/token/refresh/` **once** then redirects to `/login` on failure. **No JWT in JS storage** (httpOnly cookies only — XSS-safe, per project CLAUDE.md).
- **Money:** a `Money` component using `Intl.NumberFormat(trip.currency, { minimumFractionDigits: minorUnits, ... })`; amounts arrive as **strings** (DRF `coerce_to_string`) and are parsed for **display only** — never `float`, never client arithmetic. The `.money` / `.cur` / `.minor` markup; tabular lining nums; right-aligned; never animated; never in a gradient. Minor units are **data-driven** from the trip, not hardcoded to 2.
- **Server state:** TanStack Query for everything server-owned. Query keys: `['trips']`, `['trip', id]`, `['balances', id]`, `['history', id]`, `['reports', id]`, `['expense', id, expenseId]`, `['receipt', receiptId]`. Mutations invalidate the affected keys (post-expense → invalidate balances/history/reports/trip). **No Redux.**
- **Local state:** the add-expense survey is a **`useReducer` state machine** (branching A→H, visible-step renumbering, tally echo). All other local state is component-level.

### Routing, scope & enabling surfaces
- **react-router-dom 7** with the routes in the design manual §7. A `ProtectedRoute` guard (redirect to `/login` when unauthenticated); an **active-trip provider** (header/side-rail trip name + currency; switcher returns to `/trips`); `/trips/:id` → redirect to `…/balances`.
- **Full SPA scope** (all 10 product screens + the states gallery). Rationale: the requirement anchors (EXP/HIST/RPT) are unreachable without auth + trip context + balances home; the user directive is to "implement the design" (the whole cohesive system); the phase goal is "the first user-facing surface." Settle-up is reachable from a balances edge (record-payment shortcut).

### Backend availability, testing & Docker
- Backend is Dockerized and **not running locally** (project CLAUDE.md). Frontend dev uses a **Vite proxy** `/api → http://localhost:8000`. Component dev + tests use **mocked API responses / fixtures** seeded with the verbatim Greek-trip sample data from `design/SPEC.md`. **Live end-to-end API integration is deferred to HUMAN-UAT** (run alongside the backend in Docker) — mirroring Phase 4's deferred Docker smoke. Build, typecheck, and unit/component tests **do run locally** (Node 22 present).
- **Frontend tests (Vitest + RTL):** cover the survey reducer (branch reveal + renumbering + cascade-on-exclude), the tally echo (`exact`/`under`/`over`, the single permitted client arithmetic), zod DTO parsing, `Money` formatting (currency + minor-units variants), route guards, and error-state mapping (401/403/5xx → correct UI). The "provably correct money math" mandate lives in the backend domain engine; the frontend's job is to **not compute money** — a test asserts no split/net/roll-up is derived client-side.
- **Docker:** add a `frontend` service to `docker-compose.yml` (multi-stage Node build → static serve) with the API proxied; **full Docker smoke deferred to HUMAN-UAT** (Docker daemon not running locally — project CLAUDE.md).
</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets (backend contract the SPA consumes)
- **Auth (Phase 2):** cookie-JWT via dj-rest-auth — `tbp-access`/`tbp-refresh` httpOnly cookies, rotation + blacklist-on-logout, cookie-CSRF on unsafe requests. Endpoints under `/api/auth/`.
- **Trips/persons (Phase 2):** `/api/trips/`, `/api/persons/`; trip-membership-scoped (IDOR-safe: non-member gets `[]` on list, `404` on detail). Payer **overlay** (`Person.settled_by`), not "couples". Balances roll up to payer nodes.
- **Expense service + API (Phase 3):** composite `POST /api/expenses/` → `{expense, breakdown, balances}` (money as **strings**, integer-cents engine, CC-38). Cursor history over active+disabled (status-flagged). `GET /api/trips/<id>/balances/` → directed pairwise edges + per-payer (sums to zero). `GET /api/trips/<id>/reports/` → `by_category` + `by_payer`. Settlements CRUD + restore. Guided `POST /api/trips/setup/` (TRIP-02). Idempotency-Key on the composite POST. Domain errors → uniform `400 {code, detail}`.
- **Receipts (Phase 4):** `POST /api/expenses/<id>/receipts/` (multipart, EXIF-stripped, JPEG/PNG/WEBP) + auth-gated `GET /api/receipts/<id>/` (route name `receipt-detail`). 0..N per expense; soft-delete + audit.
- **OpenAPI 3 schema** at `/api/schema/` (drf-spectacular) — the machine-readable contract.

### Design handoff (staged into `design/`)
- `design/tokens.json` (W3C DTCG), `design/design-system.css` (tokens-as-CSS-vars + component classes), `design/SPEC.md` (art-direction rules + **verbatim Greek-trip sample data**), `design/DESIGN-BUILD-MANUAL.md` (the build manual — was `CLAUDE.md`, renamed to avoid auto-load), 11 HTML mockups (`balances.html` is the gold-standard reference), and `design/docs/screens/*.md` (per-screen React implementation specs: component tree, local vs server state, API calls, states, validation, classes, a11y, gotchas).

### Established Patterns (carry forward)
- The client does **NO money math** (the project's core invariant on the UI side); server-computed values are displayed/formatted only.
- Debt direction is explicit (debtor → arrow → creditor + sign + label, colorblind-safe — never red/green alone). One coral accent used sparingly. Pill radius only on participant chips.
- Soft-deleted expenses shown struck-through/greyed with who-deleted + reason; restore available. €0.00 "comped" is a valid calm row, not an error.

### Integration Points
- Every amount on screen is server-returned. Post-mutation cache invalidation keeps balances/history/reports consistent. Receipts rendered via the auth-gated `receipt-detail` URL (never a public media path). The active-trip's `currency` + `minorUnits` drive all `Money` formatting.
</code_context>

<specifics>
## Specific Ideas

- **`balances.html` is the gold-standard reference** — match its layout, money formatting, and directed-debt row pattern; read it before building shared primitives.
- **Two hero screens, build most carefully:** `balances` (the home / directed-debt pattern) and `add-expense` (the A→H branching survey state machine + the no-client-math submit→server-breakdown contract). The `design/docs/screens/add-expense.md` spec is implementation-ready (reducer shape, branch reveal, renumbering, cascade-on-exclude, tally classes, validation per step, gotchas).
- **Reconcile the design's idealized API to the real one** at the data layer (a thin typed API client + zod parsers), so screen components consume clean typed DTOs and never see the 400-vs-422 / field-name differences.
- **Desktop is the priority to get right** (the design manual flags the mobile layout as already good): real `[280px side-rail][content]` grid, max-width 1320px, page-head titles, hover/focus states, no horizontal scroll at 1024/1280/1440/1920, mobile column still reads at 360/390/430.
- **Keep files < ~1000 lines; split components.** Reuse `design-system.css` classes; add only screen-local CSS (CSS Modules), never redefine tokens or core components.
- The accent is **reversible to deep teal-green** via the `--accent*` tokens in one place — keep the semantic layer; don't hardcode colors in components.
- **Never use `scrollIntoView`** (breaks the embedded preview) — scroll via refs / `window.scrollTo` with offset.
</specifics>

<deferred>
## Deferred Ideas

- **Live end-to-end API integration smoke** (SPA against the running Dockerized backend) → HUMAN-UAT (Docker/daemon not local).
- **Frontend Docker image smoke** (`docker compose up` of the `frontend` service) → HUMAN-UAT.
- **Playwright E2E** (full browser flows) → optional follow-up; v1 covers logic + component tests via Vitest/RTL.
- **Dark mode** → later (tokens already semantic).
- **OpenAPI → TS client codegen** → optional later; hand-written zod DTOs are the v1 runtime contract.
- **MEMBER-02 "invite registered users"** invite/link-token UI → backend endpoint itself is backlogged (see STATE.md); no UI in this phase.
- Telegram bot / native mobile surfaces → future milestones.
</deferred>
