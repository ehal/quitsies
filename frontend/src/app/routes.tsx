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
//        balances                  → BalancesPage
//        expenses/new              → AddExpensePage
//        expenses/:expenseId       → ExpenseDetailPage
//        history                   → HistoryPage
//        reports                   → ReportsPage
//        settle                    → SettlePage
//
// Screens not yet built (waves 5-7) are referenced as lightweight PLACEHOLDER elements (a <div/>
// stub) so the table typechecks and the IA is reachable now; later plans replace each stub with
// the real screen. The AuthPage placeholder is replaced by the real shell-free AuthPage in this
// plan's auth task. The TripLayout (ActiveTripProvider + AppShell) is the real shell; only the
// screen leaves under it are stubs.

import { createBrowserRouter, Navigate, Outlet } from "react-router-dom";

import { ProtectedRoute } from "./ProtectedRoute";
import { ActiveTripProvider } from "./ActiveTripProvider";

// ── Placeholder screen elements ──────────────────────────────────────────────
// One <div/> stub per not-yet-built screen, tagged by a data-screen attribute so a smoke test /
// later replacement can find it. These typecheck the table without importing screens that do not
// exist yet (waves 5-7). DO NOT add real screen imports here ahead of their plan.
function Placeholder({ screen }: { screen: string }) {
  return <div data-screen={screen} />;
}

/**
 * Trip-context layout: mounts the ActiveTripProvider (trip/currency/minorUnits/payerNodes) for the
 * whole /trips/:tripId subtree, then renders the matched child screen via <Outlet/>. The real
 * AppShell chrome is composed by each screen (it needs the per-screen `active` nav + page-head),
 * so the layout supplies CONTEXT, not chrome — keeping the active-nav contract per-screen.
 */
function TripLayout() {
  return (
    <ActiveTripProvider>
      <Outlet />
    </ActiveTripProvider>
  );
}

export const router = createBrowserRouter([
  // ── PUBLIC (shell-free) ─────────────────────────────────────────────────────
  // login ⇄ register: one page, the path selects the mode. Replaced by the real AuthPage below.
  { path: "/login", element: <Placeholder screen="auth-login" /> },
  { path: "/register", element: <Placeholder screen="auth-register" /> },

  // ── PROTECTED ────────────────────────────────────────────────────────────────
  {
    element: <ProtectedRoute />,
    children: [
      // Root → the trip list.
      { path: "/", element: <Navigate to="/trips" replace /> },

      // Trip list + create (rootless / form-back shells; no active trip context).
      { path: "/trips", element: <Placeholder screen="trips" /> },
      { path: "/trips/new", element: <Placeholder screen="create-trip" /> },

      // Trip-context subtree — ActiveTripProvider wraps every screen here.
      {
        path: "/trips/:tripId",
        element: <TripLayout />,
        children: [
          // /trips/:tripId → balances (the trip home).
          { index: true, element: <Navigate to="balances" replace /> },
          { path: "balances", element: <Placeholder screen="balances" /> },
          { path: "expenses/new", element: <Placeholder screen="add-expense" /> },
          { path: "expenses/:expenseId", element: <Placeholder screen="expense-detail" /> },
          { path: "history", element: <Placeholder screen="history" /> },
          { path: "reports", element: <Placeholder screen="reports" /> },
          { path: "settle", element: <Placeholder screen="settle" /> },
        ],
      },
    ],
  },
]);
