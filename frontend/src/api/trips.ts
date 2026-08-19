// trips.ts — typed wrappers for trips, persons, guided setup, balances and reports.
//
// Real routes (backend/apps/{trips,expenses}/urls.py, verified):
//   GET  /api/trips/                 -> {next,previous,results:Trip[]}   (membership-scoped; non-member => results:[])
//   GET  /api/trips/:id/             -> Trip
//   POST /api/trips/setup/           {name,currency,participants:[{display_name,settled_by_index?}]}
//                                    -> 201 {trip, persons, categories}  (TripSetupResult)
//   GET  /api/persons/?trip=:id      -> {next,previous,results:Person[]}
//   GET  /api/categories/?trip=:id   -> Category[]   (read-only; Plan 06-03 — EXP-01/EXP-03)
//   GET  /api/trips/:id/balances/    -> {per_payer, edges}
//   GET  /api/trips/:id/reports/     -> {by_category, by_payer}
//
// SCALE-PAGINATION: /trips/ and /persons/ ARE now paginated (page_size 50, TripListPagination) —
// they return a {next,previous,results} envelope, parsed via the shared Paginated() helper and
// reduced back to TripT[]/PersonT[] for callers (the public return type is unchanged). /categories/
// stays a PLAIN array (NOT paginated; the cursor pagination is expenses/settlements-only). Every
// response is zod-parsed at the boundary. `settled_by_index` is an INDEX into the participants
// array, not a person id.

import { api } from "./client";
import { Balances, CategoryList, Paginated, Person, Reports, Trip, TripSetupResult } from "./dto";
import type { BalancesT, CategoryT, PersonT, ReportsT, TripSetupResultT, TripT } from "./dto";

const TripPage = Paginated(Trip);
const PersonPage = Paginated(Person);

/** GET /api/trips/ — the viewer's trips (membership-scoped server-side; non-member sees []). */
export async function listTrips(): Promise<TripT[]> {
  const res = await api.get("/trips/");
  // Parse the {next,previous,results} page and hand callers the row array (TripsPage is unchanged).
  return TripPage.parse(res.data).results;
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
  // SCALE-PAGINATION: parse the {next,previous,results} envelope. v1 fetches the FIRST page only —
  // page_size 50 comfortably covers any real trip roster (a 6-person Greek trip, up to a few dozen).
  // This does NOT silently truncate a larger roster: the backend paginator exposes page_size_query_param
  // (max_page_size 200), so a future drain is a one-line change — pass `{ params: { trip: tripId,
  // page_size: 200 } }` here, or page through `.next` — without touching the server.
  const page = PersonPage.parse(res.data);
  // Defensive trip-scoping: the /persons/ endpoint is membership-scoped AND now also applies the
  // additive ?trip= narrowing server-side (PersonViewSet.get_queryset); the client-side .filter()
  // below is a cheap belt-and-braces guard, not load-bearing — membership scope is the IDOR boundary.
  return page.results.filter((p) => p.trip === tripId);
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

/**
 * POST /api/persons/:id/claim/ — "this participant is me" (MEMBER-02).
 *
 * The ONLY route that sets Person.user, and it can only ever attach the CALLING account —
 * `user` is read-only on the Person serializer precisely so nobody can name someone else's
 * account as a participant of their trip. Returns the updated Person.
 *
 * This is what makes the personal-balance hero render at all: BalancesPage resolves the viewer
 * as `persons.find(p => p.user === userId)`, and guided setup creates every Person unlinked, so
 * before this endpoint that lookup could never match.
 */
export async function claimPerson(personId: number): Promise<PersonT> {
  const res = await api.post(`/persons/${personId}/claim/`);
  return Person.parse(res.data);
}
