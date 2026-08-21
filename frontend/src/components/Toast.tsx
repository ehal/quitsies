// Toast.tsx — transient success/info toast (`.toast` + `.success` + `.dot`, design-system.css
// L399-408). `role="status"` (polite live region). Auto-dismisses after `duration` ms (default
// ~2.4s per states.md), calling `onDismiss`. Renders a leading status dot + the message; an
// optional trailing slot (e.g. an "Отменить" undo action or a subordinate Money amount).
//
// The dwell is FIVE seconds (Ф3 «единый компонент — тёмная плашка снизу, 5с»), not the old
// 2.4: this is the same component the add-expense undo rides on, and 2.4s is not enough time to
// read «Расход добавлен», notice it was the wrong one, and reach «Отменить» on a phone. A toast
// whose undo expires before you can take it is decoration.

import { useEffect } from "react";
import type { ReactNode } from "react";

export type ToastKind = "success" | "info";

export interface ToastProps {
  /** `.toast.success` (default) — the success family; `info` is the plain toast. */
  kind?: ToastKind;
  /** The message copy (e.g. "Расход добавлен"). */
  children: ReactNode;
  /** Auto-dismiss delay in ms; default {@link TOAST_DURATION_MS}. Pass 0 to disable auto-dismiss. */
  duration?: number;
  /** Called when the auto-dismiss timer fires. */
  onDismiss?: () => void;
  /** Trailing slot — an undo action, a Money amount, etc. */
  trailing?: ReactNode;
  className?: string;
}

/** The one dwell time for every toast in the app — long enough to read AND to undo. */
export const TOAST_DURATION_MS = 5000;

export function Toast({
  kind = "success",
  children,
  duration = TOAST_DURATION_MS,
  onDismiss,
  trailing,
  className,
}: ToastProps) {
  useEffect(() => {
    if (duration <= 0 || !onDismiss) return;
    const id = window.setTimeout(onDismiss, duration);
    return () => window.clearTimeout(id);
  }, [duration, onDismiss]);

  const classes = ["toast", kind, className].filter(Boolean).join(" ");
  // The `.dot` is a small filled status disc; `.toast.success .dot { color: var(--credit) }`
  // tints it. Rendered as a CSS shape (not a unicode glyph) — currentColor fills it.
  return (
    <div className={classes} role="status" aria-live="polite">
      <span
        className="dot"
        aria-hidden="true"
        style={{
          width: 8,
          height: 8,
          borderRadius: "50%",
          background: "currentColor",
          flexShrink: 0,
        }}
      />
      <span>{children}</span>
      {trailing != null ? trailing : null}
    </div>
  );
}

export default Toast;
