// BalancesPage.tsx — the home screen (route /trips/:tripId/balances, also the /trips/:tripId
// redirect target). It answers the product's core question — "who owes whom, and how much" — with
// the viewer's signed net (hero), every wallet's position, and the netted DIRECTED transfers
// (debtor → creditor), each one tap from being recorded as paid. (R05)
//
// NO client money math (CLAUDE.md / UI-SPEC §Hard Interaction Contracts). Every amount is a server
// STRING from GET /trips/:id/balances/ (`per_payer[].balance`, `edges[].amount`) rendered via
// <Money>; the SPA never sums, nets, or simplifies. The viewer's hero net is READ from the
// `per_payer` row matching their payer node — never recomputed. Names come from the ActiveTrip
// persons (they are not on the balances payload).
//
// The render is a pure function of ONE reading (lib/screenState), so two states can never be on
// screen at once:
//   loading → the balances-shaped skeleton, held back 150ms so a warm cache never flashes grey
//   error   → 403 no-access (no retry) / 401 session line / 5xx retryable — never a blank page,
//             because a blank balances screen reads as «долгов нет», the one lie this app cannot tell
//   empty   → nothing has been recorded yet: an invitation to add the first expense
//   data    → the hero + wallets, and either the transfer list or «Все в расчёте»
//
// "Empty" and "all settled" are DIFFERENT readings and come from different facts: an empty
// `per_payer` means the ledger has nothing in it, while a populated `per_payer` with no `edges`
// means everything nets out. Collapsing them would tell a group with unpaid debts that they have
// none, the first time the server hiccups.

import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { getBalances, getReminders } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import { isNotFound, toUiError } from "../../lib/errors";
import { participantsWord, transfersWord } from "../../lib/plural";
import { useScreenState } from "../../lib/screenState";
import { useDelayedFlag } from "../../lib/useDelayedFlag";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { tripHrefFor } from "../../lib/tripNav";
import { useShoppingBadge } from "../shopping/useShoppingBadge";
import { useSession } from "../../app/SessionProvider";
import {
  AppShell,
  Banner,
  Button,
  EmptyArt,
  EmptyState,
  EMPTY_NO_BALANCES,
  ErrorState,
  Icon,
  Skeleton,
} from "../../components";
import type { BalancesT, PersonT } from "../../api/dto";
import { AllSettled } from "./AllSettled";
import { BookingReminders } from "./BookingReminders";
import { BalanceAnswerCard } from "./BalanceAnswerCard";
import type { PayerNet } from "./BalanceAnswerCard";
import { TransferRow } from "./TransferRow";
import styles from "./BalancesPage.module.css";

const TRIPS_ROUTE = "/trips";


/** Resolve a person id → display name from the trip's persons (fallback to a stable «#id»). */
function nameResolver(persons: PersonT[]): (id: number) => string {
  const byId = new Map(persons.map((p) => [p.id, p.display_name]));
  return (id: number) => byId.get(id) ?? `#${id}`;
}

/** Everyone who settles through `payerId`, in trip order. Ids ride along for the duet colours. */
function dependentsOf(persons: PersonT[], payerId: number) {
  return persons
    .filter((p) => p.settled_by === payerId)
    .map((p) => ({ id: p.id, name: p.display_name }));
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

  // Ф6 — the booking-remainder + pinned-reminder banners. A SEPARATE query from the balances on
  // purpose: this screen's job is «кто кому должен», and a reminders fetch that fails (or is slow)
  // must cost one banner, not the answer. Its error is deliberately never read — there is no
  // reading of «мы не смогли загрузить напоминание» that helps anyone.
  const remindersQuery = useQuery({
    queryKey: queryKeys.reminders(tripId),
    queryFn: () => getReminders(tripId),
    enabled: Number.isFinite(tripId),
  });

  const tripName = trip?.name;
  const hrefFor = tripHrefFor(tripId);
  // Ф5 — the «Покупки» nav cell carries the number of unbought rows, and it has to move while
  // someone else is shopping, so it is a query rather than a prop threaded from anywhere.
  const badges = useShoppingBadge(tripId);

  // EITHER query failing is a failed screen: the balances numbers are useless without the trip's
  // currency, and a missing currency used to pin the page to its skeleton forever.
  const { state, error: failure } = useScreenState({
    isError: query.isError || tripFailed,
    isLoading: query.isLoading,
    // <Money> formats through Intl, which THROWS on an empty currency code — so "resolved but
    // currency-less" is still loading.
    ready: Boolean(currency),
    isEmpty: (query.data?.per_payer.length ?? 0) === 0,
    // Latched WITH the reading: react-query nulls `error` the moment a retry refetches a
    // query that holds no data, and toUiError(null) is a retryable — which would flip a 403
    // no-access reading into a «Повторить» button mid-refetch. See useScreenState.
    error: query.isError ? query.error : tripError,
    // The latch is about THIS trip — `/trips/:tripId/*` re-renders without unmounting when
    // the id changes, so without this the previous one's error would outlive it. See useScreenState.
    resetKey: tripId,
  });
  const showSkeleton = useDelayedFlag(state === "loading");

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
      badges={badges}
      settingsHref={`/trips/${tripId}/settings`}
    >
      {/* MEMBER-02: the personal hero is resolved as persons.find(p => p.user === userId), and
          guided setup creates every participant unlinked — so for a trip built in the app the hero
          silently never renders and nobody can tell why. Say why, once, with the fix one tap away.
          Suppressed while loading/erroring so it never competes with those readings. */}
      {state !== "loading" && state !== "error" && viewerPayerId(persons, user?.id) === null ? (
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

      {/* Ф6 — «Невнесённый остаток виден там, где смотрят деньги». Above the ledger, because it
          is a deadline and the ledger is a state; suppressed while the screen is loading or
          failing so it never competes with those readings, exactly like the «Отметьте, кто вы»
          banner above it. */}
      {state !== "loading" && state !== "error" && remindersQuery.data && currency ? (
        <BookingReminders
          reminders={remindersQuery.data}
          tripId={tripId}
          currency={currency}
          minorUnits={minorUnits}
        />
      ) : null}

      {state === "loading" ? (
        showSkeleton ? (
          <BalancesSkeleton />
        ) : null
      ) : state === "error" ? (
        <BalancesError
          error={failure}
          onRetry={() => {
            if (query.isError) void query.refetch();
            if (tripFailed) retryTrip();
          }}
          retrying={query.isFetching || tripRetrying}
        />
      ) : state === "empty" ? (
        <section data-state="empty" className={styles.stateCentered}>
          <EmptyState
            title={EMPTY_NO_BALANCES.title}
            art={
              <EmptyArt>
                <Icon name="balances" />
              </EmptyArt>
            }
            action={
              <Button variant="primary" onClick={() => navigate(hrefFor("add"))}>
                <Icon name="add" size={18} /> {EMPTY_NO_BALANCES.cta}
              </Button>
            }
          >
            {/* NOT `EMPTY_NO_BALANCES.body` («Добавьте ПЕРВЫЙ счёт — балансы посчитаются сами»).
                An empty `per_payer` says the ACTIVE ledger moved no money; it says nothing about
                whether a bill was ever recorded. Two ordinary paths reach this screen with one on
                the books: a bill entered and then deleted (it is in История behind «Восстановить»)
                and a €0.00 comped entry with no participants (domain/split.py CC-55 permits it,
                and it folds to an empty balance map) — in both, Отчёты and История show the bill
                this screen was calling non-existent. The invitation is kept; only the claim about
                the past is dropped, so the sentence is true in every case that reaches it. */}
            Балансы посчитаются сами, как только в поездке появится расход.
          </EmptyState>
        </section>
      ) : query.data ? (
        <BalancesNormal
          balances={query.data}
          persons={persons}
          payerNodes={payerNodes}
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
// Data — the hero + wallets, then the transfers (or «Все в расчёте»).          //
// --------------------------------------------------------------------------- //
function BalancesNormal({
  balances,
  persons,
  payerNodes,
  currency,
  minorUnits,
  viewerPayer,
  onSettle,
}: {
  balances: BalancesT;
  persons: PersonT[];
  payerNodes: PersonT[];
  currency: string;
  minorUnits: number;
  viewerPayer: number | null;
  onSettle: (from: number, to: number, amt: string) => void;
}) {
  const nameOf = nameResolver(persons);

  // THE WALLET SET IS THE UNION OF THE SERVER'S KEYS AND TODAY'S NODES — never the payload alone.
  //
  // `per_payer` is keyed by the wallets the ACTIVE ledger actually moved money on: the server folds
  // `trip.expenses` + `trip.settlements` and reports whatever keys came out. On day one that is a
  // strict SUBSET of the trip's wallets, and the two sets also drift when «Оплата через» changes
  // for someone already in the ledger (a frozen snapshot keeps charging a wallet the roster no
  // longer calls one).
  //
  // Iterating the payload alone drops a person from the screen ENTIRELY — no cell, and, if they
  // are the viewer, no «Ваш итог» either. That is the one reader this screen exists for («должна я
  // или нет?») getting no answer at all on the first evening of the trip, with nothing on screen
  // to explain the silence. A wallet missing from `per_payer` is not a wallet with no answer; the
  // server having folded the whole ledger without naming it IS the answer, and the answer is zero.
  //
  // The zero is a structural fact READ off an absence, not arithmetic: nothing is summed, netted
  // or compared, and the server's own strings are still passed through verbatim wherever it sent
  // one. «Оплата через»-drift (a payer key the roster no longer has) keeps working exactly as
  // before — it comes from the payload and is named «#id» by `nameResolver`. ReportsPage's
  // PersonPanel builds its row set the same way, for the same reason (CC-18/CC-61).
  //
  // The payload's order is preserved (the server sorts by id); wallets it never mentioned are
  // appended in roster order, which on a real payload is the same ascending run.
  const ZERO_BALANCE = "0";
  const serverNet = new Map(balances.per_payer.map((row) => [row.payer, row.balance]));
  const walletIds = [
    ...balances.per_payer.map((row) => row.payer),
    ...payerNodes.map((p) => p.id).filter((id) => !serverNet.has(id)),
  ];

  // The per-payer grid — server strings, viewer-flagged (READ, never computed).
  const perPayer: PayerNet[] = walletIds.map((id) => ({
    payer: id,
    name: nameOf(id),
    dependents: dependentsOf(persons, id),
    balance: serverNet.get(id) ?? ZERO_BALANCE,
    isViewer: viewerPayer != null && id === viewerPayer,
  }));

  // The viewer's hero row is the per_payer entry matching their payer node (or null → no hero).
  const viewer = viewerPayer != null ? (perPayer.find((p) => p.payer === viewerPayer) ?? null) : null;

  const edgeCount = balances.edges.length;

  return (
    <div className={`dash-2col ${styles.home}`}>
      <BalanceAnswerCard
        viewer={viewer}
        perPayer={perPayer}
        headcount={persons.length}
        currency={currency}
        minorUnits={minorUnits}
      />

      <section>
        <div className="sec-head">
          <h2>Кто кому должен</h2>
          {edgeCount > 0 ? (
            <span className="sec-count">
              {edgeCount} {transfersWord(edgeCount)}
            </span>
          ) : null}
        </div>

        {edgeCount === 0 ? (
          // Populated positions with no transfers = everything nets out. A celebrated reading, and
          // deliberately NOT the empty state above (which means "nothing recorded yet").
          <AllSettled payers={payerNodes.map((p) => ({ id: p.id, name: p.display_name }))} />
        ) : (
          <>
            <div className="card list-card transfer-card">
              {balances.edges.map((edge, i) => (
                <TransferRow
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
            {/* Said once under the list, instead of three buttons each repeating it. */}
            <p className={styles.transferHint}>Тап по строке — записать оплату</p>
          </>
        )}
      </section>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Loading — the screen's own geometry, greyed. Not empty, not error.          //
// --------------------------------------------------------------------------- //
function BalancesSkeleton() {
  return (
    <div className="dash-2col" data-state="loading">
      <div className="card bal-answer">
        <Skeleton variant="answer-card" />
      </div>
      <section>
        <div className="sec-head">
          <Skeleton width={160} height={18} />
        </div>
        <div className="card list-card">
          <Skeleton variant="balance-row" rows={1} />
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

  // A 404 IS THE NO-ACCESS READING ON THIS ROUTE — and the only one there is. The trip permission
  // raises Http404 rather than 403 precisely so a stranger cannot learn that a trip exists
  // (backend/apps/common/permissions.py), which makes the `forbidden` kind below unreachable here
  // and made this branch dead code: /trips/999/balances answered an immediate 404 and the screen
  // showed «Не получилось загрузить … [Повторить]» — a retry button for an answer that cannot
  // change. `toUiError` has no "notfound" kind (adding one would re-route eleven call sites,
  // including the offline shopping queue), so the status is read directly, exactly as the expense
  // card and the shopping screens already do. The `forbidden` half stays as the belt-and-braces
  // path for the day some endpoint under this route answers 403 for real.
  //
  // The body is overridden because the two readings are genuinely MERGED: the client cannot tell a
  // deleted trip from someone else's, so it says both rather than picking one. The title stays
  // ERROR_FORBIDDEN's, which four screens share.
  if (ui.kind === "forbidden" || isNotFound(error)) {
    return (
      <div className="page-narrow">
        <ErrorState variant="forbidden" onBack={() => navigate(TRIPS_ROUTE)}>
          Возможно, поездку удалили, или у вас нет к ней доступа — ссылка могла устареть.
        </ErrorState>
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

  // 5xx / network → retryable. The body says the one thing a reader of THIS screen needs to hear:
  // a failed load is not «долгов нет», and nothing they entered is gone.
  return (
    <div className="page-narrow">
      <ErrorState variant="retry" onRetry={onRetry} retrying={retrying}>
        Данные не пришли — это не значит, что долгов нет. Введённое раньше цело.
      </ErrorState>
    </div>
  );
}

export default BalancesPage;
