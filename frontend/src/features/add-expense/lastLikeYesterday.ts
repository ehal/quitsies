// lastLikeYesterday.ts — the «Как вчера» accelerator (Ш0, pattern 16).
//
// CONTRACT (mirrors the tally.ts header, minus the money): THIS MODULE CONTAINS NO MONEY MATH AT
// ALL, and that is not a side note — it is the feature. Pattern 16, verbatim: «копирует категорию,
// едоков, пивших, плательщика — НЕ суммы · показывается при расходе еды за ≤48 ч · после
// применения строки-факты обновляются на глазах · не автодефолт: без тапа ничего не применяется».
// The only thing yesterday's dinner can tell you about tonight's is WHO was at the table; what it
// cost is the one number the user must still type. So no amount is ever read, copied, summed or
// parsed here — `applyLastLike` carries the caller's own amount strings through untouched, and
// there is no `toMinorUnits` call because there is no arithmetic to do.
//
// WHAT «еда» MEANS HERE. The probe looks for a FOOD bill, and "food" in this codebase is the
// data-driven `Category.supports_alcohol` flag — the same flag the engine turns into
// `ExpenseInput.is_food` (services.py: «is_food = expense.category.supports_alcohol», Pitfall 4)
// and the same one `formatAutoTitle` uses to decide whether a title heads with a meal word. There
// is no client-side vocabulary of category names, so a trip that invents its own «Таверна»
// category is handled with no changes here.
//
// WHY THE INPUT IS AN ENRICHED SHAPE AND NOT `ExpenseReadT`. The history feed's rows carry
// {id, category, date, total, status, payers, created_at} and NOTHING about who ate or drank —
// participations live only on the expense DETAIL. This module therefore takes its own minimal
// {@link RecentExpense}, which the caller assembles (detail fetches, or a future list endpoint).
// Declaring the shape locally also keeps phase 2 out of `api/dto.ts`, which phase 3 owns.
//
// NOTHING IS APPLIED WITHOUT A TAP. The probe and the copy are separate exports on purpose: the
// row may only ever be RENDERED from {@link findLastLike} + {@link describeLastLike}, and state
// may only ever change through {@link applyLastLike}, which nothing calls until «Применить» is
// pressed. An auto-default would silently pre-select a table of people for a bill nobody has
// looked at yet — the opposite of what a shared ledger can afford to guess.

import { formatAutoTitle, mealForTime } from "./autoTitle";
import type { Meal } from "./autoTitle";

/**
 * The freshness window pattern 16 names: «показывается при расходе еды за ≤48 ч». Inclusive at the
 * edge — a bill written exactly 48 hours ago still counts (a boundary nobody can perceive, resolved
 * the same way the meal windows resolve theirs: state one rule and pin it).
 */
export const LAST_LIKE_WINDOW_MS = 48 * 60 * 60 * 1000;

/** One participation row of a past bill — who was on it, and which layers they were in. */
export interface RecentParticipation {
  person: number;
  ate: boolean;
  drank: boolean;
}

/**
 * A past bill, enriched enough to be copied. Assembled by the caller from an expense detail; the
 * feed row alone cannot supply `participations` (see the module header).
 */
export interface RecentExpense {
  id: number;
  /** The REAL server category id — what gets copied. */
  categoryId: number;
  /** The category's display name, for the row's subtitle when it is not a meal. */
  categoryName: string;
  /** `Category.supports_alcohol` — the codebase's data-driven "this bill is food" flag. */
  categorySupportsAlcohol: boolean;
  /** `Expense.status`; only `"active"` is offered — see {@link findLastLike}. */
  status: string;
  /** `Expense.created_at`, an ISO instant. THE WINDOW CLOCK — not the calendar `date`. */
  createdAt: string;
  participations: readonly RecentParticipation[];
  /** `ExpenseRead.payers` — the person ids who fronted the bill, in server order. */
  payers: readonly number[];
}

/** What the accelerator row offers: one past bill's COMPOSITION, and not one number from it. */
export interface LastLikeSuggestion {
  /** The source bill, so the row can be keyed/debugged. Never submitted anywhere. */
  expenseId: number;
  categoryId: number;
  categoryName: string;
  categorySupportsAlcohol: boolean;
  /** The meal window the source bill was WRITTEN in — the subtitle's head word. */
  meal: Meal;
  /** Everyone on the source bill. */
  participants: readonly number[];
  /** Those with `ate: true`. */
  eaters: readonly number[];
  /** Those with `drank: true`. */
  drinkers: readonly number[];
  /** The source bill's FIRST payer, or null if it recorded none. */
  payer: number | null;
}

/** A person as the subtitle needs them — id and display name. */
export interface LastLikePerson {
  id: number;
  name: string;
}

/** One payer row of the form. `amount` is the string this module must never look at. */
export interface LastLikePayerRow {
  memberId: number;
  amount: string;
}

/**
 * The payer block: the rows, which of them is the elastic primary, and whether auto-balance has
 * been frozen by a manual edit (pattern 13 — the arithmetic itself lives in payerBalance.ts and is
 * none of this module's business).
 */
export interface LastLikePayerState {
  rows: readonly LastLikePayerRow[];
  primaryIndex: number;
  frozen: boolean;
}

/**
 * The slice of form state «Применить» rewrites. Deliberately the smallest possible surface: the
 * reducer that owns the real state carries far more (total, auto-title, date preset, alcohol
 * lines, personal items, expanded sections…), and every one of those keys rides through
 * {@link applyLastLike} untouched.
 *
 * The field names mirror the form reducer's own (`included`/`ate`/`drank` keyed by member id, the
 * `payers` block) so the real state satisfies this interface structurally — declared here rather
 * than IMPORTED from the reducer on purpose: this module stays pure and free of any dependency on
 * the state machine that consumes it.
 */
export interface LastLikeComposition {
  categoryId: number;
  categorySupportsAlcohol: boolean;
  alcohol: boolean;
  /** Membership per roster member. ITS KEYS ARE THE ROSTER this module trusts. */
  included: Record<number, boolean>;
  ate: Record<number, boolean>;
  drank: Record<number, boolean>;
  payers: LastLikePayerState;
}

/** Milliseconds since the epoch for an ISO instant, or null if it is not a real date. */
function instantOf(value: string): number | null {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The probe: the newest FOOD bill written within {@link LAST_LIKE_WINDOW_MS}, or null.
 *
 * A candidate must be
 *   - food (`categorySupportsAlcohol`) — «Как вчера» repeats a meal, not a supermarket run;
 *   - `status === "active"` — a soft-deleted bill is a tombstone, and offering to repeat something
 *     the group deliberately deleted (possibly BY the undo toast, seconds earlier) would resurrect
 *     the very composition somebody just cancelled;
 *   - carrying at least one participation row — there is nothing to copy from an empty bill;
 *   - parseable `created_at` within the window.
 *
 * Newest wins, ties broken by the larger id (bills written in the same second still resolve to one
 * deterministic answer, so the row never flickers between two suggestions across renders).
 *
 * `now` is injected rather than read from the clock: this is a pure function, and the 48-hour edge
 * is only pinnable if the test can stand on both sides of it.
 */
export function findLastLike(
  expenses: readonly RecentExpense[],
  now: Date,
): LastLikeSuggestion | null {
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return null;

  let best: RecentExpense | null = null;
  let bestMs = 0;

  for (const expense of expenses) {
    if (!expense.categorySupportsAlcohol) continue;
    if (expense.status !== "active") continue;
    if (expense.participations.length === 0) continue;

    const writtenMs = instantOf(expense.createdAt);
    if (writtenMs === null) continue;
    // A bill from the FUTURE (a skewed device clock) has a negative age and stays eligible — it is
    // still the newest thing the trip has, and refusing it would hide the accelerator for the whole
    // trip on a phone whose clock is a minute fast.
    if (nowMs - writtenMs > LAST_LIKE_WINDOW_MS) continue;

    if (best === null || writtenMs > bestMs || (writtenMs === bestMs && expense.id > best.id)) {
      best = expense;
      bestMs = writtenMs;
    }
  }

  if (best === null) return null;

  return {
    expenseId: best.id,
    categoryId: best.categoryId,
    categoryName: best.categoryName,
    categorySupportsAlcohol: best.categorySupportsAlcohol,
    // The meal window of the moment the bill was WRITTEN (pattern 12's rule, local time). The
    // calendar `date` cannot answer this — it has no clock — and the stored title is user-editable
    // text, so it is not a reliable machine input either.
    meal: mealForTime(new Date(bestMs)),
    participants: best.participations.map((p) => p.person),
    eaters: best.participations.filter((p) => p.ate).map((p) => p.person),
    drinkers: best.participations.filter((p) => p.drank).map((p) => p.person),
    payer: best.payers.length > 0 ? best.payers[0] : null,
  };
}

/**
 * «Женя» · «Женя и Толя» · «Женя, Толя и Юля» — the Russian enumeration, with «и» before the last
 * name. The conjunction is the whole reason this is a function: a bare `.join(", ")` reads as a
 * machine listing, and it is the first thing to get wrong in a string nobody re-reads.
 */
function joinNames(names: readonly string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} и ${names[names.length - 1]}`;
}

/**
 * The subtitle of the Ш0 row: «Ужин · ели все, пили Женя и Толя» (the artboard string, verbatim).
 *
 * Shape, in order:
 *   - the head — the meal word of the source bill, or the category name for a non-meal category;
 *   - «ели все» when everyone on that bill ate, otherwise «ели {имена}»; omitted when nobody did;
 *   - «пили все» / «пили {имена}»; omitted entirely when nobody drank, so a dry dinner reads
 *     «Ужин · ели все» rather than trailing a «пили никто» that says nothing.
 *
 * The head is produced by {@link formatAutoTitle} with a blank date — its documented degradation is
 * «unparseable date → the head word alone», which is exactly the meal word (or category name) this
 * row wants. Going through it rather than keeping a private copy of the four meal words is what
 * stops the accelerator and the auto-title from ever disagreeing about what «Ужин» is called.
 *
 * Names are resolved from the CURRENT roster: a person who has since left the trip has no name to
 * render, so they are dropped from the list, and a clause whose names all vanish is dropped whole
 * rather than printed as a dangling «пили ».
 */
export function describeLastLike(
  suggestion: LastLikeSuggestion,
  people: readonly LastLikePerson[],
): string {
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const namesFor = (ids: readonly number[]): string[] =>
    ids.map((id) => nameOf.get(id)).filter((name): name is string => (name ?? "") !== "");

  const head = formatAutoTitle({
    categoryName: suggestion.categoryName,
    supportsAlcohol: suggestion.categorySupportsAlcohol,
    date: "", // no date part wanted — see the doc comment
    meal: suggestion.meal,
    ordinal: 1,
  });

  const total = suggestion.participants.length;
  const clause = (verb: string, ids: readonly number[]): string => {
    if (ids.length === 0) return "";
    if (total > 0 && ids.length === total) return `${verb} все`;
    const names = joinNames(namesFor(ids));
    return names === "" ? "" : `${verb} ${names}`;
  };

  const clauses = [clause("ели", suggestion.eaters), clause("пили", suggestion.drinkers)]
    .filter((part) => part !== "")
    .join(", ");

  if (head === "") return clauses;
  if (clauses === "") return head;
  return `${head} · ${clauses}`;
}

/**
 * «Применить» — copy the composition onto the form. CATEGORY, EATERS, DRINKERS, PAYER. NOT AMOUNTS.
 *
 * Every key the caller's state carries beyond {@link LastLikeComposition} rides through unchanged,
 * so the typed total, the auto-title, the date preset, the alcohol lines and any personal items are
 * all exactly as they were. The payer row keeps its own `amount` string verbatim — only WHO is
 * rewritten — which is the whole "не суммы" rule at its single load-bearing point.
 *
 * THE ROSTER IS THE KEYS OF `state.included`, never the suggestion. A person on the old bill who is
 * no longer on this trip is ignored rather than resurrected into the form.
 *
 * A ROSTER MEMBER WHO WAS NOT ON THE SOURCE BILL IS EXCLUDED, not merely marked as not eating. The
 * alternative — include everyone, clear `ate` for the newcomer — reads better for one sentence and
 * is worse on screen: an included member with `ate: false` is exactly the trigger for the
 * «Отдельные блюда» section, so applying the accelerator would conjure a personal-dish row for a
 * person nobody has mentioned. «Как вчера» means yesterday's table; the fact rows redraw «на
 * глазах» and adding the newcomer back is one tap.
 *
 * NO-OPS, returning an IDENTITY (so a caller can cheaply detect that nothing happened):
 *   - not one participant of the source bill is on the current roster — nothing to copy, the WHOLE
 *     state comes back untouched;
 *   - the source bill names no payer this copy can SEAT — none at all, one who has left the trip, or
 *     one who was not himself at yesterday's table — the composition still applies and the `payers`
 *     BLOCK comes back by reference, rather than the form pointing at somebody this bill does not
 *     seat. That identity holds only while every surviving row still names an included member; if
 *     the copy excluded the form's own payer, that row moves (see the payer block below).
 *
 * Applying twice is a no-op by construction: every field is OVERWRITTEN from the suggestion, never
 * toggled or accumulated, and the preserved payer amount is re-read from the row the first pass
 * wrote.
 */
export function applyLastLike<S extends LastLikeComposition>(
  state: S,
  suggestion: LastLikeSuggestion,
): S {
  const roster = Object.keys(state.included).map(Number);
  const participants = new Set(suggestion.participants);
  if (!roster.some((id) => participants.has(id))) return state;

  const eaters = new Set(suggestion.eaters);
  const drinkers = new Set(suggestion.drinkers);

  const included: Record<number, boolean> = {};
  const ate: Record<number, boolean> = {};
  const drank: Record<number, boolean> = {};
  for (const id of roster) {
    const onBill = participants.has(id);
    included[id] = onBill;
    // The layers are independent, but neither can outlive membership: a person who is not on the
    // bill eats and drinks nothing on it (the same cascade the reducer applies when a member is
    // excluded by hand).
    ate[id] = onBill && eaters.has(id);
    drank[id] = onBill && drinkers.has(id);
  }

  const someoneDrank = roster.some((id) => drank[id]);

  // ONLY AN INCLUDED MEMBER MAY HOLD A PAYER ROW. The engine is perfectly happy with a payer who
  // ate nothing — payments are keyed on payer nodes, not on participation — but `PayerSection`
  // builds every payer `<select>` from the INCLUDED members alone (`members={included}` on the
  // page), so a row naming anybody else matches no `<option>`: the browser paints the FIRST name in
  // the list while state still holds the real id, and the row's avatar and `aria-label` go blank.
  // No money is lost — the server takes the id that is actually submitted — but the screen would
  // then state a payer that is not the one being submitted, which is the single class of lie this
  // form exists to prevent. The reducer settles the same collision the same way when a payer is
  // excluded by hand («Reassign any payer row whose member is now excluded, so a payment never
  // references a non-participant»); this is that rule, applied to the membership the accelerator
  // has just rewritten.
  //
  // So the source payer is copied only when the source bill also SEATED them. `included` is already
  // the post-copy membership map, so one lookup answers both halves — an off-roster id has no key
  // and reads `undefined`, a roster member left off the bill reads `false`.
  //
  // THE REJECTED ALTERNATIVE was to keep the payer by adding them to the participants. That trades
  // a cosmetic lie for a factual one and moves real money: with `ate: true` the copy would claim
  // somebody ate a meal they were not at, and their share would come off everybody else's; with
  // `ate: false` an included non-eater is exactly what reveals «Отдельные блюда», conjuring a
  // personal-dish row for a person nobody mentioned — the same reason a roster newcomer is left out
  // above. «Как вчера» copies who sat at the table; it must never add a chair.
  const payerId = suggestion.payer;
  const copiedPayer = payerId !== null && included[payerId] === true ? payerId : null;
  const firstRow = state.payers.rows[0];

  const payers = ((): LastLikePayerState => {
    // A multi-payer source collapses to its FIRST payer: a real two-payer split is defined by its
    // amounts, and the amounts are precisely what must not be copied. The elastic primary
    // (payerBalance.ts) then carries the whole bill until the user adds a co-payer back — which is
    // why the block goes back to ONE row, `primaryIndex: 0` (any other index would now be out of
    // range) and `frozen: false`. Un-freezing is not an amount: it hands the arithmetic back to
    // auto-balance for a composition the user has not typed a payer figure into yet. The row's own
    // `amount` string is carried over verbatim.
    if (copiedPayer !== null) {
      return {
        ...state.payers,
        rows: [{ ...firstRow, memberId: copiedPayer, amount: firstRow?.amount ?? "" }],
        primaryIndex: 0,
        frozen: false,
      };
    }
    // Nothing to copy — but the rows that STAY must still name participants, and the copy may have
    // just excluded whoever the form had (the default payer is the viewer, who need not have been at
    // yesterday's table). Untouched rows keep their member, their amount and the whole block's
    // identity; a row whose member the copy excluded moves to the first included member — the same
    // fallback the reducer picks, over this module's own roster (the keys of `included`). The
    // primary index and the freeze are left exactly as they were: the row count does not change, so
    // the index stays in range, and re-pointing a row is not an amount.
    if (state.payers.rows.every((row) => included[row.memberId])) return state.payers;
    const fallback = roster.find((id) => included[id]);
    if (fallback === undefined) return state.payers;
    return {
      ...state.payers,
      // Two rows can end up naming one person, exactly as they can after excluding a payer by hand.
      // That is honest on screen and keeps BOTH typed amounts; dropping a row to de-duplicate would
      // silently delete money, and the server accepts duplicate payers.
      rows: state.payers.rows.map((row) =>
        included[row.memberId] ? row : { ...row, memberId: fallback },
      ),
    };
  })();

  return {
    ...state,
    categoryId: suggestion.categoryId,
    categorySupportsAlcohol: suggestion.categorySupportsAlcohol,
    // A category that cannot carry drinks cannot have drinkers either — the same rule the reducer
    // enforces when a category is chosen by hand.
    alcohol: suggestion.categorySupportsAlcohol && someoneDrank,
    included,
    ate,
    drank,
    payers,
    // The cast is the price of preserving the caller's own extra state keys: the spread really does
    // produce an S (every declared field is rewritten with its declared type), but TS cannot prove
    // that for an open generic.
  } as S;
}
