// client.ts — the single shared axios instance for every /api/* call.
//
// Source: derived from the verified backend contract in config/settings/base.py
// (REST_AUTH / SIMPLE_JWT) and 05-RESEARCH.md "Pattern 1: axios cookie-JWT client".
//
// Two load-bearing behaviors (the SPA's transport security/UX contract):
//
//   1. CSRF on unsafe methods (Pitfall 5 / T-05-07). JWT_AUTH_COOKIE_USE_CSRF=True means DRF
//      enforces CSRF on cookie-authed POST/PUT/PATCH/DELETE. A request interceptor reads the
//      non-httpOnly `csrftoken` cookie and echoes it in `X-CSRFToken`. GET/HEAD/OPTIONS/TRACE
//      carry no token.
//
//   2. Single 401 -> refresh-once -> retry, else /login (Pitfall 2 / T-05-08). The access cookie
//      is httpOnly, so the SPA cannot pre-empt expiry — it discovers a 401 reactively. On the
//      FIRST 401 from a NON-auth route, call POST /auth/token/refresh/ exactly once (concurrent
//      401s share ONE in-flight refresh promise), then retry the original request with the new
//      access cookie. If refresh fails, the session is truly gone -> redirect to /login. A
//      401/400 from an AUTH endpoint (/auth/login/, /auth/registration/, /auth/token/refresh/,
//      /auth/user/) is NEVER refreshed — it is surfaced to the caller (a login 400 = invalid
//      credentials, handled via lib/errors.isLoginCredentialsError; the /auth/user/ bootstrap
//      probe's 401 is handled by ProtectedRoute's client-side <Navigate to="/login">), which
//      prevents a refresh/redirect (and full-page reload) loop.
//
// No JWT is ever read or stored in JS — the httpOnly `tbp-access`/`tbp-refresh` cookies ride along
// via `withCredentials: true`.

import axios from "axios";
import type { AxiosError, AxiosRequestConfig, InternalAxiosRequestConfig } from "axios";

import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, isUnsafeMethod, readCookie } from "./csrf";

/** The relative refresh path (resolved against the `/api` baseURL). */
export const REFRESH_PATH = "/auth/token/refresh/";

/**
 * Auth endpoints whose 401/400 must be surfaced to the caller, NEVER refreshed (Pitfall 2):
 *   - /auth/login/, /auth/registration/ — the forms own their own error UX (a 400 = bad creds).
 *   - /auth/token/refresh/ — the refresh endpoint failing IS the session-expired signal
 *     (refreshing a failed refresh would loop).
 *   - /auth/user/ — the BOOTSTRAP session probe (SessionProvider/ProtectedRoute), but ONLY on GET.
 *     Its 401 means "no session" and is handled by ProtectedRoute with a CLIENT-SIDE
 *     <Navigate to="/login">. It must NOT be refreshed here: refreshing then hard-redirecting
 *     (window.location.assign) reloads the whole SPA, which re-fires the probe -> refresh ->
 *     reload … an INFINITE reload loop on every unauthenticated visit. (Bug surfaced by the Docker
 *     unauthenticated first-load: the documented invariant in ProtectedRoute.tsx — "/auth/user/ is
 *     NOT in the refresh path" — was not actually enforced here.)
 *
 *     The GET carve-out arrived with Ф4, which gave that same URL a PATCH (renaming the account).
 *     A write is not a session probe: nothing redirects on its 401, so excluding it only meant
 *     that saving your name 15 minutes into a session failed with "не удалось сохранить" while a
 *     perfectly good refresh cookie sat unused. The reload loop the exclusion exists to prevent is
 *     a property of the BOOTSTRAP READ, so the exclusion is scoped to that read.
 */
const AUTH_NO_REFRESH_FRAGMENTS = [
  "/auth/login/",
  "/auth/registration/",
  REFRESH_PATH,
];

/** Excluded from refresh on GET only — the bootstrap probe (see above). */
const AUTH_NO_REFRESH_ON_READ = ["/auth/user/"];

/**
 * True iff this request URL targets an auth endpoint that must be excluded from the refresh path.
 *
 * Anchored to the END of the path (AUTH-3): a bare `includes` would exclude ANY url merely
 * CONTAINING an auth fragment (e.g. a hypothetical `/trips/auth/user/x`), over-broadly disabling
 * refresh. The auth endpoints all sit at the path tail (`/api/auth/user/`, `/api/auth/login/`, …),
 * so matching `path.endsWith(fragment)` (query string stripped first) is precise.
 */
function isAuthEndpoint(url: string | undefined, method?: string): boolean {
  const path = (url ?? "").split("?")[0];
  if (AUTH_NO_REFRESH_FRAGMENTS.some((fragment) => path.endsWith(fragment))) return true;
  // A read of the bootstrap probe is excluded; a WRITE to the same URL is an ordinary mutation.
  const isRead = (method ?? "get").toLowerCase() === "get";
  return isRead && AUTH_NO_REFRESH_ON_READ.some((fragment) => path.endsWith(fragment));
}

/**
 * Per-request retry marker. axios merges `config` into the retried request, so this flag survives
 * the retry and guarantees at most ONE refresh+retry per original request.
 */
interface RetryableConfig extends InternalAxiosRequestConfig {
  __retried?: boolean;
}

/**
 * Redirect-on-session-expiry seam. Defaults to a hard `window.location.assign("/login")`; tests
 * override it to assert the redirect INTENT without a real navigation (jsdom cannot navigate).
 */
let redirectToLogin = (): void => {
  window.location.assign("/login");
};

/** Override the session-expired redirect (test seam). Returns a restore function. */
export function setRedirectToLogin(fn: () => void): () => void {
  const previous = redirectToLogin;
  redirectToLogin = fn;
  return () => {
    redirectToLogin = previous;
  };
}

export const api = axios.create({ baseURL: "/api", withCredentials: true });

// --- Request interceptor: attach X-CSRFToken on unsafe methods. ------------------------------- //
api.interceptors.request.use((config) => {
  if (isUnsafeMethod(config.method)) {
    const csrf = readCookie(CSRF_COOKIE_NAME);
    if (csrf) config.headers.set(CSRF_HEADER_NAME, csrf);
  }
  return config;
});

// --- The one refresh in this tab. ------------------------------------------------------------ //
// One shared in-flight refresh promise dedupes concurrent 401s into a single refresh call.
let refreshing: Promise<unknown> | null = null;
/** Guards the /login eviction to ONCE per refresh cycle (see the interceptor). */
let evictedThisCycle = false;

/**
 * Refresh the access cookie, JOINING the refresh already in flight if there is one.
 *
 * THIS IS THE ONLY WAY ANYTHING IN THE TAB MAY REFRESH. The backend runs SimpleJWT with
 * ROTATE_REFRESH_TOKENS + BLACKLIST_AFTER_ROTATION (config/settings/base.py), so two refreshes
 * carrying the same refresh cookie cannot both win: the first rotates and blacklists the token,
 * the second comes back 401 "Token is blacklisted". A second refresh path in the same tab
 * therefore does not merely waste a request — it MANUFACTURES a failed refresh out of a perfectly
 * healthy session, and whichever caller loses the race then acts on it.
 *
 * `auth.bootstrapUser` is the second caller (the /auth/user/ GET probe is excluded from the
 * interceptor's refresh path — see AUTH_NO_REFRESH_ON_READ — so it has to ask explicitly). It gets
 * here, not to its own `api.post(REFRESH_PATH)`.
 *
 * Deliberately redirect-FREE: the eviction to /login belongs to the interceptor, which is the only
 * caller that knows whether the original request can still be proven dead. Redirecting from here
 * would hard-reload the SPA underneath the bootstrap probe — the reload loop AUTH_NO_REFRESH_ON_READ
 * exists to prevent.
 */
export function ensureRefreshed(): Promise<unknown> {
  if (!refreshing) {
    evictedThisCycle = false;
    refreshing = api.post(REFRESH_PATH).finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

// --- Response interceptor: single 401 -> refresh-once -> retry, else /login. ------------------ //
api.interceptors.response.use(undefined, async (error: AxiosError) => {
  const config = error.config as RetryableConfig | undefined;
  const status = error.response?.status;

  // Only a 401 from a NON-auth route, not already retried, is eligible for refresh.
  if (status === 401 && config && !config.__retried && !isAuthEndpoint(config.url, config.method)) {
    config.__retried = true;
    let refreshed = true;
    try {
      await ensureRefreshed();
    } catch {
      refreshed = false;
    }

    // RETRY EITHER WAY, AND LET THE RETRY DECIDE. A failed refresh is NOT proof that the session
    // is over: `refreshing` is per-document, so a second TAB (or a poll in one) can have rotated
    // the cookie a millisecond earlier — our POST then loses with "Token is blacklisted" while the
    // freshly minted access cookie is already in this browser. Evicting on the refresh's word
    // alone threw such a user onto the login form mid-trip, losing whatever screen they were on.
    // One retry costs one request and turns a guess into evidence.
    try {
      return await api(config as AxiosRequestConfig);
    } catch (retryError) {
      // The retry failed too. If our own refresh also failed, the session really is gone -> /login.
      // ONCE per refresh cycle (MON-3): concurrent 401s share the cycle, and a per-request redirect
      // would call window.location.assign once per in-flight request (double navigation).
      if (!refreshed && !evictedThisCycle) {
        evictedThisCycle = true;
        redirectToLogin();
      }
      return Promise.reject(refreshed ? retryError : error);
    }
  }

  return Promise.reject(error);
});
