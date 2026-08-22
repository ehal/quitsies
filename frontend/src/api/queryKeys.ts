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
