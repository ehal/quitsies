// Banner.tsx — error / info banner (`.banner` + `.error`/`.info`, design-system.css L412-415).
// `error` carries `role="alert"`; an optional title + body + a trailing action slot (the
// states.md retry vs back-link distinction is supplied by the caller via `action`).

import type { HTMLAttributes, ReactNode } from "react";
import { Icon } from "./Icon";

export type BannerKind = "error" | "info";

export interface BannerProps extends Omit<HTMLAttributes<HTMLDivElement>, "className" | "title"> {
  /** `.banner.error` (alert) / `.banner.info`. */
  kind: BannerKind;
  /** Bolded first line. */
  title?: ReactNode;
  /** Body copy under the title (or the only line if no title). */
  children?: ReactNode;
  /** Trailing action(s) — e.g. a "Повторить" Button or a "К списку поездок" link. */
  action?: ReactNode;
  className?: string;
}

export function Banner({ kind, title, children, action, ...rest }: BannerProps) {
  const classes = ["banner", kind, rest.className].filter(Boolean).join(" ");
  const { className: _c, ...restNoClass } = rest;
  void _c;
  return (
    <div className={classes} role={kind === "error" ? "alert" : undefined} {...restNoClass}>
      <Icon name={kind === "error" ? "alert" : "info"} size={20} />
      <div style={{ flex: 1 }}>
        {title != null ? <div style={{ fontWeight: 700, marginBottom: 2 }}>{title}</div> : null}
        {children != null ? <div style={{ opacity: 0.85 }}>{children}</div> : null}
      </div>
      {action != null ? action : null}
    </div>
  );
}

export default Banner;
