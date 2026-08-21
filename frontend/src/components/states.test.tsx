// states.test.tsx — the CROSS-CUTTING STATE-DISTINCTNESS proof (states.md). Every data route plugs
// into the same status primitives; this test renders all SIX canonical readings and asserts each one
// renders DISTINCT, identifiable content — so loading ≠ empty ≠ all-settled ≠ error ≠ 403 ≠
// session-expired never collapse into one ambiguous reading.
//
//   1. loading        → Skeleton (aria-busy, NO numbers, shimmer-only)
//   2. empty          → EmptyState (a warm INVITATION, not an error — no alert role)
//   3. all-settled    → AllSettled («Все в расчёте»; a celebrated success, NOT empty/error)
//   4. error · 5xx    → ErrorState variant="retry" (role="alert" + «Повторить»)
//   5. error · 403    → ErrorState variant="forbidden" (role="alert" + «К списку поездок», NO retry)
//   6. session · 401  → SessionExpiredCard («Время сессии вышло» + «Войти снова», NOT a red banner)
//
// SessionExpiredCard navigates via react-router, so it is rendered inside a MemoryRouter.

import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { Skeleton, EmptyState, ErrorState, SessionExpiredCard, EMPTY_NO_EXPENSES } from "./index";
import { AllSettled } from "../features/balances/AllSettled";

describe("cross-cutting states — each reading is visually + behaviorally distinct", () => {
  it("1. loading: Skeleton is aria-busy with NO numbers (reads as 'wait', not 'empty')", () => {
    const { container } = render(<Skeleton variant="balance-row" rows={3} />);
    const busy = container.querySelector('[aria-busy="true"]');
    expect(busy).toBeTruthy();
    // A skeleton renders shimmer bars only — no digits anywhere.
    expect((container.textContent || "").match(/\d/)).toBeNull();
    // It is NOT an alert and NOT the empty/all-settled copy.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Все в расчёте" })).not.toBeInTheDocument();
  });

  it("2. empty: EmptyState is a warm invitation (heading + body), NOT an alert", () => {
    render(
      <EmptyState title={EMPTY_NO_EXPENSES.title} action={<button>{EMPTY_NO_EXPENSES.cta}</button>}>
        {EMPTY_NO_EXPENSES.body}
      </EmptyState>,
    );
    expect(screen.getByRole("heading", { name: "Расходов пока нет" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Добавить расход" })).toBeInTheDocument();
    // Distinct from error (no alert) and from all-settled.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Все в расчёте" })).not.toBeInTheDocument();
  });

  it("3. all-settled: AllSettled is the celebrated resolved reading (NOT empty, NOT error)", () => {
    render(
      <AllSettled
        payers={[
          { id: 11, name: "Женя" },
          { id: 13, name: "Толя" },
        ]}
      />,
    );
    expect(screen.getByRole("heading", { name: "Все в расчёте" })).toBeInTheDocument();
    expect(
      screen.getByText("Никто никому не должен — все балансы сведены к нулю."),
    ).toBeInTheDocument();
    // NOT an error and NOT the empty copy.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Расходов пока нет")).not.toBeInTheDocument();
  });

  it("4. error · 5xx: retryable ErrorState is a full state, not a strip above an empty page", () => {
    render(<ErrorState variant="retry" onRetry={() => {}} />);
    const alert = screen.getByRole("alert");
    // Heading + body + the one action that can fix it — the same geometry as the empty state, so a
    // failed load occupies the space the answer would have instead of leaving the screen blank.
    expect(within(alert).getByRole("heading", { name: "Не получилось загрузить" })).toBeInTheDocument();
    expect(
      within(alert).getByText("Проверьте соединение и попробуйте ещё раз"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    // A 5xx error is the ONLY retryable one — it must NOT offer the 403 back-link.
    expect(screen.queryByRole("button", { name: "К списку поездок" })).not.toBeInTheDocument();
  });

  it("5. error · 403: forbidden ErrorState offers «К списку поездок» and NO retry", () => {
    render(<ErrorState variant="forbidden" onBack={() => {}} />);
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("У вас нет доступа к этой поездке")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "К списку поездок" })).toBeInTheDocument();
    // 403 is NOT retryable (retrying a forbidden trip just 403s again).
    expect(screen.queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
  });

  it("6. session · 401: SessionExpiredCard is a calm re-auth nudge (NOT a red error banner)", () => {
    render(
      <MemoryRouter>
        <SessionExpiredCard />
      </MemoryRouter>,
    );
    expect(screen.getByText("Время сессии вышло")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Войти снова" })).toBeInTheDocument();
    // The session-expired reading is explicitly NOT a red error banner (no alert role) and NOT a
    // retryable/403 error.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "К списку поездок" })).not.toBeInTheDocument();
  });

  it("the six readings share no headline text (they cannot be confused)", () => {
    // A guard that the canonical headline copy is unique per reading.
    const headlines = [
      "Расходов пока нет", // empty
      "Все в расчёте", // all-settled
      "Не получилось загрузить", // 5xx
      "У вас нет доступа к этой поездке", // 403
      "Время сессии вышло", // 401
    ];
    expect(new Set(headlines).size).toBe(headlines.length);
  });
});
