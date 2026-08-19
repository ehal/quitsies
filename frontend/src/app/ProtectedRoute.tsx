// ProtectedRoute.tsx — the auth-bootstrap guard (RESEARCH "ProtectedRoute", lines ~658-672).
//
// Gates rendering of the authed route tree on the SERVER's verdict: useQuery(['me'], bootstrapUser,
// {retry:false}) probes GET /api/auth/user/. While the probe is in flight render nothing (a blank
// splash — no skeleton chrome before we know there's a session); on a real 401 redirect to /login;
// on success render the matched child route via <Outlet/>.
//
// IMPORTANT — the two 401s (Pitfall 2): the REACTIVE 401→refresh-once→/login logic lives in the
// axios client (api/client.ts) for protected calls mid-session. THIS guard only decides the
// INITIAL render gate from the bootstrap probe. /auth/user/ is NOT in the client's refresh path,
// and retry:false means a 401 here resolves straight to isError, with no refresh thrash. A
// wrong-credentials login 400 is a DIFFERENT thing entirely (handled inline by AuthPage).
//
// FE-01 — A FAILED PROBE IS NOT A LOGGED-OUT USER. This guard used to treat `isError || !data` as
// "not authenticated" and redirect. Offline — a phone in a dead zone on an island, which is the
// actual deployment environment — the probe fails with no HTTP response at all, so opening the app
// threw an authenticated user onto the login screen, and because the redirect uses `replace` the
// deep link they tapped was gone from history too. It only "recovered" if they later reloaded.
// Only an actual 401 means the session is gone; a network failure or a 5xx means we do not know
// yet, and the honest reading is a retry, not a sign-out.

import { Navigate, Outlet } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { bootstrapUser } from "../api/auth";
import { queryKeys } from "../api/queryKeys";
import { toUiError } from "../lib/errors";
import { ErrorState } from "../components";

export function ProtectedRoute() {
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: queryKeys.me(),
    // Refresh-aware bootstrap (AUTH-1): a 401 from the probe tries ONE refresh before failing, so a
    // valid 7-day refresh cookie keeps a returning user signed in instead of bouncing to /login.
    queryFn: bootstrapUser,
    retry: false,
  });

  // No verdict yet — render a blank splash (deliberately not a Skeleton: there is no chrome to
  // frame until we know a session exists).
  if (isLoading) return null;

  // Authenticated — render the matched child route.
  if (data) return <Outlet />;

  // The session is genuinely gone (or never existed). Replace so the guarded URL is not left in
  // history — a stale protected URL in the back stack would just bounce here again.
  if (isError && toUiError(error).kind === "unauthorized") {
    return <Navigate to="/login" replace />;
  }

  // Network failure / 5xx / an unexpected empty body: we do not know whether the session is valid,
  // so we must not destroy it. Offer a retry and keep the URL intact, so reconnecting and tapping
  // once lands the user exactly where they were going.
  return (
    <ErrorState variant="retry" onRetry={() => refetch()} retrying={isFetching}>
      Не удалось связаться с сервером. Проверьте связь и попробуйте ещё раз — выходить из аккаунта
      не нужно.
    </ErrorState>
  );
}

export default ProtectedRoute;
