// ReportsPage.tsx — where the trip's money went (route /trips/:tripId/reports, RPT-01 + RPT-02).
//
// The screen leads with ONE number — «ПОТРАЧЕНО ЗА ПОЕЗДКУ €450.20 · 5 счетов · 6 участников» — and
// then offers two ways to break it down, chosen by a URL-driven segmented control:
//
//   • ПО КАТЕГОРИЯМ (RPT-01): one row per category — glyph, name, amount, a proportion bar, and a
//     caption reading «53% трат · 1 счёт, из них алкоголь €54.00».
//   • ПО ЛЮДЯМ (RPT-02): one row per WALLET — the pair's avatars, «Женя и Галя», the net position
//     as a signed pill, a proportion bar, and «доля группы €159.08» underneath. Dependents are
//     inside the row they belong to rather than a footnote under the table.
//
// WHAT WAS REMOVED, AND WHY: each grouping used to render twice — a bar-chart card beside a table
// card with the same names and the same amounts, the chart carrying the proportion and the table
// carrying the figure. You had to read both to learn one thing. And «По людям» carried a 60-word
// glossary explaining two column headings. One row per thing now carries every fact about it, and
// the glossary is one introductory line, said once.
//
// MONEY: every amount is a server STRING via <Money>. The trip total is the SERVER's `grand_total`
// — added up in Python precisely so the browser does not sum `by_category` for its own headline
// (CLAUDE.md §5). The bar widths and the «53% трат» captions are PRESENTATION ratios (reportScale):
// unitless proportions for a picture and a caption, never currency, never summed. The «чистый
// баланс» pill is the separate balances query's `per_payer[].balance`, joined — never derived.
//
// Tabs are URL-driven (?tab=cat|ppl) via useSearchParams so a panel is deep-linkable and back/
// forward behaves. No refetch on tab switch — both panels read the same two cached queries.

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";

import { getBalances, getReports } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import { isNotFound, toUiError } from "../../lib/errors";
import { billsWord, participantsWord, peopleWord } from "../../lib/plural";
import { useScreenState } from "../../lib/screenState";
import { useDelayedFlag } from "../../lib/useDelayedFlag";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { tripHrefFor } from "../../lib/tripNav";
import { useShoppingBadge } from "../shopping/useShoppingBadge";
import { useSession } from "../../app/SessionProvider";
import {
  AppShell,
  AvatarPair,
  Banner,
  Button,
  CategoryIcon,
  EmptyArt,
  EmptyState,
  EMPTY_NO_REPORTS,
  ErrorState,
  Icon,
  Money,
  Segmented,
  Skeleton,
  Status,
} from "../../components";
import type { MoneyKind } from "../../components";
import type { BalancesT, PersonT, ReportsT } from "../../api/dto";
import { barFraction, maxTotalOf, sharePercent } from "./reportScale";
import { ReportRow } from "./ReportRow";
import styles from "./ReportsPage.module.css";

const TRIPS_ROUTE = "/trips";

/** The two report groupings, selected by the URL `?tab=`. */
type ReportTab = "cat" | "ppl";

const TAB_OPTIONS: { value: ReportTab; label: string }[] = [
  { value: "cat", label: "По категориям" },
  { value: "ppl", label: "По людям" },
];


/**
 * Classify a SIGNED server balance string into its display kind by reading its SIGN (presentation
 * only — this inspects the server-determined sign, it does NOT compute or sum a balance):
 * positive → credit, negative → debit, zero → settled.
 */
function netKind(balance: string): MoneyKind {
  const n = Number(balance);
  if (!Number.isFinite(n) || n === 0) return "settled";
  return n > 0 ? "credit" : "debit";
}

/** The colourblind-safe Russian net label for the pill's accessible name. */
function netLabel(kind: MoneyKind): string {
  if (kind === "credit") return "в плюсе";
  if (kind === "debit") return "в минусе";
  return "в расчёте";
}

/**
 * SELECT the key of the largest positive total (the single `.lead` accent row) — a PRESENTATION
 * flag, found by a numeric size COMPARISON, never a sum. Null when no row is positive.
 */
function leadKeyByMax(rows: { key: number; total: string }[]): number | null {
  let leadKey: number | null = null;
  let leadNum = 0;
  for (const r of rows) {
    const n = Number(r.total);
    if (Number.isFinite(n) && n > 0 && n > leadNum) {
      leadNum = n;
      leadKey = r.key;
    }
  }
  return leadKey;
}

/** True when a money string is zero in any shape. No arithmetic. */
function isZero(value: string): boolean {
  return /^[+-]?0*[.,]?0*$/.test(value.trim());
}

export function ReportsPage() {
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

  // URL-driven tab (?tab=cat|ppl). Default 'cat'. Switching writes the param (deep-linkable).
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab: ReportTab = tabParam === "ppl" ? "ppl" : "cat";
  const setTab = (next: ReportTab) => {
    const params = new URLSearchParams(searchParams);
    params.set("tab", next);
    setSearchParams(params, { replace: true });
  };

  const enabled = Number.isFinite(tripId);

  // The report roll-up: grand_total + by_category + by_payer (ACTIVE ledger only, server-grouped).
  const reportsQuery = useQuery({
    queryKey: queryKeys.reports(tripId),
    queryFn: () => getReports(tripId),
    enabled,
  });

  // The balances query — joined ONLY for the net-position pill (per_payer[].balance).
  const balancesQuery = useQuery({
    queryKey: queryKeys.balances(tripId),
    queryFn: () => getBalances(tripId),
    enabled,
  });

  const reports: ReportsT | undefined = reportsQuery.data;
  const balances: BalancesT | undefined = balancesQuery.data;

  const tripName = trip?.name;
  const hrefFor = tripHrefFor(tripId);
  // Ф5 — the «Покупки» nav cell carries the number of unbought rows, and it has to move while
  // someone else is shopping, so it is a query rather than a prop threaded from anywhere.
  const badges = useShoppingBadge(tripId);

  const { state, error: failure } = useScreenState({
    isError: reportsQuery.isError || tripFailed,
    isLoading: reportsQuery.isLoading || balancesQuery.isLoading,
    // <Money> formats through Intl, which THROWS on an empty currency code.
    ready: Boolean(currency),
    isEmpty:
      (reports?.by_category.length ?? 0) === 0 && (reports?.by_payer.length ?? 0) === 0,
    // Latched WITH the reading: react-query nulls `error` the moment a retry refetches a
    // query that holds no data, and toUiError(null) is a retryable — which would flip a 403
    // no-access reading into a «Повторить» button mid-refetch. See useScreenState.
    error: reportsQuery.isError ? reportsQuery.error : tripError,
    // The latch is about THIS trip — `/trips/:tripId/*` re-renders without unmounting when
    // the id changes, so without this the previous one's error would outlive it. See useScreenState.
    resetKey: tripId,
  });
  const showSkeleton = useDelayedFlag(state === "loading");

  return (
    <AppShell
      active="reports"
      title="Отчёты"
      subtitle={
        tripName ? `Куда ушли деньги по поездке ${tripName}` : "Куда ушли деньги по поездке"
      }
      tripName={tripName}
      currency={currency || undefined}
      tripMeta={currency ? `${currency} · ${persons.length} ${participantsWord(persons.length)}` : undefined}
      accountName="Аккаунт"
      accountEmail={user?.email}
      hrefFor={hrefFor}
      badges={badges}
      settingsHref={`/trips/${tripId}/settings`}
    >
      {/* The net position is a SEPARATE request. When it fails the spend figures still render, so
          the «По людям» rows quietly showed «—» in the Итог column as if the trip were simply
          unresolved — a missing net paired with a real spend figure reads as a fact, not a gap.
          Say it, and offer the retry; the same rule History applies to its settlements feed. */}
      {/* …and only on the tab that shows it: «По категориям» renders no net position at all, so
          announcing a gap there would raise an alert over a report that is entirely intact. */}
      {tab === "ppl" && state !== "loading" && state !== "error" && balancesQuery.isError ? (
        <Banner
          kind="error"
          title="Итог не загрузился"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => balancesQuery.refetch()}
              disabled={balancesQuery.isFetching}
            >
              {balancesQuery.isFetching ? "Обновляю…" : "Повторить"}
            </Button>
          }
        >
          Показано только то, кто сколько потратил. Кто в плюсе, а кто в минусе — пока неизвестно.
        </Banner>
      ) : null}

      {state === "loading" ? (
        showSkeleton ? (
          <ReportsSkeleton />
        ) : null
      ) : state === "error" ? (
        <ReportsError
          error={failure}
          onRetry={() => {
            if (reportsQuery.isError) void reportsQuery.refetch();
            if (tripFailed) retryTrip();
          }}
          retrying={reportsQuery.isFetching || tripRetrying}
          onToBalances={() => navigate(hrefFor("balances"))}
        />
      ) : state === "empty" ? (
        <section data-state="empty" className={styles.stateCentered}>
          <EmptyState
            title={EMPTY_NO_REPORTS.title}
            art={
              <EmptyArt tone="muted">
                <Icon name="reports" />
              </EmptyArt>
            }
            action={
              <Button variant="primary" onClick={() => navigate(hrefFor("add"))}>
                <Icon name="add" size={18} /> {EMPTY_NO_REPORTS.cta}
              </Button>
            }
          >
            {EMPTY_NO_REPORTS.body}
          </EmptyState>
        </section>
      ) : (
        <div className={styles.reportsShell} data-state="normal">
          <TripTotal
            grandTotal={reports?.grand_total}
            expenseCount={reports?.expense_count}
            headcount={persons.length}
            currency={currency}
            minorUnits={minorUnits}
          />

          <div className={styles.segWrap}>
            <Segmented<ReportTab>
              options={TAB_OPTIONS}
              value={tab}
              onChange={setTab}
              aria-label="Группировка отчёта"
              className={styles.fullSeg}
            />
          </div>

          {tab === "cat" ? (
            <CategoryPanel reports={reports!} currency={currency} minorUnits={minorUnits} />
          ) : (
            <PersonPanel
              reports={reports!}
              balances={balances}
              payerNodes={payerNodes}
              persons={persons}
              currency={currency}
              minorUnits={minorUnits}
            />
          )}
        </div>
      )}
    </AppShell>
  );
}

// --------------------------------------------------------------------------- //
// The trip total — the SERVER's grand_total, above the tabs so it holds for     //
// both groupings. This is the report's «Итого»: it is the same number whichever //
// way you slice the rows, so it belongs above the switch, not at the foot of    //
// one of them.                                                                  //
// --------------------------------------------------------------------------- //
function TripTotal({
  grandTotal,
  expenseCount,
  headcount,
  currency,
  minorUnits,
}: {
  grandTotal: string | undefined;
  expenseCount: number | undefined;
  headcount: number;
  currency: string;
  minorUnits: number;
}) {
  // No server total (an older build) → no headline. Summing the rows to invent one is the exact
  // client money math the field was added to prevent, and a wrong total here would be the most
  // visible way to lose trust in the ledger.
  if (!grandTotal) return null;

  return (
    <div className={styles.tripTotal}>
      <div className="t-kicker">Потрачено за поездку</div>
      <Money value={grandTotal} currency={currency} minorUnits={minorUnits} variant="lg" />
      <div className={styles.totalMeta}>
        {typeof expenseCount === "number" ? `${expenseCount} ${billsWord(expenseCount)} · ` : null}
        {headcount} {participantsWord(headcount)}
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// ПО КАТЕГОРИЯМ — one row per category: glyph, name, amount, bar, caption.     //
// --------------------------------------------------------------------------- //
function CategoryPanel({
  reports,
  currency,
  minorUnits,
}: {
  reports: ReportsT;
  currency: string;
  minorUnits: number;
}) {
  const rows = reports.by_category;

  if (rows.length === 0) {
    return (
      <section data-panel="cat" className={styles.panel}>
        <div className="card">
          <EmptyState title="Нет категорий с тратами">
            Здесь появится разбивка по категориям, как только добавите трату.
          </EmptyState>
        </div>
      </section>
    );
  }

  // Presentation flags only: which bar wears the accent (a size COMPARISON, never a sum) and what
  // the bars are scaled against (the single largest total STRING, SELECTED not aggregated).
  const leadCategoryId = leadKeyByMax(rows.map((r) => ({ key: r.category, total: r.total })));
  const max = maxTotalOf(rows);

  return (
    <section data-panel="cat" className={styles.panel}>
      <div className="card list-card">
        {rows.map((r) => {
          const zero = isZero(r.total);
          const pct = sharePercent(r.total, reports.grand_total);
          const isLead = leadCategoryId === r.category;
          return (
            <ReportRow
              key={r.category}
              leading={
                <span className={`glyph-tile sm ${isLead ? "accent" : ""}`} aria-hidden="true">
                  <CategoryIcon name={r.name} size={18} />
                </span>
              }
              label={r.name}
              amount={r.total}
              fraction={barFraction(r.total, max)}
              lead={isLead}
              zero={zero}
              barLabel={
                pct != null
                  ? `${r.name}: ${pct}% трат поездки`
                  : `${r.name}: доля от наибольшей категории`
              }
              caption={<CategoryCaption pct={pct} count={r.count} alcohol={r.alcohol_total} currency={currency} minorUnits={minorUnits} />}
              currency={currency}
              minorUnits={minorUnits}
            />
          );
        })}
      </div>
    </section>
  );
}

/** «53% трат · 1 счёт, из них алкоголь €54.00» — every clause dropped when it has nothing to say. */
function CategoryCaption({
  pct,
  count,
  alcohol,
  currency,
  minorUnits,
}: {
  pct: number | null;
  count: number | undefined;
  alcohol: string | undefined;
  currency: string;
  minorUnits: number;
}) {
  const parts: string[] = [];
  if (pct != null) parts.push(`${pct}% трат`);
  if (typeof count === "number") parts.push(`${count} ${billsWord(count)}`);
  const showAlcohol = alcohol != null && !isZero(alcohol);

  if (parts.length === 0 && !showAlcohol) return null;

  return (
    <>
      {parts.join(" · ")}
      {showAlcohol ? (
        <>
          {parts.length > 0 ? ", " : null}
          из них алкоголь <Money value={alcohol!} currency={currency} minorUnits={minorUnits} />
        </>
      ) : null}
    </>
  );
}

// --------------------------------------------------------------------------- //
// ПО ЛЮДЯМ — one row per WALLET: the pair, its net position, its share.        //
// --------------------------------------------------------------------------- //
function PersonPanel({
  reports,
  balances,
  payerNodes,
  persons,
  currency,
  minorUnits,
}: {
  reports: ReportsT;
  balances: BalancesT | undefined;
  payerNodes: PersonT[];
  persons: PersonT[];
  currency: string;
  minorUnits: number;
}) {
  const chargeByPayer = useMemo(
    () => new Map(reports.by_payer.map((p) => [p.payer, p.total])),
    [reports.by_payer],
  );
  const netByPayer = useMemo(
    () => new Map((balances?.per_payer ?? []).map((p) => [p.payer, p.balance])),
    [balances],
  );
  const personById = useMemo(() => new Map(persons.map((p) => [p.id, p])), [persons]);
  const dependentsByPayer = useMemo(() => {
    const map = new Map<number, PersonT[]>();
    for (const p of persons) {
      if (p.settled_by !== null) {
        const list = map.get(p.settled_by) ?? [];
        list.push(p);
        map.set(p.settled_by, list);
      }
    }
    return map;
  }, [persons]);

  // THE ROW SET IS THE UNION OF THE SERVER'S KEYS AND TODAY'S NODES — never the roster alone.
  //
  // `payerNodes` is a CLIENT filter over today's roster (settled_by === null); `by_payer` and
  // `per_payer` are server lists keyed by the wallets the FROZEN per-expense overlay snapshots
  // charged. Those two key spaces drift the moment «Оплата через» changes for someone who is
  // already in the ledger — and iterating the roster alone then DELETES a wallet from the screen
  // together with its spend: «доля группы» stops adding up to the headline above it, a creditor
  // vanishes, and the bar scale silently re-accents whichever wallet is left. SharesTable took
  // this lesson already (CC-18/CC-61, walletIds there); this is the same lesson on this screen.
  // Ascending id matches the server's own ordering of both lists.
  const walletIds = [
    ...new Set([
      ...payerNodes.map((p) => p.id),
      ...reports.by_payer.map((r) => r.payer),
      ...(balances?.per_payer ?? []).map((r) => r.payer),
    ]),
  ].sort((a, b) => a - b);

  if (walletIds.length === 0) {
    return (
      <section data-panel="ppl" className={styles.panel}>
        <div className="card">
          <EmptyState title="Никто пока не платил">
            Как только появятся траты, увидите, на кого сколько пришлось и чей баланс в плюсе.
          </EmptyState>
        </div>
      </section>
    );
  }

  const chargeRows = walletIds.map((id) => ({
    key: id,
    total: chargeByPayer.get(id) ?? "0",
  }));
  const leadPayerId = leadKeyByMax(chargeRows);
  const max = maxTotalOf(chargeRows.map((r) => ({ total: r.total })));

  return (
    <section data-panel="ppl" className={styles.panel}>
      <div className="card list-card">
        {/* The glossary, said ONCE and in two sentences — it used to be sixty words of column
            definitions under a table that repeated the chart above it. */}
        <p className={styles.pplNote}>
          Доля группы — сколько потребила пара (носитель кошелька + кто платит через него). Итог —
          кто в плюсе после всех счетов и переводов.
        </p>

        {walletIds.map((walletId) => {
          const person = personById.get(walletId);
          // A wallet the roster no longer names is still a wallet the ledger charged: name it
          // «#id», exactly as the balances screen does, rather than dropping its money.
          const walletName = person?.display_name ?? `#${walletId}`;
          const charge = chargeByPayer.get(walletId) ?? "0.00";
          // A wallet ABSENT from a payload that DID arrive is a wallet the whole active ledger was
          // folded without naming — its net is zero, and the server saying so by omission is an
          // answer, not a gap. «—» stays reserved for the case it was invented for: no payload at
          // all (`balances === undefined` — the request failed or is still in flight), which the
          // banner above already announces. Reading zero out of an absence is structural, not
          // arithmetic; the server's own string is still used verbatim wherever it sent one.
          const net = netByPayer.get(walletId) ?? (balances ? "0" : undefined);
          // Dependents are a TODAY fact about a node; a retired wallet simply has none to show.
          const deps = dependentsByPayer.get(walletId) ?? [];
          const kind = net ? netKind(net) : "settled";
          return (
            <ReportRow
              key={walletId}
              leading={
                <AvatarPair
                  payerName={walletName}
                  payerId={walletId}
                  dependents={deps.map((d) => ({ id: d.id, name: d.display_name }))}
                  size="sm"
                />
              }
              label={pairName(walletName, deps.map((d) => d.display_name))}
              trailing={
                net !== undefined ? (
                  <Status kind={kind} className="rep-pill" aria-label={netLabel(kind)}>
                    <Money
                      value={net}
                      currency={currency}
                      minorUnits={minorUnits}
                      signed
                      kind={kind}
                    />
                  </Status>
                ) : (
                  <span className="rep-amt t-subtle">—</span>
                )
              }
              fraction={barFraction(charge, max)}
              lead={leadPayerId === walletId}
              zero={isZero(charge)}
              barLabel={`${walletName}: доля группы относительно самой большой`}
              caption={
                <>
                  доля группы{" "}
                  <Money value={charge} currency={currency} minorUnits={minorUnits} />
                </>
              }
              currency={currency}
              minorUnits={minorUnits}
            />
          );
        })}
      </div>
    </section>
  );
}

/**
 * «Женя и Галя» — the wallet named as the pair it settles for.
 *
 * Beyond one dependent the names would run past the row, so it counts — but a count needs its
 * noun: «Женя и 2» reads as a truncated name, not as a number of people. Same phrasing as the
 * card's payer sentence, and a family wallet settling for three is squarely in scope.
 */
export function pairName(payer: string, dependents: string[]): string {
  if (dependents.length === 0) return payer;
  if (dependents.length === 1) return `${payer} и ${dependents[0]}`;
  const rest = dependents.length;
  return `${payer} и ещё ${rest} ${peopleWord(rest)}`;
}

// --------------------------------------------------------------------------- //
// Loading — the report's own geometry (hero, tabs, bars), greyed.              //
// --------------------------------------------------------------------------- //
function ReportsSkeleton() {
  return (
    <div className={styles.reportsShell} data-state="loading">
      <div className={styles.tripTotal}>
        <Skeleton width={160} height={12} />
        <Skeleton width={190} height={44} radius={12} />
        <Skeleton width={140} height={13} />
      </div>
      <div className={styles.segWrap}>
        <Skeleton width="100%" height={50} radius={10} />
      </div>
      <div className="card">
        <Skeleton variant="bars" rows={3} />
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Error — forbidden (no retry) / session / retryable (+ a «К балансам» exit).  //
// --------------------------------------------------------------------------- //
function ReportsError({
  error,
  onRetry,
  retrying,
  onToBalances,
}: {
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
  onToBalances: () => void;
}) {
  const navigate = useNavigate();
  const ui = toUiError(error);

  // A 404 is the no-access reading on a trip route: apps/common/permissions.py raises Http404
  // rather than 403 so a foreign trip's existence is never confirmed, which leaves the `forbidden`
  // kind unreachable here. Read the status directly (`toUiError` has no "notfound" kind) — the same
  // shape the expense card and the shopping screens use. See BalancesPage for the full rationale.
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

  // 5xx / network → retryable in the shared wording, with a calm «К балансам» alternative for the
  // reader who came here only to check a number.
  return (
    <div className="page-narrow">
      <ErrorState variant="retry" onRetry={onRetry} retrying={retrying} />
      <div className={styles.errorAlt}>
        <Button variant="secondary" onClick={onToBalances}>
          К балансам
        </Button>
      </div>
    </div>
  );
}

export default ReportsPage;
