---
phase: 05-responsive-react-web-app
plan: 10
subsystem: ui
tags: [react, react-query, react-router, vitest, msw, history, infinite-query, cursor]

# Dependency graph
requires:
  - phase: 05-05
    provides: useActiveTrip() {tripId,trip,persons,currency,minorUnits,payerNodes}, useSession(), routes.tsx trip-context layout, AppShell active=history wiring
  - phase: 05-04
    provides: primitives (AppShell, Money, Banner, Button, EmptyState/EMPTY_NO_EXPENSES, ErrorState, Skeleton, Toast, Icon, Tag, Avatar)
  - phase: 05-03
    provides: typed api wrappers (listExpenses cursor, restoreExpense, listSettlements), queryKeys factory, MSW handlers + Greek-trip fixtures, lib/errors toUiError
  - phase: 05-02
    provides: zod DTOs (ExpenseRead, Settlement — money as strings), lib/money deriveMinorUnits/formatParts
provides:
  - "historyMerge.ts: PURE merge + sort (date-desc, id-desc) + day-group of the expense + settlement feeds — presentation only, ZERO money math"
  - "HistoryPage.tsx: the chronological ledger (HIST-01) — useInfiniteQuery cursor over the expense feed + the settlements feed, day-grouped client-side, soft-deleted+restore, distinct empty/loading/error states"
  - "HistoryRow.tsx: a tagged ledger row — active expense (→ detail Link), comped €0.00 calm, soft-deleted struck-through + who/reason + Restore, settlement transfer row"
affects: [05-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Two flat cursor feeds merged client-side into one chronological ledger (historyMerge) — structural ordering/day-grouping only, NEVER a money sum (FOLLOW-UP-4 / T-05-32)"
    - "useInfiniteQuery over the DRF cursor feed: getNextPageParam parses the `cursor` query param off the page's `next` URL; flatten pages -> mergeLedger -> groupByDay"
    - "Cursor pagination via an explicit «Загрузить ещё» button (no element scroll-into-view API, CLAUDE.md §5); a terminal «Это вся история поездки» hint when exhausted"
    - "Restore mutation invalidates ['history']+['balances']+['reports']; balances has no observer on this screen, so its invalidation is intent (refetches when BalancesPage next mounts) — proven via an invalidateQueries spy"
    - "Day header shows the calendar date + a NON-money item count (no per-day tally — the backend provides none, summing would be client money math)"

key-files:
  created:
    - frontend/src/features/history/historyMerge.ts
    - frontend/src/features/history/historyMerge.test.ts
    - frontend/src/features/history/HistoryRow.tsx
    - frontend/src/features/history/HistoryRow.test.tsx
    - frontend/src/features/history/HistoryPage.tsx
    - frontend/src/features/history/HistoryPage.test.tsx
    - frontend/src/features/history/HistoryPage.module.css
  modified: []

key-decisions:
  - "NO per-day money tally — the day header carries the date + a non-money item count; summing row totals would be client money math (FOLLOW-UP-4 / T-05-32). The design's `итого €X` / `dayKey`/`tally` have no backing field and are dropped."
  - "Soft-deleted who/reason: HistoryRow renders `deleted_by_name`/`delete_reason` when the row carries them (the FOLLOW-UP-1 full-contract shape), with a calm «Расход удалён · причина записана в историю правок» fallback. The real ExpenseRead list DTO has no audit fields and zod strips unknown keys at the boundary, so today the fallback renders; the rendering CAPABILITY is proven in HistoryRow.test.tsx (direct render, bypassing the zod boundary) — dto.ts is NOT widened (frontend-only + history/-only boundary)."
  - "Cursor drives useInfiniteQuery via a `cursor`-param parse of the `next` URL; a tappable «Загрузить ещё» button advances it (no scroll listener / no scroll-into-view API)."
  - "Category label on a list row = a stable «Категория #id» (the list row carries only the category id; never fabricated to a design name — same honest approach as ExpenseDetailPage). The desktop day-jump scroll-spy rail is dropped (depends on a fabricated День-N mapping; not needed for HIST-01)."

patterns-established:
  - "Pure presentation-composition module (historyMerge) with a no-money-math grep gate (no reduce/Number over amounts) — the merge/group is structural only"
  - "useInfiniteQuery cursor pattern: getNextPageParam reads the `next` URL's cursor; pages flattened then merged with a sibling feed"
  - "Restore-from-list: optimistic-free mutation that invalidates the server-owned ledger keys + a per-row in-flight flag on the Restore control"

requirements-completed: ["HIST-01"]

# Metrics
duration: 14min
completed: 2026-05-31
---

# Phase 5 Plan 10: History Screen (Chronological Ledger) Summary

**The HIST-01 history screen — the full chronological ledger: the expense cursor feed + the settlements feed merged + sorted + day-grouped CLIENT-SIDE (presentation only, no money tally), with soft-deleted rows struck-through + Restore, distinct settlement transfer rows, cursor «Загрузить ещё» infinite scroll, and distinct loading/empty/error states.**

## Performance

- **Duration:** ~14 min
- **Started:** 2026-05-31T19:21Z
- **Completed:** 2026-05-31T19:35Z
- **Tasks:** 2
- **Files created:** 7 (all under `frontend/src/features/history/`)

## Accomplishments

- **`historyMerge.ts` (pure, RED-first):** `mergeLedger(expenses, settlements)` tags each row (`kind: 'expense' | 'settlement'`) and sorts the union date-desc then id-desc (mirroring the backend `-date,-id`) with a deterministic kind tiebreak; `groupByDay(rows)` buckets by calendar day in descending order. A group is exactly `{ dayKey, rows }` — **no per-day money total** (summing would be client money math, FOLLOW-UP-4 / T-05-32). Zero money arithmetic (no `reduce`/`Number` over amounts).
- **`HistoryPage.tsx` (HIST-01):** `AppShell active="history"` + `useInfiniteQuery(['history', tripId])` over `listExpenses(tripId, cursor)` (the active+disabled, status-flagged cursor feed) with `getNextPageParam` parsing the `cursor` off the `next` URL, plus `useQuery(['settlements', tripId])` over `listSettlements`. The two feeds are merged via `mergeLedger` + `groupByDay`. Lifecycle (mutually exclusive, visually distinct): ledger skeleton → empty («Расходов пока нет» + «Добавить расход» CTA, distinct from loading) → day-grouped sections + a cursor «Загрузить ещё» button (terminal «Это вся история поездки» hint when exhausted) → 403 no-access / 401 session / 5xx retry. A restore mutation invalidates `['history']`+`['balances']`+`['reports']`.
- **`HistoryRow.tsx`:** a discriminated ledger-row renderer — an active expense row is a `Link` to `/trips/:id/expenses/:expenseId` (category label + total `Money`); a comped €0.00 row is calm («бесплатно» + settled-grey money, not an error); a soft-deleted row is an inert struck-through container with who-deleted/reason (full-contract shape) or a calm reason-record fallback + a «Восстановить» control → `restoreExpense(id)`; a settlement is a visually distinct `.transfer` row («{from} → {to}» + amount). No per-row payer/participant/alcohol meta (not on a list row).
- **Tests (RTL + MSW, all green):** `historyMerge.test.ts` (date-desc+id-tiebreak order, day buckets, no-money-total guard, disabled-flag survives, purity); `HistoryRow.test.tsx` (active link, comped calm, who/reason capability + fallback, restore fires/disables, transfer row); `HistoryPage.test.tsx` (paginated day-groups + load-more advancing the cursor, empty-vs-loading, soft-deleted+restore with history/balances invalidation, settlement transfer interleaved by date, no per-day money total).

## Task Commits

Each task was committed atomically (local-only — never pushed):

1. **Task 1: historyMerge (merge+sort+day-group, RED-first) + test** — `d429b7a` (feat)
2. **Task 2: HistoryRow + HistoryPage (infinite cursor, day groups, soft-deleted+restore, states) + tests + module.css** — `fa79c31` (feat)

**Plan metadata:** _(this commit)_ (docs: complete plan)

## Files Created/Modified

- `frontend/src/features/history/historyMerge.ts` — pure merge + sort (date-desc, id-desc) + day-group of the two feeds; no money math.
- `frontend/src/features/history/historyMerge.test.ts` — RED-first executable spec for the composition + the no-tally guard.
- `frontend/src/features/history/HistoryRow.tsx` — the tagged ledger row (expense / comped / soft-deleted+restore / settlement transfer).
- `frontend/src/features/history/HistoryRow.test.tsx` — focused row-render tests (who/reason capability, comped, transfer, restore).
- `frontend/src/features/history/HistoryPage.tsx` — the chronological ledger screen (cursor infinite scroll, day groups, all states).
- `frontend/src/features/history/HistoryPage.test.tsx` — the screen test (paginated/empty/soft-deleted+restore/transfer/no-tally).
- `frontend/src/features/history/HistoryPage.module.css` — screen-local layout (`.ledger`/`.day-head`/`.day-list`/`.x-row` family), minus the demo-band, day-jump, and day-tally.

## Decisions Made

- **No per-day money tally** — the design's `итого €X` per-day roll-up has no backing field and would be client money math (FOLLOW-UP-4). The day header renders the date + a non-money item count instead.
- **Soft-deleted who/reason via the full-contract shape with a calm fallback** — `HistoryRow` reads `deleted_by_name`/`delete_reason` when present (proven in `HistoryRow.test.tsx`), but the real `ExpenseRead` list DTO has no audit fields and zod strips unknown keys at the boundary, so the page-level rendering today is the calm reason-record fallback. `dto.ts` was NOT widened (frontend-only + history/-only boundary); real who/reason joins FOLLOW-UP-1 + UAT-1.
- **Category label = «Категория #id»** — the list row carries only the category id (no name); honest stable label, never fabricated (matches `ExpenseDetailPage`).
- **Cursor via a tappable button, not auto-scroll** — `getNextPageParam` parses the `cursor` query param off the `next` URL; «Загрузить ещё» advances it. No element scroll-into-view API anywhere (CLAUDE.md §5).
- **Restore invalidation proven by intent for balances** — balances has no mounted observer on this screen, so its invalidation is asserted via an `invalidateQueries` spy (it refetches when `BalancesPage` next mounts); history IS observed and actually re-fetches.

## Deviations from Plan

The plan was executed as written. Two boundary-driven clarifications (no behavior change beyond honest rendering, no scope creep):

### 1. [Rule 2 / 3 - boundary-honest rendering] Soft-deleted who/reason rendered via the full-contract shape + a calm fallback (not fabricated)

- **Found during:** Task 2 (the soft-deleted row).
- **Issue:** The plan/UI-SPEC wants the soft-deleted row to show "who deleted + reason", but the real `ExpenseRead` list DTO (`api/dto.ts`) carries no `deleted_by`/`delete_reason` fields, and zod `.parse()` strips unknown keys at the boundary — so even a widened MSW payload would not reach the component through `listExpenses`. Widening `dto.ts` is forbidden (FRONTEND-ONLY + files ONLY under `frontend/src/features/history/`).
- **Fix:** `HistoryRow` is built to render `deleted_by_name`/`delete_reason` when the row provides them (the FOLLOW-UP-1 full-contract shape), with a calm «Расход удалён · причина записана в историю правок» fallback. The rendering capability is proven directly in `HistoryRow.test.tsx` (render with a widened `LedgerRow`, bypassing the zod boundary); the page-level test asserts the honest fallback the real parsed feed produces today. This mirrors the phase-wide FOLLOW-UP pattern (build to the full contract shape, test against it, degrade gracefully when the live field is absent).
- **Files modified:** `HistoryRow.tsx`, `HistoryRow.test.tsx`, `HistoryPage.test.tsx`.
- **Verification:** `HistoryRow.test.tsx` proves who/reason render when present; `HistoryPage.test.tsx` proves the fallback + Restore + invalidation; full suite + typecheck + build green.
- **Committed in:** `fa79c31` (Task 2 commit).

### 2. [Rule 1 - test correctness] Day-header / split-text assertions scoped to avoid RTL multi-match

- **Found during:** Task 2 (writing `HistoryPage.test.tsx`).
- **Issue:** A row date appears in BOTH the day header (`.day-n`) and the expense row meta, so `findByText(date)` matched multiple elements; and the «{from} → {to}» edge / who-reason meta split text across `<b>`/`.arrow` child nodes, so an exact-string `getByText` could not match.
- **Fix:** Scoped day-key assertions to `.day-head .day-n` (which also waits past the loading skeleton, whose header has no `.day-n`), and asserted split-text via element `textContent`. Test-only; the rendered DOM was already correct.
- **Files modified:** `HistoryPage.test.tsx`.
- **Verification:** 6/6 HistoryPage tests + 6/6 HistoryRow + 7/7 historyMerge green.
- **Committed in:** `fa79c31` (Task 2 commit).

---

**Total deviations:** 2 (1 boundary-honest rendering, 1 test correctness). Both auto-handled within the frontend-only + history/-only boundary.
**Impact on plan:** No scope creep, no architectural change, no files outside `frontend/src/features/history/` touched. `routes.tsx` untouched (05-12 wires it). HIST-01 is delivered as a built + fully tested UI; real soft-delete who/reason joins FOLLOW-UP-1 + the live UAT-1 wiring.

## Known Stubs

| File | Lines | Stub | Reason (intentional) |
|------|-------|------|----------------------|
| `HistoryRow.tsx` | `.x-del-meta` fallback | Soft-deleted who/reason falls back to a calm "причина записана в историю правок" note when the row lacks `deleted_by_name`/`delete_reason` | The real `ExpenseRead` list DTO has no audit fields (FOLLOW-UP-1); `dto.ts` cannot be widened from this frontend-only, history/-only plan. The render capability for the full shape is proven; live who/reason joins FOLLOW-UP-1 + UAT-1. Does NOT block HIST-01 (the soft-deleted row is visible, struck-through, restorable). |

These do not block the plan's goal — HIST-01 ("view the full chronological history of all expenses for a trip") is fully delivered: the merged ledger renders, day-grouped, with soft-deleted rows visible + restorable and settlement transfers interleaved.

## Threat surface

The plan's threats are addressed: T-05-32 (no per-day money tally — grep gate confirms no `reduce`/`Number` over money in `historyMerge.ts`; the day header shows a non-money count; row totals are server strings via `<Money>`), T-05-33 (Restore calls `restoreExpense`; the soft-delete/audit lifecycle is server-owned — the SPA only surfaces the flagged row + Restore), T-05-34 (React escaping; no `dangerouslySetInnerHTML` for server text), T-05-35 (both feeds are membership-scoped server-side; the SPA renders only returned rows and links to ids it received). No new security surface beyond the plan's threat model.

## Issues Encountered

None beyond the two deviations above (both resolved during Task 2).

## User Setup Required

None — no external service configuration required.

## Next Phase Readiness

- **Ready for 05-12 (router wiring).** `HistoryPage` (default + named export) is built, typechecked, and fully tested standalone via `MemoryRouter`. 05-12 replaces the `<Placeholder screen="history">` in `routes.tsx` with `<HistoryPage />` under the `/trips/:tripId/*` trip-context layout (no change needed here).
- **Live wiring (UAT-1) + FOLLOW-UP-1** carry the soft-delete who/reason fields and the end-to-end SPA↔API check; the UI already renders the full shape when they land.
- No blockers.

## Self-Check: PASSED

- All 7 created files exist on disk (verified).
- Both task commits found in git log (`d429b7a`, `fa79c31`).
- Plan `<verification>` re-confirmed green: `historyMerge.test.ts` + `HistoryPage.test.tsx` 13/13; full Vitest 245/245 (24 files); `tsc -b --noEmit` exit 0; `npm run build` exit 0. No `reduce`/`Number` over money in `historyMerge.ts`; no per-day tally; no element scroll-into-view API in `frontend/src/features/history/`.

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
