---
phase: 2
slug: persistence-accounts-audit-foundation
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-05-30
---

# Phase 2 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | pytest + pytest-django + factory_boy (+ DRF APIClient) |
| **Config file** | `backend/pyproject.toml` / `pytest.ini` (DJANGO_SETTINGS_MODULE) — Wave 0 wires |
| **Quick run command** | `python -m pytest backend -q` |
| **Full suite command** | `python -m pytest backend domain --cov=backend --cov=domain` |
| **Estimated runtime** | ~20–60s (DB-backed; transactional tests) |

Guards retained from Phase 1: `python -m importlinter` (`domain` must stay Django-free even after `backend/` is added) and the AST no-float guard on `domain/`.

DB: tests run against Postgres (or sqlite for fast local, Postgres in CI/Docker) — JSONB audit columns require Postgres for full fidelity; mark JSONB-specific tests accordingly.

---

## Sampling Rate

- **After every task commit:** `python -m pytest backend -q` (affected app)
- **After every plan wave:** full suite + `python -m importlinter`
- **Before verification:** full suite green; `manage.py makemigrations --check` clean; `docker compose config` valid
- **Max feedback latency:** ~60s

---

## Per-Requirement Verification Map

| Requirement | Behavior validated | Test Type | Automated Command | Status |
|-------------|--------------------|-----------|-------------------|--------|
| AUTH-01 | register with email/password (custom User, email = USERNAME_FIELD) | api | `pytest backend/accounts/tests -k register` | ⬜ pending |
| AUTH-02 | login → httpOnly JWT cookie survives session restart; refresh | api | `pytest backend/accounts/tests -k "login or cookie or refresh"` | ⬜ pending |
| AUTH-03 | logout clears the auth cookie | api | `pytest backend/accounts/tests -k logout` | ⬜ pending |
| AUTH-04 | only authenticated trip members can read/write that trip's rows (get_queryset scoped, list-view IDOR blocked) | api | `pytest backend/trips/tests -k "isolation or idor or membership"` | ⬜ pending |
| TRIP-01 | create trip with name + single currency (default EUR) | model+api | `pytest backend/trips/tests -k create_trip` | ⬜ pending |
| TRIP-03 | reconfigure participants/overlay; live Person.settled_by not bound to history (snapshot is Phase 3) | model | `pytest backend/trips/tests -k overlay_reconfig` | ⬜ pending |
| TRIP-04 | list a user's trips; full isolation (every domain row carries trip_id) | api | `pytest backend/trips/tests -k "list or isolation"` | ⬜ pending |
| MEMBER-01 | Person may link to a User or be managed (user FK nullable) | model | `pytest backend/trips/tests -k managed_person` | ⬜ pending |
| MEMBER-03 | settled_by per Person (default self), validated same-trip + no chains | model | `pytest backend/trips/tests -k settled_by` | ⬜ pending |
| MEMBER-04 | overlay supports arbitrary 1-payer+N-dependents shapes (4/6/7/8/9), no Couple entity | model | `pytest backend/trips/tests -k overlay_shapes` | ⬜ pending |
| AUDIT-03 | append-only AuditLogEntry (actor, ts, before/after JSONB, reason); no update/delete path (CC-36) | model | `pytest backend/audit/tests -k "append_only or immutable"` | ⬜ pending |
| DEL-01 | backend + Postgres run via docker compose; migrations apply | infra | `docker compose config` + `manage.py migrate --check` (manual smoke for full up) | ⬜ pending |
| (primitive) | disable(obj, actor, reason) flips status→disabled + writes audit; reason required | service | `pytest backend/audit/tests -k disable` | ⬜ pending |
| (security) | domain stays Django-free after backend added | guard | `python -m importlinter` | ⬜ pending |

---

## Wave 0 Requirements

- [ ] `backend/` Django project + settings (env-based), `manage.py`, pytest-django config, factory_boy
- [ ] `AUTH_USER_MODEL` custom User app migrated FIRST (before any other app's migrations)
- [ ] Postgres test DB wiring (or sqlite-fast + Postgres-marked JSONB tests)
- [ ] `python -m pytest backend -q` runs green on an empty/stub suite

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Full `docker compose up` brings web+db healthy | DEL-01 | Needs Docker daemon (may be absent in CI/sandbox) | `docker compose up -d`, hit `/healthz` or admin, confirm migrations ran |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 60s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
