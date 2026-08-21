// ReportsPage.tsx — the reports screen (route /trips/:tripId/reports, RPT-01 + RPT-02). One job: a
// read-only roll-up of where the trip money went, grouped two ways via a URL-driven tab:
//   • BY CATEGORY (RPT-01): the server's by_category:[{category,name,total}] as a presentation bar
//     chart + an amounts table; a €0.00 (comped) category renders as a calm `.zero` row, not an error.
//   • BY PERSON  (RPT-02): the PAYER NODES (settled_by === null) — «Пришлось на него» from
//     by_payer[].total, which is the rolled-up CHARGE (what this payer's group consumed), NOT
//     out-of-pocket spend -- the old «Оплатил» label asserted the opposite and was wrong; and
//     «Чистый баланс» joined from the balances query's per_payer[].balance (signed, colorblind-safe).
//     Non-payer persons fold under their payer via the `.wc-sub` hint; a settled (zero) net = grey.
//
// The REAL API (05-RESEARCH §"reports"; 05-PATTERNS §"Reports DTO"; FOLLOW-UP-2) returns NO grand
// total / pct / count / net in the reports payload — so:
//   - the "Чистый баланс" column is the SEPARATE balances query (`['balances', id]` per_payer[].balance),
//     never a client sum;
//   - the chart bar width is a PRESENTATION ratio (reportScale.barFraction = total/max), explicitly a
//     display scale, NOT an owed-amount computation;
//   - NO client-summed grand total is rendered (the spec's grand total has no server field; summing
//     by_category would be client money math — banned, CLAUDE.md §"What NOT to Use").
// All amounts are server strings via <Money>. Settle-ups never enter category totals (server-side).
//
// Tabs are URL-driven (?tab=cat|ppl) via useSearchParams so the panel is deep-linkable + back/forward
// behaves. No data refetch on tab switch — both panels read the same two cached queries. Never
// scrollIntoView. The component reads useActiveTrip() (trip/persons/currency/minorUnits/payerNodes)
// and useSession() (viewer) like every other Wave-5 screen.

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";

import { getBalances, getReports } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import { toUiError } from "../../lib/errors";
import { participantsWord } from "../../lib/plural";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { useSession } from "../../app/SessionProvider";
import {
  AppShell,
  Avatar,
  Banner,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Icon,
  Money,
  Segmented,
  Skeleton,
  Status,
} from "../../components";
import type { MoneyKind, NavItem } from "../../components";
import type { BalancesT, PersonT, ReportsT } from "../../api/dto";
import { ReportBars } from "./ReportBars";
import type { ReportBarRow } from "./ReportBars";
import styles from "./ReportsPage.module.css";

const TRIPS_ROUTE = "/trips";

/** The two report groupings, selected by the URL `?tab=`. */
type ReportTab = "cat" | "ppl";

const TAB_OPTIONS: { value: ReportTab; label: string }[] = [
  { value: "cat", label: "По категориям" },
  { value: "ppl", label: "По людям" },
];

/** Build the per-tripId nav href map for AppShell (reports stays active here). */
function tripHrefFor(tripId: number) {
  return (item: NavItem): string => {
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

/**
 * Classify a SIGNED server balance string into its display kind by reading its SIGN (presentation
 * only — this inspects the server-determined sign, it does NOT compute or sum a balance):
 *   positive → credit (вам должны, teal +)   negative → debit (вы должны, amber −)   zero → settled (grey)
 * `Number(...)` here is a sign read for display classification, mirroring lib/money.ts — it never
 * produces or aggregates a money value.
 */
function netKind(balance: string): MoneyKind {
  const n = Number(balance);
  if (!Number.isFinite(n) || n === 0) return "settled";
  return n > 0 ? "credit" : "debit";
}

/** The colorblind-safe Russian net label for the status pill (sign + label, never color-only). */
function netLabel(kind: MoneyKind): string {
  if (kind === "credit") return "вам должны";
  if (kind === "debit") return "вы должны";
  return "сведено";
}

/**
 * SELECT the key of the largest positive total (the single `.lead` accent row) — a PRESENTATION
 * flag, found by a numeric size COMPARISON, never a sum (no reduce/+ over money). Returns null when
 * no row is positive (e.g. all €0.00 → no coral leader). The numeric read is for display ordering
 * only; it produces no money value.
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

  // The report roll-up: by_category + by_payer (ACTIVE ledger only, server-grouped).
  const reportsQuery = useQuery({
    queryKey: queryKeys.reports(tripId),
    queryFn: () => getReports(tripId),
    enabled,
  });

  // The balances query — joined ONLY for the "Чистый баланс" net column (per_payer[].balance).
  const balancesQuery = useQuery({
    queryKey: queryKeys.balances(tripId),
    queryFn: () => getBalances(tripId),
    enabled,
  });

  const reports: ReportsT | undefined = reportsQuery.data;
  const balances: BalancesT | undefined = balancesQuery.data;

  const tripName = trip?.name;
  const hrefFor = tripHrefFor(tripId);

  // EITHER the report or the trip context failing is a failed screen: every figure needs the
  // trip's currency, and a missing currency used to pin the page to its skeleton forever (fix 1).
  const failed = reportsQuery.isError || tripFailed;

  // The success render needs the trip currency for <Money>; the reports query can resolve before the
  // trip query, leaving currency "" (Intl would throw). Treat "loading OR no currency yet" as loading.
  const showLoading =
    !failed && (reportsQuery.isLoading || balancesQuery.isLoading || !currency);

  // Empty = the report has no category rows AND no payer rows (no active expenses at all).
  const isEmpty =
    !showLoading &&
    !failed &&
    (reports?.by_category.length ?? 0) === 0 &&
    (reports?.by_payer.length ?? 0) === 0;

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
      settingsHref={`/trips/${tripId}/settings`}
    >
      {showLoading ? (
        <ReportsSkeleton />
      ) : failed ? (
        <ReportsError
          error={reportsQuery.isError ? reportsQuery.error : tripError}
          onRetry={() => {
            if (reportsQuery.isError) void reportsQuery.refetch();
            if (tripFailed) retryTrip();
          }}
          retrying={reportsQuery.isFetching || tripRetrying}
          onToBalances={() => navigate(hrefFor("balances"))}
        />
      ) : isEmpty ? (
        <section data-state="empty" className={styles.stateCentered}>
          <EmptyState
            title="Пока считать нечего"
            action={
              <Button variant="primary" onClick={() => navigate(hrefFor("add"))}>
                <Icon name="add" size={18} /> Добавить первую трату
              </Button>
            }
          >
            В поездке ещё нет ни одной траты. Добавьте первый расход — и отчёт по категориям и людям
            соберётся сам.
          </EmptyState>
        </section>
      ) : (
        <div className={styles.reportsShell} data-state="normal">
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
// BY CATEGORY (RPT-01) — presentation bar chart + an amounts table.            //
// A €0.00 category is a calm `.zero` row (settled-grey money), not an error.   //
// NO client-summed grand total (omitted — there is no server field for it).    //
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
        <Card flat className={styles.emptyCard}>
          <EmptyState title="Нет категорий с тратами">
            Здесь появится разбивка по категориям, как только добавите трату.
          </EmptyState>
        </Card>
      </section>
    );
  }

  // Mark the single widest non-zero row as `.lead` (coral); a €0.00 row is `.zero` (calm).
  // `leadCategoryId` is a PRESENTATION flag (which bar gets the accent) found by a sign/size
  // comparison — NOT a money computation and NOT a sum (no reduce/+ over amounts).
  const leadCategoryId = leadKeyByMax(rows.map((r) => ({ key: r.category, total: r.total })));

  const bars: ReportBarRow[] = rows.map((r) => {
    const isZero = Number(r.total) <= 0;
    return {
      key: r.category,
      label: r.name,
      total: r.total,
      lead: leadCategoryId === r.category,
      zero: isZero,
    };
  });

  return (
    <section data-panel="cat" className={styles.panel}>
      <div className="dash-2col even">
        {/* chart card */}
        <Card className={styles.catCard}>
          <div className="card-head">
            <h2>Структура расходов</h2>
            <span className="ch-meta">
              {rows.length} {pluralCat(rows.length)}
            </span>
          </div>
          <ReportBars rows={bars} currency={currency} minorUnits={minorUnits} />
        </Card>

        {/* amounts table card */}
        <Card className={styles.tableCard}>
          <div className="card-head">
            <h2>Суммы по категориям</h2>
          </div>
          <table className="rep-table">
            <thead>
              <tr>
                <th scope="col">Категория</th>
                <th scope="col" className="num">
                  Сумма
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const isZero = Number(r.total) <= 0;
                const trClass = [
                  leadCategoryId === r.category ? "lead" : null,
                  isZero ? "zero" : null,
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <tr key={r.category} className={trClass || undefined}>
                    <td>
                      <span className="cat-name">
                        <span className="swatch" aria-hidden="true" />
                        {r.name}
                      </span>
                    </td>
                    <td className="num">
                      <Money
                        value={r.total}
                        currency={currency}
                        minorUnits={minorUnits}
                        kind={isZero ? "settled" : undefined}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------- //
// BY PERSON (RPT-02) — the PAYER NODES (settled_by === null) only. The charge  //
// from by_payer[].total; «Чистый баланс» joined from balances.per_payer[].     //
// balance (server string, signed, colorblind-safe). Non-payers fold under their //
// payer via the `.wc-sub` hint. A settled (zero) net is grey, not an error.     //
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
  // Lookup maps: rolled-up CHARGE per payer (by_payer) + «Чистый баланс» (balances.per_payer).
  const paidByPayer = useMemo(
    () => new Map(reports.by_payer.map((p) => [p.payer, p.total])),
    [reports.by_payer],
  );
  const netByPayer = useMemo(
    () => new Map((balances?.per_payer ?? []).map((p) => [p.payer, p.balance])),
    [balances],
  );

  // The dependents folded under each payer (non-payer persons → their settling payer's id).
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

  if (payerNodes.length === 0) {
    return (
      <section data-panel="ppl" className={styles.panel}>
        <Card flat className={styles.emptyCard}>
          <EmptyState title="Никто пока не платил">
            Как только появятся траты, увидите, на кого сколько пришлось и чей баланс в плюсе.
          </EmptyState>
        </Card>
      </section>
    );
  }

  // The charge bars over the payer nodes (presentation widths from reportScale).
  // `leadPayerId` is a presentation flag (the top payer's accent) — a size compare, never a sum.
  const leadPayerId = leadKeyByMax(
    payerNodes.map((p) => ({ key: p.id, total: paidByPayer.get(p.id) ?? "0" })),
  );

  const bars: ReportBarRow[] = payerNodes.map((p) => {
    const paid = paidByPayer.get(p.id) ?? "0.00";
    return {
      key: p.id,
      label: p.display_name,
      total: paid,
      lead: leadPayerId === p.id,
      zero: Number(paid) <= 0,
    };
  });

  return (
    <section data-panel="ppl" className={styles.panel}>
      <Card className={styles.pplCard}>
        <div className="card-head">
          <h2>Кто сколько потратил</h2>
          <span className="ch-meta">
            {payerNodes.length} {pluralPayer(payerNodes.length)}
          </span>
        </div>
        <ReportBars rows={bars} currency={currency} minorUnits={minorUnits} />

        <hr className="divider" />

        <table className="rep-table">
          <thead>
            <tr>
              <th scope="col">Плательщик</th>
              <th scope="col" className="num">
                Пришлось на него
              </th>
              <th scope="col" className="num">
                Чистый баланс
              </th>
            </tr>
          </thead>
          <tbody>
            {payerNodes.map((p) => {
              const paid = paidByPayer.get(p.id) ?? "0.00";
              const net = netByPayer.get(p.id);
              const deps = dependentsByPayer.get(p.id) ?? [];
              const subHint = deps
                .map((d) => `${d.display_name} → ${p.display_name}`)
                .join(" · ");
              const isLead = leadPayerId === p.id;
              return (
                <tr key={p.id} className={isLead ? "lead" : undefined}>
                  <td>
                    <span className="who-cell">
                      <Avatar payer name={p.display_name} personId={p.id} />
                      <span>
                        <span className="wc-name">{p.display_name}</span>
                        {subHint ? <span className="wc-sub">{subHint}</span> : null}
                      </span>
                    </span>
                  </td>
                  <td className="num">
                    <Money value={paid} currency={currency} minorUnits={minorUnits} />
                  </td>
                  <td className="num">
                    {net === undefined ? (
                      <span className="net-line">—</span>
                    ) : (
                      <NetCell value={net} currency={currency} minorUnits={minorUnits} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className={styles.pplNote}>
          «Пришлось на него» — доля этого плательщика в тратах поездки: его собственная плюс доли
          тех, за кого он платит. Это НЕ сумма, которую он выложил по счетам. «Чистый баланс» —
          итог по балансам: плюс — этому участнику должны, минус — должен он.
        </p>
      </Card>
    </section>
  );
}

/**
 * The "Чистый баланс" cell — a colorblind-safe net reading: a Status pill (credit/debit/settled
 * color + an explicit Russian label) wrapping a SIGNED <Money> (the +/− glyph). The value + sign are
 * the SERVER balance string; nothing is recomputed here.
 */
function NetCell({
  value,
  currency,
  minorUnits,
}: {
  value: string;
  currency: string;
  minorUnits: number;
}) {
  const kind = netKind(value);
  return (
    <span className="net-line">
      <Status kind={kind} aria-label={netLabel(kind)}>
        <Money value={value} currency={currency} minorUnits={minorUnits} signed kind={kind} />
      </Status>
    </span>
  );
}

// --------------------------------------------------------------------------- //
// Loading — a report-shaped skeleton (segmented bar + two card columns).       //
// --------------------------------------------------------------------------- //
function ReportsSkeleton() {
  return (
    <div className={styles.reportsShell} aria-busy="true" data-state="loading">
      <div className={styles.segWrap}>
        <Skeleton width="100%" height={46} radius={10} />
      </div>
      <div className="dash-2col even">
        <Card>
          <div className={styles.skPad}>
            <Skeleton width={150} height={16} className={styles.skLine} />
            <Skeleton width="100%" height={11} className={styles.skLine} />
            <Skeleton width="78%" height={11} className={styles.skLine} />
            <Skeleton width="60%" height={11} />
          </div>
        </Card>
        <Card>
          <div className={styles.skPad}>
            <Skeleton width={150} height={16} className={styles.skLine} />
            <Skeleton width="100%" height={14} className={styles.skLine} />
            <Skeleton width="100%" height={14} className={styles.skLine} />
            <Skeleton width="100%" height={14} />
          </div>
        </Card>
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Error — forbidden (no retry) / session / retryable (+ a "К балансам" exit).  //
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

  // 5xx / network → retryable in the shared wording (fix 1), with a calm «К балансам» alternative
  // (reports.md error state) for the reader who came here only to check a number.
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

/** Russian plural for "категория" (count is a non-money item count). */
function pluralCat(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "категория";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "категории";
  return "категорий";
}

/** Russian plural for "плательщик" (non-money count). */
function pluralPayer(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "плательщик";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "плательщика";
  return "плательщиков";
}

export default ReportsPage;
