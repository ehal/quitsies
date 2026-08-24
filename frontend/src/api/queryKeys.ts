// queryKeys.ts — the CONTEXT-locked TanStack Query key scheme, as a single typed factory.
//
// One source of truth for every cache key so mutations can invalidate precisely (RESEARCH
// "Pattern 3"). The shapes are fixed by CONTEXT:
//   ['trips']                       — the trip list
//   ['trip', id]                    — one trip
//   ['balances', id]                — GET /trips/:id/balances/
//   ['history', id]                 — GET /expenses/?trip=:id (cursor/infinite)
//   ['reports', id]                 — GET /trips/:id/reports/
//   ['reminders', id]               — GET /trips/:id/reminders/ (Ф6)
//   ['messages', tripId, expenseId] — GET /expenses/:id/messages/ (Ф6)
//   ['expense', tripId, expenseId]  — one expense detail ({expense,breakdown,balances})
//   ['receipt', receiptId]          — one receipt
//   ['me']                          — GET /auth/user/ (auth bootstrap)
//   ['persons', tripId]             — GET /persons/?trip=:id
//   ['categories', tripId]          — GET /categories/?trip=:id (the fetched per-trip list, 06-03)
//   ['settlements', tripId]         — GET /settlements/?trip=:id
//
// `as const` on each tuple keeps the literal element types (so a key is a readonly tuple, not
// `string[]`), which TanStack Query matches structurally for partial invalidation.

import type { QueryClient } from "@tanstack/react-query";

export const queryKeys = {
  trips: () => ["trips"] as const,
  trip: (id: number) => ["trip", id] as const,
  balances: (tripId: number) => ["balances", tripId] as const,
  history: (tripId: number) => ["history", tripId] as const,
  reports: (tripId: number) => ["reports", tripId] as const,
  // Ф6 — GET /trips/:id/reminders/ (booking remainders + due pins). A SEPARATE key from
  // `balances`, matching the separate endpoint: a settle invalidates both, but a failed reminders
  // fetch must not evict the balances the screen is actually built on.
  reminders: (tripId: number) => ["reminders", tripId] as const,
  // Ф6 — GET /expenses/:id/messages/ (the card's discussion thread). Keyed by tripId as well as
  // expenseId so it evicts with the rest of a trip's cache, exactly like `expense`.
  messages: (tripId: number, expenseId: number) => ["messages", tripId, expenseId] as const,
  expense: (tripId: number, expenseId: number) => ["expense", tripId, expenseId] as const,
  receipt: (receiptId: number) => ["receipt", receiptId] as const,
  me: () => ["me"] as const,
  persons: (tripId: number) => ["persons", tripId] as const,
  // GET /api/categories/?trip= — the fetched per-trip category list (Plan 06-03 endpoint). DISTINCT
  // from `tripCategories` below (the setup-seed cache) so the live-fetched list and the opportunistic
  // setup seed never overwrite each other.
  categories: (tripId: number) => ["categories", tripId] as const,
  settlements: (tripId: number) => ["settlements", tripId] as const,
  // The trip's categories ({id,name,supports_alcohol}) as seeded opportunistically from POST
  // /trips/setup/. KEPT alongside the live `categories` key (06-03 added GET /api/categories/): this
  // seed lets the add-expense form resolve the slug→id map for a just-created trip before its first
  // categories fetch resolves, instead of guessing the seeded 1/2/3 order.
  tripCategories: (tripId: number) => ["trip-categories", tripId] as const,
  // MEMBER-02. `invitations` is the inviter's pending-invite management list for one trip;
  // `invitePreview` is the UNAUTHENTICATED lookup on the public /invite/:token screen, keyed by
  // the token so two different links opened in one session cannot share a cache entry.
  invitations: (tripId: number) => ["invitations", tripId] as const,
  invitePreview: (token: string) => ["invite-preview", token] as const,
  // Ф5. `shoppingLists` is BOTH the Л1 browse screen and the source of the nav badge — one key,
  // so a tick on the list screen and the number on the icon can never disagree. Every trip-scoped
  // screen observes it (for the badge) and the shopping screens observe it more often; TanStack
  // resolves competing refetchIntervals by taking the SHORTEST, which is exactly the behaviour
  // wanted: the badge idles slowly, and goes live while someone is actually shopping.
  shoppingLists: (tripId: number) => ["shopping-lists", tripId] as const,
  shoppingList: (listId: number) => ["shopping-list", listId] as const,
} as const;

/**
 * The trip-wide caches that any write to the LEDGER makes stale, named ONCE.
 *
 * Every money write — a created expense, an edited one, a soft-delete, a restore, a booking
 * payment, a cancel, a checkout, a recorded transfer — moves the same four server-computed views:
 * the netted balances, the history feed, the report roll-up, and the reminder pins. Before this
 * list existed each of those callers spelled the set out itself, and the sets had drifted: three
 * sites knew about `reminders` and three did not, one settle path invalidated three of the four,
 * and the difference was invisible until a screen showed a number the server no longer agreed
 * with. A fifth key would have had to be remembered in every one of them.
 *
 * NOT in the set: `expense(tripId, id)` (per-row, and only the row's own writer knows the id),
 * `settlements(tripId)` (its own list, invalidated by the transfer paths that touch it),
 * `persons`/`categories`/`trip` (roster and config, not the ledger). Callers add those alongside.
 */
export const LEDGER_KEYS = ["balances", "history", "reports", "reminders"] as const;

/**
 * Invalidate every ledger-wide cache for one trip, in one call.
 *
 * Returns the settled promise so a mutation's `onSuccess` can await the refetch before it
 * navigates (which is what the callers do — a screen that closes onto stale balances is the bug
 * this whole set exists to prevent). Invalidation is idempotent and cheap, so a caller that only
 * disturbed three of the four loses nothing by asking for all four; a caller that forgot the
 * fourth showed a wrong number.
 */
export function invalidateLedger(queryClient: QueryClient, tripId: number): Promise<void> {
  return Promise.all(
    LEDGER_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: queryKeys[key](tripId) })),
  ).then(() => undefined);
}
