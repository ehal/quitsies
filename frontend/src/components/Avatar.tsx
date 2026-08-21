// Avatar.tsx — thin wrapper over `.avatar` (+ size / `.payer` / duet / photo variants) from
// design-system.css. The ONE component that draws a person anywhere in the app.
//
// THREE SOURCES, IN ORDER (Ф4 §P3):
//   1. a PHOTO   — the person's profile picture, if they have an account and uploaded one;
//   2. a DUET    — one of 8 deterministic gradient+initials pairs, hash(personId) % 8 (Ф1);
//   3. NEUTRAL   — the plain sunken disc, for things that are not a person at all (the trip glyph
//                  in the rail, a draft participant with no server id yet).
//
// The photo wins because it is what the person chose; the duet stays underneath it rather than
// being replaced, so a group where two people have photos and four do not reads as one list of
// six faces (Ф4 §P3: «смешанный случай — норма»). The payer ring and the stack separators are
// box-shadows, so they draw identically over either.
//
// WHERE THE PHOTO COMES FROM. Not from a prop at 15 call sites — from `AvatarPhotoProvider`,
// keyed by the same `personId` the caller already passes. That is a deliberate exception to this
// codebase's usual "no hidden context" rule, and the reason is the shape of the data: the photo is
// a property OF THE PERSON, every avatar already names its person, and the map is the roster the
// trip context has fetched anyway. Threading a `photoUrl` prop instead would mean every screen —
// balances, shares, chips, roster, reports, settle — re-deriving the same lookup from the same
// query and passing it down through components (`AvatarPair`, `DebtEdge`, `Chip`) that have no
// other interest in photos. Six copies of one lookup is how a cascade goes stale in one place.
//
// The explicit `photoUrl` prop stays for the ONE case the map cannot serve: the signed-in ACCOUNT
// (the profile screen, the shell's account chip), which is not a trip participant and has no
// person id.

import type { HTMLAttributes, ReactNode } from "react";
import { duetClass } from "../lib/avatarDuet";
import { useAvatarPhoto } from "./AvatarPhotos";

/**
 * The size scale, named rather than numeric so a screen cannot invent a seventh size:
 * `xs` 24 (dense table rows) · `sm` 30 (chips, share rows) · default 38 (list rows) ·
 * `lg` 48 (settle sheet) · `xl` 96 (the profile screen).
 */
export type AvatarSize = "xs" | "sm" | "lg" | "xl";

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "className" | "children"> {
  /** Size class; omit for the 38px default. */
  size?: AvatarSize;
  /** `.avatar.payer` — accent ring marking a payer node. */
  payer?: boolean;
  /**
   * The initials to show. Either pass explicit `children`, or pass `name` and the first
   * 1-2 letters are derived. `name` is also used to build a default `aria-label`.
   */
  name?: string;
  /**
   * The person's stable id — the input to BOTH the duet colour and the photo lookup. Omit for a
   * placeholder avatar that does not stand for a real person. Named `personId`, not `id`, so it
   * cannot be confused with (or collide with) the DOM id attribute this component also forwards.
   */
  personId?: string | number;
  /**
   * An explicit photo URL, overriding the `personId` lookup. For the signed-in ACCOUNT, which has
   * no person id — and for a local preview (an object URL of the crop the user is about to
   * upload), which by definition is not on the server yet.
   *
   * `null` is not the same as omitting it: `null` means "this caller owns the photo question and
   * the answer is no", which is what stops the profile screen's preview from flickering back to a
   * stale server photo mid-upload.
   */
  photoUrl?: string | null;
  /** Explicit initials override (e.g. "Ти"). */
  children?: ReactNode;
  className?: string;
}

/** Derive up to two leading letters from a display name (first word, first two chars). */
function initialsOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  const first = trimmed.split(/\s+/)[0];
  return first.slice(0, 2);
}

export function Avatar({
  size,
  payer = false,
  name,
  personId,
  photoUrl,
  children,
  "aria-label": ariaLabel,
  ...rest
}: AvatarProps) {
  // An explicit prop (including an explicit null) always beats the roster lookup; see the prop's
  // doc comment for why "not passed" and "passed as null" have to differ.
  const fromRoster = useAvatarPhoto(personId);
  const photo = photoUrl !== undefined ? photoUrl : fromRoster;

  const classes = [
    "avatar",
    size ?? null,
    payer ? "payer" : null,
    // `duet` is the marker (drops the neutral hairline), `duet-N` carries the colours. Kept even
    // when a photo is showing: the photo can 404 (a revoked link, a member removed from the trip
    // between render and fetch), and when it does the initials underneath are the right thing to
    // fall back to rather than an empty disc.
    personId != null ? "duet" : null,
    personId != null ? duetClass(personId) : null,
    photo ? "has-photo" : null,
    rest.className,
  ]
    .filter(Boolean)
    .join(" ");
  const { className: _c, ...restNoClass } = rest;
  void _c;
  const content = children ?? (name ? initialsOf(name) : null);
  const label = ariaLabel ?? name;
  return (
    <span className={classes} aria-label={label} {...restNoClass}>
      {content}
      {photo ? (
        // Decorative: the accessible name is already on the wrapper (the person's name), and a
        // second one here would make every avatar announce twice. `loading="lazy"` because a
        // history screen can hold dozens of these below the fold.
        <img className="avatar-photo" src={photo} alt="" aria-hidden="true" loading="lazy" />
      ) : null}
    </span>
  );
}

export default Avatar;
