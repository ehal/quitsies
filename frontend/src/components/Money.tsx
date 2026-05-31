// Money.tsx — the ONE money renderer for the whole SPA. Display-only: it takes a
// decimal STRING from the wire and decomposes it via lib/money.ts into the design's
// `<span class="money"><span class="cur">+€</span>142<span class="minor">.50</span></span>`
// structure (design/balances.html L175-177). It NEVER sums, derives, or does any money
// arithmetic — all splitting/netting/roll-up is server-side (CLAUDE.md, UI-SPEC §Hard
// Interaction Contracts). The tabular right-aligned look comes entirely from the `.money`
// class; this wrapper only composes class names + injects the decomposed spans.

import type { MoneyKind } from "../lib/money";
import { deriveMinorUnits, formatParts } from "../lib/money";

export type { MoneyKind };

export interface MoneyProps {
  /** Decimal money string from the wire, e.g. "142.50" (may carry its own sign). */
  value: string;
  /** ISO-4217 currency code, e.g. "EUR". */
  currency: string;
  /**
   * Fraction digits. Optional — when omitted it is derived from `currency` via Intl
   * (EUR→2, JPY→0). The real Trip DTO has no `minorUnits` field, so this is data-driven,
   * never hardcoded to 2.
   */
  minorUnits?: number;
  /** Size variant — `.money.lg` (hero) / `.money.md`; default is the base size. */
  variant?: "lg" | "md";
  /** When true, render a leading sign per `kind` (credit "+", debit "−"). */
  signed?: boolean;
  /** Drives both the `.credit`/`.debit`/`.settled` color class and the sign glyph. */
  kind?: MoneyKind;
  /** BCP-47 locale for grouping/symbol. Defaults to the formatter's ru-RU. */
  locale?: string;
  /** Accessible label (Russian sign+magnitude). When omitted the digits speak for themselves. */
  "aria-label"?: string;
  /** Extra class names appended after the composed `.money …` classes. */
  className?: string;
}

/**
 * Render a single server money string into the `.money` / `.cur` / `.minor` structure.
 * Formatting only — zero arithmetic (the no-money-math guard test covers lib/money.ts).
 */
export function Money({
  value,
  currency,
  minorUnits,
  variant,
  signed = false,
  kind,
  locale,
  "aria-label": ariaLabel,
  className,
}: MoneyProps) {
  const units = typeof minorUnits === "number" ? minorUnits : deriveMinorUnits(currency);
  const parts = formatParts(value, currency, units, { signed, kind, locale });

  const classes = [
    "money",
    variant, // "lg" | "md" | undefined
    kind, // "credit" | "debit" | "settled" | undefined
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={classes} aria-label={ariaLabel}>
      <span className="cur">{parts.cur}</span>
      {parts.integer}
      {parts.fraction ? <span className="minor">{parts.fraction}</span> : null}
    </span>
  );
}

export default Money;
