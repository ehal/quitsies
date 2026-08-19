// ProtectedRoute.test.tsx — proves the auth-bootstrap guard (RTL + MSW):
//
//   1. GET /api/auth/user/ → 401  ⇒ redirect to /login (the sentinel /login route renders).
//   2. GET /api/auth/user/ → 200 {id,email}  ⇒ the child <Outlet/> content renders.
//
// The guard's verdict comes only from the ['me'] query, so each case overrides the shared MSW
// /auth/user/ handler with server.use(...) (reset between tests by setup.ts). A FRESH QueryClient
// per render isolates the ['me'] cache (a 401 case must not leave a cached error for the 200 case),
// and retry:false is wired in the component so the 401 resolves to isError immediately.
//
// jsdom cannot navigate, so the redirect is asserted via react-router's own routing: ProtectedRoute
// renders <Navigate to="/login"/>, and a sibling <Route path="/login"> renders a sentinel we query.

import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../test/handlers";
import * as greek from "../test/fixtures/greek-trip";
import { ProtectedRoute } from "./ProtectedRoute";

/**
 * Render ProtectedRoute as a layout route over a protected sentinel, with a sibling /login route.
 * A fresh QueryClient (retry disabled at the client level too, belt-and-suspenders) isolates the
 * ['me'] cache per test.
 */
function renderGuarded(initialPath = "/protected") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route element={<ProtectedRoute />}>
            <Route path="/protected" element={<div>PROTECTED CONTENT</div>} />
          </Route>
          <Route path="/login" element={<div>LOGIN SCREEN</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ProtectedRoute", () => {
  it("redirects to /login when GET /api/auth/user/ returns 401", async () => {
    server.use(http.get("*/api/auth/user/", () => new HttpResponse(null, { status: 401 })));

    renderGuarded();

    // The redirect lands on the /login sentinel; the protected content never renders.
    expect(await screen.findByText("LOGIN SCREEN")).toBeInTheDocument();
    expect(screen.queryByText("PROTECTED CONTENT")).not.toBeInTheDocument();
  });

  it("renders the child <Outlet/> when GET /api/auth/user/ returns 200 {id,email}", async () => {
    server.use(http.get("*/api/auth/user/", () => HttpResponse.json(greek.user)));

    renderGuarded();

    // The authed bootstrap resolves → the matched child route renders; no redirect to /login.
    expect(await screen.findByText("PROTECTED CONTENT")).toBeInTheDocument();
    expect(screen.queryByText("LOGIN SCREEN")).not.toBeInTheDocument();
  });

  it("does not flash protected content before the bootstrap resolves", async () => {
    // While ['me'] is in flight the guard renders null — neither sentinel is present synchronously.
    server.use(http.get("*/api/auth/user/", () => HttpResponse.json(greek.user)));

    renderGuarded();

    // Synchronously (before the query resolves) nothing is rendered.
    expect(screen.queryByText("PROTECTED CONTENT")).not.toBeInTheDocument();
    expect(screen.queryByText("LOGIN SCREEN")).not.toBeInTheDocument();

    // Then it resolves to the protected content.
    await waitFor(() => expect(screen.getByText("PROTECTED CONTENT")).toBeInTheDocument());
  });
});

// --------------------------------------------------------------------------- //
// FE-01 — a failed probe is not a logged-out user                              //
// --------------------------------------------------------------------------- //
describe("ProtectedRoute — offline / server-down bootstrap", () => {
  it("does NOT sign the user out when the probe fails with no response (offline)", async () => {
    // A phone in a dead zone: the request never reaches a server, so there is no 401 — and no
    // evidence the session ended. Redirecting here logged authenticated users out of a working
    // app and, because the redirect replaces history, discarded the link they had tapped.
    server.use(http.get("*/api/auth/user/", () => HttpResponse.error()));
    server.use(http.post("*/api/auth/token/refresh/", () => HttpResponse.error()));

    renderGuarded();

    expect(await screen.findByText(/Не удалось связаться с сервером/)).toBeInTheDocument();
    expect(screen.queryByText("LOGIN SCREEN")).not.toBeInTheDocument();
    expect(screen.queryByText("PROTECTED CONTENT")).not.toBeInTheDocument();
  });

  it("does NOT sign the user out on a 5xx", async () => {
    server.use(http.get("*/api/auth/user/", () => new HttpResponse(null, { status: 503 })));

    renderGuarded();

    expect(await screen.findByText(/Не удалось связаться с сервером/)).toBeInTheDocument();
    expect(screen.queryByText("LOGIN SCREEN")).not.toBeInTheDocument();
  });

  it("still redirects on a real 401 after the refresh also fails", async () => {
    server.use(http.get("*/api/auth/user/", () => new HttpResponse(null, { status: 401 })));
    server.use(
      http.post("*/api/auth/token/refresh/", () => new HttpResponse(null, { status: 401 })),
    );

    renderGuarded();

    expect(await screen.findByText("LOGIN SCREEN")).toBeInTheDocument();
  });
});
