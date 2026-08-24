// listMeta.ts — the two sentences a shopping list says about itself (Л1/Л2). Pure, no React.
//
// Both screens render them — the browse card and the list header — so they live here rather than
// in whichever screen happened to need them first. (They started out exported from
// ShoppingListsPage, which made the list screen import from a sibling screen for two pure string
// helpers; that is the kind of edge that quietly turns a feature folder into a knot.)

import { formatDayCompact, localDayOf } from "../../lib/dates";
import type { PersonT } from "../../api/dto";

/**
 * «Толя и Вика сейчас в списке» — or `null` when nobody else is there.
 *
 * Ids the roster cannot name are DROPPED rather than printed as «#12»: presence is a courtesy
 * line, and a placeholder id in it is noise about someone you cannot identify anyway. (The server
 * already excludes the viewer, so this never says "you are here".)
 */
export function presenceSentence(present: readonly number[], persons: PersonT[]): string | null {
  const names = present
    .map((id) => persons.find((p) => p.id === id)?.display_name)
    .filter((name): name is string => Boolean(name));
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} сейчас в списке`;
  const last = names[names.length - 1];
  return `${names.slice(0, -1).join(", ")} и ${last} сейчас в списке`;
}

/**
 * «обновлено только что» — deliberately coarse.
 *
 * A shopping list does not need a clock; it needs to answer "is this still warm?". Minutes for the
 * first hour, then the compact day label the rest of the app already uses. A future timestamp (a
 * phone whose clock is a minute fast) reads as «только что» rather than as a negative age.
 *
 * `updatedAt` is an INSTANT (the server runs on UTC), and the day label compares CALENDAR days, so
 * the instant has to be converted to the shopper's local day first. Without `localDayOf` a list
 * touched at 02:00 in Athens reads «обновлено Вчера» all morning — and the two branches of this
 * very function would then disagree with each other: at 01:59 «59 мин назад», at 02:01 «Вчера».
 */
export function freshness(updatedAt: string, now: Date = new Date()): string {
  const ms = now.getTime() - Date.parse(updatedAt);
  if (!Number.isFinite(ms) || ms < 60_000) return "обновлено только что";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `обновлено ${minutes} мин назад`;
  return `обновлено ${formatDayCompact(localDayOf(updatedAt), now)}`;
}
