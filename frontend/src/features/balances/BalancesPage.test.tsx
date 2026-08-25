// BalancesPage.test.tsx — proves the gold-standard home's load-bearing contracts (RTL + MSW +
// user-event), all against the verbatim Greek-trip fixtures:
//
//   1. Normal: the hero <Money> shows the SERVER `balance` string for the viewer (Женя, +€142.50) —
//      NOT a recomputed value; each wallet cell renders its PAIR (Толя −€118.00 «за себя и Вику»,
//      Тимофей −€24.50) with a word under the amount; each transfer row states its direction and is
//      itself the «Записать оплату» control, navigating to /trips/:id/settle carrying the REAL
//      debtor/creditor payer ids + amount via router state. A screen-level no-recompute guard
//      asserts every on-screen money value is one of the fixture strings (the SPA derived nothing).
//   2. All-settled (`edges: []`): «Все в расчёте» fills the transfers section while the hero and the
//      wallets stay on screen, and no transfer row renders (the readings stay distinct).
//   3. A 500 on balances → a retryable error (the «Повторить» action is offered).
//
// The page reads useActiveTrip() (trip + persons + currency + payerNodes) and useSession() (viewer
// id) — so each render wraps it in SessionProvider + an ActiveTripProvider mounted at the real
// /trips/:tripId/* layout route (both fetch through the shared MSW server). A fresh QueryClient per
// render isolates the cache; the MemoryRouter carries a /trips/:tripId/settle sentinel that echoes
// the navigation router state so the prefill hand-off is observable without a real navigation.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { BalancesPage } from "./BalancesPage";

/** Escape a formatted money string so it can be matched literally inside a RegExp. */
function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A settle-route sentinel that echoes the router state the «Записать оплату» edge hands off. */
function SettleSentinel() {
  const { state } = useLocation();
  return <div data-testid="settle-state">{JSON.stringify(state)}</div>;
}

function renderBalances() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/balances`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="balances" element={<BalancesPage />} />
                    <Route path="settle" element={<SettleSentinel />} />
                  </Routes>
                </ActiveTripProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

/** Every distinct money STRING the Greek balances fixture should put on screen (magnitudes). */
const FIXTURE_MAGNITUDES = ["142", "50", "118", "00", "24", "50", "100", "00", "42", "50", "18", "00"];

describe("BalancesPage — normal", () => {
  it("renders the viewer hero from the SERVER balance string + the per-payer cells (no recompute)", async () => {
    const { container } = renderBalances();

    // The hero reads the viewer's (Женя's) per_payer balance verbatim: +€142.50 (credit sign + glyph).
    const hero = await screen.findByLabelText(/вам должны 142[.,]50/);
    expect(hero).toBeInTheDocument();
    expect(hero).toHaveTextContent("142");
    expect(hero).toHaveTextContent(".50");
    expect(hero.className).toContain("credit");

    // The wallet grid renders all three payer nodes by name (a dependent is never its own cell).
    // Scope to the `.payer-net` grid — names also appear inside the transfer rows below it.
    const payerNet = container.querySelector(".payer-net") as HTMLElement;
    expect(payerNet).toBeTruthy();
    expect(within(payerNet).getByText("Толя")).toBeInTheDocument();
    expect(within(payerNet).getByText("Тимофей")).toBeInTheDocument();
    // The viewer cell is suffixed «· вы».
    expect(within(payerNet).getByText("Женя · вы")).toBeInTheDocument();

    // The people who settle THROUGH a wallet are visible on it — the fix that put Галя and Вика
    // back on the screen that decides what they owe. The name is inflected for the phrase.
    expect(within(payerNet).getByText("за себя и Галю")).toBeInTheDocument();
    expect(within(payerNet).getByText("за себя и Вику")).toBeInTheDocument();
    expect(within(payerNet).getByText("за себя и Юлю")).toBeInTheDocument();

    // Every amount carries a WORD, not just a sign and a colour.
    expect(within(payerNet).getByText("получает")).toBeInTheDocument();
    expect(within(payerNet).getAllByText("отдаёт").length).toBe(2);

    // The reconcile trust line is a static server signal (not a client sum).
    expect(screen.getByText("Сумма позиций сходится в ноль")).toBeInTheDocument();
  });

  it("lists the directed transfers, each row itself the «Записать оплату» control", async () => {
    const { container } = renderBalances();
    await screen.findByLabelText(/вам должны 142/);

    // Three directed transfers, each stating the direction — colorblind-safe, and readable without
    // relying on position alone. The claim keeps both names in the NOMINATIVE and puts an arrow
    // between them, because Russian dative cannot be derived from an arbitrary display name; the
    // direction is spelled out for assistive tech in the row's accessible name.
    const card = container.querySelector(".transfer-card") as HTMLElement;
    expect(card).toBeTruthy();
    const rows = within(card).getAllByRole("button", {
      name: /^Записать оплату: должник .+, получатель .+, .+$/,
    });
    expect(rows.length).toBe(3);

    // The first transfer (Толя → Женя, €100.00) names Толя as debtor and Женя as creditor —
    // AND says how much. `aria-label` on a <button> overrides its contents (accname step 2C) and
    // a button is atomic to a screen reader, so the <Money> inside the row is not spoken at all
    // unless the label carries it: without the amount this screen answers «кто кому должен» out
    // loud and silently drops «и сколько», which is the other half of the product's whole claim.
    expect(rows[0]).toHaveAccessibleName("Записать оплату: должник Толя, получатель Женя, €100.00");
    expect(rows[0]).toHaveTextContent("Толя");
    expect(rows[0]).toHaveTextContent("Женя");

    // Not just the first row, and not a hardcoded string: what is SPOKEN must be what is SHOWN,
    // so each row's accessible name has to end with that row's own visible amount. This is what
    // stops the label drifting from the number once a second currency or a 0-minor-unit trip
    // (JPY) arrives — a spelled-out «€100.00» in the label would be a second formatter.
    for (const row of rows) {
      const shown = row.querySelector(".tr-amt")?.textContent ?? "";
      expect(shown).not.toBe("");
      expect(row).toHaveAccessibleName(new RegExp(`, ${escapeForRegExp(shown)}$`));
    }

    // The instruction is said ONCE under the list, not repeated on every row.
    expect(screen.getByText("Тап по строке — записать оплату")).toBeInTheDocument();
  });

  it("hands the REAL debtor/creditor payer ids + amount to settle via router state", async () => {
    const user = userEvent.setup();
    renderBalances();
    await screen.findByLabelText(/вам должны 142/);

    // Tap the first transfer row (Толя → Женя, €100.00) — the row IS the control.
    const rows = screen.getAllByRole("button", { name: /^Записать оплату: / });
    await user.click(rows[0]);

    // The settle route received the REAL payer ids (NOT slugs) + the server amount string.
    const sentinel = await screen.findByTestId("settle-state");
    const state = JSON.parse(sentinel.textContent || "{}");
    expect(state).toEqual({
      from: greek.PERSON_IDS.tolya, // debtor
      to: greek.PERSON_IDS.zhenya, // creditor
      amt: "100.00",
    });
  });

  it("no on-screen money value differs from the fixture strings (screen-level no-recompute guard)", async () => {
    const { container } = renderBalances();
    await screen.findByLabelText(/вам должны 142/);

    // Collect every rendered `.money` element's visible digits and assert each chunk is a fixture
    // magnitude — i.e. the SPA put no derived/summed number on screen.
    const moneyEls = container.querySelectorAll(".money");
    expect(moneyEls.length).toBeGreaterThan(0);
    for (const el of Array.from(moneyEls)) {
      const digits = (el.textContent || "").match(/\d+/g) ?? [];
      for (const d of digits) {
        expect(FIXTURE_MAGNITUDES).toContain(d);
      }
    }
  });
});

// --------------------------------------------------------------------------- //
// Day one of the trip: a wallet that is not in a single bill yet.               //
// --------------------------------------------------------------------------- //
describe("BalancesPage — a wallet the ledger has not touched yet", () => {
  // `compute_trip_balances` folds ONLY the active ledger, so `per_payer` is keyed by the wallets
  // some expense or settlement actually moved money on. On day one that is a strict SUBSET of the
  // trip's wallets — and a wallet missing from the payload is not a wallet with no answer, it is a
  // wallet whose answer is zero. Dropping it deletes a person from the screen that exists to tell
  // them whether they owe anything.
  const firstNight = {
    per_payer: [
      { payer: greek.PERSON_IDS.tolya, balance: "-30.00" },
      { payer: greek.PERSON_IDS.timofey, balance: "30.00" },
    ],
    edges: [
      { debtor: greek.PERSON_IDS.tolya, creditor: greek.PERSON_IDS.timofey, amount: "30.00" },
    ],
  };

  function serveFirstNight() {
    server.use(http.get("*/api/trips/:id/balances/", () => HttpResponse.json(firstNight)));
  }

  it("keeps that wallet on screen at zero instead of leaving the person out", async () => {
    serveFirstNight();
    const { container } = renderBalances();

    const payerNet = (await waitFor(() => {
      const el = container.querySelector(".payer-net");
      expect(el).toBeTruthy();
      return el;
    })) as HTMLElement;

    // All THREE wallets, not the two the ledger happens to have touched.
    expect(payerNet.querySelectorAll(".pn")).toHaveLength(3);
    const cells = Array.from(payerNet.querySelectorAll(".pn")) as HTMLElement[];
    const zhenya = cells.find((c) => (c.textContent ?? "").includes("Женя")) as HTMLElement;
    expect(zhenya).toBeTruthy();
    // …and the untouched one reads as SETTLED (calm grey + the word), never as a gap or a dash.
    expect(within(zhenya).getByText("в расчёте")).toBeInTheDocument();
    expect((zhenya.querySelector(".money") as HTMLElement).textContent).toContain("0");
    expect((zhenya.querySelector(".money") as HTMLElement).className).not.toContain("debit");
    expect((zhenya.querySelector(".money") as HTMLElement).className).not.toContain("credit");
    // The section caption counts the wallets it actually shows.
    expect(screen.getByText(/^3 кошель/)).toBeInTheDocument();
  });

  it("still answers «Ваш итог» for a viewer who is not in a single bill yet", async () => {
    // The hero is READ from the viewer's per_payer row. When that row does not exist yet the card
    // used to vanish — so the one reader the screen is FOR («должна я или нет?») got no answer at
    // all, and no explanation of the silence either.
    serveFirstNight();
    renderBalances();

    expect(await screen.findByText("Ваш итог · Женя")).toBeInTheDocument();
    expect(screen.getByText("вы в расчёте")).toBeInTheDocument();
    expect(screen.getByLabelText("в расчёте")).toBeInTheDocument();
    // Not the «мы не знаем, кто вы» banner: the viewer IS resolved, they simply owe nothing.
    expect(screen.queryByText("Отметьте, кто вы")).not.toBeInTheDocument();
  });
});

describe("BalancesPage — all-settled", () => {
  it("fills the transfers section with «Все в расчёте» and keeps the wallets on screen", async () => {
    server.use(
      http.get("*/api/trips/:id/balances/", () => HttpResponse.json(greek.balancesAllSettled)),
    );

    const { container } = renderBalances();

    // The celebrated copy renders…
    expect(await screen.findByRole("heading", { name: "Все в расчёте" })).toBeInTheDocument();
    expect(
      screen.getByText("Никто никому не должен — все балансы сведены к нулю."),
    ).toBeInTheDocument();
    // …with NO transfer row (distinct from the normal reading)…
    expect(container.querySelector(".transfer-card")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Записать оплату: / })).not.toBeInTheDocument();
    // …and the wallets stay visible, which is exactly when they are most reassuring to see.
    expect(container.querySelector(".payer-net")).toBeTruthy();
    expect(screen.getByText("Сумма позиций сходится в ноль")).toBeInTheDocument();
  });

  it("names the row of faces under the seal, in a role that may actually carry the name", async () => {
    // The strip carried its sentence as `aria-label` on a bare <div>. ARIA prohibits a name on
    // role `generic`, so the browsers dropped it and the celebration ended in a run of unexplained
    // initials. The chips ARE a list of people; saying so restores the label AND gives each
    // Avatar's own `aria-label` (also on a span) a role that is allowed to keep it.
    server.use(
      http.get("*/api/trips/:id/balances/", () => HttpResponse.json(greek.balancesAllSettled)),
    );

    renderBalances();

    const roster = await screen.findByRole("list", {
      name: "Участники, рассчитавшиеся между собой",
    });
    const faces = within(roster).getAllByRole("listitem");
    expect(faces).toHaveLength(greek.balancesAllSettled.per_payer.length);
    // Each face keeps the person's name as its accessible name - now on a role that carries it.
    expect(within(roster).getByRole("listitem", { name: "Женя" })).toBeInTheDocument();
  });

  it("is a DIFFERENT reading from «nothing recorded yet»", async () => {
    // An empty per_payer means the ledger is empty; a populated one with no edges means it nets
    // out. Collapsing the two would tell a group with unpaid debts that they have none.
    server.use(
      http.get("*/api/trips/:id/balances/", () => HttpResponse.json({ per_payer: [], edges: [] })),
    );

    renderBalances();

    expect(
      await screen.findByRole("heading", { name: "Пока никто никому не должен" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Все в расчёте" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Добавить расход/ })).toBeInTheDocument();
  });

  it("does not claim the trip has never had a bill — it cannot know that", async () => {
    // An empty `per_payer` means the ACTIVE ledger moved no money. It does NOT mean nothing was
    // ever recorded: a bill that was entered and then deleted leaves this payload empty while the
    // row itself sits in История behind «Восстановить», and a €0.00 comped entry with no
    // participants (CC-55 permits exactly that) leaves it empty while Отчёты count the bill. In
    // both cases «Добавьте ПЕРВЫЙ счёт» told the reader something the screen has no way to know,
    // and contradicted the neighbouring screen. The invitation stands; the claim about the past
    // goes.
    server.use(
      http.get("*/api/trips/:id/balances/", () => HttpResponse.json({ per_payer: [], edges: [] })),
    );

    renderBalances();

    expect(
      await screen.findByRole("heading", { name: "Пока никто никому не должен" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/первый счёт/i)).not.toBeInTheDocument();
    expect(
      screen.getByText("Балансы посчитаются сами, как только в поездке появится расход."),
    ).toBeInTheDocument();
    // The way forward is still one tap away — this is a wording fix, not a removed action.
    expect(screen.getByRole("button", { name: /Добавить расход/ })).toBeInTheDocument();
  });
});

describe("BalancesPage — error", () => {
  it("shows a retryable error on a 500", async () => {
    server.use(
      http.get("*/api/trips/:id/balances/", () => new HttpResponse(null, { status: 500 })),
    );

    renderBalances();

    // The retryable reading surfaces with a «Повторить» action (not a forbidden/expired one).
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Не получилось загрузить")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument(),
    );
    // Not the all-settled / normal readings. THIS is the bug the state exists for: a failed
    // balances screen and «все в расчёте» must never be the same picture.
    expect(screen.queryByRole("heading", { name: "Все в расчёте" })).not.toBeInTheDocument();
  });

  it("does not sit on a skeleton forever when the TRIP itself fails to load", async () => {
    // The screens gate their success render on the trip currency, which only the trip query can
    // supply — so a 500 there left balances spinning with no message and no way out.
    server.use(http.get("*/api/trips/:id/", () => new HttpResponse(null, { status: 500 })));

    renderBalances();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Не получилось загрузить")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("re-requests the balances when «Повторить» is pressed", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/trips/:id/balances/", () => {
        calls += 1;
        return calls === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json(greek.balances);
      }),
    );

    const user = userEvent.setup();
    renderBalances();

    await user.click(await screen.findByRole("button", { name: "Повторить" }));

    // The retry is a real refetch: the second response renders the answer.
    expect(await screen.findByText("Кто кому должен")).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("«Повторить» keeps the error on screen and goes busy — never a skeleton (П-02)", async () => {
    // THE REGRESSION. react-query resets a data-less query to status "pending" with a NULL error
    // the instant a refetch starts (query-core `fetchState`), so the screen fell back through the
    // ladder to the LOADING reading — and useDelayedFlag holds the skeleton back 150ms, so the
    // user's own tap replaced the error with a BLANK PAGE first, then a skeleton, for the whole
    // retry cycle. Measured in a browser at ~25 seconds. A blank balances screen reads as «долгов
    // нет», which is the one lie this app must never tell.
    // The gate is a PROPERTY, not a `let`: TypeScript's control-flow analysis cannot see an
    // assignment that happens inside a Promise executor, so a bare `let release = null` narrows to
    // `never` by the time it is called and `--noEmit` fails on it.
    const gate: { release: (() => void) | null } = { release: null };
    let calls = 0;
    server.use(
      http.get("*/api/trips/:id/balances/", async () => {
        calls += 1;
        if (calls >= 2) {
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        }
        return new HttpResponse(null, { status: 500 });
      }),
    );

    const user = userEvent.setup();
    renderBalances();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Не получилось загрузить")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(calls).toBe(2));

    // In flight: the error STAYS, the button is disabled and relabelled, nothing greys out.
    expect(screen.queryByRole("alert")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Повторяем…" })).toBeDisabled();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();

    gate.release?.();
    // A retry that ALSO fails hands the button back rather than stranding it busy.
    await waitFor(() => expect(screen.getByRole("button", { name: "Повторить" })).toBeEnabled());
  });

  it("a 404 on the trip reads as no-access, not as a failed load", async () => {
    // The trip permission raises Http404 rather than 403 so a stranger cannot confirm a trip
    // exists — so /trips/999/balances answered instantly and the screen still spent four attempts
    // and ~25s of backoff before offering «Повторить», a button for an answer that cannot change.
    server.use(
      http.get("*/api/trips/:id/", () =>
        HttpResponse.json({ detail: "trip not found" }, { status: 404 }),
      ),
    );

    renderBalances();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("У вас нет доступа к этой поездке")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "К списку поездок" })).toBeInTheDocument();
    // The half that is the actual bug: no transient-failure reading, no retry affordance.
    expect(screen.queryByText("Не получилось загрузить")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
  });
});
