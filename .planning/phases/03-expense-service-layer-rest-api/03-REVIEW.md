---
phase: 03-expense-service-layer-rest-api
reviewed: 2026-05-31T00:00:00Z
depth: deep
files_reviewed: 17
files_reviewed_list:
  - backend/apps/expenses/services.py
  - backend/apps/expenses/models.py
  - backend/apps/expenses/serializers.py
  - backend/apps/expenses/views.py
  - backend/apps/expenses/exceptions.py
  - backend/apps/expenses/pagination.py
  - backend/apps/expenses/urls.py
  - backend/config/settings/base.py
  - backend/config/urls.py
  - backend/apps/trips/models.py
  - backend/apps/trips/services.py
  - backend/apps/trips/serializers.py
  - backend/apps/expenses/migrations/0001_initial.py
  - backend/apps/expenses/migrations/0002_idempotencykey.py
  - backend/apps/trips/migrations/0002_category_supports_alcohol.py
  - backend/apps/common/managers.py
  - .importlinter
findings:
  critical: 3
  blocker: 3
  warning: 4
  info: 3
  total: 10
status: issues_found
---

# Phase 3: Code Review Report

**Reviewed:** 2026-05-31
**Depth:** deep (cross-file: engine ↔ service ↔ view data flow, import graph, persist-then-validate ordering)
**Files Reviewed:** 17 production modules (+ 11 test modules read for coverage-gap analysis only)
**Status:** issues_found

## Summary

This is the financial core (the ORM↔engine bridge, composite atomic writes, recompute-on-read
balances, the settlement fold, and the IDOR spine). The money math itself is **correct and
well-defended**: the integer-minor-unit boundary (`to_minor`/`from_minor`) is respected everywhere,
no `float()` appears in the money path, money serializes as decimal strings (CC-38), the
overlay_snapshot is genuinely frozen (read from the stored snapshot, never live `settled_by`), the
A2 settlement sign is correct, balances are recompute-on-read (no stored balance column), and the
IDOR scoping is membership-bound on **both** list and detail across every endpoint. The
single-engine-importer contract and its carve-out are correct.

The defects are concentrated in **one systemic class**: the "persist-then-validate" ordering
(documented and intentional in `services.py`) created exactly one validated escape hatch — the
serializer's `validate_total` guard against the `ck_expense_total_nonneg` DB CHECK — but that guard
was **not extended to the other two non-negative DB CHECK constraints** (`ck_payment_amount_nonneg`,
`ck_settlement_amount_nonneg`). Both of those constraints can be tripped from a well-formed request
that passes the serializer, producing an unhandled `IntegrityError` → HTTP 500 with a stack-trace
leak — the precise T-03-01 threat the phase claims to have closed. The third blocker is an
authorization gap in guided trip-setup: an arbitrary `user` id is accepted unvalidated, silently
granting a stranger membership (or 500ing on a non-existent id). The CC-rejection test matrix has a
matching blind spot (it tests `amount: "0.00"`, which is `>= 0` and so never exercises the negative
path).

## Critical Issues

### CR-01: Negative payment `amount` trips the DB CHECK before the engine guard → unhandled 500 + stack-trace leak

**File:** `backend/apps/expenses/services.py:378-381` (insert) vs `:399-402` (engine validation); root cause `backend/apps/expenses/serializers.py:55-59` (`_PaymentField`, no negative guard)

**Issue:**
The composite create persists child rows **before** the engine validates (intentional under
`@transaction.atomic`, per the module docstring lines 358-360). For `total`, the serializer adds a
`validate_total` guard (serializers.py:83-102) precisely because a negative total would otherwise hit
the `ck_expense_total_nonneg` DB CHECK during `Expense.objects.create()` and surface as an unhandled
500 + stack-trace leak (T-03-01). **That same gap is wide open for payment amounts.**

`_PaymentField.amount` is a bare `DecimalField(max_digits=12, decimal_places=2)` with no `min_value`,
and `ExpenseWriteSerializer` deliberately carries no arithmetic/amount guard. So a payload with
`payments: [{"payer": a.id, "amount": "-5.00"}]` (and a matching total so it is otherwise plausible)
passes the serializer. In `_create_expense_atomic`, line 378-381 runs
`Payment.objects.create(amount=Decimal("-5.00"))`, which violates `ck_payment_amount_nonneg`
(models.py:82-84) and raises `IntegrityError`. The engine's `PAYMENT_AMOUNT_NOT_POSITIVE` guard
(split.py:135-140) never gets to run — it is at services.py:402, after the failing insert. The global
exception handler (exceptions.py) only maps `DomainValidationError`; an `IntegrityError` falls through
to the DRF default → **HTTP 500 with `DEBUG=True` stack-trace exposure** (ASVS V7 / the exact T-03-01
class this phase claims closed).

The CC-rejection test (`test_expenses_api.py::test_reject_payment_amount_not_positive`) uses
`amount: "0.00"`, which satisfies `amount >= 0` so the CHECK passes and the engine cleanly returns
`PAYMENT_AMOUNT_NOT_POSITIVE`. **No test sends a negative amount**, so this 500 is uncaught by the
matrix that exists specifically to prove "every rejection → clean 400."

**Fix:** Add a field-domain guard in the serializer (mirroring `validate_total`), so a negative
amount is a uniform `400 {code, detail}` before any insert:
```python
# in _PaymentField, or as ExpenseWriteSerializer.validate over the payments list:
def validate_amount(self, value):
    if value < 0:
        raise DomainValidationError(
            PAYMENT_AMOUNT_NOT_POSITIVE,
            "payment amount must be > 0",
        )
    return value
```
(Engine still rejects `0`/sum-mismatch as before — this only closes the `< 0` DB-CHECK window.)
Then add a regression test posting `amount: "-5.00"` asserting `400` and zero rows persisted.

---

### CR-02: Negative settlement `amount` trips the DB CHECK with NO engine guard at all → unhandled 500 + stack-trace leak

**File:** `backend/apps/expenses/services.py:567-574` (insert); root cause `backend/apps/expenses/serializers.py:181-231` (`SettlementSerializer`, no amount guard)

**Issue:**
Settlements have **no engine validation whatsoever** — they are folded post-engine in
`compute_trip_balances` (services.py:196-205), and `SettlementSerializer.validate` only checks
same-trip payers + `from_payer != to_payer` (serializers.py:204-231). `amount` is a bare
`ModelSerializer` `DecimalField` with no `min_value`. So `POST /api/settlements/` with
`amount: "-10.00"` passes the serializer, reaches `create_settlement`, and runs
`Settlement.objects.create(amount=Decimal("-10.00"))` (services.py:567-574), which violates
`ck_settlement_amount_nonneg` (models.py:165-167) → `IntegrityError` → **HTTP 500 + stack-trace leak**.

This is strictly worse than CR-01: there is no engine backstop that *would* have caught it even if the
ordering were different — the DB CHECK is the **only** line of defense, and it can only express itself
as a 500. A negative settlement is also a real correctness concern: "A paid B −10" is a malformed
transfer that, if a future migration ever relaxed the CHECK, would silently invert the A2 fold sign.
`test_settlements_api.py` covers self-settlement and cross-trip payers but **never a negative amount**.

**Fix:** Add an explicit amount guard to `SettlementSerializer` (a field-domain rejection, the same
class as the payer guards it already does):
```python
def validate_amount(self, value):
    if value < 0:
        raise serializers.ValidationError("settlement amount must be >= 0.")
    return value
```
(Or `>0` if a zero settlement should also be rejected as meaningless.) Add a regression test posting a
negative amount asserting `400` and `Settlement.objects.count() == 0`.

---

### CR-03: `setup_trip` accepts an arbitrary `user` id unvalidated → stranger granted trip membership (authz bypass) or 500 on a non-existent id

**File:** `backend/apps/expenses/services.py:687, 702-705` (uses `spec["user"]` raw); root cause `backend/apps/expenses/serializers.py:238-249` (`_SetupParticipantField.user` is a bare `IntegerField`)

**Issue:**
In the guided-setup payload, `_SetupParticipantField.user` is `serializers.IntegerField(required=False,
allow_null=True)` — there is **no validation that the id is a real user, and crucially no check that the
requester is allowed to add that user**. `setup_trip` then does, for every participant with a `user`:

```python
Person.objects.create(trip=trip, ..., user_id=spec.get("user"))          # line 684-688
Membership.objects.get_or_create(user_id=spec["user"], trip=trip, defaults={"role": "member"})  # 703-705
```

Two distinct problems:

1. **Authorization bypass (the serious one):** any authenticated user can call
   `POST /api/trips/setup/` with `participants: [{"display_name": "x", "user": <any other user's id>}]`
   and that victim is silently inserted as a **member of the attacker's new trip** (and a `Person`
   linked to their account). There is no invite/consent step, no "is this user reachable to me" check.
   The trip is attacker-owned, so this is not a data-leak of the victim's data, but it does let an
   attacker attach arbitrary real accounts to trips they control (membership/`Person.user` pollution;
   the victim now "sees" an unsolicited trip in their `trip__memberships__user` scope). For a product
   headed public, unsolicited membership injection is a real abuse vector.

2. **500 on a bad id:** if `user` is an id that does not exist, `Person.objects.create(user_id=...)`
   (or the `Membership.get_or_create`) raises a foreign-key `IntegrityError` → unhandled HTTP 500 +
   stack-trace leak (same T-03-01 class as CR-01/CR-02), rolling back the whole atomic setup.

`test_trip_setup_api.py::test_setup_invited_user_gets_membership` only ever passes `invited.id` (a real
user the owner chose), so neither the bad-id 500 nor the unsolicited-membership path is exercised.

**Fix:** Resolve `user` against the User model in the serializer (turning a bad id into a clean 400),
and — per the MEMBER-02 "invited registered user" intent — gate it to users the requester is permitted
to invite (at minimum, reject ids that don't exist; ideally require an explicit invite/link token, the
documented account-linking step):
```python
# _SetupParticipantField:
user = serializers.PrimaryKeyRelatedField(
    queryset=User.objects.all(), required=False, allow_null=True
)
# then in setup_trip use spec["user"].id (an instance), and apply the invite-policy check
```
Add tests: (a) a non-existent `user` id → 400, nothing persisted; (b) a confirmation that an
arbitrary third-party id cannot be silently added as a member without consent (encode whatever policy
you choose).

## Warnings

### WR-01: `IsTripMember` is dead weight on `BalancesView` / `ReportsView` and masks intent (object-perm never runs on a plain GET)

**File:** `backend/apps/expenses/views.py:411, 429` (and the docstrings calling it "defense-in-depth")

**Issue:** `BalancesView` and `ReportsView` set `permission_classes = [IsAuthenticated, IsTripMember]`,
but `IsTripMember` only implements `has_object_permission` (permissions.py:21) — DRF calls that
**only** when the view invokes `check_object_permissions(obj)`, which these `APIView.get` handlers never
do (they `get_object_or_404` a membership-scoped queryset directly). So `IsTripMember` here is a no-op;
the actual IDOR enforcement is 100% the `Trip.objects.filter(memberships__user=request.user)` scoping
(views.py:414-416, 432-434), which is correct. The risk is not a present hole — it is that the
docstrings ("`IsTripMember` is also set for defense-in-depth") give a false sense that object-perms are
a second layer here, so a future refactor that drops the queryset scoping (trusting the "defense-in-
depth" perm) would silently open an IDOR. The membership scoping is load-bearing and solitary.

**Fix:** Either drop `IsTripMember` from these two views and make the docstring state plainly that the
membership-scoped queryset is the sole (and sufficient) IDOR guard, or have `IsTripMember` additionally
implement `has_permission` resolving the trip from `view.kwargs["trip_id"]` so it is genuinely a second
enforcement layer. Do not leave a no-op permission documented as defense-in-depth.

### WR-02: `_scoped_trip` resolves the trip with no `Idempotency-Key`-style protection against a `None` trip_id collapsing to "any one of the user's trips"

**File:** `backend/apps/expenses/views.py:116-122` (and the identical `SettlementViewSet._scoped_trip` at 309-315)

**Issue:** `trip_id = self.request.data.get("trip") or self.request.query_params.get("trip")`; if both
are absent, `trip_id` is `None` and `get_object_or_404(Trip.objects.filter(memberships__user=user),
pk=None)` is passed `pk=None`. Django's `get_object_or_404` with `pk=None` raises `DoesNotExist` →
404 in the normal case, which is the intended "you must name a trip" behavior — so this is *usually*
safe. However, relying on `pk=None` raising is fragile: it is the kind of lookup that has historically
behaved surprisingly across Django versions / field types, and the intent ("missing trip → 404") is not
asserted by any explicit guard. A missing-`trip` POST is also not covered by a test (every test supplies
`trip`).

**Fix:** Make the missing-trip case explicit and add a test:
```python
trip_id = self.request.data.get("trip") or self.request.query_params.get("trip")
if not trip_id:
    raise Http404("trip is required")
```
This removes the dependence on `pk=None` semantics and documents the contract. (Low exploit risk today;
flagged because it guards the IDOR spine and is untested.)

### WR-03: `edit_expense` re-validates via the engine AFTER persisting the new child rows — a non-negative DB CHECK on edit has the same 500 window as CR-01/CR-02

**File:** `backend/apps/expenses/services.py:459-483`

**Issue:** The edit path (`PATCH/PUT /api/expenses/{id}/`) hard-replaces child rows
(`Payment.objects.create(...)` at 459-462) **before** the engine re-validates (483), exactly like
create. So the *same* negative-`amount` payload that triggers CR-01 on create also triggers an
unhandled `IntegrityError` 500 on **edit** (via `ck_payment_amount_nonneg`). The CR-01 serializer fix
(adding `validate_amount`) closes both paths at once because `update()` re-runs the full
`ExpenseWriteSerializer` (views.py:197-198) — but if the fix is applied only as an engine/service
change rather than at the serializer boundary, the edit path must be verified too.

**Fix:** Covered by the CR-01 serializer-level fix (the guard runs on both create and edit). Add an
edit-path regression test posting a negative payment amount to `PATCH` asserting `400` and that the
original child rows are unchanged (rollback).

### WR-04: `restore`/`destroy` 409-vs-404 ordering means a non-member probing a disabled expense gets 404 (good) but the `all_objects` widening is subtle and untested for cross-trip disabled rows

**File:** `backend/apps/expenses/views.py:129-142` (`_ALL_OBJECTS_ACTIONS` + `get_queryset`)

**Issue:** For `list`/`restore`/`destroy`, `get_queryset` switches to `Expense.all_objects` so disabled
rows are resolvable (needed for the CC-71 409 and the restore target). The membership filter
(`trip__memberships__user=self.request.user`) is still applied, so a non-member cannot reach another
trip's disabled row — the IDOR guarantee holds. This is **correct**, but the only IDOR test for disabled
rows (`test_expenses_idor.py`) uses an **active** expense; there is no test that a non-member gets `404`
(not `409`) when probing `DELETE`/`restore` on another trip's **disabled** expense. Because `destroy`
uses `all_objects`, a regression that loosened the membership filter would leak a *disabled* foreign
row's existence as a `409` instead of `404` — and no test would catch it.

**Fix:** Add an IDOR test: owner disables an expense, an outsider `DELETE`s and `restore`s it, assert
`404` both times (not `409`). This pins that the `all_objects` branch never widens cross-trip
visibility for tombstoned rows.

## Info

### IN-01: `_exponent_for(trip)` ignores its argument and hardcodes `2`, while the surrounding code is written as if it were currency-driven

**File:** `backend/apps/expenses/services.py:61-68`

**Issue:** `_exponent_for(trip)` returns `2` unconditionally (correct for v1 EUR), but `Trip.currency`
already stores a validated ISO-4217 code and the docstring promises "multi-currency (v2) only needs a
per-trip `minor_units` here." Today, a trip created with `currency="JPY"` (which the allowlist permits,
serializers.py:271-272) would be split with exponent 2 — silently wrong minor units for a 0-decimal
currency. This is not a v1 bug (v1 is EUR-only in practice) but the allowlist *accepts* JPY/other
non-2-decimal-adjacent codes, so the mismatch is latent. At minimum the divergence between "we accept
many currencies" and "we always use exponent 2" should be documented as a known v1 limitation, or the
allowlist trimmed to currencies that are actually exponent-2 until v2.

**Fix:** Either restrict the v1 currency allowlist to 2-minor-unit currencies, or add an explicit
`# v1: all accepted currencies are 2-decimal; JPY/BHD etc. are a v2 concern` note and a test asserting
the v1 allowlist contains no 0/3-decimal codes — so the gap can't silently widen.

### IN-02: `_idempotency_replay` is called twice on the race path; the second call can return `None` and the view would 201 with a `None` body

**File:** `backend/apps/expenses/services.py:333-336`

**Issue:** On `_IdempotencyRace`, `create_expense` returns `_idempotency_replay(trip, idempotency_key)`
(line 336). This assumes the winner's `IdempotencyKey` row is committed and visible. Under the default
`READ COMMITTED` isolation that holds once the racing transaction commits, but if the loser's replay
query runs in a window where the winner has reserved-but-not-yet-committed (or on a backend/isolation
where the row isn't yet visible), `_idempotency_replay` returns `None`, and `create` (views.py:165-171)
would wrap `None` in a `201 Response(None)` — a malformed success. This is a narrow concurrency edge,
not reproducible on the sqlite-fast suite (no real concurrency), and the comment claims the winner "is
now committed by the racing transaction" — which is the assumption to verify under Postgres.

**Fix:** Guard the race-replay: if the second `_idempotency_replay` returns `None`, retry briefly or
raise a typed 409/conflict rather than returning `None`. At minimum add a `@pytest.mark.postgres`
concurrency test (two real connections) to validate the committed-visibility assumption before it is
relied on in production.

### IN-03: `ExpenseReadSerializer` exposes `category`/`date`/`total` as writable on the wire, but the composite write path ignores them — harmless now, confusing later

**File:** `backend/apps/expenses/serializers.py:162-175`

**Issue:** `ExpenseReadSerializer.read_only_fields` lists `id, trip, status, created_by, created_at`,
leaving `category`, `date`, `total` writable. The READ serializer is only ever used for output
(list/detail/restore representation) and the WRITE path uses `ExpenseWriteSerializer`, so these
"writable" fields are never actually accepted as input — no present bug. But a future maintainer who
wires `ExpenseReadSerializer` into a generic `ModelViewSet.update` (instead of the bespoke composite
`update`) would suddenly allow direct field mutation bypassing the engine/audit path. The mass-assignment
posture is "explicit fields, server-set read-only," and these three not being read-only is an
inconsistency with that intent.

**Fix:** Mark the READ serializer fully read-only (it is output-only): `read_only_fields = fields`, or
add a comment stating it must never be used for writes. Low priority — defensive hardening, not a live
defect.

---

_Reviewed: 2026-05-31_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
