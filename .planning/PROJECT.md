# Trip Budget Planner

## What This Is

A shared-expense tracker for group trips. A group configures a trip (an "epoch") — its
participants, who pays for whom, and the currency — then logs shared expenses (restaurant
bills, store/market purchases, excursions/rentals). For each expense the app splits the cost
across only the people who actually took part, rolls each person's share up to their
responsible payer, nets the balances pairwise, and shows **who owes whom and how much** — so
nobody has to do manual receipt math.

The first economic subject is the author's own 6-person trip to a Greek island (3 married
couples, where one spouse pays for the pair). It starts as a mobile-responsive web app,
later becomes a Telegram group bot, and eventually a cross-platform mobile app. It is a pet
project now, but is intended to grow into a public product.

## Core Value

Accurately answer **"who owes whom, and how much"** for a group's shared trip spending — with
correct handling of partial participation (only those who took part pay), separate alcohol
splits (drinkers ≠ eaters), and multi-payer expenses — so the group never argues over receipts.

If everything else fails, the money math must be **provably correct** and the ledger
**tamper-evident**.

## Requirements

### Validated

<!-- Shipped in a milestone. (Field validation on the real Greek-island trip is the next step — see Current State.) -->

- ✓ Trip setup (epoch): participants, payer overlay (who settles for whom), currency via a guided survey — v1.0
- ✓ User accounts + login; trip membership (managed login-less persons) — v1.0 *(registered-user invite deferred → v2)*
- ✓ Expense entry with all participants pre-selected (toggle chips); per-individual exclusion — v1.0
- ✓ Food/restaurant split among eaters + alcohol sub-split (by-volume / by-item) among drinkers; food = bill − alcohol — v1.0
- ✓ Store/market split + excursion/rental category — v1.0
- ✓ Multi-payer expenses (1..N payers, each with an amount) — v1.0
- ✓ Per-individual roll-up to the responsible payer; pairwise net "who owes whom" — v1.0
- ✓ Full detailed expense history + per-expense breakdown (who ate/drank/paid) — v1.0
- ✓ Immutable audit log + soft-delete (actor + required reason; struck-through display) — v1.0
- ✓ Optional receipt photo per expense (auth-gated, EXIF-stripped) — v1.0
- ✓ Largest-remainder cent rounding (shares sum exactly to the bill total) — v1.0
- ✓ Backend test coverage of all calculation scenarios (100% domain-engine coverage) — v1.0
- ✓ Docker-based local deployment — v1.0 *(compose defined; live `docker compose up` smoke = deferred UAT)*

### Active

<!-- Current scope. Building toward these. All are hypotheses until shipped & validated. -->

**v1.0 MVP shipped** — all initial requirements moved to Validated above. No active milestone scope
yet; run `/gsd-new-milestone` to define v1.1. Candidate next requirements (from Out of Scope / backlog):

- [ ] Telegram group bot (entry-focused) — the next surface after responsive web
- [ ] MEMBER-02: invite **registered** users via a consented invite/link-token endpoint (deferred from v1.0)
- [ ] Operational hardening: run the deferred Docker/Postgres UAT on a container host — DEL-01 live compose smoke, jsonb overlay-snapshot fidelity, receipt media-volume persistence, concurrent-DELETE serialization, CSRF/400/Intl behavioural assumptions

### Out of Scope

<!-- Explicit boundaries. Includes reasoning to prevent re-adding. -->

- Global debt-simplification (minimize number of transfers) — v2; pairwise net matches the user's mental model and is enough for v1
- Telegram group bot — later phase (entry-focused; analytics/history stay on web); web ships first
- Native mobile app (cross-platform, iOS-first) — backlog; web-first delivery
- Multi-currency / FX conversion within a single trip — deferred; one trip = one currency for v1 (default EUR)
- OCR / automatic parsing of receipt photos — photos are attachments only; entry stays manual
- In-app money movement / real settlement (actually transferring funds) — the app computes balances; transfers happen outside it
- Celery + Redis background processing — deferred; not needed at v1 scale, but the architecture stays ready for it

## Context

- **Real first use case:** author (Женя) is one of three paying husbands for a 6-person Greek-island trip. 3 couples: Женя→Галя, Толя→Вика, Тимофей→Юля. Within a couple, one spouse pays; participation in any given expense is still per-individual (a wife can opt out of a meal while her husband eats).
- **Validated calc example (split):** shared table 250€ eaten by 5 (Юля opted out) → 50€/eater → Женя+Галя 100, Толя+Вика 100, Тимофей 50; paid by Тимофей (250) → his own share 50, so he is owed 200 (Женя 100, Толя 100).
- **Validated calc example (netting):** day 1 Женя pays → Толя & Тимофей owe 100 each; day 2 Тимофей pays → Женя & Толя owe 100 each. Net result: Женя ↔ Тимофей cancel to 0; Толя owes Женя 100 and Тимофей 100.
- **Author experience:** Django, Django REST Framework, ReactJS, Postgres, Docker.
- **Design workflow:** UI design is produced **externally** via "Open Design". Claude prepares a detailed design-brief prompt; the author runs it through Open Design, iterates until satisfied, and returns with design files + design tokens. UI implementation is built against those tokens/files (handoff happens at the implementation stage).
- **Trajectory:** pet project validated on the real trip first, then released publicly → architecture, extensibility, and scalability must be taken seriously from the start.

## Constraints

- **Tech stack**: Python / Django + Django REST Framework + Postgres (backend); React, mobile-responsive (frontend, first surface) — author's existing expertise, lowers delivery risk
- **Delivery**: local Docker now; VPS later — incremental hosting
- **Correctness**: full backend test coverage of all calculation scenarios — money math is the core value and must be provably correct
- **Extensibility**: participant count and payer structure are config-driven per trip (4/6/7/8/9… in different variations), never hardcoded — needed for the public product
- **Data integrity**: expenses are immutable in the audit log; soft-delete only, with actor + reason — protect against accidental data loss and provide accountability
- **Design dependency**: UI is built against external design tokens/files produced via Open Design — design and implementation are decoupled by a documented handoff
- **Surface order**: responsive web → Telegram group bot (entry-focused) → native mobile (iOS-first, backlog) — staged delivery

## Key Decisions

<!-- Decisions that constrain future work. -->

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Base entity = individual **person**; per-epoch **payer overlay** (each person has a "settled_by" payer, default self) | Combines per-person flexibility with the couple/payer mechanic; configurable per trip; covers couples, solos, parent+children, everyone-for-themselves | — Pending |
| v1 includes real **user accounts + login** | User chose personal accounts; aligns with the future public release | — Pending |
| **Pairwise net** balances for "who owes whom" (not global minimization) | Matches the user's mental model and worked examples; transparent and simple | — Pending |
| Alcohol split via toggle: **by-volume** (price×qty) or **by-item** (price×count); food = bill − alcohol; alcohol on drinkers, food on eaters | House wine vs full bottles vs shots need different entry; drinkers and eaters are different sets | — Pending |
| **Multi-payer** expenses (1..N payments per expense, each with an amount) | Supermarket case: two people each pay part of one purchase | — Pending |
| **Soft-delete + immutable audit log** (actor + required reason; disabled/struck-through display) | Protect against accidental loss; accountability across a shared ledger | — Pending |
| **Largest-remainder** cent rounding | Split shares must sum exactly to the bill total, no lost/created cents | — Pending |
| **Single currency per trip** (default EUR) | Greece trip; multi-currency deferred | — Pending |
| UI design produced **externally via Open Design**; Claude authors the design-brief prompt | User's chosen design workflow; decouples design from implementation | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

## Current State

**v1.0 MVP shipped (2026-06-01)** — 33 plans, 83 tasks across 6 phases. All verified: the
100%-covered pure `domain/` calc engine (P1), persistence/audit/auth (P2), expense service + REST
API (P3), receipt upload (P4), the responsive React SPA (P5), and the v1 gap-closure (P6 —
expense-detail enrichment for HIST-02/RCPT-02 + the `GET /api/categories/?trip=` endpoint for
EXP-01/EXP-03). Milestone audit: **`tech_debt`** — all prior gaps closed (39/40 requirements
satisfied, cross-phase integration 38/38, E2E flows 9/10), with documented deferrals: the
Docker/Postgres operational UAT (no daemon on this dev host), MEMBER-02 registered-user invite (v2
backlog), and Nyquist frontmatter drift on P1/P2/P4. Stack: Python/Django/DRF/Postgres backend,
React 19/Vite/TypeScript SPA. **Next:** field-validate on the real 6-person Greek-island trip, run
the deferred UAT on a container host, then scope v1.1 (`/gsd-new-milestone`).

---
*Last updated: 2026-06-01 after v1.0 MVP milestone*
