// useLogout.test.tsx — signing out has to take the previous user's UNSENT work with it.
//
// `localStorage` is keyed by ORIGIN, not by account. Two things in this app write there on the
// user's behalf: the offline tick queue for a shopping list («quitsies.shopping.queue.<listId>»)
// and the expense-form draft («quitsies.expense-draft.v1.<tripId>»). Both exist precisely because
// the phone is in a supermarket with no signal, so both routinely hold work that has NOT reached
// the server.
//
// The device is shared — that is the situation the group came from and the one MEMBER-02 was
// built for. Женя ticks «Вино» with no signal, hands the phone over, Толя signs in: without this,
// Женя's tick is still in the store, the row comes up ticked in Толя's session with no «нет сети»
// banner to explain it, and when the phone finds signal the PATCH goes out under ТОЛИНОЙ session —
// the server stamps `checked_by` with the actor of the REQUEST, so the app records a tap Толя
// never made. The cache wipe next to this never touched any of it.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { useLogout } from "./useLogout";
import { THEME_STORAGE_KEY } from "./theme";

const QUEUE_KEY = "quitsies.shopping.queue.7";
const DRAFT_KEY = "quitsies.expense-draft.v1.1";

function SignOut() {
  const { run, isPending } = useLogout();
  return (
    <button type="button" onClick={run} disabled={isPending}>
      Выйти
    </button>
  );
}

function renderSignOut() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/trips/1/shopping/7"]}>
        <Routes>
          <Route path="/trips/1/shopping/7" element={<SignOut />} />
          <Route path="/login" element={<div>ВХОД</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("useLogout — the previous user's local work leaves with them", () => {
  it("drops the pending shopping ticks and the expense draft, and keeps the device theme", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([{ itemId: 7001, isChecked: true, at: "2026-08-21T10:00:00.000Z" }]),
    );
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ total: "42.00" }));
    // The theme is a property of the PHONE, not of the account — it must survive.
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");

    renderSignOut();
    await user.click(screen.getByRole("button", { name: "Выйти" }));
    expect(await screen.findByText("ВХОД")).toBeInTheDocument();

    expect(window.localStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });
});
