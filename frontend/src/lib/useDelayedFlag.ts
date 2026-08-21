// useDelayedFlag.ts — "only show it if it is actually taking a while".
//
// A skeleton that appears and disappears inside 80ms is worse than no skeleton: the screen flashes
// grey blocks at you and then rewrites itself, which reads as a glitch rather than as loading. On a
// warm react-query cache that is the COMMON case, not the rare one — the data is already there and
// the request is a background refetch.
//
// So the read screens hold the skeleton back: the flag only flips true once `active` has stayed
// true for `delay` ms (the design's «Показывать при первой загрузке >150мс»). A fast response never
// paints a skeleton at all; a slow one gets the full shimmer. It falls back to false the moment
// `active` goes false, with no trailing timer.
//
// Presentation-only, no money, no data. Just a timer.

import { useEffect, useState } from "react";

/** The design's threshold: below this, a skeleton is a flash, not feedback. */
export const SKELETON_DELAY_MS = 150;

/**
 * True only after `active` has been continuously true for `delay` ms.
 *
 * @param active the underlying condition (e.g. "this query is loading")
 * @param delay  how long it must hold before the flag flips (default {@link SKELETON_DELAY_MS})
 */
export function useDelayedFlag(active: boolean, delay: number = SKELETON_DELAY_MS): boolean {
  const [elapsed, setElapsed] = useState(false);

  useEffect(() => {
    if (!active) {
      setElapsed(false);
      return;
    }
    // A zero/negative delay means "no hold" — flip synchronously in the effect rather than
    // scheduling a 0ms timer, so a caller that opts out is not paying for a tick.
    if (delay <= 0) {
      setElapsed(true);
      return;
    }
    const id = window.setTimeout(() => setElapsed(true), delay);
    return () => window.clearTimeout(id);
  }, [active, delay]);

  return active && elapsed;
}

export default useDelayedFlag;
