// lastLikeYesterday.test.ts — the spec for the «Как вчера» accelerator (Ш0, pattern 16).
//
// Three things are pinned, in the order pattern 16 states them: the row appears only for a food
// bill within 48 hours; its subtitle names the table correctly (including «и» before the last
// drinker); and applying it copies the COMPOSITION and not one amount.
//
// TIME IS BUILT LOCALLY, NEVER FROM A `Z` LITERAL. `mealForTime` reads a local clock (a dinner
// typed at 21:00 on a Greek island must say «Ужин»), so a fixture written as "…T20:15:00Z" would
// mean a different meal in every timezone the suite runs in — green in Europe/Minsk, red in
// America/New_York. `at()` builds the instant from local components, so the assertions hold on any
// host.

import { describe, expect, it } from "vitest";

import {
  LAST_LIKE_WINDOW_MS,
  applyLastLike,
  describeLastLike,
  findLastLike,
  type LastLikeComposition,
  type LastLikePerson,
  type LastLikeSuggestion,
  type RecentExpense,
} from "./lastLikeYesterday";

// --- The roster (the mockups' six people). ---------------------------------------------------- //
const ZHENYA = 1;
const GALYA = 2;
const TOLYA = 3;
const VIKA = 4;
const TIMOFEY = 5;
const YULYA = 6;

const PEOPLE: LastLikePerson[] = [
  { id: ZHENYA, name: "Женя" },
  { id: GALYA, name: "Галя" },
  { id: TOLYA, name: "Толя" },
  { id: VIKA, name: "Вика" },
  { id: TIMOFEY, name: "Тимофей" },
  { id: YULYA, name: "Юля" },
];

const ROSTER = PEOPLE.map((p) => p.id);

const FOOD_CATEGORY = 11;
const STORE_CATEGORY = 12;

/** An ISO instant standing at the given LOCAL wall-clock time (see the file header). */
function at(year: number, month: number, day: number, hour: number, minute = 0): string {
  return new Date(year, month - 1, day, hour, minute).toISOString();
}

/** «Сейчас» for the probe: Friday 21 August 2026, 21:00 local. */
const NOW = new Date(2026, 7, 21, 21, 0);

/** Yesterday's taverna dinner: all six at the table, Женя and Толя drinking, Женя paying. */
function tavernaDinner(overrides: Partial<RecentExpense> = {}): RecentExpense {
  return {
    id: 101,
    categoryId: FOOD_CATEGORY,
    categoryName: "Еда",
    categorySupportsAlcohol: true,
    status: "active",
    createdAt: at(2026, 8, 20, 20, 15),
    participations: ROSTER.map((person) => ({
      person,
      ate: true,
      drank: person === ZHENYA || person === TOLYA,
    })),
    payers: [ZHENYA],
    ...overrides,
  };
}

// --- The probe. -------------------------------------------------------------------------------- //

describe("findLastLike — the ≤48h food probe", () => {
  it("offers the newest food bill inside the window", () => {
    const suggestion = findLastLike([tavernaDinner()], NOW);

    expect(suggestion?.expenseId).toBe(101);
    expect(suggestion?.categoryId).toBe(FOOD_CATEGORY);
  });

  it("returns NOTHING when the newest food expense is older than 48h", () => {
    // Tuesday's dinner, three days back — the row must not appear at all.
    const stale = tavernaDinner({ createdAt: at(2026, 8, 18, 20, 15) });

    expect(findLastLike([stale], NOW)).toBeNull();
  });

  it("draws the line at 48 WALL-CLOCK hours, spelled out independently of the constant", () => {
    // Deliberately not written in terms of LAST_LIKE_WINDOW_MS: a boundary test that reuses the
    // constant stays green when the constant itself is the thing that changed.
    const hoursAgo = (hours: number) =>
      new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();

    expect(LAST_LIKE_WINDOW_MS).toBe(48 * 60 * 60 * 1000);
    expect(findLastLike([tavernaDinner({ createdAt: hoursAgo(47) })], NOW)).not.toBeNull();
    expect(findLastLike([tavernaDinner({ createdAt: hoursAgo(49) })], NOW)).toBeNull();
  });

  it("keeps a bill written EXACTLY 48h ago, and drops the one a millisecond older", () => {
    const edge = tavernaDinner({
      id: 201,
      createdAt: new Date(NOW.getTime() - LAST_LIKE_WINDOW_MS).toISOString(),
    });
    const overEdge = tavernaDinner({
      id: 202,
      createdAt: new Date(NOW.getTime() - LAST_LIKE_WINDOW_MS - 1).toISOString(),
    });

    expect(findLastLike([edge], NOW)?.expenseId).toBe(201);
    expect(findLastLike([overEdge], NOW)).toBeNull();
  });

  it("ignores a non-food bill even when it is far newer", () => {
    // «Как вчера» repeats a meal; a supermarket run has a different table every time.
    const market: RecentExpense = tavernaDinner({
      id: 301,
      categoryId: STORE_CATEGORY,
      categoryName: "Магазин",
      categorySupportsAlcohol: false,
      createdAt: at(2026, 8, 21, 20, 45),
    });

    expect(findLastLike([market], NOW)).toBeNull();
    expect(findLastLike([market, tavernaDinner()], NOW)?.expenseId).toBe(101);
  });

  it("ignores a soft-deleted bill (offering to repeat what was just un-done is the trap)", () => {
    const undone = tavernaDinner({ id: 401, status: "disabled", createdAt: at(2026, 8, 21, 20, 55) });

    expect(findLastLike([undone], NOW)).toBeNull();
    expect(findLastLike([undone, tavernaDinner()], NOW)?.expenseId).toBe(101);
  });

  it("ignores a bill with no participation rows and an unparseable created_at", () => {
    const empty = tavernaDinner({ id: 501, participations: [], createdAt: at(2026, 8, 21, 20, 50) });
    const broken = tavernaDinner({ id: 502, createdAt: "не дата" });

    expect(findLastLike([empty, broken], NOW)).toBeNull();
  });

  it("returns null for an empty history", () => {
    expect(findLastLike([], NOW)).toBeNull();
  });

  it("picks the NEWEST of several candidates, breaking a tie on the larger id", () => {
    const older = tavernaDinner({ id: 601, createdAt: at(2026, 8, 20, 13, 0) });
    const newer = tavernaDinner({ id: 602, createdAt: at(2026, 8, 21, 13, 0) });
    const tie = tavernaDinner({ id: 603, createdAt: at(2026, 8, 21, 13, 0) });

    expect(findLastLike([older, newer], NOW)?.expenseId).toBe(602);
    expect(findLastLike([newer, tie, older], NOW)?.expenseId).toBe(603);
  });

  it("describes the composition: participants, eaters, drinkers, first payer, meal window", () => {
    const suggestion = findLastLike([tavernaDinner()], NOW);

    expect(suggestion?.participants).toEqual(ROSTER);
    expect(suggestion?.eaters).toEqual(ROSTER);
    expect(suggestion?.drinkers).toEqual([ZHENYA, TOLYA]);
    expect(suggestion?.payer).toBe(ZHENYA);
    // Written at 20:15 local → the «Ужин» window (17:30–24:00).
    expect(suggestion?.meal).toBe("dinner");
  });

  it("reports a null payer for a bill that recorded none, and the first of several", () => {
    expect(findLastLike([tavernaDinner({ payers: [] })], NOW)?.payer).toBeNull();
    expect(findLastLike([tavernaDinner({ payers: [TOLYA, ZHENYA] })], NOW)?.payer).toBe(TOLYA);
  });

  it("reads the meal window from the LOCAL clock the bill was written on", () => {
    const lunch = tavernaDinner({ createdAt: at(2026, 8, 21, 13, 5) });
    const breakfast = tavernaDinner({ createdAt: at(2026, 8, 21, 9, 30) });

    expect(findLastLike([lunch], NOW)?.meal).toBe("lunch");
    expect(findLastLike([breakfast], NOW)?.meal).toBe("breakfast");
  });
});

// --- The subtitle. ----------------------------------------------------------------------------- //

/** A suggestion built by hand, so the description cases do not have to go through the probe. */
function suggestionOf(overrides: Partial<LastLikeSuggestion> = {}): LastLikeSuggestion {
  return {
    expenseId: 101,
    categoryId: FOOD_CATEGORY,
    categoryName: "Еда",
    categorySupportsAlcohol: true,
    meal: "dinner",
    participants: ROSTER,
    eaters: ROSTER,
    drinkers: [ZHENYA, TOLYA],
    payer: ZHENYA,
    ...overrides,
  };
}

describe("describeLastLike — the Ш0 subtitle, verbatim", () => {
  it("renders the artboard string exactly", () => {
    expect(describeLastLike(suggestionOf(), PEOPLE)).toBe("Ужин · ели все, пили Женя и Толя");
  });

  it("puts «и» before the LAST drinker, whatever the count", () => {
    expect(describeLastLike(suggestionOf({ drinkers: [ZHENYA] }), PEOPLE)).toBe(
      "Ужин · ели все, пили Женя",
    );
    expect(describeLastLike(suggestionOf({ drinkers: [ZHENYA, TOLYA, YULYA] }), PEOPLE)).toBe(
      "Ужин · ели все, пили Женя, Толя и Юля",
    );
  });

  it("drops the drinkers clause entirely for a dry bill", () => {
    expect(describeLastLike(suggestionOf({ drinkers: [] }), PEOPLE)).toBe("Ужин · ели все");
  });

  it("names the eaters when only some of the table ate", () => {
    const partial = suggestionOf({
      meal: "lunch",
      eaters: [ZHENYA, GALYA, TOLYA],
      drinkers: [],
    });

    expect(describeLastLike(partial, PEOPLE)).toBe("Обед · ели Женя, Галя и Толя");
  });

  it("says «все» when everyone on the bill drank too", () => {
    expect(describeLastLike(suggestionOf({ drinkers: ROSTER }), PEOPLE)).toBe(
      "Ужин · ели все, пили все",
    );
  });

  it("uses the category name for a non-meal category instead of a meal word", () => {
    const store = suggestionOf({
      categoryId: STORE_CATEGORY,
      categoryName: "Магазин",
      categorySupportsAlcohol: false,
      drinkers: [],
    });

    expect(describeLastLike(store, PEOPLE)).toBe("Магазин · ели все");
  });

  it("skips a person who has left the trip, and drops a clause whose names all vanish", () => {
    const gone = suggestionOf({
      participants: [ZHENYA, GALYA, TOLYA],
      eaters: [ZHENYA, GALYA],
      drinkers: [TOLYA],
    });
    const withoutTolya = PEOPLE.filter((p) => p.id !== TOLYA);

    // Толя has no name left to render: he is dropped from «ели», and «пили» — which was only him —
    // disappears rather than trailing a dangling verb.
    expect(describeLastLike(gone, withoutTolya)).toBe("Ужин · ели Женя и Галя");
  });

  it("renders nothing but the head when the bill has no eaters and no drinkers", () => {
    expect(describeLastLike(suggestionOf({ eaters: [], drinkers: [] }), PEOPLE)).toBe("Ужин");
  });

  it("uses «Поздний ужин» for a bill written after midnight", () => {
    expect(describeLastLike(suggestionOf({ meal: "late", drinkers: [] }), PEOPLE)).toBe(
      "Поздний ужин · ели все",
    );
  });
});

// --- «Применить». ------------------------------------------------------------------------------ //

/** The form state as the reducer will carry it — the composition plus everything it must not touch. */
interface FormStateLike extends LastLikeComposition {
  total: string;
  title: string;
  date: string;
  alcoholLines: { unitPrice: string; qty: string }[];
  personalItems: { memberId: number; amount: string }[];
}

function flags(ids: readonly number[], on: (id: number) => boolean): Record<number, boolean> {
  return Object.fromEntries(ids.map((id) => [id, on(id)]));
}

/** An empty v2 form: everyone in, everyone eating, no alcohol, the author fronting the bill. */
function emptyForm(overrides: Partial<FormStateLike> = {}): FormStateLike {
  return {
    categoryId: STORE_CATEGORY,
    categorySupportsAlcohol: false,
    alcohol: false,
    included: flags(ROSTER, () => true),
    ate: flags(ROSTER, () => true),
    drank: flags(ROSTER, () => false),
    payers: { rows: [{ memberId: TIMOFEY, amount: "186.40" }], primaryIndex: 0, frozen: false },
    total: "186.40",
    title: "Ужин в пятницу, 21.08",
    date: "2026-08-21",
    alcoholLines: [{ unitPrice: "27.00", qty: "2" }],
    personalItems: [{ memberId: YULYA, amount: "24.40" }],
    ...overrides,
  };
}

describe("applyLastLike — copies the composition, never the amounts", () => {
  it("copies the category, the eaters, the drinkers and the payer", () => {
    const next = applyLastLike(emptyForm(), suggestionOf());

    expect(next.categoryId).toBe(FOOD_CATEGORY);
    expect(next.categorySupportsAlcohol).toBe(true);
    expect(next.ate).toEqual(flags(ROSTER, () => true));
    expect(next.drank).toEqual(flags(ROSTER, (id) => id === ZHENYA || id === TOLYA));
    expect(next.alcohol).toBe(true);
    expect(next.payers.rows).toEqual([{ memberId: ZHENYA, amount: "186.40" }]);
  });

  it("LEAVES EVERY AMOUNT UNTOUCHED — the bill total, the payer row, the lines, the dishes", () => {
    const state = emptyForm();
    const next = applyLastLike(state, suggestionOf());

    expect(next.total).toBe("186.40");
    expect(next.payers.rows[0].amount).toBe("186.40");
    // Same array identity: not merely equal — never rebuilt, so no amount can be reformatted.
    expect(next.alcoholLines).toBe(state.alcoholLines);
    expect(next.personalItems).toBe(state.personalItems);
    // The rest of the untouched state rides through as well.
    expect(next.title).toBe(state.title);
    expect(next.date).toBe(state.date);
  });

  it("applying twice changes nothing the second time (idempotent)", () => {
    const once = applyLastLike(emptyForm(), suggestionOf());
    const twice = applyLastLike(once, suggestionOf());

    expect(twice).toEqual(once);
  });

  it("does not mutate the state it was given", () => {
    const state = emptyForm();
    const before = structuredClone(state);

    applyLastLike(state, suggestionOf());

    expect(state).toEqual(before);
  });

  it("excludes a roster member who was not on the source bill", () => {
    // Yesterday only four people went out; Тимофей and Юля stayed in.
    const four = [ZHENYA, GALYA, TOLYA, VIKA];
    const next = applyLastLike(
      emptyForm(),
      suggestionOf({ participants: four, eaters: four, drinkers: [ZHENYA] }),
    );

    expect(next.included).toEqual(flags(ROSTER, (id) => four.includes(id)));
    // Excluded means excluded on every layer — an included member who did NOT eat is what reveals
    // the «Отдельные блюда» section, and nobody asked for a dish here.
    expect(next.ate[TIMOFEY]).toBe(false);
    expect(next.drank[TIMOFEY]).toBe(false);
    expect(next.included[TIMOFEY]).toBe(false);
  });

  it("lets membership win over the layers: a non-participant never eats or drinks", () => {
    // A hand-built (inconsistent) suggestion — findLastLike derives eaters ⊆ participants, so this
    // is the defensive branch. It matters because an included member with `ate: false` is what
    // reveals «Отдельные блюда», and here Юля is not even on the bill.
    const inconsistent = suggestionOf({
      participants: [ZHENYA, TOLYA],
      eaters: [ZHENYA, TOLYA, YULYA],
      drinkers: [TOLYA, YULYA],
    });

    const next = applyLastLike(emptyForm(), inconsistent);

    expect(next.included[YULYA]).toBe(false);
    expect(next.ate[YULYA]).toBe(false);
    expect(next.drank[YULYA]).toBe(false);
    expect(next.ate[TOLYA]).toBe(true);
    expect(next.drank[TOLYA]).toBe(true);
  });

  it("clears the alcohol layer when nobody drank on the source bill", () => {
    const next = applyLastLike(
      emptyForm({ alcohol: true, drank: flags(ROSTER, () => true) }),
      suggestionOf({ drinkers: [] }),
    );

    expect(next.alcohol).toBe(false);
    expect(next.drank).toEqual(flags(ROSTER, () => false));
  });

  it("never turns the alcohol layer on for a category that cannot carry drinks", () => {
    const next = applyLastLike(
      emptyForm(),
      suggestionOf({ categorySupportsAlcohol: false, drinkers: [ZHENYA] }),
    );

    expect(next.alcohol).toBe(false);
  });

  it("collapses a multi-payer source to its first payer, keeping the typed amount", () => {
    // The source's per-payer split is defined by amounts, and amounts are what must not be copied.
    const next = applyLastLike(emptyForm(), suggestionOf({ payer: TOLYA }));

    expect(next.payers.rows).toEqual([{ memberId: TOLYA, amount: "186.40" }]);
  });

  it("drops co-payer rows and hands the bill back to auto-balance", () => {
    // Two rows, the second one typed, auto-balance frozen by that manual edit — a state left over
    // from a previous bill on the same screen.
    const state = emptyForm({
      payers: {
        rows: [
          { memberId: TIMOFEY, amount: "100.00" },
          { memberId: TOLYA, amount: "86.40" },
        ],
        primaryIndex: 0,
        frozen: true,
      },
    });

    const next = applyLastLike(state, suggestionOf());

    // One row, the primary index back in range, and the elastic primary un-frozen — none of which
    // is an amount: the surviving row keeps its own «100.00» verbatim.
    expect(next.payers.rows).toEqual([{ memberId: ZHENYA, amount: "100.00" }]);
    expect(next.payers.primaryIndex).toBe(0);
    expect(next.payers.frozen).toBe(false);
  });

  it("leaves the payer rows alone when the source payer is not on this roster", () => {
    const state = emptyForm();

    expect(applyLastLike(state, suggestionOf({ payer: 999 })).payers).toBe(state.payers);
    expect(applyLastLike(state, suggestionOf({ payer: null })).payers).toBe(state.payers);
  });

  // --- The payer must be one the SELECT can show. ---------------------------------------------- //
  //
  // `PayerSection` builds every payer `<select>` from the INCLUDED members alone (`members={included}`
  // on the page), so «the state is displayable» means precisely: every payer row names an included
  // member. A row naming anybody else renders no matching `<option>` — the browser shows the first
  // name in the list while state holds another id, and the avatar and aria-label go blank. No money
  // moves (the submitted id is the real one), which is exactly why no other assertion in this file
  // catches it: the screen, and only the screen, states a fact that is not the one being submitted.

  /** The ids the payer select would actually offer for this state. */
  function payerOptions(state: FormStateLike): number[] {
    return ROSTER.filter((id) => state.included[id]);
  }

  /** Every payer row names somebody the select can show. */
  function expectPayersDisplayable(state: FormStateLike): void {
    const options = payerOptions(state);
    for (const row of state.payers.rows) expect(options).toContain(row.memberId);
  }

  it("does NOT copy a payer who was not at the copied table, and does not seat him either", () => {
    // Yesterday Тимофей picked up the bill for four people he did not eat with — legal on the wire,
    // undisplayable on this screen.
    const four = [ZHENYA, GALYA, TOLYA, VIKA];
    const state = emptyForm({
      payers: { rows: [{ memberId: ZHENYA, amount: "186.40" }], primaryIndex: 0, frozen: false },
    });

    const next = applyLastLike(
      state,
      suggestionOf({ participants: four, eaters: four, drinkers: [ZHENYA], payer: TIMOFEY }),
    );

    // He is not dragged into the split to make the row renderable — that would invent a diner and
    // move everybody's share.
    expect(next.included[TIMOFEY]).toBe(false);
    expect(next.ate[TIMOFEY]).toBe(false);
    // The form keeps the payer it already had, amount verbatim, block identity intact.
    expect(next.payers).toBe(state.payers);
    expect(next.payers.rows).toEqual([{ memberId: ZHENYA, amount: "186.40" }]);
    expectPayersDisplayable(next);
  });

  it("moves the form's own payer onto the table when the copy excluded him", () => {
    // The default payer is the viewer (Тимофей), and yesterday's four did not include him: leaving
    // the row pointing at him is the same lie from the other direction.
    const four = [ZHENYA, GALYA, TOLYA, VIKA];
    const state = emptyForm(); // payer Тимофей, «186.40» typed

    const next = applyLastLike(
      state,
      suggestionOf({ participants: four, eaters: four, drinkers: [ZHENYA], payer: TIMOFEY }),
    );

    expect(next.included[TIMOFEY]).toBe(false);
    // First included member takes the row; the typed amount rides through untouched.
    expect(next.payers.rows).toEqual([{ memberId: ZHENYA, amount: "186.40" }]);
    expectPayersDisplayable(next);
  });

  it("re-points an orphaned payer row even when the source bill named no payer at all", () => {
    const four = [ZHENYA, GALYA, TOLYA, VIKA];
    const state = emptyForm();

    const next = applyLastLike(
      state,
      suggestionOf({ participants: four, eaters: four, drinkers: [], payer: null }),
    );

    expect(next.payers.rows).toEqual([{ memberId: ZHENYA, amount: "186.40" }]);
    expectPayersDisplayable(next);
  });

  it("re-points ONLY the orphaned co-payer row, keeping the others and the freeze", () => {
    const four = [ZHENYA, GALYA, TOLYA, VIKA];
    const state = emptyForm({
      payers: {
        rows: [
          { memberId: TOLYA, amount: "100.00" },
          { memberId: TIMOFEY, amount: "86.40" },
        ],
        primaryIndex: 1,
        frozen: true,
      },
    });

    const next = applyLastLike(
      state,
      suggestionOf({ participants: four, eaters: four, drinkers: [], payer: null }),
    );

    // Толя is still at the table and keeps his row untouched; Тимофей's row moves — with its own
    // «86.40» carried over, because re-pointing a row is not an amount.
    expect(next.payers.rows).toEqual([
      { memberId: TOLYA, amount: "100.00" },
      { memberId: ZHENYA, amount: "86.40" },
    ]);
    expect(next.payers.rows[0]).toBe(state.payers.rows[0]);
    // The row COUNT did not change, so the primary index stays in range and the freeze stands.
    expect(next.payers.primaryIndex).toBe(1);
    expect(next.payers.frozen).toBe(true);
    expectPayersDisplayable(next);
  });

  it("still copies a payer who WAS at the copied table", () => {
    // The guard is «not a participant», not «not everybody» — the ordinary case must survive it.
    const four = [ZHENYA, GALYA, TOLYA, VIKA];
    const next = applyLastLike(
      emptyForm(),
      suggestionOf({ participants: four, eaters: four, drinkers: [TOLYA], payer: TOLYA }),
    );

    expect(next.payers.rows).toEqual([{ memberId: TOLYA, amount: "186.40" }]);
    expectPayersDisplayable(next);
  });

  it("leaves every payer row displayable for every composition the probe can produce", () => {
    // The invariant itself, swept over the shapes: who is at the table × who fronted the bill.
    const tables = [ROSTER, [ZHENYA, GALYA, TOLYA, VIKA], [ZHENYA, TOLYA], [YULYA]];
    const payerCases = [null, ZHENYA, TOLYA, TIMOFEY, YULYA, 999];

    for (const table of tables) {
      for (const payer of payerCases) {
        const next = applyLastLike(
          emptyForm(),
          suggestionOf({ participants: table, eaters: table, drinkers: [], payer }),
        );

        expect(next.payers.rows.length).toBeGreaterThan(0);
        expectPayersDisplayable(next);
      }
    }
  });

  it("returns the state untouched when nobody from the source bill is on this roster", () => {
    const state = emptyForm();
    const strangers = suggestionOf({ participants: [901, 902], eaters: [901], drinkers: [902] });

    // Identity, so the caller can tell «ничего не применилось» from a no-op copy.
    expect(applyLastLike(state, strangers)).toBe(state);
  });

  it("keeps a blank payer amount blank (an empty form has nothing typed yet)", () => {
    const next = applyLastLike(
      emptyForm({ payers: { rows: [{ memberId: TIMOFEY, amount: "" }], primaryIndex: 0, frozen: false } }),
      suggestionOf(),
    );

    expect(next.payers.rows).toEqual([{ memberId: ZHENYA, amount: "" }]);
  });

  it("seeds a blank row when the form carried no payer row at all", () => {
    const next = applyLastLike(
      emptyForm({ payers: { rows: [], primaryIndex: 0, frozen: false } }),
      suggestionOf(),
    );

    // Never invents an amount — «не суммы» holds even when there is no amount to preserve.
    expect(next.payers.rows).toEqual([{ memberId: ZHENYA, amount: "" }]);
  });
});
