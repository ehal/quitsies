// EmptyState.tsx — the warm empty state (`.empty`/`.empty-art`, design-system.css L393-396).
// An INVITATION, not an error (states.md). Renders an optional spot illustration slot, a
// heading, body copy, and an optional CTA. The Russian copy for the two product empties
// (no-trips / no-expenses) is exposed as ready-made presets so screens stay consistent with
// the UI-SPEC Copywriting Contract.

import type { ReactNode } from "react";

export interface EmptyStateProps {
  /** Heading (h3). */
  title: ReactNode;
  /** Body copy under the heading. */
  children?: ReactNode;
  /** A spot illustration / art slot (rendered in `.empty-art`); decorative. */
  art?: ReactNode;
  /** Optional CTA (e.g. a primary Button). */
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ title, children, art, action, className }: EmptyStateProps) {
  return (
    <div className={["empty", className].filter(Boolean).join(" ")}>
      {art != null ? (
        <div className="empty-art" aria-hidden="true">
          {art}
        </div>
      ) : null}
      <h3>{title}</h3>
      {children != null ? <p>{children}</p> : null}
      {action != null ? action : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Ready-made copy presets (UI-SPEC Copywriting Contract)                       //
// --------------------------------------------------------------------------- //

/** Russian copy for the no-trips empty (CTA wiring is the caller's). */
export const EMPTY_NO_TRIPS = {
  title: "Пока нет поездок",
  body: "Создайте первую поездку, чтобы начать считать общие расходы.",
  cta: "Создать поездку",
} as const;

/** Russian copy for the no-expenses empty (CTA wiring is the caller's). */
export const EMPTY_NO_EXPENSES = {
  title: "Расходов пока нет",
  body: "Добавьте первый общий расход — приложение посчитает, кто кому должен.",
  cta: "Добавить расход",
} as const;

export default EmptyState;
