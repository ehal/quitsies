// review-2026-06-02.test.ts — regression specs for the 2026-06-02 code review (round 1) frontend
// fixes. Each pins a confirmed finding's corrected behavior. See docs/reviews/2026-06-02-round1.md.

import { describe, expect, it } from "vitest";

import { expenseFormReducer, initialFormState } from "./add-expense/expenseFormReducer";
import type { FormMember } from "./add-expense/expenseFormReducer";
import { toPayload } from "./add-expense/toPayload";
import { isValidMoney } from "./add-expense/addExpenseSchema";
import { toPayloadNamed } from "./create-trip/createTripReducer";
import type { CreateTripState } from "./create-trip/createTripReducer";

const ROSTER: FormMember[] = [
  { id: 11, name: "Женя", isPayerNode: true },
  { id: 12, name: "Галя", isPayerNode: false },
];

// --------------------------------------------------------------------------- //
// FE-ADD-EXPENSE-1 — comma decimals are normalized to dot at the wire boundary.
//
// PORTED TO THE v2 FORM (Ф2): the A→G survey reducer this block drove is deleted, so the same
// finding is re-pinned through `expenseFormReducer`. The FINDING is unchanged — DRF answers
// «A valid number is required» to "186,40", so the comma must become a dot at the boundary and
// nowhere earlier. Two v2 details show up in the assertions: the sole payer row is the ELASTIC
// primary (it holds the whole bill without being typed into, so its amount is already dot-decimal),
// and a co-payer typed with a comma is what now carries the original's «payer amount» half.
// --------------------------------------------------------------------------- //
describe("FE-ADD-EXPENSE-1: toPayload normalizes comma decimals to dot", () => {
  it("total / payer amount / alcohol price+qty all emit dot-decimal strings", () => {
    let s = initialFormState({ members: ROSTER, now: new Date(2026, 4, 2, 20, 30) });
    s = expenseFormReducer(s, {
      type: "setCategory",
      categoryId: 7,
      supportsAlcohol: true,
      name: "Еда",
    });
    s = expenseFormReducer(s, { type: "setTotal", total: "186,40" });
    s = expenseFormReducer(s, { type: "addPayer", memberId: 12 });
    s = expenseFormReducer(s, { type: "setPayerAmount", index: 1, amount: "86,40" });
    s = expenseFormReducer(s, { type: "setAlcohol", on: true });
    s = expenseFormReducer(s, { type: "setAlcoholDetailed", on: true });
    const lineId = s.alcoholLines[0].id;
    s = expenseFormReducer(s, { type: "setAlcoholLineMode", id: lineId, mode: "by-volume" });
    s = expenseFormReducer(s, { type: "setAlcoholLineField", id: lineId, field: "unitPrice", value: "6,00" });
    s = expenseFormReducer(s, { type: "setAlcoholLineField", id: lineId, field: "qty", value: "1,5" });
    s = expenseFormReducer(s, { type: "toggleDrank", memberId: 11 });

    const body = toPayload(s, 1);
    expect(body.total).toBe("186.40");
    expect(body.payments[0].amount).toBe("100.00"); // «резиновый» primary: 186.40 − 86.40
    expect(body.payments[1].amount).toBe("86.40");
    expect(body.alcohol[0].unit_price).toBe("6.00");
    expect(body.alcohol[0].qty).toBe("1.5");
    // No comma survives anywhere in the emitted money/qty strings.
    const allMoney = [body.total, ...body.payments.map((p) => p.amount), ...body.alcohol.flatMap((a) => [a.unit_price, a.qty])];
    expect(allMoney.some((v) => v.includes(","))).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// FE-ADD-EXPENSE-2 — isValidMoney rejects over-precision / negatives / non-numbers.
// --------------------------------------------------------------------------- //
describe("FE-ADD-EXPENSE-2: isValidMoney", () => {
  it("accepts non-negative within precision; rejects over-precision and negatives", () => {
    expect(isValidMoney("2.00", 2)).toBe(true);
    expect(isValidMoney("186,40", 2)).toBe(true); // comma accepted for input ergonomics
    expect(isValidMoney("0", 2)).toBe(true);
    expect(isValidMoney("2.001", 2)).toBe(false); // 3 decimals > 2
    expect(isValidMoney("-5.00", 2)).toBe(false); // negative
    expect(isValidMoney("abc", 2)).toBe(false);
    expect(isValidMoney("1.5", 4)).toBe(true); // qty volume (<=4 places)
    expect(isValidMoney("3", 0)).toBe(true); // by-item whole count
    expect(isValidMoney("3.5", 0)).toBe(false); // a count must be whole
  });
});

// --------------------------------------------------------------------------- //
// FE-CREATE-TRIP-1 — toPayloadNamed drops blank rows and re-indexes the overlay.
// --------------------------------------------------------------------------- //
describe("FE-CREATE-TRIP-1: toPayloadNamed strips blank participants + re-indexes overlay", () => {
  function state(participants: CreateTripState["participants"]): CreateTripState {
    return { name: "Греция", currency: "EUR", participants };
  }

  it("drops a blank middle row and keeps a valid overlay edge re-indexed", () => {
    // row0 Alice (payer), row1 blank, row2 Bob -> Alice (settledByIndex 0).
    const out = toPayloadNamed(
      state([
        { tempId: "a", display_name: "Alice", settledByIndex: null },
        { tempId: "b", display_name: "   ", settledByIndex: null },
        { tempId: "c", display_name: "Bob", settledByIndex: 0 },
      ]),
    );
    expect(out.participants).toHaveLength(2);
    expect(out.participants.map((p) => p.display_name)).toEqual(["Alice", "Bob"]);
    // Alice is still at new index 0, so Bob's edge re-maps to 0 (unchanged here).
    expect(out.participants[1].settled_by_index).toBe(0);
    // No blank row ever reaches the wire.
    expect(out.participants.some((p) => p.display_name === "")).toBe(false);
  });

  it("an overlay edge pointing at a DROPPED blank row becomes self-settling", () => {
    // row0 blank (a payer), row1 Bob -> row0 (the blank). Dropping row0 orphans the edge -> omit it.
    const out = toPayloadNamed(
      state([
        { tempId: "a", display_name: "", settledByIndex: null },
        { tempId: "b", display_name: "Bob", settledByIndex: 0 },
      ]),
    );
    expect(out.participants).toEqual([{ display_name: "Bob" }]);
    expect(out.participants[0].settled_by_index).toBeUndefined();
  });
});
