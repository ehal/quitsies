// DebtEdge.tsx — the gold-standard directed-debt row. Reproduces the design/balances.html
// `.edge-row` DOM verbatim (L213-226): `.edge-top` (`.pair`: debtor Avatar → arrow Icon →
// creditor Avatar.payer) + `.edge-amt` (Money); `.edge-bottom` (`.edge-claim`
// "<b>{debtor}</b> -> <b>{creditor}</b>" + a secondary "Записать оплату" Button).
//
// NOTE on classes: `.edge-row`/`.edge-top`/`.pair`/`.edge-bottom`/`.edge-claim` are the
// gold-standard edge layout classes from balances.html (the screen-local block that styles
// the canonical edge); the design-system.css edge vocabulary is `.edge`/`.edge .who`/
// `.edge .arrow`/`.edge .edge-amt` (there is NO `.edge-row` in design-system.css — see the
// 05-01 SUMMARY note). DebtEdge mirrors the balances DOM so the BalancesPage drops it in and
// supplies the matching `.edge-*` layout CSS; the generic `Row` primitive (Row.tsx) wraps the
// design-system `.edge` family.
//
// Direction is colorblind-safe (UI-SPEC §Hard Interaction Contracts): the arrow glyph + the
// the arrow + the leading position encode who-owes-whom — never color. The visible text keeps
// both names in the NOMINATIVE because Russian dative cannot be derived from an arbitrary
// name ("должен Аня" was wrong, and no rule fixes a transliterated one); the direction is
// spelled out for screen readers in the aria-label instead, where an appositive works:
// "Должник X, получатель Y".
// The amount is a server STRING rendered through Money (zero client arithmetic).

import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Money } from "./Money";

export interface DebtEdgeProps {
  /** Resolved debtor display name (the person who owes). */
  debtorName: string;
  /** Resolved creditor display name (the payer node who is owed). */
  creditorName: string;
  /** The debtor's person id → its avatar duet colour (Ф1). */
  debtorId?: string | number;
  /** The creditor's person id → its avatar duet colour (Ф1). */
  creditorId?: string | number;
  /** The amount owed — a decimal STRING from `edges[].amount`. */
  amount: string;
  /** ISO-4217 currency code for the trip. */
  currency: string;
  /** Fraction digits; omit to derive from `currency`. */
  minorUnits?: number;
  /**
   * Settle handler. Receives the REAL payer identities so the caller can navigate to
   * `/trips/:id/settle` with `from`/`to`/`amt` (router state, not slugs). When omitted the
   * "Записать оплату" button is not rendered.
   */
  onSettle?: () => void;
  /** Optional initials override for the debtor avatar (else derived from debtorName). */
  debtorInitials?: string;
  /** Optional initials override for the creditor avatar (else derived from creditorName). */
  creditorInitials?: string;
  className?: string;
}

export function DebtEdge({
  debtorName,
  creditorName,
  debtorId,
  creditorId,
  amount,
  currency,
  minorUnits,
  onSettle,
  debtorInitials,
  creditorInitials,
  className,
}: DebtEdgeProps) {
  return (
    <div className={["edge-row", className].filter(Boolean).join(" ")}>
      <div className="edge-top">
        <div className="pair">
          <Avatar name={debtorName} personId={debtorId} aria-label={debtorName}>
            {debtorInitials}
          </Avatar>
          <Icon name="arrow" size={18} aria-hidden />
          <Avatar payer name={creditorName} personId={creditorId} aria-label={creditorName}>
            {creditorInitials}
          </Avatar>
        </div>
        <div className="edge-amt">
          <Money value={amount} currency={currency} minorUnits={minorUnits} />
        </div>
      </div>
      <div className="edge-bottom">
        <span
          className="edge-claim"
          aria-label={`Должник ${debtorName}, получатель ${creditorName}`}
        >
          <b>{debtorName}</b> <span aria-hidden="true">&rarr;</span> <b>{creditorName}</b>
        </span>
        {onSettle ? (
          <Button as="button" variant="secondary" size="sm" onClick={onSettle}>
            Записать оплату
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export default DebtEdge;
