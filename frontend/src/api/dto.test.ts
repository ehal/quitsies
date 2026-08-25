// dto.test.ts — RED-first spec for the zod DTOs that mirror the REAL Phase 2-4 serializers.
//
// The single highest-divergence point of the phase: the Open Design docs describe an
// idealized API (perPayer/payerId/net, fromPayerId/toPayerId, SplitResult, minorUnits on
// Trip, settlement `note`, money as numbers). The REAL backend (verified from
// backend/apps/{expenses,trips}/serializers.py + services.py dict-builders) uses snake_case
// field names and serializes money as STRINGS (COERCE_DECIMAL_TO_STRING=True). These tests
// prove (a) real-shaped fixtures parse cleanly and (b) design/legacy-shaped payloads FAIL
// parse — "don't trust the wire" (T-05-03, ASVS V5).

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  Balances,
  Breakdown,
  Category,
  ExpenseDetail,
  ExpenseRead,
  ExpenseResult,
  Jwt,
  Paginated,
  Person,
  ReceiptRead,
  Reports,
  Settlement,
  ShoppingList,
  ShoppingListDetail,
  Trip,
} from "./dto";
import * as greek from "../test/fixtures/greek-trip";

// --------------------------------------------------------------------------- //
// REAL-shaped fixtures (the Greek-trip 6-person data, snake_case, money strings).
// --------------------------------------------------------------------------- //
const tripFixture = {
  id: 1,
  name: "Greek Island 2026",
  currency: "EUR",
  status: "active",
  created_at: "2026-05-01T10:00:00Z",
};

const personFixture = {
  id: 10,
  trip: 1,
  display_name: "Толя",
  user: null,
  settled_by: 11, // rolls up onto person 11 (the couple's payer)
  status: "active",
};

const payerNodeFixture = {
  id: 11,
  trip: 1,
  display_name: "Женя",
  user: 42, // a registered user
  settled_by: null, // self-settling payer node
  status: "active",
};

const expenseReadFixture = {
  id: 100,
  trip: 1,
  category: 5,
  date: "2026-05-02",
  total: "186.40", // MONEY = string
  status: "active",
  created_by: 42,
  created_at: "2026-05-02T20:15:00Z",
};

const balancesFixture = {
  per_payer: [
    { payer: 11, balance: "142.50" },
    { payer: 12, balance: "-100.00" },
    { payer: 13, balance: "-42.50" },
  ],
  edges: [
    { debtor: 12, creditor: 11, amount: "100.00" },
    { debtor: 13, creditor: 11, amount: "42.50" },
  ],
};

const allSettledBalancesFixture = {
  per_payer: [{ payer: 11, balance: "0.00" }],
  edges: [], // empty edges => all settled
};

const reportsFixture = {
  by_category: [
    { category: 5, name: "Еда", total: "186.40" },
    { category: 6, name: "Магазин", total: "54.00" },
  ],
  by_payer: [
    { payer: 11, total: "120.20" },
    { payer: 12, total: "120.20" },
  ],
};

const breakdownFixture = {
  per_individual: [
    { person: 10, amount: "31.07" },
    { person: 11, amount: "31.07" },
    { person: 12, amount: "31.06" },
  ],
  per_payer_charge: [
    { payer: 11, amount: "62.14" },
    { payer: 12, amount: "31.06" },
  ],
  per_payer_balance: [
    { payer: 11, amount: "124.26" },
    { payer: 12, amount: "-62.14" },
  ],
};

const expenseResultFixture = {
  expense: {
    id: 100,
    trip: 1,
    category: 5,
    date: "2026-05-02",
    total: "186.40",
    status: "active",
  },
  breakdown: breakdownFixture,
  balances: balancesFixture,
};

const settlementFixture = {
  id: 200,
  trip: 1,
  from_payer: 12,
  to_payer: 11,
  amount: "100.00",
  date: "2026-05-05",
  status: "active",
  created_by: 42,
  created_at: "2026-05-05T09:00:00Z",
};

const receiptReadFixture = {
  id: 300,
  expense: 100,
  url: "/api/receipts/300/", // reverse('receipt-detail') — auth-gated, never raw storage
  status: "active",
  uploaded_by: 42,
  created_at: "2026-05-02T20:16:00Z",
};

const jwtFixture = {
  access: "header.payload.sig",
  refresh: "header.payload.sig",
  user: { id: 42, email: "REDACTED-EMAIL" },
};

// --------------------------------------------------------------------------- //
// Table-driven PASS cases: every real fixture parses cleanly.
// --------------------------------------------------------------------------- //
const passCases: Array<{ name: string; schema: { parse: (v: unknown) => unknown }; fixture: unknown }> = [
  { name: "Trip", schema: Trip, fixture: tripFixture },
  { name: "Person (dependent)", schema: Person, fixture: personFixture },
  { name: "Person (self-settling payer node)", schema: Person, fixture: payerNodeFixture },
  { name: "ExpenseRead", schema: ExpenseRead, fixture: expenseReadFixture },
  { name: "Balances", schema: Balances, fixture: balancesFixture },
  { name: "Balances (all settled, empty edges)", schema: Balances, fixture: allSettledBalancesFixture },
  { name: "Reports", schema: Reports, fixture: reportsFixture },
  { name: "Breakdown", schema: Breakdown, fixture: breakdownFixture },
  { name: "ExpenseResult", schema: ExpenseResult, fixture: expenseResultFixture },
  { name: "Settlement", schema: Settlement, fixture: settlementFixture },
  { name: "ReceiptRead", schema: ReceiptRead, fixture: receiptReadFixture },
  { name: "Jwt", schema: Jwt, fixture: jwtFixture },
];

describe("dto — real-shaped fixtures parse", () => {
  it.each(passCases)("$name parses cleanly", ({ schema, fixture }) => {
    expect(() => schema.parse(fixture)).not.toThrow();
  });

  it("ExpenseRead.total is a string (money is never a number)", () => {
    const parsed = ExpenseRead.parse(expenseReadFixture);
    expect(typeof parsed.total).toBe("string");
  });

  it("Person.settled_by and Person.user are nullable", () => {
    expect(Person.parse(payerNodeFixture).settled_by).toBeNull();
    expect(Person.parse(personFixture).user).toBeNull();
  });

  it("Paginated(ExpenseRead) parses a cursor page (next/previous nullable, results array)", () => {
    const page = {
      next: "http://localhost/api/expenses/?cursor=abc",
      previous: null,
      results: [expenseReadFixture],
    };
    expect(() => Paginated(ExpenseRead).parse(page)).not.toThrow();
    const emptyPage = { next: null, previous: null, results: [] };
    expect(() => Paginated(ExpenseRead).parse(emptyPage)).not.toThrow();
  });
});

// --------------------------------------------------------------------------- //
// Table-driven FAIL cases: design-doc / legacy / wrong-type payloads MUST fail
// parse. This is the "don't trust the wire" gate (T-05-03).
// --------------------------------------------------------------------------- //
const failCases: Array<{ name: string; schema: { safeParse: (v: unknown) => { success: boolean } }; payload: unknown }> = [
  {
    // Design shape: {perPayer:[{payerId,net}], edges:[{fromPayerId,toPayerId,amount}]}
    name: "Balances — design shape (perPayer/payerId/net, fromPayerId/toPayerId)",
    schema: Balances,
    payload: {
      perPayer: [{ payerId: 11, net: "142.50" }],
      edges: [{ fromPayerId: 12, toPayerId: 11, amount: "100.00" }],
    },
  },
  {
    // Money sent as a NUMBER must fail (field is z.string()).
    name: "ExpenseRead — total as a number (142.5)",
    schema: ExpenseRead,
    payload: { ...expenseReadFixture, total: 142.5 },
  },
  {
    // Balances edge amount as a number must fail.
    name: "Balances — edge amount as a number",
    schema: Balances,
    payload: {
      per_payer: [{ payer: 11, balance: "142.50" }],
      edges: [{ debtor: 12, creditor: 11, amount: 100.0 }],
    },
  },
  {
    // Design Reports shape with pct/count/net — wrong field names; real has by_category/by_payer.
    name: "Reports — design shape (byCategory/pct/count, byPayer/net)",
    schema: Reports,
    payload: {
      total: "240.40",
      byCategory: [{ category: 5, amount: "186.40", pct: 0.77, count: 3 }],
      byPayer: [{ payerId: 11, name: "Женя", paid: "120.20", net: "142.50" }],
    },
  },
  {
    // Design Settlement with a `note` and camelCase ids — real has no note + snake_case.
    name: "Settlement — design shape (fromPayerId/toPayerId/note)",
    schema: Settlement,
    payload: {
      id: 200,
      trip: 1,
      fromPayerId: 12,
      toPayerId: 11,
      amount: "100.00",
      note: "dinner repay",
      date: "2026-05-05",
      status: "active",
      created_by: 42,
      created_at: "2026-05-05T09:00:00Z",
    },
  },
  {
    // Trip with the phantom design fields and NO required real fields.
    name: "Trip — design shape (minorUnits/members/payerNodes, missing status)",
    schema: Trip,
    payload: {
      id: 1,
      name: "Greek Island 2026",
      currency: "EUR",
      minorUnits: 2,
      members: [10, 11],
      payerNodes: [11],
    },
  },
  {
    // Legacy SplitResult breakdown shape — real breakdown has per_individual/per_payer_charge/per_payer_balance.
    name: "Breakdown — legacy SplitResult shape (foodComponent/alcoholComponent/perPersonShares)",
    schema: Breakdown,
    payload: {
      foodComponent: "120.00",
      alcoholComponent: "66.40",
      perPersonShares: [{ memberId: 10, food: "20.00", alcohol: "11.07", share: "31.07" }],
      reconciliation: { ok: true },
    },
  },
];

describe("dto — design/legacy/wrong-type payloads fail parse (don't trust the wire)", () => {
  it.each(failCases)("$name → safeParse.success === false", ({ schema, payload }) => {
    expect(schema.safeParse(payload).success).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// ExpenseDetail + Category list — the Plan 06-02/06-03 enriched shapes. The enriched MSW fixture
// (greek.tavernaDetail) is the REAL backend shape; it MUST parse. Money/qty are STRINGS — a number
// component FAILS parse (the Pitfall-1 / T-06-12 gate). The categories list is a plain Category[].
// --------------------------------------------------------------------------- //
describe("dto — ExpenseDetail (enriched detail) parses the real shape, rejects number-money", () => {
  it("ExpenseDetail.parse(greek.tavernaDetail) succeeds (enriched fixture = real serializer shape)", () => {
    expect(() => ExpenseDetail.parse(greek.tavernaDetail)).not.toThrow();
  });

  it("the nested food/alcohol components + input rows are strings, and receipt is the full ReceiptRead", () => {
    const parsed = ExpenseDetail.parse(greek.tavernaDetail);
    expect(typeof parsed.breakdown.food_component).toBe("string");
    expect(typeof parsed.breakdown.alcohol_component).toBe("string");
    expect(typeof parsed.payments[0].amount).toBe("string");
    expect(typeof parsed.alcohol_lines[0].unit_price).toBe("string");
    expect(typeof parsed.alcohol_lines[0].qty).toBe("string");
    // participations carry the stored ate/drank booleans (NOT derived from shares).
    expect(parsed.participations[0]).toMatchObject({ ate: true, drank: true });
    // receipt is the FULL ReceiptRead shape (auth-gated url), threadable straight into ReceiptPanel.
    expect(parsed.receipt?.url).toContain("/api/receipts/");
  });

  it("a NUMBER food_component fails parse (money is a string — don't trust the wire)", () => {
    const numberMoney = {
      ...greek.tavernaDetail,
      breakdown: { ...greek.tavernaDetail.breakdown, food_component: 54 },
    };
    expect(ExpenseDetail.safeParse(numberMoney).success).toBe(false);
  });

  it("a NUMBER payment amount fails parse (money is a string)", () => {
    const numberPay = {
      ...greek.tavernaDetail,
      payments: [{ payer: greek.PERSON_IDS.zhenya, amount: 186.4 }],
    };
    expect(ExpenseDetail.safeParse(numberPay).success).toBe(false);
  });

  it("receipt may be null (no receipt attached)", () => {
    const noReceipt = { ...greek.tavernaDetail, receipt: null };
    expect(() => ExpenseDetail.parse(noReceipt)).not.toThrow();
  });

  it("z.array(Category).parse(greek.categories) succeeds (plain {id,name,supports_alcohol}[])", () => {
    expect(() => z.array(Category).parse(greek.categories)).not.toThrow();
    const cats = z.array(Category).parse(greek.categories);
    expect(cats.find((c) => c.supports_alcohol)?.name).toBe("Еда"); // food supports the alcohol split
  });
});

// --------------------------------------------------------------------------- //
// WR-01 / CR-01 regression: the create + edit API wrappers (api/expenses.ts) parse the backend's
// ENRICHED _serialize_expense_result response through ExpenseDetail, NOT the narrow ExpenseResult.
// These tests document the schema split that made CR-01 a real bug: ExpenseResult zod-STRIPS the
// enriched keys (participations/payments/alcohol_lines/receipt + the breakdown components), so a
// create/edit response parsed through it would silently lose them. ExpenseDetail is the superset
// that PRESERVES them. greek.tavernaDetail is the exact enriched fixture the MSW create/edit
// handlers return — so this guards the parse-schema choice in expenses.ts at the type+runtime level.
// --------------------------------------------------------------------------- //
describe("dto — create/edit responses MUST parse via ExpenseDetail, not the narrow ExpenseResult (CR-01/WR-01)", () => {
  it("ExpenseResult STRIPS the enriched keys from an enriched payload (the CR-01 footgun)", () => {
    // Parsing the enriched create/edit response through the narrow schema succeeds (the 3 breakdown
    // lists + balances are a subset) but DROPS every enriched key — exactly the silent data loss.
    const stripped = ExpenseResult.parse(greek.tavernaDetail);
    expect("participations" in stripped).toBe(false);
    expect("payments" in stripped).toBe(false);
    expect("alcohol_lines" in stripped).toBe(false);
    expect("receipt" in stripped).toBe(false);
    // The breakdown components are stripped too (ExpenseResult's Breakdown has only the 3 lists).
    expect("food_component" in stripped.breakdown).toBe(false);
    expect("alcohol_component" in stripped.breakdown).toBe(false);
  });

  it("ExpenseDetail PRESERVES the enriched keys (the correct create/edit parse schema)", () => {
    // ExpenseDetail is the schema api/expenses.ts createExpense + editExpense now parse through.
    const full = ExpenseDetail.parse(greek.tavernaDetail);
    expect(full.participations.length).toBeGreaterThan(0);
    expect(full.payments.length).toBeGreaterThan(0);
    expect(full.alcohol_lines.length).toBeGreaterThan(0);
    expect(full.receipt).not.toBeUndefined();
    expect(typeof full.breakdown.food_component).toBe("string");
    expect(typeof full.breakdown.alcohol_component).toBe("string");
  });
});

describe("dto — the dish array survives the parse boundary under the SERVER's key (Ф2 × Ф3)", () => {
  // THE TEST THAT WOULD HAVE CAUGHT IT. Ф3 built the card's «Отдельно: Юля — €24.40» row against
  // the brief's `personal_line_items`; Ф2 shipped the server emitting `personal_items`. Both
  // branches were green and the feature was dead between them, because zod STRIPS keys it was
  // not told about and the field is optional — so the card rendered no row, threw nothing and
  // failed nothing. A parse-boundary test is the only place that gap is visible, since neither
  // side's own suite ever sees the other side's spelling.
  const serverShape = {
    ...greek.tavernaWithDishDetail,
    // exactly what backend/apps/expenses/services.py::_serialize_expense_result builds
    personal_items: [{ person: greek.PERSON_IDS.yulya, title: "Отдельно: Юля", amount: "24.40" }],
  };

  it("keeps personal_items — the key the server actually sends", () => {
    const parsed = ExpenseDetail.parse(serverShape);
    expect(parsed.personal_items).toEqual([
      { person: greek.PERSON_IDS.yulya, title: "Отдельно: Юля", amount: "24.40" },
    ]);
  });

  it("keeps breakdown.personal_component, so the card's closing equality can speak", () => {
    const parsed = ExpenseDetail.parse(serverShape);
    // Ф3 renders «сходится с чеком» from the server COMPONENTS, not from the rendered rows —
    // without this the card shows the dish lines and stays silent about the total.
    expect(parsed.breakdown.personal_component).toBe("24.40");
    expect(parsed.breakdown.food_component).toBe("108.00");
  });

  it("drops an array sent under the OLD key instead of silently half-working", () => {
    const legacy = { ...greek.tavernaWithDishDetail } as Record<string, unknown>;
    delete legacy.personal_items;
    legacy.personal_line_items = [{ person: greek.PERSON_IDS.yulya, amount: "24.40" }];
    const parsed = ExpenseDetail.parse(legacy);
    expect(parsed.personal_items).toBeUndefined();
    expect("personal_line_items" in parsed).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// Ф6 × the wire — the booking block survives the parse boundary under the SERVER's keys.
//
// The sibling of the Ф2 test above, and it exists for the same reason that one does: a key
// spelled one way by the server and another way by the schema costs a whole shipped feature while
// nothing anywhere goes red. `booking` is `.nullable().optional()`, so a drift on the OUTER key
// degrades to exactly "an ordinary bill" — no panel, no «остаток €190.00», no error. A drift on an
// INNER key is quieter still: zod strips it and the card prints a blank where a date was.
//
// Every name asserted here is read off backend/apps/expenses/services.py::_serialize_booking, not
// off dto.ts — a test written from the schema can only prove the schema agrees with itself.
// --------------------------------------------------------------------------- //
describe("dto — the booking block survives the parse boundary under the SERVER's keys (Ф6)", () => {
  it("keeps `booking` and every reading the panel prints (the catamaran: €50 down of €240)", () => {
    const parsed = ExpenseDetail.parse(greek.catamaranBookingDetail);
    expect(parsed.booking).toEqual(greek.catamaranBookingDetail.booking);
    // Named one at a time as well as deep-equalled: a deep-equal against the fixture passes just
    // as happily when BOTH sides are misspelled, and these eleven names ARE the contract.
    const b = parsed.booking!;
    expect(b.status).toBe("booked");
    expect(b.cancel_outcome).toBeNull();
    expect(b.full_price).toBe("240.00");
    expect(b.paid).toBe("50.00");
    expect(b.remaining).toBe("190.00");
    expect(b.due_date).toBe("2026-05-07");
    expect(b.days_left).toBe(4);
    expect(b.projected_per_head).toBe("40.00");
    expect(b.address).toBe("");
    expect(b.listing_url).toBe("");
    expect(b.deposit).toBeNull();
  });

  it("keeps the stay-only fields and the deposit sub-object (Ж1/Ж2 — the villa)", () => {
    const parsed = ExpenseDetail.parse(greek.villaStayDetail);
    const b = parsed.booking!;
    expect(b.check_in).toBe("2026-08-20");
    expect(b.check_out).toBe("2026-08-26");
    expect(b.nights).toBe(6);
    expect(b.per_night).toBe("120.00");
    expect(b.address).toBe("Chania, Theotokopoulou 43");
    expect(b.listing_url).toBe("booking.com/villa-chania-old-town");
    // The refundable deposit is NOT in the split — it survives as its own object, and «вернули»
    // writes BOTH halves of the claim: `returned_at` (when) and `returned_by` (who). Null here
    // because this villa's deposit is still with the landlord. The `returned_by` key must be
    // PRESENT even so: it is `.nullable().default(null)`, and the default is what keeps a response
    // from an older server — which omits the key entirely — from failing the parse and taking the
    // whole expense card down with it.
    expect(b.deposit).toEqual({
      amount: "200.00",
      holder: greek.PERSON_IDS.tolya,
      returned_at: null,
      returned_by: null,
    });
  });

  it("drops a block sent under a different key instead of silently half-working", () => {
    const legacy = { ...greek.catamaranBookingDetail } as Record<string, unknown>;
    delete legacy.booking;
    legacy.prepayment = greek.catamaranBookingDetail.booking;
    const parsed = ExpenseDetail.parse(legacy);
    expect(parsed.booking).toBeUndefined();
    expect("prepayment" in parsed).toBe(false);
  });

  it("money inside the booking is a STRING — a JSON number fails parse", () => {
    const numberMoney = {
      ...greek.catamaranBookingDetail,
      booking: { ...greek.catamaranBookingDetail.booking!, remaining: 190 },
    };
    expect(() => ExpenseDetail.parse(numberMoney)).toThrow();
  });

  it("a history row keeps its BookingSummary, so «(отменено)» and the full price can be read", () => {
    // The row's own `total` is only what has been PAID; without this summary the history line
    // would quote €50.00 for a €240.00 catamaran and call a cancelled booking active.
    const row = {
      ...greek.expenseRows[0],
      booking: { status: "cancelled", cancel_outcome: "burned", full_price: "240.00" },
    };
    expect(ExpenseRead.parse(row).booking).toEqual({
      status: "cancelled",
      cancel_outcome: "burned",
      full_price: "240.00",
    });
  });
});

// --------------------------------------------------------------------------- //
// Ф5 × the wire — «Что купили» survives the parse boundary under the SERVER's keys.
//
// The third instance of the same guard, and the one with the least cover of its own: no fixture
// carries a `shopping` block, `ShoppingComposition` is rendered straight off `result.shopping`,
// and the field is `.nullish()`. So a drift on any of these six names yields a card with no
// «Что купили» section, no console error and no failing test — the exact failure the Ф2 block
// above was written after. Names read off services.py::_serialize_shopping_composition.
// --------------------------------------------------------------------------- //
describe("dto — the shopping composition survives the parse boundary under the SERVER's keys (Ф5)", () => {
  // The archived «Рынок» list as the server emits it for the €23.80 market bill. Spread onto the
  // taverna detail because a parse boundary is about the KEYS: no expense-detail fixture carries a
  // composition, and inventing a second bill's server-computed breakdown just to hang six names
  // off it would be a fixture nobody could trust.
  const composition = {
    list: greek.SHOPPING_LIST_IDS.market,
    list_name: "Рынок",
    state: "archived",
    items: [
      { id: 7201, title: "Помидоры", qty_text: "1 кг", is_alcohol: false },
      { id: 7202, title: "Рецина", qty_text: "×2", is_alcohol: true },
    ],
  };
  const serverShape = { ...greek.tavernaDetail, shopping: composition };

  it("keeps `shopping` with its rows — list, list_name, state and the alcohol flag", () => {
    const parsed = ExpenseDetail.parse(serverShape);
    expect(parsed.shopping).toEqual(composition);
    // The two the chips are actually drawn from: the amber tint and the quantity suffix.
    expect(parsed.shopping?.items[1].is_alcohol).toBe(true);
    expect(parsed.shopping?.items[0].qty_text).toBe("1 кг");
  });

  it("drops a block sent under a different key instead of silently half-working", () => {
    const legacy = { ...greek.tavernaDetail, shopping_list: composition } as Record<
      string,
      unknown
    >;
    const parsed = ExpenseDetail.parse(legacy);
    expect(parsed.shopping).toBeUndefined();
    expect("shopping_list" in parsed).toBe(false);
  });

  it("is null for a bill entered by hand, and absent from a pre-Ф5 server", () => {
    expect(ExpenseDetail.parse({ ...greek.tavernaDetail, shopping: null }).shopping).toBeNull();
    expect(ExpenseDetail.parse(greek.tavernaDetail).shopping).toBeUndefined();
  });
});

// --------------------------------------------------------------------------- //
// Ф5 × the wire — `expense_status` survives the parse boundary.
//
// The card and the Л2 banner both point at the expense a checkout minted, and the expense detail
// endpoint is ACTIVE-only: delete that bill and the arrow leads to a 404. The server answers the
// question (apps/shopping/services.py::_expense_status), but zod SILENTLY STRIPS unknown keys —
// the same way `personal_items` vs `personal_line_items` killed the Ф2/Ф3 dish list with both
// halves green. So the name itself is the thing under test.
// --------------------------------------------------------------------------- //
describe("dto — the shopping card's `expense_status` survives the parse boundary (Ф5)", () => {
  const archived = {
    ...greek.shoppingListCards[2],
    expense: greek.EXPENSE_IDS.market,
    expense_status: "disabled",
  };

  it("keeps the status of the expense the list became, under the SERVER's key", () => {
    expect(ShoppingList.parse(archived).expense_status).toBe("disabled");
    expect(
      ShoppingList.parse({ ...archived, expense_status: "active" }).expense_status,
    ).toBe("active");
  });

  it("carries it onto the Л2 screen shape too — the banner asks the same question", () => {
    const detail = { ...greek.supermarketDetail, expense_status: "disabled" };
    expect(ShoppingListDetail.parse(detail).expense_status).toBe("disabled");
  });

  it("is null for a list that never became an expense, and for a pre-Ф7 server", () => {
    expect(ShoppingList.parse({ ...archived, expense_status: null }).expense_status).toBeNull();
    // The key absent entirely (older build): a card that cannot prove the bill is gone stays a
    // live link rather than taking the whole list screen down with a parse error.
    expect(ShoppingList.parse(greek.shoppingListCards[0]).expense_status).toBeNull();
  });

  it("rejects a status the ledger does not have, instead of passing it through", () => {
    expect(() => ShoppingList.parse({ ...archived, expense_status: "deleted" })).toThrow();
  });
});
