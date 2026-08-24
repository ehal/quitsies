// places.ts — the two outbound links a stay carries: «Маршрут» to the address, and the listing.
//
// Both exist as named functions rather than inline template strings because both are places where
// getting it wrong is either invisible or dangerous:
//
//   * the maps link is invisible-wrong — a badly encoded address silently opens a search for
//     something else, and nobody notices until they are standing in the wrong street;
//   * the listing link is dangerous-wrong — it is user-entered text rendered as an `href`, and an
//     `href` is the one place React's escaping does nothing for you. A stored `javascript:` URL is
//     stored XSS aimed at every member of the trip who opens that expense. The server rejects those
//     schemes at the write boundary; this is the second lock on the same door, because rows written
//     before that guard existed (or by any other path) still have to render safely.

/** URL schemes that must never reach an `href`. Kept in step with the server's `_UNSAFE_URL_SCHEMES`. */
const UNSAFE_SCHEMES = ["javascript:", "data:", "vbscript:", "file:"];

/** True when `value` starts with a scheme this app is willing to put in an `href`. */
function hasSafeScheme(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/**
 * The «Маршрут» target for a free-text address, or `null` when there is no address to route to.
 *
 * A Google Maps *universal* search URL rather than the literal `geo:` URI the brief names. `geo:`
 * is the right idea — hand the address to whatever maps app the device has — but it resolves to
 * nothing at all in a desktop browser, and this is a responsive web app that people also open on a
 * laptop while planning. The universal URL is handed to the native maps app by both iOS and
 * Android when it is opened from a browser, so the phone behaves exactly as `geo:` would and the
 * laptop still works.
 *
 * The address is `encodeURIComponent`-ed, so commas, spaces and Cyrillic survive intact.
 */
export function mapsHref(address: string): string | null {
  const query = (address ?? "").trim();
  if (!query) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/**
 * A safe `href` for a user-entered listing link, or `null` when there is nothing safe to link to.
 *
 * Two jobs:
 *   1. REFUSE a hostile scheme (see the header). `null` means the caller renders the text without
 *      making it clickable — the user still sees what they typed, it just cannot execute.
 *   2. ACCEPT what people actually paste. «booking.com/villa-chania-old-town» has no scheme, and an
 *      anchor with a scheme-less href is resolved as a RELATIVE path — clicking it would navigate
 *      inside the SPA to a route that does not exist. Prefixing `https://` is what makes the link
 *      do the obvious thing.
 */
export function listingHref(url: string): string | null {
  const raw = (url ?? "").trim();
  if (!raw) return null;
  // Compare with the separators removed: `java\nscript:` and `java script:` are the same attack.
  //
  // THE STRIPPED SET IS THE SERVER'S, CHARACTER FOR CHARACTER — every code point at or below
  // U+0020, i.e. the whole C0 control block plus the space (`ord(ch) > 0x20` in
  // ExpenseWriteSerializer.validate_listing_url). It used to be JS `\s`, and the two probes had
  // quietly diverged: `\s` misses `\x01`-`\x08` and `\x0e`-`\x1b`, which is exactly the set the
  // server's own probe was widened to cover when the same hole was found on its side. Neither
  // half was exploitable here — a value that fails this probe still has no `https?://` prefix, so
  // it is handed back as `https://<it>` and cannot execute — but two probes answering the same
  // question differently is the shape of the NEXT bug, not this one.
  //
  // What is deliberately NOT stripped any more: the Unicode spaces JS `\s` adds (U+00A0, U+2000…).
  // The server does not strip them mid-string either, and an HTML parser does not remove them from
  // an `href`, so «java» + U+00A0 + «script:» is not a scheme to anybody — both ends
  // now accept it, and the `https://` prefix keeps it inert.
  const probe = raw.toLowerCase().replace(/[\u0000-\u0020]/g, "");
  if (UNSAFE_SCHEMES.some((scheme) => probe.startsWith(scheme))) return null;
  return hasSafeScheme(raw) ? raw : `https://${raw}`;
}

/**
 * How a listing link READS on screen — the host and path, without the scheme noise.
 *
 * «https://booking.com/villa-chania-old-town» is what makes the link work and
 * «booking.com/villa-chania-old-town» is what a person recognises, so the two are deliberately
 * different: {@link listingHref} builds the first, this builds the second. Falls back to the raw
 * text for anything that does not parse, because showing what the user typed is always honest.
 */
export function listingLabel(url: string): string {
  return (url ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
}
