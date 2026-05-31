// Card.tsx — thin wrapper over `.card` (+ `.card-pad`/`.card-pad-lg`/`.flat`/`.sunken`/
// `.card-link`) from design-system.css L241-252. Radius is `--r-md` by role. When `link`
// is set the card renders as an <a> with the `.card-link` hover lift.

import type { AnchorHTMLAttributes, HTMLAttributes, ReactNode } from "react";

interface CommonCardProps {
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

type CardAsDiv = CommonCardProps &
  Omit<HTMLAttributes<HTMLDivElement>, keyof CommonCardProps | "className"> & {
    /** When true, render an <a> with `.card-link`. */
    link?: false;
  };

type CardAsLink = CommonCardProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof CommonCardProps | "className"> & {
    link: true;
  };

export type CardProps = CardAsDiv | CardAsLink;

function cardClasses(p: CommonCardProps & { link?: boolean }) {
  return [
    "card",
    p.pad ? "card-pad" : null,
    p.padLg ? "card-pad-lg" : null,
    p.flat ? "flat" : null,
    p.sunken ? "sunken" : null,
    p.link ? "card-link" : null,
    p.className,
  ]
    .filter(Boolean)
    .join(" ");
}

export function Card(props: CardProps) {
  const classes = cardClasses(props);
  const { children } = props;

  if (props.link === true) {
    const { link: _l, pad: _p, padLg: _pl, flat: _f, sunken: _s, className: _c, children: _ch, ...anchorRest } = props;
    void _l;
    void _p;
    void _pl;
    void _f;
    void _s;
    void _c;
    void _ch;
    return (
      <a className={classes} {...anchorRest}>
        {children}
      </a>
    );
  }

  const { link: _l, pad: _p, padLg: _pl, flat: _f, sunken: _s, className: _c, children: _ch, ...divRest } = props;
  void _l;
  void _p;
  void _pl;
  void _f;
  void _s;
  void _c;
  void _ch;
  return (
    <div className={classes} {...divRest}>
      {children}
    </div>
  );
}

export default Card;
