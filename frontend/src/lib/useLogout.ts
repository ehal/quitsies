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

/**
 * localStorage key prefixes holding ONE USER's unsent work: the offline shopping-tick queue
 * (`quitsies.shopping.queue.<listId>`, features/shopping/queue.ts) and the expense-form draft
 * (`quitsies.expense-draft.v<n>.<tripId>`, features/add-expense/formDraft.ts).
 *
 * `quitsies.theme` is deliberately NOT here: the theme belongs to the phone, not to the account.
 */
const PER_USER_STORAGE_PREFIXES = ["quitsies.shopping.queue.", "quitsies.expense-draft."];

/**
 * Forget everything the departing user left in this browser's storage.
 *
 * localStorage is keyed by ORIGIN, so a store written under one account is handed straight to the
 * next one to sign in on the same phone — and the queue is not passive data: a pending tick is
 * re-applied to the list the next session opens (a row shown ticked with no «нет сети» banner to
 * explain it), and the next `online` event SENDS it under the new session's cookies. The server
 * takes authorship from the actor of the REQUEST (apps/shopping/services.set_item_checked), so the
 * app then reports a tap by someone who never made it. The cache wipe below never touched any of
 * this — it only knows about TanStack's in-memory queries.
 *
 * Exported so the sign-IN path can run it too: a session that ended by cookie expiry (or by a tab
 * that died mid-flush) never reaches the sign-out handler, and clearing on entry closes that
 * window. See AuthPage.onAuthSuccess.
 */
export function clearPerUserLocalState(): void {
  try {
    const store = window.localStorage;
    const doomed: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && PER_USER_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        doomed.push(key);
      }
    }
    // Collected first, removed after: removing during the walk reindexes the store underneath it.
    for (const key of doomed) store.removeItem(key);
  } catch {
    // A private-mode browser throws on localStorage access. There is then nothing persisted to
    // leak either, and taking the sign-out down over it would strand the user in a live session.
  }
}

export interface UseLogout {
  /** Fire the sign-out. Safe to call twice; the second call is a no-op while pending. */
  run: () => void;
  /** True while the request is in flight (disable the control). */
  isPending: boolean;
}

/**
 * @param signOut which server-side sign-out to fire. Defaults to `logout` — THIS device only.
 *
 * Parameterised rather than copied so «выйти на всех устройствах» inherits the teardown below
 * verbatim. That teardown is the part that is easy to get wrong and expensive to get wrong twice:
 * the localStorage sweep, the remove-everything-but-reset-`['me']` split, and the redirect. The
 * only difference between the two sign-outs lives on the SERVER (one cookie pair vs every refresh
 * token this account holds); the browser has exactly the same forgetting to do either way.
 */
export function useLogout(signOut: () => Promise<unknown> = logout): UseLogout {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const mutation = useMutation({
    mutationFn: signOut,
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
      clearPerUserLocalState();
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
