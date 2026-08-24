// expenseFormReducer.test.ts — the executable spec for the v2 expense-form state machine.
//
// TWO JOBS. The first is the eight invariants inherited from surveyReducer.test.ts, whose 465 lines
// are deleted with the survey they described. Those lines were not decoration: each protected a bug
// that had actually shipped — the roster-vs-categories race that wiped the chosen category, the
// hydration default that silently re-included a member added after the bill, the payer mirror that
// made every expense cost three moves instead of one. The MACHINE is new; the PROPERTIES are not,
// and each one is pinned below under the invariant number the port carried it under.
//
// The second job is the v2 behaviour the brief adds: the auto-title's regenerate-until-edited rule
// (pattern 12), the elastic primary payer with its freeze/«Выровнять» pair (pattern 13), the
// «Отдельные блюда» visibility ladder (Ш4/pattern 14), and the reconcile-on-total-change that closes
// the hole the clamps leave open — every входное значение was legal when it was made, and the total
// moved afterwards.
//
// The arithmetic itself is NOT re-tested here: autoTitle.test.ts, payerBalance.test.ts,
// componentClamps.test.ts and tally.test.ts own it (2000+ lines between them). What these tests pin
// is that the reducer CALLS them, with the right arguments, at the right moment, and writes the
// answer back into the right field.

import { describe, expect, it } from "vitest";

import { reconcileComponents } from "./componentClamps";
import {
  alcoholMinorOf,
  dishesMinorOf,
  dishOwnerCandidates,
  drinkers,
  eaters,
  expenseFormReducer,
  formatMinorUnits,
  includedMembers,
  initialFormState,
  payerAmountFor,
  commitTotalEdit,
  payerAmounts,
  payerBalanceInputFor,
  sectionForStep,
  sharedFoodMinorOf,
  showPersonalItems,
  totalMinorOf,
} from "./expenseFormReducer";
import type { ExpenseFormAction, ExpenseFormState, FormMember } from "./expenseFormReducer";
import { counterStateFor } from "./payerBalance";

// The 3-couple Greek roster (payer nodes + dependents) — the canonical economic subject.
const ROSTER: FormMember[] = [
  { id: 11, name: "Женя", isPayerNode: true },
  { id: 12, name: "Галя", isPayerNode: false },
  { id: 13, name: "Толя", isPayerNode: true },
  { id: 14, name: "Вика", isPayerNode: false },
  { id: 15, name: "Тимофей", isPayerNode: true },
  { id: 16, name: "Юля", isPayerNode: false },
];

const ALL_IDS = ROSTER.map((m) => m.id);

// Real server category ids — arbitrary on purpose. What a category MEANS to the form is its
// `supports_alcohol` flag and its name, never a closed 'food'|'store' slug set.
const FOOD = { id: 7, name: "Еда", supportsAlcohol: true };
const STORE = { id: 8, name: "Магазин", supportsAlcohol: false };

/** The artboards' moment: Friday 21 August 2026, 20:30 local — «Ужин в пятницу, 21.08». */
const FRIDAY_DINNER = new Date(2026, 7, 21, 20, 30);

function seed(extra?: { viewerMemberId?: number; existingTitles?: string[] }): ExpenseFormState {
  return initialFormState({
    members: ROSTER,
    now: FRIDAY_DINNER,
    viewerMemberId: extra?.viewerMemberId,
    existingTitles: extra?.existingTitles,
  });
}

/** Seeded + a food category chosen — where most of these tests start. */
function food(extra?: { existingTitles?: string[] }): ExpenseFormState {
  return expenseFormReducer(seed(extra), {
    type: "setCategory",
    categoryId: FOOD.id,
    supportsAlcohol: FOOD.supportsAlcohol,
    name: FOOD.name,
  });
}

/** Apply actions in order (the reducer is pure, so this is a plain fold). */
function run(state: ExpenseFormState, ...actions: ExpenseFormAction[]): ExpenseFormState {
  return actions.reduce(expenseFormReducer, state);
}

/**
 * The flagship taverna bill (Ш4): чек 186.40, алкоголь 54.00 на двоих, Юля не ела общее и взяла своё
 * блюдо за 24.40 — so 108.00 of shared food is left for the other five. Every «сходятся» assertion
 * in this file is that arithmetic seen from one angle or another.
 */
function taverna(): ExpenseFormState {
  const withDishRow = run(
    food(),
    { type: "setTotal", total: "186.40" },
    { type: "setAlcohol", on: true },
    { type: "setAlcoholTotal", amount: "54.00" },
    { type: "toggleDrank", memberId: 11 },
    { type: "toggleDrank", memberId: 13 },
    { type: "toggleAte", memberId: 16 },
    { type: "addPersonalItem" },
  );
  return expenseFormReducer(withDishRow, {
    type: "setPersonalItemAmount",
    id: withDishRow.personalItems[0].id,
    amount: "24.40",
  });
}

// =========================================================================== //
// The eight invariants carried over from the deleted survey spec              //
// =========================================================================== //

describe("invariant 1 — the seeded draft", () => {
  it("includes and feeds everyone, keeps alcohol off, and seeds ONE payer row at the claimed person", () => {
    const s = seed({ viewerMemberId: 13 });

    expect(ALL_IDS.every((id) => s.included[id] === true)).toBe(true);
    expect(ALL_IDS.every((id) => s.ate[id] === true)).toBe(true);
    expect(s.alcohol).toBe(false);
    expect(ALL_IDS.every((id) => s.drank[id] === false)).toBe(true);
    // ONE payer row, at the participant the viewer claimed — «платит автор всей суммой».
    expect(s.payers.rows).toHaveLength(1);
    expect(s.payers.rows[0].memberId).toBe(13);
    expect(s.payers.primaryIndex).toBe(0);
    expect(s.payers.frozen).toBe(false);
    // No dishes, and one alcohol-line scaffold so «Подробно» is never an empty list.
    expect(s.personalItems).toEqual([]);
    expect(s.alcoholLines).toHaveLength(1);
    // No category is guessed — the trip's list is fetched and the screen picks the first active one.
    expect(s.categoryId).toBe(0);
  });

  it("falls back to the first roster member when nobody is claimed, or the claim is not in this trip", () => {
    expect(seed().payers.rows[0].memberId).toBe(ROSTER[0].id);
    expect(seed({ viewerMemberId: 99999 }).payers.rows[0].memberId).toBe(ROSTER[0].id);
  });
});

describe("invariant 2 — the last included member cannot be excluded", () => {
  it("returns the state UNCHANGED rather than emptying the bill", () => {
    let s = food();
    for (const id of [12, 13, 14, 15, 16]) {
      s = expenseFormReducer(s, { type: "toggleIncluded", memberId: id });
    }
    expect(includedMembers(s).map((m) => m.id)).toEqual([11]);

    // An empty included set orphans every payer row and empties the payer options — a dead end.
    const refused = expenseFormReducer(s, { type: "toggleIncluded", memberId: 11 });
    expect(refused).toBe(s); // the same object: a literal no-op, not a rebuilt equal state
    expect(refused.included[11]).toBe(true);
  });
});

describe("invariant 3 — excluding cascades and reassigns the payer", () => {
  it("drops the member from ate/drank AND moves a payer row that pointed at them", () => {
    let s = run(
      food(),
      { type: "setAlcohol", on: true },
      { type: "toggleDrank", memberId: 13 },
      { type: "setPayerMember", index: 0, memberId: 13 },
    );
    expect(s.drank[13]).toBe(true);
    expect(s.payers.rows[0].memberId).toBe(13);

    s = expenseFormReducer(s, { type: "toggleIncluded", memberId: 13 });

    expect(s.included[13]).toBe(false);
    expect(s.ate[13]).toBe(false);
    expect(s.drank[13]).toBe(false);
    // Never left pointing at a non-participant — that would emit a payment for someone who is not
    // on the bill, which the server rejects and the user cannot see.
    expect(s.payers.rows[0].memberId).toBe(11);

    // Re-including defaults them back into the eater set (a returning participant ate).
    s = expenseFormReducer(s, { type: "toggleIncluded", memberId: 13 });
    expect(s.included[13]).toBe(true);
    expect(s.ate[13]).toBe(true);
  });
});

describe("invariant 4 — the repeaters keep at least one row", () => {
  it("removePayer never empties the payer list, and removeAlcoholLine never empties «Подробно»", () => {
    let s = food();
    expect(expenseFormReducer(s, { type: "removePayer", index: 0 }).payers.rows).toHaveLength(1);

    s = expenseFormReducer(s, { type: "addPayer" });
    expect(s.payers.rows).toHaveLength(2);
    s = expenseFormReducer(s, { type: "removePayer", index: 1 });
    expect(s.payers.rows).toHaveLength(1);

    s = expenseFormReducer(s, { type: "addAlcoholLine" });
    expect(s.alcoholLines).toHaveLength(2);
    s = expenseFormReducer(s, { type: "removeAlcoholLine", id: s.alcoholLines[1].id });
    expect(s.alcoholLines).toHaveLength(1);
    s = expenseFormReducer(s, { type: "removeAlcoholLine", id: s.alcoholLines[0].id });
    expect(s.alcoholLines).toHaveLength(1); // the last line is protected
  });
});

describe("invariant 5 — a category that cannot carry drinks closes the alcohol gate", () => {
  it("forces alcohol off on the switch, so a half-filled invisible section is never submitted", () => {
    let s = run(
      food(),
      { type: "setAlcohol", on: true },
      { type: "setAlcoholTotal", amount: "54.00" },
    );
    expect(s.alcohol).toBe(true);

    s = expenseFormReducer(s, {
      type: "setCategory",
      categoryId: STORE.id,
      supportsAlcohol: STORE.supportsAlcohol,
      name: STORE.name,
    });
    expect(s.alcohol).toBe(false);

    // Switching BACK leaves the gate off: it is a per-bill answer, not a category property.
    s = expenseFormReducer(s, {
      type: "setCategory",
      categoryId: FOOD.id,
      supportsAlcohol: true,
      name: FOOD.name,
    });
    expect(s.alcohol).toBe(false);
  });
});

describe("invariant 6 — reseed carries the category over", () => {
  it("keeps the chosen category when the roster resolves second, and honours an explicit override", () => {
    const chosen = food();
    // The roster and the category list are two independent fetches. When categories landed first the
    // screen selected one, and the roster's reseed wiped it back to 0 — submit disabled, no way back.
    const reseeded = expenseFormReducer(chosen, {
      type: "reseed",
      members: ROSTER,
      now: FRIDAY_DINNER,
    });
    expect(reseeded.categoryId).toBe(FOOD.id);
    expect(reseeded.categorySupportsAlcohol).toBe(true);
    expect(reseeded.categoryName).toBe(FOOD.name);
    // …and the auto-title survives the reseed with it, since it is derived from the category.
    expect(reseeded.autoTitle.text).toBe("Ужин в пятницу, 21.08");

    const overridden = expenseFormReducer(chosen, {
      type: "reseed",
      members: ROSTER,
      now: FRIDAY_DINNER,
      categoryId: STORE.id,
      categorySupportsAlcohol: false,
      categoryName: STORE.name,
    });
    expect(overridden.categoryId).toBe(STORE.id);
    expect(overridden.categorySupportsAlcohol).toBe(false);
  });
});

describe("invariant 7 — hydrate rebuilds the sets from the participation ROWS", () => {
  /** The taverna bill as the server recorded it: 3 of the 6 took part. */
  function hydrated(): ExpenseFormState {
    return expenseFormReducer(seed(), {
      type: "hydrate",
      members: ROSTER,
      now: FRIDAY_DINNER,
      categoryId: FOOD.id,
      categorySupportsAlcohol: true,
      categoryName: FOOD.name,
      title: "Ужин в таверне",
      date: "2026-05-02",
      total: "186.40",
      participations: [
        { person: 11, ate: true, drank: true },
        { person: 12, ate: true, drank: false },
        { person: 13, ate: false, drank: true },
      ],
      alcoholLines: [{ mode: "by-volume", unitPrice: "54.00", qty: "1.0000" }],
      personalItems: [],
      payers: [{ memberId: 11, amount: "186.40" }],
    });
  }

  it("treats ABSENCE of a row as excluded, so a later-added member never joins the bill on save", () => {
    const s = hydrated();
    expect([11, 12, 13].every((id) => s.included[id])).toBe(true);
    expect([14, 15, 16].every((id) => s.included[id] === false)).toBe(true);
    // ate/drank follow the rows, and an absent person is false on both — never the all-true default.
    expect(s.ate[13]).toBe(false);
    expect(s.drank[13]).toBe(true);
    expect(s.ate[14]).toBe(false);
    expect(s.drank[14]).toBe(false);
  });

  it("restores the scalars, re-opens the alcohol branch, and folds a «× 1» line back into one number", () => {
    const s = hydrated();
    expect(s.date).toBe("2026-05-02");
    expect(s.total).toBe("186.40");
    expect(s.alcohol).toBe(true);
    // v2 submits «Сумма алкоголя из счёта» as one «по объёму × 1» line, so it comes back into the
    // field it was typed in rather than opening «Подробно» on a bill that never used it.
    expect(s.alcoholDetailed).toBe(false);
    expect(s.alcoholTotal).toBe("54.00");
  });

  it("never regenerates a RECORDED title (an untouched edit must not rename someone's bill)", () => {
    let s = hydrated();
    expect(s.autoTitle).toEqual({ text: "Ужин в таверне", edited: true });
    s = expenseFormReducer(s, {
      type: "setCategory",
      categoryId: STORE.id,
      supportsAlcohol: false,
      name: STORE.name,
    });
    expect(s.autoTitle.text).toBe("Ужин в таверне");
  });

  it("opens «Подробно: позиции» for a bill that really has itemised lines", () => {
    const s = expenseFormReducer(seed(), {
      type: "hydrate",
      members: ROSTER,
      now: FRIDAY_DINNER,
      categoryId: FOOD.id,
      categorySupportsAlcohol: true,
      categoryName: FOOD.name,
      title: "",
      date: "2026-05-02",
      total: "186.40",
      participations: [{ person: 11, ate: true, drank: true }],
      alcoholLines: [
        { mode: "by-volume", unitPrice: "18.00", qty: "3.0000" },
        { mode: "by-item", unitPrice: "6.00", qty: "6.0000" },
      ],
      personalItems: [],
      payers: [{ memberId: 11, amount: "186.40" }],
    });
    expect(s.alcoholDetailed).toBe(true);
    expect(s.alcoholLines).toHaveLength(2);
    expect(s.alcoholLines[0].unitPrice).toBe("18.00");
    expect(s.alcoholLines[0].qty).toBe("3.0000");
  });

  it("hydrates the dish rows with their owner and price", () => {
    const s = expenseFormReducer(seed(), {
      type: "hydrate",
      members: ROSTER,
      now: FRIDAY_DINNER,
      categoryId: FOOD.id,
      categorySupportsAlcohol: true,
      categoryName: FOOD.name,
      title: "Ужин",
      date: "2026-05-02",
      total: "186.40",
      participations: ROSTER.map((m) => ({ person: m.id, ate: m.id !== 16, drank: false })),
      alcoholLines: [],
      personalItems: [{ person: 16, title: "Рыба", amount: "24.40" }],
      payers: [{ memberId: 11, amount: "186.40" }],
    });
    expect(s.personalItems).toHaveLength(1);
    expect(s.personalItems[0].memberId).toBe(16);
    expect(s.personalItems[0].title).toBe("Рыба");
    expect(s.personalItems[0].amount).toBe("24.40");
    expect(s.expanded.dishes).toBe(true);
  });
});

describe("invariant 8 — a single-payer bill needs no payer interaction", () => {
  it("hands the whole typed total to the sole elastic primary, and the counter reads «сходится»", () => {
    // The old string mirror is gone; the elastic primary replaces it. Before either existed, every
    // expense cost the same three moves — type the total, change the payer, retype the same number.
    const s = expenseFormReducer(food(), { type: "setTotal", total: "120.00" });

    expect(s.payers.rows).toHaveLength(1);
    expect(payerAmountFor(s, 0)).toBe("120.00");
    expect(counterStateFor(payerBalanceInputFor(s))).toBe("exact");
    // …with zero payer interaction: the state still says nobody has touched the primary.
    expect(s.payers.frozen).toBe(false);
  });

  it("keeps mirroring while the total is still being typed", () => {
    let s = food();
    for (const [keystroke, shown] of [
      ["1", "1.00"],
      ["12", "12.00"],
      ["120", "120.00"],
      ["120.", "120.00"],
      ["120.5", "120.50"],
    ] as const) {
      s = expenseFormReducer(s, { type: "setTotal", total: keystroke });
      expect(payerAmountFor(s, 0)).toBe(shown);
    }
  });

  it("never recomputes RECORDED payer amounts (hydrate freezes them)", () => {
    let s = expenseFormReducer(seed(), {
      type: "hydrate",
      members: ROSTER,
      now: FRIDAY_DINNER,
      categoryId: FOOD.id,
      categorySupportsAlcohol: true,
      categoryName: FOOD.name,
      title: "Ужин в таверне",
      date: "2026-05-02",
      total: "186.40",
      participations: ROSTER.map((m) => ({ person: m.id, ate: true, drank: false })),
      alcoholLines: [],
      personalItems: [],
      payers: [{ memberId: 11, amount: "186.40" }],
    });
    expect(s.payers.frozen).toBe(true);

    // Without the freeze the first keystroke in the total field silently overwrites what was paid.
    s = expenseFormReducer(s, { type: "setTotal", total: "180.40" });
    expect(payerAmountFor(s, 0)).toBe("186.40");
  });
});

// =========================================================================== //
// «Отдельные блюда» — the visibility ladder (Ш4 / pattern 14)                 //
// =========================================================================== //

describe("the dish section appears only when someone is not eating the shared food", () => {
  it("is hidden while everyone ate", () => {
    const s = run(food(), { type: "setTotal", total: "186.40" });
    expect(showPersonalItems(s)).toBe(false);
    expect(dishOwnerCandidates(s)).toEqual([]);
    expect(s.expanded.dishes).toBe(false);
  });

  it("appears — and opens — the moment a box is cleared", () => {
    const s = expenseFormReducer(food(), { type: "toggleAte", memberId: 16 });
    expect(showPersonalItems(s)).toBe(true);
    expect(dishOwnerCandidates(s).map((m) => m.name)).toEqual(["Юля"]);
    // It opens itself: a section that has just appeared with nothing in it invites nothing.
    expect(s.expanded.dishes).toBe(true);
  });

  it("hides again when the box is restored, and the orphaned dish goes with it", () => {
    let s = taverna();
    expect(s.personalItems).toHaveLength(1);
    expect(s.personalItems[0].memberId).toBe(16);

    s = expenseFormReducer(s, { type: "toggleAte", memberId: 16 });

    expect(showPersonalItems(s)).toBe(false);
    // The dish is DROPPED, not merely hidden: an invisible row that still ships in the payload is
    // money the user cannot see changing what someone owes.
    expect(s.personalItems).toEqual([]);
    expect(s.expanded.dishes).toBe(false);
  });

  it("drops a dish whose owner is excluded from the bill entirely", () => {
    const s = expenseFormReducer(taverna(), { type: "toggleIncluded", memberId: 16 });
    expect(s.included[16]).toBe(false);
    expect(s.personalItems).toEqual([]);
    expect(showPersonalItems(s)).toBe(false);
  });

  it("drops the dishes when the category can no longer carry them", () => {
    const s = expenseFormReducer(taverna(), {
      type: "setCategory",
      categoryId: STORE.id,
      supportsAlcohol: false,
      name: STORE.name,
    });
    // «Кто ел» is not asked for a store bill, so a dish has no non-eater to belong to — and an
    // invisible one would still be submitted.
    expect(s.personalItems).toEqual([]);
    expect(showPersonalItems(s)).toBe(false);
  });

  it("«Ещё блюдо» adds a row per non-eater and never invents an owner", () => {
    let s = run(food(), { type: "toggleAte", memberId: 16 }, { type: "toggleAte", memberId: 14 });
    s = run(s, { type: "addPersonalItem" }, { type: "addPersonalItem" });
    // Candidates are offered in roster order: Вика, then Юля.
    expect(s.personalItems.map((i) => i.memberId)).toEqual([14, 16]);
    // «Строк сколько угодно» — a third tap has no candidate left without a dish, so it repeats one.
    s = expenseFormReducer(s, { type: "addPersonalItem" });
    expect(s.personalItems).toHaveLength(3);
    expect(s.personalItems[2].memberId).toBe(14);

    // With nobody to own one, the action is a no-op rather than a dish for a random member.
    const nobody = expenseFormReducer(food(), { type: "addPersonalItem" });
    expect(nobody.personalItems).toEqual([]);
  });

  it("a cleared box with NO dish is simply a person who pays 0 for the food", () => {
    const s = expenseFormReducer(food(), { type: "toggleAte", memberId: 16 });
    expect(s.included[16]).toBe(true); // still on the bill…
    expect(s.ate[16]).toBe(false); // …just not on the shared food
    expect(s.personalItems).toEqual([]);
    expect(eaters(s).map((m) => m.id)).toEqual([11, 12, 13, 14, 15]);
  });

  it("keeps a HYDRATED dish visible even when its owner also ate (the engine allows both)", () => {
    const s = expenseFormReducer(seed(), {
      type: "hydrate",
      members: ROSTER,
      now: FRIDAY_DINNER,
      categoryId: FOOD.id,
      categorySupportsAlcohol: true,
      categoryName: FOOD.name,
      title: "Ужин",
      date: "2026-05-02",
      total: "186.40",
      participations: ROSTER.map((m) => ({ person: m.id, ate: true, drank: false })),
      alcoholLines: [],
      personalItems: [{ person: 16, title: "", amount: "24.40" }],
      payers: [{ memberId: 11, amount: "186.40" }],
    });
    // Nobody is a candidate, yet the money exists. Hiding it would submit an invisible amount;
    // dropping it would silently re-split a recorded bill on an untouched save.
    expect(dishOwnerCandidates(s)).toEqual([]);
    expect(showPersonalItems(s)).toBe(true);
    expect(s.personalItems).toHaveLength(1);
  });
});

// =========================================================================== //
// The auto-title (pattern 12)                                                 //
// =========================================================================== //

describe("the auto-title regenerates until a human takes it over", () => {
  it("fills itself in from the category, the day and the meal — no typing at all", () => {
    expect(food().autoTitle).toEqual({ text: "Ужин в пятницу, 21.08", edited: false });
  });

  it("regenerates on a category change while it is still automatic", () => {
    const s = expenseFormReducer(food(), {
      type: "setCategory",
      categoryId: STORE.id,
      supportsAlcohol: false,
      name: STORE.name,
    });
    expect(s.autoTitle.text).toBe("Магазин в пятницу, 21.08");
  });

  it("follows the date and the meal chips", () => {
    let s = expenseFormReducer(food(), { type: "setDatePreset", preset: "yesterday" });
    // Для не-сегодня время записи ничего не говорит о приёме пищи — по умолчанию «Ужин».
    expect(s.date).toBe("2026-08-20");
    expect(s.meal).toBe("dinner");
    expect(s.autoTitle.text).toBe("Ужин в четверг, 20.08");

    s = expenseFormReducer(s, { type: "setMeal", meal: "breakfast" });
    expect(s.autoTitle.text).toBe("Завтрак в четверг, 20.08");

    // «Дата…» — an explicit calendar day behaves like «Вчера»: the clock says nothing about it.
    s = expenseFormReducer(s, { type: "setDatePreset", preset: "custom", date: "2026-08-18" });
    expect(s.autoTitle.text).toBe("Ужин во вторник, 18.08");

    // Back to «Сегодня» and the clock decides again (20:30 → «Ужин»).
    s = expenseFormReducer(s, { type: "setDatePreset", preset: "today" });
    expect(s.autoTitle.text).toBe("Ужин в пятницу, 21.08");
  });

  it("takes the «(2)» suffix from the titles already recorded that day", () => {
    const s = food({ existingTitles: ["Ужин в пятницу, 21.08"] });
    expect(s.autoTitle.text).toBe("Ужин в пятницу, 21.08 (2)");

    // And it re-reads them when the feed arrives after the form is already on screen.
    const later = expenseFormReducer(food(), {
      type: "setExistingTitles",
      titles: ["Ужин в пятницу, 21.08", "Ужин в пятницу, 21.08 (2)"],
    });
    expect(later.autoTitle.text).toBe("Ужин в пятницу, 21.08 (3)");
  });

  it("STOPS regenerating once it is typed into", () => {
    let s = expenseFormReducer(food(), { type: "setTitle", title: "Таверна у моря" });
    expect(s.autoTitle).toEqual({ text: "Таверна у моря", edited: true });

    s = run(
      s,
      { type: "setCategory", categoryId: STORE.id, supportsAlcohol: false, name: STORE.name },
      { type: "setDatePreset", preset: "yesterday" },
    );
    expect(s.autoTitle.text).toBe("Таверна у моря");
  });

  it("the erase X empties it AND stops the regeneration («пусто → в ленте категория»)", () => {
    let s = expenseFormReducer(food(), { type: "eraseTitle" });
    expect(s.autoTitle).toEqual({ text: "", edited: true });

    // Without `edited`, the next category tap would refill the field the user just cleared.
    s = expenseFormReducer(s, {
      type: "setCategory",
      categoryId: STORE.id,
      supportsAlcohol: false,
      name: STORE.name,
    });
    expect(s.autoTitle.text).toBe("");
  });

  it("stays empty until a category exists — an id is never guessed, so neither is a name", () => {
    expect(seed().autoTitle).toEqual({ text: "", edited: false });
  });
});

// =========================================================================== //
// «Платил» — the elastic primary, the freeze, and «Выровнять» (pattern 13)     //
// =========================================================================== //

describe("the payer auto-balance", () => {
  /** The Ш5 fixture: чек 186.40, Толя вбил 86.40. */
  function autoBalance(): ExpenseFormState {
    return run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86.40" },
    );
  }

  it("«Толя вбил 86.40 — у Жени само стало 100.00», with no interaction on the primary", () => {
    const s = autoBalance();
    expect(payerAmountFor(s, 0)).toBe("100.00");
    expect(payerAmountFor(s, 1)).toBe("86.40");
    expect(s.payers.frozen).toBe(false); // editing a co-payer never freezes the primary
    expect(counterStateFor(payerBalanceInputFor(s))).toBe("exact");
  });

  it("clamps a co-payer by the remainder — «больше счёта не ввести»", () => {
    let s = run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "300.00" },
    );
    expect(payerAmountFor(s, 1)).toBe("186.40");
    expect(payerAmountFor(s, 0)).toBe("0.00");

    // A second co-payer is bounded by what the first has left.
    s = run(
      s,
      { type: "setPayerAmount", index: 1, amount: "100.00" },
      { type: "addPayer", memberId: 15 },
      { type: "setPayerAmount", index: 2, amount: "999.00" },
    );
    expect(payerAmountFor(s, 2)).toBe("86.40");
  });

  it("leaves a legal keystroke exactly as typed, comma and all", () => {
    const s = run(
      food(),
      { type: "setTotal", total: "186,40" },
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86,4" },
    );
    // Rewriting «86,4» to «86.40» under the finger mid-typing is exactly what the clamp must not do.
    expect(s.payers.rows[1].amount).toBe("86,4");
  });

  it("a manual edit of the PRIMARY freezes the balance («авто» → «вручную»)", () => {
    let s = run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "setPayerAmount", index: 0, amount: "90.00" },
    );
    expect(s.payers.frozen).toBe(true);
    expect(payerAmountFor(s, 0)).toBe("90.00");

    // …and a co-payer typed afterwards no longer redistributes into it.
    s = run(
      s,
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86.40" },
    );
    expect(payerAmountFor(s, 0)).toBe("90.00");
    expect(counterStateFor(payerBalanceInputFor(s))).toBe("under");
  });

  it("«Выровнять» tops the primary up and un-freezes it", () => {
    let s = run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86.40" },
      { type: "setPayerAmount", index: 0, amount: "90.00" },
    );
    expect(counterStateFor(payerBalanceInputFor(s))).toBe("under");

    s = expenseFormReducer(s, { type: "levelUpPayers" });

    expect(s.payers.frozen).toBe(false); // the badge goes back to «авто»
    expect(payerAmountFor(s, 0)).toBe("100.00");
    expect(payerAmountFor(s, 1)).toBe("86.40"); // a row that still fits is never touched
    expect(counterStateFor(payerBalanceInputFor(s))).toBe("exact");
    expect(s.adjustments.coPayers).toEqual([]);
  });

  it("«Выровнять» is the way out of a frozen primary the bill no longer fits", () => {
    // The dead-button case pattern 13 warns about: чек corrected DOWN to 50.00 while the primary
    // still holds a hand-typed 100.00. The counter is red; the tap must land on «сходится».
    const s = run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86.40" },
      { type: "setPayerAmount", index: 0, amount: "100.00" },
      { type: "setTotal", total: "50.00" },
      { type: "commitTotal" },
    );
    // The commit already pulled the co-payer back inside the bill; the frozen primary is what is left.
    expect(payerAmountFor(s, 1)).toBe("50.00");
    expect(counterStateFor(payerBalanceInputFor(s))).toBe("over");

    const levelled = expenseFormReducer(s, { type: "levelUpPayers" });
    expect(counterStateFor(payerBalanceInputFor(levelled))).toBe("exact");
    expect(payerAmountFor(levelled, 0)).toBe("0.00");
    expect(levelled.payers.frozen).toBe(false);
    expect(levelled.adjustments.source).toBe("level-up");
  });

  it("removing the frozen primary row un-freezes, so nobody inherits a stranger's number", () => {
    let s = run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 0, amount: "90.00" },
    );
    expect(s.payers.frozen).toBe(true);

    s = expenseFormReducer(s, { type: "removePayer", index: 0 });
    expect(s.payers.rows).toHaveLength(1);
    expect(s.payers.rows[0].memberId).toBe(13);
    expect(s.payers.frozen).toBe(false);
    expect(payerAmountFor(s, 0)).toBe("186.40");
  });

  it("payerAmounts resolves every row, primary included — that is what the payload submits", () => {
    expect(payerAmounts(autoBalance())).toEqual([
      { memberId: 11, amount: "100.00" },
      { memberId: 13, amount: "86.40" },
    ]);
  });
});

// =========================================================================== //
// The reconcile-on-total-change (the hole the clamps leave open)              //
// =========================================================================== //
//
// The bound is re-applied when the total edit is COMMITTED, never on the keystrokes it passes
// through — see «retyping the total does not destroy money already entered» at the foot of this
// file for what reconciling mid-word cost. What the commit then does is unchanged, and is what
// these tests pin: alcohol yields first, then the dish rows from the last backwards, and every
// number that moved is named in the report.

describe("committing the total re-clamps everything that was bounded by the old one", () => {
  it("lowers the alcohol first and reports it, so the fields cannot out-claim the bill", () => {
    const s = run(taverna(), { type: "setTotal", total: "30.00" }, { type: "commitTotal" });
    // 5400 + 2440 on a 3000 bill: alcohol yields first, as far as it can, and the named person's
    // dish — the expensive thing to rewrite — is left alone.
    expect(s.alcoholTotal).toBe("5.60");
    expect(s.personalItems[0].amount).toBe("24.40");
    expect(s.adjustments.source).toBe("total");
    expect(s.adjustments.components).toEqual([
      { kind: "alcohol", index: null, fromMinor: 5400, toMinor: 560 },
    ]);
  });

  it("then takes the dishes, last row first, and names each one it moved", () => {
    const s = run(taverna(), { type: "setTotal", total: "10.00" }, { type: "commitTotal" });
    // 5400 + 2440 on a 1000 bill: alcohol to 0, then the dish yields the rest.
    expect(s.alcoholTotal).toBe("0.00");
    expect(s.personalItems[0].amount).toBe("10.00");
    expect(s.adjustments.components).toEqual([
      { kind: "alcohol", index: null, fromMinor: 5400, toMinor: 0 },
      { kind: "dish", index: 0, fromMinor: 2440, toMinor: 1000 },
    ]);
  });

  it("re-clamps the co-payers too — the untouched «авто» primary must not go red on its own", () => {
    const s = run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86.40" },
      { type: "setTotal", total: "50.00" },
      { type: "commitTotal" },
    );
    expect(payerAmountFor(s, 1)).toBe("50.00");
    expect(payerAmountFor(s, 0)).toBe("0.00");
    expect(counterStateFor(payerBalanceInputFor(s))).toBe("exact");
    // The index is the PAYER ROW index, so the UI can name «Толя» without knowing the co-payer order.
    expect(s.adjustments.coPayers).toEqual([{ index: 1, fromMinor: 8640, toMinor: 5000 }]);
  });

  it("leaves everything alone when the bill still holds it", () => {
    const s = run(taverna(), { type: "setTotal", total: "200.00" }, { type: "commitTotal" });
    expect(s.alcoholTotal).toBe("54.00");
    expect(s.personalItems[0].amount).toBe("24.40");
    // A commit that found nothing to lower says nothing — it neither invents a report nor clears
    // a still-true one from an earlier commit the user has not dismissed yet.
    expect(s.adjustments).toEqual({ source: null, components: [], coPayers: [] });
  });

  it("CLEARING the amount field wipes nothing — an empty field is a bill being retyped", () => {
    const s = run(
      taverna(),
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86.40" },
    );
    const cleared = expenseFormReducer(s, { type: "setTotal", total: "" });

    expect(cleared.total).toBe("");
    expect(cleared.alcoholTotal).toBe("54.00");
    expect(cleared.personalItems[0].amount).toBe("24.40");
    expect(cleared.payers.rows[1].amount).toBe("86.40");
    expect(cleared.adjustments).toEqual({ source: null, components: [], coPayers: [] });
    // Nothing false is on screen meanwhile: an empty bill is «введите сумму счёта», not «сходится».
    expect(counterStateFor(payerBalanceInputFor(cleared))).toBe("neutral");
  });

  it("dismissAdjustments clears the report and is a no-op when there is nothing to clear", () => {
    const moved = run(taverna(), { type: "setTotal", total: "30.00" }, { type: "commitTotal" });
    const dismissed = expenseFormReducer(moved, { type: "dismissAdjustments" });
    expect(dismissed.adjustments).toEqual({ source: null, components: [], coPayers: [] });
    expect(expenseFormReducer(dismissed, { type: "dismissAdjustments" })).toBe(dismissed);
  });
});

describe("the component clamps at the point of entry", () => {
  it("bounds the alcohol sum by what the dishes have not claimed", () => {
    const s = expenseFormReducer(taverna(), { type: "setAlcoholTotal", amount: "500.00" });
    // 186.40 − 24.40 = 162.00 — «сумма ограничена остатком чека».
    expect(s.alcoholTotal).toBe("162.00");
  });

  it("bounds a dish by what alcohol and the other dishes have not claimed", () => {
    const s = taverna();
    const clamped = expenseFormReducer(s, {
      type: "setPersonalItemAmount",
      id: s.personalItems[0].id,
      amount: "999.00",
    });
    expect(clamped.personalItems[0].amount).toBe("132.40"); // 186.40 − 54.00
  });

  it("bounds NOTHING while the total is unreadable — a ceiling nobody can read is not €0.00", () => {
    // The other half of the paste. «€186.40» in the amount field reads 0 through the parser, and a
    // ceiling of 0 rewrote every component to «0.00» — here UNDER THE FINGER, as the alcohol is
    // typed. The bill has no known ceiling until the total is an amount, so nothing is clamped
    // against it; the server still enforces the bound, and submit refuses the total itself.
    const pasted = run(
      food(),
      { type: "setTotal", total: "€186.40" },
      { type: "setAlcohol", on: true },
      { type: "setAlcoholTotal", amount: "54.00" },
    );
    expect(pasted.alcoholTotal).toBe("54.00");

    const withRow = run(pasted, { type: "toggleAte", memberId: 16 }, { type: "addPersonalItem" });
    const withDish = expenseFormReducer(withRow, {
      type: "setPersonalItemAmount",
      id: withRow.personalItems[0].id,
      amount: "24.40",
    });
    expect(withDish.personalItems[0].amount).toBe("24.40");
  });

  it("reports 0 alcohol in «Подробно» mode, where price × litres is not the client's to compute", () => {
    const s = run(
      food(),
      { type: "setTotal", total: "186.40" },
      { type: "setAlcohol", on: true },
      { type: "setAlcoholTotal", amount: "54.00" },
      { type: "setAlcoholDetailed", on: true },
    );
    // The shared-food «ориентир» therefore reads the whole bill; the server still enforces the bound
    // and answers ALCOHOL_EXCEEDS_TOTAL, which the form routes to the alcohol section.
    expect(sharedFoodMinorOf(s)).toBe(18640);
  });

  it("the shared-food «ориентир» is total − alcohol − dishes", () => {
    const s = taverna();
    // 186.40 − 54.00 − 24.40 = 108.00 — the flagship arithmetic, as an estimate only.
    expect(totalMinorOf(s)).toBe(18640);
    expect(sharedFoodMinorOf(s)).toBe(10800);
  });
});

// =========================================================================== //
// Sections, selectors and the small print                                     //
// =========================================================================== //

describe("sections stay open once opened", () => {
  it("toggles, expands on demand, and never collapses itself on an edit inside", () => {
    let s = expenseFormReducer(food(), { type: "toggleSection", section: "alcohol" });
    expect(s.expanded.alcohol).toBe(true);

    // «после правки блок ОСТАЁТСЯ раскрытым — сворачивают вручную стрелкой»
    s = run(s, { type: "setAlcohol", on: true }, { type: "toggleDrank", memberId: 11 });
    expect(s.expanded.alcohol).toBe(true);

    s = expenseFormReducer(s, { type: "toggleSection", section: "alcohol" });
    expect(s.expanded.alcohol).toBe(false);

    s = expenseFormReducer(s, { type: "expandSection", section: "payers" });
    expect(s.expanded.payers).toBe(true);
  });

  it("maps a rejected domain code's step onto the section that must open", () => {
    expect(sectionForStep("DISH")).toBe("dishes");
    expect(sectionForStep("B")).toBe("participants");
    expect(sectionForStep("E")).toBe("alcohol");
    expect(sectionForStep("F")).toBe("alcohol");
    expect(sectionForStep("G")).toBe("payers");
    // "A" is the amount card — always on screen, so there is no section to open.
    expect(sectionForStep("A")).toBeNull();
  });
});

describe("selectors the sections render from", () => {
  it("name the eaters and the drinkers of the taverna bill", () => {
    const s = taverna();
    expect(includedMembers(s)).toHaveLength(6);
    expect(eaters(s).map((m) => m.name)).toEqual(["Женя", "Галя", "Толя", "Вика", "Тимофей"]);
    expect(drinkers(s).map((m) => m.name)).toEqual(["Женя", "Толя"]);
  });

  it("formatMinorUnits is the exact inverse of the feature's parser, with no float in between", () => {
    expect(formatMinorUnits(18640, 2)).toBe("186.40");
    expect(formatMinorUnits(5, 2)).toBe("0.05");
    expect(formatMinorUnits(0, 2)).toBe("0.00");
    expect(formatMinorUnits(1000, 0)).toBe("1000"); // a 0-minor-unit currency has no fraction
    expect(formatMinorUnits(Number.NaN, 2)).toBe("0.00"); // never renders «NaN» into a money field
  });
});

// =========================================================================== //
// THE BLOCKER — a keystroke in the total field is not a decision              //
// =========================================================================== //
//
// Correcting «Сумма по чеку» is select-all-then-type, so the FIRST keystroke of «130.00» sets the
// total to «1» — ONE CENT. Reconciling there does exactly what it was built to do: it zeroes the
// alcohol and clamps Юля's dish to a cent, and the remaining digits then arrive with nothing left to
// restore. The bill that gets POSTed (130.00 / alcohol 0.00 / dish 1.00) is one that never existed,
// and the server ACCEPTS it — a zero alcohol component needs no drinker and the payments still
// balance — so the drinkers' share silently collapses into shared food.
//
// The clamp exists so a person cannot type a number the SERVER will reject. It was never meant to
// delete numbers the person already typed. This project soft-deletes, keeps an audit trail and does
// not silently lose what was entered; the clamp obeys the same rule, so the bound is applied WHEN
// THE EDIT IS COMMITTED, not on every keystroke of it.

/** The keystrokes a select-all-then-retype of «186.40» → «130.00» actually produces. */
const RETYPE_TO_130 = ["1", "13", "130", "130.0", "130.00"] as const;

/** …and the backspace-to-empty-then-retype path to «176.40», which is the same hole. */
const BACKSPACE_TO_176 = [
  "186.4",
  "186.",
  "186",
  "18",
  "1",
  "",
  "1",
  "17",
  "176",
  "176.",
  "176.4",
  "176.40",
] as const;

describe("retyping the total does not destroy money already entered", () => {
  /** The taverna bill with Толя as a co-payer — every money field on the form is filled. */
  function filledIn(): ExpenseFormState {
    return run(
      taverna(),
      { type: "addPayer", memberId: 13 },
      { type: "setPayerAmount", index: 1, amount: "86.40" },
    );
  }

  it("tells a BLANK field apart from a typed «0.00» — the first is in flight, the second is a decision", () => {
    // The blocker fix hangs on «a keystroke is not a decision», and a half-cleared field is exactly
    // that. But «0.00» is not half-cleared: somebody typed a zero-euro bill, and a €0.00 bill cannot
    // carry a €54.00 alcohol line. Before this, ONE guard (`totalMinor <= 0`) covered both, so the
    // comped bill sailed past the bound and POSTed a payload the engine refuses with
    // ALCOHOL_EXCEEDS_TOTAL — a loud 400 rather than silent corruption, but a hole all the same.
    const blank = commitTotalEdit(run(filledIn(), { type: "setTotal", total: "" }));
    expect(blank.alcoholTotal).toBe("54.00");
    expect(blank.personalItems[0].amount).toBe("24.40");
    expect(blank.payers.rows[1].amount).toBe("86.40");

    const zero = commitTotalEdit(run(filledIn(), { type: "setTotal", total: "0.00" }));
    expect(zero.alcoholTotal).toBe("0.00");
    expect(zero.personalItems[0].amount).toBe("0.00");
    expect(zero.payers.rows[1].amount).toBe("0.00");
    // and it SAYS so, rather than emptying the fields behind the user's back
    expect(zero.adjustments.source).toBe("total");
    expect(zero.adjustments.components).toEqual([
      { kind: "alcohol", index: null, fromMinor: 5400, toMinor: 0 },
      { kind: "dish", index: 0, fromMinor: 2440, toMinor: 0 },
    ]);
  });

  /** The same bill as an EDIT: hydrated from what was recorded, not typed in this session. */
  function recorded(): ExpenseFormState {
    return expenseFormReducer(seed(), {
      type: "hydrate",
      members: ROSTER,
      now: FRIDAY_DINNER,
      categoryId: FOOD.id,
      categorySupportsAlcohol: true,
      categoryName: FOOD.name,
      title: "Ужин в таверне",
      date: "2026-08-21",
      total: "186.40",
      participations: ROSTER.map((m) => ({
        person: m.id,
        ate: m.id !== 16,
        drank: m.id === 11 || m.id === 13,
      })),
      alcoholLines: [{ mode: "by-volume", unitPrice: "54.00", qty: "1" }],
      personalItems: [{ person: 16, title: "Рыба", amount: "24.40" }],
      payers: [{ memberId: 11, amount: "186.40" }],
    });
  }

  /** [total, alcohol, dish, co-payer] — the four money fields, read straight out of the state. */
  function moneyFields(s: ExpenseFormState): string[] {
    return [s.total, s.alcoholTotal, s.personalItems[0].amount, s.payers.rows[1]?.amount ?? "—"];
  }

  it("leaves the alcohol, the dish and the co-payer untouched at EVERY intermediate keystroke", () => {
    let s = filledIn();
    for (const keystroke of RETYPE_TO_130) {
      s = expenseFormReducer(s, { type: "setTotal", total: keystroke });
      expect(moneyFields(s)).toEqual([keystroke, "54.00", "24.40", "86.40"]);
    }
  });

  it("survives a backspace down to empty and a full retype", () => {
    let s = filledIn();
    for (const keystroke of BACKSPACE_TO_176) {
      s = expenseFormReducer(s, { type: "setTotal", total: keystroke });
      expect(moneyFields(s)).toEqual([keystroke, "54.00", "24.40", "86.40"]);
    }
  });

  it("does the same in EDIT mode, on a bill that was already recorded", () => {
    let s = recorded();
    // The recorded 54.00 alcohol and 24.40 dish are what a 186.40 → 176.40 correction used to eat.
    expect([s.total, s.alcoholTotal, s.personalItems[0].amount]).toEqual([
      "186.40",
      "54.00",
      "24.40",
    ]);
    for (const keystroke of BACKSPACE_TO_176) {
      s = expenseFormReducer(s, { type: "setTotal", total: keystroke });
      expect([s.total, s.alcoholTotal, s.personalItems[0].amount]).toEqual([
        keystroke,
        "54.00",
        "24.40",
      ]);
    }
  });

  it("bounds the components once the edit is COMMITTED, and says what it moved", () => {
    let s = filledIn();
    for (const keystroke of ["3", "30", "30.0", "30.00"]) {
      s = expenseFormReducer(s, { type: "setTotal", total: keystroke });
    }
    // Still in flight: nothing has been rewritten, and nothing has been reported either.
    expect(moneyFields(s)).toEqual(["30.00", "54.00", "24.40", "86.40"]);
    expect(s.adjustments.source).toBeNull();

    const committed = expenseFormReducer(s, { type: "commitTotal" });

    // 5400 + 2440 on a 3000 bill: alcohol yields first, the named person's dish is left alone.
    expect(moneyFields(committed)).toEqual(["30.00", "5.60", "24.40", "30.00"]);
    // …and the report a sibling section renders is produced exactly as before.
    expect(committed.adjustments.source).toBe("total");
    expect(committed.adjustments.components).toEqual([
      { kind: "alcohol", index: null, fromMinor: 5400, toMinor: 560 },
    ]);
    expect(committed.adjustments.coPayers).toEqual([{ index: 1, fromMinor: 8640, toMinor: 3000 }]);
  });

  it("keeps «блюда + алкоголь ≤ суммы чека» on the committed state — the invariant at submit", () => {
    const committed = run(
      filledIn(),
      { type: "setTotal", total: "30.00" },
      { type: "commitTotal" },
    );

    // Asked of the module that owns the bound: there is nothing left to lower.
    expect(
      reconcileComponents(totalMinorOf(committed), alcoholMinorOf(committed), [
        dishesMinorOf(committed),
      ]).changed,
    ).toBe(false);
    // The shared-food «ориентир» is 0 because the two claims fill the 30.00 bill exactly.
    expect(sharedFoodMinorOf(committed)).toBe(0);
    // And committing again is a no-op, by reference: the bound already holds.
    expect(expenseFormReducer(committed, { type: "commitTotal" })).toBe(committed);
  });

  it("commits the pending total the moment the user touches any OTHER control", () => {
    // The safety net: attention leaving the amount field ENDS the edit, so the bound is re-applied
    // even when nothing dispatches «commitTotal» explicitly.
    const inFlight = expenseFormReducer(filledIn(), { type: "setTotal", total: "30.00" });
    expect(inFlight.alcoholTotal).toBe("54.00");

    const moved = expenseFormReducer(inFlight, { type: "toggleDrank", memberId: 15 });
    expect(moneyFields(moved)).toEqual(["30.00", "5.60", "24.40", "30.00"]);
    expect(moved.adjustments.components).toEqual([
      { kind: "alcohol", index: null, fromMinor: 5400, toMinor: 560 },
    ]);
  });

  it("commits nothing on a bill that still holds everything — the same state object comes back", () => {
    const s = expenseFormReducer(filledIn(), { type: "setTotal", total: "200.00" });
    expect(expenseFormReducer(s, { type: "commitTotal" })).toBe(s);
    expect(moneyFields(s)).toEqual(["200.00", "54.00", "24.40", "86.40"]);
  });

  // A PASTE IS NOT A ZERO. `toMinorUnits` answers 0 for anything it cannot read, and the commit
  // used to take that 0 as a decision: «€186.40» pasted from a notes app read as a €0.00 bill and
  // the reconcilers zeroed the alcohol and every dish against it. The person was looking at the
  // AMOUNT field, so nothing they could see had changed — the loss was two sections below.
  const UNREADABLE_TOTALS = ["€186.40", "186.40 EUR", "186.40€", "186,40 €", "186.", "abc"] as const;

  it("commits nothing on a total it cannot READ — a paste is an edit in flight, not a €0.00 bill", () => {
    for (const pasted of UNREADABLE_TOTALS) {
      const s = expenseFormReducer(filledIn(), { type: "setTotal", total: pasted });
      // By reference: an unreadable total is exactly as much of a decision as a blank field.
      expect(expenseFormReducer(s, { type: "commitTotal" })).toBe(s);
      expect(moneyFields(s)).toEqual([pasted, "54.00", "24.40", "86.40"]);
      // …and the same through the function the submit path calls directly.
      expect(commitTotalEdit(s)).toBe(s);
      // Nothing is reported either — there is nothing to report.
      expect(s.adjustments.source).toBeNull();
    }
  });

  it("still bounds a READABLE total pasted with spaces or a comma — tolerance is not a bypass", () => {
    // «30,00» and « 30.00 » are amounts the parser understands, so the bound applies as always.
    for (const pasted of ["30,00", " 30.00 "]) {
      const s = expenseFormReducer(filledIn(), { type: "setTotal", total: pasted });
      const committed = expenseFormReducer(s, { type: "commitTotal" });
      expect(committed.alcoholTotal).toBe("5.60");
      expect(committed.adjustments.source).toBe("total");
    }
  });

  it("commits nothing while the field is EMPTY — an empty bill is one being retyped, not €0.00", () => {
    const s = expenseFormReducer(filledIn(), { type: "setTotal", total: "" });
    expect(expenseFormReducer(s, { type: "commitTotal" })).toBe(s);
    expect(moneyFields(s)).toEqual(["", "54.00", "24.40", "86.40"]);
  });
});

describe("Ф6 — `paidOn`: the recorded payment day rides on the payer row", () => {
  const hydrated = () =>
    expenseFormReducer(seed(), {
      type: "hydrate",
      members: ROSTER,
      categoryId: 8,
      categorySupportsAlcohol: false,
      categoryName: "Жильё",
      title: "Вилла",
      date: "2026-05-01",
      total: "500.00",
      participations: ROSTER.map((m) => ({ person: m.id, ate: true, drank: false })),
      alcoholLines: [],
      personalItems: [],
      payers: [
        { memberId: ROSTER[0].id, amount: "216.00", paidOn: "2026-08-21" },
        { memberId: ROSTER[2].id, amount: "284.00", paidOn: "2026-08-25" },
      ],
    });

  it("hydrate keeps it on the rows", () => {
    const s = hydrated();
    expect(s.payers.rows.map((r) => r.paidOn)).toEqual(["2026-08-21", "2026-08-25"]);
  });

  it("`payerAmounts` — the selector `toPayload` reads — emits it", () => {
    // THE SEAM THAT COSTS MONEY IF IT IS FORGOTTEN. This selector REBUILDS each row field by
    // field instead of spreading it, so it is the one place the day can silently fall off.
    expect(payerAmounts(hydrated()).map((r) => r.paidOn)).toEqual(["2026-08-21", "2026-08-25"]);
  });

  it("a co-payer clamp, a level-up and a total commit all leave it alone", () => {
    let s = hydrated();
    s = expenseFormReducer(s, { type: "setPayerAmount", index: 1, amount: "300.00" });
    s = expenseFormReducer(s, { type: "levelUpPayers" });
    s = commitTotalEdit(s);
    expect(s.payers.rows.map((r) => r.paidOn)).toEqual(["2026-08-21", "2026-08-25"]);
  });

  it("is undefined on a row nobody recorded — an ordinary bill is untouched by Ф6", () => {
    const s = expenseFormReducer(seed(), {
      type: "addPayer",
    });
    expect(payerAmounts(s).every((r) => r.paidOn === undefined)).toBe(true);
  });
});

describe("Ф6 — the booking section is the one section that starts OPEN", () => {
  it("because a booking has no right default to state as a fact", () => {
    const s = seed();
    expect(s.expanded.booking).toBe(true);
    // …and every other section still starts closed, which is the v2 rule this is the exception to.
    expect(s.expanded.participants).toBe(false);
    expect(s.expanded.payers).toBe(false);
  });
});
