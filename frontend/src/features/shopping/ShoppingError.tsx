// ShoppingError.tsx — the shared error reading for the two shopping screens.
//
// The same mapping the read screens use (lib/errors.toUiError → ErrorState variant), extracted
// once rather than written twice: a 403 or a 404 is a no-access exit, a 401 is the interceptor's
// redirect announced calmly, and everything else is retryable. `toUiError` has no "notfound" kind
// — a 404 falls through to `retry` — so the status is read directly, exactly as the expense card
// does, because retrying a list that is not yours just 404s again.
//
// It matters that a failed shopping screen LOOKS failed: an empty list screen reads as «всё
// куплено», which is the shopping-shaped version of the lie the balances screen must never tell.

import { useNavigate } from "react-router-dom";

import { toUiError } from "../../lib/errors";
import { Banner, Button, ErrorState } from "../../components";

export interface ShoppingErrorProps {
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
  /** What could not be loaded («список», «списки») — the retryable body names it. */
  what?: string;
}

export function ShoppingError({ error, onRetry, retrying, what = "списки" }: ShoppingErrorProps) {
  const navigate = useNavigate();
  const ui = toUiError(error);
  const status = (error as { response?: { status?: number } })?.response?.status;

  if (ui.kind === "forbidden" || status === 404) {
    return (
      <Banner
        kind="error"
        title="Список не найден"
        action={
          <Button as="button" variant="secondary" size="sm" onClick={() => navigate("/trips")}>
            К списку поездок
          </Button>
        }
      >
        Возможно, он был удалён, или у вас нет доступа к этой поездке.
      </Banner>
    );
  }

  if (ui.kind === "unauthorized") {
    return <Banner kind="info">Сессия истекла. Перенаправляем на вход…</Banner>;
  }

  return (
    <ErrorState variant="retry" onRetry={onRetry} retrying={retrying}>
      {`Не удалось загрузить ${what}.`}
    </ErrorState>
  );
}

export default ShoppingError;
