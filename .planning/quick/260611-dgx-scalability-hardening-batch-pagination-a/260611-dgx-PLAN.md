---
phase: quick-260611-dgx
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - backend/apps/trips/views.py
  - backend/apps/trips/pagination.py
  - tests/backend/test_isolation.py
  - tests/backend/test_person_write_api.py
  - frontend/src/api/trips.ts
  - frontend/src/test/handlers.ts
  - backend/apps/audit/models.py
  - backend/apps/audit/migrations/0002_auditlogentry_created_at_index.py
  - backend/apps/expenses/management/__init__.py
  - backend/apps/expenses/management/commands/__init__.py
  - backend/apps/expenses/management/commands/cleanup_idempotency_keys.py
  - tests/backend/test_cleanup_idempotency_keys.py
  - backend/config/settings/prod.py
  - frontend/src/app/SessionProvider.tsx
  - frontend/src/app/routes.tsx
  - frontend/src/app/routes.test.tsx
autonomous: true
requirements: [SCALE-PAGINATION, SCALE-AUDIT-INDEX, SCALE-IDEMPOTENCY-GC, SCALE-CONN-MAX-AGE, PERF-SESSION-MEMO, PERF-CODE-SPLIT]

must_haves:
  truths:
    - "GET /api/trips/ and GET /api/persons/ return a paginated {next, previous, results} envelope (page_size 50), not a bare JSON array"
    - "The frontend listTrips/listPersons wrappers parse the paginated envelope via the existing Paginated() zod helper and still return TripT[]/PersonT[] to callers"
    - "AuditLogEntry has a created_at DB index backed by a migration, enabling time-range audit queries"
    - "manage.py cleanup_idempotency_keys deletes IdempotencyKey rows older than N days (default 30, --days override, --dry-run) without cascading to expenses"
    - "Production settings set DATABASES['default']['CONN_MAX_AGE'] from env with a sensible non-zero default (60s) for persistent connections"
    - "SessionProvider's context value is memoized on [data, isLoading] so descendants do not re-render on unrelated parent renders"
    - "routes.tsx loads the 9 screens via React.lazy behind a Suspense fallback, the routes tree contract is unchanged, and npm run build still emits every screen chunk"
  artifacts:
    - path: "backend/apps/trips/pagination.py"
      provides: "PageNumber-based paginator for trips/persons list endpoints (id-ordered, page_size 50)"
    - path: "backend/apps/audit/migrations/0002_auditlogentry_created_at_index.py"
      provides: "created_at index migration for AuditLogEntry"
    - path: "backend/apps/expenses/management/commands/cleanup_idempotency_keys.py"
      provides: "Idempotency-key TTL cleanup management command"
    - path: "tests/backend/test_cleanup_idempotency_keys.py"
      provides: "pytest coverage of the cleanup command (TTL boundary, --dry-run, no cascade)"
  key_links:
    - from: "frontend/src/api/trips.ts"
      to: "frontend/src/api/dto.ts (Paginated)"
      via: "Paginated(Trip)/Paginated(Person) envelope parse, return .results"
      pattern: "Paginated\\((Trip|Person)\\)"
    - from: "backend/apps/trips/views.py"
      to: "backend/apps/trips/pagination.py"
      via: "pagination_class on TripViewSet + PersonViewSet"
      pattern: "pagination_class"
---

<objective>
Scalability hardening batch (pre-public-launch) — six verified findings from a completed
backend+frontend scalability audit, grouped into three atomic commits.

Purpose: Remove the unbounded-growth and full-table-load footguns that would bite under public
load, plus two cheap frontend perf wins — without changing any money math, the wire DTO contract
semantics, or the soft-delete / audit guarantees.

Output:
- Paginated /api/trips/ + /api/persons/ with a coordinated frontend envelope-parse (commit 1).
- AuditLogEntry created_at index + idempotency-key GC command + prod CONN_MAX_AGE (commit 2).
- SessionProvider value memoization + React.lazy route code-splitting (commit 3).
</objective>

<execution_context>
@C:/Users/Admin/Desktop/trip-budget-planner/.claude/get-shit-done/workflows/execute-plan.md
</execution_context>

<context>
@./CLAUDE.md

# Backend — the endpoints being paginated + the reusable cursor paginator pattern
@backend/apps/trips/views.py
@backend/apps/expenses/pagination.py
@backend/apps/audit/models.py
@backend/apps/expenses/models.py
@backend/config/settings/prod.py
@backend/config/settings/base.py

# Frontend — the wrappers + the reusable Paginated() helper + the smoke test
@frontend/src/api/trips.ts
@frontend/src/api/dto.ts
@frontend/src/app/SessionProvider.tsx
@frontend/src/app/routes.tsx
@frontend/src/app/routes.test.tsx

# Tests that assert the (about-to-change) bare-array list shape — these MUST be updated in commit 1
@tests/backend/test_isolation.py
@tests/backend/test_person_write_api.py
</context>

<tasks>

<task type="auto">
  <name>Task 1: Paginate TripViewSet + PersonViewSet and parse the envelope on the frontend (one atomic commit)</name>
  <files>backend/apps/trips/pagination.py, backend/apps/trips/views.py, tests/backend/test_isolation.py, tests/backend/test_person_write_api.py, frontend/src/api/trips.ts, frontend/src/test/handlers.ts</files>
  <action>
Add DRF pagination to the trips/persons list endpoints and update EVERY consumer in lock-step so the wire-shape change is one coherent commit (backend + tests + frontend + MSW).

BACKEND — new paginator. Create `backend/apps/trips/pagination.py` with a `PageNumberPagination` subclass `TripListPagination` (page_size = 50, page_size_query_param = "page_size", max_page_size = 200). DO NOT reuse `LedgerCursorPagination` directly: its `ordering = ("-date", "-id")` references a `date` column that neither Trip nor Person has — it would 500. PageNumber pagination is the right choice here (trips/persons are small, bounded per user; a stable page-number page is simpler than a cursor and the lists are not append-mostly chronological feeds). Set `pagination_class = TripListPagination` on BOTH `TripViewSet` and `PersonViewSet` in `backend/apps/trips/views.py`. Add a deterministic default ordering on each viewset's queryset (`Trip.objects.all().order_by("id")` / `Person.objects.all().order_by("id")`) so page boundaries are stable. Leave the existing `get_queryset` override on PersonViewSet intact — it calls `super().get_queryset()` then `.filter(trip_id=...)`; appending pagination does not change that logic. The balances/reports singletons and the existing expenses/settlements cursor lists are untouched (no global DEFAULT_PAGINATION_CLASS — keep it per-view, mirroring the expenses pattern).

BACKEND TESTS — update the bare-array assertions to read the envelope. In `tests/backend/test_isolation.py`: line ~67 `[row["id"] for row in list_resp.json()]` -> iterate `list_resp.json()["results"]`; line ~109 `list_resp.json() == []` -> `list_resp.json()["results"] == []`; line ~133 persons `list_resp.json() == []` -> `["results"] == []`; line ~147 `list_resp.json()` comprehension -> `["results"]`. The detail-endpoint assertions (`/api/trips/{id}/`, `/api/persons/{id}/`) are NOT paginated and stay unchanged. The POST-create 201 body (`resp.json()["name"]` etc.) is a single object, NOT paginated — leave it. In `tests/backend/test_person_write_api.py`: line ~363 `{row["id"] for row in resp.json()}` (the `?trip=` narrowing test) -> iterate `resp.json()["results"]`. Add one positive assertion in test_isolation.py's member-sees-own-trips/persons tests that the response now has the `results` key (envelope shape proof), so a future regression to a bare array is caught.

FRONTEND — parse the envelope, keep the public return type. In `frontend/src/api/trips.ts`: import `Paginated` from `./dto` (the existing helper at dto.ts L268 already used for expenses/settlements). Replace the bare `const TripList = z.array(Trip)` / `const PersonList = z.array(Person)` parses. `listTrips`: parse `Paginated(Trip).parse(res.data)` and `return page.results` (still `Promise<TripT[]>` — callers like TripsPage are unchanged). `listPersons`: parse `Paginated(Person).parse(res.data)`, keep the existing defensive `.filter((p) => p.trip === tripId)` on `page.results`, return that (still `Promise<PersonT[]>`). For persons, v1 fetches the FIRST page only (page_size 50 comfortably covers a trip roster); do NOT silently truncate larger rosters — the backend paginator exposes `page_size_query_param`/`max_page_size` (set above) so a future drain is a one-line `params: {page_size: 200}` change; add a code comment in listPersons noting first-page-of-50 is sufficient for v1 trip sizes and how to drain if needed. Update the file-header comment block (currently states "/trips/, /persons/ and /categories/ are NOT paginated") — trips and persons ARE now paginated; categories stays a plain array.

FRONTEND MSW — update the trips/persons handlers to return the envelope. In `frontend/src/test/handlers.ts`: the `*/api/trips/` GET (L51) currently returns `[greek.trip]` -> return `{ next: null, previous: null, results: [greek.trip] }`. The `*/api/persons/` GET (L52) currently returns `greek.persons` -> return `{ next: null, previous: null, results: greek.persons }`. Leave the `*/api/categories/` handler as a plain array (categories is NOT paginated). Leave `*/api/trips/:id/`, balances, reports, and the setup POST handlers unchanged (singletons / non-list).
  </action>
  <verify>
    <automated>cd C:/Users/Admin/Desktop/trip-budget-planner; python -m pytest tests/backend/test_isolation.py tests/backend/test_person_write_api.py -q</automated>
    <automated>cd C:/Users/Admin/Desktop/trip-budget-planner/frontend; npm run test -- src/api/trips src/api/client src/app/ActiveTripProvider src/features/trips</automated>
  </verify>
  <done>
GET /api/trips/ and GET /api/persons/ return {next,previous,results} with page_size 50; backend isolation + person-write tests pass against the envelope (results key, [] -> {results:[]}); listTrips/listPersons parse Paginated() and still return TripT[]/PersonT[]; MSW handlers return the envelope for trips/persons (categories stays a plain array); TripsPage and ActiveTripProvider consume the wrappers unchanged. Committed as ONE atomic commit.
  </done>
</task>

<task type="auto">
  <name>Task 2: Backend hardening — audit created_at index, idempotency-key GC command, prod CONN_MAX_AGE (one atomic commit)</name>
  <files>backend/apps/audit/models.py, backend/apps/audit/migrations/0002_auditlogentry_created_at_index.py, backend/apps/expenses/management/__init__.py, backend/apps/expenses/management/commands/__init__.py, backend/apps/expenses/management/commands/cleanup_idempotency_keys.py, tests/backend/test_cleanup_idempotency_keys.py, backend/config/settings/prod.py</files>
  <action>
Three independent unbounded-growth / connection-churn fixes, one commit.

AUDIT INDEX. In `backend/apps/audit/models.py` add `models.Index(fields=["created_at"], name="idx_audit_created_at")` to `AuditLogEntry.Meta.indexes` (alongside the existing idx_audit_trip / idx_audit_target). No behavior change — enables time-range audit queries (`created_at__gte=...`). Generate the migration: run `python backend/manage.py makemigrations audit` (last migration is 0001_initial, so this is 0002). The migration file MUST be committed; verify it contains an `AddIndex` for `idx_audit_created_at`. Do NOT touch the append-only save/delete guards.

IDEMPOTENCY-KEY GC COMMAND. Create the management package (these dirs do not exist yet): `backend/apps/expenses/management/__init__.py` (empty), `backend/apps/expenses/management/commands/__init__.py` (empty), and `backend/apps/expenses/management/commands/cleanup_idempotency_keys.py`. The command (a `BaseCommand`):
  - `add_arguments`: `--days` (int, default 30) and `--dry-run` (store_true).
  - `handle`: compute `cutoff = timezone.now() - timedelta(days=options["days"])`, query `IdempotencyKey.objects.filter(created_at__lt=cutoff)`. On `--dry-run`, print the count that WOULD be deleted and delete nothing. Otherwise `.delete()` and print the deleted count via `self.stdout.write`.
  - SAFETY: deleting IdempotencyKey rows must NOT cascade to expenses. Verified in models.py L239: `expense = ForeignKey(Expense, on_delete=PROTECT)` — the FK points FROM IdempotencyKey TO Expense, so deleting the key row leaves the expense intact (PROTECT only blocks deleting the *expense* while a key references it; deleting the *key* is always safe). Add a one-line comment in the command noting this direction. Use `django.utils.timezone` and `datetime.timedelta`; import `IdempotencyKey` from `apps.expenses.models`. NO engine import (single-engine-importer contract).
Add `tests/backend/test_cleanup_idempotency_keys.py` (sqlite-fast default, NOT gated behind @pytest.mark.postgres). Tests:
  1. TTL boundary: create two IdempotencyKey rows, one with `created_at` 31 days ago and one 1 day ago. created_at is auto_now_add, so after create, force the timestamp via `IdempotencyKey.objects.filter(pk=...).update(created_at=...)`. Run `call_command("cleanup_idempotency_keys")`; assert the old row is gone and the recent row survives.
  2. `--dry-run`: an old row is reported but NOT deleted (count unchanged).
  3. `--days` override: `call_command("cleanup_idempotency_keys", days=0)` deletes everything older than now.
  4. No cascade: after deleting a key whose expense still exists, assert the referenced Expense row still exists (`Expense.objects.filter(pk=...).exists()`).
Use the existing `tests/backend/factories.py` / `conftest.py` fixtures to build a Trip + Expense + IdempotencyKey; if no IdempotencyKey factory exists, construct it directly (`IdempotencyKey.objects.create(trip=..., key="k", expense=..., payload_hash="x"*64)`).

PROD CONN_MAX_AGE. In `backend/config/settings/prod.py`: Django's default `CONN_MAX_AGE` is 0 (a new DB connection per request — confirmed: base.py builds DATABASES via `env.db(...)` with no CONN_MAX_AGE, so it inherits the 0 default). Add `DATABASES["default"]["CONN_MAX_AGE"] = env.int("CONN_MAX_AGE", default=60)` (place it after the `from .base import *` block, near the other env-driven prod settings). 60s persistent connections cut per-request connect overhead under load while staying well under typical Postgres idle timeouts; env-overridable so a deploy behind a connection pooler (pgbouncer transaction mode) can set 0. Add a short comment explaining the default and the pooler caveat.
  </action>
  <verify>
    <automated>cd C:/Users/Admin/Desktop/trip-budget-planner; python backend/manage.py makemigrations audit --check --dry-run</automated>
    <automated>cd C:/Users/Admin/Desktop/trip-budget-planner; python -m pytest tests/backend/test_cleanup_idempotency_keys.py tests/backend/test_audit.py -q</automated>
    <automated>cd C:/Users/Admin/Desktop/trip-budget-planner; python -c "import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())"</automated>
  </verify>
  <done>
AuditLogEntry has idx_audit_created_at backed by audit migration 0002 (makemigrations --check is clean after generation); cleanup_idempotency_keys deletes rows older than --days (default 30), honors --dry-run, and does not cascade to expenses (test proves the Expense survives); prod.py sets DATABASES['default']['CONN_MAX_AGE'] from env (default 60); both import-linter contracts KEPT (no engine import in the command). Committed as ONE atomic commit.
  </done>
</task>

<task type="auto">
  <name>Task 3: Frontend perf — SessionProvider value memo + React.lazy route code-splitting (one atomic commit)</name>
  <files>frontend/src/app/SessionProvider.tsx, frontend/src/app/routes.tsx, frontend/src/app/routes.test.tsx</files>
  <action>
Two frontend perf wins, one commit.

SESSIONPROVIDER MEMO. In `frontend/src/app/SessionProvider.tsx`: the context value `{ user: data ?? null, isLoading }` is currently a fresh object literal on every render, forcing every `useSession()` consumer to re-render whenever the provider re-renders for an unrelated reason. Import `useMemo` from "react" and wrap the value: `const value = useMemo<SessionValue>(() => ({ user: data ?? null, isLoading }), [data, isLoading]);` then pass `value={value}` to `SessionContext.Provider`. Keep the `useQuery(['me'], ...)` call, the `SessionValue` type, `useSession()`, and the throw-outside-provider guard exactly as-is. No behavior change — purely fewer re-renders.

REACT.LAZY ROUTE SPLITTING. In `frontend/src/app/routes.tsx`: convert the 9 eager screen imports (AuthPage, TripsPage, CreateTripPage, BalancesPage, AddExpensePage, ExpenseDetailPage, HistoryPage, ReportsPage, SettlePage) to `React.lazy`. These are NAMED exports, so wrap each: `const TripsPage = lazy(() => import("../features/trips/TripsPage").then(m => ({ default: m.TripsPage })));` (repeat per screen, using each module's real path and export name from the current import block). Import `lazy, Suspense` from "react". Wrap the rendered route elements in a Suspense boundary so a lazy chunk's load shows a fallback instead of suspending the whole tree to nothing. Check `frontend/src/components/` for an existing loading primitive (e.g. a Spinner / Skeleton / loading-state primitive from the ~20 primitives built in 05-04); if one exists, use it as the fallback, otherwise use a minimal `<div role="status" aria-live="polite" />` placeholder. Apply Suspense by adding `<Suspense fallback={...}>` inside `TripLayout` around its `<Outlet/>` (covers the whole /trips/:tripId subtree) AND wrap the non-trip-subtree screens (login/register/trips/trips-new) — the cleanest seam is a tiny module-local `withSuspense(node)` helper that returns `<Suspense fallback={...}>{node}</Suspense>`, applied to each screen `element`. The EXPORTED `routes` array structure (paths, nesting, the contract consumed by routes.test.tsx and main.tsx) MUST be unchanged — only the `element` values become lazy + Suspense-wrapped. Update the file-header comment: the eager-import rationale ("npm run build is a true full-app smoke") is PRESERVED under lazy imports because Vite still builds every chunk at `npm run build` — the screens stay in the module graph; reword the 05-12 paragraph accordingly (do not delete the build-smoke note, correct it).

SMOKE TEST. In `frontend/src/app/routes.test.tsx`: the test renders the exported `routes` via createMemoryRouter. With lazy screens, the screen content now resolves asynchronously through Suspense — the existing assertions already use `await screen.findByRole(...)` / `waitFor(...)` for the deep content (e.g. "Балансы" h1, "Все ваши поездки"), which tolerate the extra Suspense tick. Audit each `it()` so first-paint content is awaited (findBy*/waitFor) rather than read synchronously: the `/login` case's second assertion `screen.getByRole("heading", {name: "С возвращением"})` is synchronous and may now miss the lazy AuthPage's first paint — change it to `await screen.findByRole(...)`. Apply the same getBy* -> findBy* conversion to any other now-synchronous first-paint assertion. Keep the route-table contract assertions; do not change initialEntries or the provider wrapping. Run the smoke test to confirm lazy resolution works under Suspense.
  </action>
  <verify>
    <automated>cd C:/Users/Admin/Desktop/trip-budget-planner/frontend; npm run test -- src/app/routes src/app/SessionProvider</automated>
    <automated>cd C:/Users/Admin/Desktop/trip-budget-planner/frontend; npm run build</automated>
  </verify>
  <done>
SessionProvider's context value is useMemo'd on [data, isLoading]; routes.tsx loads all 9 screens via React.lazy behind a Suspense fallback with the exported routes tree contract unchanged; the createMemoryRouter smoke test awaits lazy resolution and passes; npm run build succeeds emitting every screen chunk; the file-header build-smoke note is corrected (not deleted). Committed as ONE atomic commit.
  </done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| client -> /api/trips/, /api/persons/ | Authenticated SPA reads; pagination changes the response envelope only, not the IDOR membership scope |
| operator -> manage.py cleanup_idempotency_keys | Local/CI/cron-invoked maintenance command; no network input |

## STRIDE Threat Register

| Threat ID | Category | Component | Disposition | Mitigation Plan |
|-----------|----------|-----------|-------------|-----------------|
| T-dgx-01 | Information Disclosure | Paginated trips/persons list | mitigate | Pagination is layered ON TOP of the existing TripScopedQuerysetMixin membership scope — the queryset is filtered before pagination, so page envelopes never leak another user's rows (test_isolation [] -> {results:[]} non-member assertions preserved) |
| T-dgx-02 | Tampering / Denial of Service | cleanup_idempotency_keys deletion | mitigate | Deletion targets ONLY IdempotencyKey rows (FK points key->expense, on_delete=PROTECT, so no cascade to ledger); --dry-run preview before destructive run; test asserts the referenced Expense survives |
| T-dgx-03 | Denial of Service | prod DB connection churn | mitigate | CONN_MAX_AGE=60 (env-overridable) reduces per-request connect storms under load; pooler caveat documented for transaction-mode pgbouncer |
| T-dgx-SC | Tampering | npm/pip installs | accept | NO new dependencies added in this batch (React.lazy/Suspense, useMemo, DRF PageNumberPagination, Django management commands are all stdlib/already-installed); no package-legitimacy gate required |
</threat_model>

<verification>
Full-suite confidence check after all three commits (each task already runs its targeted suites):

```
# Backend — full suite on sqlite-fast default
cd C:/Users/Admin/Desktop/trip-budget-planner
python -m pytest tests/backend -q

# Backend — both import-linter contracts (backend/ on PYTHONPATH per CLAUDE.md)
python -c "import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())"

# Frontend — full vitest run + production build smoke
cd C:/Users/Admin/Desktop/trip-budget-planner/frontend
npm run test
npm run build
```

Migration sanity (no un-generated model changes):
```
cd C:/Users/Admin/Desktop/trip-budget-planner
python backend/manage.py makemigrations --check --dry-run
```
</verification>

<success_criteria>
- TripViewSet + PersonViewSet return a {next,previous,results} envelope (page_size 50); the SPA wrappers parse it via Paginated() and still hand callers TripT[]/PersonT[]; all backend list-shape assertions and the frontend trips/ActiveTripProvider tests pass.
- AuditLogEntry has a committed created_at index migration; makemigrations --check is clean.
- cleanup_idempotency_keys deletes rows older than --days (default 30), supports --dry-run, and provably does not cascade to expenses.
- prod CONN_MAX_AGE is env-driven with a 60s default.
- SessionProvider value is memoized; routes use React.lazy + Suspense with the exported routes contract intact; the smoke test awaits lazy resolution; npm run build succeeds.
- Both import-linter contracts KEPT; no new dependencies; three atomic commits (one per task), local only — never pushed.
</success_criteria>

<output>
Create `.planning/quick/260611-dgx-scalability-hardening-batch-pagination-a/260611-dgx-SUMMARY.md` when done.
</output>
