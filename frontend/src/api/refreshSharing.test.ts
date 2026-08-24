// refreshSharing.test.ts — ONE refresh per tab, whoever asks for it.
//
// The tab has two callers that can decide the access cookie is stale: the axios response
// interceptor (any protected 401) and `bootstrapUser` (the /auth/user/ probe, which is excluded
// from the interceptor's refresh path on GET). They used to refresh INDEPENDENTLY, and the backend
// runs SimpleJWT with ROTATE_REFRESH_TOKENS + BLACKLIST_AFTER_ROTATION: two refreshes carrying the
// SAME cookie cannot both win. The first rotates and blacklists it; the second gets 401
// "Token is blacklisted" — and if the loser was the interceptor's, its failure branch threw the
// user out to /login (a HARD window.location.assign) while the session had just been renewed.
//
// The trigger is ordinary: a phone that lost signal for longer than the 15-minute access cookie.
// On reconnect TanStack wakes every stale query at once, so ['me'] (the probe) and any screen
// query 401 together.
//
// These tests pin the two halves of the fix:
//   1. both callers share ONE in-flight refresh (so the collision cannot happen in a tab);
//   2. a FAILED refresh does not eject anyone until the original request has been retried and
//      401'd again — another tab may have rotated the cookie for us (the `refreshing` promise is
//      per-document, so cross-tab collisions are still possible by construction).

import { describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";

import { server } from "../test/handlers";
import { api, setRedirectToLogin } from "./client";
import { bootstrapUser, refresh } from "./auth";

const USER = { id: 42, email: "REDACTED-EMAIL", display_name: "Женя", photo_url: null };

describe("refresh is shared by BOTH refresh paths in a tab", () => {
  it("bootstrapUser and a protected 401 mint ONE refresh, and nobody is sent to /login", async () => {
    let refreshCalls = 0;
    let probeCalls = 0;
    let balanceCalls = 0;
    const redirect = vi.fn();
    const restore = setRedirectToLogin(redirect);

    server.use(
      // The bootstrap probe: expired access cookie first, fine after the refresh.
      http.get("*/api/auth/user/", () => {
        probeCalls += 1;
        return probeCalls === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json(USER);
      }),
      http.get("*/api/trips/1/balances/", () => {
        balanceCalls += 1;
        return balanceCalls === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json({ per_payer: [], edges: [] });
      }),
      // The rotating/blacklisting backend: the SECOND refresh with the same cookie is rejected.
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        return refreshCalls === 1
          ? HttpResponse.json({ access: "new" })
          : HttpResponse.json(
              { detail: "Token is blacklisted", code: "token_not_valid" },
              { status: 401 },
            );
      }),
    );

    const [user, balances] = await Promise.all([
      bootstrapUser(),
      api.get("/trips/1/balances/"),
    ]);

    expect(user.id).toBe(42);
    expect(balances.status).toBe(200);
    expect(refreshCalls).toBe(1); // ONE refresh for both paths — no rotation race
    expect(redirect).not.toHaveBeenCalled(); // the session is alive; nobody is ejected
    restore();
  });
});

describe("a failed refresh proves the session is gone before ejecting", () => {
  it("retries the original request once when the refresh 401s, and does NOT redirect if it succeeds", async () => {
    // The cross-tab case: OUR refresh lost (the other tab rotated the cookie first), but the
    // cookie it minted is in this browser, so the original request now succeeds.
    let protectedCalls = 0;
    const redirect = vi.fn();
    const restore = setRedirectToLogin(redirect);

    server.use(
      http.get("*/api/trips/2/balances/", () => {
        protectedCalls += 1;
        return protectedCalls === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json({ per_payer: [], edges: [] });
      }),
      http.post("*/api/auth/token/refresh/", () =>
        HttpResponse.json(
          { detail: "Token is blacklisted", code: "token_not_valid" },
          { status: 401 },
        ),
      ),
    );

    const res = await api.get("/trips/2/balances/");
    expect(res.status).toBe(200);
    expect(protectedCalls).toBe(2); // original 401 + the one proving retry
    expect(redirect).not.toHaveBeenCalled();
    restore();
  });

  it("still redirects exactly once when the retry 401s too (the session really is gone)", async () => {
    const redirect = vi.fn();
    const restore = setRedirectToLogin(redirect);

    server.use(
      http.get("*/api/trips/3/balances/", () => new HttpResponse(null, { status: 401 })),
      http.get("*/api/trips/4/balances/", () => new HttpResponse(null, { status: 401 })),
      http.post("*/api/auth/token/refresh/", () => new HttpResponse(null, { status: 401 })),
    );

    const results = await Promise.allSettled([
      api.get("/trips/3/balances/"),
      api.get("/trips/4/balances/"),
    ]);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    expect(redirect).toHaveBeenCalledTimes(1); // once per refresh cycle, not once per request
    restore();
  });
});

describe("the older `refresh()` wrapper is not a second path either", () => {
  it("joins the in-flight refresh instead of minting a rival one", async () => {
    // `refresh()` predates the shared promise and still reads like the obvious way to renew a
    // session. If it POSTs on its own, the very defect this file pins is one import away from
    // coming back — so the wrapper delegates, and this test is what keeps it delegating.
    let refreshCalls = 0;
    let balanceCalls = 0;
    const redirect = vi.fn();
    const restore = setRedirectToLogin(redirect);

    server.use(
      http.get("*/api/trips/5/balances/", () => {
        balanceCalls += 1;
        return balanceCalls === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json({ per_payer: [], edges: [] });
      }),
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        // The rotating backend: only the first refresh with a given cookie can win.
        return refreshCalls === 1
          ? HttpResponse.json({ access: "new" })
          : HttpResponse.json(
              { detail: "Token is blacklisted", code: "token_not_valid" },
              { status: 401 },
            );
      }),
    );

    const [, balances] = await Promise.all([refresh(), api.get("/trips/5/balances/")]);

    expect(balances.status).toBe(200);
    expect(refreshCalls).toBe(1);
    expect(redirect).not.toHaveBeenCalled();
    restore();
  });
});
