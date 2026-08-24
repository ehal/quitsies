// queue.test.ts — the offline queue and its last-write-wins merge
// (Ф5 «Тесты: last-write-wins мерж очереди»).

import { beforeEach, describe, expect, it } from "vitest";

import {
  applyQueue,
  dequeueTick,
  dropSettled,
  enqueueTick,
  loadQueue,
  queueStorageKey,
  saveQueue,
} from "./queue";
import type { MergeableItem, QueuedTick } from "./queue";

const T0 = "2026-08-22T10:00:00.000Z";
const T1 = "2026-08-22T10:00:05.000Z";
const T2 = "2026-08-22T10:00:10.000Z";

function item(id: number, is_checked: boolean, state_at: string): MergeableItem {
  return { id, is_checked, state_at };
}

function tick(itemId: number, isChecked: boolean, at: string): QueuedTick {
  return { itemId, isChecked, at };
}

describe("enqueueTick", () => {
  it("collapses repeated taps on one row into a single mutation", () => {
    let queue: QueuedTick[] = [];
    queue = enqueueTick(queue, tick(1, true, T0));
    queue = enqueueTick(queue, tick(1, false, T1));
    queue = enqueueTick(queue, tick(1, true, T2));
    expect(queue).toEqual([tick(1, true, T2)]);
  });

  it("keeps ticks for different rows side by side", () => {
    const queue = enqueueTick(enqueueTick([], tick(1, true, T0)), tick(2, true, T1));
    expect(queue.map((entry) => entry.itemId)).toEqual([1, 2]);
  });

  it("never lets a queue entry travel backwards in time", () => {
    // An out-of-order tap (a clock adjustment mid-session) must not make the entry look older
    // than the one it replaced, or a merge would resurrect a state the person has moved past.
    const queue = enqueueTick([tick(1, true, T2)], tick(1, false, T0));
    expect(queue).toEqual([tick(1, false, T2)]);
  });
});

describe("dequeueTick", () => {
  it("removes exactly the acknowledged row", () => {
    const queue = [tick(1, true, T0), tick(2, false, T1)];
    expect(dequeueTick(queue, 1)).toEqual([tick(2, false, T1)]);
  });
});

describe("applyQueue — the optimistic view", () => {
  it("shows a local tick that is newer than the server row", () => {
    const merged = applyQueue([item(1, false, T0)], [tick(1, true, T1)]);
    expect(merged[0].is_checked).toBe(true);
    expect(merged[0].state_at).toBe(T1);
  });

  it("does NOT show a local tick the server has already beaten", () => {
    // Someone else unticked it AFTER my tap: the group's newer answer is the one on screen.
    const merged = applyQueue([item(1, false, T2)], [tick(1, true, T1)]);
    expect(merged[0].is_checked).toBe(false);
    expect(merged[0].state_at).toBe(T2);
  });

  it("keeps the server row on a tie", () => {
    const merged = applyQueue([item(1, false, T1)], [tick(1, true, T1)]);
    expect(merged[0].is_checked).toBe(false);
  });

  it("leaves rows with nothing pending untouched (same object identity)", () => {
    const rows = [item(1, false, T0), item(2, true, T0)];
    const merged = applyQueue(rows, [tick(1, true, T1)]);
    expect(merged[1]).toBe(rows[1]);
  });

  it("ignores a queue entry for a row that is not on this list", () => {
    const merged = applyQueue([item(1, false, T0)], [tick(99, true, T2)]);
    expect(merged).toEqual([item(1, false, T0)]);
  });

  it("treats an unparseable stamp as the oldest possible, so it never wins", () => {
    const merged = applyQueue([item(1, false, T0)], [tick(1, true, "not-a-date")]);
    expect(merged[0].is_checked).toBe(false);
  });
});

describe("dropSettled — what still needs sending after a reconnect", () => {
  it("keeps a tick the server has not caught up with", () => {
    expect(dropSettled([tick(1, true, T2)], [item(1, false, T0)])).toEqual([tick(1, true, T2)]);
  });

  it("drops a tick the server has already answered with something newer", () => {
    expect(dropSettled([tick(1, true, T0)], [item(1, false, T2)])).toEqual([]);
  });

  it("drops a tick whose exact state the server already committed", () => {
    expect(dropSettled([tick(1, true, T1)], [item(1, true, T1)])).toEqual([]);
  });

  it("keeps a tick for a row the server did not return, rather than silently losing the tap", () => {
    expect(dropSettled([tick(7, true, T1)], [item(1, false, T0)])).toEqual([tick(7, true, T1)]);
  });
});

describe("the whole offline round trip", () => {
  it("two phones ticking the same row offline converge on the later tap", () => {
    // My phone: ticked at T0. Their phone: unticked at T2, and reconnected first.
    const server = [item(1, false, T2)];
    let mine = enqueueTick([], tick(1, true, T0));

    // On reconnect I fetch the list before flushing: my tap has lost, and I can see it has.
    expect(applyQueue(server, mine)[0].is_checked).toBe(false);
    mine = dropSettled(mine, server);
    expect(mine).toEqual([]); // ... so nothing is re-sent, and the row does not flicker back.
  });

  it("a tick made in a dead zone still arrives when the row has not moved since", () => {
    const server = [item(1, false, T0)];
    const mine = enqueueTick([], tick(1, true, T1));
    expect(applyQueue(server, mine)[0].is_checked).toBe(true);
    expect(dropSettled(mine, server)).toEqual(mine);
  });
});

describe("persistence", () => {
  beforeEach(() => window.localStorage.clear());

  it("round-trips a queue through localStorage", () => {
    const queue = [tick(1, true, T0), tick(2, false, T1)];
    saveQueue(7, queue);
    expect(loadQueue(7)).toEqual(queue);
  });

  it("keeps two open lists apart", () => {
    saveQueue(7, [tick(1, true, T0)]);
    expect(loadQueue(8)).toEqual([]);
  });

  it("clears the key when the queue drains", () => {
    saveQueue(7, [tick(1, true, T0)]);
    saveQueue(7, []);
    expect(window.localStorage.getItem(queueStorageKey(7))).toBeNull();
  });

  it("reads corrupted storage as an empty queue rather than throwing", () => {
    window.localStorage.setItem(queueStorageKey(7), "{not json");
    expect(loadQueue(7)).toEqual([]);
  });

  it("drops entries of the wrong shape", () => {
    window.localStorage.setItem(queueStorageKey(7), JSON.stringify([{ itemId: "x" }, tick(1, true, T0)]));
    expect(loadQueue(7)).toEqual([tick(1, true, T0)]);
  });
});

// --------------------------------------------------------------------------- //
// WHOSE ticks these are. localStorage is per DEVICE, not per account. Signing out sweeps the
// queue and so does signing in — but neither runs if the tab dies in the gap between the tap and
// the sign-out, and the taps that survive on that disk then belong to the previous person. Sending
// them under the next session would file one person's tick under another's name, on a screen whose
// avatars are the record of who bought what.
// --------------------------------------------------------------------------- //
describe("persistence — the queue belongs to an account, not to the device", () => {
  beforeEach(() => window.localStorage.clear());

  const ZHENYA = 42;
  const TOLYA = 77;

  function owned(itemId: number, owner: number): QueuedTick {
    return { ...tick(itemId, true, T0), owner };
  }

  it("hands back only the reader's own entries", () => {
    saveQueue(7, [owned(1, ZHENYA), owned(2, TOLYA)]);
    expect(loadQueue(7, ZHENYA)).toEqual([owned(1, ZHENYA)]);
    expect(loadQueue(7, TOLYA)).toEqual([owned(2, TOLYA)]);
  });

  it("drops a queue left behind entirely by somebody else", () => {
    saveQueue(7, [owned(1, TOLYA), owned(2, TOLYA)]);
    expect(loadQueue(7, ZHENYA)).toEqual([]);
  });

  it("keeps an UNSTAMPED entry — it cannot be proved to be anyone else's", () => {
    // Written by a build from before the field existed. Dropping a stranded tap on a guess is the
    // one harm this guard must not do; the sign-out/sign-in sweep is what clears these.
    saveQueue(7, [tick(1, true, T0)]);
    expect(loadQueue(7, ZHENYA)).toEqual([tick(1, true, T0)]);
  });

  it("filters nothing when the reader has no account id yet", () => {
    saveQueue(7, [owned(1, TOLYA)]);
    expect(loadQueue(7)).toEqual([owned(1, TOLYA)]);
  });
});
