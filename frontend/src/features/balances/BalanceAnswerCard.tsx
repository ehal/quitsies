// BalanceAnswerCard.tsx — the balances "answer card": the viewer's signed net (hero), every payer
// node's signed net, and a reconciliation foot. Reproduces design/balances.html L171-203
// (`.card.bal-answer` → `.answer-grid` → `.hero` + `.payer-net` + `.net-foot`).
//
// Every amount is a SERVER STRING from `balances.per_payer[].balance`, rendered via <Money>. There is
// ZERO client arithmetic here: the `kind` (credit/debit/settled) that drives the colorblind-safe
// sign + color is classified from the STRING's sign (`signKind`), not computed; the `.net-foot`
// «Сумма позиций сходится в ноль» is a static server-guaranteed trust line (balances.md "Gotchas"),
// not a client sum.

import { Avatar, Money, Reconcile } from "../../components";
import type { MoneyKind } from "../../components";

/** A payer node's net position as returned by the server (the string is authoritative). */
export interface PayerNet {
  /** Payer node's person id (stable key). */
  payer: number;
  /** Display name. */
  name: string;
  /** Signed net balance — a decimal STRING from `per_payer[].balance` (e.g. "142.50", "-118.00"). */
  balance: string;
  /** True for the authenticated viewer's payer cell (gets the «· вы» suffix). */
  isViewer?: boolean;
}

export interface BalanceAnswerCardProps {
  /**
   * The viewer's own payer-net row (the hero). Null when the viewer is not a payer node — then the
   * hero is suppressed and only the per-payer grid + reconcile foot render (balances.md "Gotchas":
   * viewer-net is READ from per_payer, never computed; absent → trip-wide summary, no personal hero).
   */
  viewer: PayerNet | null;
  /** Every payer node's signed net (the 3-up `.payer-net` grid). */
  perPayer: PayerNet[];
  /** ISO-4217 currency code for the trip. */
  currency: string;
  /** Fraction digits; omit to derive from `currency`. */
  minorUnits?: number;
}

/**
 * Classify a signed money STRING into a display kind WITHOUT arithmetic: a leading "-"/"−" is a
 * debit (you owe), a non-zero magnitude otherwise is a credit (you are owed), and an all-zero
 * magnitude is settled (calm grey). This drives ONLY the colorblind-safe sign glyph + color class
 * (UI-SPEC: credit `+`, debit `−`, settled grey — never color alone); it computes no money.
 */
export function signKind(value: string): MoneyKind {
  const trimmed = value.trim();
  if (trimmed.startsWith("-") || trimmed.startsWith("−")) return "debit";
  // Zero (any "0", "0.00", "0.000" shape) → settled; else a positive amount → credit.
  if (/^\+?0*[.,]?0*$/.test(trimmed)) return "settled";
  return "credit";
}

/** Russian sign+magnitude phrasing for the hero aria-label (never reads glyphs aloud). */
function heroAriaLabel(value: string): string {
  const kind = signKind(value);
  const magnitude = value.replace(/^[+\-−]/, "").trim();
  if (kind === "debit") return `вы должны ${magnitude}`;
  if (kind === "credit") return `вам должны ${magnitude}`;
  return "в расчёте";
}

export function BalanceAnswerCard({ viewer, perPayer, currency, minorUnits }: BalanceAnswerCardProps) {
  return (
    <div className="card bal-answer">
      <div className="answer-grid">
        {viewer ? (
          <div className="hero">
            <div className="t-kicker hero-kicker">Ваш баланс</div>
            <Money
              value={viewer.balance}
              currency={currency}
              minorUnits={minorUnits}
              variant="lg"
              signed
              kind={signKind(viewer.balance)}
              aria-label={heroAriaLabel(viewer.balance)}
            />
            <div className="hero-label">
              {signKind(viewer.balance) === "debit"
                ? "вы должны итого"
                : signKind(viewer.balance) === "credit"
                  ? "вам должны итого"
                  : "всё в расчёте"}
            </div>
            <div className="hero-sub">по поездке всё сходится в ноль</div>
          </div>
        ) : null}

        <div className="payer-net">
          {perPayer.map((p) => (
            <div className="pn" key={p.payer}>
              <Avatar payer name={p.name} personId={p.payer} />
              <span className="pn-name">{p.isViewer ? `${p.name} · вы` : p.name}</span>
              <Money
                value={p.balance}
                currency={currency}
                minorUnits={minorUnits}
                signed
                kind={signKind(p.balance)}
              />
            </div>
          ))}
        </div>

        <Reconcile className="net-foot">Сумма позиций сходится в ноль</Reconcile>
      </div>
    </div>
  );
}

export default BalanceAnswerCard;
