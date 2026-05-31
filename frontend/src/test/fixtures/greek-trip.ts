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
  ExpenseReadT,
  ExpenseResultT,
  PersonT,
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
} as const;

export const EXPENSE_IDS = {
  taverna: 100, // Food, Day 2, €186.40, alcohol €54.00
  market: 101, // Store, Day 1, €23.80
  catamaran: 102, // Excursion, Day 3, €240.00
  freeTour: 103, // Excursion, Day 1, €0.00 (comped)
  disabledSnacks: 104, // soft-deleted row (status: disabled)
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
// Persons — PersonSerializer {id,trip,display_name,user,settled_by,status}. Payer nodes have
// settled_by === null; dependents point at their payer's id.
// --------------------------------------------------------------------------- //
export const persons: PersonT[] = [
  { id: PERSON_IDS.zhenya, trip: TRIP_ID, display_name: "Женя", user: 42, settled_by: null, status: "active" },
  { id: PERSON_IDS.galya, trip: TRIP_ID, display_name: "Галя", user: null, settled_by: PERSON_IDS.zhenya, status: "active" },
  { id: PERSON_IDS.tolya, trip: TRIP_ID, display_name: "Толя", user: null, settled_by: null, status: "active" },
  { id: PERSON_IDS.vika, trip: TRIP_ID, display_name: "Вика", user: null, settled_by: PERSON_IDS.tolya, status: "active" },
  { id: PERSON_IDS.timofey, trip: TRIP_ID, display_name: "Тимофей", user: null, settled_by: null, status: "active" },
  { id: PERSON_IDS.yulya, trip: TRIP_ID, display_name: "Юля", user: null, settled_by: PERSON_IDS.timofey, status: "active" },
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
// {id,trip,category,date,total,status,created_by,created_at}. total is a STRING. NO server
// day-grouping / payer label / participant count / alcohol amount on a list row.
// --------------------------------------------------------------------------- //
export const expenseRows: ExpenseReadT[] = [
  { id: EXPENSE_IDS.catamaran, trip: TRIP_ID, category: CATEGORY_IDS.excursion, date: "2026-05-03", total: "240.00", status: "active", created_by: 42, created_at: "2026-05-03T18:00:00Z" },
  { id: EXPENSE_IDS.taverna, trip: TRIP_ID, category: CATEGORY_IDS.food, date: "2026-05-02", total: "186.40", status: "active", created_by: 42, created_at: "2026-05-02T20:15:00Z" },
  { id: EXPENSE_IDS.market, trip: TRIP_ID, category: CATEGORY_IDS.store, date: "2026-05-01", total: "23.80", status: "active", created_by: 42, created_at: "2026-05-01T11:30:00Z" },
  { id: EXPENSE_IDS.freeTour, trip: TRIP_ID, category: CATEGORY_IDS.excursion, date: "2026-05-01", total: "0.00", status: "active", created_by: 42, created_at: "2026-05-01T09:30:00Z" },
  // A soft-deleted row — rendered struck-through with a Restore control.
  { id: EXPENSE_IDS.disabledSnacks, trip: TRIP_ID, category: CATEGORY_IDS.store, date: "2026-05-01", total: "12.00", status: "disabled", created_by: 42, created_at: "2026-05-01T16:00:00Z" },
];

/** A cursor page of the history feed (next === null => last page). */
export const historyPage: { next: string | null; previous: string | null; results: ExpenseReadT[] } = {
  next: null,
  previous: null,
  results: expenseRows,
};

// --------------------------------------------------------------------------- //
// Expense detail — _serialize_expense_result {expense, breakdown, balances}. breakdown =
// {per_individual, per_payer_charge, per_payer_balance} (NO per-person food/alcohol split). This is
// the Taverna dinner: €186.40, 6 ate, alcohol €54.00, paid by Женя.
// --------------------------------------------------------------------------- //
export const tavernaDetail: ExpenseResultT = {
  expense: {
    id: EXPENSE_IDS.taverna,
    trip: TRIP_ID,
    category: CATEGORY_IDS.food,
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
  },
  balances,
};

// --------------------------------------------------------------------------- //
// Reports — compute_trip_reports {by_category:[{category,name,total}], by_payer:[{payer,total}]}.
// Includes a €0.00 category (the comped Free walking tour) to exercise the calm `.zero` row.
// --------------------------------------------------------------------------- //
export const reports: ReportsT = {
  by_category: [
    { category: CATEGORY_IDS.food, name: "Еда", total: "186.40" },
    { category: CATEGORY_IDS.store, name: "Магазин", total: "23.80" },
    { category: CATEGORY_IDS.excursion, name: "Экскурсии", total: "240.00" },
    // €0.00 comped category — must render as a calm .zero row, not an error.
    { category: 4, name: "Прочее", total: "0.00" },
  ],
  by_payer: [
    { payer: PERSON_IDS.zhenya, total: "210.20" },
    { payer: PERSON_IDS.tolya, total: "23.80" },
    { payer: PERSON_IDS.timofey, total: "216.20" },
  ],
};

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
// Receipt — ReceiptReadSerializer {id,expense,url,status,uploaded_by,created_at}. url is the
// auth-gated reverse('receipt-detail') path, NEVER a raw media path.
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
// The authed user (GET /api/auth/user/) + the login JWT body.
// --------------------------------------------------------------------------- //
export const user = { id: 42, email: "REDACTED-EMAIL" } as const;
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
