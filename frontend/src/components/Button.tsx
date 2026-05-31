// Button.tsx — thin wrapper over the `.btn` class family (design-system.css L255-278).
// Radius is `--r-sm` by role (NOT a pill — UI-SPEC §Hard Interaction Contracts); the
// `:focus-visible` accent ring comes from the CSS. Renders <button> by default; pass
// `as="a"` for a link-styled button (the rail-add / "Записать оплату" pattern).

import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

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

function classesFor(variant: ButtonVariant, size: ButtonSize | undefined, block: boolean, extra?: string) {
  return ["btn", `btn-${variant}`, size ? `btn-${size}` : null, block ? "btn-block" : null, extra]
    .filter(Boolean)
    .join(" ");
}

export function Button(props: ButtonProps) {
  const { variant = "primary", size, block = false, className, children } = props;
  const classes = classesFor(variant, size, block, className);

  if (props.as === "a") {
    const { as: _as, variant: _v, size: _s, block: _b, className: _c, children: _ch, ...anchorRest } = props;
    void _as;
    void _v;
    void _s;
    void _b;
    void _c;
    void _ch;
    return (
      <a className={classes} {...anchorRest}>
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
