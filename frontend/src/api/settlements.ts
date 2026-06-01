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

/** GET /api/settlements/?trip=:id — the trip's recorded payments (cursor feed, active+disabled). */
export async function listSettlements(tripId: number): Promise<SettlementPageT> {
  const res = await api.get("/settlements/", { params: { trip: tripId } });
  const page = SettlementPage.parse(res.data);
  // Defensive trip-scoping (see listPersons): the settlements feed ignores the ?trip= filter
  // server-side, so drop any rows that belong to another of the viewer's trips.
  return { ...page, results: page.results.filter((s) => s.trip === tripId) };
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

/** POST /api/settlements/:id/restore/ — restore a soft-deleted settlement (re-opens its edge). */
export async function restoreSettlement(id: number): Promise<SettlementT> {
  const res = await api.post(`/settlements/${id}/restore/`);
  return Settlement.parse(res.data);
}
