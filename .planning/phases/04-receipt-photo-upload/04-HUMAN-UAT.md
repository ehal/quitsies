---
status: partial
phase: 04-receipt-photo-upload
source: [04-VERIFICATION.md]
started: 2026-05-31T13:29:03Z
updated: 2026-05-31T13:29:03Z
---

## Current Test

[awaiting human testing]

## Tests

### 1. Docker receipt-media volume persists across `docker compose down/up`
expected: With the new named `media` volume mounted at `/app/backend/media`, a receipt uploaded via `POST /api/expenses/{id}/receipts/` survives a full `docker compose down` followed by `docker compose up` and is still retrievable via `GET /api/receipts/{id}/`. (Docker daemon absent on the dev host — `docker compose config` validates the file, but live up/down could not be run locally.)
result: [pending]

### 2. CR-01 — orphaned-file cleanup confirmed on the Postgres target
expected: On the Postgres production backend, if `attach_receipt` raises after the file write but before commit, the `@transaction.atomic` rollback leaves NO orphaned file on storage (the `except` branch calls `storage.delete(stored_name)`). Verified RED-then-GREEN against sqlite via direct-service monkeypatch; confirm the same holds against Postgres where the real transaction boundary applies.
result: [pending]

### 3. WR-05 — `select_for_update` detach guard is atomic on Postgres
expected: On Postgres, two concurrent `DELETE /api/receipts/{id}/` requests cannot both pass the check-then-act guard — the `all_objects.select_for_update().get(...)` row lock serialises them so exactly one disable + one audit row is written (the second returns the 409/`ALREADY_DISABLED` conflict). `select_for_update` is a no-op on the sqlite-fast test backend, so the race protection only manifests on Postgres.
result: [pending]

## Summary

total: 3
passed: 0
issues: 0
pending: 3
skipped: 0
blocked: 0

## Gaps
