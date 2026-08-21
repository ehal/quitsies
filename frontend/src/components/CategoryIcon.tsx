// CategoryIcon.tsx — the ONE category glyph set, shared by every surface that shows a category.
//
// The glyphs were born inside the add-expense form's category grid and lived only there, so the
// history feed drew the SAME clock next to a taverna dinner, a supermarket run and a boat trip —
// the category was legible only by reading it. One set, one keyword map, used by the form grid and
// the ledger row alike (audit «06 · История»: "Один набор глифов на всё приложение").
//
// Decoration ONLY. Nothing behavioural is ever derived from a category's NAME — that is precisely
// the closed-vocabulary coupling UX-10 removed — but a column of identical squares is hard to scan
// on a phone, so a few common trip categories get a recognisable glyph and everything else gets a
// neutral tag. A wrong guess costs nothing: it is a picture next to a label the user wrote.
//
// Same drawing contract as Icon.tsx: a `1.75`-stroke, `fill="none" stroke="currentColor"` line
// path on a 24×24 viewBox, decorative (`aria-hidden`) unless the caller passes a label.

import type { ReactNode, SVGProps } from "react";

/** The fallback glyph — a neutral price tag, used for any category the map does not recognise. */
const NEUTRAL_GLYPH: ReactNode = <path d="M4 4h7l9 9-7 7-9-9V4zM8.5 8.5h.01" />;

const GLYPH_BY_KEYWORD: Array<[RegExp, ReactNode]> = [
  [
    /еда|food|ресторан|таверн|кафе|обед|ужин|завтрак|бар/i,
    <path d="M3 2v7a3 3 0 0 0 3 3v10M6 2v6M9 2v6M9 2v7a3 3 0 0 1-3 3M17 2c-1.5 0-3 2-3 6 0 3 1 4 3 4v10" />,
  ],
  [/магазин|store|продукт|market|супермаркет/i, <path d="M5 8h14l-1 12H6zM8 8V6a4 4 0 0 1 8 0v2" />],
  [/экскурс|excursion|тур|поход|музе/i, <path d="M3 17l4-9 5 2 4-6 5 4M3 17v3h18" />],
  [/паром|ferry|лодк|катер|яхт|boat/i, <path d="M3 17l2-6h14l2 6M6 11V7h12v4M4 21c2 0 2-1.5 4-1.5S10 21 12 21s2-1.5 4-1.5S18 21 20 21" />],
  [/такси|taxi|транспорт|автобус|метро|поезд|bus|train/i, <path d="M5 17h14M6 17v2H4v-2M20 19h-2v-2M4 17l1.5-6h13L20 17M8 11V7h8v4M7.5 14h.01M16.5 14h.01" />],
  [/жиль|отел|hotel|апарт|кварт|villa|вилл|дом/i, <path d="M4 11l8-6 8 6M6 10v10h12V10M10 20v-6h4v6" />],
  [/аренд|rental|машин|авто|car|скутер|байк/i, <path d="M5 16h14M6 16v2H4v-2M20 18h-2v-2M4 16l2-6h12l2 6M7.5 13h.01M16.5 13h.01" />],
];

/** Pick the decorative glyph for a category name (see the note above — presentation only). */
export function categoryGlyph(name: string): ReactNode {
  for (const [pattern, glyph] of GLYPH_BY_KEYWORD) {
    if (pattern.test(name)) return glyph;
  }
  return NEUTRAL_GLYPH;
}

export interface CategoryIconProps extends Omit<SVGProps<SVGSVGElement>, "ref" | "name"> {
  /** The category's display name — the glyph is chosen from it (decoration only). */
  name: string;
  /** Square pixel size; sets width + height. Defaults to 20. */
  size?: number;
  /** Accessible label. When omitted the glyph is decorative (`aria-hidden`). */
  "aria-label"?: string;
}

export function CategoryIcon({
  name,
  size = 20,
  "aria-label": ariaLabel,
  ...rest
}: CategoryIconProps) {
  const labelled = typeof ariaLabel === "string" && ariaLabel.length > 0;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={labelled ? "img" : undefined}
      aria-label={labelled ? ariaLabel : undefined}
      aria-hidden={labelled ? undefined : true}
      focusable={false}
      {...rest}
    >
      {categoryGlyph(name)}
    </svg>
  );
}

export default CategoryIcon;
