// queue.ts — the offline tick queue and its last-write-wins merge (Л2). Pure, no React.
//
// The screen this serves is a supermarket, which is where phones lose signal. So a tick is
// recorded LOCALLY with the moment it happened, applied to what is on screen immediately, and
// sent when the network comes back. Two people can tick the same row while both are offline, and
// the group has to end up looking at ONE answer.
//
// THE RULE IS LAST-WRITE-WINS ON THE MOMENT OF THE TAP, not on arrival order. Arrival order is an
// accident of whose phone reconnected first; the tap is the fact. The same comparison runs on the
// server (apps/shopping/services.set_item_checked) so the client's optimistic view and the
// committed truth cannot disagree about who won — the avatar on the row is whose tick that was.
//
// A tie keeps the SERVER's row. Two taps in the same millisecond are indistinguishable, and
// "whatever is already committed" is the only tie-break that gives every replica the same answer.

/** One pending tick: which row, which way, when the tap happened (ISO-8601, UTC), and whose it is. */
export interface QueuedTick {
  itemId: number;
  isChecked: boolean;
  /** The moment of the TAP — not of the send. This is the whole point of the queue. */
  at: string;
  /**
   * The ACCOUNT that made this tap.
   *
   * The queue lives in localStorage, which is per-device, not per-account. Signing out sweeps it
   * (lib/useLogout.clearPerUserLocalState) and so does signing in — but neither runs if the tab
   * dies in the gap between the tap and the sign-out, and what survives on that disk then belongs
   * to the previous person. Re-sending it under the NEXT person's session writes their name onto
   * somebody else's tick. So each entry carries its owner and `loadQueue` refuses the others.
   *
   * Optional: an entry written before this field existed cannot be attributed to anyone, and
   * dropping a stranded tap on the strength of a guess is the one harm this guard must not do.
   */
  owner?: number;
}

/** The server-side shape this queue merges against (the fields it needs, nothing more). */
export interface MergeableItem {
  id: number;
  is_checked: boolean;
  /** The server's clock for the last check-state change of this row. */
  state_at: string;
}

/** Compare two ISO timestamps. `NaN`-safe: an unparseable stamp sorts oldest and therefore loses. */
function millis(iso: string): number {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? Number.NEGATIVE_INFINITY : value;
}

/**
 * Add a tick, replacing any pending tick for the same row.
 *
 * Collapsing matters: tapping a row four times while offline must send ONE mutation carrying the
 * final state, not four that replay a flicker. The replacement keeps the LATER of the two stamps,
 * so a queue entry can never travel backwards in time.
 */
export function enqueueTick(queue: readonly QueuedTick[], tick: QueuedTick): QueuedTick[] {
  const existing = queue.find((entry) => entry.itemId === tick.itemId);
  const merged: QueuedTick =
    existing && millis(existing.at) > millis(tick.at) ? { ...tick, at: existing.at } : tick;
  return [...queue.filter((entry) => entry.itemId !== tick.itemId), merged];
}

/** Drop one row's pending tick (it was sent and acknowledged, or abandoned). */
export function dequeueTick(queue: readonly QueuedTick[], itemId: number): QueuedTick[] {
  return queue.filter((entry) => entry.itemId !== itemId);
}

/**
 * Drop the queue entries the server has already answered — its row is newer, so the local tick
 * lost the race and must not be re-sent (re-sending would resurrect a tick the group has undone).
 */
export function dropSettled(
  queue: readonly QueuedTick[],
  items: readonly MergeableItem[],
): QueuedTick[] {
  const serverClock = new Map(items.map((item) => [item.id, millis(item.state_at)]));
  return queue.filter((entry) => {
    const clock = serverClock.get(entry.itemId);
    // A row the server does not know about (deleted, or on another list) has no verdict to lose
    // to; keep the entry and let the send fail loudly rather than dropping a user's tap silently.
    if (clock === undefined) return true;
    return millis(entry.at) > clock;
  });
}

/**
 * The list to RENDER: server rows with the still-winning local ticks laid over them.
 *
 * Only entries that beat the server's clock are applied — which is what makes the optimistic view
 * and the eventual committed state the same picture, including when the local tick loses.
 */
export function applyQueue<T extends MergeableItem>(
  items: readonly T[],
  queue: readonly QueuedTick[],
): T[] {
  const pending = new Map(queue.map((entry) => [entry.itemId, entry]));
  return items.map((item) => {
    const entry = pending.get(item.id);
    if (!entry || millis(entry.at) <= millis(item.state_at)) return item;
    return { ...item, is_checked: entry.isChecked, state_at: entry.at };
  });
}

// --------------------------------------------------------------------------- //
// Persistence — the queue has to survive the tab being closed in a dead zone.  //
// --------------------------------------------------------------------------- //

/**
 * Whether this entry may be acted on by `owner`.
 *
 * An UNSTAMPED entry belongs to nobody in particular and is allowed through; a stamped one is
 * allowed only to the account that stamped it. When the reader has no account id (no session yet)
 * nothing is filtered — the sign-in sweep is the belt for that case, this is the braces.
 */
export function isOwnedBy(entry: QueuedTick, owner?: number): boolean {
  if (owner === undefined) return true;
  return entry.owner === undefined || entry.owner === owner;
}

/** localStorage key for one list's pending ticks. Per list, so two open lists never collide. */
export function queueStorageKey(listId: number): string {
  return `quitsies.shopping.queue.${listId}`;
}

/**
 * Read a persisted queue. Any corruption reads as "nothing pending" rather than throwing.
 *
 * `owner` is the account reading it. Entries stamped with a DIFFERENT account are discarded: they
 * are the previous user's unsent taps, left on this device by a tab that died before the sign-out
 * sweep could run, and sending them now would file them under the wrong name. Entries with no
 * stamp at all (written before the field existed) are kept — see {@link QueuedTick.owner}.
 */
export function loadQueue(listId: number, owner?: number): QueuedTick[] {
  try {
    const raw = window.localStorage.getItem(queueStorageKey(listId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is QueuedTick =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as QueuedTick).itemId === "number" &&
        typeof (entry as QueuedTick).isChecked === "boolean" &&
        typeof (entry as QueuedTick).at === "string" &&
        isOwnedBy(entry as QueuedTick, owner),
    );
  } catch {
    // A private-mode browser throws on localStorage access. Losing the queue is survivable;
    // taking the whole list screen down with it is not.
    return [];
  }
}

/** Persist a queue (or clear the key when it is empty). Failures are non-fatal, as above. */
export function saveQueue(listId: number, queue: readonly QueuedTick[]): void {
  try {
    if (queue.length === 0) window.localStorage.removeItem(queueStorageKey(listId));
    else window.localStorage.setItem(queueStorageKey(listId), JSON.stringify(queue));
  } catch {
    /* private mode / quota — the in-memory queue still works for this session */
  }
}
