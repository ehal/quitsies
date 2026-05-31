// Tag.tsx — category / type tag (`.tag`, design-system.css L351-352). A small muted chip
// for a category label (Еда / Магазин / Экскурсия), optionally with a leading line-SVG glyph.

import type { HTMLAttributes, ReactNode } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";

export interface TagProps extends Omit<HTMLAttributes<HTMLSpanElement>, "className" | "children"> {
  /** Optional leading glyph. */
  icon?: IconName;
  children: ReactNode;
  className?: string;
}

export function Tag({ icon, children, ...rest }: TagProps) {
  const classes = ["tag", rest.className].filter(Boolean).join(" ");
  const { className: _c, ...restNoClass } = rest;
  void _c;
  return (
    <span className={classes} {...restNoClass}>
      {icon ? <Icon name={icon} size={13} /> : null}
      {children}
    </span>
  );
}

export default Tag;
