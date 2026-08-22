// tripNav.ts — one nav href map for every trip-scoped screen.
//
// This function used to exist SEVEN times, once per screen, copy-pasted with the same switch and
// two different spellings of the NavItem type. That was survivable while the destinations were
// fixed; it stopped being survivable the moment Ф5 added «Покупки», because a screen whose copy
// was missed would render a bottom bar with a dead fifth cell — and nothing would fail, it would
// just quietly not navigate.
//
// So the map lives here now, and adding a destination is one edit in two files: the item list in
// AppShell (which decides what the bar SHOWS) and the route case here (which decides where it
// GOES). No screen has an opinion about either.

import type { NavItem } from "../components";

const TRIPS_ROUTE = "/trips";

/** Build the per-tripId nav href map AppShell's `hrefFor` prop expects. */
export function tripHrefFor(tripId: number): (item: NavItem) => string {
  return (item: NavItem): string => {
    switch (item) {
      case "trips":
        // The only destination OUTSIDE the trip — the switcher, not a tab.
        return TRIPS_ROUTE;
      case "add":
        return `/trips/${tripId}/expenses/new`;
      default:
        // balances · history · reports · shopping all live at /trips/:id/<item>.
        return `/trips/${tripId}/${item}`;
    }
  };
}
