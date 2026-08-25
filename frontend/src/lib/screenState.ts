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

import { useRef } from "react";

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

/** A reading plus the failure that produced it (null unless `state === "error"`). */
export interface ScreenReading {
  state: ScreenState;
  /** The LATCHED error to map to a UiError kind — never the mid-refetch null (see below). */
  error: unknown;
}

/**
 * The same ladder, made to SURVIVE A RETRY (QA-SMOKE П-02).
 *
 * The order above says error beats loading — but react-query decides which of those flags is set,
 * and on a query holding no data it un-decides. query-core's `fetchState` resets the query the
 * instant a refetch STARTS whenever `data === undefined`:
 *
 *     ...(data === undefined && ({ error: null, status: 'pending' }))
 *
 * A failed FIRST load holds no data by definition. So pressing «Повторить» flipped `isError` false
 * and `isLoading` true, the ladder read "loading", and the error the button belonged to was
 * replaced for the whole retry cycle — first by NOTHING at all (useDelayedFlag holds the skeleton
 * back 150ms), then by a skeleton. The user's own tap wiped the one sentence saying the balances
 * are unknown and put back the blank screen that reads as «долгов нет» — the exact lie ErrorState
 * exists to prevent. Measured in a browser: ~25 seconds of it, with no button.
 *
 * So the failure LATCHES for the life of the MOUNTED screen: once a reading has been "error" it
 * stays "error" until the request actually succeeds. The button never vanishes, it goes busy
 * (`retrying`, already wired at every call site). The error VALUE latches with it, because the same
 * reset nulls it and `toUiError(null)` is `{kind:"retry"}` — so a 403 would otherwise silently grow
 * a «Повторить» button mid-refetch, on the one screen whose whole point is not to offer one.
 *
 * A FRESH MOUNT STARTS CLEAN, so a genuine first load still shows the skeleton. Deliberately NOT
 * react-query's own `errorUpdateCount` (which also survives the reset): that lives in the CACHE, so
 * re-entering a screen inside gcTime would open on a stale error instead of a skeleton.
 */
export function useScreenState({
  error,
  resetKey,
  ...input
}: ScreenStateInput & { error?: unknown; resetKey?: unknown }): ScreenReading {
  const fresh = screenState(input);
  // A ref, not state: the latch only ever re-reads a render that is already happening, so engaging
  // it must not schedule another one — an extra render is exactly the blank frame described above.
  const held = useRef<{ failed: boolean; error: unknown; key: unknown }>({
    failed: false,
    error: null,
    key: resetKey,
  });

  // THE LATCH BELONGS TO ONE SUBJECT, AND `resetKey` IS WHAT SAYS WHICH. `/trips/:tripId/*` has no
  // `key` on its layout route, so switching trips re-renders these screens WITHOUT unmounting them
  // — and a latch that only cleared on success would carry the failed trip's error over the next
  // trip's load, showing an error about a trip you already left. Screens pass their subject id
  // (the trip; the expense, for the card).
  if (held.current.key !== resetKey) {
    held.current = { failed: false, error: null, key: resetKey };
  }

  if (fresh === "error") {
    held.current = { failed: true, error, key: resetKey };
  } else if (fresh !== "loading") {
    // Resolved into data/empty: the request succeeded, the failure is over.
    held.current = { failed: false, error: null, key: resetKey };
  }

  return held.current.failed
    ? { state: "error", error: held.current.error }
    : { state: fresh, error: null };
}

export default screenState;
