// trips.ts — typed wrappers for trips, persons, guided setup, balances and reports.
//
// Real routes (backend/apps/{trips,expenses}/urls.py, verified):
//   GET  /api/trips/                 -> Trip[]            (membership-scoped; non-member => [])
//   GET  /api/trips/:id/             -> Trip
//   POST /api/trips/setup/           {name,currency,participants:[{display_name,settled_by_index?}]}
//                                    -> 201 {trip, persons, categories}  (TripSetupResult)
//   GET  /api/persons/?trip=:id      -> Person[]
//   GET  /api/categories/?trip=:id   -> Category[]   (read-only; Plan 06-03 — EXP-01/EXP-03)
//   GET  /api/trips/:id/balances/    -> {per_payer, edges}
//   GET  /api/trips/:id/reports/     -> {by_category, by_payer}
//
// /trips/, /persons/ and /categories/ are NOT paginated (no DEFAULT_PAGINATION_CLASS; the cursor
// pagination is expenses/settlements-only) — they return plain arrays. Every response is zod-parsed
// at the boundary. `settled_by_index` is an INDEX into the participants array, not a person id.

import { z } from "zod";

import { api } from "./client";
import { Balances, CategoryList, Person, Reports, Trip, TripSetupResult } from "./dto";
import type { BalancesT, CategoryT, PersonT, ReportsT, TripSetupResultT, TripT } from "./dto";

const TripList = z.array(Trip);
const PersonList = z.array(Person);

/** GET /api/trips/ — the viewer's trips (membership-scoped server-side; non-member sees []). */
export async function listTrips(): Promise<TripT[]> {
  const res = await api.get("/trips/");
  return TripList.parse(res.data);
}

/** GET /api/trips/:id/ — one trip (404 for a non-member; the SPA renders that honestly). */
export async function getTrip(id: number): Promise<TripT> {
  const res = await api.get(`/trips/${id}/`);
  return Trip.parse(res.data);
}

/** A guided-setup participant: a managed (login-less) person + an optional payer-overlay index. */
export interface SetupParticipant {
  display_name: string;
  /** Index into the participants array of the person who settles for this one (null/omitted = self). */
  settled_by_index?: number;
}

/**
 * POST /api/trips/setup/ — the guided, two-pass atomic build (trip + persons + payer overlay +
 * default categories). Returns the reduced {trip, persons, categories} body (NOT full Trip/Person
 * rows — see TripSetupResult). A chained/cross-trip overlay 400s and rolls the whole setup back.
 */
export async function setupTrip(payload: {
  name: string;
  currency: string;
  participants: SetupParticipant[];
}): Promise<TripSetupResultT> {
  const res = await api.post("/trips/setup/", payload);
  return TripSetupResult.parse(res.data);
}

/** GET /api/persons/?trip=:id — the trip's participants (payer nodes have settled_by === null). */
export async function listPersons(tripId: number): Promise<PersonT[]> {
  const res = await api.get("/persons/", { params: { trip: tripId } });
  // Defensive trip-scoping: the /persons/ endpoint is membership-scoped but does NOT honor the
  // ?trip= query filter server-side, so it can return persons from ALL the viewer's trips. Filter
  // to THIS trip so the rail participant count, balances/settle pickers and the add-expense
  // participant chips never bleed across trips (a person always carries its own trip id).
  return PersonList.parse(res.data).filter((p) => p.trip === tripId);
}

/**
 * GET /api/categories/?trip=:id — the trip's categories {id,name,supports_alcohol} (Plan 06-03).
 * A PLAIN array (NOT a cursor page). Membership-scoped server-side: a non-member / missing / foreign
 * trip returns []. The REAL per-trip category ids — so the add-expense form files under the correct
 * category for ANY trip (fixes the latent multi-trip 400) and detail/history render the real name.
 */
export async function listCategories(tripId: number): Promise<CategoryT[]> {
  const res = await api.get("/categories/", { params: { trip: tripId } });
  return CategoryList.parse(res.data);
}

/** GET /api/trips/:id/balances/ — recomputed-on-read net positions + pairwise edges. */
export async function getBalances(tripId: number): Promise<BalancesT> {
  const res = await api.get(`/trips/${tripId}/balances/`);
  return Balances.parse(res.data);
}

/** GET /api/trips/:id/reports/ — spend by category and by payer (ACTIVE ledger only). */
export async function getReports(tripId: number): Promise<ReportsT> {
  const res = await api.get(`/trips/${tripId}/reports/`);
  return Reports.parse(res.data);
}
