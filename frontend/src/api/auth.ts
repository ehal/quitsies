// auth.ts — typed wrappers for the dj-rest-auth cookie-JWT endpoints.
//
// Real routes (backend/apps/accounts/urls.py, verified):
//   POST /api/auth/login/         {email,password}            -> Jwt {access,refresh,user} (+ cookies)
//   POST /api/auth/logout/        -> clears cookies + blacklists the refresh token
//   GET  /api/auth/user/          -> User {id,email}          (the ProtectedRoute "am I logged in?")
//   POST /api/auth/token/refresh/ -> mints a fresh access cookie from the refresh cookie
//   POST /api/auth/registration/  {email,password1,password2} -> Jwt (+ cookies); email-only (no display field)
//   PATCH  /api/auth/user/        {display_name}             -> User   (the profile name, Ф4)
//   POST   /api/auth/user/photo/  multipart, field "file"    -> User   (the profile photo, Ф4)
//   DELETE /api/auth/user/photo/  -> User (photo_url back to null)
//
// Every response that carries a body is zod-parsed at the boundary ("don't trust the wire",
// T-05-09). The tokens themselves live only in httpOnly cookies — never read/stored in JS.

import type { AxiosError } from "axios";

import { api, ensureRefreshed } from "./client";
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
 * on a 401 from the probe, refresh ONCE, then retry the probe. If the refresh ALSO fails the
 * session is truly gone — rethrow so ProtectedRoute renders a client-side `<Navigate to="/login">`
 * (NOT a hard `window.location.assign`, so no reload loop is reintroduced).
 *
 * IT MUST BE `ensureRefreshed`, NOT `refresh()`. Refreshing here with a request of our own opened a
 * SECOND refresh path in the same tab, and the backend rotates + blacklists the refresh token, so
 * two refreshes carrying the same cookie cannot both win. On a reconnect TanStack wakes every
 * stale query at once, this probe and a screen query 401 together, and the loser of that race got
 * a 401 "Token is blacklisted" from a session that had just been renewed — which the interceptor
 * then acted on by hard-navigating to /login. `ensureRefreshed` joins the one in-flight refresh
 * instead of starting a rival one.
 */
export async function bootstrapUser(): Promise<UserT> {
  try {
    return await getUser();
  } catch (err) {
    if ((err as AxiosError)?.response?.status === 401) {
      // Throws if the refresh cookie is missing/expired -> truly unauthenticated.
      await ensureRefreshed();
      return await getUser(); // retry the probe with the freshly-minted access cookie
    }
    throw err;
  }
}

/**
 * POST /api/auth/token/refresh/ — mint a fresh access cookie from the refresh cookie.
 *
 * A THIN ALIAS OF `ensureRefreshed`, and it must stay one. It used to POST on its own, which is
 * exactly how this tab grew a second refresh path: the backend rotates and blacklists the refresh
 * token, so two refreshes carrying the same cookie cannot both win, and the loser's 401 was read
 * as "session over" while the session had just been renewed. Delegating means a caller cannot
 * reopen that hole by reaching for the older-looking name.
 */
export async function refresh(): Promise<void> {
  await ensureRefreshed();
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


// --------------------------------------------------------------------------- //
// Ф4 — the profile surface. All three return the FULL user object, so one response repaints the
// screen (and the ['me'] cache) with no follow-up GET.
// --------------------------------------------------------------------------- //

/**
 * PATCH /api/auth/user/ — rename the account. `display_name` is the only writable field on that
 * endpoint; `email` is read-only server-side (changing a login identifier is a verification flow,
 * not a text field), so there is deliberately no wrapper for it here.
 *
 * An empty string is a legitimate value, not a validation failure: it means "identify me by my
 * e-mail", which is the state every account is created in.
 */
export async function updateProfile(patch: { display_name: string }): Promise<UserT> {
  const res = await api.patch("/auth/user/", patch);
  return User.parse(res.data);
}

/** The multipart field name the upload endpoint reads (UserPhotoUploadSerializer field "file"). */
const PHOTO_FILE_FIELD = "file";

/**
 * POST /api/auth/user/photo/ — set the caller's own photo (multipart, field `file`).
 *
 * The blob has already been cropped and re-encoded to a 512x512 JPEG by lib/photo.ts; the server
 * re-does that work regardless (it is the authority, and the client is one of three surfaces), so
 * this is about upload size and about showing the right square before sending, not about trust.
 *
 * `onProgress` drives the ring around the avatar (Ф4 §P2). It reports a FRACTION 0..1 and only
 * when the browser gives a total — on a request with no computable length axios reports no
 * percentage, and inventing one would animate a lie.
 */
export async function uploadProfilePhoto(
  blob: Blob,
  onProgress?: (fraction: number) => void,
): Promise<UserT> {
  const form = new FormData();
  // A filename is required for the browser to send this part as a file rather than a text field;
  // the server ignores it entirely and generates its own storage key.
  form.append(PHOTO_FILE_FIELD, blob, "avatar.jpg");
  const res = await api.post("/auth/user/photo/", form, {
    onUploadProgress: (e) => {
      if (onProgress && e.total) onProgress(Math.min(1, e.loaded / e.total));
    },
  });
  return User.parse(res.data);
}

/** DELETE /api/auth/user/photo/ — drop the photo; the avatar falls back to the Ф1 duet. */
export async function deleteProfilePhoto(): Promise<UserT> {
  const res = await api.delete("/auth/user/photo/");
  return User.parse(res.data);
}

/**
 * POST /api/auth/sessions/revoke/ — blacklist every refresh token this account holds.
 *
 * THE ONE THING CHANGING A PASSWORD DOES NOT DO. `changePassword` below evicts nobody by design,
 * because the person using it is signed in and wants to stay that way. That leaves «кажется, в моём
 * аккаунте кто-то чужой» with no answer, and this is it: every device, including the one asking,
 * loses the ability to mint access and has to sign in again.
 *
 * The response also clears this browser's auth cookies, so the caller is signed out by the same
 * request — see the view for why sparing the asking device would make the guarantee unverifiable.
 * An access token already minted stays valid until it expires (15 minutes), so the copy on screen
 * must not promise «мгновенно».
 */
export async function revokeAllSessions(): Promise<void> {
  await api.post("/auth/sessions/revoke/");
}

/**
 * POST /api/auth/password/change/ — set a new password for the SIGNED-IN account.
 *
 * NO OLD PASSWORD, and that is the whole point rather than an oversight. dj-rest-auth pops the
 * `old_password` field entirely when `OLD_PASSWORD_FIELD_ENABLED` is false (its default, which this
 * project does not override), so the payload is the new password twice. The person this exists for
 * is the one who FORGOT the old one: their session is alive in the browser that still has the
 * cookie (a Telegram in-app browser, typically) while a fresh Safari asks for a password they never
 * knew. There is no e-mail reset to fall back on — prod has no EMAIL_BACKEND at all — so being
 * already signed in is the only proof of identity the server can ask for here.
 *
 * THE TRADE, STATED IN FULL. Anyone who can act as this session can set a new password: someone
 * holding the unlocked phone, and — the arm worth naming, because the rest of the auth design
 * exists to close it — anything running script on this origin. httpOnly cookies mean XSS cannot
 * STEAL the token, but it never stopped script from using the session in place, and dropping the
 * old-password field removes the one input an attacker would have had to know. For a six-person
 * trip ledger that is still the right side of the trade — the realistic failure is a friend locked
 * out mid-holiday — but it is a real widening, not a free one, and it is the reason the CSP and the
 * no-innerHTML rules elsewhere are not optional.
 *
 * THE SESSION SURVIVES. `LOGOUT_ON_PASSWORD_CHANGE` is false by default, and a SimpleJWT refresh
 * token is not derived from the password hash, so the cookies stay valid on every device. Changing
 * the password does NOT evict anyone — which is why this is a "I forgot mine" flow and NOT an "I
 * think someone else is in my account" flow.
 *
 * Returns nothing useful (the server answers `{detail: "New password has been saved."}` — English,
 * and never shown to anyone).
 */
export async function changePassword(next: string): Promise<void> {
  try {
    await api.post("/auth/password/change/", { new_password1: next, new_password2: next });
  } catch (err) {
    // THE PASSWORD MUST NOT SURVIVE THE FAILURE. axios mutates `config.data` to the SERIALIZED body
    // and hands that same config to the AxiosError it throws, so a rejected attempt carries
    // `{"new_password1":"…"}` in plain text — and react-query parks that error object in its
    // MutationCache for the default 5 minutes, outliving the screen and the React state this module
    // is otherwise careful to wipe. `AxiosError.toJSON()` serializes the config wholesale, so the
    // day a frontend error reporter is added (the backend already runs sentry-sdk) it would ship
    // the credential verbatim.
    //
    // So the error is re-thrown with the body stripped and only what the UI actually reads kept:
    // `response.status` and `response.data` drive toUiError, and nothing else here is consulted.
    const e = err as { response?: { status?: number; data?: unknown }; config?: { data?: unknown } };
    if (e?.config) delete e.config.data;
    throw err;
  }
}
