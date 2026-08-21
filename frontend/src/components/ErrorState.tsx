// ErrorState.tsx — the query-error reading. Three variants keyed by the error class (errors.ts
// UiError kinds):
//   - "retry"     (5xx/network): «Не получилось загрузить» + «Проверьте соединение и попробуйте
//                 ещё раз» + a secondary «Повторить» that re-runs the request.
//   - "forbidden" (403): «У вас нет доступа к этой поездке» — NO retry, a «К списку поездок» exit
//                 instead (retrying a forbidden trip just 403s again).
//   - "expired"   (401): a calm `.card.flat` session card, «Время сессии вышло» + «Войти заново» +
//                 an optional redirect countdown — NOT a red error banner.
//
// WHY THIS IS A FULL-HEIGHT STATE AND NOT A BANNER (Ф0 fix 1): a 500 on the balances screen used
// to leave a thin red strip above an otherwise EMPTY page — and for an app whose whole job is
// answering "who owes whom", an empty balances screen reads as «долгов нет». Absence of data and
// "everything is settled" must never look alike, so a failed load now occupies the space the
// answer would have, says plainly that it failed, and offers the one action that can fix it. The
// shape deliberately mirrors EmptyState (`.empty` art + heading + body + action) so the four
// readings — loading / empty / settled / error — are the same size and only differ in what they
// say. Colour is never the only signal: every variant pairs an icon with explicit Russian text.

import type { ReactNode } from "react";
import { Button } from "./Button";
import { Card } from "./Card";
import { Icon } from "./Icon";

export type ErrorStateVariant = "forbidden" | "retry" | "expired";

/** The canonical Russian copy for the retryable (5xx / network) reading. */
export const ERROR_RETRY = {
  title: "Не получилось загрузить",
  body: "Проверьте соединение и попробуйте ещё раз",
  cta: "Повторить",
  ctaBusy: "Повторяем…",
} as const;

/** The canonical Russian copy for the no-access (403) reading. */
export const ERROR_FORBIDDEN = {
  title: "У вас нет доступа к этой поездке",
  body: "Похоже, вас удалили из участников или ссылка устарела.",
  cta: "К списку поездок",
} as const;

export interface ErrorStateProps {
  /** Which error reading to render. */
  variant: ErrorStateVariant;
  /** For "retry": the refetch handler («Повторить»). */
  onRetry?: () => void;
  /** For "retry": disables + relabels the retry button while a refetch is in flight. */
  retrying?: boolean;
  /** For "forbidden": the back-link target action («К списку поездок»). */
  onBack?: () => void;
  /** For "expired": the re-auth action («Войти заново» → /login). */
  onReauth?: () => void;
  /** For "expired": optional countdown seconds to show in the redirect note. */
  redirectIn?: number;
  /** Optional override for the body line. */
  children?: ReactNode;
  className?: string;
}

export function ErrorState({
  variant,
  onRetry,
  retrying = false,
  onBack,
  onReauth,
  redirectIn,
  children,
  className,
}: ErrorStateProps) {
  if (variant === "forbidden") {
    return (
      <StateBlock
        className={className}
        title={ERROR_FORBIDDEN.title}
        body={children ?? ERROR_FORBIDDEN.body}
        action={
          onBack ? (
            <Button as="button" variant="secondary" onClick={onBack}>
              {ERROR_FORBIDDEN.cta}
            </Button>
          ) : undefined
        }
      />
    );
  }

  if (variant === "retry") {
    return (
      <StateBlock
        className={className}
        title={ERROR_RETRY.title}
        body={children ?? ERROR_RETRY.body}
        action={
          onRetry ? (
            <Button as="button" variant="secondary" onClick={onRetry} disabled={retrying}>
              {retrying ? ERROR_RETRY.ctaBusy : ERROR_RETRY.cta}
            </Button>
          ) : undefined
        }
      />
    );
  }

  // expired (401) — calm card, not a red state.
  return (
    <Card flat pad className={className}>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--sp-3)", alignItems: "flex-start" }}>
        <span
          aria-hidden="true"
          style={{
            display: "grid",
            placeItems: "center",
            width: 44,
            height: 44,
            borderRadius: "var(--r-md)",
            background: "var(--surface-sunken)",
            color: "var(--fg-muted)",
          }}
        >
          <Icon name="history" size={22} />
        </span>
        <div>
          <div style={{ fontWeight: 700, fontFamily: "var(--font-display)" }}>Время сессии вышло</div>
          <div style={{ color: "var(--fg-muted)", fontSize: 14 }}>
            {children ?? "Войдите снова, чтобы продолжить."}
          </div>
        </div>
        <Button as="button" variant="primary" block onClick={onReauth}>
          Войти заново
        </Button>
        {typeof redirectIn === "number" ? (
          <div style={{ fontSize: 13, color: "var(--fg-subtle)" }}>Переход на вход через {redirectIn} с</div>
        ) : null}
      </div>
    </Card>
  );
}

/**
 * The shared error block: the `.empty` geometry (centered art → heading → body → action) with an
 * alert seal instead of a warm illustration, carrying `role="alert"` so the failure is announced
 * rather than silently swapped in.
 */
function StateBlock({
  title,
  body,
  action,
  className,
}: {
  title: ReactNode;
  body: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={["empty", className].filter(Boolean).join(" ")}
      role="alert"
      data-state="error"
    >
      <div className="empty-art" aria-hidden="true" style={{ display: "grid", placeItems: "center" }}>
        <span
          style={{
            display: "grid",
            placeItems: "center",
            width: 72,
            height: 72,
            borderRadius: "50%",
            background: "var(--danger-weak)",
            color: "var(--danger)",
          }}
        >
          <Icon name="alert" size={36} />
        </span>
      </div>
      <h3>{title}</h3>
      {body != null ? <p>{body}</p> : null}
      {action != null ? action : null}
    </div>
  );
}

export default ErrorState;
