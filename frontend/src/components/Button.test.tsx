// Button.test.tsx — the link-shaped button, and the one thing it must never do: leave the SPA.
//
// `as="a"` covers two different jobs that look identical at the call site: an EXTERNAL url (the
// stay listing, the map route — both `target="_blank"`) and an INTERNAL route («Изменить расход»,
// «Участники», «К поездкам»). Rendered as a bare anchor the internal ones are full document
// navigations: the app is torn down and booted from zero — blank screen, a fresh /auth/user/
// probe, and an empty TanStack cache where a client-side route change would have been instant.
// On the flaky mobile connection this app is built for, that is not a slower transition, it is the
// browser's own error page in place of a running app (there is no service worker, by design).
//
// So the component decides, not the caller: an internal href becomes a react-router <Link>, an
// external one (or anything with a target/download) stays a plain <a>.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { Button } from "./Button";

/** Renders the router's current pathname, so a test can see whether a click moved it. */
function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

describe("Button as=\"a\" — internal routes stay inside the SPA", () => {
  it("navigates client-side (no document reload) when the href is an app route", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/trips/1/expenses/7"]}>
        <Routes>
          <Route
            path="/trips/1/expenses/7"
            element={
              <Button as="a" href="/trips/1/expenses/7/edit" variant="secondary" block>
                Изменить расход
              </Button>
            }
          />
          <Route path="/trips/1/expenses/7/edit" element={<div>ФОРМА РАСХОДА</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("link", { name: "Изменить расход" }));

    // The router answered the click. A bare <a href> cannot do this in jsdom: the click would be
    // a document navigation (which jsdom refuses) and the route would not move.
    expect(await screen.findByText("ФОРМА РАСХОДА")).toBeInTheDocument();
  });

  it("keeps the .btn classes and the href it was given", () => {
    render(
      <MemoryRouter>
        <Button as="a" href="/trips" variant="secondary" size="sm">
          Участники
        </Button>
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "Участники" });
    expect(link.className).toBe("btn btn-secondary btn-sm");
    expect(link.getAttribute("href")).toBe("/trips");
  });
});

describe("Button as=\"a\" — everything else is still a plain anchor", () => {
  it("leaves an EXTERNAL url alone (a new tab is a new document by definition)", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/trips/1"]}>
        <Where />
        <Button as="a" href="https://maps.example/route" target="_blank" rel="noreferrer">
          Маршрут
        </Button>
      </MemoryRouter>,
    );

    const link = screen.getByRole("link", { name: "Маршрут" });
    expect(link.getAttribute("href")).toBe("https://maps.example/route");
    expect(link.getAttribute("target")).toBe("_blank");
    await user.click(link);
    // The router did not claim it: an off-site url is not a route, and the click belongs to the
    // browser (jsdom refuses the navigation, which is why the location is unchanged here).
    expect(screen.getByTestId("where").textContent).toBe("/trips/1");
  });

  it("renders OUTSIDE a router without throwing (an anchor is the safe fallback)", () => {
    render(
      <Button as="a" href="/trips">
        К поездкам
      </Button>,
    );
    expect(screen.getByRole("link", { name: "К поездкам" }).getAttribute("href")).toBe("/trips");
  });
});

describe("Button — the default is still a <button>", () => {
  it("renders a type=button and fires onClick", async () => {
    const user = userEvent.setup();
    let clicks = 0;
    render(<Button onClick={() => (clicks += 1)}>Записать оплату</Button>);
    const btn = screen.getByRole("button", { name: "Записать оплату" });
    expect(btn.getAttribute("type")).toBe("button");
    await user.click(btn);
    expect(clicks).toBe(1);
  });
});
