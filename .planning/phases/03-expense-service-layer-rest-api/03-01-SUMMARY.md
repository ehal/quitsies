---
phase: 03-expense-service-layer-rest-api
plan: 01
subsystem: database
tags: [django, drf, postgres, import-linter, decimal, soft-delete, cursor-pagination, factory-boy]

# Dependency graph
requires:
  - phase: 01-calculation-engine
    provides: "domain/ engine (compute_expense_breakdown, compute_balances, DTOs, DomainValidationError + codes, to_minor/from_minor)"
  - phase: 02-backend-foundation
    provides: "SoftDeleteModel (objects/all_objects), TripScopedQuerysetMixin, IsTripMember, audit disable()/write_audit(), Trip/Person/Membership/Category, cookie-JWT auth, COERCE_DECIMAL_TO_STRING"
provides:
  - "apps.expenses Django app installed + migrating on sqlite-fast"
  - "Five ledger models: Expense, Payment, Participation, AlcoholLine, Settlement (trip-scoped + SoftDeleteModel)"
  - "Category.supports_alcohol (default False) — the engine is_food gate"
  - "Global custom_exception_handler mapping DomainValidationError -> 400 {code, detail}, wired in REST_FRAMEWORK"
  - "LedgerCursorPagination for the history feed"
  - "import-linter single-engine-importer contract (KEPT + proven to catch a violation)"
  - "Five expense factories building engine-valid rows"
affects: [03-02-services, 03-03-expense-api, 03-04-balances-history-reports, 04-receipts, 05-react-web]

# Tech tracking
tech-stack:
  added: []  # zero new packages this phase (uses the existing Phase-2 stack)
  patterns:
    - "Five ledger models follow the trips SoftDeleteModel + trip-FK(PROTECT) + Meta index/CheckConstraint(condition=) template"
    - "Global EXCEPTION_HANDLER maps the engine's typed DomainValidationError.code to 400 wherever it surfaces (service/audit/overlay), superseding the Phase-2 per-serializer catch"
    - "import-linter second contract enforces the single-engine-importer architectural boundary via a wildcard apps.expenses.* source so it auto-covers later-wave views/serializers"
    - "Per-view cursor pagination (LedgerCursorPagination), never a global DEFAULT_PAGINATION_CLASS"

key-files:
  created:
    - backend/apps/expenses/models.py
    - backend/apps/expenses/exceptions.py
    - backend/apps/expenses/pagination.py
    - backend/apps/expenses/admin.py
    - backend/apps/expenses/migrations/0001_initial.py
    - backend/apps/trips/migrations/0002_category_supports_alcohol.py
    - tests/backend/test_expenses_scaffold.py
    - tests/backend/test_importlinter_single_importer.py
  modified:
    - backend/apps/trips/models.py
    - backend/config/settings/base.py
    - .importlinter
    - tests/backend/factories.py
    - tests/backend/test_scaffold.py

key-decisions:
  - "AlcoholLine.qty is DecimalField(decimal_places=4) (litres/count), never integer/float (CC-47b); all money is DecimalField(max_digits=12, decimal_places=2)"
  - "single-engine-importer contract uses a wildcard apps.expenses.* (as_packages=False) forbidding the five engine modules, leaving domain.errors/domain.types unrestricted; the canonical lint command now requires backend/ on PYTHONPATH"
  - "Task-1 scaffold test uses direct Expense.objects.create (not the Task-3 factories) so each task's commit is independently green"

patterns-established:
  - "Ledger model shape: SoftDeleteModel subclass, trip FK on every child row (PROTECT), load-bearing related_names payments/participations/alcohol_lines, Meta CheckConstraint(condition=...) for >=0 money guards"
  - "DomainValidationError -> 400 {code, detail} via a global handler; non-domain errors fall through to DRF default (no stack-trace leak, T-03-01)"
  - "import-linter gate command for this repo: python -c \"import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())\""

requirements-completed: [EXP-01, EXP-03]

# Metrics
duration: 14min
completed: 2026-05-31
---

# Phase 3 Plan 01: Expense Service Layer Foundation Summary

**The apps.expenses app with five soft-deletable trip-scoped ledger models, Category.supports_alcohol gate, a global DomainValidationError->400 {code,detail} handler, a cursor paginator, and a proven import-linter single-engine-importer contract — the Wave-0 prerequisites every later Phase-3 plan assumes exist.**

## Performance

- **Duration:** ~14 min
- **Started:** 2026-05-31T02:19:20+03:00 (Task 1 commit)
- **Completed:** 2026-05-31T02:33:00+03:00
- **Tasks:** 3
- **Files modified:** 16 (8 created, 5 modified, plus 3 package/init files)

## Accomplishments
- **Five ledger models** (`Expense`, `Payment`, `Participation`, `AlcoholLine`, `Settlement`) — all `SoftDeleteModel` subclasses, trip-scoped with `PROTECT` FKs, money as `DecimalField(12,2)` (never float), `AlcoholLine.qty` as `Decimal` (CC-47b), and the load-bearing `related_name`s (`payments`/`participations`/`alcohol_lines`) the Wave-2 service mapper will iterate. Migrations generated and committed; `makemigrations --check` is clean.
- **`Category.supports_alcohol`** (default `False`) added to the trips app — the flag that drives `ExpenseInput.is_food` (the engine's alcohol-path gate); additive migration applies without prompting.
- **Global exception handler** (`custom_exception_handler`) mapping `DomainValidationError.code` -> `400 {code, detail}` wherever it surfaces (service, audit primitive, overlay reconstruction), wired into `REST_FRAMEWORK["EXCEPTION_HANDLER"]`; non-domain errors delegate to the DRF default (no stack-trace leak, T-03-01).
- **`LedgerCursorPagination`** (`ordering=("-date","-id")`, `page_size=50`) for the append-mostly history feed.
- **Second import-linter contract** (`single-engine-importer`) proving only `apps.expenses.services` may import the engine modules — KEPT on the real tree AND proven (by a temporary probe) to break on a stray `from domain.orchestrators import ...`.
- **Five expense factories** building engine-valid rows (empty `overlay_snapshot`, `supports_alcohol` category, Decimal money/qty, child `trip = expense.trip`).

## Task Commits

Each task was committed atomically (local-only, never pushed):

1. **Task 1: Scaffold apps.expenses + ledger models + Category.supports_alcohol + migrations** - `61d1d65` (feat)
2. **Task 2: Global DomainValidationError->400 handler + cursor pagination + settings wiring** - `c7d6e36` (feat)
3. **Task 3: single-engine-importer import-linter contract + violation test + factories** - `57d83bc` (feat)

_Note: TDD tasks 1-2 were committed as single feat commits (model/handler + their tests together) — the test file is shared across tasks and each task's slice was green at its commit._

## Files Created/Modified
- `backend/apps/expenses/models.py` - Expense/Payment/Participation/AlcoholLine/Settlement (trip-scoped, SoftDeleteModel, Decimal money, CheckConstraint money>=0)
- `backend/apps/expenses/exceptions.py` - `custom_exception_handler`: DomainValidationError -> 400 {code,detail}, else DRF default
- `backend/apps/expenses/pagination.py` - `LedgerCursorPagination` (-date,-id; page_size 50)
- `backend/apps/expenses/admin.py` - thin ModelAdmin registrations (inspection only)
- `backend/apps/expenses/apps.py`, `__init__.py`, `migrations/__init__.py` - app package scaffold
- `backend/apps/expenses/migrations/0001_initial.py` - generated CreateModel for the five models + indexes + constraints
- `backend/apps/trips/migrations/0002_category_supports_alcohol.py` - generated AddField(default=False)
- `backend/apps/trips/models.py` - added `Category.supports_alcohol`
- `backend/config/settings/base.py` - `"apps.expenses"` in INSTALLED_APPS; `EXCEPTION_HANDLER` in REST_FRAMEWORK
- `.importlinter` - root the `apps` package; add the `single-engine-importer` forbidden contract
- `tests/backend/factories.py` - five expense factories + CategoryFactory `supports_alcohol=False`
- `tests/backend/test_expenses_scaffold.py` - Task-1 + Task-2 behaviors (10 tests)
- `tests/backend/test_importlinter_single_importer.py` - both-directions gate proof (KEPT + BROKEN-by-probe)
- `tests/backend/test_scaffold.py` - existing gate updated to put backend/ on the child path (regression fix)

## Decisions Made
- **`is_food = category.supports_alcohol`** (A5) — one flag conflates "is a food category" and "alcohol allowed", matching CONTEXT "alcohol allowed only for food-type categories".
- **Wildcard contract source** — `single-engine-importer` uses `source_modules = apps.expenses.*` with `as_packages = False`, so it auto-covers the not-yet-created Wave 3-4 `views`/`serializers` without listing non-existent modules (import-linter errors on a literal missing module, but expands a wildcard against the graph). When Wave 2 adds `apps.expenses.services` with its legitimate engine import, that module must be carved out via `ignore_imports`.
- **Settlement carries `created_by`/`created_at`/`date`** (A7) mirroring Expense — the SETTLE-01 ledger entry shape; `from_payer`/`to_payer` both FK `trips.Person`.
- **Money/constraints** — every money field is `DecimalField(max_digits=12, decimal_places=2)`; `CheckConstraint(condition=models.Q(<field>__gte=0))` (Django 5.1+ `condition=`, not `check=`) on total/amount as the DB-level tamper guard (T-03-02).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] import-linter cannot graph `apps.*` without `backend/` on PYTHONPATH**
- **Found during:** Task 3 (single-engine-importer contract)
- **Issue:** The new contract roots the `apps` package, but `apps` lives under `backend/` and is only importable with `backend/` on `sys.path`. The plan's literal `<verify>` command `python -c "from importlinter.cli import lint_imports; ..."` (no `backend` on path) prints "Could not find package 'apps'" and the linter aborts — the contract is undiscoverable.
- **Fix:** The canonical gate command for this repo now prepends `sys.path.insert(0, 'backend')`: `python -c "import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())"`. Documented in the `.importlinter` header and both test files. This mirrors how pytest's `pythonpath = ["backend"]` and `manage.py` already make `apps.*` importable.
- **Files modified:** .importlinter, tests/backend/test_importlinter_single_importer.py
- **Verification:** `lint_imports()` with backend on path reports BOTH contracts KEPT (57 files analyzed); without it, aborts.
- **Committed in:** 57d83bc (Task 3 commit)

**2. [Rule 1 - Bug] Existing `test_scaffold.py::test_importlinter_domain_purity_kept` broke after the contract change**
- **Found during:** Task 3 (running the full backend suite)
- **Issue:** The Phase-2 gate test ran the bare lint command (no `backend` on path). Once `.importlinter` rooted `apps`, that command failed with "Could not find package 'apps'" — a regression directly caused by this plan's `.importlinter` change.
- **Fix:** Updated the existing test's subprocess snippet to `sys.path.insert(0, 'backend')` (the canonical command changed for the whole project, not just the new contract).
- **Files modified:** tests/backend/test_scaffold.py
- **Verification:** Full `tests/backend` suite green (89 passed).
- **Committed in:** 57d83bc (Task 3 commit)

**3. [Rule 1 - Bug] Scaffold-test subprocess `cwd` pointed at a non-existent `backend/backend`**
- **Found during:** Task 1 (first scaffold-test run)
- **Issue:** `test_migrations_fully_generated` set `cwd=settings.BASE_DIR / "backend"`, but `settings.BASE_DIR` already resolves to `backend/` — so the path was `backend/backend` (NotADirectoryError on Windows).
- **Fix:** Use `cwd=str(settings.BASE_DIR)` (already `backend/`).
- **Files modified:** tests/backend/test_expenses_scaffold.py
- **Verification:** `test_migrations_fully_generated` passes (the subprocess `makemigrations --check` exits 0).
- **Committed in:** 61d1d65 (Task 1 commit)

---

**Total deviations:** 3 auto-fixed (2 bug, 1 blocking)
**Impact on plan:** All three are mechanical path corrections required by the local environment (apps under backend/, BASE_DIR already at backend/). No scope creep; the contract semantics and model/handler design are exactly as planned.

## Issues Encountered
- import-linter's `forbidden` contract requires every **literal** `source_module` to exist in the graph (it errored on `apps.expenses.views`, a Wave-3 file). Resolved by switching the contract to a **wildcard** `apps.expenses.*` source (`as_packages=False`), which expands against the graph and tolerates not-yet-created modules while still future-covering them.

## Known Stubs
None — all five models are concrete and migrating, the handler is wired and proven, the contract is enforced. (The `apps.expenses` `services`/`views`/`serializers`/`urls` modules are intentionally NOT created here — they are Wave 2-4 deliverables, not stubs of this plan.)

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- **Wave 2 (services)** can now build `apps/expenses/services.py` as the sole engine importer against the five models, the `to_minor`/`from_minor` boundary, and the captured `overlay_snapshot` shape. **Action for Wave 2:** when `services.py` adds its engine import, carve it out of the `single-engine-importer` contract via `ignore_imports` (the wildcard `apps.expenses.*` currently includes `services`).
- **Waves 3-4 (API)** have the global exception handler (so service-raised `DomainValidationError` becomes 400 automatically) and `LedgerCursorPagination` ready; the contract auto-covers their new `views`/`serializers`.
- **Carried open concern (unchanged):** the per-expense `overlay_snapshot` JSONB round-trip fidelity needs a `@pytest.mark.postgres` test in a later wave (sqlite-fast covers the pure capture/restore logic).

## Self-Check: PASSED

All 8 claimed key files exist on disk; all 3 task commits (`61d1d65`, `c7d6e36`, `57d83bc`) are in the git log. Full verification: `makemigrations --check` exit 0, import-linter gate exit 0 (both contracts KEPT), `python -m pytest tests/backend` = 89 passed.

---
*Phase: 03-expense-service-layer-rest-api*
*Completed: 2026-05-31*
