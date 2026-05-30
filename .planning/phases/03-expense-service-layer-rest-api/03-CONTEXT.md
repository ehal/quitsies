# Phase 3: Expense Service Layer & REST API - Context

**Gathered:** 2026-05-31
**Status:** Ready for planning
**Mode:** Smart discuss (autonomous pre-flight)

<domain>
## Phase Boundary

A Django-aware service layer bridges ORM rows to the pure `domain/` engine's DTOs inside atomic transactions, and exposes the guided flows over a DRF API: composite expense entry (category, per-individual participation, alcohol by-volume/by-item, multi-payer), recompute-on-read balances, full history with breakdowns, edit + soft-delete (actor+reason), settle-up entries, and category/person spend reports.

In scope: Expense + Payment + Participation + AlcoholLine + Settlement models (trip-scoped, soft-deletable), the per-expense overlay snapshot, the `apps/expenses/services.py` ORM↔DTO bridge that is the SOLE caller of `domain/`, the composite expense-entry endpoint, balances/history/breakdown/reports endpoints, edit/soft-delete/restore endpoints, and the DRF exception handler mapping `DomainValidationError` → HTTP 400.

Out of scope: React UI (Phase 5); receipt photo upload (Phase 4); CSV/PDF export (v2); global debt-simplification (v2); Telegram bot / mobile (v2). Reuses Phase 2 primitives (SoftDeleteModel, TripScopedQuerysetMixin, IsTripMember, write_audit/disable, Trip/Person/Membership/Category, JWT auth).
</domain>

<decisions>
## Implementation Decisions

### Expense data model & per-expense overlay snapshot (CC-23)
- Normalized models: `Expense`(trip, category FK, date, total [Decimal], status, created_by) with child rows `Payment`(expense, payer Person, amount [Decimal]), `Participation`(expense, person, ate bool, drank bool), `AlcoholLine`(expense, kind=volume|item, unit_price [Decimal], qty). All trip-scoped + soft-deletable.
- `Expense.overlay_snapshot` is a JSONField capturing the {person_id → settled_by payer_id} mapping AS-OF creation/edit; it is the input passed to `domain.roll_up_to_payers`, so changing a Person's live `settled_by` later never rewrites historical balances (CC-23).
- Money stored as `DecimalField` (currency major units); converted to integer minor units via `domain.money.to_minor` at the service boundary before calling the engine; engine returns minor; responses serialize money as exact Decimal strings (CC-38) — never float.
- `Category` (Phase 2) gains a `supports_alcohol` flag; the alcohol sub-split is allowed only for food-type categories. Default categories (Food / Store / Excursion) seeded per trip.

### Guided composite expense-entry API
- ONE composite `POST /api/trips/{trip_id}/expenses/` accepting the full nested payload (category, date, total, participations[ate/drank], alcohol{method, lines[]}, payments[payer, amount]), validated + created in a single `transaction.atomic()`; returns the freshly computed split + balances.
- A DRF custom exception handler maps `domain.DomainValidationError` → HTTP 400 `{ "code": <stable code>, "detail": ... }`. Rejections covered: Σpayments ≠ total (CC-17/CC-51/CC-53), alcohol>0 with no drinker (CC-11), positive total with no participant (CC-09/CC-34), negative total (CC-46/NEGATIVE_TOTAL), invalid alcohol line (ALCOHOL_LINE_INVALID), ambiguous multi-payer-multi-debtor (AMBIGUOUS_MULTI_PAYER_NETTING).
- Money on the wire: requests accept Decimal strings; responses emit exact Decimal strings (CC-38). `COERCE_DECIMAL_TO_STRING=True`.
- Optional `Idempotency-Key` request header dedupes duplicate submissions within a trip (store key → created expense; return the existing result on replay).

### Balances, history & reports
- `GET /api/trips/{trip_id}/balances/` recomputes "who owes whom" from the ACTIVE ledger on every read (no stored/mutable balance column), feeding each expense's `overlay_snapshot` into `domain.compute_balances` → pairwise-net edges (+ each Settlement folded in).
- History: `GET /api/trips/{trip_id}/expenses/` is cursor-paginated and includes active + disabled rows (disabled flagged); `GET /api/expenses/{id}/` returns the full breakdown (who ate/drank/paid, food/alcohol split, per-payer shares).
- Reports: `GET /api/trips/{trip_id}/reports/` returns spend-by-category and spend-by-person/payer aggregations from the active ledger (v1 summaries; CSV/PDF export is v2).
- Settle-up: a dedicated `Settlement`(trip, from_payer, to_payer, amount, date, status) model; folded into `compute_balances` as a direct payer→payer signed entry that reduces the corresponding pairwise debt; appears in history; soft-deletable + audited.

### Edit / soft-delete / audit endpoints & service layer
- Edit = in-place update of the expense + its child rows inside `transaction.atomic()`, with a `write_audit()` before/after snapshot (the audit log IS the version history — CC-26/CC-36); balances recompute on next read. No append-only expense versioning.
- Soft-delete: a `disable` action / `DELETE /api/expenses/{id}/` requires a `reason`; uses the Phase-2 `disable(obj, actor, reason)` primitive (writes audit); the expense contributes 0 to balances yet remains visible (flagged) in history; reversible.
- Restore: `POST /api/expenses/{id}/restore/` re-enables (audited). Re-disabling an already-disabled expense → 409 / no-op (CC-71).
- Architecture: `backend/apps/expenses/services.py` is the ORM↔DTO bridge and the ONLY module that imports/calls `domain/`. Thin DRF views → fat service → pure engine. Every multi-row write is wrapped in `transaction.atomic()`.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `domain/` engine: `compute_expense_breakdown`, `compute_balances`, `split_expense`, `roll_up_to_payers`, `net_balances`, `apply_rounding`, `to_minor`/`from_minor`, the DTOs (`PayerOverlay`, `Edge`, `ExpenseBreakdown`), and `DomainValidationError` (codes incl. ALCOHOL_LINE_INVALID, AMBIGUOUS_MULTI_PAYER_NETTING, NEGATIVE_TOTAL).
- Phase 2 backend: `SoftDeleteModel` + managers, `TripScopedQuerysetMixin`, `IsTripMember`, `write_audit()`/`disable()` (audit app), Trip/Membership/Person(settled_by)/Category models, custom email User + cookie-JWT auth, the DRF exception-handling + serializer-explicit-fields conventions established in 02-04's fixes.

### Established Patterns
- Trip-scoped `get_queryset` everywhere (IDOR fix); explicit serializer fields (no `__all__`); read-only server-set fields (trip/created_by/status); overlay validated same-trip + single-level; money never float; tests on sqlite-fast (+ `@pytest.mark.postgres` for JSONB fidelity).

### Integration Points
- `apps/expenses/services.py` builds domain DTOs from ORM rows and calls the engine. The composite endpoint + balances/reports consume it. Phase 5 (React) consumes this API; Phase 4 (receipts) attaches to the Expense model created here.

</code_context>

<specifics>
## Specific Ideas

- The `overlay_snapshot` must be captured at create AND re-captured on edit (the edit reflects the overlay as-of the edit) — but a later live `settled_by` change must NOT retroactively alter it. This is the CC-23 guarantee; add an explicit test.
- Balances are ALWAYS recomputed from the active ledger — never persist a balance column (CC-67/CC-25 soft-delete correctness depends on this).
- Run the full domain corner-case contract conceptually through the API: the composite endpoint's validation must produce the exact rejection codes the engine raises, surfaced as 400s.
- Keep `domain/` purity intact — only `apps/expenses/services.py` imports it; import-linter gate stays green.

</specifics>

<deferred>
## Deferred Ideas

- Receipt photo upload → Phase 4 (attaches to the Expense model defined here).
- React UI → Phase 5.
- CSV/PDF export of reports → v2 (EXPORT-01).
- Global debt-simplification → v2 (SIMP-01); balances expose pairwise-net only.
- Multi-currency → v2.

</deferred>
