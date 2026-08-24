// trips.ts — typed wrappers for trips, persons, guided setup, balances and reports.
//
// Real routes (backend/apps/{trips,expenses}/urls.py, verified):
//   GET  /api/trips/                 -> {next,previous,results:Trip[]}   (membership-scoped; non-member => results:[])
//   GET  /api/trips/:id/             -> Trip
//   POST /api/trips/setup/           {name,currency,participants:[{display_name,settled_by_index?}]}
//                                    -> 201 {trip, persons, categories}  (TripSetupResult)
//   GET  /api/persons/?trip=:id      -> {next,previous,results:Person[]}
//   GET  /api/categories/?trip=:id   -> Category[]   (Plan 06-03 — EXP-01/EXP-03; incl. tombstones)
//   POST /api/categories/            {trip,name,supports_alcohol,kind?}   -> 201 Category (UX-10/Ф6)
//   PATCH /api/categories/:id/       {name?,supports_alcohol?,kind?}      -> 200 Category (UX-10/Ф6)
//   DELETE /api/categories/:id/      body {reason}                  -> 204 soft-delete   (UX-10)
//   POST /api/persons/               {trip,display_name,settled_by?} -> 201 Person       (UX-05)
//   PATCH /api/persons/:id/          {display_name?,settled_by?}     -> 200 Person       (UX-05)
//   DELETE /api/persons/:id/         body {reason}                   -> 204 soft-delete  (UX-05)
//   PATCH /api/trips/:id/            {name?}                         -> 200 Trip         (UX-05)
//   GET  /api/trips/:id/balances/    -> {per_payer, edges}
//   GET  /api/trips/:id/reports/     -> {by_category, by_payer}
//   GET  /api/trips/:id/reminders/   -> {bookings, outstanding_total, pins}                (Ф6)
//
// SCALE-PAGINATION: /trips/ and /persons/ ARE now paginated (page_size 50, TripListPagination) —
// they return a {next,previous,results} envelope, parsed via the shared Paginated() helper and
// reduced back to TripT[]/PersonT[] for callers (the public return type is unchanged). /categories/
// stays a PLAIN array (NOT paginated; the cursor pagination is expenses/settlements-only). Every
// response is zod-parsed at the boundary. `settled_by_index` is an INDEX into the participants
// array, not a person id.

import { api } from "./client";
import {
  Balances,
  Category,
  CategoryList,
  Paginated,
  Person,
  Reminders,
  Reports,
  Trip,
  TripSetupResult,
} from "./dto";
import type {
  BalancesT,
  CategoryKindT,
  CategoryT,
  PersonT,
  RemindersT,
  ReportsT,
  TripSetupResultT,
  TripT,
} from "./dto";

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
 * GET /api/categories/?trip=:id — the trip's categories (Plan 06-03 / UX-10). A PLAIN array (NOT a
 * cursor page). Membership-scoped server-side: a non-member / missing / foreign trip returns [].
 *
 * Includes TOMBSTONED categories (`status: "disabled"`). That is deliberate: an expense filed last
 * week under a category the trip has since removed still has to render its NAME in history, on the
 * detail card and in reports — an active-only list would degrade all three to «#id». Callers that
 * offer a CHOICE (the add-expense picker) must filter to `status === "active"`; callers that
 * RESOLVE a name (history, detail) must not.
 */
export async function listCategories(tripId: number): Promise<CategoryT[]> {
  const res = await api.get("/categories/", { params: { trip: tripId } });
  return CategoryList.parse(res.data);
}

/** The active-only subset of a fetched category list — what a picker may offer. */
export function selectableCategories(categories: CategoryT[] | undefined): CategoryT[] {
  return (categories ?? []).filter((c) => c.status === "active");
}

/**
 * POST /api/categories/ — add a category to a trip (UX-10). `trip` travels in the BODY and is
 * resolved server-side through the caller's memberships, so a foreign trip 404s rather than
 * creating anything.
 *
 * `supports_alcohol` is a real semantic choice, not a label: it is the ONE category field the
 * splitting engine reads (it becomes `is_food`), and it decides whether a bill in this category may
 * carry an alcohol sub-split at all. It can be turned ON at any time but NOT off once expenses
 * exist (the server answers CATEGORY_ALCOHOL_LOCKED).
 *
 * `kind` (Ф6) is the second such choice, on the OTHER axis: it decides which entry shape the form
 * offers — a plain bill, a booking with a prepayment, or a stay that adds dates, an address and a
 * refundable deposit. It travels here for the same reason the server accepts it on create: a trip
 * that files its villa under «Апартаменты Наксос» must be able to say that it is a stay. Omitting
 * it is NOT harmless — DRF ignores what the body does not carry, so the row takes the model default
 * `plain` and the whole booking block becomes unreachable for that category. Optional only so the
 * common «просто ещё одна категория» call stays a two-field call.
 */
export async function createCategory(payload: {
  trip: number;
  name: string;
  supports_alcohol: boolean;
  kind?: CategoryKindT;
}): Promise<CategoryT> {
  const res = await api.post("/categories/", payload);
  return Category.parse(res.data);
}

/**
 * PATCH /api/categories/:id/ — rename a category, flip its alcohol gate, or change its entry
 * shape (UX-10 + Ф6). Omitted fields are left alone. A duplicate name answers CATEGORY_NAME_TAKEN.
 *
 * `kind` is the one route back for a category that was created plain — without it a trip that
 * invented «Вилла Ханья» before Ф6 could never turn it into a stay. PROMOTING is always safe;
 * DEMOTING one that already carries bookings is refused by the server (CATEGORY_KIND_LOCKED),
 * because their price, dates and deposit would stop being offered by the form.
 */
export async function updateCategory(
  categoryId: number,
  patch: { name?: string; supports_alcohol?: boolean; kind?: CategoryKindT },
): Promise<CategoryT> {
  const res = await api.patch(`/categories/${categoryId}/`, patch);
  return Category.parse(res.data);
}

/**
 * DELETE /api/categories/:id/ — the audited SOFT-delete (UX-10). `reason` is REQUIRED and travels
 * in the body; a blank one 400s (REASON_REQUIRED). Existing expenses keep pointing at the
 * tombstone — which is why the list still returns it — but nothing new can be filed under it, and
 * a trip's last active category cannot be removed (CATEGORY_LAST_ACTIVE).
 */
export async function deleteCategory(categoryId: number, reason: string): Promise<void> {
  await api.delete(`/categories/${categoryId}/`, { data: { reason } });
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


// --------------------------------------------------------------------------- #
// Roster + trip settings writes (UX-05). The create-trip wizard promises "можно поменять позже в
// настройках" and until now there was no later: a mistyped name was permanent, a seventh person
// who joined the trip could not be added, and a wrong «кто за кого платит» could not be corrected.
// --------------------------------------------------------------------------- #

/**
 * POST /api/persons/ — add a participant to an existing trip (UX-05). `trip` travels in the BODY
 * and is membership-resolved server-side (a foreign trip 404s before any insert).
 *
 * `settled_by` is the payer overlay: `null` means the person settles for themselves, an id means
 * their share rolls up onto that person. The overlay is SINGLE-LEVEL — the named payer must itself
 * be self-settling, or the server answers OVERLAY_INVALID.
 *
 * Adding someone mid-trip does NOT touch history: every expense froze its own overlay snapshot at
 * write time (CC-23), and a new person appears in no earlier expense's participation set.
 */
export async function createPerson(payload: {
  trip: number;
  display_name: string;
  settled_by?: number | null;
}): Promise<PersonT> {
  const res = await api.post("/persons/", payload);
  return Person.parse(res.data);
}

/**
 * PATCH /api/persons/:id/ — rename a participant and/or re-point their payer overlay (UX-05).
 *
 * A rename is purely cosmetic — the ledger keys on the person id, so every past expense follows the
 * new name. Re-pointing `settled_by` changes only FUTURE expenses: past ones replay their frozen
 * snapshot, which is exactly the CC-23 guarantee that makes this safe to offer at all.
 */
export async function updatePerson(
  personId: number,
  patch: { display_name?: string; settled_by?: number | null },
): Promise<PersonT> {
  const res = await api.patch(`/persons/${personId}/`, patch);
  return Person.parse(res.data);
}

/**
 * DELETE /api/persons/:id/ — the audited SOFT-delete of a participant (UX-05). `reason` is REQUIRED
 * (a blank one 400s). A payer who still has dependents is refused (PAYER_HAS_DEPENDENTS): removing
 * them would leave money rolling onto a person the roster can no longer name.
 */
export async function deletePerson(personId: number, reason: string): Promise<void> {
  await api.delete(`/persons/${personId}/`, { data: { reason } });
}

/** PATCH /api/trips/:id/ — rename the trip (UX-05). `currency` is deliberately not offered: it is
 * the scale every stored amount was split on, so changing it after the fact would silently
 * reinterpret the whole ledger. */
export async function renameTrip(tripId: number, name: string): Promise<TripT> {
  const res = await api.patch(`/trips/${tripId}/`, { name });
  return Trip.parse(res.data);
}

/**
 * GET /api/trips/:id/reminders/ — Ф6. What the balances screen must say that is not a balance:
 * bookings still waiting for their remainder (soonest deadline first) and pinned messages whose
 * day has come.
 *
 * A SEPARATE call from `getBalances` on purpose — the balances payload is embedded in every write
 * response, and a banner that is one render stale costs nothing while a heavier write path costs
 * every user every time. It also means a failed reminders fetch hides one banner instead of
 * blanking the screen that answers «кто кому должен».
 */
export async function getReminders(tripId: number): Promise<RemindersT> {
  const res = await api.get(`/trips/${tripId}/reminders/`);
  return Reminders.parse(res.data);
}
