---
phase: 5
slug: responsive-react-web-app
created: 2026-05-31
status: pending
---

# Phase 5 — Human UAT & Deferred Items

> Items that **cannot** be verified by the local autonomous build/test loop (Docker daemon and
> the Dockerized Django+Postgres backend are not running on the dev Windows host — project
> `CLAUDE.md`). The frontend's `npm install` / `vite build` / Vitest / `npm run tokens` all run
> locally, so every plan ships real automated `<verify>` commands; the items below are the
> residue that needs a human + a running backend, mirroring Phase 4's deferred Docker smoke.

---

## Deferred verification (needs a running backend / Docker daemon)

### UAT-1 — SPA ↔ live API end-to-end
**Requirements proven:** EXP-02, HIST-01, HIST-02, RPT-01, RPT-02 (live wiring).
**Why deferred:** needs the Dockerized Django + Postgres backend running; daemon/Postgres absent locally.
**Steps:**
1. `docker compose up -d` (brings up `web` + `db`; if the `frontend` service exists, it is built too).
2. In a browser at the Vite dev URL (`npm run dev`, proxy `/api → :8000`) OR the served `frontend` container:
   register → login → create a trip (guided setup) → add an expense (the A→H survey) →
   view balances → open the expense detail → view history → view reports → record a settle-up.
3. Verify every on-screen amount **matches the server** (no client-computed totals), the
   directed-edge claim text is correct, and a soft-deleted expense shows struck-through + Restore.
4. Confirm layouts at mobile **390px** and desktop **1280px**: no horizontal scroll, side-rail on
   desktop, bottom-nav on mobile.

### UAT-2 — Frontend Docker image smoke
**Requirements proven:** delivery (docker parity).
**Why deferred:** Docker daemon not running locally (`docker compose config` validates only).
**Steps:**
1. `docker compose build frontend`
2. `docker compose up -d`
3. The SPA is reachable from the `frontend` service and `/api` is proxied to `web`.

### UAT-3 — `[ASSUMED]` backend behaviours to confirm live (RESEARCH Assumptions A1/A5/A7)
- **A1 — CSRF cookie/header names** are Django defaults `csrftoken` / `X-CSRFToken` (base.py sets
  no override). Confirm a POST after a bootstrap GET succeeds (no `403 "CSRF Failed"`).
- **A5 — login invalid-credentials returns HTTP 400** (DRF non-field error), NOT 401. Confirm a
  wrong-password login shows the inline «Неверный email или пароль» and does **not** trigger the
  refresh→/login interceptor.
- **A7 — `Intl.NumberFormat` locale/parts** match the mockups (`+€142.50` with `.cur`/`.minor`
  spans). Confirm against `design/balances.html` rendered with the generated `tokens.css`.

> A2 (`AMBIGUOUS_MULTI_PAYER_NETTING`) and A3 (`REASON_REQUIRED` / `AUDIT_ACTOR_REASON_REQUIRED`)
> were **RESOLVED during planning** by reading `domain/errors.py` + `backend/apps/expenses/exceptions.py`
> directly — these are confirmed real constants, not assumptions. No live confirmation needed.

---

## Backend follow-ups (documented, NOT built in Phase 5 — frontend-only boundary)

> A concurrent session is editing `backend/apps/expenses/{services,serializers,views}.py` (Phase-4
> code review). To avoid file collisions, **no Phase-5 plan/task creates or modifies any file under
> `backend/`, `domain/`, or the Python `tests/`.** The items below are the backend changes that would
> let the SPA render richer data; they are queued as follow-ups, and the Phase-5 UI is built + tested
> against the **full contract shape** via MSW fixtures so it renders gracefully when these land.

### FOLLOW-UP-1 — Expense GET-detail breakdown + input rows (HIST-02 live wiring)
**Today:** `GET /api/expenses/:id/` via `ExpenseReadSerializer` returns only the bare row
`[id, trip, category, date, total, status, created_by, created_at]` — NO `breakdown`, NO
participations/payments/alcohol input rows. The rich `{expense, breakdown:{per_individual,
per_payer_charge, per_payer_balance}, balances}` shape is returned ONLY by the composite POST.
**Follow-up:** have the retrieve action also return the computed `breakdown` + `balances` (reuse the
existing engine compute via `services._serialize_expense_result`), and add the `participations` /
`payments` / `alcohol` **input rows** so the SPA can render "кто ел / кто пил / кто платил"
(cheap, no new math). Optionally extend the engine breakdown to expose per-person food/alcohol
components (larger — drop that column until then).
**Phase-5 resolution:** the expense-detail UI is **built to render the FULL contract shape** and
**tested against full-shape MSW fixtures** (this satisfies the HIST-02 validation entry). The detail
query is wired to `GET /api/expenses/:id/`; breakdown/input sections render gracefully empty/skeleton
if the live backend returns only the bare row today. HIST-02 is delivered as a built + tested UI;
live wiring joins this follow-up + UAT-1.

### FOLLOW-UP-2 — Reports grand-total / pct / count / per-payer net+name (RPT-01/02 enrichment)
**Today:** `GET /api/trips/:id/reports/` returns only `{by_category:[{category,name,total}],
by_payer:[{payer,total}]}` — no grand `total`, no `pct`/`count`, no `net`/`name` on payer.
**Phase-5 resolution (no backend change required):** the by-person "Чистый баланс" column is composed
client-side by joining `['balances', id]` `per_payer[].balance`; payer/category names come from
`GET /api/persons/?trip=` + the category map; the bar `--v` fraction is a **presentation ratio**
`Number(total)/Number(maxTotal)` (display scaling, not ledger math). No client summation of money.

### FOLLOW-UP-3 — Trip-list per-card net position (`myPosition`) — trips screen
**Today:** `GET /api/trips/` returns plain `Trip` rows `[id,name,currency,status,created_at]` — no
per-trip net position, no `members[]`/`payerNodes[]`/`minorUnits`.
**Phase-5 resolution:** the `TripCard` net-position chip is **dropped/deferred** (rendering it would
need N extra `/balances/` calls). `minorUnits` is derived from `currency` via `Intl`. Members come
from `GET /api/persons/?trip=`; payer nodes = persons with `settled_by === null`.

### FOLLOW-UP-4 — Unified history feed + per-day tally + audit-trail endpoint
**Today:** history is two separate cursor feeds (`/api/expenses/?trip=` + `/api/settlements/?trip=`),
no server day-grouping/tally, no expense audit endpoint.
**Phase-5 resolution:** the SPA fetches both feeds, **merges + sorts + day-groups client-side**
(non-monetary presentation). NO per-day money tally (omit — summing would be client money math).
The AuditPanel is dropped (no endpoint).
