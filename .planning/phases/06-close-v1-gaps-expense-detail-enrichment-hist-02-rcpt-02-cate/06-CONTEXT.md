# Phase 6: Close v1 gaps: expense-detail enrichment (HIST-02/RCPT-02) + categories endpoint (EXP-01/03) - Context

**Gathered:** 2026-05-31
**Status:** Ready for planning

<domain>
## Phase Boundary

Close the three end-to-end gaps the v1.0 milestone audit (`.planning/v1.0-MILESTONE-AUDIT.md`,
`status: gaps_found`) flagged as **partial**, via two scoped backend endpoints + their frontend
wiring + a docs reconciliation. No new product surface — every UI section already exists and
currently renders empty/placeholder because the data isn't served yet.

**In scope (exactly the audit's FOLLOW-UP-1 + FOLLOW-UP-5):**

- **FOLLOW-UP-1 — enrich `GET /api/expenses/:id/`** → closes **HIST-02** ("open any expense to see
  its full breakdown: who ate/drank/paid, food/alcohol split, per-payer shares") and **RCPT-02**
  ("view the receipt photo attached to an expense" from the detail surface on reload).
  The detail response today (`services._serialize_expense_result`) returns only
  `{expense, breakdown:{per_individual,per_payer_charge,per_payer_balance}, balances}`. It must
  also carry the food/alcohol split, the who-ate/drank/paid input rows, the who-paid rows, and the
  active receipt reference.
- **FOLLOW-UP-5 — add `GET /api/categories/?trip=:id`** → closes the **EXP-01/EXP-03** latent
  multi-trip defect (the `SEEDED_CATEGORY_IDS={food:1,store:2,exc:3}` fallback posts a foreign
  category id → 400 on any 2nd+ trip reached cross-session) and the cosmetic «Категория #id»
  display on the detail/history pages.
- **Docs** — reconcile the `REQUIREMENTS.md` traceability so HIST-02/RCPT-02/EXP-01/EXP-03 are
  honestly fully-satisfied once the code lands; MEMBER-02 stays `[~]` (a documented backlog cut).

**Out of scope (explicitly deferred — do NOT pull in):**

- MEMBER-02 "invite registered users" — separate consented invite/link-token endpoint, backlog.
- Multi-currency `minor_units`-on-Trip (IN-01) — the v2 epoch.
- Category create/edit/CRUD — categories are seeded at trip-setup; v1 read-only.
- Docker/Postgres operational UAT smokes — deferred to a Docker host (CLAUDE.md dev-host
  constraint); not closable here.

</domain>

<decisions>
## Implementation Decisions

### Area 1 — Expense-detail enrichment (FOLLOW-UP-1, backend)
- **Surface food/alcohol by extending the pure engine `ExpenseBreakdown` DTO.** `food_component`
  and `alcohol_component` are already computed in `domain/split.py` (L149-155) but discarded;
  thread them out onto `domain.types.ExpenseBreakdown` (and `compute_expense_breakdown` /
  `split_expense`) as integer minor units so the money math stays in the 100%-covered engine — the
  service only `from_minor → str`-serializes them. Do NOT re-derive the alcohol aggregation in
  `services.py` (that would duplicate calc and violate single-source-of-truth).
- **Enrich the shared `_serialize_expense_result`** so create/edit/retrieve/idempotency-replay all
  return ONE shape (the frontend `ExpenseResult` zod schema is already shared; zod strips unknown
  keys so growth is non-breaking). `receipt` is simply `null` at create time (no receipt yet) and
  populated on retrieve when one exists.
- **Input rows echo the stored ORM children:** `participations:[{person, ate, drank}]`,
  `payments:[{payer, amount}]` (money as decimal strings, CC-38), and
  `alcohol_lines:[{kind, unit_price, qty}]` for the "Состав счёта" section. Person/payer are ids
  (the frontend already resolves person names from its roster); `qty` stays a string (Decimal, CC-47b).
- **`receipt: {id, url} | null`** — reuse the existing auth-gated `ReceiptReadSerializer` shape
  (the `url` reverses `receipt-detail`); the ACTIVE receipt only (the `objects` manager, so a
  detached receipt resolves to `null`). One cheap lookup on the retrieve path.

### Area 2 — Categories endpoint (FOLLOW-UP-5, backend)
- **`GET /api/categories/?trip=<id>`** — a flat DefaultRouter route (matches the audit's spec AND
  the existing collection pattern: `/api/expenses/`, `/api/settlements/` are flat with `?trip=`;
  only the balances/reports SINGLETONS are nested). Resolve the trip from the `?trip=` query param.
- **Read-only list** (`ReadOnlyModelViewSet`, list + retrieve) — categories are seeded by
  `setup_trip`; v1 has no category mutation. Reuse `TripScopedQuerysetMixin` + `IsTripMember`.
- **Serializer fields `{id, name, supports_alcohol}`** — matches the existing `Category` zod schema
  (`frontend/src/api/dto.ts`) verbatim; `supports_alcohol` drives the food/alcohol UI gate.
- **Membership-scoped to the `?trip=` param**: filter `trip_id=<param>` AND
  `trip__memberships__user=request.user` (distinct) so a non-member or a missing/foreign trip gets
  `[]` — the established list-IDOR fix (object perms don't cover lists, Pitfall 10). Explicit serializer
  `fields` (never `__all__`).

### Area 3 — Frontend wiring, docs & tests
- **AddExpensePage:** replace the `SEEDED_CATEGORY_IDS` fallback (AddExpensePage.tsx:584) with a
  real `listCategories(tripId)` query against the new endpoint — fixes the latent multi-trip 400.
- **Category names:** render the real `name` from the categories query on the detail and history
  pages (replace the «Категория #id» placeholder) — closes cosmetic GAP-3.
- **dto.ts:** add a categories list wrapper (`Category[]`) and widen the detail/`ExpenseResult`
  schema (or a dedicated `ExpenseDetail`) with `food_component`/`alcohol_component`,
  `participations[]`, `payments[]`, `alcohol_lines[]`, and `receipt: ReceiptRead|null`. Keep money
  as `z.string()` (never `z.number()`); the SPA does ZERO money math (display only).
- **Docs:** reconcile `REQUIREMENTS.md` traceability — HIST-02/RCPT-02/EXP-01/EXP-03 fully
  satisfied + annotate "closed in Phase 6"; MEMBER-02 stays `[~]` deferred-to-backlog.
- **Tests (correctness-first, CLAUDE.md):** backend — engine tests for the new component fields
  (exact-equality, the `Σ food+alcohol == total` invariant); service/endpoint tests for the
  enriched detail (food/alcohol/participations/payments/receipt present; detached receipt → null)
  and the categories endpoint (membership scoping, `[]` for non-member/missing trip, read-only
  405s on write). Frontend — dto parse tests for the widened schema; wiring tests for the
  categories query + the detail page consuming the real receipt + the AddExpensePage fallback removal.

### Claude's Discretion
- Exact serializer/view file placement (extend `apps.expenses.serializers`/`views` vs a small new
  module), the precise dto.ts schema split (extend `ExpenseResult` vs add `ExpenseDetail`), and
  whether the categories list lives in `api/trips.ts` or a new `api/categories.ts` — all at the
  planner's discretion, following existing conventions.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- **`domain/split.py` L149-155** already computes `alcohol_component` (`_resolve_alcohol_component`)
  and `food_component = total_minor − alcohol_component`; **`domain/types.py:134` `ExpenseBreakdown`**
  is the frozen DTO to extend (currently `per_individual`/`per_payer_charge`/`per_payer_balance`).
- **`backend/apps/expenses/services.py`** — `_serialize_breakdown` (L175-190) +
  `_serialize_expense_result` (L193-225) is the SOLE detail shape (shared by create/edit/retrieve/
  idempotency-replay). `services.py` is the ONLY engine importer (`.importlinter`
  single-engine-importer carve-out) — all new money serialization lives here.
- **`Category`** model is in `apps.trips.models` (FK `trip`, fields `name`, `supports_alcohol`),
  seeded by `services.setup_trip` (`_DEFAULT_CATEGORIES`: Food=alcohol-capable, Store, Excursion).
- **`ReceiptReadSerializer`** (apps.expenses.serializers) already emits `{id,expense,url,status,
  uploaded_by,created_at}` with `url` reversing `receipt-detail` — reuse for the detail `receipt`.
- **IDOR spine to copy:** `TripScopedQuerysetMixin` + `IsTripMember` + the `_scoped_trip()`
  `?trip=`-param pattern (ExpenseViewSet/SettlementViewSet). `ReadOnlyModelViewSet` registered on
  the `DefaultRouter` in `apps/expenses/urls.py` (or trips/urls — planner's call, but the audit
  + existing collections favor the expenses flat router).
- **Frontend:** `dto.ts` already has `Category {id,name,supports_alcohol}`, `Breakdown`,
  `ExpenseResult`, `ReceiptRead`. `ExpenseDetailPage.tsx:270` hard-codes `receipt={null}`;
  `SharesTable.tsx` + the "Состав счёта"/"кто ел/пил/платил" sections already exist and render
  empty today. `AddExpensePage.tsx:584` holds `SEEDED_CATEGORY_IDS`. `HistoryRow.tsx` shows
  «Категория #id».

### Established Patterns
- **Money:** integer minor units in the engine, `Decimal` at boundaries, decimal STRINGS on the
  wire (CC-38) — NEVER float, NEVER a JSON number. SPA does zero money math (display only, `Intl`).
- **Thin views → fat services → pure engine.** Views never import the engine; serializers use
  explicit `fields` (never `__all__`); server-set fields read-only.
- **Soft-delete only** + append-only audit; every list `get_queryset` membership-scoped (list-IDOR).
- **zod at the wire boundary** — parse every response; `z.string()` for money; unknown keys stripped.

### Integration Points
- Backend: extend `domain.types.ExpenseBreakdown` + `domain/orchestrators.py`/`split.py`; enrich
  `services._serialize_expense_result`; new `CategoryViewSet` + serializer + router registration in
  `apps/expenses/` (or `apps/trips/`); reconcile `.planning/REQUIREMENTS.md`.
- Frontend: new `listCategories` wrapper + zod `Category[]`; widen detail dto; wire AddExpensePage,
  ExpenseDetailPage (receipt + components + rows), HistoryRow/detail category names.
- Contracts to honor: `dto.ts` field names must mirror the new serializer EXACTLY (the milestone
  audit's headline win is "zero field-name mismatches" — do not regress it).

</code_context>

<specifics>
## Specific Ideas

- The milestone audit (`.planning/v1.0-MILESTONE-AUDIT.md`) is the authoritative spec for this
  phase — "What Closes the Gaps" (L275-289) enumerates FOLLOW-UP-1 + FOLLOW-UP-5 + the doc
  reconciliation precisely. Plan against it.
- Audit correction to honor: HIST-02's per-payer SHARES already render live (Phase 5 under-claimed);
  only the food/alcohol components + input rows are missing. Don't rebuild the shares table.
- Keep the engine extension minimal and exact: `food_component + alcohol_component == total_minor`
  is an invariant (INV-style, exact-equality) — assert it; the existing `ALCOHOL_EXCEEDS_TOTAL`
  guard (split.py L150) already bounds the alcohol side.

</specifics>

<deferred>
## Deferred Ideas

- MEMBER-02 invite-registered-users (consented invite/link-token endpoint) — backlog.
- Multi-currency `minor_units` on Trip (IN-01) — v2 epoch.
- Category create/edit CRUD — out of v1 (read-only list only).
- Docker/Postgres operational UAT smokes (DEL-01 live compose, jsonb fidelity, media-volume
  persistence, concurrency, CSRF/400/Intl behavioural) — deferred to a Docker host per CLAUDE.md.
- Nyquist `nyquist_compliant` frontmatter drift on P1/P2/P4 — bookkeeping only (run
  `/gsd-validate-phase` if desired); not a Phase 6 concern.

</deferred>
