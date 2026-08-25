// AuthPage.test.tsx — proves the load-bearing auth contracts (RTL + MSW + user-event):
//
//   1. Login happy path: fill email+password, submit, MSW 200 → navigates to /trips (the sentinel
//      /trips route renders).
//   2. Login 400: MSW returns 400 on /auth/login/ → the inline «Неверный email или пароль» Banner
//      renders and NO navigation occurs (still on the login form; /trips sentinel absent). The
//      refresh interceptor is NEVER triggered (Pitfall 2) — proven structurally by the inline
//      banner + no redirect.
//   3. Register: a password1 !== password2 mismatch shows a field error (no request fired); a valid
//      submit sends EXACTLY {email,password1,password2} with NO `name` key (asserted by capturing
//      the request body in an MSW handler).
//
// AuthPage uses router hooks (useLocation/useNavigate/useSearchParams) + useQueryClient, so each
// render mounts a MemoryRouter with /login, /register and a /trips sentinel, inside a fresh
// QueryClientProvider. The shared MSW server's /auth/* handlers are overridden per case.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { AuthPage } from "./AuthPage";

function renderAuth(initialPath = "/login") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/login" element={<AuthPage />} />
          <Route path="/register" element={<AuthPage />} />
          <Route path="/trips" element={<div>TRIPS HOME</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("AuthPage — login", () => {
  it("submits {email,password} and navigates to /trips on a 200", async () => {
    const user = userEvent.setup();
    server.use(http.post("*/api/auth/login/", () => HttpResponse.json(greek.jwt)));

    renderAuth("/login");

    await user.type(screen.getByLabelText("Почта"), "REDACTED-EMAIL");
    await user.type(screen.getByLabelText("Пароль"), "opensesame");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    // Success → cleared cache + navigate to /trips (the sentinel renders).
    expect(await screen.findByText("TRIPS HOME")).toBeInTheDocument();
  });

  it("shows the inline invalid-credentials banner on a 400 and does NOT redirect", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/auth/login/", () =>
        HttpResponse.json({ non_field_errors: ["Unable to log in with provided credentials."] }, { status: 400 }),
      ),
    );

    renderAuth("/login");

    await user.type(screen.getByLabelText("Почта"), "REDACTED-EMAIL");
    await user.type(screen.getByLabelText("Пароль"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    // Inline banner appears…
    expect(await screen.findByText("Неверный email или пароль")).toBeInTheDocument();
    // …and we did NOT navigate (the /trips sentinel never rendered).
    expect(screen.queryByText("TRIPS HOME")).not.toBeInTheDocument();
    // The error Banner is announced (role="alert").
    expect(screen.getByRole("alert")).toHaveTextContent("Неверный email или пароль");
  });
});

describe("AuthPage — the previous user's leftovers", () => {
  // The other half of the sign-out wipe. A session can end without ever reaching the sign-out
  // handler — the refresh cookie expires, or the tab is killed mid-flush — and what is left in
  // localStorage is not passive: a pending shopping tick is re-applied to the list the next
  // session opens and SENT under the next session's cookies, so the ledger records a tap by
  // someone who never made it. Sign-in is the moment the device provably changes hands.

  it("clears the previous user's queue and draft before entering the app", async () => {
    const user = userEvent.setup();
    server.use(http.post("*/api/auth/login/", () => HttpResponse.json(greek.jwt)));

    localStorage.setItem("quitsies.shopping.queue.7", JSON.stringify([{ itemId: 1 }]));
    localStorage.setItem("quitsies.expense-draft.v1.4", JSON.stringify({ total: "240.00" }));
    // The theme belongs to the PHONE, not to the account — it must survive the handover.
    localStorage.setItem("quitsies.theme", "dark");

    renderAuth("/login");
    await user.type(screen.getByLabelText("Почта"), "galya@example.com");
    await user.type(screen.getByLabelText("Пароль"), "opensesame");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByText("TRIPS HOME")).toBeInTheDocument();
    expect(localStorage.getItem("quitsies.shopping.queue.7")).toBeNull();
    expect(localStorage.getItem("quitsies.expense-draft.v1.4")).toBeNull();
    expect(localStorage.getItem("quitsies.theme")).toBe("dark");
  });

  it("clears them on a fresh REGISTRATION too", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/auth/registration/", () => HttpResponse.json(greek.jwt, { status: 201 })),
    );

    localStorage.setItem("quitsies.shopping.queue.7", JSON.stringify([{ itemId: 1 }]));

    renderAuth("/register");
    await user.type(screen.getByLabelText("Почта"), "kostya@example.com");
    await user.type(screen.getByLabelText("Пароль"), "opensesame");
    await user.type(screen.getByLabelText("Повторите пароль"), "opensesame");
    await user.click(screen.getByRole("button", { name: "Создать аккаунт" }));

    expect(await screen.findByText("TRIPS HOME")).toBeInTheDocument();
    expect(localStorage.getItem("quitsies.shopping.queue.7")).toBeNull();
  });
});

describe("AuthPage — register", () => {
  it("shows a field error when password1 !== password2 (no request fired)", async () => {
    const user = userEvent.setup();
    let registrationCalls = 0;
    server.use(
      http.post("*/api/auth/registration/", () => {
        registrationCalls += 1;
        return HttpResponse.json(greek.jwt, { status: 201 });
      }),
    );

    renderAuth("/register");

    await user.type(screen.getByLabelText("Почта"), "new@example.com");
    await user.type(screen.getByLabelText("Пароль"), "secret-one");
    await user.type(screen.getByLabelText("Повторите пароль"), "secret-two");
    await user.click(screen.getByRole("button", { name: "Создать аккаунт" }));

    // The mismatch is a client-side (zod refine) field error on password2 → no network call.
    expect(await screen.findByText("Пароли не совпадают")).toBeInTheDocument();
    expect(registrationCalls).toBe(0);
  });

  it("submits EXACTLY {email,password1,password2} with NO name key", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/auth/registration/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.jwt, { status: 201 });
      }),
    );

    renderAuth("/register");

    await user.type(screen.getByLabelText("Почта"), "new@example.com");
    await user.type(screen.getByLabelText("Пароль"), "matching-pass");
    await user.type(screen.getByLabelText("Повторите пароль"), "matching-pass");
    await user.click(screen.getByRole("button", { name: "Создать аккаунт" }));

    // On success it navigates to /trips…
    expect(await screen.findByText("TRIPS HOME")).toBeInTheDocument();

    // …and the body is EXACTLY the three allauth fields — no `name`, no extras.
    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as Record<string, unknown>;
    expect(body).toEqual({
      email: "new@example.com",
      password1: "matching-pass",
      password2: "matching-pass",
    });
    expect(body).not.toHaveProperty("name");
  });

  it("names the wait on a 429 instead of inviting another doomed attempt", async () => {
    // The login bucket is per-IP and a group signs in from one café NAT, so the person refused
    // here has very likely typed everything correctly. «Неверный email или пароль» would be a lie
    // and «попробуйте ещё раз» would send them hammering the wall.
    server.use(
      http.post("*/api/auth/login/", () =>
        HttpResponse.json({ detail: "Request was throttled." }, { status: 429 }),
      ),
    );

    const user = userEvent.setup();
    renderAuth("/login");

    await user.type(screen.getByLabelText("Почта"), "REDACTED-EMAIL");
    await user.type(screen.getByLabelText("Пароль"), "opensesame");
    await user.click(screen.getByRole("button", { name: /Войти/ }));

    expect(await screen.findByText(/Слишком много попыток входа/)).toBeInTheDocument();
    expect(screen.queryByText("Неверный email или пароль")).not.toBeInTheDocument();
    expect(screen.queryByText(/Что-то пошло не так/)).not.toBeInTheDocument();
  });

});
