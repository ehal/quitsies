// surveyReducer.test.ts — the executable spec for the A→H expense-entry survey reducer (RED first).
//
// The reducer owns the branching-survey draft (add-expense.md "State"). It is PRESENTATION state
// only — it holds NO money and does NO money arithmetic (the only permitted arithmetic in the whole
// feature is the tally echo in tally.ts). The load-bearing, easy-to-get-wrong behaviors are:
//
//   1. INITIAL: every roster member is PRE-SELECTED (included=true — the literal EXP-02 behavior),
//      ate defaults true for the included set, alcohol=false, drank all-false, one alcohol-line
//      scaffold, and one payer row seeded to the first included member at "0.00".
//   2. BRANCH REVEAL + RENUMBER: visibleSteps(state) yields [A,B,C,D,E,F,G] for an
//      alcohol-capable category with the gate on, [A,B,C,D,G] with it off, and [A,B,G] for a
//      category that does not support alcohol; stepNumber() is the 1-based index WITHIN
//      visibleSteps (so the latter reads A=1,B=2,G=3 — never a hardcoded "payer = 7").
//      UX-10: the gate is the CHOSEN CATEGORY'S OWN `supports_alcohol` flag, not a hardcoded
//      'food' slug, so a category the trip invented branches correctly with no client vocabulary.
//   3. CASCADE-ON-EXCLUDE: toggling a member off sets included=false, drops them from ate/drank
//      ("не участвует"), removes them from the payer-select options, AND reassigns a payer row whose
//      member is now excluded to the first still-included member.
//   4. ALCOHOL GATE: alcohol=true (on an alcohol-capable category) reveals E/F; switching to a
//      category that does not support alcohol forces alcohol=false and hides C–F.

import { describe, expect, it } from "vitest";

import {
  initialSurveyState,
  stepNumber,
  surveyReducer,
  visibleSteps,
} from "./surveyReducer";
import type { SurveyMember, SurveyState, SurveyStep } from "./surveyReducer";

// The 3-couple Greek roster (payer nodes + dependents), the canonical EXP-02 economic subject.
const ROSTER: SurveyMember[] = [
  { id: 11, name: "Женя", isPayerNode: true },
  { id: 12, name: "Галя", isPayerNode: false },
  { id: 13, name: "Толя", isPayerNode: true },
  { id: 14, name: "Вика", isPayerNode: false },
  { id: 15, name: "Тимофей", isPayerNode: true },
  { id: 16, name: "Юля", isPayerNode: false },
];

const ALL_IDS = ROSTER.map((m) => m.id);

// Real server category ids — arbitrary on purpose. UX-10 removed the closed 'food'|'store'|'exc'
// slug set, so what a category MEANS to the survey is its `supports_alcohol` flag and nothing else.
const ALCOHOL_CATEGORY = { id: 7, supportsAlcohol: true }; // e.g. «Еда»
const PLAIN_CATEGORY = { id: 8, supportsAlcohol: false }; // e.g. «Магазин»
const ANOTHER_PLAIN_CATEGORY = { id: 42, supportsAlcohol: false }; // e.g. a trip-invented «Паром»

/** The pristine draft, BEFORE any category is chosen (the real mount state). */
function rawInit(): SurveyState {
  return initialSurveyState(ROSTER);
}

/** The draft with an alcohol-capable category chosen — the state most of these tests start from. */
function init(): SurveyState {
  return surveyReducer(rawInit(), {
    type: "setCategory",
    categoryId: ALCOHOL_CATEGORY.id,
    supportsAlcohol: ALCOHOL_CATEGORY.supportsAlcohol,
  });
}

describe("surveyReducer — INITIAL state (EXP-02 pre-selection)", () => {
  it("pre-selects ALL participants (included all-true) and defaults ate true for the included set", () => {
    const s = init();
    // Every roster member is included by default — the literal EXP-02 "all participants pre-selected".
    expect(ALL_IDS.every((id) => s.included[id] === true)).toBe(true);
    // Ate defaults true for the included set (the mockup's Taverna prefill — everyone ate).
    expect(ALL_IDS.every((id) => s.ate[id] === true)).toBe(true);
  });

  it("starts with alcohol OFF, every drank false, one alcohol-line scaffold, and one payer at 0.00", () => {
    const s = init();
    expect(s.alcohol).toBe(false);
    expect(ALL_IDS.every((id) => s.drank[id] === false)).toBe(true);
    // One alcohol-line scaffold (by-volume, blank) so step F is never empty when revealed.
    expect(s.alcoholLines.length).toBe(1);
    expect(s.alcoholLines[0].mode).toBe("by-volume");
    // One payer row seeded to the FIRST included member, amount "0.00" (the tally flags the remainder).
    expect(s.payers.length).toBe(1);
    expect(s.payers[0].memberId).toBe(ROSTER[0].id);
    expect(s.payers[0].amount).toBe("0.00");
    // date/total are strings (RHF owns validation).
    expect(typeof s.total).toBe("string");
  });

  it("chooses NO category until one is picked (never guesses an id)", () => {
    const s = rawInit();
    // The old reducer defaulted to a 'food' slug that the screen then resolved to a GUESSED server
    // id (the seeded 1/2/3 fallback), which filed expenses under whatever category held that id in
    // another trip. A pristine draft now simply has no category, and the screen selects the first
    // real fetched one — so an id is never invented.
    expect(s.categoryId).toBe(0);
    expect(s.categorySupportsAlcohol).toBe(false);
    // With nothing chosen, only the always-visible steps show.
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "G"]);
  });

  it("setCategory carries the id and the alcohol flag together", () => {
    const s = init();
    expect(s.categoryId).toBe(ALCOHOL_CATEGORY.id);
    expect(s.categorySupportsAlcohol).toBe(true);
  });
});

describe("surveyReducer — hydrate from a recorded expense (UX-04)", () => {
  /** The Taverna-shaped edit payload: 3 of the 4 roster members took part, 1 of them drank. */
  function hydrated(): SurveyState {
    return surveyReducer(rawInit(), {
      type: "hydrate",
      members: ROSTER,
      categoryId: ALCOHOL_CATEGORY.id,
      categorySupportsAlcohol: true,
      title: "Ужин в таверне",
      date: "2026-05-02",
      total: "186.40",
      participations: [
        { person: 11, ate: true, drank: true },
        { person: 12, ate: true, drank: false },
        { person: 13, ate: false, drank: true },
      ],
      alcoholLines: [{ mode: "by-volume", unitPrice: "18.00", qty: "3.0000" }],
      payers: [{ memberId: 11, amount: "186.40" }],
    });
  }

  it("restores the scalars and the category branch", () => {
    const s = hydrated();
    expect(s.categoryId).toBe(ALCOHOL_CATEGORY.id);
    expect(s.categorySupportsAlcohol).toBe(true);
    expect(s.title).toBe("Ужин в таверне");
    expect(s.date).toBe("2026-05-02");
    expect(s.total).toBe("186.40");
  });

  it("treats ABSENCE of a participation row as excluded", () => {
    // This is the whole hazard of hydration: initialSurveyState pre-selects EVERYONE, so seeding
    // carelessly would quietly add a person who was never on this bill (e.g. someone added to the
    // trip after it was recorded) and change who owes what on save.
    const s = hydrated();
    expect(s.included[11]).toBe(true);
    expect(s.included[12]).toBe(true);
    expect(s.included[13]).toBe(true);
    expect(s.included[14]).toBe(false);
    expect(s.included[15]).toBe(false);
    expect(s.included[16]).toBe(false);
    // ate/drank follow the rows, and an absent person is false on both — never the all-true default.
    expect(s.ate[13]).toBe(false);
    expect(s.drank[13]).toBe(true);
    expect(s.ate[14]).toBe(false);
    expect(s.drank[14]).toBe(false);
  });

  it("re-opens the alcohol branch from the stored lines and keeps their numbers verbatim", () => {
    const s = hydrated();
    // Stored lines ARE the answer to «есть алкоголь?» — the server only accepts them when the
    // category supports alcohol.
    expect(s.alcohol).toBe(true);
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "C", "D", "E", "F", "G"]);
    expect(s.alcoholLines).toHaveLength(1);
    expect(s.alcoholLines[0].mode).toBe("by-volume");
    expect(s.alcoholLines[0].unitPrice).toBe("18.00");
    expect(s.alcoholLines[0].qty).toBe("3.0000");
    // Line NAMES have no column server-side, so a hydrated line is unnamed. Nothing is lost on
    // re-save; the price and quantity — the parts that touch the money — round-trip exactly.
    expect(s.alcoholLines[0].name).toBe("");
  });

  it("keeps the RECORDED payer amounts safe from the total-mirror", () => {
    let s = hydrated();
    expect(s.payers).toEqual([{ memberId: 11, amount: "186.40" }]);
    // Without payerAmountTouched the first keystroke in the total field would silently overwrite
    // what was actually paid — the mirror exists for a FRESH form with a seeded "0.00" row.
    expect(s.payerAmountTouched).toBe(true);
    s = surveyReducer(s, { type: "setTotal", total: "180.40" });
    expect(s.payers[0].amount).toBe("186.40");
  });

  it("falls back to a blank alcohol-line scaffold when the expense had none", () => {
    const s = surveyReducer(rawInit(), {
      type: "hydrate",
      members: ROSTER,
      categoryId: PLAIN_CATEGORY.id,
      categorySupportsAlcohol: false,
      title: "",
      date: "2026-05-01",
      total: "23.80",
      participations: [{ person: 11, ate: true, drank: false }],
      alcoholLines: [],
      payers: [{ memberId: 11, amount: "23.80" }],
    });
    expect(s.alcohol).toBe(false);
    // Step F is hidden, but the >=1-line invariant still holds so revealing it is never empty.
    expect(s.alcoholLines).toHaveLength(1);
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "G"]);
  });
});

describe("surveyReducer — branch reveal + renumber (NEVER hardcode step 7 = payer)", () => {
  it("an alcohol-capable category + the gate on reveals all 7 steps A..G; payer (G) is step 7", () => {
    let s = init();
    s = surveyReducer(s, { type: "setAlcohol", on: true });
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "C", "D", "E", "F", "G"]);
    expect(stepNumber(s, "G")).toBe(7);
    expect(stepNumber(s, "A")).toBe(1);
  });

  it("an alcohol-capable category with the gate OFF reveals [A,B,C,D,G]; payer (G) is step 5", () => {
    const s = init(); // alcohol-capable, gate off by default
    expect(s.alcohol).toBe(false);
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "C", "D", "G"]);
    expect(stepNumber(s, "G")).toBe(5);
    // E and F are not in the visible list at all → stepNumber returns 0 (not visible).
    expect(stepNumber(s, "E")).toBe(0);
    expect(stepNumber(s, "F")).toBe(0);
  });

  it("a category without alcohol reveals only [A,B,G]; payer (G) renumbers to 3 (C–F hidden)", () => {
    let s = init();
    s = surveyReducer(s, {
      type: "setCategory",
      categoryId: PLAIN_CATEGORY.id,
      supportsAlcohol: false,
    });
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "G"]);
    expect(stepNumber(s, "G")).toBe(3);

    // A category the TRIP invented behaves identically — the branch keys on the flag, not the name.
    s = surveyReducer(s, {
      type: "setCategory",
      categoryId: ANOTHER_PLAIN_CATEGORY.id,
      supportsAlcohol: false,
    });
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "G"]);
    expect(stepNumber(s, "G")).toBe(3);
  });

  it("switching to a category that does not support alcohol forces alcohol=false (hides C–F)", () => {
    let s = init();
    s = surveyReducer(s, { type: "setAlcohol", on: true });
    expect(s.alcohol).toBe(true);
    // Otherwise a half-filled alcohol section survives the switch, invisible, and gets submitted.
    s = surveyReducer(s, {
      type: "setCategory",
      categoryId: PLAIN_CATEGORY.id,
      supportsAlcohol: false,
    });
    expect(s.alcohol).toBe(false);
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "G"]);
  });

  it("switching BACK to an alcohol-capable category leaves the gate off, not silently on", () => {
    let s = init();
    s = surveyReducer(s, { type: "setAlcohol", on: true });
    s = surveyReducer(s, {
      type: "setCategory",
      categoryId: PLAIN_CATEGORY.id,
      supportsAlcohol: false,
    });
    s = surveyReducer(s, {
      type: "setCategory",
      categoryId: ALCOHOL_CATEGORY.id,
      supportsAlcohol: true,
    });
    // The gate is a per-bill answer, not a category property — re-revealing step D with «Да»
    // already selected would submit an alcohol split nobody asked for on this bill.
    expect(s.alcohol).toBe(false);
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "C", "D", "G"]);
  });
});

describe("surveyReducer — alcohol gate (D) reveals/hides E + F", () => {
  it("toggling alcohol on then off reveals then hides the drinker + lines steps", () => {
    let s = init();
    expect(visibleSteps(s)).not.toContain("E");
    s = surveyReducer(s, { type: "setAlcohol", on: true });
    expect(visibleSteps(s)).toContain("E");
    expect(visibleSteps(s)).toContain("F");
    s = surveyReducer(s, { type: "setAlcohol", on: false });
    expect(visibleSteps(s)).not.toContain("E");
    expect(visibleSteps(s)).not.toContain("F");
  });

  it("toggling a drank switch flips only that member's drank flag (independent of ate)", () => {
    let s = init();
    s = surveyReducer(s, { type: "setAlcohol", on: true });
    s = surveyReducer(s, { type: "toggleDrank", memberId: 13 });
    expect(s.drank[13]).toBe(true);
    // Ate is an INDEPENDENT layer — drinking does not couple to eating.
    expect(s.ate[13]).toBe(true);
    s = surveyReducer(s, { type: "toggleAte", memberId: 13 });
    expect(s.ate[13]).toBe(false);
    expect(s.drank[13]).toBe(true); // unchanged by the ate toggle
  });
});

describe("surveyReducer — cascade on exclude (the EXP-02 per-individual exclusion)", () => {
  it("excluding a member drops them from ate/drank and marks them not-included", () => {
    let s = init();
    s = surveyReducer(s, { type: "setAlcohol", on: true });
    s = surveyReducer(s, { type: "toggleDrank", memberId: 14 }); // Вика drank
    expect(s.drank[14]).toBe(true);

    s = surveyReducer(s, { type: "toggleIncluded", memberId: 14 }); // exclude Вика
    expect(s.included[14]).toBe(false);
    // Excluded → dropped from BOTH ate and drank ("не участвует"), never silently kept on.
    expect(s.ate[14]).toBe(false);
    expect(s.drank[14]).toBe(false);
  });

  it("removes an excluded member from the payer-select options (the included set)", () => {
    let s = init();
    // The payer-select options are derived from the still-included members (Вика(14) starts in).
    expect(ALL_IDS.filter((id) => s.included[id])).toContain(14);
    s = surveyReducer(s, { type: "toggleIncluded", memberId: 14 });
    const included = ALL_IDS.filter((id) => s.included[id]);
    expect(included).not.toContain(14);
  });

  it("reassigns a payer row whose member is now excluded to the first still-included member", () => {
    let s = init();
    // Point the single payer row at Толя(13), then exclude Толя.
    s = surveyReducer(s, { type: "setPayerMember", index: 0, memberId: 13 });
    expect(s.payers[0].memberId).toBe(13);

    s = surveyReducer(s, { type: "toggleIncluded", memberId: 13 });
    expect(s.included[13]).toBe(false);
    // The payer row must be reassigned to the FIRST still-included member (never left pointing at
    // an excluded person — that would emit a payment for a non-participant).
    const firstIncluded = ALL_IDS.find((id) => s.included[id]);
    expect(s.payers[0].memberId).toBe(firstIncluded);
    expect(s.payers[0].memberId).not.toBe(13);
  });

  it("re-including a member restores them to the ate set and back into the payer options", () => {
    let s = init();
    s = surveyReducer(s, { type: "toggleIncluded", memberId: 12 }); // exclude Галя
    expect(s.included[12]).toBe(false);
    expect(s.ate[12]).toBe(false);
    s = surveyReducer(s, { type: "toggleIncluded", memberId: 12 }); // re-include
    expect(s.included[12]).toBe(true);
    // Re-including defaults the member back into the eater set (a returning participant ate).
    expect(s.ate[12]).toBe(true);
  });
});

describe("surveyReducer — payer + alcohol-line repeaters", () => {
  it("addPayer appends a row at 0.00 (so the tally flags the remaining amount)", () => {
    let s = init();
    s = surveyReducer(s, { type: "addPayer" });
    expect(s.payers.length).toBe(2);
    expect(s.payers[1].amount).toBe("0.00");
    // The added row targets a still-included member (a valid payer choice).
    expect(s.included[s.payers[1].memberId]).toBe(true);
  });

  it("removePayer keeps at least one row (never zero payers)", () => {
    let s = init();
    s = surveyReducer(s, { type: "removePayer", index: 0 });
    // The last payer row is protected — removing it is a no-op (a bill always has ≥1 payer).
    expect(s.payers.length).toBe(1);
  });

  it("setPayerAmount stores the typed STRING verbatim (no parse, no rounding)", () => {
    let s = init();
    s = surveyReducer(s, { type: "setPayerAmount", index: 0, amount: "186.40" });
    expect(s.payers[0].amount).toBe("186.40");
  });

  it("addAlcoholLine / removeAlcoholLine repeats lines but keeps ≥1", () => {
    let s = init();
    s = surveyReducer(s, { type: "addAlcoholLine" });
    expect(s.alcoholLines.length).toBe(2);
    s = surveyReducer(s, { type: "removeAlcoholLine", id: s.alcoholLines[1].id });
    expect(s.alcoholLines.length).toBe(1);
    s = surveyReducer(s, { type: "removeAlcoholLine", id: s.alcoholLines[0].id });
    expect(s.alcoholLines.length).toBe(1); // last line protected
  });

  it("setAlcoholLineMode swaps by-volume ↔ by-item without touching other line fields", () => {
    let s = init();
    const id = s.alcoholLines[0].id;
    s = surveyReducer(s, { type: "setAlcoholLineField", id, field: "name", value: "Графин узо" });
    s = surveyReducer(s, { type: "setAlcoholLineField", id, field: "unitPrice", value: "18.00" });
    s = surveyReducer(s, { type: "setAlcoholLineMode", id, mode: "by-item" });
    expect(s.alcoholLines[0].mode).toBe("by-item");
    expect(s.alcoholLines[0].name).toBe("Графин узо"); // preserved across the mode swap
    expect(s.alcoholLines[0].unitPrice).toBe("18.00");
  });
});

// --------------------------------------------------------------------------- //
// FE-ADD-EXPENSE-PAYER-MIRROR — the typed total mirrors into the sole payer row  //
// --------------------------------------------------------------------------- //
describe("payer-amount mirror", () => {
  it("mirrors the typed total into the single payer row", () => {
    // Before this, the sole payer row stayed at "0.00" while the total was typed, so the tally
    // flagged the whole bill outstanding and submit stayed blocked until the SAME number was
    // entered a second time — on every single expense.
    const s = surveyReducer(initialSurveyState(ROSTER), { type: "setTotal", total: "120.00" });

    expect(s.total).toBe("120.00");
    expect(s.payers).toHaveLength(1);
    expect(s.payers[0].amount).toBe("120.00");
  });

  it("keeps mirroring while the user is still typing", () => {
    let s = initialSurveyState(ROSTER);
    for (const keystroke of ["1", "12", "120", "120.", "120.5"]) {
      s = surveyReducer(s, { type: "setTotal", total: keystroke });
      expect(s.payers[0].amount).toBe(keystroke);
    }
  });

  it("STOPS mirroring once the user edits the payer amount", () => {
    let s = initialSurveyState(ROSTER);
    s = surveyReducer(s, { type: "setTotal", total: "100.00" });
    s = surveyReducer(s, { type: "setPayerAmount", index: 0, amount: "40.00" });
    s = surveyReducer(s, { type: "setTotal", total: "200.00" });

    // The amount on screen is the user's own — overwriting it would be worse than double entry.
    expect(s.payers[0].amount).toBe("40.00");
    expect(s.total).toBe("200.00");
  });

  it("never touches a multi-payer split", () => {
    let s = initialSurveyState(ROSTER);
    s = surveyReducer(s, { type: "setTotal", total: "100.00" });
    s = surveyReducer(s, { type: "addPayer" });
    s = surveyReducer(s, { type: "setTotal", total: "150.00" });

    expect(s.payers).toHaveLength(2);
    expect(s.payers[0].amount).toBe("100.00"); // the pre-split mirror, left alone
    expect(s.payers[1].amount).toBe("0.00");
  });

  it("does not re-arm the mirror after dropping back to one payer row", () => {
    let s = initialSurveyState(ROSTER);
    s = surveyReducer(s, { type: "addPayer" });
    s = surveyReducer(s, { type: "removePayer", index: 1 });
    s = surveyReducer(s, { type: "setTotal", total: "77.00" });

    expect(s.payers).toHaveLength(1);
    expect(s.payers[0].amount).toBe("0.00");
  });
});

// --------------------------------------------------------------------------- //
// MEMBER-02 — the claimed participant is the default payer                     //
// --------------------------------------------------------------------------- //
describe("default payer", () => {
  it("seeds the payer row to the participant the viewer claimed", () => {
    const target = ROSTER[2].id;
    expect(initialSurveyState(ROSTER, target).payers[0].memberId).toBe(target);
  });

  it("falls back to the first roster member when nobody is claimed", () => {
    expect(initialSurveyState(ROSTER).payers[0].memberId).toBe(ROSTER[0].id);
  });

  it("ignores a viewer id that is not in this trip's roster", () => {
    expect(initialSurveyState(ROSTER, 99999).payers[0].memberId).toBe(ROSTER[0].id);
  });
});
