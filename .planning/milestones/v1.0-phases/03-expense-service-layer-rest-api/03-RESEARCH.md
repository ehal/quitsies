# Phase 3: Expense Service Layer & REST API - Research

**Researched:** 2026-05-31
**Domain:** Django/DRF service layer bridging ORM rows to a pure calculation engine (the integration seam)
**Confidence:** HIGH (every recommendation grounded in code signatures read this session; zero new external packages)

## Summary

Phase 3 is an **integration phase**, not a discovery phase. The hard correctness problem (split / alcohol sub-split / roll-up / pairwise netting / soft-delete-as-set-membership) is already solved and 100%-covered in `domain/`. Phase 2 already shipped the multi-tenant ORM, soft-delete + append-only audit primitives, JWT auth, and the trip-scoped DRF viewset pattern. Phase 3's job is to **wire ORM rows into the engine's frozen DTOs inside atomic transactions, and expose the guided flows over DRF** — with the engine's existing `DomainValidationError` codes surfaced as HTTP 400.

The single most consequential finding: **`domain.compute_balances` takes `Iterable[tuple[ExpenseInput, PayerOverlay]]` and returns `(dict[int,int], list[Edge])` — it has NO settlement parameter and reads NO status flag.** Settlements therefore cannot be "passed to the engine"; the service layer must fold them in *after* the engine returns pairwise edges (recommended), OR synthesize them as additional ledger entries. The engine is deliberately a pure fold over the *active subset the caller passes* — soft-delete, restore, and edit-as-supersede are all just changes to which rows the service includes. This shapes the entire balances/settlement design.

The second finding: **`PayerOverlay.settled_by` is a `tuple[tuple[int,int], ...]`, not a dict.** The `Expense.overlay_snapshot` JSONField must store the snapshot in a JSON-friendly shape (list of `[person_id, payer_id]` pairs, or a `{str(person_id): payer_id}` object) and the service must reconstruct `PayerOverlay(settled_by=tuple(...))` at read time. A duplicate `person_id` raises `OVERLAY_DUPLICATE_PERSON` at construction.

The third finding: **there is no custom DRF exception handler in the codebase yet.** `REST_FRAMEWORK` in `backend/config/settings/base.py` has no `EXCEPTION_HANDLER` key; today `DomainValidationError` is caught *manually* inside `PersonSerializer.validate()` (trips/serializers.py:138) and re-raised as `serializers.ValidationError`. The CONTEXT decision "a DRF custom exception handler maps `DomainValidationError` → HTTP 400 `{code, detail}`" is **net-new work** Phase 3 must build (and wire into settings). This is a foundational Wave-0 task, not an assumed-existing primitive.

**Primary recommendation:** Build `apps/expenses/services.py` as the SOLE importer of `domain/`, exposing 4 service functions (`create_expense`, `edit_expense`, `compute_trip_balances`, `compute_trip_reports`); use a **flat composite serializer + an explicit service function** (NOT DRF writable-nested serializers) for the one atomic POST; add a global `DomainValidationError → 400 {code, detail}` exception handler wired in settings; capture `overlay_snapshot` from live `Person.settled_by` at write time as a list of `[person_id, payer_id]` pairs; fold `Settlement` rows into balances **as a post-engine pairwise adjustment** in the service, not inside the engine.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Split / alcohol sub-split / roll-up / netting | `domain/` engine (pure) | — | Already built, 100% covered; service NEVER re-implements money math |
| ORM row → DTO translation, minor-unit conversion | `apps/expenses/services.py` | — | The SOLE `domain/` importer; thin views → fat service → pure engine |
| Atomic multi-row writes (expense + children + audit) | service (`transaction.atomic`) | — | Phase-2 precedent (`create_trip`, `disable`); ledger never half-written |
| Composite request shape + field-type validation | DRF serializer | service | Serializer validates JSON shape/types; service validates cross-row + domain invariants |
| Domain-rejection → HTTP 400 mapping | DRF exception handler (NEW) | — | Maps `DomainValidationError.code` → stable 400 body; net-new in Phase 3 |
| Trip-membership access control / IDOR | `TripScopedQuerysetMixin` + `IsTripMember` | — | Phase-2 primitives; every new viewset reuses verbatim |
| Soft-delete + audit (actor+reason) | `apps.audit.services.disable` / `write_audit` | — | Phase-2 primitives; service calls them, does not re-build |
| Balances recompute-on-read | service folds `compute_balances` over active ledger | — | No stored balance column ever (CC-67/CC-25 correctness) |
| Settlement → balance adjustment | service (post-engine pairwise net) | — | Engine has no settlement input; service nets after |

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Expense data model & per-expense overlay snapshot (CC-23):**
- Normalized models: `Expense`(trip, category FK, date, total [Decimal], status, created_by) with child rows `Payment`(expense, payer Person, amount [Decimal]), `Participation`(expense, person, ate bool, drank bool), `AlcoholLine`(expense, kind=volume|item, unit_price [Decimal], qty). All trip-scoped + soft-deletable.
- `Expense.overlay_snapshot` is a JSONField capturing the {person_id → settled_by payer_id} mapping AS-OF creation/edit; it is the input passed to `domain.roll_up_to_payers`, so changing a Person's live `settled_by` later never rewrites historical balances (CC-23).
- Money stored as `DecimalField` (currency major units); converted to integer minor units via `domain.money.to_minor` at the service boundary before calling the engine; engine returns minor; responses serialize money as exact Decimal strings (CC-38) — never float.
- `Category` (Phase 2) gains a `supports_alcohol` flag; the alcohol sub-split is allowed only for food-type categories. Default categories (Food / Store / Excursion) seeded per trip.

**Guided composite expense-entry API:**
- ONE composite `POST /api/trips/{trip_id}/expenses/` accepting the full nested payload (category, date, total, participations[ate/drank], alcohol{method, lines[]}, payments[payer, amount]), validated + created in a single `transaction.atomic()`; returns the freshly computed split + balances.
- A DRF custom exception handler maps `domain.DomainValidationError` → HTTP 400 `{ "code": <stable code>, "detail": ... }`. Rejections covered: Σpayments ≠ total (CC-17/CC-51/CC-53), alcohol>0 with no drinker (CC-11), positive total with no participant (CC-09/CC-34), negative total (CC-46/NEGATIVE_TOTAL), invalid alcohol line (ALCOHOL_LINE_INVALID), ambiguous multi-payer-multi-debtor (AMBIGUOUS_MULTI_PAYER_NETTING).
- Money on the wire: requests accept Decimal strings; responses emit exact Decimal strings (CC-38). `COERCE_DECIMAL_TO_STRING=True`.
- Optional `Idempotency-Key` request header dedupes duplicate submissions within a trip (store key → created expense; return the existing result on replay).

**Balances, history & reports:**
- `GET /api/trips/{trip_id}/balances/` recomputes "who owes whom" from the ACTIVE ledger on every read (no stored/mutable balance column), feeding each expense's `overlay_snapshot` into `domain.compute_balances` → pairwise-net edges (+ each Settlement folded in).
- History: `GET /api/trips/{trip_id}/expenses/` is cursor-paginated and includes active + disabled rows (disabled flagged); `GET /api/expenses/{id}/` returns the full breakdown (who ate/drank/paid, food/alcohol split, per-payer shares).
- Reports: `GET /api/trips/{trip_id}/reports/` returns spend-by-category and spend-by-person/payer aggregations from the active ledger (v1 summaries; CSV/PDF export is v2).
- Settle-up: a dedicated `Settlement`(trip, from_payer, to_payer, amount, date, status) model; folded into `compute_balances` as a direct payer→payer signed entry that reduces the corresponding pairwise debt; appears in history; soft-deletable + audited.

**Edit / soft-delete / audit endpoints & service layer:**
- Edit = in-place update of the expense + its child rows inside `transaction.atomic()`, with a `write_audit()` before/after snapshot (the audit log IS the version history — CC-26/CC-36); balances recompute on next read. No append-only expense versioning.
- Soft-delete: a `disable` action / `DELETE /api/expenses/{id}/` requires a `reason`; uses the Phase-2 `disable(obj, actor, reason)` primitive (writes audit); the expense contributes 0 to balances yet remains visible (flagged) in history; reversible.
- Restore: `POST /api/expenses/{id}/restore/` re-enables (audited). Re-disabling an already-disabled expense → 409 / no-op (CC-71).
- Architecture: `backend/apps/expenses/services.py` is the ORM↔DTO bridge and the ONLY module that imports/calls `domain/`. Thin DRF views → fat service → pure engine. Every multi-row write is wrapped in `transaction.atomic()`.

### Claude's Discretion

(CONTEXT.md "Specific Ideas" — implementation freedom areas, all advisory:)
- The `overlay_snapshot` must be captured at create AND re-captured on edit (the edit reflects the overlay as-of the edit) — but a later live `settled_by` change must NOT retroactively alter it. This is the CC-23 guarantee; add an explicit test.
- Balances are ALWAYS recomputed from the active ledger — never persist a balance column (CC-67/CC-25 soft-delete correctness depends on this).
- Run the full domain corner-case contract conceptually through the API: the composite endpoint's validation must produce the exact rejection codes the engine raises, surfaced as 400s.
- Keep `domain/` purity intact — only `apps/expenses/services.py` imports it; import-linter gate stays green.

### Deferred Ideas (OUT OF SCOPE)
- Receipt photo upload → Phase 4 (attaches to the Expense model defined here).
- React UI → Phase 5.
- CSV/PDF export of reports → v2 (EXPORT-01).
- Global debt-simplification → v2 (SIMP-01); balances expose pairwise-net only.
- Multi-currency → v2.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| TRIP-02 | Guided trip-setup survey: participants, payer overlay, currency | A guided-setup service + endpoint that creates Persons, sets `settled_by` (validated via existing `validate_overlay`), and seeds default categories in one atomic call. Reuses `create_trip` for the Trip + owner Membership. |
| MEMBER-02 | Add managed participants + invite registered users; any member can add/edit expenses | Person create already exists (`PersonViewSet`); "invite registered user" = create a Person with `user` FK set + a Membership. Authorization = `IsTripMember` (any member, not just owner) — already the default on every viewset. |
| EXP-01 | Add expense with category, date, amount | `Expense(trip, category, date, total, status, created_by)` + composite POST. `total` → `to_minor` at the service boundary. |
| EXP-03 | Categorize as Food/Store/Excursion (extensible) | `Category` (Phase 2) + `supports_alcohol` flag; seed 3 defaults per trip. `is_food` for the engine = `category.supports_alcohol`. |
| EXP-04 | Edit an expense; change audited; balances recompute | In-place atomic update of expense+children + `write_audit(action="edit", before, after, reason)`; balances recompute on next read (no stored balance). |
| FOOD-01 | Specify eaters; food splits among eaters | `Participation.ate` → `ParticipationInput(person_id, ate, drank)`; engine splits food over the resolved eater set. |
| FOOD-02 | Indicate alcohol + select drinkers | `Participation.drank` → `ParticipationInput.drank`; engine splits alcohol over the resolved drinker set. |
| FOOD-03 | Alcohol by-volume (price/L × qty) OR by-item (price × count) via toggle | `AlcoholLine(kind=volume\|item, unit_price, qty)` → `AlcoholLineInput(mode=AlcoholMode.BY_VOLUME\|BY_ITEM, unit_price_minor, qty=Decimal)`. `qty` is `Decimal` (litres or count). |
| FOOD-04 | Alcohol splits among drinkers; food = total−alcohol; food+alcohol = total | Pure engine guarantee (INV-1/INV-2) — `split_expense` resolves alcohol once, food = total − alcohol, independent rounding. Service just maps rows in. |
| PAY-01 | Record who paid | `Payment(expense, payer Person, amount)` → `PaymentInput(payer_person_id, amount_minor)`. |
| PAY-02 | Multiple payers; Σpayments = total | Multiple `Payment` rows; engine enforces `Σ(amount) == total` (PAYMENTS_SUM_MISMATCH / CC-17). |
| SETTLE-01 | Record "X paid Y amount Z" reducing the balance | `Settlement(trip, from_payer, to_payer, amount, date, status)` folded into balances as a post-engine pairwise adjustment (engine has no settlement input — see Pattern 5). |
| SETTLE-02 | Settle-up appears in history + net balances | Settlement rows included in the history feed (flagged type) and folded into the balances response. |
| AUDIT-01 | Soft-delete: disabled, contributes 0, remains visible | `disable(expense, actor, reason)`; balances recompute from active set (disabled excluded → contributes 0); history uses `all_objects` so disabled rows stay visible (flagged). |
| AUDIT-02 | Soft-delete requires reason + records who | `disable()` already enforces non-blank reason + non-null actor (raises `REASON_REQUIRED` / `AUDIT_ACTOR_REASON_REQUIRED`). Pass `actor=request.user`. |
| RPT-01 | Spend summaries by category | Service aggregates active expenses grouped by category (sum of totals); serialized as decimal strings. |
| RPT-02 | Spend summaries by person/payer | Two aggregations: per-payer charge (from breakdowns rolled up) and/or per-person share; from the active ledger. |
</phase_requirements>

## Standard Stack

**No new runtime or test dependencies are required.** Every package needed already resolves on the local Python 3.11.9 environment and is pinned in `requirements.txt` / `requirements-dev.txt`. This phase is pure application code on top of the existing stack.

### Core (already installed — verified this session)
| Library | Version (installed) | Purpose | Why Standard |
|---------|---------|---------|--------------|
| Django | 5.2.6 [VERIFIED: `python -c "import django"`] | ORM, migrations, `transaction.atomic`, `Meta.constraints` | Phase-2 baseline; LTS |
| djangorestframework | ~=3.16 [CITED: requirements.txt] | Serializers, viewsets, `CursorPagination`, exception handler | The API layer; 3.16 pinned for Py3.11.9 |
| psycopg[binary] | ~=3.3 [CITED: requirements.txt] | Postgres driver (JSONB adaptation) | psycopg3 native Decimal↔numeric, jsonb |
| pytest-django | ~=4.12 [VERIFIED: `import pytest_django`] | `db` fixture, settings, `--reuse-db` | The backend test harness |
| factory_boy | ~=3.3 [CITED: requirements-dev.txt] | Model factories (`tests/backend/factories.py`) | Build expense/payment/participation rows for the split matrix |

### Supporting (in-house primitives to REUSE, not rebuild)
| Module/Symbol | Location | Purpose | When to Use |
|---------------|----------|---------|-------------|
| `domain.to_minor` / `from_minor` | `domain/money.py` | Decimal(major)↔int(minor) at the scale boundary | EVERY money crossing into/out of the engine; `exponent` from currency |
| `domain.ExpenseInput` / `ParticipationInput` / `AlcoholLineInput` / `PaymentInput` / `PayerOverlay` | `domain/types.py` | Frozen input DTOs | Built by the service from ORM rows |
| `domain.compute_expense_breakdown(e, overlay)` | `domain/orchestrators.py` | Per-expense split→rollup→balances | The single-expense detail/breakdown endpoint |
| `domain.compute_balances(ledger)` | `domain/orchestrators.py` | Whole-trip fold → `(balances, edges)` | The balances endpoint (fold over active rows) |
| `domain.DomainValidationError` + codes | `domain/errors.py` | Typed rejection contract | Caught by the NEW exception handler → 400 |
| `apps.audit.services.disable(obj, *, actor, reason)` | `backend/apps/audit/services.py` | Atomic soft-delete + audit | Soft-delete an Expense/Settlement |
| `apps.audit.services.write_audit(**kwargs)` | `backend/apps/audit/services.py` | Append-only audit row | On create, edit (before/after), restore |
| `apps.common.mixins.TripScopedQuerysetMixin` | `backend/apps/common/mixins.py` | List-endpoint IDOR scope | Every new viewset |
| `apps.common.permissions.IsTripMember` | `backend/apps/common/permissions.py` | Detail/write object perm | Every new viewset |
| `apps.trips.services.create_trip` / `validate_overlay` | `backend/apps/trips/services.py` | Atomic trip+owner; overlay acyclic guard | Guided setup (TRIP-02) |
| `apps.common.models.SoftDeleteModel` | `backend/apps/common/models.py` | `status` field + `objects`/`all_objects` managers | Base for Expense/Payment/Participation/AlcoholLine/Settlement |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Flat composite serializer + explicit service fn | DRF writable nested serializers (`create()` override) | Writable-nested is notoriously fiddly (DRF docs explicitly warn; nested `create`/`update` is manual anyway). The locked architecture is "thin view → fat service" — the service already owns the atomic multi-row write, so a writable-nested serializer would duplicate that logic and fight DRF. **Reject.** |
| Service folds settlements post-engine | Decompose settlements into synthetic `(ExpenseInput, PayerOverlay)` ledger entries | A settlement is a direct payer→payer transfer with no participants/eaters; forcing it through `split_expense` requires a fake 2-payer/2-party expense that the engine REJECTS as `AMBIGUOUS_MULTI_PAYER_NETTING` (CR-01). The clean path is to net settlements into the pairwise edges *after* `compute_balances`. **Reject the synthetic-expense approach.** |
| Per-row `DecimalField` money | `django-money` MoneyField | CLAUDE.md explicitly REJECTS django-money for v1 (single currency per trip). **Honor.** |
| `CursorPagination` for history | `PageNumberPagination` | CONTEXT locks cursor pagination; cursor is correct for an append-mostly chronological ledger (stable under inserts). **Honor.** |

**Installation:** None. `pip install -r requirements.txt -r requirements-dev.txt` is already satisfied. If the planner adds a new app, the only "install" step is adding `"apps.expenses"` to `INSTALLED_APPS` in `backend/config/settings/base.py`.

## Package Legitimacy Audit

**Not applicable — this phase installs ZERO external packages.** All code is built on the existing, already-audited stack (Phase 2's `requirements.txt` notes "All 14 packages slopcheck-approved [OK] (2026-05-30)"). No new PyPI/npm packages are introduced, so there is no slopsquatting surface in this phase.

| Package | Disposition |
|---------|-------------|
| (none added) | N/A |

## Architecture Patterns

### System Architecture Diagram

```
                         POST /api/trips/{id}/expenses/   (composite, 1 request)
                                        │
                                        ▼
                    ┌──────────────────────────────────────┐
                    │  ExpenseViewSet (thin)                │
                    │  • IsAuthenticated + IsTripMember     │
                    │  • TripScopedQuerysetMixin (IDOR)     │
                    │  • resolves trip from URL/membership  │
                    └──────────────────────────────────────┘
                                        │ validated JSON shape (serializer: types only)
                                        ▼
        ┌────────────────────────────────────────────────────────────────────┐
        │  apps/expenses/services.py    ── THE SOLE domain/ IMPORTER ──        │
        │                                                                      │
        │  create_expense(trip, actor, category, date, total, participations, │
        │                 alcohol, payments, idempotency_key=None):            │
        │    with transaction.atomic():                                        │
        │      1. Idempotency-Key? → replay existing (return stored result)    │
        │      2. capture overlay_snapshot from live Person.settled_by         │
        │      3. build ExpenseInput (Decimal→to_minor, rows→DTOs)             │
        │      4. compute_expense_breakdown(e, overlay)  ◄── VALIDATES         │
        │         (raises DomainValidationError on bad arithmetic)             │
        │      5. persist Expense + Payment[] + Participation[] + AlcoholLine[]│
        │      6. write_audit(action="create", ...)                           │
        │      7. recompute trip balances (fold over active ledger)           │
        │    return {expense, breakdown, balances}  (minor→from_minor→string) │
        └────────────────────────────────────────────────────────────────────┘
                          │                              ▲
                          │ ExpenseInput / PayerOverlay  │ DomainValidationError(code)
                          ▼                              │
        ┌────────────────────────────────────────────────────────────────────┐
        │  domain/ (PURE — no Django; import-linter KEPT)                      │
        │  split_expense → roll_up_to_payers → per_payer_balance               │
        │  compute_balances(active ledger) → (balances, edges)                 │
        └────────────────────────────────────────────────────────────────────┘
                                        │ raises propagate
                                        ▼
        ┌────────────────────────────────────────────────────────────────────┐
        │  custom_exception_handler (NEW, wired in REST_FRAMEWORK)             │
        │  DomainValidationError → 400 {"code": exc.code, "detail": str(exc)}  │
        └────────────────────────────────────────────────────────────────────┘

  GET /balances/  ──► service folds compute_balances over ACTIVE Expense rows,
                       then nets Settlement rows into the edge list (post-engine),
                       returns per-payer balances + pairwise edges (decimal strings).

  GET /expenses/  ──► CursorPagination over all_objects (active+disabled flagged).
  GET /expenses/{id}/ ──► compute_expense_breakdown for the full per-payer view.
  GET /reports/   ──► aggregate active ledger by category and by payer/person.
```

### Recommended Project Structure
```
backend/apps/expenses/
├── __init__.py
├── apps.py                 # ExpensesConfig
├── models.py               # Expense, Payment, Participation, AlcoholLine, Settlement
│                           #   + Category.supports_alcohol (migration on trips app OR here)
├── services.py             # ★ SOLE domain/ importer: create_expense, edit_expense,
│                           #   compute_trip_balances, compute_trip_reports, setup_trip,
│                           #   ORM↔DTO mappers, overlay_snapshot capture/restore,
│                           #   settlement folding, idempotency
├── serializers.py          # ExpenseWriteSerializer (flat composite, types only),
│                           #   ExpenseReadSerializer (+ breakdown), BalancesSerializer,
│                           #   SettlementSerializer, ReportSerializer — explicit fields
├── views.py                # ExpenseViewSet, SettlementViewSet, BalancesView,
│                           #   ReportsView, TripSetupView — thin, trip-scoped
├── urls.py                 # router + nested/explicit routes (see Routing below)
├── exceptions.py           # custom_exception_handler (DomainValidationError → 400)
└── migrations/
    ├── 0001_initial.py     # expenses models
    └── (trips 0002 if supports_alcohol lives on Category)
```
**Note:** `Category.supports_alcohol` is on the **trips** app's `Category` model (Phase 2). Adding the field is a migration in `apps/trips/migrations/0002_*.py`. Decide ownership early (recommend keeping `Category` in `trips`, add the field there).

### Pattern 1: ORM → DTO bridge (the heart of the phase)
**What:** `services.py` builds the engine's frozen DTOs from ORM rows. This is the ONLY place `to_minor` and the DTOs are used.
**When to use:** Every create/edit/balances/breakdown path.
**Exact shapes (grounded in `domain/types.py`):**
```python
# Source: domain/types.py (read 2026-05-31) + domain/money.py
from decimal import Decimal
from domain import (
    ExpenseInput, ParticipationInput, AlcoholLineInput, PaymentInput,
    PayerOverlay, AlcoholMode, to_minor, from_minor,
    compute_expense_breakdown, compute_balances,
)

def _exponent_for(trip) -> int:
    # v1: EUR → 2. Future multi-currency reads trip.minor_units. Do NOT hardcode ÷100.
    return 2  # EUR; CLAUDE.md: scale is data-driven, but v1 is single-currency.

def _build_expense_input(expense, exponent: int) -> ExpenseInput:
    total_minor = to_minor(expense.total, exponent)               # Decimal → int minor
    participations = tuple(
        ParticipationInput(person_id=p.person_id, ate=p.ate, drank=p.drank)
        for p in expense.participations.all()                      # active children
    )
    alcohol_lines = tuple(
        AlcoholLineInput(
            mode=AlcoholMode.BY_VOLUME if line.kind == "volume" else AlcoholMode.BY_ITEM,
            unit_price_minor=to_minor(line.unit_price, exponent),
            qty=line.qty,                                          # Decimal (litres or count)
        )
        for line in expense.alcohol_lines.all()
    )
    payments = tuple(
        PaymentInput(payer_person_id=pay.payer_id, amount_minor=to_minor(pay.amount, exponent))
        for pay in expense.payments.all()
    )
    return ExpenseInput(
        total_minor=total_minor,
        is_food=expense.category.supports_alcohol,                 # food-type categories only
        participations=participations,
        alcohol_lines=alcohol_lines,
        payments=payments,
    )
```
**Critical correctness notes:**
- `is_food = category.supports_alcohol` — if False, the engine skips the alcohol path entirely (`_resolve_alcohol_component` returns 0, CC-39). Alcohol lines on a non-food category are silently ignored by the engine, so the **serializer** should reject alcohol lines when the category doesn't support alcohol (data-quality 400, not a domain error).
- `qty` MUST stay `Decimal` — the DTO bans float (CC-47b). `AlcoholLine.qty` should be a `DecimalField`. By-item qty must be a whole number or the engine raises `ALCOHOL_LINE_INVALID` (split.py:88).
- Payment amount minor units: convert each line with `to_minor` BEFORE summing; the engine asserts `Σ(amount_minor) == total_minor` exactly (PAYMENTS_SUM_MISMATCH). Because `to_minor` quantizes each line ROUND_HALF_UP, a client whose payment-string decimals don't sum exactly to the total-string will (correctly) get a 400.

### Pattern 2: overlay_snapshot capture & restore (CC-23)
**What:** Freeze the live `Person.settled_by` overlay onto the Expense at create/edit; reconstruct `PayerOverlay` at read.
**Why:** `PayerOverlay.settled_by` is a `tuple[tuple[int,int], ...]` (NOT a dict — `domain/types.py:97`). JSON can't store tuples-of-tuples natively, so store a list of pairs (or an object) and rebuild.
**Capture (at write time, inside the atomic block):**
```python
# Source: domain/types.py PayerOverlay + apps/trips/models.py Person.settled_by
def _capture_overlay_snapshot(trip) -> list[list[int]]:
    """Snapshot ONLY persons whose settled_by is set (null = self-settling, resolve() handles default).
    Returns [[person_id, payer_id], ...] — JSON-friendly, reconstructs to PayerOverlay."""
    pairs = []
    for person in trip.persons.all():            # active persons (objects manager)
        if person.settled_by_id is not None:
            pairs.append([person.id, person.settled_by_id])
    return pairs                                  # store on Expense.overlay_snapshot (JSONField)
```
**Restore (at read time):**
```python
def _overlay_from_snapshot(snapshot) -> PayerOverlay:
    # snapshot is the stored list of [person_id, payer_id] pairs.
    return PayerOverlay(settled_by=tuple((pid, payer) for pid, payer in snapshot))
    # NOTE: PayerOverlay.__post_init__ raises OVERLAY_DUPLICATE_PERSON on a dup person_id.
```
**The CC-23 proof (REQUIRED test):** create an expense; record its balances; mutate a participating Person's `settled_by` (a legal Phase-2 reconfigure); recompute balances for the SAME expense → byte-identical, because `_overlay_from_snapshot` reads the frozen snapshot, never live `settled_by`. Roll-up reads only the passed overlay (rollup.py:18, "reads ONLY overlay … never global state").
**Design choice to flag:** Storing only non-null pairs (recommended) keeps the snapshot compact and matches `resolve()`'s default-to-self semantics. Storing the full identity map also works but is larger. Either is correct; recommend non-null-only.

### Pattern 3: Trip-scoped viewset (copy the Phase-2 shape verbatim)
**What:** Every new viewset reuses the established IDOR pattern.
**Example (grounded in `apps/trips/views.py`):**
```python
# Source: backend/apps/trips/views.py (PersonViewSet pattern, read 2026-05-31)
class ExpenseViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    queryset = Expense.objects.all()              # default = active only (SoftDeleteManager)
    serializer_class = ExpenseReadSerializer
    trip_lookup = "trip__memberships__user"       # default; scopes list by membership
    permission_classes = [IsAuthenticated, IsTripMember]
    # History needs disabled rows too → override get_queryset for the LIST action to use
    # all_objects (see Pattern 7). Do NOT override get_object without check_object_permissions
    # (DRF #5232 — Phase-2 left it un-overridden deliberately).
```
**IDOR rules (non-negotiable, from Phase-2 precedent):**
- `get_queryset` scoped by `trip__memberships__user` (list-view IDOR; object perms don't cover lists — `test_isolation.py`).
- Explicit serializer `fields`, never `__all__`; `trip`/`created_by`/`status` read-only (mass-assignment guard, T-02-19).
- Trip resolved server-side (from URL kwarg or membership-checked payload), never trusted from the client.

### Pattern 4: Recompute-on-read balances (no stored column)
**What:** `compute_trip_balances` folds the engine over active Expense rows every read.
```python
# Source: domain/orchestrators.py compute_balances signature (read 2026-05-31)
def compute_trip_balances(trip):
    exponent = _exponent_for(trip)
    ledger = []
    for expense in trip.expenses.all():                       # ACTIVE only (objects manager)
        e = _build_expense_input(expense, exponent)           # validates again — fine, it's pure
        overlay = _overlay_from_snapshot(expense.overlay_snapshot)
        ledger.append((e, overlay))
    balances_minor, edges = compute_balances(ledger)          # (dict[int,int], list[Edge])
    # ... fold settlements (Pattern 5) ...
    # serialize: from_minor(amount, exponent) → exact decimal string
```
**Why no stored balance:** soft-delete correctness (CC-67/CC-25). A disabled expense is simply absent from `trip.expenses.all()` (the default `objects` manager filters `status="active"`), so its leg drops and a previously-netted pair re-opens — exactly the engine's set-membership model (orchestrators.py:99). Performance is a non-issue at 6-user scale.

### Pattern 5: Settlement folding (the engine has NO settlement input)
**What:** `Settlement(from_payer, to_payer, amount)` reduces the pairwise debt. Since `compute_balances` accepts only `(ExpenseInput, PayerOverlay)` pairs, settlements are folded in the SERVICE after the engine returns.
**Recommended approach — adjust per-payer balances, then re-net OR adjust edges directly:**
A settlement "X paid Y amount Z" means X's net balance increases by Z (X owes Z less) and Y's decreases by Z. The cleanest correct implementation reuses the engine's own netting:
```python
# Recommended: treat each settlement as a per-"expense" balance map of exactly
# {from_payer: -amount, to_payer: +amount}  (a single-debtor, single-creditor shape
# the engine's net_balances decomposes UNIQUELY — NOT the ambiguous shape).
from domain import net_balances   # service may import this too (still the sole importer module)

def compute_trip_balances(trip):
    exponent = _exponent_for(trip)
    per_expense_balances = []
    accumulated = {}
    for expense in trip.expenses.all():
        e = _build_expense_input(expense, exponent)
        overlay = _overlay_from_snapshot(expense.overlay_snapshot)
        bd = compute_expense_breakdown(e, overlay)
        bal = dict(bd.per_payer_balance)
        per_expense_balances.append(bal)
        for payer, amt in bal.items():
            accumulated[payer] = accumulated.get(payer, 0) + amt
    # Fold settlements as additional signed balance maps (each is single-debtor/creditor → unique).
    for s in trip.settlements.all():                          # ACTIVE settlements
        amt = to_minor(s.amount, exponent)
        settle_map = {s.from_payer_id: +amt, s.to_payer_id: -amt}  # payer who paid is "owed" less debt
        per_expense_balances.append(settle_map)
        for payer, a in settle_map.items():
            accumulated[payer] = accumulated.get(payer, 0) + a
    edges = net_balances(per_expense_balances)                # one pairwise edge per transacting pair
    return accumulated, edges
```
**Why this works:** `net_balances` (netting.py) sums signed direct obligations per unordered pair. A settlement map `{from: +amt, to: -amt}` is a single-creditor/single-debtor shape — uniquely decomposable, never `AMBIGUOUS_MULTI_PAYER_NETTING`. The settlement's leg cancels against the accumulated expense debt for that pair (CC-66 partial-residual / CC-02 full-cancel semantics), correctly reducing "who owes whom".
**Sign convention to PIN with a test:** "X paid Y" reduces what X owes Y. In the per-payer balance convention (positive = is owed, negative = owes), X paying Y means X's position improves (+amt to X) and Y's worsens (−amt to Y). **Verify the direction with an explicit fixture** — getting the sign backwards is the #1 settlement bug. (Recommend: a settlement of the exact outstanding amount zeroes the pair's edge.)
**Alternative (simpler, also correct):** skip `net_balances` re-run and adjust the returned `edges` list directly for the matching pair. The map approach above is preferred because it reuses the proven netting and handles over-settlement (settling more than owed flips the edge) for free.
**DO NOT** synthesize a settlement as an `ExpenseInput` — a transfer has no participants/total split and a 2-payer/2-party `ExpenseInput` is exactly the ambiguous shape the engine rejects.

### Pattern 6: Composite write — flat serializer + explicit service
**What:** One serializer validates JSON shape/types; the view calls one service function that does the atomic write. No writable-nested `create()`.
```python
# Source: DRF docs (writable nested is manual) + locked "thin view → fat service" architecture
class _ParticipationField(serializers.Serializer):
    person = serializers.IntegerField()            # person_id; validated same-trip in service
    ate = serializers.BooleanField(default=True)
    drank = serializers.BooleanField(default=False)

class _AlcoholLineField(serializers.Serializer):
    kind = serializers.ChoiceField(choices=["volume", "item"])
    unit_price = serializers.DecimalField(max_digits=12, decimal_places=2)
    qty = serializers.DecimalField(max_digits=12, decimal_places=4)   # litres or count

class _PaymentField(serializers.Serializer):
    payer = serializers.IntegerField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)

class ExpenseWriteSerializer(serializers.Serializer):   # plain Serializer (not ModelSerializer)
    category = serializers.IntegerField()
    date = serializers.DateField()
    total = serializers.DecimalField(max_digits=12, decimal_places=2)
    participations = _ParticipationField(many=True)
    alcohol = _AlcoholLineField(many=True, required=False, default=list)
    payments = _PaymentField(many=True)
    # validate(): cross-field checks that are NOT domain-arithmetic (e.g. category supports_alcohol
    # vs. alcohol lines present, all person/payer ids belong to the trip). Arithmetic guards
    # (Σpayments==total, alcohol>0 w/o drinker, ...) are LEFT to the engine, surfaced as 400 via
    # the exception handler — do not duplicate them here.
```
**View:**
```python
def create(self, request, *args, **kwargs):
    s = ExpenseWriteSerializer(data=request.data); s.is_valid(raise_exception=True)
    trip = self._scoped_trip()                      # membership-checked (Phase-2 _scoped_trip pattern)
    result = expense_services.create_expense(
        trip=trip, actor=request.user,
        idempotency_key=request.headers.get("Idempotency-Key"),
        **s.validated_data,
    )
    return Response(result, status=201)
```
**Validation split (decide once, document):**
- **Serializer (→ 400 field errors):** types, required fields, choices, ids exist & are same-trip, category/alcohol coherence, blank-name style data-quality.
- **Engine (→ 400 `{code, detail}` via handler):** Σpayments≠total, alcohol>total, alcohol>0 no drinker, food>0 no eater, no participants, negative total, invalid alcohol line, ambiguous multi-payer. **These are the CC-rejection codes** — do not re-implement them in the serializer.

### Pattern 7: History over active + disabled (CursorPagination)
**What:** History must show disabled (flagged) rows; balances must NOT. Use `all_objects` for the history queryset and a cursor paginator.
```python
# Source: DRF CursorPagination + SoftDeleteModel dual managers (common/models.py)
from rest_framework.pagination import CursorPagination

class LedgerCursorPagination(CursorPagination):
    ordering = "-date", "-id"      # chronological, stable; cursor needs a strict order
    page_size = 50

# In ExpenseViewSet:
def get_queryset(self):
    qs = Expense.all_objects.all() if self.action == "list" else Expense.objects.all()
    return qs.filter(trip__memberships__user=self.request.user).distinct()
```
**Flag disabled rows** in `ExpenseReadSerializer` (e.g. expose `status`; the SPA renders disabled struck-through). CursorPagination requires a deterministic `ordering` including a unique tiebreaker (`id`).

### Anti-Patterns to Avoid
- **Re-implementing money math in the service/serializer.** The engine is the SOLE source of split/netting truth. The service maps rows in and results out — nothing more. Duplication = drift = the correctness claim collapses (CLAUDE.md "Duplicating split/netting logic").
- **Storing a balance column.** Breaks CC-67/CC-25. Recompute every read.
- **Calling `float()` anywhere in the money path.** Banned (CC-47b). `DecimalField` + `to_minor`/`from_minor` only.
- **Importing `domain/` outside `services.py`.** The CONTEXT decision; keep the import-linter gate green (see Pitfall 1 — the gate must be EXTENDED to enforce this; it does not today).
- **Writable nested serializers for the composite write.** Fights DRF and duplicates the service's atomic write.
- **Synthesizing settlements as `ExpenseInput`.** Triggers `AMBIGUOUS_MULTI_PAYER_NETTING`. Fold post-engine.
- **Overriding `get_object` without `check_object_permissions`.** DRF #5232 IDOR footgun (Phase-2 deliberately avoided it).

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Split / alcohol sub-split / rounding | A "divide total by N" loop | `domain.split_expense` (via `compute_expense_breakdown`) | Largest-remainder, independent component rounding, all 72 corner cases proven; a hand-rolled split loses/creates cents |
| "Who owes whom" netting | Pairwise diff loop | `domain.compute_balances` / `net_balances` | CC-50 canonical (never invents non-transacting edges); INV-4/INV-5 asserted |
| Decimal↔minor conversion | `int(total * 100)` | `domain.to_minor(total, exponent)` | No hardcoded ÷100; ROUND_HALF_UP; scale-agnostic (CC-29/CC-54) |
| Soft-delete + audit | `obj.delete()` / manual status flip | `apps.audit.services.disable(obj, actor, reason)` | Atomic flip+audit; enforces actor+reason; append-only entry |
| Edit version history | A new `ExpenseVersion` table | `write_audit(action="edit", before, after, reason)` | The audit log IS the version history (CC-26/CC-36); locked decision "no append-only expense versioning" |
| Trip + owner creation | Manual `Trip.objects.create` + Membership | `apps.trips.services.create_trip` | Atomic; never leaves a trip without an owner |
| Overlay acyclic validation | Re-walk the settled_by graph | `apps.trips.services.validate_overlay` | Same-trip + single-level, raises `OVERLAY_INVALID`; reused on every overlay write |
| List-endpoint authorization | Custom permission checks in the view | `TripScopedQuerysetMixin` + `IsTripMember` | Object perms DON'T cover lists (Pitfall 10); the mixin is the only correct list-scope |
| Money serialization | Manual `str(amount)` | `from_minor` + DRF `COERCE_DECIMAL_TO_STRING=True` | Exact decimal strings (CC-38); never JSON float |

**Key insight:** This phase is ~90% wiring of proven primitives. The *only* genuinely new logic is (a) the ORM↔DTO mapping, (b) the settlement-folding sign convention, (c) the exception handler, and (d) idempotency. Everything else is calling existing, tested code. The risk is not "can we build it" — it's "do we map the boundary correctly and surface the exact rejection codes." Bias every task toward calling the existing primitive.

## Runtime State Inventory

This is a **greenfield additive** phase (new models, new endpoints) on a local-only repo with no live external services. The rename/refactor inventory mostly does not apply, but two boundary items matter:

| Category | Items Found | Action Required |
|----------|-------------|------------------|
| Stored data | None — no existing Expense data to migrate (Expense model is NEW in this phase). Phase 2 explicitly added NO Expense model (02-03 SUMMARY: "NO Expense model added in Phase 2"). | None |
| Live service config | None — local Docker only; no n8n/Datadog/cloud config. Postgres daemon not running locally (sqlite-fast default). | None |
| OS-registered state | None — no scheduled tasks / services tied to this phase. | None |
| Secrets/env vars | None new required. Existing `SECRET_KEY`/`DATABASE_URL` cover it. | None |
| Build artifacts / migrations | Adding `"apps.expenses"` to `INSTALLED_APPS` + new migrations. `Category.supports_alcohol` is an **additive migration on an existing table** (`trips_category`) — must default existing rows (default the seeded Food category to `True`, others `False`). Existing Phase-2 categories created in tests/dev get the field default. | New migration with a sensible `default` (recommend `default=False`, then a data migration or seed sets Food→True) |

**The one schema-evolution gotcha:** `Category.supports_alcohol` lands on a table that may already have rows (in dev/test DBs). Give the field a `default` so the migration applies without prompting, and decide whether existing "Food" categories should be flipped to `True` (recommend a data migration or rely on per-trip seeding for new trips). For the seeded defaults (Food/Store/Excursion), seed `supports_alcohol=True` only for Food.

## Common Pitfalls

### Pitfall 1: The import-linter contract does NOT yet enforce "only services.py imports domain"
**What goes wrong:** The CONTEXT decision and `<specifics>` say "only `apps/expenses/services.py` imports `domain/`; import-linter gate stays green." But the current `.importlinter` has `root_packages = domain` and a single `forbidden` contract that stops `domain` from importing django/rest_framework. It says **nothing** about which backend modules may import `domain`. A developer could `from domain import ...` in `views.py` and the gate would stay green.
**Why it happens:** The existing contract protects domain purity (the inverse direction). Nothing protects the "single importer" architectural rule.
**How to avoid:** Add a SECOND import-linter contract (a `forbidden` contract: `apps.expenses.views`, `apps.expenses.serializers`, and other apps' modules forbidden from importing `domain`; OR a `layers`/`independence` contract). The planner should add a task to extend `.importlinter` with this guard and prove it catches a violation. Note: `apps.audit.services` and `apps.trips.services` already import `domain.errors` (for `DomainValidationError`) — the new contract must ALLOW the error contract import while forbidding engine-function imports outside `apps.expenses.services`, OR scope the rule to the engine modules specifically. **Flag this as a design decision for the planner** (the simplest correct rule: forbid `domain.split|rollup|orchestrators|netting|money` imports everywhere except `apps.expenses.services`; allow `domain.errors`/`domain.types` more broadly).
**Warning signs:** A `grep -r "from domain import" backend/apps` returns hits outside `services.py` for engine functions.

### Pitfall 2: Getting the settlement sign backwards
**What goes wrong:** "X paid Y $10" adjusts the balance in the wrong direction, so settling makes the debt *grow* or settles the wrong party.
**Why it happens:** The per-payer balance sign convention (positive = is owed, negative = owes) is easy to invert when mapping a real-world "paid" event.
**How to avoid:** Pin it with an explicit fixture (Pattern 5): construct a trip where payer A owes payer B exactly $10, record a settlement "A paid B $10", assert the A↔B edge becomes empty (debt cleared). Then test over-settlement (A paid B $15 → B now owes A $5, edge flips).
**Warning signs:** A settlement increases an edge amount, or settling the exact owed amount leaves a non-zero edge.

### Pitfall 3: Payment minor-unit rounding makes a valid-looking request 400
**What goes wrong:** Client sends `total="30.00"` and payments `["10.00","10.00","10.005"]`; per-line `to_minor` rounds the third to 1001, sum 3001 ≠ 3000 → `PAYMENTS_SUM_MISMATCH`.
**Why it happens:** Each payment line is converted independently with ROUND_HALF_UP; the engine demands exact equality (split.py:142).
**How to avoid:** This is correct behavior (the engine is strict by design). Document it; the serializer can optionally reject payment decimals with more places than the currency exponent before they reach the engine, giving a cleaner field-level 400. Ensure `Payment.amount` and `total` are both `DecimalField(decimal_places=2)` for EUR so the DB itself rejects over-precise values.
**Warning signs:** Intermittent 400s on "round-looking" multi-payer splits.

### Pitfall 4: `is_food` driven by the wrong source
**What goes wrong:** Alcohol lines are submitted for a "Store" expense and silently ignored (engine returns alcohol component 0 because `is_food=False`), OR a food expense's alcohol is dropped because `supports_alcohol` wasn't seeded True.
**Why it happens:** `ExpenseInput.is_food` gates the entire alcohol path (split.py:70). It must come from `category.supports_alcohol`.
**How to avoid:** (a) Seed `supports_alcohol=True` for the Food default category; (b) serializer rejects alcohol lines when `category.supports_alcohol` is False (clean 400 instead of silent drop); (c) test both: food category with alcohol splits correctly; non-food category with alcohol lines → 400.
**Warning signs:** Alcohol entered but every drinker's share is 0.

### Pitfall 5: History queryset leaks across the active/disabled boundary
**What goes wrong:** Balances accidentally include disabled expenses (using `all_objects`), or history hides disabled rows (using `objects`).
**Why it happens:** `SoftDeleteModel` ships two managers; the default `objects` filters to active. History needs `all_objects`; balances need `objects`.
**How to avoid:** Balances fold over `trip.expenses.all()` (default `objects` → active only). History list uses `Expense.all_objects` scoped by trip. Add a test: a disabled expense appears in history (flagged) but contributes 0 to balances (CC-25).
**Warning signs:** A soft-deleted expense still moves the balance, or vanishes from history.

### Pitfall 6: JSONB fidelity for `overlay_snapshot` only tested on Postgres
**What goes wrong:** `overlay_snapshot` round-trips fine on sqlite-fast but a Postgres `jsonb` quirk (key ordering, int vs str keys) surfaces only in Docker.
**Why it happens:** Local default is sqlite-fast; JSONB is Postgres-specific (Phase-2 precedent: audit `before/after` fidelity is a `@pytest.mark.postgres` test).
**How to avoid:** The overlay_snapshot capture/restore correctness (does `_overlay_from_snapshot` rebuild a valid `PayerOverlay`) MUST be tested unmarked on sqlite-fast (it's pure logic). Add a SEPARATE `@pytest.mark.postgres` test asserting jsonb round-trip fidelity of the stored snapshot. Storing pairs as a JSON array of 2-int arrays avoids the int-vs-str-key problem entirely (recommend the array shape over an object with int keys).
**Warning signs:** Overlay tests green locally, balances wrong in Docker.

### Pitfall 7: Idempotency-Key replay returns a stale or wrong result
**What goes wrong:** A replayed POST returns a 201 with a freshly-recomputed (possibly different) balance, or creates a duplicate because the key check races.
**Why it happens:** Naive idempotency stores only the expense id; balances recompute on replay and may differ if the ledger changed between calls.
**How to avoid:** Minimal correct approach — a small `IdempotencyKey(trip, key, expense, created_at)` row with a unique constraint on `(trip, key)`; on replay, return the SAME expense (re-serialize it) with a 200 (or 201 with a replay flag). Do the lookup+insert inside the same `transaction.atomic()` as the create, relying on the unique constraint to serialize concurrent duplicates (catch `IntegrityError` → treat as replay). At 6-user scale, races are rare but the unique constraint makes it correct. Scope the key to the trip (the CONTEXT decision: "within a trip").
**Warning signs:** Duplicate expenses under double-submit; replay returns a different body each time.

### Pitfall 8: Nested route vs flat route for trip-scoped collections
**What goes wrong:** CONTEXT specifies `POST /api/trips/{trip_id}/expenses/` (nested) but Phase-2 used flat routes (`/api/persons/` with `trip` in the payload). Mixing conventions confuses the router and the SPA.
**Why it happens:** Two valid REST styles; Phase-2 chose flat, CONTEXT specifies nested for expenses.
**How to avoid:** Decide explicitly. Two options: (a) nested routes via `drf-nested-routers` (NOT installed — would be a new dependency; avoid unless desired) or manual URL patterns with `trip_id` kwarg; (b) flat routes (`/api/expenses/`, `/api/settlements/`, `/api/balances/?trip=<id>`) consistent with Phase-2, resolving the trip from a query param or payload (membership-checked). **Recommend (b) flat routes for consistency with Phase-2 and zero new deps**, but the CONTEXT URL shapes (`/api/trips/{id}/expenses/`) can be honored with plain Django `path()` patterns + a `trip_id` URL kwarg the viewset reads in `get_queryset`/`_scoped_trip`. Flag for the planner: pick one convention and apply it to expenses, settlements, balances, reports, and setup uniformly. (`balances`/`reports`/`setup` are singletons per trip → nested-under-trip reads most naturally as `path("trips/<int:trip_id>/balances/", ...)`.)
**Warning signs:** Inconsistent URL shapes across the new endpoints; the SPA can't predict routes.

### Pitfall 9: Re-disable / restore status semantics (CC-71)
**What goes wrong:** Re-disabling an already-disabled expense double-writes audit or errors; restoring a never-disabled expense is a no-op that looks like success.
**Why it happens:** `disable()` flips status unconditionally and writes an audit row each call.
**How to avoid:** Guard in the service/view: if already disabled, return 409 (CONTEXT: "Re-disabling an already-disabled expense → 409 / no-op (CC-71)"). For restore, flip `status` back to `active` and `write_audit(action="enable", ...)` only if currently disabled. Note `disable()` itself does not guard against re-disable — the endpoint must. (There is no `restore`/`enable` primitive in `apps.audit.services` — only `disable`; the planner must add the enable/restore path: flip status to active + `write_audit(action="enable", actor, reason)`. `write_audit` supports `action="enable"` — the model comment lists "enable" as a valid action, models.py:46.)
**Warning signs:** Two disable audit rows for one expense; restore of an active expense reports success.

## Code Examples

### The custom exception handler (NEW — wire into settings)
```python
# Source: DRF exception_handler contract + domain/errors.py DomainValidationError
# backend/apps/expenses/exceptions.py  (or apps/common/exceptions.py)
from rest_framework.views import exception_handler as drf_default_handler
from rest_framework.response import Response
from rest_framework import status as http_status
from domain.errors import DomainValidationError

def custom_exception_handler(exc, context):
    if isinstance(exc, DomainValidationError):
        return Response(
            {"code": exc.code, "detail": str(exc)},
            status=http_status.HTTP_400_BAD_REQUEST,
        )
    return drf_default_handler(exc, context)   # everything else → DRF default
```
```python
# backend/config/settings/base.py — add to REST_FRAMEWORK:
REST_FRAMEWORK = {
    # ... existing keys ...
    "EXCEPTION_HANDLER": "apps.expenses.exceptions.custom_exception_handler",
}
```
**Why a global handler over per-serializer try/except:** the engine raises from the SERVICE (not the serializer), so a serializer-local catch (the Phase-2 `PersonSerializer.validate` pattern) won't catch service-raised errors. A global handler catches `DomainValidationError` wherever it surfaces (service, audit primitive, overlay reconstruction) and maps it uniformly. This also covers the audit primitives' `REASON_REQUIRED` / `AUDIT_ACTOR_REASON_REQUIRED` codes for free.

### Per-expense breakdown (detail endpoint)
```python
# Source: domain/orchestrators.py compute_expense_breakdown → ExpenseBreakdown DTO
def expense_breakdown(expense):
    exponent = _exponent_for(expense.trip)
    e = _build_expense_input(expense, exponent)
    overlay = _overlay_from_snapshot(expense.overlay_snapshot)
    bd = compute_expense_breakdown(e, overlay)   # ExpenseBreakdown(per_individual, per_payer_charge, per_payer_balance)
    return {
        "per_individual": [
            {"person": pid, "amount": str(from_minor(amt, exponent))}
            for pid, amt in bd.per_individual
        ],
        "per_payer_charge": [
            {"payer": pid, "amount": str(from_minor(amt, exponent))}
            for pid, amt in bd.per_payer_charge
        ],
        "per_payer_balance": [
            {"payer": pid, "amount": str(from_minor(amt, exponent))}
            for pid, amt in bd.per_payer_balance
        ],
    }
```

### Balances response serialization (edges + per-payer)
```python
# Source: domain Edge DTO (debtor_payer_id, creditor_payer_id, amount_minor)
def serialize_balances(accumulated, edges, exponent):
    return {
        "per_payer": [
            {"payer": pid, "balance": str(from_minor(amt, exponent))}
            for pid, amt in sorted(accumulated.items())
        ],
        "edges": [                                    # "who owes whom"
            {
                "debtor": e.debtor_payer_id,
                "creditor": e.creditor_payer_id,
                "amount": str(from_minor(e.amount_minor, exponent)),
            }
            for e in edges
        ],
    }
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| DRF writable nested serializers | Flat serializer + explicit service `create()` for multi-row atomic writes | Long-standing DRF guidance | DRF's own docs flag writable-nested as manual/fiddly; the service-owns-the-write pattern is cleaner and matches the locked architecture |
| `PageNumberPagination` for feeds | `CursorPagination` for append-mostly chronological data | DRF best practice | Stable pagination under concurrent inserts (no skipped/duplicated rows); CONTEXT-locked |
| Per-serializer DomainValidationError catch | Global `EXCEPTION_HANDLER` | This phase | Catches service-raised domain errors uniformly (the Phase-2 per-serializer catch only worked because validation was serializer-local) |

**Deprecated/outdated:** Nothing in the existing stack is outdated for this phase. Django 5.2 `Meta.constraints` (`CheckConstraint(condition=...)`, `UniqueConstraint(..., condition=...)` for partial unique indexes) is current and already used in Phase 2 (`ck_person_not_self_settled_by`). Note Django 5.1+ renamed `CheckConstraint`'s `check=` kwarg to `condition=` — Phase 2 already uses `condition=` (trips/models.py:109), so follow that.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `Category` stays in the `trips` app and gains `supports_alcohol` there (migration `trips/0002`) | Runtime State Inventory / Pitfall 4 | Low — if planner puts Category in expenses, the migration location changes but the field is the same |
| A2 | Settlement sign: "X paid Y" → `{from_payer: +amt, to_payer: −amt}` improves X's net position | Pattern 5 / Pitfall 2 | Medium — getting it backwards inverts every settlement; MUST be pinned by a fixture (flagged as required test) |
| A3 | Flat routes (Phase-2 style) are acceptable despite CONTEXT's nested URL shape; or nested via plain `path()` kwargs (no new dep) | Pitfall 8 | Low — both are valid REST; planner picks one. No correctness impact, only URL ergonomics |
| A4 | Idempotency stored as an `IdempotencyKey` row with `unique(trip, key)`, replay returns the stored expense | Pitfall 7 | Low — a minimal correct approach; planner may choose a simpler/different store. STATE.md lists this as an open Phase-3 concern |
| A5 | `is_food = category.supports_alcohol` (one flag drives both "is a food category" and "alcohol allowed") | Pattern 1 / Pitfall 4 | Low — CONTEXT says alcohol allowed "only for food-type categories", so the flag conflates cleanly; if a non-food category should ever allow alcohol, split into two flags |
| A6 | Currency exponent is 2 (EUR) for v1; `_exponent_for` returns 2 | Pattern 1 | Low — v1 is single-currency EUR (CLAUDE.md). Multi-currency is v2; `to_minor`/`from_minor` already take an explicit exponent so the seam is ready |
| A7 | Expense user-chosen `date` (a `DateField`) is separate from the server `created_at` timestamp | phase_requirements EXP-01 | Low — STATE.md flags "expense user-chosen date vs server timestamp" as an open question; recommend storing BOTH (`date` = user's bill date for display/sort, `created_at` = audit timestamp) |

**Note:** A2 (settlement sign) is the only Medium-risk assumption and is explicitly flagged as requiring a pinning fixture before it becomes a locked behavior.

## Open Questions

1. **import-linter "single importer" enforcement scope**
   - What we know: the existing contract only protects domain purity (the inverse). `apps.audit.services` and `apps.trips.services` already import `domain.errors`.
   - What's unclear: the exact contract shape that forbids engine-function imports outside `apps.expenses.services` while still allowing `domain.errors`/`domain.types` where already used.
   - Recommendation: add a `forbidden` contract targeting `domain.split`, `domain.rollup`, `domain.orchestrators`, `domain.netting`, `domain.money` as forbidden imports from every backend module EXCEPT `apps.expenses.services`. Leave `domain.errors`/`domain.types` unrestricted (they're the typed contract, legitimately shared). Add a task to prove the gate catches a deliberate violation.

2. **Nested vs flat routing convention** (Pitfall 8)
   - What we know: CONTEXT shows nested URLs; Phase-2 used flat. No `drf-nested-routers` installed.
   - What's unclear: whether to honor the literal nested URL or stay flat.
   - Recommendation: honor nested URL *shape* with plain `path("trips/<int:trip_id>/...")` patterns (no new dependency), reading `trip_id` in the viewset. Apply uniformly to expenses/settlements/balances/reports/setup.

3. **Settlement edit/disable + audit parity**
   - What we know: CONTEXT says Settlement is "soft-deletable + audited" and appears in history.
   - What's unclear: whether settlements need the same edit-as-supersede flow as expenses, or just create + soft-delete.
   - Recommendation: minimal — create + soft-delete (via `disable`) + restore for settlements; edit is lower-value for a simple transfer. Confirm with planner.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Python | All backend code | ✓ | 3.11.9 (local); 3.13 in Docker | — |
| Django | ORM/migrations/transactions | ✓ | 5.2.6 | — |
| djangorestframework | API layer | ✓ | ~=3.16 (pinned) | — |
| pytest + pytest-django | Test harness | ✓ | pytest~=9.0, pytest-django~=4.12 | — |
| factory_boy | Test factories | ✓ | ~=3.3 | — |
| PostgreSQL (daemon) | JSONB-fidelity tests (`@pytest.mark.postgres`) | ✗ (not running locally) | 16.4 in Docker | sqlite-fast for all pure-logic tests; JSONB tests deferred to Docker/CI (Phase-2 precedent) |
| Docker daemon | Full-stack smoke | ✗ (not running locally) | — | `docker compose config` validates; live up is deferred manual UAT (Phase-2 precedent, HUMAN-UAT.md) |

**Missing dependencies with no fallback:** None — every blocking dependency is present.
**Missing dependencies with fallback:**
- Postgres daemon → sqlite-fast for all correctness/logic tests; `@pytest.mark.postgres` tests (JSONB overlay_snapshot fidelity) run in Docker/CI only. **Critical:** all CC-rejection and balance-correctness assertions MUST run unmarked on sqlite-fast (never gate a correctness check behind the postgres marker — the explicit CLAUDE.md rule).
- Docker daemon → `docker compose config` validation only; full-up smoke is deferred human UAT.

## Validation Architecture

> nyquist_validation is enabled (config.json `workflow.nyquist_validation: true`). This section maps every success criterion and corner-case to a provable test.

### Test Framework
| Property | Value |
|----------|-------|
| Framework | pytest 9.0 + pytest-django 4.12 |
| Config file | `pyproject.toml` (`[tool.pytest.ini_options]`: `DJANGO_SETTINGS_MODULE=config.settings.dev`, `pythonpath=["backend"]`, `markers=["postgres: ..."]`) |
| Quick run command | `python -m pytest tests/backend/test_expenses.py -q` (or `-k ccNN` for a single corner case) |
| Full suite command | `python -m pytest -q` (domain + backend; baseline 314 passed per AUTONOMOUS-DECISIONS.md) |
| Postgres-only subset | `python -m pytest -m postgres` (run in Docker; deselected by default) |
| Purity gate | `python -c "from importlinter.cli import lint_imports; import sys; sys.exit(lint_imports())"` (console script not on PATH — Windows Store Python) |

**Harness conventions (from `tests/backend/`):** `pytestmark = pytest.mark.django_db`; `authenticated_client` / `api_client` fixtures (conftest.py); `UserFactory`/`TripFactory`/`PersonFactory`/`CategoryFactory`/`MembershipFactory` (factories.py — add `ExpenseFactory`/`PaymentFactory`/`ParticipationFactory`/`AlcoholLineFactory`/`SettlementFactory` in Wave 0). API tests drive real endpoints via `APIClient` (the IDOR/CR-01 precedent in `test_person_write_api.py`). The `create_trip` service builds a trip with the owner Membership so scoping works.

### Phase Requirements → Test Map
| Req / CC | Behavior | Test Type | Automated Command | File Exists? |
|----------|----------|-----------|-------------------|-------------|
| Success-1 / EXP-01,PAY-01/02,FOOD-01..04 | Composite POST creates expense + children, returns split+balances (decimal strings) | API | `python -m pytest tests/backend/test_expenses.py -k composite_create -x` | ❌ Wave 0 |
| CC-17/CC-51/CC-53 | Σpayments ≠ total → 400 `{code: PAYMENTS_SUM_MISMATCH}` (and PAYMENT_AMOUNT_NOT_POSITIVE) | API | `python -m pytest tests/backend/test_expenses.py -k payments_mismatch -x` | ❌ Wave 0 |
| CC-11 | alcohol component > 0 with no drinker → 400 `ALCOHOL_REQUIRES_DRINKER`; alcohol>total → `ALCOHOL_EXCEEDS_TOTAL` | API | `... -k alcohol_no_drinker` | ❌ Wave 0 |
| CC-09/CC-34 | positive total, no participants → 400 `NO_PARTICIPANTS`; food>0 no eater → `FOOD_REQUIRES_EATER` (CC-72) | API | `... -k no_participants` | ❌ Wave 0 |
| CC-46 (NEGATIVE_TOTAL) | negative total → 400 `NEGATIVE_TOTAL` | API | `... -k negative_total` | ❌ Wave 0 |
| ALCOHOL_LINE_INVALID | by-item qty non-whole / negative line → 400 `ALCOHOL_LINE_INVALID` | API | `... -k alcohol_line_invalid` | ❌ Wave 0 |
| AMBIGUOUS_MULTI_PAYER_NETTING | a single expense whose payments net to ≥2 creditors AND ≥2 debtors → 400 | API | `... -k ambiguous_multipayer` | ❌ Wave 0 |
| CC-38 | money on the wire is exact decimal STRING (not float) on create + balances + breakdown | API | `... -k money_is_string` | ❌ Wave 0 |
| Success-2 / CC-23 | balances feed per-expense overlay_snapshot; mutating live settled_by does NOT change historical balances | service+API | `... -k overlay_snapshot_frozen` | ❌ Wave 0 |
| CALC recompute / CC-67/CC-25 | soft-deleted expense contributes 0; deleting a leg re-opens a netted pair | service+API | `... -k softdelete_reopens_pair` | ❌ Wave 0 |
| Success-3 / AUDIT-01/02, CC-26/CC-70/CC-71 | edit (audited before/after) + soft-delete (reason+actor) + restore; re-disable→409 | API | `... -k edit_disable_restore` | ❌ Wave 0 |
| CC-25 visibility | disabled expense visible (flagged) in history but 0 in balances | API | `... -k disabled_visible_in_history` | ❌ Wave 0 |
| Success-4 / SETTLE-01/02 | settlement "X paid Y Z" reduces the pairwise edge; exact-amount settlement clears the edge; over-settle flips it | service+API | `... -k settlement_reduces_edge` | ❌ Wave 0 |
| Success-5 / HIST | cursor-paginated history exposes active+disabled chronologically | API | `... -k history_cursor_pagination` | ❌ Wave 0 |
| Success-5 / HIST-02 (breakdown) | `GET /expenses/{id}/` returns per_individual/per_payer_charge/per_payer_balance | API | `... -k expense_breakdown_detail` | ❌ Wave 0 |
| RPT-01 | spend-by-category aggregation from active ledger | API | `... -k report_by_category` | ❌ Wave 0 |
| RPT-02 | spend-by-person/payer aggregation from active ledger | API | `... -k report_by_payer` | ❌ Wave 0 |
| TRIP-02 | guided setup configures participants + overlay + currency atomically | API | `... -k guided_setup` | ❌ Wave 0 |
| MEMBER-02 | any trip member (not just owner) can add/edit expenses; add managed + invited persons | API | `... -k member_can_add_expense` | ❌ Wave 0 |
| IDOR (AUTH-04) | non-member: `[]` on list, 404 on detail, write blocked; unauth 401 — for expenses/settlements/balances/reports | API | `... -k idor` | ❌ Wave 0 |
| Idempotency | replayed POST with same `Idempotency-Key` returns the same expense, no duplicate | API | `... -k idempotency_replay` | ❌ Wave 0 |
| overlay_snapshot JSONB fidelity | stored snapshot round-trips on Postgres jsonb | API (postgres) | `python -m pytest tests/backend/test_expenses.py -m postgres` | ❌ Wave 0 |
| import-linter single-importer | engine-function import outside `apps.expenses.services` → gate BROKEN | gate | `python -c "from importlinter.cli import lint_imports; ..."` | ❌ Wave 0 (extend `.importlinter`) |

### Sampling Rate
- **Per task commit:** the task's targeted tests (e.g. `python -m pytest tests/backend/test_expenses.py -k <case> -x`) + the purity/import-linter gate when `services.py` or `.importlinter` changed.
- **Per wave merge:** `python -m pytest tests/backend -q` (full backend suite) + `lint_imports`.
- **Phase gate:** `python -m pytest -q` (full domain+backend, all green) + `lint_imports` KEPT + `cd backend && python manage.py makemigrations --check` (exit 0). Postgres-marked JSONB test run in Docker before phase sign-off (or deferred to HUMAN-UAT.md per Phase-2 precedent if the daemon is down).

### Wave 0 Gaps
- [ ] `tests/backend/test_expenses.py` — the composite-create + all CC-rejection + balance-correctness assertions (the bulk of Dimension-8 work). MUST be unmarked (sqlite-fast).
- [ ] `tests/backend/test_settlements.py` (or in test_expenses) — settlement sign/fold fixtures (the A2 pinning tests).
- [ ] `tests/backend/factories.py` — add `ExpenseFactory`, `PaymentFactory`, `ParticipationFactory`, `AlcoholLineFactory`, `SettlementFactory` (extend the existing module; it's the established factory seam).
- [ ] `.importlinter` — add the "single importer" `forbidden` contract + a test proving it catches a violation.
- [ ] `backend/apps/expenses/exceptions.py` + `EXCEPTION_HANDLER` wiring — net-new; needed before any CC-rejection test can assert the `{code, detail}` 400 body.
- [ ] One `@pytest.mark.postgres` test for `overlay_snapshot` jsonb fidelity (Docker/CI only).
- [ ] `ExpenseFactory` must set a valid `overlay_snapshot` + a `supports_alcohol` category so factory-built expenses pass the engine.

## Security Domain

> security_enforcement is enabled (config.json `workflow.security_enforcement: true`, ASVS level 1, block_on: high).

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes (inherited) | Cookie-JWT (Phase 2 `JWTCookieAuthentication`) + header JWT for bot/mobile; default `IsAuthenticated`. No new auth in this phase. |
| V3 Session Management | yes (inherited) | SimpleJWT rotation + blacklist (Phase 2); unchanged here. |
| V4 Access Control | **yes (primary)** | `TripScopedQuerysetMixin` (list-scope, the IDOR fix) + `IsTripMember` (object perm) on EVERY new viewset. Trip resolved server-side. Any member may add/edit (MEMBER-02) — not owner-only. |
| V5 Input Validation | **yes (primary)** | Explicit serializer `fields` (never `__all__`); DRF field validation for types/choices; `DecimalField` (no float); ids validated same-trip; domain guards for arithmetic. Money as decimal strings (no float coercion). |
| V6 Cryptography | no | No new crypto. Money is integer arithmetic. Audit hash-chain is a deferred v2 concern (Phase-2 reserved `prev_hash`). |
| V7 Error Handling/Logging | yes | The new `EXCEPTION_HANDLER` maps `DomainValidationError` → 400 `{code, detail}` (no stack-trace leak); audit log records actor+reason for every create/edit/disable (AUDIT-03). |

### Known Threat Patterns for Django/DRF + ledger

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Cross-trip IDOR (read another trip's expenses via list/detail) | Information disclosure / Elevation | `TripScopedQuerysetMixin` on list + `IsTripMember` on detail; non-member `[]`/404 (the Phase-2 matrix, extended to expenses/settlements/balances/reports) |
| Mass-assignment (forge `created_by`/`status`/`trip`, undelete) | Tampering / Elevation | Explicit serializer `fields` + `read_only_fields` for server-set columns (T-02-19); server-set `trip`/`created_by`/`status` |
| Cross-trip data reference (expense referencing another trip's Person/Category as payer/participant) | Tampering | Validate every `person`/`payer`/`category` id belongs to the scoped trip in the serializer/service (the CR-01 cross-trip-reference class from Phase 2, now on expense children) |
| Money tampering via float coercion | Tampering | `DecimalField` + integer-minor engine + decimal-string wire (CC-38); `float()` banned (CC-47b, AST-guarded in domain) |
| Hard-delete / silent edit (evade audit) | Repudiation | Soft-delete only via `disable()`; edit writes `write_audit(before/after)`; append-only `AuditLogEntry` (no update/delete path) |
| Unbounded payload (huge participations/payments list) | DoS | DRF default request size limits; consider a sane max on list lengths in the serializer (6-user scale → small lists; low priority but cheap) |
| Idempotency-Key abuse (replay to read another trip's result) | Information disclosure | Scope the key to `(trip, key)` and resolve the trip via membership; a replay only ever returns the caller's own trip's expense |

**Cross-trip reference is the highest-value new threat:** Phase 2 proved the IDOR matrix for Trip/Person. Phase 3 adds expense *children* that carry foreign-key ids (payer, participant person, category) — each MUST be validated as same-trip in the serializer/service, exactly as `validate_overlay` does for `settled_by`. An expense referencing a payer from another trip is the new instance of the CR-01 class. Add explicit 400 tests (`block_on: high` → these are blocking).

## Sources

### Primary (HIGH confidence — code read this session)
- `domain/__init__.py`, `domain/types.py`, `domain/errors.py`, `domain/money.py`, `domain/split.py`, `domain/rollup.py`, `domain/orchestrators.py`, `domain/netting.py` — the complete engine public API, exact signatures, DTO shapes, error codes (read 2026-05-31).
- `backend/apps/common/{models,managers,mixins,permissions}.py` — `SoftDeleteModel` dual managers, `TripScopedQuerysetMixin`, `IsTripMember`.
- `backend/apps/audit/{models,services,managers}.py` — `AuditLogEntry` (append-only), `write_audit`/`disable` signatures + error codes.
- `backend/apps/trips/{models,services,serializers,views,urls}.py` — Trip/Membership/Person/Category, `create_trip`/`validate_overlay`, the explicit-fields serializer + trip-scoped viewset + router patterns.
- `backend/config/settings/base.py` + `dev.py` + `config/urls.py` — DRF settings (`COERCE_DECIMAL_TO_STRING=True`, NO `EXCEPTION_HANDLER`), sqlite-fast default, route mounting.
- `tests/backend/{conftest,factories,test_isolation,test_person_write_api}.py` + `tests/domain/test_corner_cases.py` — the test harness, factory patterns, IDOR/CR-01 matrix style, `-k ccNN` selection.
- `pyproject.toml`, `.importlinter`, `requirements.txt`, `requirements-dev.txt` — pytest config, the (purity-only) import contract, pinned deps.
- `python -c "import django"` → 5.2.6; `import pytest_django` → ok; `python --version` → 3.11.9 (verified this session).
- `.planning/phases/01-04-SUMMARY.md`, `02-03-SUMMARY.md`, `02-04-SUMMARY.md` — `compute_balances` signature decision, settlement/soft-delete semantics, the trip-scoped viewset + IDOR matrix precedent.
- `.planning/STATE.md`, `.planning/config.json`, `.planning/AUTONOMOUS-DECISIONS.md` — accumulated decisions, nyquist/security flags, the autonomous run mandate + 314-test baseline.

### Secondary (MEDIUM confidence)
- DRF writable-nested-serializer guidance (training knowledge, corroborated by the locked "thin view → fat service" architecture) — the basis for recommending a flat serializer + explicit service over writable-nested.

### Tertiary (LOW confidence)
- None. Every recommendation traces to code read this session or a locked decision.

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH — zero new deps; all versions verified against the installed environment and pinned requirements.
- Architecture (ORM↔DTO bridge, settlement folding, exception handler, recompute-on-read): HIGH — grounded in exact engine signatures and Phase-2 primitives read this session. The one Medium item is the settlement *sign* (A2), explicitly flagged for a pinning fixture.
- Pitfalls: HIGH — derived from real gaps found in the code (no exception handler yet; import-linter doesn't enforce single-importer; no `enable`/`restore` primitive; `Category.supports_alcohol` additive migration).
- Validation architecture: HIGH — maps every CC-code and success criterion to a concrete `-k` test against the established harness.

**Research date:** 2026-05-31
**Valid until:** 2026-06-30 (stable — local-only repo, pinned deps, no fast-moving external surface). Re-verify only if the domain engine API or Phase-2 primitives change.
