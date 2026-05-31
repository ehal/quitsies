---
phase: 06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate
verified: 2026-06-01T01:10:00Z
status: passed
score: 16/16 must-haves verified
overrides_applied: 0
---

# Phase 6: Close v1 Gaps Verification Report

**Phase Goal:** Close the three v1.0 milestone-audit gaps end-to-end — (1) HIST-02: `GET /api/expenses/:id/` returns the full breakdown (who ate/drank/paid, food/alcohol split, per-payer shares); (2) RCPT-02: a previously-attached receipt is visible on the expense-detail response (survives reload); (3) EXP-01/EXP-03: a `GET /api/categories/?trip=` endpoint lets the SPA resolve real per-trip category ids/names (killing the SEEDED_CATEGORY_IDS multi-trip 400 and the «Категория #id» placeholder). Plus a docs reconciliation of REQUIREMENTS.md.
**Verified:** 2026-06-01T01:10:00Z
**Status:** passed
**Re-verification:** No — initial verification

---

## Goal Achievement

### Observable Truths

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | `ExpenseBreakdown` carries `food_component` + `alcohol_component` as integer minor units | VERIFIED | `domain/types.py:154-155` — `food_component: int = 0` and `alcohol_component: int = 0` in the frozen `@dataclass(frozen=True, slots=True)` DTO |
| 2 | `food_component + alcohol_component == total_minor` exactly for every valid input (INV-2) | VERIFIED | `domain/orchestrators.py:91-92` — `alcohol_component = _resolve_alcohol_component(e)` + `food_component = e.total_minor - alcohol_component`; property test `test_breakdown_surfaces_components_exactly` in `tests/domain/test_properties.py` asserts exact equality and the sum invariant; 238 domain tests pass |
| 3 | `split_expense` signature and behavior are byte-identical | VERIFIED | `domain/orchestrators.py:26` imports `split_expense` alongside `_resolve_alcohol_component`; all 238 engine tests pass including the existing `test_split.py` suite |
| 4 | `domain/` stays Django-free and float-free (purity gates green) | VERIFIED | Import-linter: `domain purity KEPT`, `only expenses.services imports the engine KEPT` — 2 contracts kept, 0 broken. Domain coverage 100% (237 statements, 0 missing) |
| 5 | `GET /api/expenses/:id/` returns `breakdown.food_component` + `breakdown.alcohol_component` as decimal STRINGS | VERIFIED | `backend/apps/expenses/services.py:264-265` — `str(from_minor(breakdown.food_component, exponent))` and `str(from_minor(breakdown.alcohol_component, exponent))` nested inside the `breakdown` dict |
| 6 | The response carries `participations:[{person,ate,drank}]`, `payments:[{payer,amount}]`, `alcohol_lines:[{kind,unit_price,qty}]` echoed from stored ORM children (money/qty as strings) | VERIFIED | `services.py:268-279` — three list comprehensions over `expense.participations.all()`, `expense.payments.all()`, `expense.alcohol_lines.all()`; amounts via `str(pay.amount)` and `str(ln.unit_price)`/`str(ln.qty)` |
| 7 | The response carries `receipt` = the full ReceiptRead shape for the ACTIVE receipt, or null; null at create, present after attach, null after detach | VERIFIED | `services.py:249` — `expense.receipts.order_by("-id").first()` (WR-02 deterministic); `services.py:281` — `ReceiptReadSerializer(active_receipt).data if active_receipt else None`; service test `test_detail_carries_components_rows_and_receipt` proves null→present→null lifecycle (22 backend tests pass) |
| 8 | `GET /api/categories/?trip=<id>` returns the trip's categories as `{id,name,supports_alcohol}` for a member | VERIFIED | `CategorySerializer` at `serializers.py:432-450` with explicit `fields = ["id","name","supports_alcohol"]` + `read_only_fields = fields`; `CategoryViewSet` at `views.py:522-560`; registered at `urls.py:37`; `test_member_sees_categories_with_explicit_fields` passes |
| 9 | A non-member, missing `?trip=`, and foreign trip each return `[]` (list-IDOR closed) | VERIFIED | `views.py:554-557` — `if not trip_id: return Category.objects.none()` + `filter(trip_id=trip_id, trip__memberships__user=self.request.user).distinct()`; three passing tests in `test_categories_api.py` |
| 10 | POST/PUT/PATCH/DELETE to `/api/categories/` return 405 (read-only) | VERIFIED | `ReadOnlyModelViewSet` auto-routes only list/retrieve; `test_write_is_405` passes |
| 11 | An unauthenticated request returns 401 | VERIFIED | `permission_classes = [IsAuthenticated, IsTripMember]`; `test_unauthenticated_is_401` passes |
| 12 | `dto.ts` `ExpenseDetail` parses the enriched shape with money as `z.string()` — zero field-name mismatch | VERIFIED | `dto.ts:198-230` — `ExpenseDetail` with `BreakdownWithComponents` (food_component/alcohol_component as `z.string()`), `participations`, `payments`, `alcohol_lines` with byte-identical field names to the serializer, `receipt: ReceiptRead.nullable()`; no `z.number()` on money fields |
| 13 | `createExpense`/`editExpense` parse the enriched response through `ExpenseDetail` (CR-01 fixed) | VERIFIED | `expenses.ts:74,95,105` — all three call sites return `ExpenseDetail.parse(res.data)` and `ExpenseDetailT`; `ExpenseResult` no longer used for mutating endpoints |
| 14 | `ExpenseDetailPage` threads the real receipt into `ReceiptPanel` and shows food/alcohol + кто ел/пил/платил; SPA does ZERO money math | VERIFIED | `ExpenseDetailPage.tsx:294` — `receipt={result.receipt ?? null}` (not `receipt={null}`); `ExpenseDetailPage.tsx:206-208` — participations/payments derived Pitfall-5-safe; `SharesTable.tsx` has zero `.reduce(` calls; 306 frontend tests pass |
| 15 | `AddExpensePage` resolves category ids from a live `listCategories(tripId)` query; detail + history show real category names (no «Категория #id» literal) | VERIFIED | `AddExpensePage.tsx:32,136-137` — `listCategories` imported + `queryKeys.categories(tripId)` query wired; `ExpenseDetailPage.tsx` grep for `«Категория #»` literal returns 0; `HistoryPage.tsx:34,136` — `listCategories` + `categoryResolver` from id→name map; `categoriesAuthoritative` gate blocks submit until live query resolves (WR-04) |
| 16 | REQUIREMENTS.md records HIST-02/RCPT-02 as closed in Phase 6, EXP-01/EXP-03 as hardened in Phase 6; MEMBER-02 stays `[~]` Partial; 40-total coverage math unchanged | VERIFIED | REQUIREMENTS.md lines 135/137/154/161/173/177 — all four requirements annotated; MEMBER-02 lines 27/132 still `[~]` Partial; `v1 requirements: 40 total`, `Mapped to phases: 40`, `Unmapped: 0` intact |

**Score:** 16/16 truths verified

---

### Required Artifacts

| Artifact | Expected | Status | Details |
|----------|----------|--------|---------|
| `domain/types.py` | `ExpenseBreakdown` extended with `food_component` + `alcohol_component` int fields | VERIFIED | Lines 154-155: `food_component: int = 0` and `alcohol_component: int = 0` in the frozen slotted dataclass |
| `domain/orchestrators.py` | `compute_expense_breakdown` populates the 2 new component fields via `_resolve_alcohol_component` | VERIFIED | Lines 26 (import), 91-98 (re-resolve + construction); pattern `_resolve_alcohol_component` grep returns 2 occurrences |
| `tests/domain/test_properties.py` | Hypothesis property asserting components exact-equality + food+alcohol==total | VERIFIED | `def test_breakdown_surfaces_components_exactly` present; passes in the 238-test suite |
| `backend/apps/expenses/services.py` | `_serialize_expense_result` enriched with components + input rows + receipt | VERIFIED | Lines 249/264-265/268-281 — all enrichment present; no `/media/` path; no `float(`; `order_by("-id")` deterministic |
| `tests/backend/test_expenses_services.py` | Enriched-detail assertions (strings + rows + receipt null→present→null) | VERIFIED | `def test_detail_carries_components_rows_and_receipt` present and passing (22 tests total) |
| `backend/apps/expenses/serializers.py` | `CategorySerializer` with explicit fields `[id,name,supports_alcohol]` | VERIFIED | Lines 432-450: `class CategorySerializer`, explicit fields, `read_only_fields = fields`; no `__all__` |
| `backend/apps/expenses/views.py` | `CategoryViewSet` (ReadOnlyModelViewSet) scoped by `?trip=` AND membership | VERIFIED | Lines 522-557: `class CategoryViewSet(TripScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet)` with full `get_queryset` IDOR guard |
| `backend/apps/expenses/urls.py` | `categories` route on the flat DefaultRouter; receipt routes untouched | VERIFIED | Line 37: `router.register("categories", CategoryViewSet, basename="category")`; `name="receipt-detail"` still present |
| `tests/backend/test_categories_api.py` | 6 IDOR + read-only + fields endpoint tests (sqlite-fast, unmarked) | VERIFIED | `grep -c "def test_"` = 6; no `pytest.mark.postgres`; all 6 pass |
| `frontend/src/api/dto.ts` | `ExpenseDetail` + `CategoryList` zod schemas (money as strings) | VERIFIED | Lines 179/198-230: `CategoryList`, `BreakdownWithComponents`, `ExpenseDetail` all present; money fields all `z.string()` |
| `frontend/src/api/trips.ts` | `listCategories(tripId)` wrapper (zod-parsed plain array) | VERIFIED | Line 71-73: `export async function listCategories(tripId: number)` calling `/categories/` → `CategoryList.parse` |
| `frontend/src/api/queryKeys.ts` | Distinct `categories(tripId)` query key | VERIFIED | Line 33: `categories: (tripId: number) => ["categories", tripId] as const`; `tripCategories` still present |
| `frontend/src/features/expense-detail/SharesTable.tsx` | `BreakdownExtras` with `food_component` + ate/drank/paid; zero `.reduce(` | VERIFIED | Lines 40/83/95: `food_component?: string` present; `typeof breakdown.food_component === "string"` guard; zero `.reduce(` matches |
| `.planning/REQUIREMENTS.md` | Reconciled traceability with Phase 6 annotations | VERIFIED | All four requirement rows annotated; Phase 6 coverage sub-note added; MEMBER-02 unchanged |

---

### Key Link Verification

| From | To | Via | Status | Details |
|------|----|-----|--------|---------|
| `domain/orchestrators.py` | `domain/split.py::_resolve_alcohol_component` | `from domain.split import _resolve_alcohol_component, split_expense` | WIRED | Line 26: import confirmed; line 91: called |
| `services.py::_serialize_expense_result` | `expense.receipts (ACTIVE-only)` | `expense.receipts.order_by("-id").first()` | WIRED | Line 249: confirmed; WR-02 deterministic ordering applied |
| `services.py::_serialize_expense_result` | `breakdown.food_component / alcohol_component` | `str(from_minor(breakdown.food_component, exponent))` | WIRED | Lines 264-265: confirmed |
| `views.py::CategoryViewSet.get_queryset` | `apps.trips.models.Category` | `filter(trip_id=..., trip__memberships__user=request.user).distinct()` | WIRED | Lines 557-559: confirmed; pattern `trip__memberships__user` present |
| `urls.py` | `CategoryViewSet` | `router.register("categories", ...)` | WIRED | Line 37: confirmed |
| `frontend/src/api/trips.ts::listCategories` | `GET /api/categories/?trip=` | `api.get("/categories/", { params: { trip: tripId } })` | WIRED | Lines 71-73: confirmed |
| `ExpenseDetailPage.tsx` | `ReceiptPanel` | `receipt={result.receipt ?? null}` | WIRED | Line 294: confirmed; old `receipt={null}` grep returns 0 |
| `AddExpensePage.tsx` | `listCategories(tripId)` | `useQuery(queryKeys.categories(tripId), ...)` | WIRED | Lines 136-137: confirmed |

---

### Data-Flow Trace (Level 4)

| Artifact | Data Variable | Source | Produces Real Data | Status |
|----------|---------------|--------|--------------------|--------|
| `services.py::_serialize_expense_result` | `breakdown.food_component` | `compute_expense_breakdown(e, overlay)` → `_resolve_alcohol_component(e)` → engine integer | Yes — pure domain engine computation, not static | FLOWING |
| `services.py::_serialize_expense_result` | `participations` | `expense.participations.all()` → ORM query against stored `Participation` rows | Yes — DB children | FLOWING |
| `services.py::_serialize_expense_result` | `receipt` | `expense.receipts.order_by("-id").first()` → `ReceiptReadSerializer(...).data` | Yes — active DB row or null | FLOWING |
| `CategoryViewSet.get_queryset` | Category list | `Category.objects.filter(trip_id=trip_id, trip__memberships__user=...).distinct()` | Yes — membership-scoped DB query | FLOWING |
| `ExpenseDetailPage.tsx` | `result.receipt` | `getExpense(id)` → `ExpenseDetail.parse` → `receipt` field from server | Yes — threads the real ReceiptRead | FLOWING |
| `AddExpensePage.tsx` | `liveCategories` | `listCategories(tripId)` → `/api/categories/?trip=` → `CategoryList.parse` | Yes — live per-trip DB query; SEEDED fallback is loading-state only, overridden once query resolves | FLOWING |

---

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Domain engine — `food_component + alcohol_component == total_minor` for all generated inputs | `python -m pytest tests/domain --tb=no` | 238 passed | PASS |
| Backend categories endpoint — member sees 6-test IDOR/405/401 matrix | `python -m pytest tests/backend/test_categories_api.py -v` | 22 passed (6 categories + 16 services) | PASS |
| Backend service enrichment — components-as-strings + receipt lifecycle | `python -m pytest tests/backend/test_expenses_services.py -v` | 22 passed | PASS |
| Import-linter both contracts | `python -c "...; from importlinter.cli import lint_imports; sys.exit(lint_imports())"` | 2 kept, 0 broken | PASS |
| Domain coverage 100% | `python -m pytest tests/domain --cov=domain` | 100.00% (237 statements, 0 missing) | PASS |
| Frontend suite — all dto/component/feature tests | `npm --prefix frontend run test` | 306 passed (30 files) | PASS |
| Frontend TypeScript + production build | `npm --prefix frontend run build` | Exit 0, 280 modules, `tsc -b` clean | PASS |

---

### Probe Execution

No `probe-*.sh` scripts declared for Phase 6. All verification is via pytest/vitest/import-linter.

---

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
|-------------|------------|-------------|--------|----------|
| HIST-02 | Plans 01, 02, 04 | Full breakdown (food/alcohol split + who-ate/drank/paid) visible on expense detail | SATISFIED | Engine fields (Plan 01), service enrichment (Plan 02), frontend rendering (Plan 04); all three layers confirmed in code |
| RCPT-02 | Plans 02, 04 | Receipt visible on expense-detail response (survives reload) | SATISFIED | `expense.receipts.order_by("-id").first()` → `ReceiptReadSerializer` in service; `result.receipt ?? null` threaded into `ReceiptPanel` |
| EXP-01 | Plans 03, 04 | Category id defect hardened — cross-trip 400 eliminated | SATISFIED | `CategoryViewSet` scoped by `?trip=` + membership; `listCategories` live query is authoritative; `categoriesAuthoritative` submit gate prevents any seeded-id submission |
| EXP-03 | Plans 03, 04 | Real per-trip category names (no «Категория #id» placeholder) | SATISFIED | `CategorySerializer` returns real names; `ExpenseDetailPage` + `HistoryPage` build id→name maps from `listCategories`; hardcoded `«Категория #id»` literal removed from `ExpenseDetailPage` |

---

### Anti-Patterns Found

| File | Line | Pattern | Severity | Impact |
|------|------|---------|----------|--------|
| `frontend/src/features/expense-detail/SharesTable.tsx` | 115 | Stale comment: "The live backend does not yet serialize the food/alcohol split" | Info | Comment only — the `EmptySection` it guards is the correct graceful-degradation path for degenerate/empty expenses; behavior is correct. Flagged in SUMMARY 06-04 as non-blocking. No action required. |

No TBD/FIXME/XXX markers found in any Phase-6-modified file. No float in the service money path. No hand-built `/media/` path. No `z.number()` on money fields in `ExpenseDetail`. No `.reduce(` in `SharesTable`.

---

### Human Verification Required

None. Every Phase-6 behavior is verified by automated tests (pytest/vitest) on sqlite-fast + jsdom/MSW. The phase adds no new Docker/Postgres/operational surface. Pre-existing Docker/Postgres UAT deferrals (DEL-01, jsonb fidelity, media-volume persistence, concurrency, CSRF/400/Intl) are Phase 2-5 scope and are not re-listed here per the verification brief.

---

### Gaps Summary

No gaps. All 16 must-haves are VERIFIED, all key links are WIRED, all data flows are FLOWING, all test suites pass, and all requirements (HIST-02, RCPT-02, EXP-01, EXP-03) are SATISFIED end-to-end. The single stale comment in `SharesTable.tsx` is cosmetic/info-only (documented in the SUMMARY and confirmed non-blocking here).

WR-03 (settlements first-page-only in HistoryPage) was explicitly deferred as Phase-5 HIST-01 tech-debt in the code review and was deliberately NOT modified under Phase 6. It is not a Phase-6 gap.

---

_Verified: 2026-06-01T01:10:00Z_
_Verifier: Claude (gsd-verifier)_
