// TransferRow.tsx — one netted obligation, as a single tappable row (R05 «Кто кому должен»).
//
// The old edge was two stacked lines: avatars + amount on top, the names repeated underneath next
// to a «Записать оплату» button. It said everything twice and put the only action behind a 44px
// target at the end of the second line. The redesign is ONE line — pair → names → amount → chevron
// — and the WHOLE ROW is the button. The action a debt row exists for is "mark this paid", so the
// row is that action; the hint under the list says so once, instead of a button repeating it three
// times.
//
// Direction is never encoded by colour (UI-SPEC): the arrow glyph between the avatars, the left-to-
// right order, and the visible «Толя → Женя» all carry it. Both names stay NOMINATIVE — Russian
// dative cannot be derived from an arbitrary display name («должен Аня» was that bug) — and the
// spoken direction lives in the aria-label, where an appositive works.
//
// THE LABEL MUST CARRY THE AMOUNT TOO. Because the whole row is the <button>, `aria-label` wins
// over its contents (accname step 2C) and the control is atomic to a screen reader — so the
// <Money> inside is simply not announced. Without the amount in the label this screen says «кто
// кому должен» aloud and drops «и сколько», which is the other half of the question the product
// exists to answer: three rows would read identically apart from the names, and there would be no
// way to tell the €100 edge from the €18 one before opening it.
//
// The amount is a server STRING through <Money>. Nothing here computes money — `formatParts` is
// the same DISPLAY-ONLY decomposition <Money> itself uses, called here so the spoken text and the
// printed text come from ONE formatter and cannot drift (a hand-built «€100.00» would be a second
// one, and would be wrong the day a 0-minor-unit currency arrives).

import { Avatar, Icon, Money } from "../../components";
import { deriveMinorUnits, formatParts } from "../../lib/money";

export interface TransferRowProps {
  /** Resolved debtor display name (the wallet that owes). */
  debtorName: string;
  /** Resolved creditor display name (the wallet that is owed). */
  creditorName: string;
  /** Debtor's person id — the duet colour (Ф1). */
  debtorId?: string | number;
  /** Creditor's person id — the duet colour (Ф1). */
  creditorId?: string | number;
  /** The amount owed — a decimal STRING from `edges[].amount`. */
  amount: string;
  /** ISO-4217 currency code for the trip. */
  currency: string;
  /** Fraction digits; omit to derive from `currency`. */
  minorUnits?: number;
  /** Open settle-up prefilled with this edge. When omitted the row renders inert (not a button). */
  onSettle?: () => void;
}

/** The amount exactly as the row prints it («€100.00»), for the accessible name. */
function spokenAmount(amount: string, currency: string, minorUnits?: number): string {
  const units = typeof minorUnits === "number" ? minorUnits : deriveMinorUnits(currency);
  const parts = formatParts(amount, currency, units);
  return `${parts.cur}${parts.integer}${parts.fraction}`;
}

export function TransferRow({
  debtorName,
  creditorName,
  debtorId,
  creditorId,
  amount,
  currency,
  minorUnits,
  onSettle,
}: TransferRowProps) {
  const body = (
    <>
      <span className="pair" aria-hidden="true">
        <Avatar name={debtorName} personId={debtorId} />
        <Icon name="arrow" size={15} className="pair-arrow" />
        <Avatar name={creditorName} personId={creditorId} />
      </span>
      <span className="tr-claim">
        <b>{debtorName}</b> <span aria-hidden="true">→</span> <b>{creditorName}</b>
      </span>
      <Money value={amount} currency={currency} minorUnits={minorUnits} variant="md" className="tr-amt" />
      {onSettle ? (
        <span className="tr-chev" aria-hidden="true">
          <Icon name="arrow" size={16} />
        </span>
      ) : null}
    </>
  );

  if (!onSettle) {
    return <div className="transfer-row">{body}</div>;
  }

  return (
    <button
      type="button"
      className="transfer-row"
      onClick={onSettle}
      aria-label={`Записать оплату: должник ${debtorName}, получатель ${creditorName}, ${spokenAmount(
        amount,
        currency,
        minorUnits,
      )}`}
    >
      {body}
    </button>
  );
}

export default TransferRow;
