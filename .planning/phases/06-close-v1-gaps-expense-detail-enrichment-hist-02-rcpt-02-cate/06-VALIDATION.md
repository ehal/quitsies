---
phase: 6
slug: close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate
status: draft
nyquist_compliant: false
wave_0_complete: false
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
| **Quick run command** | Backend (engine): `python -m pytest domain/ -q`. Backend (app): `python -m pytest backend/apps/expenses -q`. Frontend: `npm --prefix frontend run test` |
| **Full suite command** | Backend: `python -m pytest -q` (sqlite-fast default; Postgres-only tests behind `@pytest.mark.postgres` are skipped locally). Frontend: `npm --prefix frontend run test` |
| **Estimated runtime** | Backend ~30–60s (sqlite-fast); Frontend ~20–40s |

**Local-host reality (CLAUDE.md):** Python 3.11.9, PowerShell, run tools via `python -m`. sqlite-fast is the default DB; Postgres JSONB-fidelity tests are `@pytest.mark.postgres` and skipped. No Docker daemon locally. Critical correctness assertions for this phase MUST run unmarked on sqlite-fast (never gate a correctness check behind the postgres marker).

---

## Sampling Rate

- **After every task commit:** Run the relevant quick command (engine change → `python -m pytest domain/ -q`; app change → `python -m pytest backend/apps/expenses -q`; frontend change → `npm --prefix frontend run test`).
- **After every plan wave:** Run the full backend + frontend suites.
- **Before verification:** Full backend suite green (incl. the existing 100% `domain/` coverage gate + both import-linter contracts + AST no-float guard) AND full frontend suite green + `npm run build`.
- **Max feedback latency:** ~60 seconds.

---

## Per-Task Verification Map

> Populated by the planner from `06-RESEARCH.md` § Validation Architecture and the per-PLAN `must_haves`. Each row maps one task to its observable behavior + automated command. Requirement coverage target: HIST-02, RCPT-02, EXP-01, EXP-03 each observable via an automated test.

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| {N}-01-01 | 01 | 1 | HIST-02 | — | engine surfaces food/alcohol components, exact-equality (food+alcohol==total, INV-2) | unit/property | `python -m pytest domain/ -q` | ❌ W0 | ⬜ pending |
| {N}-0x | — | — | RCPT-02 | T-04-11 (IDOR) | detail response carries the ACTIVE receipt; detached → null; auth-gated url | unit | `python -m pytest backend/apps/expenses -q` | ❌ W0 | ⬜ pending |
| {N}-0y | — | — | EXP-01/EXP-03 | list-IDOR (Pitfall 10) | `GET /api/categories/?trip=` returns the trip's categories; `[]` for non-member/missing/foreign trip; read-only 405 on write | unit | `python -m pytest backend/apps/expenses -q` | ❌ W0 | ⬜ pending |
| {N}-0z | — | — | HIST-02/RCPT-02/EXP-03 | — | dto parses the enriched detail; no field-name mismatch; SPA does zero money math | unit | `npm --prefix frontend run test` | ❌ W0 | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] Engine: extend `domain/types.py` `ExpenseBreakdown` test expectations + a Hypothesis property asserting `food_component + alcohol_component == total_minor` (exact-equality, INV-2 style; reuse the `valid_expense_with_components` strategy noted in RESEARCH).
- [ ] Backend app: enriched-detail tests (food/alcohol/participations/payments/alcohol_lines/receipt present; detached receipt → null) + categories-endpoint tests (membership scoping, `[]` for non-member/missing/foreign trip, read-only 405).
- [ ] Frontend: dto-parse test for the widened detail + categories schema (money as `z.string()`); MSW fixture (`tavernaDetail`) enriched to the locked backend shape FIRST, then `BreakdownExtras` + `ReceiptPanel` aligned field-for-field (the Pitfall-1 reconciliation).

*Existing infrastructure (pytest, Hypothesis, Vitest, MSW) covers all phase requirements — no new framework install.*

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| *(none new for this phase)* | — | All Phase-6 behaviors are automatable on sqlite-fast + jsdom/MSW | — |

*The pre-existing Docker/Postgres operational smokes (DEL-01 live compose, jsonb fidelity, media-volume persistence, concurrency, CSRF/400/Intl) remain deferred to a Docker host — they are NOT Phase-6 scope.*

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags (use `vitest run` / `pytest`, never watch)
- [ ] Feedback latency < 60s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
