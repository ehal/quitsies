# Scalability Audit — 2026-06-11

**Scope:** full backend (Django 5.2 / DRF / Postgres) + frontend (React 19 / Vite / TanStack
Query) review for bottlenecks on the path from the 6-user MVP to a public product.
**Method:** two parallel code-reading audits (backend, frontend) + live UX walkthrough of the
running stack; findings verified against source before fixing.
**Outcome:** 6 fixes applied the same day (quick task `260611-dgx`), the rest deferred with
explicit triggers and folded into the product roadmap (`docs/PRODUCT-ROADMAP.md`).

## Verdict

The codebase is in very good shape for its stage: atomic service writes with
`select_for_update`, frozen overlay snapshots (CC-23), cursor pagination on the ledger,
correct `select_related`/`prefetch_related` on the hot balance/report paths, indexed trip
FKs, no client money math, no float anywhere in the money path. Nothing blocks a
100-user public beta. The findings below are about *when* each remaining seam bites.

## Findings and disposition

| # | Finding | Severity | Bites at | Disposition |
|---|---------|----------|----------|-------------|
| 1 | `GET /api/trips/` and `/api/persons/` unpaginated (full table loads per user/trip) | MED | 100+ trips per user / large rosters | **FIXED** `4972aed` |
| 2 | `AuditLogEntry` had no `created_at` index — time-range queries full-scan | MED | 100k+ audit rows | **FIXED** `e173c59` |
| 3 | `IdempotencyKey` table grows unboundedly (no cleanup path) | HIGH | 500k+ rows (backup/migration bloat) | **CLOSED** 2026-08-20 — the `gc` service in `docker-compose.prod.yml` runs the command daily, and `created_at` is now indexed (migration `0006`). |
| 4 | `CONN_MAX_AGE` unset in prod (new DB connection per request) | MED | any sustained prod traffic | **FIXED** `e173c59` |
| 5 | `SessionProvider` context value not memoized (re-renders all subscribers) | LOW | 10+ subscribers | **FIXED** `68f6932` |
| 6 | Eager route imports — monolithic JS bundle, login visitor downloads all 9 screens | MED | public launch (mobile first paint) | **FIXED** `68f6932` (React.lazy per screen; Vite still builds all chunks so the full-app build smoke is preserved) |
| 7 | `compute_trip_balances` recomputes the full active ledger on every read (4 queries + N engine folds) — and is embedded in every expense-create response | HIGH (by design) | ~1 000 expenses/trip | **DEFERRED** — recompute-on-read is the v1 correctness design (CC-67/CC-25). Trigger: p95 balance read > 300 ms or 1k-expense trips. Fix: per-trip materialized balance row or short-TTL Redis cache, invalidated in the same transaction as ledger writes. |
| 8 | Frontend drains ALL settlement pages client-side for the History merge (`listSettlements` while-loop) | HIGH | 100+ settlements/trip | **DEFERRED** — needs a server-side merged-ledger feed or settlement windowing; UX-coupled, scheduled in roadmap (v1.1). |
| 9 | No list virtualization (History/Balances render every row) | MED | 200+ visible rows | **DEFERRED** — cursor "load more" already caps page size; virtualize only if 1k-row trips materialize. |
| 10 | `AuditLogEntry` unbounded growth (append-only by design) | MED | millions of rows | **DEFERRED** — partition by `created_at` (pg_partman) + cold archival; trigger: table > a few GB. |
| 11 | Receipt sanitize pipeline holds ~3× image bytes in RAM per upload (PIL verify+decode+re-encode) | MED | 100s of concurrent uploads | **DEFERRED** — bound by the 10 MB cap and worker count for now; offload to a task queue (Celery) or external image service when uploads grow. |
| 12 | No slow-query logging / APM in prod settings | LOW | first real incident | **CLOSED** 2026-08-20 — optional Sentry (`config/observability.py`) + Postgres `log_min_duration_statement` (500 ms, env-tunable) on the `db` service. Django-side query logging is impossible with `DEBUG=False`, hence the server-side knob. |
| 13 | Implicit-only FK indexes on `Payment.payer` / `Participation.person` / `Settlement.from_payer/to_payer` | LOW | per-person aggregation endpoints (none yet) | **ACCEPTED** — Django/PG auto-index FKs; revisit if reverse-lookup endpoints appear. |

## Applied fixes (quick task 260611-dgx)

| Commit | Content |
|--------|---------|
| `4972aed` | `TripListPagination` (PageNumber, page_size 50, max 200, deterministic `id` ordering) on `TripViewSet`+`PersonViewSet`; frontend `listTrips`/`listPersons` parse the `Paginated()` envelope (return type unchanged); backend tests + MSW handlers updated. |
| `e173c59` | `idx_audit_created_at` (migration `audit.0002`); `manage.py cleanup_idempotency_keys --days N [--dry-run]` (default 30 days, PROTECT-safe, 4-case test); prod `CONN_MAX_AGE` env-driven, default 60 s. |
| `68f6932` | `SessionProvider` value `useMemo`; all 9 screens `React.lazy` behind a Suspense fallback; routes smoke test awaits lazy resolution; per-screen chunks confirmed in `npm run build`. |

Verification: backend 244 passed, frontend 313 passed, import-linter 2 contracts KEPT,
`makemigrations --check` clean, production build green.

## Operational follow-ups

- **Schedule** `cleanup_idempotency_keys` (cron / Celery beat) at VPS deploy — the command
  exists but nothing runs it periodically yet.
- Docker/Postgres operational UAT remains deferred from v1.0 (no Docker daemon on the dev
  host) — first item of any deploy phase.
