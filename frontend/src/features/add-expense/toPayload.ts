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
 */
/**
 * Normalize a free-typed money/qty string to the dot-decimal the server's DecimalField requires.
 * FE-ADD-EXPENSE-1: the schema + the live tally both accept a COMMA decimal (the natural format for
 * the RU/EU audience), but DRF rejects "186,40" with "A valid number is required." So the comma must
 * be swapped to a dot at the wire boundary — exactly as the sibling SettlePage already does. Pure
 * structural re-shape, NOT money math (no rounding/arithmetic).
 */
const dot = (s: string): string => s.trim().replace(",", ".");

export function toPayload(state: SurveyState, tripId: number): ExpenseWriteBody {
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
  }));

  return {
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
}
