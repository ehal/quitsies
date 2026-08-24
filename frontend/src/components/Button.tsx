// Button.tsx — thin wrapper over the `.btn` class family (design-system.css L255-278).
// Radius is `--r-sm` by role (NOT a pill — UI-SPEC §Hard Interaction Contracts); the
// `:focus-visible` accent ring comes from the CSS. Renders <button> by default; pass
// `as="a"` for a link-styled button (the rail-add / "Записать оплату" pattern).
//
// AN INTERNAL ROUTE IS RENDERED AS A ROUTER <Link>, NOT AS A BARE ANCHOR — and the component
// decides that, not the caller. A bare `<a href="/trips/1/members">` is a full DOCUMENT navigation:
// React is torn down, the SPA boots from zero (blank screen, a fresh `/auth/user/` probe, an empty
// TanStack cache) where a client-side transition would have been instant — and on the dead-and-
// flickering mobile connection this app is built for, it is the browser's own error page instead of
// a running app, because there is deliberately no service worker. Five call sites had already made
// that mistake with `as="a"`, and a sixth would have arrived with the next screen; making the rule
// a property of the component instead of a note in a doc-comment is what stops that.
//
// External urls (the stay listing, the map route) and anything with `target`/`download` stay plain
// anchors: those ARE document navigations, which is the whole point of them.

import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { Link, useInRouterContext } from "react-router-dom";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "lg";

interface CommonProps {
  /** Visual variant → `.btn-primary` / `-secondary` / `-ghost` / `-danger`. Default primary. */
  variant?: ButtonVariant;
  /** `.btn-sm` / `.btn-lg`. Omit for the default 48px size. */
  size?: ButtonSize;
  /** `.btn-block` — full width. */
  block?: boolean;
  className?: string;
  children?: ReactNode;
}

type ButtonAsButton = CommonProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof CommonProps | "className"> & {
    as?: "button";
  };

type ButtonAsAnchor = CommonProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof CommonProps | "className"> & {
    as: "a";
  };

export type ButtonProps = ButtonAsButton | ButtonAsAnchor;

/**
 * True for an href this app's router owns: a root-relative path («/trips/1/members»).
 *
 * `//host/x` is protocol-relative — an OFF-SITE url that merely starts with a slash — so it is
 * excluded explicitly. Everything else (absolute urls, `mailto:`, `tel:`, `#anchor`) is not a route
 * either and falls through to the plain anchor.
 */
function isInternalHref(href: string | undefined): href is string {
  return typeof href === "string" && href.startsWith("/") && !href.startsWith("//");
}

function classesFor(variant: ButtonVariant, size: ButtonSize | undefined, block: boolean, extra?: string) {
  return ["btn", `btn-${variant}`, size ? `btn-${size}` : null, block ? "btn-block" : null, extra]
    .filter(Boolean)
    .join(" ");
}

export function Button(props: ButtonProps) {
  const { variant = "primary", size, block = false, className, children } = props;
  const inRouter = useInRouterContext();
  const classes = classesFor(variant, size, block, className);

  if (props.as === "a") {
    const { as: _as, variant: _v, size: _s, block: _b, className: _c, children: _ch, ...anchorRest } = props;
    void _as;
    void _v;
    void _s;
    void _b;
    void _c;
    void _ch;

    // `useInRouterContext` is a hook, so it is called unconditionally on every render — the branch
    // below only READS it. Outside a Router (a component test, a future standalone surface) <Link>
    // would throw, and a link-styled button is not worth taking a screen down for: fall back to the
    // anchor there.
    const { href, target, download, ...anchorProps } = anchorRest;
    if (inRouter && isInternalHref(href) && target == null && download == null) {
      return (
        <Link className={classes} to={href} {...anchorProps}>
          {children}
        </Link>
      );
    }
    return (
      <a className={classes} href={href} target={target} download={download} {...anchorProps}>
        {children}
      </a>
    );
  }

  const { as: _as, variant: _v, size: _s, block: _b, className: _c, children: _ch, type, ...buttonRest } = props;
  void _as;
  void _v;
  void _s;
  void _b;
  void _c;
  void _ch;
  return (
    <button className={classes} type={type ?? "button"} {...buttonRest}>
      {children}
    </button>
  );
}

export default Button;
