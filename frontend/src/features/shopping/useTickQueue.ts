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

import { useCallback, useEffect, useRef, useState } from "react";

import { setItemChecked } from "../../api/shopping";
import type { ListItemT } from "../../api/dto";
import { toUiError } from "../../lib/errors";
import {
  dequeueTick,
  dropSettled,
  enqueueTick,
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

/**
 * @param listId       which list's queue to persist under (two open lists never share one)
 * @param serverItems  the last server payload, used to retire entries the server has answered
 * @param onApplied    called after a tick lands, so the caller can refresh its own query
 */
export function useTickQueue(
  listId: number,
  serverItems: readonly ListItemT[] | undefined,
  onApplied: () => void,
): TickQueue {
  const [queue, setQueue] = useState<QueuedTick[]>(() => loadQueue(listId));
  const [failure, setFailure] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);

  // The sender runs from an event listener and from a callback, neither of which re-subscribes on
  // every render — so the current queue is read through a ref rather than closed over.
  const queueRef = useRef(queue);
  const onAppliedRef = useRef(onApplied);
  onAppliedRef.current = onApplied;

  // Switching lists switches queues. Without this, opening a second list would inherit the first
  // list's pending taps and send them against rows that are not on it.
  useEffect(() => {
    const restored = loadQueue(listId);
    queueRef.current = restored;
    setQueue(restored);
    setIsOffline(false);
    setFailure(null);
  }, [listId]);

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
      try {
        const applied = await setItemChecked(entry.itemId, entry.isChecked, entry.at);
        setIsOffline(false);
        // Restamp THIS tap with what the server committed — but only if it is still the pending
        // one: the person may have tapped again while this request was in flight, and that newer
        // tap must not be overwritten by this ack. (See the file header for why restamp, not drop.)
        setQueue((current) =>
          current.map((row) =>
            row.itemId === entry.itemId && row.at === entry.at
              ? { itemId: row.itemId, isChecked: applied.is_checked, at: applied.state_at }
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
        setFailure(
          ui.kind === "domain"
            ? ui.detail
            : "Не удалось отметить пункт — обновите список и попробуйте ещё раз.",
        );
        onAppliedRef.current();
      }
    },
    [],
  );

  const toggle = useCallback(
    (item: Pick<ListItemT, "id" | "is_checked">) => {
      const entry: QueuedTick = {
        itemId: item.id,
        isChecked: !item.is_checked,
        // The moment of the TAP. Everything downstream — the optimistic overlay, the server's
        // merge, the other phones' merge — resolves races against this one number.
        at: new Date().toISOString(),
      };
      setQueue((current) => enqueueTick(current, entry));
      void send(entry);
    },
    [send],
  );

  // Reconnect: flush whatever is still waiting. `online` can fire spuriously, and sending an
  // already-settled tap is harmless — the server's last-write-wins comparison drops it.
  useEffect(() => {
    function flush() {
      queueRef.current.forEach((entry) => void send(entry));
    }
    window.addEventListener("online", flush);
    return () => window.removeEventListener("online", flush);
  }, [send]);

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
