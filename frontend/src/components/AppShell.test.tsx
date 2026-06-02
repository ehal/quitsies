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

describe("AppShell", () => {
  it("renders all the nav labels (Copywriting Contract)", () => {
    renderShell({ active: "balances", children: <div>content</div> });
    // Each reading label appears in both the rail and the bottom-nav.
    expect(screen.getAllByText("Балансы").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("История").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Отчёты").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Поездки").length).toBeGreaterThanOrEqual(1);
    // brand subtitle
    expect(screen.getByText("кто кому должен")).toBeInTheDocument();
  });

  it('marks active="balances" with aria-current="page" on the Balances nav links', () => {
    renderShell({ active: "balances", children: <div>content</div> });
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
    // The rootless mobile header shows the wordmark, not a trip name.
    expect(screen.getByText("Trip Budget", { selector: ".trip-name" })).toBeInTheDocument();
  });

  it('variant="form-back" shows a back control (and a cancel control)', () => {
    renderShell({ variant: "form-back", children: <div>content</div> });
    expect(screen.getByLabelText("Назад")).toBeInTheDocument();
    expect(screen.getByLabelText("Отмена")).toBeInTheDocument();
    // form-back does NOT show the trip-settings cog.
    expect(screen.queryByLabelText("Настройки поездки")).toBeNull();
  });

  it('default variant shows the trip-switch (a real link), no cog, no back/cancel controls', () => {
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
    const { container } = renderShell({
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
