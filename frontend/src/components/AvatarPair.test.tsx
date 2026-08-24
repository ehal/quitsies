// AvatarPair.test.tsx — the payer duet and the sentence under it.
//
// The sentence is the interesting half. Russian needs the accusative here («за себя и Галю»), and a
// display name is arbitrary user input — so the rule inflects only what it can inflect honestly and
// leaves everything else alone. That restraint is the test: a mangled name is worse than an
// ungrammatical one, which is the same lesson «должен Аня» taught the debt row.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AvatarPair, headCount, settlesForLabel } from "./AvatarPair";

describe("settlesForLabel", () => {
  it("says «за себя» when nobody settles through this wallet", () => {
    expect(settlesForLabel([])).toBe("за себя");
  });

  it("inflects a feminine -я / -а name into the accusative", () => {
    expect(settlesForLabel(["Галя"])).toBe("за себя и Галю");
    expect(settlesForLabel(["Вика"])).toBe("за себя и Вику");
    expect(settlesForLabel(["Юля"])).toBe("за себя и Юлю");
  });

  it("lists several dependents with a comma and a final «и»", () => {
    expect(settlesForLabel(["Галя", "Вика"])).toBe("за себя, Галю и Вику");
    expect(settlesForLabel(["Галя", "Вика", "Юля"])).toBe("за себя, Галю, Вику и Юлю");
  });

  it("leaves a name it cannot inflect honestly in the nominative", () => {
    // No rule turns «Тимофей» or a transliterated «Alex» into an accusative that is right more
    // often than it is wrong, so it is not guessed at.
    expect(settlesForLabel(["Тимофей"])).toBe("за себя и Тимофей");
    expect(settlesForLabel(["Alex"])).toBe("за себя и Alex");
  });
});

describe("headCount", () => {
  it("agrees the noun with the number", () => {
    expect(headCount(1)).toBe("1 человек");
    expect(headCount(2)).toBe("2 человека");
    expect(headCount(6)).toBe("6 человек");
  });
});

describe("AvatarPair", () => {
  it("names everyone in the stack once, as a single labelled image", () => {
    render(<AvatarPair payerName="Женя" payerId={11} dependents={[{ id: 12, name: "Галя" }]} />);
    expect(screen.getByRole("img", { name: "Женя, Галя" })).toBeInTheDocument();
  });

  it("marks the wallet owner with the payer ring and puts them first", () => {
    const { container } = render(<AvatarPair payerName="Женя" payerId={11} dependents={[{ id: 12, name: "Галя" }]} />);
    const discs = container.querySelectorAll(".avatar");
    expect(discs.length).toBe(2);
    expect(discs[0].className).toContain("payer");
    expect(discs[1].className).not.toContain("payer");
  });

  it("collapses a crowded wallet into a «+N» counter rather than shrinking the row", () => {
    const { container } = render(
      <AvatarPair
        payerName="Женя"
        payerId={11}
        dependents={[
          { id: 12, name: "Галя" },
          { id: 14, name: "Вика" },
          { id: 16, name: "Юля" },
          { id: 18, name: "Ася" },
        ]}
      />,
    );
    // payer + 2 dependents + the counter
    expect(container.querySelectorAll(".avatar").length).toBe(4);
    expect(container.querySelector(".avatar-more")?.textContent).toBe("+2");
    // The accessible name still names everybody — the collapse is visual only.
    expect(screen.getByRole("img", { name: "Женя, Галя, Вика, Юля, Ася" })).toBeInTheDocument();
  });

  it("gives every disc its duet, which is the whole reason ids are threaded through", () => {
    // Ф1 keys the colour on hash(personId) % 8. Passing only names — which is what this component
    // did on its own branch, before Ф1 landed — leaves every wallet pair grey on балансы, the
    // card and отчёты: a colour meant for scanning, rendered as no colour at all.
    const { container } = render(
      <AvatarPair payerName="Женя" payerId={11} dependents={[{ id: 12, name: "Галя" }]} />,
    );
    const discs = Array.from(container.querySelectorAll(".avatar"));
    for (const disc of discs) {
      expect(disc.className).toContain("duet");
      expect(disc.className).toMatch(/duet-[1-8]/);
    }
    // Two different people land on two different classes here (11 and 12 do not collide).
    expect(discs[0].className).not.toBe(discs[1].className);
  });

  it("stays neutral for a placeholder pair with no ids — a colour would be a lie", () => {
    const { container } = render(<AvatarPair payerName="Черновик" dependents={[{ name: "?" }]} />);
    for (const disc of Array.from(container.querySelectorAll(".avatar"))) {
      expect(disc.className).not.toContain("duet");
    }
  });

  it("draws a lone self-settling payer as one ringed disc", () => {
    const { container } = render(<AvatarPair payerName="Толя" />);
    expect(container.querySelectorAll(".avatar").length).toBe(1);
    expect(container.querySelector(".avatar-more")).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// The «+N» counter is a disc in the row, so it is a disc of the ROW's size.     //
// --------------------------------------------------------------------------- //
describe("AvatarPair — the counter is sized like the stack it closes", () => {
  it("gives «+N» the same size class as the avatars beside it", () => {
    // `.avatar` alone means --avatar-size: 38px (design-system.css). In a size="sm" row every real
    // disc is 30px, so a counter built by hand — «avatar avatar-more», no size class — came out
    // 38px: taller than its own row, spilling above and below the line, with the -5px overlap that
    // was MEASURED for 30px discs applied to it anyway. Invisible on a trip of couples (one
    // dependent per wallet, so `hidden` is always 0) and unmissable on the 7/8/9-person trips the
    // config is explicitly built for.
    const { container } = render(
      <AvatarPair
        size="sm"
        payerName="Отец"
        payerId={11}
        dependents={[
          { id: 12, name: "Мать" },
          { id: 14, name: "Сын" },
          { id: 16, name: "Дочь" },
        ]}
      />,
    );
    const more = container.querySelector(".avatar-more");
    expect(more?.textContent).toBe("+1");
    expect(more?.className.split(" ")).toContain("sm");
  });

  it("adds no size class when the stack has none (the 38px default is then correct)", () => {
    const { container } = render(
      <AvatarPair
        payerName="Отец"
        payerId={11}
        dependents={[
          { id: 12, name: "Мать" },
          { id: 14, name: "Сын" },
          { id: 16, name: "Дочь" },
        ]}
      />,
    );
    const more = container.querySelector(".avatar-more");
    expect(more?.className).toBe("avatar avatar-more");
  });
});
