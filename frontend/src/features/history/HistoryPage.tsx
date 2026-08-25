// HistoryPage.tsx — the chronological ledger (route /trips/:tripId/history, HIST-01). One job: show
// the trip's complete history — every expense AND every settle-up transfer — as a date-grouped,
// cursor-paginated browse surface. Soft-deleted expenses stay VISIBLE (struck-through) with a Restore.
//
// The real API is TWO flat cursor feeds with no server day-grouping/tally (05-RESEARCH "History";
// FOLLOW-UP-4): GET /api/expenses/?trip=&cursor= (active+disabled ExpenseRead, `-date,-id`) via
// useInfiniteQuery, and a SEPARATE GET /api/settlements/?trip=. The SPA MERGES + SORTS + DAY-GROUPS
// client-side (historyMerge — PRESENTATION ONLY). There is NO per-day money tally: summing row totals
// would be client money math (banned, CLAUDE.md §5). The day header shows the date + a NON-money item
// count; row totals are server strings via <Money>. No element scroll-into-view API — the cursor is
// driven by an explicit «Загрузить ещё» button (history.md keeps a tappable affordance, no auto-scroll).
//
// Lifecycle — ONE reading at a time, from the shared ladder (lib/screenState):
//   loading → a ledger-shaped Skeleton (day-head + rows), held back 150ms so a warm cache never
//             flashes grey blocks at a feed that was already on screen
//   empty   → EmptyState («Запишите первый расход» + CTA) — DISTINCT from loading, because an
//             empty feed is not a spinner and must not look like one
//   data    → day-grouped <HistoryRow> sections + a load-more affordance while hasNextPage
//   error   → 403 no-access (no retry) / 401 session line / 5xx retryable
//
// A restore mutation invalidates ['history',id] + ['balances',id] (+ ['reports',id]) so the refetched
// feed + balances reflect server truth — the SPA never recomputes a day total after a restore.

import { useMemo, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { listExpenses, restoreExpense } from "../../api/expenses";
import { DeleteSettlementSheet } from "./DeleteSettlementSheet";
import { listSettlements } from "../../api/settlements";
import { listCategories } from "../../api/trips";
import { invalidateLedger, queryKeys } from "../../api/queryKeys";
import { formatDayHeading } from "../../lib/dates";
import { isNotFound, toUiError } from "../../lib/errors";
import { operationsWord, participantsWord } from "../../lib/plural";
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
  EMPTY_NO_HISTORY,
  ErrorState,
  Icon,
  Skeleton,
  Toast,
} from "../../components";
import type { CategoryT, ExpenseReadT, PersonT, SettlementT } from "../../api/dto";
import { groupByDay, mergeLedger } from "./historyMerge";
import { HistoryRow } from "./HistoryRow";
import styles from "./HistoryPage.module.css";

const TRIPS_ROUTE = "/trips";
const RESTORED_TOAST = "Операция восстановлена";
const SETTLEMENT_DELETED_TOAST = "Перевод удалён";
// A descriptive, accountable reason for a one-click restore from History (ACCOUNTS-AUDIT-COMMON-2:
// restore is an accountable enable that requires a non-blank reason server-side).
const RESTORE_REASON = "Восстановлено из истории";


/**
 * Extract the opaque `cursor` token from a DRF cursor-pagination `next` URL (the page hands back a
 * full URL like `https://…/api/expenses/?trip=1&cursor=cD0yMDI2…`). Returns undefined when there is
 * no next page (so useInfiniteQuery stops). Parsing a query param is structural, not money math.
 */
function cursorFromNextUrl(next: string | null): string | undefined {
  if (!next) return undefined;
  try {
    // Tolerate a relative URL by giving URL() a base; only the cursor param matters.
    const url = new URL(next, "http://local");
    return url.searchParams.get("cursor") ?? undefined;
  } catch {
    return undefined;
  }
}

/** Resolve a person id → display name from the trip persons (fallback to a stable «#id»). */
function nameResolver(persons: PersonT[]): (id: number) => string {
  const byId = new Map(persons.map((p) => [p.id, p.display_name]));
  return (id: number) => byId.get(id) ?? `#${id}`;
}

/**
 * Build a category id → display-name resolver from the trip's categories (GET /api/categories/,
 * Plan 06-03). A history row carries only the category id; this maps it to the REAL name. While the
 * categories query is loading (or for an unknown id) it falls back to a stable «#id» — never
 * fabricated to a design name. Presentation only.
 */
function categoryResolver(categories: CategoryT[] | undefined): (categoryId: number) => string {
  const byId = new Map((categories ?? []).map((c) => [c.id, c.name]));
  return (categoryId: number) => {
    const name = byId.get(categoryId);
    // The trip's OWN name, rendered verbatim (UX-10). It used to go through a translation map for
    // three known English defaults; with user-created categories that map can only ever be wrong —
    // and the backend has always seeded Russian names anyway, so it never fired in production.
    return name ?? `#${categoryId}`;
  };
}

export function HistoryPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {
    tripId,
    trip,
    persons,
    currency,
    minorUnits,
    isError: tripFailed,
    error: tripError,
    retry: retryTrip,
    isRetrying: tripRetrying,
  } = useActiveTrip();
  const { user } = useSession();

  const [toast, setToast] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<number | null>(null);
  // UX-06: which transfer the reason sheet is open for (null = closed).
  const [deletingSettlementId, setDeletingSettlementId] = useState<number | null>(null);

  const enabled = Number.isFinite(tripId);

  // The expense cursor feed (active + disabled, status-flagged). pageParam = the opaque cursor.
  const historyQuery = useInfiniteQuery({
    queryKey: queryKeys.history(tripId),
    queryFn: ({ pageParam }) => listExpenses(tripId, pageParam as string | undefined),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => cursorFromNextUrl(lastPage.next),
    enabled,
  });

  // The settlement feed — a SEPARATE list, merged client-side into the chronological ledger.
  const settlementsQuery = useQuery({
    queryKey: queryKeys.settlements(tripId),
    queryFn: () => listSettlements(tripId),
    enabled,
  });

  // The trip's categories (Plan 06-03) — to render REAL category names on each row (not «Категория #id»).
  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories(tripId),
    queryFn: () => listCategories(tripId),
    enabled,
  });

  // Restore a soft-deleted expense → invalidate the server-owned ledger + balances (+ reports).
  const restore = useMutation({
    mutationFn: (expenseId: number) => restoreExpense(expenseId, RESTORE_REASON),
    onMutate: (expenseId: number) => setRestoringId(expenseId),
    onSettled: () => setRestoringId(null),
    onSuccess: async (_data, expenseId) => {
      // `reminders` rides along inside `invalidateLedger` (Ф6): compute_trip_reminders filters
      // BOTH its lists by expense__status = ACTIVE, so restoring a booking puts it back into
      // GET /trips/:id/reminders/. The key is deliberately separate from `balances`, so without
      // it the balances screen silently stops reminding the group about a remainder that is due
      // again.
      //
      // AND THE ROW'S OWN CARD. The restored expense has its own cache entry,
      // ['expense', tripId, id], written the last time anybody opened its detail - as the
      // struck-through "hidden by X" reading. staleTime is 30s (main.tsx), so tapping the row
      // right after restoring it re-opened the DELETED card, restore button and all, with no
      // refetch to correct it. The detail screen's own restore path has always invalidated this
      // key; the list's had not, and it is the same expense.
      await Promise.all([
        invalidateLedger(queryClient, tripId),
        queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
      ]);
      setToast(RESTORED_TOAST);
    },
    // FE-FEATURES-REST-3: a failed restore (5xx / network / a 409 NOT_DISABLED) was silent — the
    // row just re-enabled with no feedback. Surface a calm toast instead.
    onError: (e) => {
      const ui = toUiError(e);
      setToast(
        ui.kind === "conflict"
          ? "Операция уже восстановлена — повторять не нужно."
          : "Не удалось восстановить. Попробуйте ещё раз.",
      );
    },
  });

  // Merge the flattened expense pages + the settlements into one day-grouped ledger (presentation).
  const expenses: ExpenseReadT[] = useMemo(
    () => (historyQuery.data?.pages ?? []).flatMap((p) => p.results),
    [historyQuery.data],
  );
  const settlements: SettlementT[] = settlementsQuery.data?.results ?? [];

  // FE-FEATURES-REST-2: settlements load in full immediately while expenses paginate, so a
  // settlement dated on an older day would surface (in a day whose item count is still incomplete)
  // BEFORE that day's expenses load. While more expense pages remain, clamp the rendered
  // settlements to the loaded expense window — drop those strictly older than the oldest loaded
  // expense (expenses are -date,-id ordered, so the last loaded is the oldest). Pure date-string
  // comparison; no money math; historyMerge stays untouched.
  const oldestLoadedExpenseDate =
    expenses.length > 0 ? expenses[expenses.length - 1].date : null;
  const visibleSettlements = useMemo(
    () =>
      historyQuery.hasNextPage && oldestLoadedExpenseDate
        ? settlements.filter((s) => s.date >= oldestLoadedExpenseDate)
        : settlements,
    [settlements, historyQuery.hasNextPage, oldestLoadedExpenseDate],
  );

  const groups = useMemo(
    () => groupByDay(mergeLedger(expenses, visibleSettlements)),
    [expenses, visibleSettlements],
  );

  const tripName = trip?.name;
  const hrefFor = tripHrefFor(tripId);
  // Ф5 — the «Покупки» nav cell carries the number of unbought rows, and it has to move while
  // someone else is shopping, so it is a query rather than a prop threaded from anywhere.
  const badges = useShoppingBadge(tripId);

  // EITHER the feed or the trip context failing is a failed screen: row totals need the trip's
  // currency, and a missing currency used to pin the page to its skeleton forever.
  const failed = historyQuery.isError || tripFailed;
  const { state, error: failure } = useScreenState({
    isError: failed,
    isLoading: historyQuery.isLoading || settlementsQuery.isLoading,
    // <Money> formats through Intl, which THROWS on an empty currency code.
    ready: Boolean(currency),
    isEmpty: groups.length === 0,
    // Latched WITH the reading: react-query nulls `error` the moment a retry refetches a
    // query that holds no data, and toUiError(null) is a retryable — which would flip a 403
    // no-access reading into a «Повторить» button mid-refetch. See useScreenState.
    error: historyQuery.isError ? historyQuery.error : tripError,
    // The latch is about THIS trip — `/trips/:tripId/*` re-renders without unmounting when
    // the id changes, so without this the previous one's error would outlive it. See useScreenState.
    resetKey: tripId,
  });
  const showSkeleton = useDelayedFlag(state === "loading");

  return (
    <AppShell
      active="history"
      title="История"
      subtitle={
        tripName
          ? `Хронология трат и переводов по поездке ${tripName}`
          : "Хронология трат и переводов"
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
      {/* The settlements are a SEPARATE request merged into the same list. When it fails the
          expenses still render, so the page looked complete while silently omitting every
          transfer — the one thing that makes a debt look unpaid. Say it, and offer the retry;
          this is the same "a visible try again beats an invisible lie" rule the offline work
          established. Not a full-page error: the expenses that DID load are still worth seeing. */}
      {state !== "loading" && state !== "error" && settlementsQuery.isError ? (
        <Banner
          kind="error"
          title="Переводы не загрузились"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => settlementsQuery.refetch()}
              disabled={settlementsQuery.isFetching}
            >
              {settlementsQuery.isFetching ? "Обновляю…" : "Повторить"}
            </Button>
          }
        >
          Ниже показаны только расходы. Уже сделанные переводы в списке отсутствуют, поэтому долг
          может выглядеть больше, чем он есть.
        </Banner>
      ) : null}

      {/* The category NAMES are a third request, and `categoryResolver` falls back to «#id» when
          it has no name for an id. That fallback is right for ONE unknown id among named rows —
          and a disguise when the request failed and it is EVERY row: the feed then reads as a
          ledger of «#1»/«#3», a shape that looks like data rather than like a gap, with no retry
          anywhere and nothing to remount (returning to the screen re-reads the same cache). Same
          rule as the transfers above: name the missing half, offer the retry, keep the rows that
          did load. Not a full-page error — a bill you can read by title and amount is still worth
          reading. */}
      {state !== "loading" && state !== "error" && categoriesQuery.isError ? (
        <Banner
          kind="error"
          title="Категории не загрузились"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => categoriesQuery.refetch()}
              disabled={categoriesQuery.isFetching}
            >
              {categoriesQuery.isFetching ? "Обновляю…" : "Повторить"}
            </Button>
          }
        >
          Строки без своего названия показаны номером категории («#3»), а значки — общим. Суммы,
          даты и всё остальное не затронуты.
        </Banner>
      ) : null}

      {state === "loading" ? (
        showSkeleton ? (
          <LedgerSkeleton />
        ) : null
      ) : state === "error" ? (
        <HistoryError
          error={failure}
          onRetry={() => {
            if (historyQuery.isError) void historyQuery.refetch();
            if (tripFailed) retryTrip();
          }}
          retrying={historyQuery.isFetching || tripRetrying}
        />
      ) : state === "empty" ? (
        <section data-state="empty" className={styles.stateCentered}>
          <EmptyState
            title={EMPTY_NO_HISTORY.title}
            art={
              <EmptyArt tone="muted">
                <Icon name="history" />
              </EmptyArt>
            }
            action={
              <Button variant="primary" onClick={() => navigate(hrefFor("add"))}>
                <Icon name="add" size={18} /> {EMPTY_NO_HISTORY.cta}
              </Button>
            }
          >
            {EMPTY_NO_HISTORY.body}
          </EmptyState>
        </section>
      ) : (
        <LedgerList
          groups={groups}
          persons={persons}
          categories={categoriesQuery.data}
          tripId={tripId}
          currency={currency}
          minorUnits={minorUnits}
          hasNextPage={!!historyQuery.hasNextPage}
          isFetchingNextPage={historyQuery.isFetchingNextPage}
          onLoadMore={() => historyQuery.fetchNextPage()}
          onRestore={(id) => restore.mutate(id)}
          restoringId={restoringId}
          onDeleteSettlement={setDeletingSettlementId}
        />
      )}

      {deletingSettlementId !== null ? (
        <DeleteSettlementSheet
          open
          settlementId={deletingSettlementId}
          tripId={tripId}
          onClose={() => setDeletingSettlementId(null)}
          onDeleted={() => setToast(SETTLEMENT_DELETED_TOAST)}
        />
      ) : null}

      {toast ? (
        <div className={styles.toastHost}>
          <Toast onDismiss={() => setToast(null)}>{toast}</Toast>
        </div>
      ) : null}
    </AppShell>
  );
}

// --------------------------------------------------------------------------- //
// Normal — day-grouped sections + a cursor "load more" affordance.            //
// --------------------------------------------------------------------------- //
function LedgerList({
  groups,
  persons,
  categories,
  tripId,
  currency,
  minorUnits,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  onRestore,
  restoringId,
  onDeleteSettlement,
}: {
  groups: ReturnType<typeof groupByDay>;
  persons: PersonT[];
  categories: CategoryT[] | undefined;
  tripId: number;
  currency: string;
  minorUnits: number;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  onRestore: (expenseId: number) => void;
  restoringId: number | null;
  onDeleteSettlement: (settlementId: number) => void;
}) {
  const categoryName = categoryResolver(categories);
  const personName = nameResolver(persons);

  return (
    <div className={styles.ledgerShell} data-state="normal">
      <div className="ledger">
        {groups.map((group) => (
          <section key={group.dayKey} className={styles.dayGroup}>
            {/* Day header: the calendar date + a NON-money item count (NO money tally, FOLLOW-UP-4).
                It names the weekday — «11 июня, четверг» — because that is what locates you in the
                trip: «11 июня» is a date, «четверг» is the day you remember the boat on. Today and
                yesterday keep their word form. It is the ONLY place the date appears; the rows
                below dropped their repeat of it. */}
            <div className="day-head">
              <span className="day-n">{formatDayHeading(group.dayKey)}</span>
              <span className="day-dot" aria-hidden="true" />
              <span className="day-date">
                {group.rows.length} {operationsWord(group.rows.length)}
              </span>
            </div>
            <div className="day-list">
              {group.rows.map((row) => (
                <HistoryRow
                  key={`${row.kind}-${row.id}`}
                  row={row}
                  tripId={tripId}
                  currency={currency}
                  minorUnits={minorUnits}
                  categoryName={categoryName}
                  personName={personName}
                  onRestore={onRestore}
                  restoring={row.kind === "expense" && restoringId === row.id}
                  onDeleteSettlement={onDeleteSettlement}
                />
              ))}
            </div>
          </section>
        ))}

        {/* cursor affordance — a tappable button (no auto-scroll, no element scroll-into-view API). */}
        <div className="load-more">
          {hasNextPage ? (
            <Button variant="secondary" block onClick={onLoadMore} disabled={isFetchingNextPage}>
              {isFetchingNextPage ? "Загрузка ещё…" : "Загрузить ещё"}
            </Button>
          ) : (
            <div className="load-hint">Это вся история поездки</div>
          )}
        </div>
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Loading — a ledger-shaped skeleton (same geometry, greyed; not empty/error). //
// --------------------------------------------------------------------------- //
function LedgerSkeleton() {
  return (
    <div className={styles.ledgerShell} data-state="loading">
      <div className="ledger">
        {[0, 1].map((d) => (
          <section key={d} className={styles.dayGroup}>
            <div className="day-head" style={{ position: "static" }}>
              <Skeleton width={120} height={14} />
              <Skeleton width={64} height={11} />
            </div>
            <div className="day-list">
              {/* The row shape, not a generic bar: the 38px category tile leads here exactly as it
                  does in HistoryRow, so nothing jumps when the feed lands. */}
              <Skeleton variant="history-row" rows={d === 0 ? 3 : 2} />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Error — forbidden (no retry) / session / retryable.                          //
// --------------------------------------------------------------------------- //
function HistoryError({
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

  // 5xx / network → retryable, in the shared wording (fix 1).
  return (
    <div className="page-narrow">
      <ErrorState variant="retry" onRetry={onRetry} retrying={retrying} />
    </div>
  );
}

export default HistoryPage;
