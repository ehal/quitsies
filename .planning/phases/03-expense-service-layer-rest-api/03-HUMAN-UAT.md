---
status: partial
phase: 03-expense-service-layer-rest-api
source: [03-VERIFICATION.md]
started: 2026-05-31T00:00:00Z
updated: 2026-05-31T00:00:00Z
---

## Current Test

[awaiting human testing — requires Docker + Postgres, unavailable on the local Windows host per CLAUDE.md]

## Tests

### 1. Postgres JSONB round-trip fidelity for `overlay_snapshot`
expected: `python -m pytest tests/backend/test_overlay_snapshot_jsonb.py -v` (with Docker/Postgres 16 up) — `test_overlay_snapshot_jsonb_round_trip` passes: the stored `Expense.overlay_snapshot` array-of-`[person_id, payer_id]`-pairs round-trips through Postgres `jsonb` byte-faithfully; all ids stay ints (no jsonb int→string key coercion, Pitfall 6). NOTE: the pure-logic round-trip is already covered UNMARKED in `test_balances_reports_api.py` and passes on sqlite-fast — only the DB-wire fidelity path is deferred.
result: [pending]

### 2. Docker Compose end-to-end smoke against real Postgres 16
expected: `docker compose up` brings up web + Postgres 16; migrations apply cleanly; `POST /api/trips/setup/` → `POST /api/expenses/` (composite) → `GET /api/trips/{id}/balances/` via curl all return 201/200 with money as decimal strings and no 500s; Postgres CHECK constraints + jsonb columns behave as on sqlite-fast.
result: [pending]

## Summary

total: 2
passed: 0
issues: 0
pending: 2
skipped: 0
blocked: 0

## Gaps

None — both items are infrastructure-smoke deferrals (Docker/Postgres not available locally), not correctness gaps. All 5 success criteria and all 17 requirements are verified green on sqlite-fast (170/170 backend tests, import-linter 2 contracts KEPT). Carry forward to the same deferred-UAT bucket as Phase 2's `02-HUMAN-UAT.md` docker smoke.
