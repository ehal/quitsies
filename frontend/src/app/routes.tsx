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
//     /trips/:tripId/*             → ActiveTripProvider + AppShell layout, with:
//        :tripId (index)           → redirect to balances
//        balances                  → BalancesPage         (the trip home)
//        expenses/new              → AddExpensePage
//        expenses/:expenseId       → ExpenseDetailPage
//        history                   → HistoryPage
//        reports                   → ReportsPage
//        settle                    → SettlePage           (Sheet overlaid on balances)
//
// 05-12 wiring: every wave-5 screen (built in 05-06..05-11) is now imported and mounted in place of
// the wave-5 PLACEHOLDER stubs from 05-05. The whole app is therefore in the module graph — a
// production `npm run build` exercises every screen. The `/trips/:tripId/*` subtree mounts under the
// real ActiveTripProvider layout so each screen's `useActiveTrip()` resolves. The balances edge →
// settle hand-off carries router `state` `{from,to,amt}` (real payer ids + amount string) — the
// SettlePage route lives under the SAME ActiveTripProvider so that state survives the navigation.

import { createBrowserRouter, Navigate, Outlet, useParams } from "react-router-dom";

import { ProtectedRoute } from "./ProtectedRoute";
import { ActiveTripProvider } from "./ActiveTripProvider";

// ── Screens (the real wave-5..7 components — placeholders are gone) ───────────
import { AuthPage } from "../features/auth/AuthPage";
import { TripsPage } from "../features/trips/TripsPage";
import { CreateTripPage } from "../features/create-trip/CreateTripPage";
import { BalancesPage } from "../features/balances/BalancesPage";
import { AddExpensePage } from "../features/add-expense/AddExpensePage";
import { ExpenseDetailPage } from "../features/expense-detail/ExpenseDetailPage";
import { HistoryPage } from "../features/history/HistoryPage";
import { ReportsPage } from "../features/reports/ReportsPage";
import { SettlePage } from "../features/settle/SettlePage";

/**
 * Trip-context layout: mounts the ActiveTripProvider (trip/currency/minorUnits/payerNodes) for the
 * whole /trips/:tripId subtree, then renders the matched child screen via <Outlet/>. The real
 * AppShell chrome is composed by each screen (it needs the per-screen `active` nav + page-head),
 * so the layout supplies CONTEXT, not chrome — keeping the active-nav contract per-screen.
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
      <Outlet />
    </ActiveTripProvider>
  );
}

/** The route tree, exported for reuse by the routing smoke test (createMemoryRouter). */
export const routes = [
  // ── PUBLIC (shell-free) ─────────────────────────────────────────────────────
  // login ⇄ register: ONE page (AuthPage); the path selects the mode (shell-free).
  { path: "/login", element: <AuthPage /> },
  { path: "/register", element: <AuthPage /> },

  // ── PROTECTED ────────────────────────────────────────────────────────────────
  {
    element: <ProtectedRoute />,
    children: [
      // Root → the trip list.
      { path: "/", element: <Navigate to="/trips" replace /> },

      // Trip list + create (rootless / form-back shells; no active trip context).
      { path: "/trips", element: <TripsPage /> },
      { path: "/trips/new", element: <CreateTripPage /> },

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
          { path: "history", element: <HistoryPage /> },
          { path: "reports", element: <ReportsPage /> },
          { path: "settle", element: <SettlePage /> },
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
