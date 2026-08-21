// AvatarPhotos.tsx — the person-id → photo-url map that makes the Ф4 cascade one change, not
// fifteen.
//
// THE PROBLEM IT SOLVES. Ф1 and Ф3 already thread `personId` into every avatar in the app —
// balances, shares, chips, the roster, reports, the settle sheet. Ф4 has to put a photo on each of
// them. Doing that by prop means each of those screens fetches the same roster it already has,
// builds the same id→url map, and passes a url down through `AvatarPair` / `DebtEdge` / `Chip`,
// none of which have any other reason to know photos exist. Six copies of one derivation, and the
// screen that forgets to add the seventh is the one that keeps showing initials forever.
//
// So the map is provided ONCE, next to the roster it comes from, and `Avatar` reads it by the id
// it already has. The provider is fed by `ActiveTripProvider`; outside a trip the default is an
// empty map, so an avatar rendered with no provider above it (AppShell's own tests do exactly
// that) is not an error — it just has no photo, which is the correct answer.
//
// WHY A MAP AND NOT THE Person[] ITSELF: so the context value changes identity only when the
// PHOTOS change. A roster refetch that returns the same six people with the same faces produces
// an equal map and no re-render of anything downstream — see `useAvatarPhotoMap`.

import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";

/** id → the auth-gated photo URL. A person with no photo is simply absent. */
export type AvatarPhotoMap = Readonly<Record<string, string>>;

const EMPTY: AvatarPhotoMap = Object.freeze({});

const AvatarPhotoContext = createContext<AvatarPhotoMap>(EMPTY);

export interface AvatarPhotoProviderProps {
  photos: AvatarPhotoMap;
  children: ReactNode;
}

/** Publishes the map to every `<Avatar>` below it. */
export function AvatarPhotoProvider({ photos, children }: AvatarPhotoProviderProps) {
  return <AvatarPhotoContext.Provider value={photos}>{children}</AvatarPhotoContext.Provider>;
}

/**
 * The photo for a person, or `null`.
 *
 * Ids are stringified on the way in for the same reason `avatarDuet` stringifies them: the id is a
 * number today and the bot/mobile surfaces may key on something else later, and one string domain
 * keeps every surface agreeing. `undefined` (a placeholder avatar — the trip glyph, a draft
 * participant) short-circuits to `null` rather than looking up the string "undefined".
 */
export function useAvatarPhoto(personId?: string | number): string | null {
  const photos = useContext(AvatarPhotoContext);
  if (personId == null) return null;
  return photos[String(personId)] ?? null;
}

/**
 * Build a stable map from a roster.
 *
 * The identity guard is the whole point: `persons` is a fresh array on every TanStack refetch, so
 * memoizing on the ARRAY would hand every `<Avatar>` in the tree a new context value each time the
 * roster is polled — a full re-render of the balances screen because a name did not change.
 *
 * So the memo key is a signature of the photos ALONE. Two rosters with the same id→url pairs
 * produce the same signature and therefore the same map object, whatever else moved in them; a
 * roster whose photos differ produces a different one. The dependency is a string rather than a
 * previous-value ref precisely so this stays a pure render — nothing is written during render,
 * which is what keeps it correct under a re-render React discards.
 */
export function useAvatarPhotoMap(
  persons: readonly { id: number | string; photo_url?: string | null }[],
): AvatarPhotoMap {
  // Sorted, so two rosters that differ only in ORDER share one signature (and one map object).
  const signature = persons
    .filter((p) => p.photo_url)
    .map((p) => `${p.id}\u0000${p.photo_url}`)
    .sort()
    .join("\u0001");
  return useMemo(() => {
    if (!signature) return EMPTY;
    const next: Record<string, string> = {};
    for (const entry of signature.split("\u0001")) {
      const [id, url] = entry.split("\u0000");
      next[id] = url;
    }
    return Object.freeze(next);
    // The signature IS the content — rebuilding from it rather than from `persons` is what makes
    // that claim checkable instead of a comment.
  }, [signature]);
}

export default AvatarPhotoProvider;
