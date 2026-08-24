// useTickQueue.ts — the offline-tolerant checkbox (Л2). Wires the pure queue.ts to the network.
//
// One idea holds the whole thing together: THE QUEUE IS ALSO THE OPTIMISTIC OVERLAY. A tap goes
// into the queue first, so the row flips instantly; the request is then sent; and the entry stops
// mattering the moment the server's own row says the same thing. There is no second "pending
// changes" structure to keep in sync with the queue, which is where this kind of screen usually
// goes wrong.
//
// What that buys, in the supermarket this is for:
//   - the tick is visible before the network is consulted;
//   - a tap made with no signal at all is kept, persisted, and sent when the phone reconnects;
//   - a tap that LOST a race (someone else changed the row later) disappears on its own, because
//     `applyQueue`/`dropSettled` compare the same clocks the server compares.
//
// A 4xx is different from a dead network and is treated differently: the tap is dropped from the
// queue and surfaced, because retrying a rejection forever is how a queue becomes a poltergeist.
//
// ONE SUBTLETY WORTH THE PARAGRAPH — why an acknowledged tap is REWRITTEN rather than removed.
// The list is polled every 2s, so at the moment a PATCH succeeds the newest poll response in hand
// is usually the one that started BEFORE the tap and still says the row is unticked. Dropping the
// entry there would flip the row back for the ~200ms until the refetch lands — a visible flicker
// on every single tick. So on success the entry is restamped with the SERVER's returned state and
// clock: it keeps winning over the stale payload, then ties with the fresh one and `dropSettled`
// retires it. That restamp is also what protects a phone whose clock runs fast — the server caps
// the tap's moment at its own now, and an entry left carrying the future timestamp would out-rank
// every later change forever.
//
// The offline banner therefore does NOT read "is the queue non-empty" (it briefly is, after every
// successful tap). It reads a flag set only when a send actually failed on the network.
//
// WHEN A STRANDED TAP IS RE-SENT — and why `online` alone was never enough. The browser fires
// `online` on an offline→ONLINE TRANSITION, and the three ways a tap actually gets stranded do not
// produce one:
//   - the phone is on a bar of dead 4G, or nginx answers 502 through a deploy: the browser never
//     considered itself offline, so nothing transitions when the network heals;
//   - the tab was closed in the dead zone and reopened later on wifi: the app STARTS online, so
//     again there is no transition — and the queue read back off the disk renders the row ticked;
//   - the screen was merely navigated away from and back.
// So the queue is flushed from three places instead: on mount (whatever survived on disk), on every
// list read that comes back (a poll that answered is proof the network works right now, which is
// the one thing `navigator.onLine` cannot tell us), and still on `online` as a bonus.
//
// Two guards keep that from becoming a resurrection machine or a loop. An entry the server has
// already overruled is not re-sent — `dropSettled` decides what to send exactly as it decides what
// to render. And every attempt is remembered by row+moment, so the entry that lingers in the queue
// after a successful send (the restamp above) is not sent again on each of the next polls.

import { useCallback, useEffect, useRef, useState } from "react";

import { setItemChecked } from "../../api/shopping";
import type { ListItemT } from "../../api/dto";
import { domainMessage, toUiError } from "../../lib/errors";
import {
  dequeueTick,
  dropSettled,
  enqueueTick,
  isOwnedBy,
  loadQueue,
  saveQueue,
} from "./queue";
import type { QueuedTick } from "./queue";

export interface TickQueue {
  /** The optimistic overlay — pass to `applyQueue` to render. */
  queue: QueuedTick[];
  /** Tick or untick a row. Applies immediately, sends in the background. */
  toggle: (item: Pick<ListItemT, "id" | "is_checked">) => void;
  /** True only when a send has actually FAILED on the network (see the file header). */
  isOffline: boolean;
  /** A rejection the server gave back (a 4xx) — the tap was dropped, and the user should know. */
  failure: string | null;
  dismissFailure: () => void;
}

const OFFLINE_HINT = "Нет сети — отметки сохранятся и уйдут, когда связь вернётся.";

/** What this screen can honestly say about a rejection whose code it does not recognise. */
const TICK_FAILED = "Не удалось отметить пункт — обновите список и попробуйте ещё раз.";

/** Identity of ONE attempt: which row, and which moment-of-tap it carries. */
function attemptKey(entry: QueuedTick): string {
  return `${entry.itemId}@${entry.at}`;
}

/**
 * @param listId       which list's queue to persist under (two open lists never share one)
 * @param serverItems  the last server payload, used to retire entries the server has answered
 * @param onApplied    called after a tick lands, so the caller can refresh its own query
 * @param serverSyncedAt  the clock of the last SUCCESSFUL list read (React Query's
 *   `dataUpdatedAt`). Watched rather than the payload because a quiet poll deliberately returns
 *   the SAME items object (the 304 path in api/shopping.readList) — so the payload changes only
 *   when somebody else edits the list, while this changes every time the network answers.
 * @param ownerId  the ACCOUNT whose ticks these are. localStorage is per device, not per account:
 *   a tab that dies between a tap and the sign-out leaves the queue behind for whoever signs in
 *   next, and re-sending it would file one person's tick under another's name. Stamped on write,
 *   checked on read (queue.ts). Undefined before the session resolves — then nothing is filtered.
 */
export function useTickQueue(
  listId: number,
  serverItems: readonly ListItemT[] | undefined,
  onApplied: () => void,
  serverSyncedAt?: number,
  ownerId?: number,
): TickQueue {
  const [queue, setQueue] = useState<QueuedTick[]>(() => loadQueue(listId, ownerId));
  const [failure, setFailure] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);

  // The sender runs from an event listener and from a callback, neither of which re-subscribes on
  // every render — so the current queue is read through a ref rather than closed over.
  const queueRef = useRef(queue);
  const onAppliedRef = useRef(onApplied);
  onAppliedRef.current = onApplied;
  // Read through a ref for the same reason as the queue: `send` is stable by design.
  const ownerIdRef = useRef(ownerId);
  ownerIdRef.current = ownerId;

  // Which attempts must not be made again, now that a flush can run on every poll.
  //   delivered — the server answered it. The entry itself lingers in the queue for a poll or two
  //     by design (the restamp), and re-sending it each time would be a request loop.
  //   inFlight  — its request has not come back yet; a second copy would race its own ack.
  const deliveredRef = useRef(new Set<string>());
  const inFlightRef = useRef(new Set<string>());

  // Switching lists switches queues. Without this, opening a second list would inherit the first
  // list's pending taps and send them against rows that are not on it.
  useEffect(() => {
    const restored = loadQueue(listId, ownerIdRef.current);
    queueRef.current = restored;
    setQueue(restored);
    setIsOffline(false);
    setFailure(null);
    // A new list is a new set of attempts.
    deliveredRef.current = new Set();
    inFlightRef.current = new Set();
  }, [listId]);

  // The account id arrives WITH THE SESSION QUERY, one or two renders after the first read off the
  // disk — so the filter `loadQueue` applies runs with `undefined` on mount and lets everything
  // through. Re-reading the disk here would undo the retirements `dropSettled` has made since, so
  // the already-loaded queue is filtered in place instead. Nothing to do in the common case, where
  // every entry is this account's own.
  useEffect(() => {
    setQueue((current) => {
      const next = current.filter((entry) => isOwnedBy(entry, ownerId));
      return next.length === current.length ? current : next;
    });
  }, [ownerId]);

  useEffect(() => {
    queueRef.current = queue;
    saveQueue(listId, queue);
  }, [listId, queue]);

  /** Retire entries the server has already answered with something newer (or with our own tick). */
  useEffect(() => {
    if (!serverItems) return;
    setQueue((current) => {
      const next = dropSettled(current, serverItems);
      // Same-reference return when nothing changed — otherwise this effect would re-render
      // forever off its own state update.
      return next.length === current.length ? current : next;
    });
  }, [serverItems]);

  const send = useCallback(
    async (entry: QueuedTick) => {
      // Never send somebody else's tap. `loadQueue` already refuses them, but the account id
      // arrives with the session query and the first render runs without it — for those few
      // milliseconds a foreign entry read off the disk is in memory, and a list read that lands in
      // that window would flush it under THIS user's session. The choke point is here.
      if (!isOwnedBy(entry, ownerIdRef.current)) return;
      const key = attemptKey(entry);
      if (inFlightRef.current.has(key)) return;
      inFlightRef.current.add(key);
      try {
        const applied = await setItemChecked(entry.itemId, entry.isChecked, entry.at);
        deliveredRef.current.add(key);
        // The success rewrites this entry with the SERVER's clock (see the header). That rewrite is
        // a different attempt key, and it is delivered by definition — record it too, or the next
        // poll would send the ack back to the server.
        deliveredRef.current.add(`${entry.itemId}@${applied.state_at}`);
        setIsOffline(false);
        // Restamp THIS tap with what the server committed — but only if it is still the pending
        // one: the person may have tapped again while this request was in flight, and that newer
        // tap must not be overwritten by this ack. (See the file header for why restamp, not drop.)
        setQueue((current) =>
          current.map((row) =>
            row.itemId === entry.itemId && row.at === entry.at
              ? {
                  itemId: row.itemId,
                  isChecked: applied.is_checked,
                  at: applied.state_at,
                  // The restamp is the SAME tap with the server's clock on it — it keeps its owner,
                  // or the entry would come back unattributed on the next read.
                  owner: row.owner,
                }
              : row,
          ),
        );
        onAppliedRef.current();
      } catch (e) {
        const ui = toUiError(e);
        if (ui.kind === "retry") {
          // Network / 5xx — keep it queued for the reconnect, and say so.
          setIsOffline(true);
          return;
        }
        // A rejection: drop the tap and say why, rather than retrying it forever.
        setQueue((current) => dequeueTick(current, entry.itemId));
        // WHY NOT `ui.detail`. That string is the SERVER's own sentence — English, written for a
        // log. Printing it here put «shopping list is archived and read-only» on a Russian screen
        // in a supermarket. `domainMessage` maps the CODE (the part that is a contract) to the
        // Russian the map holds, and an unmapped code degrades to the screen's own true-but-vague
        // sentence rather than leaking the raw text.
        setFailure(
          ui.kind === "domain" ? domainMessage(ui.code, TICK_FAILED) : TICK_FAILED,
        );
        onAppliedRef.current();
      } finally {
        inFlightRef.current.delete(key);
      }
    },
    [],
  );

  /**
   * Send everything still pending that has not been sent already.
   *
   * `against` is the newest server payload when there is one: an entry the server has already
   * OVERRULED must not be re-sent, or the retry would undo somebody else's later change. That is
   * the same `dropSettled` rule that decides what to render, applied to what to send.
   */
  const flush = useCallback(
    (against?: readonly ListItemT[]) => {
      const pending = against ? dropSettled(queueRef.current, against) : queueRef.current;
      pending.forEach((entry) => {
        const key = attemptKey(entry);
        if (deliveredRef.current.has(key) || inFlightRef.current.has(key)) return;
        void send(entry);
      });
    },
    [send],
  );

  const toggle = useCallback(
    (item: Pick<ListItemT, "id" | "is_checked">) => {
      const entry: QueuedTick = {
        itemId: item.id,
        isChecked: !item.is_checked,
        // The moment of the TAP. Everything downstream — the optimistic overlay, the server's
        // merge, the other phones' merge — resolves races against this one number.
        at: new Date().toISOString(),
        owner: ownerId,
      };
      setQueue((current) => enqueueTick(current, entry));
      void send(entry);
    },
    [send, ownerId],
  );

  // THE FLUSH THAT ACTUALLY RUNS. A list read that came back is proof the network is alive at this
  // moment — the one thing neither `navigator.onLine` nor the `online` event can tell us, because a
  // dead-4G phone and a 502-ing gateway never leave the online state. It is also the first thing
  // that happens on mount, which is what finally sends a queue read back off the disk: surviving a
  // tab closed in a dead zone is the entire reason that queue was persisted, it is drawn onto the
  // rows immediately either way, and nothing else would ever send it (`online` needs a transition,
  // and a phone that reopens the app already online never makes one).
  //
  // Flushing HERE rather than on bare mount is deliberate: `flush` needs the server payload to know
  // which entries the group has already overruled, and re-sending one of those would undo somebody
  // else's later change instead of delivering our own.
  useEffect(() => {
    if (!serverItems) return;
    flush(serverItems);
  }, [serverSyncedAt, serverItems, flush]);

  // Reconnect: flush whatever is still waiting. `online` can fire spuriously, and sending an
  // already-settled tap is harmless — the server's last-write-wins comparison drops it.
  useEffect(() => {
    function onOnline() {
      flush();
    }
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flush]);

  return {
    queue,
    toggle,
    isOffline,
    failure,
    dismissFailure: () => setFailure(null),
  };
}

export { OFFLINE_HINT };
export default useTickQueue;
