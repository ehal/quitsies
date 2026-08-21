// sections.ts — the PURE "should this card section be on screen at all?" selector.
//
// The expense card used to render «Кто пил · 0» with nothing under the heading whenever a bill had
// no alcohol — an interface reporting the ABSENCE of data instead of staying quiet, on the most
// common kind of bill there is. The same shape applied to «Кто ел» and «Кто платил» on a €0.00
// comped row: three headings, three counters reading 0, three empty boxes.
//
// A section earns its space only when it has something to say. This selector is that rule, kept
// out of the renderer so it is directly testable and so every section asks the same question.
//
// PRESENTATION ONLY — it counts members, never money.

/**
 * True when a card section has at least one member to show.
 *
 * `undefined` (the field is absent from this response shape) and `[]` (present but empty) both
 * mean "nothing to render" — the caller must not distinguish them, because a heading over an empty
 * box reads identically wrong either way.
 */
export function shouldShowSection(members: readonly unknown[] | undefined | null): boolean {
  return Array.isArray(members) && members.length > 0;
}

export default shouldShowSection;
