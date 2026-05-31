---
phase: 06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate
reviewed: 2026-06-01T00:00:00Z
depth: deep
files_reviewed: 21
files_reviewed_list:
  - backend/apps/expenses/serializers.py
  - backend/apps/expenses/services.py
  - backend/apps/expenses/urls.py
  - backend/apps/expenses/views.py
  - domain/orchestrators.py
  - domain/types.py
  - frontend/src/api/dto.test.ts
  - frontend/src/api/dto.ts
  - frontend/src/api/expenses.ts
  - frontend/src/api/queryKeys.ts
  - frontend/src/api/trips.ts
  - frontend/src/features/add-expense/AddExpensePage.tsx
  - frontend/src/features/expense-detail/ExpenseDetailPage.test.tsx
  - frontend/src/features/expense-detail/ExpenseDetailPage.tsx
  - frontend/src/features/history/HistoryPage.test.tsx
  - frontend/src/features/history/HistoryPage.tsx
  - frontend/src/test/fixtures/greek-trip.ts
  - frontend/src/test/handlers.ts
  - tests/backend/test_categories_api.py
  - tests/backend/test_expenses_services.py
  - tests/domain/test_properties.py
findings:
  critical: 3
  warning: 5
  info: 3
  total: 11
status: issues_found
fix_status: fixed
fixed_at: 2026-06-01T00:00:00Z
fix_scope: critical_warning
dispositions:
  CR-01: fixed          # commit 84973fe — parse create/edit via ExpenseDetail
  CR-02: fixed          # commit cf95f6c — select_related(category) one-pass
  CR-03: fixed          # commit ef39f50 — float-free integer-string fmt
  WR-01: fixed          # commit 84973fe — schema-strip regression tests
  WR-02: fixed          # commit cf95f6c — order_by(-id) deterministic active receipt
  WR-03: deferred       # Phase-5 HIST-01 settlements pagination — out of Phase-6 scope (tech-debt)
  WR-04: fixed          # commit ef39f50 — gate submit on authoritative categories
  WR-05: fixed          # commit cf95f6c — single pass (merged with CR-02)
  IN-01: skipped        # info-tier, out of fix scope (annotation-only)
  IN-02: resolved_by_cr-01  # info-tier — CR-01 fix makes the MSW handler correct
  IN-03: skipped        # info-tier, out of fix scope (shared-util refactor)
---

# Phase 6: Code Review Report

**Reviewed:** 2026-06-01T00:00:00Z
**Depth:** deep
**Files Reviewed:** 21
**Status:** issues_found

## Summary

Phase 6 closes the HIST-02/RCPT-02/EXP-01/EXP-03 v1 gaps: enriched expense detail
(`participations`/`payments`/`alcohol_lines`/`receipt` + `food_component`/`alcohol_component`
nested in `breakdown`), the live `GET /api/categories/?trip=` endpoint, and the frontend
wiring that consumes these. The money discipline, domain purity, and IDOR spine are broadly
correct. Three critical defects were found requiring fixes before shipping.

The most serious issues are:

1. **CREATE/EDIT routes silently strip the enriched payload** — `createExpense` and
   `editExpense` parse the response through `ExpenseResult` (the pre-phase schema), which
   lacks `participations`, `payments`, `alcohol_lines`, `receipt`, and the
   `food_component`/`alcohol_component` breakdown fields. Since zod strips unknown keys by
   default, the enriched data the backend now emits is silently discarded at the API boundary
   for every new expense creation and edit. Callers receive a structurally incomplete object
   typed as `ExpenseResultT`, but the data that would populate the detail screen is gone.

2. **N+1 query on `expense.category.name`** in `compute_trip_reports` — every iteration of
   the active expenses loop issues an additional SQL query to fetch `category.name` without a
   `select_related`.

3. **Float arithmetic in the `fmt()` display function in `AddExpensePage`** — the tally
   display converts integer minor units to a display value via `Math.abs(minor) / 10 **
   minorUnits`, which uses JS float division. The CLAUDE.md prohibition applies to the money
   path; this is a display-only function whose result is passed to `Intl.NumberFormat` via
   `formatParts`, but it violates the "never `float`" rule and may produce a fractional
   display value for large amounts that doesn't round-trip cleanly.

---

## Fix Disposition (2026-06-01)

Fix scope: **Critical + Warning** (Info findings annotated only). All 3 Critical and 4 of 5
Warning findings fixed; WR-03 deferred as out-of-Phase-6-scope. Each fix verified (re-read +
syntax/type check) and committed atomically; suites re-run green.

| Finding | Disposition | Commit | Note |
|---------|-------------|--------|------|
| CR-01 | **fixed** | `84973fe` | `createExpense`/`editExpense` parse via `ExpenseDetail`; enriched keys survive. |
| CR-02 | **fixed** | `cf95f6c` | `select_related("category")` kills the `category.name` N+1 (merged with WR-05). |
| CR-03 | **fixed** | `ef39f50` | `fmt()` builds the decimal string from integer minor units — no IEEE-754. |
| WR-01 | **fixed** | `84973fe` | Regression tests (dto.test.ts strip-doc + new expenses.test.ts) guard CR-01. |
| WR-02 | **fixed** | `cf95f6c` | `order_by("-id")` makes the active-receipt pick deterministic. |
| WR-03 | **deferred** | — | Settlements first-page-only is a **Phase-5 HIST-01** concern, not Phase-6 scope. Tracked as tech-debt (see note below). |
| WR-04 | **fixed** | `ef39f50` | Submit gated on authoritative categories; seeded-fallback id can never be sent. |
| WR-05 | **fixed** | `cf95f6c` | Two `trip.expenses.all()` scans collapsed into one pass. |
| IN-01 | annotation-only (info) | — | Out of fix scope; `ExpenseResult` is now de-facto the documented narrow view (CR-01 fix). |
| IN-02 | resolved by CR-01 (info) | — | The MSW `POST` handler already serves `tavernaDetail`; correct once CR-01 parses via `ExpenseDetail`. |
| IN-03 | annotation-only (info) | — | Out of fix scope; `categoryResolver` duplication left for a future shared-util refactor. |

**WR-03 deferral rationale:** the history page consuming only the first page of the
cursor-paginated settlements feed predates Phase 6 — it is the Phase-5 HIST-01 settlements
feed, untouched by the Phase-6 detail-enrichment/categories work. Fixing it (a
`useInfiniteQuery` for settlements or a documented affordance) is a Phase-5-scoped change and
is recorded here as tracked tech-debt rather than fixed under Phase 6. The existing `?? []`
fallback is correct (no crash); the gap is only that settlements beyond the first page are not
shown. Verification (the per-fix money/logic verification this run performed) did NOT modify
`HistoryPage.tsx`.

---

## Critical Issues

### CR-01: `createExpense` and `editExpense` parse enriched response through the old narrow `ExpenseResult` schema — silently strips enriched fields

> **Disposition: FIXED** (commit `84973fe`) — both wrappers now `ExpenseDetail.parse(res.data)` and return `ExpenseDetailT`; unused `ExpenseResult`/`ExpenseResultT` imports dropped. Guarded by WR-01 regression tests.

**File:** `frontend/src/api/expenses.ts:70`, `frontend/src/api/expenses.ts:97`

**Issue:** The backend now emits the full enriched `_serialize_expense_result` shape for
ALL expense writes (create, edit, idempotency replay) — including `participations`,
`payments`, `alcohol_lines`, `receipt`, and `breakdown.food_component` /
`breakdown.alcohol_component`. However, `createExpense` and `editExpense` still parse the
response through the pre-phase `ExpenseResult` schema (line 70, line 97), not `ExpenseDetail`.

`ExpenseResult` is a strict subset: it has only `{expense, breakdown (3 lists only), balances}`.
Zod's default behaviour is `strip` — unknown keys are silently dropped. So when a caller
receives the `ExpenseResultT` returned from `createExpense`, it holds a value that is missing
the five new top-level keys and the two new breakdown keys. Any code that immediately tries
to render the expense detail from the create response (e.g. navigating to the detail screen
before the detail query fires, or caching the create result) will render with empty
`participations`, `payments`, `alcohol_lines`, `receipt`, and no components.

The `ExpenseResult` type is also exported and used in `dto.test.ts` pass-cases, which test
the OLD shape. The test `"ExpenseResult"` pass-case uses `expenseResultFixture` — a fixture
that does NOT contain the new fields — and still passes. This is correct for backward
compatibility with callers that only need the narrow shape. The bug is that the API wrappers
for mutating operations should produce `ExpenseDetailT` to give callers the full enriched
payload.

**Fix:**
```typescript
// expenses.ts — change return types of createExpense and editExpense

export async function createExpense(
  body: ExpenseWriteBody,
  idempotencyKey: string,
): Promise<ExpenseDetailT> {
  const res = await api.post("/expenses/", body, {
    headers: { "Idempotency-Key": idempotencyKey },
  });
  return ExpenseDetail.parse(res.data);  // was: ExpenseResult.parse
}

export async function editExpense(id: number, body: ExpenseWriteBody): Promise<ExpenseDetailT> {
  const res = await api.put(`/expenses/${id}/`, body);
  return ExpenseDetail.parse(res.data);  // was: ExpenseResult.parse
}
```
The `ExpenseDetail` schema is a superset of `ExpenseResult` — it contains all 3 existing
breakdown lists and adds the new fields — so no existing caller that accessed only the
`expense`/`breakdown`/`balances` keys is broken.

---

### CR-02: N+1 query — `expense.category.name` accessed in a loop without `select_related`

> **Disposition: FIXED** (commit `cf95f6c`) — `compute_trip_reports` now iterates `trip.expenses.select_related("category").all()` (Option 1), so `category.name` costs no extra query. Fixed together with WR-05 (single pass). Returned shape and money strings unchanged.

**File:** `backend/apps/expenses/services.py:371`

**Issue:** In `compute_trip_reports`, the loop over `trip.expenses.all()` (line 367–371)
accesses `expense.category.name` on every iteration (line 371) without a `select_related`:

```python
for expense in trip.expenses.all():  # ACTIVE only (objects manager)
    category_totals[expense.category_id] = (
        category_totals.get(expense.category_id, Decimal("0")) + expense.total
    )
    category_names[expense.category_id] = expense.category.name  # <- N+1: hits DB once per expense
```

Each `expense.category` triggers a separate `SELECT` for the related `Category` row. On a
trip with 50 expenses, this is 50 additional queries on top of the initial expenses fetch.
Because `category_names` only needs unique category ids (there are at most 3 categories in
v1), the effect is bounded but the pattern is still incorrect and will degrade on any trip
with many expenses.

The same loop could build `category_totals` from `expense.category_id` (already available)
and separately fetch the category names once. More directly, `select_related("category")`
on the queryset eliminates the extra queries entirely.

**Fix:**
```python
# Option 1: select_related on the queryset (preferred, single JOIN)
for expense in trip.expenses.select_related("category").all():
    category_totals[expense.category_id] = (
        category_totals.get(expense.category_id, Decimal("0")) + expense.total
    )
    category_names[expense.category_id] = expense.category.name  # no extra query

# Option 2: separate lookup of category names (keeps the loop unchanged)
categories_map = {
    c.id: c.name
    for c in Category.objects.filter(trip=trip)
}
for expense in trip.expenses.all():
    category_totals[expense.category_id] = (
        category_totals.get(expense.category_id, Decimal("0")) + expense.total
    )
    category_names[expense.category_id] = categories_map.get(expense.category_id, "")
```

Note: `_serialize_expense_result` also calls `expense.participations.all()`,
`expense.payments.all()`, and `expense.alcohol_lines.all()` (lines 267–276) and
`expense.receipts.first()` (line 246) without prefetching — each is a separate query. On the
retrieve endpoint this is 4 extra queries per call; this is acceptable for a single-object
detail view but should be noted if `_serialize_expense_result` is ever used in a loop.

---

### CR-03: Float division in `AddExpensePage.fmt()` violates the "never float in the money path" rule

> **Disposition: FIXED** (commit `ef39f50`) — `fmt()` now builds the decimal string from the integer minor units via `String(abs).padStart(...)` + `slice` (quotient/remainder on integers), with no IEEE-754 division. Output byte-identical for valid inputs; 0-minor-unit currencies emit no trailing dot.

**File:** `frontend/src/features/add-expense/AddExpensePage.tsx:188-190`

**Issue:** The `fmt()` helper converts integer minor units to a display string via:

```typescript
const whole = Math.abs(minor) / 10 ** minorUnits;
const parts = formatParts(`${sign}${whole.toFixed(minorUnits)}`, currency || "EUR", minorUnits);
```

`Math.abs(minor) / 10 ** minorUnits` is IEEE-754 floating-point division. For `minorUnits=2`,
`minor=18640` → `whole = 186.4` (exact in this case), but for amounts like `minor=18641`
→ `whole = 186.41000000000001` in IEEE-754, and `(186.41000000000001).toFixed(2)` renders
`"186.41"` only by luck of the rounding. CLAUDE.md is explicit: "never `float`" in the
money path, and the "never float" prohibition covers display functions that round-trip through
floats.

This is a display-only function and its output is passed to `formatParts` (which calls
`Intl.NumberFormat`), so it does not affect stored values or the server. However it can
produce incorrect display strings for amounts that don't have an exact IEEE-754 binary
representation (e.g. `minor=10` with `minorUnits=2` → `0.1`, which is `0.09999...` in
binary float and `.toFixed(2)` → `"0.10"` only because toFixed rounds). For large amounts
near `Number.MAX_SAFE_INTEGER` in minor units the conversion loses precision entirely.

The correct approach uses integer string manipulation to avoid floating-point entirely.

**Fix:**
```typescript
// Replace the float division with safe integer-to-decimal string conversion:
const fmt = (minor: number) => {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  // Build "186.40" from integer 18640 and minorUnits=2 with no float arithmetic.
  const str = String(abs).padStart(minorUnits + 1, "0");
  const intPart = str.slice(0, str.length - minorUnits);
  const fracPart = str.slice(str.length - minorUnits);
  const decimal = `${sign}${intPart}.${fracPart}`;
  const parts = formatParts(decimal, currency || "EUR", minorUnits);
  return `${parts.cur}${parts.integer}${parts.fraction}`;
};
```

---

## Warnings

### WR-01: `ExpenseResult` and `ExpenseDetail` schemas diverge — `dto.test.ts` has no fail-case for receiving the OLD narrow shape from the enriched endpoint

> **Disposition: FIXED** (commit `84973fe`) — added a `dto.test.ts` block asserting `ExpenseResult.parse(tavernaDetail)` STRIPS the enriched keys (`"participations" in parsed === false`, etc.) while `ExpenseDetail` preserves them, plus a new `frontend/src/api/expenses.test.ts` that drives the real `createExpense`/`editExpense` wrappers through MSW and asserts the enriched payload round-trips. Guards CR-01.

**File:** `frontend/src/api/dto.test.ts:115-126`

**Issue:** The `ExpenseResult` pass-case in `dto.test.ts` uses `expenseResultFixture` — a
fixture that does NOT include `participations`, `payments`, `alcohol_lines`, or the two new
component fields. The test proves the old shape still parses, which is correct for
backward compatibility. However, there is no test asserting that attempting to parse the
enriched response through `ExpenseResult` silently drops the enriched fields — which is
exactly the bug in CR-01. A fail-case like:

```typescript
{
  name: "ExpenseResult parsed from enriched detail — drops enriched keys",
  // Asserts that parsing an enriched payload through the narrow schema does NOT surface
  // the enriched fields (documents the strip behaviour as intentional/known).
}
```

would make the schema split explicit and prevent a future developer from thinking
`ExpenseResult` is safe for enriched-response parsing.

**Fix:** Add a documentation test that asserts `ExpenseResult.parse(tavernaDetail)` does NOT
have `participations` on the result (i.e. `"participations" in parsed === false`), making the
intentional scope of `ExpenseResult` explicit.

---

### WR-02: `_serialize_expense_result` calls `expense.receipts.first()` — relies on manager ordering but `first()` ordering is undefined without `order_by`

> **Disposition: FIXED** (commit `cf95f6c`) — now `expense.receipts.order_by("-id").first()`: deterministic, still ACTIVE-manager only (a detached/soft-deleted receipt stays invisible → `None`). Chose `-id` (monotonic, always present, the explicit "most-recently-attached" key) over `-created_at`.

**File:** `backend/apps/expenses/services.py:246`

**Issue:**

```python
active_receipt = expense.receipts.first()
```

`first()` without an explicit `order_by` returns the first row by the DB's default ordering,
which for Django is either the model's `Meta.ordering` or an arbitrary row. If `ReceiptPhoto`
has no `Meta.ordering` defined, or if multiple active receipts exist (future multi-receipt
support), `first()` may return an arbitrary receipt. The intent is "the most recently attached
active receipt" (or any single active receipt in v1 where at most one is attached), but the
code does not encode that intent.

If `ReceiptPhoto.Meta.ordering` is not set, this query is non-deterministic under concurrent
inserts and produces a different result depending on the DB's internal ordering.

**Fix:** Use an explicit order to make the intent deterministic:
```python
active_receipt = expense.receipts.order_by("-created_at").first()
```
Or, if v1 guarantees at most one active receipt per expense, add an assertion:
```python
# v1: at most one active receipt per expense (RCPT-01 contract).
active_receipt = expense.receipts.first()
```
and open a ticket to add a `UniqueConstraint` on `(expense, status=active)` to the model.

---

### WR-03: `HistoryPage` — `settlementsQuery.data?.results` assumes paginated shape but `listSettlements` returns `SettlementPageT`; the `?? []` fallback is correct but the type is wrong

> **Disposition: DEFERRED (out of Phase-6 scope) — tracked tech-debt.** The settlements-feed first-page-only consumption is a **Phase-5 HIST-01** concern (the settlements feed predates and is untouched by Phase 6's detail-enrichment/categories work). The `?? []` fallback is correct (no crash); the only gap is settlements beyond the first page are not shown. Fixing it (a `useInfiniteQuery` for settlements, symmetric with the expenses feed, or a documented affordance) belongs to Phase-5 HIST-01, not here. `HistoryPage.tsx` was deliberately NOT modified this run.

**File:** `frontend/src/features/history/HistoryPage.tsx:160`

**Issue:**

```typescript
const settlements: SettlementT[] = settlementsQuery.data?.results ?? [];
```

`settlementsQuery.data` is typed as `SettlementPageT | undefined`. `SettlementPageT` has a
`results` field (it's `Paginated(Settlement)`), so this works at runtime. However, the
`SettlementPage` type is not imported into `HistoryPage.tsx` and the type annotation on
`settlements` (`SettlementT[]`) only holds because `settlementsQuery.data?.results` is
inferred correctly. The issue is that the history page only consumes the FIRST PAGE of
settlements — there is no pagination for settlements on the history page. If a trip has more
than `PAGE_SIZE` settlements and the cursor has a `next` value, the history view will silently
omit settlements beyond the first page with no indication to the user.

This is not a contract bug but a functional gap: the settlements feed is cursor-paginated on
the backend (`SettlementViewSet.pagination_class = LedgerCursorPagination`) but the history
page treats it as a complete list.

**Fix:** Either use `useInfiniteQuery` for settlements (symmetric with the expenses feed), or
document that the history page shows only the most recent `PAGE_SIZE` settlements and the
rest are accessible from a dedicated settlements view. At minimum add a comment:

```typescript
// NOTE: only the first page of settlements is shown; no pagination affordance for settlements.
// This is a known v1 limitation (see FOLLOW-UP for cursor support on the settlements feed).
const settlements: SettlementT[] = settlementsQuery.data?.results ?? [];
```

---

### WR-04: `SEEDED_CATEGORY_IDS` fallback in `AddExpensePage` is still a real submit path on a deep-linked form load

> **Disposition: FIXED** (commit `ef39f50`) — added a `categoriesAuthoritative` gate (live `listCategories` query succeeded OR a cached real source — setup-seed list / reports — exists). Both submit buttons `disabled` until it lifts AND the `submit()` handler short-circuits with a transient banner, so a `SEEDED_CATEGORY_IDS` guess can never reach the server on a cold deep-link. Gated at SUBMIT time (not by reseeding `categoryId` to `undefined`) to avoid reintroducing the 06-04 reseed race the author warned about. New `AddExpensePage.test.tsx` case proves a hung categories query blocks submit (zero POSTs).

**File:** `frontend/src/features/add-expense/AddExpensePage.tsx:594`

**Issue:** The comment on `SEEDED_CATEGORY_IDS` says:

> used ONLY in the brief window before that query (or the setup-seed/reports cache) resolves
> a slug, so the survey is never seeded with an undefined category id.

However, the `useReducer` lazy initializer at line 151 seeds `categoryId: categoryIds.food`
**synchronously at mount** before any query has resolved:

```typescript
const [state, dispatch] = useReducer(surveyReducer, members, (m) => {
    const init = initialSurveyState(m);
    return { ...init, date: today(), categoryId: categoryIds.food };  // categoryIds.food = 1
});
```

On a deep-link into `/trips/:tripId/expenses/new` (no prior navigation, cold cache), none of
`liveCategories`, `cachedCategories`, or `cachedReports` is populated. `resolveCategoryIds`
returns `SEEDED_CATEGORY_IDS` and `categoryIds.food = 1`. If a user is fast enough to
submit before the `listCategories` query resolves AND they are on a trip where the food
category id is NOT 1, the submission will use the wrong category id and receive a 400 from
the backend.

The `useEffect` "reseed" guard (lines 158–162) fires once `members` and `categoryIds.food`
are both available, which re-seeds the `categoryId`. But this effect depends on `members`
being non-empty — on a deep link, `persons` from `useActiveTrip` may arrive (via their own
query) AFTER the `listCategories` query resolves. The relative timing determines whether the
correct `categoryId` is in state before the user can submit.

**Fix:** Disable the submit button until `categoriesQuery.isSuccess` (or until
`categoryIds.food !== SEEDED_CATEGORY_IDS.food`) so a submission with the seeded fallback
ids is impossible for a non-first trip. Alternatively, derive `categoryIds` inside the
submit handler from the live query data (always authoritative at submit time, not at render
time).

---

### WR-05: `compute_trip_reports` iterates `trip.expenses.all()` TWICE — two full table scans

> **Disposition: FIXED** (commit `cf95f6c`) — the two loops are merged into ONE pass over `all_expenses = list(trip.expenses.select_related("category").all())` that builds `by_category` and `by_payer` from the same fetch. Also fixes CR-02 (the `select_related` eliminates the `category.name` N+1). Returned shape unchanged; `tests/backend/test_balances_reports_api.py` stays green.

**File:** `backend/apps/expenses/services.py:367-384`

**Issue:** `compute_trip_reports` has two separate `for expense in trip.expenses.all()` loops
(line 367 and line 380). Each `trip.expenses.all()` executes a separate SQL query (Django
does not cache queryset results across iterations unless `.all()` is called on the same
queryset object). On a trip with N active expenses this is 2N rows fetched instead of N.

**Fix:** Merge into a single pass or cache the queryset:

```python
all_expenses = list(trip.expenses.select_related("category").all())

# --- by_category ---
for expense in all_expenses:
    category_totals[expense.category_id] = (
        category_totals.get(expense.category_id, Decimal("0")) + expense.total
    )
    category_names[expense.category_id] = expense.category.name

# --- by_payer ---
for expense in all_expenses:
    e = _build_expense_input(expense, exponent)
    ...
```

This also incidentally fixes CR-02 (`select_related("category")` eliminates the N+1).

---

## Info

### IN-01: `ExpenseResult` schema (pre-phase) no longer matches the backend's create/edit response shape — should be deprecated or kept explicitly narrow

> **Disposition: NOT FIXED (info-tier, out of `critical_warning` fix scope).** The WR-01 regression tests added under CR-01 now explicitly document `ExpenseResult` as the deliberately-narrow view (the strip is asserted), which covers the intent; the suggested doc-comment annotation is a non-blocking nicety left for a future pass.

**File:** `frontend/src/api/dto.ts:111-122`

**Issue:** Since `_serialize_expense_result` now always emits the enriched shape (with
`participations`, `payments`, `alcohol_lines`, `receipt`, `food_component`,
`alcohol_component`), `ExpenseResult` only matches the backend response if parsed with
`strip` mode (which zod uses by default). `ExpenseResult` is no longer the "full" create
response schema — it is now a deliberately narrow view.

The schema should be annotated to document this explicitly:

```typescript
// ExpenseResult: the MINIMUM guaranteed shape of a create/edit response — the 3 breakdown
// lists + balances. The backend also emits participations/payments/alcohol_lines/receipt/
// food_component/alcohol_component (the full ExpenseDetail shape), which are stripped by
// this schema. Use ExpenseDetail.parse() when the enriched fields are needed.
export const ExpenseResult = z.object({ ... });
```

---

### IN-02: `handlers.ts` MSW `POST /api/expenses/` handler returns `tavernaDetail` with status 201 — but `createExpense` parses via `ExpenseResult`, which strips the enriched fields

> **Disposition: RESOLVED BY CR-01 (info-tier, no change needed).** The handler already serves the enriched `tavernaDetail`; with CR-01 fixed (`createExpense` parses via `ExpenseDetail`) the new `expenses.test.ts` exercises this handler and asserts the enriched fields survive — the masked path the review noted is now covered.

**File:** `frontend/src/test/handlers.ts:65`

**Issue:**

```typescript
http.post("*/api/expenses/", () => HttpResponse.json(greek.tavernaDetail, { status: 201 })),
```

The MSW handler correctly serves the enriched `tavernaDetail` fixture for the create
endpoint. However, because `createExpense` parses via `ExpenseResult` (CR-01), the test
suite silently exercises a path where the enriched fields are stripped before any test
assertion sees them. Tests that call `createExpense` and then access `participations` or
`food_component` on the result will see `undefined` rather than an error, masking the
bug. After fixing CR-01, this handler is already correct.

---

### IN-03: `categoryNameResolver` and `categoryResolver` are duplicated between `ExpenseDetailPage.tsx` and `HistoryPage.tsx`

> **Disposition: NOT FIXED (info-tier, out of `critical_warning` fix scope).** The shared-util extraction (`lib/categories.ts`) is a clean follow-up but touches two feature files for no behavioral change; left for a dedicated refactor pass.

**File:** `frontend/src/features/expense-detail/ExpenseDetailPage.tsx:317-322`, `frontend/src/features/history/HistoryPage.tsx:101-104`

**Issue:** Both files implement an identical pattern:

```typescript
// ExpenseDetailPage.tsx
function categoryNameResolver(categories: CategoryT[] | undefined): (categoryId: number) => string {
  const byId = new Map((categories ?? []).map((c) => [c.id, c.name]));
  return (categoryId) => byId.get(categoryId) ?? `#${categoryId}`;
}

// HistoryPage.tsx
function categoryResolver(categories: CategoryT[] | undefined): (categoryId: number) => string {
  const byId = new Map((categories ?? []).map((c) => [c.id, c.name]));
  return (categoryId: number) => byId.get(categoryId) ?? `#${categoryId}`;
}
```

These are byte-identical except for the function name. Both should be extracted to a shared
utility (e.g. `lib/categories.ts`) to keep them in sync.

**Fix:** Create `frontend/src/lib/categories.ts`:
```typescript
import type { CategoryT } from "../api/dto";
export function makeCategoryResolver(
  categories: CategoryT[] | undefined,
): (categoryId: number) => string {
  const byId = new Map((categories ?? []).map((c) => [c.id, c.name]));
  return (id) => byId.get(id) ?? `#${id}`;
}
```

---

_Reviewed: 2026-06-01T00:00:00Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
