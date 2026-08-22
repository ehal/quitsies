// surveyReducer.ts — the A→H expense-entry survey state machine + two pure selectors.
//
// This is a BRANCHING SURVEY, not a wizard: every visible step renders at once and branches
// reveal/hide as the category + alcohol gate change (add-expense.md "State"). It is PRESENTATION
// state ONLY — it holds NO money and does NO money arithmetic. The single permitted arithmetic in
// the whole feature is the tally echo (tally.ts), which sums the user's OWN typed payer amounts.
//
// THE CATEGORY IS DATA, NOT A SLUG (UX-10). The survey used to carry a design slug
// ('food'|'store'|'exc') that drove the branch reveal, alongside the real server id for the
// payload. That closed set is why a trip's lodging, ferry tickets and taxis all had to be filed
// under «Магазин». Now the survey carries the trip's REAL category id plus the one fact the branch
// actually depends on:
//   - `categoryId` is the server category id — the only thing that goes into the payload.
//   - `categorySupportsAlcohol` is that category's own `supports_alcohol` flag, mirrored here so
//     the reducer stays a pure function of its state and never has to look the category up.
// Both are set together by a single `setCategory` action, so they cannot drift apart.
//
// `supports_alcohol` is the RIGHT gate rather than a convenient stand-in for "food": it is the same
// flag the SERVER turns into `ExpenseInput.is_food`, i.e. the one thing that decides whether this
// bill may carry an alcohol sub-split at all. Asking «кто ел» only where a drinker/eater split is
// possible is exactly what that flag means; for every other category the question is a redundant
// repeat of «кто участвует».
//
// The load-bearing behaviors (each proven in surveyReducer.test.ts):
//   1. INITIAL pre-selects ALL members (included=true — the literal EXP-02 behavior), ate=true for
//      the included set, alcohol=false, drank all-false, one alcohol-line scaffold, one payer at 0.00.
//   2. visibleSteps/stepNumber DERIVE the visible-step list (never hardcode "payer = step 7").
//   3. toggleIncluded CASCADES: drop from ate/drank, and reassign a now-excluded payer row.
//   4. Switching to a category that does not support alcohol forces alcohol=false (hides C–F).

// --------------------------------------------------------------------------- //
// Domain shapes                                                                //
// --------------------------------------------------------------------------- //

/** A roster member as the survey sees it (presentation facts only — no money). */
export interface SurveyMember {
  id: number;
  name: string;
  /** True for a payer node (settled_by === null) — drives the `.payer` avatar ring. */
  isPayerNode: boolean;
}

/** The two alcohol-line entry modes (design shape; mapped to the server `kind` in toPayload). */
export type AlcoholMode = "by-volume" | "by-item";

/** One alcohol line. Money/qty are STRINGS (RHF/manual entry; never parsed here). */
export interface AlcoholLine {
  /** Stable client-only key (never sent to the server). */
  id: string;
  name: string;
  mode: AlcoholMode;
  /** Price per unit, as a typed decimal string. */
  unitPrice: string;
  /** Litres (by-volume) or integer count (by-item), as a typed string. */
  qty: string;
}

/** One payer row — a member + the amount they fronted (a typed decimal string). */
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
   */
  paidOn?: string | null;
}

/** The full A→H survey draft. */
export interface SurveyState {
  /** The roster the survey was seeded from (stable for the screen's lifetime). */
  members: SurveyMember[];
  /** A — the REAL server category id (goes into the payload; 0 until a category is chosen). */
  categoryId: number;
  /**
   * A — the chosen category's own `supports_alcohol` flag, mirrored into the draft.
   *
   * Drives the branch reveal (steps C–F) exactly as the old 'food' slug did, but data-driven, so a
   * category the trip invented behaves correctly with no client-side vocabulary.
   */
  categorySupportsAlcohol: boolean;
  /** A — the bill's short human label (UX-08). Optional; "" means unnamed. */
  title: string;
  /** A — date string (YYYY-MM-DD); RHF owns validation. */
  date: string;
  /** A — total string; RHF owns validation; feeds the tally denominator. */
  total: string;
  /** B — inclusion per member (all true by default — EXP-02 pre-selected). */
  included: Record<number, boolean>;
  /** C — ate per member (food only). */
  ate: Record<number, boolean>;
  /** D — alcohol gate. */
  alcohol: boolean;
  /** E — drank per member (alcohol only). */
  drank: Record<number, boolean>;
  /** F — alcohol lines (alcohol only). */
  alcoholLines: AlcoholLine[];
  /** G — payer rows. */
  payers: PayerRow[];
  /**
   * FE-ADD-EXPENSE-PAYER-MIRROR: has the user taken control of the payer amounts yet?
   *
   * While this is false and there is exactly ONE payer row, the typed bill total is mirrored into
   * that row. Before this, EVERY expense cost the user the same three moves — type the total,
   * change the payer select, retype the identical total — because the sole payer row was seeded at
   * "0.00" and nothing ever synced it, so the live tally flagged the whole bill as outstanding and
   * submit stayed blocked until the number was entered twice. Across ~50 expenses on a real trip
   * that is the dominant entry cost of the whole form.
   *
   * It flips the moment the user edits an amount or changes the number of payer rows — from then on
   * the amounts are theirs and nothing overwrites them, which is what makes a genuine multi-payer
   * split (the case the mirror must not touch) behave exactly as before.
   */
  payerAmountTouched: boolean;
}

/** The seven survey steps, in canonical A→H order (H = the submit bar, not a card). */
export type SurveyStep = "A" | "B" | "C" | "D" | "E" | "F" | "G";

// --------------------------------------------------------------------------- //
// Actions                                                                      //
// --------------------------------------------------------------------------- //
export type SurveyAction =
  | {
      type: "reseed";
      members: SurveyMember[];
      date?: string;
      categoryId?: number;
      categorySupportsAlcohol?: boolean;
      /** The participant the signed-in user claimed, if any — seeds the default payer. */
      viewerMemberId?: number;
    }
  /** Pick a category: its id and its alcohol flag move together, so they cannot drift. */
  | { type: "setCategory"; categoryId: number; supportsAlcohol: boolean }
  /**
   * Seed the WHOLE draft from an expense that already exists (UX-04 — the edit screen).
   *
   * Kept inside the reducer rather than built by the caller so the private line-id minter and every
   * invariant this module owns (>=1 payer row, >=1 alcohol line, the ate/drank cascade) apply to a
   * hydrated draft exactly as they do to a fresh one.
   */
  | {
      type: "hydrate";
      members: SurveyMember[];
      categoryId: number;
      categorySupportsAlcohol: boolean;
      title: string;
      date: string;
      total: string;
      /** One row per person who took part; anyone absent is `included: false`. */
      participations: { person: number; ate: boolean; drank: boolean }[];
      alcoholLines: { mode: AlcoholMode; unitPrice: string; qty: string }[];
      payers: PayerRow[];
    }
  | { type: "setTitle"; title: string }
  | { type: "setDate"; date: string }
  | { type: "setTotal"; total: string }
  | { type: "toggleIncluded"; memberId: number }
  | { type: "toggleAte"; memberId: number }
  | { type: "toggleDrank"; memberId: number }
  | { type: "setAlcohol"; on: boolean }
  | { type: "addAlcoholLine" }
  | { type: "removeAlcoholLine"; id: string }
  | { type: "setAlcoholLineMode"; id: string; mode: AlcoholMode }
  | { type: "setAlcoholLineField"; id: string; field: "name" | "unitPrice" | "qty"; value: string }
  | { type: "addPayer" }
  | { type: "removePayer"; index: number }
  | { type: "setPayerMember"; index: number; memberId: number }
  | { type: "setPayerAmount"; index: number; amount: string };

// --------------------------------------------------------------------------- //
// Initial state                                                                //
// --------------------------------------------------------------------------- //

let lineSeq = 0;
/** Mint a process-unique alcohol-line key (client-only; never sent to the server). */
function nextLineId(): string {
  lineSeq += 1;
  return `liq${lineSeq}`;
}

/** A blank by-volume alcohol-line scaffold (so step F is never empty when revealed). */
function blankAlcoholLine(): AlcoholLine {
  return { id: nextLineId(), name: "", mode: "by-volume", unitPrice: "", qty: "" };
}

/** Build a `Record<id, value>` over every member id. */
function recordOver(members: SurveyMember[], value: boolean): Record<number, boolean> {
  const out: Record<number, boolean> = {};
  for (const m of members) out[m.id] = value;
  return out;
}

/** The first still-included member id (used to seed/reassign a payer row). */
function firstIncludedId(state: Pick<SurveyState, "members" | "included">): number | undefined {
  return state.members.find((m) => state.included[m.id])?.id;
}

/**
 * Seed the initial survey state from a roster: ALL members pre-selected (EXP-02), ate=true for the
 * included set, alcohol off, drank all-false, one alcohol-line scaffold, and one payer row at the
 * first member, amount "0.00" (so the tally immediately flags the remaining amount).
 *
 * NO category is chosen (`categoryId: 0`): the trip's list is fetched, so the screen picks the
 * first ACTIVE one the moment it arrives. Guessing an id here is what the old seeded 1/2/3 fallback
 * did, and it filed expenses under whatever category happened to hold that id in another trip.
 */
export function initialSurveyState(
  members: SurveyMember[],
  viewerMemberId?: number,
): SurveyState {
  // Default the sole payer to the person the signed-in user claimed. In the overwhelmingly common
  // case ("I paid for this") that removes the second of the three moves; falling back to the first
  // person in the roster is what made the payer select a mandatory edit for everyone but one user.
  const viewerIsMember = viewerMemberId != null && members.some((m) => m.id === viewerMemberId);
  const firstId = (viewerIsMember ? viewerMemberId : members[0]?.id) ?? 0;
  return {
    members,
    categoryId: 0,
    categorySupportsAlcohol: false,
    title: "",
    date: "",
    total: "",
    included: recordOver(members, true),
    ate: recordOver(members, true),
    alcohol: false,
    drank: recordOver(members, false),
    alcoholLines: [blankAlcoholLine()],
    payers: [{ memberId: firstId, amount: "0.00" }],
    payerAmountTouched: false,
  };
}

// --------------------------------------------------------------------------- //
// Reducer                                                                      //
// --------------------------------------------------------------------------- //
export function surveyReducer(state: SurveyState, action: SurveyAction): SurveyState {
  switch (action.type) {
    case "reseed": {
      // Re-seed the draft from a freshly-loaded ROSTER (the persons query resolves AFTER the lazy
      // useReducer initializer ran with an empty roster).
      //
      // The category is CARRIED OVER, not reset. The roster and the category list are two
      // independent fetches, so whichever resolves second used to win: when categories landed first
      // the screen selected one, and the roster's reseed a moment later wiped the selection back to
      // 0 — leaving the survey with no category, submit disabled, and no way to recover short of
      // tapping a tile. An explicit `categoryId` in the action still overrides (that is how a
      // hydrated edit seeds its own), but the default is "leave the choice alone".
      const seeded = initialSurveyState(action.members, action.viewerMemberId);
      return {
        ...seeded,
        date: action.date ?? seeded.date,
        categoryId: action.categoryId ?? state.categoryId,
        categorySupportsAlcohol:
          action.categorySupportsAlcohol ?? state.categorySupportsAlcohol,
      };
    }

    case "hydrate": {
      const base = initialSurveyState(action.members);

      // Participation is stored as ONE ROW PER PARTICIPANT, so absence is the signal: a person with
      // no row did not take part. Rebuilding the three parallel maps from the rows (rather than
      // starting from initialSurveyState's all-included default and subtracting) means a roster
      // member added to the trip AFTER this expense was recorded correctly starts excluded.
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
      // unnamed. The price and quantity — the only parts that touch the money — round-trip exactly.
      const lines: AlcoholLine[] = action.alcoholLines.map((l) => ({
        id: nextLineId(),
        name: "",
        mode: l.mode,
        unitPrice: l.unitPrice,
        qty: l.qty,
      }));

      return {
        ...base,
        categoryId: action.categoryId,
        categorySupportsAlcohol: action.categorySupportsAlcohol,
        title: action.title,
        date: action.date,
        total: action.total,
        included,
        ate,
        drank,
        // Stored alcohol lines ARE the gate: the server only accepts them for a category that
        // supports alcohol, so their presence is the answer to «есть алкоголь?».
        alcohol: lines.length > 0,
        alcoholLines: lines.length > 0 ? lines : base.alcoholLines,
        payers: action.payers.length > 0 ? action.payers : base.payers,
        // The amounts are the RECORDED ones, so the total-mirror must never touch them: without
        // this the first keystroke in the total field silently overwrites what was actually paid.
        payerAmountTouched: true,
      };
    }

    case "setCategory": {
      // A category that does not support alcohol forces the gate off (hides C–F) — otherwise a
      // half-filled alcohol section would survive the switch, invisible, and be submitted.
      const alcohol = action.supportsAlcohol ? state.alcohol : false;
      return {
        ...state,
        categoryId: action.categoryId,
        categorySupportsAlcohol: action.supportsAlcohol,
        alcohol,
      };
    }

    case "setTitle":
      return { ...state, title: action.title };

    case "setDate":
      return { ...state, date: action.date };

    case "setTotal": {
      // Mirror the bill total into the sole payer row until the user takes over the amounts (see
      // `payerAmountTouched`). Mirroring the raw string, not a parsed value, keeps this a pure
      // echo: the tally and the submit guard parse `total` and the payer amount through the same
      // path, so a half-typed "12." stays consistent between them instead of diverging.
      const mirror = !state.payerAmountTouched && state.payers.length === 1;
      return {
        ...state,
        total: action.total,
        payers: mirror
          ? [{ ...state.payers[0], amount: action.total }]
          : state.payers,
      };
    }

    case "toggleIncluded": {
      const id = action.memberId;
      const nowIncluded = !state.included[id];
      // FE-ADD-EXPENSE-4: never exclude the LAST included member. An empty included set orphans
      // every payer row (it would point at an excluded member) and empties the payer-select options
      // — a confusing dead-end. A bill always has >=1 participant; this mirrors the ">=1 row"
      // invariants on payers (removePayer) and alcohol lines (removeAlcoholLine).
      if (!nowIncluded) {
        const remaining = state.members.filter((m) => m.id !== id && state.included[m.id]);
        if (remaining.length === 0) return state; // no-op: cannot exclude the last participant
      }
      const included = { ...state.included, [id]: nowIncluded };
      // Cascade: excluding drops the member from ate/drank ("не участвует"); re-including defaults
      // them back into the eater set (a returning participant ate) and leaves drank to the user.
      const ate = { ...state.ate, [id]: nowIncluded ? true : false };
      const drank = nowIncluded ? state.drank : { ...state.drank, [id]: false };

      // Reassign any payer row whose member is now excluded to the first still-included member, so
      // a payment never references a non-participant (that would emit an invalid payer on submit).
      let payers = state.payers;
      if (!nowIncluded) {
        const fallback = firstIncludedId({ members: state.members, included });
        if (fallback !== undefined) {
          payers = state.payers.map((p) =>
            included[p.memberId] ? p : { ...p, memberId: fallback },
          );
        }
      }

      return { ...state, included, ate, drank, payers };
    }

    case "toggleAte":
      return { ...state, ate: { ...state.ate, [action.memberId]: !state.ate[action.memberId] } };

    case "toggleDrank":
      return {
        ...state,
        drank: { ...state.drank, [action.memberId]: !state.drank[action.memberId] },
      };

    case "setAlcohol":
      return { ...state, alcohol: action.on };

    case "addAlcoholLine":
      return { ...state, alcoholLines: [...state.alcoholLines, blankAlcoholLine()] };

    case "removeAlcoholLine": {
      // Keep at least one line (the bill's alcohol section always has ≥1 row when revealed).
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

    case "addPayer": {
      // A fresh payer row targets the first still-included member, amount "0.00" so the tally flags
      // the remaining amount immediately (a committed 0-amount payer is a validation error later).
      const memberId = firstIncludedId(state) ?? state.members[0]?.id ?? 0;
      // A second payer means a real split — the mirror must never touch these amounts again.
      return {
        ...state,
        payers: [...state.payers, { memberId, amount: "0.00" }],
        payerAmountTouched: true,
      };
    }

    case "removePayer": {
      // Keep at least one payer row (a bill always has ≥1 payer).
      if (state.payers.length <= 1) return state;
      // Dropping back to one row does NOT re-arm the mirror: the amounts on screen are the user's
      // own, and silently overwriting them on the next total keystroke would be worse than the
      // original double entry.
      return {
        ...state,
        payers: state.payers.filter((_, i) => i !== action.index),
        payerAmountTouched: true,
      };
    }

    case "setPayerMember":
      return {
        ...state,
        payers: state.payers.map((p, i) =>
          i === action.index ? { ...p, memberId: action.memberId } : p,
        ),
      };

    case "setPayerAmount":
      return {
        ...state,
        payerAmountTouched: true,
        payers: state.payers.map((p, i) =>
          i === action.index ? { ...p, amount: action.amount } : p,
        ),
      };

    default:
      return state;
  }
}

// --------------------------------------------------------------------------- //
// Pure selectors — visible-step derivation + renumbering                       //
// --------------------------------------------------------------------------- //

/**
 * The visible steps for the current state, in A→H order. DERIVED, never hardcoded:
 *   - A, B, G are always visible.
 *   - C, D appear only when the chosen category SUPPORTS ALCOHOL (a drinker/eater split is
 *     possible, so «кто ел» is a real question rather than a repeat of «кто участвует»).
 *   - E, F appear only when that holds AND the alcohol gate is on.
 * So alcohol-capable + gate on = [A,B,C,D,E,F,G], alcohol-capable only = [A,B,C,D,G], everything
 * else = [A,B,G] — the same three shapes as before, now driven by the category's own flag instead
 * of a hardcoded 'food' slug (UX-10).
 */
export function visibleSteps(state: SurveyState): SurveyStep[] {
  const asksWhoAte = state.categorySupportsAlcohol;
  const showAlcohol = asksWhoAte && state.alcohol;
  const steps: SurveyStep[] = ["A", "B"];
  if (asksWhoAte) steps.push("C", "D");
  if (showAlcohol) steps.push("E", "F");
  steps.push("G");
  return steps;
}

/**
 * The 1-based number a step's badge shows — its index WITHIN visibleSteps (so the survey always
 * reads 1..N). Returns 0 when the step is not currently visible (hidden branch). This is why the
 * payer step is never hardcoded to 7: it renumbers to 5 (food-only) or 3 (store/excursion).
 */
export function stepNumber(state: SurveyState, step: SurveyStep): number {
  const idx = visibleSteps(state).indexOf(step);
  return idx === -1 ? 0 : idx + 1;
}

/** The still-included members, in roster order (the payer-select options + participation set). */
export function includedMembers(state: SurveyState): SurveyMember[] {
  return state.members.filter((m) => state.included[m.id]);
}
