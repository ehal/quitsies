---
phase: 6
slug: close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate
status: planned
nyquist_compliant: true
wave_0_complete: true
created: 2026-05-31
---

# Phase 6 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.
> Source of behaviors: `06-RESEARCH.md` § Validation Architecture (L478+).

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | Backend: pytest 9.x + pytest-django + Hypothesis (property tests for the engine). Frontend: Vitest + Testing Library + MSW. |
| **Config file** | Backend: `backend/pytest.ini` / `pyproject.toml`. Frontend: `frontend/vitest.config.ts`. |
| **Quick run command** | Backend (engine): `python -m pytest tests/domain -q`. Backend (app): `python -m pytest tests/backend -q`. Frontend: `npm --prefix frontend run test` |
| **Full suite command** | Backend: `python -m pytest -q` (sqlite-fast default; Postgres-only tests behind `@pytest.mark.postgres` are skipped locally). Frontend: `npm --prefix frontend run test` |
| **Estimated runtime** | Backend ~30–60s (sqlite-fast); Frontend ~20–40s |

**Local-host reality (CLAUDE.md):** Python 3.11.9, PowerShell, run tools via `python -m`. sqlite-fast is the default DB; Postgres JSONB-fidelity tests are `@pytest.mark.postgres` and skipped. No Docker daemon locally. Critical correctness assertions for this phase MUST run unmarked on sqlite-fast (never gate a correctness check behind the postgres marker).

---

## Sampling Rate

- **After every task commit:** Run the relevant quick command (engine change → `python -m pytest tests/domain -q`; app change → `python -m pytest tests/backend -q`; frontend change → `npm --prefix frontend run test`).
- **After every plan wave:** Run the full backend + frontend suites.
- **Before verification:** Full backend suite green (incl. the existing 100% `domain/` coverage gate + both import-linter contracts + AST no-float guard) AND full frontend suite green + `npm run build`.
- **Max feedback latency:** ~60 seconds.

---

## Per-Task Verification Map

> Each row maps one task to its observable behavior + automated command. Requirement coverage target: HIST-02, RCPT-02, EXP-01, EXP-03 each observable via an automated test. Task IDs are `{phase}-{plan}-{task}`.

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| 06-01-02 | 01 | 1 | HIST-02 | T-06-02 | engine surfaces food/alcohol components, exact-equality (food+alcohol==total, INV-2); 100% domain coverage held | unit/property | `python -m pytest tests/domain --cov -q` | ❌ W0 (in-plan) | ⬜ pending |
| 06-03-01 | 03 | 1 | EXP-01/EXP-03 | T-06-03 (list-IDOR) | `CategoryViewSet` read-only + ?trip= AND membership scoped; import-linter KEPT | unit/lint | `python -c "import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())"` | ❌ W0 (in-plan) | ⬜ pending |
| 06-03-02 | 03 | 1 | EXP-01/EXP-03 | T-06-03/04/05 | `GET /api/categories/?trip=` returns the trip's categories; `[]` for non-member/missing/foreign trip; write→405; unauth→401 | endpoint/IDOR | `python -m pytest tests/backend/test_categories_api.py -q` | ❌ W0 (in-plan) | ⬜ pending |
| 06-02-02 | 02 | 2 | HIST-02/RCPT-02 | T-06-08/09 | detail carries components (strings) + participations/payments/alcohol_lines rows + ACTIVE receipt; null at create, present after attach, null after detach; auth-gated url | unit (service) | `python -m pytest tests/backend/test_expenses_services.py -q` | ❌ W0 (in-plan) | ⬜ pending |
| 06-04-01 | 04 | 3 | HIST-02/RCPT-02/EXP-03 | T-06-12/13 | dto parses the enriched ExpenseDetail + Category[]; number-money fails parse; no field-name mismatch; money is z.string() | unit (dto) | `npm --prefix frontend run test -- dto` | ❌ W0 (in-plan) | ⬜ pending |
| 06-04-02 | 04 | 3 | HIST-02/RCPT-02 | T-06-13/14 | detail shows food/alcohol components + кто ел/пил/платил (from rows, Pitfall-5-safe) + real receipt thumbnail; zero client money math | component (RTL+MSW) | `npm --prefix frontend run test -- ExpenseDetailPage` | ⚠️ exists, align | ⬜ pending |
| 06-04-03 | 04 | 3 | EXP-01/EXP-03 | T-06-15 | AddExpensePage resolves real per-trip ids via listCategories; detail+history show real names (no «Категория #id») | component | `npm --prefix frontend run test -- AddExpensePage HistoryPage ExpenseDetailPage` | ⚠️ exists, extend | ⬜ pending |
| 06-05-01 | 05 | 4 | HIST-02/RCPT-02/EXP-01/EXP-03 | T-06-16 | REQUIREMENTS.md traceability records Phase-6 closure; MEMBER-02 stays Partial; 40-total intact | docs gate | `grep -q "Phase 6" .planning/REQUIREMENTS.md && grep -q "Partial" .planning/REQUIREMENTS.md` | ✅ exists | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*
*Wave-0 note: this surgical additive phase has no separate Wave-0 plan; each code plan creates its own failing test first (TDD-style) as a plan task per the Nyquist contract — the engine property (06-01 Task 2), the categories endpoint tests (06-03 Task 2), the enriched-detail service test (06-02 Task 2), and the dto parse test (06-04 Task 1) are the executable specs. Every code task carries `tdd="true"` + a `<behavior>` block so the test expectation is explicit before implementation.*

---

## Wave 0 Requirements

- [x] Engine: extend `domain/types.py` `ExpenseBreakdown` + a Hypothesis property asserting `food_component + alcohol_component == total_minor` (exact-equality, INV-2 style; reuse the `valid_expense_with_components` strategy). → Plan 06-01 Task 2.
- [x] Backend app: enriched-detail tests (food/alcohol/participations/payments/alcohol_lines/receipt present; detached receipt → null) → Plan 06-02 Task 2; categories-endpoint tests (membership scoping, `[]` for non-member/missing/foreign trip, read-only 405) → Plan 06-03 Task 2.
- [x] Frontend: dto-parse test for the widened detail + categories schema (money as `z.string()`) → Plan 06-04 Task 1; MSW fixture (`tavernaDetail`) enriched to the locked backend shape FIRST, then `BreakdownExtras` + `ReceiptPanel` aligned field-for-field (the Pitfall-1 reconciliation) → Plan 06-04 Task 2.

*Existing infrastructure (pytest, Hypothesis, Vitest, MSW) covers all phase requirements — no new framework install.*

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| *(none new for this phase)* | — | All Phase-6 behaviors are automatable on sqlite-fast + jsdom/MSW | — |

*The pre-existing Docker/Postgres operational smokes (DEL-01 live compose, jsonb fidelity, media-volume persistence, concurrency, CSRF/400/Intl) remain deferred to a Docker host — they are NOT Phase-6 scope.*

---

## Validation Sign-Off

- [x] All tasks have `<automated>` verify or Wave 0 dependencies
- [x] Sampling continuity: no 3 consecutive tasks without automated verify
- [x] Wave 0 covers all MISSING references (each code plan's first-test task)
- [x] No watch-mode flags (use `vitest run` / `pytest`, never watch)
- [x] Feedback latency < 60s
- [x] `nyquist_compliant: true` set in frontmatter

**Approval:** planned (per-task map populated from the five PLAN.md files)
