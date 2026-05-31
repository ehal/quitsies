---
phase: 3
slug: expense-service-layer-rest-api
status: planned
nyquist_compliant: true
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
> (CC-09/11/17/23/25/26/34/38/51/52/53/67/70/71) surfaces as a concrete `-k` test — as an
> API/service 400-rejection or a recomputed-balance assertion — and every phase REQ-ID
> (TRIP-02, MEMBER-02, EXP-01/03/04, FOOD-01/02/03/04, PAY-01/02, SETTLE-01/02, AUDIT-01/02,
> RPT-01/02) maps to at least one automated command.

| Task ID | Plan | Wave | Requirement / CC | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| P01-T1 | 03-01 | 1 | EXP-01, EXP-03 | T-03-02 | Ledger models trip-scoped + soft-deletable; money DecimalField (no float); Category.supports_alcohol gate | scaffold | `python -m pytest tests/backend/test_expenses_scaffold.py -q` | ❌→Wave0 | ⬜ pending |
| P01-T2 | 03-01 | 1 | (foundation) | T-03-01 | DomainValidationError→400 {code,detail}; no stack-trace leak; cursor paginator | unit | `python -m pytest tests/backend/test_expenses_scaffold.py -k "handler or pagination" -q` | ❌→Wave0 | ⬜ pending |
| P01-T3 | 03-01 | 1 | (foundation) | T-03-03 | only apps.expenses.services imports the engine (import-linter contract, violation proven) | gate | `python -c "from importlinter.cli import lint_imports; import sys; sys.exit(lint_imports())"` + `python -m pytest tests/backend/test_importlinter_single_importer.py -q` | ❌→Wave0 | ⬜ pending |
| P02-T1 | 03-02 | 2 | EXP-01, FOOD-01/02/03/04, PAY-01/02, CC-23, CC-38 | T-03-05, T-03-09, T-03-10 | Atomic composite create; engine validates arithmetic (rollback on reject); overlay snapshot frozen (CC-23); money as string (CC-38) | service | `python -m pytest tests/backend/test_expenses_services.py -k "composite_create or overlay_snapshot_frozen or payments_mismatch" -q` | ❌→Wave0 | ⬜ pending |
| P02-T2 | 03-02 | 2 | EXP-04, AUDIT-01/02, SETTLE-01, CC-25/26/67/70/71 | T-03-06, T-03-07 | edit audited (CC-26); soft-delete contributes 0 + re-opens pair (CC-25/67); restore enable-audit; re-disable guard (CC-71); A2 settlement sign | service | `python -m pytest tests/backend/test_expenses_services.py tests/backend/test_settlement_sign.py -k "edit_audited or softdelete_reopens or re_disable or settlement" -q` | ❌→Wave0 | ⬜ pending |
| P02-T3 | 03-02 | 2 | (Idempotency) | T-03-08 | Idempotency-Key replay → same expense within (trip,key); no cross-trip leak | service | `python -m pytest tests/backend/test_expenses_services.py -k idempotency -q` | ❌→Wave0 | ⬜ pending |
| P03-T1 | 03-03 | 3 | EXP-01/03, FOOD-03 | T-03-12, T-03-13 | Flat composite serializer; same-trip id guard (CR-01); alcohol coherence; explicit fields + read-only server-set | unit | `python -m pytest tests/backend/test_expenses_api.py -k serializer -q` | ❌→Wave0 | ⬜ pending |
| P03-T2 | 03-03 | 3 | EXP-01/04, AUDIT-01/02, MEMBER-02, HIST (Phase-3 API) | T-03-11, T-03-15 | Composite POST→service; cursor history (active+disabled flagged); breakdown detail; edit/disable/restore + 409; any member adds/edits | API | `python -m pytest tests/backend/test_expenses_api.py -k "composite_create or history_cursor or breakdown_detail or edit_disable_restore or member_can_add" -q` | ❌→Wave0 | ⬜ pending |
| P03-T3 | 03-03 | 3 | CC-09/11/17/34/51/52/53, CC-38, AUTH-04 (IDOR) | T-03-11, T-03-12, T-03-14 | Every engine rejection→400 {code} (PAYMENTS_SUM_MISMATCH/ALCOHOL_REQUIRES_DRINKER/NO_PARTICIPANTS/NEGATIVE_TOTAL/ALCOHOL_LINE_INVALID/AMBIGUOUS_MULTI_PAYER_NETTING); money-is-string; idempotency replay; IDOR + cross-trip-ref 400 | API | `python -m pytest tests/backend/test_expenses_api.py tests/backend/test_expenses_idor.py -q` | ❌→Wave0 | ⬜ pending |
| P04-T1 | 03-04 | 4 | SETTLE-01/02 | T-03-17, T-03-18, T-03-19 | Settlement create/history/soft-delete via API; reduces the edge end-to-end; balances recompute-on-read; settlement IDOR + same-trip refs | API | `python -m pytest tests/backend/test_settlements_api.py -q` | ❌→Wave0 | ⬜ pending |
| P04-T2 | 03-04 | 4 | RPT-01, RPT-02 + overlay jsonb fidelity (EXP-01/AUDIT-01) | T-03-17, T-03-22 | Spend-by-category + by-payer from active ledger (disabled excluded); reports IDOR; overlay round-trip unmarked + jsonb fidelity postgres-marked | API + postgres | `python -m pytest tests/backend/test_balances_reports_api.py -q` (+ `python -m pytest -m postgres` in Docker) | ❌→Wave0 | ⬜ pending |
| P04-T3 | 03-04 | 4 | TRIP-02, MEMBER-02 | T-03-20, T-03-21 | Guided setup: trip+persons+overlay+currency+default categories atomic; validate_overlay reused (chain→400 rollback); invited user gets Membership | API | `python -m pytest tests/backend/test_trip_setup_api.py -q` | ❌→Wave0 | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

**CC-ID coverage (all 14 required):** CC-09 (P03-T3 no_participants) · CC-11 (P03-T3 alcohol_no_drinker) · CC-17 (P03-T3 payments_mismatch) · CC-23 (P02-T1 overlay_snapshot_frozen) · CC-25 (P02-T2 softdelete_reopens / P03-T2 disabled_visible) · CC-26 (P02-T2 edit_audited) · CC-34 (P03-T3 no_participants) · CC-38 (P02-T1 + P03-T3 money_is_string) · CC-51/52/53 (P03-T3 payments_mismatch variants + PAYMENT_AMOUNT_NOT_POSITIVE) · CC-67 (P02-T2 softdelete_reopens) · CC-70 (P02-T2 edit/restore round-trip) · CC-71 (P02-T2 re_disable → 409).

**REQ-ID coverage (all 17):** TRIP-02 (P04-T3) · MEMBER-02 (P03-T2 any-member-edit + P04-T3 invite/add) · EXP-01 (P01-T1/P02-T1/P03) · EXP-03 (P01-T1/P03-T1) · EXP-04 (P02-T2/P03-T2) · FOOD-01/02/03/04 (P02-T1 mapper/P03 composite) · PAY-01/02 (P02-T1/P03-T3) · SETTLE-01/02 (P02-T2 fold/P04-T1 API) · AUDIT-01/02 (P02-T2/P03-T2) · RPT-01/02 (P04-T2).

---

## Wave 0 Requirements

> Wave 0 == Plan 03-01 (the foundation plan; all other plans depend on it). "Wave 0" here is the
> dependency-zero foundation, executed first as plan 03-01 (wave 1 in frontmatter numbering).

- [ ] `backend/apps/expenses/` app scaffold + registered in INSTALLED_APPS (03-01 T1)
- [ ] DRF global `EXCEPTION_HANDLER` mapping `domain.DomainValidationError` → HTTP 400 `{code, detail}` (net-new — no existing handler) (03-01 T2)
- [ ] `LedgerCursorPagination` cursor paginator for the history feed (03-01 T2)
- [ ] import-linter contract: only `apps.expenses.services` imports `domain.{split,rollup,orchestrators,netting,money}` (leave `domain.errors`/`domain.types` shared) + a test proving it catches a violation (03-01 T3)
- [ ] `tests/backend/factories.py` extended with Expense/Payment/Participation/AlcoholLine/Settlement factories (03-01 T3)
- [ ] `tests/backend/conftest.py` shared fixtures reused (no change needed — `authenticated_client`/`api_client`/`user` already present)

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Postgres JSONB fidelity for `overlay_snapshot` + CHECK constraints | EXP-01, AUDIT-01 | Postgres daemon not running locally; behavior asserted on sqlite-fast, JSONB/constraint fidelity deferred | Run `@pytest.mark.postgres` suite (`tests/backend/test_overlay_snapshot_jsonb.py`) against a real Postgres 16 (Docker) before milestone close — `python -m pytest -m postgres` |
| Full Docker Compose smoke (web + Postgres up, migrations apply, endpoints reachable) | DEL-01 (inherited) | Docker daemon not running locally; `docker compose config` validates, live up cannot run here | Bring the stack up in an environment with Docker; tracked in the existing `02-HUMAN-UAT.md` deferred-manual list |

*All other phase behaviors have automated sqlite-fast verification (CC-rejections + balance correctness are NEVER gated behind `@pytest.mark.postgres` — CLAUDE.md rule).*

---

## Validation Sign-Off

- [x] All tasks have `<automated>` verify or Wave 0 dependencies
- [x] Sampling continuity: no 3 consecutive tasks without automated verify
- [x] Wave 0 covers all MISSING references (exception handler, import-linter contract, factories, models, pagination — all in 03-01)
- [x] No watch-mode flags
- [x] Feedback latency < 60s (sqlite-fast; postgres-marked deferred)
- [x] `nyquist_compliant: true` set in frontmatter

**Approval:** planned (all 14 CC-IDs + 17 REQ-IDs mapped to automated commands; postgres-only JSONB fidelity deferred per CLAUDE.md/Phase-2 precedent).
