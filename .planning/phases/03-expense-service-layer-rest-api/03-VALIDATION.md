---
phase: 3
slug: expense-service-layer-rest-api
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-05-31
---

# Phase 3 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.
> Detailed requirement→corner-case→test map lives in `03-RESEARCH.md` § Validation Architecture.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | pytest 9.x + pytest-django 4.12 (existing) |
| **Config file** | `pyproject.toml` (`[tool.pytest.ini_options]`, `DJANGO_SETTINGS_MODULE=config.settings.dev`, `pythonpath=["backend"]`) |
| **Quick run command** | `python -m pytest tests/backend -q` |
| **Full suite command** | `python -m pytest -q` |
| **Estimated runtime** | ~30–60 seconds (sqlite-fast default; Postgres/JSONB tests behind `@pytest.mark.postgres`, skipped locally) |

---

## Sampling Rate

- **After every task commit:** Run `python -m pytest tests/backend -q`
- **After every plan wave:** Run `python -m pytest -q` (backend + domain — guards against domain-purity / regression breakage)
- **Before `/gsd-verify-work`:** Full suite must be green
- **Max feedback latency:** ~60 seconds

---

## Per-Task Verification Map

> Filled by gsd-planner from `03-RESEARCH.md` § Validation Architecture. Every corner-case ID
> (CC-09/11/17/23/25/26/34/38/51/52/53/67/70/71) must surface as a concrete `-k` test — as an
> API/service 400-rejection or a recomputed-balance assertion — and every phase REQ-ID
> (TRIP-02, MEMBER-02, EXP-01/03/04, FOOD-01/02/03/04, PAY-01/02, SETTLE-01/02, AUDIT-01/02,
> RPT-01/02) must map to at least one automated command.

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| _(planner to populate)_ | | | | | | | | | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] `backend/apps/expenses/` app scaffold + registered in INSTALLED_APPS
- [ ] DRF global `EXCEPTION_HANDLER` mapping `domain.DomainValidationError` → HTTP 400 `{code, detail}` (net-new — no existing handler)
- [ ] import-linter contract: only `apps.expenses.services` imports `domain.{split,rollup,orchestrators,netting,money}` (leave `domain.errors`/`domain.types` shared) + a test proving it catches a violation
- [ ] `tests/backend/factories.py` extended with Expense/Payment/Participation/AlcoholLine/Settlement factories
- [ ] `tests/backend/conftest.py` shared fixtures reused

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Postgres JSONB fidelity for `overlay_snapshot` + CHECK constraints | EXP-01, AUDIT-01 | Postgres daemon not running locally; behavior asserted on sqlite-fast, JSONB/constraint fidelity deferred | Run `@pytest.mark.postgres` suite against a real Postgres 16 (Docker) before milestone close |

*All other phase behaviors have automated sqlite-fast verification.*

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 60s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
