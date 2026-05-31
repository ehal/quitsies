---
phase: 05-responsive-react-web-app
reviewed: 2026-05-31T00:00:00Z
depth: standard
files_reviewed: 28
files_reviewed_list:
  - frontend/src/api/client.ts
  - frontend/src/api/csrf.ts
  - frontend/src/api/dto.ts
  - frontend/src/api/auth.ts
  - frontend/src/api/trips.ts
  - frontend/src/api/expenses.ts
  - frontend/src/api/settlements.ts
  - frontend/src/api/receipts.ts
  - frontend/src/api/queryKeys.ts
  - frontend/src/lib/money.ts
  - frontend/src/lib/errors.ts
  - frontend/src/lib/idempotency.ts
  - frontend/src/components/Money.tsx
  - frontend/src/app/routes.tsx
  - frontend/src/app/ProtectedRoute.tsx
  - frontend/src/app/ActiveTripProvider.tsx
  - frontend/src/app/SessionProvider.tsx
  - frontend/src/features/add-expense/surveyReducer.ts
  - frontend/src/features/add-expense/tally.ts
  - frontend/src/features/add-expense/toPayload.ts
  - frontend/src/features/add-expense/AddExpensePage.tsx
  - frontend/src/features/add-expense/addExpenseSchema.ts
  - frontend/src/features/add-expense/steps.tsx
  - frontend/src/features/auth/AuthPage.tsx
  - frontend/src/features/auth/authSchemas.ts
  - frontend/src/features/balances/BalancesPage.tsx
  - frontend/src/features/reports/ReportsPage.tsx
  - frontend/src/features/reports/reportScale.ts
  - frontend/src/features/expense-detail/ExpenseDetailPage.tsx
  - frontend/src/features/expense-detail/SharesTable.tsx
  - frontend/src/features/expense-detail/ReceiptPanel.tsx
  - frontend/src/features/history/HistoryPage.tsx
  - frontend/src/features/history/historyMerge.ts
  - frontend/src/features/settle/SettlePage.tsx
  - frontend/src/features/settle/settleSchema.ts
  - frontend/src/features/auth/AuthPage.tsx
  - frontend/vite.config.ts
  - frontend/nginx.conf
  - frontend/Dockerfile
  - docker-compose.yml
  - frontend/index.html
findings:
  critical: 0
  warning: 7
  info: 4
  total: 11
status: fixed
remediation:
  fixed_at: 2026-05-31
  fixer: gsd-code-fixer (frontend-only --fix pass)
  warnings_fixed: 7
  warnings_skipped: 0
  info_fixed: 0
  info_accepted: 4
  verification:
    tests: "295 passed / 29 files"
    typecheck: "tsc -b: pass"
    build: "vite build: pass"
  commits:
    WR-01: 3668ce9  # resolve real category ids from cache + seeded fallback
    WR-02: 13b9f24  # nginx security response headers (CSP/XFO/XCTO/Referrer)
    WR-03: 3462b30  # index.html no-cache, must-revalidate
    WR-04: 7bda7ab  # escape cookie name before readCookie regex
    WR-05: a8353a1  # safeNext backslash/encoded open-redirect hardening
    WR-06: d79f765  # formatParts NaN guard
    WR-07: c2f7d94  # ReceiptPanel shows just-uploaded receipt from mutation state
  notes: >
    WR-01 needs human verification at UAT-1 (logic depends on a real non-seeded trip filing
    under the correct category). WR-02 index.html meta-CSP intentionally omitted (would break the
    Vite dev server); nginx is the prod CSP surface. INFO IN-01..IN-04 accepted as non-defects.
    See 05-HUMAN-UAT.md FOLLOW-UP-5 + "Code-review fix notes".
status_was: issues_found
---

# Phase 5: Code Review Report

**Reviewed:** 2026-05-31
**Depth:** standard
**Files Reviewed:** ~40 (priority risk-bearing logic read in full; primitives/CSS/tests skimmed per scope note)
**Status:** issues_found

## Summary

I reviewed the Phase 5 React SPA against the four highest-risk axes called out in the brief: the cookie-CSRF + 401-refresh transport security, the auth-gated receipt rendering, the no-client-money-math invariant, and real-API contract fidelity. **The core security and money guarantees hold.** Specifically:

- **Money invariant: intact.** Every screen (`BalancesPage`, `ReportsPage`, `SharesTable`, `HistoryPage`, `ExpenseDetailPage`) renders server strings via `<Money>` and performs no summation/netting/derivation of `.amount`/`.total`/`.balance`. The only arithmetic is `tally.ts` (integer-minor-unit echo of the user's own typed payer amounts) and `reportScale.ts`/`netKind`/`leadKeyByMax` (unitless presentation scaling + sign reads, never producing money). A targeted grep for `reduce`/`Number()±` over money found nothing outside the sanctioned `tally.ts`. `historyMerge.ts` groups by date only — no per-day tally.
- **Transport security: correct and well-tested.** `client.ts` refreshes at most once per request (`__retried` marker survives the retry), dedupes concurrent 401s into one shared `refreshing` promise, excludes `/auth/login//registration//token/refresh/` from the refresh path, attaches CSRF only on unsafe methods, sets `withCredentials`, and never reads/writes a token from JS storage. `client.test.ts` exercises each of these.
- **Receipts: auth-gated only.** `receiptUrl(id)` returns `/api/receipts/:id/` (the auth-gated endpoint mirroring `ReceiptRead.url`); no public/static media path is ever constructed. No `dangerouslySetInnerHTML`/`innerHTML`/`eval` anywhere; no hardcoded secrets in the bundle. The `?next=` open-redirect guard rejects absolute + protocol-relative targets.
- **Contract fidelity: faithful.** `dto.ts` mirrors the real serializers (money as `z.string()`, `balances {per_payer,edges}` with `debtor`/`creditor`, `reports {by_category,by_payer}`, register `{email,password1,password2}`), and `errors.ts` maps `400 {code}`→domain / `400`→fields / `409`→conflict (never `422`).

No Critical defects were proven. The findings below are quality/robustness/defense-in-depth issues — the two that most warrant a fix before real-backend UAT are **WR-01** (hardcoded category-id guess can silently mis-categorize expenses) and **WR-02** (missing security response headers on the SPA/proxy origin).

## Warnings

### WR-01: Hardcoded category-id guess can submit an expense under the wrong category

**File:** `frontend/src/features/add-expense/AddExpensePage.tsx:574-576` (and call site `:129`)
**Issue:** `resolveCategoryIds()` returns a hardcoded `{ food: 1, store: 2, exc: 3 }` and feeds `state.categoryId`, which goes straight into the real `POST /api/expenses/` body (`toPayload` → `category: state.categoryId`). The `ActiveTripProvider` already fetches the trip and persons, and `TripSetupResult`/`Category` (`dto.ts:171-200`) prove categories are server-assigned per trip — their ids are NOT guaranteed to be `1/2/3` for any trip other than the seeded Greek fixture. On a real trip whose category ids differ (or where Food/Store/Excursion were created in a different order, or extra categories exist), every expense is filed under the wrong category — a silent data-integrity defect that corrupts `reports.by_category` with no error surfaced to the user. The in-file comment acknowledges this ("when the categories API exposes them per trip this can be wired through context; for now this is the stable v1 mapping"), but the mapping is an assumption, not a guarantee, and the failure mode is silent miscategorization rather than a visible error.
**Fix:** Fetch the trip's categories (the data already arrives via `POST /trips/setup/` and a categories list endpoint exists) and resolve the slug→id map from the server payload by `name`/`supports_alcohol`, exposed through `ActiveTripProvider`. Until that is wired, at minimum fail loudly (disable submit / show a banner) when the real category id for the chosen slug is unknown, rather than defaulting to `1/2/3`.
```typescript
// Resolve from server categories instead of guessing:
const categoryIds = useMemo(() => {
  const bySlug = (slug: CategorySlug) =>
    categories.find((c) => matchSlug(c, slug))?.id ?? null; // null, not a guess
  return { food: bySlug("food"), store: bySlug("store"), exc: bySlug("exc") };
}, [categories]);
// then block submit if categoryIds[state.category] == null
```

### WR-02: SPA/proxy origin ships no security response headers (CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy)

**File:** `frontend/nginx.conf:10-38`; `frontend/index.html:3-7`
**Issue:** The production nginx site that serves the SPA and reverse-proxies `/api/` sets no security headers. There is no `Content-Security-Policy`, no `X-Frame-Options`/`frame-ancestors` (the app — including the receipt lightbox — can be framed for clickjacking), no `X-Content-Type-Options: nosniff` (MIME-sniffing of proxied receipt bytes / assets), and no `Referrer-Policy`. For an app whose whole security story rests on httpOnly cookies + CSRF, a CSP is the defense-in-depth layer that contains any future injected-script/XSS regression and locks the origin to first-party script. `index.html` likewise carries no `<meta http-equiv>` fallback.
**Fix:** Add baseline headers to the nginx server block (and ideally a strict CSP, since the SPA loads only same-origin hashed assets + same-origin `/api`):
```nginx
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Content-Security-Policy "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'" always;
```
(Tune `style-src` once you confirm whether inline `style={{…}}` attributes require `'unsafe-inline'` — inline *style attributes* are allowed by `style-src` without a nonce, but inline `<style>` blocks are not.)

### WR-03: `index.html` is cached by the catch-all `location /` with no no-cache directive → stale SPA shell after deploy

**File:** `frontend/nginx.conf:29-37`
**Issue:** Hashed assets under `/assets/` get `Cache-Control: public, immutable` (correct), but the SPA entry document is served by the catch-all `location /` / `try_files … /index.html` with no explicit caching policy. Browsers/intermediaries may heuristically cache `index.html`; because the asset filenames are content-hashed and change every deploy, a stale cached `index.html` will reference asset URLs that no longer exist → a white screen / 404 chunk after a deploy until a hard refresh. This is a classic SPA cache foot-gun.
**Fix:** Serve the HTML entry with no-store/revalidate while keeping `/assets/` immutable:
```nginx
location = /index.html {
    add_header Cache-Control "no-cache, must-revalidate" always;
    try_files $uri =404;
}
location / {
    try_files $uri $uri/ /index.html;
}
```

### WR-04: `readCookie` builds a `RegExp` from an un-escaped name (latent regex/ReDoS injection)

**File:** `frontend/src/api/csrf.ts:27-30`
**Issue:** `new RegExp("(?:^|; )" + name + "=([^;]*)")` interpolates the `name` argument directly into a regex source with no escaping. Today the only call site passes the module constant `CSRF_COOKIE_NAME = "csrftoken"`, so it is **not currently exploitable** — hence WARNING, not Critical. But it is a latent injection sink: any future caller (or a refactor that reads a configurable/`CSRF_COOKIE_NAME`-overridden name, which `csrf.ts:6-8` explicitly anticipates as a HUMAN-UAT item) that passes a name containing regex metacharacters would mis-match cookies or, with a crafted name, create a catastrophic-backtracking pattern.
**Fix:** Escape the name before interpolation (or match without a dynamic regex):
```typescript
const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const match = document.cookie.match(new RegExp("(?:^|; )" + escaped + "=([^;]*)"));
```

### WR-05: `safeNext` open-redirect guard does not normalize backslashes

**File:** `frontend/src/features/auth/AuthPage.tsx:40-45`
**Issue:** `safeNext` rejects `!next.startsWith("/")` and `next.startsWith("//")`, blocking absolute and protocol-relative targets. It does not account for backslash variants (`/\evil.com`, `\/evil.com`, `/%2F%2Fevil.com`) that some user agents normalize toward `//evil.com`. The real-world risk here is **low** because the validated value is handed to react-router's `navigate()` (client-side routing), not `window.location.assign`, so a cross-origin target is treated as an in-app path rather than a navigation off-origin — but the function is named/commented as the open-redirect guard (T-05-15), so it should be airtight rather than relying on the consumer.
**Fix:** Also reject a backslash in the leading segment and decode before checking:
```typescript
function safeNext(next: string | null): string | null {
  if (!next) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(next); } catch { return null; }
  if (!decoded.startsWith("/")) return null;
  if (decoded.startsWith("//") || decoded.startsWith("/\\") || decoded.startsWith("\\")) return null;
  return next;
}
```

### WR-06: `Number(value)` in `formatParts`/`netKind`/`barFraction` silently coerces malformed money strings to NaN/0

**File:** `frontend/src/lib/money.ts:79`; `frontend/src/features/reports/ReportsPage.tsx:85`; `frontend/src/features/reports/reportScale.ts:36-46`
**Issue:** `formatParts` does `Math.abs(Number(value))` and feeds the result to `Intl.NumberFormat`. If the server ever returns a non-numeric money string (e.g. an unexpected `"—"`, a thousands-grouped `"1,234.50"`, or an empty string), `Number(value)` is `NaN`; `Intl.NumberFormat.formatToParts(NaN)` yields `"NaN"`-shaped parts and the UI renders a garbage amount (`€NaN`) instead of failing or showing a neutral placeholder. The zod layer guarantees the field is a *string* but does not constrain it to a numeric decimal, so this is reachable on any backend drift. `reportScale.barFraction` and `netKind` guard with `Number.isFinite`, but `formatParts` (the most-used path, every `<Money>`) does not.
**Fix:** Guard the parse in `formatParts` and render a neutral fallback for a non-finite value:
```typescript
const n = Number(value);
const magnitude = Number.isFinite(n) ? Math.abs(n) : 0; // never feed NaN to Intl
```
Optionally tighten the DTO money fields with a decimal-string `.refine(...)` so malformed money is caught at the boundary (`.parse()`), consistent with the "don't trust the wire" stance already applied elsewhere.

### WR-07: `ReceiptPanel` is always rendered with `receipt={null}`, so an attached receipt is never displayed

**File:** `frontend/src/features/expense-detail/ExpenseDetailPage.tsx:267`
**Issue:** `<ReceiptPanel expenseId={expenseId} tripId={tripId} receipt={null} />` hardcodes `receipt={null}`. `ExpenseResult`/`ExpenseResultT` (`dto.ts:111-122`) does not carry a receipt, and the detail GET currently returns no receipt id (the comment notes "the detail contract carries no receipt id yet (FOLLOW-UP)"). The consequence is a real functional gap: after a successful upload, `ReceiptPanel.onSuccess` invalidates `['expense', tripId, expenseId]` and the detail refetches — but since the refetched `ExpenseResult` still has no receipt field and the prop is hardcoded `null`, the panel re-renders in the NONE ("attach") state rather than ATTACHED. A user who just uploaded a receipt sees the attach affordance again, with no thumbnail and no error, suggesting the upload failed. This is a known backend-contract gap, but the frontend silently presents it as "no receipt" with no indication that the upload actually succeeded.
**Fix:** Once the detail (or a `GET /api/receipts/?expense=:id`) returns the receipt, thread it into the prop. Until then, surface the post-upload success state from the mutation (e.g. keep the just-uploaded `ReceiptReadT` from `uploadReceipt`'s parsed return in local state and pass it as the `receipt`), so a successful attach is reflected immediately instead of snapping back to the empty state.

## Info

### IN-01: Inconsistent CSS-module import style on `BalancesPage`

**File:** `frontend/src/features/balances/BalancesPage.tsx:33`
**Issue:** `import "./BalancesPage.module.css";` (side-effect) vs. every other screen's `import styles from "./X.module.css"`. This is intentional and documented — `BalancesPage.module.css` is authored entirely with `:global(...)` selectors because the markup classes come from shared primitives (`DebtEdge`, `Avatar`, `Money`) and child components, so there are no locally-scoped class names to bind. Not a bug; flagged only for the reader who expects the `styles` convention everywhere.
**Fix:** None required. Optionally add a one-line note at the import site mirroring the CSS file's header so the divergence is obvious in the TSX.

### IN-02: `RegisterForm` drops DRF `non_field_errors` / `password`-keyed errors to a generic banner

**File:** `frontend/src/features/auth/AuthPage.tsx:227-237`
**Issue:** The register error mapping only routes `email`/`password1`/`password2` field errors onto the form; anything else (e.g. allauth `non_field_errors`, or a `password` key) sets `mapped = false` → a generic "Что-то пошло не так" banner, losing the server's specific message (e.g. password-too-common). Acceptable as a safe fallback, but it discards actionable validation text the user needs to fix the form.
**Fix:** Add a `non_field_errors`/unmapped-keys path that surfaces the joined message in the shared `serverError` banner instead of the generic string.

### IN-03: `error.config?.url` chain in `isLoginCredentialsError` reads a non-standard path

**File:** `frontend/src/lib/errors.ts:71`
**Issue:** `err.response?.config?.url ?? err.config?.url` — axios puts the request config at `error.config`, not `error.response.config`. The first branch is effectively dead (it relies on `response.config`, which axios does not populate the same way), but it is harmless because the `LoginForm` caller passes the URL explicitly (`isLoginCredentialsError(e, "/auth/login/")`, `AuthPage.tsx:151`) and `err.config?.url` is the correct fallback. No behavioral defect.
**Fix:** Drop the `err.response?.config?.url` term and rely on `err.config?.url`, or document why both are kept.

### IN-04: `AddExpensePage` mutationFn has a dead `?? newIdempotencyKey()` fallback

**File:** `frontend/src/features/add-expense/AddExpensePage.tsx:178`
**Issue:** `createExpense(body, idempotencyKeyRef.current ?? newIdempotencyKey())`. `submit()` always assigns `idempotencyKeyRef.current` before calling `mutation.mutate` (`:259-261`), so the `?? newIdempotencyKey()` branch is unreachable on the normal path. It is harmless (and a benign safety net), but a reader could misread it as "a fresh key may be minted per attempt," which would violate the stability contract if the ref assignment were ever removed. The ref-then-mutate ordering is correct; the fallback just obscures the invariant.
**Fix:** Remove the fallback (let it throw if the ref is unexpectedly null) or add a comment that the ref is guaranteed set by `submit()`.

---

_Reviewed: 2026-05-31_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
