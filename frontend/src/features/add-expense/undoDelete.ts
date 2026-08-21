// undoDelete.ts — «Отменить» in the write toast (Ш6 / pattern 15).
//
// CONTRACT (mirrors the tally.ts header, minus the money): this module contains NO MONEY MATH AT
// ALL and no arithmetic of any kind. It holds one constant string and one HTTP call. The toast's
// «Записано · €186.40» is rendered from the server's own echo of the bill; nothing here computes,
// parses or formats an amount.
//
// THE UNDO IS A REAL SERVER DELETE, NOT A FIVE-SECOND CLIENT BUFFER. Pattern 15, verbatim:
// «запись уходит сразу · «Отменить» = удаление с системной причиной «отменено сразу после записи»
// · след в истории правок, из ленты скрыто». The record is POSTed the moment the CTA is tapped —
// that is what makes the entry survive a dying phone or a lost taverna Wi-Fi — and the toast's
// button issues an ordinary audited soft-delete against the id the create returned. Holding the
// write back for five seconds instead would trade the guarantee the flow exists for.
//
// THE REASON IS A CLIENT-SUPPLIED CONSTANT, NOT AN ENUM. `DELETE /api/expenses/{id}/` has always
// taken free-text `reason` (backend/apps/expenses/views.py `destroy` → `disable_expense`), and a
// blank one raises REASON_REQUIRED before anything is written. There is no reason vocabulary
// server-side, so «отменено сразу после записи» is only a system reason by CONVENTION — which is
// exactly why it is a single exported constant rather than a literal at the call site: the
// undone-bill audit rows are recognisable to a human reading the trail only while every undo
// spells it identically. It is Russian user-facing copy, pasted verbatim from the brief (§9) and
// the pattern-15 card; it is never translated and never has an id, an amount or a timestamp
// appended to it.
//
// `hide_from_feed: true` RIDES ALONG, AND IT IS A REQUEST — NOT A COMMAND. A bill un-done one
// second after it was written is noise, not history, so it is dropped from the history feed
// (decision D3, `Expense.hidden_from_feed`, migration 0007). The SERVICE decides whether to honour
// the flag: `disable_expense` obeys it only when the actor WROTE the expense and it was created
// inside `UNDO_HIDE_WINDOW` (services.py — 2 minutes, generous against the 5-second toast, a slow
// network and one retry). Anything else is silently DOWNGRADED to an ordinary visible tombstone
// and the DELETE still returns 204. So this client never needs to check the window itself, and
// must never be "helped" by a client-side clock: the rule is a tamper-evidence rule (the
// struck-through feed row is the group's only evidence a bill was deleted — there is no audit read
// API), and it lives in one place, server-side.
//
// The audit trace is untouched by the hide: the disable row is written exactly as for any other
// soft-delete, with this actor and this reason. «след остаётся в истории правок» is therefore true
// at the ledger level even though no screen renders it yet (docs/NEXT-STEPS.md §4.3).
//
// WHY THE CALL IS HERE AND NOT IN `api/expenses.ts`: that module's `deleteExpense(id, reason)`
// sends `{reason}` ONLY. Sending the undo through it would silently drop `hide_from_feed` — the
// request would still 204 and the row would still be deleted, so nothing would look broken; the
// undone bill would simply keep appearing in the feed, struck through, forever. A second wrapper
// that spells the whole body is the smaller risk.

import { api } from "../../api/client";

/**
 * The system reason every toast undo is recorded with — verbatim from the brief (§9) and pattern
 * 15. NOT an enum member: the server stores it as the free-text `reason` on the append-only
 * disable audit row, so this constant IS the convention that makes those rows recognisable.
 * Never translate it, never interpolate into it.
 */
export const UNDO_SYSTEM_REASON = "отменено сразу после записи";

/** The exact DELETE body an undo sends. Two keys, no more — see {@link undoDeleteBody}. */
export interface UndoDeleteBody {
  /** Always {@link UNDO_SYSTEM_REASON}. A blank reason 400s (REASON_REQUIRED). */
  reason: string;
  /** Always the boolean `true` — the D3 feed-hide REQUEST (the service decides; see the header). */
  hide_from_feed: true;
}

/**
 * Build the undo's request body. Exported so the wire shape can be asserted without a transport,
 * and so there is exactly ONE place that spells it.
 *
 * TWO KEYS AND NOTHING ELSE. In particular there is no second reason field and no free-text the
 * caller can pass in: an undo is not an audited *judgement* the way an edit or a deliberate delete
 * is — it is the user saying «промахнулся» a second after tapping, and the value of the constant
 * is that every such row reads the same. A caller who wants to record a real reason wants
 * `deleteExpense` (api/expenses.ts), not this.
 */
export function undoDeleteBody(): UndoDeleteBody {
  return { reason: UNDO_SYSTEM_REASON, hide_from_feed: true };
}

/**
 * «Отменить» — soft-delete the record the toast is announcing.
 *
 * Resolves on 204. REJECTS on anything else, deliberately unswallowed: a 409 ALREADY_DISABLED
 * (the button tapped twice, or a second device), a 403, or a dead network are all states the
 * toast's owner has to render — an undo that silently "succeeds" while the bill stays in the
 * ledger is the one outcome worse than no undo at all. It returns nothing: the 204 carries no
 * body, and the caller already holds the created expense.
 *
 * The id is the one the create response returned. There is no client-side window check here (see
 * the module header) — a late tap still deletes; it just leaves a visible tombstone.
 */
export async function undoExpense(expenseId: number): Promise<void> {
  await api.delete(`/expenses/${expenseId}/`, { data: undoDeleteBody() });
}
