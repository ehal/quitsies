// queryKeys.test.ts — the ledger invalidation set, asserted once instead of six times.
//
// `invalidateLedger` exists because the four trip-wide caches a money write makes stale
// (balances / history / reports / reminders) used to be spelled out at every call site, and the
// spellings had drifted: three sites listed `reminders`, three did not. These tests pin BOTH
// halves — the membership of the set, and the fact that the helper actually asks the client to
// invalidate each member with the real key tuple (not a prefix, not a stringified key).

import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { LEDGER_KEYS, invalidateLedger, queryKeys } from "./queryKeys";

const TRIP = 42;

describe("invalidateLedger", () => {
  it("invalidates balances, history, reports and reminders for the trip", async () => {
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    await invalidateLedger(queryClient, TRIP);

    expect(spy).toHaveBeenCalledWith({ queryKey: ["balances", TRIP] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["history", TRIP] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["reports", TRIP] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["reminders", TRIP] });
    expect(spy).toHaveBeenCalledTimes(LEDGER_KEYS.length);
  });

  it("scopes every key to the trip it was given", async () => {
    // A helper that dropped the argument would still hit four keys — and would evict (or fail to
    // evict) another trip's cache in a session where two trips are open.
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    await invalidateLedger(queryClient, 7);

    for (const call of spy.mock.calls) {
      expect((call[0] as { queryKey: unknown[] }).queryKey[1]).toBe(7);
    }
  });

  it("names keys the factory actually produces", () => {
    // The set is written as key NAMES; this is what stops a typo from becoming a silent no-op
    // (TanStack invalidates nothing for a key nothing is registered under, without complaint).
    for (const key of LEDGER_KEYS) {
      expect(typeof queryKeys[key]).toBe("function");
      expect(queryKeys[key](TRIP)).toEqual([expect.any(String), TRIP]);
    }
  });
});
