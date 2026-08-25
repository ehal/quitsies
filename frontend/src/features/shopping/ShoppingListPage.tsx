// ShoppingListPage.tsx — one list at /trips/:tripId/shopping/:listId (Ф5 Л2/Л3).
//
// The screen people actually stand in a shop holding. Three mechanics carry it, and each exists
// because of something that goes wrong without it:
//
//   LIVE (poll, 2s + ETag). Two people shop the same list from opposite ends of the supermarket.
//     Without the poll they buy the olives twice. The 304 makes a 2-second loop cheap enough to
//     leave running (api/shopping.readList).
//   PRESENCE (heartbeat, 15s). «Толя и Вика сейчас в списке» is what stops the third person from
//     starting on the same aisle.
//   GRACE (1.5s). A ticked row does NOT move to the basket immediately — «успеть отменить
//     случайный тап, не ловя ускакавшую строку». A thumb on a moving list is how the wrong thing
//     gets ticked, and then the row you meant is somewhere else entirely.
//
// Offline is the fourth, and it lives in useTickQueue: a tap with no signal is kept, shown, and
// sent on reconnect, with the same last-write-wins rule the server applies.
//
// NO MONEY IS COMPUTED HERE. The checkout sheet takes a total the person reads off the receipt and
// hands it to the server; this screen never adds anything up.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";

import { addItems, forgetListCache, readList, sendHeartbeat } from "../../api/shopping";
import type { ItemDraft } from "../../api/shopping";
import { queryKeys } from "../../api/queryKeys";
import type { ListItemT, PersonT } from "../../api/dto";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { useSession } from "../../app/SessionProvider";
import { domainMessage, toUiError } from "../../lib/errors";
import { participantsWord } from "../../lib/plural";
import { useScreenState } from "../../lib/screenState";
import { tripHrefFor } from "../../lib/tripNav";
import { useDelayedFlag } from "../../lib/useDelayedFlag";
import { useLogout } from "../../lib/useLogout";
import {
  AppShell,
  Avatar,
  Banner,
  Button,
  EmptyState,
  Icon,
  Skeleton,
  Tag,
  Toast,
} from "../../components";
import { CheckoutSheet } from "./CheckoutSheet";
import { applyQueue } from "./queue";
import { QuickAdd } from "./QuickAdd";
import { presenceSentence } from "./listMeta";
import { ShoppingError } from "./ShoppingError";
import { useShoppingBadge } from "./useShoppingBadge";
import { OFFLINE_HINT, useTickQueue } from "./useTickQueue";

/** «чужие галочки видны через ~1–2 с» — the brief's own number. */
const LIST_POLL_MS = 2_000;

/** Heartbeat cadence. Three of these fit inside the server's 45s presence window. */
const HEARTBEAT_MS = 15_000;

/** «Отмеченное уезжает вниз … с задержкой ~1.5 с». */
export const MOVE_DELAY_MS = 1_500;

const ADDED_TOAST = "Добавлено";
const NETWORK_ERROR = "Сервер не ответил. Попробуйте ещё раз.";
/** The Russian fallback for a rejection code `DOMAIN_MESSAGES` has no line for yet. */
const ADD_FAILED = "Не удалось добавить пункты. Попробуйте ещё раз.";

export function ShoppingListPage() {
  const {
    tripId,
    trip,
    persons,
    currency,
    payerNodes,
    isError: tripFailed,
    error: tripError,
    retry: retryTrip,
    isRetrying,
  } = useActiveTrip();
  const { user } = useSession();
  const { listId: listIdParam } = useParams<{ listId: string }>();
  const listId = Number(listIdParam);
  const validListId = Number.isFinite(listId);
  const queryClient = useQueryClient();
  const signOut = useLogout();
  const navigate = useNavigate();
  const badges = useShoppingBadge(tripId);

  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);

  const detail = useQuery({
    queryKey: queryKeys.shoppingList(listId),
    queryFn: () => readList(listId),
    enabled: validListId,
    refetchInterval: LIST_POLL_MS,
  });

  // The conditional-GET validator is per list and per session; dropping it on unmount keeps a
  // long-lived tab from holding tags for lists nobody is looking at any more.
  useEffect(() => () => forgetListCache(listId), [listId]);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.shoppingList(listId) });
    // The nav badge reads a different key, and a tick that does not move it reads as a stuck badge.
    void queryClient.invalidateQueries({ queryKey: queryKeys.shoppingLists(tripId) });
  }, [queryClient, listId, tripId]);

  const serverItems = detail.data?.items;
  // `dataUpdatedAt`, not the payload: a quiet poll returns the SAME items object (the 304 path in
  // api/shopping.readList), and the queue's retry needs to know the network answered, not that
  // somebody else edited a row.
  // `user?.id` — the queue is persisted per DEVICE, and a tab that dies between a tap and the
  // sign-out leaves it for whoever signs in next (see queue.ts::QueuedTick.owner).
  const ticks = useTickQueue(listId, serverItems, refresh, detail.dataUpdatedAt, user?.id);

  // ── presence heartbeat ────────────────────────────────────────────────────
  useEffect(() => {
    if (!validListId || detail.data?.state === "archived") return;
    const beat = () => {
      // A failed beat is not worth surfacing: presence is a courtesy, and an error banner about it
      // would sit on top of the list someone is trying to read.
      sendHeartbeat(listId).catch(() => undefined);
    };
    beat();
    const timer = window.setInterval(beat, HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [validListId, listId, detail.data?.state]);

  // ── the 1.5s grace before a ticked row moves ──────────────────────────────
  //
  // The held value is the SECTION the row was in when it was tapped — not "the opposite of what it
  // is now". Those look identical until the tap LOSES a race: someone else's newer change arrives,
  // `applyQueue` correctly drops the local tick, and an inverted rule would then park an unticked
  // row in the basket for the rest of the window. Remembering the side it came from is right in
  // both cases, and it is what «не ловя ускакавшую строку» actually asks for.
  const [held, setHeld] = useState<Map<number, boolean>>(new Map());
  const graceTimers = useRef(new Map<number, number>());

  // ── the focus hand-over across the section boundary ───────────────────────
  //
  // Open rows and basket rows live in two different containers, so when the grace expires React
  // does not MOVE the row — it unmounts one node and mounts another. The focus dies with the old
  // node and lands on <body>, which on a screen whose whole job is ticking twenty rows in a row
  // means a keyboard or a screen reader loses its place after every single tick.
  //
  // So the row that owns the focus when it crosses the boundary is remembered by id, and the focus
  // is handed to its replacement in the same commit — before the browser paints, hence LAYOUT.
  const rowNodes = useRef(new Map<number, HTMLButtonElement>());
  const refocusId = useRef<number | null>(null);

  const registerRow = useCallback((itemId: number, node: HTMLButtonElement | null) => {
    // On a remount React detaches the old node (mutation phase) before attaching the new one
    // (layout phase), so a plain delete-then-set keeps the map honest either way.
    if (node) rowNodes.current.set(itemId, node);
    else rowNodes.current.delete(itemId);
  }, []);

  const releaseHold = useCallback((itemId: number) => {
    const node = rowNodes.current.get(itemId);
    if (node && document.activeElement === node) refocusId.current = itemId;
    setHeld((current) => {
      if (!current.has(itemId)) return current;
      const next = new Map(current);
      next.delete(itemId);
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    const itemId = refocusId.current;
    if (itemId === null) return;
    refocusId.current = null;
    const node = rowNodes.current.get(itemId);
    // Only pick the focus up off the floor. If the person has moved on to something else in the
    // meantime, yanking the focus back to a row they left would be worse than dropping it.
    const active = document.activeElement;
    if (node && (active === null || active === document.body)) node.focus({ preventScroll: true });
  });

  const holdInPlace = useCallback(
    (itemId: number, wasInBasket: boolean) => {
      const timers = graceTimers.current;
      const running = timers.get(itemId);
      if (running !== undefined) {
        // A second tap inside the window: the row is going back where it was anyway, so release it
        // now rather than holding an already-corrected state on screen.
        window.clearTimeout(running);
        timers.delete(itemId);
        releaseHold(itemId);
        return;
      }
      setHeld((current) => new Map(current).set(itemId, wasInBasket));
      const handle = window.setTimeout(() => {
        timers.delete(itemId);
        releaseHold(itemId);
      }, MOVE_DELAY_MS);
      timers.set(itemId, handle);
    },
    [releaseHold],
  );

  useEffect(() => {
    const timers = graceTimers.current;
    return () => {
      timers.forEach((handle) => window.clearTimeout(handle));
      timers.clear();
    };
  }, []);

  const add = useMutation({
    mutationFn: (rows: ItemDraft[]) => addItems(listId, rows),
    onSuccess: async () => {
      refresh();
      setError(null);
      setToast(ADDED_TOAST);
    },
    onError: (e: unknown) => {
      const ui = toUiError(e);
      // NEVER `ui.detail`. The commonest refusal here is a RACE — one phone closes the list at the
      // till while another is still typing lines into it — and it arrived as
      // «this list is archived; it records what an expense contained…», the engine's English, on a
      // screen read in a supermarket. `domainMessage` maps the CODE; the typed lines stay in the
      // box either way. Same rule as `useTickQueue`.
      setError(ui.kind === "domain" ? domainMessage(ui.code, ADD_FAILED) : NETWORK_ERROR);
    },
  });

  // ── the rendered rows: server truth + still-winning local taps ────────────
  const rows = useMemo(
    () => applyQueue(serverItems ?? [], ticks.queue),
    [serverItems, ticks.queue],
  );

  // The partition is what the GRACE delays: a row ticked moments ago renders where it was, with
  // its box already filled. Both the section count and the header progress read off THIS split,
  // so every number on screen agrees with every row on screen — a header saying «8 в корзине»
  // over seven visible rows is the kind of small lie that makes people recount by hand.
  const inBasket = (item: ListItemT) => held.get(item.id) ?? item.is_checked;
  const openRows = rows.filter((item) => !inBasket(item));
  const basketRows = rows.filter(inBasket);

  const list = detail.data;
  const archived = list?.state === "archived";
  const presence = list ? presenceSentence(list.present, persons) : null;

  const { state, error: failure } = useScreenState({
    isError: detail.isError || tripFailed,
    isLoading: detail.isLoading,
    ready: Boolean(currency),
    isEmpty: false, // an empty list is a real, usable screen — you are about to fill it
    // Latched WITH the reading: react-query nulls `error` the moment a retry refetches a
    // query that holds no data, and toUiError(null) is a retryable — which would flip a 403
    // no-access reading into a «Повторить» button mid-refetch. See useScreenState.
    error: detail.isError ? detail.error : tripError,
    // The latch is about THIS list — `/trips/:tripId/*` re-renders without unmounting when
    // the id changes, so without this the previous one's error would outlive it. See useScreenState.
    resetKey: listId,
  });
  const showSkeleton = useDelayedFlag(state === "loading");

  return (
    <AppShell
      active="shopping"
      // The page-head names the SCREEN, not the thing on it — «История», «Расход», «Отчёты».
      // Naming the list here too would print «Супермаркет» twice on desktop, once in the head and
      // once in the header line below it — the rule the expense card had to be taught.
      title="Список покупок"
      subtitle="Отмечайте купленное — остальные видят это сразу"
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
      {!validListId ? (
        <Banner
          kind="error"
          title="Список не найден"
          action={
            <Button
              as="button"
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/trips/${tripId}/shopping`)}
            >
              К спискам
            </Button>
          }
        >
          Ссылка выглядит неправильно.
        </Banner>
      ) : state === "error" ? (
        <ShoppingError
          error={failure}
          what="список"
          onRetry={() => {
            if (detail.isError) void detail.refetch();
            if (tripFailed) retryTrip();
          }}
          retrying={detail.isFetching || isRetrying}
        />
      ) : state === "loading" ? (
        showSkeleton ? (
          <div className="shop-rows">
            <Skeleton height={52} radius={0} />
            <Skeleton height={52} radius={0} />
            <Skeleton height={52} radius={0} />
          </div>
        ) : null
      ) : list ? (
        <>
          {/* ── the header line: back, presence, progress ─────────────────── */}
          <div className="shop-head">
            <Link className="icon-btn" to={`/trips/${tripId}/shopping`} aria-label="К спискам">
              <Icon name="chevron-left" />
            </Link>
            <span className="txt">
              <span className="nm">{list.name}</span>
              {presence ? (
                <span className="live">
                  <span className="shop-live-dot" aria-hidden="true" />
                  {presence}
                </span>
              ) : null}
            </span>
            <span className="shop-progress-count">
              {basketRows.length} из {rows.length}
            </span>
          </div>

          {archived ? (
            <Banner
              kind="info"
              title="Список в архиве"
              action={
                // The bill can be deleted after the fact — and the expense screen SERVES that
                // tombstone (`retrieve` reads through `all_objects`): 200, `status: "disabled"`,
                // the reason, and «Восстановить». So a deleted bill keeps its control; only the
                // label changes, so nobody taps expecting a live expense. A list closed by hand
                // has no expense at all — then there is genuinely nothing to open.
                list.expense ? (
                  <Button
                    as="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => navigate(`/trips/${tripId}/expenses/${list.expense}`)}
                  >
                    {list.expense_status === "disabled"
                      ? "Открыть удалённый расход"
                      : "Открыть расход"}
                  </Button>
                ) : undefined
              }
            >
              {list.expense_status === "disabled"
                ? "Он записывает состав расхода, который был удалён — на карточке расхода видно, кто и почему его удалил, и там же его можно вернуть."
                : "Он записывает состав уже созданного расхода, поэтому не меняется."}
            </Banner>
          ) : null}

          {ticks.isOffline ? <Banner kind="info">{OFFLINE_HINT}</Banner> : null}
          {ticks.failure ? (
            <Banner
              kind="error"
              action={
                <Button as="button" variant="secondary" size="sm" onClick={ticks.dismissFailure}>
                  Понятно
                </Button>
              }
            >
              {ticks.failure}
            </Banner>
          ) : null}
          {error ? <Banner kind="error">{error}</Banner> : null}

          {/* ── the open rows ─────────────────────────────────────────────── */}
          {rows.length === 0 ? (
            <EmptyState title="Список пуст">
              Напишите ниже, что нужно купить — одна строка станет одним пунктом.
            </EmptyState>
          ) : (
            <>
              {openRows.length > 0 ? (
                <div className="shop-rows">
                  {openRows.map((item) => (
                    <ItemRow
                      key={item.id}
                      item={item}
                      persons={persons}
                      disabled={archived}
                      registerRow={registerRow}
                      onToggle={() => {
                        ticks.toggle(item);
                        holdInPlace(item.id, false);
                      }}
                    />
                  ))}
                </div>
              ) : null}

              {basketRows.length > 0 ? (
                <>
                  <div className="section-label">
                    <h2 className="t-caption">В корзине · {basketRows.length}</h2>
                  </div>
                  <div className="shop-rows shop-basket">
                    {basketRows.map((item) => (
                      <ItemRow
                        key={item.id}
                        item={item}
                        persons={persons}
                        disabled={archived}
                        registerRow={registerRow}
                        onToggle={() => {
                          ticks.toggle(item);
                          holdInPlace(item.id, true);
                        }}
                      />
                    ))}
                  </div>
                </>
              ) : null}
            </>
          )}

          {/* ── quick add + «Мы на кассе» ─────────────────────────────────── */}
          {!archived ? (
            <section className="shop-foot">
              <QuickAdd
                listName={list.name}
                listIsAlcohol={list.is_alcohol}
                disabled={add.isPending}
                // `mutateAsync` REJECTS on failure, and QuickAdd needs that: it keeps what was
                // typed instead of clearing a textarea whose contents never reached the server.
                onAdd={(drafts) => add.mutateAsync(drafts).then(() => undefined)}
              />
              <Button
                variant="secondary"
                disabled={basketRows.length === 0}
                onClick={() => setCheckoutOpen(true)}
              >
                Мы на кассе — создать расход
              </Button>
              {basketRows.length === 0 ? (
                <span className="hint">
                  Отметьте купленное — тогда из корзины можно будет собрать расход.
                </span>
              ) : null}
            </section>
          ) : null}

          <CheckoutSheet
            open={checkoutOpen}
            onClose={() => setCheckoutOpen(false)}
            list={list}
            // The rows the sheet offers as «купленное» are the ones in the basket RIGHT NOW,
            // including a tap still inside its grace window — what you see is what you check out.
            basket={basketRows}
            persons={persons}
            payerNodes={payerNodes}
            currency={currency}
            tripId={tripId}
          />
        </>
      ) : null}

      {toast ? (
        <Toast kind="success" onDismiss={() => setToast(null)}>
          {toast}
        </Toast>
      ) : null}
    </AppShell>
  );
}

// --------------------------------------------------------------------------- //
// One row (Л2). The WHOLE row is the target (≥52px), not just the checkbox.
// --------------------------------------------------------------------------- //
function ItemRow({
  item,
  persons,
  onToggle,
  disabled,
  registerRow,
}: {
  item: ListItemT;
  persons: PersonT[];
  onToggle: () => void;
  disabled: boolean;
  /** Lets the page hand the focus to this row's replacement when it changes section. */
  registerRow: (itemId: number, node: HTMLButtonElement | null) => void;
}) {
  const nameOf = (id: number | null) =>
    id == null ? undefined : persons.find((p) => p.id === id)?.display_name;
  const addedBy = nameOf(item.added_by_person);
  const checkedBy = nameOf(item.checked_by_person);
  // The EDITOR is drawn only when it is somebody OTHER than the author. The server records the
  // last rewrite either way (a true fact, and the audit row behind it names the actor), but a
  // second identical face saying «поправил Толя» under «добавил Толя» is noise on a 52px row: it
  // answers a question nobody asked and pushes the tick avatar out of a stack that has three
  // slots at most. What the row must never do is REPLACE the author with the editor — that is the
  // misattribution this pair exists to end.
  const editedByPerson =
    item.edited_by_person != null && item.edited_by_person !== item.added_by_person
      ? item.edited_by_person
      : null;
  const editedBy = nameOf(editedByPerson);

  return (
    <button
      type="button"
      ref={(node) => registerRow(item.id, node)}
      className={`shop-row${item.is_checked ? " is-checked" : ""}`}
      role="checkbox"
      aria-checked={item.is_checked}
      disabled={disabled}
      onClick={onToggle}
    >
      <span className="shop-box" aria-hidden="true">
        <Icon name="check" size={14} />
      </span>
      <span className="shop-row-title">
        {item.title}
        {item.qty_text ? <span className="shop-qty"> {item.qty_text}</span> : null}
        {item.is_alcohol ? <Tag className="tag-alcohol">алко</Tag> : null}
      </span>
      <span className="shop-row-who">
        {/* Who ADDED it is always shown; who REWROTE it appears only when somebody else did; who
            TICKED it appears only once it is ticked — and when two phones raced, that last avatar
            is the answer to "whose tick won". The stack reads in the order things happened, and
            each face says WHICH act it stands for in its accessible name — the first author is
            never displaced by the editor, the same way a payment names both the wallet it came
            from and the account that filed the row. */}
        {item.added_by_person != null ? (
          <Avatar
            size="sm"
            personId={item.added_by_person}
            name={addedBy}
            aria-label={addedBy ? `добавил ${addedBy}` : undefined}
          />
        ) : null}
        {editedByPerson != null ? (
          <Avatar
            size="sm"
            personId={editedByPerson}
            name={editedBy}
            aria-label={editedBy ? `поправил ${editedBy}` : undefined}
          />
        ) : null}
        {item.checked_by_person != null ? (
          <Avatar
            size="sm"
            personId={item.checked_by_person}
            name={checkedBy}
            aria-label={checkedBy ? `отметил ${checkedBy}` : undefined}
          />
        ) : null}
      </span>
    </button>
  );
}

export default ShoppingListPage;
