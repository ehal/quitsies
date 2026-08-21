// avatarDuet.ts — which of the 8 gradient duets a person's fallback avatar gets (Ф1 §3).
//
// The rule is `hash(id) % 8` and the hash has ONE hard requirement: the same person must land on
// the same duet on every device, in every browser, forever. That rules out anything engine-defined
// (object identity, Map iteration order, Math.random seeding) and anything that drifts with the
// data (an index into a members array reshuffles the whole trip when someone is added). So: a
// pure, fully-specified integer hash of the id string.
//
// FNV-1a/32 is that hash. Every step is defined over exactly 32 bits — `Math.imul` gives the
// wrap-around multiply that plain `*` would lose to float precision above 2^53, and `>>> 0` puts
// the sign bit back where the spec wants it. Two engines running this on the same string cannot
// disagree.
//
// The COLOURS are not here. Each duet is three CSS custom properties (`--duet-N-a/b/c`) generated
// into tokens.css with a light and a dark value, and `.avatar.duet-N` in design-system.css reads
// them. So flipping the theme restyles every avatar with no React involved — no re-render, no
// palette threaded through props, and no second source of truth for a colour.

/** How many duets the palette has. The `% 8` of the spec. */
export const DUET_COUNT = 8;

/**
 * FNV-1a, 32-bit, unsigned. Deterministic across engines and stable across releases — changing
 * it would silently re-colour every avatar in every trip, so treat it as frozen.
 */
export function hashId(id: string): number {
  let hash = 0x811c9dc5; // FNV offset basis
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193); // FNV prime, 32-bit wrap-around multiply
  }
  return hash >>> 0;
}

/**
 * The duet index for a person id: `hash(id) % 8`, so 0..7.
 *
 * Numbers are stringified rather than hashed as numbers — every id in this app arrives as a
 * Person.id number, but the bot and the mobile app may key on something else later, and one
 * string domain keeps every surface agreeing on the colour.
 */
export function duetIndex(id: string | number): number {
  return hashId(String(id)) % DUET_COUNT;
}

/**
 * The CSS class carrying that duet's three colours. 1-based to match the palette as the design
 * package numbers it (1 терракота … 8 шалфей), so a class in the DOM can be read straight off the
 * P0 artboard.
 */
export function duetClass(id: string | number): string {
  return `duet-${duetIndex(id) + 1}`;
}
