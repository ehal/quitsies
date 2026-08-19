// surveyReducer.ts — the A→H expense-entry survey state machine + two pure selectors.
//
// This is a BRANCHING SURVEY, not a wizard: every visible step renders at once and branches
// reveal/hide as the category + alcohol gate change (add-expense.md "State"). It is PRESENTATION
// state ONLY — it holds NO money and does NO money arithmetic. The single permitted arithmetic in
// the whole feature is the tally echo (tally.ts), which sums the user's OWN typed payer amounts.
//
// Two ids per row, deliberately:
//   - `category` is the design SLUG ('food'|'store'|'exc') that drives the branch reveal/renumber.
//   - `categoryId` is the REAL server category id that goes into the submit payload (toPayload).
// They are set independently (the screen wires a CategoryGrid button to set BOTH the slug — for the
// branch — and the matching real id — for the payload).
//
// The load-bearing behaviors (each proven in surveyReducer.test.ts):
//   1. INITIAL pre-selects ALL members (included=true — the literal EXP-02 behavior), ate=true for
//      the included set, alcohol=false, drank all-false, one alcohol-line scaffold, one payer at 0.00.
//   2. visibleSteps/stepNumber DERIVE the visible-step list (never hardcode "payer = step 7").
//   3. toggleIncluded CASCADES: drop from ate/drank, and reassign a now-excluded payer row.
//   4. Switching the category off food forces alcohol=false (hides C–F).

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

/** The design category slug — drives which steps are revealed (NOT the server id). */
export type CategorySlug = "food" | "store" | "exc";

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
}

/** The full A→H survey draft. */
export interface SurveyState {
  /** The roster the survey was seeded from (stable for the screen's lifetime). */
  members: SurveyMember[];
  /** A — the design category slug (drives branch reveal). */
  category: CategorySlug;
  /** A — the REAL server category id (goes into the payload; 0 until set). */
  categoryId: number;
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
      /** The participant the signed-in user claimed, if any — seeds the default payer. */
      viewerMemberId?: number;
    }
  | { type: "setCategory"; category: CategorySlug }
  | { type: "setCategoryId"; categoryId: number }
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
 * first member, amount "0.00" (so the tally immediately flags the remaining amount). Category
 * defaults to the food branch (the hero Taverna prefill).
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
    category: "food",
    categoryId: 0,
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
      // Re-seed the draft from a freshly-loaded roster (the persons query resolves AFTER the lazy
      // useReducer initializer ran with an empty roster). Preserves the caller's date/categoryId.
      const seeded = initialSurveyState(action.members, action.viewerMemberId);
      return {
        ...seeded,
        date: action.date ?? seeded.date,
        categoryId: action.categoryId ?? seeded.categoryId,
      };
    }

    case "setCategory": {
      // Switching OFF food forces the alcohol gate off (no food → no alcohol sub-split, hides C–F).
      const alcohol = action.category === "food" ? state.alcohol : false;
      return { ...state, category: action.category, alcohol };
    }

    case "setCategoryId":
      return { ...state, categoryId: action.categoryId };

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
 *   - C, D appear only for the food branch.
 *   - E, F appear only when food AND the alcohol gate is on.
 * So food+alcohol = [A,B,C,D,E,F,G], food-only = [A,B,C,D,G], store/excursion = [A,B,G].
 */
export function visibleSteps(state: SurveyState): SurveyStep[] {
  const isFood = state.category === "food";
  const showAlcohol = isFood && state.alcohol;
  const steps: SurveyStep[] = ["A", "B"];
  if (isFood) steps.push("C", "D");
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
