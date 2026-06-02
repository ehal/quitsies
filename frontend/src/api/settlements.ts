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

/** POST /api/settlements/ — record a payment (same-trip + from_payer != to_payer, server-enforced). */
export async function createSettlement(body: SettlementWriteBody): Promise<SettlementT> {
  const res = await api.post("/settlements/", body);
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
