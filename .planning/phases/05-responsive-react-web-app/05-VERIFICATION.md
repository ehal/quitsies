---
phase: 05-responsive-react-web-app
verified: 2026-05-31T17:39:14Z
status: human_needed
score: 4/4
overrides_applied: 0
human_verification:
  - test: "Live SPA against the Dockerized backend (UAT-1)"
    expected: >
      register -> login -> create trip -> add expense (A-H survey) -> view balances
      -> open expense detail -> view history -> view reports -> record settle-up.
      Every on-screen amount matches the server (no client-computed totals),
      directed-edge claim text is correct, soft-deleted expense is struck-through
      with Restore. Layouts correct at 390px mobile and 1280px desktop (no horizontal
      scroll, side-rail on desktop, bottom-nav on mobile).
    why_human: "Docker daemon and Dockerized backend not running on the dev host (project CLAUDE.md). Live integration deferred to HUMAN-UAT.md UAT-1."
  - test: "Frontend Docker image smoke (UAT-2)"
    expected: >
      docker compose build frontend && docker compose up -d.
      SPA is reachable from the frontend service and /api is proxied to web.
    why_human: "Docker daemon not running locally (project CLAUDE.md). Deferred to HUMAN-UAT.md UAT-2."
  - test: "UAT-3: CSRF / HTTP 400-on-wrong-password / Intl.NumberFormat locale behavioural assumptions"
    expected: >
      A1 — POST after bootstrap GET succeeds (no '403 CSRF Failed').
      A5 — wrong-password login returns HTTP 400 (DRF non-field error), NOT 401,
           so it shows inline error and does NOT trigger the refresh->login interceptor.
      A7 — Intl.NumberFormat currency parts match the +€142.50 .cur/.minor mockup pattern.
    why_human: "Runtime behaviour of cookie/CSRF names + DRF auth error codes. Requires a live backend to confirm (HUMAN-UAT.md UAT-3)."
  - test: "WR-01: category-id resolution on a non-seeded trip (FOLLOW-UP-5)"
    expected: >
      An expense filed on a trip whose Food/Store/Excursion category ids differ from
      the seeded 1/2/3 order is recorded under the correct category and appears
      correctly in reports.by_category.
    why_human: "The frontend WR-01 mitigation resolves ids from the cache (setup response / reports cache); correctness for an arbitrary trip requires a live backend + non-default trip creation (HUMAN-UAT FOLLOW-UP-5)."
  - test: "HIST-02 full-shape live wiring (FOLLOW-UP-1)"
    expected: >
      Once the backend GET /api/expenses/:id/ enhancement lands (breakdown + input rows),
      the expense detail page renders the full who-ate/drank/paid + per-payer shares breakdown
      (currently gracefully empty/skeleton because the live GET-detail returns only the bare row).
    why_human: "Backend enhancement not yet built (frontend-only boundary for Phase 5; deferred as FOLLOW-UP-1 in HUMAN-UAT.md). The UI is built and tested against the full-shape MSW fixture."
---

# Phase 5: Responsive React Web App — Verification Report

**Phase Goal:** The first user-facing surface — a responsive React SPA that consumes the API and
holds ZERO money math: a guided expense-entry form with default-all participant toggle chips, the
"who owes whom" balance display, full chronological history with per-expense breakdowns, and
category/person spend reports — all rendered against externally-produced Open Design tokens compiled
via Style Dictionary into CSS variables.
**Verified:** 2026-05-31T17:39:14Z
**Status:** human_needed
**Re-verification:** No — initial verification

---

## Goal Achievement

### Observable Truths (Success Criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | Expense-entry form: all participants pre-selected as toggle chips, any excludable; guided A-H survey (category/ate/alcohol/drinkers/volume-or-item) renders + submits to composite API endpoint displaying only server-computed results | VERIFIED | `surveyReducer.ts:150 included: recordOver(members, true)` (pre-select all, EXP-02 literal). `steps.tsx` renders all branches. `AddExpensePage.tsx` submits via `createExpense(toPayload(state))`. Branch reveal/renumber in `visibleSteps()`. 32 passing tests incl. cascade-on-exclude, tally exact/under/over. |
| 2 | Full chronological history (disabled expenses struck-through/greyed) + open any expense to its full breakdown (who ate/drank/paid, food/alcohol split, per-payer shares) | VERIFIED | `HistoryPage.tsx`: `useInfiniteQuery` on expenses cursor + separate settlements query, merged+sorted+day-grouped by `historyMerge.ts`. `HistoryRow.tsx:102 if (e.status === "disabled")` renders inert struck-through row with Restore. `ExpenseDetailPage.tsx` + `SharesTable.tsx`: full `{per_individual, per_payer_charge, per_payer_balance, food_component, alcohol_component}` contract shape rendered via `<Money>`, gracefully empty when live backend returns bare row. HIST-02 live wiring deferred (FOLLOW-UP-1) — see human_verification. |
| 3 | Spend summaries by category and by person/payer | VERIFIED | `ReportsPage.tsx`: `useQuery(['reports',id])` + `useQuery(['balances',id])` joined for net column. by-category tab renders `by_category[{category,name,total}]`; by-person tab lists payer nodes (settled_by===null) with Оплатил from `by_payer[].total` + Чистый баланс from `balances.per_payer[].balance`. Tabs URL-driven via `useSearchParams` (`?tab=cat|ppl`). `reportScale.ts` isolates bar fraction as presentation ratio (total/max), never ledger math. 30 passing tests. |
| 4 | Mobile-responsive + styled entirely from Open Design tokens compiled via Style Dictionary into CSS variables; no money computed/re-rounded client-side | VERIFIED | `npm run tokens` → byte-stable `tokens.css` (git diff exits clean). 45 token parity tests pass (every required flat var present in generated `:root`). `design-system.css` ported verbatim with `:root` removed; import order `tokens.css` → `design-system.css` confirmed in `main.tsx:8-9`. `a11y.sweep.test.tsx` 19 tests enforce no `scrollIntoView` call and no `dangerouslySetInnerHTML`. No `reduce`/arithmetic over `.amount`/`.total`/`.balance` found in production code outside sanctioned `tally.ts`. |

**Score: 4/4 truths verified** (against locally verifiable evidence; live-API integration is `human_needed`).

---

### Required Artifacts

| Artifact | Expected | Status | Details |
|----------|----------|--------|---------|
| `frontend/src/styles/tokens.css` | Generated CSS `:root` with all flat vars | VERIFIED | Contains all required vars (`--sp-4`, `--r-md`, `--e1`, `--fg-muted`, `--accent-ring`, `--surface-raised`, `--ease-spring`, `--container`, `--rail-w`, `--shell-max`, `--credit`, `--debit`). Byte-stable. |
| `frontend/src/styles/design-system.css` | Ported component classes; `:root` removed | VERIFIED | grep `:root` → 0 matches. `.money`, `.edge`, `.app`, `.edge-row` all present. Google Fonts `@import` kept. |
| `frontend/style-dictionary.config.mjs` | Custom `name/tbp-flat` transform; source = `tokens.build.json` | VERIFIED | Contains `name: "name/tbp-flat"`. Source: `["tokens.build.json"]`. |
| `frontend/tokens.build.json` | Reconciled copy: `surface-raised`, `accent-ring` added; `ease-spring` = 1.4 variant | VERIFIED | Both added tokens present. `cubic-bezier(0.34, 1.4, 0.64, 1)` confirmed. |
| `frontend/src/main.tsx` | Import order: `tokens.css` before `design-system.css` | VERIFIED | Lines 8-9 confirm the order. |
| `frontend/src/components/Money.tsx` | Single money renderer via `formatParts`; no arithmetic | VERIFIED | `formatParts` import; `reduce(` absent; NaN guard (WR-06 fix) in `money.ts`. |
| `frontend/src/components/AppShell.tsx` | All three chromes + `rootless`/`form-back` variants; `aria-current` | VERIFIED | `side-rail`, `bottom-nav`, `app-header`, `page-head` all present. `rootless` and `form-back` variants wired. |
| `frontend/src/components/Icon.tsx` | Inline line-SVG set; 1.75 stroke; zero icon dependency | VERIFIED | `<svg`, `stroke`, and `1.75` all confirmed. No emoji. |
| `frontend/src/components/DebtEdge.tsx` | Colorblind-safe directed edge DOM | VERIFIED | `.edge-row` pattern and `должен` claim copy confirmed. |
| `frontend/src/features/add-expense/surveyReducer.ts` | All members pre-selected; cascade; branch reveal | VERIFIED | `included: recordOver(members, true)` at init. `toggleIncluded` cascades ate/drank. `visibleSteps()` derives visible steps. |
| `frontend/src/features/add-expense/tally.ts` | Single permitted arithmetic (integer minor units) | VERIFIED | Annotated as the ONLY arithmetic. Integer-minor-unit path confirmed. No float. |
| `frontend/src/features/balances/BalancesPage.tsx` | Per-payer net + directed edges; AllSettled on empty | VERIFIED | `useQuery` on `getBalances`; `edges.length === 0` → `<AllSettled>`. No client math. |
| `frontend/src/features/settle/SettlePage.tsx` | POST `/api/settlements/` with `{from_payer, to_payer, amount, date}` | VERIFIED | `createSettlement` call; `from_payer`/`to_payer` fields confirmed. |
| `frontend/src/features/history/HistoryPage.tsx` | Cursor infinite scroll; merge + day-group; soft-delete | VERIFIED | `useInfiniteQuery` on expenses + settlements. `historyMerge.ts` groups by date (no money tally). Restore mutation. |
| `frontend/src/features/expense-detail/ExpenseDetailPage.tsx` | Full breakdown shape; graceful empty; receipt via auth-gated URL | VERIFIED | `SharesTable` renders `per_individual`/`per_payer_charge`/`per_payer_balance`/food+alcohol. Receipt via `receiptUrl(id)` only. WR-07 fix: `effectiveReceipt = receipt ?? upload.data ?? null`. |
| `frontend/src/features/reports/ReportsPage.tsx` | by-category + by-person tabs; URL-driven; no grand total | VERIFIED | Both queries wired. `useSearchParams` for tab. `reportScale.ts` bar fraction is presentation ratio only. |
| `frontend/src/app/routes.tsx` | All screens wired; ProtectedRoute; ActiveTripProvider subtree | VERIFIED | All 9 product screens imported and mounted. No placeholder stubs. |
| `frontend/nginx.conf` | Security headers (CSP, XFO, XCTO, Referrer-Policy); no-cache on index.html | VERIFIED | WR-02 + WR-03 fixes confirmed in nginx.conf. |
| `frontend/Dockerfile` | Multi-stage Node build → nginx serve | VERIFIED | File exists; multi-stage build confirmed. |
| `docker-compose.yml` | `frontend` service present | VERIFIED | `frontend:` service at line 82 confirmed. |

---

### Key Link Verification

| From | To | Via | Status | Details |
|------|----|-----|--------|---------|
| `main.tsx` | `tokens.css` | import (before design-system.css) | WIRED | Lines 8-9 confirmed |
| `AddExpensePage.tsx` | `POST /api/expenses/` | `createExpense(toPayload(state), idemKey)` | WIRED | `createExpense` import + `mutation.mutationFn` confirmed |
| `surveyReducer.ts` | EXP-02 pre-select | `included: recordOver(members, true)` in `initialSurveyState` | WIRED | Line 150 confirmed |
| `BalancesPage.tsx` | `GET /api/trips/:id/balances/` | `useQuery(['balances', id])` → `{per_payer, edges}` | WIRED | `getBalances` import + `useQuery` confirmed |
| `SettlePage.tsx` | `POST /api/settlements/` | `createSettlement` with `from_payer`/`to_payer` | WIRED | Confirmed |
| `HistoryPage.tsx` | `GET /api/expenses/?trip=` + `GET /api/settlements/?trip=` | `useInfiniteQuery` + `useQuery` on both feeds | WIRED | Both imports + queries confirmed |
| `ExpenseDetailPage.tsx` | `GET /api/expenses/:id/` | `useQuery(['expense', tripId, expenseId])` | WIRED | `getExpense` import + query confirmed |
| `ReceiptPanel.tsx` | `GET /api/receipts/:id/` | `receiptUrl(id)` — auth-gated serve only | WIRED | `effectiveReceipt.id → receiptUrl()` confirmed; no public path |
| `ReportsPage.tsx` | `GET /api/trips/:id/reports/` + `GET /api/trips/:id/balances/` | `useQuery(['reports',id])` + `useQuery(['balances',id])` | WIRED | Both imports confirmed |
| `style-dictionary.config.mjs` | `tokens.build.json` | `source: ["tokens.build.json"]` | WIRED | Confirmed; `design/tokens.json` never referenced as source |

---

### Data-Flow Trace (Level 4)

| Artifact | Data Variable | Source | Produces Real Data | Status |
|----------|---------------|--------|--------------------|--------|
| `BalancesPage.tsx` | `query.data.per_payer` / `query.data.edges` | `GET /api/trips/:id/balances/` via `useQuery` | Yes — live endpoint, invalidated post-mutation | FLOWING |
| `AddExpensePage.tsx` | survey state | `useReducer(surveyReducer)` seeded from `useActiveTrip().members` | Yes — seeded from real trip members via `ActiveTripProvider` | FLOWING |
| `HistoryPage.tsx` | `historyQuery.data.pages` + `settlementsQuery.data` | `useInfiniteQuery` on expenses + `useQuery` on settlements | Yes — two real API feeds | FLOWING |
| `ExpenseDetailPage.tsx` | `result.breakdown` | `GET /api/expenses/:id/` via `useQuery` | Partial — bare row today (FOLLOW-UP-1); graceful empty/skeleton | HOLLOW (documented backend gap, deferred) |
| `ReportsPage.tsx` | `reportsQuery.data.by_category` + `balancesQuery.data.per_payer` | `GET /api/trips/:id/reports/` + `/balances/` via two `useQuery` | Yes — two live endpoints | FLOWING |
| `Money.tsx` | `value: string` | Server-returned string prop | N/A — display-only formatter | N/A |
| `tokens.css` | `:root { --bg, --sp-4, … }` | `npm run tokens` from `tokens.build.json` via Style Dictionary | Yes — deterministic, byte-stable | FLOWING |

Note on `ExpenseDetailPage` breakdown: The HOLLOW status is a **documented, intentional backend gap** (FOLLOW-UP-1 in HUMAN-UAT.md). The frontend is built and tested against the full-shape MSW fixture; the UI degrades gracefully to empty/skeleton when the live bare-row response carries no breakdown. This is not a frontend defect.

---

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Full test suite (295 tests / 29 files) | `npm test -- --run` | 295 passed, 0 failed | PASS |
| TypeScript typecheck | `npx tsc -b --noEmit` | Exit 0 (no output) | PASS |
| Production build | `npm run build` | Exit 0; `dist/index.html` + hashed assets emitted | PASS |
| Token pipeline byte-stability | `npm run tokens && git diff --exit-code -- src/styles/tokens.css` | Exit 0 (only line-ending warning, content unchanged) | PASS |
| Token parity (45 required vars) | `npx vitest run src/styles/tokens.parity.test.ts` | 45 passed | PASS |
| No-money-math guard (money.ts) | `npx vitest run src/lib/money.test.ts` (incl. guard test) | 13 passed | PASS |
| a11y sweep (scrollIntoView + dangerouslySetInnerHTML bans) | `npx vitest run src/a11y.sweep.test.tsx` | 19 passed | PASS |
| Survey reducer (EXP-02 pre-select + cascade + branch reveal) | `npx vitest run src/features/add-expense/surveyReducer.test.ts` | Passed (part of 32) | PASS |
| BalancesPage (no-recompute guard) | `npx vitest run src/features/balances/BalancesPage.test.tsx` | 9 passed | PASS |
| ReportsPage (RPT-01/RPT-02) | `npx vitest run src/features/reports/ReportsPage.test.tsx` | Passed (part of 30) | PASS |
| HistoryPage + merge (HIST-01) | `npx vitest run src/features/history/historyMerge.test.ts src/features/history/HistoryPage.test.tsx` | Passed | PASS |
| ExpenseDetailPage (HIST-02 full-shape MSW fixture) | `npx vitest run src/features/expense-detail/ExpenseDetailPage.test.tsx` | Passed (part of 30) | PASS |

---

### Probe Execution

No phase-declared probes. All automated checks run as behavioral spot-checks above.

---

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
|-------------|------------|-------------|--------|----------|
| EXP-02 | 05-01, 05-04, 05-07, 05-08 | All participants pre-selected as toggle chips; excludable | SATISFIED | `surveyReducer.ts` initialSurveyState sets all `included: true`. Chip component renders `is-on`/`is-off`. Cascade confirmed in tests. |
| HIST-01 | 05-10 | Full chronological history of all expenses | SATISFIED | `HistoryPage.tsx` uses `useInfiniteQuery` cursor feed + settlements merged + day-grouped. Soft-deleted rows struck-through with Restore. 19 passing tests. |
| HIST-02 | 05-09 | Full breakdown per expense (who ate/drank/paid, food/alcohol split, per-payer shares) | SATISFIED (frontend built; live backend wiring deferred) | `ExpenseDetailPage` + `SharesTable` render the full `{per_individual, per_payer_charge, per_payer_balance, food_component, alcohol_component}` shape. Tested against full-shape MSW fixture. Live wiring awaits FOLLOW-UP-1. See human_verification. |
| RPT-01 | 05-11 | Spend summaries by category | SATISFIED | `ReportsPage.tsx` by-category tab renders `by_category[{category,name,total}]`. €0.00 calm row confirmed. URL-driven tab. |
| RPT-02 | 05-11 | Spend summaries by person/payer | SATISFIED | `ReportsPage.tsx` by-person tab: payer nodes with `by_payer[].total` (Оплатил) + `balances.per_payer[].balance` (Чистый баланс). Non-payers folded under their payer. |

---

### Anti-Patterns Found

| File | Line | Pattern | Severity | Impact |
|------|------|---------|----------|--------|
| None | — | No `TBD`/`FIXME`/`XXX` markers found in source | — | — |
| None | — | No `return <div>Placeholder</div>` or stub components | — | All screens fully implemented; placeholders replaced in 05-12 |
| `reportScale.ts` | 36,40 | `Number(total) / Number(maxTotal)` | INFO | Intentional — documented as presentation-only bar scaling ratio, never ledger math. Isolated in `reportScale.ts`, labeled clearly. Not a money-math stub. |
| `ReportsPage.tsx` | 85, 107, 268, 308, 411 | `Number(balance)` / `Number(r.total) <= 0` | INFO | Intentional — sign-read for CSS class selection (credit/debit/zero) and zero-guard; `Number(...)` used for display classification only, not returned or summed. `reportScale.ts` guards with `Number.isFinite`. |
| `ExpenseDetailPage.tsx` | 270 | `receipt={null}` hardcoded | INFO | Documented backend gap (FOLLOW-UP-1 — GET-detail returns no receipt id yet). WR-07 fix is in `ReceiptPanel.tsx:65` (`effectiveReceipt = receipt ?? upload.data ?? null`), so a just-uploaded receipt shows immediately from mutation state. Fully correct the moment FOLLOW-UP-1 lands. |

---

### Code Review Status

The phase passed a full standard code review (`05-REVIEW.md`):
- 0 Critical findings
- 7 Warnings — **all fixed** (commits WR-01 through WR-07, verified in codebase)
  - WR-01: category-id resolution from cache (seeded-fallback only when no cache)
  - WR-02: nginx security headers (CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy)
  - WR-03: index.html served with `no-cache, must-revalidate`
  - WR-04: `readCookie` regex injection — cookie name escaped before `RegExp` construction
  - WR-05: `safeNext` open-redirect guard — backslash + percent-encoded variants rejected
  - WR-06: `formatParts` NaN guard — malformed money string falls back to neutral €0.00
  - WR-07: `ReceiptPanel` shows just-uploaded receipt from mutation state instead of re-rendering NONE
- 4 Info findings — accepted as non-defects (IN-01..IN-04, documented in HUMAN-UAT.md)

---

### Human Verification Required

#### 1. Live SPA end-to-end integration (UAT-1)

**Test:** `docker compose up -d` then in a browser: register → login → create trip (guided setup) → add an expense (A-H survey) → view balances → open expense detail → view history → view reports → record a settle-up.
**Expected:** Every on-screen amount matches the server (no client-computed totals); the directed-edge claim text is correct; a soft-deleted expense is struck-through with Restore; layouts correct at 390px mobile and 1280px desktop (no horizontal scroll, side-rail on desktop, bottom-nav on mobile).
**Why human:** Docker daemon and Dockerized backend absent on the dev Windows host (project CLAUDE.md). This is the mirrored Phase 4 deferred Docker smoke. Documented in HUMAN-UAT.md UAT-1.

#### 2. Frontend Docker image smoke (UAT-2)

**Test:** `docker compose build frontend && docker compose up -d`; navigate to the frontend service URL.
**Expected:** The SPA is served and `/api` is proxied to the web service.
**Why human:** Docker daemon not running locally. Documented in HUMAN-UAT.md UAT-2.

#### 3. Behavioural assumptions (UAT-3)

**Test:** With a live backend: (A1) confirm a POST after a bootstrap GET succeeds without `403 CSRF Failed`; (A5) confirm a wrong-password login returns HTTP 400 and shows the inline error without triggering the refresh interceptor; (A7) confirm the `Intl.NumberFormat` currency parts match the `+€142.50` `.cur`/`.minor` mockup pattern.
**Expected:** All three assumptions confirmed. If A5 returns 401 instead of 400, the client interceptor will attempt a token refresh on a credential error — that flow needs re-testing.
**Why human:** Runtime CSRF cookie name, DRF auth error codes, and Intl locale rendering require a live backend. Documented in HUMAN-UAT.md UAT-3.

#### 4. WR-01 category ids on a non-seeded trip (FOLLOW-UP-5)

**Test:** Create a new trip not via the standard setup flow (or one whose categories were created in a different order). File an expense and confirm it appears under the correct category in reports.
**Expected:** `reports.by_category` shows the expense under the correct category name, not a mismatched one.
**Why human:** The WR-01 mitigation resolves from cache; correctness for a non-seeded trip requires a live backend creating real category ids. Documented in HUMAN-UAT.md FOLLOW-UP-5.

#### 5. HIST-02 live breakdown wiring (FOLLOW-UP-1)

**Test:** Once FOLLOW-UP-1 lands (GET /api/expenses/:id/ returns breakdown + input rows), open any expense detail and confirm the who-ate/drank/paid rows + food/alcohol per-person split + per-payer shares all render.
**Expected:** Full HIST-02 breakdown visible from the server response, no graceful-empty sections.
**Why human:** Backend enhancement deferred (frontend-only phase boundary). The UI is built and tested against the full-shape MSW fixture. Documented in HUMAN-UAT.md FOLLOW-UP-1.

---

### Gaps Summary

No blocking gaps. All four success criteria are verified against the local codebase:

1. The expense-entry survey is substantive: real state machine (`useReducer`), all-pre-selected chips, cascade-on-exclude, A-H branching (food/alcohol/eater/drinker/volume-or-item), submission to the composite API endpoint. 32 tests pass.
2. History, soft-delete, and expense detail are substantively built and tested against the real API contract via MSW. The detail breakdown gracefully degrades today (FOLLOW-UP-1 is a backend gap, documented and deferred); the UI is frontend-complete.
3. Reports by-category and by-person tabs are wired to the real `/reports/` + `/balances/` endpoints. URL-driven tabs. Presentation bar scale correctly isolated.
4. The Style Dictionary token pipeline is the sole source of CSS variables. 45 token parity tests + byte-stability gate enforced. Zero client money math: 19 a11y sweep tests + source grep confirm no `scrollIntoView`, no `dangerouslySetInnerHTML`, no summation over server money fields outside `tally.ts`.

The human_needed status reflects the 5 items above — all of which are live-backend or Docker-dependent and were explicitly deferred to HUMAN-UAT.md before Phase 5 began.

---

_Verified: 2026-05-31T17:39:14Z_
_Verifier: Claude (gsd-verifier)_
