---
phase: 05-responsive-react-web-app
plan: 07
subsystem: ui
tags: [react, tanstack-query, react-hook-form, zod, balances, settlements, money]

# Dependency graph
requires:
  - phase: 05-05 (ProtectedRoute + ActiveTripProvider + SessionProvider)
    provides: useActiveTrip() {tripId,trip,persons,currency,minorUnits,payerNodes}; useSession() {user}; the /trips/:tripId/* layout context
  - phase: 05-04 (primitives)
    provides: AppShell / DebtEdge (onSettle seam) / Money / Avatar / Card / Sheet / Field / Select / Button / Banner / Toast / Skeleton / ErrorState / Reconcile
  - phase: 05-03 (typed API client + DTOs)
    provides: getBalances (per_payer/edges), createSettlement (from_payer/to_payer/amount/date), queryKeys.balances/history, lib/errors.toUiError
  - phase: 05-02 (zod DTOs)
    provides: Balances {per_payer[].balance, edges[].debtor/creditor/amount}; Settlement (NO note)
provides:
  - BalancesPage — the GOLD-standard home (route /trips/:tripId/balances): per-payer net answer card + directed "who owes whom" edge list + celebrated AllSettled + loading/403/401/5xx states
  - BalanceAnswerCard — hero (viewer signed net) + 3-up payer-net grid + static reconcile foot
  - AllSettled — celebrated edges==[] state (calm teal check seal, no emoji)
  - SettlePage — record-payment Sheet (route /trips/:tripId/settle) prefilled from a balances edge
  - settleSchema — RHF+zod {from_payer,to_payer,amount(string),date} with from!=to refine (NO note)
affects: [05-12 (router wiring — mounts BalancesPage at /balances + redirect target, SettlePage at /settle), 05-verify]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Screen = thin route component; render is a pure function of one TanStack Query (isLoading→Skeleton, isError→branch on toUiError kind, success→reading); every amount a server string via <Money> (zero client math)"
    - "Server-string sign classification: signKind(value) inspects the leading -/− (debit) / zero (settled) / else (credit) to drive the colorblind-safe sign+color WITHOUT arithmetic"
    - "Edge→settle hand-off: DebtEdge.onSettle navigates carrying the REAL debtor/creditor payer ids + amount via router state (never slugs)"
    - "Async-options RHF prefill: reset() the form once after the payer-node <select> options mount (RHF freezes defaultValues at mount, before options exist)"
    - "Mutation success = invalidate the affected query keys (balances+history) + success Toast; new netted values re-fetched, never subtracted locally"

key-files:
  created:
    - frontend/src/features/balances/BalancesPage.tsx
    - frontend/src/features/balances/BalanceAnswerCard.tsx
    - frontend/src/features/balances/AllSettled.tsx
    - frontend/src/features/balances/BalancesPage.module.css
    - frontend/src/features/balances/BalancesPage.test.tsx
    - frontend/src/features/settle/SettlePage.tsx
    - frontend/src/features/settle/settleSchema.ts
    - frontend/src/features/settle/SettlePage.module.css
    - frontend/src/features/settle/SettlePage.test.tsx
  modified: []

key-decisions:
  - "Viewer hero net is READ from the per_payer row whose payer matches the viewer's payer node (its person.user === session.user.id, rolled up via settled_by); absent → no personal hero, never computed"
  - "The .net-foot «Сумма позиций сходится в ноль» is a static server-guaranteed trust line (Reconcile primitive), not a client sum"
  - "Settlement amount validated as a non-negative decimal STRING (mirrors server T-05-22); the Number()>=0 refine is a validation predicate, not money-math feeding a displayed total"
  - "settleSchema has NO note field and SettlePage never sends one (dropped the design's annotation — no backend home)"
  - "BalancesPage gates the success render on currency being loaded (the balances query can resolve before the trip query → empty currency would crash Intl) — Rule 1 fix"

patterns-established:
  - "Screen-local layout CSS that targets primitive-emitted GLOBAL classes (.edge-row/.bal-answer/.net-foot/.settled-hero) uses :global(...) inside the *.module.css (a module-local class can't reach them)"
  - "Tests wrap a screen in SessionProvider + an ActiveTripProvider mounted at the real /trips/:tripId/* route (both fetch via the shared MSW server); a sibling sentinel route echoes router-state hand-offs; spy on queryClient.invalidateQueries for precise invalidation assertions"

requirements-completed: [EXP-02, HIST-01, HIST-02, RPT-01, RPT-02]

# Metrics
duration: 12min
completed: 2026-05-31
---

# Phase 5 Plan 07: BalancesPage (gold-standard home) + SettlePage Summary

**The directed "who owes whom" home — per-payer net answer card + colorblind-safe debtor→creditor edge list + celebrated all-settled state — and a record-payment Sheet prefilled from an edge that posts a settlement and re-fetches balances; every amount a server string, zero client money math.**

## Performance

- **Duration:** 12 min
- **Started:** 2026-05-31T15:23:32Z
- **Completed:** 2026-05-31T15:36:21Z
- **Tasks:** 2
- **Files modified:** 9 created

## Accomplishments
- **BalancesPage** (the GOLD-standard home): a `.dash-2col` of `BalanceAnswerCard` (viewer hero net + the 3 payer-node net cells + a reconcile foot) and a directed `DebtEdge` list (one per `edges[]`, debtor → arrow → creditor + claim + amount). Lifecycle is a pure function of `['balances', tripId]`: loading skeleton / `edges==[]` celebrated **AllSettled** / 403 no-access / 401 calm session line / 5xx retryable — the four readings stay visually distinct.
- **AllSettled**: a calm teal check seal (inline line-SVG, no emoji), «Никто никому не должен» + «Все балансы сведены к нулю» + the overlapping payer avatars.
- **SettlePage**: a `Sheet` opened over the balances home and **prefilled from the edge** (real debtor/creditor payer ids + amount via router state). RHF + `settleSchema`; payer-node-only pickers; the direction flow; an editable decimal-string amount; a required date. Submit → `createSettlement({trip,from_payer,to_payer,amount,date})` → invalidate `['balances',id]`+`['history',id]` → «Платёж записан» toast → close to balances. 400 maps field errors (incl. from≠to); 5xx → retryable banner.
- **No client money math** anywhere: per-payer net, edge amounts, and the reconcile line are all server strings rendered via `<Money>`; the SPA never sums/nets/simplifies (a screen-level no-recompute guard test asserts every on-screen money value is a fixture string).

## Task Commits

Each task was committed atomically:

1. **Task 1: BalancesPage + BalanceAnswerCard + AllSettled + test** — `e60445b` (feat)
2. **Task 2: SettlePage (record-payment sheet, prefilled from an edge) + test** — `c944c16` (feat)

**Plan metadata:** (this commit) (docs: complete plan)

## Files Created/Modified
- `frontend/src/features/balances/BalancesPage.tsx` — route component; `useQuery(['balances',tripId])` → answer card + directed edges; loading/all-settled/403/401/5xx; edge→settle hand-off
- `frontend/src/features/balances/BalanceAnswerCard.tsx` — `.bal-answer` hero (viewer signed net) + `.payer-net` grid + `.net-foot` reconcile (`signKind` classifies the sign without arithmetic)
- `frontend/src/features/balances/AllSettled.tsx` — celebrated `edges==[]` state (teal check seal + payer avatars)
- `frontend/src/features/balances/BalancesPage.module.css` — screen-local layout (`:global(...)` over the primitive-emitted edge/answer/settled classes), desktop two-column answer panel
- `frontend/src/features/balances/BalancesPage.test.tsx` — hero server-string, per-payer cells, edge claims + settle hand-off, all-settled, 500-retryable, no-recompute guard (RTL + MSW)
- `frontend/src/features/settle/settleSchema.ts` — zod `{from_payer,to_payer,amount(string),date}` + from!=to refine; NO note
- `frontend/src/features/settle/SettlePage.tsx` — `Sheet` prefilled from the edge; payer-node pickers; createSettlement + balances/history invalidation + «Платёж записан»; 400/5xx handling; reset-on-load prefill
- `frontend/src/features/settle/SettlePage.module.css` — screen-local sheet layout (head/body, ledger-note, direction flow, pickers, amount field, toast host)
- `frontend/src/features/settle/SettlePage.test.tsx` — prefill-from-edge, POST body `{trip,from_payer,to_payer,amount,date}` (no note), balances+history invalidation, from===to client block (RTL + MSW + user-event)

## Decisions Made
- **Viewer hero = the `per_payer` row matching the viewer's payer node** (find the viewer's Person by `user === session.user.id`, resolve `settled_by ?? id`); READ, never computed. When the viewer is not a payer node the hero is suppressed (trip-wide summary only).
- **`.net-foot` is a static trust line**, not a client sum (rendered via the `Reconcile` primitive) — the server guarantees the set sums to zero.
- **Settlement `amount` is a non-negative decimal STRING** (mirrors the server's non-negative guard, T-05-22). The `Number(...) >= 0` in the schema is a validation predicate only — it derives no displayed money.
- **No `note` field** in `settleSchema` or the POST body (the design's annotation has no backend home).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Gate the balances success render on the trip currency being loaded**
- **Found during:** Task 1 (BalancesPage)
- **Issue:** `ActiveTripProvider` exposes `currency=""` until the trip query resolves, but the `['balances']` query can resolve FIRST. Rendering `<Money currency="">` then threw `RangeError: Invalid currency code` (Intl) and crashed the page — 5 of the 6 Task-1 tests failed on this uncaught error.
- **Fix:** Treat "balances loading OR (not error AND no currency yet)" as the single loading reading (`showLoading`), so the balances-shaped skeleton holds until the currency is available. The error branch is unaffected (`isError` short-circuits `showLoading`).
- **Files modified:** frontend/src/features/balances/BalancesPage.tsx
- **Verification:** All 6 BalancesPage tests pass; full suite green; `tsc -b --noEmit` + `npm run build` exit 0.
- **Committed in:** `e60445b` (Task 1 commit)

**2. [Rule 1 - Bug] Re-apply the RHF prefill after the payer-node `<select>` options mount**
- **Found during:** Task 2 (SettlePage)
- **Issue:** RHF freezes `defaultValues` at mount, but the payer-node `<option>`s only render after the persons query resolves. A native `<select>` whose registered value (e.g. Толя=13) predates any option snapped to its first option (Женя=11), so the prefilled debtor/creditor (and the from===to test) were wrong — all 3 Task-2 tests failed.
- **Fix:** A one-shot `useEffect` (ref-guarded) calls `reset({from,to,amount,date})` once `payerNodes` first populate, re-applying the prefilled pair against the now-present options without clobbering later user edits.
- **Files modified:** frontend/src/features/settle/SettlePage.tsx
- **Verification:** All 3 SettlePage tests pass (prefill, POST body, from===to block); full suite green.
- **Committed in:** `c944c16` (Task 2 commit)

---

**Total deviations:** 2 auto-fixed (2 bugs).
**Impact on plan:** Both fixes were necessary for correctness — without them the screens crashed / mis-prefilled. No scope creep; both stay within the two feature directories.

## Issues Encountered
- Test-assertion scoping: the AppShell brand subtitle «кто кому должен» and the payer names recurring in edge claims made document-wide `getByText("Толя")` / `/должен/` queries ambiguous. Resolved by scoping assertions to the `.payer-net` / `.edge-card` containers via `within()` (a test-only refinement; the page rendered correctly throughout).

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- BalancesPage and SettlePage are built and tested standalone (via `MemoryRouter` + `ActiveTripProvider`). **Router wiring is deferred to the final plan (05-12):** mount `BalancesPage` at `/trips/:tripId/balances` (and as the `/trips/:tripId` redirect target) and `SettlePage` at `/trips/:tripId/settle`, both under the `ActiveTripProvider` layout. `routes.tsx` was intentionally NOT touched.
- The edge→settle hand-off uses router `state` (`{from,to,amt}`); the wiring plan must preserve that contract (or carry equivalent query params).
- No backend/domain/Python/`routes.tsx` files were touched.

## Self-Check: PASSED

- All 9 created files exist on disk (verified `[ -f ]`).
- Both task commits exist (`e60445b`, `c944c16`).
- Plan verification: both plan test files pass (9 tests); full suite green (16 files / 181 tests, +9 vs the 172 baseline, no regressions); `npx tsc -b --noEmit` exits 0; `npm run build` exits 0; token parity (45 tests) passes.
- Acceptance criteria (grep gates) all PASS: `getBalances`/`['balances'` + `edges.length === 0` + `DebtEdge` + no `reduce(` in BalancesPage; «Никто никому не должен» in AllSettled; `from_payer`/`to_payer` + no `note` in settleSchema; `createSettlement` + «Платёж записан» + no `scrollIntoView` in SettlePage.
- Scope clean: no backend/domain/Python/`routes.tsx` files touched.

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
