// SessionProvider.tsx — the auth-bootstrap context. ONE source of "who is signed in" for the
// authed tree: a single useQuery(['me'], getUser, {retry:false}) probe of GET /api/auth/user/
// (RESEARCH "Auth & app context"). The access cookie is httpOnly, so the SPA cannot inspect it —
// it discovers the session reactively from this 200 {id,email} | 401 probe.
//
// ProtectedRoute owns the gating decision (redirect on a 401); this provider just exposes the
// resolved user (or null) + the loading flag to any descendant that wants the account identity
// (e.g. the AppShell rail foot: accountName/accountEmail). retry:false so a 401 fails fast to the
// redirect rather than thrashing the endpoint (the axios client never refreshes an /auth/* call).

import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { bootstrapUser } from "../api/auth";
import { queryKeys } from "../api/queryKeys";
import type { UserT } from "../api/dto";

export interface SessionValue {
  /** The signed-in user, or null when the bootstrap probe has not produced one (401 / loading). */
  user: UserT | null;
  /** True while the ['me'] probe is in flight (no verdict yet). */
  isLoading: boolean;
}

const SessionContext = createContext<SessionValue | null>(null);

/**
 * Provides the auth-bootstrap result via the canonical ['me'] query. Placed inside the
 * QueryClientProvider; ProtectedRoute reads the same ['me'] cache key so the probe is shared
 * (TanStack dedupes by key — the guard and this provider issue ONE network call).
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const { data, isLoading } = useQuery({
    queryKey: queryKeys.me(),
    // Same refresh-aware bootstrap as ProtectedRoute (shared ['me'] key dedupes to ONE call) — a
    // valid refresh cookie recovers the session instead of forcing re-login (AUTH-1).
    queryFn: bootstrapUser,
    retry: false,
  });

  // PERF-SESSION-MEMO: memoize the context value on [data, isLoading] so a provider re-render for
  // an unrelated reason does not hand every useSession() consumer a fresh object literal (which
  // would force them all to re-render). Purely fewer re-renders — no behavior change.
  const value = useMemo<SessionValue>(() => ({ user: data ?? null, isLoading }), [data, isLoading]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Read the current session (user + loading). Throws if used outside a SessionProvider. */
export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (ctx === null) {
    throw new Error("useSession must be used within a SessionProvider");
  }
  return ctx;
}
