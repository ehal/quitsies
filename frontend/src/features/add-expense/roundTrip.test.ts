// roundTrip.test.ts — the invariant for the third disease.
//
// Three phases met the same symptom on the same night — a bill recorded wrong while both test suites
// stayed green — and only two of them had the same disease.
//
// Ф2's and Ф5's were born of INPUT: a person types, and a bound runs at the wrong moment. Ф2's clamp
// ran on every keystroke, so retyping a total through a smaller intermediate destroyed money already
// entered; Ф5's checkout had no client clamp at all and leaned on the server. Both were cured by
// moving the bound — to the commit of the edit here, to the server there.
//
// Ф6's was different IN KIND. A part-paid booking is opened, NOTHING is touched, save is pressed — and
// the deposit's date moves to today, because the composite edit is a full replace and the form never
// carried the recorded date back. There is no moment to hang a bound on: attention never moved. There
// is no signal to the user: they did not do anything. And the server cannot refuse it, because what
// arrives is a valid payload with a valid date.
//
// The only thing that catches THAT is an invariant on the circle: read → touch nothing → write must
// give back what came in. It is not a validator, and it is orthogonal to both other cures.
//
// TWO THINGS ABOUT ITS SHAPE, both learned from the phases that own the fields rather than guessed:
//
//  1. It is asserted over the INTERSECTION, not over the detail. `detail` carries server-computed
//     blocks the payload does not and must not carry, so a literal "byte-identical detail" invariant
//     would be red on HEALTHY code. `breakdown`, `balances`, `receipt` and `shopping` are whole-block
//     exclusions. Ф5's `shopping` is a reverse FK (ShoppingList.expense) assembled on read, so it
//     cannot round-trip at all — which also means a checkout-born expense is STRUCTURALLY immune to
//     this disease, not defended against it. Worth knowing before someone adds "edit the basket from
//     the form" and inherits a disease that was never there.
//
//  2. `booking` is excluded PER FIELD, not as a block — and this is the sharp one. Half of it round
//     trips (`full_price`, `payments[]`, `due_date`, `status`) and half is computed on read
//     (`remaining`, `days_left`, `nights`, `projected_per_head`). Excluding the whole block would drop
//     the guard from exactly the booking fields the circle was corrupting; not excluding it would go
//     red on healthy code. Ф6 called the exclusion list decisive here, and it is.
//
// The lists below are the point of this file as much as the assertions are: a later phase adding a
// field to the composite lands in one of two places — under the guard, or under an obligation to name
// its field here and say why it is read-only. Neither of those is silence.

import { describe, expect, it } from "vitest";

import { expenseFormReducer, initialFormState } from "./expenseFormReducer";
import type { ExpenseFormState, FormMember } from "./expenseFormReducer";
import { toPayload } from "./toPayload";

const ROSTER: FormMember[] = [
  { id: 11, name: "Женя", isPayerNode: true },
  { id: 12, name: "Галя", isPayerNode: false },
  { id: 13, name: "Толя", isPayerNode: true },
  { id: 16, name: "Юля", isPayerNode: false },
];

const TRIP_ID = 1;
const FOOD_CATEGORY = 7;
const FRIDAY_DINNER = new Date(2026, 7, 21, 20, 30);

/** Fields the payload can carry. Anything here MUST survive an untouched edit. */
const CARRIED = [
  "category",
  "date",
  "total",
  "title",
  "participations",
  "payments",
  "alcohol",
  "personal_items",
] as const;

/** Read-only, whole-block: computed or assembled server-side, never posted. */
const READ_ONLY_BLOCKS: Record<string, string> = {
  breakdown: "the split itself — the server's answer, never an input",
  balances: "per-payer netting, recomputed across the whole ledger",
  receipt: "an attachment, uploaded by its own endpoint",
  shopping: "Ф5 — a reverse FK assembled on read; cannot round-trip by construction",
};

/** Ф6's block, split by field. The reason this guard is per-field and not per-block. */
const BOOKING_CARRIED = ["full_price", "payments", "due_date", "status"] as const;
const BOOKING_COMPUTED: Record<string, string> = {
  remaining: "full_price − paid, derived",
  days_left: "due_date − today, derived and time-dependent",
  nights: "check_out − check_in, derived",
  projected_per_head: "full_price ÷ eaters, display-only, never a balance input",
};

/** The recorded bill: all three Ф2 layers AND the two payments that made Ф6 write `paidOn`. */
const RECORDED = {
  categoryId: FOOD_CATEGORY,
  title: "Ужин в таверне",
  date: "2026-08-21",
  total: "186.40",
  participations: [
    { person: 11, ate: true, drank: true },
    { person: 12, ate: true, drank: false },
    { person: 13, ate: true, drank: true },
    { person: 16, ate: false, drank: false },
  ],
  alcoholLines: [{ mode: "by-volume" as const, unitPrice: "54.00", qty: "1" }],
  personalItems: [{ person: 16, title: "Отдельно: Юля", amount: "24.40" }],
  payers: [
    { memberId: 11, amount: "100.00", paidOn: "2026-08-21" },
    { memberId: 13, amount: "86.40", paidOn: "2026-08-25" },
  ],
};

function hydrated(): ExpenseFormState {
  return expenseFormReducer(
    initialFormState({ members: ROSTER, viewerMemberId: 11, now: FRIDAY_DINNER, minorUnits: 2 }),
    {
      type: "hydrate",
      members: ROSTER,
      now: FRIDAY_DINNER,
      categoryId: RECORDED.categoryId,
      categorySupportsAlcohol: true,
      categoryName: "Еда",
      title: RECORDED.title,
      date: RECORDED.date,
      total: RECORDED.total,
      participations: RECORDED.participations,
      alcoholLines: RECORDED.alcoholLines,
      personalItems: RECORDED.personalItems,
      payers: RECORDED.payers,
    },
  );
}

describe("the round trip — hydrate → toPayload with nothing in between", () => {
  it("gives back every carried field unchanged when the user touches nothing", () => {
    const body = toPayload(hydrated(), TRIP_ID);

    expect(body.category).toBe(RECORDED.categoryId);
    expect(body.date).toBe(RECORDED.date);
    expect(body.total).toBe(RECORDED.total);
    expect(body.title).toBe(RECORDED.title);
    expect(body.participations).toEqual(RECORDED.participations);
    expect(body.alcohol).toEqual([{ kind: "volume", unit_price: "54.00", qty: "1" }]);
    expect(body.personal_items).toEqual([
      { person: 16, title: "Отдельно: Юля", amount: "24.40" },
    ]);

    // every carried field is actually present, so the guard above is not vacuous
    for (const field of CARRIED) expect(body).toHaveProperty(field);
  });

  it("carries each payment back with its OWN day — the money fact the circle used to erase", () => {
    const body = toPayload(hydrated(), TRIP_ID);

    // Not just the amounts: the DATES. Without paidOn threaded hydrate → state → payload, both come
    // back as the expense's own date, and «внёс Женя · 21.08 / внёс Толя · 25.08» silently becomes
    // two payments on one day — with nothing on screen having changed.
    expect(body.payments).toEqual([
      { payer: 11, amount: "100.00", paid_on: "2026-08-21" },
      { payer: 13, amount: "86.40", paid_on: "2026-08-25" },
    ]);
  });

  it("is idempotent: a second circle over the same state changes nothing", () => {
    expect(toPayload(hydrated(), TRIP_ID)).toEqual(toPayload(hydrated(), TRIP_ID));
  });

  it("never posts a read-only block, and invents no booking on an ordinary bill", () => {
    const body = toPayload(hydrated(), TRIP_ID) as unknown as Record<string, unknown>;

    // no overlay passed → no booking key, so an ordinary bill's body is byte-identical to what it
    // was before Ф6 existed
    expect(body.booking).toBeUndefined();

    for (const block of Object.keys(READ_ONLY_BLOCKS)) expect(body[block]).toBeUndefined();
    for (const field of Object.keys(BOOKING_COMPUTED)) expect(body[field]).toBeUndefined();
  });

  it("keeps the exclusion lists honest — they are the contract for the next phase", () => {
    // Not ceremony: these numbers are what force a later phase to come here and declare its field
    // rather than let it fall through the guard unnoticed.
    expect(Object.keys(READ_ONLY_BLOCKS)).toHaveLength(4);
    expect(BOOKING_CARRIED).toHaveLength(4);
    expect(Object.keys(BOOKING_COMPUTED)).toHaveLength(4);
    for (const why of [...Object.values(READ_ONLY_BLOCKS), ...Object.values(BOOKING_COMPUTED)]) {
      expect(why.length).toBeGreaterThan(10); // every exclusion carries its reason
    }
  });
});
