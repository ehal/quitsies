// surveyReducer.test.ts — the executable spec for the A→H expense-entry survey reducer (RED first).
//
// The reducer owns the branching-survey draft (add-expense.md "State"). It is PRESENTATION state
// only — it holds NO money and does NO money arithmetic (the only permitted arithmetic in the whole
// feature is the tally echo in tally.ts). The load-bearing, easy-to-get-wrong behaviors are:
//
//   1. INITIAL: every roster member is PRE-SELECTED (included=true — the literal EXP-02 behavior),
//      ate defaults true for the included set, alcohol=false, drank all-false, one alcohol-line
//      scaffold, and one payer row seeded to the first included member at "0.00".
//   2. BRANCH REVEAL + RENUMBER: visibleSteps(state) yields [A,B,C,D,E,F,G] for food+alcohol,
//      [A,B,C,D,G] for food-only, [A,B,G] for store/excursion; stepNumber() is the 1-based index
//      WITHIN visibleSteps (so store reads A=1,B=2,G=3 — never a hardcoded "payer = 7").
//   3. CASCADE-ON-EXCLUDE: toggling a member off sets included=false, drops them from ate/drank
//      ("не участвует"), removes them from the payer-select options, AND reassigns a payer row whose
//      member is now excluded to the first still-included member.
//   4. ALCOHOL GATE: alcohol=true (with food) reveals E/F; switching the category off food forces
//      alcohol=false and hides C–F.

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

/** Seed the initial survey state from the Greek roster (food category by default). */
function init(): SurveyState {
  return initialSurveyState(ROSTER);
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
    // Category defaults to food (the hero prefill); date/total are strings (RHF owns validation).
    expect(s.category).toBe("food");
    expect(typeof s.total).toBe("string");
  });
});

describe("surveyReducer — branch reveal + renumber (NEVER hardcode step 7 = payer)", () => {
  it("food + alcohol reveals all 7 steps A..G; payer (G) is step 7", () => {
    let s = init();
    s = surveyReducer(s, { type: "setAlcohol", on: true });
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "C", "D", "E", "F", "G"]);
    expect(stepNumber(s, "G")).toBe(7);
    expect(stepNumber(s, "A")).toBe(1);
  });

  it("food WITHOUT alcohol reveals 5 steps [A,B,C,D,G]; payer (G) is step 5 (E/F hidden)", () => {
    const s = init(); // food, alcohol off by default
    expect(s.alcohol).toBe(false);
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "C", "D", "G"]);
    expect(stepNumber(s, "G")).toBe(5);
    // E and F are not in the visible list at all → stepNumber returns 0 (not visible).
    expect(stepNumber(s, "E")).toBe(0);
    expect(stepNumber(s, "F")).toBe(0);
  });

  it("store/excursion reveals only [A,B,G]; payer (G) renumbers to 3 (C–F all hidden)", () => {
    let s = init();
    s = surveyReducer(s, { type: "setCategory", category: "store" });
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "G"]);
    expect(stepNumber(s, "G")).toBe(3);

    s = surveyReducer(s, { type: "setCategory", category: "exc" });
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "G"]);
    expect(stepNumber(s, "G")).toBe(3);
  });

  it("switching the category OFF food forces alcohol=false (hides C–F)", () => {
    let s = init();
    s = surveyReducer(s, { type: "setAlcohol", on: true });
    expect(s.alcohol).toBe(true);
    // Moving to a non-food category must force the alcohol gate off (no food → no alcohol sub-split).
    s = surveyReducer(s, { type: "setCategory", category: "store" });
    expect(s.alcohol).toBe(false);
    expect(visibleSteps(s)).toEqual<SurveyStep[]>(["A", "B", "G"]);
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
