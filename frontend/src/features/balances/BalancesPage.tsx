// BalancesPage.tsx — the GOLD-standard home (route /trips/:tripId/balances, also the /trips/:tripId
// redirect target). It answers the product's core question — "who owes whom, and how much" — with the
// viewer's signed net (hero), every payer node's signed net, and the netted DIRECTED pairwise edges
// (debtor → creditor). Each edge offers a one-tap shortcut into settle-up. (design/balances.html GOLD)
//
// NO client money math (CLAUDE.md / UI-SPEC §Hard Interaction Contracts). Every amount is a server
// STRING from GET /trips/:id/balances/ (`per_payer[].balance`, `edges[].amount`) rendered via <Money>;
// the SPA never sums, nets, or simplifies. The viewer's hero net is READ from the `per_payer` row that
// matches the viewer's payer node — never recomputed. Names/initials come from the ActiveTrip persons
// (not on the balances payload). The `.demo-band` state switcher in the mockup is review-only — dropped.
//
// Render lifecycle is a pure function of the ['balances', tripId] query (shared error/state pattern):
//   isLoading              → a balances-shaped Skeleton (sk-hero + payer-net + sk-row edges)
//   isError                → branch on the mapped UiError: 403 → no-access (К списку поездок, no retry);
//                            5xx/network → retryable; 401 → the axios interceptor refresh-redirects to
//                            /login globally (we render a calm session line as a non-flashing fallback)
//   success && edges == [] → the CELEBRATED AllSettled (distinct from loading/empty/error)
//   success && edges       → the .dash-2col of BalanceAnswerCard + the directed DebtEdge list

import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { getBalances } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import { toUiError } from "../../lib/errors";
import { participantsWord } from "../../lib/plural";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { useSession } from "../../app/SessionProvider";
import { AppShell, Banner, Button, DebtEdge, ErrorState, Skeleton } from "../../components";
import type { PersonT } from "../../api/dto";
import { AllSettled } from "./AllSettled";
import { BalanceAnswerCard } from "./BalanceAnswerCard";
import type { PayerNet } from "./BalanceAnswerCard";
import styles from "./BalancesPage.module.css";

const TRIPS_ROUTE = "/trips";

/** Build the per-tripId nav href map for AppShell (balances stays active here). */
function tripHrefFor(tripId: number) {
  return (item: "balances" | "history" | "add" | "reports" | "trips"): string => {
    switch (item) {
      case "trips":
        return TRIPS_ROUTE;
      case "add":
        return `/trips/${tripId}/expenses/new`;
      default:
        return `/trips/${tripId}/${item}`;
    }
  };
}

/** Resolve a person id → display name from the trip's persons (fallback to a stable «#id»). */
function nameResolver(persons: PersonT[]): (id: number) => string {
  const byId = new Map(persons.map((p) => [p.id, p.display_name]));
  return (id: number) => byId.get(id) ?? `#${id}`;
}

/**
 * Resolve which payer node the viewer rolls up to: find the viewer's Person (its `user` matches the
 * session user id), then its payer node id (`settled_by` when a dependent, else the person itself if
 * a payer node). Returns null when the viewer is not a participant / not resolvable — the hero is
 * then suppressed (balances.md "Gotchas": no personal hero, trip-wide summary only).
 */
function viewerPayerId(persons: PersonT[], userId: number | undefined): number | null {
  if (userId == null) return null;
  const me = persons.find((p) => p.user === userId);
  if (!me) return null;
  return me.settled_by ?? me.id;
}

export function BalancesPage() {
  const navigate = useNavigate();
  const {
    tripId,
    trip,
    persons,
    currency,
    minorUnits,
    payerNodes,
    isError: tripFailed,
    error: tripError,
    retry: retryTrip,
    isRetrying: tripRetrying,
  } = useActiveTrip();
  const { user } = useSession();

  const query = useQuery({
    queryKey: queryKeys.balances(tripId),
    queryFn: () => getBalances(tripId),
    enabled: Number.isFinite(tripId),
  });

  const tripName = trip?.name;
  const hrefFor = tripHrefFor(tripId);

  // EITHER query failing is a failed screen: the balances numbers are useless without the trip's
  // currency, and a missing currency used to pin the page to its skeleton forever (fix 1).
  const failed = query.isError || tripFailed;

  // The success render needs the trip currency for <Money> formatting; the balances query can
  // resolve BEFORE the trip query, leaving currency "" (Intl would throw "Invalid currency code").
  // Treat "balances loading OR trip currency not yet available" as the single loading reading.
  const showLoading = !failed && (query.isLoading || !currency);

  return (
    <AppShell
      active="balances"
      title="Балансы"
      subtitle={tripName ? `Кто кому должен по поездке ${tripName}` : "Кто кому должен"}
      tripName={tripName}
      currency={currency || undefined}
      tripMeta={currency ? `${currency} · ${persons.length} ${participantsWord(persons.length)}` : undefined}
      accountName="Аккаунт"
      accountEmail={user?.email}
      hrefFor={hrefFor}
      settingsHref={`/trips/${tripId}/settings`}
    >
      {/* MEMBER-02: the personal «Ваш баланс» hero is resolved as persons.find(p => p.user ===
          userId), and guided setup creates every participant unlinked — so for a trip built in
          the app the hero silently never renders and nobody can tell why. Say why, once, with the
          fix one tap away. Suppressed while loading/erroring so it never competes with those. */}
      {!showLoading && !failed && viewerPayerId(persons, user?.id) === null ? (
        <Banner
          kind="info"
          title="Отметьте, кто вы"
          action={
            <Button as="a" href={`/trips/${tripId}/members`} variant="secondary" size="sm">
              Участники
            </Button>
          }
        >
          Приложение пока не знает, кто из участников — вы, поэтому личный итог не показан.
        </Banner>
      ) : null}

      {showLoading ? (
        <BalancesSkeleton />
      ) : failed ? (
        <BalancesError
          error={query.isError ? query.error : tripError}
          onRetry={() => {
            if (query.isError) void query.refetch();
            if (tripFailed) retryTrip();
          }}
          retrying={query.isFetching || tripRetrying}
        />
      ) : query.data && query.data.edges.length === 0 ? (
        // All-settled — a celebrated success, NOT empty and NOT error.
        <AllSettled payers={payerNodes.map((p) => ({ id: p.id, name: p.display_name }))} />
      ) : query.data ? (
        <BalancesNormal
          balances={query.data}
          persons={persons}
          currency={currency}
          minorUnits={minorUnits}
          viewerPayer={viewerPayerId(persons, user?.id)}
          onSettle={(from, to, amt) =>
            navigate(`/trips/${tripId}/settle`, { state: { from, to, amt } })
          }
        />
      ) : null}
    </AppShell>
  );
}

// --------------------------------------------------------------------------- //
// Normal — the answer card (.dash-2col) + the directed edge list.             //
// --------------------------------------------------------------------------- //
function BalancesNormal({
  balances,
  persons,
  currency,
  minorUnits,
  viewerPayer,
  onSettle,
}: {
  balances: { per_payer: { payer: number; balance: string }[]; edges: { debtor: number; creditor: number; amount: string }[] };
  persons: PersonT[];
  currency: string;
  minorUnits: number;
  viewerPayer: number | null;
  onSettle: (from: number, to: number, amt: string) => void;
}) {
  const nameOf = nameResolver(persons);

  // The per-payer grid — server strings, viewer-flagged (READ, never computed).
  const perPayer: PayerNet[] = balances.per_payer.map((row) => ({
    payer: row.payer,
    name: nameOf(row.payer),
    balance: row.balance,
    isViewer: viewerPayer != null && row.payer === viewerPayer,
  }));

  // The viewer's hero row is the per_payer entry matching their payer node (or null → no hero).
  const viewer = viewerPayer != null ? (perPayer.find((p) => p.payer === viewerPayer) ?? null) : null;

  const edgeCount = balances.edges.length;

  return (
    <div className={`dash-2col ${styles.home}`}>
      <BalanceAnswerCard viewer={viewer} perPayer={perPayer} currency={currency} minorUnits={minorUnits} />

      <section>
        <div className="section-label">
          <h2 className="t-heading">Кто кому должен</h2>
          <span className="t-caption">
            {edgeCount} {pluralTransfers(edgeCount)}
          </span>
        </div>

        <div className="card edge-card">
          {balances.edges.map((edge, i) => (
            <DebtEdge
              key={`${edge.debtor}-${edge.creditor}-${i}`}
              debtorName={nameOf(edge.debtor)}
              creditorName={nameOf(edge.creditor)}
              debtorId={edge.debtor}
              creditorId={edge.creditor}
              amount={edge.amount}
              currency={currency}
              minorUnits={minorUnits}
              onSettle={() => onSettle(edge.debtor, edge.creditor, edge.amount)}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

/** Russian plural for "перевод" (1 перевод / 2-4 перевода / 5+ переводов). Display-only. */
function pluralTransfers(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "перевод";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "перевода";
  return "переводов";
}

// --------------------------------------------------------------------------- //
// Loading — a balances-shaped skeleton (same layout, greyed; not empty/error). //
// --------------------------------------------------------------------------- //
function BalancesSkeleton() {
  return (
    <div className="dash-2col" aria-busy="true">
      <div className="card bal-answer">
        <div className="sk-hero">
          <Skeleton width={96} height={11} />
          <Skeleton width={200} height={46} radius={12} />
          <Skeleton width={120} height={13} />
        </div>
        <div className="payer-net">
          {[0, 1, 2].map((i) => (
            <div className="pn" key={i}>
              <Skeleton width={38} height={38} radius="50%" />
              <Skeleton width={44} height={12} />
              <Skeleton width={56} height={14} />
            </div>
          ))}
        </div>
      </div>
      <section>
        <Skeleton width={160} height={18} className="section-label" />
        <div className="card">
          <Skeleton variant="balance-row" rows={3} />
        </div>
      </section>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Error — distinguish forbidden (no retry) / retryable / session-expired.     //
// --------------------------------------------------------------------------- //
function BalancesError({
  error,
  onRetry,
  retrying,
}: {
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
}) {
  const navigate = useNavigate();
  const ui = toUiError(error);

  if (ui.kind === "forbidden") {
    return (
      <div className="page-narrow">
        <ErrorState variant="forbidden" onBack={() => navigate(TRIPS_ROUTE)} />
      </div>
    );
  }

  if (ui.kind === "unauthorized") {
    // The axios interceptor refresh-then-redirects to /login globally; render a calm line.
    return (
      <div className="page-narrow">
        <Banner kind="info">Сессия истекла. Перенаправляем на вход…</Banner>
      </div>
    );
  }

  // 5xx / network → retryable. The copy is the shared ErrorState default: one wording across
  // balances, history and reports, so a failed load reads the same wherever it happens (fix 1).
  return (
    <div className="page-narrow">
      <ErrorState variant="retry" onRetry={onRetry} retrying={retrying} />
    </div>
  );
}

export default BalancesPage;
