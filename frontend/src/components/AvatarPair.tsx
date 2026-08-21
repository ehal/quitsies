// AvatarPair.tsx — the payer + the people who settle through them, drawn as one overlapping stack.
//
// The trip's money is organised in wallets: Женя pays for Женя and Галю, Толя for Толя and Вику.
// The balances screen used to show only the wallet's owner, so Галя and Вика were invisible on the
// screen that decides what they owe — you had to already know the arrangement to read it. The pair
// is the unit, so the pair is what is drawn: the payer's avatar wearing the accent ring, the
// dependents tucked behind it, and a plain-language «за себя и Галю» underneath.
//
// The ring is the payer marker (UI-SPEC reserves the accent for it); the overlap is a stack, not a
// group photo — a wallet with four dependents shows the first two and a «+2» counter rather than
// pushing the amount off the row.
//
// Presentation only: names in, avatars out. It never sees an amount.

import { Avatar } from "./Avatar";
import type { AvatarSize } from "./Avatar";
import { pluralRu } from "../lib/plural";

export interface AvatarPairProps {
  /** The wallet owner — gets the accent payer ring and leads the stack. */
  payerName: string;
  /** The people who settle through them, in display order. May be empty (a self-settling payer). */
  dependentNames?: string[];
  /** Avatar size passed through to every disc in the stack. */
  size?: AvatarSize;
  /** How many dependent discs to draw before collapsing the rest into a «+N» counter. */
  maxDependents?: number;
  className?: string;
}

/**
 * The Russian caption under the stack: «за себя и Галю» / «за себя, Галю и Вику» / «за себя».
 *
 * The dependent names are put in the ACCUSATIVE because the phrase demands it («за … Галю»), and
 * that is the one Russian case a display name can be inflected into with an honest rule: the
 * -а/-я feminine ending. Anything else is left in the nominative rather than guessed at — a
 * mangled name is worse than an ungrammatical one, and this is the same reason DebtEdge refuses
 * to render a dative («должен Аня» was the bug that taught us).
 */
export function settlesForLabel(dependentNames: string[]): string {
  if (dependentNames.length === 0) return "за себя";
  const names = dependentNames.map(toAccusative);
  if (names.length === 1) return `за себя и ${names[0]}`;
  const head = names.slice(0, -1).join(", ");
  return `за себя, ${head} и ${names[names.length - 1]}`;
}

/** «Галя» → «Галю», «Вика» → «Вику». Any other ending is returned untouched (see above). */
function toAccusative(name: string): string {
  const trimmed = name.trim();
  if (trimmed.endsWith("я")) return `${trimmed.slice(0, -1)}ю`;
  if (trimmed.endsWith("а")) return `${trimmed.slice(0, -1)}у`;
  return trimmed;
}

export function AvatarPair({
  payerName,
  dependentNames = [],
  size,
  maxDependents = 2,
  className,
}: AvatarPairProps) {
  const shown = dependentNames.slice(0, maxDependents);
  const hidden = dependentNames.length - shown.length;
  const everyone = [payerName, ...dependentNames].join(", ");

  return (
    <span
      className={["avatar-pair", className].filter(Boolean).join(" ")}
      role="img"
      aria-label={everyone}
    >
      <Avatar payer size={size} name={payerName} aria-hidden="true" />
      {/* Keyed by position, not by name: display names are free text with no uniqueness rule, and
          two «Аня» in one wallet would collide and drop a disc. */}
      {shown.map((name, i) => (
        <Avatar key={i} size={size} name={name} aria-hidden="true" />
      ))}
      {hidden > 0 ? (
        <span className="avatar avatar-more" aria-hidden="true">
          +{hidden}
        </span>
      ) : null}
    </span>
  );
}

/** «6 человек» for the payers-section caption — a head count, never money. */
export function headCount(n: number): string {
  return `${n} ${pluralRu(n, "человек", "человека", "человек")}`;
}

export default AvatarPair;
