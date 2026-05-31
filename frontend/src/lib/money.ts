// money.ts — DISPLAY-ONLY money formatting. ZERO arithmetic on money values.
//
// The whole SPA holds NO money math (CLAUDE.md "What NOT to Use" / design manual §5): all
// splitting, netting, and roll-up happens server-side and arrives as decimal STRINGS. This
// module's only job is to turn ONE server string into the design's decomposed display parts
// (`.cur` = sign+symbol, integer digits, `.minor` = fraction) so the <Money> component can
// build `<span class="cur">+€</span>142<span class="minor">.50</span>` (design/balances.html).
//
// `Number(value)` appears below ONLY to feed Intl.NumberFormat for formatting and Math.abs for
// magnitude display — the numeric value is NEVER returned, NEVER summed, NEVER added to another
// money value. There is intentionally NO function here that adds/subtracts/reduces money. A
// `no money math` guard test (money.test.ts) reads this file as source text and fails the build
// if a reduce/+-summation over .amount/.total/.balance ever appears (T-05-04).

/** The decomposed display pieces a <Money> component renders into spans. */
export interface MoneyParts {
  /** Sign + currency symbol, assembled and leading, e.g. "+€" / "−€" / "€". */
  cur: string;
  /** The integer digits as displayed (locale-grouped), e.g. "142" or "1 500". */
  integer: string;
  /** The fraction WITH a leading dot, e.g. ".50"; empty string for a 0-minor-unit currency. */
  fraction: string;
}

export type MoneyKind = "credit" | "debit" | "settled";

export interface FormatOptions {
  /** When true, prefix a sign per `kind` (credit "+", debit "−", settled/zero none). */
  signed?: boolean;
  /** Drives the sign glyph when `signed`. Defaults to "settled" (no sign). */
  kind?: MoneyKind;
  /** BCP-47 locale for grouping/symbol. Defaults to "ru-RU" (the Cyrillic copy). */
  locale?: string;
}

/**
 * Derive the number of minor units for a currency from the platform's Intl data
 * (EUR→2, USD→2, JPY→0, BHD→3) — never hardcoded to 2. Falls back to 2 for an
 * unknown/garbage code. This is how the "data-driven minor units" rule is satisfied
 * client-side: the real Trip DTO has no `minorUnits` field, only `currency`.
 */
export function deriveMinorUnits(currency: string): number {
  try {
    const opts = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
    }).resolvedOptions();
    const mfd = opts.maximumFractionDigits;
    return typeof mfd === "number" ? mfd : 2;
  } catch {
    return 2;
  }
}

/** U+2212 MINUS SIGN (typographic), not the ASCII hyphen-minus. */
const MINUS = "−";

/**
 * Format a server money STRING into decomposed display parts via Intl.NumberFormat.
 *
 * @param value      decimal string from the wire, e.g. "142.50" (may carry its own sign)
 * @param currency   ISO-4217 code, e.g. "EUR"
 * @param minorUnits fraction digits (data-driven via {@link deriveMinorUnits})
 * @param opts       sign/kind/locale display options
 *
 * The magnitude is shown unsigned; the leading `.cur` sign is chosen by `kind` when `signed`
 * is set, so a server-signed balance and a UI-classified credit/debit render consistently.
 */
export function formatParts(
  value: string,
  currency: string,
  minorUnits: number,
  opts: FormatOptions = {},
): MoneyParts {
  const { signed = false, kind = "settled", locale = "ru-RU" } = opts;

  // Parse the string for DISPLAY ONLY (feed Intl) — never for arithmetic that feeds a total.
  // Math.abs so WE own the sign glyph (via kind), not Intl's locale-specific minusSign.
  // Guard a malformed money string (WR-06): the zod layer guarantees a STRING but not a numeric
  // decimal, so a stray "—" / grouped "1,234.50" / "" coerces to NaN. Feeding NaN to Intl renders
  // a garbage "€NaN"; instead fall back to a neutral 0-magnitude so the UI shows a calm "€0.00"
  // (or the currency's zero) rather than NaN. This is a display fallback, never a computed value.
  const parsed = Number(value);
  const magnitude = Number.isFinite(parsed) ? Math.abs(parsed) : 0;

  const nf = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: minorUnits,
    maximumFractionDigits: minorUnits,
  });
  const parts = nf.formatToParts(magnitude);

  // Pull the currency symbol; concatenate integer + group parts as the displayed integer;
  // take the fraction (if any). Ignore locale literals/decimal/minusSign — the design uses a
  // leading sign+symbol and a dot fraction regardless of locale punctuation.
  let symbol = "";
  let integer = "";
  let fraction = "";
  for (const part of parts) {
    if (part.type === "currency") {
      symbol = part.value;
    } else if (part.type === "integer" || part.type === "group") {
      integer += part.value;
    } else if (part.type === "fraction") {
      fraction = part.value;
    }
  }

  // Sign glyph: only when signed AND the kind implies a direction. settled/zero → none.
  let sign = "";
  if (signed) {
    if (kind === "credit") sign = "+";
    else if (kind === "debit") sign = MINUS;
  }

  return {
    cur: `${sign}${symbol}`,
    integer,
    fraction: fraction ? `.${fraction}` : "",
  };
}
