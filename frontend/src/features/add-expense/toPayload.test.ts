// toPayload.test.ts — the executable spec for the v2-form-state → REAL composite body transform.
//
// This is the single highest-divergence point in the whole SPA: the design's vocabulary (separate
// «ели»/«пили» sets, `mode:'by-volume'|'by-item'`, `payers[].memberId`, the brief's `member_id` for a
// dish owner) must become the REAL ExpenseWriteSerializer body (api/expenses.ts `ExpenseWriteBody`):
//
//   { trip, category, title, date, total,
//     participations: [{ person, ate, drank }],              // ONE row per INCLUDED person
//     alcohol: [{ kind: "volume"|"item", unit_price, qty }], // "by-volume" → "volume"; snake_case
//     payments: [{ payer, amount }],                         // memberId → payer
//     personal_items: [{ person, title?, amount }] }         // «person», NOT «member_id»
//
// Invariants asserted here (each a real divergence the transform MUST get right):
//   - money/qty are STRINGS, never numbers (the banned float-over-the-wire antipattern);
//   - an INCLUDED member who neither ate nor drank is STILL a row {ate:false, drank:false};
//   - EXCLUDED members produce NO participation row, NO payment row and — the one that fails
//     SILENTLY server-side if it is ever missed — NO DISH;
//   - «Сумма алкоголя из счёта» becomes ONE «по объёму × 1» line, because the server has no
//     aggregate-alcohol field;
//   - a comma decimal becomes a dot at this boundary and nowhere else;
//   - `trip` lives in the BODY, and no design-shaped key (`memberId`, `member_id`, `mode`,
//     `participants`, `receiptId`) ever appears.

import { describe, expect, it } from "vitest";

import { expenseFormReducer, initialFormState } from "./expenseFormReducer";
import type { ExpenseFormAction, ExpenseFormState, FormMember } from "./expenseFormReducer";
import { toPayload } from "./toPayload";

const ROSTER: FormMember[] = [
  { id: 11, name: "Женя", isPayerNode: true },
  { id: 12, name: "Галя", isPayerNode: false },
  { id: 13, name: "Толя", isPayerNode: true },
  { id: 16, name: "Юля", isPayerNode: false },
];

const TRIP_ID = 1;
const FOOD_CATEGORY = 7; // an arbitrary REAL category id (server-assigned; never a design slug)
const STORE_CATEGORY = 8;
const FRIDAY_DINNER = new Date(2026, 7, 21, 20, 30);

function run(state: ExpenseFormState, ...actions: ExpenseFormAction[]): ExpenseFormState {
  return actions.reduce(expenseFormReducer, state);
}

/** A food bill with the category chosen and the date fixed to the artboards' Friday. */
function food(): ExpenseFormState {
  return expenseFormReducer(
    initialFormState({ members: ROSTER, now: FRIDAY_DINNER }),
    { type: "setCategory", categoryId: FOOD_CATEGORY, supportsAlcohol: true, name: "Еда" },
  );
}

/** Женя + Галя пили; Толя не ел и не пил (но остаётся строкой участия); Женя платит всё. */
function foodAlcoholState(): ExpenseFormState {
  return run(
    food(),
    { type: "setTotal", total: "186.40" },
    { type: "setAlcohol", on: true },
    { type: "setAlcoholTotal", amount: "54.00" },
    { type: "toggleDrank", memberId: 11 },
    { type: "toggleDrank", memberId: 12 },
    { type: "toggleAte", memberId: 13 },
  );
}

describe("toPayload — the REAL composite body shape (highest-divergence transform)", () => {
  it("emits the real top-level keys, with trip in the BODY", () => {
    const body = toPayload(foodAlcoholState(), TRIP_ID);
    expect(body.trip).toBe(TRIP_ID);
    expect(body.category).toBe(FOOD_CATEGORY);
    expect(body.date).toBe("2026-08-21");
    expect(body.total).toBe("186.40");
    // `title` (the auto-title) is ALWAYS emitted — "" for an erased one — so the server never has
    // to tell "omitted" from "cleared" on an edit. `personal_items` is always emitted for the same
    // reason: one payload shape, one idempotency hash.
    expect(Object.keys(body).sort()).toEqual(
      [
        "alcohol",
        "category",
        "date",
        "participations",
        "payments",
        "personal_items",
        "title",
        "total",
        "trip",
      ].sort(),
    );
  });

  it("submits the AUTO-TITLE verbatim — no text is typed for a typical dinner", () => {
    expect(toPayload(foodAlcoholState(), TRIP_ID).title).toBe("Ужин в пятницу, 21.08");
    // Erased and empty → "" on the wire, and the feed falls back to the category name.
    const erased = expenseFormReducer(foodAlcoholState(), { type: "eraseTitle" });
    expect(toPayload(erased, TRIP_ID).title).toBe("");
  });

  it("merges ate+drank into ONE participation row per included member", () => {
    const body = toPayload(foodAlcoholState(), TRIP_ID);
    expect(body.participations).toHaveLength(4);
    const byPerson = new Map(body.participations.map((p) => [p.person, p]));
    expect(byPerson.get(11)).toEqual({ person: 11, ate: true, drank: true });
    expect(byPerson.get(12)).toEqual({ person: 12, ate: true, drank: true });
    // Толя is INCLUDED but neither ate nor drank — STILL a row {ate:false, drank:false}.
    expect(byPerson.get(13)).toEqual({ person: 13, ate: false, drank: false });
  });

  it("turns «Сумма алкоголя из счёта» into ONE «по объёму × 1» line", () => {
    const body = toPayload(foodAlcoholState(), TRIP_ID);
    // The server has no aggregate-alcohol field: the one number the v2 form asks for IS a single
    // quantity-1 volume position, and the engine splits it over the drinkers exactly as it would a
    // real carafe (Ф2 §6).
    expect(body.alcohol).toEqual([{ kind: "volume", unit_price: "54.00", qty: "1" }]);
  });

  it("maps «Подробно: позиции» rows: 'by-volume' → 'volume', 'by-item' → 'item'", () => {
    let s = expenseFormReducer(foodAlcoholState(), { type: "setAlcoholDetailed", on: true });
    const first = s.alcoholLines[0].id;
    s = run(
      s,
      { type: "setAlcoholLineMode", id: first, mode: "by-volume" },
      { type: "setAlcoholLineField", id: first, field: "name", value: "Графин узо" },
      { type: "setAlcoholLineField", id: first, field: "unitPrice", value: "18.00" },
      { type: "setAlcoholLineField", id: first, field: "qty", value: "1.0" },
      { type: "addAlcoholLine" },
    );
    const second = s.alcoholLines[1].id;
    s = run(
      s,
      { type: "setAlcoholLineMode", id: second, mode: "by-item" },
      { type: "setAlcoholLineField", id: second, field: "unitPrice", value: "6.00" },
      { type: "setAlcoholLineField", id: second, field: "qty", value: "6" },
    );

    const body = toPayload(s, TRIP_ID);
    expect(body.alcohol).toEqual([
      { kind: "volume", unit_price: "18.00", qty: "1.0" },
      { kind: "item", unit_price: "6.00", qty: "6" },
    ]);
    // The line NAME is a client-side label — there is no column for it, so it never crosses.
    expect(JSON.stringify(body)).not.toMatch(/Графин/);
  });

  it("maps payers[].memberId → payments[].payer, with the ELASTIC primary resolved", () => {
    const single = toPayload(foodAlcoholState(), TRIP_ID);
    // Nobody touched the payer section: the sole row is the primary and it holds the whole bill.
    expect(single.payments).toEqual([{ payer: 11, amount: "186.40" }]);

    const split = toPayload(
      run(
        foodAlcoholState(),
        { type: "addPayer", memberId: 13 },
        { type: "setPayerAmount", index: 1, amount: "86.40" },
      ),
      TRIP_ID,
    );
    expect(split.payments).toEqual([
      { payer: 11, amount: "100.00" }, // «резиновый» — чек минус соплательщик
      { payer: 13, amount: "86.40" },
    ]);
    expect(typeof split.payments[0].amount).toBe("string");
  });

  it("money/qty are strings everywhere and no DESIGN-shaped key leaks through", () => {
    const json = JSON.stringify(toPayload(foodAlcoholState(), TRIP_ID));
    expect(json).not.toMatch(/receiptId|receipt_id/);
    expect(json).not.toMatch(/"participants"|"memberId"|"mode"|"unitPrice"|"by-volume"|"by-item"/);
    // `member_id` is the Ф2 brief's spelling and this API has never had it: `person` is the one way
    // the composite body spells "a person on this bill" (docs/NEXT-STEPS.md §4.1).
    expect(json).not.toMatch(/member_id/);
    // No money serialized as a bare JSON number (e.g. "total":186.4) — strings only.
    expect(json).not.toMatch(/"(total|amount|unit_price|qty)":\s*-?\d/);
  });

  it("normalises a COMMA decimal to a dot at the wire boundary — and only here", () => {
    let s = run(
      food(),
      { type: "setTotal", total: "186,40" },
      { type: "setAlcohol", on: true },
      { type: "setAlcoholTotal", amount: "54,00" },
      { type: "toggleDrank", memberId: 11 },
      { type: "toggleAte", memberId: 16 },
      { type: "addPersonalItem" },
    );
    s = run(
      s,
      { type: "setPersonalItemAmount", id: s.personalItems[0].id, amount: "24,40" },
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86,40" },
    );
    // The state keeps what was typed — DRF is what cannot read it.
    expect(s.total).toBe("186,40");
    expect(s.personalItems[0].amount).toBe("24,40");

    const body = toPayload(s, TRIP_ID);
    expect(body.total).toBe("186.40");
    expect(body.alcohol[0].unit_price).toBe("54.00");
    expect(body.personal_items).toEqual([{ person: 16, amount: "24.40" }]);
    expect(body.payments[1].amount).toBe("86.40");
  });
});

describe("toPayload — personal_items (Ф2 «Отдельные блюда»)", () => {
  /** Юля не ела общее и взяла своё блюдо за 24.40 — the flagship Ш4 bill. */
  function withDish(): ExpenseFormState {
    const base = run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "setAlcohol", on: true },
      { type: "setAlcoholTotal", amount: "54.00" },
      { type: "toggleDrank", memberId: 11 },
      { type: "toggleDrank", memberId: 13 },
      { type: "toggleAte", memberId: 16 },
      { type: "addPersonalItem" },
    );
    return expenseFormReducer(base, {
      type: "setPersonalItemAmount",
      id: base.personalItems[0].id,
      amount: "24.40",
    });
  }

  it("emits {person, amount} — the owner key is `person`, and a blank title is left out", () => {
    const body = toPayload(withDish(), TRIP_ID);
    expect(body.personal_items).toEqual([{ person: 16, amount: "24.40" }]);
    // The «Отдельно: Юля» on screen is a PLACEHOLDER rendered from the roster, not typed text; the
    // server stores its own "" default and the expense card falls back to the same name.
    expect(Object.keys(body.personal_items?.[0] ?? {})).toEqual(["person", "amount"]);
  });

  it("carries a typed title through, trimmed", () => {
    const s = withDish();
    const named = expenseFormReducer(s, {
      type: "setPersonalItemTitle",
      id: s.personalItems[0].id,
      title: "  Рыба на гриле  ",
    });
    expect(toPayload(named, TRIP_ID).personal_items).toEqual([
      { person: 16, title: "Рыба на гриле", amount: "24.40" },
    ]);
  });

  it("keeps the dish owner as a participation row with ate:false — that is what makes 108/5 work", () => {
    const body = toPayload(withDish(), TRIP_ID);
    const yulia = body.participations.find((p) => p.person === 16);
    // 186.40 − 24.40 (Юля) − 54.00 (алкоголь) = 108.00 общей еды на ПЯТЕРЫХ… of whom Юля is not
    // one. Without this row the engine would raise PERSONAL_ITEM_UNKNOWN_PERSON — and, if that
    // guard were ever missed, her 24.40 would vanish out of the split with no exception at all.
    expect(yulia).toEqual({ person: 16, ate: false, drank: false });
    expect(body.participations.filter((p) => p.ate)).toHaveLength(3);
  });

  it("emits [] — never undefined — for a bill with no dishes", () => {
    expect(toPayload(foodAlcoholState(), TRIP_ID).personal_items).toEqual([]);
  });

  it("NEVER emits a dish for an excluded member", () => {
    // Through the reducer the dish is already gone: excluding its owner prunes it.
    const excluded = expenseFormReducer(withDish(), { type: "toggleIncluded", memberId: 16 });
    expect(excluded.personalItems).toEqual([]);
    const viaReducer = toPayload(excluded, TRIP_ID);
    expect(viaReducer.personal_items).toEqual([]);
    expect(viaReducer.participations.map((p) => p.person)).not.toContain(16);
    expect(viaReducer.payments.every((p) => p.payer !== 16)).toBe(true);

    // …and the transform refuses on its own, from a state where the prune did NOT happen. This is
    // the client mirror of the engine's PERSONAL_ITEM_UNKNOWN_PERSON guard, and the reason that
    // guard exists on both sides: `split_expense` keys its result on the participation rows, so an
    // orphan dish's money disappears out of the response with NO error to notice.
    const orphaned = withDish();
    const tampered: ExpenseFormState = {
      ...orphaned,
      included: { ...orphaned.included, 16: false },
    };
    expect(tampered.personalItems).toHaveLength(1); // the dish is still in the draft…
    expect(toPayload(tampered, TRIP_ID).personal_items).toEqual([]); // …and still not submitted
  });
});

describe("toPayload — a category without alcohol (no «кто ел», no dishes)", () => {
  it("emits an empty alcohol array, no dishes, and every included member sharing", () => {
    const s = run(
      initialFormState({ members: ROSTER, now: FRIDAY_DINNER }),
      { type: "setCategory", categoryId: STORE_CATEGORY, supportsAlcohol: false, name: "Магазин" },
      { type: "setTotal", total: "23.80" },
    );
    const body = toPayload(s, TRIP_ID);

    expect(body.alcohol).toEqual([]);
    expect(body.personal_items).toEqual([]);
    // No «кто ел» question was put — every INCLUDED member shares the bill: ate:true / drank:false.
    // The engine splits the whole non-alcohol total over the EATER set, so ate:false for all would
    // be rejected server-side with FOOD_REQUIRES_EATER (the real 400 this guards against).
    expect(body.participations).toHaveLength(4);
    expect(body.participations.every((p) => p.ate === true && p.drank === false)).toBe(true);
    expect(body.title).toBe("Магазин в пятницу, 21.08");
    expect(body.payments).toEqual([{ payer: 11, amount: "23.80" }]);
  });
});

// --------------------------------------------------------------------------- //
// Ф6 — the booking overlay, and the payment DAY that rides on the payer rows    //
// --------------------------------------------------------------------------- //

describe("toPayload — Ф6: the booking overlay", () => {
  /** A store bill (no «кто ел», no alcohol) — the shape every booking category actually has. */
  function excursion(total: string): ExpenseFormState {
    return run(
      initialFormState({ members: ROSTER, now: FRIDAY_DINNER }),
      { type: "setCategory", categoryId: STORE_CATEGORY, supportsAlcohol: false, name: "Экскурсии" },
      { type: "setTotal", total },
    );
  }

  const BOOKING = {
    full_price: "240.00",
    due_date: "2026-08-20",
    check_in: null,
    check_out: null,
    address: "",
    listing_url: "",
    deposit_amount: null,
    deposit_holder: null,
  };

  it("without an overlay the body is byte-identical to a plain expense (no `booking` key at all)", () => {
    const body = toPayload(excursion("240.00"), TRIP_ID);
    expect("booking" in body).toBe(false);
    expect(body.total).toBe("240.00");
  });

  it("CREATE with a prepayment: the ledger records the DEPOSIT, the price rides alongside", () => {
    const body = toPayload(excursion("240.00"), TRIP_ID, {
      booking: BOOKING,
      total: "50.00",
      payments: [{ payer: 11, amount: "50.00", paid_on: "2026-08-21" }],
    });
    // «в балансы идёт только внесённое», expressed as a payload.
    expect(body.total).toBe("50.00");
    expect(body.payments).toEqual([{ payer: 11, amount: "50.00", paid_on: "2026-08-21" }]);
    expect(body.booking?.full_price).toBe("240.00");
  });

  it("EDIT: only the total is overridden — the payer rows ride back untouched", () => {
    const body = toPayload(excursion("240.00"), TRIP_ID, { booking: BOOKING, total: "50.00" });
    expect(body.total).toBe("50.00");
    // The survey's own payer rows, NOT a single re-derived deposit row.
    expect(body.payments).toEqual([{ payer: 11, amount: "240.00" }]);
  });

  it("a booking paid in full overrides neither: the expense total IS the price", () => {
    const body = toPayload(excursion("240.00"), TRIP_ID, { booking: BOOKING });
    expect(body.total).toBe("240.00");
    expect(body.payments).toEqual([{ payer: 11, amount: "240.00" }]);
    expect(body.booking).toEqual(BOOKING);
  });

  it("a comma decimal in the overridden total still becomes a dot at this boundary", () => {
    const body = toPayload(excursion("240,00"), TRIP_ID, { booking: BOOKING, total: "50,00" });
    expect(body.total).toBe("50.00");
  });
});

describe("toPayload — Ф6: `paid_on` on a payer row", () => {
  it("is ABSENT for an ordinary bill — the body is exactly what it was before Ф6", () => {
    const body = toPayload(
      run(
        initialFormState({ members: ROSTER, now: FRIDAY_DINNER }),
        { type: "setCategory", categoryId: STORE_CATEGORY, supportsAlcohol: false, name: "Магазин" },
        { type: "setTotal", total: "23.80" },
      ),
      TRIP_ID,
    );
    expect(body.payments).toEqual([{ payer: 11, amount: "23.80" }]);
    expect("paid_on" in body.payments[0]).toBe(false);
  });

  it("carries the RECORDED day of each payment through hydrate → payload, unchanged", () => {
    // A part-paid booking, hydrated: two payments, two people, two days.
    const s = expenseFormReducer(initialFormState({ members: ROSTER, now: FRIDAY_DINNER }), {
      type: "hydrate",
      members: ROSTER,
      categoryId: STORE_CATEGORY,
      categorySupportsAlcohol: false,
      categoryName: "Жильё",
      title: "Вилла в Ханье",
      date: "2026-05-01",
      total: "500.00",
      participations: ROSTER.map((m) => ({ person: m.id, ate: true, drank: false })),
      alcoholLines: [],
      personalItems: [],
      payers: [
        { memberId: 11, amount: "216.00", paidOn: "2026-08-21" },
        { memberId: 13, amount: "284.00", paidOn: "2026-08-25" },
      ],
    });

    // NOT TOUCHED. Straight back out again.
    const body = toPayload(s, TRIP_ID);
    expect(body.payments).toEqual([
      { payer: 11, amount: "216.00", paid_on: "2026-08-21" },
      { payer: 13, amount: "284.00", paid_on: "2026-08-25" },
    ]);
  });

  it("survives an edit of the AMOUNTS — the day is not the thing being corrected", () => {
    let s = expenseFormReducer(initialFormState({ members: ROSTER, now: FRIDAY_DINNER }), {
      type: "hydrate",
      members: ROSTER,
      categoryId: STORE_CATEGORY,
      categorySupportsAlcohol: false,
      categoryName: "Жильё",
      title: "Вилла",
      date: "2026-05-01",
      total: "500.00",
      participations: ROSTER.map((m) => ({ person: m.id, ate: true, drank: false })),
      alcoholLines: [],
      personalItems: [],
      payers: [
        { memberId: 11, amount: "216.00", paidOn: "2026-08-21" },
        { memberId: 13, amount: "284.00", paidOn: "2026-08-25" },
      ],
    });
    s = run(s, { type: "setPayerAmount", index: 1, amount: "280.00" });
    const body = toPayload(s, TRIP_ID);
    expect(body.payments[1]).toEqual({ payer: 13, amount: "280.00", paid_on: "2026-08-25" });
  });
});
