// AppShell.tsx — the responsive app chrome. Renders ALL THREE chromes; the design-system.css
// media queries pick exactly one per breakpoint (mobile `.app-header` + `.bottom-nav` <1024px;
// desktop `.side-rail` ≥1024px) plus the desktop-only `.page-head` (h1 + `.ph-sub`). Reproduces
// the design/balances.html shell DOM (L103-352). AuthPage is the ONE shell-free screen (it does
// not use AppShell).
//
// Variants (UI-SPEC Shared Pattern: AppShell):
//   - "default"   — full trip context (rail trip card + header trip-switch + cog).
//   - "rootless"  — the trips list: wordmark only, NO trip-switch / cog (there is no active trip).
//   - "form-back" — add-expense / create-trip: the mobile header chevron is BACK and a × cancels;
//                   the desktop rail still shows for context.
//
// Active nav is route-driven: pass `active` (the current NavItem) → that item gets
// `aria-current="page"` (and the `.active` class). Nav labels + brand subtitle come from the
// Copywriting Contract. Hit targets ≥44px and `:focus-visible` rings come from the CSS.

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";

// NOTE on Link vs NavLink: this shell's active state is CONTROLLED by the `active` prop (the
// screen at /trips/:id/balances passes active="balances"), not derived from URL matching. RR's
// NavLink manages `aria-current` from its own route match and would clobber an explicit value
// when the location doesn't match — so we use plain Link and set `aria-current`/`.active`
// ourselves from `active`, giving deterministic, route-independent active semantics.

/** The five primary navigation destinations. */
export type NavItem = "balances" | "history" | "add" | "reports" | "trips";

export type AppShellVariant = "default" | "rootless" | "form-back";

export interface AppShellProps {
  /** The current nav destination → gets `aria-current="page"`. */
  active?: NavItem;
  /** Chrome variant (see file header). Default "default". */
  variant?: AppShellVariant;
  /** Desktop page-head heading (h1). */
  title?: ReactNode;
  /** Desktop page-head subtitle (`.ph-sub`). */
  subtitle?: ReactNode;
  /** Active trip name (rail trip card + mobile header). */
  tripName?: string;
  /** Active trip currency code (rail trip card + mobile header `.trip-cur`). */
  currency?: string;
  /** Secondary trip-context line for the rail trip card (e.g. "EUR · 6 участников"). */
  tripMeta?: string;
  /** The signed-in account's display name (rail foot). */
  accountName?: string;
  /** The signed-in account's email (rail foot). */
  accountEmail?: string;
  /**
   * Builds the href for a nav destination given its route key. The trip routes need the
   * trip id, which the caller owns — so it supplies the link builder. Defaults map to the
   * top-level routes (used by the rootless trips shell).
   */
  hrefFor?: (item: NavItem) => string;
  /**
   * The trip-settings route, when this shell is inside a trip. Renders the cog in the mobile
   * header and a «Настройки поездки» link at the foot of the desktop rail.
   *
   * FE-SHELL-1 dropped an inert cog because no settings surface existed. One does now (UX-05 /
   * UX-10), and without this link the roster, the payer overlay, the invite screen and the
   * category list are all unreachable from inside a trip — /members was only ever linked from a
   * conditional balances banner that disappears the moment you claim your own participant.
   */
  settingsHref?: string;
  /**
   * Sign out (rail foot). Optional by design: AppShell must stay renderable without a
   * QueryClientProvider (its own tests do exactly that), so the mutation lives in the screen
   * that supplies this, not here.
   */
  onLogout?: () => void;
  /** form-back: the back action (mobile header chevron). */
  onBack?: () => void;
  /** form-back: the cancel action (mobile header ×). */
  onCancel?: () => void;
  /** The page content (the main column). */
  children: ReactNode;
}

const NAV_LABELS: Record<NavItem, string> = {
  balances: "Балансы",
  history: "История",
  add: "Добавить",
  reports: "Отчёты",
  trips: "Поездки",
};

const NAV_ICONS: Record<NavItem, IconName> = {
  balances: "balances",
  history: "history",
  add: "add",
  reports: "reports",
  trips: "trips",
};

// The bottom-nav order places "add" in the middle as the FAB (design/balances.html L332-352).
const BOTTOM_NAV_ORDER: NavItem[] = ["balances", "history", "add", "reports", "trips"];
// The side-rail lists the four reading destinations; "add" is the separate `.rail-add` CTA.
const RAIL_NAV_ORDER: NavItem[] = ["balances", "history", "reports", "trips"];

// On a shell with NO active trip (the rootless trips-list and form-back create-trip), the
// trip-scoped destinations (balances/history/add/reports) have no trip id to target — the old
// `/${item}` produced DEAD routes (/balances, /history, …) that render a blank page. Without a
// selected trip the only sensible destination is the trip picker, so every nav item resolves to
// /trips here; the in-trip screens pass their own `tripHrefFor(tripId)` that builds the real
// /trips/:id/* links. (A catch-all route also redirects any stray path to /trips as a backstop.)
function defaultHref(_item: NavItem): string {
  return "/trips";
}

export function AppShell({
  active,
  variant = "default",
  title,
  subtitle,
  tripName,
  currency,
  tripMeta,
  accountName,
  accountEmail,
  hrefFor = defaultHref,
  settingsHref,
  onBack,
  onCancel,
  children,
  onLogout,
}: AppShellProps) {
  const rootless = variant === "rootless";
  const formBack = variant === "form-back";

  return (
    <div className="app">
      {/* ── desktop sidebar (≥1024px) ───────────────────────────────────── */}
      <aside className="side-rail">
        <div className="rail-brand">
          <span className="rail-glyph">
            <Icon name="balances" />
          </span>
          <div>
            <div className="nm">Trip Budget</div>
            <div className="sb">кто кому должен</div>
          </div>
        </div>

        {/* trip switch card — hidden in the rootless (trips-list) shell */}
        {!rootless ? (
          <Link className="rail-trip" to={hrefFor("trips")} aria-label="Сменить поездку">
            <span className="avatar sm" aria-hidden="true">
              <Icon name="luggage" size={16} />
            </span>
            <span className="tn">
              <span className="nm">{tripName ?? "Поездка"}</span>
              <span className="cur">{tripMeta ?? currency ?? ""}</span>
            </span>
            <Icon name="chevron-updown" size={18} />
          </Link>
        ) : null}

        <nav className="rail-nav">
          {RAIL_NAV_ORDER.map((item) => (
            <Link
              key={item}
              to={hrefFor(item)}
              className={active === item ? "active" : undefined}
              aria-current={active === item ? "page" : undefined}
            >
              <Icon name={NAV_ICONS[item]} />
              {NAV_LABELS[item]}
            </Link>
          ))}
          <Link
            className="rail-add"
            to={hrefFor("add")}
            aria-current={active === "add" ? "page" : undefined}
          >
            <Icon name="add" />
            Добавить расход
          </Link>
        </nav>

        <div className="rail-foot">
          {settingsHref && !rootless ? (
            <Link className="btn btn-ghost btn-sm btn-block" to={settingsHref}>
              <Icon name="cog" size={16} />
              Настройки поездки
            </Link>
          ) : null}
          {/* FE-SHELL-2 (partly resolved): the identity chip stays non-interactive — there is still
              no /account route, and a <Link to="/account"> would only misdirect to the catch-all.
              What DID arrive with MEMBER-02 is a reason to sign out: the group workaround used to
              be sharing one account across phones, and now people have their own. `onLogout` is
              OPTIONAL so AppShell keeps working (and testable) without a QueryClientProvider —
              the screens that pass it own the mutation. */}
          <div className="rail-acct">
            <span className="avatar payer sm">{(accountName ?? "·").slice(0, 1)}</span>
            <span>
              <span className="nm" style={{ display: "block" }}>
                {accountName ?? "Аккаунт"}
              </span>
              <span className="sb">{accountEmail ?? ""}</span>
            </span>
          </div>
          {onLogout ? (
            <button type="button" className="btn btn-ghost btn-sm btn-block" onClick={onLogout}>
              Выйти
            </button>
          ) : null}
        </div>
      </aside>

      {/* ── mobile top bar (<1024px) ────────────────────────────────────── */}
      <header className="app-header">
        {/* left control: form-back → Back; default → trip-switch chevron; rootless → none */}
        {formBack ? (
          <button className="icon-btn" aria-label="Назад" onClick={onBack}>
            <Icon name="chevron-left" />
          </button>
        ) : !rootless ? (
          // FE-SHELL-1: mirror the desktop rail's working trip-switch — a real Link to /trips, not
          // an inert button (mobile is surface #1; an interactive-looking dead control misleads).
          // Uses the chevron-updown "trip switcher caret" (matching the desktop rail + the
          // "Сменить поездку" label), not the chevron-left back arrow (AUDIT-FE-HISTORY-NAV-3).
          <Link className="icon-btn" to={hrefFor("trips")} aria-label="Сменить поездку">
            <Icon name="chevron-updown" size={18} />
          </Link>
        ) : null}

        {rootless ? (
          <div className="trip-switch">
            <span className="trip-name">Trip Budget</span>
          </div>
        ) : (
          <div className="trip-switch">
            <span className="trip-name">{tripName ?? "Поездка"}</span>
            {currency ? <span className="trip-cur">{currency}</span> : null}
          </div>
        )}

        {/* right control: form-back → Cancel (×); otherwise the trip-settings cog when the screen
            supplies a `settingsHref`. FE-SHELL-1 dropped this cog because it was inert — no
            onClick, no settings route. Both now exist (UX-05 / UX-10), and it is a real Link;
            screens outside a trip simply pass no href and get nothing, as before. */}
        {formBack ? (
          <button className="icon-btn" aria-label="Отмена" onClick={onCancel}>
            <Icon name="close" />
          </button>
        ) : settingsHref && !rootless ? (
          <Link className="icon-btn" to={settingsHref} aria-label="Настройки поездки">
            <Icon name="cog" size={18} />
          </Link>
        ) : null}
      </header>

      {/* ── main content column ─────────────────────────────────────────── */}
      <main className="app-main">
        {title != null || subtitle != null ? (
          <div className="page-head">
            <div>
              {title != null ? <h1>{title}</h1> : null}
              {subtitle != null ? <div className="ph-sub">{subtitle}</div> : null}
            </div>
          </div>
        ) : null}
        {children}
      </main>

      {/* ── mobile bottom tabs (<1024px) ────────────────────────────────── */}
      <nav className="bottom-nav">
        {BOTTOM_NAV_ORDER.map((item) => {
          const isActive = active === item;
          if (item === "add") {
            return (
              <Link key={item} to={hrefFor("add")} aria-label="Добавить расход" aria-current={isActive ? "page" : undefined}>
                <span className="fab-plus">
                  <Icon name="add" />
                </span>
              </Link>
            );
          }
          return (
            <Link
              key={item}
              to={hrefFor(item)}
              className={isActive ? "active" : undefined}
              aria-current={isActive ? "page" : undefined}
            >
              <Icon name={NAV_ICONS[item]} />
              <span>{NAV_LABELS[item]}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

export default AppShell;
