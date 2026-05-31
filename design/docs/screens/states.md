# System states gallery (loading/empty/all-settled/error/403) — implementation spec

## Route & purpose
No product route of its own. This is a **cross-cutting concern** that lives on every data route
(`/trips`, `/trips/:tripId/balances`, `/history`, `/reports`, etc.). `states.html` is a **gallery/spec
surface** that renders all seven readings side by side so reviewers can confirm they are visually
distinct. The one job: define the canonical, reusable **status primitives** every screen plugs into —
`Skeleton`, `EmptyState`, `Banner` (network/5xx + 403), the session-expired card, and the success `Toast`
family — so that loading ≠ empty ≠ all-settled ≠ error never collapse into one ambiguous reading.
The gallery itself is optional in the SPA (a `/dev/states` showcase); the **primitives are required**.

## Layout
- **Mobile (<1024px):** `.app` shell with `.app-header` (back chevron + "Состояния системы" title, no
  trip switcher) and the canonical `.bottom-nav` (no item `.active` — this is a meta surface). The
  gallery is a single vertical stack (`.states-grid` = flex column, `gap: --sp-6`).
- **Desktop (≥1024px):** `.side-rail` (no nav item active) + `.app-main`. A desktop-only `.page-head`
  renders `<h1>Состояния системы</h1>` + `.ph-sub`. Content sits in **`.page-wide`** (1040px gallery
  helper). `.states-grid` becomes `grid-template-columns: repeat(auto-fit, minmax(340px, 1fr))`,
  `align-items: stretch`. The toast demo card carries `.span-2` (`grid-column: 1 / -1`) so the toast
  stack reads at full breadth in a 2-col sub-grid.
- Each reading is a `.demo` card: a `.demo-label` band (coral `.num` + `.t-heading` + `.t-caption`) above
  a `.frame` (bordered "device viewport" with a `.frame-strip` showing 3 dots + an uppercase status
  `.lbl`, and a `.frame-body`). **The frame chrome is gallery-only**; in the real app these states render
  inline in the page content, not inside a framed mini-mockup.

## Component tree
The product never ships the gallery wrapper. Build these as the **shared status primitives** (CLAUDE.md §4):

```
<AppShell>                         // reused; no active nav item on the gallery route
  // ── primitives the rest of the app consumes ──
  <Skeleton variant="balance-row" rows={3} />   // loading
  <EmptyState art icon title body action />      // empty (warm)
  <AllSettledState />                            // NEW — balances-only resolved reading
  <Banner kind="error" retry />                  // network/5xx (retryable)
  <Banner kind="error" backLink />               // 403 no-access (no retry)
  <SessionExpiredCard redirectIn={5} />          // NEW — 401 → login
  <Toast kind="success" amount? undo? />         // success family
```

NEW screen-specific components (everything else reuses CLAUDE.md §4 primitives):

- **`AllSettledState`** — centered: `.settled-mark` medallion (72px, `--surface-sunken` bg, **calm grey
  check**, not teal/green), `.t-title` "Никто никому не должен", `.t-caption` body, and a `<span class="status settled">` chip "Баланс сведён". Used only on the Balances route when `edges.length === 0`.
- **`SessionExpiredCard`** — `.card.flat` with a `.lockwrap` (clock `.lockbadge` + heading "Время сессии
  вышло" + caption), a `.btn.btn-primary.btn-block` → `/login`, and a `.redirect-note` countdown
  ("Переход на вход через N с"). Drives an auto-redirect timer.
- **`Banner`** props: `icon`, `title`, `text`, and either `retry` (renders the rotate-icon "Повторить"
  `.btn-secondary.btn-sm`, busy→"Повторяем…") **or** `backLink` (the lock-icon, "К списку поездок" link).
  Same `.banner.error role="alert"` shell; the action set is what differs between 5xx and 403.
- **`Skeleton`** `variant="balance-row"` — `.sk-row` (`.skeleton.sk-av` 36px + `.sk-lines` two
  `.skeleton` bars + `.skeleton.sk-amt`), repeated; rows divided by top border. `aria-busy="true"` on
  the container, **no numbers, shimmer only**.

## State
This surface holds almost no local state — it is the **rendering layer for query lifecycle**, not a form.

- **Server state (TanStack Query) drives which reading shows**, per data route:
  - `isLoading` → `Skeleton`.
  - `isSuccess && data.length === 0` → `EmptyState` (expenses) or `AllSettledState` (balances, when
    `edges.length === 0`).
  - `isError` → branch on `error.status`: `5xx`/network → retryable `Banner`; `403` → no-access `Banner`;
    `401` → `SessionExpiredCard` + redirect.
  - Query keys: `['balances', tripId]`, `['expenses', tripId]`, `['trip', tripId]`. Retry button calls
    `query.refetch()` (or `queryClient.invalidateQueries`). A global error boundary / Axios interceptor
    maps `401` → clear auth → navigate `/login`.
- **Local UI state (`useState`) only for ephemerals:**
  - retry button `busy` flag (disable + "Повторяем…", ~1.1s, demo only; real version is tied to refetch
    `isFetching`).
  - `SessionExpiredCard` countdown seconds (`5→0`, then `navigate('/login')`).
  - Toasts live in a small global toast store/context (id, kind, message, optional amount, optional undo
    handler, auto-dismiss timer ~2.4s).
- **No money math.** Amounts in toasts ("€240.00", "€50.00") and any balance figures are **server-returned
  strings/values** rendered through `Money`; the client never sums or nets anything here.

## Interactions
- **Retry (5xx banner):** click → disable button, swap label to "Повторяем…", call `refetch()`; on
  resolve, restore label and render the resulting reading (success/empty/error again).
- **"К списку поездок" (403):** plain navigation to `/trips`. No retry — re-fetching the same forbidden
  trip would just 403 again.
- **Session expired:** card mounts a 1s-interval countdown; at 0 (or on "Войти заново" click) navigate to
  `/login`. In the SPA, capture the attempted URL to return after re-auth.
- **Success toast — live demo:** "Показать живой тост" spawns a fixed-position auto-dismissing toast
  ("Изменения сохранены"), removing any prior live toast first. In the app, toasts fire from mutation
  `onSuccess` (create/edit/delete/settle).
- **Undo on delete toast:** the "Отменить" affordance → calls the restore mutation
  (`POST .../restore`), then shows "Возвращено" and disables itself. Soft-delete + restore (CLAUDE.md §9).
- No tabs, chips, segmented, sheets, lightbox, or infinite-scroll on this surface.

## API calls
This surface **issues no new endpoints**; it reflects the lifecycle of the host route's queries
(CLAUDE.md §9). Relevant shapes:

- `GET /trips/:id/balances` → `{ perPayer[], edges[] }` (**server-computed, sums to zero**). `edges.length === 0` ⇒ AllSettledState. Every `perPayer.net` and `edge.amount` is **server-returned**.
- `GET /trips` , `GET /trips/:id` , `GET /trips/:id/expenses` , `GET /history` — each can resolve to
  loading/empty/error; same status-code mapping.
- `POST .../restore` — fired by the delete-toast "Отменить".
- Toast amounts (`€240.00` add, `€50.00` settle-up) come straight from the originating mutation's
  server response (`SplitResult` total / `SettleUp.amount`) — **never client-derived**.
- **Status mapping is the contract:** `5xx`/no-connection → retryable; `403` → "no access to this trip";
  `401` → session-expired → `/login` (CLAUDE.md §9, §7).

## States to render
1. **Loading** — `Skeleton` balance rows, shimmering, **no numbers**. Reads as "wait", not "empty".
   `aria-busy="true"`. Frame label `loading`.
2. **Empty** — warm spot illustration (`.empty-art.spot`, coral with a `.warm`/`--debit` accent circle),
   "Пока нет трат", inviting copy, and a primary "Добавить трату" CTA → `/trips/:id/expenses/new`.
   An **invitation, not an error**.
3. **All settled (balances only)** — calm grey medallion + "Никто никому не должен" + `.status.settled`
   chip. **Grey, never teal/green; and explicitly NOT a €0.00 reading** — debts existed and are now netted.
4. **Error · network/5xx** — `.banner.error` triangle icon, "Не удалось загрузить баланс", "(503)…",
   **"Повторить"** action. Recoverable.
5. **Error · 403 no-access** — `.banner.error` **lock** icon, "Нет доступа к этой поездке", guidance to
   request an invite, **"К списку поездок"** (no retry). A rights refusal, not a network fault.
6. **Session expired · 401** — calm `.card.flat` (clock badge), "Время сессии вышло", "Войти заново" +
   countdown redirect. **Not a red error banner** — a quiet re-auth nudge.
7. **Success toasts** — created / edited / deleted (with Undo) / settled, each `.toast.success` with a
   line icon; add/settle toasts carry a subordinate `Money` amount. **Toasts fire on every successful
   create/edit/delete/settle mutation.**

## Validation
No form on this surface — skip. (Form-scoped validation lives in the add-expense spec.)

## Design-system classes
Shell: `.app .side-rail .rail-* .app-header .icon-btn .trip-switch .app-main .page-head .ph-sub
.page-wide .bottom-nav .fab-plus`. Gallery scaffolding (gallery-only): `.states-grid .demo .span-2
.demo-label .num .cap .frame .frame-strip .dot3 .lbl .frame-body`. Primitives (ship these):
`.skeleton` (+ local `.sk-row/.sk-av/.sk-lines/.sk-amt`); `.empty .empty-art` (+ local `.spot/.warm`);
`.settled-mark` + `.status.settled` (+ `.ico`); `.banner.error` (+ local `.b-body/.b-title/.b-text/.b-actions`); `.card.flat` + local `.lockwrap/.lockbadge/.redirect-note`; `.toast.success` (+ local
`.t-ico/.t-grow/.undo`); `.money .cur .minor .mini-amt`; `.btn .btn-primary .btn-secondary .btn-sm
.btn-block`. Color tokens to reuse, not re-author: `--accent` (coral), `--debit` (amber warm spot),
`--surface-sunken`, `--border`, `--fg-subtle/.fg-muted`, `--e1/--e2`.

## Accessibility & motion
- Loading container: `aria-busy="true"`. Error banners: `role="alert"`. Live toast: `role="status"`
  (polite), static toast stack is decorative in the gallery.
- Icon-only / icon-led controls need labels: back chevron `aria-label="Назад"`, switch-trip, settings.
  Decorative SVGs (`.empty-art`, frame dots, status check) get `aria-hidden="true"`.
- Hit targets ≥44px: `.btn-sm` retry, the toast `.undo` (forced `min-height:44px`), "Войти заново".
- `:focus-visible` rings on every control; the `.undo` ships a custom 2-tone focus ring against the
  dark toast bg. Honor `prefers-reduced-motion` — skeleton shimmer, toast fade, and countdown should
  freeze/soften (shared CSS already gates animation).
- **No `scrollIntoView`** anywhere (breaks the embedded preview) — drive any scroll via refs/`window.scrollTo`.
- Debt direction stays colorblind-safe: the all-settled state is **grey**, never relying on red/green;
  toasts never encode meaning by color alone (icon + text).

## Gotchas
- **All-settled ≠ €0.00.** "Никто никому не должен" means `edges` netted to nothing — a calm grey
  resolved state. A genuine €0.00 comped expense (e.g. "Free walking tour") is a **normal row elsewhere**,
  not this state. Don't conflate them, and don't color either as success/error.
- **403 is not 5xx.** 403 must NOT offer "Повторить" (retrying the same forbidden trip re-403s) — it
  offers a way back. 5xx/network is the only retryable error. 401 is neither banner — it's the calm
  session-expired card → login.
- **Loading must visibly differ from empty.** Skeleton (shimmer, no numbers, `aria-busy`) vs. warm
  illustrated invitation. Never show an empty content area while a query is in flight.
- **Settle-up toast is a recorded claim, not a payment.** "Толя → Женя рассчитались €50.00" reflects a
  `POST /settlements` claim that money moved *outside* the app — not an in-app transfer.
- **Delete is soft + reversible.** The delete toast's "Отменить" must call `POST .../restore`; deleted
  rows stay visible (struck-through) in history. Don't treat delete as terminal.
- **Toast amounts are server values.** Render `€240.00` / `€50.00` via `Money` from the mutation
  response; never recompute or reformat by hand-rolled math. Money never animates at rest, even inside a
  toast.
- The gallery's `.frame`/`.frame-strip` chrome and `.demo`/`.span-2` grid are **showcase-only** — do not
  ship them around real in-app states.
