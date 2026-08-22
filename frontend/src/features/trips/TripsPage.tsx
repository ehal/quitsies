// TripsPage.tsx — the trip list (route /trips). Lists every trip the viewer belongs to and offers
// the single primary action «Создать поездку» (/trips/new). This screen is OUTSIDE a specific trip
// context, so it uses the AppShell `rootless` variant (wordmark header, NO trip-switch chevron /
// settings cog — trips.md "rootless shell"). Tapping a card enters that trip (its balances home).
//
// Render lifecycle is driven by the `['trips']` TanStack Query — the four branches are VISUALLY
// DISTINCT (shared error/state pattern):
//   isLoading           → skeleton cards (aria-busy) — shimmer placeholders, not centered art
//   success && empty    → EmptyState («Пока нет поездок» + CTA «Создать поездку» → /trips/new)
//   success && rows     → a grid of <TripCard> (+ a "+ Создать поездку" affordance)
//   isError             → branch on the mapped UiError kind: 403 → no-access Banner (no retry);
//                         5xx/network → retryable Banner («Не удалось загрузить поездки» + Повторить);
//                         401 → the axios interceptor refresh-then-redirects to /login globally (we
//                         render a calm session line as a non-flashing fallback).
//
// The trip list is membership-scoped server-side (a non-member simply gets [] — IDOR is server-
// owned, T-05-20). The SPA renders only what the API returns and never guesses ids. No money is
// rendered here (the per-card net chip the mockup shows has no backend field — see TripCard).

import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { listTrips } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import { toUiError } from "../../lib/errors";
import { useSession } from "../../app/SessionProvider";
import { useLogout } from "../../lib/useLogout";
import {
  AppShell,
  Banner,
  Button,
  EmptyState,
  EMPTY_NO_TRIPS,
  Icon,
  Skeleton,
} from "../../components";
import { TripCard } from "./TripCard";
import styles from "./TripsPage.module.css";

const CREATE_ROUTE = "/trips/new";

/** A single loading skeleton card mirroring the TripCard shape (name lines + a tag block). */
function TripCardSkeleton() {
  return (
    <div className={`card card-pad ${styles.skCard}`}>
      <div className="sk-top">
        <div style={{ flex: 1 }}>
          <Skeleton className="sk-line" width="62%" height={16} />
          <div style={{ marginTop: 10 }}>
            <Skeleton className="sk-line" width="42%" />
          </div>
        </div>
        <Skeleton width={84} height={28} radius="var(--r-sm)" />
      </div>
    </div>
  );
}

export function TripsPage() {
  const navigate = useNavigate();
  const { user } = useSession();
  const signOut = useLogout();

  const query = useQuery({
    queryKey: queryKeys.trips(),
    queryFn: listTrips,
  });

  const goCreate = () => navigate(CREATE_ROUTE);
  // Drives the desktop page-head action below: the empty state owns the CTA when there is nothing
  // to list, so the head must not add a second one.
  const hasTrips = (query.data?.length ?? 0) > 0;

  return (
    <AppShell
      variant="rootless"
      active="trips"
      title="Мои поездки"
      subtitle="Все ваши поездки"
      // Desktop only: the full-width button below is hidden at >=1024 (a full-width primary
      // across a 1000px column is a wall), and until now nothing replaced it — the desktop trip
      // list had no way to create a trip at all once it had one.
      //
      // ONLY when there are trips. The empty state's own CTA is the screen's single call to
      // action at every width, and a second identical primary 100px above it would just make a
      // first-time visitor pick between two buttons that do the same thing.
      titleAction={
        hasTrips ? (
          <Button variant="primary" onClick={goCreate}>
            <Icon name="add" size={18} /> Создать поездку
          </Button>
        ) : undefined
      }
      // Ф4 — the profile's entry point. `accountHref` is what puts the 32px avatar at the right
      // of the header and turns the desktop rail's identity chip into a link; the name now comes
      // from the account rather than the placeholder string this screen used to hardcode.
      accountName={user?.display_name || undefined}
      accountEmail={user?.email}
      accountPhotoUrl={user?.photo_url ?? null}
      accountHref="/profile"
      onLogout={signOut.run}
    >
      {/* mobile head (display title); desktop uses the AppShell page-head above.
          Ф1: the «Trip Budget Planner» kicker above the title is gone. The header right above it
          now carries the sign and the word «Quitsies», and the brand name twice in 40 vertical
          pixels is not branding, it is a stutter. */}
      <div className={styles.tripsHead}>
        <h1 className="t-display">Мои&nbsp;поездки</h1>
      </div>

      <main>
        {query.isLoading ? (
          <section aria-busy="true" data-state="loading">
            <div className={styles.tripGrid}>
              <TripCardSkeleton />
              <TripCardSkeleton />
              <TripCardSkeleton />
            </div>
          </section>
        ) : query.isError ? (
          <TripsError error={query.error} onRetry={() => query.refetch()} />
        ) : query.data && query.data.length > 0 ? (
          <section data-state="normal">
            {/* Full width, directly under the list heading (fix 10). It used to be a small
                right-aligned button floating above the grid — the screen's only action, parked in
                the corner a thumb reaches last on a phone held in one hand. */}
            <div className={styles.normalActions}>
              <Button variant="primary" block onClick={goCreate}>
                <Icon name="add" size={18} /> Создать поездку
              </Button>
            </div>
            <div className={styles.tripGrid}>
              {query.data.map((trip) => (
                <TripCard key={trip.id} trip={trip} />
              ))}
            </div>
          </section>
        ) : (
          <section data-state="empty" className={styles.stateWrap}>
            <EmptyState
              title={EMPTY_NO_TRIPS.title}
              action={
                <Button variant="primary" onClick={goCreate}>
                  <Icon name="add" size={18} /> {EMPTY_NO_TRIPS.cta}
                </Button>
              }
            >
              {EMPTY_NO_TRIPS.body}
            </EmptyState>
          </section>
        )}
      </main>
    </AppShell>
  );
}

// --------------------------------------------------------------------------- //
// Error branch — distinguish a forbidden (no retry) from a retryable failure.  //
// --------------------------------------------------------------------------- //
function TripsError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const ui = toUiError(error);

  if (ui.kind === "forbidden") {
    return (
      <section data-state="error" className={styles.stateWrap}>
        <Banner kind="error" title="Нет доступа">
          У вас нет доступа к этой поездке
        </Banner>
      </section>
    );
  }

  if (ui.kind === "unauthorized") {
    // The axios interceptor refresh-then-redirects to /login globally; render a calm line.
    return (
      <section data-state="error" className={styles.stateWrap}>
        <Banner kind="info">Сессия истекла. Перенаправляем на вход…</Banner>
      </section>
    );
  }

  // 5xx / network → retryable.
  return (
    <section data-state="error" className={styles.stateWrap}>
      <Banner kind="error" title="Не удалось загрузить поездки">
        Сервер не ответил. Проверьте соединение и попробуйте ещё раз.
      </Banner>
      <div style={{ paddingTop: "var(--sp-6)" }}>
        <Button variant="secondary" block onClick={onRetry}>
          Повторить
        </Button>
      </div>
    </section>
  );
}

export default TripsPage;
