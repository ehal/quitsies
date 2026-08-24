// InvitePage.test.tsx — the PUBLIC invite screen (MEMBER-02). Its contracts are unusual because
// it is the only screen a logged-OUT stranger can reach, so the tests are written around the two
// ways it could quietly fail in a group chat:
//
//   1. A logged-out visitor must be offered a way IN that preserves the token. If the register
//      link drops `?next=/invite/<token>`, the visitor registers and lands on /trips with no idea
//      what happened — the invite is silently lost and the link is already spent from their POV.
//   2. An unusable link must say so plainly. The server refuses to distinguish unknown / revoked /
//      expired / already-used (one INVITATION_INVALID code, deliberately, so the public endpoint
//      is not an oracle), so the UI must render ONE honest dead-link state rather than guessing.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { InvitePage } from "./InvitePage";

/** Echoes where an accept navigated to, so the hand-off is observable without a real navigation. */
function BalancesSentinel() {
  const { pathname } = useLocation();
  return <div data-testid="landed">{pathname}</div>;
}

function renderInvite(token = greek.INVITE_TOKEN) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/invite/${token}`]}>
          <Routes>
            <Route path="/invite/:token" element={<InvitePage />} />
            <Route path="/trips/:tripId/balances" element={<BalancesSentinel />} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

/** Force the session probe to 401 — i.e. render the page as a logged-out visitor. */
function signedOut() {
  server.use(http.get("*/api/auth/user/", () => new HttpResponse(null, { status: 401 })));
  server.use(http.post("*/api/auth/token/refresh/", () => new HttpResponse(null, { status: 401 })));
}

describe("InvitePage", () => {
  it("shows the trip and the participant slot from the public preview", async () => {
    renderInvite();

    expect(await screen.findByText(greek.trip.name)).toBeInTheDocument();
    expect(screen.getByText(/Вас приглашают в поездку/)).toBeInTheDocument();
    expect(screen.getByText("Галя")).toBeInTheDocument();
  });

  it("offers a register link that CARRIES the token in ?next=", async () => {
    signedOut();
    renderInvite();

    const register = await screen.findByRole("link", { name: /Зарегистрироваться/ });
    // The token must survive the round trip, or the visitor lands on /trips with the invite lost.
    expect(register).toHaveAttribute(
      "href",
      `/register?next=${encodeURIComponent(`/invite/${greek.INVITE_TOKEN}`)}`,
    );

    const login = screen.getByRole("link", { name: /уже есть аккаунт/ });
    expect(login).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(`/invite/${greek.INVITE_TOKEN}`)}`,
    );
  });

  it("does not offer the join button to a logged-out visitor", async () => {
    signedOut();
    renderInvite();

    await screen.findByRole("link", { name: /Зарегистрироваться/ });
    expect(screen.queryByRole("button", { name: "Присоединиться" })).not.toBeInTheDocument();
  });

  it("joins and lands on the trip's balances", async () => {
    const user = userEvent.setup();
    renderInvite();

    await user.click(await screen.findByRole("button", { name: "Присоединиться" }));

    await waitFor(() =>
      expect(screen.getByTestId("landed")).toHaveTextContent(
        `/trips/${greek.TRIP_ID}/balances`,
      ),
    );
  });

  it("renders ONE honest dead-link state when the preview rejects the token", async () => {
    server.use(
      http.post("*/api/invitations/preview/", () =>
        HttpResponse.json(
          { code: "INVITATION_INVALID", detail: "This invitation link is no longer valid." },
          { status: 400 },
        ),
      ),
    );
    renderInvite("expired-or-revoked-or-never-existed");

    expect(await screen.findByText(/Ссылка больше не действует/)).toBeInTheDocument();
    // No join affordance is offered for a link that cannot work.
    expect(screen.queryByRole("button", { name: "Присоединиться" })).not.toBeInTheDocument();
  });

  it("explains an already-member accept instead of failing silently", async () => {
    server.use(
      http.post("*/api/invitations/accept/", () =>
        HttpResponse.json(
          { code: "INVITATION_ALREADY_MEMBER", detail: "You are already a member of this trip." },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderInvite();

    await user.click(await screen.findByRole("button", { name: "Присоединиться" }));

    expect(await screen.findByText(/уже участник/)).toBeInTheDocument();
  });
});


describe("InvitePage — a repeat after a LOST answer", () => {
  it("does not tell a visitor who just joined that the link is dead", async () => {
    // The metro tap. The POST arrives, the Membership commits, the 200 never comes back. The
    // screen shows the network banner and the guest taps «Присоединиться» again — and this time the
    // server refuses, because `resolve_invitation` checks `accepted_at` BEFORE the already-member
    // branch: the token really is spent, by this very person, one second ago. Answering
    // «Ссылка больше не действует» to somebody who IS a member is the one lie this screen
    // must never tell: they will go and ask for a new link they do not need, and nothing on this
    // screen can tell them otherwise.
    let attempts = 0;
    server.use(
      http.post("*/api/invitations/accept/", () => {
        attempts += 1;
        // 1st: the answer is lost. 2nd: the token is spent — by the write that DID commit.
        return attempts === 1
          ? HttpResponse.error()
          : HttpResponse.json(
              { code: "INVITATION_INVALID", detail: "This invitation link is no longer valid." },
              { status: 400 },
            );
      }),
    );
    const user = userEvent.setup();
    renderInvite();

    await user.click(await screen.findByRole("button", { name: "Присоединиться" }));
    expect(await screen.findByText(/Не удалось связаться с сервером/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Присоединиться" }));

    // Not the dead-link verdict — the screen cannot know, and says so, with the one action that
    // settles it.
    expect(await screen.findByText(/возможно, вы уже присоединились/i)).toBeInTheDocument();
    expect(screen.queryByText(/Ссылка больше не действует/)).toBeNull();
    expect(screen.getByRole("link", { name: /К поездкам/ })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("still calls the link dead on a FIRST attempt — nothing was lost, so nothing is ambiguous", async () => {
    // The positive control. Without a lost answer behind it, a refused accept means exactly what
    // it says, and softening it everywhere would make the honest state unreachable.
    server.use(
      http.post("*/api/invitations/accept/", () =>
        HttpResponse.json(
          { code: "INVITATION_INVALID", detail: "This invitation link is no longer valid." },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderInvite();

    await user.click(await screen.findByRole("button", { name: "Присоединиться" }));

    expect(await screen.findByText(/Ссылка больше не действует/)).toBeInTheDocument();
  });
});

describe("InvitePage — a server failure is not a dead link", () => {
  it("offers a retry on a 5xx instead of declaring the invitation expired", async () => {
    // Telling someone their link is dead when it is not is the one error on this screen that
    // cannot be recovered from: they will not try again, and the inviter never learns it failed.
    // The token exists only inside that link, so a wrong "expired" is the end of the invitation.
    server.use(
      http.post("*/api/invitations/preview/", () => new HttpResponse(null, { status: 503 })),
    );
    renderInvite();

    expect(await screen.findByText("Не удалось открыть приглашение")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
  });

  it("still calls a REJECTED token dead", async () => {
    // The positive control: a 400 INVITATION_INVALID really does mean revoked / expired / used /
    // never existed — all collapsed into one code so the endpoint cannot be used as an oracle.
    server.use(
      http.post("*/api/invitations/preview/", () =>
        HttpResponse.json(
          { code: "INVITATION_INVALID", detail: "This invitation link is no longer valid" },
          { status: 400 },
        ),
      ),
    );
    renderInvite();

    expect(await screen.findByText(/Ссылка больше не действует/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  });
});
// --------------------------------------------------------------------------- //
// The footnote describes the SERVER's rule, not a guess                        //
// --------------------------------------------------------------------------- //
describe("InvitePage — what spends the invitation", () => {
  it("does not tell a logged-out visitor that signing in kills the link", async () => {
    // `accept_invitation` is the only write that stamps `accepted_at`; logging in touches nothing.
    // The screen offers a logged-out visitor exactly two doors, both of them the login round trip,
    // so a footnote saying the link dies "after you log in" scares them off the only way forward.
    signedOut();
    renderInvite();

    await screen.findByRole("link", { name: /Зарегистрироваться/ });
    expect(screen.getByText(/когда по ней присоединятся/)).toBeInTheDocument();
    expect(screen.getByText(/Вход и регистрация её не расходуют/)).toBeInTheDocument();
    expect(screen.queryByText(/перестанет работать после входа/)).toBeNull();
  });

  it("states the single-use rule to a signed-in visitor without the login clause", async () => {
    renderInvite();

    await screen.findByRole("button", { name: "Присоединиться" });
    expect(screen.getByText(/Ссылка одноразовая/)).toBeInTheDocument();
    // Nothing about signing in — that visitor is already past it.
    expect(screen.queryByText(/Вход и регистрация/)).toBeNull();
  });
});
