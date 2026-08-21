// ExpenseDetailPage.tsx — the "show-the-math" expense detail (route /trips/:tripId/expenses/:expenseId,
// HIST-02). One job: take ONE logged expense and make its total legible — each person's share, the
// roll-up onto the payer nodes, the signed per-payer saldo, (when the backend exposes them) who ate /
// drank / paid + the food/alcohol split — and manage the receipt + soft-delete/restore. It DISPLAYS
// server-computed numbers only; it NEVER derives a share, roll-up, or balance (CLAUDE.md / T-05-28).
//
// Data: useQuery(['expense', tripId, expenseId], () => getExpense(expenseId)) → {expense, breakdown,
// balances}. The live backend currently returns only the bare row on GET-detail (FOLLOW-UP-1), so the
// breakdown sections degrade gracefully to empty/skeleton when absent — built + tested against the
// FULL-shape MSW fixture (greek.tavernaDetail) so it is correct the moment the backend enhancement
// lands. Lifecycle (shared error/state pattern): isLoading → skeleton; isError → 403 no-access / 401
// session / 5xx retry (a 404 = not-found/foreign trip → the forbidden reading); success → the math.
//
// Active vs soft-deleted: an active expense offers the reason-required DeleteExpenseSheet; a
// status:"disabled" expense renders struck-through with a who-deleted/reason banner and a RESTORE
// control INSTEAD of delete (restoreExpense(id); a 409 NOT_DISABLED → a calm conflict). A €0.00 total
// renders as a calm header, never an error. No scroll-on-focus API; layout-only module.css.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";

import { getExpense, restoreExpense } from "../../api/expenses";
import { listCategories } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import { formatDayLabel } from "../../lib/dates";
import { toUiError } from "../../lib/errors";
import { participantsWord } from "../../lib/plural";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { useSession } from "../../app/SessionProvider";
import {
  AppShell,
  Banner,
  Button,
  Money,
  Reconcile,
  Skeleton,
  Status,
  Tag,
  Toast,
} from "../../components";
import type { NavItem } from "../../components";
import type { CategoryT, ExpenseDetailT, PersonT } from "../../api/dto";
import { SharesTable } from "./SharesTable";
import type { SharesBreakdown } from "./SharesTable";
import { ReceiptPanel } from "./ReceiptPanel";
import { DeleteExpenseSheet } from "./DeleteExpenseSheet";
import styles from "./ExpenseDetailPage.module.css";

const TRIPS_ROUTE = "/trips";
const DELETED_TOAST = "Расход скрыт";
const RESTORED_TOAST = "Расход восстановлен";
// A descriptive, accountable reason for a one-click restore (ACCOUNTS-AUDIT-COMMON-2: restore is an
// accountable enable that requires a non-blank reason server-side).
const RESTORE_REASON = "Восстановлено из карточки расхода";

/** Build the per-tripId nav href map for AppShell (history stays active — the detail lives under it). */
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

/** A calm Money kind for the header total — settled (grey) at €0.00, else the neutral base. */
function headerTotalIsZero(total: string): boolean {
  return /^\+?-?0(\.0+)?$/.test(total.trim());
}

/**
 * The card's heading: the bill's own name when it has one, else the day it was logged.
 *
 * It used to be the CATEGORY — the same word the tag directly above already showed, so an unnamed
 * food bill read «Еда» over «Еда» (fix 6). Worse, a NAMED bill's title was dropped here entirely:
 * the card threw away the one label the user typed. Naming the day instead keeps the heading
 * saying something the rest of the header does not.
 */
function expenseHeading(title: string, date: string): string {
  const named = title.trim();
  return named || `Расход ${formatDayLabel(date).toLocaleLowerCase("ru-RU")}`;
}

export function ExpenseDetailPage() {
  const queryClient = useQueryClient();
  const { tripId, trip, persons, currency, minorUnits } = useActiveTrip();
  const { user } = useSession();
  const { expenseId: expenseIdParam } = useParams<{ expenseId: string }>();
  const expenseId = Number(expenseIdParam);
  // FE-FEATURES-REST-4: the route has no numeric constraint, so a non-numeric :expenseId yields NaN.
  // The query is then disabled (not loading, not error, no data) and the render fell through to a
  // BLANK page. Guard it so a bad deep-link shows the existing «Расход не найден» banner instead.
  const validExpenseId = Number.isFinite(expenseId);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const query = useQuery({
    queryKey: queryKeys.expense(tripId, expenseId),
    queryFn: () => getExpense(expenseId),
    enabled: Number.isFinite(tripId) && Number.isFinite(expenseId),
  });

  // The trip's categories (Plan 06-03) — to render the REAL category name instead of a bare id.
  // Presentation only: the detail expense carries just the category id; this maps it to a name.
  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories(tripId),
    queryFn: () => listCategories(tripId),
    enabled: Number.isFinite(tripId),
  });
  const categoryNameOf = categoryNameResolver(categoriesQuery.data);

  const restore = useMutation({
    mutationFn: () => restoreExpense(expenseId, RESTORE_REASON),
    onSuccess: async () => {
      // The ledger/balances are server-owned — invalidate so the detail re-fetches as active and the
      // dependent views update. Never recompute.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
      ]);
      setToast(RESTORED_TOAST);
    },
    // FE-FEATURES-REST-3: surface a failed restore (5xx / network / a 409 NOT_DISABLED) instead of
    // silently re-enabling the button — the page comment promised "a 409 → a calm conflict".
    onError: (e) => {
      const ui = toUiError(e);
      setToast(
        ui.kind === "conflict"
          ? "Расход уже активен — восстанавливать не нужно."
          : "Не удалось восстановить расход. Попробуйте ещё раз.",
      );
    },
  });

  const tripName = trip?.name;
  const hrefFor = tripHrefFor(tripId);

  // The success render needs the trip currency for <Money>; the expense query can resolve before the
  // trip query, leaving currency "" (Intl would throw). Treat "loading OR no currency yet" as loading.
  const showLoading = query.isLoading || (!query.isError && !currency);

  return (
    <AppShell
      active="history"
      title="Расход"
      subtitle="Разбор счёта — как сумма разошлась по людям и плательщикам"
      tripName={tripName}
      currency={currency || undefined}
      tripMeta={currency ? `${currency} · ${persons.length} ${participantsWord(persons.length)}` : undefined}
      accountName="Аккаунт"
      accountEmail={user?.email}
      hrefFor={hrefFor}
      settingsHref={`/trips/${tripId}/settings`}
    >
      {!validExpenseId ? (
        // A non-numeric :expenseId is a not-found deep-link — reuse the 404 «Расход не найден» banner.
        <DetailError error={{ response: { status: 404 } }} onRetry={() => {}} retrying={false} />
      ) : showLoading ? (
        <DetailSkeleton />
      ) : query.isError ? (
        <DetailError error={query.error} onRetry={() => query.refetch()} retrying={query.isFetching} />
      ) : query.data ? (
        <DetailBody
          result={query.data}
          persons={persons}
          currency={currency}
          minorUnits={minorUnits}
          categoryNameOf={categoryNameOf}
          tripId={tripId}
          expenseId={expenseId}
          deleteOpen={deleteOpen}
          onOpenDelete={() => setDeleteOpen(true)}
          onCloseDelete={() => setDeleteOpen(false)}
          onDeleted={() => setToast(DELETED_TOAST)}
          onRestore={() => restore.mutate()}
          restoring={restore.isPending}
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
// Body — the two-column math + side panel; active vs soft-deleted branch.      //
// --------------------------------------------------------------------------- //
function DetailBody({
  result,
  persons,
  currency,
  minorUnits,
  categoryNameOf,
  tripId,
  expenseId,
  deleteOpen,
  onOpenDelete,
  onCloseDelete,
  onDeleted,
  onRestore,
  restoring,
}: {
  result: ExpenseDetailT;
  persons: PersonT[];
  currency: string;
  minorUnits: number;
  categoryNameOf: (categoryId: number) => string;
  tripId: number;
  expenseId: number;
  deleteOpen: boolean;
  onOpenDelete: () => void;
  onCloseDelete: () => void;
  onDeleted: () => void;
  onRestore: () => void;
  restoring: boolean;
}) {
  const { expense } = result;
  const isDisabled = expense.status === "disabled";
  const isZero = headerTotalIsZero(expense.total);

  // Compose the SharesBreakdown SharesTable renders: start from the server breakdown (which already
  // nests the food_component/alcohol_component strings — ✅ no mapping) and DERIVE the who-ate/drank/
  // paid extras from the TOP-LEVEL participations/payments rows (the Pitfall-1 reconciliation). ate/
  // drank come from the STORED participation flags, NEVER inferred from the per-individual shares
  // (Pitfall 5 — a comped €0 eater has share 0 but ate=true). This is a pure presentation re-shape:
  // ZERO money math (no reduce/+ over any server amount). The mapping lives here once, so SharesTable
  // keeps reading ate/drank/paid off its breakdown exactly as before.
  const breakdown: SharesBreakdown = {
    ...result.breakdown,
    ate: result.participations.filter((p) => p.ate).map((p) => p.person),
    drank: result.participations.filter((p) => p.drank).map((p) => p.person),
    paid: result.payments.map((p) => ({ id: p.payer, amount: p.amount })),
  };

  const categoryName = categoryNameOf(expense.category);

  return (
    <div className={`detail-grid ${styles.edPage}`}>
      {/* ── MAIN COLUMN: the math ─────────────────────────────────────────── */}
      <div className="col-main">
        {/* soft-deleted banner — who/reason are server-owned (audit); render a calm restore note */}
        {isDisabled ? (
          <Banner
            kind="info"
            title="Расход скрыт"
            action={
              <Button as="button" variant="secondary" size="sm" onClick={onRestore} disabled={restoring}>
                {restoring ? "Восстанавливаем…" : "Восстановить"}
              </Button>
            }
          >
            Этот расход удалён и не участвует в балансах. Причина записана в историю правок. Его можно
            восстановить.
          </Banner>
        ) : null}

        {/* total / header card. The heading is the bill's OWN name; an unnamed bill is titled by
            its day («Расход 2 мая») rather than by its category, which the tag beside it already
            says — «Еда» over «Еда» was the card telling you the same thing twice (fix 6). The date
            reads the way a person says it, here as in the history feed (fix 3). */}
        <section className="card card-pad">
          <div className={`detail-head ${isDisabled ? "disabled" : ""}`}>
            <div className="cluster">
              <Tag>{categoryName}</Tag>
              {/* An unnamed bill is titled by its day, so repeating the day here would just move
                  the duplication from the category to the date. Shown once, either way. */}
              {expense.title.trim() ? (
                <span className="meta-line">{formatDayLabel(expense.date)}</span>
              ) : null}
              {isDisabled ? (
                <Status kind="settled">скрыт</Status>
              ) : (
                <Status kind="settled" icon="check">
                  активен
                </Status>
              )}
            </div>
            <div className="total">
              <h2 className="ttl">{expenseHeading(expense.title, expense.date)}</h2>
              <Money
                value={expense.total}
                currency={currency}
                minorUnits={minorUnits}
                variant="lg"
                kind={isZero ? "settled" : undefined}
              />
            </div>
          </div>
        </section>

        {/* the show-the-math breakdown (full shape; graceful empty when the live row is bare) */}
        <SharesTable
          breakdown={breakdown}
          persons={persons}
          currency={currency}
          minorUnits={minorUnits}
        />

        {/* the reconcile trust line — a STATIC server-confirmed signal, NOT a client computation */}
        <Reconcile>Доли сходятся с суммой счёта</Reconcile>
      </div>

      {/* ── SIDE COLUMN: actions + receipt ────────────────────────────────── */}
      <div className="col-side">
        {/* actions card — Delete (active) is replaced by Restore (disabled) */}
        <section className="card card-pad stack-3">
          <h3 className="t-heading" style={{ fontSize: 17 }}>
            Действия
          </h3>
          {isDisabled ? (
            <Button as="button" variant="secondary" block onClick={onRestore} disabled={restoring}>
              {restoring ? "Восстанавливаем…" : "Восстановить расход"}
            </Button>
          ) : (
            <>
              {/* UX-04 — the cheap fix, offered BEFORE the destructive one. Without it a typo in
                  the total cost a delete plus the whole seven-step survey again, which is why
                  people stopped correcting small mistakes at all. */}
              <Button
                as="a"
                href={`/trips/${tripId}/expenses/${expenseId}/edit`}
                variant="secondary"
                block
              >
                Изменить расход
              </Button>
              <Button as="button" variant="danger" block onClick={onOpenDelete}>
                Удалить расход
              </Button>
            </>
          )}
        </section>

        {/* receipt — the GET-detail contract now carries the FULL ReceiptRead (Plan 06-02), so we
            thread result.receipt straight in (null when none attached). The panel's prop is already
            ReceiptReadT | null, so it renders the thumbnail from the auth-gated url with zero adapter;
            its mutation-state fallback (WR-07) is now non-load-bearing on reload. */}
        <ReceiptPanel expenseId={expenseId} tripId={tripId} receipt={result.receipt ?? null} />
      </div>

      {/* the soft-delete sheet (only mountable while active) */}
      {!isDisabled ? (
        <DeleteExpenseSheet
          open={deleteOpen}
          expenseId={expenseId}
          tripId={tripId}
          onClose={onCloseDelete}
          onDeleted={onDeleted}
        />
      ) : null}
    </div>
  );
}

/**
 * Build a category id → display-name resolver from the trip's categories (GET /api/categories/,
 * Plan 06-03). The detail expense carries only the category id; this maps it to the REAL name. While
 * the categories query is loading (or for an unknown id) it falls back to a stable «#id» — never a
 * fabricated design name. Presentation only.
 */
function categoryNameResolver(
  categories: CategoryT[] | undefined,
): (categoryId: number) => string {
  const byId = new Map((categories ?? []).map((c) => [c.id, c.name]));
  return (categoryId) => {
    const name = byId.get(categoryId);
    // The trip's OWN name, verbatim (UX-10 — see the note in HistoryPage's resolver). The list
    // includes tombstoned categories, so a bill filed under a since-removed one still reads its
    // name here instead of «#id».
    return name ?? `#${categoryId}`;
  };
}

// --------------------------------------------------------------------------- //
// Loading — a detail-shaped skeleton (same layout, greyed; not empty/error).   //
// --------------------------------------------------------------------------- //
function DetailSkeleton() {
  return (
    <div className="detail-grid" aria-busy="true">
      <div className="col-main">
        <div className="card card-pad">
          <div className="cluster">
            <Skeleton width={72} height={24} radius={8} />
            <Skeleton width={110} height={16} />
          </div>
          <div className="total" style={{ marginTop: "var(--sp-4)", display: "flex", justifyContent: "space-between" }}>
            <Skeleton width={200} height={26} radius={8} />
            <Skeleton width={120} height={40} radius={10} />
          </div>
        </div>
        <div className="card" style={{ overflow: "hidden" }}>
          <Skeleton variant="balance-row" rows={4} />
        </div>
      </div>
      <div className="col-side">
        <div className="card card-pad stack-3">
          <Skeleton width={88} height={16} />
          <Skeleton width="100%" height={44} radius={8} />
        </div>
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Error — forbidden (no retry) / session / retryable. A 404 (foreign/not-found) //
// is treated as forbidden (deep-linking a foreign expense 404s, not 403).      //
// --------------------------------------------------------------------------- //
function DetailError({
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
  const status = (error as { response?: { status?: number } })?.response?.status;

  if (ui.kind === "forbidden" || status === 404) {
    return (
      <div className="page-narrow">
        <Banner
          kind="error"
          title="Расход не найден"
          action={
            <Button as="button" variant="secondary" size="sm" onClick={() => navigate(TRIPS_ROUTE)}>
              К списку поездок
            </Button>
          }
        >
          Возможно, он был удалён, или у вас нет доступа к этой поездке.
        </Banner>
      </div>
    );
  }

  if (ui.kind === "unauthorized") {
    return (
      <div className="page-narrow">
        <Banner kind="info">Сессия истекла. Перенаправляем на вход…</Banner>
      </div>
    );
  }

  return (
    <div className="page-narrow">
      <Banner
        kind="error"
        title="Что-то пошло не так"
        action={
          <Button as="button" variant="secondary" size="sm" onClick={onRetry} disabled={retrying}>
            {retrying ? "Повторяем…" : "Попробовать снова"}
          </Button>
        }
      >
        Не удалось загрузить разбор расхода.
      </Banner>
    </div>
  );
}

export default ExpenseDetailPage;
