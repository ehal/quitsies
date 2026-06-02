// SessionExpiredCard.tsx — the 401 SESSION-EXPIRED surface (states.md state #6). A calm
// `.card.flat` lock card — NOT a red error banner — that nudges the user to re-authenticate:
//   - a clock `.lockbadge` + «Время сессии вышло» heading + a brief caption
//   - a primary block «Войти снова» action → navigates to /login (≥44px hit target via .btn)
//   - an OPTIONAL countdown (`redirectIn` seconds) that auto-redirects to /login at 0
//
// The reactive 401→refresh lives in the axios client (05-03); this card is the *visible* affordance
// for when the session is truly gone (refresh failed). It is distinct from ErrorState's retry/403
// readings and from the loading/empty/all-settled readings (states stay visually distinct).
//
// Motion: `prefers-reduced-motion` is honored two ways — the shared design-system.css media query
// freezes any CSS animation globally, AND the JS countdown is SKIPPED entirely under reduced motion
// (no ticking timer), leaving a static card whose «Войти снова» still works. matchMedia is guarded
// for jsdom (where it may be undefined).

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "./Button";
import { Card } from "./Card";
import { Icon } from "./Icon";

export interface SessionExpiredCardProps {
  /**
   * Optional auto-redirect countdown in whole seconds. When set (and motion is allowed), the card
   * ticks down and navigates to /login at 0. Omit for a manual-only card (no timer).
   */
  redirectIn?: number;
  /** Where to send the user to re-authenticate. Default "/login". */
  loginPath?: string;
  /** Optional body copy override. */
  message?: string;
  className?: string;
}

/** True when the user asked the OS to reduce motion (guarded for jsdom where matchMedia is absent). */
function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function SessionExpiredCard({
  redirectIn,
  loginPath = "/login",
  message,
  className,
}: SessionExpiredCardProps) {
  const navigate = useNavigate();
  const [remaining, setRemaining] = useState<number | undefined>(redirectIn);

  // Auto-redirect countdown — only when a countdown was requested AND motion is allowed. Under
  // reduced motion we leave the card static (no ticking); the «Войти снова» button still navigates.
  useEffect(() => {
    if (redirectIn == null || prefersReducedMotion()) return;
    setRemaining(redirectIn);
    const id = window.setInterval(() => {
      setRemaining((s) => {
        const next = (s ?? redirectIn) - 1;
        if (next <= 0) {
          window.clearInterval(id);
          navigate(loginPath, { replace: true });
          return 0;
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [redirectIn, loginPath, navigate]);

  return (
    <Card flat pad className={["session-expired", className].filter(Boolean).join(" ")}>
      <div className="lockwrap" style={{ display: "flex", flexDirection: "column", gap: "var(--sp-3)", alignItems: "flex-start" }}>
        <span
          className="lockbadge"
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
            {message ?? "Войдите снова, чтобы продолжить работу."}
          </div>
        </div>
        <Button as="button" variant="primary" block onClick={() => navigate(loginPath, { replace: true })}>
          Войти снова
        </Button>
        {/* FE-STATE-1: only show the "redirecting in N s" caption when a timer is actually running —
            under reduced motion (or with no redirectIn) the countdown never ticks/navigates, so the
            promise would be false. The «Войти снова» button still works in every case. */}
        {remaining != null && redirectIn != null && !prefersReducedMotion() ? (
          <div className="redirect-note" style={{ fontSize: 13, color: "var(--fg-subtle)" }} role="status">
            Переход на вход через {remaining} с
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export default SessionExpiredCard;
