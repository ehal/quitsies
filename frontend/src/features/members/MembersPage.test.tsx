// MembersPage.test.tsx — «Участники и приглашения» (MEMBER-02).
//
// Three flows that between them turn a single-operator ledger into a group one, plus the one
// detail that is easy to get wrong and impossible to recover from: the minted token is shown
// EXACTLY once, so the share link must actually reach the screen, in full, on the first render
// after creating it.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { MembersPage } from "./MembersPage";

function renderMembers(
  queryClient: QueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/members`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="members" element={<MembersPage />} />
                  </Routes>
                </ActiveTripProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

/** Roster where NOBODY is linked to the session user — the state every app-built trip starts in. */
function nobodyClaimed() {
  server.use(
    http.get("*/api/persons/", () =>
      HttpResponse.json({
        next: null,
        previous: null,
        results: greek.persons.map((p) => ({ ...p, user: null })),
      }),
    ),
  );
}

describe("MembersPage", () => {
  it("names the participant the viewer is already linked to", async () => {
    renderMembers();
    // The fixture links Женя to the session user (id 42). The name also appears in the roster
    // below, so assert on the "Кто вы" line itself rather than on the bare name.
    const whoAmI = await screen.findByText(/Вы —/);
    expect(whoAmI).toHaveTextContent("Женя");
  });

  it("offers «Это я» for every unclaimed participant when the viewer is not linked", async () => {
    nobodyClaimed();
    renderMembers();

    const claimButtons = await screen.findAllByRole("button", { name: "Это я" });
    expect(claimButtons.length).toBe(greek.persons.length);
    // And it explains WHY it is asking — the personal balance is the payoff.
    expect(screen.getByText(/личный итог/)).toBeInTheDocument();
  });

  it("claims a participant and reports it", async () => {
    nobodyClaimed();
    const user = userEvent.setup();
    renderMembers();

    const [firstClaim] = await screen.findAllByRole("button", { name: "Это я" });
    await user.click(firstClaim);

    expect(await screen.findByText(/теперь виден ваш личный баланс/)).toBeInTheDocument();
  });

  it("evicts `reminders` too - a claim renames the author of every pin this account made", async () => {
    // A claim moves no money, so this is NOT the ledger set: history and reports resolve their
    // names from the roster client-side and cannot go stale here. `reminders` is the exception,
    // and it is a SERVER-rendered name: compute_trip_reminders builds its author map from the
    // trip's persons that have a user, so a pin this account made before claiming comes back with
    // `pinned_by: null` and the balances banner drops its "закрепил <имя>" clause. staleTime is
    // 30s (main.tsx), so nothing else would have corrected it on the way to the balances screen.
    nobodyClaimed();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const user = userEvent.setup();
    renderMembers(queryClient);

    const [firstClaim] = await screen.findAllByRole("button", { name: "Это я" });
    await user.click(firstClaim);

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["reminders", greek.TRIP_ID] }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["persons", greek.TRIP_ID] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["balances", greek.TRIP_ID] });
    // NOT the whole ledger set: over-invalidating a roster write would refetch two screens'
    // worth of money for a link that moved none.
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["history", greek.TRIP_ID] });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["reports", greek.TRIP_ID] });
  });

  it("surfaces a taken participant as a plain explanation, not a raw error", async () => {
    nobodyClaimed();
    server.use(
      http.post("*/api/persons/:id/claim/", () =>
        HttpResponse.json(
          { code: "PERSON_ALREADY_CLAIMED", detail: "already linked" },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderMembers();

    const [firstClaim] = await screen.findAllByRole("button", { name: "Это я" });
    await user.click(firstClaim);

    expect(await screen.findByText(/уже занял другой аккаунт/)).toBeInTheDocument();
  });

  it("never prints the server's own English sentence for an unmapped rejection", async () => {
    // `ui.detail` is the ENGINE's text: English, and for the money codes with the amounts in raw
    // minor units. It used to reach the banner verbatim here. A code with no entry in
    // DOMAIN_MESSAGES yet must degrade to a true Russian sentence, not to an untranslated one —
    // an unmapped code is a line to add to that map, not a licence to leak the raw text.
    server.use(
      http.post("*/api/trips/:id/invitations/", () =>
        HttpResponse.json(
          { code: "SOME_FUTURE_CODE", detail: "invitations are closed for this trip" },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderMembers();

    const [invite] = await screen.findAllByRole("button", { name: "Пригласить" });
    await user.click(invite);

    expect(
      await screen.findByText("Действие не выполнено — обновите страницу и попробуйте ещё раз."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/invitations are closed/)).toBeNull();
  });

  it("uses the shared Russian text for a code the map DOES know", async () => {
    // Why the fallback is not the whole answer: a mapped code must speak its own sentence, and
    // that sentence lives once in lib/errors.ts rather than once per screen.
    server.use(
      http.post("*/api/trips/:id/invitations/", () =>
        HttpResponse.json(
          { code: "AUDIT_ACTOR_REASON_REQUIRED", detail: "actor and reason are required" },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderMembers();

    const [invite] = await screen.findAllByRole("button", { name: "Пригласить" });
    await user.click(invite);

    expect(await screen.findByText(/Не удалось записать причину/)).toBeInTheDocument();
  });

  it("mints an invite and shows the FULL share link, once", async () => {
    const user = userEvent.setup();
    renderMembers();

    const [invite] = await screen.findAllByRole("button", { name: "Пригласить" });
    await user.click(invite);

    // The whole link, including the token — this is the only render in which it exists.
    const expected = `${window.location.origin}/invite/${greek.INVITE_TOKEN}`;
    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.getByText(/показывается только один раз/)).toBeInTheDocument();
  });

  it("lists pending invitations and revokes one", async () => {
    const user = userEvent.setup();
    renderMembers();

    const revoke = await screen.findByRole("button", { name: "Отозвать" });
    await user.click(revoke);

    await waitFor(() =>
      expect(screen.getByText("Приглашение отозвано")).toBeInTheDocument(),
    );
  });

  it("marks who has an account and who does not", async () => {
    renderMembers();

    // "Женя" renders twice (the «Кто вы» line and the roster row) — wait on the tag instead.
    expect(await screen.findByText("это вы")).toBeInTheDocument();
    // Five of the six fixture participants are managed, login-less people.
    expect(screen.getAllByText("без аккаунта").length).toBe(greek.persons.length - 1);
  });

  it("does not answer an EMPTY roster with «все участники уже заняты»", async () => {
    // Zero participants and «все участники уже заняты» are opposite facts, and the screen printed
    // the second for the first: `unclaimed.length === 0` is true both when every row is taken and
    // when there are no rows at all. On a trip whose roster has not been filled in yet, the one
    // screen that exists to get you INTO the roster tells you it is full — twice, since the
    // invitations card says «все участники уже привязаны к аккаунтам» from the same test — and
    // both readings sound final, so the reader stops.
    server.use(
      http.get("*/api/persons/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );
    renderMembers();

    expect(await screen.findByText(/В поездке пока нет участников/)).toBeInTheDocument();
    expect(screen.queryByText(/Все участники уже заняты/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Все участники уже привязаны/)).not.toBeInTheDocument();
    // Nothing failed — an empty roster is a state, not an error.
    expect(screen.queryByText("Участники не загрузились")).not.toBeInTheDocument();
  });

  it("does not answer a FAILED roster with «все участники уже заняты» either", async () => {
    // The harsher half of the same bug: this screen never read the trip context's error at all, so
    // a 500 on /api/persons/ produced the same empty array as an empty trip — and the same three
    // false statements («все заняты», «0 участников», «все привязаны») over a roster that exists
    // and simply did not arrive. An invitee reading that concludes there is no row for them.
    server.use(http.get("*/api/persons/", () => new HttpResponse(null, { status: 500 })));
    renderMembers();

    expect(await screen.findByText("Участники не загрузились")).toBeInTheDocument();
    expect(screen.queryByText(/Все участники уже заняты/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Все участники уже привязаны/)).not.toBeInTheDocument();
    // …and it is not silently reported as an empty trip either.
    expect(screen.queryByText(/В поездке пока нет участников/)).not.toBeInTheDocument();
  });

  it("re-requests the roster when «Повторить» is pressed", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/persons/", () => {
        calls += 1;
        return calls === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json({ next: null, previous: null, results: greek.persons });
      }),
    );

    const user = userEvent.setup();
    renderMembers();

    await user.click(await screen.findByRole("button", { name: "Повторить" }));

    // A real refetch: the roster arrives and the false claim never appears.
    expect(await screen.findByText(/Вы —/)).toHaveTextContent("Женя");
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("Участники не загрузились")).not.toBeInTheDocument();
  });

  it("offers sign-out in the shell", async () => {
    renderMembers();
    expect(await screen.findByRole("button", { name: "Выйти" })).toBeInTheDocument();
  });

  it("draws every participant, with the photo cascade reaching the roster (Ф4)", async () => {
    const { container } = renderMembers();
    await screen.findAllByText("Толя");

    // One avatar per roster row (the claim section is absent here — the viewer is already linked).
    const avatars = container.querySelectorAll(".avatar.duet");
    expect(avatars.length).toBeGreaterThanOrEqual(greek.persons.length);

    // Женя is the only participant with an account AND a photo — the mixed case Ф4 §P3 calls
    // «норма». Everyone else keeps their duet initials.
    const photos = container.querySelectorAll("img.avatar-photo");
    expect(photos.length).toBe(1);
    expect(photos[0]).toHaveAttribute("src", greek.ZHENYA_PHOTO_URL);
  });
});
