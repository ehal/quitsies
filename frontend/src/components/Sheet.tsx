// Sheet.tsx — bottom-sheet (mobile) → centered dialog (desktop) over `.sheet-scrim` +
// `.sheet` + `.sheet-grip` (design-system.css L365-381; the media query swaps the layout).
// Closes on scrim click and Esc. Focus moves into the sheet on open and is restored to the
// previously-focused element on close (focus-trap-friendly). Per UI-SPEC §Hard Interaction
// Contracts the forbidden scroll-on-focus API is avoided entirely — focus is set with
// element.focus({ preventScroll: true }) so opening the sheet never yanks the viewport.

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

export interface SheetProps {
  /** Whether the sheet is shown. When false nothing is rendered. */
  open: boolean;
  /** Called on scrim click or Escape. */
  onClose: () => void;
  /** Accessible dialog label (the sheet has role="dialog" aria-modal). */
  "aria-label"?: string;
  /** Optional id of an element that labels the dialog (instead of aria-label). */
  "aria-labelledby"?: string;
  children: ReactNode;
  className?: string;
}

export function Sheet({
  open,
  onClose,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  children,
  className,
}: SheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  // Esc-to-close.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Move focus into the sheet on open; restore it on close. preventScroll avoids any
  // scroll jump (the forbidden scroll-on-focus API is never used — see file header).
  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    sheetRef.current?.focus({ preventScroll: true });
    return () => {
      restoreFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;

  return (
    <>
      <div className="sheet-scrim" onClick={onClose} aria-hidden="true" />
      <div
        ref={sheetRef}
        className={["sheet", className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        tabIndex={-1}
      >
        <div className="sheet-grip" aria-hidden="true" />
        {children}
      </div>
    </>
  );
}

export default Sheet;
