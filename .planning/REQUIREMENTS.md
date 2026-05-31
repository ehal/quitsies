# Requirements: Trip Budget Planner

**Defined:** 2026-05-30
**Core Value:** Accurately answer "who owes whom, and how much" for a group's shared trip spending — with correct handling of partial participation, separate alcohol splits, and multi-payer expenses — provably correct and tamper-evident.

## v1 Requirements

Requirements for the initial release (the real Greek-island trip). Each maps to roadmap phases.

### Trip Setup (TRIP)

- [x] **TRIP-01**: User can create a trip ("epoch") with a name and a single currency (default EUR)
- [x] **TRIP-02**: User can configure a trip via a guided setup survey — participants, the payer overlay (who settles for whom), and currency
- [x] **TRIP-03**: User can reconfigure a trip's participants/overlay without altering already-recorded expenses (the overlay is snapshotted per expense)
- [x] **TRIP-04**: User can list their trips and switch between them; trips are fully isolated from one another

### Accounts & Access (AUTH)

- [x] **AUTH-01**: User can register an account with email and password
- [x] **AUTH-02**: User can log in and stay logged in across sessions (httpOnly JWT cookie)
- [x] **AUTH-03**: User can log out
- [x] **AUTH-04**: Only authenticated members of a trip can view or modify that trip's data

### Participants & Payer Overlay (MEMBER)

- [x] **MEMBER-01**: A trip participant may optionally be linked to a user account, or be a "managed" person without login
- [~] **MEMBER-02**: User can add managed participants and invite registered users to a trip; any logged-in trip member can add/edit expenses — *Partial: managed-participant + any-member add/edit clauses delivered (Phase 3); "invite registered users" deferred to a consented invite/link-token endpoint after CR-03 removed unauthenticated account-linking from guided setup (see STATE follow-up)*
- [x] **MEMBER-03**: Each participant has a "settled_by" payer (default self), configurable per trip; distinct payers are the economic subjects balances roll up to
- [x] **MEMBER-04**: The payer overlay supports arbitrary "1 payer + N dependents" shapes, scaling beyond 6 people (4/7/8/9…) as configuration

### Expense Entry (EXP)

- [x] **EXP-01**: User can add an expense with a category, date, and amount
- [x] **EXP-02**: On entry all participants are pre-selected (toggle chips); user can exclude any participant — participation is per-individual
- [x] **EXP-03**: User can categorize an expense as Food, Store/market, or Excursion/rental (categories extensible)
- [x] **EXP-04**: User can edit an existing expense; the change is recorded in the audit log and balances recompute

### Food & Alcohol Split (FOOD)

- [x] **FOOD-01**: For a food expense, user specifies which participants ate; the food cost splits among eaters
- [x] **FOOD-02**: User can indicate alcohol was consumed and select which participants drank
- [x] **FOOD-03**: User can enter the alcohol amount either by-volume (price per L/0.5L × quantity) or by-item (price × count) via a toggle
- [x] **FOOD-04**: Alcohol splits among drinkers; food = (bill total − alcohol) splits among eaters; food + alcohol = bill total

### Payments (PAY)

- [x] **PAY-01**: User can record who paid an expense
- [x] **PAY-02**: An expense can have multiple payers, each with their own amount (sum of payments = expense total)

### Calculation & Balances (CALC)

- [x] **CALC-01**: System computes each participant's share and rolls it up to that participant's payer
- [x] **CALC-02**: System maintains per-payer balances and a pairwise "who owes whom" net view
- [x] **CALC-03**: All money is computed in exact minor units (no floats); split shares sum exactly to the total via largest-remainder rounding with a deterministic tie-break
- [x] **CALC-04**: Balances net across expenses (взаимозачёт) — mutual debts cancel (canonical netting example holds)
- [x] **CALC-05**: Balances are recomputed from the active ledger (never stored mutably); invariants INV-1..INV-8 always hold
- [x] **CALC-06**: The calculation engine has automated tests covering all CORNER-CASES.md scenarios, including property-based tests for the invariants

### Settle-up (SETTLE)

- [x] **SETTLE-01**: User can record a settle-up payment ("X paid Y amount Z") as a ledger entry that reduces the corresponding balance
- [x] **SETTLE-02**: A settle-up entry appears in history and is reflected in the net balances

### History & Detail (HIST)

- [x] **HIST-01**: User can view the full chronological history of all expenses for a trip
- [x] **HIST-02**: User can open any expense to see its full breakdown (who ate/drank/paid, food/alcohol split, per-payer shares)

### Audit & Soft-delete (AUDIT)

- [x] **AUDIT-01**: User can soft-delete an expense; it is marked disabled (shown struck-through/greyed), contributes 0 to balances, but remains visible
- [x] **AUDIT-02**: Soft-deleting requires a reason and records who deleted it
- [x] **AUDIT-03**: System keeps an immutable, append-only audit log of every create/edit/delete (actor, timestamp, before/after, reason); no hard deletes

### Reports (RPT)

- [x] **RPT-01**: User can view spend summaries by category for a trip
- [x] **RPT-02**: User can view spend summaries by person/payer for a trip

### Receipts (RCPT)

- [x] **RCPT-01**: User can attach an optional receipt photo to an expense
- [x] **RCPT-02**: User can view the receipt photo attached to an expense

### Delivery (DEL)

- [x] **DEL-01**: The backend runs locally via Docker Compose (web + Postgres)

## v2 Requirements

Deferred to a future release. Tracked but not in the current roadmap.

### Surfaces

- **BOT-01**: Telegram group bot (entry-focused; analytics/history stay on web)
- **MOB-01**: Native cross-platform mobile app (iOS-first)

### Capabilities

- **SIMP-01**: Global debt-simplification (minimize number of transfers; opt-in, off by default)
- **EXPORT-01**: Export trip data and summaries to CSV / PDF
- **CUR-01**: Multi-currency / FX conversion within a single trip
- **BG-01**: Background processing (Celery + Redis) for notifications and receipt processing

## Out of Scope

Explicitly excluded. Documented to prevent scope creep.

| Feature | Reason |
|---------|--------|
| In-app money movement / executing real transfers | App computes balances; actual transfers happen outside it |
| Receipt OCR / auto-parsing | Photos are attachments only; entry stays manual |
| Hard delete / silent untracked edits | Violates the tamper-evident audit-log requirement |
| Generic "shares / percentage" splits | Anti-feature (reviewers find them confusing); the payer overlay + per-individual participation covers the real need |
| Recurring expenses | Not relevant at single-trip scope |

## Traceability

Which phases cover which requirements. Populated during roadmap creation.

| Requirement | Phase | Status |
|-------------|-------|--------|
| TRIP-01 | Phase 2 | Complete |
| TRIP-02 | Phase 3 | Complete |
| TRIP-03 | Phase 2 | Complete |
| TRIP-04 | Phase 2 | Complete |
| AUTH-01 | Phase 2 | Complete |
| AUTH-02 | Phase 2 | Complete |
| AUTH-03 | Phase 2 | Complete |
| AUTH-04 | Phase 2 | Complete |
| MEMBER-01 | Phase 2 | Complete |
| MEMBER-02 | Phase 3 | Partial — invite-registered-users deferred |
| MEMBER-03 | Phase 2 | Complete |
| MEMBER-04 | Phase 2 | Complete |
| EXP-01 | Phase 3 | Complete — cross-trip category-id defect hardened in Phase 6 via `GET /api/categories/?trip=` |
| EXP-02 | Phase 5 | Complete |
| EXP-03 | Phase 3 | Complete — real per-trip category ids + names via the Phase 6 categories endpoint |
| EXP-04 | Phase 3 | Complete |
| FOOD-01 | Phase 3 | Complete |
| FOOD-02 | Phase 3 | Complete |
| FOOD-03 | Phase 3 | Complete |
| FOOD-04 | Phase 3 | Complete |
| PAY-01 | Phase 3 | Complete |
| PAY-02 | Phase 3 | Complete |
| CALC-01 | Phase 1 | Complete |
| CALC-02 | Phase 1 | Complete |
| CALC-03 | Phase 1 | Complete |
| CALC-04 | Phase 1 | Complete |
| CALC-05 | Phase 1 | Complete |
| CALC-06 | Phase 1 | Complete |
| SETTLE-01 | Phase 3 | Complete |
| SETTLE-02 | Phase 3 | Complete |
| HIST-01 | Phase 5 | Complete |
| HIST-02 | Phase 5 | Complete — full breakdown (food/alcohol components + who-ate/drank/paid rows) closed in Phase 6 |
| AUDIT-01 | Phase 3 | Complete |
| AUDIT-02 | Phase 3 | Complete |
| AUDIT-03 | Phase 2 | Complete |
| RPT-01 | Phase 5 | Complete |
| RPT-02 | Phase 5 | Complete |
| RCPT-01 | Phase 4 | Complete |
| RCPT-02 | Phase 4 | Complete — receipt reference on the expense-detail response (visible on reload) closed in Phase 6 |
| DEL-01 | Phase 2 | Complete |

**Note on cross-cutting requirements:** RPT-01/RPT-02 (reports) and AUDIT-01/AUDIT-02 (soft-delete) require backend endpoints built in Phase 3 and Phase 2/3 respectively, but are mapped to the phase where they become a verifiable user-observable capability. RPT-01/02 backend summaries are exposed in Phase 3 and surfaced to the user in Phase 5; AUDIT-01/02 soft-delete behavior (contributes 0, struck-through, actor+reason) is delivered and verifiable at the Phase 3 API. Each requirement is mapped to exactly one phase to keep coverage unambiguous.

**Coverage:**
- v1 requirements: 40 total
- Mapped to phases: 40 ✓
- Unmapped: 0 ✓

Per-phase counts: Phase 1 = 6 | Phase 2 = 12 | Phase 3 = 15 | Phase 4 = 2 | Phase 5 = 5 (total 40).

**Closed/hardened in Phase 6 (no new requirements):** Phase 6 ("Close v1 gaps") added **zero** v1 requirements — the 40-total/40-mapped/0-unmapped coverage above is unchanged. It closed/hardened four already-mapped requirements end-to-end, annotated in the Status column above: **HIST-02** (full who-ate/drank/paid + food/alcohol breakdown on the expense-detail response) and **RCPT-02** (receipt reference on that response, visible on reload) — both flagged PARTIAL by the v1.0 milestone audit and now fully satisfied; plus **EXP-01** and **EXP-03** (the latent cross-trip category-id defect, hardened via the `GET /api/categories/?trip=` endpoint with real per-trip category ids + names). The primary-phase mapping is left as-is so per-phase coverage stays unambiguous; Phase 6 is recorded as the closing/hardening work, not a re-map.

---
*Requirements defined: 2026-05-30*
*Last updated: 2026-05-31 — Phase 6 traceability reconciliation (HIST-02/RCPT-02 closed, EXP-01/EXP-03 hardened; MEMBER-02 stays Partial; 40-total coverage unchanged)*
