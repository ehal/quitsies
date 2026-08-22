// ActiveTripProvider.tsx — the active-trip context for the whole authed trip subtree
// (/trips/:tripId/*). It reads the :tripId route param, fetches the trip + its persons via the
// canonical query keys, and exposes the trip-scoped facts every screen needs:
//
//   trip       — the Trip DTO {id,name,currency,status,created_at}
//   persons    — the Person[] (each has settled_by; null = a payer node)
//   currency   — trip.currency (ISO-4217)
//   minorUnits — deriveMinorUnits(trip.currency)  (data-driven; EUR→2, JPY→0 — NEVER hardcoded)
//   payerNodes — persons.filter(p => p.settled_by === null)  (the settle-up subjects, CC-21)
//
// PRESENTATION ONLY. minorUnits feeds <Money> formatting; payerNodes feeds the balances/settle
// pickers. There is NO money math here (CLAUDE.md) — splitting/netting/roll-up is server-side.
//
// A trip SWITCH navigates back to /trips (the rail trip-card / mobile header invokes switchTrip);
// AppShell already links its trip-switch control to /trips, so this is the programmatic complement.

import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { getTrip, listPersons } from "../api/trips";
import { queryKeys } from "../api/queryKeys";
import { deriveMinorUnits } from "../lib/money";
import { AvatarPhotoProvider, useAvatarPhotoMap } from "../components/AvatarPhotos";
import type { PersonT, TripT } from "../api/dto";

export interface ActiveTripValue {
  /** The active trip id (parsed from the :tripId route param). */
  tripId: number;
  /** The trip DTO once loaded, else null (loading / error). */
  trip: TripT | null;
  /** The trip's persons (payer nodes + dependents), or [] until loaded. */
  persons: PersonT[];
  /** The trip currency code (from the trip DTO), or "" until loaded. */
  currency: string;
  /** Minor units derived from the currency (data-driven via Intl). Defaults to 2 pre-load. */
  minorUnits: number;
  /** Payer nodes — persons whose settled_by === null (the people who actually owe/are owed). */
  payerNodes: PersonT[];
  /** True while either the trip or persons query is in flight. */
  isLoading: boolean;
  /**
   * True when the trip context itself failed to load (Ф0 fix 1). Screens gate their success render
   * on `currency`, which only ever arrives from the trip query — so when THAT query 500s while the
   * screen's own query succeeds, the page used to sit on its skeleton forever with no way out. A
   * screen that cannot say whose money it is showing must say so, not spin.
   */
  isError: boolean;
  /** The trip/persons query error (whichever failed first), for mapping to a UiError kind. */
  error: unknown;
  /** Re-run the trip + persons queries (the «Повторить» action on a trip-context failure). */
  retry: () => void;
  /** Whether a trip/persons refetch is currently in flight (disables the retry control). */
  isRetrying: boolean;
  /** Switch trips — navigates back to the trip list. */
  switchTrip: () => void;
}

const ActiveTripContext = createContext<ActiveTripValue | null>(null);

/** One frozen array for the pre-load state. A fresh `[]` each render would make the context value
 *  (and the Ф4 photo map derived from it) new on every render for no reason. */
const EMPTY_PERSONS: PersonT[] = [];

/**
 * Mounts at the trip-context layout route. Requires a numeric :tripId param; a non-numeric param
 * yields NaN, which the queries treat as a disabled fetch (the layout route only matches under
 * ProtectedRoute with a real id, so this is defensive).
 */
export function ActiveTripProvider({ children }: { children: ReactNode }) {
  const { tripId: tripIdParam } = useParams<{ tripId: string }>();
  const navigate = useNavigate();
  const tripId = Number(tripIdParam);
  const enabled = Number.isFinite(tripId);

  const tripQuery = useQuery({
    queryKey: queryKeys.trip(tripId),
    queryFn: () => getTrip(tripId),
    enabled,
  });

  const personsQuery = useQuery({
    queryKey: queryKeys.persons(tripId),
    queryFn: () => listPersons(tripId),
    enabled,
  });

  const trip = tripQuery.data ?? null;
  const persons = personsQuery.data ?? EMPTY_PERSONS;
  const photos = useAvatarPhotoMap(persons);

  const value = useMemo<ActiveTripValue>(() => {
    const currency = trip?.currency ?? "";
    return {
      tripId,
      trip,
      persons,
      currency,
      // Derive minor units from the currency (data-driven). Default 2 until the trip loads.
      minorUnits: currency ? deriveMinorUnits(currency) : 2,
      // Payer nodes: settled_by === null (self-settling). Dependents roll up onto these.
      payerNodes: persons.filter((p) => p.settled_by === null),
      isLoading: tripQuery.isLoading || personsQuery.isLoading,
      isError: tripQuery.isError || personsQuery.isError,
      error: tripQuery.error ?? personsQuery.error,
      retry: () => {
        void tripQuery.refetch();
        void personsQuery.refetch();
      },
      isRetrying: tripQuery.isFetching || personsQuery.isFetching,
      switchTrip: () => navigate("/trips"),
    };
    // The query OBJECTS are new on every render, so the deps list names the individual fields
    // whose change must rebuild the context value (`refetch` is stable, so `retry` need not be).
  }, [
    tripId,
    trip,
    persons,
    tripQuery.isLoading,
    personsQuery.isLoading,
    tripQuery.isError,
    personsQuery.isError,
    tripQuery.error,
    personsQuery.error,
    tripQuery.isFetching,
    personsQuery.isFetching,
    navigate,
  ]);

  // Ф4 — the photo cascade. The roster this provider already fetches IS the id -> photo map, so
  // it is published here and every `<Avatar personId={...}>` in the subtree picks its photo up by
  // the id it was already being passed. That is why Ф4 changed no screen: see AvatarPhotos.tsx.
  return (
    <ActiveTripContext.Provider value={value}>
      <AvatarPhotoProvider photos={photos}>{children}</AvatarPhotoProvider>
    </ActiveTripContext.Provider>
  );
}

/** Read the active trip context. Throws if used outside an ActiveTripProvider. */
export function useActiveTrip(): ActiveTripValue {
  const ctx = useContext(ActiveTripContext);
  if (ctx === null) {
    throw new Error("useActiveTrip must be used within an ActiveTripProvider");
  }
  return ctx;
}
