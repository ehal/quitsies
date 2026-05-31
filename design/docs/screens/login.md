# Login / Register — implementation spec

## Route & purpose
- Routes: `/login` ⇄ `/register` (CLAUDE.md §7, unauthenticated). One page, one segmented control flips `mode: 'login' | 'register'`; the route reflects the mode so a deep-link to `/register` opens with that tab active. Default-redirect any authenticated user away to `/trips`.
- One job: authenticate (email + password) or create an account, then on success establish the server session and redirect to `balances.html` → in React, the trip's balances home (`/trips/:tripId/balances`, or `/trips` if no active trip). The client does NO auth itself — the server is the only authority; this screen just collects credentials and renders the server's verdict (inline invalid-credentials banner).

## Layout
- This is the ONE screen with **no app shell** — no `AppShell`, no `side-rail`, no `app-header`, no `bottom-nav`. It owns the full viewport (`.auth { min-height: 100dvh; display:grid }`).
- **Mobile (<1024px):** single centered column, one grid column. Brand panel on top (`.auth-brand`), auth card below (`.auth-panel` → `.auth-card.card`). On very small phones the value-prop + spot illustration (`.brand-pitch`) is `display:none` to preserve density; it reappears at `≥600px` (still one column, centered text).
- **Desktop (≥1024px):** confident **two-pane split** via `grid-template-columns: 1.05fr 1fr` (→ `1fr 1fr` at ≥1440px). Left pane = warm brand panel on `--surface-sunken` with a right border (matches the side-rail surface); right pane = the auth card vertically centered. The split is the desktop layout — do NOT use `page-narrow`/`dash-2col` here; the auth grid is screen-local CSS, not a shell helper. The card itself caps at `max-width: 420px`.
- No `.page-head` (that is a shell affordance; this screen has its own brand heading).

## Component tree
```
AuthPage (route element for /login and /register)
├─ AuthBrandPanel            (.auth-brand)  — NEW
│   ├─ BrandMark             (.brand-mark: coral .mk glyph + "Trip Budget / кто кому должен")
│   ├─ BrandPitch            (.brand-pitch: t-kicker + h1 + p + <SpotIllustration/>)  — NEW
│   └─ BrandFoot             (.brand-foot: "Greek Islands · 6 дней · 6 участников")
└─ AuthPanel                 (.auth-panel)
    └─ Card (.auth-card.card) → .card-pad
        ├─ AuthHead          (h2 #authTitle + p #authSubtitle — copy swaps by mode)
        ├─ Segmented         (reuse §4 Segmented; role="tablist": "Войти" | "Регистрация")
        ├─ Banner (error)    (reuse §4 Banner; the invalid-credentials / shape-error alert; hidden by default)
        ├─ AuthForm          (react-hook-form + zod)  — NEW
        │   ├─ Field name      (register-only; label "Имя", autocomplete="name")
        │   ├─ Field email     (type=email, inputmode=email, autocomplete="email")
        │   ├─ Field password  → PasswordField (NEW: .input-wrap + RevealButton)
        │   └─ Button primary block (submitBtn: "Войти" / "Создать аккаунт")
        ├─ AuthFoot          (register-only: terms + data-policy links)
        └─ DemoHint          (optional; drop in production — see Gotchas)
```
NEW components to build in detail:
- **SpotIllustration** — the inline line-SVG (two travellers + accent coin hand-off, `viewBox="0 0 320 220"`, single 1.75 stroke, `role="img"` + Russian `aria-label`). Uses `var(--accent)/--accent-weak/--border-strong/--fg-muted/--surface`. Decorative-but-labelled; not interactive.
- **PasswordField** — wraps `Field` in `.input-wrap`; trailing absolutely-positioned **RevealButton** (44×44 `.reveal-btn`) toggling `type` password↔text, with two stacked SVGs (`.eye-on`/`.eye-off`) and `aria-pressed`.
- **AuthForm** — owns mode-driven field set + submit; binds React Query mutation.

## State
Local UI (`useState`, no machine needed — this is a 2-mode form, not the A→H expense survey):
- `mode: 'login' | 'register'` — derived from the route; toggling the Segmented does `navigate('/login'|'/register')`.
- `passwordShown: boolean` — RevealButton.
- form state via **react-hook-form** (`name?`, `email`, `password`); `register-only` fields (`name`, `auth-foot`) mount only in register mode.
- `serverError: string | null` — populated from the mutation's error; rendered in the Banner; **cleared on any input change** (mirror the mockup: typed values are preserved, only the error/`.input-error` flags clear).

Server state (TanStack Query):
- This screen uses **mutations**, not queries: `useMutation` for `POST /auth/login` and `POST /auth/register`.
- On success: store session (httpOnly cookie set by server, or token in memory), `queryClient.clear()` (drop any stale anonymous cache), then redirect.
- No query keys to invalidate here; the *next* screen (balances/trips) owns `['trips']` etc. Do NOT prefetch balances from this screen.
- There is no money on this screen, so the no-client-math rule is trivially satisfied — nothing to format.

## Interactions
- **Segmented switch (login ⇄ register):** swaps title/subtitle copy, submit label ("Войти"↔"Создать аккаунт"), shows/hides the `name` Field + terms footer, sets `password` autocomplete (`current-password`↔`new-password`), updates `aria-selected`, and clears any error. Reflect in the URL.
- **Reveal password:** toggles input `type`, flips `.is-shown` (swaps eye/eye-off SVG), updates `aria-pressed` + `aria-label` ("Показать пароль"↔"Скрыть пароль"). Never reveals on hover; click/Enter/Space only.
- **Input edit:** clears `serverError` + `.input-error` on each `input`; keeps typed values.
- **Submit:** `preventDefault`; run client *shape* validation (see Validation) → if bad, show Banner + focus + `.input-error` on offending field. If shape OK, fire the mutation; disable submit and show pending label ("Входим…" / "Создаём…"). On 401/invalid → inline Banner "Неверная почта или пароль", mark email+password `.input-error`, focus+select password. On success → redirect.
- No sheets, tabs-beyond-segmented, infinite-scroll, lightbox, chips, or delete/restore on this screen.

## API calls (CLAUDE.md §9 — server owns every verdict)
- `POST /auth/login` — req `{ email, password }` → `200 { user, session }` (sets session cookie) or `401 { error: 'invalid_credentials' }`.
- `POST /auth/register` — req `{ name, email, password }` → `201 { user, session }` (auto-creates session, same redirect) or `422 { fieldErrors }` (e.g. email-taken, weak password — map back to the field) / `409` email exists.
- (Auth endpoints are the unauthenticated complement to the §9 trip APIs; CLAUDE.md §9 lists no separate amounts here.) **No amounts are returned on this screen** — there is no split/share/roll-up/balance to display; all money is server-returned on the *post-login* routes (balances, history, etc.). Note §6: forgot-password / email-verification / "remember me" / token-paste are **out of scope** — do not add them.

## States to render
- **Idle / normal:** brand panel + card, banner hidden, submit enabled. (Default.)
- **Submitting (pending):** submit disabled, label "Входим…" / "Создаём…"; inputs stay editable-but-ignored; this is the closest thing to a loading state — no Skeleton (there's no data to fetch).
- **Invalid credentials (401):** error Banner "Неверная почта или пароль"; email + password get `.input-error`; password focused+selected. Typed values preserved.
- **Field/shape error (client or 422):** Banner with the specific message ("Введите корректный адрес почты", "Укажите имя для регистрации", "Введите пароль", or server field message), offending field flagged + focused.
- **Network / 5xx:** Banner "Не удалось связаться с сервером. Попробуйте ещё раз" with the submit re-enabled (retryable) — this is the auth analogue of the §7 retryable 5xx; no `ErrorState` full-screen here (keep the form usable).
- **Cross-cutting auth states do NOT apply here:** no loading-skeleton, no empty, no all-settled, and the `401 session-expired` / `403 no-access` states are what *redirect TO* this screen — they are not rendered *by* it. (A `?reason=session-expired` query param may show an info Banner "Сессия истекла, войдите снова".)
- **Success toast:** none on login (the redirect IS the feedback). Optional subtle Toast "Аккаунт создан" can fire post-register on the destination route, not here.

## Validation (form — client mirrors server, zod schema; CLAUDE.md §9 server-authoritative)
Scoped to the active mode; client validation is **shape only**, never auth:
- `email` — required, must contain `@` (zod `.email()`); message "Введите корректный адрес почты". Always validated.
- `name` — required **only in register mode** (`min(1)`); message "Укажите имя для регистрации".
- `password` — required (non-empty); message "Введите пароль". Do not enforce a client-side strength rule for login; for register, defer strength to the server's `422` and surface its field message (avoid divergent rules).
- The actual credential check is the server's — a syntactically valid but wrong password returns `401`, surfaced as the invalid-credentials Banner, not a field rule.

## Design-system classes (from login.html)
- Shell-free root: `.auth` (screen-local), panels `.auth-brand` `.auth-panel`, card `.auth-card.card` + `.card-pad`.
- Brand: `.brand-mark .mk .wm .sb`, `.brand-pitch .pitch-kicker`, `.brand-foot`, `.spot`; type `.t-kicker`.
- Card head: `.auth-head` (h2/p).
- Tabs: `.seg-row > .segmented > button.active` (`role="tablist"`/`tab`, `aria-selected`).
- Error: `.banner.error.auth-banner` (`role="alert"`, `hidden`) + its inline SVG.
- Form: `.field` `.label` `.input` `.input-error`; password `.input-wrap` + `.reveal-btn` (`.eye-on`/`.eye-off`, `.is-shown`), affix-style trailing control.
- Buttons: `.btn.btn-primary.btn-block` (submit).
- Footer/aux: `.auth-foot` (links underlined via `--border-strong`), `.register-only[hidden]`, `.submit-row`, `.demo-hint code` (`--font-mono`).
- Tokens leaned on: `--accent`/`--accent-weak`/`--accent-ring`/`--on-accent`, `--surface-sunken`, `--border`/`--border-strong`, `--fg-muted`/`--fg-subtle`, `--font-display`, `--r-md`/`--r-sm`, `--e1`, `--dur-fast`/`--ease-out`.

## Accessibility & motion
- Segmented is a real `role="tablist"` with `role="tab"` + `aria-selected`; arrow-key roving optional but keep Tab/Enter working.
- RevealButton is icon-only → keep `aria-label` (toggles wording) + `aria-pressed`; it is 44×44 (meets ≥44px). All inputs/buttons are ≥44px tall.
- Error Banner is `role="alert"` so it's announced on appearance; move focus to the offending field (not to the banner).
- `:focus-visible` rings on Segmented buttons, inputs, RevealButton (`box-shadow: 0 0 0 3px var(--accent-ring)`), submit. No focus traps.
- Motion only on color/background of `.reveal-btn` (`--dur-fast` ease-out); honor `prefers-reduced-motion` (shared CSS handles it). **No `scrollIntoView`** — on error, `inputRef.focus()` only (focus brings it into view without the banned API).
- SpotIllustration: `role="img"` + Russian `aria-label`; the `.mk` glyph and decorative SVGs are `aria-hidden`. Coral is decorative here — no colorblind/debt-direction concern on this screen (no money/edges).

## Gotchas
- **No app shell here** — easy to wrongly wrap this in `AppShell`. It must render full-bleed with its own grid; the side-rail/header/bottom-nav appear only after login.
- **Mode lives in the route**, not just local state: `/register` must deep-link to the register tab, and the segmented toggle should `navigate`, so back/forward behave.
- **`register-only` fields mount conditionally** — don't keep `name` in the payload on login, and reset/clear it when switching to login so a stale name isn't submitted.
- **Errors clear on input but values persist** — never wipe the user's typed email/password when showing an error (the mockup explicitly preserves them).
- **Client does no auth** — `password === 'opensesame'` in the mockup JS is a demo stub; the React build must call the real mutation. Likewise **delete the `.demo-hint`** ("Демо: пароль `opensesame`…") in production — it's mockup scaffolding, not product copy.
- **Pending label + disabled submit** must reset on error (re-enable, restore "Войти"/"Создать аккаунт") so a failed attempt is retryable.
- **`401` is inline here, not the session-expired redirect** — a `401` from these auth endpoints means "wrong credentials" and stays on-page; the §7 `401 session-expired → login` is a *different* 401 (from authed routes) that *lands* on this screen.
- Don't add forgot-password/verify-email/remember-me (CLAUDE.md §6 out-of-scope), even though auth screens usually have them.
- `min-height: 100dvh` (not `100vh`) so mobile browser chrome doesn't clip the card; keep both as fallback.
