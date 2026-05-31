# Phase 6: Close v1 gaps — expense-detail enrichment (HIST-02/RCPT-02) + categories endpoint (EXP-01/EXP-03) - Research

**Researched:** 2026-05-31
**Domain:** Django/DRF additive serialization + one read-only endpoint + thin React wiring (NO new models, NO migrations)
**Confidence:** HIGH (entire change surface is in-repo and was read directly; zero external dependencies)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Area 1 — Expense-detail enrichment (FOLLOW-UP-1, backend)**
- Surface food/alcohol by **extending the pure engine `ExpenseBreakdown` DTO**. `food_component` and `alcohol_component` are already computed in `domain/split.py` (L149-155) but discarded; thread them out onto `domain.types.ExpenseBreakdown` (and `compute_expense_breakdown` / `split_expense`) as integer minor units so the money math stays in the 100%-covered engine — the service only `from_minor → str`-serializes them. Do NOT re-derive the alcohol aggregation in `services.py`.
- Enrich the shared `_serialize_expense_result` so create/edit/retrieve/idempotency-replay all return ONE shape (the frontend `ExpenseResult` zod schema is already shared; zod strips unknown keys so growth is non-breaking). `receipt` is `null` at create time and populated on retrieve when one exists.
- Input rows echo the stored ORM children: `participations:[{person, ate, drank}]`, `payments:[{payer, amount}]` (money as decimal strings, CC-38), and `alcohol_lines:[{kind, unit_price, qty}]`. Person/payer are ids; `qty` stays a string (Decimal, CC-47b).
- `receipt: {id, url} | null` — reuse the existing auth-gated `ReceiptReadSerializer` shape (the `url` reverses `receipt-detail`); the ACTIVE receipt only (the `objects` manager, so a detached receipt resolves to `null`). One cheap lookup on the retrieve path.

**Area 2 — Categories endpoint (FOLLOW-UP-5, backend)**
- `GET /api/categories/?trip=<id>` — a flat DefaultRouter route. Resolve the trip from the `?trip=` query param.
- Read-only list (`ReadOnlyModelViewSet`, list + retrieve) — categories are seeded by `setup_trip`; v1 has no category mutation. Reuse `TripScopedQuerysetMixin` + `IsTripMember`.
- Serializer fields `{id, name, supports_alcohol}` — matches the existing `Category` zod schema verbatim; `supports_alcohol` drives the food/alcohol UI gate.
- Membership-scoped to the `?trip=` param: filter `trip_id=<param>` AND `trip__memberships__user=request.user` (distinct) so a non-member or a missing/foreign trip gets `[]` — the established list-IDOR fix. Explicit serializer `fields` (never `__all__`).

**Area 3 — Frontend wiring, docs & tests**
- AddExpensePage: replace the `SEEDED_CATEGORY_IDS` fallback (AddExpensePage.tsx:584) with a real `listCategories(tripId)` query — fixes the latent multi-trip 400.
- Category names: render the real `name` on detail + history pages (replace «Категория #id»).
- dto.ts: add a categories list wrapper (`Category[]`) and widen the detail/`ExpenseResult` schema (or a dedicated `ExpenseDetail`) with `food_component`/`alcohol_component`, `participations[]`, `payments[]`, `alcohol_lines[]`, and `receipt: ReceiptRead|null`. Keep money as `z.string()` (never `z.number()`); the SPA does ZERO money math.
- Docs: reconcile `REQUIREMENTS.md` traceability — HIST-02/RCPT-02/EXP-01/EXP-03 fully satisfied + annotate "closed in Phase 6"; MEMBER-02 stays `[~]` deferred-to-backlog.
- Tests (correctness-first): backend engine tests for the new component fields (exact-equality, `Σ food+alcohol == total`); service/endpoint tests for the enriched detail + categories endpoint (membership scoping, `[]` for non-member/missing trip, read-only 405s on write); frontend dto parse tests + wiring tests.

### Claude's Discretion
- Exact serializer/view file placement (extend `apps.expenses.serializers`/`views` vs a small new module).
- The precise dto.ts schema split (extend `ExpenseResult` vs add `ExpenseDetail`).
- Whether the categories list lives in `api/trips.ts` or a new `api/categories.ts`.
- All at the planner's discretion, following existing conventions.

### Deferred Ideas (OUT OF SCOPE)
- MEMBER-02 invite-registered-users (consented invite/link-token endpoint) — backlog.
- Multi-currency `minor_units` on Trip (IN-01) — v2 epoch.
- Category create/edit CRUD — out of v1 (read-only list only).
- Docker/Postgres operational UAT smokes (DEL-01 live compose, jsonb fidelity, media-volume persistence, concurrency, CSRF/400/Intl behavioural) — deferred to a Docker host per CLAUDE.md.
- Nyquist `nyquist_compliant` frontmatter drift on P1/P2/P4 — bookkeeping only.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| HIST-02 | Open any expense to see its full breakdown (who ate/drank/paid, food/alcohol split, per-payer shares) | Per-payer shares ALREADY live (`_serialize_breakdown` → `Breakdown` zod → `SharesTable`, verified). Missing half = food/alcohol components (computed but discarded at `split.py` L149-155) + the input rows (`participations`/`payments`). Engine extension (Area 1) surfaces components; `_serialize_expense_result` adds the input rows. Frontend `SharesTable` already renders all of it conditionally (graceful-empty today). |
| RCPT-02 | View the receipt photo attached to an expense (from the detail surface, on reload) | Serve endpoint `GET /api/receipts/:id/` works (Phase 4). Gap = the detail response omits the receipt reference, so `ExpenseDetailPage.tsx:270` hardcodes `receipt={null}`. Add `receipt:{id,url}|null` (ACTIVE receipt via `ReceiptPhoto.objects`) to `_serialize_expense_result`; thread it into `ReceiptPanel`. |
| EXP-01 | Add an expense with a category, date, and amount | Works on v1's single trip. Latent multi-trip defect: `SEEDED_CATEGORY_IDS={food:1,store:2,exc:3}` posts a foreign category id → 400 on a cross-session 2nd+ trip. `GET /api/categories/?trip=` (Area 2) + `listCategories` wiring (Area 3) removes the guess. |
| EXP-03 | Categorize as Food, Store/market, or Excursion/rental (extensible) | Same root cause + the cosmetic «Категория #id» label. The categories endpoint provides the real `{id,name,supports_alcohol}` so the SPA resolves names (detail + history) and the correct ids per trip. |
</phase_requirements>

## Summary

This is a **surgical, additive, zero-migration phase**. Every model, FK, child relation, serializer-`url` reverse, and frontend component the work touches **already exists**; the gaps are purely that two pieces of already-computed/already-stored data are not serialized, and one read-only endpoint is missing. The frontend was deliberately built ahead against the full shape (the `SharesTable` `BreakdownExtras` superset, the `ReceiptPanel` WR-07 fallback, the `dto.ts` `Category` schema, the `tripCategories` cache key), so it currently renders graceful-empty placeholders that "light up" the moment the backend serves the data.

**Two backend changes + thin frontend wiring + a docs reconciliation:**
1. **Engine extension** — add `food_component` / `alcohol_component` (integer minor units) to the frozen `ExpenseBreakdown` DTO and populate them in `compute_expense_breakdown`. The cleanest mechanism (preserves 100% coverage, the import-linter `single-engine-importer` carve-out, and the AST no-float guard) is to have `split_expense` **return** the resolved components alongside the per-person shares, OR have `compute_expense_breakdown` recompute them via the existing `domain.split._resolve_alcohol_component` (both modules are engine-internal so the import is allowed). The `food + alcohol == total_minor` invariant is already proven by INV-2 and bounded by the existing `ALCOHOL_EXCEEDS_TOTAL` guard.
2. **Detail enrichment** — extend `services._serialize_expense_result` (the single shape returned by create/edit/retrieve/replay) with the food/alcohol components (`from_minor → str`), `participations`/`payments`/`alcohol_lines` input rows (echoed from the stored ORM children), and `receipt:{id,url}|null` (the ACTIVE `ReceiptPhoto` via the existing `ReceiptReadSerializer.get_url` reverse). Create-time receipt is `null` (no receipt yet).
3. **Categories endpoint** — a `ReadOnlyModelViewSet` mirroring the `ExpenseViewSet` IDOR spine, registered on the flat `DefaultRouter`, scoped to BOTH the `?trip=` param AND membership.
4. **Frontend wiring** — `listCategories` wrapper, widen the detail dto, wire the receipt + the (already-built) detail breakdown sections, replace the seeded-id fallback and the «Категория #id» placeholders.

**Primary recommendation:** Make the backend serializer shape the single source of truth and **align the existing frontend `BreakdownExtras` / `ExpenseDetail` dto to whatever the backend emits, field-for-field** — this is the one real risk in the phase (see Pitfall 1). Everything else is mechanical.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Resolve food/alcohol components | Pure engine (`domain/split.py`, `domain/orchestrators.py`) | — | Money math lives ONLY in the 100%-covered engine (CLAUDE.md single-source-of-truth; import-linter `single-engine-importer`). Re-deriving in the service = forbidden duplication. |
| Serialize components/rows to JSON strings | API/Backend service (`apps.expenses.services`) | — | `services.py` is the SOLE engine importer + the `from_minor → str` boundary (CC-38). |
| Read the ACTIVE receipt for an expense | API/Backend service | DB (`ReceiptPhoto.objects`) | The `objects` manager = ACTIVE-only; a detached receipt drops to `null`. The auth-gated `url` is owned by `ReceiptReadSerializer`. |
| Categories list (read-only, scoped) | API/Backend (`ReadOnlyModelViewSet`) | DB (`trips.Category`) | A trip-child collection; identical IDOR spine to `ExpenseViewSet`. |
| Resolve category names / ids per trip | Frontend (TanStack Query → `dto.ts` parse) | API (categories endpoint) | The SPA resolves names from its own roster/cache (presentation only); the endpoint supplies the data. |
| Render breakdown / receipt / category labels | Browser/Client (`SharesTable`, `ReceiptPanel`, `HistoryRow`) | — | Display only — ZERO money math (CLAUDE.md / T-05-28); components already exist and degrade gracefully. |

## Standard Stack

No new packages. This phase uses only the already-installed, already-pinned stack. **No `## Package Legitimacy Audit` is required — zero external packages are added (verified: the only changes are edits to existing `domain/`, `backend/apps/`, and `frontend/src/` files).**

### Core (already in repo — versions verified from lockfiles 2026-05-31)
| Library | Version (installed) | Purpose | Why Standard |
|---------|--------------------|---------|--------------|
| Django | ~=5.2 (`requirements.txt`) | ORM + URL routing | Existing backend framework |
| djangorestframework | ~=3.16 (3.16 on Py 3.11.9, not 3.17) | `ReadOnlyModelViewSet`, serializers, `DefaultRouter` | Existing API layer; `ReadOnlyModelViewSet` is the canonical read-only collection base |
| React | 19.2.6 (`frontend/package.json`) | SPA | Existing UI |
| @tanstack/react-query | 5.100.14 | `useQuery` for `listCategories` | Existing server-state layer; same pattern as `listPersons` |
| zod | 4.4.3 | Wire-boundary schemas (`Category[]`, widened detail) | Existing DTO contract; `z.string()` for money |
| TypeScript | 5.x | Types | Existing |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| `ReadOnlyModelViewSet` for categories | `ListAPIView` (no retrieve) | CONTEXT explicitly says "list + retrieve" via `ReadOnlyModelViewSet`; it also gives a free `/api/categories/{id}/` detail and uniform 405-on-write. Prefer `ReadOnlyModelViewSet`. |
| Categories on the `apps.expenses` flat router | A nested `trips/<id>/categories/` singleton-style path | CONTEXT + the existing collection convention (`/api/expenses/`, `/api/settlements/` are flat with `?trip=`; only balances/reports are nested singletons) favor the flat router. |
| Engine `split_expense` returns components | `compute_expense_breakdown` recomputes via `_resolve_alcohol_component` | Both are valid and both keep math in the engine. See Pattern 1 for the trade — returning from `split_expense` avoids re-resolving lines twice but changes a public-ish return type; recomputing is purely additive to the orchestrator. **Recommend the recompute approach** (smaller blast radius — see Pattern 1). |

**Installation:** None. (No `npm install` / `pip install` — the phase adds zero dependencies.)

## Architecture Patterns

### System Architecture Diagram

```
                          GET /api/expenses/:id/  (HIST-02 + RCPT-02)
                                      │
                                      ▼
                        ExpenseViewSet.retrieve()  [thin view, no engine import]
                                      │ self.get_object() (membership-scoped, ACTIVE)
                                      ▼
              services._serialize_expense_result(expense)   ◄── THE single shape
              (create / edit / retrieve / idempotency-replay all return this)
                   │                    │                       │
                   ▼                    ▼                       ▼
        _build_expense_input    compute_expense_breakdown   ReceiptPhoto.objects
        (ORM children →         (PURE ENGINE)                .filter(expense=…)
         ExpenseInput DTO)              │                     .first()  → ACTIVE only
                   │                    │                       │
                   │           ┌────────┴─────────┐            ▼
                   │           ▼                  ▼      ReceiptReadSerializer
                   │   per_individual /     food_component /   (id, url=reverse
                   │   per_payer_charge /   alcohol_component   'receipt-detail')
                   │   per_payer_balance    ◄── NEW fields on
                   │   (already serialized)     ExpenseBreakdown
                   ▼
        participations[] / payments[] / alcohol_lines[]   ◄── NEW: echo stored
        (echo expense.participations.all() etc.)               ORM child rows
                                      │
                                      ▼  money = Decimal STRINGS (CC-38), qty = string
                          { expense, breakdown{…, food_component, alcohol_component},
                            participations, payments, alcohol_lines, receipt, balances }
                                      │
                                      ▼  zod-parsed at the wire (dto.ts ExpenseDetail)
              ExpenseDetailPage → SharesTable (components + кто ел/пил/платил)
                                 → ReceiptPanel (receipt={parsed.receipt})


                          GET /api/categories/?trip=<id>  (EXP-01 / EXP-03)
                                      │
                                      ▼
              CategoryViewSet(ReadOnlyModelViewSet)  [list + retrieve only; POST/PUT/DELETE → 405]
                   TripScopedQuerysetMixin + IsTripMember + IsAuthenticated
                                      │ get_queryset(): Category.objects
                                      │   .filter(trip_id=<?trip param>,
                                      │           trip__memberships__user=request.user).distinct()
                                      ▼  (non-member / missing / foreign trip → [])
                          CategorySerializer (fields = [id, name, supports_alcohol])
                                      │
                                      ▼  zod Category[] parse
              listCategories(tripId) → AddExpensePage (real slug→id map; no seeded guess)
                                     → HistoryPage / ExpenseDetailPage (real category names)
```

### Recommended Project Structure
```
domain/
├── types.py            # EXTEND ExpenseBreakdown: + food_component, + alcohol_component (int)
├── split.py            # (option A) return components; (option B) unchanged — recompute in orchestrators
└── orchestrators.py    # compute_expense_breakdown: populate the 2 new fields

backend/apps/expenses/
├── services.py         # _serialize_expense_result: + components, + participations/payments/alcohol_lines, + receipt
├── serializers.py      # (Claude's discretion) + CategorySerializer  OR put it in apps/trips/serializers.py
├── views.py            # (Claude's discretion) + CategoryViewSet     OR put it in apps/trips/views.py
└── urls.py             # register("categories", CategoryViewSet)     (or trips/urls.py)

frontend/src/
├── api/dto.ts          # + CategoryList wrapper; widen detail (ExpenseDetail or extend ExpenseResult)
├── api/trips.ts        # + listCategories(tripId)  (or new api/categories.ts — Claude's discretion)
├── api/queryKeys.ts    # + categories(tripId) key
├── features/add-expense/AddExpensePage.tsx       # replace SEEDED_CATEGORY_IDS fallback w/ listCategories query
├── features/expense-detail/ExpenseDetailPage.tsx # receipt={parsed.receipt}; real category name
├── features/expense-detail/SharesTable.tsx       # align BreakdownExtras → real backend shape (Pitfall 1)
├── features/history/HistoryPage.tsx              # categoryResolver() reads the categories query
└── test/handlers.ts + test/fixtures/greek-trip.ts # add GET /api/categories/ handler; enrich tavernaDetail
```

### Pattern 1: Engine — surface the already-computed components (THE central change)
**What:** `domain/split.py` already computes both components every call (`alcohol_component = _resolve_alcohol_component(e)`; `food_component = e.total_minor - alcohol_component`, L149-155) and then **discards** them, returning only the per-person share dict. Add `food_component: int` and `alcohol_component: int` to the frozen `ExpenseBreakdown` DTO and populate them in `compute_expense_breakdown`.

**Two valid mechanisms (Claude's discretion — recommend B):**

- **Option A — `split_expense` returns the components.** Change its return to e.g. `tuple[dict[int,int], int, int]` (shares, food, alcohol). Pro: no double work. Con: `split_expense` is a re-exported public engine symbol (`domain/__init__.py` L37/75) consumed by tests and `compute_balances`; changing its signature ripples into `test_split.py`, `test_properties.py` (INV-1/2/3/6), and `compute_balances`'s call site — a wider blast radius.

- **Option B (RECOMMEND) — `compute_expense_breakdown` recomputes via `_resolve_alcohol_component`.** Keep `split_expense` untouched. In `orchestrators.py`, after `per_individual = split_expense(e)`, also call `alcohol_component = _resolve_alcohol_component(e)` and `food_component = e.total_minor - alcohol_component`, then pass both into the `ExpenseBreakdown(...)`. `_resolve_alcohol_component` is a module-private of `domain.split`; importing it into `domain.orchestrators` is **allowed** (the import-linter `single-engine-importer` contract only forbids `apps.expenses.*` from reaching engine modules — engine-to-engine imports are unrestricted). Pro: purely additive; `split_expense` and every existing test stay byte-identical; the orchestrator already validates via `split_expense` first, so a bad input still raises before the recompute. Con: `_resolve_alcohol_component` runs twice per expense (once inside `split_expense`, once in the orchestrator) — negligible at any real scale, and it is pure integer/Decimal work.

```python
# Source: domain/orchestrators.py — Option B sketch (recompute; smallest blast radius)
# (verified imports: domain.split already exports split_expense to this module; add _resolve_alcohol_component)
from domain.split import _resolve_alcohol_component, split_expense  # both engine-internal — allowed

def compute_expense_breakdown(e: ExpenseInput, overlay: PayerOverlay) -> ExpenseBreakdown:
    per_individual = split_expense(e)            # validates + raises on bad input FIRST (unchanged)
    per_payer_charge = roll_up_to_payers(per_individual, overlay)
    paid = _aggregate_payments(e)
    payer_ids = set(paid) | set(per_payer_charge)
    per_payer_balance = {payer: paid.get(payer, 0) - per_payer_charge.get(payer, 0) for payer in payer_ids}

    alcohol_component = _resolve_alcohol_component(e)   # re-resolve (pure; raises identically if reached)
    food_component = e.total_minor - alcohol_component  # INV-2: food + alcohol == total (exact, by construction)

    return ExpenseBreakdown(
        per_individual=_as_pairs(per_individual),
        per_payer_charge=_as_pairs(per_payer_charge),
        per_payer_balance=_as_pairs(per_payer_balance),
        food_component=food_component,         # NEW
        alcohol_component=alcohol_component,   # NEW
    )
```
```python
# Source: domain/types.py — extend the frozen DTO (add two int fields, keep slots/frozen)
@dataclass(frozen=True, slots=True)
class ExpenseBreakdown:
    per_individual: tuple[tuple[int, int], ...]
    per_payer_charge: tuple[tuple[int, int], ...]
    per_payer_balance: tuple[tuple[int, int], ...]
    food_component: int = 0       # NEW — integer minor units; food = total - alcohol (INV-2)
    alcohol_component: int = 0    # NEW — integer minor units; aggregated BEFORE split (CC-47c)
```
**Note on defaults:** adding the fields **with defaults** (`= 0`) keeps every existing positional/keyword `ExpenseBreakdown(...)` construction in tests valid if any omit them; but `compute_expense_breakdown` (the only production constructor) always supplies them. With `slots=True` + `frozen=True`, defaulted fields are supported in Python 3.11 (verified: dataclass slots+defaults work on 3.11.9). Decide whether to make them required (no default) and update the handful of direct `ExpenseBreakdown(...)` test constructions, or defaulted — **Claude's discretion; defaulted is the lower-risk choice.**

**When to use:** This is the only way to satisfy "money math stays in the engine" while exposing the components.

### Pattern 2: Service — enrich the single shared result shape
**What:** `services._serialize_expense_result(expense)` (L193-225) is the ONE dict returned by create (`_create_expense_atomic` L511), edit (L590), retrieve (`views.ExpenseViewSet.retrieve` L226), and idempotency replay (`_idempotency_replay` L1115). Extend it additively. It already builds `e = _build_expense_input(expense, exponent)` and `breakdown = compute_expense_breakdown(...)`, so the new component fields are available on `breakdown` for free.

```python
# Source: backend/apps/expenses/services.py — _serialize_expense_result enrichment sketch
def _serialize_expense_result(expense) -> dict:
    exponent = _exponent_for(expense.trip)
    e = _build_expense_input(expense, exponent)
    breakdown = compute_expense_breakdown(e, _overlay_from_snapshot(expense.overlay_snapshot))
    active_receipt = expense.receipts.first()   # ReceiptPhoto.objects (ACTIVE only) via related_name="receipts"
    return {
        "expense": { "id": expense.id, "trip": expense.trip_id, "category": expense.category_id,
                     "date": str(expense.date), "total": str(expense.total), "status": expense.status },
        "breakdown": {
            **_serialize_breakdown(breakdown, exponent),                       # existing 3 lists
            "food_component": str(from_minor(breakdown.food_component, exponent)),     # NEW (string, CC-38)
            "alcohol_component": str(from_minor(breakdown.alcohol_component, exponent)),# NEW (string, CC-38)
        },
        "participations": [  # echo stored children (ids; ate/drank booleans) — input rows for HIST-02
            {"person": p.person_id, "ate": p.ate, "drank": p.drank}
            for p in expense.participations.all()
        ],
        "payments": [  # money as STRING (CC-38)
            {"payer": pay.payer_id, "amount": str(pay.amount)}
            for pay in expense.payments.all()
        ],
        "alcohol_lines": [  # kind + unit_price (string) + qty (Decimal string, CC-47b)
            {"kind": ln.kind, "unit_price": str(ln.unit_price), "qty": str(ln.qty)}
            for ln in expense.alcohol_lines.all()
        ],
        "receipt": (  # ACTIVE receipt via ReceiptReadSerializer shape; null when none (CC create-time)
            {"id": active_receipt.id, "url": reverse("receipt-detail", args=[active_receipt.id])}
            if active_receipt else None
        ),
        "balances": compute_trip_balances(expense.trip),  # unchanged (live, not idempotent)
    }
```
**Receipt detail — two equally-valid options for `receipt`:**
- **Minimal `{id, url}`** (CONTEXT's literal wording) — compute `url` via `django.urls.reverse("receipt-detail", args=[id])` directly in the service. Caveat: `services.py` does not currently import `reverse`; add `from django.urls import reverse`.
- **Full `ReceiptReadSerializer(active_receipt).data`** (the existing serializer already produces `{id, expense, url, status, uploaded_by, created_at}` with the load-bearing `reverse("receipt-detail")`). This matches the **frontend `ReceiptRead` zod schema verbatim** and is what `ReceiptPanel` consumes (`ReceiptReadT`). **RECOMMEND the full serializer** — it eliminates a dto mismatch (see Pitfall 1) at the cost of three extra fields the frontend zod will keep (not strip, since they're in the schema). If you go minimal `{id,url}`, the frontend `ExpenseDetail.receipt` schema must be a reduced `{id,url}` object, NOT `ReceiptRead`.

**Idempotency-replay safety (verified):** the replay path (`_idempotency_replay` → `_serialize_expense_result(existing.expense)`) re-serializes the stored expense, so the new fields populate identically; `receipt` reflects whatever ACTIVE receipt exists at replay time (a receipt attached after the original create would now appear — acceptable, same class as the documented `balances`-is-live WR-06 caveat). **Create-time `receipt` is `null`** because `attach_receipt` is a separate later call (verified: `_create_expense_atomic` never creates a `ReceiptPhoto`).

### Pattern 3: Categories endpoint — copy the IDOR spine, read-only
**What:** A `ReadOnlyModelViewSet` (list + retrieve; POST/PUT/PATCH/DELETE auto-405) mirroring `ExpenseViewSet`'s membership scoping, but scoped to the `?trip=` query param like `listExpenses`/`listPersons` do.

```python
# Source: pattern mirrors apps/expenses/views.py ExpenseViewSet.get_queryset + apps/trips PersonViewSet
class CategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Category                                # apps.trips.models.Category
        fields = ["id", "name", "supports_alcohol"]     # EXPLICIT — never __all__ (T-02-19)
        read_only_fields = fields                        # output-only

class CategoryViewSet(TripScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    queryset = Category.objects.all()                    # ACTIVE only (SoftDeleteModel.objects)
    serializer_class = CategorySerializer
    permission_classes = [IsAuthenticated, IsTripMember]
    # trip_lookup defaults to "trip__memberships__user" (Category has a trip FK) — the mixin's list-IDOR scope.

    def get_queryset(self):
        # Scope by BOTH the ?trip= param AND membership so a non-member / missing / foreign trip → [].
        qs = Category.objects.filter(trip__memberships__user=self.request.user)
        trip_id = self.request.query_params.get("trip")
        if not trip_id:
            return qs.none()           # no trip named → [] (mirrors the "you must name a trip" contract; never list ALL trips' categories)
        return qs.filter(trip_id=trip_id).distinct()
```
**Router registration** (verified flat-router shape in `apps/expenses/urls.py` L31-33):
```python
router.register("categories", CategoryViewSet, basename="category")
```
**Scoping nuances to lock:**
- The `TripScopedQuerysetMixin.get_queryset` already applies `filter(trip__memberships__user=…).distinct()`; the override above re-states it AND adds the `trip_id` filter. Either override `get_queryset` fully (as sketched) or call `super().get_queryset()` then `.filter(trip_id=…)`. Both are correct; the sketch is explicit for clarity.
- **Missing `?trip=`:** return `.none()` (`[]`). The expense/person collections technically would list across all the user's trips if `?trip=` is omitted, but for categories the established and safest behavior is `[]` (CONTEXT says "`[]`/404 for non-member or missing trip"). A non-member naming a foreign trip also gets `[]` because the membership filter eliminates it.
- **Read-only proof:** `ReadOnlyModelViewSet` only routes `list`/`retrieve`; a `POST /api/categories/` returns **405 Method Not Allowed** automatically (no `create` action) — assert this in the endpoint test.
- **`IsTripMember.has_permission`:** for this flat collection there is no `trip_id` URL kwarg, so `has_permission` returns `True` (verified L61-63) and the membership-scoped queryset is the real list-IDOR guard — exactly as for `/api/expenses/`.

### Pattern 4: Frontend — light up the already-built sections
**What:** The frontend is pre-wired; the work is replacing placeholders with real queries and aligning shapes.

- **`listCategories`** (mirror `listPersons` in `api/trips.ts` L59-62):
```ts
// Source: api/trips.ts pattern (or new api/categories.ts — Claude's discretion)
const CategoryList = z.array(Category);   // Category already exists in dto.ts (L171)
export async function listCategories(tripId: number): Promise<CategoryT[]> {
  const res = await api.get("/categories/", { params: { trip: tripId } });
  return CategoryList.parse(res.data);     // NOT paginated (collections w/ ?trip= return plain arrays)
}
```
  Add a `queryKeys.categories(tripId)` key (parallel to the existing seed-only `tripCategories`; the planner may reuse `tripCategories` or add a new `categories` key — Claude's discretion, but a distinct key avoids confusing the setup-seeded cache with the fetched list).
- **AddExpensePage** (L135-141): today it reads `queryClient.getQueryData(tripCategories)` + `reports` cache and falls back to `SEEDED_CATEGORY_IDS`. Replace with a real `useQuery(queryKeys.categories(tripId), () => listCategories(tripId))` and feed its data into `resolveCategoryIds` (the existing name→id resolver at L616 already handles the `CategoryT[]` shape — keep it, just pass live data). The `SEEDED_CATEGORY_IDS` fallback can stay as a last-resort default while the query loads, or be removed entirely once the query is the source.
- **ExpenseDetailPage** (L270): change `receipt={null}` → `receipt={query.data.receipt ?? null}` (after widening the detail dto). Replace `resolveCategoryName` (L292-295, returns «Категория #id») with a lookup against a `listCategories(tripId)` query.
- **HistoryPage** (L98-100 `categoryResolver`): build the resolver from a `listCategories(tripId)` query map instead of returning «Категория #id».
- **`SharesTable`**: already renders `food_component`/`alcohol_component`/`ate`/`drank`/`paid` conditionally — but its `BreakdownExtras` shape DIVERGES from the CONTEXT-locked backend shape (Pitfall 1). Align it.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Food/alcohol component math in the service | A second alcohol-aggregation loop in `services.py` | The engine's already-computed `breakdown.food_component`/`alcohol_component` | Two sources of truth drift → the correctness claim collapses (CLAUDE.md). Forbidden by import-linter `single-engine-importer`. |
| The receipt serve URL | A hand-built `/media/...` or `f"/api/receipts/{id}/"` string in the service | `reverse("receipt-detail", args=[id])` (or `ReceiptReadSerializer.get_url`) | The `receipt-detail` route name is the load-bearing contract (T-04-09); a literal path leaks/desyncs. |
| The categories IDOR scoping | A custom permission check or unscoped `Category.objects.all()` | `TripScopedQuerysetMixin` + `IsTripMember` + `?trip=` filter | DRF object perms do NOT cover list endpoints (Pitfall 10); the scoped queryset is the only correct list-IDOR guard. |
| The categories read-only 405 behavior | Manual method guards / `http_method_names` | `ReadOnlyModelViewSet` | It routes only list/retrieve; writes 405 automatically. Less code, no gap. |
| Money formatting on the wire | `float()` / a JSON number for components/amounts | `str(from_minor(...))` (components) / `str(decimal_field)` (rows) | Float-over-the-wire is the #1 banned antipattern (CLAUDE.md). The SPA parses strings. |
| Category id guessing on the client | The `SEEDED_CATEGORY_IDS={food:1,...}` heuristic | `listCategories(tripId)` | The whole point of FOLLOW-UP-5 — removes the latent multi-trip 400. |

**Key insight:** Every "hard" part of this phase (the split math, the auth-gated receipt URL, the IDOR spine, the money-string boundary) is **already solved and tested elsewhere in the repo**. The phase is correct iff it reuses those seams verbatim instead of reimplementing them.

## Common Pitfalls

### Pitfall 1: Backend serializer shape vs the frontend's anticipatory shape DIVERGE (THE phase risk)
**What goes wrong:** The frontend was built ahead of the backend against an *assumed* shape that does NOT match the CONTEXT-locked backend shape. If backend and frontend are designed independently, the milestone audit's headline win — **"zero field-name mismatches"** — regresses, and the detail page silently renders empty (zod strips unknown keys; a shape mismatch = the data is "absent").

**The concrete divergences (verified by reading both sides):**
| Data | CONTEXT-locked backend shape | Existing frontend shape (today) | Reconciliation |
|------|------------------------------|----------------------------------|----------------|
| who ate / drank | `participations: [{person, ate, drank}]` (rows) | `SharesTable.BreakdownExtras.ate?: number[]` + `drank?: number[]` (id arrays) | **Pick one.** Either backend emits `ate:[ids]`/`drank:[ids]` derived arrays, OR (recommended) backend emits `participations:[{person,ate,drank}]` and the frontend derives the id arrays from it. CONTEXT locks the `participations` rows → **align the frontend** to map rows→ids. |
| who paid | `payments: [{payer, amount}]` | `SharesTable.BreakdownExtras.paid?: [{id, amount}]` | Field name `payer`(backend) vs `id`(frontend) AND key `payments` vs `paid`. **Align the frontend** to `payments:[{payer,amount}]`. |
| food/alcohol components | `breakdown.food_component` / `breakdown.alcohol_component` (strings) | `SharesTable.BreakdownExtras.food_component?`/`alcohol_component?` (strings) — but placed where? CONTEXT puts them **inside `breakdown`**; `SharesTable` reads them off the `SharesBreakdown` (= `BreakdownT & BreakdownExtras`) which it receives AS `result.breakdown`. ✅ Compatible IF the backend nests them in `breakdown`. | Nest `food_component`/`alcohol_component` inside `breakdown` (the sketch does). |
| receipt | `receipt: {id, url}` OR full `ReceiptRead` | `ReceiptPanel` expects a full `ReceiptReadT` (`{id,expense,url,status,uploaded_by,created_at}`) | **Emit the full `ReceiptReadSerializer` shape** so `receipt` parses as `ReceiptRead` and threads straight into `ReceiptPanel` with no adapter. (If minimal `{id,url}`, you must build a partial object for `ReceiptPanel` or relax its prop type.) |

**Why it happens:** Phase 5 deliberately built `SharesTable`/`ReceiptPanel`/`HistoryRow` against a *guessed* "full contract" before the backend existed (documented in their headers as "FOLLOW-UP-1 full-shape"). The guesses are close but not exact.

**How to avoid:** **Make the backend serializer the single source of truth, then update the frontend dto + `SharesTable.BreakdownExtras` + `ReceiptPanel` consumption to match it field-for-field.** Add the real shape to the MSW `tavernaDetail` fixture FIRST (so the frontend tests exercise the true shape), then reconcile the components. The plan-checker / verifier must diff the dto field names against the serializer output (the existing `dto.test.ts` "real-shaped fixtures parse" + "design payloads fail parse" pattern is the gate).

**Warning signs:** the detail page shows the empty placeholder even though the API returns data; a frontend test passes against a fixture whose shape no real backend response matches; `SharesTable` reads `breakdown.paid` while the API sends `payments`.

### Pitfall 2: Breaking the engine's 100% coverage / purity gate
**What goes wrong:** Adding the component fields without a test that exercises them drops `domain/` below the `fail_under = 100` coverage gate (pyproject.toml L32); importing something Django-ish into the engine, or a stray `float`, trips the purity contracts.
**Why it happens:** New DTO fields + new orchestrator lines are new coverage surface.
**How to avoid:** Add a property test asserting `breakdown.food_component + breakdown.alcohol_component == e.total_minor` (exact equality) and that they equal the conftest-resolved components (`valid_expense_with_components` already returns `(expense, food_component, alcohol_component)` — assert `compute_expense_breakdown(e, overlay).food_component == food_component`). Keep all new values `int`/`Decimal` only (no `float`). Run the canonical gates: `python -m pytest tests/domain --cov`, the AST no-float guard (`tests/domain/test_purity.py`), and import-linter (`single-engine-importer` is unaffected — engine-to-engine imports are allowed).
**Warning signs:** `coverage` reports an uncovered line in `orchestrators.py`/`types.py`; `test_purity.py` flags a binary-float use; a `from django...` accidentally added to an engine module.

### Pitfall 3: N+1 queries on the enriched detail (and the categories list)
**What goes wrong:** `_serialize_expense_result` now iterates `expense.participations.all()`, `expense.payments.all()`, `expense.alcohol_lines.all()`, AND `_build_expense_input` already iterates the same three relations + `compute_trip_balances` iterates the whole ledger. Without care this is several extra round-trips per detail call.
**Why it happens:** Each `.all()` on a related manager is a query unless prefetched.
**How to avoid:** This is a single-object detail endpoint at 6-user scale — extra queries are acceptable for v1 (the balances recompute already dominates). If tidiness is wanted, `prefetch_related("participations", "payments", "alcohol_lines", "receipts")` on the `get_object` queryset; but **do not over-engineer** — CONTEXT calls the receipt lookup "one cheap lookup." Note: `_build_expense_input` and the new echo loops both call `.all()` on the same relations; a `prefetch` makes both reuse one cache. Leave as-is for v1 unless a test flags it.
**Warning signs:** a query-count assertion (if any exists) regresses; noticeable latency at scale (not a v1 concern).

### Pitfall 4: `alcohol_lines` qty as a number, or components as numbers
**What goes wrong:** Serializing `qty` or the components as JSON numbers reintroduces float-over-the-wire (the banned antipattern), and the frontend zod `z.string()` parse would then reject them (good — but it's a self-inflicted 400-equivalent on the client).
**Why it happens:** `ln.qty` and `ln.unit_price` are `Decimal` ORM fields; `str(...)` them. The components come from `from_minor(...)` which returns a `Decimal`; `str(...)` them.
**How to avoid:** Always `str(...)` every money/qty value in the service (CC-38 / CC-47b). The existing `_serialize_breakdown` is the template (it `str(from_minor(...))`s every amount). Mirror it.
**Warning signs:** a component renders as `54` not `"54.00"`; a zod parse fails on `food_component` expecting string.

### Pitfall 5: Re-deriving who-ate/drank from the breakdown instead of echoing stored rows
**What goes wrong:** Trying to infer the eater/drinker sets from `per_individual` shares (e.g. "share > 0 ⇒ ate") is WRONG — a person can have a zero share yet have eaten (a €0 comped food split), and food+alcohol sums hide which component a share came from.
**Why it happens:** The breakdown looks like it contains the info; it doesn't (it's post-split totals).
**How to avoid:** Echo the **stored `Participation` rows** (`{person, ate, drank}`) directly — they are the authoritative input. The CONTEXT decision says exactly this ("Input rows echo the stored ORM children").
**Warning signs:** "кто ел" omits a comped eater; "кто пил" is derived from alcohol share instead of the `drank` flag.

## Code Examples

### Engine component property test (exact-equality, INV-2 style)
```python
# Source: pattern from tests/domain/test_properties.py (INV-2) + conftest.valid_expense_with_components
@_SETTINGS
@given(case=valid_expense_with_components())
def test_breakdown_surfaces_components_exactly(case):
    """The new ExpenseBreakdown.food_component/alcohol_component equal the resolved integers,
    and food + alcohol == total (exact; never a fuzzy compare)."""
    e, food_component, alcohol_component = case
    overlay = PayerOverlay(settled_by=())
    bd = compute_expense_breakdown(e, overlay)
    assert bd.food_component == food_component          # exact
    assert bd.alcohol_component == alcohol_component    # exact
    assert bd.food_component + bd.alcohol_component == e.total_minor   # INV-2, by construction
```

### Service enriched-detail test (sqlite-fast, unmarked)
```python
# Source: pattern from tests/backend/test_expenses_services.py (_trip_with_people + create_expense)
def test_detail_carries_components_rows_and_receipt():
    owner, trip, category, people = _trip_with_people(n_people=3)  # category.supports_alcohol=True
    a, b, c = people
    result, _ = services.create_expense(
        trip=trip, actor=owner, category=category, date="2026-05-31", total=Decimal("30.00"),
        participations=[_participation(p) for p in (a, b, c)],
        alcohol=[{"kind": "item", "unit_price": Decimal("6.00"), "qty": Decimal("1")}],
        payments=[_payment(a, "30.00")],
    )
    bd = result["breakdown"]
    assert bd["food_component"] == "24.00" and bd["alcohol_component"] == "6.00"   # strings (CC-38)
    assert {"person": a.id, "ate": True, "drank": False} in result["participations"]
    assert {"payer": a.id, "amount": "30.00"} in result["payments"]
    assert result["alcohol_lines"] == [{"kind": "item", "unit_price": "6.00", "qty": "1.0000"}]  # qty width per model
    assert result["receipt"] is None                                              # no receipt at create
    # then attach_receipt(...) and assert a re-serialize carries {id, url=…receipt-detail…}; detach → null again
```

### Categories endpoint IDOR + read-only test
```python
# Source: pattern from tests/backend/test_expenses_idor.py
def test_categories_scoped_and_readonly(api_client):
    owner = UserFactory(); other = UserFactory()
    trip = create_trip(name="Greek", created_by=owner)
    Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    api_client.force_authenticate(user=owner)
    ok = api_client.get(f"/api/categories/?trip={trip.id}")
    assert ok.status_code == 200 and {c["name"] for c in ok.json()} >= {"Food"}
    assert set(ok.json()[0]) == {"id", "name", "supports_alcohol"}               # explicit fields only
    # non-member → []
    api_client.force_authenticate(user=other)
    assert api_client.get(f"/api/categories/?trip={trip.id}").json() == []
    # missing ?trip= → []
    api_client.force_authenticate(user=owner)
    assert api_client.get("/api/categories/").json() == []
    # read-only → 405 on write
    assert api_client.post("/api/categories/", {"name": "X", "trip": trip.id}).status_code == 405
```

### Frontend dto parse + receipt wiring (Vitest + MSW)
```ts
// Source: pattern from frontend/src/api/dto.test.ts ("real-shaped fixtures parse")
it("ExpenseDetail parses the enriched shape (money as strings)", () => {
  expect(() => ExpenseDetail.parse(greek.tavernaDetail)).not.toThrow();   // fixture enriched first
});
it("a number-money component fails parse (don't trust the wire)", () => {
  const bad = { ...greek.tavernaDetail, breakdown: { ...greek.tavernaDetail.breakdown, food_component: 54 } };
  expect(ExpenseDetail.safeParse(bad).success).toBe(false);
});
```

## State of the Art

| Old (current v1.0 end-state) | New (after Phase 6) | Impact |
|------------------------------|---------------------|--------|
| `GET /api/expenses/:id/` returns `{expense, breakdown{3 lists}, balances}` | + `breakdown.food_component`/`alcohol_component`, `participations[]`, `payments[]`, `alcohol_lines[]`, `receipt` | HIST-02 + RCPT-02 fully observable end-to-end |
| No `GET /api/categories/` (SPA guesses ids 1/2/3) | `GET /api/categories/?trip=` read-only list | EXP-01/EXP-03 multi-trip-safe; real category names |
| `ExpenseBreakdown` has 3 fields | 5 fields (+ 2 int components) | Engine surfaces what it already computed; 100% coverage maintained |
| Detail/history show «Категория #id» | Real category names | Cosmetic GAP-3 closed |

**Deprecated/outdated:** none — purely additive.

## Runtime State Inventory

This is a code-and-serialization phase with **no rename, no migration, no datastore key changes**. Verified explicitly:

| Category | Items Found | Action Required |
|----------|-------------|------------------|
| Stored data | **None.** No new models, no migrations, no field renames. `Category`, `Participation`, `Payment`, `AlcoholLine`, `ReceiptPhoto` all already exist with the needed columns/relations (verified in `models.py`). The enrichment only *reads* existing rows. | none |
| Live service config | **None.** No external service config, no n8n/Datadog/Tailscale. Local Docker only (not running). | none |
| OS-registered state | **None.** No Task Scheduler / pm2 / systemd. | none |
| Secrets/env vars | **None.** No new env vars; `_exponent_for` stays EUR=2 (multi-currency is explicitly out of scope). | none |
| Build artifacts | **None.** No package rename, no egg-info, no compiled artifact. `dto.ts` z.infer types regenerate at TS build (`tsc -b`); the MSW fixtures are test-only. | none — `npm run build` (tsc) recompiles types automatically |

**The canonical question** — "after every file is updated, what runtime systems still have stale state?" — answer: **nothing**. There is no persisted representation of the new serializer fields (they are derived on read); the categories endpoint reads existing seeded `Category` rows.

## Common Pitfalls (cross-check) — already covered above
(See Pitfalls 1–5.)

## Validation Architecture

> `workflow.nyquist_validation = true` (config.json) — this section is REQUIRED and drives VALIDATION.md.

### Test Framework
| Property | Value |
|----------|-------|
| Backend framework | pytest ~=9.0 + pytest-django ~=4.12 + hypothesis ~=6.155 + factory_boy ~=3.3 (verified `requirements-dev.txt`) |
| Backend config | `pyproject.toml` `[tool.pytest.ini_options]` — `DJANGO_SETTINGS_MODULE=config.settings.dev`, `pythonpath=["backend"]`, `testpaths=["tests"]`, marker `postgres` |
| Backend DB default | sqlite-fast (`DJANGO_TEST_DB` default); `@pytest.mark.postgres` skipped locally — **NEVER gate a correctness check behind it** (CLAUDE.md) |
| Backend quick run | `python -m pytest tests/domain -q` (engine) / `python -m pytest tests/backend/test_expenses_services.py tests/backend/test_expenses_idor.py -q` (service+IDOR) |
| Backend full suite | `python -m pytest -q` (domain + backend) |
| Engine coverage gate | `python -m pytest tests/domain --cov` → `fail_under = 100` (pyproject.toml L32) |
| Purity gates | `tests/domain/test_purity.py` (AST no-float) + import-linter `python -c "import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())"` |
| Frontend framework | Vitest 4.1.7 + @testing-library/react 16.3.2 + MSW 2.14.6 (verified `frontend/package.json`) |
| Frontend run | `npm run test` (= `vitest run`) from `frontend/`; build smoke `npm run build` (= `tsc -b && vite build`) |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| HIST-02 | `ExpenseBreakdown` surfaces `food_component`/`alcohol_component` exactly; `food+alcohol==total` | unit (property, exact-equality) | `python -m pytest tests/domain/test_properties.py -k component -x` | ❌ Wave 0 (add to test_properties.py) |
| HIST-02 | Detail response carries components (strings) + `participations`/`payments`/`alcohol_lines` rows | unit (service) | `python -m pytest tests/backend/test_expenses_services.py -k "detail or component or rows" -x` | ❌ Wave 0 (extend file) |
| HIST-02 | `SharesTable` renders components + кто ел/пил/платил from the real shape | component | `npm run test -- SharesTable` (from frontend/) | ⚠️ exists (SharesTable.test? — verify); align to real shape |
| RCPT-02 | Detail carries `receipt:{…}` for an ACTIVE receipt; `null` at create; `null` after detach | unit (service) | `python -m pytest tests/backend/test_expenses_services.py -k receipt -x` | ❌ Wave 0 |
| RCPT-02 | `ExpenseDetailPage` threads `receipt` into `ReceiptPanel` (img = auth-gated url) | component (RTL+MSW) | `npm run test -- ExpenseDetailPage` | ✅ exists (`ExpenseDetailPage.test.tsx`) — update fixture+assertion |
| EXP-01/03 | `GET /api/categories/?trip=` returns `{id,name,supports_alcohol}`, membership-scoped, `[]` for non-member/missing trip, 405 on write | endpoint (IDOR) | `python -m pytest tests/backend/test_categories_api.py -x` | ❌ Wave 0 (new file) |
| EXP-01/03 | `listCategories` zod-parses `Category[]`; AddExpensePage resolves real ids; history/detail show real names | unit + component | `npm run test -- dto AddExpensePage HistoryPage` | ✅ partially (dto.test.ts, AddExpensePage.test.tsx, HistoryRow.test.tsx) — extend |
| (regression) | Engine 100% coverage + purity + import-linter still green | gate | `python -m pytest tests/domain --cov` + import-linter cmd | ✅ exists |
| (regression) | `dto.test.ts` design-shape payloads still FAIL parse (no field-name regression) | unit | `npm run test -- dto` | ✅ exists |

### Sampling Rate
- **Per task commit:** the touched layer's quick run — engine `python -m pytest tests/domain -q` after engine edits; `python -m pytest tests/backend/test_expenses_services.py tests/backend/test_categories_api.py -q` after backend edits; `npm run test -- <changed feature>` after frontend edits.
- **Per wave merge:** backend `python -m pytest -q` + engine `--cov` (must stay 100%) + import-linter; frontend `npm run test` + `npm run build` (tsc clean).
- **Phase gate (before `/gsd-verify-work`):** full backend suite green, engine 100% coverage, both import-linter contracts KEPT, AST no-float green, full frontend `vitest run` green, `tsc -b && vite build` green.

### Observable behaviors to validate (the Nyquist "did it actually work" assertions)
- **HIST-02:** open an expense → "Состав счёта" shows Еда + Алкоголь amounts (server strings) AND "кто ел / кто пил / кто платил" show the right people — not the empty placeholder. Engine: `food+alcohol==total` holds for all generated inputs (exact).
- **RCPT-02:** attach a receipt, reload the detail → the thumbnail renders from `GET /api/receipts/:id/` (not the empty "attach" state); detaching → back to empty. The `receipt` survives a fresh GET (the WR-07 mutation-state workaround is no longer load-bearing).
- **EXP-01/EXP-03:** on a 2nd+ trip (cross-session deep-link to `/trips/:id/expenses/new`) the category chips resolve to that trip's real ids (no 400); detail + history show real category names, never «Категория #id».
- **No regression:** the milestone "zero field-name mismatch" property holds — every new dto field name equals the serializer output (Pitfall 1 gate).

### Wave 0 Gaps
- [ ] `tests/domain/test_properties.py` — add the `food_component`/`alcohol_component` exact-equality property (reuse `valid_expense_with_components`).
- [ ] `tests/backend/test_expenses_services.py` — add enriched-detail assertions (components strings + rows + receipt null→present→null).
- [ ] `tests/backend/test_categories_api.py` — NEW: scoping (`[]` non-member/missing trip), `{id,name,supports_alcohol}` fields, 405-on-write, positive-control member-sees-own.
- [ ] `frontend/src/test/fixtures/greek-trip.ts` — enrich `tavernaDetail` with the real `breakdown.food_component`/`alcohol_component` + `participations`/`payments`/`alcohol_lines` + `receipt`; add a categories fixture array.
- [ ] `frontend/src/test/handlers.ts` — add `http.get("*/api/categories/", …)` returning the categories fixture.
- [ ] `frontend/src/api/dto.test.ts` — add `ExpenseDetail` parse-pass + a number-money component fail-case; add a `Category[]` list parse.
- [ ] Framework install: none (all test tooling already present).

*(No new framework needed; all gaps are new test files/fixtures atop existing infrastructure.)*

## Security Domain

> `security_enforcement = true`, `security_asvs_level = 1`, `security_block_on = "high"` (config.json). This section is required.

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes (inherited) | `IsAuthenticated` on the new viewset (401 for unauth) — same as every domain route |
| V3 Session Management | no | unchanged (cookie-JWT spine untouched) |
| V4 Access Control | **yes (primary)** | `TripScopedQuerysetMixin` + `IsTripMember` + `?trip=` filter → list-IDOR fix; non-member/foreign trip → `[]`. The ACTIVE-receipt lookup respects the existing membership-gated serve endpoint (the detail only exposes an `id`+`url`; the bytes are still auth-gated at `GET /api/receipts/:id/`). |
| V5 Input Validation | yes | Categories endpoint is read-only (no write surface); explicit serializer `fields` (never `__all__`, T-02-19); `?trip=` is used only as a queryset filter (no injection — Django ORM parameterizes). |
| V6 Cryptography | no | no crypto touched |

### Known Threat Patterns for {Django/DRF additive read endpoints}
| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| List-IDOR (object perms don't cover lists) | Information disclosure | Membership-scoped `get_queryset` on the categories list (the established Pitfall-10 fix); a non-member naming a foreign `?trip=` gets `[]`, never a 200 leak |
| Mass-assignment via the new serializer | Tampering | `ReadOnlyModelViewSet` (no write actions → 405) + explicit `read_only_fields = fields` |
| Receipt id/url leak in the detail to a non-member | Information disclosure | The detail itself is already membership-gated (`get_object` scoped); the `url` points at the auth-gated `receipt-detail` (bytes never served to a non-member; existence not leaked — 404 there). No new exposure. |
| Cross-trip category reference (already mitigated upstream) | Tampering | `ExpenseWriteSerializer.validate` already rejects a foreign `category` (same-trip guard, L155); the categories endpoint simply lets the client *not need* the guess. |
| Engine-purity bypass (Django leaking into `domain/`) | Tampering | import-linter `domain-purity` + `single-engine-importer` contracts (unchanged; engine-to-engine imports for the recompute are allowed) |

**Block-on assessment:** No `high` security findings — the phase adds one read-only, membership-scoped endpoint and additive read-only serialization. The single material risk is functional (Pitfall 1 shape divergence), not a security gap.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Adding two **defaulted** int fields to the `slots=True, frozen=True` `ExpenseBreakdown` dataclass works on Python 3.11.9 and does not break existing direct `ExpenseBreakdown(...)` constructions in tests. | Pattern 1 | Low — if a direct construction breaks, make the fields required and update the few test constructions; verified slots+defaults work on 3.11 generally, but the exact test call sites were not all enumerated. |
| A2 | `expense.alcohol_lines.all()` qty serializes as `"1.0000"` (4 dp per `AlcoholLine.qty = DecimalField(decimal_places=4)`). | Code Examples | Low — cosmetic; the frontend `qty` is `z.string()` and display-only. The exact dp width in the string should be confirmed against `str(Decimal)` of a stored value. |
| A3 | A `SharesTable.test.tsx` may or may not exist; the Validation table marks it "verify". | Validation | Low — if absent, add a component test; if present, align it. Does not change the plan's shape. |
| A4 | `ReceiptReadSerializer(active_receipt).data` is the recommended `receipt` payload (full shape) vs the minimal `{id,url}`. This is a *recommendation*, not a locked decision — CONTEXT literally says `{id,url}`. | Pattern 2 / Pitfall 1 | Medium — the planner must pick one and make the frontend dto match. The recommendation reduces frontend churn; the minimal form is also valid if the frontend `receipt` schema is reduced accordingly. **Needs the planner's explicit choice.** |

**If this table is empty:** it is not — A4 in particular is a decision the planner must lock (receipt shape: full `ReceiptRead` vs minimal `{id,url}`), and it directly drives the frontend dto + `ReceiptPanel` wiring.

## Open Questions (RESOLVED)

> All three locked during planning — see CONTEXT.md `<decisions>` + the five PLAN.md actions.

1. **Receipt payload shape: full `ReceiptRead` or minimal `{id, url}`?**
   - What we know: CONTEXT says `{id, url}`. The frontend `ReceiptPanel` consumes a full `ReceiptReadT`, and `ReceiptReadSerializer` already produces the full shape with the load-bearing `url` reverse.
   - What's unclear: whether to honor the literal `{id,url}` (and reduce the frontend `receipt` schema to `{id,url}`) or emit the full serializer (zero frontend adapter).
   - Recommendation: **emit the full `ReceiptReadSerializer` shape**; it threads straight into `ReceiptPanel` and matches the existing `ReceiptRead` zod schema, eliminating a mismatch. If the planner prefers the literal `{id,url}`, reduce `ExpenseDetail.receipt` to `z.object({id, url}).nullable()` and relax `ReceiptPanel`'s prop. Either is correct; lock it before coding.
   - **RESOLVED:** emit the full `ReceiptReadSerializer` shape (06-02 Task 1); `ExpenseDetail.receipt = ReceiptRead.nullable()` (06-04 Task 1) — zero frontend adapter.

2. **`participations`/`payments` field placement: top-level vs inside `breakdown`?**
   - What we know: CONTEXT lists them as top-level result keys (`participations:[…]`, `payments:[…]`), while `food_component`/`alcohol_component` go *inside* `breakdown`. The frontend `SharesTable` reads `ate`/`drank`/`paid`/`food_component`/`alcohol_component` ALL off the `SharesBreakdown` object (= `result.breakdown` widened).
   - What's unclear: if the backend puts `participations`/`payments` at the top level but `SharesTable` reads them off `breakdown`, the frontend must either (a) merge them into the breakdown object before passing to `SharesTable`, or (b) `SharesTable` reads them from a new prop.
   - Recommendation: keep components inside `breakdown` (matches `SharesTable` today) and pass `participations`/`payments`/`alcohol_lines` as **separate props** to `SharesTable` (cleaner than merging), OR have `ExpenseDetailPage` compose a single `SharesBreakdown` object from the parsed parts. Decide during planning; it's a frontend-internal wiring choice, not a contract change.
   - **RESOLVED:** components stay inside `breakdown`; `participations`/`payments`/`alcohol_lines` are top-level result keys; `ExpenseDetailPage` derives `ate`/`drank`/`paid` from the rows before passing to `SharesTable` (06-04 Task 2).

3. **Reuse `tripCategories` cache key or add a `categories` key?**
   - What we know: `queryKeys.tripCategories` (`['trip-categories', id]`) is currently seeded ONLY from the setup response. The fetched list is conceptually the same data.
   - Recommendation: add a distinct `queryKeys.categories(tripId)` (`['categories', id]`) for the fetched list to avoid conflating the opportunistic setup-seed cache with the authoritative fetch; AddExpensePage can read either, preferring the fetched one. Claude's discretion.
   - **RESOLVED:** distinct `queryKeys.categories(tripId)` (`['categories', id]`) added for the fetched list (06-04 Task 1).

## Environment Availability

> The phase has **no external runtime dependencies** beyond the already-installed local toolchain. Docker/Postgres are explicitly out of scope.

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Python | backend + engine tests | ✓ | 3.11.9 (CLAUDE.md; Docker targets 3.13) | — |
| pytest / pytest-django / hypothesis / factory_boy | backend + engine tests | ✓ | 9.0 / 4.12 / 6.155 / 3.3 (`requirements-dev.txt`) | — |
| Node + npm | frontend build/test | ✓ | (frontend toolchain present; `npm run test`/`build` are the gates) | — |
| Vitest / @testing-library/react / MSW | frontend tests | ✓ | 4.1.7 / 16.3.2 / 2.14.6 | — |
| PostgreSQL (daemon) | jsonb-fidelity tests | ✗ | — | sqlite-fast default; `@pytest.mark.postgres` skipped (correctness asserted unmarked) — and this phase adds **no** jsonb-dependent logic |
| Docker (daemon) | live compose smoke | ✗ | — | deferred to HUMAN-UAT (CLAUDE.md); this phase changes no compose/topology |

**Missing dependencies with no fallback:** none.
**Missing dependencies with fallback:** Postgres/Docker — both explicitly out of scope for this phase; the entire change set is exercisable on sqlite-fast + Vitest with no Docker.

## Sources

### Primary (HIGH confidence — read directly in-repo this session)
- `domain/types.py` (ExpenseBreakdown L133-150), `domain/split.py` (component resolution L46-93, L149-155), `domain/orchestrators.py` (compute_expense_breakdown L42-89), `domain/__init__.py` (re-export surface) — the engine change site.
- `backend/apps/expenses/services.py` (`_serialize_breakdown` L175-190, `_serialize_expense_result` L193-225, `compute_trip_balances`, `_build_expense_input`) — the detail enrichment site.
- `backend/apps/expenses/views.py` (ExpenseViewSet IDOR spine L101-157, retrieve L218-226), `backend/apps/expenses/urls.py` (flat router), `backend/apps/common/mixins.py` (TripScopedQuerysetMixin), `backend/apps/common/permissions.py` (IsTripMember), `backend/apps/trips/models.py` (Category L139-154), `backend/apps/trips/views.py`/`serializers.py` (Person CRUD analog) — the categories endpoint pattern.
- `backend/apps/expenses/serializers.py` (ReceiptReadSerializer.get_url L419-425, explicit-fields convention), `backend/apps/expenses/models.py` (ReceiptPhoto + `objects`/`all_objects`, related_name="receipts").
- `frontend/src/api/dto.ts` (Category L171, ExpenseResult/Breakdown/ReceiptRead), `frontend/src/api/trips.ts`/`expenses.ts`/`receipts.ts` (wrappers), `frontend/src/features/expense-detail/{ExpenseDetailPage,SharesTable,ReceiptPanel}.tsx` (the L270 `receipt={null}`, BreakdownExtras shape), `frontend/src/features/add-expense/AddExpensePage.tsx` (L584 SEEDED_CATEGORY_IDS, L616 resolveCategoryIds), `frontend/src/features/history/{HistoryPage,HistoryRow}.tsx` (categoryResolver L98-100).
- `tests/domain/test_properties.py` + `tests/domain/conftest.py` (INV-2, `valid_expense_with_components`), `tests/backend/test_expenses_services.py` + `test_expenses_idor.py` (service + IDOR patterns), `frontend/src/test/{handlers.ts,fixtures/greek-trip.ts}` + `frontend/src/api/dto.test.ts` (MSW + parse-test seams).
- `pyproject.toml` (pytest config, 100% coverage gate), `.importlinter` (both contracts), `requirements-dev.txt`/`requirements.txt`/`frontend/package.json` (verified framework versions 2026-05-31).
- `.planning/v1.0-MILESTONE-AUDIT.md` (FOLLOW-UP-1/5 spec, GAP-1/2, "What Closes the Gaps" L275-289), `.planning/REQUIREMENTS.md` (HIST-02/RCPT-02/EXP-01/EXP-03 + traceability), `.planning/STATE.md`, `06-CONTEXT.md`.

### Secondary (MEDIUM)
- None needed — no external lookups; the entire surface is in-repo and authoritative.

### Tertiary (LOW)
- None.

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH — zero new packages; all versions verified from lockfiles.
- Architecture (engine extension, detail enrichment, categories endpoint): HIGH — every change site read directly; patterns copied from existing, tested code.
- Pitfalls: HIGH for the shape-divergence (Pitfall 1) — verified by reading both backend CONTEXT shape and the actual frontend `BreakdownExtras`/`ReceiptPanel` consumption; this is the one real risk and it is precisely characterized.

**Research date:** 2026-05-31
**Valid until:** 2026-06-30 (stable — in-repo, no fast-moving external deps). Re-verify only if `domain/`, `services.py`, `dto.ts`, or the frontend detail/add-expense features change before planning.
