// toPayload.test.ts — the executable spec for the survey-state → REAL composite body transform
// (RED first). This is the single highest-divergence point in the whole SPA: the design's survey
// shape (separate ate/drank sets, `mode:'by-volume'|'by-item'`, `payers[].memberId`) must become the
// REAL ExpenseWriteSerializer body (05-RESEARCH §"Pattern 5"; api/expenses.ts ExpenseWriteBody):
//
//   { trip, category, date, total,
//     participations: [{ person, ate, drank }],   // ONE row per INCLUDED person (merged ate+drank)
//     alcohol: [{ kind: "volume"|"item", unit_price, qty }],  // "by-volume" → "volume"; snake_case
//     payments: [{ payer, amount }] }              // design payers[].memberId → payments[].payer
//
// Invariants asserted here (each a real divergence the transform MUST get right):
//   - money/qty are STRINGS (never numbers — the banned float-over-the-wire antipattern).
//   - an INCLUDED member who neither ate nor drank is STILL a participation row {ate:false,drank:false}.
//   - EXCLUDED members produce NO participation row and NO payment row.
//   - `trip` lives in the BODY (not the URL).
//   - NO `receiptId` / `participants` / `mode` / `memberId` keys ever appear.

import { describe, expect, it } from "vitest";

import { initialSurveyState, surveyReducer } from "./surveyReducer";
import type { SurveyMember, SurveyState } from "./surveyReducer";
import { toPayload } from "./toPayload";

const ROSTER: SurveyMember[] = [
  { id: 11, name: "Женя", isPayerNode: true },
  { id: 12, name: "Галя", isPayerNode: false },
  { id: 13, name: "Толя", isPayerNode: true },
];

const TRIP_ID = 1;
const FOOD_CATEGORY = 7; // an arbitrary real category id (server-assigned; not the design slug)

/** A food+alcohol state: 3 included, Толя didn't eat or drink, one by-volume + one by-item line. */
function foodAlcoholState(): SurveyState {
  let s = initialSurveyState(ROSTER);
  s = surveyReducer(s, { type: "setCategoryId", categoryId: FOOD_CATEGORY });
  s = surveyReducer(s, { type: "setDate", date: "2026-05-02" });
  s = surveyReducer(s, { type: "setTotal", total: "186.40" });
  s = surveyReducer(s, { type: "setAlcohol", on: true });
  // Женя + Галя drank; Толя neither ate nor drank (but is still an included participation row).
  s = surveyReducer(s, { type: "toggleDrank", memberId: 11 });
  s = surveyReducer(s, { type: "toggleDrank", memberId: 12 });
  s = surveyReducer(s, { type: "toggleAte", memberId: 13 }); // Толя off ate (default was true)
  // Alcohol lines: a by-volume carafe + a by-item beer.
  const firstId = s.alcoholLines[0].id;
  s = surveyReducer(s, { type: "setAlcoholLineMode", id: firstId, mode: "by-volume" });
  s = surveyReducer(s, { type: "setAlcoholLineField", id: firstId, field: "name", value: "Графин узо" });
  s = surveyReducer(s, { type: "setAlcoholLineField", id: firstId, field: "unitPrice", value: "18.00" });
  s = surveyReducer(s, { type: "setAlcoholLineField", id: firstId, field: "qty", value: "1.0" });
  s = surveyReducer(s, { type: "addAlcoholLine" });
  const secondId = s.alcoholLines[1].id;
  s = surveyReducer(s, { type: "setAlcoholLineMode", id: secondId, mode: "by-item" });
  s = surveyReducer(s, { type: "setAlcoholLineField", id: secondId, field: "unitPrice", value: "6.00" });
  s = surveyReducer(s, { type: "setAlcoholLineField", id: secondId, field: "qty", value: "6" });
  // Single payer: Женя pays the whole bill.
  s = surveyReducer(s, { type: "setPayerMember", index: 0, memberId: 11 });
  s = surveyReducer(s, { type: "setPayerAmount", index: 0, amount: "186.40" });
  return s;
}

describe("toPayload — the REAL composite body shape (highest-divergence transform)", () => {
  it("emits {trip, category, date, total, participations, alcohol, payments} with trip in the body", () => {
    const body = toPayload(foodAlcoholState(), TRIP_ID);
    expect(body.trip).toBe(TRIP_ID); // trip lives in the BODY, not the URL
    expect(body.category).toBe(FOOD_CATEGORY);
    expect(body.date).toBe("2026-05-02");
    expect(body.total).toBe("186.40");
    // The real top-level keys (NOT the design's participants/ate/drank/payers). `title` (UX-08)
    // is always emitted — "" for an unnamed bill — so the server never has to distinguish
    // "omitted" from "cleared" on an edit.
    expect(Object.keys(body).sort()).toEqual(
      ["alcohol", "category", "date", "participations", "payments", "title", "total", "trip"].sort(),
    );
  });

  it("merges ate+drank into ONE participation row per included member (incl. an ate:false/drank:false row)", () => {
    const body = toPayload(foodAlcoholState(), TRIP_ID);
    // One row per included member (3 included).
    expect(body.participations.length).toBe(3);
    const byPerson = new Map(body.participations.map((p) => [p.person, p]));
    // Женя ate (default) + drank.
    expect(byPerson.get(11)).toEqual({ person: 11, ate: true, drank: true });
    // Галя ate (default) + drank.
    expect(byPerson.get(12)).toEqual({ person: 12, ate: true, drank: true });
    // Толя is INCLUDED but neither ate nor drank — STILL a participation row {ate:false,drank:false}.
    expect(byPerson.get(13)).toEqual({ person: 13, ate: false, drank: false });
  });

  it("maps alcohol mode 'by-volume' → kind 'volume' and 'by-item' → kind 'item' (snake_case unit_price)", () => {
    const body = toPayload(foodAlcoholState(), TRIP_ID);
    expect(body.alcohol.length).toBe(2);
    const [vol, item] = body.alcohol;
    expect(vol.kind).toBe("volume"); // 'by-volume' → 'volume'
    expect(vol.unit_price).toBe("18.00"); // snake_case key, money STRING
    expect(vol.qty).toBe("1.0");
    expect(item.kind).toBe("item"); // 'by-item' → 'item'
    expect(item.unit_price).toBe("6.00");
    expect(item.qty).toBe("6");
  });

  it("maps payers[].memberId → payments[].payer with money as a STRING", () => {
    const body = toPayload(foodAlcoholState(), TRIP_ID);
    expect(body.payments).toEqual([{ payer: 11, amount: "186.40" }]);
    expect(typeof body.payments[0].amount).toBe("string");
  });

  it("money/qty are strings everywhere and there is NO receiptId / design key", () => {
    const json = JSON.stringify(toPayload(foodAlcoholState(), TRIP_ID));
    // No receipt attachment key (out of scope here — receipts are a separate endpoint).
    expect(json).not.toMatch(/receiptId|receipt_id/);
    // None of the DESIGN-shaped keys leak through.
    expect(json).not.toMatch(/"participants"|"memberId"|"mode"|"unitPrice"|"by-volume"|"by-item"/);
    // No money serialized as a bare JSON number (e.g. "total":186.4) — strings only.
    expect(json).not.toMatch(/"(total|amount|unit_price|qty)":\s*-?\d/);
  });
});

describe("toPayload — excluded members produce no rows", () => {
  it("an excluded member is absent from BOTH participations and payments", () => {
    let s = foodAlcoholState();
    s = surveyReducer(s, { type: "toggleIncluded", memberId: 13 }); // exclude Толя
    const body = toPayload(s, TRIP_ID);
    const persons = body.participations.map((p) => p.person);
    expect(persons).not.toContain(13);
    expect(persons.sort()).toEqual([11, 12]);
    // And no payment row references the excluded member.
    expect(body.payments.every((p) => p.payer !== 13)).toBe(true);
  });
});

describe("toPayload — store/excursion (no food/alcohol branch)", () => {
  it("a store expense emits an empty alcohol array and every included member shares (ate:true, drank:false)", () => {
    let s = initialSurveyState(ROSTER);
    s = surveyReducer(s, { type: "setCategoryId", categoryId: 8 });
    s = surveyReducer(s, { type: "setCategory", category: "store" });
    s = surveyReducer(s, { type: "setDate", date: "2026-05-01" });
    s = surveyReducer(s, { type: "setTotal", total: "23.80" });
    s = surveyReducer(s, { type: "setPayerAmount", index: 0, amount: "23.80" });
    const body = toPayload(s, TRIP_ID);
    expect(body.alcohol).toEqual([]); // no alcohol lines submitted for a store run
    // Store has no «кто ел» question — every INCLUDED member shares the bill, so ate:true / drank:false.
    // The domain splits the whole non-alcohol total over the eater set, so ate:false for all would be
    // rejected server-side with FOOD_REQUIRES_EATER (the real 400 this guards against).
    expect(body.participations.every((p) => p.ate === true && p.drank === false)).toBe(true);
    expect(body.participations.length).toBe(3);
  });
});
