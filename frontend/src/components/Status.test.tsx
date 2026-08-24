// Status.test.tsx — the pill's accessible name.
//
// The reports screen hangs the ONLY statement of direction («в плюсе» / «в минусе») on this
// component, and it used to hang it as `aria-label` on a bare `<span>`. ARIA forbids that (role
// `generic` takes no label), so the browsers dropped it and the pill announced a bare amount whose
// sign is a `+`/`−` glyph — punctuation a screen reader may skip entirely. These tests pin the
// replacement: the label is real text in the tree, and everything else about the pill is unchanged.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Status } from "./Status";

describe("Status", () => {
  it("renders an `aria-label` as real (hidden) text inside the pill, not as an ARIA attribute", () => {
    const { container } = render(
      <Status kind="credit" className="rep-pill" aria-label="в плюсе">
        +€142,50
      </Status>,
    );

    const pill = container.querySelector(".status") as HTMLElement;
    expect(pill).toBeInTheDocument();
    // The label is NOT an aria-label on a roleless span — that is the bug being fixed.
    expect(pill.getAttribute("aria-label")).toBeNull();
    // It IS in the text, before the amount, so the row reads «в плюсе +€142,50».
    expect(pill.textContent).toBe("в плюсе+€142,50");
    expect(screen.getByText("в плюсе")).toBeInTheDocument();
  });

  it("hides that text visually — geometry only, so the pill looks identical", () => {
    const { container } = render(
      <Status kind="debit" aria-label="в минусе">
        −€40,00
      </Status>,
    );

    const label = screen.getByText("в минусе");
    expect(label.style.position).toBe("absolute");
    expect(label.style.clipPath).toBe("inset(50%)");
    expect(container.querySelector(".status.debit")).toBeInTheDocument();
  });

  it("adds nothing when no label is passed (the BookingPanel pills speak for themselves)", () => {
    const { container } = render(<Status kind="settled">Оплачено</Status>);

    const pill = container.querySelector(".status.settled") as HTMLElement;
    expect(pill.textContent).toBe("Оплачено");
    expect(pill.querySelectorAll("span")).toHaveLength(0);
  });

  it("still composes kind + className and renders the optional leading glyph", () => {
    const { container } = render(
      <Status kind="credit" icon="check" className="rep-pill">
        Готово
      </Status>,
    );

    const pill = container.querySelector(".status") as HTMLElement;
    expect(pill.className).toBe("status credit rep-pill");
    expect(pill.querySelector("svg.ico")).toBeInTheDocument();
  });
});
