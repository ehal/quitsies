// AppShell.test.tsx — proves the responsive shell renders the nav labels, marks the active
// nav item with aria-current="page", honors the rootless / form-back variant differences, and
// renders the page-head title/subtitle. Wrapped in a MemoryRouter (AppShell uses plain Link with an
// explicit `active` prop — see the Link-vs-NavLink note in AppShell.tsx).
//
// AppShell renders BOTH the desktop side-rail nav and the mobile bottom-nav (the CSS hides one
// per breakpoint; in jsdom both are in the DOM), so labels appear more than once — queries use
// getAllBy* / link-role filtering accordingly.

import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppShell } from "./AppShell";

function renderShell(ui: Parameters<typeof AppShell>[0]) {
  return render(
    <MemoryRouter>
      <AppShell {...ui} />
    </MemoryRouter>,
  );
}

// Ф1 §4: the shell only renders navigation when it is INSIDE a trip, and `hrefFor` is what says
// so — it is the screen that owns the trip id. Most cases below are in-trip, so they go through
// this helper; the out-of-trip cases pass no hrefFor on purpose.
const tripHref = (item: string) => `/trips/1/${item}`;
function renderInTrip(ui: Parameters<typeof AppShell>[0]) {
  return renderShell({ hrefFor: tripHref as never, ...ui });
}

describe("AppShell", () => {
  it("renders all the nav labels (Copywriting Contract)", () => {
    renderInTrip({ active: "balances", children: <div>content</div> });
    // Each reading label appears in both the rail and the bottom-nav.
    expect(screen.getAllByText("Балансы").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("История").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Отчёты").length).toBeGreaterThanOrEqual(1);
    // Ф1 §1: «Quitsies» and the «Донат» sign, in place of «Trip Budget» and its tagline.
    expect(screen.getByText("Quitsies")).toBeInTheDocument();
    expect(screen.queryByText("Trip Budget")).toBeNull();
    expect(screen.queryByText("кто кому должен")).toBeNull();
  });

  it('Ф1 §4 — «Поездки» is no longer a nav item, in either chrome', () => {
    const { container } = renderInTrip({ active: "balances", children: <div>content</div> });
    // Switching trips lives in the header (and the rail trip-card), both of which are still here.
    expect(screen.queryByText("Поездки")).toBeNull();
    expect(screen.getAllByLabelText("Сменить поездку").length).toBeGreaterThanOrEqual(1);
    // Ф5 §Л1 filled the cell Ф1 freed: Балансы · История · [+] · Отчёты · Покупки.
    const bar = container.querySelector(".bottom-nav") as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.children).toHaveLength(5);
    // The grid column count comes from the item list, never from a hardcoded number — which is
    // exactly why adding «Покупки» needed no CSS change.
    expect(bar.style.getPropertyValue("--nav-cells")).toBe("5");
    // None of the five targets the trip list.
    for (const link of within(bar).getAllByRole("link")) {
      expect(link.getAttribute("href")).not.toBe("/trips");
    }
  });

  it("Ф5 §Л1 — «Покупки» is the fifth cell, in both chromes", () => {
    const { container } = renderInTrip({ active: "shopping", children: <div>content</div> });
    expect(screen.getAllByText("Покупки").length).toBe(2); // rail + bottom bar

    const bar = container.querySelector(".bottom-nav") as HTMLElement;
    const cells = within(bar).getAllByRole("link");
    expect(cells[cells.length - 1].getAttribute("href")).toBe("/trips/1/shopping");
    // Active marking comes from the `active` prop, in both chromes.
    expect(screen.getAllByRole("link", { current: "page" }).length).toBe(2);
  });

  it("Ф5 §Л1 — the badge shows the unbought count and says what it means", () => {
    const { container } = renderInTrip({
      active: "balances",
      badges: { shopping: 9 },
      children: <div>content</div>,
    });
    // Two chromes → two pills with the same digits.
    const pills = container.querySelectorAll(".nav-badge");
    expect(pills).toHaveLength(2);
    expect(pills[0].textContent).toBe("9");
    // The digits are decorative; the cell's own accessible name carries the meaning.
    expect(pills[0].getAttribute("aria-hidden")).toBe("true");
    expect(screen.getAllByLabelText("Покупки: 9 не куплено").length).toBe(2);
  });

  it("Ф5 §Л1 — no badge at zero: a pill reading «0» means the opposite of what a badge is for", () => {
    const { container } = renderInTrip({
      active: "balances",
      badges: { shopping: 0 },
      children: <div>content</div>,
    });
    expect(container.querySelectorAll(".nav-badge")).toHaveLength(0);
    // …and the cell keeps its plain label rather than an aria-label about nothing.
    expect(screen.queryByLabelText(/не куплено/)).toBeNull();
  });

  it("Ф5 §Л1 — a huge count is capped so the pill cannot outgrow its cell", () => {
    const { container } = renderInTrip({
      active: "balances",
      badges: { shopping: 210 },
      children: <div>content</div>,
    });
    expect(container.querySelector(".nav-badge")?.textContent).toBe("99+");
    // The SPOKEN count is the real one — capping is a layout concern, not a fact.
    expect(screen.getAllByLabelText("Покупки: 210 не куплено").length).toBe(2);
  });

  it("Ф5 — a shell with no badges renders exactly as before", () => {
    const { container } = renderInTrip({ active: "balances", children: <div>content</div> });
    expect(container.querySelectorAll(".nav-badge")).toHaveLength(0);
  });

  it('Ф1 §4 — a screen with an active="trips" has no active nav item', () => {
    // /trips, /members and /settings all pass active="trips". With «Поездки» gone from the bar
    // that simply matches nothing, which is the intent: those screens are not a destination the
    // bar claims to own.
    renderInTrip({ active: "trips", children: <div>content</div> });
    expect(screen.queryAllByRole("link", { current: "page" })).toHaveLength(0);
  });

  it("Ф1 §4 — outside a trip there is no bottom bar at all", () => {
    // Every destination would need a trip id. They used to all resolve to /trips, so the bar was
    // four buttons that did one thing and none of them what their label said (R03/R04:
    // «вне поездки нижнего бара нет»).
    const { container } = renderShell({
      variant: "rootless",
      active: "trips",
      children: <div>content</div>,
    });
    expect(container.querySelector(".bottom-nav")).toBeNull();
    expect(container.querySelector(".rail-nav")).toBeNull();
    // …and the room the bar would have taken is not left as a hole at the end of the page.
    expect(container.querySelector(".app")?.className).toContain("no-nav");
  });

  it('marks active="balances" with aria-current="page" on the Balances nav links', () => {
    renderInTrip({ active: "balances", children: <div>content</div> });
    const current = screen.getAllByRole("link", { current: "page" });
    expect(current.length).toBeGreaterThanOrEqual(1);
    // Every current link is a Balances link, and at least one says "Балансы".
    expect(current.some((el) => /Балансы/.test(el.textContent ?? ""))).toBe(true);
    // The History link is NOT current.
    const historyLinks = screen.getAllByRole("link").filter((el) => /История/.test(el.textContent ?? ""));
    historyLinks.forEach((el) => expect(el).not.toHaveAttribute("aria-current", "page"));
  });

  it('variant="rootless" hides the trip-switch (no "Сменить поездку" rail link)', () => {
    const { container } = renderShell({ variant: "rootless", active: "trips", children: <div>content</div> });
    expect(screen.queryByLabelText("Сменить поездку")).toBeNull();
    expect(container.querySelector(".rail-trip")).toBeNull();
    // The rootless mobile header shows the brand lockup, not a trip name.
    expect(container.querySelector(".trip-name")).toBeNull();
    expect(screen.getAllByText("Quitsies").length).toBeGreaterThanOrEqual(1);
  });

  it('variant="form-back" shows a back control (and a cancel control)', () => {
    renderShell({ variant: "form-back", children: <div>content</div> });
    expect(screen.getByLabelText("Назад")).toBeInTheDocument();
    expect(screen.getByLabelText("Отмена")).toBeInTheDocument();
    // form-back does NOT show the trip-settings cog.
    expect(screen.queryByLabelText("Настройки поездки")).toBeNull();
  });

  it('default variant shows the trip-switch (a real link), no cog, no back/cancel controls', () => {
    // No hrefFor here on purpose: the trip-switch must still target the trip list when the shell
    // has no per-trip link builder.
    const { container } = renderShell({
      variant: "default",
      tripName: "Greek Islands",
      currency: "EUR",
      children: <div>content</div>,
    });
    // "Сменить поездку" labels two controls (desktop rail trip-card + mobile header), BOTH now real
    // links to /trips (FE-SHELL-1: the mobile control was an inert button before).
    const switchControls = screen.getAllByLabelText("Сменить поездку");
    expect(switchControls.length).toBeGreaterThanOrEqual(1);
    for (const el of switchControls) {
      expect(el.tagName).toBe("A"); // a <Link>, not an inert <button>
      expect(el.getAttribute("href")).toBe("/trips");
    }
    expect(container.querySelector(".rail-trip")).not.toBeNull();
    // FE-SHELL-1: the inert "Настройки поездки" cog (no route) was removed.
    expect(screen.queryByLabelText("Настройки поездки")).toBeNull();
    expect(screen.queryByLabelText("Назад")).toBeNull();
    expect(screen.queryByLabelText("Отмена")).toBeNull();
  });

  it("renders title + subtitle in the desktop page-head", () => {
    const { container } = renderInTrip({
      active: "balances",
      title: "Балансы",
      subtitle: "Кто кому должен по поездке Greek Islands",
      children: <div>content</div>,
    });
    const pageHead = container.querySelector(".page-head");
    expect(pageHead).not.toBeNull();
    expect(within(pageHead as HTMLElement).getByRole("heading", { name: "Балансы" })).toBeInTheDocument();
    expect(within(pageHead as HTMLElement).getByText("Кто кому должен по поездке Greek Islands")).toBeInTheDocument();
  });
});
