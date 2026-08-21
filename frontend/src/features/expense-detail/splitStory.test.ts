// splitStory.test.ts — the «Как разделили» sentences.
//
// The load-bearing property is NEGATIVE: this module must never produce a number that did not come
// from the server. Every assertion below therefore checks that an amount is passed through
// verbatim, and the last test states the rule outright — the only numbers the story invents are
// participant counts.

import { describe, expect, it } from "vitest";

import { buildSplitStory, isZeroAmount, nameGroup, reconcileEquation } from "./splitStory";

const SIX = ["Женя", "Галя", "Толя", "Вика", "Тима", "Юля"];

describe("isZeroAmount", () => {
  it("recognises zero in every shape the wire uses", () => {
    for (const v of ["0", "0.00", "0.000", "+0.00", "-0.00", " 0.00 "]) {
      expect(isZeroAmount(v)).toBe(true);
    }
  });

  it("does not mistake a real amount for zero", () => {
    for (const v of ["0.01", "10.00", "-24.40", "100"]) {
      expect(isZeroAmount(v)).toBe(false);
    }
  });
});

describe("nameGroup", () => {
  it("names a small group, because the names are the useful fact", () => {
    expect(nameGroup(["Женя"])).toBe("Женя");
    expect(nameGroup(["Женя", "Толя"])).toBe("Женя и Толя");
    expect(nameGroup(["Женя", "Толя", "Тима"])).toBe("Женя, Толя и Тима");
  });

  it("counts a large group, because a six-name list is a sentence you skip", () => {
    expect(nameGroup(SIX)).toBe("6 человек");
    expect(nameGroup(["А", "Б", "В", "Г"])).toBe("4 человека");
  });

  it("says nothing for nobody", () => {
    expect(nameGroup([])).toBe("");
  });
});

describe("buildSplitStory", () => {
  it("tells the shared line with the SERVER per-head figure, never a division", () => {
    const [shared] = buildSplitStory({
      foodComponent: "108.00",
      alcoholComponent: "0.00",
      foodPerEater: "21.60",
      eaters: SIX.slice(0, 5),
      drinkers: [],
    });

    expect(shared.label).toBe("Общее");
    expect(shared.amount).toBe("108.00"); // verbatim
    expect(shared.who).toBe("на пятерых");
    expect(shared.perHead).toBe("21.60"); // verbatim — the engine's nominal
    expect(shared.perHeadTail).toBe("с человека");
  });

  it("tells the alcohol line by NAME when few drank, and by count when many did", () => {
    const [alcohol] = buildSplitStory({
      foodComponent: "0.00",
      alcoholComponent: "54.00",
      alcoholPerDrinker: "27.00",
      eaters: [],
      drinkers: ["Женя", "Толя"],
    });
    expect(alcohol.label).toBe("Алкоголь");
    expect(alcohol.who).toBe("Женя и Толя");
    expect(alcohol.perHead).toBe("27.00");
    expect(alcohol.perHeadTail).toBe("на пившего");

    const [manyDrank] = buildSplitStory({
      foodComponent: "0.00",
      alcoholComponent: "54.00",
      alcoholPerDrinker: "9.00",
      eaters: [],
      drinkers: SIX,
    });
    expect(manyDrank.who).toBe("6 человек");
  });

  it("tells a personal line item as «Отдельно», named after whoever ordered it", () => {
    const lines = buildSplitStory({
      foodComponent: "108.00",
      alcoholComponent: "0.00",
      foodPerEater: "21.60",
      eaters: SIX.slice(0, 5),
      drinkers: [],
      personal: [{ name: "Юля", amount: "24.40" }],
    });

    const personal = lines.find((l) => l.kind === "personal")!;
    expect(personal.label).toBe("Отдельно");
    expect(personal.who).toBe("Юля");
    expect(personal.amount).toBe("24.40");
    // A dish charged to one person has no per-head reading, and does not pretend to.
    expect(personal.perHead).toBeNull();
  });

  it("uses the dish's own name when Ф2 captured one", () => {
    const lines = buildSplitStory({
      foodComponent: "0.00",
      alcoholComponent: "0.00",
      eaters: [],
      drinkers: [],
      personal: [{ name: "Юля", amount: "24.40", title: "Лобстер" }],
    });
    expect(lines[0].who).toBe("Лобстер · Юля");
  });

  it("puts the lines in reading order: shared, personal, alcohol", () => {
    const lines = buildSplitStory({
      foodComponent: "108.00",
      alcoholComponent: "54.00",
      foodPerEater: "21.60",
      alcoholPerDrinker: "27.00",
      eaters: SIX.slice(0, 5),
      drinkers: ["Женя", "Толя"],
      personal: [{ name: "Юля", amount: "24.40" }],
    });
    expect(lines.map((l) => l.kind)).toEqual(["shared", "personal", "alcohol"]);
  });

  it("A LAYER WITH NOTHING IN IT PRODUCES NO LINE — no «Алкоголь €0.00» sentence", () => {
    const lines = buildSplitStory({
      foodComponent: "23.80",
      alcoholComponent: "0.00",
      foodPerEater: "5.95",
      eaters: SIX.slice(0, 4),
      drinkers: [],
    });
    expect(lines.map((l) => l.kind)).toEqual(["shared"]);
  });

  it("drops a layer whose members are missing, rather than saying «на никого»", () => {
    // A component with no resolved members cannot be phrased, and the engine would send no
    // per-head figure for it either.
    const lines = buildSplitStory({
      foodComponent: "50.00",
      alcoholComponent: "10.00",
      eaters: [],
      drinkers: [],
    });
    expect(lines).toEqual([]);
  });

  it("tells a line without a per-head figure when the server sent none", () => {
    // An older server (or a layer the engine declined to quote) — the sentence loses its tail, not
    // its existence, and NOTHING is computed to fill the gap.
    const [shared] = buildSplitStory({
      foodComponent: "108.00",
      alcoholComponent: "0.00",
      foodPerEater: null,
      eaters: SIX.slice(0, 5),
      drinkers: [],
    });
    expect(shared.perHead).toBeNull();
    expect(shared.perHeadTail).toBe("");
  });
});

describe("reconcileEquation", () => {
  it("restates the SERVER's components and the total they add to", () => {
    const eq = reconcileEquation({ food: "132.40", alcohol: "54.00", total: "186.40" })!;
    expect(eq.parts).toEqual(["132.40", "54.00"]);
    expect(eq.total).toBe("186.40");
  });

  it("puts the components in reading order once the personal one exists", () => {
    const eq = reconcileEquation({
      food: "108.00",
      personal: "24.40",
      alcohol: "54.00",
      total: "186.40",
      hasPersonalLines: true,
    })!;
    expect(eq.parts).toEqual(["108.00", "24.40", "54.00"]);
  });

  it("STAYS SILENT when the card shows personal items the server did not account for", () => {
    // The Ф2 seam. `food_component` on the current backend is `total − alcohol`, personal items
    // included — so adding a rendered «Отдельно €24.40» to it would print «132.40 + 24.40 + 54.00
    // = 186.40» (left side 210.80) under the words «сходится с чеком». We cannot verify the
    // arithmetic without doing it, so we do not make the claim.
    expect(
      reconcileEquation({
        food: "132.40",
        alcohol: "54.00",
        total: "186.40",
        hasPersonalLines: true,
      }),
    ).toBeNull();
  });

  it("drops a zero component instead of printing «+ €0.00»", () => {
    expect(reconcileEquation({ food: "23.80", alcohol: "0.00", total: "23.80" })).toBeNull();
  });

  it("stays silent for a single-component bill — «186.40 = 186.40» explains nothing", () => {
    expect(reconcileEquation({ food: "186.40", total: "186.40" })).toBeNull();
    expect(reconcileEquation({ total: "0.00" })).toBeNull();
  });

  it("only ever contains strings that were handed to it — it does not add anything up", () => {
    const eq = reconcileEquation({
      food: "108.00",
      personal: "24.40",
      alcohol: "54.00",
      total: "186.40",
      hasPersonalLines: true,
    })!;
    const given = new Set(["108.00", "24.40", "54.00", "186.40"]);
    for (const part of [...eq.parts, eq.total]) {
      expect(given.has(part)).toBe(true);
    }
  });

  it("is independent of the story lines — it answers how the SERVER split the bill", () => {
    // Same components, wildly different story (nobody ate, so there is no shared sentence). The
    // equation is a claim about the decomposition, not a summary of what got rendered.
    const story = buildSplitStory({
      foodComponent: "132.40",
      alcoholComponent: "54.00",
      eaters: [],
      drinkers: [],
    });
    expect(story).toEqual([]);
    expect(reconcileEquation({ food: "132.40", alcohol: "54.00", total: "186.40" })).not.toBeNull();
  });
});
