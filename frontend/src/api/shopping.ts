// shopping.ts — typed wrappers for the Ф5 shopping surface.
//
// Real routes (backend/apps/shopping/{urls,views,serializers}.py, verified):
//   GET    /api/shopping/lists/?trip=:id     -> ShoppingList[]        (a plain array, not paged)
//   POST   /api/shopping/lists/              -> ShoppingList          {trip,name,is_alcohol}
//   GET    /api/shopping/lists/:id/          -> ShoppingListDetail    (ETag; see readList below)
//   PATCH  /api/shopping/lists/:id/          -> ShoppingListDetail
//   DELETE /api/shopping/lists/:id/          -> 204                   body {reason} (required)
//   POST   /api/shopping/lists/:id/items/    -> ListItem[]            {items:[{title,qty_text,…}]}
//   POST   /api/shopping/lists/:id/presence/ -> {present:[person_id]} (heartbeat)
//   POST   /api/shopping/lists/:id/checkout/ -> CheckoutResult        (one transaction)
//   PATCH  /api/shopping/items/:id/          -> ListItem              tick / text
//   DELETE /api/shopping/items/:id/          -> 204                   body {reason} (required)
//
// THE 304 CACHE (the 2-second poll). The list screen re-reads one list every 2s so other people's
// ticks appear within the window the brief asks for. The server answers with a strong ETag, so
// `readList` sends `If-None-Match` and, on a 304, returns the payload it already had. Two things
// that makes possible: the response is a few bytes instead of the whole list, and the returned
// object is REFERENTIALLY the previous one, so React re-renders nothing at all on a quiet poll.
//
// The cache is keyed by list id and holds exactly one entry per list — a handful of small objects
// for the lifetime of the tab. It is deliberately NOT the source of truth: React Query still owns
// the data; this only avoids re-downloading and re-parsing what has not changed.

import { api } from "./client";
import {
  CheckoutResult,
  ListItem,
  PresenceResult,
  ShoppingListDetail,
  ShoppingLists,
} from "./dto";
import type { CheckoutResultT, ListItemT, ShoppingListDetailT, ShoppingListT } from "./dto";

/** GET /api/shopping/lists/?trip= — every list of one trip, newest first. */
export async function listShoppingLists(tripId: number): Promise<ShoppingListT[]> {
  const res = await api.get("/shopping/lists/", { params: { trip: tripId } });
  return ShoppingLists.parse(res.data);
}

/** POST /api/shopping/lists/ — «+ Новый список» (or one of the preset name chips). */
export async function createShoppingList(payload: {
  trip: number;
  name: string;
  is_alcohol?: boolean;
}): Promise<ShoppingListT> {
  const res = await api.post("/shopping/lists/", payload);
  // The create response has no items yet, so it parses as the CARD; the screen refetches the
  // detail when it opens the list.
  return ShoppingLists.element.parse(res.data);
}

/** PATCH /api/shopping/lists/:id/ — rename / flip the «алкоголь по умолчанию» default. */
export async function updateShoppingList(
  listId: number,
  patch: { name?: string; is_alcohol?: boolean },
): Promise<ShoppingListDetailT> {
  const res = await api.patch(`/shopping/lists/${listId}/`, patch);
  return ShoppingListDetail.parse(res.data);
}

/** DELETE /api/shopping/lists/:id/ — the audited SOFT-delete; `reason` is required server-side. */
export async function deleteShoppingList(listId: number, reason: string): Promise<void> {
  await api.delete(`/shopping/lists/${listId}/`, { data: { reason } });
}

// --------------------------------------------------------------------------- //
// The polled read.
// --------------------------------------------------------------------------- //
interface CachedList {
  etag: string;
  payload: ShoppingListDetailT;
}

const listCache = new Map<number, CachedList>();

/** Forget one list's conditional-GET cache (on unmount, or after a checkout retires the list). */
export function forgetListCache(listId: number): void {
  listCache.delete(listId);
}

/**
 * GET /api/shopping/lists/:id/ — the list + its rows + presence, as a conditional GET.
 *
 * On a 304 the PREVIOUS payload object is returned unchanged (same reference), so a poll that
 * finds nothing new costs one small request and zero renders.
 */
export async function readList(listId: number): Promise<ShoppingListDetailT> {
  const cached = listCache.get(listId);
  const res = await api.get(`/shopping/lists/${listId}/`, {
    headers: cached ? { "If-None-Match": cached.etag } : undefined,
    // 304 is a SUCCESS here, not an error: without this axios rejects it and the poll would
    // surface "the list failed to load" every two seconds precisely when nothing is wrong.
    validateStatus: (status) => (status >= 200 && status < 300) || status === 304,
  });
  if (res.status === 304 && cached) return cached.payload;

  const payload = ShoppingListDetail.parse(res.data);
  const etag = res.headers?.etag ?? (res.headers as Record<string, string>)?.ETag;
  if (typeof etag === "string" && etag) listCache.set(listId, { etag, payload });
  else listCache.delete(listId); // no validator -> do not keep a tag we cannot trust
  return payload;
}

// --------------------------------------------------------------------------- //
// Rows.
// --------------------------------------------------------------------------- //
/** One row of the bulk quick-add. `is_alcohol` omitted means "inherit the list's default". */
export interface ItemDraft {
  title: string;
  qty_text?: string;
  is_alcohol?: boolean;
}

/** POST /api/shopping/lists/:id/items/ — «строка = пункт», the whole paste as ONE action. */
export async function addItems(listId: number, items: ItemDraft[]): Promise<ListItemT[]> {
  const res = await api.post(`/shopping/lists/${listId}/items/`, { items });
  return ListItem.array().parse(res.data);
}

/**
 * PATCH /api/shopping/items/:id/ — the tick.
 *
 * `at` is the moment of the TAP, sent so the server can resolve a race with someone else's tick
 * the same way the client did (last-write-wins on the tap, not on arrival). Always sending it —
 * not only when the queue replays — keeps one code path, and a live tap simply has a stamp that
 * is a few hundred milliseconds old.
 */
export async function setItemChecked(
  itemId: number,
  isChecked: boolean,
  at: string,
): Promise<ListItemT> {
  const res = await api.patch(`/shopping/items/${itemId}/`, {
    is_checked: isChecked,
    state_at: at,
  });
  return ListItem.parse(res.data);
}

/** PATCH /api/shopping/items/:id/ — edit the row itself (name, quantity, alcohol flag). */
export async function updateItem(
  itemId: number,
  patch: { title?: string; qty_text?: string; is_alcohol?: boolean },
): Promise<ListItemT> {
  const res = await api.patch(`/shopping/items/${itemId}/`, patch);
  return ListItem.parse(res.data);
}

/** DELETE /api/shopping/items/:id/ — audited soft-delete; `reason` is required server-side. */
export async function deleteItem(itemId: number, reason: string): Promise<void> {
  await api.delete(`/shopping/items/${itemId}/`, { data: { reason } });
}

// --------------------------------------------------------------------------- //
// Presence + checkout.
// --------------------------------------------------------------------------- //
/** POST /api/shopping/lists/:id/presence/ — the heartbeat; returns who ELSE is in the list. */
export async function sendHeartbeat(listId: number): Promise<number[]> {
  const res = await api.post(`/shopping/lists/${listId}/presence/`, {});
  return PresenceResult.parse(res.data).present;
}

/** The «Мы на кассе» payload. Money travels as STRINGS — the SPA never computes an amount. */
export interface CheckoutBody {
  total: string;
  payer: number;
  item_ids: number[];
  alcohol_total?: string | null;
  alcohol_persons?: number[];
  title?: string;
  date?: string;
}

/**
 * POST /api/shopping/lists/:id/checkout/ — one transaction: expense + composition + carry-over
 * + archive. A 409 (`SHOPPING_LIST_ALREADY_ARCHIVED`) means someone at the same till already
 * pressed it; the screen offers the expense that exists instead of creating a second one.
 */
export async function checkoutList(
  listId: number,
  body: CheckoutBody,
): Promise<CheckoutResultT> {
  const res = await api.post(`/shopping/lists/${listId}/checkout/`, body);
  // The list this call retired is now archived; its cached validator describes a list that will
  // never change again, and the carry-over list is a different id.
  forgetListCache(listId);
  return CheckoutResult.parse(res.data);
}
