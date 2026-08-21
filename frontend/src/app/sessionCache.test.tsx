// sessionCache.test.tsx — the bug that made Ф4 look like it did not work, and the guard against it.
//
// THE BUG. Signing in and signing out both wiped the query cache with `queryClient.clear()`.
// `clear()` REMOVES every Query OBJECT, not just its data — and `SessionProvider` lives ABOVE the
// router, so the navigation that follows does not re-render it. Its observer stayed bound to a
// Query that no longer existed while a fresh `['me']` entry was created behind it, and from then
// on the provider was deaf: `setQueryData(['me'], …)` updated the cache and reached nobody.
//
// Nothing noticed for two phases, because nothing ever CHANGED the current user mid-session. Ф4 is
// the first feature that does, and the symptom was that uploading a photo updated the server AND
// the cache while the avatar sat there showing initials until a reload — which reads as a caching
// bug in the new feature rather than as a broken observer underneath it.
//
// `resetQueries()` wipes the same data, keeps the Query object (and therefore every observer), and
// refetches the live ones. These tests pin the OBSERVABLE consequence — that the provider is still
// listening afterwards — rather than which method was called, so they keep their meaning if the
// implementation changes again.

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../test/handlers";
import * as greek from "../test/fixtures/greek-trip";
import { AuthPage } from "../features/auth/AuthPage";
import { SessionProvider, useSession } from "./SessionProvider";

/** Renders whatever the session currently says the account's name is. */
function WhoAmI() {
  const { user } = useSession();
  return <div data-testid="who">{user?.display_name || user?.email || "—"}</div>;
}

function renderSession(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <SessionProvider>
        <WhoAmI />
      </SessionProvider>
    </QueryClientProvider>,
  );
}

const RENAMED = {
  id: 42,
  email: "REDACTED-EMAIL",
  display_name: "ПЕРЕИМЕНОВАН",
  photo_url: null,
};

describe("SessionProvider — surviving a cache wipe", () => {
  it("still tracks ['me'] after resetQueries — the wipe sign-in performs", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderSession(client);
    await screen.findByText("Женя");

    await act(async () => {
      await client.resetQueries();
    });
    act(() => {
      client.setQueryData(["me"], RENAMED);
    });

    expect(await screen.findByText("ПЕРЕИМЕНОВАН")).toBeInTheDocument();
  });

  it("does NOT survive clear() — the shape of the bug, kept as documentation", async () => {
    // Deliberately asserting the broken behaviour of the method we stopped using: if a future
    // change makes `clear()` safe (or someone reintroduces it believing it already is), this test
    // fails and the note above gets re-read rather than the fix being quietly undone.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderSession(client);
    await screen.findByText("Женя");

    act(() => {
      client.clear();
      client.setQueryData(["me"], RENAMED);
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId("who")).not.toHaveTextContent("ПЕРЕИМЕНОВАН");
  });
});

describe("sign-in leaves the session observer working", () => {
  it("a fresh login does not orphan SessionProvider", async () => {
    // The whole path, as a user walks it: the provider is mounted above the router (as in
    // main.tsx), a login happens inside it, and afterwards a cache write still reaches the tree.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    server.use(http.post("*/api/auth/login/", () => HttpResponse.json(greek.jwt)));

    render(
      <QueryClientProvider client={client}>
        <SessionProvider>
          <WhoAmI />
          <MemoryRouter initialEntries={["/login"]}>
            <Routes>
              <Route path="/login" element={<AuthPage />} />
              <Route path="/trips" element={<div>TRIPS HOME</div>} />
            </Routes>
          </MemoryRouter>
        </SessionProvider>
      </QueryClientProvider>,
    );

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Почта"), "REDACTED-EMAIL");
    await user.type(screen.getByLabelText("Пароль"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "Войти" }));
    await screen.findByText("TRIPS HOME");

    // The rename a profile save would perform. Before the fix this reached nobody.
    act(() => {
      client.setQueryData(["me"], RENAMED);
    });
    await waitFor(() => expect(screen.getByTestId("who")).toHaveTextContent("ПЕРЕИМЕНОВАН"));
  });
});
