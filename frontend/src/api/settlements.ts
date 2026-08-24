// settlements.ts — typed wrappers for the settlement (recorded payment) lifecycle.
//
// Real routes (backend/apps/expenses/{urls,views,serializers}.py, verified):
//   GET  /api/settlements/?trip=:id    cursor feed (active+disabled) -> Paginated(Settlement)
//   POST /api/settlements/             {trip,from_payer,to_payer,amount,date} -> Settlement (201)
//   POST /api/settlements/:id/restore/ -> Settlement
//
// The write body uses the REAL field names (snake_case; `trip` in the body for the flat router):
// `from_payer`/`to_payer` (NOT fromPayerId/toPayerId), `amount` (string), `date` REQUIRED. The
// design's free-text annotation field is deliberately absent — it has no backend home. The
// settlement LIST is cursor-paginated (SettlementViewSet.pagination_class), like expenses.

import { z } from "zod";

import { api } from "./client";
import { Paginated, Settlement } from "./dto";
import type { SettlementT } from "./dto";

/** The cursor page schema for the settlement feed (Paginated over Settlement). */
const SettlementPage = Paginated(Settlement);
export type SettlementPageT = z.infer<typeof SettlementPage>;

/** Extract the opaque `cursor` token from a DRF cursor-pagination `next` URL (structural, not money). */
function cursorFromNextUrl(next: string | null): string | undefined {
  if (!next) return undefined;
  try {
    return new URL(next, "http://local").searchParams.get("cursor") ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * GET /api/settlements/?trip=:id — the trip's recorded payments (cursor feed, active+disabled).
 *
 * FE-FEATURES-REST-1: the settlement feed is cursor-paginated (page_size=50), so this DRAINS every
 * page (follows `next`) before returning — otherwise a trip with >50 settlements would silently lose
 * the older ones from History and its day grouping, and «Это вся история поездки» would lie. The
 * server now ALSO applies the ?trip= filter (SettlementViewSet.get_queryset), but the client-side
 * `.filter()` stays as a cheap belt-and-braces guard (membership scope is the real IDOR boundary).
 */
export async function listSettlements(tripId: number): Promise<SettlementPageT> {
  let page = SettlementPage.parse(
    (await api.get("/settlements/", { params: { trip: tripId } })).data,
  );
  const all: SettlementT[] = [...page.results];
  let cursor = cursorFromNextUrl(page.next);
  while (cursor) {
    page = SettlementPage.parse(
      (await api.get("/settlements/", { params: { trip: tripId, cursor } })).data,
    );
    all.push(...page.results);
    cursor = cursorFromNextUrl(page.next);
  }
  return { ...page, next: null, results: all.filter((s) => s.trip === tripId) };
}

/** The real settlement write body. `date` is REQUIRED; the design's annotation field does not exist. */
export interface SettlementWriteBody {
  trip: number;
  from_payer: number;
  to_payer: number;
  amount: string; // money = string
  date: string; // YYYY-MM-DD (required)
}

/**
 * POST /api/settlements/ — record a payment (same-trip + from_payer != to_payer, server-enforced).
 *
 * `idempotencyKey` is OPTIONAL and, when given, travels as the `Idempotency-Key` header — the same
 * header the composite expense create already uses (expenses.ts:145). A transfer has no natural
 * uniqueness (two identical payments between the same pair on the same day are legitimate), so
 * without a key nothing downstream can tell a retry of one unanswered POST from a second real
 * payment, and a retry writes a second amount into the ledger.
 *
 * The STABILITY CONTRACT is the caller's, exactly as in lib/idempotency: one key per submit
 * ATTEMPT, re-used across retries of that attempt, freshly minted once the payload changes or the
 * write succeeds. SettlePage holds it in a ref keyed by the payload.
 *
 * Sending it is safe against a server that does not read it yet: an unknown request header is
 * ignored by DRF, the POST behaves exactly as before, and the only thing lost is the dedupe.
 */
export async function createSettlement(
  body: SettlementWriteBody,
  idempotencyKey?: string,
): Promise<SettlementT> {
  const res = await api.post(
    "/settlements/",
    body,
    idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : undefined,
  );
  return Settlement.parse(res.data);
}

/**
 * POST /api/settlements/:id/restore/ — restore a soft-deleted settlement (re-opens its edge).
 * `reason` is REQUIRED: restore is an accountable enable (ACCOUNTS-AUDIT-COMMON-2), so a blank
 * reason 400s server-side; restoring an active row 409s NOT_DISABLED.
 */
export async function restoreSettlement(id: number, reason: string): Promise<SettlementT> {
  const res = await api.post(`/settlements/${id}/restore/`, { reason });
  return Settlement.parse(res.data);
}

/**
 * DELETE /api/settlements/:id/ — soft-delete a wrongly recorded transfer (UX-06).
 *
 * The endpoint has always existed (SettlementViewSet routes `delete` to the audited soft-delete);
 * the SPA simply never called it, so a transfer typed as «60» when it was «50» silently skewed the
 * balances for the rest of the trip with no in-app recovery. `reason` is REQUIRED — a blank one
 * 400s REASON_REQUIRED server-side, and the row lands in the append-only audit log with the actor.
 * Reversible: restoreSettlement re-opens it.
 */
export async function deleteSettlement(id: number, reason: string): Promise<void> {
  await api.delete(`/settlements/${id}/`, { data: { reason } });
}
