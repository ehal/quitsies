# Phase 5: Responsive React Web App - Pattern Map

**Mapped:** 2026-05-31
**Files analyzed:** ~70 new files (greenfield `frontend/`) grouped into ~25 file-groups
**Analogs found:** 25 / 25 groups have an analog (design mockup + screen spec + design-system.css, OR backend serializer/view)

> **Greenfield note.** There is **no existing `frontend/` code** in this repo. So "closest analog" here is not another React file — it is:
> 1. the **design handoff** (`design/*.html` mockups + `design/docs/screens/*.md` specs + `design/design-system.css` class vocabulary + `design/tokens.json`) for every UI/component/screen file, and
> 2. the **backend DRF contract** (`backend/apps/*/serializers.py`, `views.py`, `services.py`) for every data-layer / zod-DTO / typed-client file.
>
> The design specs are *implementation-ready* (component tree, local vs server state, classes, a11y, gotchas), so each screen file's analog is its `design/docs/screens/<name>.md` + `<name>.html`. The single highest-value job of this map is **reconciling the design's idealized API field names to the real backend names** (see "Shared Pattern: API field-name reconciliation" — this is where plans will go wrong if they trust the design docs verbatim).

---

## File Classification

### Build pipeline / config (role: config)

| New file (under `frontend/`) | Role | Data Flow | Closest Analog | Match |
|---|---|---|---|---|
| `style-dictionary.config.{js,mjs}` | config | transform/build | `design/tokens.json` (DTCG input) + `:root` block of `design/design-system.css` (target names) | exact (the `:root` block IS the required output) |
| `src/styles/tokens.css` (generated, committed) | config | transform output | `design/design-system.css` lines 21-73 (`:root`) | exact |
| `src/styles/design-system.css` (ported, `:root` stripped) | config | n/a | `design/design-system.css` (verbatim, minus `:root`) | exact |
| `vite.config.ts` (dev proxy `/api`) | config | request-response | CONTEXT decision (proxy `/api → http://localhost:8000`); no repo analog | role-match |
| `package.json` / `tsconfig*.json` / `vitest` setup | config | n/a | CONTEXT stack table + project `CLAUDE.md` versions | role-match |
| `Dockerfile` + `frontend` service in `docker-compose.yml` | config | n/a | existing `docker-compose.yml` (web/db services) — append a service | role-match |

### Data layer (role: service/store; data flow: request-response / CRUD)

| New file | Role | Data Flow | Closest Analog | Match |
|---|---|---|---|---|
| `src/api/client.ts` (axios instance, `withCredentials`, CSRF + 401-refresh interceptor) | service | request-response | CONTEXT auth-transport decision + `backend/apps/accounts/urls.py` (`/api/auth/token/refresh/`) | role-match |
| `src/api/dto/*.ts` (zod schemas) | model | transform | `backend/apps/{expenses,trips,accounts}/serializers.py` + the dict-builders in `services.py` (ground-truth field names) | exact (mirror serializer fields) |
| `src/api/endpoints/*.ts` (typed call wrappers) | service | request-response | `backend/apps/{expenses,trips}/urls.py` + `views.py` (routes + status codes) | exact |
| `src/api/queryKeys.ts` + TanStack Query hooks | store | CRUD/cache | CONTEXT query-key list (`['trips']`, `['balances',id]`, …) | role-match |
| `src/api/errors.ts` (map `400 {code,detail}` / 401 / 403 / 5xx → UI) | utility | transform | `backend/apps/expenses/exceptions.py` + `views.py` `_CONFLICT_CODES`/409 | exact |

### Auth & app context (role: provider/hook)

| New file | Role | Data Flow | Closest Analog | Match |
|---|---|---|---|---|
| `src/auth/ProtectedRoute.tsx` | route guard | request-response | `login.md` (redirect rules) + `backend` 401/403 behavior | role-match |
| `src/auth/SessionProvider` / `useSession` | provider | event-driven | `GET /api/auth/user/` (`UserDetailsSerializer` → `{id,email}`) | exact |
| `src/trip/ActiveTripProvider` / `useActiveTrip` | provider | request-response | `balances.md` + `trips.md` ("rootless" vs trip-context shell) | role-match |

### Primitives (role: component; data flow: presentation)

All primitives are **thin wrappers over `design-system.css` classes**. Analog = the class block in `design/design-system.css` + the usage in the mockups.

| New component | Role | `design-system.css` analog (line range) | Match |
|---|---|---|---|
| `AppShell` (+ `side-rail`/`app-header`/`bottom-nav`/`page-head` variants) | component | `.app` … `.page-head` (L126-275) + every mockup's shell block (e.g. `balances.html` L103-352) | exact |
| `Money` (the ONLY money renderer) | component | `.money`/`.cur`/`.minor`/`.lg`/`.md`/`.credit`/`.debit`/`.settled` (L105-121) | exact |
| `Button` | component | `.btn` + variants (L302-325) | exact |
| `Card` | component | `.card` + `.card-pad`/`.flat`/`.sunken`/`.card-link` (L288-299) | exact |
| `Field`/`Input`/`Select` | component | `.field`/`.label`/`.hint`/`.input`/`.select`/`.input-error`/`.field-error`/`.input-affix` (L327-348) | exact |
| `Chip` (the only pill) | component | `.chip`/`.is-on`/`.is-off` (L350-363) | exact |
| `Avatar` | component | `.avatar`/`.sm`/`.lg`/`.payer` (L365-375) | exact |
| `Row` / `Edge` / `DebtEdge` | component | `.row`/`.edge`/`.arrow`/`.edge-amt` (L377-388) + `balances.html` `.edge-*` (L52-99, 211-256) | exact |
| `Status` | component | `.status`/`.credit`/`.debit`/`.settled`/`.ico` (L390-395) | exact |
| `Tag` | component | `.tag` (L397-399) | exact |
| `Segmented` | component | `.segmented`/`button.active` (L401-409) | exact |
| `Sheet` + `Scrim` | component | `.sheet-scrim`/`.sheet`/`.sheet-grip` + dialog media query (L411-428) | exact |
| `Skeleton` | component | `.skeleton` + `@keyframes shimmer` (L430-437) | exact |
| `EmptyState` | component | `.empty`/`.empty-art` (L439-443) | exact |
| `Toast` | component | `.toast`/`.success`/`.dot` (L445-456) | exact |
| `Banner` | component | `.banner`/`.error`/`.info` (L458-462) | exact |
| `Reconcile` | component | `.reconcile` (L464-465) | exact |
| `ErrorState` (403 / session / 5xx variants) | component | `states.md` component tree + `.banner.error` / `.card.flat` lock card | role-match (composed from `Banner`+`Card`) |
| `Icon` (inline line-SVG set) | component | the inline `<svg>`s in every mockup (e.g. `balances.html` L108-138, 217) | exact (hand-port) |

### Screens (role: component/route; data flow: request-response + local state)

| New screen | Role | Data Flow | Closest Analog (spec + mockup) | Match |
|---|---|---|---|---|
| `AuthPage` (`/login`⇄`/register`) | route | request-response (mutation) | `login.md` + `login.html` | exact |
| `TripsPage` (`/trips`) | route | CRUD (list) | `trips.md` + `trips.html` | exact |
| `CreateTripPage` (`/trips/new`) | route | request-response (mutation) + local reducer | `create-trip.md` + `create-trip.html` | exact |
| `BalancesPage` ⭐ (`/trips/:id/balances`) | route | request-response (query) | `balances.md` + `balances.html` (GOLD) | exact |
| `AddExpensePage` ⭐ (`/trips/:id/expenses/new`) | route | request-response (mutation) + `useReducer` state machine | `add-expense.md` + `add-expense.html` | exact |
| `ExpenseDetailPage` (`/trips/:id/expenses/:id`) | route | request-response (query) + receipt upload | `expense-detail.md` + `expense-detail.html` | exact |
| `HistoryPage` (`/trips/:id/history`) | route | CRUD (infinite/cursor) | `history.md` + `history.html` | exact |
| `ReportsPage` (`/trips/:id/reports`) | route | request-response (query) + tab state | `reports.md` + `reports.html` | exact |
| `SettlePage` (`/trips/:id/settle`) | route | request-response (mutation) | `settle-up.md` + `settle-up.html` | exact |
| States gallery primitives | component | event-driven (query lifecycle) | `states.md` + `states.html` | exact |

### Tests (role: test; data flow: n/a)

| New test file | Role | Data Flow | Closest Analog | Match |
|---|---|---|---|---|
| `*.test.ts(x)` (survey reducer, tally echo, zod parsing, Money formatting, route guards, error mapping) | test | n/a | **No existing frontend tests.** Transferable conventions from the backend pytest suite (see "Shared Pattern: Testing") + CONTEXT testing decision | partial (no React-test analog; conventions only) |

---

## Pattern Assignments

### `src/styles/tokens.css` + `style-dictionary.config` (config, transform)

**Analog:** `design/tokens.json` (DTCG source) → must regenerate the **exact `:root` block** of `design/design-system.css`.

**Target output (the generated `tokens.css` must reproduce this `:root` verbatim — `design/design-system.css` L21-73):**
```css
:root {
  --bg: oklch(98.5% 0.004 75);
  --surface: oklch(100% 0 0);
  --surface-sunken: oklch(97% 0.005 75);
  --surface-raised: oklch(100% 0 0);
  --fg: oklch(23% 0.012 50); --fg-muted: oklch(48% 0.012 56); --fg-subtle: oklch(60% 0.010 60);
  --border: oklch(91% 0.006 70); --border-strong: oklch(84% 0.008 68);
  --accent: oklch(64% 0.170 34); --accent-hover: oklch(57% 0.165 33); --accent-press: oklch(52% 0.155 32);
  --accent-weak: oklch(96.5% 0.024 42); --accent-ring: oklch(64% 0.170 34 / 0.32); --on-accent: oklch(100% 0 0);
  --credit: oklch(46% 0.082 172); --credit-weak: oklch(95.5% 0.030 174);
  --debit: oklch(56% 0.130 52); --debit-weak: oklch(96% 0.038 64);
  --danger: oklch(56% 0.185 27); --danger-weak: oklch(96% 0.032 27);
  --sp-1: 4px; /* … --sp-16: 64px */
  --r-sm: 8px; --r-md: 12px; --r-lg: 16px; --r-xl: 20px; --r-pill: 999px;
  --e1: …; --e2: …; --e3: …;
  --font-display: "Plus Jakarta Sans", …; --font-body: …; --font-mono: ui-monospace, …;
  --dur-fast: 120ms; --dur-base: 180ms; --dur-slow: 220ms;
  --ease-out: cubic-bezier(0.16,1,0.3,1); --ease-inout: cubic-bezier(0.4,0,0.2,1); --ease-spring: cubic-bezier(0.34,1.4,0.64,1);
  --container: 480px; --rail-w: 280px; --shell-max: 1320px;
}
```

**Token-gap reconciliation (CONTEXT decision — the build-input `tokens.json` must be EXTENDED, not the hand-tuned CSS):** `design/tokens.json` is **missing or drifted** vs the hand-tuned `:root`. Concrete diffs the planner must close in a copied build-input `tokens.json`:
- **Missing semantic tokens:** `surface-raised`, `accent-ring` (not present in `tokens.json` `color.semantic`).
- **Value drift `tokens.json` → hand-tuned CSS:** `bg` (`99% 0.004 75` → `98.5% 0.004 75`), `credit` (`teal.600 = 47% 0.075 172` → `46% 0.082 172`), `credit-weak` (`95% 0.03 175` → `95.5% 0.030 174`), `debit` (`amber.600 = 60% 0.120 60` → `56% 0.130 52`), `debit-weak` (`96% 0.035 72` → `96% 0.038 64`), `danger-weak` (`96% 0.03 27` → `96% 0.032 27`).
- **`ease-spring` drift:** `tokens.json` `[0.34, 1.56, 0.64, 1]` vs hand-tuned CSS `cubic-bezier(0.34, 1.4, 0.64, 1)` — align to the CSS value (verify against `balances.html`).
- **Naming:** SD must emit **flat names** (`--bg`, `--sp-1`, `--r-sm`, `--e1`, `--accent-weak`) — a custom name transform, NOT SD's default dotted/dashed path names. The `space`/`radius`/`shadow` token keys (`1,2,3…`, `sm,md,lg`, `e1,e2,e3`) map to `--sp-1`, `--r-sm`, `--e1`.

**Port rule:** `frontend/src/styles/design-system.css` = `design/design-system.css` **verbatim minus its `:root`**; import order is `tokens.css` first, then `design-system.css`. Keep the `@import` Google-Fonts line (or self-host later — non-blocking).

---

### `src/api/dto/*.ts` (model, transform) — THE GROUND-TRUTH RECONCILIATION

**Analog:** `backend/apps/{trips,expenses,accounts}/serializers.py` + the response dict-builders in `backend/apps/expenses/services.py`. **Mirror these field names, NOT the design docs'.**

**Balances DTO** — analog `compute_trip_balances` (`backend/apps/expenses/services.py` L268-281). **Real shape (authoritative):**
```python
return {
    "per_payer": [{"payer": pid, "balance": str(...)} for ...],   # NOT "perPayer" / "net"
    "edges": [{"debtor": ..., "creditor": ..., "amount": str(...)} for ...],  # NOT from/to PayerId
}
```
> Design docs say `{ perPayer:[{payerId, net}], edges:[{fromPayerId, toPayerId, amount}] }`. **Wrong.** Real keys are `per_payer[].payer`, `per_payer[].balance`, `edges[].debtor`, `edges[].creditor`, `edges[].amount`. Money is a **string**. There is no top-level "sums to zero" flag — the `.net-foot` reconciliation line is a UI-only trust signal (server guarantees the sum; the client renders the line, does not compute it).

**Reports DTO** — analog `compute_trip_reports` (`services.py` L318-336):
```python
return {"by_category": [{"category": id, "name": str, "total": str}],
        "by_payer":    [{"payer": id, "total": str}]}
```
> Design `reports.md` invents `{ total, byCategory:[{category,amount,pct,count,comped?}], byPayer:[{payerId,name,paid,net}] }`. **Real backend has only `by_category[].{category,name,total}` and `by_payer[].{payer,total}`** — NO `pct`, NO `count`, NO `comped`, NO `total` grand-sum, NO `net` in reports. The "Чистый баланс" column + the `--v` bar fractions the spec wants must be **composed client-side from `['balances', id]` (`per_payer[].balance` for net) + a max-of-`by_payer` ratio**. Flag to planner: either (a) the report screen reads BOTH `/reports/` and `/balances/`, or (b) `--v` is derived as `total / max(total)` from `by_payer` — and the spec's claim "the client does not compute the ratio" is **not satisfiable against the current backend** (the ratio is not returned). The "settle-up is not spend / excluded from category totals" rule holds (settlements never enter `compute_trip_reports`).

**Expense breakdown DTO ("show the math")** — analog `_serialize_expense_result` + `_serialize_breakdown` (`services.py` L214-225, L177-190). **Real shape:**
```python
{
  "expense": {"id", "trip", "category", "date" (str), "total" (str), "status"},
  "breakdown": {
     "per_individual":     [{"person": id, "amount": str}],   # per-person total share
     "per_payer_charge":   [{"payer": id, "amount": str}],     # rolled-up onto payer
     "per_payer_balance":  [{"payer": id, "amount": str}],     # signed
  },
  "balances": { …compute_trip_balances shape… },               # live, NOT idempotent
}
```
> Design `expense-detail.md` invents `SplitResult = { foodComponent, alcoholComponent, perPersonShares[]:{memberId,food,alcohol,share}, perPayerCharge[], reconciliation }`. **The real backend does NOT return `foodComponent`/`alcoholComponent` or a per-person food/alcohol split or a `reconciliation` object in this endpoint.** It returns `per_individual` (one total amount per person), `per_payer_charge`, `per_payer_balance`. The "состав счёта (food/alcohol bar)", the "Еда/Алко" columns of `SharesTable`, and the TrustAnchor `Еда + Алкоголь = Итого` equation have **no backing fields** in the current API. Planner MUST flag this as a contract gap: the food/alcohol breakdown is computed inside the engine (`compute_expense_breakdown`) but **not serialized**. Options: render only what exists (`per_individual` share per person + `per_payer_charge` roll-up + total), OR the backend needs a follow-up to expose food/alcohol components. Do not fabricate client-side food/alcohol math (violates the no-math rule).

**Trip / Person DTOs** — analog `TripSerializer` + `PersonSerializer` (`backend/apps/trips/serializers.py` L39-43, L85-89):
```python
Trip:   ["id", "name", "currency", "status", "created_at"]   # read-only: id, status, created_at
Person: ["id", "trip", "display_name", "user", "settled_by", "status"]  # read-only: id, trip, status
```
> **There is NO `minorUnits` field on Trip, and NO `members[]`/`payerNodes[]`/`dateRangeLabel`/`myPosition` on the trip list.** The design's `Trip { currency, minorUnits, members[], payerNodes[] }` and `trips.md`'s per-card `myPosition:{direction,amount}` are **not in the API**. Concrete consequences for the planner:
> - **`minorUnits` must be derived client-side from `currency`** via `Intl.NumberFormat(undefined,{style:'currency',currency}).resolvedOptions().maximumFractionDigits` (EUR→2). The "data-driven minor units" rule is satisfied through `Intl`, not a server field.
> - **`/trips` (`TripViewSet` list) returns plain `Trip` rows only** — no per-trip net position. The `TripCard` `myPosition` chip requires N extra `GET /trips/:id/balances/` calls (one per trip) and matching the viewer's payer id, OR the chip is dropped/deferred. Flag this — it is the biggest trips-screen gap.
> - **Persons live at `/api/persons/?trip=<id>`** (separate endpoint), not nested on the trip. `display_name` (snake), `settled_by` (payer-overlay self-FK; null = self-paying). Payer nodes = persons where no one else's `settled_by` points away / who are themselves a settle target — derive from the persons list.
> - `created_by`/`status` are server-set read-only on writes.

**Settlement DTO** — analog `SettlementSerializer` (`backend/apps/expenses/serializers.py` L234-238):
```python
fields = ["id","trip","from_payer","to_payer","amount","date","status","created_by","created_at"]
# read-only: id, trip, status, created_by, created_at
```
> Design `settle-up.md` POST body `{ fromPayerId, toPayerId, amount, date?, note? }`. **Real write fields: `trip`, `from_payer`, `to_payer`, `amount`, `date`** (snake_case; `trip` in body for the flat router). **There is NO `note` field** — drop it or it is silently ignored. `amount` is a decimal string in/out. Same-trip + `from_payer != to_payer` enforced server-side (400 with field errors).

**Auth DTOs** — analog `RegisterSerializer` + `UserDetailsSerializer` (`backend/apps/accounts/serializers.py` L61-67, L77-80):
```python
register cleaned_data: {"email", "password1"}   # email-only; NO username, NO "name"
login (dj-rest-auth):  {"email", "password"}
user: {"id", "email"}
```
> Design `login.md` register req `{ name, email, password }`. **There is NO `name` field and NO `password2`-less single-password** — dj-rest-auth registration expects **`email` + `password1` + `password2`** (allauth `ACCOUNT_SIGNUP_FIELDS=["email*","password1*","password2*"]`). The "Имя" field in the register mockup has **no backend home** — drop it (or it 400s/ignored). Login is `{email, password}`.

**Composite expense WRITE** — analog `ExpenseWriteSerializer` (`backend/apps/expenses/serializers.py` L97-114) + `_service_kwargs` (`views.py` L295-312). **Real request body:**
```python
{ "trip": id,                       # in body (flat router resolves scope)
  "category": id,                   # int id of a same-trip Category
  "date": "YYYY-MM-DD",
  "total": "186.40",                # decimal string
  "participations": [{"person": id, "ate": bool, "drank": bool}],   # NOT "ate:[]"/"drank:[]"
  "alcohol": [{"kind": "volume"|"item", "unit_price": "…", "qty": "…"}],  # NOT "alcoholLines", NOT "mode"
  "payments": [{"payer": id, "amount": "…"}] }                       # NOT "payers"/"memberId"
```
> Design `add-expense.md` invents `{ category, date, total:number, participants:[id], ate:[id], drank:[id], alcoholLines:[{mode,unitPrice,qty}], payers:[{memberId,amount}], receiptId? }`. **Every one of those names is wrong.** Real: `participations` (one row carrying both `ate`+`drank` booleans — they are NOT two separate id-arrays), `alcohol` (key `kind` ∈ `{volume,item}`, NOT `mode`/`by-volume`/`by-item`; `unit_price` snake), `payments` (`payer` id + `amount`, NOT `payers`/`memberId`). `total`/`unit_price`/`amount`/`qty` are **strings**. There is **no `receiptId` on create** — receipts attach via a separate `POST /api/expenses/<id>/receipts/` AFTER the expense exists. The survey reducer's internal `SurveyState` (CONTEXT/`add-expense.md`) can keep its own shape, but the **submit adapter must transform it to the above**.

---

### `src/api/endpoints/*.ts` (service, request-response)

**Analog:** `backend/apps/expenses/urls.py` (L31-53) + `backend/apps/trips/urls.py` + `backend/apps/accounts/urls.py`. **Real routes (authoritative):**
```
POST   /api/auth/login/                     {email,password} → sets tbp-access/tbp-refresh cookies
POST   /api/auth/logout/                    → clears cookies + blacklists refresh
GET    /api/auth/user/                      → {id,email}
POST   /api/auth/token/refresh/             → mints access from refresh cookie
POST   /api/auth/registration/              {email,password1,password2}
GET/POST  /api/trips/                       TripViewSet (list = membership-scoped; non-member → [])
GET/PUT/PATCH/DELETE /api/trips/{id}/
GET/POST  /api/persons/?trip={id}           PersonViewSet
POST   /api/trips/setup/                    guided setup → 201 {trip, persons, categories}
GET    /api/trips/{id}/balances/            → {per_payer[], edges[]}
GET    /api/trips/{id}/reports/             → {by_category[], by_payer[]}
GET/POST  /api/expenses/?trip={id}          composite POST → {expense,breakdown,balances}; supports Idempotency-Key header
GET/PUT/PATCH/DELETE /api/expenses/{id}/    retrieve → {expense,breakdown,balances}; DELETE body {reason}
POST   /api/expenses/{id}/restore/          body {reason?}
GET/POST  /api/settlements/?trip={id}       CRUD; POST {trip,from_payer,to_payer,amount,date}
POST   /api/settlements/{id}/restore/
POST   /api/expenses/{id}/receipts/         multipart field "file" → 201 ReceiptRead {id,expense,url,status,uploaded_by,created_at}
GET/DELETE /api/receipts/{id}/              auth-gated serve (GET) / detach (DELETE body {reason})
```
**Idempotency (composite POST):** send an `Idempotency-Key` header on the add-expense submit (CONTEXT). Identical replay → `200` (`created=False`); fresh → `201`; same-key/different-payload → `409 {code: IDEMPOTENCY_KEY_PAYLOAD_MISMATCH}`. (`views.py` L186-213.)
**History cursor:** `GET /api/expenses/?trip={id}` is paginated by `LedgerCursorPagination` (DRF cursor — standard `{results, next, previous}`). The history feed is the expense list (active+disabled, `status`-flagged) — NOT a bespoke `{days:[…], nextCursor}` shape the design invents. Day-grouping and per-day tallies are **NOT server-provided** — `history.md`'s `dayKey`/`dayNumber`/`tally` do not exist; the client groups by `date` and the per-day "итого" has no backing field (another contract gap — flag it).

---

### `src/api/client.ts` + `src/api/errors.ts` (service/utility, request-response)

**Analog (error envelope):** `backend/apps/expenses/exceptions.py` (L22-28) — every domain rejection is:
```python
Response({"code": exc.code, "detail": str(exc)}, status=400)   # NOT 422
```
**Analog (409 carve-out):** `backend/apps/expenses/views.py` `_CONFLICT_CODES` (L79-98) — `ALREADY_DISABLED` / `NOT_DISABLED` / `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` return **409 `{code,detail}`**. Serializer field-validation errors are DRF **400** with a `{field: [msg]}` body.

**Mapping the client must implement (CONTEXT decision; replaces the design's "422"):**
- Domain reject → `400 {code, detail}` → parse `code` for the add-expense survey-step mapping (e.g. ambiguous-multi-payer code → return focus to payer step G; never auto-decompose).
- Serializer validation → `400 {field: […]}` → map field → step.
- `409 {code}` → conflict (re-disable / idempotency mismatch).
- `401` → attempt `POST /api/auth/token/refresh/` **once**, then redirect `/login` on failure.
- `403` → "У вас нет доступа к этой поездке" (no retry).
- `5xx`/network → retryable.

**Auth transport (CONTEXT):** axios `withCredentials: true`; interceptor attaches the CSRF header (cookie name from backend `REST_AUTH`) on unsafe methods. **No JWT in JS storage** — httpOnly `tbp-access`/`tbp-refresh` cookies only.

> **IDOR rendering note (from `views.py`):** a non-member gets `[]` on list endpoints and `404` (never `403`) on a foreign detail. So a `404` on a trip/expense detail can mean "not yours" — treat the design's "403 no-access" UI as the response to an explicit `403`, but be aware deep-linking a foreign trip yields `404`. Receipts/expense-detail also 404 (not 403) for non-members.

---

### Primitive: `Money` (component) — the load-bearing one

**Analog:** `design-system.css` `.money` block (L105-121) + `balances.html` hero usage (L175-177).

**DOM structure to wrap (from `balances.html` L175-177):**
```html
<div class="money lg credit" aria-label="вам должны 142 евро 50 центов">
  <span class="cur">+€</span>142<span class="minor">.50</span>
</div>
```
**Rules baked into the CSS + CONTEXT:** sign+symbol live together in `.cur` (`+€` / `−€` / `€`); minor units in `.minor` (subordinate). Right-aligned tabular lining nums. State classes `.credit`/`.debit`/`.settled`. **Amount arrives as a decimal STRING** (DRF `coerce_to_string`); the component formats for display only via `Intl.NumberFormat(currency, { minimumFractionDigits: minorUnits })` and splits the major/minor for the `.minor` span. `minorUnits` derived from `currency` via `Intl` (no server field — see Trip DTO note). **Never animate at rest, never in a gradient.** `aria-label` speaks sign+magnitude in Russian.

---

### Primitive: `DebtEdge` (component) — gold-standard, defined in balances

**Analog:** `balances.html` `.edge-row` (L211-256) — the canonical pattern.

**DOM to wrap (one edge, `balances.html` L213-226):**
```html
<div class="edge-row">
  <div class="edge-top">
    <div class="pair">
      <span class="avatar">То</span>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
      <span class="avatar payer">Ж</span>
    </div>
    <div class="edge-amt"><span class="money"><span class="cur">€</span>100<span class="minor">.00</span></span></div>
  </div>
  <div class="edge-bottom">
    <span class="edge-claim"><b>Толя</b> должен <b>Жене</b></span>
    <a class="btn btn-sm btn-secondary" href="settle-up.html?from=tolya&to=zhenya&amt=100.00">Записать оплату</a>
  </div>
</div>
```
**Maps to real data:** `edges[].debtor` → left avatar, `edges[].creditor` → right `.avatar.payer`, `edges[].amount` (string) → `Money`. Claim text "{debtor name} должен {creditor name}". Button navigates to `/trips/:id/settle` with `from=debtor&to=creditor&amt=amount` via router state (real payer ids, not slugs). Direction is colorblind-safe (arrow + claim text + sign), never color alone. Render `.avatar.payer` for payer nodes.

---

### `BalancesPage` ⭐ (route) — the GOLD-standard screen

**Analog:** `balances.md` (full spec) + `balances.html`.

**Component tree (from `balances.md` L24-49):** `BalancesScreen` → `AppShell active="balances"` → `PageHead` → switch(`loading`→`BalancesSkeleton` | `error`→`BalancesError` | `settled`→`AllSettled` | `normal`→ `.dash-2col` of `BalanceAnswerCard` + edge-list `<section>`). New screen-local: `BalanceAnswerCard`, `PayerNetCell`, `AllSettled`, `BalancesSkeleton`.

**Answer-card DOM (`balances.html` L171-203):** `.card.bal-answer` → `.answer-grid` (`minmax(260px,360px) 1fr` on desktop) → `.hero` (kicker + `Money lg` + label + sub) + `.payer-net` (3× `.pn`: `.avatar.payer` + `.pn-name` + `Money`) + `.net-foot` (check icon + "Сумма позиций сходится в ноль").

**Data wiring (reconciled to real API):**
- `useQuery(['balances', id])` → `{per_payer:[{payer,balance}], edges:[{debtor,creditor,amount}]}`.
- **`edges.length === 0` → `AllSettled`** (celebrated state, `balances.html` L264-282); else render edges.
- Viewer net = the `per_payer` row whose `payer` matches the authed viewer's person id (read it, never compute). The hero number = that row's `balance` (signed string).
- Member names/initials come from `GET /api/persons/?trip=<id>` (not on the balances payload).
- `isLoading`→skeleton; `error.status`→error variant (401 redirect, 403 banner+"К списку поездок", 5xx retry).
- **Drop the `.demo-band` state switcher** (review-only).

---

### `AddExpensePage` ⭐ (route) — the hardest logic

**Analog:** `add-expense.md` (implementation-ready: reducer shape, branch reveal, renumbering, cascade, tally) + `add-expense.html`.

**State machine (`useReducer`, from `add-expense.md` L44-58):**
```ts
type SurveyState = { category:'food'|'store'|'exc'; date:string; total:string;
  included:Record<MemberId,boolean>; ate:Record<MemberId,boolean>; alcohol:boolean;
  drank:Record<MemberId,boolean>;
  alcoholLines:{id;name;mode:'by-volume'|'by-item';unitPrice;qty}[];
  payers:{memberId;amount}[]; }
```
- **Branch reveal:** C,D = food-only; E,F = alcohol-only (and food). Switching off food forces `alcohol=false`, hides C–F. Store/Excursion = A,B,G only.
- **Renumber** `.step-num` from the visible-step list (food+alcohol=7, store=3) — never hardcode "step 7 = payer".
- **Tally echo (the ONE permitted client arithmetic):** `remaining = total − Σ payer amounts`; classes `exact`/`under`/`over`. Re-validated server-side. **No other client math** (a test asserts this).
- **Cascade-on-exclude:** toggling a chip off drops the member from ate/drank ("не участвует") + payer `<select>`, reassigning a now-excluded chosen payer.

**Submit adapter (the reconciliation — CRITICAL):** transform `SurveyState` → the real `ExpenseWriteSerializer` body (see Composite-WRITE DTO above): `included`→`participations` rows carrying `ate`/`drank` booleans; `alcoholLines.mode 'by-volume'|'by-item'`→`alcohol[].kind 'volume'|'item'` + `unitPrice`→`unit_price`; `payers`→`payments[].{payer,amount}`; numbers→**strings**; add `trip` id; attach `Idempotency-Key` header. **No `receiptId` on create.**

**Error→step mapping (replaces the design's 422):** parse `400 {code}` from the engine → map to step (total→A, participants→B, alcohol/drinker→E/F, payer-sum→G). **Ambiguous multi-payer → its domain `code` → return focus to payer step G via `window.scrollTo` (NEVER `scrollIntoView`), never auto-decompose.** Success → invalidate `['balances',id]`/`['history',id]`/`['reports',id]`/`['trip',id]`, toast "Расход добавлен", navigate.

> **Server food/alcohol gap:** the TrustAnchor `Еда + Алкоголь = Итого` + SummaryRail food/alcohol rows have **no backing fields** in the create response (`breakdown` has only `per_individual`/`per_payer_charge`/`per_payer_balance` — no food/alcohol components). Render the summary from what exists (per-person share + per-payer charge + total) or leave the food/alcohol equation empty until the backend exposes it. Do NOT compute it client-side.

---

### `AddExpensePage` sub-components (component)

`StepCard`, `CategoryGrid`, `PersonSwitchList`, `AlcoholLine(List)`, `TrustAnchor`, `PayerRow(List)`, `LiveTally`, `SummaryRail` — analog = `add-expense.md` L30-41 + the `add-expense.html` screen-local CSS (classes `.step .step-num .cat-grid .cat .person-row .sw .liq-line .segmented .stepper .anchor .payer-row .payer-sel .payer-amt .tally .submit-bar .ae-layout`). Reuse primitives `Money/Button/Field/Input/Select/Chip/Segmented/Avatar/Banner`. a11y: `.sw role="switch" aria-checked`, `.cat aria-pressed`, tally `role="status" aria-live="polite"`, `:focus-visible` ring `0 0 0 3px var(--accent-ring)`.

---

### Remaining screens (route) — analog = matching spec + mockup

| Screen | Analog spec | Key shape / reconciliation note |
|---|---|---|
| `AuthPage` | `login.md` | shell-FREE (`.auth` grid, no `AppShell`). Mode in route. Register body = `{email,password1,password2}` (NO `name`). 401 invalid-creds is **inline** (not the session-expired redirect). Drop `.demo-hint`. |
| `TripsPage` | `trips.md` | "rootless" shell (wordmark, no trip-switch/cog). `TripCard`/`AvatarStack`/`TripCardSkeleton`/`TripsEmptyState`. **`myPosition` chip has no server field** — see Trip DTO note (per-trip `/balances/` calls or defer). `TripCard` needs its own `:focus-visible` ring. |
| `CreateTripPage` | `create-trip.md` | `useReducer` draft (name/from/to/currency/people). **Use `POST /api/trips/setup/`** (`TripSetupSerializer`: `name`, `currency`, `participants:[{display_name, settled_by_index?}]`) — NOT the design's `members:[{settlesVia,invite}]`. Payer overlay = `settled_by_index` (index into participants). Returns `{trip, persons, categories}`. Live payer-grouping preview is structural (no money). `from`/`to`/`invite` have **no backend field** — drop or keep client-only. |
| `ExpenseDetailPage` | `expense-detail.md` | `GET /api/expenses/{id}/` → `{expense, breakdown, balances}`. **Render `per_individual` (per-person share) + `per_payer_charge` (roll-up) + total** — NOT the design's food/alcohol per-person split (no fields). DELETE body `{reason}` (required; empty→400). Receipt: `POST /api/expenses/{id}/receipts/` (field `file`)→`{url,status,…}`; serve via `GET /api/receipts/{id}/` (auth-gated; never a raw media path). Audit endpoint **does not exist** — drop the AuditPanel or flag for backend. |
| `HistoryPage` | `history.md` | `useInfiniteQuery(['history',id])` over `GET /api/expenses/?trip={id}` (DRF cursor `{results,next}`). **Day-grouping + per-day tally are client-side from `date`** (no `dayKey`/`tally` server fields). Rows are `ExpenseReadSerializer` (`status`-flagged); soft-deleted shown struck-through with restore. **Settlements are a SEPARATE list** (`GET /api/settlements/?trip={id}`) — to interleave transfer rows the client merges two feeds (flag: no unified history endpoint). `POST /api/expenses/{id}/restore/` → invalidate history+balances. |
| `ReportsPage` | `reports.md` | tabs `cat`/`ppl` (URL `?tab=`). `GET /api/trips/{id}/reports/` → `{by_category:[{category,name,total}], by_payer:[{payer,total}]}`. **No `pct`/`count`/`net`/grand-total** — `--v` bar fraction = `total/max(total)` client-derived; "Чистый баланс" column = join with `['balances',id]` `per_payer[].balance`. Grand total = client sum of `by_category` for display (presentation only — but note this nudges the no-math rule; prefer reading it as a labeled display sum, not a ledger calc). |
| `SettlePage` | `settle-up.md` | overlay state machine (`form`/`loading`/`closed`/`error`/`expired`). RHF+zod `{from_payer, to_payer, amount, date?}` — **NO `note`** (no backend field). POST `/api/settlements/` (`amount` string, `from_payer!=to_payer`). Prefill from balances edge (real payer ids). Backdrop reuses Balances data. On success invalidate `['balances',id]`+`['history',id]`, toast "Платёж записан". |
| States primitives | `states.md` | `AllSettledState` (grey medallion, `edges.length===0`), `SessionExpiredCard` (401 countdown→login), `Banner` (retry vs backLink), `Skeleton variant="balance-row"`. Ship the primitives, NOT the gallery `.frame`/`.demo` chrome. |

---

## Shared Patterns

### Shared Pattern: API field-name reconciliation (apply to ALL data-layer + screen files) — HIGHEST PRIORITY

**Source:** `backend/apps/*/serializers.py` + `backend/apps/expenses/services.py` dict-builders (authoritative) vs `design/docs/screens/*.md` (idealized, frequently wrong).

The design specs were written against an **idealized API** that differs from the shipped Phase 2–4 backend. Every plan that touches a DTO or a screen's data wiring MUST use the real names. Master table:

| Design doc says | Real backend (authoritative) | Source |
|---|---|---|
| `perPayer:[{payerId, net}]` | `per_payer:[{payer, balance}]` (string) | `services.py` L268-272 |
| `edges:[{fromPayerId, toPayerId, amount}]` | `edges:[{debtor, creditor, amount}]` (string) | `services.py` L273-280 |
| reports `{total, byCategory:[{…,pct,count,comped}], byPayer:[{payerId,name,paid,net}]}` | `{by_category:[{category,name,total}], by_payer:[{payer,total}]}` — no pct/count/net/total | `services.py` L318-336 |
| `SplitResult{foodComponent, alcoholComponent, perPersonShares[{food,alcohol,share}], reconciliation}` | `breakdown{per_individual[{person,amount}], per_payer_charge[{payer,amount}], per_payer_balance[{payer,amount}]}` — no food/alcohol fields | `services.py` L177-190, 214-225 |
| Trip `{currency, minorUnits, members[], payerNodes[]}` | `{id,name,currency,status,created_at}` — no minorUnits/members/payerNodes | `trips/serializers.py` L42 |
| trips list per-card `myPosition{direction,amount}` | not returned — needs per-trip `/balances/` | `trips/views.py` L38 |
| expense create body `{participants[], ate[], drank[], alcoholLines[{mode,unitPrice}], payers[{memberId}], receiptId}` | `{trip, category, date, total, participations[{person,ate,drank}], alcohol[{kind,unit_price,qty}], payments[{payer,amount}]}` (strings) | `expenses/serializers.py` L97-114 |
| settlement `{fromPayerId, toPayerId, amount, note}` | `{trip, from_payer, to_payer, amount, date}` — no note | `expenses/serializers.py` L237 |
| register `{name, email, password}` | `{email, password1, password2}` — no name | `accounts/serializers.py` L61-67 |
| history `{days:[{dayKey,tally,rows}], nextCursor}` | DRF cursor `{results, next}` over expense list; settlements separate; no day buckets/tally | `expenses/urls.py` + `pagination.py` |
| errors `422 {fieldErrors}` | `400 {code, detail}` (domain) or `400 {field:[…]}` (serializer); `409 {code}` for conflicts | `exceptions.py` L22-28, `views.py` L79-98 |

**Contract gaps to flag for the planner** (design wants data the backend does not expose): per-person food/alcohol split, expense `reconciliation` object, trip `minorUnits`/`members`/`payerNodes`, trips-list `myPosition`, reports `pct`/`count`/`net`/grand-total, history day-buckets + per-day tally + unified expense/settlement feed, expense audit-trail endpoint, settlement `note`. Each plan should either (a) render only what the API returns, (b) compose client-side from existing endpoints (and `minorUnits` via `Intl`), or (c) note a backend follow-up — **never fabricate money via client math.**

### Shared Pattern: Money rendering (apply to every screen with an amount)

**Source:** `design-system.css` `.money` (L105-121) + project `CLAUDE.md` "money as strings" rule. One `Money` primitive everywhere; amounts are decimal **strings** from the wire; `Intl.NumberFormat(currency,{minimumFractionDigits:minorUnits})`; `minorUnits` from `currency` via `Intl`; sign+symbol in `.cur`, minor units in `.minor`; `.credit`/`.debit`/`.settled`; never animated, never client-arithmetic. A Vitest test asserts no split/net/roll-up is derived client-side.

### Shared Pattern: AppShell (apply to every screen EXCEPT AuthPage)

**Source:** `design-system.css` `.app`…`.page-head` (L126-275) + every mockup's shell block (`balances.html` L103-352 is the reference). Render all three chromes; CSS picks one per breakpoint (mobile `.app-header`+`.bottom-nav` <1024; desktop `.side-rail` ≥1024). Desktop-only `.page-head` (h1+`.ph-sub`). Variants: `rootless` (trips — wordmark, no switch/cog), `form-back` (add-expense/create-trip — chevron=back, ×=cancel). Active nav from the route. **AuthPage is the ONE shell-free screen.**

### Shared Pattern: error/state handling (apply to every data route)

**Source:** `states.md` + `exceptions.py`/`views.py`. Query lifecycle → reading: `isLoading`→`Skeleton`; success+empty→`EmptyState` (expenses) or `AllSettled` (balances `edges.length===0`); `isError`→branch on status (5xx/network→retryable `Banner`; 403→no-access `Banner` no retry; 401→`SessionExpiredCard`/refresh-then-login). Loading ≠ empty ≠ all-settled ≠ error must stay visually distinct. Mutations invalidate affected query keys + fire success `Toast`. **Never `scrollIntoView`** — `window.scrollTo` via refs.

### Shared Pattern: forms (apply to AuthPage, CreateTripPage, AddExpensePage, SettlePage)

**Source:** CONTEXT (react-hook-form 7.76 + zod 4 + @hookform/resolvers 5) + `design-system.css` `.field`/`.input`/`.input-error`/`.field-error` (L327-348). zod is the single source of TS DTO types AND client-side shape validation (mirror the server; server authoritative). Parse API responses at the boundary ("don't trust the wire"). Server field errors (`400 {field:[…]}`) overwrite the mirrored client errors on their step/field.

### Shared Pattern: Testing (no React analog — conventions only)

**Source:** no existing frontend tests; transferable conventions from the backend pytest suite + CONTEXT testing scope. Vitest + React Testing Library. Cover: survey reducer (branch reveal + renumber + cascade-on-exclude), tally echo (`exact`/`under`/`over` — the single permitted arithmetic), zod DTO parsing, `Money` formatting (currency + minor-unit variants), route guards (401/403/5xx → correct UI), error→step mapping. Mock API via MSW or fixtures seeded with the **verbatim Greek-trip sample data** from `design/SPEC.md`. Backend convention worth mirroring: **parametrize the matrix** (the way `Hypothesis`/`factory_boy` cover the split scenarios) — table-drive the reducer/Money/error-map tests rather than one-off cases. One test must assert the client derives no money.

---

## No Analog Found

No file group is fully without an analog — every UI file maps to a mockup+spec+CSS, and every data file maps to a backend serializer/view. The weakest matches (no *code* analog, conventions/decisions only):

| File group | Role | Data Flow | Reason |
|---|---|---|---|
| `vite.config.ts` / `package.json` / `tsconfig` / Vitest setup | config | n/a | Greenfield toolchain; analog is CONTEXT stack table + project `CLAUDE.md` versions, not a file |
| `frontend` `docker-compose` service + `Dockerfile` | config | n/a | New service; append to existing `docker-compose.yml` (web/db) — multi-stage Node build, API proxied; full smoke deferred to HUMAN-UAT |
| `*.test.tsx` (RTL) | test | n/a | No existing frontend tests; only backend-pytest conventions transfer |
| TanStack Query hooks / `queryKeys.ts` | store | cache | Pattern is CONTEXT's query-key list + invalidation rules; no repo analog |

---

## Metadata

**Analog search scope:** `design/` (11 HTML mockups, 11 screen specs, `design-system.css`, `tokens.json`), `backend/apps/{accounts,trips,expenses}/` (serializers, views, urls, exceptions, services dict-builders).
**Files scanned:** 6 backend Python files (3 serializers, 2 views, 1 exceptions) + targeted reads of `services.py` (4 dict-builder ranges) + 3 url modules; `design-system.css`; `tokens.json`; 2 hero mockups (`balances.html`, read `add-expense` via spec); 11 screen specs.
**Pattern extraction date:** 2026-05-31
