// ShoppingListsPage.tsx — «Покупки» at /trips/:tripId/shopping (Ф5 Л1).
//
// The browse screen: every list a trip has, each answering the three questions you ask before
// walking into a shop — how much is left on it, is anyone in it right now, and when did it last
// move. Archived lists collapse to one line that links to the expense they became, because an
// archived list is no longer a thing to shop from; it is a receipt.
//
// It DISPLAYS server state only. The progress bar counts ROWS, never money, and the one money
// figure reachable from here (the archived line's expense) is opened on the expense card rather
// than restated as a number this screen would have to derive.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";

import { createShoppingList, listShoppingLists } from "../../api/shopping";
import { queryKeys } from "../../api/queryKeys";
import type { PersonT, ShoppingListT } from "../../api/dto";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { useSession } from "../../app/SessionProvider";
import { formatDayCompact, localDayOf } from "../../lib/dates";
import { domainMessage, toUiError } from "../../lib/errors";
import { itemsWord, participantsWord, pluralRu } from "../../lib/plural";
import { useScreenState } from "../../lib/screenState";
import { tripHrefFor } from "../../lib/tripNav";
import { useDelayedFlag } from "../../lib/useDelayedFlag";
import { useLogout } from "../../lib/useLogout";
import {
  AppShell,
  Avatar,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Icon,
  Input,
  Skeleton,
  Tag,
  Toast,
} from "../../components";
import { openItemsTotal } from "./badge";
import { freshness, presenceSentence } from "./listMeta";
import { ShoppingError } from "./ShoppingError";
import { useShoppingBadge } from "./useShoppingBadge";

/**
 * How often the browse screen re-reads while it is open.
 *
 * Slower than the list screen's 2s: this screen shows COUNTS, and a count that lags five seconds
 * behind is never wrong in a way anyone can act on. The tight loop belongs where the checkboxes
 * are.
 */
const LISTS_POLL_MS = 5_000;

/** «Чипы-пресеты имён» (Л1) — the names people actually use, one tap instead of typing. */
const PRESET_NAMES = ["Супермаркет", "Рынок", "Винный магазин", "Аптека"] as const;

/** The preset whose items are alcohol by default — the one name that carries a rule with it. */
const ALCOHOL_PRESET = "Винный магазин";

const CREATED_TOAST = "Список создан";
const NETWORK_ERROR = "Сервер не ответил. Попробуйте ещё раз.";
/** The Russian fallback for a rejection code `DOMAIN_MESSAGES` has no line for yet. */
const CREATE_FAILED = "Не удалось создать список. Попробуйте ещё раз.";

export function ShoppingListsPage() {
  const {
    tripId,
    trip,
    persons,
    currency,
    isError: tripFailed,
    error: tripError,
    retry: retryTrip,
    isRetrying,
  } = useActiveTrip();
  const { user } = useSession();
  const queryClient = useQueryClient();
  const signOut = useLogout();
  const navigate = useNavigate();
  const badges = useShoppingBadge(tripId);

  const [draftName, setDraftName] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lists = useQuery({
    queryKey: queryKeys.shoppingLists(tripId),
    queryFn: () => listShoppingLists(tripId),
    enabled: Number.isFinite(tripId),
    refetchInterval: LISTS_POLL_MS,
  });

  const create = useMutation({
    mutationFn: (payload: { name: string; is_alcohol: boolean }) =>
      createShoppingList({ trip: tripId, ...payload }),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.shoppingLists(tripId) });
      setError(null);
      setDraftName("");
      setToast(CREATED_TOAST);
      // Straight into the new list: the only reason to create one is to start putting things in it.
      navigate(`/trips/${tripId}/shopping/${created.id}`);
    },
    onError: (e: unknown) => {
      const ui = toUiError(e);
      // NEVER `ui.detail`. That is the ENGINE's sentence — English, written for a log — and this
      // screen is read in a supermarket. `domainMessage` maps the CODE (the part that is a
      // contract) to Russian; an unmapped code is a line to add to DOMAIN_MESSAGES, not a licence
      // to print English at a shopper. Same rule as `useTickQueue`.
      setError(ui.kind === "domain" ? domainMessage(ui.code, CREATE_FAILED) : NETWORK_ERROR);
    },
  });

  const data = lists.data ?? [];
  const active = data.filter((row) => row.state === "active");
  const archived = data.filter((row) => row.state === "archived");
  const openTotal = openItemsTotal(data);

  const { state, error: failure } = useScreenState({
    isError: lists.isError || tripFailed,
    isLoading: lists.isLoading,
    ready: Boolean(currency),
    isEmpty: data.length === 0,
    // Latched WITH the reading: react-query nulls `error` the moment a retry refetches a
    // query that holds no data, and toUiError(null) is a retryable — which would flip a 403
    // no-access reading into a «Повторить» button mid-refetch. See useScreenState.
    error: lists.isError ? lists.error : tripError,
    // The latch is about THIS trip — `/trips/:tripId/*` re-renders without unmounting when
    // the id changes, so without this the previous one's error would outlive it. See useScreenState.
    resetKey: tripId,
  });
  const showSkeleton = useDelayedFlag(state === "loading");

  return (
    <AppShell
      active="shopping"
      title="Покупки"
      subtitle={
        openTotal > 0
          ? // The VERB agrees as well as the noun: «1 пункт ждёт», «2 пункта ждут». A template
            // that only inflects the noun is the tell that a sentence was assembled, not written.
            `${openTotal} ${itemsWord(openTotal)} ${pluralRu(openTotal, "ждёт", "ждут", "ждут")} покупки · синхронизируется у всех`
          : "Общие списки — синхронизируется у всех"
      }
      tripName={trip?.name}
      currency={currency || undefined}
      tripMeta={
        currency ? `${currency} · ${persons.length} ${participantsWord(persons.length)}` : undefined
      }
      accountName="Аккаунт"
      accountEmail={user?.email}
      hrefFor={tripHrefFor(tripId)}
      settingsHref={`/trips/${tripId}/settings`}
      badges={badges}
      onLogout={signOut.run}
    >
      {error ? <Banner kind="error">{error}</Banner> : null}

      {state === "error" ? (
        <ShoppingError
          error={failure}
          onRetry={() => {
            if (lists.isError) void lists.refetch();
            if (tripFailed) retryTrip();
          }}
          retrying={lists.isFetching || isRetrying}
        />
      ) : state === "loading" ? (
        showSkeleton ? (
          <div className="shop-lists">
            <Skeleton height={104} radius={12} />
            <Skeleton height={104} radius={12} />
          </div>
        ) : null
      ) : (
        <>
          {state === "empty" ? (
            <EmptyState title="Списков пока нет">
              Создайте общий список — все участники увидят его сразу и смогут отмечать купленное.
            </EmptyState>
          ) : (
            <div className="shop-lists">
              {active.map((row) => (
                <ListCard key={row.id} row={row} tripId={tripId} persons={persons} />
              ))}
              {archived.length > 0 ? (
                <>
                  <div className="section-label">
                    <h2 className="t-heading">Архив</h2>
                  </div>
                  {archived.map((row) => (
                    <ArchivedRow key={row.id} row={row} tripId={tripId} />
                  ))}
                </>
              ) : null}
            </div>
          )}

          {/* ── «+ Новый список» + preset name chips (Л1) ─────────────────── */}
          {/* A preset whose list already exists is not offered: tapping it would make a second
              «Супермаркет», and from then on nobody can tell which one to put the olives in. */}
          <section className="shop-presets" aria-label="Создать список">
            {PRESET_NAMES.filter(
              (name) => !active.some((row) => row.name === name),
            ).map((name) => (
              <button
                key={name}
                type="button"
                className="shop-preset"
                disabled={create.isPending}
                onClick={() => create.mutate({ name, is_alcohol: name === ALCOHOL_PRESET })}
              >
                {name}
              </button>
            ))}
          </section>

          <Card className="shop-new">
            <div className="card-pad">
              <Field htmlFor="new-list-name" label="Своё имя списка">
                <Input
                  id="new-list-name"
                  value={draftName}
                  placeholder="Например, «Пляж»"
                  maxLength={80}
                  onChange={(e) => setDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && draftName.trim() && !create.isPending) {
                      e.preventDefault();
                      create.mutate({ name: draftName.trim(), is_alcohol: false });
                    }
                  }}
                />
              </Field>
              <Button
                variant="primary"
                disabled={!draftName.trim() || create.isPending}
                onClick={() => create.mutate({ name: draftName.trim(), is_alcohol: false })}
              >
                <Icon name="add" size={16} />
                Новый список
              </Button>
            </div>
          </Card>
        </>
      )}

      {toast ? (
        <Toast kind="success" onDismiss={() => setToast(null)}>
          {toast}
        </Toast>
      ) : null}
    </AppShell>
  );
}

// --------------------------------------------------------------------------- //
// One active list (Л1 card).
// --------------------------------------------------------------------------- //
function ListCard({
  row,
  tripId,
  persons,
}: {
  row: ShoppingListT;
  tripId: number;
  persons: PersonT[];
}) {
  const bought = row.total_count - row.open_count;
  // A list with no rows yet has no progress to show; 0% is honest and 0/0 is not a division.
  const percent = row.total_count > 0 ? Math.round((bought / row.total_count) * 100) : 0;
  const presence = presenceSentence(row.present, persons);
  const meta =
    [presence, freshness(row.updated_at)].filter(Boolean).join(" · ") ||
    (row.is_alcohol ? "пункты этого списка — алкоголь по умолчанию" : "");

  return (
    <Link
      className="card card-pad card-link shop-card"
      to={`/trips/${tripId}/shopping/${row.id}`}
      aria-label={`${row.name}, куплено ${bought} из ${row.total_count}`}
    >
      <div className="shop-card-head">
        <span className="shop-card-name">{row.name}</span>
        {row.present.length > 0 ? (
          <>
            <span className="shop-row-who">
              {row.present.slice(0, 3).map((personId) => (
                <Avatar
                  key={personId}
                  size="sm"
                  personId={personId}
                  name={persons.find((p) => p.id === personId)?.display_name}
                />
              ))}
            </span>
            <span className="shop-live-dot" aria-hidden="true" />
          </>
        ) : null}
        {row.is_alcohol ? <Tag className="tag-alcohol">алкоголь</Tag> : null}
      </div>

      <div className="shop-progress">
        <span className="shop-bar" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </span>
        <span className="shop-progress-count">
          {bought} из {row.total_count}
        </span>
      </div>

      {meta ? <div className="shop-card-meta">{meta}</div> : null}
    </Link>
  );
}

// --------------------------------------------------------------------------- //
// One archived list (Л1 — «Рынок · архив · куплено 21.08 · расход создан»).
// --------------------------------------------------------------------------- //
function ArchivedRow({ row, tripId }: { row: ShoppingListT; tripId: number }) {
  // `archived_at` is the server's UTC INSTANT, and this line prints a calendar DAY: a till closed
  // at 00:30 in Athens is still yesterday in UTC, and unlike the freshness label this date never
  // goes stale — it stays wrong on the archived line for the rest of the trip.
  const when = row.archived_at ? formatDayCompact(localDayOf(row.archived_at)) : "";
  // The bill this list became can be DELETED after the fact (the receipt was voided at the till,
  // the charge turned out to be personal). That does NOT cost the line its link: `retrieve` reads
  // through `all_objects` (ExpenseViewSet._ALL_OBJECTS_ACTIONS), so the card answers 200 with
  // `status: "disabled"` and the detail screen draws the tombstone — reason, who deleted it, and
  // «Восстановить». This line is the ONLY place the list remembers which bill it became, so
  // muting it would be cutting the person off from the one door that undoes the deletion. What
  // the line owes them instead is honesty about where the arrow goes, hence the subtitle below.
  const expenseGone = row.expense_status === "disabled";
  const opensExpense = row.expense !== null;
  const body = (
    <>
      <span className="ico" aria-hidden="true">
        <Icon name="check-circle" size={18} />
      </span>
      <span className="txt">
        <span className="nm">
          {row.name} <span className="t-caption">архив</span>
        </span>
        <span className="sb">
          {when ? `куплено ${when}` : "куплено"}
          {expenseGone
            ? " · расход удалён · открыть и вернуть"
            : row.expense
              ? " · расход создан"
              : ""}
        </span>
      </span>
      {opensExpense ? <Icon name="arrow" size={16} /> : null}
    </>
  );

  // An archived list without an expense (closed by hand) is not a link — there is nothing to open,
  // and a link that goes nowhere is worse than a line that does not pretend to. A DELETED expense
  // is a different case: the row on the other side exists, it just carries a tombstone.
  return opensExpense ? (
    <Link className="shop-archived" to={`/trips/${tripId}/expenses/${row.expense}`}>
      {body}
    </Link>
  ) : (
    <div className="shop-archived">{body}</div>
  );
}

export default ShoppingListsPage;
