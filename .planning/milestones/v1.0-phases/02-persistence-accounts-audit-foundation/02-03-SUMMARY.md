---
phase: 02-persistence-accounts-audit-foundation
plan: 03
subsystem: database
tags: [django, models, soft-delete, audit-log, append-only, jsonb, payer-overlay, multi-tenant, migrations]

# Dependency graph
requires:
  - phase: 02-persistence-accounts-audit-foundation (02-01)
    provides: "SoftDeleteModel + dual managers (objects/all_objects), accounts.User (AUTH_USER_MODEL), TripScopedQuerysetMixin/IsTripMember, the four abstract stub factories"
  - phase: 01-calculation-domain-engine
    provides: "domain.PayerOverlay.resolve (null=self, single-level) the settled_by overlay mirrors; domain.errors.DomainValidationError contract"
provides:
  - "Trip (tenant boundary): ISO-4217 currency code (default EUR, no symbol), created_by PROTECT, tz-aware created_at — soft-deletable (TRIP-01)"
  - "Membership: unique (user, trip) through-model the trip-scope mixin filters on (MEMBER)"
  - "Person: nullable user FK (managed login-less person, MEMBER-01) + settled_by self-FK payer overlay (null=self, single-level, no Couple entity, MEMBER-03/04)"
  - "validate_overlay(person) service-tier acyclic guard + Person.clean() same-trip/no-chain guard (DomainValidationError OVERLAY_INVALID)"
  - "create_trip() atomic Trip+owner-Membership helper"
  - "Category: trip-scoped, soft-deletable expense category"
  - "AuditLogEntry: append-only (save raises on existing pk, delete always raises, CC-36) with before/after JSONField (jsonb on Postgres) + reserved FUTURE prev_hash row shape"
  - "write_audit()/disable() reusable service primitives (no signals): atomic, actor+reason required for disable/edit, serialize_snapshot() jsonb-safe before/after"
  - "trips 0001_initial + audit 0001_initial (clean on a fresh DB; no FK to auth.User — all via swappable AUTH_USER_MODEL)"
affects: [Phase 3 expense/payment models + per-expense PayerOverlay snapshot (CC-23), Phase 3 AUDIT-01/02 disable endpoints, 02-04 trip-scoped viewsets + Docker]

# Tech tracking
tech-stack:
  added: []
  patterns: [multi-tenant trip_id-on-every-row, self-FK payer overlay (generic 1-payer+N, no Couple), app-layer append-only audit (save/delete guards + AppendOnlyManager), explicit service-layer audit writes (no signals), atomic disable() soft-delete primitive, live-overlay-only TRIP-03 seam, sqlite-fast default + postgres-marked JSONB-fidelity split]

key-files:
  created:
    - backend/apps/trips/models.py
    - backend/apps/trips/services.py
    - backend/apps/trips/admin.py
    - backend/apps/trips/migrations/__init__.py
    - backend/apps/trips/migrations/0001_initial.py
    - backend/apps/audit/models.py
    - backend/apps/audit/managers.py
    - backend/apps/audit/services.py
    - backend/apps/audit/migrations/__init__.py
    - backend/apps/audit/migrations/0001_initial.py
    - tests/backend/test_trips.py
    - tests/backend/test_persons.py
    - tests/backend/test_overlay.py
    - tests/backend/test_audit.py
    - tests/backend/test_softdelete.py
  modified:
    - tests/backend/factories.py

key-decisions:
  - "Person.clean() AND services.validate_overlay() both enforce same-trip + no-chain (model-tier + service-tier), per RESEARCH Pattern 2 — clean() guards ORM full_clean()/admin, validate_overlay() raises the engine's DomainValidationError(OVERLAY_INVALID) so the Phase-3 service layer maps overlay failures to HTTP like every other domain guard"
  - "Added a ck_person_not_self_settled_by CheckConstraint (no explicit self-pointer; null encodes self-settling) — the only overlay guard expressible as a single-column DB constraint; same-trip/no-chain stay in clean()/validate_overlay (FK-graph checks, not expressible as one CheckConstraint across trips)"
  - "Migrations use swappable_dependency(settings.AUTH_USER_MODEL) (Django's idiomatic form) rather than a literal accounts.0001_initial dependency — Django injects the accounts.User migration dependency at runtime; verified no FK targets auth.User"
  - "disable() resolves the owning Trip generically (_trip_of: a Trip IS its own trip; children use obj.trip) so the primitive works uniformly on the tenant root and its children"
  - "TRIP-03/CC-23 boundary held: NO per-expense overlay snapshot field and NO Expense model added in Phase 2; the live Person.settled_by is the only overlay state, proven free to reconfigure with no historical coupling (test_settled_by_reconfig_is_free)"

patterns-established:
  - "Multi-tenant: every domain row carries trip_id (Membership/Person/Category FK), trip FKs indexed; Trip is the PROTECTed tenant root"
  - "Generic payer overlay: Person.settled_by self-FK, null=self-settling, single-level (no chains/cycles), arbitrary 1-payer+N-dependents — no Couple entity (ARCHITECTURE Anti-Pattern 4)"
  - "Append-only audit: model save()/delete() guards + AppendOnlyManager (no bulk-mutation helper) = no code path mutates an audit row (CC-36); FUTURE prev_hash row shape reserved for a non-breaking hash-chain migration"
  - "Service-layer audit (no signals): write_audit()/disable() wrapped in transaction.atomic(), actor+reason required for accountable actions, serialize_snapshot() emits a jsonb-safe before/after dict"
  - "DB-strategy split: append-only + reason guards run on sqlite-fast; the JSONB before/after round-trip is a single @pytest.mark.postgres test (deselected by default)"

requirements-completed: [TRIP-01, TRIP-03, MEMBER-01, MEMBER-03, MEMBER-04, AUDIT-03, DEL-01]

# Metrics
duration: 15min
completed: 2026-05-30
---

# Phase 2 Plan 03: Data Model + Audit/Soft-Delete Primitives Summary

**Trip/Membership/Person(generic settled_by overlay, no Couple)/Category multi-tenant models + an app-layer append-only AuditLogEntry with reusable write_audit()/disable() primitives — the live-overlay-only TRIP-03 boundary proven (reconfig is free, binds no history).**

## Performance

- **Duration:** ~15 min
- **Started:** 2026-05-30T17:04:29Z
- **Completed:** 2026-05-30T17:19:23Z
- **Tasks:** 3
- **Files modified:** 16 (15 created, 1 modified)

## Accomplishments
- **Tenant boundary + overlay (TRIP-01, MEMBER-01/03/04):** `Trip` carries an ISO-4217 currency code (default EUR, no hardcoded symbol/÷100); `Membership` is the unique `(user, trip)` through-model; `Person.user` is nullable (managed login-less person) and `Person.settled_by` is the generic self-FK overlay (null=self, single-level). Validated same-trip + no-chain in both `Person.clean()` and `validate_overlay()`; a family-of-4 and the 6-person/3-payer trip both validate with **no Couple entity**.
- **Append-only audit (AUDIT-03 / CC-36):** `AuditLogEntry(trip, actor, action, target_type/id, before/after JSONB, reason, created_at)` with `save()` raising on an existing pk and `delete()` always raising; `AppendOnlyManager` exposes no bulk-mutation helper. A `# FUTURE: prev_hash` row shape is reserved so the deferred hash chain is a non-breaking additive migration.
- **Reusable primitives (no signals):** `write_audit()` and `disable()` are atomic and reject a missing actor or blank reason for accountable actions (T-02-11); `disable()` flips `status -> disabled` and writes the before/after-snapshotted entry in one transaction (T-02-15). These are the primitives Phase-3 endpoints (AUDIT-01/02) will call — the endpoint itself is NOT built here.
- **TRIP-03 / CC-23 boundary proven:** `test_settled_by_reconfig_is_free` reconfigures `settled_by` repeatedly and asserts no per-expense snapshot field and no `Expense` model exist in Phase 2 — the live overlay binds no history.
- **Clean migrations:** `trips` + `audit` `0001_initial` generate against `AUTH_USER_MODEL` (swappable), `makemigrations --check` is clean, no FK targets `auth.User`, and the `domain purity` import-linter contract is still KEPT.

## Task Commits

Each task was committed atomically (config TDD mode off; RED was confirmed before each GREEN impl, combined into one feat commit per task):

1. **Task 1: Trip/Membership/Person(overlay)/Category models + services + migration** - `041326a` (feat)
2. **Task 2: append-only AuditLogEntry + write_audit()/disable() primitives + migration** - `06adddb` (feat)
3. **Task 3: soft-delete behavior + TRIP-03 reconfig + JSONB-marked audit fidelity tests (+ Rule 1 disable() fix)** - `0d8a071` (feat)

**Plan metadata:** final docs commit — see below.

## Files Created/Modified
- `backend/apps/trips/models.py` - Trip(SoftDeleteModel, ISO-4217 currency), Membership (unique user+trip), Person(nullable user, settled_by self-FK, clean() overlay guard, ck_person_not_self_settled_by), Category; TRIP-03/CC-23 live-overlay-only seam documented in the module docstring.
- `backend/apps/trips/services.py` - validate_overlay() (same-trip + acyclic, raises DomainValidationError OVERLAY_INVALID), create_trip() (atomic Trip+owner Membership).
- `backend/apps/trips/admin.py` - Thin inspection-only admin for Trip/Membership/Person/Category.
- `backend/apps/trips/migrations/0001_initial.py` - Trip/Person/Membership/Category tables via swappable AUTH_USER_MODEL.
- `backend/apps/audit/models.py` - AuditLogEntry + append-only save()/delete() guards; FUTURE prev_hash row shape reserved.
- `backend/apps/audit/managers.py` - AppendOnlyManager (reads only; no bulk mutation).
- `backend/apps/audit/services.py` - write_audit(), disable(), serialize_snapshot(), _trip_of() (all atomic; actor+reason enforced).
- `backend/apps/audit/migrations/0001_initial.py` - AuditLogEntry table with JSONField before/after; depends on trips.0001 + AUTH_USER_MODEL.
- `tests/backend/test_trips.py` - TRIP-01 currency default, membership uniqueness, create_trip owner, category trip-scope, soft-delete status.
- `tests/backend/test_persons.py` - MEMBER-01 managed-person (nullable user), user link, soft-delete status.
- `tests/backend/test_overlay.py` - settled_by default-self, same-trip-only, no-chains, family-of-4, no-Couple, reconfig-is-free (TRIP-03), 6-person/3-payer (MEMBER-04).
- `tests/backend/test_audit.py` - write_audit persists, actor/reason required, disable flips+audits, append-only save/delete raise, actor nullable for system events, @pytest.mark.postgres JSONB fidelity.
- `tests/backend/test_softdelete.py` - default manager hides disabled Person/Trip; all_objects reveals; disabled rows stay retrievable (history).
- `tests/backend/factories.py` - Concretized the 02-01 abstract TripFactory/MembershipFactory/PersonFactory/CategoryFactory stubs (the documented 02-01 seam).

## Decisions Made
- **Two-tier overlay validation.** `Person.clean()` (model-tier, guards `full_clean()`/admin) and `validate_overlay()` (service-tier, raises the engine's `DomainValidationError(OVERLAY_INVALID)`) both enforce same-trip + no-chain, per RESEARCH Pattern 2. The service variant keeps the persistence layer's validation codes consistent with the domain engine's error contract for the Phase-3 HTTP mapping.
- **`ck_person_not_self_settled_by` CheckConstraint.** The only overlay rule expressible as a single-column DB constraint (null encodes self-settling, so an explicit self-pointer is redundant/invalid); same-trip and no-chain are FK-graph checks across trips that a single `CheckConstraint` cannot express, so they stay in `clean()`/`validate_overlay()` (RESEARCH Pattern 2 note A4).
- **`swappable_dependency(AUTH_USER_MODEL)` in migrations.** Django's idiomatic form; it injects the `accounts.User` migration dependency at runtime, so the migrations apply cleanly on a fresh DB and no FK targets `auth.User` (verified). The plan's literal `accounts.0001_initial` dependency is satisfied transitively.
- **TRIP-03/CC-23 boundary held strictly.** No per-expense snapshot field and no `Expense` model added; the live `Person.settled_by` is the only overlay state, and `test_settled_by_reconfig_is_free` asserts the absence of any snapshot coupling.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] disable() crashed when disabling a Trip (obj.trip on a Trip)**
- **Found during:** Task 3 (test_trip_default_manager_hides_disabled)
- **Issue:** `disable()` passed `trip=obj.trip` to `write_audit()`, but a `Trip` is its own tenant root and has no `.trip` attribute — disabling a `Trip` raised `AttributeError: 'Trip' object has no attribute 'trip'`. The plan's Task 3 explicitly requires soft-deleting a Trip via `disable()`, so this was a real correctness bug in the Task 2 primitive.
- **Fix:** Added a `_trip_of(obj)` helper (a `Trip` IS its own trip; every trip-child exposes `obj.trip`) and used it in `disable()`, so the primitive works uniformly on the tenant root and its children.
- **Files modified:** backend/apps/audit/services.py
- **Verification:** `test_trip_default_manager_hides_disabled` and the full soft-delete suite pass; 46 backend tests green.
- **Committed in:** 0d8a071 (Task 3 commit)

**2. [Rule 3 - Blocking] Concretized the 02-01 abstract stub factories**
- **Found during:** Task 1 (wiring tests/factories against the new models)
- **Issue:** 02-01 shipped TripFactory/MembershipFactory/PersonFactory/CategoryFactory as `abstract = True` stubs *explicitly to be wired in 02-03* (recorded as a Known Stub in 02-01-SUMMARY). They are unusable for building rows until given a concrete `Meta.model` + fields, which blocks any factory-based test here.
- **Fix:** Gave each factory a concrete `Meta.model` and sensible defaults (PersonFactory defaults `user=None` managed + `settled_by=None` self-settling); removed the abstract markers and `_target_model` placeholders.
- **Files modified:** tests/backend/factories.py (the only modified file; it is the documented 02-01→02-03 seam)
- **Verification:** Backend suite imports cleanly and is green; `test_scaffold.py` (which never asserted on the stubs) is unaffected.
- **Committed in:** 041326a (Task 1 commit)

---

**Total deviations:** 2 auto-fixed (1 bug, 1 blocking)
**Impact on plan:** Both auto-fixes were necessary — the Trip-disable bug is a correctness defect the plan's own Task 3 exercises, and the factory concretization is the pre-declared 02-01 seam. No scope creep: `factories.py` is the single file touched outside the plan's `files_modified` list, and it was the explicit Wave-0 hand-off point. All must-have truths/artifacts/key-links hold; the threat-model mitigations (T-02-10..15) are all implemented.

## Issues Encountered
- A benign `UserWarning: No directory at: ...backend/staticfiles/` is emitted by the pre-existing 02-02 auth tests (whitenoise + admin static). Out of scope for this plan (no staticfiles work here); not introduced by these changes. Logged here, not fixed.

## Known Stubs
None introduced. The model/service layer wires real behavior end-to-end; the only "future" marker is the deliberately-deferred `# FUTURE: prev_hash` row-shape comment in `AuditLogEntry` (Pitfall 9 — the v2 hash chain), which is an intentional non-breaking seam, not a stub blocking this plan's goal.

## User Setup Required
None - no external service configuration required. Tests run on sqlite-fast; the single `@pytest.mark.postgres` JSONB-fidelity test runs against the Docker/CI Postgres (02-04 brings docker-compose + the running Postgres 16).

## Next Phase Readiness
- **Phase 3 (expenses/balances/history)** can build Expense/Payment/Participation/AlcoholLine against the trip-scoped models, add the **per-expense PayerOverlay snapshot** (the CC-23 concern Phase 2 deliberately left out), and call the ready `write_audit()`/`disable()` primitives from the AUDIT-01/02 endpoints. `validate_overlay()` + `Person.settled_by` translate cleanly to `domain.PayerOverlay` (null=self, single-level).
- **02-04 (viewsets + Docker)** now has concrete Trip/Membership/Person/Category for the `TripScopedQuerysetMixin`/`IsTripMember` IDOR matrix, and the `@pytest.mark.postgres` JSONB-fidelity test ready to run once docker-compose `db` is up.
- No blockers. `makemigrations --check` clean, `domain purity` import-linter KEPT, 46 backend tests + 237 domain tests green (283 total, 1 postgres-marked deselected).

## Self-Check: PASSED

All 13 created code/migration files + the SUMMARY exist on disk; all 3 task commits (`041326a`, `06adddb`, `0d8a071`) are present in git history. Gates: 46 backend tests green (1 postgres-marked deselected), 283 total repo tests green, `domain purity` import-linter KEPT, `makemigrations --check` exits 0, no FK to `auth.User`, no accidental file deletions.

---
*Phase: 02-persistence-accounts-audit-foundation*
*Completed: 2026-05-30*
