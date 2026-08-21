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

// --------------------------------------------------------------------------- //
// The three READ-SCREEN empties (Ф3). Each names what is missing on ITS screen  //
// rather than reusing one generic line, because the three are reached for       //
// different reasons and a shared sentence answers none of them well.            //
// --------------------------------------------------------------------------- //

/** Балансы, before the trip has a single expense — the debts question, answered honestly. */
export const EMPTY_NO_BALANCES = {
  title: "Пока никто никому не должен",
  body: "Добавьте первый счёт — балансы посчитаются сами.",
  cta: "Добавить расход",
} as const;

/** История, before the first row exists. */
export const EMPTY_NO_HISTORY = {
  title: "Запишите первый расход",
  body: "Здесь появится каждая трата и каждый перевод — по дням.",
  cta: "Добавить расход",
} as const;

/** Отчёты, before there is anything to group. */
export const EMPTY_NO_REPORTS = {
  title: "Появятся после первого расхода",
  body: "Отчёт по категориям и людям соберётся сам, как только в поездке будет первая трата.",
  cta: "Добавить первую трату",
} as const;

/**
 * The empty state's spot illustration: ONE app icon, enlarged inside a soft accent disc.
 *
 * Deliberately not clipart. The screens these appear on are the app's own — balances, history,
 * reports — and the glyph on the empty state is the SAME glyph the bottom nav uses for that
 * screen, so the picture says "this is the balances screen, and it has nothing in it yet"
 * instead of decorating the page with an unrelated drawing. Decorative (`aria-hidden`): the
 * heading below it carries the meaning.
 */
export function EmptyArt({ children, tone = "accent" }: { children: ReactNode; tone?: "accent" | "muted" }) {
  return (
    <span className={`empty-glyph ${tone}`} aria-hidden="true">
      {children}
    </span>
  );
}

export default EmptyState;
