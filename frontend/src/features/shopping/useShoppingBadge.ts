// useShoppingBadge.ts — the live number on the «Покупки» nav cell (Ф5 Л1).
//
// «Бейдж навигации = сумма некупленного; обновляется живьём.» Live means it has to move while you
// are looking at some OTHER screen — someone else ticks something off in the supermarket and the
// number on your balances screen drops. So the badge is a query, not a prop threaded down from
// wherever the lists happen to be loaded.
//
// ONE QUERY KEY, TWO CADENCES. This hook and the Л1 browse screen observe the SAME key
// (`queryKeys.shoppingLists`), so the badge and the list cards can never show different numbers.
// Each observer runs its own refetch timer against that one query, so the effective cadence is
// the fastest observer's: the badge idles at half a minute from a reading screen, and the whole
// thing goes live the moment a shopping screen mounts with its own faster interval.
//
// That shared query is also why this hook sets no `retry` of its own. Retry is a per-QUERY
// setting, not a per-observer one, so a value here would silently change how the browse screen
// behaves on a 500 — a hook nobody thinks about reaching across and redefining another screen's
// error timing. The app default applies to both.
//
// AppShell stays presentational — it takes `badges` as a plain object and knows nothing about
// queries (its own tests render it without a QueryClientProvider).

import { useQuery } from "@tanstack/react-query";

import { listShoppingLists } from "../../api/shopping";
import { queryKeys } from "../../api/queryKeys";
import type { NavItem } from "../../components";
import { openItemsTotal } from "./badge";

/**
 * How often a screen that is NOT the shopping screen re-reads the count.
 *
 * Half a minute: fast enough that the badge is not stale by the time anyone notices, slow enough
 * that six phones idling on the balances screen are not a poll every two seconds each. The list
 * screen's own 2-second poll takes over whenever someone is actually shopping.
 */
export const BADGE_POLL_MS = 30_000;

/**
 * The `badges` object for AppShell. Safe to call on any trip-scoped screen; a non-finite tripId
 * (a malformed deep link) simply disables the query and renders no badge.
 */
export function useShoppingBadge(tripId: number): Partial<Record<NavItem, number>> {
  const { data } = useQuery({
    queryKey: queryKeys.shoppingLists(tripId),
    queryFn: () => listShoppingLists(tripId),
    enabled: Number.isFinite(tripId),
    refetchInterval: BADGE_POLL_MS,
  });
  return { shopping: openItemsTotal(data ?? []) };
}

export default useShoppingBadge;
