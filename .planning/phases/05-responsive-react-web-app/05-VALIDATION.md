---
phase: 5
slug: responsive-react-web-app
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-05-31
---

# Phase 5 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution. Derived from `05-RESEARCH.md` §Validation Architecture. Greenfield React frontend — Wave 0 establishes all test infrastructure. The backend money engine is already proven (Phase 1 100% + Hypothesis); the frontend's validation job is to prove it **displays** server truth correctly and **computes no money** client-side.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | Vitest 4.x + @testing-library/react 16 + jsdom + @testing-library/user-event 14 + jest-dom 6 + MSW 2.x |
| **Config file** | `frontend/vite.config.ts` (`test:` block) + `frontend/src/test/setup.ts` — none yet — **Wave 0 installs** (greenfield) |
| **Quick run command** | `cd frontend && npx vitest run <file> -t "<name>"` |
| **Full suite command** | `cd frontend && npm test -- --run` + `npx tsc -b --noEmit` (typecheck) + `npm run build` |
| **Estimated runtime** | ~15–40 seconds (unit + jsdom component, mocked API) |

---

## Sampling Rate

- **After every task commit:** quick run for the file(s) touched (`npx vitest run <file>`), plus `npx tsc --noEmit` if types changed.
- **After every plan wave:** full Vitest suite (`npm test -- --run`) + typecheck + `npm run build` (must succeed — runs locally on Node 22) + token parity (`npm run tokens && git diff --exit-code src/styles/tokens.css`).
- **Before `/gsd-verify-work`:** full suite green + build green + token parity. Live-API integration + Docker image smoke are **deferred HUMAN-UAT** (daemon/backend not local) — captured in `05-HUMAN-UAT.md` mirroring Phase 4.
- **Max feedback latency:** ~40 seconds.

---

## Per-Requirement Verification Map

> Task IDs assigned by the planner; this maps each phase requirement + core invariant to its observable behaviour and automated command (from RESEARCH §Validation Architecture). `❌ W0` = test file created in Wave 0.

| Requirement | Observable behaviour (proves the requirement) | Test Type | Automated Command | File |
|-------------|-----------------------------------------------|-----------|-------------------|------|
| **EXP-02** | All participants pre-selected (`chip.is-on`); toggling off → `included=false`, drops from ate/drank ("не участвует") + payer `<select>`, reassigns excluded payer; branch reveal (food→C/D, alcohol→E/F) + visible-step renumber | unit (reducer) + component | `npx vitest run src/features/add-expense/surveyReducer.test.ts` | ❌ W0 |
| **EXP-02** | Submit transforms reducer state → REAL composite body: `participations:[{person,ate,drank}]`, `alcohol:[{kind,unit_price,qty}]` (`by-volume→volume`), `payments:[{payer,amount}]`, `trip` in body, money as strings | unit (transform) | `npx vitest run src/features/add-expense/toPayload.test.ts` | ❌ W0 |
| **HIST-01** | History renders cursor feed grouped by `date` (client-side presentation grouping); soft-deleted (`status:"disabled"`) struck-through + Restore; `next` cursor drives infinite query; settlements merged into the chronological ledger client-side | component (RTL + MSW) | `npx vitest run src/features/history/History.test.tsx` | ❌ W0 |
| **HIST-02** | Expense detail renders the **server breakdown verbatim** (`per_individual` shares, `per_payer_charge`, `per_payer_balance`, food/alcohol components) **and the input rows** (who ate/drank/paid) from the additive detail endpoint; €0.00 comped = calm row; soft-deleted opens struck-through + Restore | component (RTL + MSW) | `npx vitest run src/features/expense-detail/ExpenseDetail.test.tsx` | ❌ W0 |
| **RPT-01** | By-category tab renders `by_category:[{category,name,total}]` rows; €0.00 category = calm `.zero` row; bar width is a presentation ratio (no owed-amount math) | component (RTL + MSW) | `npx vitest run src/features/reports/Reports.test.tsx -t "by category"` | ❌ W0 |
| **RPT-02** | By-person tab lists the payer nodes (`settled_by===null`) with "Оплатил" from `by_payer[].total` + "Чистый баланс" from `balances.per_payer[].balance`; non-payers fold under payer; settled = grey | component (RTL + MSW) | `npx vitest run src/features/reports/Reports.test.tsx -t "by person"` | ❌ W0 |
| **CORE — no client money math** | Guard test: money/display path performs no summation/derivation of server amounts — `Money` formats a single string; the tally is the only arithmetic; no `reduce`/`+` over `.amount`/`.total`/`.balance` in lib/screens | unit (static/assertion) | `npx vitest run src/lib/money.test.ts -t "no money math"` | ❌ W0 |
| **CORE — tally echo (only permitted arithmetic)** | `remaining = total − Σ payer amounts` on typed strings → `exact`(\|r\|<½ minor)/`under`(>0)/`over`(<0); excluded-payer cascade re-runs it | unit | `npx vitest run src/features/add-expense/tally.test.ts` | ❌ W0 |
| **CORE — zod DTO parsing** | Real-shaped fixtures parse via `api/dto.ts`; a legacy/`SplitResult`-shaped payload fails parse (don't trust the wire) | unit | `npx vitest run src/api/dto.test.ts` | ❌ W0 |
| **CORE — Money formatting + minor units** | `formatParts("142.50","EUR",2)` → `+€ / 142 / .50`; minor-units-0 variant has no fraction; never float | unit | `npx vitest run src/lib/money.test.ts` | ❌ W0 |
| **CORE — route guards** | `ProtectedRoute` redirects to `/login` when `GET /auth/user/` 401s; renders children on 200 | component | `npx vitest run src/app/ProtectedRoute.test.tsx` | ❌ W0 |
| **CORE — error mapping** | `toUiError`: 401→login, 403→no-access, 5xx/network→retry, 400+code→domain(survey-step map), 400 fields→fields, 409→conflict; login 400→invalid-credentials inline (NOT refresh) | unit | `npx vitest run src/lib/errors.test.ts` | ❌ W0 |
| **CORE — CSRF + 401-refresh interceptor** | request adds `X-CSRFToken` on unsafe methods; protected 401 → refresh-once → retry; refresh failure → `/login`; auth-endpoint 401/400 NOT refreshed | unit (MSW) | `npx vitest run src/api/client.test.ts` | ❌ W0 |
| **CORE — token pipeline parity (Success Criterion #4)** | `npm run tokens` regenerates `tokens.css`; generated `:root` contains every flat var design-system.css references (`--sp-4`,`--r-md`,`--e1`,`--fg-muted`,`--accent-ring`,`--surface-raised`,`--ease-spring`…) and is byte-stable | build assertion | `cd frontend && npm run tokens && git diff --exit-code src/styles/tokens.css` | ❌ W0 |

---

## Wave 0 Requirements

- [ ] `frontend/` scaffold (Vite react-ts) + the pinned install set (deps + devDeps incl. Vitest/RTL/jsdom/MSW/style-dictionary).
- [ ] `frontend/vite.config.ts` — plugin-react + dev proxy `/api → http://localhost:8000` + Vitest (`jsdom`, `globals`, `setupFiles`).
- [ ] `frontend/src/test/setup.ts` — jest-dom + MSW `server` lifecycle (`beforeAll/afterEach/afterAll`).
- [ ] `frontend/src/test/handlers.ts` + `frontend/src/test/fixtures/` — MSW handlers + verbatim Greek-trip data **reconciled to REAL DTO shapes** (Trip w/o minorUnits/members; balances `{per_payer,edges}`; flat history feed; `{expense,breakdown,balances}` detail; reports `{by_category,by_payer}`).
- [ ] `frontend/style-dictionary.config.mjs` + `frontend/tokens.build.json` (reconciled copy) + first committed `frontend/src/styles/tokens.css`.
- [ ] `frontend/src/api/dto.ts` — the zod DTOs (the parse-the-wire gate) before any screen consumes data.
- [ ] The test files in the map above (reducer/tally/dto/money/errors are pure → ideal RED-first per Nyquist).

*No existing frontend test infrastructure — this is greenfield; Wave 0 establishes all of it.*

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| SPA ↔ live API end-to-end (login → create trip → add expense → balances → history → reports → settle) | EXP-02/HIST-01/HIST-02/RPT-01/RPT-02 | Needs the Dockerized Django+Postgres backend running; daemon/Postgres not local | Bring up `docker compose up`, run the flow in a browser at the Vite dev/prod URL; verify amounts match server, mobile@390 + desktop@1280 layouts |
| Frontend Docker image smoke (`frontend` service builds + serves) | (delivery) | Docker daemon not running locally | `docker compose build frontend && docker compose up` → SPA reachable, `/api` proxied |
| Visual fidelity vs mockups (Airbnb direction, "not AI-generated") | (design) | Subjective visual audit | Compare rendered screens to `design/*.html` at 360/390/430 + 1024/1280/1440/1920; gsd-ui-review covers this |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags (always `vitest run`, never `vitest` watch)
- [ ] Feedback latency < 40s
- [ ] `nyquist_compliant: true` set in frontmatter (planner/executor flips after Wave 0)

**Approval:** pending
