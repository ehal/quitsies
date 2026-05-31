// auth.ts — typed wrappers for the dj-rest-auth cookie-JWT endpoints.
//
// Real routes (backend/apps/accounts/urls.py, verified):
//   POST /api/auth/login/         {email,password}            -> Jwt {access,refresh,user} (+ cookies)
//   POST /api/auth/logout/        -> clears cookies + blacklists the refresh token
//   GET  /api/auth/user/          -> User {id,email}          (the ProtectedRoute "am I logged in?")
//   POST /api/auth/token/refresh/ -> mints a fresh access cookie from the refresh cookie
//   POST /api/auth/registration/  {email,password1,password2} -> Jwt (+ cookies); email-only (no display field)
//
// Every response that carries a body is zod-parsed at the boundary ("don't trust the wire",
// T-05-09). The tokens themselves live only in httpOnly cookies — never read/stored in JS.

import type { AxiosError } from "axios";

import { api } from "./client";
import { Jwt, User } from "./dto";
import type { JwtT, UserT } from "./dto";

/** POST /api/auth/login/ — exchange email+password for the cookie-JWT session. */
export async function login(credentials: { email: string; password: string }): Promise<JwtT> {
  const res = await api.post("/auth/login/", credentials);
  return Jwt.parse(res.data);
}

/** POST /api/auth/logout/ — clear the auth cookies and blacklist the refresh token. */
export async function logout(): Promise<void> {
  await api.post("/auth/logout/");
}

/** GET /api/auth/user/ — the authenticated user, or a 401 if the session is gone. */
export async function getUser(): Promise<UserT> {
  const res = await api.get("/auth/user/");
  return User.parse(res.data);
}

/**
 * Refresh-aware bootstrap probe (AUTH-1). The bootstrap (ProtectedRoute / SessionProvider) calls
 * THIS, not `getUser`, so a cold start where the 15-min access cookie has expired but the 7-day
 * refresh cookie is still valid does NOT force re-login.
 *
 * `/auth/user/` is deliberately excluded from the axios REACTIVE refresh path (excluding it stops
 * the window.location reload loop — commit 6854655). So we refresh EXPLICITLY here, client-side:
 * on a 401 from the probe, POST `/auth/token/refresh/` ONCE, then retry the probe. If the refresh
 * ALSO fails the session is truly gone — rethrow so ProtectedRoute renders a client-side
 * `<Navigate to="/login">` (NOT a hard `window.location.assign`, so no reload loop is reintroduced).
 */
export async function bootstrapUser(): Promise<UserT> {
  try {
    return await getUser();
  } catch (err) {
    if ((err as AxiosError)?.response?.status === 401) {
      await refresh(); // throws if the refresh cookie is missing/expired -> truly unauthenticated
      return await getUser(); // retry the probe with the freshly-minted access cookie
    }
    throw err;
  }
}

/** POST /api/auth/token/refresh/ — mint a fresh access cookie from the refresh cookie. */
export async function refresh(): Promise<void> {
  await api.post("/auth/token/refresh/");
}

/**
 * POST /api/auth/registration/ — email-only registration (allauth ACCOUNT_SIGNUP_FIELDS =
 * email/password1/password2). There is no personal-display field (the design's "Имя" has no
 * backend home). On success the backend sets the same cookie-JWT session and returns the JWT body.
 */
export async function register(payload: {
  email: string;
  password1: string;
  password2: string;
}): Promise<JwtT> {
  const res = await api.post("/auth/registration/", payload);
  return Jwt.parse(res.data);
}
