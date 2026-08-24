// Card.tsx — thin wrapper over `.card` (+ `.card-pad`/`.card-pad-lg`/`.flat`/`.sunken`) from
// design-system.css L241-252. Radius is `--r-md` by role. It renders a <div>, always.
//
// IT USED TO TAKE A `link` PROP that rendered a bare anchor with the `.card-link` hover lift, and
// that branch is gone rather than repaired. Two reasons, in order:
//
//   1. IT WAS A LOADED COPY OF A BUG WE HAD ALREADY PAID FOR. A bare anchor with an `href` of
//      «/trips/1» — an in-app route — is a full DOCUMENT navigation — React torn down, the SPA booting from zero
//      with an empty cache, and on a dead mobile connection the browser's error page instead of a
//      running app. Five call sites had made exactly that mistake through `Button as="a"`; the
//      repair there was to route internal hrefs through the router (Button.tsx). This branch was
//      the same defect sitting one prop away from any screen that reached for it, and a defect
//      nothing calls is a defect nothing tests.
//   2. NOBODY WANTED IT. The app has exactly two linked cards — TripCard and the shopping-list
//      card — and BOTH write `<Link className="card card-pad card-link">` themselves, because a
//      linked card needs `to` (plus router state), not `href`. A "fixed" `link` prop would still
//      have zero callers; the classes are the shared vocabulary here, and they are still shared.
//
// So: a linked card is a `<Link>` that wears the card classes, and `Card` stays a presentational
// <div> with no opinion about navigation and no dependency on a router being mounted above it.

import type { HTMLAttributes, ReactNode } from "react";

export interface CardProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "className" | "children"> {
  /** `.card-pad` (16px) — default padding helper. */
  pad?: boolean;
  /** `.card-pad-lg` (24px). */
  padLg?: boolean;
  /** `.card.flat` — no shadow. */
  flat?: boolean;
  /** `.card.sunken` — sunken surface, no shadow. */
  sunken?: boolean;
  className?: string;
  children?: ReactNode;
}

export function Card({ pad, padLg, flat, sunken, className, children, ...rest }: CardProps) {
  const classes = [
    "card",
    pad ? "card-pad" : null,
    padLg ? "card-pad-lg" : null,
    flat ? "flat" : null,
    sunken ? "sunken" : null,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={classes} {...rest}>
      {children}
    </div>
  );
}

export default Card;
