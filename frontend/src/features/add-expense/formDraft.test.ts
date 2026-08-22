// formDraft.test.ts — the first persistence this frontend has ever had, pinned at the unit level.
//
// The screen-level claims («a draft survives unmount/remount», «a draft is never written in edit
// mode», «a draft is cleared on a successful create») live in EditExpensePage.test.tsx, where a
// real page is mounted twice over MSW. What is pinned HERE is everything that has to be true for
// those claims to mean anything, and every one of them is a way a draft can quietly corrupt a bill
// rather than rescue one:
//
//   1. The money strings survive byte-for-byte. A draft that normalises what was typed changes the
//      bill without telling anybody.
//   2. The ROSTER wins over the stored blob, in every direction: a person who left is dropped, a
//      person who joined takes the form's own default, and nothing in storage can add a
//      participant or change the currency.
//   3. The date chip is DERIVED from the stored date, so a draft written before midnight cannot
//      come back claiming «сегодня» about yesterday's dinner.
//   4. Untrusted input is refused and DELETED, not repaired — wrong version, wrong trip, malformed
//      JSON, wrong types, or simply too old.
//   5. An empty form is not a draft, because restoring one would suppress the «Как вчера» row on a
//      form that really is empty.

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DRAFT_TTL_MS,
  DRAFT_VERSION,
  clearDraft,
  draftHasContent,
  draftStorageKey,
  readDraft,
  restoreDraft,
  toDraft,
  writeDraft,
} from "./formDraft";
import type { ExpenseDraft } from "./formDraft";
import { formatLocalDay, initialFormState } from "./expenseFormReducer";
import type { ExpenseFormState, FormMember } from "./expenseFormReducer";

const TRIP = 1;

const ZHENYA = 10;
const TOLYA = 11;
const YULYA = 12;

const ROSTER: FormMember[] = [
  { id: ZHENYA, name: "Женя", isPayerNode: true },
  { id: TOLYA, name: "Толя", isPayerNode: true },
  { id: YULYA, name: "Юля", isPayerNode: false },
];

/** A fixed clock so «сегодня» and the TTL edges are the test's to decide, not the machine's. */
const NOW = new Date(2026, 7, 21, 20, 15, 0); // 21.08.2026, 20:15 local — the «Ужин» window
const TODAY = formatLocalDay(NOW);
const YESTERDAY = formatLocalDay(new Date(2026, 7, 20, 20, 15, 0));

function seedState(members: FormMember[] = ROSTER): ExpenseFormState {
  return initialFormState({ members, viewerMemberId: ZHENYA, now: NOW, minorUnits: 2 });
}

/** A draft of the flagship taverna bill — everything a real entry carries, and nothing derived. */
function fullDraft(over: Partial<ExpenseDraft> = {}): ExpenseDraft {
  return {
    v: DRAFT_VERSION,
    tripId: TRIP,
    savedAt: NOW.getTime(),
    categoryId: 7,
    categorySupportsAlcohol: true,
    categoryName: "Еда",
    title: "Ужин в пятницу, 21.08",
    titleEdited: false,
    date: TODAY,
    meal: "dinner",
    total: "186.40",
    included: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: true },
    ate: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: false },
    drank: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: false },
    alcohol: true,
    alcoholTotal: "54.00",
    alcoholDetailed: false,
    alcoholLines: [{ id: "al-1", name: "", mode: "by-volume", unitPrice: "27.00", qty: "2" }],
    personalItems: [{ id: "pi-1", memberId: YULYA, title: "", amount: "24.40" }],
    payers: {
      rows: [
        { memberId: ZHENYA, amount: "100.00" },
        { memberId: TOLYA, amount: "86.40" },
      ],
      primaryIndex: 0,
      frozen: false,
    },
    expanded: {
      date: false,
      participants: false,
      eaters: true,
      dishes: true,
      alcohol: false,
      // Ф6 — the booking section is part of the persisted `expanded` map now (a booking draft is
      // exactly the thing a half-finished form should survive a reload with).
      booking: false,
      payers: true,
    },
    ...over,
  };
}

/** A `Storage` that lives in a Map — no jsdom global, so every test owns its own slot. */
function fakeStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
  } as Storage;
}

describe("toDraft — the snapshot", () => {
  it("carries every typed money string verbatim and nothing derived from the server", () => {
    const state: ExpenseFormState = {
      ...seedState(),
      total: "186.40",
      alcoholTotal: "54.00",
      personalItems: [{ id: "pi-1", memberId: YULYA, title: "Мусака", amount: "24.40" }],
      payers: {
        rows: [
          { memberId: ZHENYA, amount: "100.00" },
          { memberId: TOLYA, amount: "86.40" },
        ],
        primaryIndex: 0,
        frozen: true,
      },
    };

    const draft = toDraft(state, TRIP, NOW);

    expect(draft.total).toBe("186.40");
    expect(draft.alcoholTotal).toBe("54.00");
    expect(draft.personalItems).toEqual([
      { id: "pi-1", memberId: YULYA, title: "Мусака", amount: "24.40" },
    ]);
    expect(draft.payers).toEqual({
      rows: [
        { memberId: ZHENYA, amount: "100.00" },
        { memberId: TOLYA, amount: "86.40" },
      ],
      primaryIndex: 0,
      frozen: true,
    });
    expect(draft.savedAt).toBe(NOW.getTime());
    // Rule 2 of the header: none of these may ever come out of storage.
    expect(draft).not.toHaveProperty("members");
    expect(draft).not.toHaveProperty("minorUnits");
    expect(draft).not.toHaveProperty("existingTitles");
    expect(draft).not.toHaveProperty("today");
    // And the DATE PRESET is derived on the way back, never stored.
    expect(draft).not.toHaveProperty("datePreset");
  });

  it("does not leave a money string that trailing zeros or a comma would have 'fixed'", () => {
    const state = { ...seedState(), total: "12,5", alcoholTotal: "0.5" };
    const draft = toDraft(state, TRIP, NOW);
    // Both are illegal bills — `isValidMoney` says so at SUBMIT. A draft that repaired them would
    // change what the user typed behind their back.
    expect(draft.total).toBe("12,5");
    expect(draft.alcoholTotal).toBe("0.5");
  });

  it("copies its collections, so a later reducer transition cannot rewrite the snapshot", () => {
    const state = seedState();
    const draft = toDraft(state, TRIP, NOW);
    draft.included[ZHENYA] = false;
    draft.alcoholLines.push({ id: "x", name: "", mode: "by-item", unitPrice: "", qty: "" });
    expect(state.included[ZHENYA]).toBe(true);
    expect(state.alcoholLines).toHaveLength(1);
  });
});

describe("restoreDraft — the roster always wins", () => {
  it("restores the whole entry over a freshly seeded state", () => {
    const restored = restoreDraft(seedState(), fullDraft());

    expect(restored.total).toBe("186.40");
    expect(restored.categoryId).toBe(7);
    expect(restored.categoryName).toBe("Еда");
    expect(restored.alcohol).toBe(true);
    expect(restored.alcoholTotal).toBe("54.00");
    expect(restored.personalItems).toEqual([
      { id: "pi-1", memberId: YULYA, title: "", amount: "24.40" },
    ]);
    expect(restored.payers.rows).toEqual([
      { memberId: ZHENYA, amount: "100.00" },
      { memberId: TOLYA, amount: "86.40" },
    ]);
    expect(restored.expanded.dishes).toBe(true);
    expect(restored.expanded.participants).toBe(false);
  });

  it("takes members and minorUnits from the SEED even when the blob disagrees", () => {
    // A blob written for a 6-person EUR trip, restored into a 3-person one.
    const rogue = { ...fullDraft(), members: [{ id: 99 }], minorUnits: 0 } as unknown as ExpenseDraft;
    const restored = restoreDraft(seedState(), rogue);
    expect(restored.members).toEqual(ROSTER);
    expect(restored.minorUnits).toBe(2);
  });

  it("drops a person who has left the trip from every layer, their dish and their payer row", () => {
    // Юля is gone; her «не ел» flag, her dish and Толя's co-payer row must resolve without her.
    const seed = seedState([ROSTER[0], ROSTER[1]]);
    const restored = restoreDraft(seed, fullDraft());

    expect(Object.keys(restored.included).map(Number).sort()).toEqual([ZHENYA, TOLYA].sort());
    expect(restored.included).not.toHaveProperty(String(YULYA));
    expect(restored.personalItems).toEqual([]);
    expect(restored.payers.rows.map((r) => r.memberId)).toEqual([ZHENYA, TOLYA]);
  });

  it("gives a person who JOINED after the draft the form's own default, not a silent exclusion", () => {
    const newcomer: FormMember = { id: 13, name: "Тимофей", isPayerNode: true };
    const restored = restoreDraft(seedState([...ROSTER, newcomer]), fullDraft());
    // «Участвуют все 4» — true, and visible on the collapsed fact row. An invented `false` would
    // have removed him from the split with nothing on screen saying so.
    expect(restored.included[newcomer.id]).toBe(true);
    expect(restored.ate[newcomer.id]).toBe(true);
    expect(restored.drank[newcomer.id]).toBe(false);
  });

  it("lets membership overrule a stored «не участвует, но ел»", () => {
    const restored = restoreDraft(
      seedState(),
      fullDraft({
        included: { [ZHENYA]: true, [TOLYA]: false, [YULYA]: true },
        ate: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: false },
        drank: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: false },
      }),
    );
    expect(restored.included[TOLYA]).toBe(false);
    expect(restored.ate[TOLYA]).toBe(false);
    expect(restored.drank[TOLYA]).toBe(false);
  });

  it("keeps the elastic primary pointing at the same person when a co-payer above it is gone", () => {
    // Толя is the PRIMARY at index 1; Юля, at index 0, has left the trip. Dropping her must not
    // promote a different row to «резиновый».
    const draft = fullDraft({
      payers: {
        rows: [
          { memberId: YULYA, amount: "24.40" },
          { memberId: TOLYA, amount: "0.00" },
        ],
        primaryIndex: 1,
        frozen: false,
      },
    });
    const restored = restoreDraft(seedState([ROSTER[0], ROSTER[1]]), draft);
    expect(restored.payers.rows).toEqual([{ memberId: TOLYA, amount: "0.00" }]);
    expect(restored.payers.primaryIndex).toBe(0);
    expect(restored.payers.rows[restored.payers.primaryIndex].memberId).toBe(TOLYA);
  });

  it("falls back to the seed's payer block when the primary payer has left", () => {
    const draft = fullDraft({
      payers: {
        rows: [{ memberId: YULYA, amount: "186.40" }],
        primaryIndex: 0,
        frozen: true,
      },
    });
    const seed = seedState([ROSTER[0], ROSTER[1]]);
    const restored = restoreDraft(seed, draft);
    expect(restored.payers).toEqual(seed.payers);
    // …and the «вручную» freeze goes with the person it belonged to.
    expect(restored.payers.frozen).toBe(false);
  });

  it("drops a dish whose owner now eats the shared food (the reducer's own prune rule)", () => {
    const restored = restoreDraft(
      seedState(),
      fullDraft({ ate: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: true } }),
    );
    expect(restored.personalItems).toEqual([]);
  });

  it("closes the alcohol gate and drops the dishes for a category that cannot carry drinks", () => {
    const restored = restoreDraft(
      seedState(),
      fullDraft({ categorySupportsAlcohol: false, categoryName: "Магазин" }),
    );
    expect(restored.alcohol).toBe(false);
    expect(restored.personalItems).toEqual([]);
    // The typed sum is NOT erased — re-picking «Еда» brings it straight back.
    expect(restored.alcoholTotal).toBe("54.00");
  });

  it("keeps the seed's category when the draft never chose one", () => {
    const seed = { ...seedState(), categoryId: 4, categorySupportsAlcohol: true, categoryName: "Еда" };
    const restored = restoreDraft(seed, fullDraft({ categoryId: 0, categoryName: "" }));
    expect(restored.categoryId).toBe(4);
    expect(restored.categoryName).toBe("Еда");
  });

  it("keeps the seed's blank alcohol-line scaffold rather than an empty repeater", () => {
    const restored = restoreDraft(seedState(), fullDraft({ alcoholLines: [] }));
    expect(restored.alcoholLines).toHaveLength(1);
    expect(restored.alcoholLines[0].unitPrice).toBe("");
  });
});

describe("restoreDraft — the date chip is derived, never stored", () => {
  it("lights «Сегодня» for a draft whose stored date is still today", () => {
    const restored = restoreDraft(seedState(), fullDraft({ date: TODAY }));
    expect(restored.datePreset).toBe("today");
    expect(restored.date).toBe(TODAY);
  });

  it("lights «Вчера» for the day before", () => {
    const restored = restoreDraft(seedState(), fullDraft({ date: YESTERDAY }));
    expect(restored.datePreset).toBe("yesterday");
    expect(restored.date).toBe(YESTERDAY);
  });

  it("a draft written before midnight comes back as a DATED bill, not as «сегодня»", () => {
    // Written 21.08 at 23:55 with the «Сегодня» chip lit; restored 22.08 at 00:05. The bill is
    // still the 21st — and the chip must stop claiming otherwise.
    const seedAfterMidnight = initialFormState({
      members: ROSTER,
      viewerMemberId: ZHENYA,
      now: new Date(2026, 7, 22, 0, 5, 0),
      minorUnits: 2,
    });
    const restored = restoreDraft(seedAfterMidnight, fullDraft({ date: TODAY }));
    expect(restored.date).toBe(TODAY); // 21.08 — what the bill means
    expect(restored.datePreset).toBe("yesterday"); // …and 21.08 IS yesterday now
  });

  it("falls back to «Дата…» for anything older", () => {
    const restored = restoreDraft(seedState(), fullDraft({ date: "2026-08-14" }));
    expect(restored.datePreset).toBe("custom");
    expect(restored.date).toBe("2026-08-14");
  });
});

describe("draftHasContent — an empty form is not a draft", () => {
  function pristine(): ExpenseDraft {
    return toDraft(seedState(), TRIP, NOW);
  }

  it("is false for a form nobody has typed into", () => {
    expect(draftHasContent(pristine())).toBe(false);
  });

  it.each([
    ["a bill total", { total: "10.00" }],
    ["a hand-written title", { titleEdited: true, title: "Мой ужин" }],
    ["the alcohol gate", { alcohol: true }],
    ["an alcohol sum", { alcoholTotal: "54.00" }],
    ["a dish row", { personalItems: [{ id: "pi", memberId: YULYA, title: "", amount: "24.40" }] }],
    ["a second payer", { payers: { rows: [{ memberId: ZHENYA, amount: "0.00" }, { memberId: TOLYA, amount: "50.00" }], primaryIndex: 0, frozen: false } }],
    ["a frozen primary", { payers: { rows: [{ memberId: ZHENYA, amount: "50.00" }], primaryIndex: 0, frozen: true } }],
    ["an excluded participant", { included: { [ZHENYA]: true, [TOLYA]: false, [YULYA]: true } }],
    ["a cleared «ел»", { ate: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: false } }],
    ["a drinker", { drank: { [ZHENYA]: true, [TOLYA]: false, [YULYA]: false } }],
  ])("is true once there is %s", (_label, over) => {
    expect(draftHasContent({ ...pristine(), ...(over as Partial<ExpenseDraft>) })).toBe(true);
  });

  it("is true for a typed «Подробно: позиции» row even with no one-number sum", () => {
    const draft = pristine();
    draft.alcoholLines = [{ id: "al", name: "", mode: "by-volume", unitPrice: "27.00", qty: "" }];
    expect(draftHasContent(draft)).toBe(true);
  });

  it("is FALSE when only the category was tapped — the one documented gap", () => {
    // The form SEEDS a category, so «differs from the seed» is not observable without keeping a
    // second copy of the seed. One tap, visible on screen the whole time.
    expect(draftHasContent({ ...pristine(), categoryId: 999, categoryName: "Паром" })).toBe(false);
  });
});

describe("storage — read / write / clear", () => {
  let store: Storage;
  beforeEach(() => {
    store = fakeStorage();
  });

  it("round-trips a draft through the slot", () => {
    const draft = fullDraft();
    writeDraft(draft, store);
    expect(readDraft(TRIP, NOW, store)).toEqual(draft);
  });

  it("keys the slot per trip, so two trips in two tabs never collide", () => {
    writeDraft(fullDraft({ total: "10.00" }), store);
    writeDraft(fullDraft({ tripId: 2, total: "20.00" }), store);
    expect(readDraft(TRIP, NOW, store)?.total).toBe("10.00");
    expect(readDraft(2, NOW, store)?.total).toBe("20.00");
    expect(store.getItem(draftStorageKey(TRIP))).not.toBeNull();
    expect(store.getItem(draftStorageKey(2))).not.toBeNull();
  });

  it("clears one trip's slot and leaves the other alone", () => {
    writeDraft(fullDraft(), store);
    writeDraft(fullDraft({ tripId: 2 }), store);
    clearDraft(TRIP, store);
    expect(readDraft(TRIP, NOW, store)).toBeNull();
    expect(readDraft(2, NOW, store)).not.toBeNull();
  });

  it("returns null when nothing was ever written", () => {
    expect(readDraft(TRIP, NOW, store)).toBeNull();
  });
});

describe("storage — untrusted input is refused AND deleted", () => {
  it("expires a draft older than four hours, and drops it from the slot", () => {
    const store = fakeStorage();
    writeDraft(fullDraft(), store);
    const justInside = new Date(NOW.getTime() + DRAFT_TTL_MS);
    expect(readDraft(TRIP, justInside, store)).not.toBeNull();

    const justOutside = new Date(NOW.getTime() + DRAFT_TTL_MS + 1);
    expect(readDraft(TRIP, justOutside, store)).toBeNull();
    expect(store.getItem(draftStorageKey(TRIP))).toBeNull();
  });

  it("four hours is shorter than the gap between two adjacent meals", () => {
    // Pattern 12: завтрак 8:00–12:30. A bill abandoned at breakfast must be gone by lunch, or a
    // stale total comes back looking exactly like a fresh one.
    expect(DRAFT_TTL_MS).toBeLessThan(4.5 * 60 * 60 * 1000);
  });

  it("keeps a draft from the FUTURE — a device clock a minute fast is not staleness", () => {
    const store = fakeStorage();
    writeDraft(fullDraft({ savedAt: NOW.getTime() + 60_000 }), store);
    expect(readDraft(TRIP, NOW, store)).not.toBeNull();
  });

  it.each([
    ["a wrong version", { v: DRAFT_VERSION + 1 }],
    ["another trip's draft", { tripId: 77 }],
    ["a non-numeric savedAt", { savedAt: "recently" }],
    ["a money field that is not a string", { total: 186.4 }],
    ["a participation map that is not booleans", { included: { [ZHENYA]: "yes" } }],
    ["an alcohol line with an unknown mode", { alcoholLines: [{ id: "a", name: "", mode: "by-weight", unitPrice: "1", qty: "1" }] }],
    ["a dish row with no owner", { personalItems: [{ id: "p", title: "", amount: "1.00" }] }],
    ["a payer block with no rows array", { payers: { primaryIndex: 0, frozen: false } }],
    ["a payer row whose amount is a number", { payers: { rows: [{ memberId: ZHENYA, amount: 10 }], primaryIndex: 0, frozen: false } }],
  ])("refuses and deletes %s", (_label, over) => {
    const store = fakeStorage();
    store.setItem(draftStorageKey(TRIP), JSON.stringify({ ...fullDraft(), ...over }));
    expect(readDraft(TRIP, NOW, store)).toBeNull();
    expect(store.getItem(draftStorageKey(TRIP))).toBeNull();
  });

  it("refuses and deletes a slot that is not JSON at all", () => {
    const store = fakeStorage();
    store.setItem(draftStorageKey(TRIP), "{not json");
    expect(readDraft(TRIP, NOW, store)).toBeNull();
    expect(store.getItem(draftStorageKey(TRIP))).toBeNull();
  });

  it("survives a store that throws on every access, the way a private window does", () => {
    const hostile = {
      get length() {
        return 0;
      },
      clear: () => {
        throw new Error("denied");
      },
      getItem: () => {
        throw new Error("denied");
      },
      key: () => null,
      removeItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    } as unknown as Storage;

    expect(() => writeDraft(fullDraft(), hostile)).not.toThrow();
    expect(readDraft(TRIP, NOW, hostile)).toBeNull();
    expect(() => clearDraft(TRIP, hostile)).not.toThrow();
  });

  it("does nothing at all when there is no storage to talk to", () => {
    expect(readDraft(TRIP, NOW, null)).toBeNull();
    expect(() => writeDraft(fullDraft(), null)).not.toThrow();
    expect(() => clearDraft(TRIP, null)).not.toThrow();
  });
});

describe("the whole loop", () => {
  it("state → draft → storage → draft → state preserves what was typed and re-derives the rest", () => {
    const store = fakeStorage();
    const typed: ExpenseFormState = {
      ...seedState(),
      // A dish needs a category that can carry one — restoreDraft closes both the alcohol gate and
      // the dish rows for anything else, exactly as `setCategory` does.
      categoryId: 7,
      categorySupportsAlcohol: true,
      categoryName: "Еда",
      total: "186.40",
      alcohol: true,
      alcoholTotal: "54.00",
      ate: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: false },
      drank: { [ZHENYA]: true, [TOLYA]: true, [YULYA]: false },
      personalItems: [{ id: "pi-1", memberId: YULYA, title: "", amount: "24.40" }],
    };

    writeDraft(toDraft(typed, TRIP, NOW), store);
    const back = readDraft(TRIP, NOW, store);
    expect(back).not.toBeNull();
    const restored = restoreDraft(seedState(), back as ExpenseDraft);

    expect(restored.total).toBe("186.40");
    expect(restored.alcoholTotal).toBe("54.00");
    expect(restored.ate[YULYA]).toBe(false);
    expect(restored.personalItems).toEqual([
      { id: "pi-1", memberId: YULYA, title: "", amount: "24.40" },
    ]);
    // Re-derived from the live trip, never from the blob.
    expect(restored.members).toEqual(ROSTER);
    expect(restored.minorUnits).toBe(2);
    expect(restored.today).toBe(TODAY);
  });

  it("uses window.localStorage by default", () => {
    // The only test that touches the real global — everything else injects, so no test can leak a
    // draft into another.
    const key = draftStorageKey(TRIP);
    window.localStorage.removeItem(key);
    writeDraft(fullDraft());
    expect(window.localStorage.getItem(key)).not.toBeNull();
    expect(readDraft(TRIP, NOW)?.total).toBe("186.40");
    clearDraft(TRIP);
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it("never throws when window is missing (an SSR/prerender import)", () => {
    const original = globalThis.window;
    // @ts-expect-error — deliberately removing the global to exercise the guard.
    delete globalThis.window;
    try {
      expect(readDraft(TRIP, NOW)).toBeNull();
      expect(() => writeDraft(fullDraft())).not.toThrow();
      expect(() => clearDraft(TRIP)).not.toThrow();
    } finally {
      globalThis.window = original;
    }
  });
});

describe("the draft never outlives its purpose", () => {
  it("is a plain JSON object — nothing in it can execute or hold a reference", () => {
    const draft = fullDraft();
    const round = JSON.parse(JSON.stringify(draft)) as ExpenseDraft;
    expect(round).toEqual(draft);
    expect(vi.isMockFunction(round as unknown as () => void)).toBe(false);
  });
});
