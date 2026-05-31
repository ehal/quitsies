// csrf.ts — read the Django CSRF cookie so the axios client can echo it as the X-CSRFToken
// header on unsafe requests.
//
// The backend runs cookie-JWT with JWT_AUTH_COOKIE_USE_CSRF=True (config/settings/base.py
// REST_AUTH), so DRF enforces CSRF on cookie-authed UNSAFE methods (POST/PUT/PATCH/DELETE). The
// CSRF cookie is Django's default `csrftoken` (NOT httpOnly — JS can read it), echoed in the
// default `X-CSRFToken` header. base.py sets no CSRF_COOKIE_NAME/CSRF_HEADER_NAME override, so the
// Django defaults apply (RESEARCH Assumption A1 — confirm at HUMAN-UAT). The access/refresh JWT
// cookies (`tbp-access`/`tbp-refresh`) ARE httpOnly and are never read here — they ride along via
// `withCredentials`.

/** Django's default CSRF cookie name (CSRF_COOKIE_NAME default). */
export const CSRF_COOKIE_NAME = "csrftoken";

/** DRF's default CSRF header name (CSRF_HEADER_NAME default `HTTP_X_CSRFTOKEN`). */
export const CSRF_HEADER_NAME = "X-CSRFToken";

/** HTTP methods that do NOT mutate state — no CSRF token required on these. */
export const SAFE_METHODS = ["GET", "HEAD", "OPTIONS", "TRACE"] as const;

/**
 * Escape RegExp metacharacters in a string so it can be safely interpolated into a `new RegExp`
 * source as a literal. Without this, a cookie name containing regex metacharacters would either
 * mis-match or (with a crafted name) build a catastrophic-backtracking pattern (WR-04).
 */
function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Read a cookie value from `document.cookie` by name, or null if absent.
 *
 * Uses a name-anchored regex (`(?:^|; )<name>=([^;]*)`) so a cookie whose name is a suffix of
 * another (e.g. `token` vs `csrftoken`) is not mis-matched, and URL-decodes the value. The name is
 * escaped before interpolation so a configurable/overridden cookie name carrying regex
 * metacharacters cannot mis-match or inject a pathological pattern (WR-04 — latent ReDoS sink).
 */
export function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp("(?:^|; )" + escapeRegExp(name) + "=([^;]*)"));
  return match ? decodeURIComponent(match[1]) : null;
}

/** True iff `method` is a state-changing (unsafe) method that requires a CSRF token. */
export function isUnsafeMethod(method: string | undefined): boolean {
  const upper = (method ?? "GET").toUpperCase();
  return !SAFE_METHODS.includes(upper as (typeof SAFE_METHODS)[number]);
}
