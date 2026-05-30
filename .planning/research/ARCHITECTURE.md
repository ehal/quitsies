# Architecture Research

**Domain:** Shared-expense / group-trip budget tracker ("who owes whom") — Django + DRF + Postgres backend, multi-surface (web → Telegram bot → mobile)
**Researched:** 2026-05-30
**Confidence:** HIGH (data model, calc engine, layering — derived from explicit brief + validated patterns); MEDIUM (balance-materialization tradeoff, future Celery slotting — judgement calls)

---

## Standard Architecture

### System Overview

The system is a **layered monolith** (Django) with one hard internal rule: **money math lives in a pure Python domain layer that does not import Django.** Every surface (web, bot, mobile) talks to the *same* DRF API; the API is the single integration point. Nothing computes balances client-side.

```
┌───────────────────────────────────────────────────────────────────────┐
│                            CLIENT SURFACES                              │
│  ┌──────────────┐     ┌──────────────────┐     ┌────────────────────┐   │
│  │ React Web    │     │ Telegram Bot     │     │ Native Mobile      │   │
│  │ (surface #1) │     │ (surface #2)     │     │ (iOS-first, #3)    │   │
│  └──────┬───────┘     └────────┬─────────┘     └─────────┬──────────┘   │
│         │  HTTPS/JSON          │ HTTPS/JSON              │ HTTPS/JSON    │
└─────────┼──────────────────────┼────────────────────────┼──────────────┘
          │                      │                         │
          └──────────────────────┴─────────────────────────┘
                                 │  (one API contract, token auth)
┌────────────────────────────────▼──────────────────────────────────────┐
│                          DRF API LAYER                                  │
│  Serializers · ViewSets · Auth/Permissions · Pagination · Upload        │
│  (HTTP concern only — translates JSON ⇄ domain DTOs, enforces access)   │
├─────────────────────────────────────────────────────────────────────────┤
│                     APPLICATION / SERVICE LAYER                         │
│  Orchestration: open tx, load ORM rows → domain inputs, call engine,    │
│  persist ledger rows + audit, return results. KNOWS Django ORM.         │
├─────────────────────────────────────────────────────────────────────────┤
│           PURE DOMAIN LAYER  (no Django, no I/O, deterministic)         │
│  split_expense · roll_up_to_payers · net_balances · apply_rounding      │
│  Inputs = plain dataclasses/DTOs · Outputs = plain dataclasses          │
│  100% unit/property-testable. Reused identically by every surface.      │
├─────────────────────────────────────────────────────────────────────────┤
│                      PERSISTENCE  (Django ORM models)                   │
│  Immutable expense ledger · soft-delete status · append-only audit      │
├─────────────────────────────────────────────────────────────────────────┤
│   Postgres        Object/File storage (receipts)     [Redis+Celery]*    │
│   (system of      local FS (v1) → S3-compatible      *future, deferred  │
│    record)        bucket (public)                                       │
└─────────────────────────────────────────────────────────────────────────┘
```

### Component Responsibilities

| Component | Responsibility | Implementation |
|-----------|----------------|----------------|
| **Client surfaces** | Capture input, render balances/history. Never compute money. | React web; python-telegram-bot; Swift/RN mobile |
| **DRF API layer** | HTTP/JSON contract, authN/Z, pagination, file upload. Maps JSON ⇄ DTOs. | DRF ViewSets + Serializers |
| **Service layer** | Orchestrate a use case: open DB transaction, fetch ORM rows, build pure DTOs, invoke domain engine, write ledger + audit, hand result back. | Plain Python modules (`services/`), Django-aware |
| **Domain (calc) engine** | The *correctness core*. Pure functions over DTOs. No ORM, no clock, no randomness. | Pure Python pkg (`domain/`) — installable/importable, zero Django deps |
| **Persistence** | Store immutable expense facts, soft-delete status, append-only audit. | Django models + Postgres |
| **File storage** | Receipt images. Pluggable backend. | `django-storages`: FS now, S3 later |
| **Celery/Redis** (future) | Async work (thumbnails, exports, notifications). Off the request path. | Deferred; see Scaling |

---

## Recommended Project Structure

```
backend/
├── config/                     # Django project (settings, urls, wsgi/asgi)
│   └── settings/               # base / dev / prod split
├── domain/                     # ★ PURE — no `import django` allowed here
│   ├── money.py                #   Money type (int minor units), Decimal helpers
│   ├── dtos.py                 #   ExpenseInput, PaymentInput, ParticipationInput,
│   │                           #     PayerOverlay, BalanceResult, LedgerEntry (dataclasses)
│   ├── split.py                #   split_expense(), alcohol by-volume / by-item
│   ├── rollup.py               #   roll_up_to_payers()
│   ├── balances.py             #   net_balances() (pairwise), simplify_debts() (v2)
│   ├── rounding.py             #   apply_rounding() — largest-remainder / Hamilton
│   └── errors.py               #   domain exceptions (validation, invariants)
├── apps/
│   ├── accounts/               # User, auth, registration
│   ├── trips/                  # Trip(epoch), Membership, Person, PayerOverlay
│   ├── expenses/               # Expense, Payment, Participation, AlcoholLine,
│   │   ├── models.py           #     Category, ReceiptPhoto, AuditLogEntry
│   │   ├── services.py         #   ★ orchestration: ORM ⇄ domain DTOs
│   │   ├── serializers.py
│   │   └── views.py
│   └── settlement/             # balance/settlement read endpoints (recompute or read cache)
├── tests/
│   ├── domain/                 # ★ fast, pure unit + property tests (Hypothesis)
│   └── api/                    # DRF integration tests
└── docker/                     # Dockerfile, compose, entrypoint
```

### Structure Rationale

- **`domain/` is sacrosanct and import-isolated.** A CI check (`grep`/import-linter) forbids `import django` / `import *.models` inside `domain/`. This is the mechanism that *guarantees* the money math is reusable across web/bot/mobile and exhaustively testable without a database. The brief's hardest non-negotiable ("money math must be provably correct") maps directly onto this folder.
- **`services.py` per app** is the only place that bridges ORM ↔ domain. Views stay thin (parse/serialize), models stay dumb (data + soft-delete manager), domain stays pure. This is the mainstream Django "service layer" recommendation and the cleanest seam for testing.
- **`settlement/` is read-only** and contains the recompute logic + (later) cache.

---

## Data Model

### Entities & relationships

```
User ──1:N── Membership ──N:1── Trip (epoch)
                                  │
Trip ──1:N── Person ──(settled_by FK, nullable)──> Person   ← payer overlay (self-ref)
                │
                ├──N:M (through Participation)── Expense
                │
Trip ──1:N── Expense ──1:N── Payment        (multi-payer; sum(Payment.amount)==Expense.total)
                │      ├──1:N── Participation (per-individual; ate? / drank?)
                │      ├──1:N── AlcoholLine   (by-volume OR by-item; food = total − Σalcohol)
                │      ├──N:1── Category       (Food | Store/market | Excursions/rentals)
                │      └──1:N── ReceiptPhoto   (optional attachments)
Expense / Payment / Participation / AlcoholLine ──1:N── AuditLogEntry (append-only)
```

| Entity | Key fields | Notes |
|--------|-----------|-------|
| **User** | id, email, password | Real accounts (v1 decision). Auth principal. |
| **Trip** ("epoch") | id, name, currency (default EUR), created_by | One currency per trip. Tenant boundary. |
| **Membership** | user, trip, role | Links a *login* to a trip. Distinct from Person. |
| **Person** | id, trip, display_name, **settled_by → Person (nullable)**, user (nullable) | **The base economic unit.** `settled_by` self-FK is the payer overlay (see below). `user` links optional login. |
| **Category** | id, trip(or global), name | Food / Store / Excursions. Seedable per trip. |
| **Expense** | id, trip, category, total (minor units), occurred_at, created_by, **status** (active/disabled), note | Immutable after create (edits = new revision row, see audit). |
| **Payment** | id, expense, payer→Person, amount (minor units) | 1..N per expense. Models the multi-payer supermarket case. |
| **Participation** | id, expense, person, **ate** (bool), **drank** (bool) | Per-individual participation. Eaters set, drinkers set — possibly different. |
| **AlcoholLine** | id, expense, mode (volume/item), unit_price, qty_or_count, volume_l (nullable) | Sub-split source. `Σ alcohol` subtracted from total → food base. |
| **ReceiptPhoto** | id, expense, image (FileField), uploaded_by | Optional; attachment only (no OCR). |
| **AuditLogEntry** | id, trip, target_type, target_id, action (create/edit/disable), actor→User, reason, **payload (JSONB snapshot)**, created_at | **Append-only.** Records the full before/after snapshot + actor + required reason. |

### The generic payer overlay (1 payer + N dependents, any size)

This is modeled **without any "Couple" entity** — couples are not special:

- Every `Person` has `settled_by` → another `Person` in the same trip. `NULL`/self means "settles for themselves."
- The set of **distinct `settled_by` targets = the economic subjects** (the payers who actually owe/are owed).
- A "couple" is just *2 Persons sharing one `settled_by`*. A solo is a Person pointing at self. A family of 4 is *4 Persons → 1 payer*. Everyone-for-themselves is *N Persons → N selves*.

This generalizes cleanly to 4/6/7/8/9 in any mix — the first trip (3 payers, 6 persons) is one configuration of the same model, with no code paths specific to "3 couples." Validation: `settled_by` must reference a Person in the same trip; the graph must be flat (a payer's `settled_by` is itself — no chains).

> **Worked example check (250€, 5 eaters):** 5 Participation rows with `ate=true` (Юля `ate=false`). Engine splits 250/5 = 50 per eater → roll up: {Женя,Галя}=100, {Толя,Вика}=100, {Тимофей}=50. One Payment(payer=Тимофей, 250). Tимofей's own share 50 → net owed 200 (100 from Женя's payer, 100 from Толя's payer). Matches the brief exactly.

### Soft-delete + immutable audit — **recommendation: status-flag + append-only audit table (hybrid), NOT full event-sourcing**

Three options were weighed:

| Approach | Audit fidelity | Read simplicity | Complexity | Fit |
|----------|----------------|-----------------|------------|-----|
| **A. Full event-sourcing** (state = fold of events) | Maximal | Needs projections; eventual consistency | High; event versioning, replay infra | Overkill at trip scale |
| **B. Mutable rows + audit table** | Good if every write logs | Simple | Low | Risk: a missed write = silent tamper |
| **C. ★ Immutable expense facts + `status` flag for soft-delete + append-only `AuditLogEntry` with JSONB snapshots** | High (every change is a logged snapshot) | Simple (filter `status=active`) | Low-medium | **Recommended** |

**Recommendation: C.** The `Expense` and its child rows are treated as **immutable facts**: a "delete" sets `status=disabled` (shown struck-through, with deleter + required reason); an "edit" is recorded as a new `AuditLogEntry` capturing a full JSONB snapshot of before/after + actor + reason (and, where edits change money, by superseding rather than mutating — a `superseded_by` pointer or a fresh expense version, kept simple in v1). Hard deletes are never exposed. A custom model manager defaults querysets to `status=active` so the soft-delete flag can't be forgotten (the classic soft-delete bug). This satisfies "tamper-evident ledger" without paying event-sourcing's projection/eventual-consistency tax — which the research flags as overkill for non-CQRS CRUD-scale systems.

---

## The Calculation Engine

### Pure, side-effect-free domain service — **strongly recommended and central**

The engine is a set of **deterministic functions over plain DTOs**, in `domain/`, with **no Django, no DB, no clock, no I/O**. Same inputs → same outputs, always. This is what makes the money math (a) exhaustively unit- and property-testable (Hypothesis), and (b) byte-identical across web, bot, and mobile (they all hit the API which calls this one engine).

**Functions, inputs → outputs:**

```python
# domain/dtos.py — plain dataclasses, no ORM
@dataclass(frozen=True)
class ParticipationInput: person_id: int; ate: bool; drank: bool
@dataclass(frozen=True)
class AlcoholLineInput:  mode: str; unit_price: int; qty: Decimal; volume_l: Decimal | None
@dataclass(frozen=True)
class ExpenseInput:
    total_minor: int
    participations: tuple[ParticipationInput, ...]
    alcohol_lines: tuple[AlcoholLineInput, ...]
    payments: tuple[PaymentInput, ...]      # payer_person_id, amount_minor
@dataclass(frozen=True)
class PayerOverlay: settled_by: Mapping[int, int]   # person_id -> payer_person_id

# domain/split.py
def split_expense(e: ExpenseInput) -> dict[int, int]:
    """person_id -> share in minor units. Alcohol on drinkers (by-volume:
    unit_price*qty*volume, or by-item: unit_price*count); food = total - alcohol on eaters.
    Returns shares that sum EXACTLY to total via apply_rounding()."""

# domain/rollup.py
def roll_up_to_payers(person_shares, overlay: PayerOverlay) -> dict[int, int]:
    """Collapse per-person shares onto their settled_by payer."""

# domain/balances.py
def net_balances(payer_charges, payments) -> list[Edge]:
    """Pairwise net 'who owes whom'. Edge = (debtor_payer, creditor_payer, amount)."""
def simplify_debts(edges) -> list[Edge]:   # v2 only, deferred

# domain/rounding.py
def apply_rounding(ideal_shares: Mapping[int, Decimal], total_minor: int) -> dict[int, int]:
    """Largest-remainder (Hamilton): floor all, distribute leftover minor units to the
    largest fractional remainders so Σ shares == total_minor exactly."""
```

- **Money as integer minor units** (cents) throughout the engine; `Decimal` only for intermediate ratios. No floats. This kills an entire class of rounding bugs.
- **Largest-remainder rounding** is the documented, correct technique for "parts must sum exactly to the total" — confirmed by apportionment literature; this is the brief's explicit requirement.
- **Property tests** assert invariants: `Σ shares == total`, no negative shares, excluded participants get 0, net balances sum to 0, etc.

### Stored vs recomputed balances — **recommendation: RECOMPUTE from the immutable ledger on demand (v1); add a cached projection only if measured slow**

| | Stored/materialized | **Recompute on demand (★ recommended v1)** |
|---|---|---|
| Correctness w/ soft-delete | Must invalidate/recompute on every edit/disable — bug-prone | Always reflects current `status=active` ledger; impossible to drift |
| Audit alignment | Risk of cache disagreeing with ledger | Single source of truth = ledger |
| Read latency | O(1) | O(expenses in trip) — trivial at trip scale (tens–hundreds of rows) |
| Complexity | Invalidation logic + consistency handling | None |

**Recommendation: recompute.** Given (a) the soft-delete + immutable-audit requirement and (b) the tiny per-trip data volume, recomputing balances from the active ledger every read is *simpler and strictly more correct* — there is no cache to invalidate when an expense is disabled or edited. This is the event-sourced "fold over the ledger" benefit without event-sourcing machinery. The result is itself produced by the pure engine, so it's fully tested. **Escape hatch:** if a future public trip ever has thousands of expenses and reads get slow, add a **derived `BalanceSnapshot` projection** (a materialized view rebuilt on write, or a Celery-recomputed cache) — *additively*, behind the same `settlement/` read endpoint, without touching the domain layer. Recompute-first now, materialize-later-if-measured.

---

## API Design (DRF)

### Resource layout

```
POST   /api/auth/login                         token auth (DRF Token / JWT)
GET    /api/trips/                              trips for current user
POST   /api/trips/                              create epoch (name, currency)
GET    /api/trips/{id}/                         trip detail (persons, overlay, categories)
POST   /api/trips/{id}/persons/                 add person (+ settled_by)
PATCH  /api/trips/{id}/persons/{pid}/           reconfigure payer overlay
POST   /api/trips/{id}/members/                 invite/attach a User to a Person

GET    /api/trips/{id}/expenses/                paginated history (active + disabled flagged)
POST   /api/trips/{id}/expenses/                ★ guided expense entry (one composite POST)
GET    /api/trips/{id}/expenses/{eid}/          full breakdown (who ate/drank/paid, split)
POST   /api/trips/{id}/expenses/{eid}/disable/  soft-delete (requires reason) → audit entry
GET    /api/trips/{id}/expenses/{eid}/audit/    audit trail for one expense

POST   /api/trips/{id}/expenses/{eid}/receipts/ multipart upload (optional photo)

GET    /api/trips/{id}/balances/                ★ recomputed pairwise "who owes whom"
GET    /api/trips/{id}/settlement/              same, richer (per-pair detail; v2 simplified)
```

### Guided expense entry — one composite, validated POST

The "guided survey" UX maps to a **single composite create endpoint** whose serializer accepts nested `participations[]`, `alcohol_lines[]`, and `payments[]`. The service layer wraps it in a DB transaction: validate (`Σ payments == total`, participants belong to trip), persist immutable Expense + children, write a `create` audit entry, then return the freshly computed split + new balances so the client renders the result immediately. All participants pre-selected on the client; exclusion = `ate/drank=false`.

- **Pagination:** cursor pagination on history (`occurred_at`, id) — stable under inserts; better than offset for an append-heavy ledger.
- **History shows disabled rows** (flagged), so soft-deletes remain visible per the audit requirement.
- **Receipts:** separate `multipart/form-data` endpoint (don't bloat the JSON create); stored via `django-storages` (FS → S3). Returns a URL the client renders.

---

## Multi-Surface: one backend, one domain

**Principle: the API is the single integration point; bot and mobile are *clients*, not parallel backends.** No surface re-implements money math.

```
React Web ─┐
Telegram   ├──► same DRF API ──► same service layer ──► same PURE domain engine ──► Postgres
Mobile    ─┘     (auth/JSON)        (orchestration)        (correctness core)
```

| Boundary | Communication | Notes |
|----------|---------------|-------|
| Surface ↔ Backend | HTTPS/JSON (REST) | Versioned (`/api/v1/`). Token/JWT auth. The *only* contract. |
| API ↔ Service | In-process function calls | Views thin; services own transactions. |
| Service ↔ Domain | Plain DTOs in/out | The import-isolation boundary; no ORM leaks downward. |

- **Telegram bot** (surface #2, entry-focused): a separate process (`python-telegram-bot`) that is purely an API client — it POSTs guided expense entries and renders balances text. Analytics/history stay on web, as scoped. It can live in the same repo/container but holds **zero** business logic.
- **Mobile** (surface #3, backlog): another API client. Because the engine is server-side, mobile gets identical math for free.
- **Auth across surfaces:** Telegram identity → linked to a `User`/`Person` via an account-link step; bot calls the API with that user's token.

---

## Scaling & Extensibility (public product)

### Multi-trip / multi-tenant isolation

- **`Trip` is the tenant boundary.** Every domain row (Person, Expense, Payment, …) carries `trip_id`; every query is scoped by trip + membership. Access control: a `User` sees a trip only via `Membership`. This row-level scoping is sufficient for a public multi-trip product on a single Postgres — no schema-per-tenant needed at this scale.
- Person/payer structure is **fully config-driven per trip** (no hardcoded couples), so any group shape is just data.

### Where Celery + Redis slot in later (deferred, not v1)

Architecture stays "Celery-ready" but ships without it. Natural future async jobs, all *off the request path*:
- Receipt **thumbnail generation / image processing** after upload.
- **CSV/PDF export** of a trip's history & settlement.
- **Notifications** (email / Telegram push when an expense is added).
- Optional **`BalanceSnapshot` recompute** if/when recompute-on-read is measured slow.
Adding Celery is additive: a broker (Redis), a worker container, `@shared_task` functions in the service layer. The pure domain engine is untouched.

### Image storage strategy

`django-storages` with a swappable backend: **local filesystem volume in v1 Docker**, **S3-compatible bucket** (S3 / Cloudflare R2 / MinIO) for the public release. Serve via signed URLs / CDN later. `ReceiptPhoto.image` is a `FileField`, so the switch is config-only.

### Scaling table

| Scale | Adjustments |
|-------|-------------|
| 0–1k users | Single Django container + Postgres + FS storage. Recompute balances on read. Monolith is correct. |
| 1k–100k users | Move receipts to S3/R2 + CDN. Add Redis cache + Celery for exports/notifications/thumbnails. Postgres read replica if needed. Add `BalanceSnapshot` only if profiling shows recompute is hot. |
| 100k+ users | Postgres connection pooling (pgbouncer), partition audit log by trip/date, async API (ASGI). Tenancy still row-level; revisit only if a single trip grows pathologically large (unlikely for trips). |

### Scaling priorities

1. **First bottleneck: image storage / serving**, not compute. Move receipts off the app server (S3 + CDN) before anything else.
2. **Second: history list queries** on large trips — already handled by cursor pagination + `trip_id` index; add `BalanceSnapshot` projection only if recompute-on-read is measured slow.

---

## Anti-Patterns

### Anti-Pattern 1: Money math in the views/serializers (or, worse, in clients)
**What people do:** Compute splits/balances in DRF serializers or in the React/bot client.
**Why it's wrong:** Untestable in isolation, drifts between surfaces, float bugs, can't be property-tested.
**Do instead:** All math in the pure `domain/` engine; surfaces only display server-computed results.

### Anti-Pattern 2: Float arithmetic for money / ad-hoc rounding
**What people do:** `total / n` in floats, round each share independently.
**Why it's wrong:** Shares don't sum to the total (lost/created cents) — fails the core "provably correct" requirement.
**Do instead:** Integer minor units + `Decimal` intermediates + largest-remainder (Hamilton) rounding so Σ shares == total exactly.

### Anti-Pattern 3: Mutating/hard-deleting expenses
**What people do:** `Expense.objects.filter(...).delete()` or in-place edits.
**Why it's wrong:** Destroys the tamper-evident audit trail; the brief forbids it.
**Do instead:** Immutable facts + `status` soft-delete + append-only `AuditLogEntry` with actor + reason; default manager hides disabled rows so the flag is never forgotten.

### Anti-Pattern 4: Modeling "Couple" as a first-class entity
**What people do:** A `Couple` table with two FKs.
**Why it's wrong:** Doesn't generalize to solos/families/4-9-person variations; special-cases the calc.
**Do instead:** Generic `Person.settled_by → Person`; distinct targets are the economic subjects.

### Anti-Pattern 5: Letting the bot/mobile become a second backend
**What people do:** Re-implement entry validation or balance logic in the Telegram bot.
**Why it's wrong:** Two sources of truth → divergent, untested math.
**Do instead:** Bot/mobile are thin API clients; one backend, one engine.

---

## Integration Points

### External Services

| Service | Integration Pattern | Notes |
|---------|---------------------|-------|
| Telegram Bot API | Separate client process → calls own DRF API | python-telegram-bot; account-link to User; entry-focused only |
| Object storage (S3/R2/MinIO) | `django-storages` FileField backend | FS in v1; config-only switch; signed URLs later |
| Redis + Celery (future) | Broker + worker container; `@shared_task` | Deferred; thumbnails/exports/notifications |

### Internal Boundaries

| Boundary | Communication | Notes |
|----------|---------------|-------|
| DRF views ↔ service layer | In-process calls | Views thin; services own DB transactions |
| Service layer ↔ pure domain | Plain DTOs (dataclasses) | **Import-isolated**: `domain/` must not import Django (CI-enforced) |
| Domain ↔ persistence | None (domain never touches ORM) | Services translate ORM rows ⇄ DTOs |

---

## Suggested Build Order

Dependency-ordered; informs phase structure. Earlier items unblock later ones.

1. **Pure domain engine + its tests** (`domain/`, no Django). `split_expense`, `roll_up_to_payers`, `net_balances`, `apply_rounding`. Exhaustive unit + property tests covering the brief's worked examples (partial participation, alcohol by-volume/by-item, multi-payer, netting, rounding edges). *Build this first — it's the core value and has zero dependencies.*
2. **Persistence + accounts/trips** — Django models (User, Trip, Membership, Person+overlay, Category), soft-delete manager, append-only audit table, migrations, Docker/Postgres. Establishes the tenant boundary and payer overlay.
3. **Expense persistence + service layer** — Expense/Payment/Participation/AlcoholLine models; the ORM⇄DTO translation services that feed the engine and write audit entries within transactions.
4. **DRF API** — auth, trip/person CRUD, the guided composite expense-entry endpoint, recomputed balances/settlement endpoints, cursor-paginated history (active + disabled).
5. **Receipt upload** — `django-storages` FileField, multipart endpoint (FS backend).
6. **React web (surface #1)** — built against external Open Design tokens; consumes the API. Guided entry → history → balances.
7. **Telegram bot (surface #2)** — thin API client, entry-focused.
8. **(Backlog) Mobile #3; (deferred) Celery/Redis, S3 storage, debt-simplification v2.** All additive, no domain-layer changes.

---

## Sources

- Decoupling business logic from the Django ORM — Buttondown (Carlton Gibson): https://buttondown.com/carlton/archive/decoupling-your-business-logic-from-the-django-orm/ (HIGH)
- Django service-layer / repository pattern overviews — CraftedStack, Leapcell, Sensidev: https://craftedstack.com/blog/python/design-patterns-repository-service-layer-specification/ , https://leapcell.io/blog/does-your-django-project-really-need-a-service-layer , https://sensidev.com/blog/django-service-layer/ (MEDIUM)
- Event sourcing for audit trails + when it's overkill — Azure Architecture Center, EventSourcingDB ("Soft Delete Is a Workaround"): https://learn.microsoft.com/en-us/azure/architecture/patterns/event-sourcing , https://docs.eventsourcingdb.io/blog/2026/02/09/soft-delete-is-a-workaround/ (MEDIUM)
- Soft delete vs hard delete tradeoffs — koder.ai: https://koder.ai/blog/soft-deletes-vs-hard-deletes (MEDIUM)
- Splitwise debt-simplification (pairwise net + NP-complete minimization, ≤ n-1 transfers heuristic) — Medium (Mithun Mohan K), Splitwise blog: https://medium.com/@mithunmk93/algorithm-behind-splitwises-debt-simplification-feature-8ac485e97688 , https://blog.splitwise.com/2012/09/14/debts-made-simple/ (MEDIUM)
- Largest-remainder / Hamilton method for sum-preserving rounding — Wikipedia, PyPI `largest-remainder`: https://en.wikipedia.org/wiki/Largest_remainder_method , https://pypi.org/project/largest-remainder/ (HIGH)
- Project brief: `.planning/PROJECT.md` (HIGH — source of truth)

---
*Architecture research for: group-trip shared-expense tracker (Django/DRF/Postgres, multi-surface)*
*Researched: 2026-05-30*
