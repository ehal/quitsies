// toPayload.ts — transform the A→H survey state into the REAL composite POST /api/expenses/ body.
//
// THIS IS THE SINGLE HIGHEST-DIVERGENCE POINT in the SPA (05-RESEARCH §"Pattern 5"). The design's
// survey shape and the real ExpenseWriteSerializer body differ in four load-bearing ways, all
// handled here:
//   1. Design carries SEPARATE ate/drank sets; the API wants ONE `participations` row per included
//      person carrying BOTH booleans. An included member who neither ate nor drank is STILL a row
//      {ate:false, drank:false}.
//   2. Design `alcoholLines[].mode` is 'by-volume'|'by-item'; the API `alcohol[].kind` is
//      'volume'|'item'.
//   3. Design `payers[].memberId`/`amount`; the API `payments[].payer`/`amount`.
//   4. `trip` goes in the BODY (the flat router resolves scope), not the URL path.
//
// NO money math: every amount/qty is passed through as the user's typed STRING verbatim (the server
// computes the split; this only re-shapes structure). The return type is the real ExpenseWriteBody
// (api/expenses.ts) so a drift from the serializer contract fails at compile time.

import type {
  AlcoholInput,
  BookingInput,
  ExpenseWriteBody,
  ParticipationInput,
  PaymentInput,
} from "../../api/expenses";
import { includedMembers } from "./surveyReducer";
import type { SurveyState } from "./surveyReducer";

/**
 * Build the real composite-expense body from the survey state + the active trip id.
 *
 * - `participations`: one row per INCLUDED member, merging the ate + drank flags (a member who is
 *   included but neither ate nor drank is still a row with both false). Excluded members produce no
 *   row at all. `ate` is the «кто ел» eater set — asked only for a category that supports alcohol,
 *   where a drinker/eater split is possible. Any other category never asked the question, so EVERY
 *   included member shares the bill (ate:true for all — the engine splits the whole non-alcohol
 *   component over the eater set). `drank` is false unless the alcohol gate is on.
 * - `alcohol`: lines are submitted ONLY when the alcohol branch is active (the category supports it
 *   AND the gate is on); each is
 *   mapped to the server `kind` ('by-volume'→'volume', else 'item'); unit_price + qty are the typed
 *   strings. A non-alcohol expense submits an empty array.
 * - `payments`: each payer row mapped to {payer, amount} (memberId → payer); amount is the typed
 *   string. (New rows start at "0.00"; a committed 0-amount payer is rejected server-side.)
 * - `trip`/`category`/`date`/`total` are the scalar fields; `total` is the typed string.
 *
 * The receipt is a separate, optional, post-create endpoint, so no receipt-attachment key is part
 * of this body.
 *
 * Ф6: an optional `booking` overlay may replace `total` + `payments` with the deposit and attach
 * the booking block — see {@link BookingOverlay} and the comment at the override itself.
 */
/**
 * Normalize a free-typed money/qty string to the dot-decimal the server's DecimalField requires.
 * FE-ADD-EXPENSE-1: the schema + the live tally both accept a COMMA decimal (the natural format for
 * the RU/EU audience), but DRF rejects "186,40" with "A valid number is required." So the comma must
 * be swapped to a dot at the wire boundary — exactly as the sibling SettlePage already does. Pure
 * structural re-shape, NOT money math (no rounding/arithmetic).
 */
const dot = (s: string): string => s.trim().replace(",", ".");

/**
 * Ф6 — the booking overlay handed to {@link toPayload}.
 *
 * `booking` is the row itself (price, deadline, stay fields, deposit). The other two fields exist
 * because a booking makes the form's sum field mean the PRICE, while the expense must still record
 * only what was actually paid — so the body's `total` (and sometimes its `payments`) have to be
 * replaced by something other than what the survey holds:
 *
 * * CREATE with a prepayment — both are overridden: `total` and the single deposit `payments` row.
 * * EDIT of a booking — only `total` is, and it is the total the SERVER already recorded. The
 *   payments are lifecycle facts written by «Внести остаток» and are carried back untouched from
 *   the hydrated survey (see BookingSection's `paidLocked`); re-deriving the total from them would
 *   be the client adding money up.
 * * A booking with no prepayment at all (a stay paid in full) — neither: the expense total IS the
 *   price, and the ordinary payer rows split it.
 */
export interface BookingOverlay {
  booking: BookingInput;
  /** Replaces the body's `total` (see above). Omit to keep the survey's own. */
  total?: string;
  /** Replaces the body's `payments` (create-with-prepayment only). Omit to keep the payer rows. */
  payments?: PaymentInput[];
}

export function toPayload(
  state: SurveyState,
  tripId: number,
  booking?: BookingOverlay | null,
): ExpenseWriteBody {
  // The eater/alcohol dimensions only apply when their branch was visible. A category that does not
  // support alcohol asks no «кто ел» question and submits no alcohol lines; the sub-split (drank +
  // lines) applies only when such a category ALSO has the gate on. This mirrors the visibleSteps
  // branch reveal exactly — we never submit a dimension the user was not asked about (UX-10: the
  // gate is the category's own `supports_alcohol` flag, not a hardcoded 'food' slug).
  const asksWhoAte = state.categorySupportsAlcohol;
  const hasAlcohol = asksWhoAte && state.alcohol;

  const participations: ParticipationInput[] = includedMembers(state).map((m) => ({
    person: m.id,
    // Asked: only the «кто ел» eaters share the food component. Not asked: EVERY included member
    // shares the bill. The engine splits the whole (non-alcohol) component over the EATER set, so
    // when the question was never put, every included member must be ate:true — sending ate:false
    // for all is rejected server-side with FOOD_REQUIRES_EATER (400).
    ate: asksWhoAte ? !!state.ate[m.id] : true,
    drank: hasAlcohol ? !!state.drank[m.id] : false,
  }));

  // Only submit alcohol lines when the alcohol branch is active; otherwise an empty array.
  const alcohol: AlcoholInput[] = hasAlcohol
    ? state.alcoholLines.map((l) => ({
        kind: l.mode === "by-volume" ? "volume" : "item",
        unit_price: dot(l.unitPrice),
        qty: dot(l.qty),
      }))
    : [];

  const payments: PaymentInput[] = state.payers.map((p) => ({
    payer: p.memberId,
    amount: dot(p.amount),
    // Ф6 — carry back the recorded day when there is one (a booking's deposit and remainder are
    // paid on different days). `undefined` for every ordinary bill, and the key is then simply
    // absent from the body, exactly as before Ф6.
    ...(p.paidOn ? { paid_on: p.paidOn } : {}),
  }));

  const body: ExpenseWriteBody = {
    trip: tripId,
    category: state.categoryId,
    // UX-08 — trimmed here as well as server-side so an all-whitespace name is sent as "" rather
    // than as a title made of spaces.
    title: state.title.trim(),
    date: state.date,
    total: dot(state.total),
    participations,
    alcohol,
    payments,
  };

  if (!booking) return body;

  // Ф6 — THE ONE PLACE THE BOOKING SHIFT HAPPENS.
  //
  // With a prepayment on, the form's sum field is the PRICE and the expense records only what was
  // actually handed over, so `total` (and, on create, `payments`) are replaced by the deposit.
  // Without one (a stay recorded in full) the expense keeps its own total and payer rows, and the
  // booking rides alongside carrying the price, the deadline, the dates, the address and the
  // deposit.
  //
  // The override is applied HERE, at the single seam that builds the wire body, rather than in the
  // page: the whole reason this module exists is that the survey shape and the API shape differ,
  // and "the total means something different when a booking is attached" is exactly that kind of
  // difference.
  return {
    ...body,
    ...(booking.total !== undefined ? { total: dot(booking.total) } : {}),
    ...(booking.payments !== undefined ? { payments: booking.payments } : {}),
    booking: booking.booking,
  };
}
