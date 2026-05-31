// queryKeys.ts — the CONTEXT-locked TanStack Query key scheme, as a single typed factory.
//
// One source of truth for every cache key so mutations can invalidate precisely (RESEARCH
// "Pattern 3"). The shapes are fixed by CONTEXT:
//   ['trips']                       — the trip list
//   ['trip', id]                    — one trip
//   ['balances', id]                — GET /trips/:id/balances/
//   ['history', id]                 — GET /expenses/?trip=:id (cursor/infinite)
//   ['reports', id]                 — GET /trips/:id/reports/
//   ['expense', tripId, expenseId]  — one expense detail ({expense,breakdown,balances})
//   ['receipt', receiptId]          — one receipt
//   ['me']                          — GET /auth/user/ (auth bootstrap)
//   ['persons', tripId]             — GET /persons/?trip=:id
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
  expense: (tripId: number, expenseId: number) => ["expense", tripId, expenseId] as const,
  receipt: (receiptId: number) => ["receipt", receiptId] as const,
  me: () => ["me"] as const,
  persons: (tripId: number) => ["persons", tripId] as const,
  settlements: (tripId: number) => ["settlements", tripId] as const,
  // The trip's categories ({id,name,supports_alcohol}) as returned ONLY by POST /trips/setup/.
  // There is no GET categories endpoint in v1 (WR-01 / HUMAN-UAT FOLLOW-UP-5), so this cache is
  // seeded opportunistically from the setup response so the add-expense form can resolve the REAL
  // slug→id map for a just-created trip instead of guessing the seeded 1/2/3 order.
  tripCategories: (tripId: number) => ["trip-categories", tripId] as const,
} as const;
