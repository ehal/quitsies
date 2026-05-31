---
phase: 05-responsive-react-web-app
plan: 11
subsystem: ui
tags: [react, react-query, react-router, vitest, msw, reports, tabs, search-params]

# Dependency graph
requires:
  - phase: 05-05
    provides: useActiveTrip() {tripId,trip,persons,currency,minorUnits,payerNodes}, useSession(), routes.tsx trip-context layout, AppShell active=reports wiring
  - phase: 05-04
    provides: primitives (AppShell, Money, Segmented, Status, Card, Avatar, EmptyState, ErrorState, Skeleton, Banner, Button, Icon)
  - phase: 05-03
    provides: typed api wrappers (getReports, getBalances), queryKeys factory, MSW handlers + Greek-trip fixtures (reports {by_category,by_payer} + balances {per_payer,edges}), lib/errors toUiError
  - phase: 05-02
    provides: zod DTOs (Reports, Balances — money as strings), lib/money deriveMinorUnits/formatParts (signed Money)
provides:
  - "reportScale.ts: PURE presentation bar scale — barFraction(total,maxTotal)=total/max clamped 0..1 (the chart --v) + maxTotalOf(rows) selecting the largest total STRING; NO money sum (no reduce/+)"
  - "ReportBars.tsx: the horizontal bar chart (each bar width = barFraction; amount = server Money string; €0.00 = calm .zero; accessible per-bar label)"
  - "ReportsPage.tsx: the reports screen (RPT-01 + RPT-02) — URL-driven (?tab=cat|ppl) by-category / by-person tabs composing GET /reports/ + GET /balances/, with loading/empty/error states"
affects: [05-12]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Two server queries joined at render for ONE screen: useQuery(['reports']) for category/payer totals + useQuery(['balances']) for the net column — the SPA joins, it never recomputes the net (no client money math; FOLLOW-UP-2 / T-05-36)"
    - "Presentation bar scale isolated in reportScale.ts: total/max is an explicit DISPLAY ratio (the --v CSS var), clamped 0..1, NEVER an owed-amount/ledger value — the only numeric touch in the reports path, and it produces no money value (no reduce/sum anywhere)"
    - "URL-driven tabs via useSearchParams (?tab=cat|ppl, default cat) — deep-linkable + back/forward; switching writes the param (replace) and swaps the panel with no data refetch (both panels read the same two cached queries)"
    - "By-person table lists ONLY the payer nodes (settled_by===null); «Оплатил» from by_payer[].total + «Чистый баланс» from balances.per_payer[].balance (two UNRELATED server numbers); non-payers fold under their payer via the .wc-sub hint; settled (zero) net = calm grey (Status settled), never an error"
    - "No client-summed grand total: the spec's grand total has no server field and summing by_category would be client money math — the page omits it entirely (the reduce-forbidden grep gate enforces this)"

key-files:
  created:
    - frontend/src/features/reports/reportScale.ts
    - frontend/src/features/reports/reportScale.test.ts
    - frontend/src/features/reports/ReportBars.tsx
    - frontend/src/features/reports/ReportsPage.tsx
    - frontend/src/features/reports/ReportsPage.test.tsx
    - frontend/src/features/reports/ReportsPage.module.css
  modified: []

key-decisions:
  - "The bar fraction is a PRESENTATION scale (reportScale.barFraction = total/max), explicitly a 0..1 display ratio for the CSS --v width — NOT an owed-amount computation and NOT a money value. It is the only numeric op in the reports path and is isolated + labeled in reportScale.ts (FOLLOW-UP-2; 05-RESEARCH Open Q#1). No money summation anywhere (no reduce/+ over amounts) — the reduce-forbidden grep gate is the enforcement."
  - "«Чистый баланс» is the SEPARATE balances query's per_payer[].balance (server string), joined by payer id — never derived from «Оплатил» (by_payer) or recomputed. «Оплатил» and «Чистый баланс» are two unrelated server numbers (Тимофей paid 216.20 but nets −24.50)."
  - "NO client-summed grand total is rendered. The design's €450.20 grand total has no server field; summing by_category would be client money math (banned). 05-PATTERNS flagged a 'labeled display sum' as tolerable-but-nudging-the-rule; the plan constraint + the reduce-forbidden gate resolve it to OMIT — the safer reading."
  - "Net classification (credit/debit/settled) reads the SERVER balance string's SIGN for presentation (positive→credit teal +, negative→debit amber −, zero→settled grey) via a Status pill wrapping a SIGNED Money — colorblind-safe (sign + label + color, never color alone). The sign read produces no money value."
  - "Tabs are URL-driven via useSearchParams (?tab=), not local useState, so the panel is deep-linkable and back/forward behaves (matches the mockup's ?tab= deep link). routes.tsx is NOT touched (05-12 wires the screen); the page is tested standalone via MemoryRouter."

patterns-established:
  - "Pure presentation-scale module (reportScale) with a no-money-math grep gate (no reduce over amounts) — the ratio is display scaling, the max is a string select, neither sums money"
  - "Multi-query screen: two useQuery calls joined at render (reports totals + balances net) with a single loading gate that also waits for the trip currency (Intl would throw on '')"
  - "Screen-local CSS-module ports reports.html's inline <style> via :global() selectors (chart/bar-row/rep-table/who-cell/net-line), minus the demo-band + grand-total chrome — mirroring HistoryPage/BalancesPage"

requirements-completed: ["RPT-01", "RPT-02"]

# Metrics
duration: 9min
completed: 2026-05-31
---

# Phase 5 Plan 11: Reports Screen (by-category / by-person) Summary

**The RPT-01 + RPT-02 reports screen — URL-driven (?tab=cat|ppl) by-category and by-person tabs composing GET /reports/ + GET /balances/: a presentation-only bar chart (total/max, an explicit display scale) + an amounts table for categories (€0.00 = calm .zero), and the 3 payer nodes with «Оплатил» (by_payer) + «Чистый баланс» (balances.per_payer, signed + colorblind-safe) with non-payers folded — zero client money math (no grand total, no recomputed net), full loading/empty/error states.**

## Performance

- **Duration:** ~9 min
- **Started:** 2026-05-31T16:41:21Z
- **Completed:** 2026-05-31T16:50:27Z
- **Tasks:** 2
- **Files created:** 6 (all under `frontend/src/features/reports/`)

## Accomplishments

- **`reportScale.ts` (pure, RED-first):** `barFraction(total, maxTotal)` returns the chart's `--v` width as `Number(total)/Number(maxTotal)` clamped to 0..1 (all-zero denominator → 0, never NaN/Infinity), explicitly a **display scale, not a currency value**; `maxTotalOf(rows)` **selects** the largest total STRING (numeric compare, never a sum) as the denominator. No `reduce`/`+` over money anywhere. The RED-first test pins max→1, mid→ratio, 0→0, all-zero→0, the 0..1 clamp, and that `maxTotalOf` returns a row's own string (not a sum).
- **`ReportBars.tsx`:** the horizontal bar chart — each bar's width is `barFraction(row.total, maxTotalOf(rows))` applied as the `--v` CSS var; the label is the category/payer name; the amount is the server string via `<Money>`; a €0.00 row renders calm (`.zero`, settled-grey money), and every bar carries an accessible `role="img"` label (not width-only).
- **`ReportsPage.tsx` (RPT-01 + RPT-02):** `AppShell active="reports"` + URL-driven tabs (`?tab=cat|ppl` via `useSearchParams`, default `cat`, `Segmented` control). `useQuery(['reports', tripId], getReports)` → `{by_category, by_payer}` and `useQuery(['balances', tripId], getBalances)` joined for the net column. **By-category:** `ReportBars` over `by_category` + a `.rep-table` of `{name, total}` (the widest non-zero row is the coral `.lead`; a €0.00 category is a calm `.zero` row, not an error/hidden); **no client-summed grand total** is rendered. **By-person:** lists the 3 payer nodes (`settled_by===null` via `payerNodes`), each with «Оплатил» = the matching `by_payer[].total` and «Чистый баланс» = the matching `balances.per_payer[].balance` (signed, colorblind-safe via a `Status` pill wrapping a signed `<Money>`); non-payer persons fold under their payer via the `.wc-sub` hint; a settled (zero) net is grey, not an error. Lifecycle (mutually exclusive, visually distinct): loading skeleton → empty («Пока считать нечего» + «Добавить первую трату» CTA) → normal (both tabs) → 403 no-access / 401 session / 5xx-retry (+ a calm «К балансам» alternative).
- **`ReportsPage.module.css`:** screen-local layout ported from `design/reports.html`'s inline `<style>` (the `.chart`/`.bar-row`/`.bar-fill`/`.bar-track`, `.card-head`, `.rep-table` + `.swatch`/`.who-cell`/`.net-line` vocabulary) as `:global()` selectors, **minus** the `.demo-band` review switcher and the `.rep-summary`/`.chart-card-head` grand-total chrome; the bar-fill `scaleX` transition honors `prefers-reduced-motion`.
- **Tests (RTL + MSW, all green):** `reportScale.test.ts` (10) — the display ratio + max-select + no-sum guards; `ReportsPage.test.tsx` (11) — by_category rows + €0.00 calm `.zero`; the 3 payer nodes with «Оплатил»(by_payer) + «Чистый баланс»(balances.per_payer) and non-payers folded; a negative net → debit, a zero net → settled-grey; **no client-summed grand total** (€450.20 never appears); the bar width comes from `reportScale` (a `data-fraction` 0..1 ratio); URL-driven tab switch; empty + 5xx states.

## Task Commits

Each task was committed atomically (local-only — never pushed):

1. **Task 1: reportScale (presentation bar fraction) + test — RED first** — `b032082` (feat)
2. **Task 2: ReportBars + ReportsPage (by-category / by-person tabs, joined balances) + states + tests + module.css** — `448c2f4` (feat)

**Plan metadata:** _(this commit)_ (docs: complete plan)

## Files Created/Modified

- `frontend/src/features/reports/reportScale.ts` — pure presentation bar scale (`barFraction` display ratio + `maxTotalOf` string select); no money sum.
- `frontend/src/features/reports/reportScale.test.ts` — RED-first executable spec for the ratio + the no-sum guard.
- `frontend/src/features/reports/ReportBars.tsx` — the horizontal bar chart (presentation `--v` widths, server-string amounts, calm `.zero`, accessible labels).
- `frontend/src/features/reports/ReportsPage.tsx` — the reports screen (URL-driven by-category / by-person tabs composing `/reports/` + `/balances/`, all states).
- `frontend/src/features/reports/ReportsPage.test.tsx` — the screen test (both tabs, €0.00 calm, signed net from balances, no grand total, bar from reportScale, URL-driven tab, empty/error).
- `frontend/src/features/reports/ReportsPage.module.css` — screen-local layout (chart/table/who-cell/net-line family), minus the demo-band + grand-total chrome.

## Decisions Made

- **Bar fraction = presentation scale, isolated + labeled** — `reportScale.barFraction` (`total/max`) is the chart `--v` width, an explicit 0..1 display ratio, never an owed-amount/ledger value (FOLLOW-UP-2; 05-RESEARCH Open Q#1). The reduce-forbidden grep gate is the enforcement that no money summation enters the path.
- **«Чистый баланс» joins the balances query, never recomputed** — the net column is `balances.per_payer[].balance` (server string), joined by payer id; it is NOT derived from «Оплатил» (`by_payer`). The two are unrelated server numbers (Тимофей: paid 216.20, net −24.50).
- **No client-summed grand total** — the design's €450.20 has no server field; 05-PATTERNS flagged a "labeled display sum" as tolerable-but-nudging-the-no-math-rule, and the plan constraint + the reduce-forbidden gate resolve it to OMIT (the safer reading). The category panel renders no «Всего»/«Итого» foot.
- **Colorblind-safe net** — the net cell is a `Status` pill (credit teal `+` / debit amber `−` / settled grey) wrapping a SIGNED `<Money>`; classification reads the server string's sign for display only. Never color alone.
- **URL-driven tabs (`useSearchParams`)** — `?tab=cat|ppl` (default `cat`), deep-linkable; switching writes the param (`replace`) and swaps the panel with no refetch. `routes.tsx` untouched (05-12 wires the screen); tested standalone via `MemoryRouter`.

## Deviations from Plan

The plan was executed as written. Two small in-boundary fixes were applied automatically (both within `frontend/src/features/reports/`; no scope creep, no architectural change):

### 1. [Rule 1 - test correctness] `maxTotalOf` seeds from the first row so the all-zero case returns a row's own string

- **Found during:** Task 1 (RED→GREEN on `reportScale`).
- **Issue:** The RED test asserts `maxTotalOf([{total:"0.00"},{total:"0.00"}])` returns `"0.00"` (a row's OWN string — reinforcing "select a row, never a sum"). The initial implementation seeded the max from a `"0"` sentinel and only replaced it on a strict `>`, so an all-zero set returned the sentinel `"0"` (functionally safe — it still feeds `barFraction` → 0 — but not a row string).
- **Fix:** Seed `maxStr` from `rows[0].total` (falling back to `"0"` only for an empty set), so the result is ALWAYS one of the input strings, including the all-zero case. Behavior unchanged for non-zero data; the all-zero denominator still yields a 0 width.
- **Files modified:** `reportScale.ts`.
- **Verification:** `reportScale.test.ts` 10/10 green; `tsc -b --noEmit` exit 0.
- **Committed in:** `b032082` (Task 1 commit).

### 2. [Rule 3 - blocking] Removed unused `personName` plumbing from `PersonPanel` (TS6133)

- **Found during:** Task 2 (typecheck after writing `ReportsPage`).
- **Issue:** `PersonPanel` received a `personName(id)` resolver prop (plus a parent `useMemo` + a `nameResolver` helper) that the final by-person table did not use (it resolves dependents/payers via lookup maps over `persons`/`payerNodes` directly). `tsc -b --noEmit` failed with `TS6133: 'personName' is declared but its value is never read` — a blocking compile error.
- **Fix:** Dropped the `personName` prop from `PersonPanel` (signature + type + call site), the parent `personName` memo, and the now-orphaned `nameResolver` helper. The `useMemo` import remains (still used for the panel's lookup maps).
- **Files modified:** `ReportsPage.tsx`.
- **Verification:** `tsc -b --noEmit` exit 0; `ReportsPage.test.tsx` 11/11 green; full suite green.
- **Committed in:** `448c2f4` (Task 2 commit).

---

**Total deviations:** 2 (1 test correctness, 1 blocking compile fix). Both auto-handled within the frontend-only + reports/-only boundary.
**Impact on plan:** No scope creep, no architectural change, no files outside `frontend/src/features/reports/` touched. `routes.tsx`, `backend/`, `domain/`, and Python tests untouched. RPT-01 + RPT-02 are delivered as a built + fully tested UI.

## Issues Encountered

None beyond the two in-boundary fixes above (both resolved during their task).

## Known Stubs

None. The reports screen renders only what the real API returns: `by_category`/`by_payer` totals (server strings) and the balances net (server string). The category name comes from the server `by_category[].name`; the payer names come from the trip persons (`useActiveTrip().persons`). No placeholder data, no fabricated money. (The screen is built + tested standalone; 05-12 wires it into `routes.tsx`, replacing the `<Placeholder screen="reports">` — that is router wiring, not a stub in this plan's code.)

## Threat surface

The plan's threats are addressed:
- **T-05-36 (integrity — no client money math):** category/payer totals + the net balance are server strings via `<Money>`; «Чистый баланс» is the balances query's `per_payer[].balance` (joined, never summed); no grand total is rendered; the grep gate confirms **no `reduce(`** in `ReportsPage.tsx`/`reportScale.ts`/`ReportBars.tsx`. The only numeric op is the labeled presentation bar ratio in `reportScale.ts` (a display scale, no money value).
- **T-05-37 (XSS — category/payer names):** React escaping; no `dangerouslySetInnerHTML` for server text.
- **T-05-38 (IDOR — reports/balances):** both endpoints are membership-scoped server-side (non-member 404); the SPA renders only returned data.

No new security surface beyond the plan's threat model.

## Next Phase Readiness

- **Ready for 05-12 (router wiring).** `ReportsPage` (default + named export) is built, typechecked, and fully tested standalone via `MemoryRouter`. 05-12 replaces the `<Placeholder screen="reports">` in `routes.tsx` with `<ReportsPage />` under the `/trips/:tripId/*` trip-context layout (no change needed here).
- **Phase 5 is one plan from complete** (this was plan 11 of 12; only 05-12 router-wiring remains).
- No blockers.

## Self-Check: PASSED

- All 6 created files exist on disk (verified).
- Both task commits found in git log (`b032082`, `448c2f4`).
- Plan `<verification>` re-confirmed green: `reportScale.test.ts` + `ReportsPage.test.tsx` 21/21; full Vitest **266/266 (26 files)**; `tsc -b --noEmit` exit 0; `npm run build` exit 0. No `reduce(`/money sum in any reports source; no `scrollIntoView` (only a "Never scrollIntoView" comment). No backend/domain/Python-tests files or `routes.tsx` touched.

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
