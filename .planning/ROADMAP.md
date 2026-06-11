# Roadmap: Trip Budget Planner

## Overview

Trip Budget Planner answers "who owes whom, and how much" for a group trip's shared
spending — with partial participation, a drinkers-vs-eaters alcohol sub-split, multi-payer
expenses, a configurable payer overlay, and a tamper-evident audit log. The build is
**correctness-first and API-first**: a pure, Django-free calculation engine, proven against the
verified `CORNER-CASES.md` contract, underpins durable+accountable storage, a service+DRF API,
optional receipts, and a responsive React SPA — engine → models → API → UI, highest-risk first.

## Milestones

- ✅ **v1.0 MVP** — Phases 1–6 (shipped 2026-06-01) — full detail: [`milestones/v1.0-ROADMAP.md`](milestones/v1.0-ROADMAP.md)

## Phases

<details>
<summary>✅ v1.0 MVP (Phases 1–6) — SHIPPED 2026-06-01</summary>

- [x] **Phase 1: Calculation Domain Engine** (5/5 plans) — pure Django-free money engine proven against every CORNER-CASES.md fixture + INV-1..INV-8 (completed 2026-05-30)
- [x] **Phase 2: Persistence, Accounts & Audit Foundation** (4/4 plans) — Django models, accounts/auth, trips, payer overlay, append-only audit, soft-delete, Docker (completed 2026-05-30)
- [x] **Phase 3: Expense Service Layer & REST API** (4/4 plans) — ORM⇄engine service layer, guided entry, recomputed balances, history, soft-delete, settlements, reports (completed 2026-05-31)
- [x] **Phase 4: Receipt Photo Upload** (3/3 plans) — optional auth-gated receipt attach/serve with EXIF strip (completed 2026-05-31)
- [x] **Phase 5: Responsive React Web App** (12/12 plans) — first user-facing surface on Open Design tokens; guided entry, balances, history, detail, reports (completed 2026-05-31)
- [x] **Phase 6: Close v1 gaps** (5/5 plans) — expense-detail enrichment (HIST-02/RCPT-02) + read-only categories endpoint (EXP-01/EXP-03), zero-migration additive (completed 2026-06-01)

Full phase goals, success criteria, and per-plan breakdowns are archived in
[`milestones/v1.0-ROADMAP.md`](milestones/v1.0-ROADMAP.md).
Milestone audit: [`milestones/v1.0-MILESTONE-AUDIT.md`](milestones/v1.0-MILESTONE-AUDIT.md)
(status `tech_debt` — all gaps closed, deferrals documented).

</details>

### 🚧 v1.1 (Planned)

No phases yet — run `/gsd-new-milestone` to scope the next milestone.

**Input for scoping:** the product-layer roadmap [`docs/PRODUCT-ROADMAP.md`](../docs/PRODUCT-ROADMAP.md)
(updated 2026-06-11) proposes v1.1 «Прод и группа»: VPS deploy/CI/observability (incl. the deferred
Docker/Postgres operational UAT), MEMBER-02 invite links, entry/history quality (expense note, trip
settings screen), and server-side settlement pagination. Roadmap maintenance flow:
[`docs/ROADMAP-PROCESS.md`](../docs/ROADMAP-PROCESS.md). Scalability audit feeding these items:
[`docs/scalability-audit-2026-06-11.md`](../docs/scalability-audit-2026-06-11.md).

## Progress

| Phase | Milestone | Plans Complete | Status | Completed |
|-------|-----------|----------------|--------|-----------|
| 1. Calculation Domain Engine | v1.0 | 5/5 | Complete | 2026-05-30 |
| 2. Persistence, Accounts & Audit Foundation | v1.0 | 4/4 | Complete | 2026-05-30 |
| 3. Expense Service Layer & REST API | v1.0 | 4/4 | Complete | 2026-05-31 |
| 4. Receipt Photo Upload | v1.0 | 3/3 | Complete | 2026-05-31 |
| 5. Responsive React Web App | v1.0 | 12/12 | Complete | 2026-05-31 |
| 6. Close v1 gaps (HIST-02/RCPT-02, EXP-01/03) | v1.0 | 5/5 | Complete | 2026-06-01 |

---
*Roadmap created: 2026-05-30 · v1.0 MVP shipped 2026-06-01 (33 plans, 83 tasks across 6 phases)*
*Coverage: 40/40 v1 requirements mapped — 39 satisfied, MEMBER-02 partial (v2 backlog)*
