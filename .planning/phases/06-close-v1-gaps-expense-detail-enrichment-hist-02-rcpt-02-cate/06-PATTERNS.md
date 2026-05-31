# Phase 6: Close v1 gaps — expense-detail enrichment (HIST-02/RCPT-02) + categories endpoint (EXP-01/EXP-03) - Pattern Map

**Mapped:** 2026-05-31
**Files analyzed:** 12 (6 backend incl. docs, 6 frontend) + 6 test files
**Analogs found:** 12 / 12 (every change site has an in-repo, tested analog — zero net-new patterns)

> **The headline contract (do NOT regress):** the milestone audit's win is **"zero field-name mismatches"** between the DRF serializer output and the `dto.ts` zod schemas. This map's job is to keep the new serializer fields and the new dto fields **byte-identical**. The single real risk is **Pitfall 1 (shape divergence)** — the frontend `SharesTable.BreakdownExtras` and `ReceiptPanel` were built against a GUESSED shape that diverges from the locked backend shape. The "Pattern Assignments → Frontend" section below maps the EXACT current field names so the planner reconciles them field-for-field.

---

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `domain/types.py` | model (frozen DTO) | transform | `ExpenseBreakdown` (same file, L133-150) + sibling frozen DTOs | exact |
| `domain/orchestrators.py` | service (pure engine) | transform | `compute_expense_breakdown` (same file, L42-89) | exact |
| `backend/apps/expenses/services.py` | service (ORM↔engine bridge) | transform / read | `_serialize_breakdown` (L175-190) + `_serialize_expense_result` (L193-225) + `compute_trip_reports` (L287-336, child-relation reads) | exact |
| `backend/apps/expenses/serializers.py` (`CategorySerializer`) | serializer | request-response | `ExpenseReadSerializer` (L194-211) / `ReceiptReadSerializer` (L402-425) | exact |
| `backend/apps/expenses/views.py` (`CategoryViewSet`) | controller (viewset) | CRUD (read-only) | `ExpenseViewSet` IDOR spine (L101-157) + `apps/trips/views.py` `PersonViewSet` (L53-102) | exact |
| `backend/apps/expenses/urls.py` | route registration | — | `router.register("expenses"/"settlements", …)` (L31-33) | exact |
| `.planning/REQUIREMENTS.md` | docs | — | (no code analog) | n/a |
| `frontend/src/api/dto.ts` | model (zod schema) | transform | `Breakdown` (L69-88), `ExpenseResult` (L111-122), `ReceiptRead` (L160-167), `Category` (L171-175) | exact |
| `frontend/src/api/trips.ts` *(or new `api/categories.ts`)* | api wrapper | request-response | `listPersons` (`api/trips.ts` L59-62) | exact |
| `frontend/src/features/add-expense/AddExpensePage.tsx` | component | request-response | the existing cache-read at L135-140 + `resolveCategoryIds` L616-642 | exact |
| `frontend/src/features/expense-detail/{ExpenseDetailPage,SharesTable,ReceiptPanel}.tsx` | component | request-response | the live components themselves (built ahead — must be ALIGNED, not rebuilt) | **divergent (Pitfall 1)** |
| `frontend/src/features/history/{HistoryPage,HistoryRow}.tsx` | component | request-response | `categoryResolver` (`HistoryPage.tsx` L98-100) + `HistoryRow` `categoryName` prop (L45,98) | exact |
| `frontend/src/api/queryKeys.ts` | config | — | `persons`/`tripCategories` keys (L28,L34) | exact |

---

## Pattern Assignments

### `domain/types.py` — extend the frozen `ExpenseBreakdown` DTO (model, transform)

**Analog:** the existing `ExpenseBreakdown` (L133-150) — and the sibling frozen DTOs that already carry the `@dataclass(frozen=True, slots=True)` convention (`ParticipationInput` L21-31, `AlcoholLineInput` L41-55, `PayerOverlay` L81-121).

**Convention to copy** (every DTO in this module is frozen + slotted; money is integer minor units; **`float` is banned** in this module — enforced by `tests/domain/test_purity.py`):
```python
# domain/types.py L133-150 — the analog to extend
@dataclass(frozen=True, slots=True)
class ExpenseBreakdown:
    per_individual: tuple[tuple[int, int], ...]
    per_payer_charge: tuple[tuple[int, int], ...]
    per_payer_balance: tuple[tuple[int, int], ...]
```

**Pattern to add** — two `int` minor-unit fields. **With defaults** is the lower-risk choice (slots+defaults work on Py 3.11.9; keeps any direct test construction valid). They are integer minor units (NOT strings — stringification happens at the service boundary):
```python
    food_component: int = 0       # NEW — integer minor units; food = total − alcohol (INV-2)
    alcohol_component: int = 0    # NEW — integer minor units; aggregated BEFORE split (CC-47c)
```

---

### `domain/orchestrators.py` — populate the 2 new fields (service, transform)

**Analog:** the existing body of `compute_expense_breakdown` (L42-89) — note it already builds `per_individual = split_expense(e)` (L74) and then constructs `ExpenseBreakdown(...)` via the `_as_pairs` helper (L85-89).

**Import pattern** — the engine already imports from `domain.split` (L26: `from domain.split import split_expense`). Add the module-private `_resolve_alcohol_component` to that same import. **This engine→engine import is ALLOWED** — `.importlinter` `domain-purity` (Contract 1) only forbids `django`/`rest_framework` inside `domain/`; `single-engine-importer` (Contract 2) only forbids `apps.expenses.*` from reaching engine modules. Engine-internal imports are unrestricted.

**Core pattern** (recompute — Option B, the smallest blast radius; `split_expense` stays byte-identical so every existing test is untouched). The component math already exists in `domain/split.py` L149-155 (`alcohol_component = _resolve_alcohol_component(e)`; `food_component = e.total_minor - alcohol_component`) and is currently **discarded**:
```python
# domain/orchestrators.py — add after L74 (per_individual already validated by split_expense)
from domain.split import _resolve_alcohol_component, split_expense  # both engine-internal — allowed

    per_individual = split_expense(e)                  # validates + raises on bad input FIRST (unchanged)
    # ... existing per_payer_charge / paid / per_payer_balance (L75-83, unchanged) ...
    alcohol_component = _resolve_alcohol_component(e)   # re-resolve (pure; raises identically if reached)
    food_component = e.total_minor - alcohol_component  # INV-2: food + alcohol == total (exact)

    return ExpenseBreakdown(
        per_individual=_as_pairs(per_individual),
        per_payer_charge=_as_pairs(per_payer_charge),
        per_payer_balance=_as_pairs(per_payer_balance),
        food_component=food_component,         # NEW
        alcohol_component=alcohol_component,   # NEW
    )
```

**Engine guard already present** (`domain/split.py` L150-154): `ALCOHOL_EXCEEDS_TOTAL` bounds the alcohol side, so `food_component >= 0` always — the INV-2 invariant `food + alcohol == total` holds by construction.

---

### `backend/apps/expenses/services.py` — enrich `_serialize_expense_result` (service, transform/read)

**Analog (money-string template):** `_serialize_breakdown` (L175-190) — it `str(from_minor(amt, exponent))`s **every** money value. Mirror this for the new components. **Analog (child-relation reads):** `compute_trip_reports` (L287-336) and `_build_expense_input` (L121-149) both iterate `expense.participations.all()` / `expense.payments.all()` / `expense.alcohol_lines.all()` — the exact `related_name`s to echo.

**This is the SOLE engine importer** (`.importlinter` carve-out L64-65: `apps.expenses.services -> domain` is the only ignored edge). ALL money serialization lives here; the new fields arrive on `breakdown` for free (the orchestrator now populates them).

**Imports pattern** (L27-61): note `from domain import (... from_minor, ...)` is already present (L47); if emitting the minimal `{id,url}` receipt you must add `from django.urls import reverse` (NOT currently imported in services.py — `reverse` is imported in `serializers.py` L25, not here).

**Existing shape to extend** (L214-225) — additive only; zod strips unknown keys so growth is non-breaking:
```python
# backend/apps/expenses/services.py L211-225 — the analog (the SINGLE shape: create/edit/retrieve/replay)
    exponent = _exponent_for(expense.trip)
    e = _build_expense_input(expense, exponent)
    breakdown = compute_expense_breakdown(e, _overlay_from_snapshot(expense.overlay_snapshot))
    return {
        "expense": {"id": ..., "trip": ..., "category": ..., "date": ..., "total": ..., "status": ...},
        "breakdown": _serialize_breakdown(breakdown, exponent),
        "balances": compute_trip_balances(expense.trip),
    }
```

**Enrichment pattern** — components NESTED in `breakdown` (so `SharesTable` reads them off `result.breakdown`); input rows + receipt at the TOP level. Every money/qty value is `str(...)` (CC-38 / CC-47b — Pitfall 4):
```python
    active_receipt = expense.receipts.first()   # ReceiptPhoto.objects (ACTIVE only) via related_name="receipts"
    return {
        "expense": {...},                        # unchanged
        "breakdown": {
            **_serialize_breakdown(breakdown, exponent),                        # existing 3 lists
            "food_component": str(from_minor(breakdown.food_component, exponent)),       # NEW (string)
            "alcohol_component": str(from_minor(breakdown.alcohol_component, exponent)), # NEW (string)
        },
        "participations": [                      # echo stored rows — ids + ate/drank booleans (NOT derived)
            {"person": p.person_id, "ate": p.ate, "drank": p.drank}
            for p in expense.participations.all()
        ],
        "payments": [                            # money as STRING (CC-38) — field name "payer" + "amount"
            {"payer": pay.payer_id, "amount": str(pay.amount)}
            for pay in expense.payments.all()
        ],
        "alcohol_lines": [                       # kind + unit_price (str) + qty (Decimal str, 4dp per model)
            {"kind": ln.kind, "unit_price": str(ln.unit_price), "qty": str(ln.qty)}
            for ln in expense.alcohol_lines.all()
        ],
        "receipt": ReceiptReadSerializer(active_receipt).data if active_receipt else None,  # see DECISION below
        "balances": compute_trip_balances(expense.trip),   # unchanged (live, not idempotent — WR-06)
    }
```

**LOCKED-DECISION for the planner — receipt payload shape (RESEARCH Open Question 1 / Assumption A4):**
- **Recommend the FULL `ReceiptReadSerializer(active_receipt).data`** — it already emits `{id, expense, url, status, uploaded_by, created_at}` with the load-bearing `url = reverse("receipt-detail", args=[obj.id])` (`serializers.py` L411-425). This matches the frontend `ReceiptRead` zod schema (`dto.ts` L160-167) **verbatim** and threads straight into `ReceiptPanel` (which consumes a full `ReceiptReadT`, `ReceiptPanel.tsx` L30) with **zero adapter** → eliminates the Pitfall-1 receipt mismatch.
- If instead the literal minimal `{id, url}` (CONTEXT wording) is chosen, the frontend `ExpenseDetail.receipt` schema MUST be reduced to `z.object({id, url}).nullable()` and `ReceiptPanel`'s prop relaxed. **Pick one; make the dto match.**

**Verified facts** (so the planner doesn't re-derive):
- `ReceiptPhoto.objects` = ACTIVE only (`SoftDeleteModel` dual managers); `related_name="receipts"` (`models.py` L193) → `expense.receipts.first()` returns the ACTIVE receipt or `None`. A detached (soft-deleted) receipt → `None` → `receipt: null`. ✅ matches CONTEXT.
- **Create-time `receipt` is `null`**: `_create_expense_atomic` never creates a `ReceiptPhoto` (`attach_receipt` is a separate later call). ✅
- **Idempotency replay** (`_idempotency_replay` → `_serialize_expense_result(existing.expense)`) re-serializes the stored expense, so the new fields populate identically; `receipt` reflects the ACTIVE receipt at replay time (same WR-06 "balances is live" caveat class — acceptable).
- `AlcoholLine.qty` is `DecimalField(max_digits=12, decimal_places=4)` (`models.py` L136) → `str(Decimal)` yields a 4-dp string (e.g. `"1.0000"`). The frontend `qty` is `z.string()` (display only), so width is cosmetic.
- **Pitfall 3 (N+1):** `_build_expense_input` AND the new echo loops both `.all()` the same 3 relations. At 6-user single-object scale this is acceptable for v1 (CONTEXT: "one cheap lookup"). Optional `prefetch_related("participations","payments","alcohol_lines","receipts")` on `get_object` if a query-count test flags it — **do NOT over-engineer.**

---

### `backend/apps/expenses/serializers.py` — `CategorySerializer` (serializer, request-response)

**Analog:** `ExpenseReadSerializer` (L194-211) and `ReceiptReadSerializer` (L402-417) — both are output-only `ModelSerializer`s with **explicit `fields`** (never `__all__` — T-02-19) and `read_only_fields = fields`.

**Pattern to copy verbatim** (the `Category` model is `apps.trips.models.Category`, fields `name` + `supports_alcohol`, `models.py` L139-148):
```python
# Mirror ExpenseReadSerializer.Meta (L207-211) — explicit fields, all read-only.
from apps.trips.models import Category   # already imported in services.py L37; add to serializers.py

class CategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Category
        fields = ["id", "name", "supports_alcohol"]   # EXPLICIT — never __all__ (T-02-19)
        read_only_fields = fields                      # output-only (IN-03 mass-assignment hardening)
```
**Contract lock:** these field names MUST equal the frontend `Category` zod schema (`dto.ts` L171-175: `{id, name, supports_alcohol}`) — they already do. ✅ Zero divergence.

---

### `backend/apps/expenses/views.py` — `CategoryViewSet` (controller, read-only CRUD)

**Analog (IDOR spine):** `ExpenseViewSet` (L101-157) and `apps/trips/views.py` `PersonViewSet` (L53-102) — both mix in `TripScopedQuerysetMixin` + `[IsAuthenticated, IsTripMember]`. **Analog (read-only):** none exists yet, but `ReadOnlyModelViewSet` is the canonical DRF base (routes only `list`/`retrieve`; POST/PUT/PATCH/DELETE auto-405).

**The IDOR spine to reuse** (`apps/common/mixins.py` L13-25 + `apps/common/permissions.py`):
```python
# apps/common/mixins.py — TripScopedQuerysetMixin (the LIST-IDOR fix; DRF object perms don't cover lists)
class TripScopedQuerysetMixin:
    trip_lookup = "trip__memberships__user"            # Category has a trip FK → default fits
    def get_queryset(self):
        qs = super().get_queryset()
        return qs.filter(**{self.trip_lookup: self.request.user}).distinct()
```

**Core pattern** — read-only + scoped to BOTH the `?trip=` param AND membership (so a non-member / missing / foreign trip → `[]`):
```python
# Mirrors ExpenseViewSet's membership scope + the listExpenses/listPersons ?trip= param.
from apps.trips.models import Category   # already imported in views.py? NO — add it (views.py imports Trip L43)

class CategoryViewSet(TripScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    queryset = Category.objects.all()                  # ACTIVE only (SoftDeleteModel.objects)
    serializer_class = CategorySerializer
    permission_classes = [IsAuthenticated, IsTripMember]

    def get_queryset(self):
        # Scope by BOTH ?trip= AND membership → non-member / missing / foreign trip ⇒ [].
        qs = Category.objects.filter(trip__memberships__user=self.request.user)
        trip_id = self.request.query_params.get("trip")
        if not trip_id:
            return qs.none()                            # missing ?trip= ⇒ [] (never list all trips' categories)
        return qs.filter(trip_id=trip_id).distinct()
```

**Scoping nuances (verified, lock these):**
- `IsTripMember.has_permission` returns `True` for a flat collection (no `trip_id` URL kwarg — `permissions.py` L61-63), so the **membership-scoped queryset is the real list-IDOR guard** — exactly as for `/api/expenses/`.
- **Read-only proof:** `ReadOnlyModelViewSet` has no `create` action → `POST /api/categories/` → **405** automatically. Assert it.
- This viewset does **NOT** import the engine (it only touches `trips.Category`) → `single-engine-importer` contract stays KEPT. ✅
- **Placement (Claude's discretion):** CONTEXT + the audit favor `apps/expenses/` (the flat-router app). The `Category` model lives in `apps.trips`, so `apps/trips/views.py`+`serializers.py`+nesting on a trips router is equally valid — but the flat `/api/categories/?trip=` route matches the audit spec and the existing collection convention.

---

### `backend/apps/expenses/urls.py` — register `categories` (route)

**Analog:** the two existing flat registrations (L31-33):
```python
# backend/apps/expenses/urls.py L31-33 — the analog
router = DefaultRouter()
router.register("expenses", ExpenseViewSet, basename="expense")
router.register("settlements", SettlementViewSet, basename="settlement")
```
**Pattern:** one line on the SAME flat `DefaultRouter` (add `CategoryViewSet` to the `.views` import L21-29):
```python
router.register("categories", CategoryViewSet, basename="category")
```
**Do NOT touch** the appended `path()` block (L39-53) — `name="receipt-detail"` (L52) is load-bearing for the receipt `url` reverse.

---

### `.planning/REQUIREMENTS.md` — traceability reconciliation (docs)

No code analog. Mark HIST-02 / RCPT-02 / EXP-01 / EXP-03 fully satisfied (annotate "closed in Phase 6"); MEMBER-02 stays `[~]` deferred-to-backlog. (See `06-CONTEXT.md` Area 3 / Deferred.)

---

### `frontend/src/api/dto.ts` — widen detail + add a categories list (model, transform)

**Analog:** `Breakdown` (L69-88), `ExpenseResult` (L111-122), `ReceiptRead` (L160-167), `Category` (L171-175) — all already present. Money is **always `z.string()`**, never `z.number()` (the banned float-over-the-wire antipattern; the file's invariant #1).

**`Category` already exists** (L171-175) — reuse it for the list wrapper. **`ReceiptRead` already exists** (L160-167) — reuse it for `receipt` (if the backend emits the full `ReceiptReadSerializer` shape, as recommended).

**Pattern to add — a widened detail schema.** Extend `ExpenseResult` (or add a dedicated `ExpenseDetail` — Claude's discretion). The components go INSIDE `breakdown`; the input rows + receipt at the top level (mirroring the serializer):
```typescript
// New ExpenseDetail (or extend ExpenseResult) — money/qty ALWAYS z.string().
const BreakdownWithComponents = Breakdown.extend({
  food_component: z.string(),       // MONEY = string (matches breakdown.food_component)
  alcohol_component: z.string(),    // MONEY = string
});
export const ExpenseDetail = z.object({
  expense: z.object({ id: z.number(), trip: z.number(), category: z.number(),
                      date: z.string(), total: z.string(), status: StatusEnum }),
  breakdown: BreakdownWithComponents,
  participations: z.array(z.object({ person: z.number(), ate: z.boolean(), drank: z.boolean() })),
  payments: z.array(z.object({ payer: z.number(), amount: z.string() })),          // field "payer" + "amount"
  alcohol_lines: z.array(z.object({ kind: z.string(), unit_price: z.string(), qty: z.string() })),
  receipt: ReceiptRead.nullable(),   // FULL ReceiptRead (recommended) — else z.object({id,url}).nullable()
  balances: Balances,
});

const CategoryList = z.array(Category);   // for listCategories
```
**Contract lock — these dto field names MUST equal the serializer output exactly:** `participations[].{person,ate,drank}`, `payments[].{payer,amount}`, `alcohol_lines[].{kind,unit_price,qty}`, `breakdown.{food_component,alcohol_component}`, `receipt` (the full `ReceiptRead` shape). This is the Pitfall-1 gate.

---

### `frontend/src/api/trips.ts` *(or new `api/categories.ts`)* — `listCategories` (api wrapper)

**Analog:** `listPersons` (`api/trips.ts` L59-62) — a non-paginated `?trip=` collection, zod-parsed at the boundary:
```typescript
// api/trips.ts L59-62 — the analog
export async function listPersons(tripId: number): Promise<PersonT[]> {
  const res = await api.get("/persons/", { params: { trip: tripId } });
  return PersonList.parse(res.data);
}
```
**Pattern to add** (collections with `?trip=` return PLAIN arrays — NOT `Paginated`; the cursor paginator is expenses/settlements-only, see `api/trips.ts` header L12-14):
```typescript
const CategoryList = z.array(Category);
export async function listCategories(tripId: number): Promise<CategoryT[]> {
  const res = await api.get("/categories/", { params: { trip: tripId } });
  return CategoryList.parse(res.data);
}
```

**`queryKeys.ts` pattern:** add `categories: (tripId) => ["categories", tripId] as const` (parallel to `persons` L28). **Keep the existing `tripCategories` key** (L34) — it is the setup-seed cache; a DISTINCT `categories` key for the fetched list avoids conflating them (RESEARCH Open Question 3 — Claude's discretion, distinct recommended).

---

### `frontend/src/features/add-expense/AddExpensePage.tsx` — replace the seeded fallback (component)

**Analog (the existing read this replaces):** L135-140 reads two caches and feeds `resolveCategoryIds`:
```typescript
// AddExpensePage.tsx L135-140 — the existing cache-read to replace with a live useQuery
const cachedCategories = queryClient.getQueryData<CategoryT[]>(queryKeys.tripCategories(tripId));
const cachedReports = queryClient.getQueryData<ReportsT>(queryKeys.reports(tripId));
const categoryIds: CategoryIdMap = useMemo(
  () => resolveCategoryIds(cachedCategories, cachedReports),
  [cachedCategories, cachedReports],
);
```
**Pattern:** add `useQuery(queryKeys.categories(tripId), () => listCategories(tripId))` and pass its `.data` (a `CategoryT[]`) into the EXISTING `resolveCategoryIds` (L616-642) — that resolver already accepts `CategoryT[]` and matches by name + `supports_alcohol`, so it is **kept as-is, just fed live data**. `SEEDED_CATEGORY_IDS` (L584) may remain as a last-resort default while the query loads, or be removed once the query is the source of truth. This fixes the latent multi-trip 400 (EXP-01/EXP-03).

---

### `frontend/src/features/expense-detail/*` — wire the real fields (component) ⚠️ **PITFALL 1**

> **THE phase risk.** `SharesTable` + `ReceiptPanel` were built ahead against a GUESSED shape. The planner MUST reconcile them field-for-field to the backend serializer. Below is the EXACT current frontend shape vs the locked backend shape.

**`ExpenseDetailPage.tsx`** — three concrete edits:
1. **Receipt** (L270): `receipt={null}` → `receipt={result.receipt ?? null}` (after widening the dto + parsing `ExpenseDetail`). The WR-07 mutation-state fallback in `ReceiptPanel` (L65) becomes non-load-bearing.
2. **Category name** (L187, L292-295): `resolveCategoryName` currently returns `` `Категория #${categoryId}` `` (L294). Replace with a lookup against a `listCategories(tripId)` query map.
3. **Breakdown compose** (L185): `const breakdown = result.breakdown as SharesBreakdown` — components nested in `breakdown` already align. But `participations`/`payments` are TOP-level in the response while `SharesTable` reads `ate`/`drank`/`paid` off the breakdown object → **either merge them into the breakdown object here, or pass them as separate props** (RESEARCH Open Question 2 — frontend-internal wiring choice).

**`SharesTable.tsx` — the `BreakdownExtras` divergence (L32-43, verified):**
```typescript
// CURRENT frontend BreakdownExtras (SharesTable.tsx L32-43) — the GUESSED shape:
export interface BreakdownExtras {
  ate?: number[];               // ← backend sends participations:[{person,ate,drank}] (rows, not id-array)
  drank?: number[];             // ← derive from participations rows (p.drank === true)
  paid?: AmountRow[];           // AmountRow = {id, amount} ← backend sends payments:[{payer, amount}]
  food_component?: string;      // ✅ matches breakdown.food_component
  alcohol_component?: string;   // ✅ matches breakdown.alcohol_component
}
```

| Data | LOCKED backend shape | CURRENT frontend (`BreakdownExtras`) | Reconciliation |
|------|----------------------|--------------------------------------|----------------|
| who ate / drank | `participations: [{person, ate, drank}]` (top-level rows) | `ate?: number[]` + `drank?: number[]` (id arrays, read off breakdown) | **Align frontend:** derive `ate`/`drank` id-arrays from the `participations` rows (`rows.filter(r=>r.ate).map(r=>r.person)`), OR change `SharesTable` to accept rows. |
| who paid | `payments: [{payer, amount}]` (top-level) | `paid?: [{id, amount}]` (read off breakdown) | **Align frontend:** key `paid`→`payments`, field `id`→`payer`. Map rows in `ExpenseDetailPage` before passing, or rename the `BreakdownExtras` fields. |
| food / alcohol | `breakdown.food_component` / `breakdown.alcohol_component` (strings) | `food_component?` / `alcohol_component?` read off `result.breakdown` | ✅ Compatible — backend nests them in `breakdown`. |
| receipt | full `ReceiptRead` (recommended) | `ReceiptPanel` expects full `ReceiptReadT` (`ReceiptPanel.tsx` L30,L65) | ✅ Compatible IF backend emits full `ReceiptReadSerializer`. |

**`ReceiptPanel.tsx`** — no shape change needed if the backend emits the full `ReceiptRead` (its prop is `receipt: ReceiptReadT | null`, L30). The `effectiveReceipt = receipt ?? upload.data ?? null` (L65) already prefers the threaded prop; once the detail carries the receipt, the prop wins.

**Pitfall-5 reminder:** `ate`/`drank` MUST come from the stored `Participation` rows (the `drank` flag), NEVER inferred from per-individual shares (a €0 comped eater has share 0 but `ate=True`).

---

### `frontend/src/features/history/*` — real category names (component)

**Analog:** `HistoryPage.tsx` `categoryResolver` (L98-100) and the `HistoryRow` `categoryName` prop (`HistoryRow.tsx` L45 — already `(categoryId: number) => string` with a `Категория #id` fallback, L98 `categoryName(e.category)`):
```typescript
// HistoryPage.tsx L98-100 — the placeholder resolver to replace
function categoryResolver(): (categoryId: number) => string {
  return (categoryId: number) => `Категория #${categoryId}`;
}
```
**Pattern:** build the resolver from a `listCategories(tripId)` query map (`new Map(cats.map(c=>[c.id,c.name]))`), falling back to `#id` only for an unknown id. `HistoryRow` needs **no change** — it already consumes the `categoryName` prop; only the resolver in `HistoryPage` (L253 `const categoryName = categoryResolver()`) is rebuilt.

---

## Shared Patterns

### Money on the wire — decimal STRINGS, never floats
**Source:** `services._serialize_breakdown` (L177-190) — `str(from_minor(amt, exponent))` for every value; `compute_trip_reports` (L319,L332) — `str(...)` for Decimal totals. **Frontend mirror:** `dto.ts` invariant #1 (L14-17) — every money field `z.string()`.
**Apply to:** the new `food_component`/`alcohol_component` (`str(from_minor(...))`), `payments[].amount` / `alcohol_lines[].{unit_price,qty}` (`str(decimal_field)`), and the matching `z.string()` dto fields. **Never `float()`, never `z.number()`** (Pitfall 4).

### IDOR list-scoping — membership-scoped `get_queryset`
**Source:** `apps/common/mixins.py` `TripScopedQuerysetMixin` (L13-25) + `apps/common/permissions.py` `IsTripMember` (L33-80). DRF object perms do NOT cover list endpoints (Pitfall 10) — the scoped queryset is the only correct list guard; `has_permission` returns `True` for flat collections (no `trip_id` kwarg, L61-63).
**Apply to:** `CategoryViewSet.get_queryset` (scope by `trip__memberships__user` AND `?trip=` → `[]` for non-member/missing/foreign trip).

### Explicit serializer fields — never `__all__`
**Source:** `ExpenseReadSerializer` (L207-211), `ReceiptReadSerializer` (L413-417), `SettlementSerializer` (L234-238) — all `fields = [...]` + `read_only_fields`.
**Apply to:** `CategorySerializer` (`fields = ["id","name","supports_alcohol"]`, `read_only_fields = fields`) — T-02-19 mass-assignment guard.

### Auth-gated receipt URL — `reverse("receipt-detail")`
**Source:** `ReceiptReadSerializer.get_url` (L419-425) — `return reverse("receipt-detail", args=[obj.id])`; the route `name="receipt-detail"` is load-bearing (`urls.py` L52). The bytes are auth-gated at `GET /api/receipts/:id/` (`ReceiptDetailView`, views.py L573-633) — the detail only exposes id+url, never a storage path.
**Apply to:** the `receipt` sub-object (reuse `ReceiptReadSerializer(...).data`, NOT a hand-built `/media/...` string — Don't-Hand-Roll).

### Single source of calculation — engine only
**Source:** `.importlinter` `single-engine-importer` (L38-66) — only `apps.expenses.services` reaches engine modules; engine-to-engine imports are unrestricted (so `_resolve_alcohol_component` into `orchestrators.py` is fine). `domain/` is float-free (`tests/domain/test_purity.py` AST guard).
**Apply to:** the component math stays in `domain/` (Pattern 1); `services.py` only `str(from_minor(...))`-serializes — NO second alcohol-aggregation loop in the service (forbidden duplication, Pitfall 5 / Don't-Hand-Roll).

---

## Test Pattern Assignments (correctness-first — CLAUDE.md)

| New/Extended Test | Analog (copy structure from) | Key assertions |
|-------------------|------------------------------|----------------|
| `tests/domain/test_properties.py` (+ component property) | `valid_expense_with_components` strategy (`tests/domain/conftest.py` L247-310 — returns `(expense, food_component, alcohol_component)`) + existing INV-2 property | `compute_expense_breakdown(e, overlay).food_component == food_component` (exact); `== alcohol_component`; `food + alcohol == e.total_minor`. Keeps engine 100% coverage gate. |
| `tests/backend/test_expenses_services.py` (+ enriched-detail) | `_trip_with_people` (L51), `_participation` (L67), `_payment` (L71), `test_composite_create_persists_all_rows_and_returns_breakdown` (L78) | `breakdown.food_component`/`alcohol_component` are STRINGS; `participations`/`payments`/`alcohol_lines` rows present; `receipt is None` at create; after `attach_receipt` a re-serialize carries `{id,url=…receipt-detail…}`; after detach → `null`. (sqlite-fast, unmarked.) |
| `tests/backend/test_categories_api.py` (NEW) | `tests/backend/test_expenses_idor.py` — `api_client` fixture, `UserFactory` (`tests/backend/factories.py`), `create_trip`, `Category.objects.create`, `_trip_with_expense` (L39); positive control `test_member_sees_own_expense` (L58) | member sees `{id,name,supports_alcohol}` (200, exact fields); non-member → `[]`; missing `?trip=` → `[]`; foreign trip → `[]`; `POST` → 405; unauth → 401. |
| `frontend/src/test/fixtures/greek-trip.ts` (enrich `tavernaDetail` + add categories array) | `tavernaDetail` (L137-170), `receipt` (L220-227), `reports` (L176-189) | Enrich `tavernaDetail.breakdown` with `food_component`/`alcohol_component` + add `participations`/`payments`/`alcohol_lines` + `receipt`; add a `categories: [{id,name,supports_alcohol}]` array (reuse the setup-handler shape L39-43). **Add the real shape FIRST so frontend tests exercise the true shape (Pitfall 1).** |
| `frontend/src/test/handlers.ts` (+ categories handler) | the existing `http.get("*/api/persons/", …)` (L52) | `http.get("*/api/categories/", () => HttpResponse.json(greek.categories))`. |
| `frontend/src/api/dto.test.ts` (+ ExpenseDetail parse + Category list) | the existing "real-shaped fixtures parse" + "design payloads fail parse" pattern | `ExpenseDetail.parse(greek.tavernaDetail)` passes; a number-money component (`food_component: 54`) `.safeParse().success === false`; `z.array(Category).parse(greek.categories)` passes. |
| `ExpenseDetailPage.test.tsx` / `SharesTable.test.tsx` (verify exists, align) | existing component tests (RTL + MSW) | detail shows "Состав счёта" amounts + кто ел/пил/платил (not the empty placeholder); receipt thumbnail renders from the gated url. |

**Validation gates (per RESEARCH):** engine — `python -m pytest tests/domain --cov` (must stay `fail_under=100`) + `tests/domain/test_purity.py` (AST no-float) + import-linter (`python -c "import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())"`); backend — `python -m pytest tests/backend/test_expenses_services.py tests/backend/test_categories_api.py -q`; frontend — `npm run test` + `npm run build` (`tsc -b && vite build`). Local: sqlite-fast (Postgres/Docker out of scope).

---

## No Analog Found

None. Every change site has an in-repo, tested analog — this is a surgical, additive, zero-migration phase. The only NEW artifacts (`CategorySerializer`, `CategoryViewSet`, `test_categories_api.py`, `listCategories`, `ExpenseDetail`) are direct copies of the cited analogs.

---

## Metadata

**Analog search scope:** `domain/`, `backend/apps/expenses/`, `backend/apps/trips/`, `backend/apps/common/`, `frontend/src/api/`, `frontend/src/features/{expense-detail,add-expense,history}/`, `frontend/src/test/`, `tests/domain/`, `tests/backend/`, `.importlinter`.
**Files scanned:** ~28 (all read directly this session; no overlapping re-reads).
**Pattern extraction date:** 2026-05-31
