# Stack Research

**Domain:** Shared-expense / trip-budget ledger (API-first Django backend + React SPA, later Telegram bot + native mobile)
**Researched:** 2026-05-30
**Confidence:** HIGH (versions verified against PyPI/npm registries on research date; money/auth patterns cross-checked against official docs)

## TL;DR — The Decisive Choices

1. **Django 5.2 LTS + DRF 3.17**, not Django 6.0. LTS = security support to April 2028; broader Python range. New project, no reason to chase the non-LTS 6.0.
2. **NO django-money / py-moneyed.** Single currency per trip is a hard constraint. Use plain `DecimalField` + a `currency` CharField on the `Trip`. MoneyField is built for *per-row* currency, which you explicitly don't have — it would add a dependency and per-field currency columns for zero benefit.
3. **`Decimal` everywhere, integer minor-units internally for splitting math.** Floats are forbidden. The largest-remainder algorithm operates on integer cents to make the "shares sum exactly to total" invariant trivially provable.
4. **Cookie-based JWT (httpOnly) via `dj-rest-auth` + `djandgorestframework-simplejwt`.** One auth scheme that serves the React SPA (cookie), the Telegram bot (its own service token / bot-issued JWT), and future native mobile (Authorization header) from one backend.
5. **React 19 + Vite + TypeScript + TanStack Query + react-hook-form/zod.** Style Dictionary compiles Open Design tokens → CSS custom properties consumed by the app.
6. **`aiogram` 3.x** for the Telegram bot (async, modern, clean FSM) — a thin client of the same REST API.
7. **pytest + pytest-django + factory_boy + Hypothesis + coverage** — Hypothesis property tests are the proof harness for the money invariants.

---

## Recommended Stack

### Core Technologies

| Technology | Version | Purpose | Why Recommended |
|------------|---------|---------|-----------------|
| Python | 3.13.x | Backend runtime | Current stable; supported by every dependency below. Django 5.2 supports 3.10–3.14; 3.13 is the safe production sweet spot in 2026. Avoid 3.14 only if a dependency lags. |
| Django | 5.2.x LTS | Web framework / ORM / admin / migrations | **LTS, security-supported to April 2028.** Django 6.0 exists but is non-LTS (EOL April 2027) and drops Python 3.10/3.11. For a project headed toward a public product, the LTS support window and stability win. ORM constraints + transactions are the backbone of a correct ledger. |
| Django REST Framework | 3.17.x | API-first HTTP layer (serializers, viewsets, auth, permissions) | The de-facto DRF standard; 3.16+ officially supports Django 5.2 + Python 3.13. Serializers give you a clean money-serialization seam (Decimal → string). |
| PostgreSQL | 16.x (min 14) | Primary datastore | Django 5.2 requires PG 14+; 16 is current/stable. `numeric` for money, `CHECK` constraints for ledger invariants, `jsonb` for flexible per-trip payer-overlay config, partial unique indexes for soft-delete. |
| psycopg | 3.3.x | Postgres driver | psycopg3 is the current driver (psycopg2 is maintenance-only). Better type adaptation (native `Decimal`↔`numeric`), connection pooling, async-ready for any future async paths. Use `psycopg[binary]` in dev, `psycopg[c]` or system libpq in the image. |
| React | 19.2.x | Web SPA UI | Author's existing expertise; React 19 is current stable. Mobile-responsive web is surface #1. |
| Vite | 8.x | Frontend build/dev server | Standard React build tool in 2026 (CRA is dead). Fast HMR, first-class TS, trivial env handling. |
| TypeScript | 5.x (6.0 available) | Frontend type safety | Type-safe API DTOs (mirror DRF serializers via zod schemas). Pin to 5.x line initially; 6.0 is very new — adopt after toolchain (eslint/vite plugins) catches up. |
| aiogram | 3.28.x | Telegram group bot (later phase) | Modern fully-async Telegram framework, clean FSM for the expense-entry conversation, strong typing. Bot is a *client* of the REST API — no domain logic duplicated. |

### Supporting Libraries — Backend

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| djangorestframework-simplejwt | 5.5.x | JWT issuance/refresh/blacklist | The JWT engine under dj-rest-auth. Provides token blacklist app for logout/rotation. |
| dj-rest-auth | 7.2.x | Login/logout/registration/password endpoints, httpOnly JWT cookie wiring | v1 accounts + login. Sets `JWT_AUTH_HTTPONLY=True`, `JWT_AUTH_COOKIE`, CSRF — the secure SPA cookie pattern out of the box. Sits on top of SimpleJWT + allauth. |
| django-allauth | 65.x | Account/email/social backbone for dj-rest-auth | Required dependency of dj-rest-auth registration; gives email verification + future social login (Google/Apple for mobile) without rework. |
| drf-spectacular | 0.29.x | OpenAPI 3 schema + Swagger UI | The API is consumed by 3 surfaces (web/bot/mobile). A generated, accurate OpenAPI spec is the contract; can also generate a typed TS client. |
| django-cors-headers | latest 4.x | CORS for the SPA origin | SPA on a different origin/port than the API in dev and possibly prod. |
| django-environ | latest | 12-factor env config | Read `DATABASE_URL`, secrets, `DEBUG`, allowed hosts from env — clean Docker/VPS config. (Alt: `pydantic-settings` if you want validation; django-environ is lighter and Django-idiomatic.) |
| Pillow | latest | Receipt image handling | `ImageField` for the optional receipt photo. v1: just store/serve. No OCR (explicitly out of scope). |
| gunicorn | 26.x | WSGI app server | Production process model behind nginx/Caddy on the VPS. (Use `--workers` sized to cores.) |
| whitenoise | latest 6.x | Static file serving (Django admin, drf-spectacular UI) | Avoids needing nginx just for Django's own static in early VPS deploys. SPA assets are served separately by the frontend host/CDN. |

### Supporting Libraries — Frontend

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| @tanstack/react-query | 5.x | Server-state / data fetching / cache | The ledger is server-state-heavy (expenses, balances). TanStack Query handles caching, invalidation after a mutation (post-expense → refetch balances), loading/error states. **Do not** reach for Redux for server data. |
| axios | 1.x | HTTP client | `withCredentials: true` for the httpOnly cookie; central interceptor for CSRF header + 401→refresh. (Native `fetch` also fine; axios's interceptors simplify the refresh flow.) |
| react-router-dom | 7.x | Client routing | Trip list / trip detail / expense entry / history / balances views. |
| react-hook-form | 7.76.x | Forms | The expense-entry form is the most complex UI (participant toggles, alcohol sub-split, multi-payer rows). RHF is performant (uncontrolled) and pairs with zod. |
| zod | 4.x | Schema validation + TS types | Validate the expense form client-side and parse/validate API responses (don't trust the wire). Single source of truth for DTO types. Note: zod 4 — ensure `@hookform/resolvers` 5.x (which targets zod 4). |
| @hookform/resolvers | 5.x | Bridge RHF ↔ zod | Required to use zod schemas as RHF validation. v5 is the zod-4-compatible line. |
| style-dictionary | 5.x | Compile Open Design tokens → CSS variables | **This is the design-handoff seam.** Author returns from Open Design with token files (JSON/W3C DTCG format); Style Dictionary builds them into `:root { --color-…; --space-… }` CSS custom properties (and optionally a TS theme object) consumed app-wide. Decouples design from implementation per the constraint. |

> **Styling note:** Consume design tokens as CSS custom properties. Tailwind 4 (latest) *can* map its theme to those CSS variables if the author prefers utility classes, but plain CSS Modules / CSS-vars is the lower-risk default given tokens are the source of truth. Decide at implementation time based on the Open Design output format — not a v1 blocker.

### Supporting Libraries — Testing (the correctness proof harness)

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| pytest | 9.x | Test runner | Better fixtures/parametrization than Django's unittest TestCase. |
| pytest-django | 4.12.x | Django integration for pytest | `db` fixture, settings, `--reuse-db` for fast iteration. |
| factory_boy | 3.3.x | Test data factories | Build Trips/Participants/PayerOverlays/Expenses without boilerplate; essential for the matrix of split scenarios. |
| Hypothesis | 6.155.x | **Property-based testing of money invariants** | **The crown jewel for this project.** Generate random bill totals, participant sets, drinker/eater subsets, multi-payer splits, and assert the invariants hold for *all* of them (see below). This is how "provably correct" becomes real. |
| coverage[toml] | 7.x | Coverage measurement | Enforce a high bar (e.g. 100%) on the `splitting`/`ledger` domain modules specifically; gate in CI. |
| pytest-cov | latest | coverage ↔ pytest glue | `--cov` integration. |

### Future-Ready (NOT v1 — keep architecture compatible)

| Technology | Version | Purpose | Trigger to adopt |
|------------|---------|---------|------------------|
| Celery | 5.6.x | Background task queue | When work must happen off the request cycle: receipt image post-processing (thumbnails/resize), push/email notifications, scheduled "trip settled?" reminders, future OCR. Not needed at 6-user scale. |
| Redis | 8.x | Celery broker/result backend + cache | Pairs with Celery; also DRF throttle/cache backend later. |
| django-storages + S3/MinIO | latest | Offload receipt media to object storage | When local-disk media on the VPS becomes a scaling/backup problem. v1 = local `MEDIA_ROOT` volume. |

---

## Money & Decimal Handling — THE CRITICAL SECTION (float-free, unambiguous)

**Hard rule: floats never touch money. Anywhere. Not in Python, not in the DB, not on the wire.**

### Storage (Postgres)
- Money columns are **Postgres `numeric`**, mapped via Django **`DecimalField(max_digits=12, decimal_places=2)`** for EUR (cents). `max_digits=12` handles bills up to 9,999,999,999.99 — far beyond any trip; bump if a future currency needs it.
- For currencies with 0 or 3 minor units (JPY=0, BHD=3), `decimal_places` is a per-trip concern in the future multi-currency epoch — for v1 (EUR) it's fixed at 2. Store the trip's currency code (`CharField(max_length=3)`, ISO 4217) and its `minor_units` so the math is data-driven, not hardcoded to "cents".
- psycopg3 adapts `numeric` ↔ Python `Decimal` natively — no precision loss at the driver boundary.

### In-memory math
- All amounts are `decimal.Decimal`. Set a module-level `decimal` context or pass explicit quantization; never call `float()` on a money value.
- **Splitting math is done in integer minor units (cents), not Decimal fractions.** Convert the bill `Decimal` → integer cents, run largest-remainder distribution over integers, convert back. Integer arithmetic makes the "sum of shares == total" invariant exact by construction and removes all rounding ambiguity.

### Largest-remainder (Hamilton) rounding — the algorithm
Given a total of `T` cents to split among `n` weighted participants with weights `wᵢ`:
1. Compute each exact share `sᵢ = T · wᵢ / Σw` as a fraction (use `Fraction` or integer floor: `floorᵢ = (T · wᵢ) // Σw`).
2. Assign each participant their floor. Let `R = T − Σ floorᵢ` = leftover cents (0 ≤ R < n).
3. Rank participants by largest fractional remainder (tie-break deterministically — e.g. by participant id — so results are reproducible and testable).
4. Give +1 cent to the top `R` participants.
5. Result: `Σ shares == T` exactly, every share differs from the ideal by < 1 cent, total minor-unit count is conserved.

Apply this **per sub-split**: food (eaters), alcohol (drinkers) computed independently, each summing exactly to its own subtotal; `alcohol + food == bill_total` is enforced because `food_subtotal = bill_total − alcohol_subtotal` (subtract first, then split each part — never split both and hope they add up).

Multi-payer: payments are recorded as-entered (each `(payer, amount)` sums to the expense total — enforce with a DB/serializer check), independent of how shares are computed. Roll-up: each participant's share is attributed to their `settled_by` payer; pairwise net = Σ(payer X paid) − Σ(payer X owed) against each counterpart.

### Serialization (the wire)
- DRF `DecimalField` serializes to a **JSON string** by default (`coerce_to_string=True`) — keep it. Sending money as a JSON number risks float coercion in JS. The React side parses strings; never does float arithmetic on money (display formatting only, via `Intl.NumberFormat`).
- The SPA does **no money math** — all splitting/netting happens server-side and is returned ready to display. This keeps the single source of correctness in tested Python.

### Library decision: **REJECT django-money / py-moneyed for v1**
- MoneyField stores *value + currency per row*. The project constraint is **one currency per trip** — currency lives on the Trip, not per expense. MoneyField would add a currency column to every money field for zero benefit and complicate the largest-remainder code.
- py-moneyed's `Money` type is nice but unnecessary; `Decimal` + a trip-level currency code + a small `money` domain module (cents conversion, largest-remainder, formatting) is simpler, fully under test, and exactly fits the model.
- **Revisit django-money only if/when the multi-currency epoch lands** — at that point per-row currency becomes real and MoneyField earns its keep. Until then it's dependency weight and conceptual mismatch.

---

## Authentication — one backend, three surfaces

**Recommendation: JWT issued by `dj-rest-auth` + `djangorestframework-simplejwt`, delivered as an httpOnly cookie to the SPA; same JWTs (Authorization: Bearer) for mobile; a dedicated bot identity for Telegram.** Confidence: HIGH.

### Why JWT (not pure session)
- Three independent clients share one API. Session+cookie is elegant for the web SPA alone, but native mobile and the bot are not browser cookie clients. JWT is the lowest-common-denominator that all three speak, while still allowing the *web* client to enjoy cookie-based delivery.
- DRF can run multiple authenticators; you can keep **SessionAuthentication for the Django admin** and JWT for the API simultaneously.

### Web SPA: httpOnly cookie JWT (best of both worlds)
- `dj-rest-auth` with `REST_AUTH = {"USE_JWT": True, "JWT_AUTH_HTTPONLY": True, "JWT_AUTH_COOKIE": "...", "JWT_AUTH_REFRESH_COOKIE": "...", "JWT_AUTH_SAMESITE": "Lax", "JWT_AUTH_SECURE": True}`.
- Tokens live in httpOnly cookies → **not reachable by JS → immune to XSS token theft** (the main JWT-in-localStorage footgun). CSRF handled by SameSite + DRF CSRF for cookie auth.
- SimpleJWT settings: short `ACCESS_TOKEN_LIFETIME` (e.g. 15 min), longer refresh (e.g. 7 days), `ROTATE_REFRESH_TOKENS=True`, `BLACKLIST_AFTER_ROTATION=True` (enable the `token_blacklist` app for real logout).

### Telegram bot: service identity, not a human login
- The bot authenticates to the API with its **own service credential** (a long-lived bot JWT or a dedicated API key), and maps Telegram user IDs → app users via an account-linking step (user links their Telegram once, e.g. via a deep-link token). The bot never holds end-users' passwords.

### Native mobile (backlog): same SimpleJWT, header transport
- Mobile stores tokens in secure storage (Keychain/Keystore) and sends `Authorization: Bearer`. allauth (already present) enables Google/Apple social login when the iOS app ships — no auth re-architecture.

### Why this over alternatives
- **dj-rest-auth over hand-rolled SimpleJWT views:** you get login/logout/registration/password-reset/email-verify endpoints + the secure cookie wiring for free, all on top of SimpleJWT you'd use anyway.
- **dj-rest-auth over django-rest-auth:** the original `django-rest-auth` is unmaintained; `dj-rest-auth` is the maintained fork.

---

## Postgres specifics for a correct, tamper-evident ledger

| Concern | Approach |
|---------|----------|
| Money precision | `numeric`/`DecimalField` (never `float`/`real`/`double precision`). |
| Soft-delete | `is_deleted` (bool) or `deleted_at` (nullable ts) + `deleted_by` FK + `delete_reason` (NOT NULL when deleted — enforce via `CHECK`). **Never** hard-delete. Use a **partial unique index** (`WHERE NOT is_deleted`) where uniqueness should ignore tombstones. |
| Immutable audit log | Append-only `AuditLog` table: `actor`, `action`, `target_type/id`, `before`/`after` `jsonb`, `reason`, `created_at`. Writes only — no updates/deletes. Consider a DB-level rule/trigger or a `CHECK (false)`-style guard on UPDATE/DELETE for true tamper-evidence; at minimum, no model code path mutates it. |
| Ledger invariants | DB `CHECK` constraints: amounts `>= 0`; payments sum == expense total (enforce in a transaction/serializer + optionally a constraint via a generated column or a deferred trigger); participant must belong to the trip. Use `CheckConstraint`/`UniqueConstraint` in Django 5.2 `Meta.constraints`. |
| Flexible per-trip config | `jsonb` column for the **payer overlay** (person → settled_by) and trip survey answers. jsonb is queryable and schema-light — ideal for config that varies per trip (4/6/7/8/9 people, different payer structures) without schema churn. Validate shape in the serializer. |
| Atomicity | Every expense write (expense + shares + payments + audit entry) in a single `transaction.atomic()` block so the ledger is never half-written. |
| Row-level | Not needed at v1 scale. App-layer trip-membership permission checks (DRF permissions) are sufficient; revisit RLS only if multi-tenant isolation hardening becomes a requirement. |

---

## Docker / docker-compose topology

**v1 (local now → VPS later):**
```
services:
  db        → postgres:16            (named volume pgdata, healthcheck)
  web       → Django+DRF (gunicorn)  (depends_on db healthy; runs migrations on start)
  frontend  → Vite dev (local) / static build served by web-host or nginx (prod)
```
- **Migrations:** run `python manage.py migrate` in an entrypoint/`command` on the `web` service start (or a one-shot `migrate` service) — not baked into image build.
- **Env config:** `.env` (gitignored) → `env_file:` in compose → `django-environ` reads `DATABASE_URL`, `SECRET_KEY`, `DEBUG`, `ALLOWED_HOSTS`, JWT cookie/domain settings. Commit a `.env.example`.
- **Secrets:** local = `.env`; VPS = environment via the host/orchestrator or Docker secrets — never commit real secrets. `SECRET_KEY` and DB creds always from env.
- **Media:** named volume for `MEDIA_ROOT` (receipt photos) in v1; migrate to object storage later.

**Future (when Celery lands):** add `redis` + `worker` (`celery -A app worker`) + optional `beat` services — same image as `web`, different command. The compose file is designed to grow these without restructuring.

---

## Installation

```bash
# --- Backend (pip / requirements.txt or pyproject) ---
pip install \
  "Django~=5.2" \
  "djangorestframework~=3.17" \
  "psycopg[binary]~=3.3" \
  "dj-rest-auth~=7.2" "djangorestframework-simplejwt~=5.5" "django-allauth~=65.18" \
  "drf-spectacular~=0.29" \
  "django-cors-headers~=4.0" "django-environ" "Pillow" \
  "gunicorn~=26.0" "whitenoise~=6.0"

# Backend dev/test
pip install \
  "pytest~=9.0" "pytest-django~=4.12" "pytest-cov" \
  "factory_boy~=3.3" "hypothesis~=6.155" "coverage[toml]~=7.14"

# Future (do NOT install for v1): celery~=5.6  redis~=8.0  django-storages

# --- Frontend (npm) ---
npm create vite@latest frontend -- --template react-ts
npm install \
  @tanstack/react-query@^5 \
  react-router-dom@^7 \
  react-hook-form@^7 zod@^4 @hookform/resolvers@^5 \
  axios@^1
npm install -D style-dictionary@^5 typescript@^5 vite@^8 @vitejs/plugin-react@^6

# --- Telegram bot (later phase, separate service) ---
pip install "aiogram~=3.28"
```

## Alternatives Considered

| Recommended | Alternative | When to Use Alternative |
|-------------|-------------|-------------------------|
| Django 5.2 LTS | Django 6.0 | If you specifically need a 6.0-only feature and accept the shorter (Apr-2027) support window. For most new projects in 2026, LTS wins. |
| Plain `DecimalField` + trip currency | django-money `MoneyField` | Adopt when the **multi-currency** epoch lands (per-row currency becomes real). Overkill for single-currency v1. |
| Cookie httpOnly JWT (dj-rest-auth) | Pure DRF SessionAuthentication | If you ever drop the bot + native mobile and go web-only — session is simpler. Not the case here. |
| Cookie httpOnly JWT | localStorage JWT | Never recommended for the web SPA (XSS token theft). Header-token storage is fine for *native* mobile (secure keystore), not browser JS. |
| aiogram 3.x | python-telegram-bot 22.x | PTB is equally valid and arguably gentler if the author dislikes asyncio. aiogram chosen for cleaner async + FSM ergonomics for a multi-step entry flow. Either is defensible. |
| TanStack Query | Redux Toolkit / RTK Query | RTK Query if you already standardize on Redux for client state. For this app, server-state-dominated, TanStack Query is leaner. |
| react-hook-form + zod | TanStack Form + zod | TanStack Form is a fine modern alternative; RHF chosen for maturity + ubiquity. Either works. |
| psycopg3 | psycopg2 | psycopg2 only if a transitive dependency hard-requires it (rare in 2026). psycopg3 is the current driver. |
| Vite | Next.js | Next.js if you later need SSR/SEO for public marketing/landing pages. The *app* is a private authenticated SPA — SSR adds no value to v1. |

## What NOT to Use

| Avoid | Why | Use Instead |
|-------|-----|-------------|
| `float` / `FloatField` / JS `number` for money | Binary floating point cannot represent decimal cents exactly → silent rounding errors → the ledger is no longer provably correct. This is the #1 money antipattern. | `Decimal` / `DecimalField` / Postgres `numeric`; integer cents for split math; money as JSON **string** on the wire. |
| django-money / py-moneyed (in v1) | Built for per-row multi-currency; project is single-currency-per-trip. Adds dependency + per-field currency columns for no benefit and complicates rounding code. | Plain `DecimalField` + trip-level currency code + a small tested `money` domain module. |
| Naive even split + post-hoc reconciliation | `total / n` rounded independently doesn't sum to total → lost/created cents → user-visible "off by 1¢" disputes (exactly what the product must prevent). | Largest-remainder (Hamilton) over integer cents with deterministic tie-break. |
| JWT in `localStorage`/`sessionStorage` (web) | Readable by any injected JS → XSS = total account takeover. | httpOnly cookie JWT for the SPA (dj-rest-auth `JWT_AUTH_HTTPONLY=True`). |
| django-rest-auth (original) | Unmaintained. | dj-rest-auth (maintained fork). |
| Create React App | Deprecated/unmaintained; slow. | Vite. |
| psycopg2 (for new code) | Maintenance-only; psycopg3 is the current line. | psycopg3 (`psycopg[binary]`). |
| Hard deletes anywhere | Violates the immutable-audit / soft-delete constraint; destroys accountability. | Soft-delete (flag + actor + reason) + append-only audit log. |
| Duplicating split/netting logic in the bot or SPA | Two sources of truth → they drift → correctness claim collapses. | All money math server-side; clients display server-computed results only. |

## Stack Patterns by Variant

**If the author prefers utility-class styling:**
- Use Tailwind CSS 4 with its theme mapped to the Style-Dictionary-generated CSS variables (`@theme` referencing `var(--…)`).
- Because tokens stay the single source of truth while keeping Tailwind's DX.

**If the author dislikes asyncio (bot phase):**
- Use python-telegram-bot 22.x instead of aiogram.
- Because PTB's high-level handlers are gentler without deep async familiarity; the API-client architecture is identical either way.

**If/when multi-currency epoch is approved (future):**
- Reconsider django-money `MoneyField`, store `minor_units` per currency, and make the largest-remainder code currency-aware (already data-driven if you store `minor_units` on Trip now).
- Because per-row currency then becomes a real requirement that MoneyField is purpose-built for.

**If/when background work is needed (receipts/notifications):**
- Add Celery 5.6 + Redis 8 as `worker`/`beat` compose services sharing the `web` image.
- Because at 6-user scale nothing needs to leave the request cycle yet — premature in v1.

## Version Compatibility

| Package A | Compatible With | Notes |
|-----------|-----------------|-------|
| Django 5.2 LTS | DRF 3.16+ (use 3.17), Python 3.10–3.14, PostgreSQL 14+ | Verified: DRF 3.16 officially added Django 5.2 + Python 3.13 support. |
| dj-rest-auth 7.x | djangorestframework-simplejwt 5.x + django-allauth 65.x | dj-rest-auth's JWT mode is built on SimpleJWT; registration uses allauth. Pin all three together. |
| zod 4.x | @hookform/resolvers 5.x | Use resolvers v5 line for zod 4; resolvers v3/v4 target zod 3. Mismatch = type/validation breakage. |
| React 19 | TanStack Query 5.x, react-router-dom 7.x, RHF 7.x | All current libraries support React 19. |
| Vite 8.x | @vitejs/plugin-react 6.x, Node 20+/22+ | Ensure Node LTS in the build image. |
| psycopg 3.3 | Django 5.2 | Django 5.2 fully supports psycopg3; set `ENGINE: django.db.backends.postgresql`. |
| aiogram 3.28 | Python 3.10–3.14 | Async; run as its own process/service, not inside the WSGI app. |

## Sources

- https://www.djangoproject.com/weblog/2025/apr/02/django-52-released/ — Django 5.2 LTS release (2025-04-02), support to April 2028. HIGH
- https://docs.djangoproject.com/en/6.0/releases/5.2/ + /6.0/ — version, Python (3.10–3.14) and PostgreSQL (14+) support matrices; 6.0 non-LTS / drops 3.10–3.11. HIGH
- https://www.django-rest-framework.org/community/3.16-announcement/ — DRF 3.16 supports Django 5.2 + Python 3.13. HIGH
- PyPI JSON API (verified 2026-05-30): django 5.2/6.0.5, djangorestframework 3.17.1, django-money 3.6.0, py-moneyed 3.0, drf-simplejwt 5.5.1, dj-rest-auth 7.2.0, django-allauth 65.18.0, psycopg 3.3.4, aiogram 3.28.2, python-telegram-bot 22.7, pytest 9.0.3, pytest-django 4.12.0, factory_boy 3.3.3, hypothesis 6.155.1, coverage 7.14.1, drf-spectacular 0.29.0, gunicorn 26.0.0, celery 5.6.3, redis 8.0.0. HIGH
- npm registry (verified 2026-05-30): react 19.2.6, vite 8.0.14, @tanstack/react-query 5.100.14, react-hook-form 7.76.1, zod 4.4.3, @hookform/resolvers 5.4.0, react-router-dom 7.16.0, style-dictionary 5.4.2, typescript 6.0.3, tailwindcss 4.3.0. HIGH
- https://django-money.readthedocs.io/ + https://django-shop.readthedocs.io/en/latest/reference/money-types.html — MoneyField is per-row currency; single-currency apps can use plain Decimal. MEDIUM (informs the reject decision)
- https://www.django-antipatterns.com/antipattern/using-a-floatfield-for-currencies.html — float-for-money antipattern. HIGH
- https://dj-rest-auth.readthedocs.io/en/latest/configuration.html — `JWT_AUTH_HTTPONLY`, cookie + CSRF settings. HIGH
- https://hypothesis.readthedocs.io/ — property-based testing model (invariants over generated inputs). HIGH
- https://github.com/aiogram/aiogram + https://docs.python-telegram-bot.org/ — aiogram 3.x async/FSM vs PTB 22.x. MEDIUM

---
*Stack research for: shared-expense / trip-budget ledger (Django/DRF + React, future Telegram bot + mobile)*
*Researched: 2026-05-30*
