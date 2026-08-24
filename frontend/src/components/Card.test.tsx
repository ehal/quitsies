// Card.test.tsx — the card is a SURFACE, not a navigation control.
//
// The behavioural half is small on purpose (Card is a class-list wrapper). The half that earns
// this file is the last assertion: Card must not render an anchor. It used to, behind a `link`
// prop that no screen ever passed — a bare <a> to an in-app route, which is a full document
// navigation: React torn down, the SPA booting from zero with an empty cache, and on a dead mobile
// connection the browser's own error page instead of a running app. That is the same defect five
// `Button as="a"` call sites had already shipped. Nothing called this copy, so nothing tested it
// and nothing would have caught it being called; the branch is gone, and this pins it gone.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Card } from "./Card";

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(resolve(HERE, "Card.tsx"), "utf8");

describe("Card — the surface", () => {
  it("renders a div carrying the .card class", () => {
    const { container } = render(<Card>тело</Card>);
    const el = container.firstElementChild!;
    expect(el.tagName).toBe("DIV");
    expect(el).toHaveClass("card");
    expect(el).toHaveTextContent("тело");
  });

  it("maps each helper prop to its class and keeps the caller's className", () => {
    const { container } = render(
      <Card pad padLg flat sunken className="mine">
        x
      </Card>,
    );
    expect(container.firstElementChild).toHaveClass(
      "card",
      "card-pad",
      "card-pad-lg",
      "flat",
      "sunken",
      "mine",
    );
  });

  it("forwards the rest of the DOM props", () => {
    const { container } = render(
      <Card id="stay" data-testid="stay" aria-label="Проживание">
        x
      </Card>,
    );
    const el = container.firstElementChild!;
    expect(el).toHaveAttribute("id", "stay");
    expect(el).toHaveAttribute("aria-label", "Проживание");
  });

  it("adds no class when no helper is asked for", () => {
    const { container } = render(<Card>x</Card>);
    expect(container.firstElementChild!.className).toBe("card");
  });
});

describe("Card — never a navigation control", () => {
  it("renders no anchor element, in any branch", () => {
    // A source assertion rather than a render assertion BECAUSE the defect was unreachable: the
    // branch only fired for a prop nothing passed, so no amount of rendering could have found it.
    // The needle is assembled so this comment does not match itself.
    expect(SOURCE).not.toContain("<" + "a ");
    expect(SOURCE).not.toContain("<" + "a>");
  });

  it("does not depend on a router being mounted above it", () => {
    // The two linked cards in the app (TripCard, the shopping-list card) are <Link>s wearing the
    // card classes. Card itself stays renderable anywhere — including the bare-chrome tests.
    expect(SOURCE).not.toContain("react-router");
    expect(() => render(<Card pad>вне роутера</Card>)).not.toThrow();
  });
});
