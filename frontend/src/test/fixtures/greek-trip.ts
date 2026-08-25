// greek-trip.ts — the verbatim "Greek Islands · 6 дней" sample data (design/SPEC.md), reconciled to
// the REAL Phase 2-4 DTO shapes (NOT the design's idealized shapes). This is the ground-truth test
// data for the rest of the phase: every MSW handler and component test runs against these.
//
// The 6 people are 3 married couples where one spouse settles for the pair, so there are 3 PAYER
// nodes (settled_by === null) and 3 dependents whose settled_by points at their payer:
//   Женя (payer, id 11)      Галя -> Женя   (id 12)
//   Толя (payer, id 13)      Вика -> Толя   (id 14)
//   Тимофей (payer, id 15)   Юля  -> Тимофей (id 16)
//
// Sample balances (SPEC.md, sums to zero): Женя +142.50, Тимофей −24.50, Толя −118.00; edges:
// Толя→Женя 100.00, Тимофей→Женя 42.50, Толя→Тимофей 18.00. Money is ALWAYS a STRING.
//
// Every export is typed via the inferred DTO types AND asserted to parse through its zod schema
// (see the parity block at the bottom + greek-trip.test.ts) so a drift from the real shape fails at
// build time and at test time.

import type {
  BalancesT,
  CategoryT,
  ExpenseDetailT,
  ExpenseMessageT,
  ExpenseReadT,
  PersonT,
  RemindersT,
  ReportsT,
  ReceiptReadT,
  SettlementT,
  TripT,
} from "../../api/dto";

// --------------------------------------------------------------------------- //
// Ids — stable across all fixtures.
// --------------------------------------------------------------------------- //
export const TRIP_ID = 1;

export const PERSON_IDS = {
  zhenya: 11, // payer
  galya: 12, // -> zhenya
  tolya: 13, // payer
  vika: 14, // -> tolya
  timofey: 15, // payer
  yulya: 16, // -> timofey
} as const;

export const CATEGORY_IDS = {
  food: 1,
  store: 2,
  excursion: 3,
  // UX-10 — a category the TRIP invented, not one of the three seeds. Present so every screen is
  // exercised against a list that is neither three rows long nor named from the known vocabulary.
  ferry: 4,
  // UX-10 — a REMOVED category. The list still returns it (an expense filed under it must keep
  // rendering its name), so every picker has to filter it out for itself.
  removedTaxi: 5,
  // Ф6 — the fourth default. `kind: "stay"`, which is what reveals the dates/address/deposit
  // fields in the form and the stay panel on the card.
  housing: 6,
} as const;

export const EXPENSE_IDS = {
  taverna: 100, // Food, Day 2, €186.40, alcohol €54.00
  market: 101, // Store, Day 1, €23.80
  catamaran: 102, // Excursion, Day 3, €240.00
  freeTour: 103, // Excursion, Day 1, €0.00 (comped)
  disabledSnacks: 104, // soft-deleted row (status: disabled)
  // Ф6 — the villa: €720 booked with a €216 deposit, 6 nights, an address, a listing and a €200
  // refundable deposit. The catamaran (102) doubles as the booking case: €240 held with €50.
  villa: 105,
} as const;

export const SETTLEMENT_ID = 200;
export const RECEIPT_ID = 300;

// --------------------------------------------------------------------------- //
// Trip — TripSerializer {id,name,currency,status,created_at}. NO minorUnits/members/payerNodes.
// --------------------------------------------------------------------------- //
export const trip: TripT = {
  id: TRIP_ID,
  name: "Greek Islands · 6 дней",
  currency: "EUR",
  status: "active",
  created_at: "2026-05-01T09:00:00Z",
};

// --------------------------------------------------------------------------- //
// Persons — PersonSerializer {id,trip,display_name,user,settled_by,status,photo_url}. Payer nodes
// have settled_by === null; dependents point at their payer's id.
//
// Ф4: only Женя has a photo, and only Женя has an account — that pairing is the product rule, not
// a fixture convenience (a participant with no account cannot have a photo, because nobody
// assigns someone else's face). It also makes every screen render the MIXED case by default —
// one photo among five sets of initials — which is the case Ф4 §P3 calls «норма» and the one a
// uniform fixture would never have exercised.
// --------------------------------------------------------------------------- //
export const ZHENYA_PHOTO_URL = "/api/users/42/photo/?v=abc123def456";

export const persons: PersonT[] = [
  { id: PERSON_IDS.zhenya, trip: TRIP_ID, display_name: "Женя", user: 42, settled_by: null, status: "active", photo_url: ZHENYA_PHOTO_URL },
  { id: PERSON_IDS.galya, trip: TRIP_ID, display_name: "Галя", user: null, settled_by: PERSON_IDS.zhenya, status: "active", photo_url: null },
  { id: PERSON_IDS.tolya, trip: TRIP_ID, display_name: "Толя", user: null, settled_by: null, status: "active", photo_url: null },
  { id: PERSON_IDS.vika, trip: TRIP_ID, display_name: "Вика", user: null, settled_by: PERSON_IDS.tolya, status: "active", photo_url: null },
  { id: PERSON_IDS.timofey, trip: TRIP_ID, display_name: "Тимофей", user: null, settled_by: null, status: "active", photo_url: null },
  { id: PERSON_IDS.yulya, trip: TRIP_ID, display_name: "Юля", user: null, settled_by: PERSON_IDS.timofey, status: "active", photo_url: null },
];

// --------------------------------------------------------------------------- //
// Balances — compute_trip_balances {per_payer:[{payer,balance}], edges:[{debtor,creditor,amount}]}.
// Money as strings; rolls up to the 3 payers; sums to zero.
// --------------------------------------------------------------------------- //
export const balances: BalancesT = {
  per_payer: [
    { payer: PERSON_IDS.zhenya, balance: "142.50" }, // owed
    { payer: PERSON_IDS.timofey, balance: "-24.50" },
    { payer: PERSON_IDS.tolya, balance: "-118.00" },
  ],
  edges: [
    { debtor: PERSON_IDS.tolya, creditor: PERSON_IDS.zhenya, amount: "100.00" },
    { debtor: PERSON_IDS.timofey, creditor: PERSON_IDS.zhenya, amount: "42.50" },
    { debtor: PERSON_IDS.tolya, creditor: PERSON_IDS.timofey, amount: "18.00" },
  ],
};

/** All-settled variant — empty edges => the celebrated "everyone is square" state. */
export const balancesAllSettled: BalancesT = {
  per_payer: [
    { payer: PERSON_IDS.zhenya, balance: "0.00" },
    { payer: PERSON_IDS.tolya, balance: "0.00" },
    { payer: PERSON_IDS.timofey, balance: "0.00" },
  ],
  edges: [], // empty => all settled
};

// --------------------------------------------------------------------------- //
// History — a flat Paginated(ExpenseRead) feed (active rows + one disabled row). ExpenseRead =
// {id,trip,category,title,date,total,status,payers,booking,created_by,created_at}. total is a STRING.
// `payers` (UX-11) is the row's list of payer PERSON IDS — the market run is deliberately a SPLIT
// bill (two payers) and the comped Free-walking-tour has none, so both meta readings are
// exercised. Still NO server day-grouping / participant count / alcohol amount on a list row.
//
// Ф6 — THE CATAMARAN ROW IS THE BOOKING, in the shape the server actually emits for it
// (tests/backend/test_bookings_api.py::TestFeedRow): `total` is the €50 DEPOSIT — the only money
// that has moved and the only money balances divide — and the €240 price lives in the `booking`
// summary beside it. It used to be a plain €240 two-payer excursion here while
// `catamaranBookingDetail` below told the €50 booking story under the SAME id, so a feed→card
// test read two different bills, and no feed test could tell «the row shows the price» from «the
// row shows the deposit»: in the fixture world they were one number.
// --------------------------------------------------------------------------- //
export const expenseRows: ExpenseReadT[] = [
  { id: EXPENSE_IDS.catamaran, trip: TRIP_ID, title: "Катамаран", category: CATEGORY_IDS.excursion, date: "2026-05-03", total: "50.00", status: "active", payers: [PERSON_IDS.zhenya], booking: { status: "booked", cancel_outcome: null, full_price: "240.00" }, created_by: 42, created_at: "2026-05-03T18:00:00Z" },
  { id: EXPENSE_IDS.taverna, trip: TRIP_ID, title: "Ужин в таверне", category: CATEGORY_IDS.food, date: "2026-05-02", total: "186.40", status: "active", payers: [PERSON_IDS.zhenya], created_by: 42, created_at: "2026-05-02T20:15:00Z" },
  { id: EXPENSE_IDS.market, trip: TRIP_ID, title: "", category: CATEGORY_IDS.store, date: "2026-05-01", total: "23.80", status: "active", payers: [PERSON_IDS.tolya, PERSON_IDS.vika], created_by: 42, created_at: "2026-05-01T11:30:00Z" },
  { id: EXPENSE_IDS.freeTour, trip: TRIP_ID, title: "", category: CATEGORY_IDS.excursion, date: "2026-05-01", total: "0.00", status: "active", payers: [], created_by: 42, created_at: "2026-05-01T09:30:00Z" },
  // A soft-deleted row — rendered struck-through with a Restore control.
  { id: EXPENSE_IDS.disabledSnacks, trip: TRIP_ID, title: "", category: CATEGORY_IDS.store, date: "2026-05-01", total: "12.00", status: "disabled", payers: [PERSON_IDS.timofey], created_by: 42, created_at: "2026-05-01T16:00:00Z" },
];

/**
 * The same catamaran row AFTER «Отменить бронь → Сгорела»: the expense stays ACTIVE on the €50 that
 * was already handed over (services.cancel_booking), only `booking.status` moves. This is the row
 * the brief requires to read «Катамаран (отменено)» — without the marker it is indistinguishable
 * from an ordinary paid excursion. Kept OUT of `expenseRows` (the feed carries the open booking),
 * so a test asks for it explicitly.
 */
export const burnedBookingRow: ExpenseReadT = {
  ...expenseRows[0],
  booking: { status: "cancelled", cancel_outcome: "burned", full_price: "240.00" },
};

/** A cursor page of the history feed (next === null => last page). */
export const historyPage: { next: string | null; previous: string | null; results: ExpenseReadT[] } = {
  next: null,
  previous: null,
  results: expenseRows,
};

// --------------------------------------------------------------------------- //
// Receipt — ReceiptReadSerializer {id,expense,url,status,uploaded_by,created_at}. url is the
// auth-gated reverse('receipt-detail') path, NEVER a raw media path. Declared BEFORE tavernaDetail
// because the enriched detail embeds it as its `receipt` sub-object (no temporal-dead-zone ref).
// --------------------------------------------------------------------------- //
export const receipt: ReceiptReadT = {
  id: RECEIPT_ID,
  expense: EXPENSE_IDS.taverna,
  url: `/api/receipts/${RECEIPT_ID}/`,
  status: "active",
  uploaded_by: 42,
  created_at: "2026-05-02T20:16:00Z",
};

// --------------------------------------------------------------------------- //
// Expense detail — the ENRICHED _serialize_expense_result (Plans 06-02/06-03 locked shape):
//   {expense, breakdown(+food_component/alcohol_component), participations, payments,
//    alcohol_lines, receipt, balances}.
// The components are NESTED in `breakdown`; the who-ate/drank/paid INPUT rows + the alcohol lines +
// the receipt are TOP-LEVEL (echoed from the stored ORM children, never derived from the shares).
// Every money/qty value is a STRING. This is the Taverna dinner: €186.40, 6 ate, 4 drank, alcohol
// €54.00 (food €132.40), one €54.00 by-volume alcohol line, paid in full by Женя, with a receipt.
// --------------------------------------------------------------------------- //
export const tavernaDetail: ExpenseDetailT = {
  expense: {
    id: EXPENSE_IDS.taverna,
    trip: TRIP_ID,
    category: CATEGORY_IDS.food,
    title: "Ужин в таверне",
    date: "2026-05-02",
    total: "186.40",
    status: "active",
  },
  breakdown: {
    // Each person's TOTAL share (6 ways; pennies via largest-remainder — sums to 186.40).
    per_individual: [
      { person: PERSON_IDS.zhenya, amount: "31.07" },
      { person: PERSON_IDS.galya, amount: "31.07" },
      { person: PERSON_IDS.tolya, amount: "31.07" },
      { person: PERSON_IDS.vika, amount: "31.07" },
      { person: PERSON_IDS.timofey, amount: "31.06" },
      { person: PERSON_IDS.yulya, amount: "31.06" },
    ],
    // Rolled up onto the 3 payer nodes (each couple = 2 shares).
    per_payer_charge: [
      { payer: PERSON_IDS.zhenya, amount: "62.14" },
      { payer: PERSON_IDS.tolya, amount: "62.14" },
      { payer: PERSON_IDS.timofey, amount: "62.12" },
    ],
    // Signed: Женя paid the whole bill (186.40) and is charged 62.14 => +124.26.
    per_payer_balance: [
      { payer: PERSON_IDS.zhenya, amount: "124.26" },
      { payer: PERSON_IDS.tolya, amount: "-62.14" },
      { payer: PERSON_IDS.timofey, amount: "-62.12" },
    ],
    // NEW (Plan 06-02): the food/alcohol split as decimal STRINGS (food = total − alcohol).
    food_component: "132.40",
    alcohol_component: "54.00",
    // The per-head display nominals (Ф3): 132.40 over six eaters distributes to 22.07 ×4 +
    // 22.06 ×2, so the nominal is the 22.07 nobody exceeds; 54.00 over four drinkers is 13.50.
    food_per_eater: "22.07",
    alcohol_per_drinker: "13.50",
    // What each WALLET fronted, resolved through the overlay — Женя paid the whole bill and is
    // himself a payer node, so here it matches `payments` below. It does NOT in general: when a
    // dependent pays, this is keyed by the payer they settle through and `payments` is not.
    per_payer_paid: [{ payer: PERSON_IDS.zhenya, amount: "186.40" }],
  },
  // Who ate / drank — echoed from the stored Participation rows (all 6 ate; 4 drank, not Галя/Вика).
  participations: [
    { person: PERSON_IDS.zhenya, ate: true, drank: true },
    { person: PERSON_IDS.galya, ate: true, drank: false },
    { person: PERSON_IDS.tolya, ate: true, drank: true },
    { person: PERSON_IDS.vika, ate: true, drank: false },
    { person: PERSON_IDS.timofey, ate: true, drank: true },
    { person: PERSON_IDS.yulya, ate: true, drank: true },
  ],
  // Who paid — Женя fronted the whole bill (money as a STRING).
  payments: [{ payer: PERSON_IDS.zhenya, amount: "186.40", recorded_by: null }],
  // The alcohol lines — one by-volume line (27.00 × 2.0000 = 54.00). unit_price + qty are STRINGS.
  alcohol_lines: [{ kind: "volume", unit_price: "27.00", qty: "2.0000" }],
  // The attached receipt — the full ReceiptRead shape (auth-gated url), or null when none.
  receipt,
  balances,
};

// --------------------------------------------------------------------------- //
// Ф2 — the SAME taverna bill with one personal line item («отдельное блюдо»).
//
// This is the flagship case of the whole phase, and it is the reason the dish layer exists:
// clearing someone's «ел» used to mean "she pays nothing", because the only two answers were
// «делим на всех» and «не участвует». Юля did not share the table's meze — she ordered her own
// plate — so the bill partitions into THREE layers instead of two:
//
//     общая еда €108.00 / 5 = €21.60   +   блюдо Юли €24.40   +   алкоголь €54.00 / 2 = €27.00
//     108.00 + 24.40 + 54.00 == 186.40                                   (the pinned arithmetic)
//
// Every number below is the SERVER's, mirrored verbatim from the backend's own flagship test
// (tests/backend/test_expenses_api.py::test_create_with_personal_item_returns_component_and_rows)
// so the fixture cannot drift from the engine: the dish is EXACT (it never passes through the
// largest-remainder allocator), the alcohol splits over the two drinkers, and only what is left
// over is shared food across the five eaters. Юля's €24.40 then rolls up WHOLE onto Тимофей's
// payer node (€21.60 of his own + her €24.40 = €46.00), undiluted — that roll-up is the claim the
// couples model rests on.
//
// WHY THIS IS A SECOND FIXTURE AND NOT AN EDIT TO `tavernaDetail`: the dishless bill above is
// asserted, value by value, by screens this phase does not own (the expense card reads its
// food_component 132.40 and its 31.07/31.06 shares). Both bills are real server responses; a
// dish is not a variant of a bill, it is a different bill. Consume THIS one wherever a dish must
// be on screen and leave the other one alone.
//
// ⚠ TYPE + PARSE BOUNDARY: `api/dto.ts` NOW declares both Ф2 response fields (it did not when
// this fixture was written, and the gap is why the dish row shipped dead once already — zod STRIPS
// every key it was not told about, so the card rendered nothing, threw nothing and failed nothing).
// It declares them the way a WIRE schema has to: `personal_items` optional (a pre-Ф2 server omits
// it) and each row's `person`/`title` optional (the reader still tolerates the brief's `member_id`
// spelling). The type below is the SERVER's shape stated exactly — both fields present, `person`
// and `title` required — so it stays declared HERE rather than imported: the fixture must keep
// asserting what the backend emits (docs/NEXT-STEPS.md §4.1), not the looser shape the parser
// tolerates. The guard that the two agree lives in api/dto.test.ts.
// --------------------------------------------------------------------------- //

/** One echoed dish row — `person` (never `member_id`), a display-only title, money as a string. */
export interface PersonalItemRowT {
  person: number;
  title: string;
  amount: string;
}

/**
 * The enriched detail PLUS the two ADDITIVE Ф2 response fields the backend always emits:
 * `breakdown.personal_component` ("0.00" on a dishless bill) and the top-level `personal_items`
 * ([] on a dishless bill), echoed from the stored PersonalItem rows and NEVER derived from the
 * shares — an owner's share is dish + alcohol, so a share cannot be read back as a dish amount.
 */
export type ExpenseDetailWithDishesT = Omit<ExpenseDetailT, "breakdown"> & {
  breakdown: ExpenseDetailT["breakdown"] & { personal_component: string };
  personal_items: PersonalItemRowT[];
};

/** The dish rows as the server echoes them back (the request may omit `title`; the echo cannot). */
export const tavernaPersonalItems: PersonalItemRowT[] = [
  { person: PERSON_IDS.yulya, title: "Отдельно: Юля", amount: "24.40" },
];

export const tavernaWithDishDetail: ExpenseDetailWithDishesT = {
  expense: {
    id: EXPENSE_IDS.taverna,
    trip: TRIP_ID,
    category: CATEGORY_IDS.food,
    title: "Ужин в таверне",
    date: "2026-05-02",
    total: "186.40",
    status: "active",
  },
  breakdown: {
    // Пять едоков по 21.60; Женя и Толя ещё по 27.00 алкоголя; Юля — только её блюдо, 24.40.
    per_individual: [
      { person: PERSON_IDS.zhenya, amount: "48.60" }, // 21.60 еда + 27.00 алкоголь
      { person: PERSON_IDS.galya, amount: "21.60" },
      { person: PERSON_IDS.tolya, amount: "48.60" }, // 21.60 еда + 27.00 алкоголь
      { person: PERSON_IDS.vika, amount: "21.60" },
      { person: PERSON_IDS.timofey, amount: "21.60" },
      { person: PERSON_IDS.yulya, amount: "24.40" }, // ТОЛЬКО её блюдо — общей еды она не ела
    ],
    // Rolled up onto the 3 payer nodes. Тимофей carries Юля's dish WHOLE: 21.60 + 24.40 = 46.00.
    per_payer_charge: [
      { payer: PERSON_IDS.zhenya, amount: "70.20" }, // 48.60 + Галя 21.60
      { payer: PERSON_IDS.tolya, amount: "70.20" }, // 48.60 + Вика 21.60
      { payer: PERSON_IDS.timofey, amount: "46.00" }, // 21.60 + Юля 24.40, undiluted
    ],
    // Signed: Женя fronted the whole 186.40 and is charged 70.20 => +116.20. Sums to zero.
    per_payer_balance: [
      { payer: PERSON_IDS.zhenya, amount: "116.20" },
      { payer: PERSON_IDS.tolya, amount: "-70.20" },
      { payer: PERSON_IDS.timofey, amount: "-46.00" },
    ],
    // The THREE components, as exact decimal strings: 108.00 + 54.00 + 24.40 == 186.40 (INV-2).
    food_component: "108.00",
    alcohol_component: "54.00",
    personal_component: "24.40",
  },
  // Юля is a participation row with `ate: false` — she is ON the bill (that is what makes her
  // dish legal at all: an owner with no participation row is PERSONAL_ITEM_UNKNOWN_PERSON), she
  // just ate none of the shared food. Two drinkers, so the alcohol is 54.00 / 2 = 27.00 each.
  participations: [
    { person: PERSON_IDS.zhenya, ate: true, drank: true },
    { person: PERSON_IDS.galya, ate: true, drank: false },
    { person: PERSON_IDS.tolya, ate: true, drank: true },
    { person: PERSON_IDS.vika, ate: true, drank: false },
    { person: PERSON_IDS.timofey, ate: true, drank: false },
    { person: PERSON_IDS.yulya, ate: false, drank: false },
  ],
  payments: [{ payer: PERSON_IDS.zhenya, amount: "186.40", recorded_by: null }],
  alcohol_lines: [{ kind: "volume", unit_price: "27.00", qty: "2.0000" }],
  personal_items: tavernaPersonalItems,
  receipt,
  balances,
};

// --------------------------------------------------------------------------- //
// Ф6 — THE BOOKING (Э1-Э4). The catamaran, re-told the way a prepaid booking actually is: a €240
// excursion held with a €50 deposit. The EXPENSE total is €50, because that is the money that has
// moved and the only thing balances are allowed to divide; the €240 lives in `booking.full_price`
// and every reading derived from it (remaining, projected_per_head) is a server string.
//
// Note that `breakdown` splits FIFTY euros over six people (8.34 ×2 + 8.33 ×4 — largest-remainder,
// summing to exactly 50.00), and `booking.projected_per_head` states the €40.00 the same six would
// carry once it is fully paid. Those two numbers being different IS the phase.
// --------------------------------------------------------------------------- //
export const catamaranBookingDetail: ExpenseDetailT = {
  expense: {
    id: EXPENSE_IDS.catamaran,
    trip: TRIP_ID,
    category: CATEGORY_IDS.excursion,
    title: "Катамаран",
    date: "2026-05-03",
    total: "50.00",
    status: "active",
  },
  breakdown: {
    per_individual: [
      { person: PERSON_IDS.zhenya, amount: "8.34" },
      { person: PERSON_IDS.galya, amount: "8.34" },
      { person: PERSON_IDS.tolya, amount: "8.33" },
      { person: PERSON_IDS.vika, amount: "8.33" },
      { person: PERSON_IDS.timofey, amount: "8.33" },
      { person: PERSON_IDS.yulya, amount: "8.33" },
    ],
    per_payer_charge: [
      { payer: PERSON_IDS.zhenya, amount: "16.68" },
      { payer: PERSON_IDS.tolya, amount: "16.66" },
      { payer: PERSON_IDS.timofey, amount: "16.66" },
    ],
    // Женя fronted the whole €50 deposit and is charged €16.68 of it => +33.32.
    per_payer_balance: [
      { payer: PERSON_IDS.zhenya, amount: "33.32" },
      { payer: PERSON_IDS.tolya, amount: "-16.66" },
      { payer: PERSON_IDS.timofey, amount: "-16.66" },
    ],
    food_component: "50.00",
    alcohol_component: "0.00",
    // 50.00 over six is 8.34 ×2 + 8.33 ×4, so the nominal nobody exceeds is 8.34.
    food_per_eater: "8.34",
    alcohol_per_drinker: null,
    per_payer_paid: [{ payer: PERSON_IDS.zhenya, amount: "50.00" }],
  },
  participations: [
    { person: PERSON_IDS.zhenya, ate: true, drank: false },
    { person: PERSON_IDS.galya, ate: true, drank: false },
    { person: PERSON_IDS.tolya, ate: true, drank: false },
    { person: PERSON_IDS.vika, ate: true, drank: false },
    { person: PERSON_IDS.timofey, ate: true, drank: false },
    { person: PERSON_IDS.yulya, ate: true, drank: false },
  ],
  payments: [{ payer: PERSON_IDS.zhenya, amount: "50.00", paid_on: "2026-05-03", recorded_by: null }],
  alcohol_lines: [],
  receipt: null,
  booking: {
    status: "booked",
    cancel_outcome: null,
    full_price: "240.00",
    paid: "50.00",
    remaining: "190.00",
    due_date: "2026-05-07",
    days_left: 4,
    projected_per_head: "40.00",
    check_in: null,
    check_out: null,
    nights: null,
    per_night: null,
    address: "",
    listing_url: "",
    deposit: null,
  },
  balances,
};

// --------------------------------------------------------------------------- //
// Ф6 — THE STAY (Ж1/Ж2). €720 villa, €216 down, 6 nights (20.08 → 26.08 = €120.00/night), an
// address with a route, a listing link, and a €200 refundable deposit that is NOT in the split —
// note it appears nowhere in `breakdown` and nowhere in `expense.total`.
// --------------------------------------------------------------------------- //
export const villaStayDetail: ExpenseDetailT = {
  expense: {
    id: EXPENSE_IDS.villa,
    trip: TRIP_ID,
    category: CATEGORY_IDS.housing,
    title: "Вилла в Ханье",
    date: "2026-05-01",
    total: "216.00",
    status: "active",
  },
  breakdown: {
    per_individual: [
      { person: PERSON_IDS.zhenya, amount: "36.00" },
      { person: PERSON_IDS.galya, amount: "36.00" },
      { person: PERSON_IDS.tolya, amount: "36.00" },
      { person: PERSON_IDS.vika, amount: "36.00" },
      { person: PERSON_IDS.timofey, amount: "36.00" },
      { person: PERSON_IDS.yulya, amount: "36.00" },
    ],
    per_payer_charge: [
      { payer: PERSON_IDS.zhenya, amount: "72.00" },
      { payer: PERSON_IDS.tolya, amount: "72.00" },
      { payer: PERSON_IDS.timofey, amount: "72.00" },
    ],
    // Толя fronted the €216 deposit and is charged €72 of it => +144.00.
    per_payer_balance: [
      { payer: PERSON_IDS.tolya, amount: "144.00" },
      { payer: PERSON_IDS.zhenya, amount: "-72.00" },
      { payer: PERSON_IDS.timofey, amount: "-72.00" },
    ],
    food_component: "216.00",
    alcohol_component: "0.00",
    food_per_eater: "36.00",
    alcohol_per_drinker: null,
    per_payer_paid: [{ payer: PERSON_IDS.tolya, amount: "216.00" }],
  },
  participations: [
    { person: PERSON_IDS.zhenya, ate: true, drank: false },
    { person: PERSON_IDS.galya, ate: true, drank: false },
    { person: PERSON_IDS.tolya, ate: true, drank: false },
    { person: PERSON_IDS.vika, ate: true, drank: false },
    { person: PERSON_IDS.timofey, ate: true, drank: false },
    { person: PERSON_IDS.yulya, ate: true, drank: false },
  ],
  payments: [{ payer: PERSON_IDS.tolya, amount: "216.00", paid_on: "2026-05-01", recorded_by: null }],
  alcohol_lines: [],
  receipt: null,
  booking: {
    status: "booked",
    cancel_outcome: null,
    full_price: "720.00",
    paid: "216.00",
    remaining: "504.00",
    due_date: "2026-08-20",
    days_left: 11,
    projected_per_head: "120.00",
    check_in: "2026-08-20",
    check_out: "2026-08-26",
    nights: 6,
    per_night: "120.00",
    address: "Chania, Theotokopoulou 43",
    listing_url: "booking.com/villa-chania-old-town",
    // `returned_by` is null because the deposit has NOT come back yet — it is the actor who claims
    // the return, so it only ever arrives together with `returned_at`.
    deposit: {
      amount: "200.00",
      holder: PERSON_IDS.tolya,
      returned_at: null,
      returned_by: null,
    },
  },
  balances,
};

// --------------------------------------------------------------------------- //
// Ф6 — the villa's discussion thread (Ж2): two messages plus one PINNED reminder. The pin is the
// first row and carries `pin_at`; exactly one message per expense may.
// --------------------------------------------------------------------------- //
export const villaMessages: ExpenseMessageT[] = [
  {
    id: 601,
    expense: EXPENSE_IDS.villa,
    author: 42,
    author_person: PERSON_IDS.zhenya,
    author_name: "Женя",
    text: "Выезд до 15:00, ключи — в бокс у двери",
    created_at: "2026-08-21T09:10:00Z",
    pin_at: "2026-08-26T09:00:00Z",
    pinned_by: 42,
    status: "active",
  },
  {
    id: 602,
    expense: EXPENSE_IDS.villa,
    author: 43,
    author_person: PERSON_IDS.yulya,
    author_name: "Юля",
    text: "Нашла паркинг за углом — €8 в сутки, точку кинула в карту",
    created_at: "2026-08-21T14:02:00Z",
    pin_at: null,
    pinned_by: null,
    status: "active",
  },
  {
    id: 603,
    expense: EXPENSE_IDS.villa,
    author: 44,
    author_person: PERSON_IDS.tolya,
    author_name: "Толя",
    text: "Отдал хозяину залог наличкой при заселении",
    created_at: "2026-08-21T16:40:00Z",
    pin_at: null,
    pinned_by: null,
    status: "active",
  },
];

// --------------------------------------------------------------------------- //
// Ф6 — GET /trips/:id/reminders/ (Э3). ONE open booking, so the balances screen renders the FULL
// banner; `remindersTwoBookings` below is the collapsed «2 брони ждут остатка — €694.00» case.
// `outstanding_total` is stated verbatim rather than derived, for the same reason the screen never
// derives it: the client does not add money up.
// --------------------------------------------------------------------------- //
export const reminders: RemindersT = {
  bookings: [
    {
      expense: EXPENSE_IDS.catamaran,
      title: "Катамаран",
      category_name: "Экскурсии",
      full_price: "240.00",
      paid: "50.00",
      remaining: "190.00",
      due_date: "2026-05-07",
      days_left: 4,
    },
  ],
  outstanding_total: "190.00",
  pins: [],
};

/**
 * The DEFAULT MSW response: nothing outstanding.
 *
 * Deliberately the default rather than `reminders` below, because a booking banner is an EXCEPTION
 * on the balances screen — most trips at most moments have none — and making the exception the
 * default would put an amber banner (and two more money values) on top of every unrelated balances
 * test. Tests about the banner opt in with `server.use`.
 */
export const remindersNone: RemindersT = {
  bookings: [],
  outstanding_total: "0.00",
  pins: [],
};

/** Two open bookings + a due pin — the collapsed banner plus a reminder banner. */
export const remindersTwoBookings: RemindersT = {
  bookings: [
    ...reminders.bookings,
    {
      expense: EXPENSE_IDS.villa,
      title: "Вилла в Ханье",
      category_name: "Жильё",
      full_price: "720.00",
      paid: "216.00",
      remaining: "504.00",
      due_date: "2026-08-20",
      days_left: -1,
    },
  ],
  outstanding_total: "694.00",
  pins: [
    {
      expense: EXPENSE_IDS.villa,
      expense_title: "Вилла в Ханье",
      message: 601,
      text: "Выезд до 15:00, ключи — в бокс у двери",
      pinned_by: "Женя",
      pin_at: "2026-08-26T09:00:00Z",
    },
  ],
};

// --------------------------------------------------------------------------- //
// Reports — compute_trip_reports {grand_total, expense_count, by_category:[{category,name,total,
// count,alcohol_total}], by_payer:[{payer,total}]}. Includes a €0.00 category (the comped Free
// walking tour) to exercise the calm `.zero` row.
//
// grand_total is the SERVER's sum (186.40 + 23.80 + 240.00 + 0.00 = 450.20) — the fixture states
// it verbatim rather than deriving it, for the same reason the screen does not: the client never
// adds money up.
//
// The payload describes its OWN five-bill ledger (Еда holds two of them), not the four active rows
// of `expenseRows` above — the two fixtures serve different screens and have always been written
// independently. What it may NOT do is disagree with ITSELF: `compute_trip_reports` derives
// `expense_count` and every row's `count` from one pass over the same list, so a fixture where
// they do not add up is a response the server cannot produce, and a test asserting against it
// would not catch a real drift between the two counts.
// --------------------------------------------------------------------------- //
export const reports: ReportsT = {
  grand_total: "450.20",
  expense_count: 5, // == 2 + 1 + 1 + 1, the per-category counts below
  by_category: [
    { category: CATEGORY_IDS.food, name: "Еда", total: "186.40", count: 2, alcohol_total: "54.00" },
    { category: CATEGORY_IDS.store, name: "Магазин", total: "23.80", count: 1, alcohol_total: "0.00" },
    { category: CATEGORY_IDS.excursion, name: "Экскурсии", total: "240.00", count: 1, alcohol_total: "0.00" },
    // €0.00 comped category — must render as a calm .zero row, not an error.
    { category: 4, name: "Прочее", total: "0.00", count: 1, alcohol_total: "0.00" },
  ],
  by_payer: [
    { payer: PERSON_IDS.zhenya, total: "210.20" },
    { payer: PERSON_IDS.tolya, total: "23.80" },
    { payer: PERSON_IDS.timofey, total: "216.20" },
  ],
};

// --------------------------------------------------------------------------- //
// Categories — GET /api/categories/?trip= (CategorySerializer {id,name,supports_alcohol,status}).
// A PLAIN array (not paginated). Names match the reports vocabulary ("Еда"/"Магазин"/"Экскурсии").
// «Еда» is the only one that supports the alcohol sub-split, and that flag — NOT the name — is what
// reveals the «кто ел»/алкоголь steps in the survey (UX-10).
//
// The list deliberately carries FIVE rows, not three: a trip-invented «Паром» (so the picker is
// proven to render N tiles rather than a hardcoded 3) and a REMOVED «Такси» (so every consumer is
// proven to filter tombstones out of a choice while still resolving their name in history).
// --------------------------------------------------------------------------- //
export const categories: CategoryT[] = [
  { id: CATEGORY_IDS.food, name: "Еда", supports_alcohol: true, kind: "plain", status: "active" },
  { id: CATEGORY_IDS.store, name: "Магазин", supports_alcohol: false, kind: "plain", status: "active" },
  // Ф6 — «Экскурсии» takes the prepayment pattern, «Жильё» takes that plus a roof. Everything else
  // stays "plain", so the picker is exercised against all three entry shapes at once.
  { id: CATEGORY_IDS.excursion, name: "Экскурсии", supports_alcohol: false, kind: "booking", status: "active" },
  { id: CATEGORY_IDS.ferry, name: "Паром", supports_alcohol: false, kind: "plain", status: "active" },
  { id: CATEGORY_IDS.removedTaxi, name: "Такси", supports_alcohol: false, kind: "plain", status: "disabled" },
  { id: CATEGORY_IDS.housing, name: "Жильё", supports_alcohol: false, kind: "stay", status: "active" },
];

// --------------------------------------------------------------------------- //
// Settlements — SettlementSerializer {id,trip,from_payer,to_payer,amount,date,status,created_by,
// created_at}. NO `note` field. SPEC: Толя → Женя €50.00 (Day 4).
// --------------------------------------------------------------------------- //
export const settlements: SettlementT[] = [
  {
    id: SETTLEMENT_ID,
    trip: TRIP_ID,
    from_payer: PERSON_IDS.tolya,
    to_payer: PERSON_IDS.zhenya,
    amount: "50.00",
    date: "2026-05-04",
    status: "active",
    created_by: 42,
    created_at: "2026-05-04T19:00:00Z",
  },
];

/** A cursor page of the settlement feed. */
export const settlementsPage: { next: string | null; previous: string | null; results: SettlementT[] } = {
  next: null,
  previous: null,
  results: settlements,
};

// --------------------------------------------------------------------------- //
// The authed user (GET /api/auth/user/) + the login JWT body.
// --------------------------------------------------------------------------- //
// The signed-in account. Ф4 gave it a name and a photo — the same photo Женя's participant row
// carries, because they are the same person (person 11 has `user: 42`).
export const user = {
  id: 42,
  email: "REDACTED-EMAIL",
  display_name: "Женя",
  photo_url: ZHENYA_PHOTO_URL,
} as const;
export const jwt = { access: "header.payload.sig", refresh: "header.payload.sig", user } as const;

// --------------------------------------------------------------------------- //
// NEGATIVE fixture (don't-trust-the-wire): a malformed/legacy-shaped balances payload using the
// DESIGN field names (perPayer/payerId/net, fromPayerId/toPayerId) + money as numbers. It MUST
// FAIL Balances.safeParse — greek-trip.test.ts asserts this.
// --------------------------------------------------------------------------- //
export const legacyBalancesPayload = {
  perPayer: [{ payerId: PERSON_IDS.zhenya, net: 142.5 }],
  edges: [{ fromPayerId: PERSON_IDS.tolya, toPayerId: PERSON_IDS.zhenya, amount: 100.0 }],
};

// --------------------------------------------------------------------------- //
// Invitations (MEMBER-02) — InvitationSerializer {id, person, person_display_name, created_at,
// expires_at, accepted_at}. The create response additionally carries the raw token ONCE, which
// is the only place it ever exists (the server stores only its SHA-256).
// --------------------------------------------------------------------------- //
export const INVITE_TOKEN = "vJ8kQ2mR7xN4pL0sT6wY1zA5bC3dE9fG-hI2jK4lM8n";

export const invitations = [
  {
    id: 501,
    person: PERSON_IDS.galya,
    person_display_name: "Галя",
    created_at: "2026-08-18T10:00:00Z",
    expires_at: "2026-09-01T10:00:00Z",
    accepted_at: null,
  },
];

export const invitationCreated = {
  id: 502,
  person: PERSON_IDS.tolya,
  person_display_name: "Толя",
  created_at: "2026-08-19T10:00:00Z",
  expires_at: "2026-09-02T10:00:00Z",
  accepted_at: null,
  token: INVITE_TOKEN,
  invite_path: `/invite/${INVITE_TOKEN}`,
};

export const invitePreview = {
  trip_name: trip.name,
  currency: trip.currency,
  person_display_name: "Галя",
  expires_at: "2026-09-01T10:00:00Z",
};

// --------------------------------------------------------------------------- //
// Ф5 — shopping lists. Two active lists and one archived (the one that became the €23.80 market
// expense), shaped exactly like apps/shopping/services.serialize_list / serialize_item.
//
// The «Супермаркет» list is the Л2 mockup verbatim: 12 rows, 7 of them in the basket, one alcohol
// row, and Толя + Вика present. That is what makes it worth a fixture — it exercises the progress
// count, the basket partition, the alcohol collection at checkout and the presence line at once.
// --------------------------------------------------------------------------- //
export const SHOPPING_LIST_IDS = {
  supermarket: 700,
  wine: 701,
  market: 702, // archived → EXPENSE_IDS.market
} as const;

/** One row, with the people the design puts on it: who added it, who rewrote it, who ticked it. */
function listItem(
  id: number,
  title: string,
  opts: {
    list?: number;
    qty?: string;
    alcohol?: boolean;
    addedBy?: number;
    /** Who last REWROTE the row — a second face, never a replacement for `addedBy`. */
    editedBy?: number;
    checkedBy?: number;
    at?: string;
  } = {},
) {
  const checked = opts.checkedBy != null;
  const at = opts.at ?? "2026-08-21T09:00:00.000Z";
  return {
    id,
    list: opts.list ?? SHOPPING_LIST_IDS.supermarket,
    title,
    qty_text: opts.qty ?? "",
    is_alcohol: opts.alcohol ?? false,
    added_by_person: opts.addedBy ?? PERSON_IDS.yulya,
    // Null is the normal state: almost no row is ever rewritten.
    edited_by_person: opts.editedBy ?? null,
    is_checked: checked,
    checked_by_person: opts.checkedBy ?? null,
    checked_at: checked ? at : null,
    state_at: at,
  };
}

export const supermarketItems = [
  listItem(7001, "Оливки", { addedBy: PERSON_IDS.yulya }),
  listItem(7002, "Персики", { qty: "2 кг", addedBy: PERSON_IDS.timofey }),
  listItem(7003, "Масло оливковое", { addedBy: PERSON_IDS.tolya }),
  listItem(7004, "Бумажные полотенца", { addedBy: PERSON_IDS.yulya }),
  listItem(7005, "Вино розовое", { alcohol: true, addedBy: PERSON_IDS.zhenya }),
  listItem(7006, "Вода 6 л", { qty: "×2", addedBy: PERSON_IDS.zhenya, checkedBy: PERSON_IDS.vika }),
  listItem(7007, "Хлеб", { addedBy: PERSON_IDS.galya, checkedBy: PERSON_IDS.tolya }),
  listItem(7008, "Пиво", { qty: "×6", alcohol: true, addedBy: PERSON_IDS.timofey, checkedBy: PERSON_IDS.tolya }),
  listItem(7009, "Сыр фета", { addedBy: PERSON_IDS.zhenya, checkedBy: PERSON_IDS.vika }),
  listItem(7010, "Помидоры", { qty: "1 кг", addedBy: PERSON_IDS.galya, checkedBy: PERSON_IDS.galya }),
  listItem(7011, "Кофе", { addedBy: PERSON_IDS.tolya, checkedBy: PERSON_IDS.tolya }),
  listItem(7012, "Йогурты", { qty: "×6", addedBy: PERSON_IDS.yulya, checkedBy: PERSON_IDS.yulya }),
];

export const shoppingListCards = [
  {
    id: SHOPPING_LIST_IDS.supermarket,
    trip: TRIP_ID,
    name: "Супермаркет",
    is_alcohol: false,
    state: "active" as const,
    archived_at: null,
    expense: null,
    // NULL, but PRESENT. `serialize_list` (apps/shopping/services.py) emits `expense_status` on
    // EVERY card — `None` for a list that never became an expense, "active"/"disabled" otherwise.
    // A fixture that omits the key models a server that no longer exists, and zod's `.default(null)`
    // makes the lie invisible: the parse succeeds either way, so a screen reading the key would be
    // green here and wrong in production. That is finding 33 in miniature.
    expense_status: null,
    total_count: 12,
    open_count: 5,
    updated_at: "2026-08-21T09:05:00.000Z",
    present: [PERSON_IDS.tolya, PERSON_IDS.vika],
  },
  {
    id: SHOPPING_LIST_IDS.wine,
    trip: TRIP_ID,
    name: "Винный магазин",
    is_alcohol: true,
    state: "active" as const,
    archived_at: null,
    expense: null,
    expense_status: null,
    total_count: 4,
    open_count: 4,
    updated_at: "2026-08-20T18:00:00.000Z",
    present: [],
  },
  {
    id: SHOPPING_LIST_IDS.market,
    trip: TRIP_ID,
    name: "Рынок",
    is_alcohol: false,
    state: "archived" as const,
    archived_at: "2026-08-21T11:00:00.000Z",
    expense: EXPENSE_IDS.market,
    // The €23.80 market run: `ledgerRows` carries it with status "active", so the status of the
    // expense this list became is "active" too — the card draws a live arrow to it.
    expense_status: "active" as const,
    total_count: 6,
    open_count: 0,
    updated_at: "2026-08-21T11:00:00.000Z",
    present: [],
  },
];

/** GET /api/shopping/lists/:id/ — the card plus every row. */
export const supermarketDetail = {
  ...shoppingListCards[0],
  items: supermarketItems,
};

export const wineDetail = {
  ...shoppingListCards[1],
  items: [
    listItem(7101, "Узо", { list: SHOPPING_LIST_IDS.wine, alcohol: true }),
    listItem(7102, "Рецина", { list: SHOPPING_LIST_IDS.wine, alcohol: true }),
    listItem(7103, "Метакса", { list: SHOPPING_LIST_IDS.wine, alcohol: true }),
    listItem(7104, "Ципуро", { list: SHOPPING_LIST_IDS.wine, alcohol: true }),
  ],
};
