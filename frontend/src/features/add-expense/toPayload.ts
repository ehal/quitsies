// toPayload.ts — transform the v2 form state into the REAL composite POST /api/expenses/ body.
//
// THIS IS THE SINGLE HIGHEST-DIVERGENCE POINT in the SPA. The design's vocabulary and the real
// ExpenseWriteSerializer body differ in six load-bearing ways, all handled here and nowhere else:
//   1. Design carries SEPARATE «ели»/«пили» sets; the API wants ONE `participations` row per included
//      person carrying BOTH booleans. An included member who neither ate nor drank is STILL a row
//      {ate:false, drank:false}.
//   2. Design `alcoholLines[].mode` is 'by-volume'|'by-item'; the API `alcohol[].kind` is
//      'volume'|'item'.
//   3. Design `payers[].memberId`/`amount`; the API `payments[].payer`/`amount`.
//   4. v2's «Сумма алкоголя из счёта» is ONE number on screen and ONE «по объёму × 1» line on the
//      wire — the server has no aggregate-alcohol field, so the single sum is submitted as a
//      quantity-1 volume line (Ф2 §6: «на сервере = одна позиция «по объёму × 1»»).
//   5. The dish rows go out as `personal_items`, and their owner key is **`person`** — NOT the Ф2
//      brief's `member_id`, which no endpoint in this API has ever had (docs/NEXT-STEPS.md §4.1).
//      Sending `member_id` fails loudly but UNHELPFULLY: `person` is required, so DRF answers with a
//      FIELD-shaped 400 instead of the uniform {code, detail} the form can route.
//   6. `trip` goes in the BODY (the flat router resolves scope), not the URL path.
//
// NO money math: every amount/qty is the user's typed STRING passed through verbatim (the server
// computes the split; this only re-shapes structure). The ONE derived value is the live primary
// payer's amount, which is «чек − Σ соплательщиков» — and even that is not computed here: it comes
// from `payerAmounts` (expenseFormReducer), which reads it out of payerBalance.ts. The return type is
// the real `ExpenseWriteBody` (api/expenses.ts) so a drift from the serializer contract fails at
// compile time.

import type {
  AlcoholInput,
  ExpenseWriteBody,
  ParticipationInput,
  PaymentInput,
  PersonalItemInput,
} from "../../api/expenses";
import { includedMembers, payerAmounts } from "./expenseFormReducer";
import type { ExpenseFormState } from "./expenseFormReducer";

/**
 * Normalize a free-typed money/qty string to the dot-decimal the server's DecimalField requires.
 * FE-ADD-EXPENSE-1: the schema, the live tally and every clamp accept a COMMA decimal (the natural
 * format for the RU/EU audience), but DRF rejects "186,40" with "A valid number is required." So the
 * comma is swapped for a dot at the wire boundary — exactly as the sibling SettlePage already does.
 * Pure structural re-shape, NOT money math (no rounding, no arithmetic).
 */
const dot = (s: string): string => s.trim().replace(",", ".");

/**
 * Build the real composite-expense body from the v2 form state + the active trip id.
 *
 * - `participations`: one row per INCLUDED member, merging «ел» + «пил» (an included member who did
 *   neither is still a row with both false). Excluded members produce NO row at all. «Кто ел» is
 *   only asked for a category that supports alcohol, where a drinker/eater split is possible; any
 *   other category never put the question, so EVERY included member shares the bill (ate:true —
 *   ate:false for all is rejected server-side with FOOD_REQUIRES_EATER).
 * - `alcohol`: submitted only when the branch is active (the category supports it AND the gate is
 *   on). The one-number mode becomes a single {kind:"volume", unit_price:«сумма», qty:"1"} line;
 *   «Подробно: позиции» submits the rows as typed, with 'by-volume' → 'volume'.
 * - `personal_items`: one row per dish, `person` = the owner. ALWAYS present (`[]` on a bill with
 *   no dishes) rather than omitted, so the payload has one shape and the idempotency hash of a
 *   dishless bill is stable whichever client wrote it.
 * - `payments`: each payer row as {payer, amount}. The live primary carries the elastic
 *   «чек − Σ соплательщиков»; a frozen primary and every co-payer carry what was typed.
 * - `trip`/`category`/`title`/`date`/`total` are the scalars; money is always a STRING.
 *
 * The receipt is a separate, optional, post-create endpoint, so no receipt key is part of this body.
 */
export function toPayload(state: ExpenseFormState, tripId: number): ExpenseWriteBody {
  // The eater/alcohol dimensions only apply where their section was on screen. This mirrors the
  // v2 section reveal exactly — a dimension the user was never asked about is never submitted.
  const asksWhoAte = state.categorySupportsAlcohol;
  const hasAlcohol = asksWhoAte && state.alcohol;

  const participations: ParticipationInput[] = includedMembers(state).map((m) => ({
    person: m.id,
    ate: asksWhoAte ? !!state.ate[m.id] : true,
    drank: hasAlcohol ? !!state.drank[m.id] : false,
  }));

  const alcohol: AlcoholInput[] = !hasAlcohol
    ? []
    : state.alcoholDetailed
      ? state.alcoholLines.map((l) => ({
          kind: l.mode === "by-volume" ? "volume" : "item",
          unit_price: dot(l.unitPrice),
          qty: dot(l.qty),
        }))
      : // «Сумма одним числом» — one «по объёму × 1» position, so the engine's volume path splits
        // the whole sum over the drinkers exactly as it does for a real carafe.
        [{ kind: "volume", unit_price: dot(state.alcoholTotal), qty: "1" }];

  const payments: PaymentInput[] = payerAmounts(state).map((p) => ({
    payer: p.memberId,
    amount: dot(p.amount),
  }));

  // A DISH FOR SOMEONE WHO IS NOT ON THE BILL IS NEVER EMITTED. This is the client mirror of the
  // engine's PERSONAL_ITEM_UNKNOWN_PERSON guard, and the reason that guard exists on BOTH sides:
  // `split_expense` builds its result by iterating the PARTICIPATION rows, so an orphan dish's money
  // would vanish out of the split with no exception at all if the guard were ever missed. The
  // reducer already prunes a dish when its owner is excluded; this filter is the second lock on the
  // same door, because the cost of it being wrong is silent and the cost of it being redundant is
  // one `.filter`.
  const personal_items: PersonalItemInput[] = state.personalItems
    .filter((item) => state.included[item.memberId])
    .map((item) => {
      const title = item.title.trim();
      // `title` is display-only and OPTIONAL on the wire; a blank one is left out entirely so the
      // server stores its own "" default and the expense card falls back to the owner's name.
      return title === ""
        ? { person: item.memberId, amount: dot(item.amount) }
        : { person: item.memberId, title, amount: dot(item.amount) };
    });

  return {
    trip: tripId,
    category: state.categoryId,
    // Trimmed here as well as server-side so an all-whitespace name is sent as "" rather than as a
    // title made of spaces. An empty title is deliberate and meaningful: «стёрто и пусто → в ленте
    // показывается категория».
    title: state.autoTitle.text.trim(),
    date: state.date,
    total: dot(state.total),
    participations,
    alcohol,
    payments,
    personal_items,
  };
}
