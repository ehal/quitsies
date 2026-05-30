---
phase: 01-calculation-domain-engine
plan: 01
subsystem: testing
tags: [python, pytest, hypothesis, import-linter, dataclasses, decimal, ruff, mypy]

# Dependency graph
requires: []
provides:
  - Greenfield repo-root Python project (pyproject.toml, requirements-dev.txt) with pinned dev/test tooling and zero runtime deps
  - Two-part purity contract: import-linter forbidden-Django contract + AST no-float guard (both live and gating)
  - Frozen+slots DTO contract (domain/types.py): ExpenseInput, ParticipationInput, AlcoholLineInput, PaymentInput, PayerOverlay, Edge, AlcoholMode
  - Typed error contract (domain/errors.py): DomainValidationError(code, message) + seven guard-code constants
  - Shared test harness: conftest DTO builders + Hypothesis composite strategies (valid_equal_split, valid_expense, valid_ledger)
  - ENGINE.md documenting placement, version, public API surface, money/purity rules
affects: [calculation-domain-engine, money, split, rollup, netting, persistence, api]

# Tech tracking
tech-stack:
  added: [pytest~=9.0, pytest-cov, hypothesis~=6.155, "coverage[toml]~=7.14", import-linter~=2.11, ruff~=0.15, mypy~=2.1]
  patterns:
    - "Pure domain/ package, import-isolated from Django (one-directional seam enforced by import-linter)"
    - "Frozen @dataclass(frozen=True, slots=True) DTOs with tuple collections (immutable + hashable)"
    - "Integer minor-unit money, opaque scale, no hardcoded ÷100, no binary float anywhere in the money path"
    - "Interface-first: contracts (types/errors) + green gated harness exist before any allocation logic"
    - "Two-part purity guard = import-linter (no Django) + AST walk (no float in money path)"

key-files:
  created:
    - pyproject.toml
    - requirements-dev.txt
    - .importlinter
    - .gitignore
    - ENGINE.md
    - domain/__init__.py
    - domain/types.py
    - domain/errors.py
    - tests/__init__.py
    - tests/domain/__init__.py
    - tests/domain/conftest.py
    - tests/domain/test_purity.py
    - tests/domain/test_scaffold.py
  modified: []

key-decisions:
  - "Engine placed at repo-root domain/ with a single repo-root pyproject.toml; Phase 2 wraps it under backend/ (research A5 / OQ1)"
  - "Develop/test on local Python 3.11.9; target 3.13 in CI/Docker (pure engine has no 3.13-only requirement)"
  - "import-linter forbidden contract requires include_external_packages=True because django/rest_framework are uninstalled external modules"
  - "PayerOverlay stored as tuple-of-pairs (not Mapping) with resolve() defaulting to self — keeps the frozen DTO hashable (research A3)"
  - "ruff + mypy run clean now (recommended-but-optional A6) to lock quality from Wave 0"

patterns-established:
  - "Pattern 1: Frozen DTO seam — all engine inputs are immutable, hashable, typed dataclasses"
  - "Pattern 2: Typed-error-with-stable-code — DomainValidationError(code) maps to HTTP 400 in Phase 3"
  - "Pattern 3: Two-part purity guard runs on every wave merge (lint-imports + pytest test_purity)"
  - "Pattern 4: Hypothesis composite strategies generate bounded valid inputs (order-independent, stable int ids) for INV property tests"

requirements-completed: [CALC-03, CALC-06]

# Metrics
duration: 8min
completed: 2026-05-30
---

# Phase 1 Plan 01: Calculation Domain Engine Scaffold Summary

**Greenfield pure-Python `domain/` package with a live two-part purity contract (import-linter no-Django + AST no-float), frozen DTO + typed-error contracts, and a green Hypothesis-ready pytest harness at 100% domain coverage.**

## Performance

- **Duration:** ~8 min
- **Started:** 2026-05-30T14:03:13Z
- **Completed:** 2026-05-30T14:11:15Z
- **Tasks:** 3 (Task 2 ran as a TDD RED→GREEN cycle)
- **Files modified:** 13 created

## Accomplishments
- Repo-root `pyproject.toml` (zero runtime deps; pytest/coverage `fail_under=100`; ruff + mypy strict) and pinned, slopcheck-approved dev tooling in `requirements-dev.txt`.
- Two-part purity contract live from Wave 0: `.importlinter` forbidden-Django/DRF contract (KEPT) + `tests/domain/test_purity.py` AST guard that fails on any `float(` call / float literal / `float` annotation in `domain/money.py` + `domain/split.py` (skips until those files arrive, with sanity cases proving it fires).
- Frozen, hashable DTO contract (`domain/types.py`) and typed-error contract (`domain/errors.py`, seven guard codes) re-exported from `domain/__init__.py` as the public seam.
- Shared test harness: `conftest.py` plain-Python builders + three Hypothesis composite strategies (`valid_equal_split`, `valid_expense`, `valid_ledger`), proven to generate valid inputs.
- `ENGINE.md` records the repo-root placement + Phase-2 wrap path, the 3.11-dev/3.13-target decision, the public API surface, and the money/purity rules.

## Task Commits

Each task was committed atomically:

1. **Task 1: Project scaffold + dependency install + purity contracts** - `c380654` (chore)
2. **Task 2: Frozen DTO + typed error contract (TDD)** - `7387cc8` (test, RED) → `00221b0` (feat, GREEN)
3. **Task 3: Test builders, Hypothesis strategies, AST purity guard** - `010c031` (test)
4. **Scaffold polish (docstring float-substring removal)** - `794c566` (docs)

_Note: Task 2 is a TDD task — RED (failing scaffold test) then GREEN (DTO/error implementation)._

## Files Created/Modified
- `pyproject.toml` - Project metadata, pytest/coverage(100%)/ruff/mypy config; zero runtime deps
- `requirements-dev.txt` - 7 pinned dev/test packages (pytest, pytest-cov, hypothesis, coverage, import-linter, ruff, mypy); no runtime deps
- `.importlinter` - `forbidden` contract: `domain` may not import `django`/`rest_framework` (`include_external_packages=True`)
- `.gitignore` - Standard Python/test/coverage/type-check artifact ignores
- `ENGINE.md` - Placement, version, public API surface, integer-minor-unit + no-float/no-Django rules
- `domain/__init__.py` - Public API seam; re-exports DTOs + error type and `__all__`
- `domain/types.py` - Frozen+slots DTOs + `AlcoholMode`; `PayerOverlay.resolve` defaults to self
- `domain/errors.py` - `DomainValidationError(code, message)` + seven guard-code constants
- `tests/__init__.py`, `tests/domain/__init__.py` - Package markers
- `tests/domain/conftest.py` - DTO builders + Hypothesis composite strategies
- `tests/domain/test_purity.py` - AST no-float guard (with sanity cases) over the money path
- `tests/domain/test_scaffold.py` - DTO/error behavior assertions (frozen, hashable, resolve, codes)

## Decisions Made
- **Repo-root `domain/` placement** (research A5/OQ1): single repo-root `pyproject.toml` now; Phase 2 wraps under `backend/`. Documented in ENGINE.md.
- **Develop on 3.11, target 3.13**: pure engine uses only 3.11+ stdlib features; all tooling supports 3.10–3.14.
- **Tooling invoked as Python modules**: the `lint-imports`/`pytest` console scripts are not on PATH on this machine, so import-linter is run via `python -c "from importlinter.cli import lint_imports; sys.exit(lint_imports())"` and pytest via `python -m pytest` (per the sequential-executor environment constraints).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] import-linter contract needed `include_external_packages=True`**
- **Found during:** Task 1 (purity contract verification)
- **Issue:** `lint_imports` failed: "top level configuration must have include_external_packages=True when there are external forbidden modules" — `django`/`rest_framework` are not installed (external) in this pure-engine project, so the forbidden contract could not run without graphing external packages.
- **Fix:** Added `include_external_packages = True` to the `[importlinter]` section of `.importlinter`.
- **Files modified:** `.importlinter`
- **Verification:** `lint_imports()` now exits 0 — "domain purity KEPT; 1 kept, 0 broken".
- **Committed in:** `c380654` (Task 1 commit)

**2. [Rule 2 - Missing Critical] Added `.gitignore` for Python/test artifacts**
- **Found during:** Task 1 (pre-commit staging)
- **Issue:** No `.gitignore` existed; a clean greenfield Python repo must not commit `__pycache__/`, `.pytest_cache/`, `.hypothesis/`, coverage, mypy/ruff caches, or venvs.
- **Fix:** Created `.gitignore` covering standard Python bytecode, test/coverage/type-check artifacts, packaging, virtualenvs, and OS noise.
- **Files modified:** `.gitignore`
- **Verification:** `git status` shows no generated artifacts staged; only source committed.
- **Committed in:** `c380654` (Task 1 commit)

**3. [Rule 1 - Quality] ruff lint + `float`-substring acceptance-criteria cleanup**
- **Found during:** Task 2 and Task 3
- **Issue:** (a) Acceptance criteria require `grep -nE 'float' domain/types.py` and `grep -ci django requirements-dev.txt` to return zero — documentation prose contained the literal substrings (`float`, `Django`) even though no actual float type/Django dep existed. (b) ruff flagged import-sort (I001) on three files and `zip()` without `strict=` (B905) in conftest.
- **Fix:** Reworded the comments/docstrings to avoid the literal substrings (preserving meaning); ran `ruff --fix` for import sorting; added `strict=True` to the `zip()`. The authoritative no-float check remains the AST guard in `test_purity.py`.
- **Files modified:** `domain/types.py`, `domain/__init__.py`, `requirements-dev.txt`, `tests/domain/conftest.py`, `tests/domain/test_scaffold.py`
- **Verification:** `grep` checks return 0; `ruff check domain tests` → "All checks passed!"; `mypy` → "no issues found in 3 source files"; full suite green.
- **Committed in:** `00221b0`, `010c031`, `794c566`

---

**Total deviations:** 3 auto-fixed (1 blocking, 1 missing-critical, 1 quality)
**Impact on plan:** All auto-fixes were necessary to make the purity contract run, keep the repo clean, and satisfy the literal acceptance criteria + quality gates. No scope creep — no calculation logic was added (correctly deferred to Waves 1-2).

## Issues Encountered
- The `lint-imports`, `pytest`, and `coverage` console scripts install to a Scripts dir not on PATH (Windows Store Python). Resolved by invoking everything via the Python module interface (`python -m pytest`, `python -c "...lint_imports..."`), as anticipated by the execution environment note.

## Known Stubs (intentional, by design)
- `domain/money.py` and `domain/split.py` do **not** exist yet — they arrive in Waves 1-2. The AST purity guard `test_money_path_has_no_float` therefore **skips** for both files (2 skipped tests) and becomes enforcing automatically the moment those files land. This is the interface-first plan intent, not an incomplete deliverable: the guard is present and proven (sanity cases assert it fires on float and passes on clean Decimal source). No stub flows to any UI or output.
- The public-API re-exports of the orchestrators (`apply_rounding`, `split_expense`, `roll_up_to_payers`, `net_balances`, `compute_expense_breakdown`, `compute_balances`) are documented in ENGINE.md but intentionally not yet implemented (Waves 1-4).

## Verification Results
- `python -m pytest tests/domain --cov=domain --cov-fail-under=100`: 27 passed, 2 skipped; **100.00% domain coverage** (54 stmts, 4 branches, 0 missed).
- import-linter: `domain purity KEPT` — 1 kept, 0 broken.
- `ruff check domain tests`: All checks passed. `mypy`: no issues in 3 source files.
- No `float` substring in any `domain/` source file; no `import django`/`rest_framework` anywhere under `domain/`.

## Next Phase Readiness
- Wave 1 (`money.py`, `apply_rounding`) can build directly against the DTO/error contracts; the AST float-guard will activate automatically on the new `money.py`.
- Hypothesis strategies (`valid_equal_split`, `valid_expense`, `valid_ledger`) are ready to feed the INV-1..INV-8 property tests in Wave 4.
- 100% coverage gate is armed — Wave 1 must add tests for any new domain code or the gate fails.

## Self-Check: PASSED

All 14 declared files exist on disk; all 5 task commits (`c380654`, `7387cc8`, `00221b0`, `010c031`, `794c566`) exist in git history.

---
*Phase: 01-calculation-domain-engine*
*Completed: 2026-05-30*
