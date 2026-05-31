# Roadmap: Trip Budget Planner

## Overview

Trip Budget Planner answers "who owes whom, and how much" for a group trip's shared
spending — with partial participation, a drinkers-vs-eaters alcohol sub-split, multi-payer
expenses, a configurable payer overlay, and a tamper-evident audit log. Because the entire
value of the product rests on the money math being **provably correct**, the roadmap is
**correctness-first and API-first**: a pure, Django-free calculation engine is built and
proven against the verified `CORNER-CASES.md` contract before any persistence, API, or UI
exists. From there the roadmap layers durable + accountable storage (accounts, trips, payer
overlay, append-only audit, soft-delete), then the service layer + DRF API that bridges the
ORM to the engine and exposes the guided flows, then optional receipt uploads, and finally
the first user-facing surface — a responsive React web app built against externally-produced
Open Design tokens. The strict dependency chain (engine → models → API → UI) means the
highest-risk component is verified first, in isolation, and the audit/soft-delete/overlay
foundations are laid early rather than retrofitted.

## Phases

**Phase Numbering:**

- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

Decimal phases appear between their surrounding integers in numeric order.

- [x] **Phase 1: Calculation Domain Engine** - Pure, Django-free money engine proven against every CORNER-CASES.md fixture and the INV-1..INV-8 invariants (completed 2026-05-30)
- [x] **Phase 2: Persistence, Accounts & Audit Foundation** - Django models, accounts/auth, trips, payer overlay, append-only audit log, soft-delete, Docker (completed 2026-05-30)
- [x] **Phase 3: Expense Service Layer & REST API** - ORM⇄engine service layer, guided expense entry, recomputed balances, history, soft-delete, reports (completed 2026-05-31)
- [x] **Phase 4: Receipt Photo Upload** - Optional auth-gated receipt attachment per expense (completed 2026-05-31)
- [x] **Phase 5: Responsive React Web App** - First user-facing surface built on Open Design tokens; guided entry, history, balances, reports (completed 2026-05-31)
- [x] **Phase 6: Close v1 gaps: expense-detail enrichment (HIST-02/RCPT-02) + categories endpoint (EXP-01/03)** - in-scope v1 requirements the milestone audit flagged partial (completed 2026-05-31)

## Phase Details

### Phase 1: Calculation Domain Engine

**Goal**: A pure Python `domain/` package computes splits, alcohol sub-splits, payer roll-up, largest-remainder rounding, and pairwise-from-ledger net balances entirely in integer minor units — and is proven correct against the full verified corner-case contract before any I/O exists.
**Depends on**: Nothing (first phase)
**Requirements**: CALC-01, CALC-02, CALC-03, CALC-04, CALC-05, CALC-06
**Success Criteria** (what must be TRUE):

  1. Every example fixture in `CORNER-CASES.md` (CC-01 through CC-72, including the rejection cases) passes as an automated test, asserting the exact expected per-person/per-payer minor-unit values and penny assignment.
  2. Hypothesis property tests prove invariants INV-1..INV-8 hold over randomized valid inputs — including `sum(split_expense) == total`, `food + alcohol == total`, no negative shares, excluded participants get exactly 0, `sum(all payer balances) == 0`, and identical output (incl. penny assignment) under input shuffle.
  3. "Who owes whom" is computed as pairwise-from-ledger net (CC-02, CC-50, CC-66) — antisymmetric, never inventing an edge between payers who never transacted, and never greedy debt-simplification (which is explicitly v2).
  4. Money is integer minor units of opaque scale throughout (CC-29, CC-54 pass with no hardcoded ÷100); a CI/import guard fails the build if anything under `domain/` imports Django or uses `float` in the money path.
  5. The open calculation decisions are resolved and pinned by tests: zero-total expense accepted (CC-55), negative total rejected (CC-46), by-volume component quantization is ROUND_HALF_UP (CC-45b), and the rounding tie-break is remainder-DESC then person_id-ASC (CC-44).**Plans**: 5 plans

**Wave 1**

- [x] 01-01-PLAN.md — Wave 0 scaffold: pyproject + purity contracts (import-linter + AST guard) + frozen DTO/error contract + test builders
- [x] 01-02-PLAN.md — money.py: canonical Hamilton allocator (remainder-DESC→id-ASC tie-break) + minor-unit helpers + ROUND_HALF_UP by-volume quantizer

**Wave 2** *(blocked on Wave 1 completion)*

- [x] 01-03-PLAN.md — split.py + rollup.py: food/alcohol independent-rounding sub-split, validation guards, penny-before-rollup, overlay snapshot

**Wave 3** *(blocked on Wave 2 completion)*

- [x] 01-04-PLAN.md — netting.py + orchestrators: pairwise-from-ledger net (not greedy), compute_expense_breakdown, compute_balances fold over active ledger

**Wave 4** *(blocked on Wave 3 completion)*

- [x] 01-05-PLAN.md — Full CORNER-CASES catalog (CC-01..72) parametrized + Hypothesis INV-1..INV-8 property tests + ~100% coverage/purity gates

### Phase 2: Persistence, Accounts & Audit Foundation

**Goal**: Durable, accountable storage and identity: Django models for users/trips/persons/categories with the configurable payer overlay, an append-only audit log, a soft-delete manager that hides disabled rows by default, JWT cookie auth, trip-scoped access control, and a working Docker Compose stack.
**Depends on**: Phase 1
**Requirements**: AUTH-01, AUTH-02, AUTH-03, AUTH-04, TRIP-01, TRIP-03, TRIP-04, MEMBER-01, MEMBER-03, MEMBER-04, AUDIT-03, DEL-01
**Success Criteria** (what must be TRUE):

  1. A user can register with email/password, log in (httpOnly JWT cookie that survives a session restart), and log out; only authenticated members of a trip can read or write that trip's rows (`get_queryset` scoped by membership, not just object perms).
  2. A trip can be created with a name and single currency (default EUR); a user's trips are listed and fully isolated from one another (every domain row carries `trip_id`).
  3. The payer overlay is config-driven per `Person` (`settled_by`, default self), validated to reference a same-trip person with no chains, and supports arbitrary "1 payer + N dependents" shapes (4/6/7/8/9…) with no "Couple" entity; a participant may optionally link to a user account or be a managed login-less person.
  4. Every create/edit/disable writes an append-only `AuditLogEntry` (actor, timestamp, before/after JSONB snapshot, required reason); there is no hard-delete path and no UPDATE/DELETE path for audit rows (CC-36).
  5. The backend and Postgres start with `docker compose up`, migrations apply cleanly, and the soft-delete default manager returns only `status=active` rows so the disabled flag can never be silently forgotten.

**Plans**: 4 plans

**Wave 0**

- [x] 02-01-PLAN.md — Backend scaffold + env settings + pytest-django; custom email User migrated FIRST; SoftDeleteModel + TripScopedQuerysetMixin + IsTripMember; purity gate intact

**Wave 1** *(blocked on Wave 0; parallel — disjoint apps)*

- [x] 02-02-PLAN.md — Cookie-JWT auth: email-only register serializer + dj-rest-auth login/logout/user URLs; httpOnly cookie + refresh-blacklist logout proven by tests
- [x] 02-03-PLAN.md — Data model + primitives: Trip/Membership/Person(settled_by overlay)/Category; append-only AuditLogEntry + write_audit()/disable(); soft-delete behavior

**Wave 2** *(blocked on 02-02 + 02-03)*

- [x] 02-04-PLAN.md — Trip-scoped viewsets + router; cross-trip IDOR test matrix; Docker Compose (web + Postgres 16, migrate-on-start)

### Phase 3: Expense Service Layer & REST API

**Goal**: A Django-aware service layer bridges ORM rows to the pure engine's DTOs inside atomic transactions and exposes the guided flows over a DRF API: composite expense entry (category, participants, alcohol by-volume/by-item, multi-payer), recomputed balances, full history with breakdowns, soft-delete with actor+reason, settle-up entries, and category/person spend reports.
**Depends on**: Phase 2
**Requirements**: TRIP-02, MEMBER-02, EXP-01, EXP-03, EXP-04, FOOD-01, FOOD-02, FOOD-03, FOOD-04, PAY-01, PAY-02, SETTLE-01, SETTLE-02, AUDIT-01, AUDIT-02, RPT-01, RPT-02
**Success Criteria** (what must be TRUE):

  1. A single composite POST creates an expense with category + date, per-individual participation (ate/drank), an optional alcohol sub-split entered by-volume OR by-item, and 1..N payers — validated in one atomic transaction (rejects `Σpayments ≠ total`, alcohol>0 with no drinker, positive total with no participant; CC-09/CC-11/CC-17/CC-34/CC-51/CC-52/CC-53) — and returns the freshly computed split + balances, with money serialized as exact decimal strings (CC-38).
  2. A balances endpoint recomputes "who owes whom" from the active ledger on every read (never a stored mutable column), passing the per-expense overlay snapshot into roll-up so a mid-trip overlay change never rewrites historical balances (CC-23).
  3. An expense can be edited (recorded as a superseding entry) and soft-deleted with a required reason and recorded actor; a soft-deleted expense contributes 0 to balances yet remains visible (flagged) in history and audit, and is reversible (CC-25, CC-26, CC-67, CC-70, CC-71).
  4. A settle-up payment ("X paid Y amount Z") can be recorded as a ledger entry that reduces the corresponding balance and appears in history.
  5. Cursor-paginated history exposes the full chronological ledger (active + disabled flagged) and each expense's full breakdown; category and per-person/payer spend summaries are available; any logged-in trip member can add or edit expenses and invite/attach members; a guided trip-setup endpoint configures participants, overlay, and currency.

**Plans**: 4 plans

**Wave 1** *(foundation — blocks all later waves)*

- [x] 03-01-PLAN.md — App scaffold + 5 ledger models + Category.supports_alcohol + global DomainValidationError→400 handler + single-engine-importer import-linter contract + cursor pagination + factories

**Wave 2** *(blocked on 03-01)*

- [x] 03-02-PLAN.md — services.py (the SOLE engine importer): ORM↔DTO bridge, atomic create/edit/disable/restore, CC-23 frozen overlay snapshot, settlement fold (A2 sign pinned), idempotency

**Wave 3** *(blocked on 03-02)*

- [x] 03-03-PLAN.md — Expense DRF surface: flat composite POST, cursor history, breakdown detail, edit/soft-delete/restore + the CC-rejection→400 matrix, money-as-string, idempotency replay, cross-trip IDOR matrix

**Wave 4** *(blocked on 03-03)*

- [x] 03-04-PLAN.md — Settlements API + recompute-on-read balances + spend reports (by-category/by-payer) + guided trip-setup (TRIP-02) + deferred postgres jsonb-fidelity test

### Phase 4: Receipt Photo Upload

**Goal**: An optional receipt photo can be attached to and viewed for any expense, stored via a pluggable backend (local filesystem in v1) behind auth-gated media, with validation and EXIF stripping — additive and isolatable from the rest of the API.

**Depends on**: Phase 3
**Requirements**: RCPT-01, RCPT-02
**Success Criteria** (what must be TRUE):

  1. A trip member can attach an optional photo to an expense via a separate `multipart/form-data` endpoint (kept out of the JSON create payload), with Pillow validation and EXIF stripping.
  2. The attached receipt is retrievable by an authorized trip member via a returned URL; non-members cannot access another trip's media.
  3. Storage is a `django-storages` FileField (local FS in v1) so the switch to an S3-compatible bucket is config-only, with no domain-layer changes.

**Plans**: 3 plans
Plans:
**Wave 1**

- [x] 04-01-PLAN.md — Storage seam (settings) + Pillow pin + ReceiptPhoto model/migration + the full receipt test matrix (RED, Nyquist spec)

**Wave 2** *(blocked on Wave 1 completion)*

- [x] 04-02-PLAN.md — Service core (sanitize_image verify→sniff→bomb→EXIF-strip) + attach/detach + ReceiptUpload/ReceiptRead serializers

**Wave 3** *(blocked on Wave 2 completion)*

- [x] 04-03-PLAN.md — Thin upload/serve views + routes + docker-compose media volume; turns the matrix green

### Phase 5: Responsive React Web App

**Goal**: The first user-facing surface — a responsive React SPA that consumes the API and holds zero money math: a guided expense-entry form with default-all participant toggle chips, the "who owes whom" balance display, full chronological history with per-expense breakdowns, and category/person spend reports — all rendered against externally-produced Open Design tokens.
**Depends on**: Phase 3 (API contract), Phase 4 (receipt display); external Open Design token handoff (W3C DTCG JSON vs proprietary format must be confirmed before the Style Dictionary pipeline is built)
**Requirements**: EXP-02, HIST-01, HIST-02, RPT-01, RPT-02
**Success Criteria** (what must be TRUE):

  1. On the expense-entry form all participants are pre-selected as toggle chips and any participant can be excluded per-individual; the guided survey (ate? → alcohol? → who drank → by-volume/by-item) renders and submits to the composite API endpoint, displaying only server-computed results.
  2. A user can view the full chronological history of a trip's expenses (disabled ones shown struck-through/greyed) and open any expense to see its full breakdown (who ate/drank/paid, food/alcohol split, per-payer shares).
  3. A user can view spend summaries by category and by person/payer for a trip.
  4. The UI is mobile-responsive and styled entirely from Open Design tokens compiled via Style Dictionary into CSS variables; no money is computed or re-rounded client-side.

**Plans**: 12 plans (frontend-only; backend untouched — a concurrent session owns backend/. HIST-02 + live-API + Docker frontend smoke are deferred to 05-HUMAN-UAT.md)

**Wave 1** *(foundation: scaffold + Style Dictionary token pipeline)*

- [x] 05-01-PLAN.md — Vite+React 19+TS scaffold + pinned installs + dev proxy + Vitest harness; Style Dictionary pipeline (reconciled tokens.build.json → name/tbp-flat transform → committed tokens.css) + ported design-system.css (:root stripped) + token-parity test

**Wave 2** *(blocked on 05-01; parallel — disjoint files)*

- [x] 05-02-PLAN.md — Data contract layer (RED-first): zod DTOs mirroring the REAL serializers + lib/money.ts (Intl display-only, no-math guard) + lib/errors.ts (400/401/403/409 map; login-400=creds; domain-code→step) + lib/idempotency.ts
- [x] 05-04-PLAN.md — ~20 primitives as thin wrappers over design-system.css + inline-SVG Icon set + responsive AppShell (side-rail/header/bottom-nav/page-head; rootless/form-back variants); Money + DebtEdge gold-standard

**Wave 3** *(blocked on 05-01 + 05-02)*

- [x] 05-03-PLAN.md — axios client (CSRF + single 401→refresh→login) + typed endpoint wrappers (zod-parsed) + queryKeys + the MSW harness (setup + handlers + reconciled Greek-trip fixtures); closes the Wave-0 gaps

**Wave 4** *(blocked on 05-03 + 05-04)*

- [x] 05-05-PLAN.md — app providers (QueryClient + Router) + routes.tsx + ProtectedRoute + SessionProvider + ActiveTripProvider (currency/minorUnits/payerNodes) + shell-free AuthPage (login⇄register; invalid-creds inline)

**Wave 5** *(blocked on 05-05; parallel — disjoint files, all test standalone via MemoryRouter)*

- [x] 05-06-PLAN.md — TripsPage (rootless shell, list/empty/error) + CreateTripPage (guided setup → POST /api/trips/setup/ with settled_by_index overlay; structural payer preview; no invite/user)
- [x] 05-07-PLAN.md — BalancesPage ⭐ (per-payer net + directed edges + AllSettled, server strings, no recompute) + SettlePage (record-payment sheet pre-filled from an edge)
- [x] 05-08-PLAN.md — AddExpensePage ⭐ (EXP-02): A→H survey reducer + tally echo (only arithmetic) + toPayload transform to the real composite body + Idempotency-Key + domain-400→step (ambiguous→G, never auto-decompose)
- [x] 05-09-PLAN.md — ExpenseDetailPage (HIST-02): full-shape breakdown + who-ate/drank/paid + receipt states (auth-gated url) + delete(reason)/restore; built+tested vs full-shape fixtures (live wiring deferred)
- [x] 05-10-PLAN.md — HistoryPage (HIST-01): cursor infinite scroll + client-side day-grouping (no money tally) + soft-deleted+restore + settlements merged client-side
- [x] 05-11-PLAN.md — ReportsPage (RPT-01/02): by-category + by-person (Оплатил from by_payer + Чистый баланс joined from balances) + presentation bar scale; URL-driven tabs; no client grand-total

**Wave 6** *(blocked on all Wave-5 screens)*

- [x] 05-12-PLAN.md — Wire all screens into routes.tsx + cross-cutting states pass (distinct loading/empty/all-settled/error/403/session + SessionExpiredCard) + a11y/responsive sweep + optional frontend docker-compose service (append-only, LAST, deferrable)

**UI hint**: yes

### Phase 6: Close v1 gaps: expense-detail enrichment (HIST-02/RCPT-02) + categories endpoint (EXP-01/03)

**Goal**: The three end-to-end gaps the v1.0 milestone audit flagged partial are closed: `GET /api/expenses/:id/` is enriched to carry the food/alcohol split + who-ate/drank/paid input rows + the active receipt reference (HIST-02 full breakdown + RCPT-02 receipt-on-reload), and a read-only `GET /api/categories/?trip=` endpoint lets the SPA resolve real per-trip category ids and names (EXP-01/EXP-03 cross-trip safety + real names) — all additive, zero-migration, with the money math kept inside the proven engine and the frontend reconciled field-for-field to the backend shape.
**Depends on**: Phase 5
**Requirements**: HIST-02, RCPT-02, EXP-01, EXP-03 (in-scope v1 requirements the milestone audit flagged partial)
**Plans**: 5 plans

**Wave 1** *(parallel — disjoint files: engine vs categories endpoint)*

- [x] 06-01-PLAN.md — Engine: surface the already-computed food/alcohol components on `ExpenseBreakdown` (recompute via the engine-internal `_resolve_alcohol_component`; `split_expense` byte-identical) + exact-equality property (HIST-02)
- [x] 06-03-PLAN.md — Categories endpoint: read-only `CategoryViewSet` (`?trip=` + membership scoped, `[]`/405/401) on the flat router + IDOR test matrix (EXP-01/EXP-03)

**Wave 2** *(blocked on 06-01 — needs the engine component fields)*

- [x] 06-02-PLAN.md — Detail enrichment: `_serialize_expense_result` carries `breakdown.food/alcohol_component` (strings) + participations/payments/alcohol_lines rows + the full ReceiptRead receipt (null→present→null) (HIST-02/RCPT-02)

**Wave 3** *(blocked on 06-02 + 06-03 — needs the locked backend shape)*

- [x] 06-04-PLAN.md — Frontend wiring + the Pitfall-1 reconciliation: ExpenseDetail dto + listCategories + enriched fixtures, then SharesTable/ExpenseDetailPage/AddExpensePage/HistoryPage aligned field-for-field (HIST-02/RCPT-02/EXP-01/EXP-03)

**Wave 4** *(blocked on all code — docs match reality)*

- [x] 06-05-PLAN.md — Reconcile REQUIREMENTS.md traceability (HIST-02/RCPT-02/EXP-01/EXP-03 closed/hardened in Phase 6; MEMBER-02 stays `[~]`)

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3 → 4 → 5 → 6

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Calculation Domain Engine | 5/5 | Complete    | 2026-05-30 |
| 2. Persistence, Accounts & Audit Foundation | 4/4 | Complete    | 2026-05-30 |
| 3. Expense Service Layer & REST API | 4/4 | Complete   | 2026-05-31 |
| 4. Receipt Photo Upload | 3/3 | Complete   | 2026-05-31 |
| 5. Responsive React Web App | 12/12 | Complete    | 2026-05-31 |
| 6. Close v1 gaps (HIST-02/RCPT-02, EXP-01/03) | 5/5 | Complete    | 2026-05-31 |

---
*Roadmap created: 2026-05-30*
*Coverage: 40/40 v1 requirements mapped — no orphans, no duplicates*
