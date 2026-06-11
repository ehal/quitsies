---
phase: quick-260611-dgx
plan: 01
subsystem: api
tags: [drf, pagination, react, code-splitting, postgres, idempotency, audit, django-management-command]

# Dependency graph
requires:
  - phase: Phase 2 (trips viewsets + audit log)
    provides: TripScopedQuerysetMixin membership scope, AuditLogEntry append-only model
  - phase: Phase 3 (expenses ledger)
    provides: IdempotencyKey model, LedgerCursorPagination pattern, single-engine-importer contract
  - phase: Phase 5 (React web SPA)
    provides: Paginated() zod helper, SessionProvider, routes.tsx, MSW harness
provides:
  - Paginated /api/trips/ and /api/persons/ ({next,previous,results}, page_size 50) with coordinated frontend envelope parse
  - AuditLogEntry created_at DB index (migration 0002) for time-range audit queries
  - manage.py cleanup_idempotency_keys TTL GC command (--days default 30, --dry-run, no cascade to expenses)
  - prod DATABASES CONN_MAX_AGE env-driven (default 60s) for persistent connections
  - SessionProvider context value memoized (fewer consumer re-renders)
  - React.lazy + Suspense route code-splitting (9 screens, one chunk each)
affects: [scalability, public-launch-hardening, telegram-bot-future, mobile-future]

# Tech tracking
tech-stack:
  added: []  # no new dependencies — all stdlib / already-installed (PageNumberPagination, React.lazy, useMemo, Django management commands)
  patterns:
    - "Per-view PageNumberPagination for small bounded rosters (NOT the expenses cursor paginator, which references a date column trips/persons lack)"
    - "Frontend wrappers parse the page envelope via Paginated() and reduce to .results — the public TripT[]/PersonT[] return type is unchanged"
    - "TTL GC management command with --dry-run preview; FK direction (key->expense PROTECT) makes key deletion non-cascading"
    - "React.lazy named-export adapter (import().then(m => ({default: m.Name}))) behind a shared withSuspense() helper + per-subtree Suspense boundary"

key-files:
  created:
    - backend/apps/trips/pagination.py
    - backend/apps/audit/migrations/0002_auditlogentry_created_at_index.py
    - backend/apps/expenses/management/__init__.py
    - backend/apps/expenses/management/commands/__init__.py
    - backend/apps/expenses/management/commands/cleanup_idempotency_keys.py
    - tests/backend/test_cleanup_idempotency_keys.py
  modified:
    - backend/apps/trips/views.py
    - backend/apps/audit/models.py
    - backend/config/settings/prod.py
    - tests/backend/test_isolation.py
    - tests/backend/test_person_write_api.py
    - frontend/src/api/trips.ts
    - frontend/src/test/handlers.ts
    - frontend/src/features/trips/TripsPage.test.tsx
    - frontend/src/app/SessionProvider.tsx
    - frontend/src/app/routes.tsx
    - frontend/src/app/routes.test.tsx

key-decisions:
  - "PageNumberPagination (not the expenses LedgerCursorPagination) for trips/persons — cursor ordering ('-date','-id') references a date column neither model has and would 500; rosters are small and bounded, so a stable page number is correct."
  - "listPersons fetches the FIRST page of 50 only (sufficient for any v1 trip roster); the drain path is documented (pass page_size:200 up to max_page_size, or page through .next) so no roster is ever silently truncated."
  - "Renamed Django's auto-generated migration slug (0002_auditlogentry_idx_audit_created_at) to the plan-specified filename (0002_auditlogentry_created_at_index) — the Migration class + dependencies are filename-agnostic, makemigrations --check stays clean."
  - "Suspense fallback is a minimal role=status live-region (the Skeleton bar primitive is aria-hidden so would announce nothing); each screen renders its own richer skeleton once its chunk resolves."
  - "CONN_MAX_AGE default 60s, env-overridable to 0 for pgbouncer transaction-mode deploys (documented)."

patterns-established:
  - "Pagination is layered ON TOP of the existing membership scope — the queryset is scoped before pagination, so page envelopes never leak another trip's rows (T-dgx-01)."
  - "Lazy code-splitting preserves the build-smoke guarantee: Vite still emits a chunk per screen because every screen stays in the module graph via import()."

requirements-completed: [SCALE-PAGINATION, SCALE-AUDIT-INDEX, SCALE-IDEMPOTENCY-GC, SCALE-CONN-MAX-AGE, PERF-SESSION-MEMO, PERF-CODE-SPLIT]

# Metrics
duration: 42min
completed: 2026-06-11
---

# Quick Task 260611-dgx: Scalability Hardening Batch Summary

**Paginated trips/persons endpoints (page_size 50) with a coordinated frontend envelope-parse, an audit created_at index, an idempotency-key TTL GC command, prod CONN_MAX_AGE, a memoized SessionProvider, and React.lazy route code-splitting — six verified scalability/perf findings, three atomic commits, zero new dependencies.**

## Performance

- **Duration:** ~42 min
- **Started:** 2026-06-11T09:48Z (approx)
- **Completed:** 2026-06-11T10:15Z (approx)
- **Tasks:** 3 / 3
- **Files modified:** 17 (6 created, 11 modified)

## Accomplishments
- `GET /api/trips/` and `GET /api/persons/` now return a `{next, previous, results}` envelope (page_size 50, `page_size_query_param`, `max_page_size` 200), with the SPA wrappers parsing it via the existing `Paginated()` zod helper and still returning `TripT[]`/`PersonT[]` to callers (unchanged public contract).
- `AuditLogEntry` gained an `idx_audit_created_at` index (migration 0002) enabling time-range audit queries without a full scan.
- New `manage.py cleanup_idempotency_keys` command (`--days` default 30, `--dry-run`) deletes stale dedupe rows without cascading to the ledger — proven by a 4-case test (TTL boundary, dry-run, `--days 0`, Expense-survives-key-delete).
- Prod `CONN_MAX_AGE` is now env-driven (default 60s) for persistent DB connections, with a documented pgbouncer caveat.
- `SessionProvider`'s context value is memoized on `[data, isLoading]`; the 9 screens load via `React.lazy` behind Suspense (each ships as its own chunk, confirmed by the build manifest).

## Task Commits

Each task was committed atomically:

1. **Task 1: Paginate TripViewSet + PersonViewSet + frontend envelope parse** - `4972aed` (feat)
2. **Task 2: Audit created_at index, idempotency-key GC command, prod CONN_MAX_AGE** - `e173c59` (feat)
3. **Task 3: SessionProvider value memo + React.lazy route code-splitting** - `68f6932` (perf)

**Plan metadata:** handled by the orchestrator (docs commit not made by the executor per task constraints).

## Files Created/Modified
- `backend/apps/trips/pagination.py` - `TripListPagination` (PageNumberPagination, page_size 50, max_page_size 200); the reusable trips/persons paginator.
- `backend/apps/trips/views.py` - `pagination_class` + deterministic `order_by("id")` on `TripViewSet` and `PersonViewSet`.
- `backend/apps/audit/models.py` - added `idx_audit_created_at` to `AuditLogEntry.Meta.indexes`.
- `backend/apps/audit/migrations/0002_auditlogentry_created_at_index.py` - `AddIndex` for the created_at index.
- `backend/apps/expenses/management/commands/cleanup_idempotency_keys.py` - the TTL GC `BaseCommand` (no engine import).
- `backend/apps/expenses/management/{__init__.py, commands/__init__.py}` - the management command package.
- `tests/backend/test_cleanup_idempotency_keys.py` - 4-case coverage of the command (sqlite-fast).
- `backend/config/settings/prod.py` - `DATABASES["default"]["CONN_MAX_AGE"] = env.int("CONN_MAX_AGE", default=60)`.
- `tests/backend/test_isolation.py`, `tests/backend/test_person_write_api.py` - read the `{results}` envelope; added the `results`-key regression guard.
- `frontend/src/api/trips.ts` - `listTrips`/`listPersons` parse `Paginated(Trip)`/`Paginated(Person)`, return `.results`; header comment + drain note updated.
- `frontend/src/test/handlers.ts` - trips/persons MSW handlers return the page envelope (categories stays a plain array).
- `frontend/src/features/trips/TripsPage.test.tsx` - per-case `server.use` overrides return the envelope (Rule 1 — broke from the wire-shape change).
- `frontend/src/app/SessionProvider.tsx` - `useMemo`'d context value.
- `frontend/src/app/routes.tsx` - 9 screens via `React.lazy`; `withSuspense()` helper + per-subtree Suspense boundary; build-smoke note corrected.
- `frontend/src/app/routes.test.tsx` - `getByRole` → `findByRole` for the now-lazy AuthPage's second heading.

## Decisions Made
See `key-decisions` in the frontmatter. Headline: PageNumber over cursor for rosters; first-page-of-50 for persons with a documented drain; migration renamed to the plan filename; minimal role=status Suspense fallback; CONN_MAX_AGE 60s env-overridable to 0 behind a pooler.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Updated TripsPage.test.tsx per-case MSW overrides to the page envelope**
- **Found during:** Task 1 (frontend verification)
- **Issue:** `TripsPage.test.tsx` (not in the plan's Task 1 `<files>` list) registers its own `server.use(http.get("*/api/trips/", () => HttpResponse.json([...])))` overrides returning BARE arrays for the empty and populated cases. After `listTrips` switched to parsing the `Paginated()` envelope, those three tests failed at `.parse()` (the bare array misses `results`).
- **Fix:** Rewrote the empty-case override to `{next:null,previous:null,results:[]}` and both populated-case overrides to `{...,results:[greek.trip]}`. The 500/403 error-case overrides (no body) were left unchanged.
- **Files modified:** frontend/src/features/trips/TripsPage.test.tsx
- **Verification:** `npm run test -- src/features/trips` → 15/15 pass; full vitest run 313/313 pass.
- **Committed in:** `4972aed` (Task 1 commit)

**2. [Rule 3 - Blocking] Renamed the auto-generated audit migration to the plan-specified filename**
- **Found during:** Task 2 (migration generation)
- **Issue:** `makemigrations audit` generated `0002_auditlogentry_idx_audit_created_at.py`, but the plan's `must_haves.artifacts` and `files_modified` name the file `0002_auditlogentry_created_at_index.py`. A mismatch would fail the artifact contract.
- **Fix:** Renamed the file (and cleared the stale `__pycache__` entry). The `Migration` class, dependencies, and `AddIndex` operation are filename-agnostic.
- **Files modified:** backend/apps/audit/migrations/0002_auditlogentry_created_at_index.py
- **Verification:** `python backend/manage.py makemigrations audit --check --dry-run` → "No changes detected"; full `makemigrations --check` → "No changes detected".
- **Committed in:** `e173c59` (Task 2 commit)

---

**Total deviations:** 2 auto-fixed (1 bug, 1 blocking).
**Impact on plan:** Both auto-fixes were necessary to complete the planned work coherently (the test fix keeps the wire-shape change one atomic commit; the rename satisfies the artifact contract). No scope creep, no behavior change beyond the plan.

## Known Stubs
None. The Suspense fallback `<div role="status" aria-live="polite" />` is an intentional, documented loading placeholder (each screen renders its own richer skeleton once its chunk resolves), not an unwired stub.

## Threat Flags
None. The change set stays within the plan's `<threat_model>`: pagination is layered on top of the existing membership scope (non-member still gets `results:[]`, asserted in test_isolation), the GC command targets only `IdempotencyKey` rows (key->expense PROTECT, no cascade — asserted), and CONN_MAX_AGE is env-driven. No new endpoints, auth paths, file-access patterns, or trust-boundary schema changes.

## Issues Encountered
- Full backend suite runs slowly on sqlite-fast (~4m51s for 244 tests) but all pass; targeted suites were used per-task to keep the loop fast.

## Verification Results
- Backend full suite: **244 passed** (`python -m pytest tests/backend`).
- Frontend full suite: **313 passed** across 32 files (`npm run test`).
- import-linter: **2 contracts KEPT** (domain purity; only expenses.services imports the engine).
- `makemigrations --check --dry-run`: **No changes detected** (no un-generated model changes).
- `npm run build`: **succeeds**, emitting a distinct chunk for each of the 9 screens (AuthPage, TripsPage, CreateTripPage, BalancesPage, AddExpensePage, ExpenseDetailPage, HistoryPage, ReportsPage, SettlePage) — build-smoke preserved under lazy imports.

## Next Phase Readiness
- All six findings closed; the unbounded-growth (idempotency keys, audit time-range scans) and full-table-load (trips/persons lists) footguns are removed, plus two frontend perf wins.
- No new dependencies; both import-linter contracts intact; money math, wire DTO semantics, and soft-delete/audit guarantees untouched.
- Note: Docker/Postgres operational UAT remains deferred per the v1.0 milestone close (no Docker daemon on the dev host) — the CONN_MAX_AGE behavior and the migration apply against a real Postgres are part of that deferred manual smoke.

## Self-Check: PASSED

---
*Quick task: 260611-dgx*
*Completed: 2026-06-11*
