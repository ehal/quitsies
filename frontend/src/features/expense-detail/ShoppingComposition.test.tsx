// ShoppingComposition.test.tsx — «Что купили», and the one thing about it a screen reader could
// not hear.
//
// The chip strip carried its count as `aria-label` on a bare `<div>`. ARIA prohibits a name on an
// element with role `generic`, so the browsers dropped it: the section that exists to answer «за
// что эти €64.30?» announced a run of loose words with nothing saying how many or what they were.
// Naming the role — the chips ARE a list — costs no markup and no CSS, and buys the label back.

import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { ShoppingComposition } from "./ShoppingComposition";
import type { ShoppingCompositionData } from "./ShoppingComposition";

const shopping: ShoppingCompositionData = {
  list: 7,
  list_name: "Рынок",
  state: "archived",
  items: [
    { id: 1, title: "Помидоры", qty_text: "1 кг", is_alcohol: false },
    { id: 2, title: "Сыр фета", qty_text: "", is_alcohol: false },
    { id: 3, title: "Рецина", qty_text: "2 бут", is_alcohol: true },
  ],
};

function renderComposition(data: ShoppingCompositionData = shopping) {
  return render(
    <MemoryRouter>
      <ShoppingComposition shopping={data} tripId={11} />
    </MemoryRouter>,
  );
}

describe("ShoppingComposition", () => {
  it("exposes the chip strip as a NAMED list, so the count is actually announced", () => {
    renderComposition();

    // A roleless <div aria-label="3 пункта"> resolves to no accessible name at all — this query
    // is the whole point of the fix.
    const list = screen.getByRole("list", { name: "3 пункта" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  });

  it("keeps every chip's text and the alcohol tint class intact", () => {
    const { container } = renderComposition();

    const chips = screen.getAllByRole("listitem");
    expect(chips.map((c) => c.textContent)).toEqual([
      "Помидоры 1 кг",
      "Сыр фета",
      "Рецина 2 бут · алко",
    ]);
    // The role is additive: the class-based styling (and the alcohol amber) is untouched.
    expect(container.querySelectorAll(".shop-chip")).toHaveLength(3);
    expect(container.querySelectorAll(".shop-chip.is-alcohol")).toHaveLength(1);
  });

  it("renders nothing at all when the list has no rows left", () => {
    const { container } = renderComposition({ ...shopping, items: [] });
    expect(container.innerHTML).toBe("");
  });
});
