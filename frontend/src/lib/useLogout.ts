// useLogout.ts — sign out, from any screen that renders the AppShell rail foot.
//
// `logout()` has existed in api/auth.ts since Phase 5 and was called from nowhere: there was no
// account surface, and the practical group workaround was sharing one account across phones, so
// signing out had no meaning. MEMBER-02 changes that — everyone has their own account now, and a
// borrowed or lost phone otherwise keeps a rolling 7-day refresh token.
//
// The cache wipe is the load-bearing part. The httpOnly cookies are gone after the POST, but
// TanStack still holds the previous user's trips, rosters and balances in memory; without it the
// next person to sign in on that device sees the old data flash before their own queries resolve.
//
// It is NOT `clear()`: that removes the Query OBJECTS, and `SessionProvider` — which lives above
// the router, so the redirect below does not re-render it — keeps an observer bound to the one
// that is gone, deaf to every later `['me']`. See the note on the two calls below, and the twin
// in AuthPage.onAuthSuccess.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { logout } from "../api/auth";
import { queryKeys } from "../api/queryKeys";

export interface UseLogout {
  /** Fire the sign-out. Safe to call twice; the second call is a no-op while pending. */
  run: () => void;
  /** True while the request is in flight (disable the control). */
  isPending: boolean;
}

export function useLogout(): UseLogout {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const mutation = useMutation({
    mutationFn: logout,
    // Same handling either way: a failed logout still means the user asked to leave this device.
    // The refresh cookie may survive a network failure, but keeping them staring at a live
    // session they tried to end is worse than a best-effort local sign-out.
    onSettled: () => {
    // Everything the previous user loaded goes; `['me']` is RESET rather than removed.
    //
    // The split matters twice over. (a) `SessionProvider` lives ABOVE the router, so the redirect
    // below does not re-render it — remove its Query and its observer is left bound to an object
    // that no longer exists, deaf to every later `['me']` (that was the Ф4 bug: a saved profile
    // photo updated the server and the cache and nothing on screen moved until a reload).
    // (b) A blanket `resetQueries()` REFETCHES every active query, and at sign-out that means the
    // trip screens still mounted for one more tick fire requests whose cookies are already gone —
    // each 401 goes through the axios refresh-once path, the refresh fails too, and the client
    // hard-navigates to /login. Removing them fires nothing; the screens are unmounting anyway.
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
      void queryClient.resetQueries({ queryKey: queryKeys.me() });
      navigate("/login", { replace: true });
    },
  });

  return {
    run: () => {
      if (!mutation.isPending) mutation.mutate();
    },
    isPending: mutation.isPending,
  };
}
