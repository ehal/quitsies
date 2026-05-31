---
phase: 05-responsive-react-web-app
plan: 08
subsystem: ui
tags: [react, react-hook-form, zod, react-query, useReducer, vitest, msw, idempotency, expenses]

# Dependency graph
requires:
  - phase: 05-05
    provides: useActiveTrip() (tripId/persons/currency/minorUnits/payerNodes), the trip-context layout route, AppShell variant="form-back"
  - phase: 05-04
    provides: primitive components (Avatar/Button/Field/Input/Segmented/Banner) + AppShell chrome
  - phase: 05-03
    provides: api/expenses.ts createExpense + ExpenseWriteBody, queryKeys factory, MSW handlers + Greek-trip fixtures
  - phase: 05-02
    provides: lib/errors.ts (toUiError, domainCodeToStep), lib/idempotency.ts (newIdempotencyKey), lib/money.ts (formatParts), zod DTOs
provides:
  - "surveyReducer: the A→H useReducer state machine (branch reveal, visibleSteps/stepNumber renumber, cascade-on-exclude, reseed-on-roster-load)"
  - "tally.computeTally: the ONLY client arithmetic — integer-minor-unit remaining = total − Σ typed payer amounts, classified exact/under/over"
  - "toPayload: survey state → the REAL composite ExpenseWriteBody (participations merge ate+drank, by-volume→volume, payments, trip in body, money strings, branch-gated food/alcohol)"
  - "AddExpensePage: the hero guided-survey screen — single POST /api/expenses/ with a stable per-attempt Idempotency-Key, domain-400→step routing (ambiguous-multi-payer → step G, never auto-decompose)"
  - "steps.tsx: StepCard/CategoryGrid/PersonSwitchList/AlcoholLineList/TrustAnchor/PayerRowList/LiveTally presentational components"
affects: [05-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Branching survey as useReducer (not a wizard): all visible steps render at once; visibleSteps/stepNumber DERIVE the renumber (food+alcohol=7, food-only=5, store/exc=3 — payer step never hardcoded)"
    - "Cascade-on-exclude: toggling a participant off drops them from ate/drank + the payer-select options + reassigns a now-excluded payer row (the EXP-02 per-individual exclusion)"
    - "The tally echo is the ONLY client money arithmetic — integer minor units (string→cents, no float drift); everything else (split/breakdown/balances) is server-returned and only displayed"
    - "toPayload is the single highest-divergence transform: design survey shape → real ExpenseWriteSerializer body (merged participations, kind volume/item, payments, trip in body, strings)"
    - "Stable per-submit-attempt Idempotency-Key held in a ref (minted once on submit, reused on retry, reset after success — Pitfall 3); a domain 400 routes focus to its survey step via domainCodeToStep"
    - "Reseed-on-load: the lazy useReducer initializer runs with the empty roster (persons resolve after mount), so a guarded effect re-seeds the draft when the real roster first arrives (mirrors SettlePage's seed-once)"
    - "Conditionally render hidden branch steps (not a hidden attribute) so renumbering stays pure AND the hidden branch is truly absent from the DOM/a11y tree"

key-files:
  created:
    - frontend/src/features/add-expense/surveyReducer.ts
    - frontend/src/features/add-expense/surveyReducer.test.ts
    - frontend/src/features/add-expense/tally.ts
    - frontend/src/features/add-expense/tally.test.ts
    - frontend/src/features/add-expense/toPayload.ts
    - frontend/src/features/add-expense/toPayload.test.ts
    - frontend/src/features/add-expense/steps.tsx
    - frontend/src/features/add-expense/AddExpensePage.tsx
    - frontend/src/features/add-expense/AddExpensePage.test.tsx
    - frontend/src/features/add-expense/AddExpensePage.module.css
    - frontend/src/features/add-expense/addExpenseSchema.ts
  modified: []

key-decisions:
  - "Two category ids per state: `category` (slug, drives branch reveal) ⟂ `categoryId` (the real server id, goes in the payload). The CategoryGrid sets both."
  - "toPayload branch-gates the food/alcohol dimensions: a store/excursion expense submits ate:false for everyone + empty alcohol; drank/lines only when food + the alcohol gate is on (mirrors visibleSteps — never submit a dimension the user wasn't asked about)."
  - "tally parses decimal strings to integer minor units via string math (split on the dot, scale the int part) — no Number() on the whole decimal — so 0.1+0.2 against 0.30 is exact (the classic float bug is impossible)."
  - "Hidden branch steps are conditionally RENDERED (not a hidden attribute) so the renumber stays pure (stepNumber is DOM-independent) and the absent branch is genuinely gone from the DOM."
  - "A stable per-attempt Idempotency-Key lives in a ref (minted on first submit, reused on retry, reset after success) — never minted in render (Pitfall 3)."
  - "The slug→real-category-id map is the v1 backend-guaranteed order (food=1/store=2/excursion=3); when the categories API is wired per-trip this moves to context (documented stub)."

patterns-established:
  - "Branching-survey reducer with pure visibleSteps/stepNumber selectors for derived renumbering"
  - "Integer-minor-unit tally as the single sanctioned client money echo (no float)"
  - "Survey-state → real-composite-body transform (toPayload) as the divergence seam"
  - "Domain-400 → survey-step error routing with window.scrollTo (never the element focus-scroll API)"

requirements-completed: ["EXP-02"]

# Metrics
duration: 16min
completed: 2026-05-31
---

# Phase 5 Plan 8: Guided A→H Expense-Entry Survey (HERO, EXP-02) Summary

**The hardest screen: a branching `useReducer` A→H survey (all participants pre-selected with per-individual exclusion cascade, derived step-renumbering), an integer-minor-unit tally echo (the only client arithmetic), and a submit→real-composite-body transform that POSTs once to `/api/expenses/` with a stable Idempotency-Key and routes a domain 400 back to its survey step — ambiguous-multi-payer to step G, never auto-decomposed.**

## Performance

- **Duration:** 16 min
- **Started:** 2026-05-31T15:42:00Z
- **Completed:** 2026-05-31T15:58:03Z
- **Tasks:** 2 (TDD: pure logic RED-first, then the screen)
- **Files modified:** 11 (all created, all under `frontend/src/features/add-expense/`)

## Accomplishments

- **`surveyReducer.ts` (the A→H state machine):** INITIAL pre-selects ALL participants (`included` all-true — the literal EXP-02 behavior), `ate` defaults true for the included set, `alcohol=false`, one alcohol-line scaffold, one payer at "0.00". `visibleSteps`/`stepNumber` DERIVE the renumber (food+alcohol=7, food-only=5, store/excursion=3 — the payer step is never hardcoded). `toggleIncluded` CASCADES: drops the member from ate/drank ("не участвует"), removes them from the payer-select options, and reassigns a now-excluded payer row to the first still-included member. Switching off food forces `alcohol=false`. A `reseed` action re-seeds the draft when the persons roster first loads.
- **`tally.ts` (the ONLY client arithmetic):** `computeTally` parses each typed string to INTEGER minor units (string math — no `Number()` on the whole decimal) and classifies `exact`/`under`/`over` — proven not to drift on `0.1+0.2` vs `0.30` or `0.01×100` vs `1.00`. Data-driven minor units (a 0-minor currency parses whole units).
- **`toPayload.ts` (the highest-divergence transform):** survey state → the REAL `ExpenseWriteBody` — merges ate+drank into one `participations` row per included member (an included-but-neither member is still a `{ate:false,drank:false}` row), maps `by-volume`→`volume`/`by-item`→`item`, builds `payments` from `payers[].memberId`, puts `trip` in the body, keeps all money/qty as strings, and branch-gates the food/alcohol dimensions (a store run submits `alcohol:[]` + all-false ate/drank). No receipt key.
- **`steps.tsx` + `AddExpensePage.tsx` (the hero screen):** `AppShell variant="form-back"`; the page owns `useReducer(surveyReducer)` + an RHF/zod form for the static A-fields (€0.00 comped is valid). A STABLE per-attempt Idempotency-Key in a ref. Single submit: re-check the tally → on a non-exact sum reveal the payer field-error and `window.scrollTo` step G (never the element focus-scroll API), preserve input, submit nothing → on exact POST `createExpense(toPayload(state), idemKey)`, then on success invalidate `['balances'|'history'|'reports'|'trip']`, toast «Расход добавлен», navigate. A domain 400 routes via `domainCodeToStep` (`AMBIGUOUS_MULTI_PAYER_NETTING` → step G, recoverable, NEVER auto-decompose); 409 → conflict banner; 5xx/network → retry banner (input preserved, key reused).
- **Tests (RED-first for the pure units):** 33 pure cases (reducer branch/renumber/cascade, tally exact/under/over + no-drift, toPayload exact real body) + 6 screen cases (chips pre-on + cascade, store hides C–F + renumber, happy submit sends the real body + Idempotency-Key header + toast + invalidation + navigation, PAYMENTS_SUM_MISMATCH reveals the payer step, AMBIGUOUS_MULTI_PAYER_NETTING returns to G without fabricating payment rows).

## Task Commits

Each task was committed atomically:

1. **Task 1: surveyReducer + tally + toPayload (pure A→H logic, RED-first)** - `c160f26` (feat)
2. **Task 2: AddExpensePage hero survey + step components + screen test** - `2c3fe61` (feat) — also added the `reseed` action to `surveyReducer.ts` (the page needs it; see Deviations)

**Plan metadata:** _(this commit)_ (docs: complete plan)

## Files Created/Modified

- `frontend/src/features/add-expense/surveyReducer.ts` - the A→H useReducer state machine + `visibleSteps`/`stepNumber`/`includedMembers` selectors + `reseed`.
- `frontend/src/features/add-expense/surveyReducer.test.ts` - RED-first: INITIAL pre-selection, branch reveal/renumber, alcohol gate, cascade-on-exclude, repeaters.
- `frontend/src/features/add-expense/tally.ts` - `computeTally` + `toMinorUnits` (integer-minor-unit echo; the only client arithmetic).
- `frontend/src/features/add-expense/tally.test.ts` - RED-first: exact/under/over + integer-no-float-drift cases.
- `frontend/src/features/add-expense/toPayload.ts` - survey state → real `ExpenseWriteBody` (merged participations, kind volume/item, payments, trip in body, strings, branch-gated).
- `frontend/src/features/add-expense/toPayload.test.ts` - RED-first: the exact real body shape incl. an included-but-neither row + string money + no receipt/design keys.
- `frontend/src/features/add-expense/steps.tsx` - StepCard, CategoryGrid, PersonSwitchList, AlcoholLineList/AlcoholLine, TrustAnchor, PayerRowList/PayerRow, LiveTally.
- `frontend/src/features/add-expense/AddExpensePage.tsx` - the hero survey screen (form-back shell, reducer + RHF, stable Idempotency-Key, submit + error→step routing).
- `frontend/src/features/add-expense/AddExpensePage.test.tsx` - RTL+MSW screen test (5 contracts).
- `frontend/src/features/add-expense/AddExpensePage.module.css` - screen-local layout (`:global()` per convention; the `.step`/`.cat-grid`/`.person-row`/`.sw`/`.liq-line`/`.stepper`/`.anchor`/`.payer-row`/`.tally`/`.submit-bar`/`.ae-layout` vocabulary the design-system.css doesn't carry).
- `frontend/src/features/add-expense/addExpenseSchema.ts` - RHF/zod for the static A-step fields (total ≥0 numeric, comped 0 valid; date required).

## Decisions Made

- **Two category ids per state** — `category` (slug) drives the branch reveal/renumber; `categoryId` (real server id) goes in the payload. The CategoryGrid sets both via `onCategory`.
- **toPayload branch-gates food/alcohol** — a store/excursion expense submits `ate:false` for everyone + `alcohol:[]`; drank/lines only when food + the gate is on. We never submit a dimension the user wasn't asked about (mirrors `visibleSteps`).
- **Integer-minor-unit tally via string math** — parse on the dot, scale the integer part; no `Number()` on the whole decimal, so the float trap is impossible. This is the only sanctioned money summation (the `no money math` guard scans `lib/money.ts`; the acceptance gate allows the echo only in `tally.ts`).
- **Conditionally render hidden branch steps** (not a `hidden` attribute) — keeps the renumber pure (`stepNumber` is DOM-independent) AND makes the hidden branch genuinely absent from the DOM/a11y tree (so a `queryByText` correctly finds it gone).
- **Stable Idempotency-Key in a ref** — minted once on first submit, reused on retry, reset after success; never minted in render (Pitfall 3).
- **v1 slug→category-id map** — `food=1/store=2/excursion=3` is the backend-guaranteed setup order; a per-trip categories feed moves this to context later (documented stub).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Re-seed the survey reducer when the persons roster loads**
- **Found during:** Task 2 (the happy-submit screen test sent 0 participations)
- **Issue:** `useReducer`'s lazy initializer runs ONCE at mount with the EMPTY roster (the `useActiveTrip` persons query resolves *after* mount), so `included`/`ate`/`payers` were never populated from the real trip — the submitted body had an empty `participations` array.
- **Fix:** Added a `reseed` action to `surveyReducer.ts` and a guarded `useEffect` in `AddExpensePage.tsx` that re-seeds the draft the first time the roster arrives (mirrors the established `seededRef` + `reset` pattern in `SettlePage.tsx`).
- **Files modified:** `frontend/src/features/add-expense/surveyReducer.ts`, `frontend/src/features/add-expense/AddExpensePage.tsx`
- **Verification:** The happy-submit test now asserts 6 participation rows; full add-expense suite 39/39 green.
- **Committed in:** `2c3fe61` (Task 2 commit)

**2. [Rule 1 - Bug] Conditionally render hidden branch steps (correct DOM absence + correct renumber)**
- **Found during:** Task 2 (the store test still found «Кто ел?» after switching off food)
- **Issue:** Rendering hidden steps with a `hidden` attribute left them in the DOM, so the branch-hide assertion (`queryByText` absent) failed; it also risked a confusing a11y tree.
- **Fix:** Switched steps C/D/E/F to conditional rendering (`{state.category === "food" && …}` etc.); the renumber stays correct because `stepNumber` derives from the pure `visibleSteps`, not the DOM.
- **Files modified:** `frontend/src/features/add-expense/AddExpensePage.tsx`
- **Verification:** The store test asserts C–F absent + the payer badge renumbers to 3; green.
- **Committed in:** `2c3fe61` (Task 2 commit)

---

**Total deviations:** 2 auto-fixed (2 bugs).
**Impact on plan:** Both were correctness fixes for the screen wiring (state hydration timing + branch-hide semantics) — no scope creep, no architectural change, no contract change. The pure logic and the public reducer/toPayload/tally surfaces are exactly as the plan specified (the `reseed` action is purely additive).

## Issues Encountered

- **Both participant chips and the ate/drank rows are `role="switch"`** — the screen test had to scope chip queries to the step-B group (`within(getByRole("group",{name:"Участники"}))`) to disambiguate from the per-person ate/drank switches. This is a genuine a11y property of the design (chips are toggle switches; ate/drank are switches), not a bug — resolved in the test via scoping.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- **Ready for 05-12 (router wiring).** The screen is built standalone and proven via `MemoryRouter` + `ActiveTripProvider`; it is NOT yet reachable from `routes.tsx` (per the plan constraint — 05-12 replaces the `<Placeholder screen="add-expense">` with `<AddExpensePage/>`). Because it isn't on the entry graph yet, it does not appear in the production bundle (build still passes); wiring the route in 05-12 brings it in.
- **Contracts 05-12 must honor:** the route is `/trips/:tripId/expenses/new` under the trip-context layout (so `useActiveTrip()` is available); the page composes its own `AppShell active="add"` + `hrefFor`.
- **Known follow-ups (documented stubs below), no blockers.**

## Known Stubs

| File | Lines | Stub | Reason (intentional) |
|------|-------|------|----------------------|
| `frontend/src/features/add-expense/steps.tsx` | `TrustAnchor` | Renders only the "посчитает сервер" placeholder (no `Еда + Алкоголь = Итого` equation) | The composite create response has NO per-component food/alcohol fields (`breakdown` is `per_individual`/`per_payer_charge`/`per_payer_balance` only) — FOLLOW-UP-1 in the plan. The client must NOT compute the equation; it renders empty until a server-confirmed equation exists (e.g. on an edit-refetch in a later plan). Intentional per the no-client-math constraint. |
| `frontend/src/features/add-expense/AddExpensePage.tsx` | `resolveCategoryIds()` | Fixed slug→id map (`food=1/store=2/excursion=3`) | The v1 backend `setup_trip` seeds Food/Store/Excursion in this exact order, so the mapping is correct for v1. When a per-trip categories feed is exposed it moves to `useActiveTrip()` context. The screen test confirms the body carries the real `category` id; the stub does not block EXP-02. |

These stubs do not block the plan's goal (the branching survey + correct composite submit). The TrustAnchor gap is a deliberate no-client-math consequence; the category map is the backend-guaranteed v1 contract.

## Verification

- `npx vitest run src/features/add-expense/surveyReducer.test.ts src/features/add-expense/tally.test.ts src/features/add-expense/toPayload.test.ts` → 33 passed.
- `npx vitest run src/features/add-expense/AddExpensePage.test.tsx` → 6 passed.
- `npx vitest run` (full suite) → **220 passed (20 files)** — was 181/16 before this plan (+39).
- `npx tsc -b --noEmit` → exit 0.
- `npm run build` (tsc -b && vite build) → exit 0 (241 modules; CSS 22.77 kB / JS 472.81 kB — the add-expense screen is not yet on the entry graph, so its bytes land when 05-12 wires the route).
- Token parity (`tokens.parity.test.ts`) → 45 passed (no token changes). Money no-math guard (`money.test.ts`) → 14 passed.
- Acceptance greps: money summation appears ONLY in `tally.ts`; no `Number(`-for-money in reducer/toPayload; no `scrollIntoView` anywhere in `add-expense/`; `variant="form-back"`, `createExpense`, `Idempotency`, `window.scrollTo`, `domainCodeToStep`, `AMBIGUOUS_MULTI_PAYER_NETTING`, «Расход добавлен» all present in `AddExpensePage.tsx`; `routes.tsx` untouched; no backend/domain/Python files touched.

## Threat surface

All four plan threats are addressed: T-05-24 (client money math — the only arithmetic is the integer-minor-unit tally echo in `tally.ts`; the server returns the breakdown), T-05-25 (double-submit — a stable per-attempt Idempotency-Key in a ref; a 409 surfaces as a conflict banner, not a field error), T-05-26 (ambiguous multi-payer — a RECOVERABLE 400 that returns focus to step G; the SPA NEVER auto-decomposes), T-05-27 (survey input validation — RHF/zod mirror the per-step rules; the server re-validates, domain 400 → step). No new security surface.

## Self-Check: PASSED

- All 11 created files + the SUMMARY exist on disk.
- Both task commits found in git log (`c160f26`, `2c3fe61`).
- All task acceptance criteria + the plan-level verification re-confirmed green (full Vitest 220/220, `tsc -b --noEmit` 0, `npm run build` 0, token parity 45/45, money no-math guard 14/14; money summation only in `tally.ts`; no `scrollIntoView`; `routes.tsx` + backend/domain/Python untouched).

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
