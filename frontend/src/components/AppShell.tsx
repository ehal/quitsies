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

import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";
import { BrandLockup } from "./BrandMark";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";

// NOTE on Link vs NavLink: this shell's active state is CONTROLLED by the `active` prop (the
// screen at /trips/:id/balances passes active="balances"), not derived from URL matching. RR's
// NavLink manages `aria-current` from its own route match and would clobber an explicit value
// when the location doesn't match — so we use plain Link and set `aria-current`/`.active`
// ourselves from `active`, giving deterministic, route-independent active semantics.

/**
 * The navigation destinations. "trips" is still a destination — the header trip-switch and the
 * rail trip-card both target it, and screens outside a trip still pass `active="trips"` — it is
 * simply no longer a NAV ITEM (Ф1 §4): see BOTTOM_NAV_ORDER / RAIL_NAV_ORDER below.
 */
export type NavItem = "balances" | "history" | "add" | "reports" | "shopping" | "trips";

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
  /**
   * The screen's primary action, rendered at the right edge of the DESKTOP page-head.
   * Mobile screens put the same action in the content column, where a thumb reaches it.
   */
  titleAction?: ReactNode;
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
   * Builds the href for a nav destination given its route key. The trip routes need the trip id,
   * which the caller owns — so it supplies the link builder.
   *
   * Ф1: its PRESENCE is also what tells the shell it is inside a trip. Omitted (the trips list,
   * the create-trip wizard) there is no trip, every trip-scoped destination is unreachable, and
   * the bottom bar is not rendered at all — see `tripScoped` in the body.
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
  /**
   * Counts to show on nav cells — Ф5 puts the number of unbought items on «Покупки».
   *
   * PRESENTATIONAL. AppShell must stay renderable without a QueryClientProvider (its own tests do
   * exactly that), so the query that produces this number lives in the screens, not here — see
   * `useShoppingBadge`. A count of 0 or a missing entry renders no badge at all.
   */
  badges?: Partial<Record<NavItem, number>>;
  /** The page content (the main column). */
  children: ReactNode;
}

const NAV_LABELS: Record<NavItem, string> = {
  balances: "Балансы",
  history: "История",
  add: "Добавить",
  reports: "Отчёты",
  shopping: "Покупки",
  trips: "Поездки",
};

const NAV_ICONS: Record<NavItem, IconName> = {
  balances: "balances",
  history: "history",
  add: "add",
  reports: "reports",
  shopping: "cart",
  trips: "trips",
};

// Ф1 §4 — «Поездки» is gone from the bar. Switching trips lives in the HEADER (the up/down
// control left of the trip name, and the rail trip-card on desktop); a bar item pointing at the
// same place made the bar claim a destination that was really a mode switch, and it sat where a
// thumb hits by accident.
//
// Ф5 §Л1 takes the freed cell: Балансы · История · [+] · Отчёты · Покупки. Five cells again, and
// the FAB is back in the middle — the asymmetry Ф1 documented and deliberately left alone is
// resolved by this addition rather than by a special case, exactly as it predicted.
//
// The COUNT is derived from this array, never hardcoded — `--nav-cells` drives the CSS grid.
const BOTTOM_NAV_ORDER: NavItem[] = ["balances", "history", "add", "reports", "shopping"];
// The rail lists the reading destinations; "add" is the separate `.rail-add` CTA. «Поездки» drops
// out for the same reason, and the rail already carries the trip-card switcher above it.
// «Покупки» IS a reading destination (it is where you go to look at the lists), so it joins them.
const RAIL_NAV_ORDER: NavItem[] = ["balances", "history", "reports", "shopping"];

/**
 * The count pill on a nav cell (Ф5 Л1 — «9» on the trolley).
 *
 * Renders NOTHING at zero or when the caller has no number yet: a badge exists to say "there is
 * something here", so one reading «0» is a permanent dot that means the opposite. Capped at «99+»
 * so the pill cannot outgrow its cell.
 *
 * The digits are `aria-hidden`; the MEANING is carried by the cell's own `aria-label` (see
 * {@link navCellLabel}), because "Покупки 9" read aloud is a phone number, not a fact.
 */
function NavBadge({ count }: { count?: number }) {
  if (!count || count <= 0) return null;
  return (
    <span className="nav-badge" aria-hidden="true">
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** The accessible name of a nav cell — the label alone, or the label plus what the badge means. */
function navCellLabel(item: NavItem, count?: number): string | undefined {
  if (!count || count <= 0) return undefined; // the visible text label is already the name
  return `${NAV_LABELS[item]}: ${count} не куплено`;
}

export function AppShell({
  active,
  variant = "default",
  title,
  subtitle,
  titleAction,
  tripName,
  currency,
  tripMeta,
  accountName,
  accountEmail,
  hrefFor,
  settingsHref,
  onBack,
  onCancel,
  badges,
  children,
  onLogout,
}: AppShellProps) {
  const rootless = variant === "rootless";
  const formBack = variant === "form-back";

  // Ф1 §4 — is there a trip to navigate WITHIN? Only the caller knows: it is the screen that owns
  // the trip id and therefore supplies `hrefFor`. Without one, every bar destination used to
  // resolve to /trips, so the bar became four buttons that all did the same thing and none of
  // them what their label said. The mockups agree (R03/R04: «вне поездки нижнего бара нет»), so
  // outside a trip neither the bar nor the rail's destination list is rendered. The fallback
  // below only serves the header/rail trip-switch, whose target really is the trip list.
  const tripScoped = hrefFor != null;
  const href = hrefFor ?? (() => "/trips");

  return (
    <div className={tripScoped ? "app" : "app no-nav"}>
      {/* ── desktop sidebar (≥1024px) ───────────────────────────────────── */}
      <aside className="side-rail">
        <div className="rail-brand">
          {/* Ф1 §1 — the «Донат» sign and the name, in place of the scales glyph and «Trip Budget».
              The tagline «кто кому должен» goes with them: the brief drops it from the entry
              header, and a wordmark that explains itself on one surface and not on the other
              reads as two different products. */}
          <BrandLockup />
        </div>

        {/* trip switch card — hidden in the rootless (trips-list) shell */}
        {!rootless ? (
          <Link className="rail-trip" to={href("trips")} aria-label="Сменить поездку">
            {/* A trip, not a person — no duet (the colours mean «who», Ф1 §3). */}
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

        {tripScoped ? (
          <nav className="rail-nav">
            {RAIL_NAV_ORDER.map((item) => (
              <Link
                key={item}
                to={href(item)}
                className={active === item ? "active" : undefined}
                aria-current={active === item ? "page" : undefined}
                aria-label={navCellLabel(item, badges?.[item])}
              >
                <Icon name={NAV_ICONS[item]} />
                {NAV_LABELS[item]}
                <NavBadge count={badges?.[item]} />
              </Link>
            ))}
            <Link
              className="rail-add"
              to={href("add")}
              aria-current={active === "add" ? "page" : undefined}
            >
              <Icon name="add" />
              Добавить расход
            </Link>
          </nav>
        ) : null}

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
            {/* The signed-in ACCOUNT, which is not a trip participant and has no person id here.
                Ф4 gives this chip the profile identity (and its photo); until then it stays
                neutral rather than borrowing a colour that means someone else. */}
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
          <Link className="icon-btn" to={href("trips")} aria-label="Сменить поездку">
            <Icon name="chevron-updown" size={18} />
          </Link>
        ) : null}

        {rootless ? (
          <div className="trip-switch">
            {/* Outside a trip the header carries the brand, not a trip name (Ф1 §1). */}
            <BrandLockup size="sm" />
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
            {titleAction}
          </div>
        ) : null}
        {children}
      </main>

      {/* ── mobile bottom tabs (<1024px) ────────────────────────────────── */}
      {tripScoped ? (
        <nav
          className="bottom-nav"
          // The cell count comes from the item list, so the grid can never disagree with it.
          style={{ "--nav-cells": BOTTOM_NAV_ORDER.length } as CSSProperties}
        >
          {BOTTOM_NAV_ORDER.map((item) => {
            const isActive = active === item;
            if (item === "add") {
              return (
                <Link
                  key={item}
                  to={href("add")}
                  aria-label="Добавить расход"
                  aria-current={isActive ? "page" : undefined}
                >
                  <span className="fab-plus">
                    <Icon name="add" />
                  </span>
                </Link>
              );
            }
            return (
              <Link
                key={item}
                to={href(item)}
                className={isActive ? "active" : undefined}
                aria-current={isActive ? "page" : undefined}
                aria-label={navCellLabel(item, badges?.[item])}
              >
                {/* The badge sits ON the glyph (Л1), so the icon gets its own positioning box. */}
                <span className="nav-glyph">
                  <Icon name={NAV_ICONS[item]} />
                  <NavBadge count={badges?.[item]} />
                </span>
                <span>{NAV_LABELS[item]}</span>
              </Link>
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}

export default AppShell;
