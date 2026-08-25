// CheckoutSheet.tsx — «Мы на кассе» (Ф5 Л4). The list becomes a bill.
//
// The sheet asks four things, in the order a person at a till can answer them: the receipt total
// (in focus, because that is what they are holding), what actually went through (defaulting to the
// basket, correctable), how much of it was alcohol and for whom, and who paid.
//
// TWO RULES THIS SCREEN EXISTS TO ENFORCE:
//
//   THE PAYER IS NEVER PRE-SELECTED. «Плательщика спрашиваем всегда — на кассе может оказаться кто
//     угодно.» A default here would be a guess about money, and a wrong guess is a debt recorded
//     against the wrong person that nobody notices until the trip is over.
//   THE CLIENT COMPUTES NOTHING. The total is the string the person typed; the alcohol sum is
//     another string; the split is the SERVER's, computed by the engine after this POST. The one
//     numeric comparison here (alcohol ≤ total) is a guard done in integer minor units, never in
//     floating point, and the server enforces the same rule independently
//     (ALCOHOL_EXCEEDS_TOTAL) — this only makes the rejection arrive before the request does.

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { checkoutList } from "../../api/shopping";
import { queryKeys } from "../../api/queryKeys";
import type { ListItemT, PersonT, ShoppingListDetailT } from "../../api/dto";
import { domainMessage, toUiError } from "../../lib/errors";
import { itemsWord, naCollective, pluralRu } from "../../lib/plural";
import { Banner, Button, Chip, Icon, Money, Sheet } from "../../components";
import { dot, toMinorUnits } from "./minorUnits";

export interface CheckoutSheetProps {
  open: boolean;
  onClose: () => void;
  list: ShoppingListDetailT;
  /** The rows currently in the basket — the default «купленное». */
  basket: ListItemT[];
  persons: PersonT[];
  /** The wallets — «оплата идёт через кошелёк» is resolved server-side; these are for context. */
  payerNodes: PersonT[];
  currency: string;
  tripId: number;
}

export function CheckoutSheet({
  open,
  onClose,
  list,
  basket,
  persons,
  payerNodes,
  currency,
  tripId,
}: CheckoutSheetProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const totalRef = useRef<HTMLInputElement>(null);

  const [total, setTotal] = useState("");
  const [payer, setPayer] = useState<number | null>(null);
  const [alcoholTotal, setAlcoholTotal] = useState("");
  const [drinkers, setDrinkers] = useState<number[]>([]);
  const [dropped, setDropped] = useState<number[]>([]);
  const [itemsOpen, setItemsOpen] = useState(false);
  // Whether the alcohol block is showing when the basket flagged nothing. Without this the block
  // was gated on `alcoholTotal` being non-empty AND was the only place to type it — a receipt with
  // wine that nobody flagged on the list could not record its alcohol at all.
  const [alcoholOpen, setAlcoholOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A 409 means someone at the same till pressed the button first. The expense id is NOT read off
  // our stale copy of the list (it is still null there) — the list query is re-read instead, and
  // `list.expense` arrives with the next render.
  const [conflict, setConflict] = useState(false);

  // Re-opening the sheet must not restore the last attempt's numbers — a stale total next to a
  // fresh receipt is the single most expensive mistake this screen could invite.
  useEffect(() => {
    if (!open) return;
    setTotal("");
    setPayer(null);
    setAlcoholTotal("");
    setDrinkers([]);
    setDropped([]);
    setItemsOpen(false);
    setAlcoholOpen(false);
    setError(null);
    setConflict(false);
    // «сумма чека (decimal, в фокусе)». NOT the `autoFocus` attribute: Sheet moves focus to the
    // dialog itself when it opens, and since Sheet is this component's CHILD its effect runs
    // FIRST — an autoFocus applied at commit time would be silently overridden a moment later.
    //
    // `preventScroll` AND THE INVARIANT THAT MAKES IT SAFE (Ф7). The sheet is now a real scroll
    // container (`.sheet { max-height; overflow-y: auto }`), so suppressing scroll-on-focus COULD
    // strand the caret above the fold. It does not, because of two facts that hold together:
    // Sheet unmounts its children when closed, so every open starts a fresh node at scrollTop 0;
    // and the effect above collapses the basket (`setItemsOpen(false)`) and clears the error
    // banner, so this field is the first thing under the heading every single time. Both are
    // pinned by «re-opening after «Отмена» starts from an empty receipt» in the tests.
    // Keep it: without the flag the browser also scrolls the DOCUMENT behind the scrim, which is
    // the viewport yank Sheet.tsx is written to avoid — and `scrollIntoView` is banned outright
    // (a11y.sweep.test.tsx). If this field ever stops being the first one in the sheet, the fix is
    // to focus whatever IS first, not to drop the flag.
    totalRef.current?.focus({ preventScroll: true });
  }, [open]);

  const bought = basket.filter((item) => !dropped.includes(item.id));
  const alcoholRows = bought.filter((item) => item.is_alcohol);
  // What will be carried over: everything on the list that is not being bought.
  const leftoverCount = list.items.length - bought.length;

  const totalMinor = toMinorUnits(total);
  const alcoholMinor = alcoholTotal.trim() === "" ? 0 : toMinorUnits(alcoholTotal);

  const alcoholOverTotal =
    totalMinor !== null && alcoholMinor !== null && alcoholMinor > totalMinor;
  const alcoholNeedsPeople = (alcoholMinor ?? 0) > 0 && drinkers.length === 0;

  const blocked =
    totalMinor === null ||
    payer === null ||
    bought.length === 0 ||
    alcoholMinor === null ||
    alcoholOverTotal ||
    alcoholNeedsPeople;

  const checkout = useMutation({
    mutationFn: () =>
      checkoutList(list.id, {
        total: dot(total),
        payer: payer!,
        item_ids: bought.map((item) => item.id),
        alcohol_total: (alcoholMinor ?? 0) > 0 ? dot(alcoholTotal) : null,
        alcohol_persons: (alcoholMinor ?? 0) > 0 ? drinkers : [],
        date: localDay(),
      }),
    onSuccess: async (result) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.shoppingLists(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.shoppingList(list.id) }),
        // The bill changed the ledger, so every screen that reads it must re-read it.
        queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
      ]);
      onClose();
      // Straight to the bill that was just created — the composition is on it, which is the
      // receipt this whole flow exists to produce.
      navigate(`/trips/${tripId}/expenses/${result.expense.expense.id}`);
    },
    onError: (e: unknown) => {
      const ui = toUiError(e);
      if (ui.kind === "conflict") {
        // TWO codes reach this branch and they mean opposite things (views.py::_CONFLICT_CODES):
        // ALREADY_ARCHIVED — somebody at the same till got there first and a bill EXISTS; GONE —
        // the list was removed between the resolve and this tap, so nothing was recorded at all.
        // Both used to print «расход по нему создан», which on the second one sends a person
        // hunting through the history for a bill that does not exist. `conflict` stays keyed to
        // the archived case alone: it is what offers «Открыть расход», and there is nothing to
        // open when the list is gone.
        const archived = ui.code === "SHOPPING_LIST_ALREADY_ARCHIVED";
        setConflict(archived);
        setError(
          archived
            ? "Список уже закрыт — расход по нему создан."
            : domainMessage(ui.code, "Список больше недоступен — расход не создан."),
        );
        // Re-read the list so its `expense` (and its archived state) arrive; the button below
        // appears as soon as they do.
        void queryClient.invalidateQueries({ queryKey: queryKeys.shoppingList(list.id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.shoppingLists(tripId) });
        return;
      }
      setError(
        ui.kind === "domain"
          ? // NEVER `ui.detail` — the engine's own English («nothing was bought — there is no
            // receipt to record.»), printed at somebody standing at a till. `domainMessage` maps
            // the CODE to Russian and falls back to this sheet's own line. Same rule as
            // `useTickQueue` and the two list screens.
            domainMessage(ui.code, "Не удалось создать расход по чеку. Попробуйте ещё раз.")
          : ui.kind === "fields"
            ? "Проверьте сумму и плательщика."
            : "Сервер не ответил. Попробуйте ещё раз.",
      );
    },
  });

  // «Магазин · участвуют все 6 · алкоголь €9.60 на двоих». The amount goes through <Money> like every
  // other amount in the app rather than being pasted into a template with a hand-typed € — the
  // currency symbol is the trip's, and Intl is what knows how to spell it.
  const showAlcoholInSub = (alcoholMinor ?? 0) > 0 && drinkers.length > 0;
  const showAlcohol = alcoholRows.length > 0 || alcoholOpen || alcoholTotal.trim() !== "";

  return (
    <Sheet open={open} onClose={onClose} aria-label="Мы на кассе">
      <div className="card-pad">
        <h2 className="t-heading">Мы на кассе</h2>
        <p className="t-caption">
          {list.name} · в корзине {bought.length} {itemsWord(bought.length)}
        </p>

        {error ? (
          <Banner
            kind="error"
            action={
              conflict && list.expense ? (
                <Button
                  as="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => navigate(`/trips/${tripId}/expenses/${list.expense}`)}
                >
                  Открыть расход
                </Button>
              ) : undefined
            }
          >
            {error}
          </Banner>
        ) : null}

        {/* ── 1. the receipt ───────────────────────────────────────────────── */}
        <div className="card card-pad checkout-total">
          <div className="checkout-amount">
            <label className="label" htmlFor="checkout-total">
              Сумма по чеку
            </label>
            <span className="t-caption">{currency}</span>
          </div>
          <input
            id="checkout-total"
            ref={totalRef}
            className="input money-input"
            type="text"
            inputMode="decimal"
            value={total}
            placeholder="0.00"
            aria-invalid={total.trim() !== "" && totalMinor === null}
            onChange={(e) => setTotal(e.target.value)}
          />
          {total.trim() !== "" && totalMinor === null ? (
            <span className="field-error" role="alert">
              <Icon name="alert" size={14} />
              Введите сумму числом, например 64.30
            </span>
          ) : null}
        </div>

        {/* ── 2. what actually went through ────────────────────────────────── */}
        <div className="card checkout-items">
          <button
            type="button"
            className="shop-row"
            aria-expanded={itemsOpen}
            onClick={() => setItemsOpen((v) => !v)}
          >
            <span className="shop-row-title">
              Купленное — <b>{bought.length} {itemsWord(bought.length)}</b> · можно поправить
            </span>
            <Icon name="chevron-updown" size={16} />
          </button>
          {itemsOpen ? (
            <div className="shop-rows">
              {basket.map((item) => {
                const isDropped = dropped.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`shop-row${isDropped ? "" : " is-checked"}`}
                    role="checkbox"
                    aria-checked={!isDropped}
                    onClick={() =>
                      setDropped((current) =>
                        isDropped
                          ? current.filter((id) => id !== item.id)
                          : [...current, item.id],
                      )
                    }
                  >
                    <span className="shop-box" aria-hidden="true">
                      <Icon name="check" size={14} />
                    </span>
                    <span className="shop-row-title">
                      {item.title}
                      {item.qty_text ? <span className="shop-qty"> {item.qty_text}</span> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* ── 3. the alcohol slice ─────────────────────────────────────────── */}
        {/* Shown when the basket flagged something, when a sum has been typed (so dropping the last
            flagged row at the till cannot HIDE a value that would still be sent), or when the
            person asked for it with the control below. */}
        {showAlcohol ? (
          <div className="card card-pad checkout-alcohol">
            <div className="section-label">
              <h3 className="t-heading">Алкоголь из чека</h3>
              {alcoholRows.length > 0 ? (
                <span className="tag tag-alcohol">
                  {alcoholRows.length} {itemsWord(alcoholRows.length)}
                </span>
              ) : null}
            </div>
            {alcoholRows.map((item) => (
              <p key={item.id} className="t-caption">
                {item.title}
                {item.qty_text ? ` ${item.qty_text}` : ""} — помечен в списке
              </p>
            ))}

            <label className="label" htmlFor="checkout-alcohol">
              Сумма алкоголя
            </label>
            <input
              id="checkout-alcohol"
              className="input money-input"
              type="text"
              inputMode="decimal"
              value={alcoholTotal}
              placeholder="0.00"
              aria-invalid={alcoholTotal.trim() !== "" && (alcoholMinor === null || alcoholOverTotal)}
              onChange={(e) => setAlcoholTotal(e.target.value)}
            />
            {alcoholTotal.trim() !== "" && alcoholMinor === null ? (
              <span className="field-error" role="alert">
                <Icon name="alert" size={14} />
                Введите сумму числом, например 9.60
              </span>
            ) : alcoholOverTotal ? (
              <span className="field-error" role="alert">
                <Icon name="alert" size={14} />
                Алкоголь не может быть больше чека
              </span>
            ) : null}

            <span className="label" id="alcohol-people-label">
              На кого покупался
            </span>
            {/* A labelled GROUP, not a bare row of buttons: this sheet has two chip rows that name
                the same people for different reasons, and without the grouping a screen reader
                (or a test) cannot tell «кто пил» from «кто платил». */}
            <div className="checkout-people" role="group" aria-labelledby="alcohol-people-label">
              {persons.map((person) => {
                const on = drinkers.includes(person.id);
                return (
                  <Chip
                    key={person.id}
                    on={on}
                    off={!on}
                    name={person.display_name}
                    personId={person.id}
                    onClick={() =>
                      setDrinkers((current) =>
                        on ? current.filter((id) => id !== person.id) : [...current, person.id],
                      )
                    }
                  />
                );
              })}
            </div>
            {alcoholNeedsPeople ? (
              <span className="field-error" role="alert">
                <Icon name="alert" size={14} />
                Укажите, на кого покупался алкоголь
              </span>
            ) : null}
          </div>
        ) : (
          // Nothing in the basket is flagged — the usual grocery run. One quiet way in for the
          // receipt that had wine on it anyway, rather than a block on every checkout.
          <Button variant="ghost" onClick={() => setAlcoholOpen(true)}>
            В чеке был алкоголь
          </Button>
        )}

        {/* ── 4. who paid ─────────────────────────────────────────────────── */}
        <div className="card card-pad checkout-payer">
          <span className="label" id="payer-people-label">
            Кто платил на кассе
          </span>
          <div className="checkout-people" role="group" aria-labelledby="payer-people-label">
            {persons.map((person) => (
              <Chip
                key={person.id}
                on={payer === person.id}
                name={person.display_name}
                personId={person.id}
                onClick={() => setPayer(payer === person.id ? null : person.id)}
              />
            ))}
          </div>
          <span className="hint">
            Плательщика спрашиваем всегда — на кассе может оказаться кто угодно.
            {payer !== null && payerNodes.every((node) => node.id !== payer)
              ? ` Оплата пойдёт через кошелёк: ${walletOf(payer, persons)}.`
              : ""}
          </span>
        </div>

        {/* ── the consequence, said before it happens ──────────────────────── */}
        {leftoverCount > 0 ? (
          <div className="checkout-note">
            <Icon name="arrow" size={15} />
            <span>
              {leftoverCount}{" "}
              {pluralRu(
                leftoverCount,
                "некупленный пункт переедет",
                "некупленных пункта переедут",
                "некупленных пунктов переедут",
              )}{" "}
              в новый список «{list.name} · {todayShort()}», этот уйдёт в архив
            </span>
          </div>
        ) : (
          <div className="checkout-note">
            <Icon name="check-circle" size={15} />
            <span>Куплено всё — список уйдёт в архив со ссылкой на расход</span>
          </div>
        )}

        <Button
          variant="primary"
          disabled={blocked || checkout.isPending}
          onClick={() => checkout.mutate()}
        >
          {checkout.isPending ? (
            "Создаём…"
          ) : totalMinor !== null ? (
            <>
              Создать расход <Money value={dot(total)} currency={currency} />
            </>
          ) : (
            "Создать расход"
          )}
        </Button>
        <div className="checkout-sub">
          {`Магазин · участвуют все ${persons.length}`}
          {showAlcoholInSub ? (
            <>
              {" · алкоголь "}
              <Money value={dot(alcoholTotal)} currency={currency} />
              {` ${naCollective(drinkers.length)}`}
            </>
          ) : null}
        </div>

        {/* A NAMED WAY OUT. Every other sheet in the app has one (SettleBookingSheet,
            CancelBookingSheet, DeleteExpenseSheet, «Записать перевод», «Профиль»); this one is the
            longest, and on a phone it is tall enough to cover the scrim it used to be dismissed by.
            The scrim tap and Escape still work — this is the affordance that SAYS so, and it is
            deliberately last, so the focus trap's final stop is the exit rather than the button
            that spends money. */}
        <Button
          type="button"
          variant="ghost"
          block
          onClick={onClose}
          disabled={checkout.isPending}
        >
          Отмена
        </Button>
      </div>
    </Sheet>
  );
}

/** «через Толю» — the wallet a dependent settles through, for the payer hint. */
function walletOf(personId: number, persons: PersonT[]): string {
  const person = persons.find((p) => p.id === personId);
  const wallet = person?.settled_by
    ? persons.find((p) => p.id === person.settled_by)
    : undefined;
  return wallet?.display_name ?? person?.display_name ?? "";
}

/**
 * The shopper's own calendar day, as YYYY-MM-DD.
 *
 * NOT the server's. `timezone.localdate()` on a UTC server files a receipt bought at 01:50 in
 * Athens under YESTERDAY — the card then reads «Вчера» next to a bill somebody is still
 * holding. The add-expense form has always sent the client's date for exactly this reason; the
 * checkout now matches it. Built from the LOCAL parts rather than `toISOString()`, which converts
 * to UTC and reintroduces the bug it is here to avoid.
 */
export function localDay(now: Date = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** «22.08» — the date the carry-over list will be named after, in the shopper's day. */
function todayShort(now: Date = new Date()): string {
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  return `${dd}.${mm}`;
}

export default CheckoutSheet;
