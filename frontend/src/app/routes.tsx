// routes.tsx — the react-router-dom 7 route table (DESIGN-BUILD-MANUAL §7 / UI-SPEC "Screen
// Inventory & Routes"). createBrowserRouter is the single source of the app's IA.
//
// Shape:
//   PUBLIC (shell-free):
//     /login, /register            → AuthPage (one page; the path selects login vs register mode)
//   PROTECTED (gated by ProtectedRoute — GET /api/auth/user/):
//     /                            → redirect to /trips
//     /trips                       → TripsPage            (rootless AppShell)
//     /trips/new                   → CreateTripPage       (form-back AppShell)
//     /profile                     → ProfilePage          (rootless AppShell + back chevron)
//     /trips/:tripId/*             → ActiveTripProvider + AppShell layout, with:
//        :tripId (index)           → redirect to balances
//        balances                  → BalancesPage         (the trip home)
//        expenses/new              → AddExpensePage
//        expenses/:expenseId       → ExpenseDetailPage
//        expenses/:expenseId/edit  → EditExpensePage      (the same survey, hydrated)
//        history                   → HistoryPage
//        reports                   → ReportsPage
//        settle                    → SettlePage           (Sheet overlaid on balances)
//        members                   → MembersPage          (roster + claim + invites)
//        settings                  → TripSettingsPage     (trip/participants/categories)
//        shopping                  → ShoppingListsPage    (Ф5 — Л1, the lists)
//        shopping/:listId          → ShoppingListPage     (Ф5 — Л2/Л3 + the Л4 checkout sheet)
//
// 05-12 wiring: every wave-5 screen (built in 05-06..05-11) is mounted in place of the wave-5
// PLACEHOLDER stubs from 05-05.
//
// PERF-CODE-SPLIT: the 9 screens are now loaded via React.lazy behind a Suspense boundary, so each
// screen ships as its own chunk fetched on first navigation (smaller initial bundle). The build-smoke
// guarantee is PRESERVED: Vite still builds every screen chunk at `npm run build` because every screen
// stays in the module graph (the lazy import() keeps the reference) — a production build therefore
// still exercises (compiles + emits a chunk for) every screen, it just no longer eagerly bundles them
// into the entry. The `/trips/:tripId/*` subtree mounts under the real ActiveTripProvider layout so
// each screen's `useActiveTrip()` resolves. The balances edge → settle hand-off carries router `state`
// `{from,to,amt}` (real payer ids + amount string) — the SettlePage route lives under the SAME
// ActiveTripProvider so that state survives the navigation.

import { Suspense, lazy } from "react";
import type { ReactNode } from "react";
import { createBrowserRouter, Navigate, Outlet, useParams } from "react-router-dom";

import { ProtectedRoute } from "./ProtectedRoute";
import { ActiveTripProvider } from "./ActiveTripProvider";

// ── Screens (the real wave-5..7 components) — code-split via React.lazy ───────
// Each screen is a NAMED export, so map module.<Name> to the default the lazy() loader expects.
const AuthPage = lazy(() => import("../features/auth/AuthPage").then((m) => ({ default: m.AuthPage })));
const TripsPage = lazy(() => import("../features/trips/TripsPage").then((m) => ({ default: m.TripsPage })));
const CreateTripPage = lazy(() =>
  import("../features/create-trip/CreateTripPage").then((m) => ({ default: m.CreateTripPage })),
);
const BalancesPage = lazy(() =>
  import("../features/balances/BalancesPage").then((m) => ({ default: m.BalancesPage })),
);
const AddExpensePage = lazy(() =>
  import("../features/add-expense/AddExpensePage").then((m) => ({ default: m.AddExpensePage })),
);
// UX-04 — the SAME survey screen in edit mode (one component, two modes; see its header).
const EditExpensePage = lazy(() =>
  import("../features/add-expense/AddExpensePage").then((m) => ({ default: m.EditExpensePage })),
);
const ExpenseDetailPage = lazy(() =>
  import("../features/expense-detail/ExpenseDetailPage").then((m) => ({ default: m.ExpenseDetailPage })),
);
const HistoryPage = lazy(() =>
  import("../features/history/HistoryPage").then((m) => ({ default: m.HistoryPage })),
);
const ReportsPage = lazy(() =>
  import("../features/reports/ReportsPage").then((m) => ({ default: m.ReportsPage })),
);
const SettlePage = lazy(() => import("../features/settle/SettlePage").then((m) => ({ default: m.SettlePage })));
const MembersPage = lazy(() =>
  import("../features/members/MembersPage").then((m) => ({ default: m.MembersPage })),
);
const InvitePage = lazy(() => import("../features/invite/InvitePage").then((m) => ({ default: m.InvitePage })));
const TripSettingsPage = lazy(() =>
  import("../features/trip-settings/TripSettingsPage").then((m) => ({ default: m.TripSettingsPage })),
);
// Ф4 — the account screen. ABOVE the trip subtree, because it belongs to the person and not to
// any trip; putting it under /trips/:tripId would make «Профиль» read as a trip's property and
// would break the moment you have no trips at all.
const ProfilePage = lazy(() =>
  import("../features/profile/ProfilePage").then((m) => ({ default: m.ProfilePage })),
);
// Ф5 — shared shopping lists: the browse screen and one list.
const ShoppingListsPage = lazy(() =>
  import("../features/shopping/ShoppingListsPage").then((m) => ({ default: m.ShoppingListsPage })),
);
const ShoppingListPage = lazy(() =>
  import("../features/shopping/ShoppingListPage").then((m) => ({ default: m.ShoppingListPage })),
);

/**
 * Suspense fallback for a lazy chunk that is still loading. A minimal polite live-region (the
 * Skeleton bar primitive is aria-hidden, so it would announce nothing); each screen renders its own
 * richer loading/skeleton state once its chunk resolves and its data query runs.
 */
const chunkFallback = <div role="status" aria-live="polite" />;

/** Wrap a route element in the shared Suspense boundary so its lazy chunk shows a fallback. */
function withSuspense(node: ReactNode): ReactNode {
  return <Suspense fallback={chunkFallback}>{node}</Suspense>;
}

/**
 * Trip-context layout: mounts the ActiveTripProvider (trip/currency/minorUnits/payerNodes) for the
 * whole /trips/:tripId subtree, then renders the matched child screen via <Outlet/> inside a single
 * Suspense boundary (covers every lazy child screen in the subtree). The real AppShell chrome is
 * composed by each screen (it needs the per-screen `active` nav + page-head), so the layout supplies
 * CONTEXT, not chrome — keeping the active-nav contract per-screen.
 */
function TripLayout() {
  const { tripId } = useParams<{ tripId: string }>();
  // FRESH-FRONTEND-1: the :tripId segment has no numeric route constraint, so a non-numeric
  // deep-link (e.g. /trips/abc/balances) yields NaN — which disables the trip/persons queries and
  // leaves the trip-home screens (Balances / Reports / Settle / History) stuck on a skeleton that
  // never resolves. Redirect a malformed id to the trip list (consistent with the authed catch-all
  // backstop) BEFORE any child mounts with a NaN tripId. (ExpenseDetailPage has its own analogous
  // :expenseId guard; this is the sibling guard for the trip subtree.)
  if (!Number.isFinite(Number(tripId))) {
    return <Navigate to="/trips" replace />;
  }
  return (
    <ActiveTripProvider>
      <Suspense fallback={chunkFallback}>
        <Outlet />
      </Suspense>
    </ActiveTripProvider>
  );
}

/** The route tree, exported for reuse by the routing smoke test (createMemoryRouter). */
export const routes = [
  // ── PUBLIC (shell-free) ─────────────────────────────────────────────────────
  // login ⇄ register: ONE page (AuthPage); the path selects the mode (shell-free).
  // Each public screen is lazy, so it carries its own Suspense boundary (no shared parent layout).
  { path: "/login", element: withSuspense(<AuthPage />) },
  { path: "/register", element: withSuspense(<AuthPage />) },

  // MEMBER-02: the shared invite link. PUBLIC on purpose — a group-chat link is opened by people
  // who have never used the app and are not logged in. Under ProtectedRoute they would be
  // redirected to /login with `replace`, which discards the token from the history entry and
  // silently makes the link a one-shot failure. Here the page itself decides: it previews the
  // invite for anyone, and sends a logged-out visitor through /register?next=/invite/<token>
  // (AuthPage already validates and honours ?next=), so they land back and accept.
  { path: "/invite/:token", element: withSuspense(<InvitePage />) },

  // ── PROTECTED ────────────────────────────────────────────────────────────────
  {
    element: <ProtectedRoute />,
    children: [
      // Root → the trip list.
      { path: "/", element: <Navigate to="/trips" replace /> },

      // Trip list + create (rootless / form-back shells; no active trip context). These two sit
      // OUTSIDE the TripLayout Suspense boundary, so each wraps itself.
      { path: "/trips", element: withSuspense(<TripsPage />) },
      { path: "/trips/new", element: withSuspense(<CreateTripPage />) },

      // Ф4: name, photo, theme and sign-out. Reached from the trip-list header avatar and from
      // trip settings; it deliberately sits outside the trip subtree (see the lazy import above).
      { path: "/profile", element: withSuspense(<ProfilePage />) },

      // Trip-context subtree — ActiveTripProvider wraps every screen here.
      {
        path: "/trips/:tripId",
        element: <TripLayout />,
        children: [
          // /trips/:tripId → balances (the trip home).
          { index: true, element: <Navigate to="balances" replace /> },
          { path: "balances", element: <BalancesPage /> },
          { path: "expenses/new", element: <AddExpensePage /> },
          { path: "expenses/:expenseId", element: <ExpenseDetailPage /> },
          // UX-04: fix a wrong expense in place instead of deleting it and re-entering seven steps.
          { path: "expenses/:expenseId/edit", element: <EditExpensePage /> },
          { path: "history", element: <HistoryPage /> },
          { path: "reports", element: <ReportsPage /> },
          { path: "settle", element: <SettlePage /> },
          // MEMBER-02: roster + "this participant is me" + invite management.
          { path: "members", element: <MembersPage /> },
          // UX-05 / UX-10: the "можно поменять позже в настройках" the create-trip wizard has
          // always promised — rename the trip, add/rename/remove participants, re-point «кто за
          // кого платит», and own the category list.
          { path: "settings", element: <TripSettingsPage /> },
          // Ф5: «Покупки» — the fifth nav destination. `shopping/:listId` is the list itself;
          // a non-numeric id is handled inside the screen (the same guard ExpenseDetailPage has),
          // not by a route constraint, so a bad deep link shows a banner rather than a blank page.
          { path: "shopping", element: <ShoppingListsPage /> },
          { path: "shopping/:listId", element: <ShoppingListPage /> },
        ],
      },

      // Catch-all backstop: any unmatched authed path (a stale link, an unbuilt v1 destination
      // like /account, or a trip-scoped nav item followed with no active trip) redirects to the
      // trip list instead of rendering a blank no-match page.
      { path: "*", element: <Navigate to="/trips" replace /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
