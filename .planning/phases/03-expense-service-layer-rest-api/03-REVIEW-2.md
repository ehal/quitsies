---
phase: 03-expense-service-layer-rest-api
reviewed: 2026-05-31T00:00:00Z
depth: deep
iteration: 2
scope: "hardening commits c253386 (CR/WR/IN review-fixes) + 7fb9076 (G1 idempotency completion)"
files_reviewed: 11
files_reviewed_list:
  - backend/apps/expenses/services.py
  - backend/apps/expenses/serializers.py
  - backend/apps/expenses/views.py
  - backend/apps/expenses/models.py
  - backend/apps/expenses/migrations/0003_idempotencykey_payload_hash.py
  - backend/apps/common/permissions.py
  - tests/backend/test_expenses_api.py
  - tests/backend/test_expenses_services.py
  - tests/backend/test_settlements_api.py
  - tests/backend/test_trip_setup_api.py
  - tests/backend/test_expenses_idor.py
findings:
  critical: 0
  warning: 1
  info: 2
  total: 3
status: issues_found
---

# Phase 3 — Code Review Report (Iteration 2: hardening re-review)

**Reviewed:** 2026-05-31
**Depth:** deep (cross-file: services <-> views <-> serializers <-> permissions <-> urls <-> domain engine)
**Files Reviewed:** 11 (6 source + 5 test)
**Status:** issues_found (0 Critical, 1 Warning, 2 Info)

## Summary

Re-review of the two hardening commits (`c253386` review-fixes + `7fb9076` idempotency
completion), confirming each fix is correct and introduces no new bug, regression, IDOR, broken
atomicity, or money-path float. I traced the full create path (view -> serializer -> service ->
engine), the idempotency hash/replay/race logic, the new `IsTripMember.has_permission` across
**every** view/viewset that lists it, and grepped the whole repo for `create_expense` callers.

**Verdict: the hardening is sound.** All 81 tests across the five changed test files pass on
sqlite-fast (re-run during this review). The single Warning is a **requirement-coverage gap**
(MEMBER-02's invite path is now unreachable after the deliberate CR-03 scope-trim) — explicitly
flagged as Warning per the review focus, not Critical, because dropping unsolicited account-linking
is the correct security decision; the gap is that MEMBER-02 is still marked "Complete" in
REQUIREMENTS.md with no remaining code path. The two Info items are pre-existing/cosmetic.

Per-focus-point verdicts:

1. **Canonical payload hash (G1) — OK.** Stable across list reordering; covers every
   breakdown-distinguishing field; no collision; Decimals stringified (no float). Detail below.
2. **409 path — OK.** Returns `409 {code, detail}` with no stack-trace leak, stays thin-view (no
   engine import), and a mismatch raises *before* any persist (pre-check) so there is no partial
   write.
3. **`(result, created)` tuple refactor — OK.** Every caller in the repo unpacks the tuple
   correctly (view + all service tests). No dict/tuple confusion anywhere.
4. **`IsTripMember.has_permission` (WR-01) — OK.** Correctly returns `True` (no false 404) on every
   router-registered viewset (flat `ExpenseViewSet`/`SettlementViewSet`, plus Phase-2
   `TripViewSet`/`PersonViewSet`) because they carry no `trip_id` kwarg; enforces (404 for
   non-member) only on `BalancesView`/`ReportsView`. Proven by `test_member_can_add_and_edit`
   (non-owner member POST/PATCH -> 200) + the IDOR suite.
5. **CR-03 vs MEMBER-02 — Warning (WR-01 below).** The invite/attach-registered-user path is now
   unreachable; MEMBER-02 over-claims completion. Tracked with where it should live.
6. **New money-path float / atomicity / IDOR — OK / none.** Hash stringifies Decimals; the 409 and
   negative-amount rejections are all pre-persist or roll back fully; the `all_objects` IDOR branch
   still applies the membership filter (pinned by the new WR-04 test).

---

## Narrative Findings (AI reviewer)

### Focus 1 — Canonical payload hash (G1): STABLE, COMPLETE, COLLISION-FREE, float-free — OK

`_idempotency_payload_hash` (services.py:796-838) is correct on all four sub-questions:

- **Order-stable.** Participations sorted by `person`, payments by `(payer, amount)`, alcohol by
  `(kind, unit_price, qty)`; the canonical dict is `json.dumps(..., sort_keys=True,
  separators=(",", ":"))`. Reordering any list on the wire yields the identical blob.
  `test_idempotency_payload_hash_is_order_insensitive` (service) and
  `test_idempotency_reorders_payload_still_replays` (API, 200 not 409) both pass.
- **Field-complete vs the engine DTO.** I cross-checked every field that `_build_expense_input`
  feeds the engine: `total` yes, `category` (-> `is_food`) yes, participation `person`/`ate`/`drank`
  yes (all three of `ParticipationInput`), alcohol `kind`/`unit_price`/`qty` yes (all three of
  `AlcoholLineInput`), payment `payer`/`amount` yes (both of `PaymentInput`), `date` yes. **No
  breakdown-distinguishing field is omitted**, so two payloads that compute a different breakdown
  cannot hash the same.
- **No spurious collision.** Duplicate rows are preserved (the generators yield each row; `[line,
  line]` differs from `[line]`), and equal-key rows are byte-identical so their stable-sort order is
  irrelevant. `bool(p.get("ate", True))` / `bool(p.get("drank", False))` apply the same defaults
  the service uses on persist, so an explicit `ate:true` and an omitted `ate` (which the service
  also treats as `True`) correctly hash the same — a *true* idempotent equivalence, not a bug.
- **Float-free.** Every money/qty value is `str(...)` of a `Decimal` (or a string in service
  tests); `json.dumps` never sees a `float`. `"30"` vs `"30.00"` both arrive as `Decimal("30.00")`
  from the DRF `DecimalField` (`decimal_places=2`) before hashing, so they coincide — matching the
  docstring's claim. `date` is `str(date)` -> ISO for both `datetime.date` (API) and `str` (tests),
  so the hash is stable across the two call sites.

A wrong/unstable hash would have either falsely-409'd a legitimate retry or falsely-replayed a
different expense; neither is possible here.

### Focus 2 — 409 path: thin, leak-free, no partial write — OK

`IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` is a **service-level** constant (services.py:64, beside
`ALREADY_DISABLED`/`NOT_DISABLED`), raised as `DomainValidationError` from `_idempotency_replay`
(services.py:866-870). The view maps it to 409 via `_CONFLICT_CODES` + `_conflict_or_reraise`
(views.py:74-93, 202-204), returning `{"code", "detail"}` — the same minimal shape as the global
handler, **no traceback, no internal field leak**. The view imports no `domain` module (import-linter
`single-engine-importer` stays KEPT). Critically, the mismatch is detected on the **fast-path
pre-check** (services.py:355-357) *before* `_create_expense_atomic` runs, so **nothing is persisted
on a mismatch** — confirmed by `test_idempotency_same_key_different_payload_409` (count stays 1,
original total unchanged). Atomicity intact.

### Focus 3 — `(result, created)` tuple refactor: every caller updated — OK

Repo-wide grep for `create_expense(` — every call unpacks the 2-tuple:
- `views.py:196` — `result, created = create_expense(...)` then `201 if created else 200`.
- `test_expenses_services.py` — lines 84, 356-357, 376/379, 478, 504 unpack `(x, created)` or
  `(x, _)`; lines 125, 156, 192, 396-397, 447, 451 are fire-and-forget statements that correctly
  **discard** the tuple (no unpack, no use). `_create_simple_expense` (line 192) `return`s the raw
  tuple, but its only callers ignore the return value — no latent dict-access-on-tuple bug.
- `test_settlement_sign.py:46` — fire-and-forget, discards.
No caller treats the return as a dict. The refactor is clean.

### Focus 4 — `IsTripMember.has_permission`: enforces on singletons, no false-404 on flat routes — OK

The new `has_permission` (permissions.py:46-72) keys off `view.kwargs.get("trip_id")` and returns
`True` when it is absent. I verified routing in `apps/expenses/urls.py` + `apps/trips/urls.py`:
- **Only** `trips/<int:trip_id>/balances/` and `.../reports/` carry a `trip_id` kwarg -> real
  enforcement (404 for non-member/unknown, never 403 -> no existence leak). Exercised by
  `test_nonmember_404_on_settlement_detail_and_writes` (balances 404) and
  `test_setup_does_not_account_link_arbitrary_user` (victim balances 404).
- The flat `ExpenseViewSet`/`SettlementViewSet` and Phase-2 `TripViewSet`/`PersonViewSet` are
  **router-registered** (kwarg is `pk`, not `trip_id`) -> `has_permission` returns `True`, and
  object-level `has_object_permission` continues to gate detail/write via `check_object_permissions`
  (DRF runs `has_permission` on every request *and* `has_object_permission` on `get_object`). A
  legitimate non-owner member is NOT falsely 404'd: `test_member_can_add_and_edit` (member POST ->
  201, PATCH -> 200) passes. The list-IDOR guard remains the membership-scoped queryset.

Note the custom detail actions `restore`/`destroy` on the flat viewsets also call `get_object` ->
`check_object_permissions` -> `has_object_permission`; `has_permission` returning `True` for them is
correct (the object-perm + scoped queryset do the enforcing, proven by the IDOR 404 tests). No
view that lists `IsTripMember` is mis-handled.

### Focus 6 — no new float / broken atomicity / IDOR

- **Money path:** the only new money touchpoints are the hash (stringifies Decimals) and the two
  negative-amount serializer guards (`value < 0` comparison on a `Decimal`); no `float()` anywhere.
- **Atomicity:** negative payment/total -> serializer 400 pre-persist; negative settlement -> 400
  pre-persist; payload mismatch -> 400/409 pre-persist; the race path rolls the duplicate back via
  the nested-savepoint `IntegrityError` -> `_IdempotencyRace` (services.py:874-894) and replays the
  winner. `test_idempotency_race_rolls_back_duplicate_and_replays_winner` and
  `test_payments_mismatch_rolls_back_entire_write` confirm all-or-nothing.
- **IDOR:** the `all_objects` widening on `list`/`restore`/`destroy` still applies
  `.filter(trip__memberships__user=...)` (views.py:151-152, 367-372); the new
  `test_nonmember_404_on_disabled_foreign_expense_delete_and_restore` pins that an outsider gets
  404 (not 409) on a *disabled* foreign row, closing the WR-04 gap.

---

## Warnings

### WR-01: MEMBER-02 marked "Complete" but its invite/attach-registered-user path is now unreachable after the CR-03 scope-trim

**File:** `.planning/REQUIREMENTS.md:27` (MEMBER-02) ; root cause in
`backend/apps/expenses/services.py:710-790` (`setup_trip`) and
`backend/apps/expenses/serializers.py:290-314` (`_SetupParticipantField`).

**Issue:** CR-03 correctly removed raw-`user`-id account-linking from guided setup (the `user`
field was dropped from `_SetupParticipantField`; `setup_trip` now creates only managed login-less
Persons and grants no invited-user Membership). That is the right security call — accepting an
arbitrary `user` id was unsolicited-membership injection + a non-existent-id 500. **However**,
MEMBER-02 reads: *"User can add managed participants **and invite registered users to a trip**; any
logged-in trip member can add/edit expenses."* After this change:
- "add managed participants" yes (guided setup + `PersonViewSet`).
- "any logged-in trip member can add/edit expenses" yes (proven by `test_member_can_add_and_edit`).
- **"invite registered users to a trip" — now has NO code path at all.** There is no invite/
  link-token endpoint, and `PersonViewSet` makes `trip` read-only with no `user` write path either
  (Phase-2). So a registered user can never become a member of someone else's trip through any
  current API.

REQUIREMENTS.md:132 still lists **MEMBER-02 | Phase 3 | Complete**, and the `TripSetupView`
docstring (views.py:488) still advertises "TRIP-02 + MEMBER-02". This is a genuine
requirement-coverage gap: the requirement is over-claimed. The 03-FIXES-SUMMARY.md acknowledges the
consent trade-off but does not flag that MEMBER-02's invite half is left with zero implementation.

This is **Warning, not Critical** (per the review focus): the dropped behavior was a security
liability, no money math or data integrity is affected, and v1's real 6-person trip works entirely
with managed persons. The defect is the bookkeeping/traceability mismatch + a dangling doc claim,
which will mislead Phase-5/UAT into assuming an invite flow exists.

**Fix:** Pick one and apply consistently:
1. *(recommended)* Re-scope MEMBER-02 for v1: split it so the "invite registered users" clause moves
   to a tracked **separate consented invite endpoint** (e.g. `POST /api/trips/{id}/invitations/`
   issuing a link-token the invitee accepts) — a small new Phase-3.x/Phase-4 item — and mark that
   sub-requirement `Pending`. Keep "managed participants + any-member edit" as Complete.
2. Or, if invite is truly deferred to v2, edit REQUIREMENTS.md:27 to remove the invite clause from
   the v1 MEMBER-02 and move it under v2 Capabilities, and update the traceability row + the
   `TripSetupView` docstring (views.py:488) so it no longer claims "MEMBER-02".

Concretely, also drop "+ MEMBER-02" from the `TripSetupView` docstring so the code stops asserting a
capability it does not implement:
```python
class TripSetupView(APIView):
    """``POST /api/trips/setup/`` — the guided trip-setup endpoint (TRIP-02).
    # (guided setup creates managed persons only; inviting a REGISTERED user is a
    #  separate consented endpoint — tracked under MEMBER-02-invite, not implemented here)
```

---

## Info

### IN-01: `IdempotencyKey.payload_hash` migrated with a one-off `default=""` — a legacy empty-string hash can never collide, but document the no-backfill assumption

**File:** `backend/apps/expenses/migrations/0003_idempotencykey_payload_hash.py:18-23`

**Issue:** The column is added with `default=''`, `preserve_default=False`. The migration comment
correctly notes there are no pre-existing rows in fresh Phase-3 work, so this is inert. If any
hypothetical pre-existing row *did* exist, it would carry `payload_hash=""`; a future resubmit with
the same key would compute a real sha256 hex (never `""`), so `existing.payload_hash != payload_hash`
-> a 409 mismatch rather than a wrong replay. That is the *safe* failure direction (no wrong-expense
replay), so this is not a bug. Noted only so the "no backfill" assumption is explicit.

**Fix:** None required. Optionally, if you ever ship a build where stale rows might exist, add a data
migration to delete pre-`payload_hash` `IdempotencyKey` rows (they are internal dedupe scratch, not
audit data — safe to purge) rather than leaving `""` sentinels.

### IN-02: `_exponent_for` hardcodes `2` while the currency allowlist admits non-2-decimal codes (JPY=0) — already documented; re-confirmed latent, not a v1 bug

**File:** `backend/apps/expenses/services.py:70-84` ; allowlist at
`backend/apps/expenses/serializers.py:329-331` (`TripSetupSerializer`) and the Phase-2
`TripSerializer`.

**Issue:** A trip created with `currency="JPY"` would still be split with exponent 2 (treating
amounts as having 2 minor digits). v1 is EUR-only in practice and the limitation is thoroughly
documented in the `_exponent_for` docstring (IN-01 from iteration 1, deliberately not trimmed). I
re-confirm it is latent: no v1 flow exercises a non-EUR trip through the money path, so no live
miscalculation occurs. Flagged again only for the v2 multi-currency epoch's tracking.

**Fix:** None for v1 (the documented v2 seam: store `minor_units` per trip and return it here). If
zero-risk hardening is wanted now, narrow both allowlists to `{"EUR"}` for v1 — but that is a
Phase-2 product decision, consistent with the iteration-1 call to leave it.

---

_Reviewed: 2026-05-31_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
