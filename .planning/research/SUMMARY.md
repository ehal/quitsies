# Project Research Summary

**Project:** Trip Budget Planner
**Domain:** Shared-expense / bill-splitting ledger for group trips
**Researched:** 2026-05-30
**Confidence:** HIGH

## Executive Summary

Trip Budget Planner is a trustworthy, tamper-evident shared-expense ledger for group trips. Unlike Splitwise/Tricount/Settle Up/Splid/Kittysplit, it ships three mechanics that no mainstream competitor implements natively: (1) a configurable **payer overlay** (`settled_by` per person, so a couple/family settles as one economic subject while still participating per-individual), (2) a guided **alcohol sub-split** (drinkers ≠ eaters; alcohol entered by-volume or by-item; food = total − alcohol), and (3) an **immutable, append-only audit log with soft-delete** (actor + required reason; nothing is ever hard-deleted). The product's entire value rests on the money math being **provably correct** and the ledger being **accountable**.

The recommended approach is API-first and correctness-first: build a **pure, Django-free calculation engine** (integer cents, largest-remainder/Hamilton rounding) and prove it with example fixtures + Hypothesis property tests **before any persistence or UI**. Balances are **recomputed from the active ledger** on demand (never stored mutably), which is both simpler and strictly more correct under soft-delete. A single DRF backend serves the responsive React web app first, then a Telegram entry bot (v2), then native mobile (backlog).

The dominant risk is silent money errors. Research produced an 8-invariant contract (INV-1..INV-8) and a verified 71-case corner-case catalog (`CORNER-CASES.md`) — adversarially cross-checked by 7 critic lenses, which caught 13 draft errors and added 38 cases. The most dangerous traps are the rounding tie-break, pairwise-net-from-ledger (not greedy simplification), independent component rounding, penny assignment before payer roll-up, and per-expense overlay snapshotting. These are mitigated by making the calc engine the first deliverable with the catalog as its acceptance test suite.

## Key Findings

### Recommended Stack

Backend: Python 3.13 / **Django 5.2 LTS** / **Django REST Framework 3.17** / **PostgreSQL 16** (psycopg3), delivered in Docker Compose (local now, VPS later). Frontend: **React 19 + Vite + TypeScript + TanStack Query + react-hook-form/zod**, responsive/mobile-first, consuming externally-produced **Open Design tokens via Style Dictionary** (CSS variables). Auth: httpOnly-cookie **JWT** via `dj-rest-auth` + `djangorestframework-simplejwt` (+ `django-allauth`), one scheme that serves web + future Telegram bot + mobile. Testing: **pytest + pytest-django + factory_boy + Hypothesis + coverage** — Hypothesis is the proof harness for the money invariants.

**Core technologies:**
- Django 5.2 LTS + DRF: API-first backend — LTS support to 2028, mature, author already knows it.
- PostgreSQL 16 + `DecimalField`: exact decimal money storage — single currency per trip means `django-money`/`py-moneyed` is rejected as overkill.
- Integer cents + largest-remainder (Hamilton) rounding inside a pure engine: provable, deterministic money math — **floats are forbidden everywhere**.
- React 19 + Vite + Style Dictionary: responsive SPA decoupled from design via a token handoff — zero money math client-side.
- aiogram 3.x (v2): Telegram group bot as a thin REST client — reuses the same backend domain logic.
- Celery + Redis: **deferred** — compose is designed to grow into it (receipts/notifications), not v1.

### Expected Features

**Must have (table stakes):** create a trip; add an expense with category/date/payer/participants; pick participants (default-all toggle chips, exclude per-person); equal split among participants; running "who owes whom"; full detailed history; edit/soft-delete; receipt attach; personal accounts + trip membership/invite.

**Should have (differentiators — all v1, none shipped natively by competitors):** configurable **payer overlay** (couples/families settle as a unit, per-individual participation preserved); guided **alcohol sub-split** (drinkers ≠ eaters, by-volume/by-item); clean **multi-payer** expenses; **immutable audit log + soft-delete with required reason** (Splitwise is the explicit opposite — wiki edits, hard deletes).

**Defer (v2+):** global debt-simplification (minimize transfers — also confuses users, per Splitwise's own docs); Telegram bot; native mobile (iOS-first); multi-currency/FX; receipt OCR; recurring bills; in-app payments; Celery background work.

### Architecture Approach

A pure domain layer holds all money logic; Django/DRF wraps it; clients (web/bot/mobile) hold none. Couples are **not** a special entity — a couple is two `Person` rows sharing one `settled_by`, so the model scales to any "1 payer + N dependents" shape (4/6/7/8/9…) as pure configuration. Balances are recomputed from the active (non-deleted) ledger; the overlay is **snapshotted per expense** so reconfiguration never rewrites history.

**Major components:**
1. `domain/` pure engine — `apply_rounding`, `split_expense`, `roll_up_to_payers`, `net_balances` on plain DTOs/integer cents; no `import django`; exhaustively property-tested.
2. Persistence + accounts — Trip/Membership/Person(+settled_by)/Category/Expense/Payment/Participation/AlcoholLine/AuditLogEntry; soft-delete manager; append-only audit (JSONB before/after, actor, required reason); JWT auth.
3. Service layer + DRF API — ORM↔DTO bridge in `transaction.atomic()`; composite guided expense-entry endpoint; recomputed balance endpoint; cursor-paginated history; soft-delete endpoint.
4. Receipt upload — `django-storages` (FS→S3 later), Pillow validation, auth-gated media, EXIF strip.
5. React SPA — guided entry form, balance display, history, audit viewer, built on Open Design tokens.

### Critical Pitfalls

1. **Float for money / rounding drift** — use Decimal + integer cents, serialize as strings (`COERCE_DECIMAL_TO_STRING`), round **once** with largest-remainder; never `==`-with-tolerance on share sums.
2. **Wrong rounding tie-break** — primary key is remainder DESC, then stable `person_id` ASC (CC-44); a wrong sort key silently mis-assigns pennies on unequal splits.
3. **"Pairwise net" implemented as greedy simplification** — v1 net must be computed **from the ledger** (CC-50); greedy decomposition invents transfers between payers who never transacted.
4. **Stored/mutated balances + IDOR** — balances must be **derived** from the active ledger (recompute, never a mutable column); scope every DRF `get_queryset` by trip membership (object perms don't cover list views).
5. **Overlay not snapshotted / shares dropped to absent payer** — snapshot the overlay per expense (CC-23); a dependent's share must roll up correctly even when their payer didn't participate (CC-19).

## Implications for Roadmap

Research strongly suggests a **correctness-first, API-first** build order. Suggested v1 phase structure (the roadmapper should refine, but this maps almost 1:1 to the architecture's build order):

### Phase 1: Calculation Domain Engine
**Rationale:** This engine *is* the product; everything else is I/O around it. Build and prove it standalone before any DB/UI exists.
**Delivers:** pure `domain/` package (`apply_rounding`, `split_expense`, `roll_up_to_payers`, `net_balances`) operating on integer cents + DTOs; full example fixtures from `CORNER-CASES.md`; Hypothesis property tests asserting INV-1..INV-8; CI guard that `domain/` never imports Django.
**Addresses:** payer overlay, alcohol sub-split, multi-payer, pairwise netting, largest-remainder rounding.
**Avoids:** float/rounding/netting pitfalls — caught at the lowest, most testable layer.

### Phase 2: Persistence, Accounts & Audit Foundation
**Rationale:** Once math is proven, give it durable, accountable storage and identity. Audit + soft-delete + overlay-snapshot are cross-cutting and rewrite-traps if retrofitted — they belong here, not later.
**Delivers:** Django models, soft-delete manager, append-only `AuditLogEntry`, per-expense overlay snapshot, JWT auth (cookie), trip membership/invite, Docker Compose.
**Uses:** Django 5.2 / DRF / Postgres 16 / psycopg3 / dj-rest-auth + simplejwt.
**Implements:** persistence + accounts component.

### Phase 3: Expense Service Layer & REST API
**Rationale:** Bridge ORM↔pure-engine and expose the guided flows; recompute balances from the ledger.
**Delivers:** `services.py` (atomic multi-row writes), composite expense-entry POST (guided: ate? → alcohol? → who drank → by-volume/by-item), recomputed balance endpoint, soft-delete endpoint (actor + reason), cursor-paginated history; money serialized as strings at the edge (CC-38).
**Implements:** service layer + core API.

### Phase 4: Receipt Photo Upload
**Rationale:** Independent, additive capability; isolatable.
**Delivers:** `django-storages` (FS v1), Pillow validation, auth-gated media, EXIF strip, attach/detach per expense.

### Phase 5: React Web App (responsive)
**Rationale:** First user-facing surface; depends on a stable API and the external design handoff.
**Delivers:** responsive SPA built on Open Design tokens (Style Dictionary), guided entry form, default-all participant chips, balance/"who owes whom" display, full history, audit viewer; zero client-side money math.
**Uses:** React 19 + Vite + TanStack Query + react-hook-form/zod.

### Phase Ordering Rationale
- **Dependencies:** engine → models → API → UI is a strict dependency chain; receipt upload is the one parallelizable leaf.
- **Risk-first:** the highest-risk, highest-value component (money math) is proven first, in isolation, against the verified corner-case contract.
- **Avoids retrofit traps:** audit log + soft-delete + overlay snapshot are foundational, not bolted on.

### Research Flags
Phases likely needing deeper research during planning:
- **Phase 1:** correctness-critical — but the research is essentially done; plan directly against `CORNER-CASES.md` (the catalog IS the spec/test list).
- **Phase 5:** blocked on confirming the **Open Design token output format** (W3C DTCG JSON vs proprietary) before building the Style Dictionary pipeline; also the first UI phase → run `/gsd-ui-phase` and produce the external Open Design brief prompt here.

Phases with standard patterns (lighter research):
- **Phase 2 (auth/models)** and **Phase 4 (file upload)** — well-documented Django patterns.

## Confidence Assessment

| Area | Confidence | Notes |
|------|------------|-------|
| Stack | HIGH | Versions verified against PyPI/npm/official docs on 2026-05-30 |
| Features | HIGH | Grounded in 6-app competitive comparison; v1/v2 scoping explicit |
| Architecture | HIGH | Data model + pure-engine + recompute-from-ledger derived from explicit brief; MEDIUM only on future Celery slotting |
| Pitfalls | HIGH | Invariants + 71-case catalog adversarially verified (7 lenses, 13 errors corrected) |

**Overall confidence:** HIGH

### Gaps to Address
- **Zero-amount expense (CC-55):** accept as valid no-op or reject? (Recommend: accept) — resolve in Phase 1/3.
- **Negative total / refund (CC-46):** reject in v1 or design signed-rounding spec? (Recommend: reject in v1) — resolve in Phase 1.
- **Component quantization mode (CC-45b):** confirm `ROUND_HALF_UP` for by-volume alcohol line resolution — Phase 1.
- **Re-disable semantics (CC-71):** second disable of an already-disabled expense — reject vs no-op audit entry — Phase 2/3.
- **Idempotency key** for the expense-entry POST (concurrency) — Phase 3.
- **Expense date** (user-chosen `DateField`) vs server timestamp — Phase 2.
- **Open Design token format** — must be confirmed before Phase 5.

## Sources

### Primary (HIGH confidence)
- `.planning/research/STACK.md` — verified versions (PyPI/npm/official docs, 2026-05-30)
- `.planning/research/ARCHITECTURE.md` — data model, pure-engine, build order
- `.planning/research/PITFALLS.md` — INV-1..INV-8, failure modes, phase mapping
- `.planning/research/CORNER-CASES.md` — verified 71-case calculation contract (40 drafted → 7-lens adversarial verification → 13 corrections, 38 additions)

### Secondary (MEDIUM confidence)
- `.planning/research/FEATURES.md` — feature taxonomy, 6-app comparison
- `.planning/research/MARKET.md` — competitive analysis & differentiation thesis (mainstream apps HIGH; niche apps/Telegram bots MEDIUM)

---
*Research completed: 2026-05-30*
*Ready for roadmap: yes*
