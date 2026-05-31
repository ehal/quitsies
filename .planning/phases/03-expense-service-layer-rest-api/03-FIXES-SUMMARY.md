---
phase: 03-expense-service-layer-rest-api
kind: review-fixes + idempotency-completion
date: 2026-05-31
based_on: 03-REVIEW.md (CR-01..03, WR-01..04, IN-01..03)
commits:
  - c253386  fix(03): Part A — review fixes (CR-01/02/03, WR-01/02/04, IN-01/03)
  - 7fb9076  feat(03): Part B — idempotency completion (G1..G5)
gates:
  backend_tests: "182 passed (0 failed)"
  full_suite: "419 passed (0 failed) — no domain regression"
  import_linter: "2 kept, 0 broken (domain purity / single-engine-importer)"
  makemigrations_check: "exit 0 (migration 0003 committed)"
---

# Phase 3 — Composite-Create Hardening: Fixes Summary

Two coordinated parts over the same files (services / serializers / models / views + a migration +
tests), committed atomically. Git local-only — committed, never pushed.

## Final gate numbers

| Gate | Result |
|------|--------|
| `python -m pytest tests/backend` | **182 passed, 0 failed** (170 baseline + 6 Part A + 6 Part B) |
| `python -m pytest` (full, backend + domain) | **419 passed, 0 failed** — no domain regression |
| import-linter (both contracts) | **KEPT** — `domain purity` + `only expenses.services imports the engine` |
| `makemigrations --check --dry-run` | **exit 0** (no changes detected; migration `0003` committed) |
| OpenAPI `manage.py spectacular` | **exit 0** — `Idempotency-Key` header present (the 3 APIView "errors" are pre-existing serializer-guess fallbacks, unrelated) |

---

## Part A — review fixes

### CR-01 — negative payment amount → 500 leak — CLOSED
Root cause: `_PaymentField.amount` had no negative guard, so a `< 0` amount persisted under
`@transaction.atomic` and tripped the `ck_payment_amount_nonneg` DB CHECK → unhandled
`IntegrityError` → 500 (T-03-01), *before* the engine's `PAYMENT_AMOUNT_NOT_POSITIVE` guard.
**Fix:** added `_PaymentField.validate_amount` rejecting `amount < 0` with
`DomainValidationError(PAYMENT_AMOUNT_NOT_POSITIVE)` → uniform 400 `{code, detail}` before any
persist (mirrors the existing `validate_total` NEGATIVE_TOTAL guard). Only `< 0` is guarded; the
engine still owns `== 0` and sum-mismatch (no arithmetic duplication). **Test:**
`test_reject_negative_payment_amount_400_not_500` → 400 + exact code, nothing persisted.

### CR-02 — negative settlement amount → 500 leak — CLOSED
Root cause: settlements have **no engine validation at all** (folded post-engine), so the
`ck_settlement_amount_nonneg` DB CHECK was the only defense and could only surface as a 500.
**Fix:** added `SettlementSerializer.validate_amount` rejecting `amount < 0` → 400 before the
persist in `create_settlement`. **Test:** `test_negative_settlement_amount_400_not_500` → 400,
`Settlement.objects.count() == 0`.

### CR-03 — guided-setup `user` id unvalidated (authz/consent gap + bad-id 500) — CLOSED
**Consent decision (documented as required):** guided setup now creates **only managed
(login-less) Persons (MEMBER-01)** — the raw `user` field was **removed** from
`_SetupParticipantField`, and `setup_trip` no longer sets `Person.user` or grants an
invited-user Membership. Rationale: accepting a raw `user` id let any authenticated requester
silently attach an **arbitrary existing account** as a member of a trip they own (unsolicited
membership injection — a real abuse vector for a public product), and a non-existent id raised an
FK 500 (T-03-01). This is the **safer minimal option** the objective called for, consistent with
MEMBER-01/02/03: linking a *registered* user to a trip (MEMBER-02) is a separate, **consented**
account-linking step (the documented invite/link-token flow), never a side effect of trip creation
by a third party. A stray `user` key in the payload is now simply ignored by the serializer (plain
`Serializer` drops unknown fields) → no link, no Membership, no 500.
**Tests:**
- `test_setup_does_not_account_link_arbitrary_user` — a stray `user: <victim.id>` is ignored: the
  participant is a managed person, the victim is **not** a member, and the victim **404s** the
  trip's scoped surface (the consent behavior).
- `test_setup_nonexistent_user_id_does_not_500` — a non-existent `user` id → clean **201** (ignored),
  never a 500.
- `test_setup_creates_managed_persons_only` — all setup persons are managed; only the owner
  Membership exists.
- Rewrote the old `test_setup_invited_user_gets_membership` (it asserted the now-removed
  account-linking behavior).

### WR-01 — `IsTripMember` a no-op on Balances/Reports singletons — CLOSED
`IsTripMember` only had `has_object_permission`, which a plain `APIView.get` never triggers, so it
was dead weight on `BalancesView`/`ReportsView` while the docstrings claimed "defense-in-depth."
**Fix:** added `IsTripMember.has_permission` — when the URLconf supplies a `trip_id` kwarg it
resolves the trip and, for a non-member (or unknown id), **raises `Http404`** (not `False`/403),
making it a **real second enforcement layer** while preserving the no-existence-leak 404 contract
(returning `False` would 403 and leak that the trip exists). Collection routes with no `trip_id`
return `True` (the membership-scoped queryset stays the list-IDOR guard). Corrected both view
docstrings to describe two genuine agreeing layers. Existing IDOR tests (non-member → 404, unauth
→ 401) still pass.

### WR-02 — `_scoped_trip` relied on `pk=None` raising — CLOSED
Added an explicit `if not trip_id: raise Http404("trip is required")` in both viewsets'
`_scoped_trip` (removing the fragile dependence on `get_object_or_404(..., pk=None)` happening to
raise). Existing foreign/missing-trip tests still pass.

### WR-03 — edit path shares the CR-01 500 window — CLOSED (by the CR-01 serializer fix)
`edit_expense` also persists child rows before re-validating, so the same negative amount 500'd on
PATCH. The CR-01 guard lives at the serializer boundary, which `update()` re-runs, so both paths
close together. **Test:** `test_edit_negative_payment_amount_400_not_500` → PATCH with `-5.00` →
400 + code, original child rows unchanged (rollback).

### WR-04 — disabled cross-trip rows untested for the `all_objects` widening — CLOSED
**Test added:** `test_nonmember_404_on_disabled_foreign_expense_delete_and_restore` — owner disables
their expense, an outsider DELETEs and restores it → **404 both times** (not 409), pinning that the
`all_objects` branch never widens cross-trip visibility for tombstoned rows. (No code change — the
behavior was already correct; the review flagged the missing test.)

### IN-01 — `_exponent_for` hardcodes 2 vs. a broader currency allowlist — DOCUMENTED (deliberate non-trim)
The allowlist accepts a few non-2-decimal codes (e.g. JPY=0), but v1 splits every trip with
exponent 2. **Decision:** documented as a known v1 limitation in `_exponent_for` (v1 is EUR-only in
practice; the v2 multi-currency epoch makes this data-driven via a per-trip `minor_units`).
**Did NOT trim the allowlist** — that touches Phase-2 `TripSerializer` currency policy and is a
product decision, not a clearly-correct low-risk hardening; the review explicitly offers
"document as a known v1 limitation" as the alternative, which is zero-behavior-change and chosen
here.

### IN-03 — `ExpenseReadSerializer` left `category`/`date`/`total` writable — CLOSED
It is an output-only serializer; set `read_only_fields = fields` so a future maintainer can't wire
it into a generic `ModelViewSet.update` and mutate fields bypassing the engine/audit path. No
behavior change today (the write path is the bespoke `ExpenseWriteSerializer`).

### IN-02 — race-replay could return `None` → malformed 201 — CLOSED (folded into Part B G2)
Guarded the `_IdempotencyRace` replay path in `create_expense`: if the winner's row is somehow not
yet visible (the committed-visibility edge), it now raises a 409 conflict instead of returning a
`None` body wrapped in a success Response. The review's suggested `@pytest.mark.postgres`
two-connection concurrency test remains a deferred Postgres-fidelity item (sqlite-fast has no real
concurrency); the deterministic simulated-race test covers the rollback+replay logic.

---

## Part B — idempotency completion

### G1 — payload_hash + 409 on same-key-different-payload — DONE
- Added `IdempotencyKey.payload_hash` (`CharField(max_length=64)`) via migration
  `0003_idempotencykey_payload_hash` (one-off `default=""` for any pre-existing rows,
  `preserve_default=False` — no permanent field default; every new row stores a real hash).
- `_idempotency_payload_hash(...)` computes a **stable sha256-hex** of the canonical logical
  payload: `{category id, date ISO, total str, participations sorted by person_id, alcohol sorted,
  payments sorted by payer_id}`, Decimals stringified, JSON `sort_keys=True` + no whitespace →
  identical logical payloads hash identically regardless of wire order; a different amount differs.
- Stored on reserve; compared on replay. SAME → idempotent replay; DIFFERENT →
  `DomainValidationError(IDEMPOTENCY_KEY_PAYLOAD_MISMATCH)`.

### G2 — idempotent 200 on replay vs 201 fresh — DONE
- `create_expense(...)` now returns `(result, created: bool)`. The view responds
  `201 if created else 200`. All callers updated: the view + every service test that uses the
  return value (fire-and-forget service-test calls correctly discard the tuple).

### G3 — OpenAPI header reflection — DONE
- `@extend_schema(parameters=[OpenApiParameter("Idempotency-Key", HEADER, required=False, …)])` on
  the create action. `manage.py spectacular` succeeds (exit 0) and the header appears in the schema
  (`in: header, name: Idempotency-Key, type: string`).

### 409 mechanism choice
Followed the **re-disable→409 precedent** (the cleaner option): `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`
is a **service-level** constant (defined in `services.py` next to `ALREADY_DISABLED`/`NOT_DISABLED`,
NOT in `domain/errors.py` — idempotency is a Phase-3 concern, not domain arithmetic) and is mapped
to 409 via the view's `_CONFLICT_CODES` + `_conflict_or_reraise`. Views stay thin and import no
engine module (import-linter stays KEPT). Every other `DomainValidationError` still falls through to
the global 400 handler.

### G4/G5 — invariant + tests — DONE
API-level (status codes/headers/audit):
- `test_idempotency_replay_same_key_no_duplicate` — one key twice (same payload) → exactly ONE
  Expense, **201 then 200**, **byte-identical** response body, and **exactly ONE** create audit row
  (the replay wrote ZERO new audit rows).
- `test_idempotency_same_key_different_payload_409` — same key + different payload → **409**
  (`IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`), no second expense, original untouched.
- `test_idempotency_reorders_payload_still_replays` — reordered rows hash the same → **200** replay
  (no spurious 409), one expense.
- `test_idempotency_softdeleted_original_keeps_key_occupied` — create with K → soft-delete → resubmit
  K → returns the SAME (disabled) expense, creates NO new expense, does NOT resurrect it.

Service-level (cleaner for the race + hash determinism):
- `test_idempotency_race_rolls_back_duplicate_and_replays_winner` — simulated simultaneous
  double-submit: the racing create rolls its duplicate back (unique constraint → `_IdempotencyRace`)
  and replays the winner → ONE expense, no orphan, `created=False`.
- `test_idempotency_payload_hash_is_order_insensitive` — the canonical hash ignores row order; a
  different amount changes it.
- `test_idempotency_same_key_different_payload_raises_mismatch` — service raises the mismatch code,
  no second expense.

---

## Constraints honored

- **Money:** integer minor units + Decimal at boundaries, never float; money on the wire stays
  decimal strings. The payload hash stringifies Decimals (no float in the hash path).
- **Layering:** views/serializers import no engine module — only `services.py` does. Both
  import-linter contracts stay **KEPT** after all changes.
- **Atomicity:** every multi-row write stays inside `transaction.atomic()`; all new rejections
  (negative amounts, payload mismatch) roll back fully / reject pre-persist — no half-written
  ledger, no orphan.
- **Audit:** soft-delete only; the replay writes zero new audit rows (asserted).
- **Git:** isolated local repo, no remote; two atomic commits, never pushed. Unrelated workspace
  changes (`.planning/config.json`, untracked `.claude/`, `docs/`) were left unstaged.

## Deviations from the objective

- **CR-03 consent:** chose the safe-minimal option (managed-persons-only guided setup) over a full
  invite/consent flow, as the objective permitted, and documented it here.
- **IN-01:** documented rather than trimmed the currency allowlist (trimming is a Phase-2 product
  decision, not a clearly-correct low-risk fix) — see IN-01 above.
- No other deviations. No finding was judged a false positive (WR-04 needed only a test, which was
  added).
