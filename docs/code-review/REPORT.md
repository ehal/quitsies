# Full Code Review — Trip Budget Planner

**Date:** 2026-06-01
**Scope:** Whole project (pure money engine, Django/DRF backend, React SPA, Docker/infra).
**Method:** Multi-agent static review (8 parallel area reviewers + adversarial verification of
every serious finding) followed by live browser verification against the running Docker stack.
**Reviewer:** Claude Opus 4.8 (orchestrated multi-agent workflow).

Raw machine-readable findings: [`static-review-raw.json`](./static-review-raw.json).

---

## 0. TL;DR

- **Root cause of "every page except create-trip is broken"** was a **two-part CSRF defect** (not
  a session bug): Django rejected every cookie-authed mutation with `403 CSRF Failed: Origin
  checking failed`, and the `csrftoken` cookie was never issued. **Fixed.** A separate
  cold-start re-login defect (valid refresh token ignored) was also found and **fixed**.
- A **multi-agent review surfaced 39 confirmed findings** (1 was refuted on adversarial
  re-check). The flagship one — **MON-1**, a money-correctness bug that mis-settled the exact
  "3 couples, one spouse pays" scenario the product is built for — is **fixed and regression-tested**.
- **All HIGH and MEDIUM findings are fixed**, plus most LOW. Remaining items are documented as
  accepted/deferred with rationale (§6).
- **Verified live in the browser** (mobile viewport): trip creation, 8 diverse expenses, and
  who-owes-whom balances all compute correctly (`Σ balances == 0` across the whole ledger).
- Gates green: backend pytest suite, frontend vitest (306 tests), `tsc -b` (now **strict**),
  import-linter purity contracts.

---

## 1. The auth blocker — root cause & fix

The user reported "all pages except adding a trip don't work — API auth problems." Investigation
in the browser network tab showed the real failure was **not** a login/session problem:

1. **GET requests worked** (pages loaded), but **every unsafe request (POST/PUT/PATCH/DELETE)
   returned `403`** with body:
   `CSRF Failed: Origin checking failed - http://localhost:5173 does not match any trusted origins.`
2. The browser had **no `csrftoken` cookie at all** (`document.cookie` was empty of it).

### Why (two independent defects)

- **Origin check (AUTH-2a).** `JWT_AUTH_COOKIE_USE_CSRF=True` makes Django verify the request
  `Origin` header on every cookie-authed unsafe method. It accepts the origin only if it equals
  `scheme://request.get_host()` or is in `CSRF_TRUSTED_ORIGINS`. In the Docker topology the
  browser's `Origin` is the **ported** SPA origin `http://localhost:5173`, while nginx proxies
  with a `Host` that drops the port, so `get_host()` reconstructs `http://localhost` (no `:5173`).
  They don't match, and `CSRF_TRUSTED_ORIGINS` was unset → 403 on every mutation.
- **No CSRF cookie bootstrap (AUTH-2b).** The dj-rest-auth login/user views never call
  `get_token()`, so the `csrftoken` cookie was never planted. Even with the Origin check fixed,
  the token check would then fail with "CSRF cookie not set."

### Fix

- `CSRF_TRUSTED_ORIGINS` added to `base.py`, env-driven, defaulting to the credentialed CORS
  origins (the SPA origins). (`backend/config/settings/base.py`)
- `CsrfSeedingUserDetailsView` — the `/api/auth/user/` bootstrap probe (which the SPA fires on
  every load) is now decorated with `ensure_csrf_cookie`, so the `csrftoken` cookie is planted for
  the whole session — for a fresh login **and** a returning session, and even on the 401 of an
  expired-access cold start. (`backend/apps/accounts/views.py`, `urls.py`)

### Cold-start re-login defect (AUTH-1, separate)

The short-lived access cookie (15 min) expiring while the 7-day refresh cookie is still valid used
to **force re-login on every return visit**: the `/auth/user/` bootstrap probe 401'd and was
deliberately excluded from the axios refresh path (to avoid an old reload loop), so the app bounced
to `/login` instead of refreshing. **Fixed** with a refresh-aware `bootstrapUser` that tries one
`POST /auth/token/refresh/` on the probe 401 before giving up — done client-side, so no reload loop
is reintroduced. (`frontend/src/api/auth.ts`, `ProtectedRoute.tsx`, `SessionProvider.tsx`)

**Verified live:** on a cold reload the network showed `/auth/user/ 401 → /auth/token/refresh/ 200
→ /auth/user/ 200 → /trips/ 200`, staying on the app (no `/login` bounce). All mutations now `201`.

---

## 2. Method

A background workflow fanned out **8 area reviewers** in parallel (money engine; expenses backend;
trips backend; auth & accounts; audit/soft-delete/common; frontend transport; frontend features;
components/config/infra). Each returned structured findings; every **critical/high/medium** finding
was then handed to an independent **adversarial verifier** prompted to *refute by default* — only
findings confirmed against the actual code survived. 29 agents, ~2.2M tokens.

A **second-round review** then audited the fix commits themselves for correctness, regressions, and
incompleteness (see §7).

---

## 3. Findings summary

40 findings raised → **1 refuted**, **39 confirmed** (several of which are INFO "no-defect"
confirmations that the code was correct). Severity is the adversarially-corrected severity.

| Severity | Count | Examples |
|----------|-------|----------|
| HIGH | 4 | MON-1 money mis-settlement, TRIP-1 hard-delete, FEAT-1 broken tally, AUTH-2 CSRF |
| MEDIUM | ~12 | TRIP-2/3/4, AUDIT-1/2, EXP-1/2, AUTH-1 cold-start, FEAT-2, INF-3/5, MON-2 |
| LOW | ~15 | EXP-3/4/5, AUTH-3/4, MON-3, INF-1/2/6/7/8/10, AUDIT-3, TRIP-5 |
| INFO | ~7 | Money component float-free (no defect), receipt path private (no defect), … |
| REFUTED | 1 | INF-4 (compose ships a dev-only config) — info-level at most |

---

## 4. Fixes applied

All fixes landed in two atomic commits (`fix(backend): code-review round 1 …`,
`fix(frontend): code-review round 1 …`).

### Money engine (the core value)

- **MON-1 (HIGH, correctness)** — `_aggregate_payments` keyed payments by the **raw** payer id
  while charges keyed by the **overlay-resolved** payer node. So when a *dependent* paid (the
  common case for "one spouse pays for the pair"), the credit landed on the dependent instead of
  rolling onto their payer — producing wrong who-owes-whom edges, and even rejecting an ordinary
  "each spouse pays their half" expense as `AMBIGUOUS_MULTI_PAYER_NETTING`. **Fix:** resolve each
  payment's payer through the same per-expense overlay (symmetric to the charge roll-up).
  (`domain/orchestrators.py`) Regression-tested (`tests/domain/test_mon1_mon2_regression.py`).
- **MON-2 (MEDIUM, correctness)** — `apply_rounding` (the canonical division primitive) silently
  under/over-distributed if given ideal shares that don't sum to ~total. **Fix:** explicit
  precondition guard raising `IDEAL_SHARES_MISMATCH`. (`domain/money.py`, `domain/errors.py`)
- **EXP-3 (LOW)** — `compute_trip_balances` hand-rolls the trip-level fold and bypassed the
  engine's conservation guards. **Fix:** replicate INV-4 (`Σ == 0`) and INV-5 (one edge per pair)
  assertions. (`backend/apps/expenses/services.py`)

### Access control / data integrity

- **TRIP-1 (HIGH, data-integrity)** — `DELETE /api/trips/{id}/` and `/api/persons/{id}/`
  **hard-deleted** (bypassing soft-delete + audit). **Fix:** `_SoftDeleteDestroyMixin` routes
  DELETE through the audited `disable()` primitive (204; blank reason → 400; re-DELETE → 404).
  (`backend/apps/trips/views.py`) Regression-tested.
- **TRIP-2 (MEDIUM, correctness)** — the single-level payer invariant could be bypassed by
  demoting an existing payer that still has dependents. **Fix:** reject it in `validate_overlay`
  and `Person.clean`. (`backend/apps/trips/services.py`, `models.py`) Regression-tested.
- **TRIP-3 (MEDIUM, correctness)** — `setup_trip` validated the overlay inline mid-construction,
  so a forward-reference chain escaped depending on input order. **Fix:** validate after **all**
  links are wired. (`backend/apps/expenses/services.py`) Regression-tested.
- **TRIP-4 (MEDIUM, correctness)** — the currency allowlist accepted non-2-decimal codes (JPY)
  while the money path is hardcoded to exponent 2. **Fix:** restrict the allowlist to 2-minor-unit
  codes and de-duplicate it into `apps.common.constants.ALLOWED_CURRENCIES` (mirrored client-side).
- **AUDIT-1 / EXP-1 (MEDIUM, data-integrity)** — restore (`enable`) bypassed the actor+reason
  accountability requirement. **Fix:** `"enable"` added to `_ACCOUNTABLE_ACTIONS`.
- **AUDIT-2 (MEDIUM, data-integrity)** — the Django admin allowed hard-delete and unaudited edits
  of every ledger model. **Fix:** shared `ReadOnlyAdmin` (inspection only). (`apps/common/admin.py`)
- **EXP-2 (MEDIUM, data-integrity)** — `edit_expense` hard-deleted child rows without auditing
  their prior values (a split-only edit was unreconstructable). **Fix:** capture the child
  composition into the audit before/after.
- **EXP-5 (LOW)** — a re-fetched soft-disabled category raised an unhandled 500. **Fix:** map
  `Category.DoesNotExist` to a clean 400.

### Auth / frontend transport

- **AUTH-1 (MEDIUM)** — cold-start re-login (see §1). **Fixed.**
- **AUTH-3 (LOW)** — `isAuthEndpoint` used a substring `includes` (over-broad). **Fix:** anchor to
  the path tail (`endsWith`). (`frontend/src/api/client.ts`)
- **AUTH-4 (LOW)** — case-sensitive email uniqueness vs case-insensitive registration. **Fix:**
  lowercase the whole email in `User.save`. (`backend/apps/accounts/models.py`)
- **MON-3 (LOW)** — the refresh-failure redirect fired once per concurrent in-flight request
  (double navigation). **Fix:** redirect once per refresh cycle (inside the shared promise).

### Frontend features / UX

- **FEAT-1 (HIGH, bug)** — the live add-expense tally was pinned at €0.00 the whole entry session
  (it read the never-written reducer field, not the RHF total). **Fix:** read `watch("total")`.
  **Verified live** ("оплачено €0.00 из €50.00 · осталось €50.00"). (`AddExpensePage.tsx`)
- **FEAT-2 (MEDIUM, correctness)** — the create-trip reducer could orphan a dependent / build a
  chained `settled_by_index` when a referenced payer was demoted. **Fix:** reconcile dependents on
  demotion + only allow rolling up to a real payer node. (`createTripReducer.ts`)
- **MON-2/settle (MEDIUM)** — recording a settlement didn't invalidate the `['settlements']` cache,
  so the new transfer was missing from History for up to 30s. **Fix:** invalidate it. (`SettlePage.tsx`)
- **Navigation (matches the "pages don't work" symptom)** — on the rootless trips-list and
  form-back create-trip shells, the sidebar nav linked to **non-existent** routes (`/balances`,
  `/history`, `/add`, `/account`) → blank pages. **Fix:** `defaultHref` resolves trip-scoped items
  to `/trips` when there's no active trip, plus a catch-all route redirects any unmatched authed
  path to `/trips`. (`AppShell.tsx`, `routes.tsx`)

### Quality / a11y / hardening

- **INF-3 (MEDIUM, quality)** — TypeScript `strict` was off project-wide. **Fix:** enabled in both
  tsconfigs — **0 resulting errors** (the code was already strict-clean).
- **INF-5 (MEDIUM, a11y)** — `Segmented` announced the tabs pattern (`role=tablist/tab`) without
  keyboard tab semantics. **Fix:** switch to `radiogroup/radio` (matches click-only select).
- **INF-6 (LOW, a11y)** — `Sheet` was `aria-modal` but didn't trap focus. **Fix:** trap Tab/Shift+Tab.
- **INF-2 (LOW, config)** — the nginx CSP blocked the Google Fonts stylesheet + webfont. **Fix:**
  allow `fonts.googleapis.com` (style-src) + `fonts.gstatic.com` (font-src).
- **INF-1 (LOW, security)** — no HSTS. **Fix:** `SECURE_HSTS_SECONDS` + includeSubDomains + preload
  in `prod.py`.

---

## 5. Browser verification (live, against the running Docker stack)

Mobile viewport (666×411). Re-built `web` + `frontend` images so the running app uses the fixes.

- **Auth:** cold reload → silent refresh, stayed signed in; `csrftoken` cookie now present.
- **Create trip (6 people / 3 couples):** `POST /api/trips/setup/` → **201** (was 403).
- **8 diverse expenses**, all `201`, covering: a **dependent paying the whole bill (MON-1)**,
  partial participation, alcohol sub-split (drinkers ≠ eaters), multi-payer, non-food excursion,
  single-person self-purchase, and an even 6-way split.
- **Who-owes-whom balances** (the product's core answer) computed correctly and **conserve money
  exactly** — `Σ balances == 0` across all 8 expenses. Spot-checked by hand and matched the
  rendered UI: e.g. after the first three expenses Anna **+€45.33**, Boris **−€15.33**, Viktor
  **−€30.00** with the correct 3 netting edges.
- **Pages that "didn't work" now work:** Balances, History (3→8 operations), Reports
  (by-category / by-person), all rendering correctly on mobile with the bottom-nav chrome.

---

## 6. Deferred / accepted (with rationale)

| ID | Item | Disposition |
|----|------|-------------|
| INF-10 | No ESLint config | **Deferred** — needs `eslint` + typescript-eslint/react plugins installed (network + package changes); not added as a non-runnable config. Follow-up. |
| INF-8 | CSP keeps `style-src 'unsafe-inline'` | **Accepted** — required by the app's inline `style={{…}}` attributes; tightening needs a nonce/refactor. Documented. |
| INF-7 | `Chip role=switch` can't express "excluded" vs "unselected" | **Accepted (low)** — cosmetic a11y nuance; the control is operable. Follow-up. |
| AUDIT-3 | Append-only audit enforced in Python only (a raw SQL UPDATE bypasses it) | **Accepted (v1)** — a DB-level trigger is the v2 hardening; no app code path mutates the audit table, and the admin is now read-only. |
| EXP-4 | `attach_receipt` orphan-file window if the row INSERT itself fails | **Accepted (low)** — narrow window, v1 is FileSystemStorage at 6-user scale; v2 object-storage swap closes it. |
| TRIP-5 | "no owner-DELETE soft-delete test" | **Resolved** — covered by the new TRIP-1 regression tests. |
| INF-4 | compose ships a dev-only config | **Refuted** on re-check — not a defect in v1 local-Docker scope. |

---

## 7. Gate status

- **Backend:** `pytest` full suite green (incl. new MON-1/MON-2 domain regressions and TRIP-1/2/3 +
  AUDIT-1 backend regressions; updated the email-normalization and currency-allowlist tests).
- **Frontend:** `vitest` 306/306 green; `tsc -b` **strict** clean.
- **Architecture:** import-linter — `domain purity KEPT`, `only expenses.services imports the
  engine KEPT`.
- **Docker:** `web` + `frontend` images rebuilt and serving; migrations applied cleanly.

---

## 8. Round-2 review — audit of the fixes ("until clean")

A second multi-agent review (5 reviewers + adversarial verification) audited the round-1 fix
commits specifically for **correctness of the fixes, regressions, and incompleteness**. Result:

**20 findings, 0 real defects.** Every fix was independently confirmed correct:

- **MON-1** — verified symmetric to the charge roll-up; conserves money (`Σ == 0`) in all cases
  (single/multi payer, dependent pays, identity overlay, non-participating payer); the flagged
  identity case does **not** mis-credit. Regression tests assert the exact numbers.
- **MON-2** — the `0 ≤ remainder ≤ n` bound is exactly right (no off-by-one); zero false rejections
  of valid equal splits.
- **TRIP-3** — post-wiring validation catches a chain in **both** orderings and does not
  false-reject valid couples, nor interact badly with the TRIP-2 dependents check.
- **TRIP-2 / TRIP-4 / AUDIT-1 / EXP-2 / EXP-3 / EXP-5 / AUTH-4 / CSRF seed / CSRF_TRUSTED_ORIGINS /
  HSTS / FEAT-1 / FEAT-2 / settlements-cache / nav / Segmented / Sheet** — all verified correct.

One **cosmetic** note (low/quality): the override registered the URL name `rest_user_details`
twice. Resolved by dropping the explicit `name=` from the override (the library include keeps the
canonical name; `reverse()` still resolves to the same `/api/auth/user/`, and request resolution
still hits the CSRF-seeding override because it is matched first).

**Conclusion: the branch is clean** — no outstanding correctness, security, or data-integrity
defects from the review. Remaining items are the accepted/deferred LOW polish in §6.
