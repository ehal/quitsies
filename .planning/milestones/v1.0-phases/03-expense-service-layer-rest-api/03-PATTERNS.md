# Phase 3: Expense Service Layer & REST API - Pattern Map

**Mapped:** 2026-05-31
**Files analyzed:** 18 (13 to create, 5 to modify)
**Analogs found:** 18 / 18 (every new/modified file has a real in-repo analog; zero "no analog")

> This phase is ~90% wiring of proven Phase-2 primitives + the pure `domain/` engine. The richest analogs already exist in this repo. Each new file below maps to a concrete analog file with line-anchored excerpts to copy. The only genuinely net-new shapes (no analog): the **global DRF exception handler** (`exceptions.py`), the **ORM->DTO mapper** body inside `services.py`, the **settlement-fold sign convention**, and **idempotency** — all flagged inline.

---

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `backend/apps/expenses/__init__.py` | package | — | `backend/apps/audit/__init__.py` (empty) | exact |
| `backend/apps/expenses/apps.py` | config | — | `backend/apps/trips/apps.py` (`TripsConfig`) | exact |
| `backend/apps/expenses/models.py` | model | CRUD | `backend/apps/trips/models.py` (SoftDeleteModel subclasses, trip FK, Meta.constraints) | exact (role+flow) |
| `backend/apps/expenses/services.py` | service | transform + CRUD | `backend/apps/trips/services.py` (atomic `create_trip`) + `domain/orchestrators.py` (DTO fold) | role-match (atomic write) / partial (ORM->DTO body is net-new) |
| `backend/apps/expenses/serializers.py` | serializer | request-response | `backend/apps/trips/serializers.py` (explicit fields, `validate()` -> `DomainValidationError`) | exact (role) |
| `backend/apps/expenses/views.py` | controller (viewset) | request-response | `backend/apps/trips/views.py` (`TripScopedQuerysetMixin`, `IsTripMember`, `perform_create` -> service, `_scoped_trip`) | exact |
| `backend/apps/expenses/urls.py` | route | request-response | `backend/apps/trips/urls.py` (DefaultRouter) + `backend/apps/accounts/urls.py` (`path()` for non-router views) | exact |
| `backend/apps/expenses/exceptions.py` | utility (error handler) | request-response | RESEARCH §"custom exception handler" (lines 535-558) — **net-new**; nearest in-repo is the per-serializer catch at `trips/serializers.py:136-139` | partial (no in-repo handler; build from RESEARCH) |
| `backend/apps/expenses/migrations/__init__.py` | package | — | `backend/apps/trips/migrations/__init__.py` (empty) | exact |
| `backend/apps/expenses/migrations/0001_initial.py` | migration | — | `backend/apps/trips/migrations/0001_initial.py` (CreateModel + constraints) | exact |
| `backend/apps/expenses/admin.py` | config | — | `backend/apps/trips/admin.py` (thin `ModelAdmin` registrations) | exact |
| `tests/backend/factories.py` (MODIFY) | test | — | itself — extend the existing factory module (`TripFactory`/`PersonFactory`/`CategoryFactory`) | exact |
| `tests/backend/test_expenses.py` | test | — | `tests/backend/test_person_write_api.py` (APIClient matrix) + `tests/domain/test_corner_cases.py` (CC selection) | exact |
| `tests/backend/test_settlements.py` | test | — | `tests/backend/test_person_write_api.py` + the A2 sign fixtures (Pattern 5) | exact |
| `tests/backend/test_balances.py` (or in test_expenses) | test | — | `tests/backend/test_softdelete.py` (active/disabled boundary) + `test_isolation.py` | exact |
| `backend/apps/trips/models.py` (MODIFY) | model | CRUD | itself — add `Category.supports_alcohol` field next to `Category` (models.py:139-149) | exact |
| `backend/apps/trips/migrations/0002_*.py` | migration | — | `trips/migrations/0001_initial.py` (`AddField` for `supports_alcohol`) | exact |
| `backend/config/settings/base.py` (MODIFY) | config | — | itself — add `EXCEPTION_HANDLER` + `DEFAULT_PAGINATION_CLASS` to the `REST_FRAMEWORK` block (base.py:124-133) + `"apps.expenses"` to `INSTALLED_APPS` (base.py:56-60) | exact |
| `backend/config/urls.py` (MODIFY) | route | — | itself — add `path("api/", include("apps.expenses.urls"))` (urls.py:12-20) | exact |
| `.importlinter` (MODIFY) | config | — | itself — add a SECOND `forbidden` contract beside `domain-purity` (.importlinter:13-21) | exact |

---

## Pattern Assignments

### `backend/apps/expenses/models.py` (model, CRUD)

**Analog:** `backend/apps/trips/models.py` (read in full)
**read_first:** `backend/apps/trips/models.py`, `backend/apps/common/models.py`, `domain/types.py`

**Copy verbatim — SoftDeleteModel subclass + trip-scoped FK + index** (trips/models.py:139-149, the `Category` shape is the minimal template):
```python
from apps.common.models import SoftDeleteModel  # gives status + objects/all_objects (common/models.py:15-31)

class Expense(SoftDeleteModel):
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="expenses")
    category = models.ForeignKey("trips.Category", on_delete=models.PROTECT, related_name="expenses")
    date = models.DateField()                                    # user's bill date (A7: distinct from created_at)
    total = models.DecimalField(max_digits=12, decimal_places=2) # EUR major units (CLAUDE.md money rules)
    overlay_snapshot = models.JSONField(default=list)            # [[person_id, payer_id], ...] (Pattern 2)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="expenses")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_expense_trip")]
```

**Critical field-type rules (from CLAUDE.md + RESEARCH Pattern 1 / Pitfall 3):**
- `total`, `Payment.amount`, `AlcoholLine.unit_price` are **`DecimalField(max_digits=12, decimal_places=2)`** — never `FloatField` (the #1 banned antipattern). The DB itself then rejects over-precise EUR values (Pitfall 3).
- `AlcoholLine.qty` is **`DecimalField`** (litres or count), NOT integer — the engine's `AlcoholLineInput.qty` is `Decimal` (types.py:54, CC-47b bans float). Use wider `decimal_places` (e.g. 4) for by-volume litres; the by-item whole-number check is the engine's (split.py:87-91).
- `overlay_snapshot` is **`JSONField`** mirroring the audit `before/after` pattern (audit/models.py:49 `before = models.JSONField(null=True)`). Store a **list of `[person_id, payer_id]` 2-int arrays** (Pattern 2 / Pitfall 6 — avoids the jsonb int-vs-str-key trap).

**Child models** (`Payment`, `Participation`, `AlcoholLine`, `Settlement`) follow the same `SoftDeleteModel` + trip-scoped shape. `kind` on `AlcoholLine` is a `CharField(choices=...)` mirroring `SoftDeleteModel.Status` TextChoices (common/models.py:16-18) — values `"volume"`/`"item"` matching `AlcoholMode` (types.py:37-38). `Settlement(trip, from_payer, to_payer, amount, date, status)` per CONTEXT — both FKs to `trips.Person`.

**Meta.constraints pattern to mirror** (trips/models.py:105-113 — note Django 5.1+ uses `condition=`, NOT `check=`; RESEARCH State-of-the-Art line 612):
```python
models.CheckConstraint(
    condition=~models.Q(settled_by=models.F("id")),
    name="ck_person_not_self_settled_by",
)
```
Apply the analog for ledger invariants where expressible as a single-column check (e.g. `total >= 0`, `amount > 0`). Cross-row invariants (Σpayments == total) are NOT a single-column check — they live in the engine (split.py:142), surfaced as 400.

**What to change vs the analog:** add money `DecimalField`s and the `JSONField` (Category/Person have neither); add child-row FKs (`expense = models.ForeignKey(Expense, related_name="payments"|"participations"|"alcohol_lines")`) — the `related_name`s `expense.payments.all()` / `.participations.all()` / `.alcohol_lines.all()` are exactly what the service mapper iterates (RESEARCH Pattern 1, lines 247-262).

---

### `backend/apps/expenses/services.py` (service, transform + atomic CRUD) — THE SOLE `domain/` IMPORTER

**Analog (atomic-write skeleton):** `backend/apps/trips/services.py` (`create_trip`, lines 58-67)
**Analog (DTO fold logic):** `domain/orchestrators.py` (`compute_balances`, lines 92-140; `compute_expense_breakdown`, lines 42-89)
**Analog (audit usage):** `backend/apps/audit/services.py` (`write_audit` lines 62-84, `disable` lines 87-114)
**read_first:** `backend/apps/trips/services.py`, `backend/apps/audit/services.py`, `domain/__init__.py`, `domain/types.py`, `domain/money.py`, `domain/orchestrators.py`, `domain/netting.py`

**Copy the atomic-transaction skeleton** (trips/services.py:58-67 — the exact `@transaction.atomic` + keyword-only-args + "never half-written" shape):
```python
from django.db import transaction
from domain.errors import DomainValidationError

@transaction.atomic
def create_trip(*, name, created_by, currency="EUR"):
    trip = Trip.objects.create(name=name, currency=currency, created_by=created_by)
    Membership.objects.create(user=created_by, trip=trip, role="owner")
    return trip
```
Mirror this for `create_expense(*, trip, actor, category, date, total, participations, alcohol, payments, idempotency_key=None)`: wrap the whole multi-row write (Expense + Payment[] + Participation[] + AlcoholLine[] + `write_audit`) in one `transaction.atomic()`.

**Copy the engine import block + the ORM->DTO mapper** (this body is **net-new**, but RESEARCH Pattern 1 lines 234-269 gives the exact shape grounded in `domain/types.py`):
```python
from domain import (
    ExpenseInput, ParticipationInput, AlcoholLineInput, PaymentInput,
    PayerOverlay, AlcoholMode, to_minor, from_minor,
    compute_expense_breakdown, compute_balances, net_balances,
)

def _exponent_for(trip) -> int:
    return 2  # EUR v1 (A6). Future multi-currency reads a per-trip minor_units; never hardcode ÷100.

def _build_expense_input(expense, exponent: int) -> ExpenseInput:
    return ExpenseInput(
        total_minor=to_minor(expense.total, exponent),
        is_food=expense.category.supports_alcohol,               # Pitfall 4: is_food == supports_alcohol
        participations=tuple(
            ParticipationInput(person_id=p.person_id, ate=p.ate, drank=p.drank)
            for p in expense.participations.all()),
        alcohol_lines=tuple(
            AlcoholLineInput(
                mode=AlcoholMode.BY_VOLUME if line.kind == "volume" else AlcoholMode.BY_ITEM,
                unit_price_minor=to_minor(line.unit_price, exponent),
                qty=line.qty)                                    # stays Decimal (types.py:54)
            for line in expense.alcohol_lines.all()),
        payments=tuple(
            PaymentInput(payer_person_id=pay.payer_id, amount_minor=to_minor(pay.amount, exponent))
            for pay in expense.payments.all()),
    )
```

**Overlay snapshot capture/restore** (Pattern 2 — `PayerOverlay.settled_by` is `tuple[tuple[int,int],...]`, types.py:97, NOT a dict):
```python
def _capture_overlay_snapshot(trip) -> list[list[int]]:
    return [[p.id, p.settled_by_id] for p in trip.persons.all() if p.settled_by_id is not None]

def _overlay_from_snapshot(snapshot) -> PayerOverlay:
    return PayerOverlay(settled_by=tuple((pid, payer) for pid, payer in snapshot))
    # PayerOverlay.__post_init__ raises OVERLAY_DUPLICATE_PERSON on a dup person_id (types.py:99-108)
```
> CC-23 invariant: read the FROZEN snapshot at balance time, NEVER live `Person.settled_by`. `roll_up_to_payers` reads only the passed overlay. **Required test** (Pattern 2 / RESEARCH line 298).

**Soft-delete + edit audit** — call the Phase-2 primitives verbatim, do NOT rebuild:
- soft-delete: `disable(expense, actor=request.user, reason=reason)` (audit/services.py:87-114 — flips status + writes audit atomically, enforces non-blank reason).
- edit: capture `before = serialize_snapshot(...)` (audit/services.py:44-59), update rows, then `write_audit(trip=expense.trip, actor=actor, action="edit", target=expense, before=before, after=after, reason=reason)` (audit/services.py:62-84). The audit log IS the version history (CC-26).
- restore/enable: **no `enable`/`restore` primitive exists** (audit/services.py only has `disable`) — the service must flip `status` back to `active` + `write_audit(action="enable", ...)` itself (Pitfall 9; `"enable"` is a valid action per audit/models.py:46). Guard re-disable -> 409 (CC-71).

**Balances + settlement fold** (Pattern 5 — the engine has NO settlement input; `compute_balances` signature is `Iterable[tuple[ExpenseInput, PayerOverlay]] -> (dict, list[Edge])`, orchestrators.py:92-94). Fold settlements as single-creditor/single-debtor balance maps `{from_payer_id: +amt, to_payer_id: -amt}` then re-net via `net_balances` (netting.py:95). **A2 sign convention is the #1 bug — pin with a fixture** (Pitfall 2).

**`Edge` shape for serialization** (types.py:124-131): `Edge(debtor_payer_id, creditor_payer_id, amount_minor)`. Serialize money via `from_minor(amount, exponent)` -> `str(...)` (RESEARCH lines 585-601).

**What to change vs analogs:** `create_trip` is a 2-row write; `create_expense` is an N-row composite write that ALSO calls the engine for validation (`compute_expense_breakdown` raises before persist — RESEARCH diagram step 4, line 173) and recomputes balances. The DTO-mapping + settlement-fold + idempotency bodies have no in-repo analog — build from RESEARCH Patterns 1/2/5 and Pitfall 7.

---

### `backend/apps/expenses/serializers.py` (serializer, request-response)

**Analog:** `backend/apps/trips/serializers.py` (read in full)
**read_first:** `backend/apps/trips/serializers.py`, `backend/apps/expenses/services.py`

**Copy the explicit-fields + read-only-server-set discipline** (trips/serializers.py:39-43 — never `__all__`, T-02-19 mass-assignment guard):
```python
class Meta:
    model = Trip
    fields = ["id", "name", "currency", "status", "created_at"]
    read_only_fields = ["id", "status", "created_at"]
```
For the read serializers (`ExpenseReadSerializer`, `SettlementSerializer`): explicit `fields`, with `trip` / `created_by` / `status` **read-only** (server-set). Expose `status` so the SPA flags disabled rows (Pattern 7, line 435). Money fields serialize as strings automatically via `COERCE_DECIMAL_TO_STRING=True` (base.py:132) — do not hand-`str()`.

**Copy the `validate()` -> `DomainValidationError` -> 400 translation** (trips/serializers.py:109-141 — the exact try/except shape):
```python
from domain.errors import DomainValidationError
def validate(self, attrs):
    ...
    try:
        validate_overlay(probe)
    except DomainValidationError as exc:
        raise serializers.ValidationError({"settled_by": str(exc)}) from exc
    return attrs
```
> NOTE: in Phase 3 the engine raises from the **service**, not the serializer, so the *primary* domain-error mapping moves to the global `exceptions.py` handler (RESEARCH line 558). The serializer's `validate()` is still the place for **data-quality** cross-field checks that are NOT domain arithmetic: every `person`/`payer`/`category` id is same-trip (the CR-01 class — Security Domain line 740), and alcohol-lines-present requires `category.supports_alcohol` (Pitfall 4b — clean 400 vs silent engine drop). Do NOT duplicate the arithmetic guards (Σpayments==total etc.) here — leave them to the engine (RESEARCH Pattern 6 validation-split, lines 416-418).

**Composite write serializer** (Pattern 6, lines 378-403 — a **plain `serializers.Serializer`**, NOT `ModelSerializer`, NOT writable-nested): nested `_ParticipationField(many=True)`, `_AlcoholLineField(many=True)`, `_PaymentField(many=True)`, all `DecimalField(max_digits=12, decimal_places=2)` for money (qty `decimal_places=4`). The view hands `s.validated_data` to `create_expense`.

**Validation discipline anchor** (trips/serializers.py:91-96 — the blank-name guard to mirror for any free-text field):
```python
def validate_display_name(self, value):
    name = (value or "").strip()
    if not name:
        raise serializers.ValidationError("Display name must not be blank.")
    return name
```

---

### `backend/apps/expenses/views.py` (controller / viewset, request-response)

**Analog:** `backend/apps/trips/views.py` (read in full — `TripViewSet` + `PersonViewSet`)
**read_first:** `backend/apps/trips/views.py`, `backend/apps/common/mixins.py`, `backend/apps/common/permissions.py`, `backend/apps/expenses/services.py`

**Copy the trip-scoped viewset shape VERBATIM** (trips/views.py:53-72 — the IDOR spine; RESEARCH Pattern 3 lines 304-318):
```python
from apps.common.mixins import TripScopedQuerysetMixin
from apps.common.permissions import IsTripMember
from rest_framework.permissions import IsAuthenticated

class PersonViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    queryset = Person.objects.all()
    serializer_class = PersonSerializer
    trip_lookup = "trip__memberships__user"          # default; scopes LIST by membership (IDOR fix)
    permission_classes = [IsAuthenticated, IsTripMember]
```
`ExpenseViewSet` / `SettlementViewSet` copy this exactly (`trip_lookup` default works — Expense has a `trip` FK).

**Copy `perform_create` delegating to the service** (trips/views.py:43-51 and 100-102 — thin view -> fat service):
```python
def perform_create(self, serializer):
    trip = create_trip(name=..., created_by=self.request.user, ...)
    serializer.instance = trip                       # bind real row for the 201 body
```
For the composite POST, override `create()` (not just `perform_create`) per RESEARCH Pattern 6 lines 405-414: validate with `ExpenseWriteSerializer`, resolve trip via `_scoped_trip()`, call `expense_services.create_expense(...)`, return `Response(result, status=201)`.

**Copy the membership-checked `_scoped_trip` helper** (trips/views.py:74-89 — resolves + caches the trip from the request, 404s a foreign/missing trip BEFORE any insert; this is the CR-02 write-hole fix):
```python
def _scoped_trip(self):
    if not hasattr(self, "_scoped_trip_cache"):
        trip_id = self.request.data.get("trip")      # or the trip_id URL kwarg (Pitfall 8)
        self._scoped_trip_cache = get_object_or_404(
            Trip.objects.filter(memberships__user=self.request.user).distinct(), pk=trip_id)
    return self._scoped_trip_cache
```

**History list — override `get_queryset` to use `all_objects`** (RESEARCH Pattern 7 lines 430-433; the dual-manager source is common/models.py:27-28). Balances/reports use the default `objects` (active only). Apply `LedgerCursorPagination` (Pattern 7, `ordering = "-date","-id"`).

**Non-negotiable IDOR rules to preserve** (trips/views.py:10-13 docstring): do NOT override `get_object` without `self.check_object_permissions` (DRF #5232 — Phase 2 deliberately left it un-overridden).

**Balances / Reports / Setup** are singletons-per-trip, not CRUD collections -> use `APIView` (or `@api_view`) mounted at `path("trips/<int:trip_id>/balances/", ...)` rather than the router. They still set `permission_classes = [IsAuthenticated, IsTripMember]` and resolve the trip membership-scoped (Pitfall 8 recommendation).

---

### `backend/apps/expenses/urls.py` (route, request-response)

**Analog (router):** `backend/apps/trips/urls.py` (lines 13-21)
**Analog (path() for non-router views):** `backend/apps/accounts/urls.py` (lines 17-24)
**read_first:** `backend/apps/trips/urls.py`, `backend/apps/accounts/urls.py`

**Copy the DefaultRouter registration** (trips/urls.py:17-21) for the CRUD viewsets:
```python
from rest_framework.routers import DefaultRouter
router = DefaultRouter()
router.register("expenses", ExpenseViewSet, basename="expense")
router.register("settlements", SettlementViewSet, basename="settlement")
urlpatterns = router.urls
```

**Copy the `path()` style** (accounts/urls.py:19-24) for the singleton/nested reads (balances/reports/setup) — honoring CONTEXT's nested URL shape with plain `path()` + a `trip_id` kwarg (no new dependency; Pitfall 8 / Open Question 2):
```python
from django.urls import path
urlpatterns += [
    path("trips/<int:trip_id>/balances/", BalancesView.as_view(), name="trip-balances"),
    path("trips/<int:trip_id>/reports/", ReportsView.as_view(), name="trip-reports"),
]
```
> Decide ONE convention and apply uniformly (Pitfall 8). The expenses router mounts at `api/` (same as trips) via `config/urls.py`.

---

### `backend/apps/expenses/exceptions.py` (utility / error handler) — NET-NEW

**Analog:** None in-repo (the codebase has NO `EXCEPTION_HANDLER` — base.py:124-133 confirms). Build from **RESEARCH §"custom exception handler" lines 535-558**. The nearest in-repo precedent is the per-serializer catch (`trips/serializers.py:136-139`) — but that only works for serializer-local errors; Phase 3's errors raise from the service, so a global handler is required.

**Copy from RESEARCH (lines 538-549) verbatim:**
```python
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
    return drf_default_handler(exc, context)          # everything else -> DRF default
```
> `DomainValidationError` carries a stable `.code` (errors.py:10-19) — map it directly, never string-match. This also catches the audit primitives' `REASON_REQUIRED` / `AUDIT_ACTOR_REASON_REQUIRED` codes (audit/services.py:21-25) for free.

**Wire it** in `backend/config/settings/base.py` REST_FRAMEWORK (see settings modify below).

---

### `backend/apps/expenses/migrations/0001_initial.py` (migration)

**Analog:** `backend/apps/trips/migrations/0001_initial.py` (read in full — CreateModel with status/index/constraint operations)
**read_first:** `backend/apps/trips/migrations/0001_initial.py`

Mirror the `CreateModel` shape (trips/0001:31-45 for the Person model with its index + `CheckConstraint(condition=...)`). **Generate via `makemigrations`, do not hand-write** — but the analog shows the expected output: `status` choices field first, then domain fields, FKs with `on_delete=PROTECT` + `related_name`, `options.indexes` + `options.constraints`. The phase gate runs `python manage.py makemigrations --check` (exit 0) (RESEARCH line 708).

---

### `backend/apps/expenses/admin.py` (config)

**Analog:** `backend/apps/trips/admin.py` (lines 1-34)
**read_first:** `backend/apps/trips/admin.py`

Copy the thin read-leaning `@admin.register(Model)` + `ModelAdmin` shape (trips/admin.py:12-17). One block per model with `list_display` / `list_filter("status")`. Disabling/auditing go through the service primitives, NOT the admin (trips/admin.py:1-5 docstring).

---

### `backend/apps/expenses/apps.py` + `__init__.py` + `migrations/__init__.py`

**Analog:** `backend/apps/trips/apps.py` (lines 1-6), `backend/apps/audit/__init__.py` (empty), `backend/apps/trips/migrations/__init__.py` (empty)
```python
from django.apps import AppConfig
class ExpensesConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.expenses"
```

---

### `tests/backend/factories.py` (MODIFY — add expense factories)

**Analog:** itself (lines 44-78 — `TripFactory`/`PersonFactory`/`CategoryFactory` SubFactory pattern)
**read_first:** `tests/backend/factories.py`

Extend the existing module (the established factory seam — RESEARCH Wave-0 line 713). Add `ExpenseFactory`, `PaymentFactory`, `ParticipationFactory`, `AlcoholLineFactory`, `SettlementFactory` mirroring `PersonFactory` (lines 62-70 — `trip = SubFactory(TripFactory)`, `factory.Sequence` for varied fields). **Critical** (RESEARCH line 717): `ExpenseFactory` must set a valid `overlay_snapshot` (e.g. `[]`) and a `supports_alcohol` category so factory-built expenses pass the engine; `CategoryFactory` gains a `supports_alcohol = False` default (override to `True` for food tests).

---

### `tests/backend/test_expenses.py` (composite create + all CC-rejection + breakdown)

**Analog (API matrix):** `tests/backend/test_person_write_api.py` (read in full — the APIClient 201/400/404 assertion style)
**Analog (CC selection):** `tests/domain/test_corner_cases.py` (the `-k ccNN` convention)
**read_first:** `tests/backend/test_person_write_api.py`, `tests/backend/conftest.py`, `tests/backend/factories.py`

**Copy the module + helper + fixture pattern** (test_person_write_api.py:22-37):
```python
import pytest
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory
pytestmark = pytest.mark.django_db

def _trip_owned_by(owner, name="Greek Island"):
    return create_trip(name=name, created_by=owner)   # owner Membership => scoping works
```
**Copy the 201-create + body-assert shape** (test_person_write_api.py:43-64) and the **400-rejection + not-persisted shape** (test_person_write_api.py:120-138). For CC-rejection tests, assert the exact `{code, detail}` body the new handler emits — e.g. `resp.json()["code"] == "PAYMENTS_SUM_MISMATCH"` (codes: errors.py:25-61; the full requirement->CC->test map is RESEARCH lines 679-703).

**Use `authenticated_client`** (conftest.py:26-34) or `force_authenticate` for auth; drive real endpoints via `APIClient`. **All CC-rejection + balance-correctness assertions MUST be unmarked (sqlite-fast)** — never gate a correctness check behind `@pytest.mark.postgres` (CLAUDE.md rule; test_person_write_api.py:15-19 docstring states this precedent). One `@pytest.mark.postgres` test for `overlay_snapshot` jsonb fidelity (analog: test_audit.py:101-126).

**CC-38 money-is-string test:** assert response money values are JSON **strings**, not numbers (the `COERCE_DECIMAL_TO_STRING` contract).

---

### `tests/backend/test_settlements.py` (the A2 sign-pinning fixtures)

**Analog:** `tests/backend/test_person_write_api.py` (API matrix) + RESEARCH Pattern 5 / Pitfall 2 (lines 484-488)
**read_first:** `tests/backend/test_person_write_api.py`, `backend/apps/expenses/services.py`, `domain/netting.py`

Pin the settlement sign (Pitfall 2, the #1 settlement bug): construct a trip where payer A owes B exactly X; record settlement "A paid B X"; assert the A<->B `Edge` disappears (debt cleared). Then over-settle (A paid B X+5 -> B now owes A 5, edge flips). The `Edge` direction semantics are netting.py:128-133.

---

### `tests/backend/test_balances.py` (recompute-on-read + soft-delete boundary)

**Analog:** `tests/backend/test_softdelete.py` (lines 23-55 — the `objects` vs `all_objects` active/disabled assertions) + `test_isolation.py` (IDOR matrix)
**read_first:** `tests/backend/test_softdelete.py`, `tests/backend/test_isolation.py`

**Copy the disabled-contributes-0 + still-visible pattern** (test_softdelete.py:23-35 — `disable()` then assert hidden from `objects`, present in `all_objects`):
```python
from apps.audit.services import disable
disable(drop, actor=user, reason="duplicate")
active_ids = set(Person.objects.values_list("id", flat=True))
all_ids = set(Person.all_objects.values_list("id", flat=True))
assert drop.id not in active_ids
assert {keep.id, drop.id} <= all_ids
```
Adapt: disable an expense -> balances recompute to drop its leg (CC-67 re-opens a netted pair), history (`all_objects`) still shows it flagged (CC-25). **Copy the IDOR matrix** (test_isolation.py:94-117 — non-member `[]` on list, exactly-404 on detail, 401 unauth) and extend it to expenses/settlements/balances/reports (RESEARCH Security line 738).

---

### `backend/apps/trips/models.py` (MODIFY — add `Category.supports_alcohol`)

**Analog:** itself — the `Category` model (lines 139-149)
**read_first:** `backend/apps/trips/models.py`

Add one field to `Category` (A1 — Category stays in `trips`):
```python
class Category(SoftDeleteModel):
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="categories")
    name = models.CharField(max_length=80)
    supports_alcohol = models.BooleanField(default=False)   # is_food gate (Pitfall 4); seed Food=True
```
> `supports_alcohol` drives `ExpenseInput.is_food` (RESEARCH Pattern 1 line 265). Default `False` so the additive migration applies without prompting an existing-rows default (Runtime State line 472).

---

### `backend/apps/trips/migrations/0002_*.py` (MODIFY-adjacent — AddField)

**Analog:** `backend/apps/trips/migrations/0001_initial.py` (the field-operation shapes)
Generated `AddField` for `Category.supports_alcohol` with `default=False`. Seed Food->True via per-trip seeding or a data migration (Runtime State line 474). Generate via `makemigrations`.

---

### `backend/config/settings/base.py` (MODIFY)

**Analog:** itself — the `REST_FRAMEWORK` block (lines 124-133) and `INSTALLED_APPS` (lines 56-60)
**read_first:** `backend/config/settings/base.py`

Two additions:
1. Add `"apps.expenses"` to the local-apps list (base.py:56-60, after `"apps.audit"`).
2. Add to the `REST_FRAMEWORK` dict (base.py:124-133, beside `COERCE_DECIMAL_TO_STRING`):
```python
"EXCEPTION_HANDLER": "apps.expenses.exceptions.custom_exception_handler",
"DEFAULT_PAGINATION_CLASS": "...",   # or set pagination per-view (Pattern 7 LedgerCursorPagination)
```
> `COERCE_DECIMAL_TO_STRING: True` is ALREADY present (base.py:132) — money-as-string is satisfied; do not re-add. The `EXCEPTION_HANDLER` key is currently absent (confirmed) — this is the wiring step for the net-new handler.

---

### `backend/config/urls.py` (MODIFY)

**Analog:** itself (lines 12-20 — the `include()` mounting pattern)
Add one line mirroring the trips mount (urls.py:17):
```python
path("api/", include("apps.expenses.urls")),
```

---

### `.importlinter` (MODIFY — add the "single importer" contract)

**Analog:** itself — the existing `domain-purity` forbidden contract (lines 13-21)
**read_first:** `.importlinter`

The existing contract (lines 13-21) only protects the **inverse** direction (domain not importing django). Add a SECOND `forbidden` contract enforcing "only `apps.expenses.services` imports the engine" (Pitfall 1 / Open Question 1). Mirror the existing contract's `[importlinter:contract:NAME]` + `type = forbidden` + `source_modules`/`forbidden_modules` syntax:
```ini
[importlinter:contract:single-engine-importer]
name = only expenses.services imports the engine
type = forbidden
source_modules =
    apps.expenses.views
    apps.expenses.serializers
    apps.expenses.models
forbidden_modules =
    domain.split
    domain.rollup
    domain.orchestrators
    domain.netting
    domain.money
```
> Forbid the **engine modules** specifically (split/rollup/orchestrators/netting/money), NOT `domain.errors`/`domain.types` — those are the typed contract legitimately shared (audit/services.py:15 and trips/services.py:15 already import `domain.errors`; trips/serializers.py:16 too). Note: `.importlinter` has `root_packages = domain` (line 6) — adding `apps.*` source modules requires also adding the backend root to the linter's graph (the planner must verify `root_packages` / `pythonpath` covers `apps.*`, or scope the contract carefully). **Add a task proving the gate catches a deliberate violation** (RESEARCH Wave-0 line 714). Run via `python -c "from importlinter.cli import lint_imports; import sys; sys.exit(lint_imports())"` (no `__main__`; CLAUDE.md).

---

## Shared Patterns

### Authentication / Authorization (V4 Access Control — primary)
**Source:** `backend/apps/common/mixins.py` (`TripScopedQuerysetMixin`, lines 13-25) + `backend/apps/common/permissions.py` (`IsTripMember`, lines 18-28)
**Apply to:** EVERY new viewset/view (ExpenseViewSet, SettlementViewSet, BalancesView, ReportsView, TripSetupView)
```python
class ExpenseViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    trip_lookup = "trip__memberships__user"          # mixin default; LIST-scope (the IDOR fix)
    permission_classes = [IsAuthenticated, IsTripMember]
```
List endpoints are scoped by `get_queryset` (object perms do NOT cover lists — mixins.py:1-10); detail/write by `IsTripMember`. Any trip member may add/edit (MEMBER-02 — not owner-only; the default already allows this).

### Error mapping (DomainValidationError -> HTTP 400)
**Source (new):** `backend/apps/expenses/exceptions.py` (built from RESEARCH lines 538-549)
**Source (the error contract):** `domain/errors.py` (`DomainValidationError` lines 10-19; stable codes lines 25-61)
**Apply to:** All service-raised arithmetic guards (`compute_expense_breakdown`/`split_expense`) + audit guards (`REASON_REQUIRED`, audit/services.py:25). Global handler -> uniform `{code, detail}` 400. The serializer-local catch (trips/serializers.py:136-139) remains only for data-quality `validate()` checks.

### Atomic multi-row write
**Source:** `backend/apps/trips/services.py` (`@transaction.atomic create_trip`, lines 58-67) + `backend/apps/audit/services.py` (`@transaction.atomic disable`/`write_audit`, lines 62-114)
**Apply to:** Every composite write in `services.py` (`create_expense`, `edit_expense`, settlement create/disable, `setup_trip`) — Expense + children + audit commit together or not at all (Pitfall 11; RESEARCH responsibility map line 25).

### Soft-delete + audit (never hard-delete)
**Source:** `backend/apps/audit/services.py` (`disable` lines 87-114, `write_audit` lines 62-84, `serialize_snapshot` lines 44-59) + `backend/apps/common/models.py` (`SoftDeleteModel` dual managers, lines 27-28)
**Apply to:** Expense + Settlement delete/restore/edit paths. `disable(obj, actor=, reason=)` for soft-delete; `write_audit(action="edit", before, after, reason)` for edits; flip-to-active + `write_audit(action="enable", ...)` for restore (no `enable` primitive exists — Pitfall 9). History uses `all_objects`; balances use `objects`.

### Money never float (CLAUDE.md THE CRITICAL SECTION)
**Source:** `domain/money.py` (`to_minor` lines 136-153, `from_minor` lines 156-175) + `backend/config/settings/base.py` (`COERCE_DECIMAL_TO_STRING: True`, line 132)
**Apply to:** EVERY money crossing into/out of the engine (services.py mapper) and every money field on the wire. `DecimalField` storage -> `to_minor(amount, exponent)` into the engine -> engine returns int minor -> `from_minor(minor, exponent)` -> string on the wire. `qty` stays `Decimal`. `float()` is banned (CC-47b).

### Explicit serializer fields (mass-assignment guard)
**Source:** `backend/apps/trips/serializers.py` (lines 39-43, 85-89)
**Apply to:** Every serializer — explicit `fields` list (never `__all__`); `trip`/`created_by`/`status` `read_only` (T-02-19).

### Cross-trip reference validation (CR-01 class — highest new threat)
**Source:** `backend/apps/trips/serializers.py` (`validate()` re-running `validate_overlay` against the scoped trip, lines 109-141) + `backend/apps/trips/services.py` (`validate_overlay` same-trip check, lines 36-40)
**Apply to:** Every `person`/`payer`/`category` id on an expense child — validate it belongs to the scoped trip in the serializer/service (Security Domain line 740). An expense referencing another trip's payer is the new CR-01 instance; assert with explicit 400 tests (`block_on: high`).

---

## No Analog Found

Every file has a strong in-repo analog. The closest thing to "no analog" is the **global exception handler** (`backend/apps/expenses/exceptions.py`) — there is no `EXCEPTION_HANDLER` anywhere in the codebase today (base.py:124-133 has no such key; `domain/errors.py` is mapped only by the per-serializer catch at trips/serializers.py:136-139). It is built from RESEARCH §"custom exception handler" (lines 535-558), which provides the complete, ready-to-copy implementation. Three sub-logics inside otherwise-analogous files are also net-new (flagged inline): the ORM->DTO mapper body in `services.py` (RESEARCH Pattern 1), the settlement-fold sign convention (RESEARCH Pattern 5 / A2), and idempotency (RESEARCH Pitfall 7).

| File / Logic | Role | Data Flow | Reason | Build From |
|------|------|-----------|--------|------------|
| `exceptions.py` | utility | request-response | No `EXCEPTION_HANDLER` exists in-repo | RESEARCH lines 538-549 |
| `services.py` ORM->DTO mapper body | service | transform | New integration seam (no ORM<->engine bridge exists yet) | RESEARCH Pattern 1 (lines 234-269) + `domain/types.py` |
| `services.py` settlement fold | service | transform | Engine has no settlement input | RESEARCH Pattern 5 (lines 337-372) + `domain/netting.py` |
| `services.py` idempotency | service | CRUD | No idempotency store exists | RESEARCH Pitfall 7 (lines 514-518) |

---

## Metadata

**Analog search scope:** `backend/apps/{trips,common,audit,accounts}/`, `backend/config/`, `domain/`, `tests/backend/`, `.importlinter`, `pyproject.toml`
**Files scanned (read in full):** 27 — trips {models, services, serializers, views, urls, admin, apps, migrations/0001}, common {models, managers, mixins, permissions}, audit {models, services, managers, apps}, accounts/urls, config {settings/base, urls}, domain {__init__, types, errors, money, orchestrators, split, netting}, tests/backend {conftest, factories, test_person_write_api, test_isolation, test_softdelete, test_audit}, pyproject.toml, .importlinter
**Pattern extraction date:** 2026-05-31
**Key cross-cutting insight:** The Phase-2 `trips` app is a near-complete template for the new `expenses` app — models, serializers, views, urls, admin, and tests all have direct verbatim-copy analogs. The pure `domain/` engine supplies the calculation logic the service merely wires. The only files requiring genuinely new code are `exceptions.py` (from RESEARCH) and the three net-new sub-logics inside `services.py` (DTO mapping, settlement fold, idempotency).
