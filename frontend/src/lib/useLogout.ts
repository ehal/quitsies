// useLogout.ts — sign out, from any screen that renders the AppShell rail foot.
//
// `logout()` has existed in api/auth.ts since Phase 5 and was called from nowhere: there was no
// account surface, and the practical group workaround was sharing one account across phones, so
// signing out had no meaning. MEMBER-02 changes that — everyone has their own account now, and a
// borrowed or lost phone otherwise keeps a rolling 7-day refresh token.
//
// The cache clear is the load-bearing part. The httpOnly cookies are gone after the POST, but
// TanStack still holds the previous user's trips, rosters and balances in memory; without
// clear() the next person to sign in on that device sees the old data flash before their own
// queries resolve.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { logout } from "../api/auth";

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
      queryClient.clear();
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
