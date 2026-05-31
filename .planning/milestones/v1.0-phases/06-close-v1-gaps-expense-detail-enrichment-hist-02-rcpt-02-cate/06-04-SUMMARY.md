---
phase: 06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate
plan: 04
subsystem: ui
tags: [react, zod, tanstack-query, dto, money-string, receipt, categories, hist-02, rcpt-02, exp-01, exp-03]

# Dependency graph
requires:
  - phase: 06-close-v1-gaps (Plan 06-02)
    provides: "Enriched GET /api/expenses/:id/ — breakdown.food_component/alcohol_component (strings), top-level participations[]/payments[]/alcohol_lines[], receipt = full ReceiptRead or null (the LOCKED shape this plan mirrors field-for-field)"
  - phase: 06-close-v1-gaps (Plan 06-03)
    provides: "GET /api/categories/?trip=<id> — read-only membership-scoped list of {id,name,supports_alcohol} (plain array, not paginated)"
  - phase: 05-react-web
    provides: "dto.ts zod schemas (Breakdown/ExpenseResult/ReceiptRead/Category, money as z.string()), SharesTable.BreakdownExtras + ReceiptPanel (built ahead), AddExpensePage resolveCategoryIds, HistoryPage/ExpenseDetailPage category placeholder resolvers, queryKeys factory, greek-trip MSW fixtures"
provides:
  - "dto.ts ExpenseDetail (breakdown.food_component/alcohol_component + participations/payments/alcohol_lines + full ReceiptRead receipt) — money/qty as z.string(), field names byte-identical to the 06-02 serializer (zero mismatch)"
  - "dto.ts CategoryList (z.array(Category)) + listCategories(tripId) zod-parsed wrapper (plain array) + a distinct queryKeys.categories(tripId) key"
  - "ExpenseDetailPage shows the food/alcohol components + кто ел/пил/платил (derived Pitfall-5-safe from the participation/payment ROWS) + the real receipt thumbnail (threaded from result.receipt) — ZERO client money math"
  - "AddExpensePage resolves category ids from a live listCategories query (multi-trip 400 fixed); detail + history render REAL category names (no «Категория #id»)"
affects: [v1-milestone-close, HIST-02, RCPT-02, EXP-01, EXP-03]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Enriched detail parsed through a dedicated ExpenseDetail schema at the api wrapper (getExpense) so the superset fields survive the boundary — the narrower ExpenseResult would strip them; zod still rejects a number-money payload (don't trust the wire)"
    - "Pitfall-1 reconciliation via PAGE-side mapping: ExpenseDetailPage derives ate/drank/paid from the top-level participations/payments rows ONCE and composes a SharesBreakdown, so SharesTable keeps its ate/drank/paid interface unchanged (lower-risk than renaming BreakdownExtras)"
    - "ate/drank come from the STORED participation flags, never inferred from per-individual shares (a comped €0 eater has share 0 but ate=true — Pitfall 5)"
    - "Live listCategories(tripId) query is the authoritative per-trip slug→id + id→name source; a distinct queryKeys.categories key kept separate from the opportunistic tripCategories setup-seed cache"

key-files:
  created: []
  modified:
    - "frontend/src/api/dto.ts — + BreakdownWithComponents, ExpenseDetail (+ ExpenseDetailT), CategoryList (+ CategoryListT); placed after Category/ReceiptRead to avoid a temporal-dead-zone reference"
    - "frontend/src/api/trips.ts — + listCategories(tripId) -> CategoryList.parse (plain array); + CategoryList/CategoryT imports"
    - "frontend/src/api/expenses.ts — getExpense now parses GET /api/expenses/:id/ via ExpenseDetail (was ExpenseResult)"
    - "frontend/src/api/queryKeys.ts — + categories(tripId) key (distinct from tripCategories)"
    - "frontend/src/test/fixtures/greek-trip.ts — enriched tavernaDetail to the real shape (components/participations/payments/alcohol_lines/receipt) + a categories fixture; moved receipt above tavernaDetail"
    - "frontend/src/test/handlers.ts — + GET */api/categories/ returning greek.categories"
    - "frontend/src/api/dto.test.ts — + ExpenseDetail parse-pass, number-money fail-cases, Category[] parse"
    - "frontend/src/features/expense-detail/ExpenseDetailPage.tsx — compose SharesBreakdown from the real rows; thread result.receipt; categoryNameResolver from a live listCategories map"
    - "frontend/src/features/expense-detail/ExpenseDetailPage.test.tsx — extend the no-recompute magnitude set; update €0.00 + empty-breakdown overrides to the now-mandatory enriched shape"
    - "frontend/src/features/add-expense/AddExpensePage.tsx — live listCategories query feeds resolveCategoryIds (authoritative); SEEDED_CATEGORY_IDS narrowed to a loading-state fallback"
    - "frontend/src/features/history/HistoryPage.tsx — live listCategories query; categoryResolver builds the id→name map (HistoryRow unchanged)"
    - "frontend/src/features/history/HistoryPage.test.tsx — active-expense row now renders the real name («Еда»)"

key-decisions:
  - "ExpenseDetail is a DEDICATED schema (not an ExpenseResult extension) and getExpense parses through it — the enriched fields are REQUIRED (the 06-02 serializer always emits them), so a payload missing them fails parse (don't trust the wire). The €0.00 + empty-breakdown tests were updated to send the now-mandatory enriched shape (empty arrays / null receipt / zero components) because the detail is no longer bare post-06-02."
  - "Pitfall-1 resolved via the PAGE-mapping option (RESEARCH Open-Q2): ExpenseDetailPage derives ate/drank/paid from result.participations/result.payments and composes one SharesBreakdown, so SharesTable.BreakdownExtras keeps its ate/drank/paid field names. Lower-risk than renaming the table's interface; the components are already nested in breakdown so they need no mapping."
  - "Receipt threads with ZERO adapter: the 06-02 receipt is the full ReceiptRead shape, so dto.ts ExpenseDetail.receipt = ReceiptRead.nullable() and ExpenseDetailPage passes receipt={result.receipt ?? null} straight into ReceiptPanel (whose prop was already ReceiptReadT | null)."
  - "DEVIATION from the orchestrator's 'SEEDED_CATEGORY_IDS fallback removed' wording: kept SEEDED_CATEGORY_IDS as the brief loading-state fallback (the plan's Task-3 <action> explicitly permits 'may REMAIN as a last-resort default while the query is loading'). Fully removing it would re-introduce a multi-trip race: the reseed effect is once-guarded on [members, categoryIds.food], so if persons resolve before the categories query, the survey would seed categoryId=undefined and 400 on submit. The live query is the AUTHORITATIVE override (a 2nd+ trip files under its real ids), which is the actual EXP-01/EXP-03 fix."

patterns-established:
  - "Parse-the-superset-at-the-wrapper: a dedicated detail schema (ExpenseDetail) keyed off one api function (getExpense) so a route's enriched shape survives the zod boundary while sibling callers keep the narrower schema."
  - "Page-side row→breakdown reshape: top-level input rows are mapped to the table's display shape ONCE in the page (filter participations by the ate/drank flag, map payments to {id,amount}), keeping the leaf renderer's interface stable and the mapping out of the table."

requirements-completed: [HIST-02, RCPT-02, EXP-01, EXP-03]

# Metrics
duration: 15min
completed: 2026-05-31
---

# Phase 6 Plan 04: Frontend detail/category reconcile (HIST-02/RCPT-02/EXP-01/EXP-03) Summary

**Lit up the already-built detail/category surfaces against the locked 06-02/06-03 backend shape: a dedicated `ExpenseDetail` zod schema (components + кто ел/пил/платил rows + full ReceiptRead receipt, money as strings, field names byte-identical to the serializer), a `listCategories` wrapper + distinct `categories` query key, the Pitfall-1 reconciliation done page-side so the detail shows the food/alcohol split + who-ate/drank/paid + the real receipt thumbnail with ZERO client money math, and real category names everywhere (the multi-trip 400 fixed by an authoritative live query) — full frontend suite 301/301 green, `tsc -b && vite build` clean.**

## Performance

- **Duration:** 15 min
- **Started:** 2026-05-31T20:37:23Z
- **Completed:** 2026-05-31T20:52:07Z
- **Tasks:** 3
- **Files modified:** 11 (1 also created none; all modifications)

## Accomplishments
- **Contract layer (Task 1):** added `ExpenseDetail` (breakdown `food_component`/`alcohol_component` as strings; top-level `participations[].{person,ate,drank}`, `payments[].{payer,amount}`, `alcohol_lines[].{kind,unit_price,qty}`; `receipt` = full `ReceiptRead` nullable) and `CategoryList` to `dto.ts` — every money/qty field is `z.string()`, every field name byte-identical to the 06-02 serializer (the "zero field-name mismatch" milestone property holds). Added `listCategories(tripId)` (plain-array zod parse), a distinct `queryKeys.categories(tripId)` key, the enriched `tavernaDetail` MSW fixture + a `categories` fixture + the `*/api/categories/` handler, and dto parse tests proving the enriched shape parses, a number-money component/payment FAILS parse, and `Category[]` parses.
- **Pitfall-1 reconciliation (Task 2):** `getExpense` now parses the detail through `ExpenseDetail` (so the enriched fields survive the boundary); `ExpenseDetailPage` composes one `SharesBreakdown` by deriving `ate`/`drank` from the stored participation flags (Pitfall-5-safe — never from shares) and `paid` from the payment rows, and threads `result.receipt` into `ReceiptPanel` (was `receipt={null}`). The detail now shows the food/alcohol components + кто ел/пил/платил + the receipt thumbnail from the auth-gated url, with ZERO client money math (no `.reduce(`/`+` over server amounts). `SharesTable` kept unchanged (the page-mapping option preserves its `ate`/`drank`/`paid` interface).
- **Real category names (Task 3):** `AddExpensePage` adds a live `listCategories(tripId)` query feeding the existing `resolveCategoryIds` as the AUTHORITATIVE source (a 2nd+ trip files under its real ids — the latent multi-trip 400 is fixed); `ExpenseDetailPage` + `HistoryPage` build an id→name map from the same query so the detail header and every history row show the REAL category name (fallback `#id` only for an unknown id). The bare hardcoded «Категория #id» return is gone from `ExpenseDetailPage`; `HistoryRow` needed no change (it consumes the `categoryName` prop).
- **Gates:** full frontend suite **301/301 green** (29 files; +6 dto tests, no regression — design-payload fail-parse tests still fail-parse); **`tsc -b && vite build` clean** (exit 0; 280 modules). dto money fields are all `z.string()` (zero `z.number()` on money); detail/history render real category names.

## Task Commits

Each task was committed atomically:

1. **Task 1: ExpenseDetail/CategoryList dto + listCategories + categories key + enriched fixtures/handlers + parse tests** - `7a8a643` (feat)
2. **Task 2: Pitfall-1 reconciliation — detail components + кто ел/пил/платил + real receipt** - `7243c5d` (feat)
3. **Task 3: Real category resolution — AddExpense live query + detail/history names** - `20e9708` (feat)

**Plan metadata:** committed separately (docs: complete plan — SUMMARY + STATE + ROADMAP + REQUIREMENTS).

_Note: This is a per-task `tdd="true"` plan (config `tdd_mode: false`, so the strict RED-before-GREEN halt gate is not enforced — same as the documented 06-02/06-03 precedent). Each task lands the contract change together with its proving/aligned tests: Task 1's dto tests are GREEN against the enriched fixture (a number-money case fails as required); Tasks 2 & 3 reconcile the existing component tests to the now-mandatory enriched/real-name shape and keep them green. Commits are typed `feat` because the dominant change in each is the new/widened contract + wiring, with the tests as their proof._

## Files Created/Modified
- `frontend/src/api/dto.ts` — Added `BreakdownWithComponents` (Breakdown + `food_component`/`alcohol_component` strings), `ExpenseDetail` (+ `ExpenseDetailT`), and `CategoryList` (+ `CategoryListT`). Placed AFTER `Category`/`ReceiptRead` so the schema-object construction does not reference an uninitialized binding (temporal-dead-zone safety).
- `frontend/src/api/trips.ts` — Added `listCategories(tripId): Promise<CategoryT[]>` (`api.get("/categories/", {params:{trip}})` → `CategoryList.parse`, a plain array) + the `CategoryList`/`CategoryT` imports; documented the route in the header.
- `frontend/src/api/expenses.ts` — `getExpense` now returns `ExpenseDetailT` parsed via `ExpenseDetail` (was `ExpenseResult`, which stripped the enriched fields); updated the route comment. `createExpense`/`editExpense` keep `ExpenseResult`.
- `frontend/src/api/queryKeys.ts` — Added `categories: (tripId) => ["categories", tripId]` (distinct from the kept `tripCategories` setup-seed cache); documented both.
- `frontend/src/test/fixtures/greek-trip.ts` — Enriched `tavernaDetail` to the real shape (`breakdown.food_component "132.40"`/`alcohol_component "54.00"`, `participations` all-ate/4-drank, `payments` Женя 186.40, one by-volume `alcohol_lines` 27.00×2.0000, `receipt`); added a `categories` fixture (`Еда`/`Магазин`/`Экскурсии`, food `supports_alcohol`); moved the `receipt` block ABOVE `tavernaDetail` (it embeds it). Re-typed `tavernaDetail` as `ExpenseDetailT`.
- `frontend/src/test/handlers.ts` — Added `http.get("*/api/categories/", () => HttpResponse.json(greek.categories))`.
- `frontend/src/api/dto.test.ts` — Added a describe block: `ExpenseDetail.parse(greek.tavernaDetail)` passes; the nested components/amount/unit_price/qty are strings + receipt is the full shape; a NUMBER `food_component` and a NUMBER payment amount both fail `.safeParse`; receipt may be null; `z.array(Category).parse(greek.categories)` passes.
- `frontend/src/features/expense-detail/ExpenseDetailPage.tsx` — Compose `SharesBreakdown` from `result.breakdown` + derived `ate`/`drank` (from participation flags) + `paid` (from payment rows); thread `receipt={result.receipt ?? null}`; added a `listCategories(tripId)` query + `categoryNameResolver` (id→name map, `#id` fallback) wired into the header via a `categoryNameOf` prop on `DetailBody`. Replaced the old `resolveCategoryName`.
- `frontend/src/features/expense-detail/ExpenseDetailPage.test.tsx` — Extended `TAVERNA_MAGNITUDES` with the server component/payment strings (132/54/00/186/40); updated the €0.00 and empty-breakdown handler overrides to the now-mandatory enriched shape (empty arrays / null receipt / "0.00" components); renamed the bare-row describe to "empty-breakdown graceful degradation".
- `frontend/src/features/add-expense/AddExpensePage.tsx` — Added a live `listCategories(tripId)` query (`queryKeys.categories`); feed `liveCategories ?? cachedCategories` into `resolveCategoryIds` (live preferred). Narrowed the `SEEDED_CATEGORY_IDS` doc to a loading-state fallback.
- `frontend/src/features/history/HistoryPage.tsx` — Added a live `listCategories(tripId)` query; rebuilt `categoryResolver(categories)` from an id→name map; passed `categories` into `LedgerList`. `HistoryRow` unchanged.
- `frontend/src/features/history/HistoryPage.test.tsx` — The active-expense-row link test now finds the real name «Еда» (food id 1) instead of «Категория #1».

## Decisions Made
- **`ExpenseDetail` is a dedicated, REQUIRED-field schema parsed at `getExpense`.** The 06-02 serializer always emits the components + rows + receipt, so they are required; a payload missing them fails parse ("don't trust the wire"). The previously-transitional "bare row" / FOLLOW-UP-1 graceful-degradation tests were updated to send the now-mandatory enriched shape (empty arrays / null receipt / zero components for a degenerate expense) — the detail is no longer bare.
- **Pitfall-1 via page-side mapping (RESEARCH Open-Q2).** Deriving `ate`/`drank`/`paid` from the rows in the page and composing one `SharesBreakdown` keeps `SharesTable`'s interface stable (the recommended lower-risk path); the components are already nested in `breakdown` so they need no mapping. `ate`/`drank` read the stored participation flags, never the shares (Pitfall 5).
- **Receipt threads with zero adapter.** The full `ReceiptRead` 06-02 shape lets `dto.ts` reuse `ReceiptRead.nullable()` and the page pass `result.receipt` straight into `ReceiptPanel` (prop already `ReceiptReadT | null`).
- **Live categories query is authoritative; `SEEDED_CATEGORY_IDS` retained as a loading fallback** (see Deviations).

## Deviations from Plan

### Auto-fixed / Decision-level deviations

**1. [Rule 3 / Plan-permitted] Kept `SEEDED_CATEGORY_IDS` as a loading-state fallback (orchestrator wording said "removed")**
- **Found during:** Task 3 (AddExpensePage live category query)
- **Issue:** The orchestrator `<success_criteria>` / `<local_dev_reality>` said "SEEDED_CATEGORY_IDS fallback removed", but the PLAN.md Task-3 `<action>` explicitly says it "may REMAIN as a last-resort default while the query is loading". Fully removing it re-introduces a multi-trip race: the reseed effect is once-guarded on `[members, categoryIds.food]`, so if the persons query resolves before the categories query, the survey would seed `categoryId = undefined` and 400 on submit — the exact failure class this phase exists to fix.
- **Fix:** Made the live `listCategories` query the AUTHORITATIVE source (a 2nd+ trip files under its real ids — the actual EXP-01/EXP-03 fix), and KEPT `SEEDED_CATEGORY_IDS` only as the brief loading-state default (doc narrowed to say so). The live query always overrides per-slug once it lands.
- **Files modified:** frontend/src/features/add-expense/AddExpensePage.tsx
- **Verification:** AddExpensePage tests 5/5 green (happy submit posts the real body; the resolved food id is 1 from the live query); `tsc -b && vite build` clean.
- **Committed in:** `20e9708` (Task 3 commit)

**2. [Rule 1 - adjacent test reconciliation] Updated component tests for the now-mandatory enriched shape + real category names**
- **Found during:** Tasks 2 & 3
- **Issue:** Pre-existing tests encoded the transitional "bare detail" reality (FOLLOW-UP-1) and the «Категория #id» placeholder, both of which 06-02/06-03 closed. With `getExpense` parsing `ExpenseDetail` (required fields) and the live categories query, those tests would otherwise fail.
- **Fix:** Extended `TAVERNA_MAGNITUDES` with the legitimately-served component/payment magnitudes (still SERVER strings — the no-recompute intent is preserved); updated the €0.00 + empty-breakdown MSW overrides to the enriched-but-empty shape; switched the history active-row assertion to the real name «Еда».
- **Files modified:** frontend/src/features/expense-detail/ExpenseDetailPage.test.tsx, frontend/src/features/history/HistoryPage.test.tsx
- **Verification:** ExpenseDetailPage 6/6 + HistoryPage 4/4 green; full suite 301/301.
- **Committed in:** `7243c5d` (Task 2), `20e9708` (Task 3)

---

**Total deviations:** 2 (1 plan-permitted decision that avoids a regression, 1 adjacent-test reconciliation driven by the 06-02/06-03 contract change)
**Impact on plan:** No scope creep. The live query IS the EXP-01/EXP-03 fix; retaining the seeded fallback prevents a new multi-trip 400. The test edits track the now-locked backend shape. No source stub introduced.

## Issues Encountered
- **Temporal-dead-zone ordering (fixtures + dto):** `tavernaDetail` embeds the `receipt` object and `ExpenseDetail` references `ReceiptRead`/`Category`; both are module-level `const`s evaluated top-to-bottom. Moved the `receipt` fixture above `tavernaDetail` and placed `ExpenseDetail`/`CategoryList` after `ReceiptRead`/`Category` in `dto.ts` so no schema-object construction reads an uninitialized binding. Verified by the green import (a TDZ would crash at module load).
- **No-recompute magnitude guard coupling:** enriching `tavernaDetail` made the detail render the food/alcohol components + the payer's fronted amount via the always-on MSW path, so the screen-level `TAVERNA_MAGNITUDES` guard needed the new SERVER magnitudes added (it asserts no money chunk is OUTSIDE the served set — the SPA derives nothing). Added 132/54/00.
- **Git LF→CRLF warnings** on the Windows host when staging (benign, not errors), as in prior plans.

## Stale-comment note (non-blocking)
`SharesTable.tsx` was intentionally NOT modified (the page-mapping option keeps its interface), so two of its comments ("the live backend currently returns only the bare row on GET-detail" / "does not yet serialize the food/alcohol split") are now OUTDATED post-06-02. They are comments only — the `EmptySection` graceful-empty path they describe remains a legitimate render for a degenerate/empty expense (e.g. a €0.00 row), so behavior is correct. A future touch of `SharesTable` should refresh that prose.

## Known Stubs
None. No hardcoded empty data flows to the UI; the `EmptySection` placeholder in `SharesTable` is a real graceful-empty render (shown only when a breakdown list is genuinely empty), not a stub. `SEEDED_CATEGORY_IDS` is a documented loading-state fallback overridden by the live query (not a stub). The `placeholder="0.00"` is a standard HTML input attribute.

## Threat Flags
None. No new network endpoint, auth path, file-access pattern, or schema change at a trust boundary was introduced. The plan's `<threat_model>` mitigations hold: money/qty dto fields are `z.string()` (a JSON-number payload fails parse — T-06-12, proven by the dto fail-cases); dto field names are byte-identical to the serializer (T-06-13); `SharesTable`/`ExpenseDetailPage` do zero money arithmetic (T-06-14, `.reduce(` grep == 0); category ids come from the membership-scoped `listCategories` endpoint, none fabricated (T-06-15); no package installs (T-06-SC).

## User Setup Required
None - no external service configuration required. This plan is frontend-only: no new dependencies, no migrations, no env/config changes. Local verification runs on the existing Vitest + Vite toolchain (PowerShell `npm --prefix frontend run test` / `run build`).

## Next Phase Readiness
- The frontend half of HIST-02 / RCPT-02 / EXP-01 / EXP-03 is done and observable end-to-end against the locked backend shape: the expense detail shows the full breakdown (components + кто ел/пил/платил), the receipt persists on the detail surface on reload, and real category names render in the add-expense resolver + detail header + history rows. Money stays strings; the SPA does zero money math.
- This closes the gap-closure work of Phase 6 (06-02 backend detail enrichment + 06-03 categories endpoint + 06-04 frontend reconcile, all complete). MEMBER-02's registered-user-invite clause remains the lone known-partial, deferred to backlog (a consented invite/link-token endpoint).
- No blockers. Remaining program work is the milestone-close / cleanup pass and the deferred HUMAN-UAT items (live-API + Docker smoke).

## Self-Check: PASSED

- FOUND: `.planning/phases/06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate/06-04-SUMMARY.md`
- FOUND: `frontend/src/api/dto.ts`, `frontend/src/api/trips.ts`, `frontend/src/api/expenses.ts`, `frontend/src/api/queryKeys.ts`, `frontend/src/test/fixtures/greek-trip.ts`, `frontend/src/test/handlers.ts`, `frontend/src/api/dto.test.ts`, `frontend/src/features/expense-detail/ExpenseDetailPage.tsx`, `frontend/src/features/add-expense/AddExpensePage.tsx`, `frontend/src/features/history/HistoryPage.tsx`
- FOUND: commit `7a8a643` (Task 1, feat), commit `7243c5d` (Task 2, feat), commit `20e9708` (Task 3, feat)
- Gates: full frontend suite 301/301 green (29 files); `tsc -b && vite build` exit 0 (280 modules); dto money/qty fields all `z.string()` (zero `z.number()` on money); ExpenseDetail field names byte-identical to the 06-02 serializer; `SharesTable`/`ExpenseDetailPage` `.reduce(` == 0; ExpenseDetailPage «Категория #» literal == 0; `listCategories` wired in AddExpense/Detail/History.

---
*Phase: 06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate*
*Completed: 2026-05-31*
