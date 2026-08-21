// BalanceAnswerCard.tsx — the two things the balances screen leads with: YOUR bottom line, and
// every wallet's position (R05).
//
// What changed in Ф3, and why:
//
//   • The hero is now «ВАШ ИТОГ · ЖЕНЯ» over one large number and one plain sentence («вам должны
//     итого»). Naming the viewer in the kicker is not decoration: on a shared ledger the first
//     question is "is this MY number", and a card headed «Ваш баланс» in a trip of six answers it
//     only by implication.
//   • The wallets moved into their own «Плательщики» card, and each cell shows the PAIR, not the
//     wallet owner alone. Галя and Вика settle through someone else, so on the old card they did
//     not exist — on the screen that decides what they owe. The duet avatars plus «за себя и
//     Галю» put them back.
//   • Every amount carries a WORD under it («ПОЛУЧАЕТ» / «ОТДАЁТ»), not just a sign and a colour.
//     Sign + colour is two encodings of one axis; one of them is invisible to a red-green
//     colourblind reader at 14px, and «−€118.00» alone still has to be decoded.
//
// Every amount is a SERVER STRING from `balances.per_payer[].balance`. There is ZERO client
// arithmetic: `signKind` classifies the string's SIGN (a character test, not a computed
// comparison), and the mint foot is a server-guaranteed trust line, not a client sum.

import { AvatarPair, Money, Reconcile, settlesForLabel } from "../../components";
import type { MoneyKind, PairMember } from "../../components";
import { peopleWord, walletsWord } from "../../lib/plural";

/** A payer node's net position as returned by the server (the string is authoritative). */
export interface PayerNet {
  /** Payer node's person id (stable key). */
  payer: number;
  /** Display name. */
  name: string;
  /** The people who settle through them, in display order (may be empty). Ids drive the duets. */
  dependents: PairMember[];
  /** Signed net balance — a decimal STRING from `per_payer[].balance` (e.g. "142.50", "-118.00"). */
  balance: string;
  /** True for the authenticated viewer's payer cell. */
  isViewer?: boolean;
}

export interface BalanceAnswerCardProps {
  /**
   * The viewer's own payer-net row (the hero). Null when the viewer is not resolvable to a payer
   * node — then the hero is suppressed and only the payers card renders (balances.md "Gotchas":
   * viewer-net is READ from per_payer, never computed).
   */
  viewer: PayerNet | null;
  /** Every payer node's signed net (the 3-up grid). */
  perPayer: PayerNet[];
  /** Everyone on the trip — the «6 человек» half of the section caption. */
  headcount: number;
  /** ISO-4217 currency code for the trip. */
  currency: string;
  /** Fraction digits; omit to derive from `currency`. */
  minorUnits?: number;
}

/**
 * Classify a signed money STRING into a display kind WITHOUT arithmetic: a leading "-"/"−" is a
 * debit (you owe), a non-zero magnitude otherwise is a credit (you are owed), and an all-zero
 * magnitude is settled (calm grey). This drives ONLY the colourblind-safe sign glyph + colour
 * class; it computes no money.
 */
export function signKind(value: string): MoneyKind {
  const trimmed = value.trim();
  if (trimmed.startsWith("-") || trimmed.startsWith("−")) return "debit";
  // Zero (any "0", "0.00", "0.000" shape) → settled; else a positive amount → credit.
  if (/^\+?0*[.,]?0*$/.test(trimmed)) return "settled";
  return "credit";
}

/** The sentence under the hero number — the whole point of the screen, in three words. */
export function heroSentence(kind: MoneyKind): string {
  if (kind === "debit") return "вы должны итого";
  if (kind === "credit") return "вам должны итого";
  return "вы в расчёте";
}

/** The word under a payer cell's amount. Direction as a VERB — never a gendered pronoun. */
export function positionWord(kind: MoneyKind): string {
  if (kind === "debit") return "отдаёт";
  if (kind === "credit") return "получает";
  return "в расчёте";
}

/** Russian sign+magnitude phrasing for the hero aria-label (never reads glyphs aloud). */
function heroAriaLabel(value: string): string {
  const kind = signKind(value);
  const magnitude = value.replace(/^[+\-−]/, "").trim();
  if (kind === "debit") return `вы должны ${magnitude}`;
  if (kind === "credit") return `вам должны ${magnitude}`;
  return "в расчёте";
}

export function BalanceAnswerCard({
  viewer,
  perPayer,
  headcount,
  currency,
  minorUnits,
}: BalanceAnswerCardProps) {
  return (
    <>
      {viewer ? (
        <div className="card bal-answer">
          <div className="hero">
            <div className="t-kicker hero-kicker">Ваш итог · {viewer.name}</div>
            <Money
              value={viewer.balance}
              currency={currency}
              minorUnits={minorUnits}
              variant="lg"
              signed
              kind={signKind(viewer.balance)}
              aria-label={heroAriaLabel(viewer.balance)}
            />
            <div className="hero-label">{heroSentence(signKind(viewer.balance))}</div>
          </div>
        </div>
      ) : null}

      <section>
        <div className="sec-head">
          <h2>Плательщики</h2>
          <span className="sec-count">
            {perPayer.length} {walletsWord(perPayer.length)} · {headcount} {peopleWord(headcount)}
          </span>
        </div>

        <div className="card bal-payers">
          {/* --cols drives the grid: as many columns as there are wallets, capped at three. */}
          <div
            className="payer-net"
            style={{ "--cols": Math.min(perPayer.length, 3) } as React.CSSProperties}
          >
            {perPayer.map((p) => {
              const kind = signKind(p.balance);
              return (
                <div className="pn" key={p.payer}>
                  <AvatarPair payerName={p.name} payerId={p.payer} dependents={p.dependents} />
                  <span className="pn-name">{p.isViewer ? `${p.name} · вы` : p.name}</span>
                  <span className="pn-for">
                    {settlesForLabel(p.dependents.map((d) => d.name))}
                  </span>
                  <Money
                    value={p.balance}
                    currency={currency}
                    minorUnits={minorUnits}
                    signed
                    kind={kind}
                  />
                  <span className="amt-word">{positionWord(kind)}</span>
                </div>
              );
            })}
          </div>

          {/* The server guarantees the positions net to zero, and saying so out loud is what makes
              the rest of the card believable. A STATIC trust line — never a client sum. */}
          <Reconcile className="net-foot">Сумма позиций сходится в ноль</Reconcile>
        </div>
      </section>
    </>
  );
}

export default BalanceAnswerCard;
