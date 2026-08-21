// badge.ts — the number on the «Покупки» nav cell (Л1). Pure, no React.
//
// «Бейдж на иконке — суммарное число некупленных пунктов по активным спискам.» Two words in that
// sentence are load-bearing and both are easy to get wrong:
//
//   ACTIVE — an archived list is the frozen composition of a bill that has already been paid.
//     Counting its rows would put a permanent number on the icon that no amount of shopping can
//     ever clear.
//   НЕКУПЛЕННЫХ — the open rows, not the total. The badge answers «сколько ещё надо купить», so
//     it must fall as things go into the basket and reach zero when the trip is done shopping.
//
// This is a COUNT of list rows, never money. Nothing here adds an amount.

/** The fields of a list card the badge reads (the API card carries more; this is all it needs). */
export interface BadgeCountable {
  state: string;
  open_count: number;
}

/** Sum of unbought rows across the ACTIVE lists — the number the nav cell shows. */
export function openItemsTotal(lists: readonly BadgeCountable[]): number {
  return lists.reduce(
    (total, list) => (list.state === "active" ? total + list.open_count : total),
    0,
  );
}

/**
 * What the badge RENDERS: nothing at zero, the number up to 99, «99+» beyond.
 *
 * Zero is `null` rather than «0» because a badge exists to say "there is something here"; a badge
 * reading zero is a permanent dot that means "nothing", which is worse than no badge.
 */
export function badgeLabel(count: number): string | null {
  if (count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}
