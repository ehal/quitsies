// splitStory.ts — the expense card's «Как разделили» told as sentences instead of tables.
//
// The card used to answer "how was this split?" with three headed tables — состав счёта, кто
// ел/пил/платил, доли — one of which («Кто пил · 0») was routinely a heading over an empty box.
// Three tables is how you'd store the answer, not how you'd say it. Said out loud it is two or
// three sentences:
//
//     Общее €108.00 · на пятерых — по €21.60
//     Отдельно: Юля — €24.40
//     Алкоголь €54.00 · Женя и Толя — по €27.00
//     108.00 + 24.40 + 54.00 = 186.40 — сходится с чеком
//
// THIS MODULE COMPUTES NO MONEY. Every amount below is a server STRING passed straight through:
// the layer totals are `breakdown.food_component` / `alcohol_component` / the personal line
// items, and the per-head figures are `breakdown.food_per_eater` / `alcohol_per_drinker`, which
// the ENGINE derives (domain.per_head_nominal) precisely so the browser does not divide. The only
// numbers this file produces are participant COUNTS, and the only string surgery is choosing a
// Russian word form.
//
// The closing equation is a JOIN, not a sum: it prints amounts separated by "+" and the total the
// server sent, and its truth rests on the server's own decomposition invariant (food + alcohol ==
// total, INV-2). Critically it is built from the server's COMPONENTS, not from the story lines
// that happen to be on screen — those are different things. A personal line item is a row worth
// showing whether or not the server has told us how it decomposed the bill; adding it to the
// equation because it was rendered would print «132.40 + 24.40 + 54.00 = 186.40» whose left side
// is 210.80, under the words «сходится с чеком». The equation stays silent until the server
// supplies a `personal_component`, because we cannot check the arithmetic without doing it.

import { naCollective, peopleWord } from "../../lib/plural";

/** Which layer a story line describes — drives the swatch colour and nothing else. */
export type SplitLineKind = "shared" | "personal" | "alcohol";

/** One sentence of the split story. Every money field is a server string, verbatim. */
export interface SplitLine {
  /** Stable React key. */
  key: string;
  kind: SplitLineKind;
  /** The leading noun: «Общее» / «Отдельно» / «Алкоголь». */
  label: string;
  /** The layer's total — a SERVER string. */
  amount: string;
  /** Who it fell on, already phrased: «на пятерых» / «Женя и Толя» / «Юля». */
  who: string;
  /** The per-head SERVER string, or null when the layer has no per-head reading to give. */
  perHead: string | null;
  /** What follows the per-head amount: «с человека» / «на пившего». "" when perHead is null. */
  perHeadTail: string;
}

/** The inputs the story needs — all of them straight off the expense-detail response. */
export interface SplitStoryInput {
  /** `breakdown.food_component` — the SHARED food side (server string). */
  foodComponent: string;
  /** `breakdown.alcohol_component` (server string). */
  alcoholComponent: string;
  /** `breakdown.food_per_eater` — the engine's per-head nominal, or null/undefined. */
  foodPerEater?: string | null;
  /** `breakdown.alcohol_per_drinker` — the engine's per-head nominal, or null/undefined. */
  alcoholPerDrinker?: string | null;
  /** Display names of everyone who ate, in trip order. */
  eaters: string[];
  /** Display names of everyone who drank, in trip order. */
  drinkers: string[];
  /** Ф2's personal line items: a dish charged wholly to one person. */
  personal?: { name: string; amount: string; title?: string | null }[];
}

/** True when a money string is zero in any shape ("0", "0.00", "-0.000"). No arithmetic. */
export function isZeroAmount(value: string): boolean {
  return /^[+-]?0*[.,]?0*$/.test(value.trim());
}

/**
 * Name a group the way a person would: up to three get named, more get counted.
 *
 * Three is where a list stops being informative — «Женя, Толя и Тима» is a fact you can act on,
 * «Женя, Толя, Тима, Галя, Вика и Юля» is a sentence you skip. Beyond it the collective numeral
 * says the same thing faster, and the per-person table right below names everyone anyway.
 */
export function nameGroup(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  if (names.length <= 3) {
    const head = names.slice(0, -1).join(", ");
    return `${head} и ${names[names.length - 1]}`;
  }
  return `${names.length} ${peopleWord(names.length)}`;
}

/**
 * Build the story lines, in reading order: what everyone shared, what one person had to
 * themselves, what only the drinkers paid for.
 *
 * A LAYER WITH NOTHING IN IT PRODUCES NO LINE. An alcohol-free bill does not get an «Алкоголь
 * €0.00» sentence, and a bill nobody ate does not get a shared line — that is the same rule the
 * card applies to whole sections (a heading over an empty box is the interface reporting the
 * absence of data), applied one level down.
 */
export function buildSplitStory(input: SplitStoryInput): SplitLine[] {
  const lines: SplitLine[] = [];

  if (!isZeroAmount(input.foodComponent) && input.eaters.length > 0) {
    lines.push({
      key: "shared",
      kind: "shared",
      label: "Общее",
      amount: input.foodComponent,
      who: naCollective(input.eaters.length),
      perHead: input.foodPerEater ?? null,
      perHeadTail: input.foodPerEater ? "с человека" : "",
    });
  }

  for (const [i, item] of (input.personal ?? []).entries()) {
    lines.push({
      key: `personal-${i}`,
      kind: "personal",
      label: "Отдельно",
      amount: item.amount,
      // The dish's own name when Ф2 captured one, else just whose it was — «Отдельно: Юля».
      who: item.title?.trim() ? `${item.title.trim()} · ${item.name}` : item.name,
      perHead: null,
      perHeadTail: "",
    });
  }

  if (!isZeroAmount(input.alcoholComponent) && input.drinkers.length > 0) {
    lines.push({
      key: "alcohol",
      kind: "alcohol",
      label: "Алкоголь",
      amount: input.alcoholComponent,
      who: nameGroup(input.drinkers),
      perHead: input.alcoholPerDrinker ?? null,
      perHeadTail: input.alcoholPerDrinker ? "на пившего" : "",
    });
  }

  return lines;
}

/** The closing equation: the server's component decomposition, and the total it adds to. */
export interface ReconcileEquation {
  /** The COMPONENT amounts, in reading order — SERVER strings, joined by "+". */
  parts: string[];
  /** The bill total — a SERVER string. */
  total: string;
}

/** The components the server decomposed the bill into (each optional / possibly zero). */
export interface ReconcileInput {
  /** `breakdown.food_component` — the shared side. */
  food?: string | null;
  /** `breakdown.personal_component` — Ф2's individually-charged side, when the server sends it. */
  personal?: string | null;
  /** `breakdown.alcohol_component` — the drinkers' side. */
  alcohol?: string | null;
  /** The bill total, for the right-hand side. */
  total: string;
  /**
   * True when the card is showing personal line items. If the server has NOT also sent a
   * `personal_component`, we do not know how it decomposed the bill and the equation is
   * suppressed — better silent than confidently wrong under the words «сходится с чеком».
   */
  hasPersonalLines?: boolean;
}

/**
 * Compose the closing equation from the SERVER's components.
 *
 * Not from the rendered lines: those answer "what is worth saying", and the equation answers "how
 * did the server split this total", which is a claim only the server can back. A zero component is
 * dropped (an alcohol-free bill has no «+ €0.00» term), and a single surviving component returns
 * null — «186.40 = 186.40» explains nothing.
 */
export function reconcileEquation(input: ReconcileInput): ReconcileEquation | null {
  // Personal items on screen with no component to account for them: we cannot state an equation
  // we cannot back. (This is the Ф2 seam — the moment `personal_component` arrives, it lights up.)
  if (input.hasPersonalLines && !input.personal) return null;

  const parts = [input.food, input.personal, input.alcohol].filter(
    (v): v is string => typeof v === "string" && !isZeroAmount(v),
  );
  if (parts.length < 2) return null;
  return { parts, total: input.total };
}

export default buildSplitStory;
