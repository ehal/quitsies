// client.test.ts — proves the four load-bearing behaviors of the shared axios client (MSW 2.x):
//
//   1. CSRF: an unsafe request (POST) carries `X-CSRFToken` from the `csrftoken` cookie; a safe
//      request (GET) does NOT (Pitfall 5 / T-05-07).
//   2. A protected-route 401 triggers EXACTLY ONE refresh call, then the original request is
//      retried and succeeds (Pitfall 2 / T-05-08).
//   3. Concurrent 401s dedupe into a SINGLE shared refresh (one refresh, both retried).
//   4. A refresh FAILURE redirects to /login (asserted via the injected redirect seam — jsdom
//      cannot perform a real navigation), and an auth-endpoint 401/400 is NEVER refreshed.
//
// Uses the SHARED MSW server (src/test/handlers.ts) whose lifecycle (listen/reset/close) is owned by
// the Vitest setup — each test registers precise per-case handlers via `server.use(...)`, which take
// precedence over the shared default handlers and are cleaned up by setup.ts's afterEach reset
// (running a SECOND file-local setupServer conflicts with the shared one — handler resolution across
// two interceptor servers is non-deterministic). The client's baseURL is "/api" (relative), which
// resolves against the jsdom origin — handler URLs use the `*/api/...` wildcard host so they match
// regardless of that origin.

import { afterEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";

import { server } from "../test/handlers";
import { api, setRedirectToLogin } from "./client";

afterEach(() => {
  // Clear any cookie set during a test so cases don't leak CSRF state into each other.
  // (setup.ts already resets MSW handlers after each test.)
  document.cookie = "csrftoken=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
});

describe("client — CSRF header on unsafe methods", () => {
  it("attaches X-CSRFToken on a POST when the csrftoken cookie is set", async () => {
    document.cookie = "csrftoken=tok-123";
    let seen: string | null = "UNSET";
    server.use(
      http.post("*/api/expenses/", ({ request }) => {
        seen = request.headers.get("X-CSRFToken");
        return HttpResponse.json({ ok: true }, { status: 201 });
      }),
    );

    const res = await api.post("/expenses/", { trip: 1 });
    expect(res.status).toBe(201);
    expect(seen).toBe("tok-123");
  });

  it("does NOT attach X-CSRFToken on a GET (safe method)", async () => {
    document.cookie = "csrftoken=tok-123";
    let seen: string | null = "UNSET";
    server.use(
      http.get("*/api/trips/", ({ request }) => {
        seen = request.headers.get("X-CSRFToken");
        return HttpResponse.json([]);
      }),
    );

    await api.get("/trips/");
    expect(seen).toBeNull();
  });

  it("attaches no CSRF header when the cookie is absent", async () => {
    let seen: string | null = "UNSET";
    server.use(
      http.delete("*/api/expenses/9/", ({ request }) => {
        seen = request.headers.get("X-CSRFToken");
        return new HttpResponse(null, { status: 204 });
      }),
    );

    await api.delete("/expenses/9/", { data: { reason: "x" } });
    expect(seen).toBeNull();
  });
});

describe("client — single 401 -> refresh-once -> retry", () => {
  it("refreshes exactly once on a protected 401 and retries the original request", async () => {
    let protectedCalls = 0;
    let refreshCalls = 0;
    server.use(
      http.get("*/api/trips/1/balances/", () => {
        protectedCalls += 1;
        // First hit = expired access cookie (401); after refresh, the retry succeeds.
        if (protectedCalls === 1) return new HttpResponse(null, { status: 401 });
        return HttpResponse.json({ per_payer: [], edges: [] });
      }),
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        return HttpResponse.json({ access: "new" });
      }),
    );

    const res = await api.get("/trips/1/balances/");
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ per_payer: [], edges: [] });
    expect(refreshCalls).toBe(1); // refreshed exactly ONCE
    expect(protectedCalls).toBe(2); // original 401 + one retry
  });

  it("dedupes concurrent 401s into a single shared refresh (one refresh, both retried)", async () => {
    const protectedHits: Record<string, number> = { a: 0, b: 0 };
    let refreshCalls = 0;
    server.use(
      http.get("*/api/a/", () => {
        protectedHits.a += 1;
        return protectedHits.a === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json({ which: "a" });
      }),
      http.get("*/api/b/", () => {
        protectedHits.b += 1;
        return protectedHits.b === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json({ which: "b" });
      }),
      http.post("*/api/auth/token/refresh/", async () => {
        refreshCalls += 1;
        return HttpResponse.json({ access: "new" });
      }),
    );

    const [ra, rb] = await Promise.all([api.get("/a/"), api.get("/b/")]);
    expect(ra.data).toEqual({ which: "a" });
    expect(rb.data).toEqual({ which: "b" });
    expect(refreshCalls).toBe(1); // ONE shared refresh for both concurrent 401s
  });

  it("does not retry a second time if the retried request also 401s (at most one refresh+retry)", async () => {
    let protectedCalls = 0;
    let refreshCalls = 0;
    server.use(
      http.get("*/api/always401/", () => {
        protectedCalls += 1;
        return new HttpResponse(null, { status: 401 });
      }),
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        return HttpResponse.json({ access: "new" });
      }),
    );

    const restore = setRedirectToLogin(() => {});
    await expect(api.get("/always401/")).rejects.toMatchObject({ response: { status: 401 } });
    restore();
    expect(refreshCalls).toBe(1); // refreshed once
    expect(protectedCalls).toBe(2); // original + exactly one retry, then it rejects
  });
});

describe("client — refresh failure redirects to /login", () => {
  it("redirects to /login when the refresh call fails", async () => {
    const redirect = vi.fn();
    const restore = setRedirectToLogin(redirect);
    server.use(
      http.get("*/api/trips/", () => new HttpResponse(null, { status: 401 })),
      http.post("*/api/auth/token/refresh/", () => new HttpResponse(null, { status: 401 })),
    );

    await expect(api.get("/trips/")).rejects.toBeDefined();
    expect(redirect).toHaveBeenCalledTimes(1); // session truly expired -> /login
    restore();
  });
});

describe("client — auth endpoints are NEVER refreshed (Pitfall 2)", () => {
  it("a 400 from /auth/login/ does NOT trigger a refresh (surfaced to the caller)", async () => {
    let refreshCalls = 0;
    server.use(
      http.post("*/api/auth/login/", () =>
        HttpResponse.json({ non_field_errors: ["Unable to log in"] }, { status: 400 }),
      ),
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        return HttpResponse.json({ access: "new" });
      }),
    );

    await expect(api.post("/auth/login/", { email: "x", password: "y" })).rejects.toMatchObject({
      response: { status: 400 },
    });
    expect(refreshCalls).toBe(0); // login failure is invalid-credentials, not a refresh
  });

  it("a 401 from /auth/login/ does NOT trigger a refresh either", async () => {
    let refreshCalls = 0;
    server.use(
      http.post("*/api/auth/login/", () => new HttpResponse(null, { status: 401 })),
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        return HttpResponse.json({ access: "new" });
      }),
    );

    await expect(api.post("/auth/login/", {})).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(refreshCalls).toBe(0);
  });

  it("a 401 from the refresh endpoint itself is not recursively refreshed", async () => {
    let refreshCalls = 0;
    const restore = setRedirectToLogin(() => {});
    server.use(
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        return new HttpResponse(null, { status: 401 });
      }),
    );

    await expect(api.post("/auth/token/refresh/")).rejects.toMatchObject({
      response: { status: 401 },
    });
    // The refresh endpoint is in the exclusion list, so its own 401 is NOT a trigger: exactly the
    // one direct call, no recursion.
    expect(refreshCalls).toBe(1);
    restore();
  });
});


describe("client — /auth/user/ is excluded on READ only (Ф4)", () => {
  it("does NOT refresh a 401 from the GET bootstrap probe", async () => {
    // The exclusion this scoping preserves: refreshing the probe and then hard-redirecting
    // reloads the SPA, which re-fires the probe — the infinite reload loop.
    let refreshCalls = 0;
    const restore = setRedirectToLogin(() => {});
    server.use(
      http.get("*/api/auth/user/", () => new HttpResponse(null, { status: 401 })),
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        return HttpResponse.json({ access: "new" });
      }),
    );

    await expect(api.get("/auth/user/")).rejects.toMatchObject({ response: { status: 401 } });
    expect(refreshCalls).toBe(0);
    restore();
  });

  it("DOES refresh a 401 from a PATCH to the same url, and retries it", async () => {
    // Renaming the account is an ordinary mutation, not a session probe. Excluding it meant a
    // save 15 minutes into a session failed while a valid refresh cookie sat unused.
    let refreshCalls = 0;
    let patchCalls = 0;
    const restore = setRedirectToLogin(() => {});
    server.use(
      http.patch("*/api/auth/user/", () => {
        patchCalls += 1;
        return patchCalls === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json({ id: 42, email: "z@example.com", display_name: "Женя" });
      }),
      http.post("*/api/auth/token/refresh/", () => {
        refreshCalls += 1;
        return HttpResponse.json({ access: "new" });
      }),
    );

    const res = await api.patch("/auth/user/", { display_name: "Женя" });
    expect(res.status).toBe(200);
    expect(refreshCalls).toBe(1);
    expect(patchCalls).toBe(2);
    restore();
  });
});
