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

import { getExpense, restoreExpense, returnDeposit } from "../../api/expenses";
import { listCategories } from "../../api/trips";
import { invalidateLedger, queryKeys } from "../../api/queryKeys";
import { formatDayCompact, formatDayNumeric } from "../../lib/dates";
import { toUiError } from "../../lib/errors";
import { participantsWord, peopleWord, pluralRu } from "../../lib/plural";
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
  CategoryIcon,
  ErrorState,
  Money,
  Skeleton,
  Toast,
} from "../../components";
import type { BookingOutcomeT, CategoryT, ExpenseDetailT, PersonT } from "../../api/dto";
import { SharesTable } from "./SharesTable";
import type { SharesBreakdown } from "./SharesTable";
import { ReceiptPanel } from "./ReceiptPanel";
import { ShoppingComposition } from "./ShoppingComposition";
import { DeleteExpenseSheet } from "./DeleteExpenseSheet";
import { BookingPanel } from "./BookingPanel";
import { CancelBookingSheet } from "./CancelBookingSheet";
import { ExpenseThread } from "./ExpenseThread";
import { SettleBookingSheet } from "./SettleBookingSheet";
import { StayPanel } from "./StayPanel";
import styles from "./ExpenseDetailPage.module.css";

const TRIPS_ROUTE = "/trips";
const DELETED_TOAST = "Расход скрыт";
const RESTORED_TOAST = "Расход восстановлен";
const SETTLED_TOAST = "Остаток внесён";
const DEPOSIT_TOAST = "Залог отмечен возвращённым";
// A descriptive, accountable reason for a one-click restore (ACCOUNTS-AUDIT-COMMON-2: restore is an
// accountable enable that requires a non-blank reason server-side).
const RESTORE_REASON = "Восстановлено из карточки расхода";

/** The HTTP status carried by an axios-style error, if there is a response at all. */
function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } } | null | undefined)?.response?.status;
}

/** A 404/403 — the server ANSWERED; repeating the question cannot change the answer. */
function isClientAnswer(error: unknown): boolean {
  const status = statusOf(error);
  return status === 404 || status === 403;
}

/** True for the 404 the active-only `retrieve` returns once a row is soft-deleted. */
function isNotFound(error: unknown): boolean {
  return statusOf(error) === 404;
}


/** A calm Money kind for the header total — settled (grey) at €0.00, else the neutral base. */
function headerTotalIsZero(total: string): boolean {
  return /^\+?-?0(\.0+)?$/.test(total.trim());
}

/**
 * The card's heading: the bill's own name when it has one, else its category.
 *
 * The rule that matters is the one underneath it — NOTHING IS SAID TWICE ON THE CARD. The heading
 * takes the most specific label available, and the meta line below carries whatever the heading
 * did not: for «Ужин в таверне» that is «Еда · 2 мая, сб · платил Женя», and for an unnamed bill
 * headed «Еда» it is just «2 мая, сб · платил Женя». Both earlier versions of this card broke that
 * rule in one direction or the other — first «Еда» over «Еда», then «Расход 2 мая» over a meta
 * line that also said the date.
 */
function expenseHeading(title: string, categoryName: string): string {
  return title.trim() || categoryName;
}

export function ExpenseDetailPage() {
  const queryClient = useQueryClient();
  const {
    tripId,
    trip,
    persons,
    currency,
    minorUnits,
    // The screen gates its success render on `currency`, which ONLY the trip query supplies — so
    // without its error the page sat on the skeleton forever whenever GET /trips/:id/ failed while
    // the expense itself loaded fine. The other three read screens fold this in; this one did not,
    // which is exactly the trap ActiveTripProvider documents.
    isError: tripFailed,
    error: tripError,
    retry: retryTrip,
    isRetrying: tripRetrying,
  } = useActiveTrip();
  const { user } = useSession();
  const { expenseId: expenseIdParam } = useParams<{ expenseId: string }>();
  const expenseId = Number(expenseIdParam);
  // FE-FEATURES-REST-4: the route has no numeric constraint, so a non-numeric :expenseId yields NaN.
  // The query is then disabled (not loading, not error, no data) and the render fell through to a
  // BLANK page. Guard it so a bad deep-link shows the existing «Расход не найден» banner instead.
  const validExpenseId = Number.isFinite(expenseId);

  // «We hid this row ourselves, just now.» The server's `retrieve` is ACTIVE-ONLY, so the re-fetch
  // the soft-delete fires comes back 404 — and the error rung of the screen ladder outranks data,
  // which turned the card the user was reading into the red «Расход не найден … или у вас нет
  // доступа к этой поездке»: an access-denial reading for an action they had just taken on purpose,
  // with the «Восстановить» the sheet promised unreachable on this screen. When the backend starts
  // serving the disabled row (adding `retrieve` to the all-objects actions), the query answers 200
  // with status:"disabled", this flag never comes into play, and the normal disabled branch renders
  // instead — so the two fixes compose rather than collide.
  const [selfDeleted, setSelfDeleted] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [settleOpen, setSettleOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const query = useQuery({
    queryKey: queryKeys.expense(tripId, expenseId),
    queryFn: () => getExpense(expenseId),
    enabled: Number.isFinite(tripId) && Number.isFinite(expenseId),
    // A 404/403 is an ANSWER, not a blip: retrying it three times with backoff only delays the
    // reading by seconds (which is exactly what the post-delete re-fetch spent doing). Server
    // faults and network drops keep the default retries.
    retry: (failureCount, error) => !isClientAnswer(error) && failureCount < 3,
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
      // `reminders` rides along inside `invalidateLedger` (api/queryKeys) for the same reason the
      // delete path needs it: a restore puts an open booking BACK into GET /trips/:id/reminders/,
      // and that key is deliberately separate from `balances`, so nothing else brings the banner
      // back. The expense's own row is added here because only this caller knows the id.
      setSelfDeleted(false);
      await Promise.all([
        invalidateLedger(queryClient, tripId),
        queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
      ]);
      setToast(RESTORED_TOAST);
    },
    // FE-FEATURES-REST-3: surface a failed restore (5xx / network / a 409 NOT_DISABLED) instead of
    // silently re-enabling the button — the page comment promised "a 409 → a calm conflict".
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "conflict") {
        // NOT_DISABLED — somebody else restored it, or an earlier attempt of ours committed and
        // lost its answer. Either way THIS PAGE is the stale copy: it is still rendering the
        // struck-through head and offering «Восстановить» for a row that is already active. So
        // the same views the success path invalidates are invalidated here, and `selfDeleted` —
        // the local override that keeps the deleted reading up after our own delete — is dropped.
        setSelfDeleted(false);
        void invalidateLedger(queryClient, tripId);
        void queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) });
        setToast("Расход уже активен — восстанавливать не нужно.");
        return;
      }
      setToast("Не удалось восстановить расход. Попробуйте ещё раз.");
    },
  });

  // «Вернули залог» is a one-tap mark with no form behind it, so it lives here as a page-level
  // mutation rather than in a sheet — a confirm dialog for a reversible bookkeeping note would be
  // ceremony. It IS audited server-side, so the trail exists either way.
  const depositReturn = useMutation({
    mutationFn: () => returnDeposit(expenseId),
    onSuccess: async () => {
      // DELIBERATELY NOT `invalidateLedger`. Returning the deposit is a FACT, not a money movement
      // (services.return_deposit only stamps deposit_returned_at/_by): no payment moves, no total
      // changes, the booking keeps its status, and the history row's BookingSummary carries only
      // status/outcome/full_price — so history, reports and reminders cannot have gone stale here.
      // The card is the one view that shows the stamp; `balances` stays as the cheap belt-and-braces.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
      ]);
      setToast(DEPOSIT_TOAST);
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "conflict") {
        // DEPOSIT_ALREADY_RETURNED. The stamp exists — that is what the 409 means — so the panel
        // still drawing «не делится · вернут при выезде» next to a live «Вернули» button is
        // out of date. The same two keys the success path names, for the same reason it names
        // exactly those two: returning a deposit is a FACT, not a money movement.
        void queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) });
        setToast("Залог уже отмечен возвращённым.");
        return;
      }
      setToast("Не удалось отметить залог. Попробуйте ещё раз.");
    },
  });

  const tripName = trip?.name;
  const hrefFor = tripHrefFor(tripId);
  // Ф5 — the «Покупки» nav cell carries the number of unbought rows, and it has to move while
  // someone else is shopping, so it is a query rather than a prop threaded from anywhere.
  const badges = useShoppingBadge(tripId);

  // The success render needs the trip currency for <Money>; the expense query can resolve before
  // the trip query, leaving currency "" (Intl would throw). The shared ladder folds that in.
  const { state, error: failure } = useScreenState({
    isError: query.isError || tripFailed,
    isLoading: query.isLoading,
    ready: Boolean(currency),
    // A card always has something to show once it loads — there is no empty reading here.
    isEmpty: false,
    // Latched WITH the reading: react-query nulls `error` the moment a retry refetches a
    // query that holds no data, and toUiError(null) is a retryable — which would flip a 403
    // no-access reading into a «Повторить» button mid-refetch. See useScreenState.
    error: query.isError ? query.error : tripError,
    // The latch is about THIS expense — `/trips/:tripId/*` re-renders without unmounting when
    // the id changes, so without this the previous one's error would outlive it. See useScreenState.
    resetKey: expenseId,
  });
  const showSkeleton = useDelayedFlag(state === "loading" && validExpenseId);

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
      badges={badges}
      settingsHref={`/trips/${tripId}/settings`}
    >
      {!validExpenseId ? (
        // A non-numeric :expenseId is a not-found deep-link — reuse the 404 «Расход не найден» banner.
        <DetailError error={{ response: { status: 404 } }} onRetry={() => {}} retrying={false} />
      ) : state === "loading" ? (
        showSkeleton ? (
          <DetailSkeleton />
        ) : null
      ) : selfDeleted && isNotFound(query.error) ? (
        // We hid it; the detail is gone from the active manager. Say so calmly, and keep the undo
        // in reach — the row is one restore away and its reason is already in the audit log.
        <div className="page-narrow">
          <Banner
            kind="info"
            title="Расход скрыт"
            action={
              <Button
                as="button"
                variant="secondary"
                size="sm"
                onClick={() => restore.mutate()}
                disabled={restore.isPending}
              >
                {restore.isPending ? "Восстанавливаем…" : "Восстановить расход"}
              </Button>
            }
          >
            Расход удалён и не участвует в балансах. Причина записана в историю правок — его можно
            восстановить.
          </Banner>
        </div>
      ) : state === "error" ? (
        <DetailError
          error={failure}
          onRetry={() => {
            if (query.isError) void query.refetch();
            if (tripFailed) retryTrip();
          }}
          retrying={query.isFetching || tripRetrying}
        />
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
          onDeleted={() => {
            setSelfDeleted(true);
            setToast(DELETED_TOAST);
          }}
          onRestore={() => restore.mutate()}
          restoring={restore.isPending}
          settleOpen={settleOpen}
          onOpenSettle={() => setSettleOpen(true)}
          onCloseSettle={() => setSettleOpen(false)}
          onSettled={() => setToast(SETTLED_TOAST)}
          cancelOpen={cancelOpen}
          onOpenCancel={() => setCancelOpen(true)}
          onCloseCancel={() => setCancelOpen(false)}
          onCancelled={(outcome) =>
            setToast(outcome === "refunded" ? "Бронь отменена, деньги вернулись" : "Бронь отменена")
          }
          viewerPersonId={persons.find((p) => p.user === user?.id)?.id}
          onReturnDeposit={() => depositReturn.mutate()}
          returningDeposit={depositReturn.isPending}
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
  settleOpen,
  onOpenSettle,
  onCloseSettle,
  onSettled,
  cancelOpen,
  onOpenCancel,
  onCloseCancel,
  onCancelled,
  viewerPersonId,
  onReturnDeposit,
  returningDeposit,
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
  settleOpen: boolean;
  onOpenSettle: () => void;
  onCloseSettle: () => void;
  onSettled: () => void;
  cancelOpen: boolean;
  onOpenCancel: () => void;
  onCloseCancel: () => void;
  onCancelled: (outcome: BookingOutcomeT) => void;
  viewerPersonId?: number;
  onReturnDeposit: () => void;
  returningDeposit: boolean;
}) {
  const { expense } = result;
  const booking = result.booking ?? null;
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
    personal_component: result.breakdown.personal_component ?? null,
    // DISTINCT people, matching what `split_expense` divides over and what `food_per_eater`
    // was just fixed to divide by. Counting the rows instead let a duplicated participation
    // render «на двоих — по €100.00» over a share table with one €100.00 row, and
    // «Юля и Юля» in the alcohol sentence.
    ate: [...new Set(result.participations.filter((p) => p.ate).map((p) => p.person))],
    drank: [...new Set(result.participations.filter((p) => p.drank).map((p) => p.person))],
    // The WALLET-keyed figure (per_payer_paid), never the person-keyed `payments` rows — the
    // roll-up rows below are payer nodes, and a dependent's payment lives under their payer.
    //
    // `undefined` is passed through DELIBERATELY when the server omitted the field: an absent
    // list means "we do not know who fronted what", and collapsing it to `[]` would make every
    // wallet read «не платил» — the same self-contradiction beside «получает» that reading the
    // person-keyed rows produced, just reached from a deploy skew instead.
    paid: result.breakdown.per_payer_paid?.map((p) => ({ id: p.payer, amount: p.amount })),
    // Ф2's personal line items, normalised to the `person` key the rest of the breakdown uses.
    // The DTO accepts either spelling, because Ф2 owns which one the server sends; an item that
    // names neither is dropped rather than rendered against «#undefined».
    personal: (result.personal_items ?? []).flatMap((item) => {
      const person = item.person ?? item.member_id;
      return typeof person === "number"
        ? [{ person, amount: item.amount, title: item.title ?? null }]
        : [];
    }),
  };

  const categoryName = categoryNameOf(expense.category);
  const paidBy = payerSentence(result, persons);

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

        {/* The header card: what this bill was, when, who fronted it, and what it came to.
            The heading is the bill's OWN name; an unnamed bill is titled by its day rather than
            by its category, which the meta line beside it already says — «Еда» over «Еда» was the
            card telling you the same thing twice. The «активен» status pill is gone: a card that
            is not struck through is active, and a badge asserting the default state on every
            healthy bill is noise. */}
        <section className={`card ${styles.headCard}`}>
          <div className={`detail-head ${isDisabled ? "disabled" : ""}`}>
            <span className="glyph-tile lg accent" aria-hidden="true">
              <CategoryIcon name={categoryName} size={22} />
            </span>
            <span className="head-main">
              <h2 className="ttl">{expenseHeading(expense.title, categoryName)}</h2>
              {/* One meta line answers what the heading did not: what kind of spending (only when
                  the bill has its own name), when, and whose money went out. */}
              <span className="head-meta">
                {[
                  expense.title.trim() ? categoryName : null,
                  // Ф6 — a STAY is located by its dates, not by the day it was booked: «20.08 →
                  // 26.08 · 6 ночей» is what tells you which nights this is. Every other expense
                  // keeps saying when it happened.
                  stayMeta(booking) ?? formatDayCompact(expense.date),
                  paidBy,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </div>
          <div className="head-total">
            <span className="ht-label">итого по счёту</span>
            <Money
              value={expense.total}
              currency={currency}
              minorUnits={minorUnits}
              variant="lg"
              kind={isZero ? "settled" : undefined}
            />
          </div>
        </section>

        {/* Ф6 — the booking block sits directly under the header, because it REFRAMES the number
            the header just showed: «итого по счёту €50.00» is the deposit, and «€50.00 из €240.00»
            is what that actually means. Any further down and the reader has already mis-read the
            total. Its actions are withheld from a soft-deleted expense — restoring it comes first. */}
        {booking ? (
          <BookingPanel
            booking={booking}
            persons={persons}
            payments={result.payments}
            expenseDate={expense.date}
            perHeadNow={result.breakdown.food_per_eater ?? null}
            currency={currency}
            minorUnits={minorUnits}
            onSettle={isDisabled ? undefined : onOpenSettle}
            onCancel={isDisabled ? undefined : onOpenCancel}
          />
        ) : null}

        {/* Ф6 — the place: address, listing, deposit. Renders nothing unless the booking carries
            at least one of them, so an excursion never shows an empty stay card. */}
        {booking ? (
          <StayPanel
            booking={booking}
            persons={persons}
            currency={currency}
            minorUnits={minorUnits}
            onReturnDeposit={isDisabled ? undefined : onReturnDeposit}
            returning={returningDeposit}
          />
        ) : null}

        {/* the show-the-math breakdown (full shape; graceful empty when the live row is bare) */}
        <SharesTable
          breakdown={breakdown}
          total={expense.total}
          persons={persons}
          currency={currency}
          minorUnits={minorUnits}
        />

        {/* Ф5 Л5 — «Что купили»: the rows that went through the till, when this bill came from a
            shopping-list checkout. It sits between the split and the receipt because it answers
            the same question a receipt photo does, and a bill that HAS a composition usually has
            no photo. Absent (null) for every hand-entered expense, and the section is simply not
            rendered — a header with nothing under it is the Ф0 finding. */}
        {result.shopping ? (
          <ShoppingComposition shopping={result.shopping} tripId={tripId} />
        ) : null}

        {/* Ф6 — «Обсуждение». Only for a booking: an ordinary taverna bill has nothing anyone
            needs to coordinate about, and a chat box under every €23 market run would be noise on
            every card in the trip. Placed after the split and before the receipt, matching the
            reading order of the Ж2 mockup. */}
        {booking ? (
          <ExpenseThread expenseId={expenseId} tripId={tripId} persons={persons} />
        ) : null}

        {/* The receipt sits ABOVE the actions: attaching a photo is something you do while the
            bill is fresh, and it used to live in a side column that on a phone rendered after
            «Удалить расход» — the destructive control between you and the routine one. */}
        <ReceiptPanel expenseId={expenseId} tripId={tripId} receipt={result.receipt ?? null} />

        {/* Actions last, and in that order: the cheap fix before the destructive one (UX-04 —
            without «Изменить», a typo in the total cost a delete plus the whole survey again,
            which is why people stopped correcting small mistakes at all). */}
        <section className={`card card-pad stack-3 ${styles.actions}`}>
          <h3 className="t-heading" style={{ fontSize: 17 }}>
            Действия
          </h3>
          {isDisabled ? (
            <Button as="button" variant="secondary" block onClick={onRestore} disabled={restoring}>
              {restoring ? "Восстанавливаем…" : "Восстановить расход"}
            </Button>
          ) : (
            <>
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

      {/* Ф6 — the two booking sheets. Mounted only for an ACTIVE booking, for the same reason the
          delete sheet is: there is no legal action to confirm on a row that is already hidden. */}
      {booking && !isDisabled ? (
        <>
          <SettleBookingSheet
            open={settleOpen}
            expenseId={expenseId}
            tripId={tripId}
            booking={booking}
            persons={persons}
            viewerPersonId={viewerPersonId}
            onClose={onCloseSettle}
            onSettled={onSettled}
          />
          <CancelBookingSheet
            open={cancelOpen}
            expenseId={expenseId}
            tripId={tripId}
            title={expense.title.trim() || categoryName}
            paid={booking.paid}
            currency={currency}
            minorUnits={minorUnits}
            onClose={onCloseCancel}
            onCancelled={onCancelled}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * «20.08 → 26.08 · 6 ночей» — the stay's own dates, or null for anything that is not one.
 *
 * The nights count is the SERVER's (`booking.nights`); this only formats. Both dates are plain
 * calendar days, and a range wants the bare numeric form — see `formatDayNumeric`.
 */
function stayMeta(booking: ExpenseDetailT["booking"]): string | null {
  if (!booking?.check_in || !booking.check_out) return null;
  const span = `${formatDayNumeric(booking.check_in)} → ${formatDayNumeric(booking.check_out)}`;
  return booking.nights === null
    ? span
    : `${span} · ${booking.nights} ${nightsWord(booking.nights)}`;
}

/** «6 ночей» / «1 ночь» / «2 ночи». */
function nightsWord(n: number): string {
  return pluralRu(n, "ночь", "ночи", "ночей");
}

/**
 * «платил Женя» / «платили Женя и Толя» / «платил Галя (через Женю)» — the third fact the header
 * meta line carries.
 *
 * The «(через …)» clause exists because the money and the person can come apart: a dependent can
 * physically hand over the cash while the wallet it settles against belongs to someone else. The
 * card is the one place that distinction is worth a few words, and leaving it out made the roll-up
 * below look like it had picked the wrong person.
 *
 * Names stay NOMINATIVE except inside «через», where the accusative is derivable for the -а/-я
 * endings and left alone otherwise — the same restraint AvatarPair's caption applies.
 */
function payerSentence(result: ExpenseDetailT, persons: PersonT[]): string | null {
  const byId = new Map(persons.map((p) => [p.id, p]));
  // DISTINCT people: the engine explicitly supports one person paying in several rows — two card
  // taps aggregate to one payer (CC-63) — and a one-to-one map rendered «платили Женя и Женя».
  const payers = [...new Set(result.payments.map((p) => p.payer))]
    .map((id) => byId.get(id))
    .filter((p): p is PersonT => !!p);
  if (payers.length === 0) return null;

  const verb = payers.length === 1 ? "платил" : "платили";
  const names = payers.map((p) => {
    const through = p.settled_by != null ? byId.get(p.settled_by) : undefined;
    return through ? `${p.display_name} (через ${accusative(through.display_name)})` : p.display_name;
  });
  if (names.length === 1) return `${verb} ${names[0]}`;
  if (names.length === 2) return `${verb} ${names[0]} и ${names[1]}`;
  // A count needs its noun — «и ещё 2» reads as a truncation, not as two people.
  const rest = names.length - 1;
  return `${verb} ${names[0]} и ещё ${rest} ${peopleWord(rest)}`;
}

/** «Женя» → «Женю», «Галя» → «Галю». Anything else is left alone (a mangled name is worse). */
function accusative(name: string): string {
  const trimmed = name.trim();
  if (trimmed.endsWith("я")) return `${trimmed.slice(0, -1)}ю`;
  if (trimmed.endsWith("а")) return `${trimmed.slice(0, -1)}у`;
  return trimmed;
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
    <div className="detail-grid" data-state="loading">
      <div className="col-main">
        <div className={`card ${styles.headCard}`}>
          <div className="detail-head">
            <Skeleton width={44} height={44} radius={12} />
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
              <Skeleton width="55%" height={20} />
              <Skeleton width="70%" height={13} />
            </div>
          </div>
          <div className="head-total">
            <Skeleton width={96} height={13} />
            <Skeleton width={150} height={38} radius={10} />
          </div>
        </div>
        <div className="card" style={{ overflow: "hidden" }}>
          <Skeleton variant="balance-row" rows={4} />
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

  // 5xx / network → the SAME full-height retryable state the other three screens use. A thin red
  // strip above an empty page was the Ф0 finding: a failed load has to occupy the space the answer
  // would have, or it reads as "there is nothing here".
  return (
    <div className="page-narrow">
      <ErrorState variant="retry" onRetry={onRetry} retrying={retrying}>
        Не удалось загрузить разбор расхода.
      </ErrorState>
    </div>
  );
}

export default ExpenseDetailPage;
