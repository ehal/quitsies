// expenses.test.ts — CR-01/WR-01 regression for the composite-write API wrappers.
//
// The backend's _serialize_expense_result emits the SAME enriched shape for create, edit, and
// idempotency replay: {expense, breakdown(+food/alcohol components), participations, payments,
// alcohol_lines, receipt, balances}. createExpense + editExpense must parse that through
// ExpenseDetail, NOT the pre-phase narrow ExpenseResult (zod strips unknown keys by default, so the
// narrow schema would silently DROP every enriched key — the CR-01 bug). These tests drive the REAL
// wrappers against the shared MSW server (whose POST/PUT /api/expenses/ handlers return the enriched
// greek.tavernaDetail fixture) and assert the enriched keys SURVIVE the boundary.

import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import * as greek from "../test/fixtures/greek-trip";
import { server } from "../test/handlers";
import { api } from "./client";
import { createExpense, editExpense, settleBooking, type ExpenseWriteBody } from "./expenses";

// The MSW server lifecycle is wired globally (src/test/setup.ts); its default handlers already serve
// the enriched greek.tavernaDetail for POST + PUT /api/expenses/, so no per-test override is needed.

/** A minimal valid composite write body (the field-name shape is exercised elsewhere). */
const writeBody: ExpenseWriteBody = {
  trip: greek.TRIP_ID,
  category: greek.CATEGORY_IDS.food,
  title: "Ужин в таверне",
  date: "2026-05-02",
  total: "186.40",
  participations: greek.persons.map((p) => ({ person: p.id, ate: true, drank: false })),
  alcohol: [],
  payments: [{ payer: greek.PERSON_IDS.zhenya, amount: "186.40" }],
};

describe("createExpense — returns the ENRICHED ExpenseDetail (CR-01)", () => {
  it("the create response keeps participations/payments/alcohol_lines/receipt + breakdown components", async () => {
    const result = await createExpense(writeBody, "idem-key-1");

    // The enriched top-level keys survive (they would be undefined if parsed via ExpenseResult).
    expect(result.participations.length).toBe(greek.tavernaDetail.participations.length);
    expect(result.payments).toEqual(greek.tavernaDetail.payments);
    expect(result.alcohol_lines).toEqual(greek.tavernaDetail.alcohol_lines);
    expect(result.receipt?.url).toContain("/api/receipts/");
    // The nested food/alcohol split components survive too (strings — never coerced to number).
    expect(result.breakdown.food_component).toBe(greek.tavernaDetail.breakdown.food_component);
    expect(result.breakdown.alcohol_component).toBe(greek.tavernaDetail.breakdown.alcohol_component);
    expect(typeof result.breakdown.food_component).toBe("string");
  });
});

describe("editExpense — returns the ENRICHED ExpenseDetail (CR-01)", () => {
  it("the edit response keeps the enriched keys (symmetric with create)", async () => {
    const result = await editExpense(greek.EXPENSE_IDS.taverna, writeBody, "поправил сумму");

    expect(result.participations.length).toBe(greek.tavernaDetail.participations.length);
    expect(result.alcohol_lines).toEqual(greek.tavernaDetail.alcohol_lines);
    expect(result.receipt?.url).toContain("/api/receipts/");
    expect(typeof result.breakdown.alcohol_component).toBe("string");
  });
});

// --------------------------------------------------------------------------- //
// Ф2 — the dish rows on the WRITE side of the wire.
// --------------------------------------------------------------------------- //

/** The same bill, now with Юля's own plate (the flagship: 108.00 + 54.00 + 24.40 == 186.40). */
const dishBody: ExpenseWriteBody = {
  ...writeBody,
  participations: greek.persons.map((p) => ({
    person: p.id,
    ate: p.id !== greek.PERSON_IDS.yulya, // she ate none of the shared meze…
    drank: p.id === greek.PERSON_IDS.zhenya || p.id === greek.PERSON_IDS.tolya,
  })),
  personal_items: [
    // …she ordered her own dish instead. `person`, NOT `member_id` (NEXT-STEPS §4.1).
    { person: greek.PERSON_IDS.yulya, title: "Отдельно: Юля", amount: "24.40" },
  ],
};

/** Capture the raw JSON body of the next POST /api/expenses/ — what really crosses the wire. */
function capturePost(): { body: () => Record<string, unknown> } {
  let captured: Record<string, unknown> = {};
  server.use(
    http.post("*/api/expenses/", async ({ request }) => {
      captured = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(greek.tavernaWithDishDetail, { status: 201 });
    }),
  );
  return { body: () => captured };
}

describe("createExpense — the dish rows cross the wire under the REAL key names", () => {
  it("sends personal_items[] as {person,title,amount} — three keys, money as a STRING", async () => {
    const post = capturePost();
    await createExpense(dishBody, "idem-dish-1");

    const rows = post.body().personal_items as Record<string, unknown>[];
    expect(rows).toEqual([
      { person: greek.PERSON_IDS.yulya, title: "Отдельно: Юля", amount: "24.40" },
    ]);
    // The owner key is `person`. `member_id` is the BRIEF's spelling and has never existed on this
    // API: it would come back as a DRF field-shaped 400 the form's error routing cannot read.
    expect(Object.keys(rows[0]).sort()).toEqual(["amount", "person", "title"]);
    expect(rows[0]).not.toHaveProperty("member_id");
    // Money is a decimal STRING — a JSON number would hand the ledger to float coercion.
    expect(typeof rows[0].amount).toBe("string");
  });

  it("the dish owner is also a participation row (the PERSONAL_ITEM_UNKNOWN_PERSON guard)", async () => {
    const post = capturePost();
    await createExpense(dishBody, "idem-dish-2");

    const parts = post.body().participations as { person: number; ate: boolean }[];
    const owner = parts.find((p) => p.person === greek.PERSON_IDS.yulya);
    // On the bill (else her money vanishes out of split_expense with no exception) but not eating.
    expect(owner).toBeDefined();
    expect(owner!.ate).toBe(false);
  });

  it("invents nothing: a body that carries no dish key is sent without one", async () => {
    // The field is OPTIONAL on the wire, so a caller with no dish section (and every payload
    // written before Ф2) is still a valid body. `toPayload` chooses to always emit `[]` so the
    // idempotency hash of a dishless bill is stable — that is the FORM's contract; the wrapper's
    // is to pass the body through verbatim and add nothing of its own.
    const post = capturePost();
    await createExpense(writeBody, "idem-no-dish");

    expect(post.body()).not.toHaveProperty("personal_items");
  });
});

describe("editExpense — dishes are part of the full replace", () => {
  it("threads personal_items and the audit reason into the same PUT body", async () => {
    let captured: Record<string, unknown> = {};
    server.use(
      http.put("*/api/expenses/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.tavernaWithDishDetail);
      }),
    );

    await editExpense(greek.EXPENSE_IDS.taverna, dishBody, "Юля взяла своё блюдо");

    expect(captured.personal_items).toEqual(dishBody.personal_items);
    expect(captured.reason).toBe("Юля взяла своё блюдо");
  });
});

describe("the MSW composite-write handler echoes the dishes back", () => {
  // Read the RAW response, not the parsed one: dto.ts does not declare the two Ф2 response fields
  // yet (phase 3 owns that file), and zod strips every key it was not told about — so today the
  // dish would disappear at the createExpense parse boundary with no warning. This asserts what
  // the SERVER shape is; once dto.ts carries `personal_items` + `breakdown.personal_component`,
  // the same assertion can move onto the parsed result.
  it("returns the three-layer bill with the posted rows, title defaulted to \"\"", async () => {
    const res = await api.post("/expenses/", {
      ...dishBody,
      personal_items: [{ person: greek.PERSON_IDS.yulya, amount: "24.40" }], // no title
    });

    expect(res.data.breakdown.personal_component).toBe("24.40");
    expect(res.data.breakdown.food_component).toBe("108.00");
    expect(res.data.personal_items).toEqual([
      { person: greek.PERSON_IDS.yulya, title: "", amount: "24.40" },
    ]);
  });

  // NOTE the one place this fixture pair is still less than faithful: the REAL server always
  // emits `personal_items: []` + `personal_component: "0.00"` on a dishless bill, and
  // `greek.tavernaDetail` carries neither — it is typed `ExpenseDetailT`, and dto.ts (phase 3's
  // file) declares no Ф2 field for the two to live in. That gap costs nothing today, because no
  // reader branches on them; it closes in the same change that teaches dto.ts the response half.
  it("a dishless body still gets the dishless bill (backwards compatibility)", async () => {
    const res = await api.post("/expenses/", writeBody);

    expect(res.data.breakdown.food_component).toBe("132.40");
    expect(res.data.breakdown.alcohol_component).toBe("54.00");
  });
});

// --------------------------------------------------------------------------- //
// The fixture reconciles the flagship arithmetic — 108.00/5 + 24.40 + 54.00/2 == 186.40.
// --------------------------------------------------------------------------- //

/**
 * Test-only decimal-string → integer minor units. The same rule the whole money path follows:
 * integer cents, never float (`Number("0.1") + Number("0.2")` is 0.30000000000000004). This is
 * NOT client money math — it re-derives nothing and decides nothing on screen; it checks that the
 * SERVER strings in the fixture add up to the bill the backend's own flagship test pins.
 */
function cents(money: string): number {
  const negative = money.startsWith("-");
  const [whole, frac = ""] = money.replace("-", "").split(".");
  const value = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return negative ? -value : value;
}

const sum = (rows: { amount: string }[]) => rows.reduce((acc, r) => acc + cents(r.amount), 0);

describe("greek.tavernaWithDishDetail — the flagship bill reconciles", () => {
  const d = greek.tavernaWithDishDetail;
  const TOTAL = 18640; // €186.40

  it("the three components partition the bill: 108.00 + 54.00 + 24.40 == 186.40 (INV-2)", () => {
    expect(cents(d.expense.total)).toBe(TOTAL);
    expect(cents(d.breakdown.food_component)).toBe(10800);
    expect(cents(d.breakdown.alcohol_component)).toBe(5400);
    expect(cents(d.breakdown.personal_component)).toBe(2440);
    expect(10800 + 5400 + 2440).toBe(TOTAL);
  });

  it("each layer divides as the brief states: 108.00/5 = 21.60 · 54.00/2 = 27.00 · dish exact", () => {
    const eaters = d.participations.filter((p) => p.ate);
    const drinkers = d.participations.filter((p) => p.drank);
    expect(eaters).toHaveLength(5); // Юля ate none of the shared food
    expect(drinkers).toHaveLength(2);
    expect(2160 * eaters.length).toBe(10800);
    expect(2700 * drinkers.length).toBe(5400);
    // The dish never passes through the largest-remainder allocator — it is exact.
    expect(sum(d.personal_items)).toBe(2440);
  });

  it("per_individual sums to the bill, and Юля's share is her dish and nothing else (INV-1/INV-9)", () => {
    expect(sum(d.breakdown.per_individual)).toBe(TOTAL);
    const yulya = d.breakdown.per_individual.find((r) => r.person === greek.PERSON_IDS.yulya)!;
    expect(cents(yulya.amount)).toBe(2440);
  });

  it("the dish rolls up WHOLE onto Тимофей's payer node: 21.60 + 24.40 = 46.00", () => {
    const charge = d.breakdown.per_payer_charge;
    expect(sum(charge)).toBe(TOTAL);
    const timofey = charge.find((r) => r.payer === greek.PERSON_IDS.timofey)!;
    expect(cents(timofey.amount)).toBe(2160 + 2440);
    // Юля holds no balance of her own — she settles through Тимофей.
    expect(charge.some((r) => r.payer === greek.PERSON_IDS.yulya)).toBe(false);
  });

  it("the signed per-payer balances sum to zero (INV-4)", () => {
    expect(sum(d.breakdown.per_payer_balance)).toBe(0);
    const zhenya = d.breakdown.per_payer_balance.find(
      (r) => r.payer === greek.PERSON_IDS.zhenya,
    )!;
    expect(cents(zhenya.amount)).toBe(cents("186.40") - cents("70.20"));
  });
});

// --------------------------------------------------------------------------- //
// settleBooking carries the Idempotency-Key header (review finding 21, client half)
//
// «Внести остаток» writes real money. Until the server grew dedupe on this route, a double tap
// booked the same instalment twice; the header is how a retry says «this is the same request I
// already sent», and it only works if the wrapper actually PUTS it on the wire. These two tests
// read the header off the intercepted request, because a wrapper that accepts the argument and
// drops it type-checks perfectly and dedupes nothing.
// --------------------------------------------------------------------------- //
describe("settleBooking — the Idempotency-Key reaches the wire", () => {
  it("sends the key as an Idempotency-Key header when one is given", async () => {
    let seen: string | null | undefined;
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", ({ request }) => {
        seen = request.headers.get("Idempotency-Key");
        return HttpResponse.json(greek.catamaranBookingDetail);
      }),
    );

    await settleBooking(
      greek.EXPENSE_IDS.catamaran,
      { amount: "190.00", payer: greek.PERSON_IDS.tolya },
      "settle-attempt-1",
    );

    expect(seen).toBe("settle-attempt-1");
  });

  it("sends NO such header when no key is given (never the string 'undefined')", async () => {
    // A header stringified from `undefined` would be a real, identical key on every settle in the
    // trip — the server would dedupe two deliberate instalments into one. Absent is the only
    // correct wire form.
    let seen: string | null | undefined = "sentinel";
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", ({ request }) => {
        seen = request.headers.get("Idempotency-Key");
        return HttpResponse.json(greek.catamaranBookingDetail);
      }),
    );

    await settleBooking(greek.EXPENSE_IDS.catamaran, {
      amount: "190.00",
      payer: greek.PERSON_IDS.tolya,
    });

    expect(seen).toBeNull();
  });
});
