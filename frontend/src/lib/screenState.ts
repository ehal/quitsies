// screenState.ts — the ONE rule that decides what a data screen is showing right now.
//
// Балансы, История, Карточка and Отчёты each used to answer that question with their own ladder of
// booleans (`showLoading` / `failed` / `isEmpty` computed slightly differently on every page), and
// the differences were not cosmetic: one screen treated "the trip currency has not arrived yet" as
// loading and another as ready, so it rendered an amount through Intl with an empty currency code
// and threw. Four screens, four chances to get the ladder wrong.
//
// This is that ladder, once, as a pure function of the query flags. It returns a single tagged
// reading — never two at a time — so a screen can only ever render one of them:
//
//   error   → something failed. Beats everything: an empty screen that is really a 500 reads as
//             «долгов нет», which is the one lie this app must never tell.
//   loading → the request is in flight, OR a prerequisite (the trip's currency) has not landed.
//   empty   → the request succeeded and there is genuinely nothing yet.
//   data    → the answer.
//
// PRESENTATION ONLY: it inspects request flags and one "is this list empty" boolean the caller
// computes from lengths. It never touches an amount.

/** The four mutually-exclusive readings every data screen has. */
export type ScreenState = "loading" | "error" | "empty" | "data";

export interface ScreenStateInput {
  /** Any query whose failure makes the screen unusable (the feed AND the trip context). */
  isError: boolean;
  /** Any query still in its first load. */
  isLoading: boolean;
  /**
   * A prerequisite that is not a query flag: the trip's ISO-4217 currency. Every amount is
   * formatted through Intl with it, and Intl THROWS on "" — so "resolved but currency-less" is a
   * loading reading, not a ready one. Pass `true` when the screen has what it needs.
   */
  ready?: boolean;
  /** True when the successful response carries nothing to show. */
  isEmpty: boolean;
}

/**
 * Decide the reading. Order is the contract, not an implementation detail: error wins over
 * loading (a failed refetch must not masquerade as a spinner forever), loading wins over empty
 * (an unfinished request has not earned the right to say "nothing here"), and empty wins over
 * data (a data render with nothing in it is a blank screen).
 */
export function screenState({
  isError,
  isLoading,
  ready = true,
  isEmpty,
}: ScreenStateInput): ScreenState {
  if (isError) return "error";
  if (isLoading || !ready) return "loading";
  if (isEmpty) return "empty";
  return "data";
}

export default screenState;
