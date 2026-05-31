// Money.test.tsx — proves the Money primitive renders the design's `.cur`/`.minor` span
// structure (design/balances.html L175-177) from a server string, with the right sign glyph
// and color kind, and that aria-label is honored. Money does ZERO arithmetic — it composes
// formatParts (lib/money.ts, separately guard-tested) into spans.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Money } from "./Money";

describe("Money", () => {
  it("renders +€ / 142 / .50 for a signed credit (the balances.html hero)", () => {
    const { container } = render(
      <Money value="142.50" currency="EUR" minorUnits={2} signed kind="credit" aria-label="вам должны 142 евро 50 центов" />,
    );
    const money = container.querySelector(".money");
    expect(money).not.toBeNull();
    expect(money).toHaveClass("credit");

    const cur = container.querySelector(".money .cur");
    const minor = container.querySelector(".money .minor");
    expect(cur).toHaveTextContent("+€");
    expect(minor).toHaveTextContent(".50");
    // The integer "142" is a direct text node of .money (not inside .cur / .minor).
    expect(money?.textContent).toContain("142");
  });

  it("honors aria-label (Russian sign+magnitude)", () => {
    render(<Money value="142.50" currency="EUR" signed kind="credit" aria-label="вам должны 142 евро 50 центов" />);
    expect(screen.getByLabelText("вам должны 142 евро 50 центов")).toBeInTheDocument();
  });

  it("renders a debit with a − sign and the .debit color class", () => {
    const { container } = render(<Money value="118.00" currency="EUR" minorUnits={2} signed kind="debit" />);
    const money = container.querySelector(".money");
    expect(money).toHaveClass("debit");
    expect(container.querySelector(".money .cur")).toHaveTextContent("−€"); // U+2212 minus
    expect(container.querySelector(".money .minor")).toHaveTextContent(".00");
    expect(money?.textContent).toContain("118");
  });

  it("renders €0.00 as a calm value — no sign, no error styling (comped row is valid)", () => {
    const { container } = render(<Money value="0.00" currency="EUR" minorUnits={2} kind="settled" />);
    const money = container.querySelector(".money");
    expect(money).toHaveClass("settled");
    expect(money).not.toHaveClass("credit");
    expect(money).not.toHaveClass("debit");
    // settled + unsigned → the .cur carries only the symbol, no +/− glyph.
    expect(container.querySelector(".money .cur")).toHaveTextContent("€");
    expect(container.querySelector(".money .cur")?.textContent).not.toContain("+");
    expect(container.querySelector(".money .cur")?.textContent).not.toContain("−");
    expect(container.querySelector(".money .minor")).toHaveTextContent(".00");
    expect(money?.textContent).toContain("0");
  });

  it("applies the lg size variant class for the hero amount", () => {
    const { container } = render(<Money value="142.50" currency="EUR" minorUnits={2} variant="lg" kind="credit" signed />);
    expect(container.querySelector(".money")).toHaveClass("lg");
  });

  it("derives minor units from the currency when minorUnits is omitted (JPY → no fraction)", () => {
    const { container } = render(<Money value="1500" currency="JPY" kind="settled" />);
    // JPY has 0 minor units → there is no .minor span at all.
    expect(container.querySelector(".money .minor")).toBeNull();
    expect(container.querySelector(".money")?.textContent).toContain("1");
  });
});
