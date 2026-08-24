// AuthPage.tsx — the ONE shell-free screen (login.md). Login ⇄ register on a single page; the
// route PATH selects the mode (/login | /register) so a deep-link opens the right tab and the
// Segmented toggle navigates (back/forward behave). RHF + zod (authSchemas). It is the ONE
// shell-free screen — it does NOT mount the responsive app chrome (no side-rail/header/bottom-nav).
//
// Load-bearing contracts:
//   - Real bodies: login {email,password}; register {email,password1,password2} — NO `name`.
//   - Invalid credentials: a LOGIN 400 renders the inline Banner «Неверный email или пароль»
//     (isLoginCredentialsError) and DOES NOT trigger the refresh/redirect (Pitfall 2). A register
//     400 maps to field errors (toUiError → kind:"fields").
//   - On success: forget the PREVIOUS user — their localStorage (unsent shopping ticks, expense
//     draft) and their TanStack cache — then navigate to a validated same-origin relative ?next=
//     (open-redirect guard) else /trips. See onAuthSuccess for why the sign-out handler is not
//     enough on its own.
//   - Accessibility: error Banner is role="alert"; on a shape error we focus the offending field
//     (RHF default) — NEVER scrollIntoView.

import { useState } from "react";
import type { ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";

import { queryKeys } from "../../api/queryKeys";

import { login, register as registerAccount } from "../../api/auth";
import { isLoginCredentialsError, toUiError } from "../../lib/errors";
import { clearPerUserLocalState } from "../../lib/useLogout";
import { Banner, BrandLockup, Button, Field, Input, Segmented } from "../../components";
import { loginSchema, registerSchema } from "./authSchemas";
import type { LoginValues, RegisterValues } from "./authSchemas";
import styles from "./AuthPage.module.css";

type Mode = "login" | "register";

const INVALID_CREDENTIALS = "Неверный email или пароль";
const GENERIC_ERROR = "Что-то пошло не так. Попробуйте ещё раз";

/**
 * Validate a ?next= return target. Honor it ONLY when it is a same-origin RELATIVE path
 * (starts with a single "/", not "//" which is protocol-relative, and has no scheme) — the
 * open-redirect guard (T-05-15). Anything else falls back to the default destination.
 *
 * Hardened (WR-05): some user agents normalize backslashes toward forward slashes, so
 * "/\evil.com", "\\evil.com" and "\/evil.com" can become protocol-relative "//evil.com". We
 * decode percent-encoding first (so "/%2F%2Fevil.com" is caught), then reject any leading
 * backslash or "//" form. The decoded value is only INSPECTED; the ORIGINAL `next` is returned so
 * react-router navigates the exact path it was given.
 */
function safeNext(next: string | null): string | null {
  if (!next) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(next);
  } catch {
    // Malformed percent-encoding → reject rather than guess.
    return null;
  }
  // Must be a relative path rooted at a single "/".
  if (!decoded.startsWith("/")) return null;
  // Reject protocol-relative ("//evil.com"), absolute, and the backslash variants UAs normalize
  // toward "//evil.com" ("/\evil.com", "\\evil.com", "\/evil.com").
  if (decoded.startsWith("//") || decoded.startsWith("/\\") || decoded.startsWith("\\")) {
    return null;
  }
  return next;
}

export function AuthPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();

  // Mode lives in the route: /register → register, anything else (/login) → login.
  const mode: Mode = location.pathname === "/register" ? "register" : "login";

  // The shared server-error line (invalid creds / network). Cleared when switching mode.
  const [serverError, setServerError] = useState<string | null>(null);

  function goToMode(next: Mode) {
    setServerError(null);
    // KEEP THE QUERY STRING. The invite flow sends a logged-out visitor to
    // /register?next=/invite/<token>; someone who already has an account taps «Войти», and
    // dropping ?next= here landed them on /trips with no idea what they were invited to — and no
    // way back, because the token only ever existed in that link. The tab toggle is one tap and
    // it silently threw the invitation away.
    navigate({
      pathname: next === "register" ? "/register" : "/login",
      search: location.search,
    });
  }

  /**
   * Establish the session: drop the stale anonymous cache, then redirect (validated ?next= or
   * /trips).
   *
   * NOT `clear()`. It wipes the same data, but it REMOVES every Query object — including the one
   * `SessionProvider`'s observer is attached to. That provider sits ABOVE the router, so the
   * navigation on the next line does not re-render it, and its observer stays bound to a Query
   * that no longer exists while a fresh `['me']` entry is created behind it. From then on the
   * provider is deaf: `setQueryData(['me'], …)` updates the cache and reaches nobody, so the whole
   * app keeps showing the identity it had at sign-in.
   *
   * Nothing noticed until Ф4, because nothing ever CHANGED the current user mid-session — the
   * profile screen is the first feature that does, and it spent a while looking like a caching bug
   * of its own (uploading a photo updated the server and the cache, and the avatar did not move
   * until a reload).
   *
   * So: REMOVE the previous session's data, and RESET `['me']` in place — same wipe, live observer
   * kept, and the reset refetches the probe so the new identity is loaded before the redirect
   * rather than after ProtectedRoute mounts and asks again.
   *
   * AND THE SAME WIPE FOR localStorage, WHICH THE CACHE WIPE NEVER TOUCHED. `clearPerUserLocalState`
   * runs at sign-OUT too, and that half alone is not enough: a session can end without ever
   * reaching the sign-out handler — the refresh cookie simply expires, or the tab is killed
   * mid-flush. What survives is not passive data. A pending shopping tick is re-applied to the list
   * the next session opens (a row shown ticked, no «нет сети» banner to explain it) and the next
   * `online` event SENDS it under THIS session's cookies, so the server records the tap against
   * whoever just signed in — the app reporting a purchase by someone who never made it. The expense
   * draft is the milder twin: the previous user's half-typed bill, pre-filled into this user's form.
   *
   * Sign-in is the one moment where the device is provably changing hands, so it is the right place
   * for the second half of the guard. Both ends now clear, and only the window between them is open.
   */
  function onAuthSuccess() {
    clearPerUserLocalState();
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
    void queryClient.resetQueries({ queryKey: queryKeys.me() });
    const next = safeNext(searchParams.get("next"));
    navigate(next ?? "/trips", { replace: true });
  }

  return (
    <div className={styles.auth}>
      <BrandPanel />

      <section className={styles.panel}>
        <div className={`card ${styles.card}`}>
          <div className="card-pad">
            <div className={styles.head}>
              <h2 id="authTitle">{mode === "register" ? "Создайте аккаунт" : "С возвращением"}</h2>
              <p id="authSubtitle">
                {mode === "register"
                  ? "Зарегистрируйтесь, чтобы делить расходы поездки."
                  : "Войдите, чтобы вернуться к балансам поездки."}
              </p>
            </div>

            <div className={styles.segRow}>
              <Segmented<Mode>
                aria-label="Вход или регистрация"
                value={mode}
                onChange={goToMode}
                options={[
                  { value: "login", label: "Войти" },
                  { value: "register", label: "Регистрация" },
                ]}
              />
            </div>

            {serverError != null ? (
              <Banner kind="error" className={styles.banner}>
                {serverError}
              </Banner>
            ) : null}

            {mode === "register" ? (
              <RegisterForm
                onSuccess={onAuthSuccess}
                setServerError={setServerError}
              />
            ) : (
              <LoginForm onSuccess={onAuthSuccess} setServerError={setServerError} />
            )}

          </div>
        </div>
      </section>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Login form — { email, password }                                            //
// --------------------------------------------------------------------------- //
function LoginForm({
  onSuccess,
  setServerError,
}: {
  onSuccess: () => void;
  setServerError: (msg: string | null) => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({ resolver: zodResolver(loginSchema) });
  const [shown, setShown] = useState(false);

  async function onSubmit(values: LoginValues) {
    setServerError(null);
    try {
      await login(values);
      onSuccess();
    } catch (e) {
      // A LOGIN 400 = invalid credentials → inline, NEVER a refresh/redirect (Pitfall 2).
      if (isLoginCredentialsError(e, "/auth/login/")) {
        setServerError(INVALID_CREDENTIALS);
        return;
      }
      const ui = toUiError(e);
      setServerError(ui.kind === "retry" ? GENERIC_ERROR : INVALID_CREDENTIALS);
    }
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate>
      <Field htmlFor="email" label="Почта" error={errors.email?.message}>
        <Input
          id="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="you@example.com"
          invalid={errors.email != null}
          {...register("email")}
        />
      </Field>

      <Field htmlFor="password" label="Пароль" error={errors.password?.message}>
        <div className={styles.inputWrap}>
          <Input
            id="password"
            type={shown ? "text" : "password"}
            autoComplete="current-password"
            placeholder="Введите пароль"
            invalid={errors.password != null}
            {...register("password")}
          />
          <RevealButton shown={shown} onToggle={() => setShown((s) => !s)} />
        </div>
      </Field>

      <div className={styles.submitRow}>
        <Button type="submit" variant="primary" block disabled={isSubmitting}>
          {isSubmitting ? "Входим…" : "Войти"}
        </Button>
      </div>
    </form>
  );
}

// --------------------------------------------------------------------------- //
// Register form — { email, password1, password2 } (NO name)                   //
// --------------------------------------------------------------------------- //
function RegisterForm({
  onSuccess,
  setServerError,
}: {
  onSuccess: () => void;
  setServerError: (msg: string | null) => void;
}) {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<RegisterValues>({ resolver: zodResolver(registerSchema) });
  const [shown, setShown] = useState(false);

  async function onSubmit(values: RegisterValues) {
    setServerError(null);
    try {
      // Submit EXACTLY {email,password1,password2} — no name (allauth has no home for it).
      await registerAccount({
        email: values.email,
        password1: values.password1,
        password2: values.password2,
      });
      onSuccess();
    } catch (e) {
      const ui = toUiError(e);
      if (ui.kind === "fields") {
        // Map DRF field errors back onto the form (email / password1 / password2).
        let mapped = false;
        for (const [key, msgs] of Object.entries(ui.fields)) {
          if (key === "email" || key === "password1" || key === "password2") {
            setError(key, { message: Array.isArray(msgs) ? msgs.join(" ") : String(msgs) });
            mapped = true;
          }
        }
        if (!mapped) setServerError(GENERIC_ERROR);
        return;
      }
      setServerError(GENERIC_ERROR);
    }
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate>
      <Field htmlFor="email" label="Почта" error={errors.email?.message}>
        <Input
          id="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="you@example.com"
          invalid={errors.email != null}
          {...register("email")}
        />
      </Field>

      <Field htmlFor="password1" label="Пароль" error={errors.password1?.message}>
        <div className={styles.inputWrap}>
          <Input
            id="password1"
            type={shown ? "text" : "password"}
            autoComplete="new-password"
            placeholder="Придумайте пароль"
            invalid={errors.password1 != null}
            {...register("password1")}
          />
          <RevealButton shown={shown} onToggle={() => setShown((s) => !s)} />
        </div>
      </Field>

      <Field htmlFor="password2" label="Повторите пароль" error={errors.password2?.message}>
        <Input
          id="password2"
          type={shown ? "text" : "password"}
          autoComplete="new-password"
          placeholder="Ещё раз"
          invalid={errors.password2 != null}
          {...register("password2")}
        />
      </Field>

      <div className={styles.submitRow}>
        <Button type="submit" variant="primary" block disabled={isSubmitting}>
          {isSubmitting ? "Создаём…" : "Создать аккаунт"}
        </Button>
      </div>
    </form>
  );
}

// --------------------------------------------------------------------------- //
// RevealButton — 44x44 password visibility toggle (icon-only; aria-pressed).   //
// --------------------------------------------------------------------------- //
function RevealButton({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={styles.revealBtn}
      aria-pressed={shown}
      aria-label={shown ? "Скрыть пароль" : "Показать пароль"}
      onClick={onToggle}
    >
      {shown ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M3 3l18 18" />
          <path d="M10.6 6.2A9.9 9.9 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.1 3.9" />
          <path d="M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 4.3-1" />
          <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      )}
    </button>
  );
}

// --------------------------------------------------------------------------- //
// BrandPanel — the warm left/top brand + value pitch (decorative, shell-free). //
// --------------------------------------------------------------------------- //
function BrandPanel(): ReactNode {
  return (
    <section className={styles.brand}>
      {/* Ф1 §1 — the «Донат» sign and «Quitsies», in place of the scales and «Trip Budget». The
          «кто кому должен» tagline under the wordmark goes with them: the entry screen states its
          value in the sentence below, and the same claim twice, five words apart, read as a
          stutter rather than a promise. */}
      <div className={styles.brandMark}>
        <BrandLockup />
      </div>
      <p className={styles.pitchLine}>
        Делит счета поездки и считает, кто кому должен — без ссор над чеком.
      </p>

      <div className={styles.pitch}>
        <div className={`t-kicker ${styles.pitchKicker}`}>Бюджет поездки</div>
        <h1>Кто кому должен — точно и без споров</h1>
        <p>Скиньте расходы в одну поездку, а мы сведём балансы между всеми участниками до копейки.</p>
        <svg
          className={styles.spot}
          viewBox="0 0 320 220"
          fill="none"
          role="img"
          aria-label="Двое участников рассчитываются по поездке"
        >
          <path d="M28 178h264" stroke="var(--border-strong)" strokeWidth="1.75" strokeLinecap="round" />
          <path
            d="M40 178c22-34 58-44 90-30s52 8 78-14 44-18 60 6"
            stroke="var(--border-strong)"
            strokeWidth="1.75"
            strokeLinecap="round"
            opacity="0.55"
          />
          <path
            d="M232 58a24 24 0 1 0-48 0c0 17 24 38 24 38s24-21 24-38z"
            fill="var(--accent-weak)"
            stroke="var(--accent)"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <circle cx="208" cy="56" r="8" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.75" />
          <circle cx="92" cy="80" r="15" fill="var(--surface)" stroke="var(--fg-muted)" strokeWidth="1.75" />
          <path
            d="M70 168v-34a22 22 0 0 1 44 0v34"
            fill="var(--surface)"
            stroke="var(--fg-muted)"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <circle cx="150" cy="118" r="17" fill="var(--accent)" stroke="none" />
          <path
            d="M150 110v16M146 114h6a3 3 0 0 1 0 6h-4a3 3 0 0 0 0 6h6"
            stroke="var(--on-accent)"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>

    </section>
  );
}

export default AuthPage;
