// expenses.ts — typed wrappers for the composite expense lifecycle.
//
// Real routes (backend/apps/expenses/{urls,views,serializers}.py, verified):
//   POST   /api/expenses/            composite create -> ExpenseDetail (the ENRICHED shape; CR-01)
//                                    + an Idempotency-Key header (race-safe dedupe; replay => 200)
//   GET    /api/expenses/?trip=:id   cursor history (active+disabled) -> Paginated(ExpenseRead)
//   GET    /api/expenses/:id/        detail -> ExpenseDetail (the ENRICHED shape — components +
//                                    participations/payments/alcohol_lines + receipt, Plan 06-02)
//   PUT    /api/expenses/:id/        composite edit (audited full replace) -> ExpenseDetail (CR-01)
//   DELETE /api/expenses/:id/        soft-delete; body {reason} (required) -> 204
//   POST   /api/expenses/:id/restore/  body {reason?} -> ExpenseRead
//
// The WRITE body uses the REAL field names (NOT the design's): `participations` rows carry BOTH
// `ate` and `drank` (not two id-arrays), `alcohol[].kind` ∈ {volume,item} (not `mode`), `payments`
// (not `payers`), `personal_items[].person` (not the Ф2 brief's `member_id` — see below); `trip`
// lives in the BODY (the flat router resolves scope); money/qty are strings.

import { z } from "zod";

import { api } from "./client";
import { ExpenseDetail, ExpenseMessage, ExpenseMessageList, ExpenseRead, Paginated } from "./dto";
import type { ExpenseDetailT, ExpenseMessageT, ExpenseReadT } from "./dto";

/** The cursor page schema for the history feed (Paginated over ExpenseRead). */
const ExpensePage = Paginated(ExpenseRead);
export type ExpensePageT = z.infer<typeof ExpensePage>;

/** One participation row — a single included person carrying both the ate and drank flags. */
export interface ParticipationInput {
  person: number;
  ate: boolean;
  drank: boolean;
}

/** One alcohol line. `kind` is `volume` | `item` (NOT the design's `mode`/`by-volume`). */
export interface AlcoholInput {
  kind: "volume" | "item";
  unit_price: string; // money = string
  qty: string;
}

/** One payment row — a payer and the amount they fronted (money = string). */
export interface PaymentInput {
  payer: number;
  amount: string;
  /**
   * Ф6 — when this contribution was handed over. Optional; omitted for an ordinary bill, where the
   * expense's own date already answers it. A booking's deposit and remainder land on different
   * days, and an EDIT is a full replace, so the recorded dates have to travel back or they are
   * flattened onto one.
   */
  paid_on?: string | null;
}

/**
 * One personal line item — a dish ONE person ordered for themselves on a shared bill (Ф2
 * «Отдельные блюда»). Charged to its owner IN FULL and never spread over the eaters: the engine
 * keeps it out of the largest-remainder allocator entirely, so `food + alcohol + personal ==
 * total` and the dish amount is exact.
 *
 * Mirrors `_PersonalItemField` in backend/apps/expenses/serializers.py VERBATIM — three keys, no
 * more:
 *
 *   - `person` — the OWNER's person id. NOT `member_id`, which is what the Ф2 brief writes and
 *     what this API has deliberately never had (docs/NEXT-STEPS.md §4.1). The composite body
 *     already spells "a person on this bill" exactly one way (`participations[].person`);
 *     `payments[].payer` differs only because a payer is a different ROLE, not a different kind
 *     of id. Sending `member_id` fails LOUDLY but UNHELPFULLY: `person` is a required serializer
 *     field, so DRF answers with a FIELD-shaped 400 (`{"personal_items":[{"person":[…]}]}`) and
 *     not the uniform `{code, detail}` the form knows how to route — the user sees the generic
 *     «Не удалось сохранить расход» banner on a bill that looks perfectly valid on screen.
 *   - `title` — DISPLAY-ONLY and OPTIONAL (max 120 chars, blank allowed, server default `""`).
 *     It exists on this boundary and the ORM row only; the engine DTO carries person + amount and
 *     nothing else, so a label can never perturb a split.
 *   - `amount` — money = STRING (a decimal like "24.40"), like every other money field here. The
 *     owner MUST also have a `participations` row (the engine's PERSONAL_ITEM_UNKNOWN_PERSON),
 *     because `split_expense` keys its output on participation rows: an orphan dish's money would
 *     otherwise vanish out of the response with no exception.
 */
export interface PersonalItemInput {
  person: number;
  title?: string;
  amount: string;
}

/**
 * Ф6 — the booking block on the composite write body. `full_price` is what the thing COSTS;
 * `total` (above) stays what has actually been paid, because that is the only number balances are
 * allowed to divide. Sending `booking: null` on an EDIT removes the booking; omitting the key is
 * the same thing (the composite edit is a full replace), so the form always sends it explicitly.
 */
export interface BookingInput {
  full_price: string; // money = string
  due_date?: string | null;
  check_in?: string | null;
  check_out?: string | null;
  address?: string;
  listing_url?: string;
  deposit_amount?: string | null; // money = string
  deposit_holder?: number | null;
}


/** The real composite-expense write body (ExpenseWriteSerializer). `trip` is in the body. */
export interface ExpenseWriteBody {
  trip: number;
  category: number;
  /** UX-08 — the bill's short label. Optional server-side; "" is sent for an unnamed bill. */
  title: string;
  date: string; // YYYY-MM-DD
  total: string; // money = string
  participations: ParticipationInput[];
  alcohol: AlcoholInput[];
  payments: PaymentInput[];
  /**
   * Ф2 — the dish rows. OPTIONAL on the wire (`required=False, default=list`), so every payload
   * written before Ф2 is still a valid body and every caller that has no dish section may omit
   * the key entirely. A bill with no dishes may send `[]` or nothing at all; both hash into the
   * idempotency blob as the same empty list.
   *
   * NOTE the asymmetry with the RESPONSE: `personal_items` and `breakdown.personal_component`
   * are ALWAYS present coming back ("[]" / "0.00" on a dishless bill), so no reader needs a
   * branch. Those two live in dto.ts — a screen that parses one half of the contract renders a
   * total that does not match the parts it draws.
   */
  personal_items?: PersonalItemInput[];
  /** Ф6 — the prepayment overlay, or null for an ordinary bill (see {@link BookingInput}). */
  booking?: BookingInput | null;
}

/**
 * POST /api/expenses/ — create the composite expense. `idempotencyKey` MUST be stable per submit
 * ATTEMPT (the caller holds it; see lib/idempotency) so a retry replays (200) instead of
 * duplicating. The server computes everything and returns the ENRICHED _serialize_expense_result
 * shape (Plans 06-02/06-03): {expense, breakdown(+food/alcohol components), participations,
 * payments, alcohol_lines, receipt, balances}. Parsed through ExpenseDetail (NOT the narrow
 * ExpenseResult, which zod-strips the enriched keys — CR-01) so the full payload survives the
 * boundary for any caller that renders the detail straight off the create response.
 */
export async function createExpense(
  body: ExpenseWriteBody,
  idempotencyKey: string,
): Promise<ExpenseDetailT> {
  const res = await api.post("/expenses/", body, {
    headers: { "Idempotency-Key": idempotencyKey },
  });
  return ExpenseDetail.parse(res.data);
}

/**
 * GET /api/expenses/?trip=:id&cursor= — the flat cursor history feed (active + disabled rows,
 * status-flagged, `-date,-id`). `cursor` is the opaque token read from a prior page's `next` URL.
 */
export async function listExpenses(tripId: number, cursor?: string): Promise<ExpensePageT> {
  const params: Record<string, string | number> = { trip: tripId };
  if (cursor) params.cursor = cursor;
  const res = await api.get("/expenses/", { params });
  const page = ExpensePage.parse(res.data);
  // Defensive trip-scoping: the /expenses/ feed is membership-scoped AND now also applies the
  // additive ?trip= narrowing server-side (ExpenseViewSet.get_queryset); the client-side .filter()
  // below is a cheap belt-and-braces guard, not load-bearing — membership scope is the IDOR boundary.
  return { ...page, results: page.results.filter((e) => e.trip === tripId) };
}

/**
 * GET /api/expenses/:id/ — the full ENRICHED detail (Plan 06-02): {expense, breakdown (+ food/
 * alcohol components), participations, payments, alcohol_lines, receipt, balances}. Parsed through
 * ExpenseDetail so the enriched fields survive the boundary (ExpenseResult would strip them).
 */
export async function getExpense(id: number): Promise<ExpenseDetailT> {
  const res = await api.get(`/expenses/${id}/`);
  return ExpenseDetail.parse(res.data);
}

/**
 * PUT /api/expenses/:id/ — audited full-replace edit; returns the recomputed ENRICHED detail.
 * Parsed through ExpenseDetail (NOT ExpenseResult, which would strip participations/payments/
 * alcohol_lines/receipt + the food/alcohol components — CR-01), matching the create path.
 *
 * `reason` is REQUIRED and threaded into the body (CONTRACT-CONSISTENCY-1): an edit is an
 * accountable action server-side (write_audit action="edit"), so a blank reason 400s
 * (AUDIT_ACTOR_REASON_REQUIRED). Without this channel every edit would be impossible.
 */
export async function editExpense(
  id: number,
  body: ExpenseWriteBody,
  reason: string,
): Promise<ExpenseDetailT> {
  const res = await api.put(`/expenses/${id}/`, { ...body, reason });
  return ExpenseDetail.parse(res.data);
}

/**
 * DELETE /api/expenses/:id/ — soft-delete with a REQUIRED reason (sent in the request body; a
 * blank reason 400s, a re-delete 409s ALREADY_DISABLED). Returns 204 (no body to parse).
 */
export async function deleteExpense(id: number, reason: string): Promise<void> {
  await api.delete(`/expenses/${id}/`, { data: { reason } });
}

/**
 * POST /api/expenses/:id/restore/ — restore a soft-deleted expense. `reason` is REQUIRED: restore
 * is an accountable enable (ACCOUNTS-AUDIT-COMMON-2), so a blank reason 400s
 * (AUDIT_ACTOR_REASON_REQUIRED); restoring an active row 409s NOT_DISABLED. Returns the restored
 * ExpenseRead row.
 */
export async function restoreExpense(id: number, reason: string): Promise<ExpenseReadT> {
  const res = await api.post(`/expenses/${id}/restore/`, { reason });
  return ExpenseRead.parse(res.data);
}

// --------------------------------------------------------------------------- //
// Ф6 — the booking lifecycle (Э2 / Э4 / Ж2) and the card's discussion thread.
//
// All three booking actions return the SAME enriched ExpenseDetail the create/edit path returns,
// so the card re-renders from one authoritative payload instead of patching its own state — the
// booking status, the recomputed split and the fresh balances all arrive together, and there is no
// window where the screen shows a settled booking over stale shares.
// --------------------------------------------------------------------------- //

/**
 * POST /api/expenses/:id/booking/settle/ — «Внести остаток».
 *
 * ANY trip member may call this, and `payer` is REQUIRED rather than defaulted: the person who put
 * down the deposit is very often not the one who pays the rest, and guessing would move real money
 * onto the wrong wallet. A partial amount is legal (the booking stays «забронировано» with a
 * smaller remainder); paying past the full price is a 400 BOOKING_OVERPAID, and a booking that is
 * already settled or cancelled is a 409 BOOKING_CLOSED.
 *
 * `idempotencyKey` is OPTIONAL and, like {@link createExpense}'s, MUST be stable per submit
 * ATTEMPT — minted once when the sheet opens (a ref, never in a render body: see lib/idempotency)
 * and reused across retries. With it, a double tap or a retried request after a timeout replays
 * the same expense detail (200) instead of booking the instalment twice; without it the server
 * dedupes nothing, which is the honest reading — two keyless €50 calls ARE two €50 instalments.
 * A retry that CHANGES the amount or the payer under the same key is a 409
 * IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: rotate the key after a correction, not after a failure.
 */
export async function settleBooking(
  id: number,
  body: { amount: string; payer: number; paid_on?: string },
  idempotencyKey?: string,
): Promise<ExpenseDetailT> {
  const res = await api.post(
    `/expenses/${id}/booking/settle/`,
    body,
    // Omit the header entirely when there is no key — an `Idempotency-Key: undefined` header is a
    // literal string on the wire and would dedupe every settle in the trip against each other.
    idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : undefined,
  );
  return ExpenseDetail.parse(res.data);
}

/**
 * POST /api/expenses/:id/booking/cancel/ — «Отменить бронь», with the outcome that decides the money.
 *
 * `refunded` soft-deletes the expense (every share drops to zero and the deposit returns to whoever
 * fronted it); `burned` leaves it standing, so the loss stays split across the people who were
 * going. The reason is mandatory server-side — both outcomes are audited.
 */
export async function cancelBooking(
  id: number,
  body: { outcome: "refunded" | "burned"; reason: string },
): Promise<ExpenseDetailT> {
  const res = await api.post(`/expenses/${id}/booking/cancel/`, body);
  return ExpenseDetail.parse(res.data);
}

/**
 * POST /api/expenses/:id/booking/deposit-return/ — «вернули» on the refundable deposit.
 *
 * A fact, not a money movement: the deposit was never split into the balances, so marking it
 * returned changes no number — it changes what the card says and stops the group wondering whether
 * anyone chased it. A second tap is a 409 DEPOSIT_ALREADY_RETURNED.
 */
export async function returnDeposit(id: number): Promise<ExpenseDetailT> {
  const res = await api.post(`/expenses/${id}/booking/deposit-return/`, {});
  return ExpenseDetail.parse(res.data);
}

/** GET /api/expenses/:id/messages/ — the whole thread, oldest first. Not paginated (see the view). */
export async function listMessages(id: number): Promise<ExpenseMessageT[]> {
  const res = await api.get(`/expenses/${id}/messages/`);
  return ExpenseMessageList.parse(res.data);
}

/** POST /api/expenses/:id/messages/ — «Написать…». The author and the trip are server-set. */
export async function postMessage(id: number, text: string): Promise<ExpenseMessageT> {
  const res = await api.post(`/expenses/${id}/messages/`, { text });
  return ExpenseMessage.parse(res.data);
}

/**
 * POST /api/expenses/:id/messages/pin/ — «Закрепить напоминанием», or unpin.
 *
 * ONE endpoint for both: `pinAt` as an ISO instant pins the message (replacing whatever was pinned
 * before — an expense has exactly one active pin), `null` unpins it. Unpinning is idempotent, so
 * two members tapping «Открепить» is not a conflict.
 */
export async function pinMessage(
  id: number,
  messageId: number,
  pinAt: string | null,
): Promise<ExpenseMessageT> {
  const res = await api.post(`/expenses/${id}/messages/pin/`, {
    message: messageId,
    pin_at: pinAt,
  });
  return ExpenseMessage.parse(res.data);
}
