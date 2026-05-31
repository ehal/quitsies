// ErrorState.tsx — the query-error reading, composed from Banner + Card + Button per
// states.md. Three variants keyed by the error class (errors.ts UiError kinds):
//   - "forbidden" (403): «У вас нет доступа к этой поездке» — NO retry, a "К списку поездок"
//     back link instead (retrying a forbidden trip just 403s again).
//   - "retry"     (5xx/network): «Что-то пошло не так. Попробовать снова» — a "Повторить" action.
//   - "expired"   (401): a calm `.card.flat` session-expired card, "Время сессии вышло" +
//     "Войти заново" + an optional redirect countdown — NOT a red error banner.
//
// Color is never the only signal: each variant pairs an icon + explicit Russian text.

import type { ReactNode } from "react";
import { Banner } from "./Banner";
import { Button } from "./Button";
import { Card } from "./Card";
import { Icon } from "./Icon";

export type ErrorStateVariant = "forbidden" | "retry" | "expired";

export interface ErrorStateProps {
  /** Which error reading to render. */
  variant: ErrorStateVariant;
  /** For "retry": the refetch handler ("Повторить"). */
  onRetry?: () => void;
  /** For "retry": disables + relabels the retry button while a refetch is in flight. */
  retrying?: boolean;
  /** For "forbidden": the back-link target action ("К списку поездок"). */
  onBack?: () => void;
  /** For "expired": the re-auth action ("Войти заново" → /login). */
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
      <div className={className}>
        <Banner
          kind="error"
          title="У вас нет доступа к этой поездке"
          action={
            onBack ? (
              <Button as="button" variant="secondary" size="sm" onClick={onBack}>
                К списку поездок
              </Button>
            ) : undefined
          }
        >
          {children ?? "Похоже, вас удалили из участников или ссылка устарела."}
        </Banner>
      </div>
    );
  }

  if (variant === "retry") {
    return (
      <div className={className}>
        <Banner
          kind="error"
          title="Что-то пошло не так"
          action={
            onRetry ? (
              <Button as="button" variant="secondary" size="sm" onClick={onRetry} disabled={retrying}>
                {retrying ? "Повторяем…" : "Попробовать снова"}
              </Button>
            ) : undefined
          }
        >
          {children ?? "Не удалось загрузить данные."}
        </Banner>
      </div>
    );
  }

  // expired (401) — calm card, not a red banner.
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

export default ErrorState;
