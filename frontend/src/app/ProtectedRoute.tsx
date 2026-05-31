// ProtectedRoute.tsx — the auth-bootstrap guard (RESEARCH "ProtectedRoute", lines ~658-672).
//
// Gates rendering of the authed route tree on the SERVER's verdict: useQuery(['me'], getUser,
// {retry:false}) probes GET /api/auth/user/. While the probe is in flight render nothing (a blank
// splash — no skeleton chrome before we know there's a session); on isError / !data (a 401 → the
// session is gone / never existed) redirect to /login; on success render the matched child route
// via <Outlet/>.
//
// IMPORTANT — the two 401s (Pitfall 2): the REACTIVE 401→refresh-once→/login logic lives in the
// axios client (api/client.ts) for protected calls mid-session. THIS guard only decides the
// INITIAL render gate from the bootstrap probe. /auth/user/ is NOT in the client's refresh path,
// and retry:false means a 401 here resolves straight to isError → the /login redirect, with no
// refresh thrash. A wrong-credentials login 400 is a DIFFERENT thing entirely (handled inline by
// AuthPage), never reaching this guard.

import { Navigate, Outlet } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { bootstrapUser } from "../api/auth";
import { queryKeys } from "../api/queryKeys";

export function ProtectedRoute() {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.me(),
    // Refresh-aware bootstrap (AUTH-1): a 401 from the probe tries ONE refresh before failing, so a
    // valid 7-day refresh cookie keeps a returning user signed in instead of bouncing to /login.
    queryFn: bootstrapUser,
    retry: false,
  });

  // No verdict yet — render a blank splash (deliberately not a Skeleton: there is no chrome to
  // frame until we know a session exists).
  if (isLoading) return null;

  // 401 / no user → not authenticated. Replace so the guarded URL is not left in history.
  if (isError || !data) return <Navigate to="/login" replace />;

  // Authenticated — render the matched child route.
  return <Outlet />;
}

export default ProtectedRoute;
