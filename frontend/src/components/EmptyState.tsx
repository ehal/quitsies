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

/** Балансы, when the ACTIVE ledger has moved no money — the debts question, answered honestly.
 *
 *  NOT «before the trip has a single expense», which is what this used to say and what the copy
 *  used to claim. An empty balance map means the active ledger moved nothing; it says nothing
 *  about whether a bill was ever recorded. Two ordinary paths land here with one on the books: a
 *  bill entered and then deleted (it is in История behind «Восстановить») and a €0.00 comped entry
 *  with no participants (domain/split.py CC-55 permits it). In both, Отчёты and История show the
 *  bill this screen would have called non-existent — so the invitation stays and only the claim
 *  about the past is gone. */
export const EMPTY_NO_BALANCES = {
  title: "Пока никто никому не должен",
  body: "Балансы посчитаются сами, как только в поездке появится расход.",
  cta: "Добавить расход",
} as const;

/** История, before the first row exists. */
export const EMPTY_NO_HISTORY = {
  title: "Запишите первый расход",
  body: "Здесь появится каждая трата и каждый перевод — по дням.",
  cta: "Добавить расход",
} as const;

/** Отчёты, when there is nothing to group — same honesty rule as {@link EMPTY_NO_BALANCES}.
 *
 *  `compute_trip_reports` groups the ACTIVE ledger, so a trip whose only bill was deleted returns
 *  empty `by_category` and `by_payer` — and this screen used to greet that with «Появятся после
 *  ПЕРВОГО расхода» / «будет ПЕРВАЯ трата» while История showed the deleted bill and offered
 *  «Восстановить». All three strings claimed a past that is not this screen's to assert. */
export const EMPTY_NO_REPORTS = {
  title: "Пока нечего показать",
  body: "Отчёт по категориям и людям соберётся сам, как только в поездке появится расход.",
  cta: "Добавить расход",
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
