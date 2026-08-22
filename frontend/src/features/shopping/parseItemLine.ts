// parseItemLine.ts — «строка = пункт» (Л3). Pure, no React, no network.
//
// Turns the quick-add textarea into rows. One line is one item, and a trailing quantity is
// recognised in the two shapes people actually type at a market:
//
//   «молоко ×2»     → Молоко      · ×2
//   «помидоры 1 кг» → Помидоры    · 1 кг
//   «3 шт салфетки» → is NOT a quantity (the tail is what is parsed, never a leading number —
//                     «6 сыров» is a name, and guessing wrong renames the item)
//   «кофе молотый»  → Кофе молотый · (no quantity)
//
// THE QUANTITY IS TEXT, NOT A NUMBER. It is never multiplied by anything: the ledger's money
// comes from the receipt total at checkout, not from the list. Storing «2 кг» as {value: 2,
// unit: "кг"} would invite exactly the arithmetic this project keeps server-side, and would lose
// «пара пучков» — which is a perfectly good thing to write on a shopping list.
//
// WHY THIS LIVES ON THE CLIENT: it is a typing convenience attached to one textarea, and the
// server stores whatever tail it is given. When the Telegram bot arrives it will need the same
// parse, and THAT is the moment to move it server-side — one parser in two languages is the
// drift this codebase avoids everywhere else.

/** One parsed row, in the shape the API's bulk-add endpoint takes. */
export interface ParsedItem {
  title: string;
  qty_text: string;
  is_alcohol: boolean;
}

/**
 * The recognised quantity tail, anchored to the END of the line:
 *   - a multiplier: «×2», «x2», «х2» (Cyrillic), «*2», with or without a space;
 *   - a measure: a number followed by a unit («1 кг», «3 шт», «0,5 л», «500 g»).
 *
 * Units are an explicit list rather than "any word": «молоко утреннее 2 пакета» has no unit we
 * know, and inventing one would strip «пакета» off the name.
 */
const QTY_TAIL =
  /\s*(?:([×xх*]\s*\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?\s*(?:кг|гр|г|мл|л|шт(?:ук[аи]?)?|уп|пач(?:ки|ка)?|kg|ml|l|g|pcs?)))$/iu;

/** Leading list decoration people paste in from notes: «- », «• », «* », «1. », «1) ». */
const LEADING_BULLET = /^\s*(?:[-–—•*]|\d+[.)])\s+/u;

/** Collapse the multiplier to ONE canonical shape, so «x 2», «х2» and «*2» all read «×2». */
function normalizeMultiplier(tail: string): string {
  return tail.replace(/^[×xх*]\s*/iu, "×");
}

/** Normalise a measure tail to «<number> <unit>» — «2кг» and «2  кг» both read «2 кг». */
function normalizeMeasure(tail: string): string {
  return tail.replace(/^(\d+(?:[.,]\d+)?)\s*/u, "$1 ");
}

/**
 * Capitalise the first letter — «помидоры» → «Помидоры», matching Л3's preview.
 *
 * A first word that already carries capitals of its own («iPhone», «BBQ», «Coca-Cola») is left
 * exactly as typed: "fixing" it would be the app overruling a name the person knows better.
 */
function capitalizeFirst(text: string): string {
  const first = text[0];
  if (!first) return text;
  const firstWord = text.split(/\s/u)[0];
  if (/[A-ZА-ЯЁ]/u.test(firstWord)) return text;
  return first.toLocaleUpperCase("ru") + text.slice(1);
}

/**
 * Parse ONE line into a row, or `null` when the line carries no item (blank, or decoration only).
 *
 * `is_alcohol` is left FALSE here on purpose: the alcohol suggestion is a separate, human-decided
 * step (see alcoholHints.ts and Л3's «похоже на алкоголь — пометить?»). A parser that flagged it
 * itself would be deciding on someone's behalf what the design deliberately asks.
 */
export function parseItemLine(line: string): ParsedItem | null {
  const cleaned = line.replace(LEADING_BULLET, "").trim();
  if (!cleaned) return null;

  const match = QTY_TAIL.exec(cleaned);
  if (!match) return { title: capitalizeFirst(cleaned), qty_text: "", is_alcohol: false };

  const title = cleaned.slice(0, match.index).trim();
  // A line that is ONLY a quantity («×2», «2 кг») has no item in it — the "tail" is the whole
  // line, and stripping it would leave a nameless row. Keep it as the title instead.
  if (!title) return { title: capitalizeFirst(cleaned), qty_text: "", is_alcohol: false };

  const qty = match[1] ? normalizeMultiplier(match[1].trim()) : normalizeMeasure(match[2].trim());
  return { title: capitalizeFirst(title), qty_text: qty, is_alcohol: false };
}

/** Parse a whole textarea. Blank lines are skipped, not turned into empty rows. */
export function parseItemLines(text: string): ParsedItem[] {
  return text
    .split(/\r?\n/u)
    .map(parseItemLine)
    .filter((row): row is ParsedItem => row !== null);
}
