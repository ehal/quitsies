// formDraft.ts — «Черновик новой записи живёт до записи (переживает уход с экрана)» (Ф2 §11, and
// the flow footnote: «черновик живёт до записи»).
//
// CONTRACT (mirrors the tally.ts header, minus the money): THIS MODULE CONTAINS NO MONEY MATH. It
// moves money STRINGS between the form state and a storage slot and never parses, sums, rounds or
// compares one. `total`, `alcoholTotal`, every dish price and every payer amount survive a
// round trip byte-for-byte — a draft that "helpfully" normalised «12,50» or re-rendered «0.5» as
// «0.50» would silently change what the user typed, and the submit guards (`isValidMoney`) exist
// precisely to judge those strings at submit time, not here.
//
// WHY THIS FILE EXISTS AT ALL. There was ZERO persistence anywhere in this frontend before it, and
// several shipped UX decisions are workarounds for that absence — most visibly the «+» category
// chip, which opens trip settings in a NEW TAB (`formSections.tsx` → `CategoryChips`, `target=
// "_blank"`) because navigating there in-app threw away a half-filled bill. A draft is what lets
// that workaround retire. It is not retired in this change — `CategoryChips` belongs to another
// unit — but the reason it existed is now gone, and that is recorded here rather than in a commit
// message nobody will read.
//
// THREE RULES THE DRAFT LIVES BY, each of which is a decision and not an implementation detail:
//
//   1. CREATE MODE ONLY. An EDIT already has a durable record on the server; persisting a private,
//      unconfirmed copy of somebody else's recorded bill would mean the next visit to that screen
//      shows numbers that are in no ledger — and, worse, an untouched «Сохранить изменения» would
//      PUT that ghost back over the real one. The page never writes in edit mode and this module
//      never asks whether it is in one: the only caller decides, and its test pins it.
//
//   2. THE ROSTER, THE CURRENCY AND THE MEMBER LIST COME FROM THE SERVER, NEVER FROM STORAGE.
//      {@link restoreDraft} takes a freshly SEEDED state (`initialFormState`, built from the trip
//      that was just fetched) and lays the user's own input over it. A person who has since left
//      the trip is dropped rather than resurrected; a member who has since JOINED keeps the seed's
//      own default (included) rather than being invented as excluded. Nothing in the stored blob
//      can add a participant, change the currency, or alter how many minor units a bill has.
//
//   3. IT EXPIRES. {@link DRAFT_TTL_MS} is FOUR HOURS. The tightest gap between two adjacent meal
//      windows (pattern 12: завтрак ends 12:30, and the previous window opens at 8:00) is 4½
//      hours, so a bill abandoned at one meal can never resurface at the next — which is the one
//      way a draft turns from a rescue into a trap, because a stale total looks exactly like a
//      fresh one. An unbounded draft would also make the «Как вчера» accelerator unreachable
//      forever on a screen somebody once opened by accident.
//
// STORAGE IS UNTRUSTED INPUT. It is user-writable, survives deploys, and holds a shape this module
// alone defined — so everything read back goes through {@link readDraft}'s validator and anything
// malformed, expired, wrongly-versioned or belonging to another trip is DELETED rather than
// repaired. The failure mode of a half-understood draft (a bill that silently splits over the
// wrong people) is far worse than the failure mode of losing one.

import { parseLocalDay } from "./autoTitle";
import type { Meal } from "./autoTitle";
import { formatLocalDay } from "./expenseFormReducer";
import type {
  AlcoholMode,
  DatePreset,
  ExpenseFormState,
  SectionKey,
} from "./expenseFormReducer";

/**
 * The stored shape's version. BUMP IT whenever a field changes meaning rather than trying to
 * migrate: a draft is at most four hours old and is worth exactly one un-typed bill, so the honest
 * upgrade path is "throw it away", and a version mismatch is how {@link readDraft} recognises one.
 */
export const DRAFT_VERSION = 1;

/** Four hours — see rule 3 in the module header. */
export const DRAFT_TTL_MS = 4 * 60 * 60 * 1000;

/** The storage slot for one trip's draft. Per-trip: two trips can be open in two tabs. */
export function draftStorageKey(tripId: number): string {
  return `quitsies.expense-draft.v${DRAFT_VERSION}.${tripId}`;
}

/** One alcohol line as stored. `unitPrice`/`qty` are the typed strings, verbatim. */
export interface DraftAlcoholLine {
  id: string;
  name: string;
  mode: AlcoholMode;
  unitPrice: string;
  qty: string;
}

/** One «отдельное блюдо» as stored. `amount` is the typed string, verbatim. */
export interface DraftPersonalItem {
  id: string;
  memberId: number;
  title: string;
  amount: string;
}

/** The payer block as stored — who, what they typed, which row is elastic, and whether it froze. */
export interface DraftPayers {
  rows: { memberId: number; amount: string }[];
  primaryIndex: number;
  frozen: boolean;
}

/**
 * The persisted draft — the USER-OWNED slice of `ExpenseFormState` and nothing else.
 *
 * Deliberately ABSENT, each for the same reason (rule 2): `members`, `minorUnits`, `today`,
 * `todayMeal`, `existingTitles` and `adjustments` are all derived from the server or the clock at
 * mount, so storing them could only ever let a stale copy overrule the live one.
 *
 * `datePreset` is absent too, but for a different reason: it is DERIVED on the way back in
 * ({@link restoreDraft}). A draft written at 23:55 and restored at 00:05 stored `datePreset:
 * "today"` and a date that is now yesterday's — the chip and the date would disagree, and the chip
 * is the half nobody re-reads. The DATE is what the bill means; which chip lights up follows from
 * it.
 */
export interface ExpenseDraft {
  v: number;
  tripId: number;
  /** `Date.now()` at the moment of writing — the TTL clock. */
  savedAt: number;

  categoryId: number;
  categorySupportsAlcohol: boolean;
  categoryName: string;

  /** The auto-title's TEXT, plus whether a human has taken it over (pattern 12). */
  title: string;
  titleEdited: boolean;

  /** The expense's calendar day, `YYYY-MM-DD` — the wire shape. */
  date: string;
  meal: Meal;

  total: string;

  included: Record<number, boolean>;
  ate: Record<number, boolean>;
  drank: Record<number, boolean>;

  alcohol: boolean;
  alcoholTotal: string;
  alcoholDetailed: boolean;
  alcoholLines: DraftAlcoholLine[];

  personalItems: DraftPersonalItem[];
  payers: DraftPayers;

  /** Which sections were open — so the screen comes back where it was left, not folded shut. */
  expanded: Record<SectionKey, boolean>;
}

// --------------------------------------------------------------------------- //
// state → draft                                                               //
// --------------------------------------------------------------------------- //

/**
 * Snapshot the user-owned slice of the form. Pure; `now` is injected so the TTL edge is pinnable.
 *
 * Every collection is COPIED rather than referenced: the caller hands in live reducer state, and a
 * draft that shared an array with it would be mutated by the next transition and then written to
 * storage as something the user never saw.
 */
export function toDraft(
  state: ExpenseFormState,
  tripId: number,
  now: Date = new Date(),
): ExpenseDraft {
  return {
    v: DRAFT_VERSION,
    tripId,
    savedAt: now.getTime(),
    categoryId: state.categoryId,
    categorySupportsAlcohol: state.categorySupportsAlcohol,
    categoryName: state.categoryName,
    title: state.autoTitle.text,
    titleEdited: state.autoTitle.edited,
    date: state.date,
    meal: state.meal,
    total: state.total,
    included: { ...state.included },
    ate: { ...state.ate },
    drank: { ...state.drank },
    alcohol: state.alcohol,
    alcoholTotal: state.alcoholTotal,
    alcoholDetailed: state.alcoholDetailed,
    alcoholLines: state.alcoholLines.map((l) => ({
      id: l.id,
      name: l.name,
      mode: l.mode,
      unitPrice: l.unitPrice,
      qty: l.qty,
    })),
    personalItems: state.personalItems.map((i) => ({
      id: i.id,
      memberId: i.memberId,
      title: i.title,
      amount: i.amount,
    })),
    payers: {
      rows: state.payers.rows.map((r) => ({ memberId: r.memberId, amount: r.amount })),
      primaryIndex: state.payers.primaryIndex,
      frozen: state.payers.frozen,
    },
    expanded: { ...state.expanded },
  };
}

/**
 * Is there anything in this draft worth restoring?
 *
 * THE DRAFT IS ABOUT CONTENT, NOT ABOUT HAVING VISITED THE SCREEN. Without this test every open of
 * the form would leave a stored blob behind, and restoring it would silently suppress the «Как
 * вчера» accelerator — whose whole precondition is «в пустой форме» — on a form that is, in fact,
 * empty. So the caller writes only when this is true and clears otherwise, and refuses to restore
 * a content-free draft.
 *
 * A CATEGORY CHOICE ALONE IS NOT CONTENT, deliberately: the form SEEDS a category (the trip's
 * first) without the user doing anything, so «the category differs from the seed» cannot be told
 * apart from «the category list resolved» without keeping a second copy of the seed around. The
 * cost is that tapping only a category chip and leaving loses that one tap; it is one tap, and it
 * is visible on screen the whole time.
 */
export function draftHasContent(draft: ExpenseDraft): boolean {
  if (draft.total.trim() !== "") return true;
  if (draft.titleEdited) return true;
  if (draft.alcohol) return true;
  if (draft.alcoholTotal.trim() !== "") return true;
  if (draft.personalItems.length > 0) return true;
  if (draft.alcoholLines.some((l) => l.unitPrice.trim() !== "" || l.qty.trim() !== "")) return true;
  if (draft.payers.rows.length > 1 || draft.payers.frozen) return true;
  if (Object.values(draft.included).some((on) => on !== true)) return true;
  if (Object.values(draft.ate).some((on) => on !== true)) return true;
  if (Object.values(draft.drank).some((on) => on === true)) return true;
  return false;
}

// --------------------------------------------------------------------------- //
// draft → state                                                               //
// --------------------------------------------------------------------------- //

/**
 * The calendar day before `day`, `YYYY-MM-DD` → `YYYY-MM-DD`.
 *
 * A four-line mirror of the reducer's own PRIVATE `dayBefore`, which is not exported. Duplicated
 * rather than exported-for-one-caller because it is calendar arithmetic on a local date and this
 * module needs it for exactly one question — «is the stored date still what the «Вчера» chip
 * means?» — and because both spellings go through the same `parseLocalDay`/`formatLocalDay` pair,
 * so they cannot disagree about what a local day IS (the bug `toISOString()` causes).
 */
function dayBefore(day: string): string {
  const parsed = parseLocalDay(day);
  if (parsed === null) return day;
  parsed.setDate(parsed.getDate() - 1);
  return formatLocalDay(parsed);
}

/**
 * Lay a stored draft over a freshly SEEDED state, and return the merged draft.
 *
 * `seed` MUST be the output of `initialFormState` for the trip as it is RIGHT NOW (roster,
 * currency, today's date, today's meal). That is rule 2 of the header: this function can restore
 * what the user typed and tapped, and nothing else.
 *
 * WHAT HAPPENS TO A ROSTER THAT MOVED UNDER THE DRAFT:
 *   · a person who LEFT is dropped from every layer, from the dish rows and from the payer rows;
 *   · a person who JOINED takes the SEED's own answer (`included: true`, `ate: true`) rather than
 *     being invented as excluded — the collapsed fact row then reads «Участвуют все 7», which is
 *     both true and visible, whereas a silent exclusion is neither;
 *   · if the elastic PRIMARY payer left, the whole payer block falls back to the seed's (one row,
 *     the viewer, unfrozen) — an inherited «вручную» amount belonging to nobody is worse than
 *     re-typing one;
 *   · a dish whose owner is no longer a non-eating participant is dropped, mirroring the reducer's
 *     own `pruneOrphanDishes` — the engine answers PERSONAL_ITEM_UNKNOWN_PERSON otherwise.
 */
export function restoreDraft(seed: ExpenseFormState, draft: ExpenseDraft): ExpenseFormState {
  const roster = seed.members;
  const onRoster = (id: number): boolean => roster.some((m) => m.id === id);

  const layer = (
    stored: Record<number, boolean>,
    fallback: Record<number, boolean>,
  ): Record<number, boolean> => {
    const out: Record<number, boolean> = {};
    for (const m of roster) {
      out[m.id] = Object.prototype.hasOwnProperty.call(stored, m.id)
        ? stored[m.id] === true
        : fallback[m.id] === true;
    }
    return out;
  };

  const included = layer(draft.included, seed.included);
  const ate = layer(draft.ate, seed.ate);
  const drank = layer(draft.drank, seed.drank);
  // Membership outranks both layers — the same cascade the reducer applies when a member is
  // excluded by hand. A stored blob that says «не участвует, но ел» is not repaired, it is
  // overruled.
  for (const m of roster) {
    if (!included[m.id]) {
      ate[m.id] = false;
      drank[m.id] = false;
    }
  }

  // Keep the payer rows in their stored ORDER and carry the primary index with them, so dropping a
  // departed co-payer above the primary cannot silently promote a different row to «резиновый».
  const keptRows: { memberId: number; amount: string }[] = [];
  let primaryIndex = -1;
  draft.payers.rows.forEach((row, index) => {
    if (!onRoster(row.memberId)) return;
    if (index === draft.payers.primaryIndex) primaryIndex = keptRows.length;
    keptRows.push({ memberId: row.memberId, amount: row.amount });
  });
  const payers =
    keptRows.length > 0 && primaryIndex >= 0
      ? { rows: keptRows, primaryIndex, frozen: draft.payers.frozen }
      : seed.payers;

  const category =
    draft.categoryId > 0
      ? {
          categoryId: draft.categoryId,
          categorySupportsAlcohol: draft.categorySupportsAlcohol,
          categoryName: draft.categoryName,
        }
      : {
          categoryId: seed.categoryId,
          categorySupportsAlcohol: seed.categorySupportsAlcohol,
          categoryName: seed.categoryName,
        };
  const supports = category.categorySupportsAlcohol;

  const personalItems = draft.personalItems
    .filter((i) => onRoster(i.memberId) && included[i.memberId] && !ate[i.memberId])
    .map((i) => ({ id: i.id, memberId: i.memberId, title: i.title, amount: i.amount }));

  // The seed always carries ONE blank scaffold behind «Подробно: позиции»; a draft written before
  // that section was ever opened carries the same one. An EMPTY stored array would leave the
  // repeater with no row to type into at all.
  const alcoholLines =
    draft.alcoholLines.length > 0
      ? draft.alcoholLines.map((l) => ({
          id: l.id,
          name: l.name,
          mode: l.mode,
          unitPrice: l.unitPrice,
          qty: l.qty,
        }))
      : seed.alcoholLines;

  const datePreset: DatePreset =
    draft.date === seed.today
      ? "today"
      : draft.date === dayBefore(seed.today)
        ? "yesterday"
        : "custom";

  return {
    ...seed,
    ...category,
    // The stored text was generated from the stored category/date/meal, all three of which come
    // back with it, so an un-edited title is already consistent. It is regenerated anyway the
    // moment the same-day titles resolve (`setExistingTitles`), which is what makes the «(2)»
    // suffix correct against a feed that moved while the draft sat in storage.
    autoTitle: { text: draft.title, edited: draft.titleEdited },
    datePreset,
    date: draft.date,
    meal: draft.meal,
    total: draft.total,
    included,
    ate,
    drank,
    // A category that cannot carry drinks cannot carry a drinks sum or a dish either — the same
    // rule `setCategory` enforces, applied here because the stored category may have been a
    // different one when the alcohol was typed.
    alcohol: supports && draft.alcohol,
    alcoholTotal: draft.alcoholTotal,
    alcoholDetailed: draft.alcoholDetailed,
    alcoholLines,
    personalItems: supports ? personalItems : [],
    payers,
    expanded: { ...seed.expanded, ...draft.expanded },
  };
}

// --------------------------------------------------------------------------- //
// storage                                                                     //
// --------------------------------------------------------------------------- //

/**
 * `window.localStorage`, or null where there is none.
 *
 * LOCAL, NOT SESSION. The failure this feature exists for is a phone: the browser is backgrounded
 * in a taverna, the OS reclaims it, and the tab comes back cold — `sessionStorage` does not always
 * survive that, and never survives a relaunch. The staleness that buys is bounded by the TTL.
 *
 * Every access is wrapped: reading `window.localStorage` THROWS outright in a Safari private
 * window and in an iframe with third-party storage blocked, and `setItem` throws on quota. A form
 * that crashes because it could not save a draft would be a strictly worse product than one that
 * quietly does not save it.
 */
function defaultStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isRecordOfBooleans(v: unknown): v is Record<number, boolean> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  return Object.values(v as Record<string, unknown>).every((x) => typeof x === "boolean");
}

function isStringy(v: unknown): v is string {
  return typeof v === "string";
}

/**
 * Validate an untrusted blob into an {@link ExpenseDraft}, or null.
 *
 * Structural, not cosmetic: every field the restore reads is checked for TYPE, because storage is
 * writable by anything running on this origin and the cost of a wrong type here is a form that
 * throws while rendering somebody's bill. Values are NOT judged — «-5.00» in a money field is a
 * legal draft of an illegal bill, and refusing it here would silently discard the whole entry
 * instead of letting the submit guard say what is wrong.
 */
function asDraft(value: unknown, tripId: number): ExpenseDraft | null {
  if (typeof value !== "object" || value === null) return null;
  const d = value as Record<string, unknown>;
  if (d.v !== DRAFT_VERSION) return null;
  if (d.tripId !== tripId) return null;
  if (typeof d.savedAt !== "number" || !Number.isFinite(d.savedAt)) return null;
  if (typeof d.categoryId !== "number" || !Number.isFinite(d.categoryId)) return null;
  if (typeof d.categorySupportsAlcohol !== "boolean") return null;
  if (!isStringy(d.categoryName)) return null;
  if (!isStringy(d.title) || typeof d.titleEdited !== "boolean") return null;
  if (!isStringy(d.date) || !isStringy(d.meal)) return null;
  if (!isStringy(d.total) || !isStringy(d.alcoholTotal)) return null;
  if (typeof d.alcohol !== "boolean" || typeof d.alcoholDetailed !== "boolean") return null;
  if (!isRecordOfBooleans(d.included)) return null;
  if (!isRecordOfBooleans(d.ate)) return null;
  if (!isRecordOfBooleans(d.drank)) return null;
  if (!Array.isArray(d.alcoholLines)) return null;
  if (
    !d.alcoholLines.every((l) => {
      const line = l as Record<string, unknown>;
      return (
        typeof l === "object" &&
        l !== null &&
        isStringy(line.id) &&
        isStringy(line.name) &&
        (line.mode === "by-volume" || line.mode === "by-item") &&
        isStringy(line.unitPrice) &&
        isStringy(line.qty)
      );
    })
  ) {
    return null;
  }
  if (!Array.isArray(d.personalItems)) return null;
  if (
    !d.personalItems.every((i) => {
      const item = i as Record<string, unknown>;
      return (
        typeof i === "object" &&
        i !== null &&
        isStringy(item.id) &&
        typeof item.memberId === "number" &&
        isStringy(item.title) &&
        isStringy(item.amount)
      );
    })
  ) {
    return null;
  }
  const payers = d.payers as Record<string, unknown> | undefined;
  if (typeof payers !== "object" || payers === null) return null;
  if (!Array.isArray(payers.rows) || typeof payers.primaryIndex !== "number") return null;
  if (typeof payers.frozen !== "boolean") return null;
  if (
    !payers.rows.every((r) => {
      const row = r as Record<string, unknown>;
      return (
        typeof r === "object" && r !== null && typeof row.memberId === "number" && isStringy(row.amount)
      );
    })
  ) {
    return null;
  }
  if (typeof d.expanded !== "object" || d.expanded === null) return null;

  return value as ExpenseDraft;
}

/**
 * Read this trip's draft, or null.
 *
 * DELETES what it refuses. A blob that is expired, wrongly versioned, malformed, or filed under
 * another trip cannot become useful later, and leaving it in place means re-parsing and
 * re-rejecting it on every open of the screen for as long as the browser lives.
 */
export function readDraft(
  tripId: number,
  now: Date = new Date(),
  storage: Storage | null = defaultStorage(),
): ExpenseDraft | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(draftStorageKey(tripId));
  } catch {
    return null;
  }
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearDraft(tripId, storage);
    return null;
  }

  const draft = asDraft(parsed, tripId);
  if (draft === null) {
    clearDraft(tripId, storage);
    return null;
  }
  // A draft from the FUTURE (a device clock a minute fast, or one nudged by an NTP sync) has a
  // negative age and stays valid — the same call `findLastLike` makes about a skewed clock. Only
  // real age expires a draft.
  if (now.getTime() - draft.savedAt > DRAFT_TTL_MS) {
    clearDraft(tripId, storage);
    return null;
  }
  return draft;
}

/** Persist a draft. Silent on failure — see {@link defaultStorage}. */
export function writeDraft(draft: ExpenseDraft, storage: Storage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(draftStorageKey(draft.tripId), JSON.stringify(draft));
  } catch {
    // Quota, private mode, or a disabled store. A lost draft is a nuisance; a thrown render is a
    // lost bill.
  }
}

/** Drop this trip's draft. Called on a successful create, and on every refusal in {@link readDraft}. */
export function clearDraft(tripId: number, storage: Storage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(draftStorageKey(tripId));
  } catch {
    /* see writeDraft */
  }
}
