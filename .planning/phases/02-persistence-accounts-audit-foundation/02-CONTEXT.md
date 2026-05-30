# Phase 2: Persistence, Accounts & Audit Foundation - Context

**Gathered:** 2026-05-30
**Status:** Ready for planning
**Mode:** Smart discuss (autonomous)

<domain>
## Phase Boundary

Durable, accountable storage and identity for the trip ledger. Introduces a Django `backend/` project (importing the existing Django-free `domain/` engine), the core data model (custom email-login User, Trip, Membership, Person with the `settled_by` payer overlay, Category, append-only AuditLogEntry), a soft-delete base + managers, JWT cookie auth, trip-scoped access control, and a working Docker Compose stack (web + Postgres 16).

In scope: models + migrations, custom user + JWT auth endpoints (register/login/logout), trip CRUD + membership/invite primitives, the payer-overlay model + validation, the audit-log model + a service-layer `disable(actor, reason)` primitive + audit-write helper, soft-delete managers, Docker Compose + env-based settings.

Out of scope (later phases): Expense/Payment/Participation/AlcoholLine models and the guided expense-entry API + balances + history (Phase 3); receipt upload (Phase 4); React UI (Phase 5). The audit/soft-delete model + service primitive land here; the user-facing soft-delete *endpoints* (AUDIT-01/02) are Phase 3.
</domain>

<decisions>
## Implementation Decisions

### Data model & soft-delete
- New `backend/` Django project + apps alongside the repo-root `domain/` package; `domain/` stays Django-free and is imported by backend services (keep the import-linter purity contract intact).
- Custom `User` with email as `USERNAME_FIELD` (no username); the rest per ARCHITECTURE.md: Trip, Membership, Person (self-FK `settled_by`, default self), Category, AuditLogEntry.
- `SoftDeleteModel` base with a `status` field (active/disabled); default manager `objects` returns active rows, `all_objects` returns everything. Disabled rows are never hard-deleted.
- Money/currency: Trip carries an ISO-4217 currency code; money columns use `DecimalField`; conversion to integer minor units is done at the service layer via `domain.money.to_minor/from_minor` (no float, no ÷100 hardcode).
- Every domain row carries `trip_id` for isolation.

### Auth & access
- httpOnly-cookie JWT via `dj-rest-auth` + `djangorestframework-simplejwt` (+ `django-allauth` for registration), one scheme that will also serve the future bot/mobile clients.
- Email is the identity; no separate username.
- Trip-scoped access: every domain `get_queryset` is scoped by trip membership (not just object permissions, which don't cover list views — PITFALLS IDOR finding). Membership is a through-model (User↔Trip, with role).
- `Person.user` is a nullable FK — a participant may link to a registered user or be a "managed" login-less person. Invitation is light in v1 (add by email / generate a Membership); full invite-acceptance flow can harden later.

### Audit log & immutability
- Audit entries are written by explicit service-layer calls (NOT Django signals) so the actor, required reason, and precise before/after JSONB snapshots are captured per operation.
- `AuditLogEntry(trip, actor, action, target_type, target_id, before JSONB, after JSONB, reason, created_at)`.
- v1 immutability is app-layer append-only: there is no UPDATE/DELETE code path for audit rows, and the manager forbids it (CC-36). DB-trigger / row-level hardening is deferred to the public-release phase.
- A service primitive `disable(obj, actor, reason)` flips status → disabled and writes an audit entry; reason is required. (The user-facing endpoint is Phase 3.)

### Docker & environment
- `docker-compose.yml`: `web` (Django) + `db` (Postgres 16, psycopg3). Migrations applied on startup.
- Docker image uses Python 3.13-slim (the target); local dev stays on 3.11.9 (the pure engine has no 3.13-only need). Pin deps so both work.
- Env-based settings (django-environ or equivalent): `SECRET_KEY`, `DATABASE_URL`, `DEBUG`, JWT/cookie settings; `.env.example` provided.
- Standard Django migrations, one app per bounded concern.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `domain/` package (Phase 1): `types.py` DTOs (incl. `PayerOverlay`, `Edge`, `ExpenseBreakdown`), `errors.py` (`DomainValidationError` + codes), `money.py` (`to_minor`/`from_minor`/`apply_rounding`), `split.py`, `rollup.py`, `netting.py`, `orchestrators.py`. The Django models/services serialize to/from these DTOs.
- `pyproject.toml`, pytest + Hypothesis + import-linter + coverage tooling, the `.importlinter` purity contract (must keep `domain` Django-free), the AST no-float guard.

### Established Patterns
- Integer minor units + Decimal-at-boundary; largest-remainder rounding; the 8 invariants. Conventions in `.planning/research/STACK.md` (Django 5.2 LTS, DRF 3.17, psycopg3, dj-rest-auth+simplejwt) and `.planning/research/ARCHITECTURE.md` (entity model, recompute-from-ledger balances, build order).

### Integration Points
- `backend/` services import `domain/`. The models defined here are consumed by Phase 3's expense service layer + API. The `settled_by` overlay model feeds `domain.rollup`. Audit/soft-delete primitives are reused by Phase 3 endpoints.

</code_context>

<specifics>
## Specific Ideas

- Keep `domain/` purity intact — the import-linter contract must still pass after `backend/` is added (backend may import domain; domain must never import django/backend).
- Trip-scoped `get_queryset` everywhere is a security must (PITFALLS: DRF object perms don't cover list views → IDOR). Make a reusable base viewset/mixin.
- `settled_by` validation: must reference a same-trip Person, no chains/cycles (single-level: a payer's `settled_by` is itself). Enforce at the model/service layer.

</specifics>

<deferred>
## Deferred Ideas

- Expense/Payment/Participation/AlcoholLine models + guided entry API + balances + history → Phase 3.
- Receipt upload → Phase 4.
- DB-trigger / cryptographic audit hardening → public-release phase (v1 is app-layer append-only).
- Full invitation-acceptance UX → later (v1 keeps membership light).

</deferred>
