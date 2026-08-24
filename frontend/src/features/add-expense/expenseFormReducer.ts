// expenseFormReducer.ts — the v2 expense-form state machine (Ф2 «Форма расхода v2 — один экран»).
//
// It replaces surveyReducer.ts, whose A→G branching survey is gone. The v2 form is ONE SCREEN of
// sections in a fixed order — Сумма → Категории → Участвуют → Ели → Отдельные блюда (по условию) →
// Алкоголь → Платил → CTA — where every section whose default is already right is collapsed into a
// «строка-факт» («Участвуют все 6 · по €31.07»). So this module holds SECTION state, not step state:
// there is no `visibleSteps`, no `stepNumber`, and nothing renumbers.
//
// WHAT IT DOES NOT DO: MONEY MATH. Not one sum, product, split or rounding decision lives here. Every
// bound, every reconcile and every parse is delegated to the four modules that own them and carry the
// contract in their own headers:
//   tally.ts            — `toMinorUnits`, the feature's SINGLE decimal-string parser, and the tally.
//   minorUnits.ts       — `asMinor`/`asClaim`/`atLeastZero`, the shared defensive guards.
//   componentClamps.ts  — «блюда + алкоголь ≤ суммы чека»: the clamps AND `reconcileComponents`.
//   payerBalance.ts     — the «резиновый» primary: `resolvePrimaryMinor`, `clampCoPayerAmount`,
//                         `reconcileCoPayers`, `levelUp`, and the counter selectors.
// The one numeric thing this file contains is {@link formatMinorUnits}, the INVERSE of
// `toMinorUnits` — an integer→text rendering with no addition, no comparison of money against money
// and no decision of any kind. It exists because the reconcilers answer in integers and the fields
// they correct hold TEXT; without it every caller would grow a private copy, which is exactly the
// drift minorUnits.ts was created to end. The server still computes the real split, and every client
// figure on this screen is an «ориентир» that ships with its disclaimer.
//
// THE RECONCILE HOLE THIS MODULE CLOSES. The clamps bound a component AGAINST THE TOTAL AT THE MOMENT
// IT IS TYPED, and the total is editable afterwards: чек «186.40» → алкоголь «54.00» → Толя «86.40»,
// then the total is corrected to «30.00». Every input was legal when it was made, and the form now
// claims 140.40 on a 30.00 bill — a red «превышение» on fields nobody hand-edited, and a payload the
// server answers with ALCOHOL_EXCEEDS_TOTAL / PAYMENTS_SUM_MISMATCH. `commitTotalEdit` therefore runs
// BOTH reconcilers against the total as it now stands, writes back only what they lowered, and keeps
// their report in `state.adjustments` so the UI can say WHICH named person's number moved and to what.
//
// IT RUNS AT THE COMMIT, NEVER ON THE KEYSTROKE. Correcting a total is select-all-then-type, so the
// first keystroke of «130.00» sets the total to «1» — ONE CENT. A reconcile there does exactly what
// it was built to do: it zeroes the alcohol and clamps Юля's dish to a cent, and the remaining digits
// then arrive with nothing left to restore. `setTotal` used to do precisely that, and what reached
// the server on a 186.40 → 130.00 correction was «130.00 / алкоголь 0.00 / блюдо 1.00» — a bill that
// never existed, ACCEPTED without complaint, because a zero alcohol component needs no drinker and
// the payments still balance. The drinkers' share simply collapsed into shared food, and the
// backspace path and the EDIT screen destroyed a RECORDED 54.00 the same way. The clamp exists so a
// person cannot type a number THE SERVER WILL REJECT; it was never meant to delete numbers the person
// already typed, and on a ledger built on soft-delete, an append-only audit log and a reason on every
// edit, a seam that eats typed money mid-word is out of character.
//
// SO A TRANSIENT KEYSTROKE IS NOT A DECISION, AND THE EDIT IS COMMITTED WHEN IT ENDS:
//   * `setTotal` stores the TEXT and nothing else — it never rewrites a field it does not own.
//   * `commitTotal` applies the bound and produces the report. This is the blur/submit hook.
//   * EVERY OTHER ACTION commits it first: attention moving to a different control ends the edit as
//     surely as a blur does, so the bound is re-applied at the first moment the answer can be
//     trusted. `COMMITS_NOTHING` lists the handful that must not, and says why for each.
// `commitTotalEdit` is idempotent and returns its argument by reference when nothing had to move, so
// the gate costs one reconcile and no allocation on the overwhelmingly common path.
//
// …WITH ONE DELIBERATE EXCEPTION: A NON-POSITIVE TOTAL RECONCILES NOTHING. `reconcileCoPayers` and
// `reconcileComponents` both zero every row against a total of 0, which is correct for the question
// they are asked and catastrophic for the question the FIELD asks: an empty «Сумма по чеку» is a bill
// being retyped (select-all, backspace), not a €0.00 bill, and wiping «54.00» plus every named
// person's dish on the way past an empty string destroys typed money to prevent a state that is
// unreachable anyway — `counterState` reads "neutral" at total ≤ 0, so nothing false is on screen
// while the field is empty. Pinned by «clearing the amount field does not wipe the alcohol sum or the
// dish rows». (The commit rule above generalises this exception rather than replacing it: an empty
// field is now safe because NO intermediate value reconciles, and it stays safe at the commit too.)
//
// THE EIGHT INVARIANTS CARRIED OVER FROM surveyReducer.ts. Its 465-line spec is deleted with it; what
// those lines actually protected is ported here, one test each in expenseFormReducer.test.ts:
//   1. Every member starts included and ate; alcohol off; nobody drank; ONE payer row at the person
//      the viewer claimed (else members[0]).
//   2. Excluding the LAST included member is refused — the state is returned unchanged.
//   3. Excluding a member cascades ate/drank off AND reassigns any payer row pointing at them.
//   4. `removePayer` / `removeAlcoholLine` keep at least one row.
//   5. Choosing a category with `supportsAlcohol: false` forces the alcohol gate off.
//   6. `reseed` CARRIES OVER the category unless explicitly overridden (the roster-vs-categories
//      race: the two fetches resolve in either order, and the loser used to wipe the selection).
//   7. `hydrate` rebuilds included/ate/drank from participation ROWS — absence means excluded, so a
//      member added to the trip AFTER the bill was recorded starts excluded.
//   8. The total→payer mirror's EFFECT: a single-payer bill needs no payer interaction at all. v2
//      supersedes the string mirror with `autoPrimaryMinor` — the sole row IS the elastic primary,
//      so it holds the whole bill by derivation — but the property is the same one, and the
//      hydrated half of it survives too: recorded payer amounts are FROZEN, never recomputed.

import { isValidMoney } from "./addExpenseSchema";
import { formatAutoTitle, mealForTime, nextOrdinal, parseLocalDay } from "./autoTitle";
import type { Meal } from "./autoTitle";
import {
  clampAlcoholInputMinor,
  clampDishInputMinor,
  reconcileComponents,
  sharedFoodMinor,
  sumDishesMinor,
} from "./componentClamps";
import type { ComponentAdjustment } from "./componentClamps";
import { asMinor } from "./minorUnits";
import {
  clampCoPayerAmount,
  levelUp,
  reconcileCoPayers,
  resolvePrimaryMinor,
} from "./payerBalance";
import type { CoPayerAdjustment, PayerBalanceInput } from "./payerBalance";
import { toMinorUnits } from "./tally";
import type { SurveyStep } from "../../lib/errors";

// --------------------------------------------------------------------------- //
// Domain shapes                                                               //
// --------------------------------------------------------------------------- //

/** A roster member as the form sees it (presentation facts only — no money). */
export interface FormMember {
  id: number;
  name: string;
  /** True for a payer node (settled_by === null) — drives the `.payer` avatar ring. */
  isPayerNode: boolean;
}

/** The two alcohol-line entry modes (design shape; mapped to the server `kind` in toPayload). */
export type AlcoholMode = "by-volume" | "by-item";

/** One alcohol line of the «Подробно: позиции» mode. Money/qty are STRINGS, never parsed here. */
export interface AlcoholLine {
  /** Stable client-only key (never sent to the server). */
  id: string;
  name: string;
  mode: AlcoholMode;
  unitPrice: string;
  qty: string;
}

/** One payer row — a member and the amount they fronted (a typed decimal string). */
export interface PayerRow {
  memberId: number;
  amount: string;
  /**
   * Ф6 — the day THIS contribution was handed over (`YYYY-MM-DD`), when the server recorded one.
   *
   * Never typed here: there is no date input on a payer row, and there should not be — an ordinary
   * bill's payments all happen on the expense's own date. It exists so an EDIT can carry back what
   * a BOOKING recorded. A booking's deposit and its remainder are paid on different days by
   * possibly different people, and the composite edit is a full replace: without this field an
   * untouched save of a part-paid booking would silently re-date every payment to the day the
   * booking was made, erasing the only fact that makes «внёс Женя · 21.08 / внёс Толя · 25.08»
   * legible.
   *
   * IT SURVIVES EVERY OTHER TRANSITION FOR FREE, and that is deliberate rather than lucky: every
   * reducer branch that touches a row rewrites it as `{ ...row, amount }`, so the recorded day
   * rides along through a clamp, a level-up and a reconcile without any of them knowing about it.
   * The one place it had to be threaded BY HAND is {@link payerAmounts}, which rebuilds the rows
   * field by field — see the note there.
   */
  paidOn?: string | null;
}

/**
 * One «отдельное блюдо» — a dish a single participant ordered for themselves (Ф2 §5).
 *
 * `title` is DISPLAY-ONLY and starts empty: the artboard's «Отдельно: Юля» is a PLACEHOLDER the
 * section renders from the owner's name, not typed text, and the expense card falls back to the
 * same name when the stored title is blank. Seeding the string here would freeze a name that can
 * still be edited in trip settings, so the payload omits `title` entirely while it is blank.
 */
export interface PersonalItem {
  /** Stable client-only key (never sent to the server). */
  id: string;
  /** The OWNER — must be an included member, or the engine raises PERSONAL_ITEM_UNKNOWN_PERSON. */
  memberId: number;
  title: string;
  /** The dish price as a typed decimal string. */
  amount: string;
}

/**
 * The auto-title (pattern 12) as state: the generated text plus whether a HUMAN has taken it over.
 * While `edited` is false the text regenerates on every category/date/meal change; once true nothing
 * regenerates it again — including the erase X, which sets `text: ""` and `edited: true` so an
 * emptied title stays empty (the feed then shows the category).
 */
export interface AutoTitleState {
  text: string;
  edited: boolean;
}

/** «Сегодня» · «Вчера» · «Дата…» — the three chips of the date panel (pattern 17). */
export type DatePreset = "today" | "yesterday" | "custom";

/**
 * The collapsible sections of the v2 form, in artboard order.
 *
 * `booking` (Ф6) is the one that is not in the Ф2 artboard: it is a NEW SIBLING, rendered only for
 * a category whose `kind` takes a booking, and it sits immediately before «Платил» because that is
 * the question it answers — and, with «Предоплата» on, REPLACES (see AddExpensePage).
 */
export type SectionKey =
  | "date"
  | "participants"
  | "eaters"
  | "dishes"
  | "alcohol"
  | "booking"
  | "payers";

/** The payer block: the rows, WHICH row is the elastic primary, and whether it was hand-edited. */
export interface PayerState {
  rows: PayerRow[];
  /** Index into `rows` of the «резиновый» primary (pattern 13's dashed «авто» field). */
  primaryIndex: number;
  /** True once the PRIMARY was edited by hand — the badge flips «авто» → «вручную». */
  frozen: boolean;
}

/**
 * WHAT THE LAST RECONCILE MOVED — so the UI can name it («Толя уменьшен до €50.00») instead of
 * letting a number change under someone's hands. Overwritten by every `setTotal`, replaced by
 * `levelUpPayers`, cleared by `dismissAdjustments`.
 *
 * CO-PAYER INDICES ARE REMAPPED TO PAYER **ROW** INDICES HERE. `reconcileCoPayers` numbers its
 * adjustments within the co-payer array it was handed (which excludes the primary); the UI holds
 * `payers.rows` and needs to look a NAME up, so the translation happens once, at the seam that owns
 * both orders, and never at a call site.
 */
export interface ReconcileReport {
  source: "total" | "level-up" | null;
  /** Alcohol first, then dish rows in ascending `personalItems` index order. */
  components: ComponentAdjustment[];
  /** `index` is the index in `payers.rows` — see above. */
  coPayers: CoPayerAdjustment[];
}

/** The whole v2 draft. */
export interface ExpenseFormState {
  /** The roster the form was seeded from (stable for the screen's lifetime). */
  members: FormMember[];
  /** The trip currency's minor-unit count (EUR → 2), data-driven via `deriveMinorUnits`. */
  minorUnits: number;

  /** The REAL server category id (0 until one is chosen — an id is never guessed). */
  categoryId: number;
  /** That category's own `supports_alcohol` flag — the gate for «Ели», алкоголь and блюда. */
  categorySupportsAlcohol: boolean;
  /** That category's display name — the head of the auto-title for a non-meal category. */
  categoryName: string;

  autoTitle: AutoTitleState;
  /** Titles already recorded for the SAME DAY — the duplicate «(2)» suffix reads this. */
  existingTitles: string[];

  /** The local calendar day at mount, `YYYY-MM-DD` — «сегодня». */
  today: string;
  /** The meal window at mount (`mealForTime`) — used whenever the date is «сегодня». */
  todayMeal: Meal;
  datePreset: DatePreset;
  /** The expense's calendar day, `YYYY-MM-DD` (the wire shape). */
  date: string;
  /** The meal chip; only meaningful for a category that supports alcohol. */
  meal: Meal;

  /** «Сумма по чеку» as typed. RHF/`isValidMoney` own validation; nothing here parses it twice. */
  total: string;

  included: Record<number, boolean>;
  ate: Record<number, boolean>;
  drank: Record<number, boolean>;

  /** The alcohol gate («Алкоголь — нет» until it is on). */
  alcohol: boolean;
  /** «Сумма алкоголя из счёта» — ONE number (server-side: one «по объёму × 1» line). */
  alcoholTotal: string;
  /** «Подробно: позиции» — the classic price × litres / поштучно rows instead of the one number. */
  alcoholDetailed: boolean;
  alcoholLines: AlcoholLine[];

  personalItems: PersonalItem[];
  payers: PayerState;

  /** Which sections are open. Nothing here ever collapses a section on an EDIT (see the reducer). */
  expanded: Record<SectionKey, boolean>;
  adjustments: ReconcileReport;
}

// --------------------------------------------------------------------------- //
// Actions                                                                     //
// --------------------------------------------------------------------------- //

/** One participation row as `hydrate` receives it (the wire shape of an existing expense). */
export interface HydrateParticipation {
  person: number;
  ate: boolean;
  drank: boolean;
}

/** One stored dish as `hydrate` receives it (`personal_items[]` — `person`, NOT `member_id`). */
export interface HydratePersonalItem {
  person: number;
  title: string;
  amount: string;
}

export type ExpenseFormAction =
  /**
   * Re-seed from a freshly loaded ROSTER (the persons query resolves AFTER the lazy initializer
   * ran with an empty roster). The CATEGORY is carried over unless explicitly overridden — see
   * invariant 6.
   */
  | {
      type: "reseed";
      members: FormMember[];
      viewerMemberId?: number;
      now?: Date;
      minorUnits?: number;
      existingTitles?: readonly string[];
      categoryId?: number;
      categorySupportsAlcohol?: boolean;
      categoryName?: string;
    }
  /** Seed the WHOLE draft from an expense that already exists (the edit screen). */
  | {
      type: "hydrate";
      members: FormMember[];
      minorUnits?: number;
      now?: Date;
      categoryId: number;
      categorySupportsAlcohol: boolean;
      categoryName: string;
      title: string;
      date: string;
      total: string;
      participations: HydrateParticipation[];
      alcoholLines: { mode: AlcoholMode; unitPrice: string; qty: string }[];
      personalItems: HydratePersonalItem[];
      payers: PayerRow[];
    }
  | { type: "setCategory"; categoryId: number; supportsAlcohol: boolean; name: string }
  | { type: "setExistingTitles"; titles: readonly string[] }
  | { type: "setTitle"; title: string }
  | { type: "eraseTitle" }
  | { type: "setDatePreset"; preset: DatePreset; date?: string }
  | { type: "setMeal"; meal: Meal }
  | { type: "setTotal"; total: string }
  /**
   * THE TOTAL EDIT IS FINISHED — apply «блюда + алкоголь ≤ чека» and «больше счёта не ввести» to the
   * total as it now stands, and report what had to move. Dispatch it wherever the amount field loses
   * the user (blur), and on the submit path; `commitTotalEdit` is the same transition as a plain
   * function for a caller that has the live state in hand and cannot wait for a dispatch.
   */
  | { type: "commitTotal" }
  | { type: "toggleSection"; section: SectionKey }
  | { type: "expandSection"; section: SectionKey }
  | { type: "toggleIncluded"; memberId: number }
  | { type: "toggleAte"; memberId: number }
  | { type: "toggleDrank"; memberId: number }
  | { type: "setAlcohol"; on: boolean }
  | { type: "setAlcoholTotal"; amount: string }
  | { type: "setAlcoholDetailed"; on: boolean }
  | { type: "addAlcoholLine" }
  | { type: "removeAlcoholLine"; id: string }
  | { type: "setAlcoholLineMode"; id: string; mode: AlcoholMode }
  | { type: "setAlcoholLineField"; id: string; field: "name" | "unitPrice" | "qty"; value: string }
  | { type: "addPersonalItem"; memberId?: number }
  | { type: "setPersonalItemTitle"; id: string; title: string }
  | { type: "setPersonalItemAmount"; id: string; amount: string }
  | { type: "removePersonalItem"; id: string }
  | { type: "addPayer"; memberId?: number }
  | { type: "removePayer"; index: number }
  | { type: "setPayerMember"; index: number; memberId: number }
  | { type: "setPayerAmount"; index: number; amount: string }
  | { type: "levelUpPayers" }
  | { type: "dismissAdjustments" };

// --------------------------------------------------------------------------- //
// Text ↔ integer minor units (the ONLY numeric code in this file)             //
// --------------------------------------------------------------------------- //

/**
 * Render an integer count of minor units as the plain decimal STRING a money field holds — the exact
 * inverse of `toMinorUnits` (tally.ts), and the only reason this module touches a number at all.
 *
 * It is a FORMATTER, not arithmetic: no two money values are ever added, compared or divided here;
 * the integer arrives already decided by `reconcileComponents` / `reconcileCoPayers` / `levelUp`, and
 * all this does is place the decimal point. `Math.trunc(abs / scale)` on a safe integer is exact —
 * the same integer/scale technique tally.ts uses in the other direction — and no value ever passes
 * through a float sum. A 0-minor-unit currency (JPY) renders with no fraction at all.
 *
 * There is NO currency sign: every field on this form holds a bare number («24.40»), and «€» belongs
 * to the labels, the CTA and the captions, which are the section components' business.
 */
export function formatMinorUnits(minor: number, minorUnits: number): string {
  const value = asMinor(minor);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (minorUnits <= 0) return `${sign}${abs}`;
  const scale = 10 ** minorUnits;
  const whole = Math.trunc(abs / scale);
  const frac = abs - whole * scale;
  return `${sign}${whole}.${String(frac).padStart(minorUnits, "0")}`;
}

/** Two digits, zero-padded. */
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * A Date → `YYYY-MM-DD` in LOCAL time. `toISOString()` is NOT equivalent and must never replace it:
 * it renders the UTC day, so east of Greenwich a late-evening dinner is filed on TOMORROW. This is
 * the write-side counterpart of `parseLocalDay` (autoTitle.ts), which documents the read side.
 */
export function formatLocalDay(at: Date): string {
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;
}

/** The calendar day before `day` (`YYYY-MM-DD`), via the local-midnight parse. */
function dayBefore(day: string): string {
  const parsed = parseLocalDay(day);
  if (parsed === null) return day;
  parsed.setDate(parsed.getDate() - 1);
  return formatLocalDay(parsed);
}

// --------------------------------------------------------------------------- //
// Private helpers                                                             //
// --------------------------------------------------------------------------- //

let lineSeq = 0;
/** Mint a process-unique alcohol-line key (client-only; never sent to the server). */
function nextLineId(): string {
  lineSeq += 1;
  return `liq${lineSeq}`;
}

let dishSeq = 0;
/** Mint a process-unique dish key (client-only; never sent to the server). */
function nextDishId(): string {
  dishSeq += 1;
  return `dish${dishSeq}`;
}

/** A blank by-volume alcohol-line scaffold (so «Подробно» is never empty when revealed). */
function blankAlcoholLine(): AlcoholLine {
  return { id: nextLineId(), name: "", mode: "by-volume", unitPrice: "", qty: "" };
}

/** Build a `Record<id, value>` over every member id. */
function recordOver(members: FormMember[], value: boolean): Record<number, boolean> {
  const out: Record<number, boolean> = {};
  for (const m of members) out[m.id] = value;
  return out;
}

/** The first still-included member id (used to seed/reassign a payer row). */
function firstIncludedId(
  state: Pick<ExpenseFormState, "members" | "included">,
): number | undefined {
  return state.members.find((m) => state.included[m.id])?.id;
}

/**
 * Every section closed — the v2 default, where each section is a one-line «строка-факт».
 *
 * `booking` IS THE ONE EXCEPTION, and the rule is what explains it: a section collapses because its
 * DEFAULT IS ALREADY RIGHT («Участвуют все 6»). A booking has no right default — a «Жильё» bill
 * with no dates, no address and no price is not a bill anyone meant to enter — so the block that
 * asks for them opens with the category. It is rendered at all only for a booking category, so this
 * `true` changes nothing on any other form.
 */
function collapsedSections(): Record<SectionKey, boolean> {
  return {
    date: false,
    participants: false,
    eaters: false,
    dishes: false,
    alcohol: false,
    booking: true,
    payers: false,
  };
}

/** The empty reconcile report. */
function noAdjustments(): ReconcileReport {
  return { source: null, components: [], coPayers: [] };
}

/** Regenerate the auto-title unless a human has taken it over (pattern 12). */
function regenerateAutoTitle(state: ExpenseFormState): AutoTitleState {
  if (state.autoTitle.edited) return state.autoTitle;
  const input = {
    categoryName: state.categoryName,
    supportsAlcohol: state.categorySupportsAlcohol,
    date: state.date,
    meal: state.meal,
  };
  const base = formatAutoTitle({ ...input, ordinal: 1 });
  if (base === "") return { text: "", edited: false };
  const ordinal = nextOrdinal(state.existingTitles, base);
  return { text: formatAutoTitle({ ...input, ordinal }), edited: false };
}

/** Drop every dish whose owner is no longer a dish owner (excluded, or eating the shared food). */
function pruneOrphanDishes(state: ExpenseFormState): PersonalItem[] {
  const kept = state.personalItems.filter(
    (item) => state.included[item.memberId] && !state.ate[item.memberId],
  );
  return kept.length === state.personalItems.length ? state.personalItems : kept;
}

/**
 * Re-derive the state after the eater set changed: orphan dishes go, and the «Отдельные блюда»
 * section opens the moment it first has something to show (and closes when it has nothing).
 */
function afterEaterChange(state: ExpenseFormState, wasVisible: boolean): ExpenseFormState {
  const personalItems = pruneOrphanDishes(state);
  const nowVisible = showPersonalItems({ ...state, personalItems });
  if (nowVisible === wasVisible) return { ...state, personalItems };
  return {
    ...state,
    personalItems,
    expanded: { ...state.expanded, dishes: nowVisible },
  };
}

/** The row indices of the co-payers (every row except the primary), in row order. */
function coPayerIndices(payers: PayerState): number[] {
  const out: number[] = [];
  payers.rows.forEach((_, i) => {
    if (i !== payers.primaryIndex) out.push(i);
  });
  return out;
}

/** The co-payer amounts in integer minor units, in row order. */
function coPayerMinorOf(state: ExpenseFormState): number[] {
  return coPayerIndices(state.payers).map((i) =>
    toMinorUnits(state.payers.rows[i].amount, state.minorUnits),
  );
}

// --------------------------------------------------------------------------- //
// Initial state                                                               //
// --------------------------------------------------------------------------- //

/** Everything the initial state needs. `now` is INJECTED so the reducer itself stays pure. */
export interface FormSeed {
  members: FormMember[];
  /** The participant the signed-in user claimed, if any — seeds the default payer (MEMBER-02). */
  viewerMemberId?: number;
  /**
   * The local clock reading at mount. It is read EXACTLY ONCE, here, and split into `today` +
   * `todayMeal`; no reducer case ever calls `new Date()`, so every transition is a pure function of
   * its inputs and the whole machine is testable without faking time.
   */
  now?: Date;
  minorUnits?: number;
  /** Same-day titles already in the feed — the «(2)» duplicate suffix reads this. */
  existingTitles?: readonly string[];
  categoryId?: number;
  categorySupportsAlcohol?: boolean;
  categoryName?: string;
}

/**
 * Seed a fresh draft: ALL members included (the literal EXP-02 pre-selection) and eating, alcohol
 * off, nobody drinking, one alcohol-line scaffold behind the «Подробно» link, NO dishes, and ONE
 * payer row — the person the viewer claimed, else the first member.
 *
 * That single row is the whole of invariant 8 in v2: it IS the elastic primary, so
 * `autoPrimaryMinor(total, [])` hands it the entire bill the moment a total is typed and a
 * single-payer expense needs no payer interaction at all. The old string mirror (and its
 * `payerAmountTouched` flag) is gone with the survey; `frozen` replaces it and means something
 * sharper — «the human typed THIS number into the primary field».
 *
 * NO category is chosen (`categoryId: 0`): the trip's list is fetched, so the screen picks the first
 * ACTIVE one when it arrives. Guessing an id here is what once filed expenses under whatever
 * category happened to hold that id in another trip.
 */
export function initialFormState(seed: FormSeed): ExpenseFormState {
  const { members, viewerMemberId } = seed;
  const now = seed.now ?? new Date();
  const today = formatLocalDay(now);
  const todayMeal = mealForTime(now);

  const viewerIsMember = viewerMemberId != null && members.some((m) => m.id === viewerMemberId);
  const primaryId = (viewerIsMember ? viewerMemberId : members[0]?.id) ?? 0;

  const base: ExpenseFormState = {
    members,
    minorUnits: seed.minorUnits ?? 2,
    categoryId: seed.categoryId ?? 0,
    categorySupportsAlcohol: seed.categorySupportsAlcohol ?? false,
    categoryName: seed.categoryName ?? "",
    autoTitle: { text: "", edited: false },
    existingTitles: [...(seed.existingTitles ?? [])],
    today,
    todayMeal,
    datePreset: "today",
    date: today,
    meal: todayMeal,
    total: "",
    included: recordOver(members, true),
    ate: recordOver(members, true),
    drank: recordOver(members, false),
    alcohol: false,
    alcoholTotal: "",
    alcoholDetailed: false,
    alcoholLines: [blankAlcoholLine()],
    personalItems: [],
    payers: { rows: [{ memberId: primaryId, amount: "0.00" }], primaryIndex: 0, frozen: false },
    expanded: collapsedSections(),
    adjustments: noAdjustments(),
  };

  return { ...base, autoTitle: regenerateAutoTitle(base) };
}

// --------------------------------------------------------------------------- //
// Committing a total edit                                                     //
// --------------------------------------------------------------------------- //

/**
 * APPLY THE BOUND TO A FINISHED TOTAL EDIT — «блюда + алкоголь ≤ суммы чека» (Ф2 §5) and «больше
 * счёта не ввести» (§7), re-applied to the total as it now stands, plus the report of what moved.
 *
 * THIS IS THE WHOLE OF THE TOTAL-CHANGE RECONCILE, and it is deliberately NOT wired to the keystroke.
 * The clamps bound a component against the total AT THE MOMENT IT IS TYPED, and the total is editable
 * afterwards; this is what closes that hole. What it must never do is close it DURING an edit —
 * «186.40» → «130.00» passes through «1», one cent, and reconciling there zeroes the alcohol and
 * clamps a named person's dish to a cent with nothing left to restore. See the module header.
 *
 * IT IS PURE AND IDEMPOTENT, and returns `state` ITSELF when neither reconciler had to move anything.
 * That reference identity is load-bearing twice over: the page's reducer treats `form === state.form`
 * as "no human did anything" for its `touched` flag, and the commit gate below runs this on every
 * non-total action, where the overwhelmingly common answer is "nothing to do".
 *
 * A NON-POSITIVE TOTAL RECONCILES NOTHING — the module header's deliberate exception. An empty
 * «Сумма по чеку» is a bill being retyped, not a €0.00 bill, and both reconcilers zero every row
 * against a total of 0.
 *
 * Callers: the `commitTotal` action (blur / submit), and the commit gate at the head of the reducer.
 * Exported as a function as well so a submit handler holding the live state can bound it inline —
 * `toPayload(commitTotalEdit(state), tripId)` — without waiting a render for a dispatch to land.
 */
export function commitTotalEdit(state: ExpenseFormState): ExpenseFormState {
  // AN EMPTY FIELD IS AN EDIT IN FLIGHT; A TYPED ZERO IS A DECISION. Committing a half-typed total
  // is the whole bug this seam exists to avoid, so a blank field reconciles nothing. But «0.00» is
  // not blank — somebody typed it — and a €0.00 bill cannot carry a €54.00 alcohol component, so it
  // bounds like any other total (headroom 0 zeroes every claim) and says so in the report. The old
  // `totalMinor <= 0` guard could not tell the two apart and let a comped bill POST an alcohol line
  // the engine rejects with ALCOHOL_EXCEEDS_TOTAL.
  //
  // AND A TOTAL NOBODY CAN READ IS NEITHER. `toMinorUnits` is deliberately forgiving — it answers 0
  // for anything it cannot parse, so a half-typed row never reads NaN — and this seam used to take
  // that 0 as a €0.00 BILL. The field is a plain text input (the OS decimal keypad is a hint, not a
  // filter), so the everyday way in is a PASTE: «€186.40» out of a notes app, or «186.40 EUR» off a
  // card statement. Both read 0, both reconciled, and the reconcilers zeroed the €54.00 alcohol and
  // every «отдельное блюдо» against a bill of nothing — two sections BELOW the field the
  // person was looking at, so the loss was invisible until they scrolled back.
  //
  // The parser stays as it is (it is shared with the payer rows, where 0-for-unreadable is the
  // right answer mid-typing); what changes is that the COMMIT asks whether the string is an amount
  // at all before deciding anything on its behalf. `isValidMoney` is the same predicate the submit
  // guards use, so the two can never disagree about what counts as a bill: what it refuses is
  // refused at submit too, with a Russian message on the amount card — loud, and with every number
  // still on screen. «30,00» and « 30.00 » are amounts and still bound normally; «186.»,
  // «€186.40» and «-5.00» are not, and now cost nothing.
  if (!isValidMoney(state.total, state.minorUnits)) return state;
  const totalMinor = totalMinorOf(state);

  const alcoholBefore = alcoholMinorOf(state);
  const dishesBefore = state.personalItems.map((i) => toMinorUnits(i.amount, state.minorUnits));
  const components = reconcileComponents(totalMinor, alcoholBefore, dishesBefore);
  const payments = reconcileCoPayers(totalMinor, coPayerMinorOf(state));

  // NOTHING MOVED, SO NOTHING HAPPENED — including to the report: a commit that found the bill
  // already in order must not clear a still-true «алкоголь уменьшен до €5.60» from an earlier one.
  if (!components.changed && !payments.changed) return state;

  // Write back ONLY what actually moved: a row that still fits keeps the user's own text
  // («24,40» stays «24,40»), and only a corrected one is re-rendered from its integer.
  const personalItems = state.personalItems.map((item, i) =>
    components.dishesMinor[i] === dishesBefore[i]
      ? item
      : { ...item, amount: formatMinorUnits(components.dishesMinor[i], state.minorUnits) },
  );
  // In «Подробно» mode the alcohol component is price × litres per line — a product this client
  // deliberately does not compute (no sanctioned module does), so `alcoholMinorOf` reports 0 there
  // and nothing is written back. The server still enforces the bound.
  const alcoholTotal =
    !state.alcoholDetailed && components.alcoholMinor !== alcoholBefore
      ? formatMinorUnits(components.alcoholMinor, state.minorUnits)
      : state.alcoholTotal;

  const coIdx = coPayerIndices(state.payers);
  const rows = state.payers.rows.map((row, i) => {
    const at = coIdx.indexOf(i);
    if (at === -1) return row;
    const before = toMinorUnits(row.amount, state.minorUnits);
    return payments.coPayerMinor[at] === before
      ? row
      : { ...row, amount: formatMinorUnits(payments.coPayerMinor[at], state.minorUnits) };
  });

  return {
    ...state,
    alcoholTotal,
    personalItems,
    payers: { ...state.payers, rows },
    adjustments: {
      source: "total",
      components: components.lowered,
      coPayers: payments.lowered.map((a) => ({ ...a, index: coIdx[a.index] })),
    },
  };
}

/**
 * THE ACTIONS THAT DO NOT COMMIT A PENDING TOTAL EDIT. Every other action does, because a person
 * touching a different control has finished with the amount field as surely as a blur says so.
 *
 *   `setTotal`          — the keystroke itself. Committing here IS the bug.
 *   `commitTotal`       — it IS the commit; the gate would only run it a second time.
 *   `reseed` / `hydrate`— they REPLACE the draft, so there is no earlier edit to settle.
 *   `setExistingTitles` — the feed answering a query, not a person doing something.
 *   `toggleSection` / `expandSection` — disclosure only. They are also the page's MACHINE_ACTIONS,
 *       so money moved under one of them would NOT mark the form touched, and «Как вчера» could then
 *       overwrite a bill the user had already corrected.
 *   `dismissAdjustments`— its whole job is to clear the report. Letting it CREATE one and throw it
 *       away in the same breath is exactly the silent rewrite this seam exists to prevent.
 *   `levelUpPayers`     — it reconciles the payer rows itself and replaces `adjustments` with its own
 *       «level-up» report, which would swallow whatever a commit had just found. It settles the payer
 *       half of the bound on its own terms; the component half waits for the next commit.
 */
const COMMITS_NOTHING: ReadonlySet<ExpenseFormAction["type"]> = new Set([
  "setTotal",
  "commitTotal",
  "reseed",
  "hydrate",
  "setExistingTitles",
  "toggleSection",
  "expandSection",
  "dismissAdjustments",
  "levelUpPayers",
]);

// --------------------------------------------------------------------------- //
// Reducer                                                                     //
// --------------------------------------------------------------------------- //
export function expenseFormReducer(
  previous: ExpenseFormState,
  action: ExpenseFormAction,
): ExpenseFormState {
  // THE COMMIT GATE — the safety net under `commitTotal`. A keystroke in «Сумма по чеку» leaves the
  // bound un-applied on purpose; anything else the user touches ends that edit and applies it, so a
  // form can only reach submit unbounded if the very last thing that happened was a keystroke in the
  // amount field (which is what the blur hook covers). `commitTotalEdit` hands `previous` straight
  // back when there was nothing to do, so the identity the page's no-op check relies on survives.
  const state = COMMITS_NOTHING.has(action.type) ? previous : commitTotalEdit(previous);

  switch (action.type) {
    case "reseed": {
      // The CATEGORY IS CARRIED OVER, not reset (invariant 6). The roster and the category list are
      // two independent fetches, so whichever resolved second used to win: when categories landed
      // first the screen selected one, and the roster's reseed a moment later wiped the selection
      // back to 0 — no category, submit disabled, no way back short of tapping a tile.
      const seeded = initialFormState({
        members: action.members,
        viewerMemberId: action.viewerMemberId,
        now: action.now,
        minorUnits: action.minorUnits ?? state.minorUnits,
        existingTitles: action.existingTitles ?? state.existingTitles,
        categoryId: action.categoryId ?? state.categoryId,
        categorySupportsAlcohol: action.categorySupportsAlcohol ?? state.categorySupportsAlcohol,
        categoryName: action.categoryName ?? state.categoryName,
      });
      return seeded;
    }

    case "hydrate": {
      const base = initialFormState({
        members: action.members,
        minorUnits: action.minorUnits ?? state.minorUnits,
        now: action.now,
        categoryId: action.categoryId,
        categorySupportsAlcohol: action.categorySupportsAlcohol,
        categoryName: action.categoryName,
      });

      // Participation is stored as ONE ROW PER PARTICIPANT, so ABSENCE is the signal: a person with
      // no row did not take part. Rebuilding the three maps FROM THE ROWS (rather than starting from
      // the all-included default and subtracting) is what makes a member added to the trip after the
      // bill was recorded start EXCLUDED instead of silently joining it on save (invariant 7).
      const included: Record<number, boolean> = {};
      const ate: Record<number, boolean> = {};
      const drank: Record<number, boolean> = {};
      for (const m of action.members) {
        const row = action.participations.find((p) => p.person === m.id);
        included[m.id] = row !== undefined;
        ate[m.id] = row?.ate ?? false;
        drank[m.id] = row?.drank ?? false;
      }

      // Line NAMES are not persisted server-side (there is no column), so a hydrated line comes back
      // unnamed. Price and quantity — the only parts that touch the money — round-trip exactly.
      const lines: AlcoholLine[] = action.alcoholLines.map((l) => ({
        id: nextLineId(),
        name: "",
        mode: l.mode,
        unitPrice: l.unitPrice,
        qty: l.qty,
      }));
      // The v2 «Сумма алкоголя из счёта» is exactly one «по объёму × 1» line on the wire, so a bill
      // shaped like that comes back into the ONE-NUMBER field it was typed in; anything else opens
      // «Подробно: позиции». `qty` is compared as an integer count of ten-thousandths (the server's
      // 4 decimal places) so "1", "1.0" and "1.0000" all read as one — never as a float.
      const simple =
        lines.length === 1 &&
        lines[0].mode === "by-volume" &&
        toMinorUnits(lines[0].qty, 4) === 10000;

      const personalItems: PersonalItem[] = action.personalItems.map((i) => ({
        id: nextDishId(),
        memberId: i.person,
        title: i.title,
        amount: i.amount,
      }));

      const hydrated: ExpenseFormState = {
        ...base,
        // A RECORDED title is a human's title, whoever typed it — it must never regenerate under an
        // edit (that is how an untouched save silently renames someone else's bill).
        autoTitle: { text: action.title, edited: true },
        datePreset: action.date === base.today ? "today" : "custom",
        date: action.date,
        total: action.total,
        included,
        ate,
        drank,
        // Stored alcohol lines ARE the gate: the server only accepts them for a category that
        // supports alcohol, so their presence is the answer to «есть алкоголь?».
        alcohol: lines.length > 0,
        alcoholTotal: simple ? lines[0].unitPrice : "",
        alcoholDetailed: lines.length > 0 && !simple,
        alcoholLines: lines.length > 0 ? lines : base.alcoholLines,
        personalItems,
        payers: {
          rows: action.payers.length > 0 ? action.payers.map((p) => ({ ...p })) : base.payers.rows,
          primaryIndex: 0,
          // The amounts are the RECORDED ones. Freezing is the v2 form of the old
          // `payerAmountTouched: true`: without it the elastic primary would recompute the first
          // payer's amount from the total and silently overwrite what was actually paid.
          frozen: true,
        },
      };

      return {
        ...hydrated,
        expanded: { ...hydrated.expanded, dishes: personalItems.length > 0 },
      };
    }

    case "setCategory": {
      // A category that does not support alcohol closes the alcohol gate AND drops the dishes:
      // both sections disappear with it, and a half-filled invisible section that still ships in the
      // payload is the exact bug the survey's alcohol reset was written for. «Ели» is not asked
      // there either, so a dish would have no non-eater to belong to.
      const supports = action.supportsAlcohol;
      const next: ExpenseFormState = {
        ...state,
        categoryId: action.categoryId,
        categorySupportsAlcohol: supports,
        categoryName: action.name,
        alcohol: supports ? state.alcohol : false,
        personalItems: supports ? state.personalItems : [],
      };
      return { ...next, autoTitle: regenerateAutoTitle(next) };
    }

    case "setExistingTitles": {
      const next = { ...state, existingTitles: [...action.titles] };
      return { ...next, autoTitle: regenerateAutoTitle(next) };
    }

    case "setTitle":
      // Typing is taking it over — «тёмный 600 = ручной ввод (больше не перегенерируется)».
      return { ...state, autoTitle: { text: action.title, edited: true } };

    case "eraseTitle":
      // The X empties it AND stops regeneration: «стёрто и пусто → в ленте показывается категория».
      // Without `edited: true` the next category tap would refill the field the user just cleared.
      return { ...state, autoTitle: { text: "", edited: true } };

    case "setDatePreset": {
      // «Сегодня» takes the meal from the clock reading at mount; any other day says nothing about
      // the meal, so it defaults to «Ужин» (pattern 17) and the chips change it in one tap.
      const date =
        action.preset === "today"
          ? state.today
          : action.preset === "yesterday"
            ? dayBefore(state.today)
            : (action.date ?? state.date);
      const meal = action.preset === "today" ? state.todayMeal : "dinner";
      const next = { ...state, datePreset: action.preset, date, meal };
      return { ...next, autoTitle: regenerateAutoTitle(next) };
    }

    case "setMeal": {
      const next = { ...state, meal: action.meal };
      return { ...next, autoTitle: regenerateAutoTitle(next) };
    }

    case "setTotal":
      // A KEYSTROKE IS NOT A DECISION. Store the TEXT; touch no field this action does not own.
      // «186.40» → «130.00» is select-all-then-type, so this case sees «1» (one cent) on the way,
      // and the reconcile that used to live here zeroed the alcohol and clamped a named person's
      // dish to a cent — money the remaining digits could no longer restore. The bound is applied by
      // `commitTotalEdit` when the edit ENDS: `commitTotal` (blur/submit), or the commit gate at the
      // head of this reducer the moment the user touches any other control.
      return { ...state, total: action.total };

    case "commitTotal":
      // The edit is finished — re-apply «блюда + алкоголь ≤ чека» and «больше счёта не ввести», and
      // report every number that had to move. A no-op returns `state` itself.
      return commitTotalEdit(state);

    case "toggleSection":
      return {
        ...state,
        expanded: { ...state.expanded, [action.section]: !state.expanded[action.section] },
      };

    case "expandSection":
      // Used by the edit anchor («правка из карточки открывает форму с якорем на нужной секции»).
      return { ...state, expanded: { ...state.expanded, [action.section]: true } };

    case "toggleIncluded": {
      const id = action.memberId;
      const nowIncluded = !state.included[id];
      // Never exclude the LAST included member (invariant 2). An empty included set orphans every
      // payer row, empties the payer options and empties the eater set — a dead end. A bill always
      // has ≥ 1 participant; this mirrors the ≥ 1-row rules on payers and alcohol lines.
      if (!nowIncluded) {
        const remaining = state.members.filter((m) => m.id !== id && state.included[m.id]);
        if (remaining.length === 0) return state;
      }
      const wasVisible = showPersonalItems(state);
      const included = { ...state.included, [id]: nowIncluded };
      // Cascade: excluding drops the member from ate/drank («не участвует»); re-including defaults
      // them back into the eater set and leaves «пил» to the user.
      const ate = { ...state.ate, [id]: nowIncluded };
      const drank = nowIncluded ? state.drank : { ...state.drank, [id]: false };

      // Reassign any payer row whose member is now excluded, so a payment never references a
      // non-participant (that would emit an invalid payer on submit).
      let rows = state.payers.rows;
      if (!nowIncluded) {
        const fallback = firstIncludedId({ members: state.members, included });
        if (fallback !== undefined) {
          rows = rows.map((p) => (included[p.memberId] ? p : { ...p, memberId: fallback }));
        }
      }

      return afterEaterChange(
        { ...state, included, ate, drank, payers: { ...state.payers, rows } },
        wasVisible,
      );
    }

    case "toggleAte": {
      const wasVisible = showPersonalItems(state);
      const ate = { ...state.ate, [action.memberId]: !state.ate[action.memberId] };
      return afterEaterChange({ ...state, ate }, wasVisible);
    }

    case "toggleDrank":
      return {
        ...state,
        drank: { ...state.drank, [action.memberId]: !state.drank[action.memberId] },
      };

    case "setAlcohol":
      return { ...state, alcohol: action.on };

    case "setAlcoholTotal": {
      // «Сумма ограничена остатком чека» — bounded by what the dishes have not already claimed.
      // Only a value that had to be CLAMPED is rewritten; anything legal keeps the user's own text,
      // so typing «5» on the way to «54.00» is never rewritten to «5.00» under their finger.
      //
      // A TOTAL NOBODY CAN READ IS NOT A CEILING OF ZERO — the same rule `commitTotalEdit` states at
      // length. A pasted «€186.40» parses to 0, and a headroom of 0 rewrote this field to «0.00»
      // while it was being typed. Until the total is an amount there is no bound to apply.
      if (!isValidMoney(state.total, state.minorUnits)) {
        return { ...state, alcoholTotal: action.amount };
      }
      const totalMinor = totalMinorOf(state);
      const raw = toMinorUnits(action.amount, state.minorUnits);
      const clamped = clampAlcoholInputMinor(
        action.amount,
        totalMinor,
        dishesMinorOf(state),
        state.minorUnits,
      );
      return {
        ...state,
        alcoholTotal:
          clamped === raw ? action.amount : formatMinorUnits(clamped, state.minorUnits),
      };
    }

    case "setAlcoholDetailed":
      return { ...state, alcoholDetailed: action.on };

    case "addAlcoholLine":
      return { ...state, alcoholLines: [...state.alcoholLines, blankAlcoholLine()] };

    case "removeAlcoholLine": {
      // Keep at least one line (invariant 4) — «Подробно» is never an empty list when revealed.
      if (state.alcoholLines.length <= 1) return state;
      return { ...state, alcoholLines: state.alcoholLines.filter((l) => l.id !== action.id) };
    }

    case "setAlcoholLineMode":
      return {
        ...state,
        alcoholLines: state.alcoholLines.map((l) =>
          l.id === action.id ? { ...l, mode: action.mode } : l,
        ),
      };

    case "setAlcoholLineField":
      return {
        ...state,
        alcoholLines: state.alcoholLines.map((l) =>
          l.id === action.id ? { ...l, [action.field]: action.value } : l,
        ),
      };

    case "addPersonalItem": {
      // «Ещё блюдо» — сколько угодно строк. A dish belongs to someone who did NOT eat the shared
      // food; with no such member the section is not on screen and there is nothing to add to.
      const owner =
        action.memberId ??
        dishOwnerCandidates(state).find(
          (m) => !state.personalItems.some((i) => i.memberId === m.id),
        )?.id ??
        dishOwnerCandidates(state)[0]?.id;
      if (owner === undefined) return state;
      return {
        ...state,
        personalItems: [
          ...state.personalItems,
          { id: nextDishId(), memberId: owner, title: "", amount: "" },
        ],
      };
    }

    case "setPersonalItemTitle":
      return {
        ...state,
        personalItems: state.personalItems.map((i) =>
          i.id === action.id ? { ...i, title: action.title } : i,
        ),
      };

    case "setPersonalItemAmount": {
      // «Блюда + алкоголь ≤ суммы чека» — one dish is bounded by what alcohol and the OTHER dishes
      // have not claimed. Same rewrite-only-if-clamped rule as the alcohol field — and the same
      // exemption while the total is not yet an amount (see `setAlcoholTotal`).
      if (!isValidMoney(state.total, state.minorUnits)) {
        return {
          ...state,
          personalItems: state.personalItems.map((i) =>
            i.id === action.id ? { ...i, amount: action.amount } : i,
          ),
        };
      }
      const totalMinor = totalMinorOf(state);
      const others = sumDishesMinor(
        state.personalItems.filter((i) => i.id !== action.id).map((i) => i.amount),
        state.minorUnits,
      );
      const raw = toMinorUnits(action.amount, state.minorUnits);
      const clamped = clampDishInputMinor(
        action.amount,
        totalMinor,
        alcoholMinorOf(state),
        others,
        state.minorUnits,
      );
      const amount = clamped === raw ? action.amount : formatMinorUnits(clamped, state.minorUnits);
      return {
        ...state,
        personalItems: state.personalItems.map((i) => (i.id === action.id ? { ...i, amount } : i)),
      };
    }

    case "removePersonalItem":
      return {
        ...state,
        personalItems: state.personalItems.filter((i) => i.id !== action.id),
      };

    case "addPayer": {
      // A new co-payer row: the first included member who is not already a payer, seeded at "0.00"
      // (a committed 0-amount payer is a server-side validation error, which is the right complaint;
      // an empty string would reach DRF as «A valid number is required» on a field nobody filled).
      const taken = new Set(state.payers.rows.map((p) => p.memberId));
      const memberId =
        action.memberId ??
        includedMembers(state).find((m) => !taken.has(m.id))?.id ??
        firstIncludedId(state) ??
        state.members[0]?.id ??
        0;
      return {
        ...state,
        payers: { ...state.payers, rows: [...state.payers.rows, { memberId, amount: "0.00" }] },
      };
    }

    case "removePayer": {
      // Keep at least one payer row (invariant 4) — a bill always has ≥ 1 payer.
      if (state.payers.rows.length <= 1) return state;
      const rows = state.payers.rows.filter((_, i) => i !== action.index);
      const removedPrimary = action.index === state.payers.primaryIndex;
      const shifted =
        action.index < state.payers.primaryIndex
          ? state.payers.primaryIndex - 1
          : state.payers.primaryIndex;
      const primaryIndex = Math.min(Math.max(shifted, 0), rows.length - 1);
      return {
        ...state,
        payers: {
          rows,
          primaryIndex,
          // Removing the FROZEN primary row removes the hand-typed number with it — whoever slides
          // into that position never typed anything, so the badge must go back to «авто» rather than
          // inherit a manual amount that belonged to somebody else.
          frozen: removedPrimary ? false : state.payers.frozen,
        },
      };
    }

    case "setPayerMember":
      return {
        ...state,
        payers: {
          ...state.payers,
          rows: state.payers.rows.map((p, i) =>
            i === action.index ? { ...p, memberId: action.memberId } : p,
          ),
        },
      };

    case "setPayerAmount": {
      const rows = state.payers.rows;
      if (!rows[action.index]) return state;

      if (action.index === state.payers.primaryIndex) {
        // A MANUAL EDIT OF THE PRIMARY FREEZES THE AUTO-BALANCE (pattern 13: «сплошное = ручное
        // (заморожено)»). The typed text is stored verbatim — the submit guard must see «-5.00» as
        // «-5.00», not as the 0 the display floor would show it.
        return {
          ...state,
          payers: {
            ...state.payers,
            frozen: true,
            rows: rows.map((p, i) => (i === action.index ? { ...p, amount: action.amount } : p)),
          },
        };
      }

      // A CO-PAYER IS CLAMPED BY THE REMAINDER — «больше счёта не ввести» — and editing one NEVER
      // freezes: the primary is what absorbs the difference, which is the whole of §7.
      const others = coPayerIndices(state.payers)
        .filter((i) => i !== action.index)
        .map((i) => toMinorUnits(rows[i].amount, state.minorUnits));
      const raw = toMinorUnits(action.amount, state.minorUnits);
      const clamped = clampCoPayerAmount(
        action.amount,
        totalMinorOf(state),
        others,
        state.minorUnits,
      );
      const amount = clamped === raw ? action.amount : formatMinorUnits(clamped, state.minorUnits);
      return {
        ...state,
        payers: {
          ...state.payers,
          rows: rows.map((p, i) => (i === action.index ? { ...p, amount } : p)),
        },
      };
    }

    case "levelUpPayers": {
      // «Выровнять» — ONE action, and `levelUp` is the whole of it: it reconciles the co-payer rows
      // FIRST and settles the primary over them, because «дополняет основного до чека» taken
      // literally leaves a co-payer over-claim exactly as red as it was (payerBalance.ts pins that
      // over a 2640-state sweep). Afterwards the badge returns to «авто».
      const result = levelUp(payerBalanceInputFor(state));
      const coIdx = coPayerIndices(state.payers);
      const rows = state.payers.rows.map((row, i) => {
        const at = coIdx.indexOf(i);
        if (at === -1) {
          return i === state.payers.primaryIndex
            ? { ...row, amount: formatMinorUnits(result.primaryMinor, state.minorUnits) }
            : row;
        }
        const before = toMinorUnits(row.amount, state.minorUnits);
        return result.coPayerMinor[at] === before
          ? row
          : { ...row, amount: formatMinorUnits(result.coPayerMinor[at], state.minorUnits) };
      });
      return {
        ...state,
        payers: { ...state.payers, rows, frozen: false },
        adjustments: {
          source: "level-up",
          components: [],
          // The tap can rewrite a NAMED person's row; `loweredCoPayers` is what lets the UI say so.
          coPayers: result.loweredCoPayers.map((a) => ({ ...a, index: coIdx[a.index] })),
        },
      };
    }

    case "dismissAdjustments":
      return state.adjustments.source === null
        ? state
        : { ...state, adjustments: noAdjustments() };

    default:
      return state;
  }
}

// --------------------------------------------------------------------------- //
// Pure selectors                                                              //
// --------------------------------------------------------------------------- //

/** The still-included members, in roster order (participation rows + payer options). */
export function includedMembers(state: ExpenseFormState): FormMember[] {
  return state.members.filter((m) => state.included[m.id]);
}

/** The included members who ate the shared food («Ели все 6» / «Ели 5 из 6 — без Юли»). */
export function eaters(state: ExpenseFormState): FormMember[] {
  return state.members.filter((m) => state.included[m.id] && state.ate[m.id]);
}

/** The included members who drank («пили Женя и Толя»). */
export function drinkers(state: ExpenseFormState): FormMember[] {
  return state.members.filter((m) => state.included[m.id] && state.drank[m.id]);
}

/**
 * WHO MAY OWN A DISH: an included member with «ел» cleared. «Снята галочка без блюда → человек
 * платит 0 за еду», so having a candidate never implies having a dish.
 */
export function dishOwnerCandidates(state: ExpenseFormState): FormMember[] {
  if (!state.categorySupportsAlcohol) return [];
  return state.members.filter((m) => state.included[m.id] && !state.ate[m.id]);
}

/**
 * IS THE «Отдельные блюда» FACT ROW ON SCREEN? Verbatim from the artboard: «Строка «Отдельные
 * блюда» появляется только когда с кого-то снята галочка «ел».»
 *
 * The category gate is part of it: «Ели» is only asked where a drinker/eater split is possible, so
 * on a «Магазин» bill every included member is an eater by construction and a dish row would be
 * asking about a question the form never put. (`setCategory` also drops the dishes themselves, so
 * an invisible one can never ship.)
 *
 * …OR THE BILL ALREADY HAS A DISH. In a form the user filled the two conditions are the same thing:
 * a dish can only be added while a candidate exists, and it is pruned the moment its owner goes back
 * to eating. They come apart on HYDRATE, because the ENGINE allows a dish for a person who also ate
 * (CC-74 — the layers are independent), and an edit screen that hid such a row while still
 * submitting it would let money the user cannot see change the split. Dropping it instead would be
 * worse: an untouched save would silently re-split a recorded bill. So it stays visible, and stays.
 */
export function showPersonalItems(state: ExpenseFormState): boolean {
  return dishOwnerCandidates(state).length > 0 || state.personalItems.length > 0;
}

/** The typed bill total in integer minor units — parsed by the feature's single parser. */
export function totalMinorOf(state: ExpenseFormState): number {
  return toMinorUnits(state.total, state.minorUnits);
}

/**
 * The alcohol component in integer minor units, or 0 when the client cannot know it.
 *
 * The one-number mode («Сумма алкоголя из счёта») IS the component. «Подробно: позиции» is
 * price × litres per line — a PRODUCT, and no module in this feature computes one: the sanctioned
 * arithmetic is a sum (tally.ts) and a subtraction (payerBalance/componentClamps). Inventing a
 * multiplication here would put a second, untested money path on screen, so the detailed mode simply
 * reports 0 and the clamps stop guarding it. The server still enforces the same bound and answers
 * ALCOHOL_EXCEEDS_TOTAL, which the form routes to the alcohol section.
 */
export function alcoholMinorOf(state: ExpenseFormState): number {
  if (!state.alcohol || !state.categorySupportsAlcohol || state.alcoholDetailed) return 0;
  return toMinorUnits(state.alcoholTotal, state.minorUnits);
}

/** Σ of the dish rows in integer minor units (`sumDishesMinor` — floored per row). */
export function dishesMinorOf(state: ExpenseFormState): number {
  return sumDishesMinor(
    state.personalItems.map((i) => i.amount),
    state.minorUnits,
  );
}

/**
 * The shared-food remainder for the mint «ориентир» strip («еда €108.00 на пятерых…»). Client
 * estimate ONLY — it ships with its disclaimer, and the authoritative `food_component` comes back
 * from the server with the split it was actually used for.
 */
export function sharedFoodMinorOf(state: ExpenseFormState): number {
  return sharedFoodMinor(totalMinorOf(state), alcoholMinorOf(state), dishesMinorOf(state));
}

/**
 * THE PAYER STATE AS payerBalance.ts WANTS IT — assembled HERE, once. That module's own header
 * records what happens when the four fields are put together at a call site: the freeze flag is the
 * one that gets it wrong, and the counter then paints mint on a bill the tally calls invalid. Every
 * consumer (`counterStateFor`, `shouldOfferLevelUp`, `paidForState`) should be fed from this.
 */
export function payerBalanceInputFor(state: ExpenseFormState): PayerBalanceInput {
  const primary = state.payers.rows[state.payers.primaryIndex];
  return {
    totalMinor: totalMinorOf(state),
    coPayerMinor: coPayerMinorOf(state),
    manualPrimaryMinor: toMinorUnits(primary?.amount ?? "", state.minorUnits),
    frozen: state.payers.frozen,
  };
}

/**
 * WHAT ONE PAYER FIELD SHOWS — and, for the payload, what that row actually paid.
 *
 * A co-payer, and a FROZEN primary, show the text the human typed, verbatim. Only the LIVE primary
 * is derived: `resolvePrimaryMinor` hands it «чек − Σ соплательщиков», which is why Толя typing
 * 86.40 on a 186.40 bill turns Женя into 100.00 with no interaction, and why a single-payer bill
 * needs no payer interaction at all (invariant 8).
 *
 * The frozen row is deliberately NOT read through `resolvePrimaryMinor`, which floors: a typed
 * «-50.00» must reach the submit guard (and the counter, via `primaryClaimMinor`) as a negative, not
 * as the 0 a floored display would send in its place.
 */
export function payerAmountFor(state: ExpenseFormState, index: number): string {
  const row = state.payers.rows[index];
  if (!row) return "";
  if (index !== state.payers.primaryIndex || state.payers.frozen) return row.amount;
  return formatMinorUnits(resolvePrimaryMinor(payerBalanceInputFor(state)), state.minorUnits);
}

/**
 * Every payer row as {memberId, amount, paidOn} with the primary resolved — what `toPayload` submits.
 *
 * `paidOn` IS COPIED THROUGH ON PURPOSE, and this is the one seam where forgetting it costs money.
 * This function does not spread the row, it rebuilds it, so a recorded payment day dropped here
 * would reach `toPayload` as `undefined`, the `paid_on` key would simply be absent from the body,
 * and the server's full-replace edit would re-date every payment of a part-paid booking to the day
 * the booking was made — silently, with a green suite. See `PayerRow.paidOn`.
 */
export function payerAmounts(state: ExpenseFormState): PayerRow[] {
  return state.payers.rows.map((row, i) => ({
    memberId: row.memberId,
    amount: payerAmountFor(state, i),
    paidOn: row.paidOn,
  }));
}

/**
 * The section a domain rejection should open and scroll to (`lib/errors.domainCodeToStep`).
 *
 * "A" (the total) has no collapsible section — the amount card is always on screen — so it maps to
 * null and the page just scrolls. "DISH" is why the step union is NAMED rather than lettered: the
 * dish section sits between «Ели» and «Алкоголь», and every letter below it would have shifted the
 * day it appeared.
 */
export function sectionForStep(step: SurveyStep): SectionKey | null {
  switch (step) {
    case "B":
      return "participants";
    case "E":
    case "F":
      return "alcohol";
    case "G":
      return "payers";
    case "DISH":
      return "dishes";
    default:
      return null;
  }
}
