// createTripReducer.test.ts — the executable spec for the create-trip draft reducer (RED first).
//
// The reducer owns the guided-setup draft: {name, currency, participants:[{tempId, display_name,
// settledByIndex|null}]}. settledByIndex is an INDEX into the participants array (the REAL
// POST /api/trips/setup/ contract — settled_by_index, NOT a person id), so the load-bearing,
// easy-to-get-wrong invariants are about index hygiene as the list mutates:
//
//   - settledByIndex is null for a payer node (self-settling) and never equals the participant's OWN
//     index (self-settling is null, never a self-pointer).
//   - removing a participant SHIFTS indices: any settledByIndex > removed decrements by 1; anyone who
//     pointed AT the removed participant reverts to null (self-settling) — never left dangling/out of
//     range (the dangling-index reconciliation).
//   - payerGrouping(draft) derives the structural payer→dependents grouping (names only, NO money).
//   - toPayload(draft) emits EXACTLY {name, currency, participants:[{display_name, settled_by_index?}]}
//     — no tempId, no settledByIndex camelCase, no user/from/to/invite phantom keys.

import { describe, expect, it } from "vitest";

import {
  createTripReducer,
  initialCreateTripState,
  payerGrouping,
  toPayload,
} from "./createTripReducer";
import type { CreateTripState } from "./createTripReducer";

/** Build a deterministic draft with named participants and explicit overlay indices. */
function draftWith(
  participants: { display_name: string; settledByIndex: number | null }[],
  name = "Greek Islands",
  currency = "EUR",
): CreateTripState {
  return {
    name,
    currency,
    participants: participants.map((p, i) => ({
      tempId: `t${i}`,
      display_name: p.display_name,
      settledByIndex: p.settledByIndex,
    })),
  };
}

describe("createTripReducer — initial state", () => {
  it("defaults to a blank draft with a few empty self-settling participant rows", () => {
    const s = initialCreateTripState();
    expect(s.name).toBe("");
    expect(s.currency).toBe("EUR");
    expect(s.participants.length).toBeGreaterThanOrEqual(2);
    // Every default row is self-settling (null) and has a unique tempId.
    expect(s.participants.every((p) => p.settledByIndex === null)).toBe(true);
    expect(new Set(s.participants.map((p) => p.tempId)).size).toBe(s.participants.length);
  });
});

describe("createTripReducer — field actions", () => {
  it("setName / setCurrency update the scalar fields", () => {
    let s = initialCreateTripState();
    s = createTripReducer(s, { type: "setName", name: "Тбилиси" });
    s = createTripReducer(s, { type: "setCurrency", currency: "GEL" });
    expect(s.name).toBe("Тбилиси");
    expect(s.currency).toBe("GEL");
  });

  it("setParticipantName updates one row's display_name (and others' options stay live)", () => {
    let s = draftWith([
      { display_name: "Женя", settledByIndex: null },
      { display_name: "", settledByIndex: 0 },
    ]);
    s = createTripReducer(s, { type: "setParticipantName", index: 1, name: "Галя" });
    expect(s.participants[1].display_name).toBe("Галя");
    // Галя still rolls up to Женя (index 0) — renaming doesn't disturb the overlay.
    expect(s.participants[1].settledByIndex).toBe(0);
  });
});

describe("createTripReducer — add / remove participants", () => {
  it("addParticipant appends a blank self-settling row with a fresh tempId", () => {
    let s = draftWith([{ display_name: "Женя", settledByIndex: null }]);
    const beforeIds = new Set(s.participants.map((p) => p.tempId));
    s = createTripReducer(s, { type: "addParticipant" });
    expect(s.participants.length).toBe(2);
    expect(s.participants[1].display_name).toBe("");
    expect(s.participants[1].settledByIndex).toBe(null);
    expect(beforeIds.has(s.participants[1].tempId)).toBe(false); // unique new id
  });

  it("setParticipantPayer points a row at a payer index (never its own index)", () => {
    let s = draftWith([
      { display_name: "Женя", settledByIndex: null },
      { display_name: "Галя", settledByIndex: null },
    ]);
    s = createTripReducer(s, { type: "setParticipantPayer", index: 1, settledByIndex: 0 });
    expect(s.participants[1].settledByIndex).toBe(0);

    // A self-pointer is rejected — self-settling is represented as null, not own-index.
    s = createTripReducer(s, { type: "setParticipantPayer", index: 1, settledByIndex: 1 });
    expect(s.participants[1].settledByIndex).toBe(null);
  });

  it("removing a referenced payer reverts its dependents to self-settling (no dangling index)", () => {
    // Женя(0, payer) ← Галя(1→0); remove Женя (index 0). Галя must revert to null, not point out of range.
    let s = draftWith([
      { display_name: "Женя", settledByIndex: null },
      { display_name: "Галя", settledByIndex: 0 },
    ]);
    s = createTripReducer(s, { type: "removeParticipant", index: 0 });

    expect(s.participants.map((p) => p.display_name)).toEqual(["Галя"]);
    // Галя pointed at the removed payer → reverts to self-settling (null), never a stale/out-of-range index.
    expect(s.participants[0].settledByIndex).toBe(null);
  });

  it("removing an EARLIER participant shifts higher settledByIndex values down by one", () => {
    // 0:Женя(payer)  1:Толя(payer)  2:Вика(→1 Толя). Remove index 0 (Женя).
    // After removal: 0:Толя 1:Вика — Вика must now point at index 0 (Толя shifted 1→0), still correct.
    let s = draftWith([
      { display_name: "Женя", settledByIndex: null },
      { display_name: "Толя", settledByIndex: null },
      { display_name: "Вика", settledByIndex: 1 },
    ]);
    s = createTripReducer(s, { type: "removeParticipant", index: 0 });

    expect(s.participants.map((p) => p.display_name)).toEqual(["Толя", "Вика"]);
    expect(s.participants[1].settledByIndex).toBe(0); // Вика → Толя (shifted from 1 to 0)
  });

  it("keeps every settledByIndex in range and non-self after a removal (general invariant)", () => {
    // 0:A(payer) 1:B(→0) 2:C(payer) 3:D(→2). Remove index 0 (A) — B reverts to null, C shifts 2→1, D shifts 2→1.
    let s = draftWith([
      { display_name: "A", settledByIndex: null },
      { display_name: "B", settledByIndex: 0 },
      { display_name: "C", settledByIndex: null },
      { display_name: "D", settledByIndex: 2 },
    ]);
    s = createTripReducer(s, { type: "removeParticipant", index: 0 });

    expect(s.participants.map((p) => p.display_name)).toEqual(["B", "C", "D"]);
    s.participants.forEach((p, i) => {
      if (p.settledByIndex !== null) {
        expect(p.settledByIndex).toBeGreaterThanOrEqual(0);
        expect(p.settledByIndex).toBeLessThan(s.participants.length);
        expect(p.settledByIndex).not.toBe(i); // never a self-pointer
      }
    });
    // B reverted (pointed at removed A); D still rolls up to C (index 1 after shift).
    expect(s.participants[0].settledByIndex).toBe(null); // B
    expect(s.participants[2].settledByIndex).toBe(1); // D → C
  });
});

describe("payerGrouping — structural payer → dependents (names only, NO money)", () => {
  it("groups the 3-couple Greek trip into 3 payer nodes each with one dependent", () => {
    const s = draftWith([
      { display_name: "Женя", settledByIndex: null },
      { display_name: "Галя", settledByIndex: 0 },
      { display_name: "Толя", settledByIndex: null },
      { display_name: "Вика", settledByIndex: 2 },
      { display_name: "Тимофей", settledByIndex: null },
      { display_name: "Юля", settledByIndex: 4 },
    ]);
    const groups = payerGrouping(s);

    expect(groups.map((g) => g.payer.display_name)).toEqual(["Женя", "Толя", "Тимофей"]);
    expect(groups.map((g) => g.dependents.map((d) => d.display_name))).toEqual([
      ["Галя"],
      ["Вика"],
      ["Юля"],
    ]);
    // Pure structure: no amount/balance/total field anywhere on the grouping.
    const serialized = JSON.stringify(groups);
    expect(serialized).not.toMatch(/amount|balance|total/i);
  });

  it("a flat all-self draft yields one single-payer group per person, no dependents", () => {
    const s = draftWith([
      { display_name: "A", settledByIndex: null },
      { display_name: "B", settledByIndex: null },
    ]);
    const groups = payerGrouping(s);
    expect(groups.length).toBe(2);
    expect(groups.every((g) => g.dependents.length === 0)).toBe(true);
  });
});

describe("toPayload — EXACTLY the setup body shape", () => {
  it("emits {name, currency, participants:[{display_name, settled_by_index?}]} with no phantom keys", () => {
    const s = draftWith([
      { display_name: "Женя", settledByIndex: null },
      { display_name: "Галя", settledByIndex: 0 },
    ]);
    const payload = toPayload(s);

    expect(payload).toEqual({
      name: "Greek Islands",
      currency: "EUR",
      participants: [
        { display_name: "Женя" }, // self-settling → settled_by_index OMITTED (not null)
        { display_name: "Галя", settled_by_index: 0 },
      ],
    });

    // No camelCase overlay key, no phantom keys anywhere.
    const json = JSON.stringify(payload);
    expect(json).not.toMatch(/settledByIndex|tempId/);
    expect(json).not.toMatch(/"user"|"invite"|"settlesVia"|"from"|"to"/);
  });

  it("trims participant names and the trip name", () => {
    const s = draftWith(
      [{ display_name: "  Женя  ", settledByIndex: null }],
      "  Greek Islands  ",
    );
    const payload = toPayload(s);
    expect(payload.name).toBe("Greek Islands");
    expect(payload.participants[0].display_name).toBe("Женя");
  });
});
