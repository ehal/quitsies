// ExpenseDetailPage.test.tsx — the expense card's load-bearing contracts (HIST-02 + R07), RTL + MSW
// + user-event, against the verbatim Greek-trip FULL-shape fixture (greek.tavernaDetail):
//
//   1. The split story: «Общее» and «Алкоголь» sentences carry the SERVER component totals and the
//      SERVER per-head nominals; the per-person list carries the server shares and marks the
//      drinkers with a word; «Между плательщиками» carries the roll-up. A screen-level
//      no-recompute guard asserts every on-screen money chunk is a fixture magnitude.
//   2. Nothing is said twice: a named bill leads with its name and the meta line adds the
//      category; an unnamed bill leads with the category and the meta line does not repeat it.
//   3. A layer with nothing in it produces no sentence (the dry bill has no «Алкоголь» line).
//   4. €0.00 comped: a calm card, not an error/empty reading.
//   5. Soft-deleted: struck-through with Restore instead of Delete; restoring invalidates the
//      server-owned views (we never recompute).
//   6. Bare-row degradation: empty breakdown lists render placeholders, never a fabricated share.
//
// The page reads useActiveTrip() (trip + persons + currency) + useSession(), so each render wraps
// it in SessionProvider + an ActiveTripProvider mounted at the real /trips/:tripId/* layout route
// (both fetch through the shared MSW server). A fresh QueryClient per render isolates the cache;
// we spy on invalidateQueries to assert the post-restore invalidation.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { ExpenseDetailPage } from "./ExpenseDetailPage";

function renderDetail(expenseId: number = greek.EXPENSE_IDS.taverna) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/expenses/${expenseId}`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="expenses/:expenseId" element={<ExpenseDetailPage />} />
                  </Routes>
                </ActiveTripProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
  return { ...utils, invalidateSpy };
}

/**
 * Every distinct money MAGNITUDE the full-shape Taverna fixture should put on screen: per_individual
 * 31.07/31.06, per_payer_charge 62.14/62.12, per_payer_balance 124.26/62.14/62.12, total 186.40, the
 * components 132.40/54.00, the per-head nominals 22.07/13.50, and Женя's fronted 186.40.
 *
 * Every one is a SERVER string. The screen-level guard asserts no rendered money chunk falls OUTSIDE
 * this set — including the per-head figures, which are exactly the numbers a browser would have been
 * tempted to divide out for itself.
 */
const TAVERNA_MAGNITUDES = [
  "31", "07", "06", // per_individual
  "62", "14", "12", // per_payer_charge / balance
  "124", "26", // Женя's signed balance
  "186", "40", // total + Женя's fronted payment
  "132", "54", "00", // food_component 132.40 + alcohol_component 54.00
  "22", "13", "50", // food_per_eater 22.07 + alcohol_per_drinker 13.50 (engine nominals)
];

describe("ExpenseDetailPage — «Как разделили»", () => {
  it("tells the split as sentences carrying the SERVER totals and per-head nominals", async () => {
    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const story = container.querySelector(".split-story") as HTMLElement;
    expect(story).toBeTruthy();
    const text = (story.textContent ?? "").replace(/\s+/g, " ");

    // The shared line: the component total, the collective numeral, and the ENGINE's per-head
    // nominal — 132.40 over six eaters distributes to 22.07 ×4 + 22.06 ×2, and 22.07 is the
    // reading nobody exceeds. The browser did not divide anything to get it.
    expect(text).toContain("Общее");
    expect(text).toContain("132");
    expect(text).toContain("на шестерых");
    expect(text).toContain("22");
    expect(text).toContain("с человека");

    // The alcohol line names the drinkers when there are few enough for names to be useful.
    expect(text).toContain("Алкоголь");
    expect(text).toContain("54");
    expect(text).toContain("на пившего");
  });

  it("closes with an equation of the SERVER's components, not a client sum", async () => {
    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const sum = container.querySelector(".split-sum") as HTMLElement;
    expect(sum).toBeTruthy();
    const text = (sum.textContent ?? "").replace(/\s+/g, " ");
    // 132.40 + 54.00 = 186.40 — every figure server-sent, the "+" and "=" are punctuation.
    expect(text).toContain("132");
    expect(text).toContain("54");
    expect(text).toContain("186");
    expect(text).toContain("— сходится с чеком");
  });

  it("lists each person's server share and marks the drinkers with a word", async () => {
    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const sharesTable = container.querySelector(".shares") as HTMLElement;
    expect(sharesTable).toBeTruthy();
    expect(within(sharesTable).getByText("Женя")).toBeInTheDocument();
    const tableText = (sharesTable.textContent ?? "").replace(/\s+/g, " ");
    expect(tableText).toMatch(/31/);
    expect(tableText).toMatch(/\.07/);
    expect(tableText).toMatch(/\.06/);

    // Four people drank on this bill — said on their own row, not in a second «Кто пил» table.
    expect(within(sharesTable).getAllByText("пил")).toHaveLength(4);
    expect(screen.queryByText("Кто пил")).not.toBeInTheDocument();
    expect(screen.queryByText("Кто ел")).not.toBeInTheDocument();
  });

  it("renders «Между плательщиками» with the pair, what they fronted, and the position in words", async () => {
    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Между плательщиками" });

    const rollup = container.querySelector(".rollup") as HTMLElement;
    expect(rollup).toBeTruthy();
    const rollupText = (rollup.textContent ?? "").replace(/\s+/g, " ");

    // The wallet is named as the pair it settles for.
    expect(rollupText).toContain("Женя и Галя");
    expect(rollupText).toContain("Толя и Вика");
    // Its charge, and whether it fronted anything.
    expect(rollupText).toContain("доля");
    expect(rollupText).toContain("заплатил");
    expect(rollupText).toContain("не платил");
    // The position said in words, not by sign and colour alone.
    expect(within(rollup).getByText("получает")).toBeInTheDocument();
    expect(within(rollup).getAllByText("отдаёт")).toHaveLength(2);
    expect(rollupText).toMatch(/124/); // Женя's +124.26
  });

  it("puts no on-screen money value outside the fixture magnitudes (no-recompute guard)", async () => {
    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const moneyEls = container.querySelectorAll(".money");
    expect(moneyEls.length).toBeGreaterThan(0);
    for (const el of Array.from(moneyEls)) {
      const digits = (el.textContent ?? "").match(/\d+/g) ?? [];
      for (const d of digits) {
        expect(TAVERNA_MAGNITUDES).toContain(d);
      }
    }
  });

  it("does not tell an «Алкоголь» sentence for a bill nobody drank on", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          // A dry bill: everyone ate, nobody drank, and the server quotes no per-drinker price.
          participations: greek.tavernaDetail.participations.map((p) => ({ ...p, drank: false })),
          breakdown: {
            ...greek.tavernaDetail.breakdown,
            alcohol_component: "0.00",
            alcohol_per_drinker: null,
            food_component: "186.40",
            food_per_eater: "31.07",
          },
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const story = (container.querySelector(".split-story")?.textContent ?? "").replace(/\s+/g, " ");
    expect(story).toContain("Общее");
    // Not a sentence reading «Алкоголь €0.00» — the layer simply is not spoken of.
    expect(story).not.toContain("Алкоголь");
    // And with only one layer there is no equation to state.
    expect(container.querySelector(".split-sum")).toBeNull();
  });

  it("tells an «Отдельно» line when the bill carries a personal line item", async () => {
    // Ф2 owns the field; the card reads it defensively and renders the sentence when it is there.
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          breakdown: {
            ...greek.tavernaDetail.breakdown,
            food_component: "108.00",
            personal_component: "24.40",
            food_per_eater: "21.60",
          },
          personal_items: [{ person: greek.PERSON_IDS.yulya, amount: "24.40" }],
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const story = (container.querySelector(".split-story")?.textContent ?? "").replace(/\s+/g, " ");
    expect(story).toContain("Отдельно");
    expect(story).toContain("Юля");
    expect(story).toContain("24");
    // With a component to account for it, the equation states the server's decomposition.
    const sum = (container.querySelector(".split-sum")?.textContent ?? "").replace(/\s+/g, " ");
    expect(sum).toContain("108");
    expect(sum).toContain("24");
    expect(sum).toContain("54");
    expect(sum).toContain("186");
  });

  it("shows the «Отдельно» line but NO equation when the server did not decompose the bill", async () => {
    // Today's backend defines food_component as `total − alcohol`, personal items INCLUDED. If the
    // card added a rendered «Отдельно €24.40» on top of it, «132.40 + 24.40 + 54.00 = 186.40» would
    // print under the words «сходится с чеком» with a left side of 210.80. The row is still worth
    // showing; the claim is not one we can back, so it is not made.
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          personal_items: [{ person: greek.PERSON_IDS.yulya, amount: "24.40" }],
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const story = (container.querySelector(".split-story")?.textContent ?? "").replace(/\s+/g, " ");
    expect(story).toContain("Отдельно");
    expect(container.querySelector(".split-sum")).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// The header: nothing is said twice                                            //
// --------------------------------------------------------------------------- //
describe("ExpenseDetailPage — the header", () => {
  it("names one person per payer, however many payment rows they left", async () => {
    // The engine aggregates repeat payments from one person (CC-63 — «two card taps»), so a
    // one-to-one map over the rows rendered «платили Женя и Женя».
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          payments: [
            { payer: greek.PERSON_IDS.zhenya, amount: "100.00" },
            { payer: greek.PERSON_IDS.zhenya, amount: "86.40" },
          ],
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const meta = (container.querySelector(".head-meta") as HTMLElement).textContent ?? "";
    expect(meta).toContain("платил Женя");
    expect(meta).not.toContain("Женя и Женя");
  });


  it("leads with the bill's own name and lets the meta line carry the category", async () => {
    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const heading = container.querySelector(".detail-head .ttl") as HTMLElement;
    expect(heading.textContent).toBe("Ужин в таверне");

    const meta = (container.querySelector(".head-meta") as HTMLElement).textContent ?? "";
    expect(meta).toContain("Еда");
    expect(meta).toContain("2 мая");
    expect(meta).toContain("платил Женя");
    // The human date appears exactly once, and never in its raw wire form.
    expect(screen.getAllByText(/2 мая/)).toHaveLength(1);
    expect(document.body.textContent ?? "").not.toContain("2026-05-02");
  });

  it("leads an unnamed bill with its category, and does not repeat it below", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          expense: { ...greek.tavernaDetail.expense, title: "" },
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const heading = container.querySelector(".detail-head .ttl") as HTMLElement;
    expect(heading.textContent).toBe("Еда");
    const meta = (container.querySelector(".head-meta") as HTMLElement).textContent ?? "";
    expect(meta).not.toContain("Еда");
    expect(meta).toContain("2 мая");
  });

  it("names the wallet a dependent paid through, because the money and the person differ", async () => {
    // Галя settles through Женя. «платил Галя» alone would make the roll-up below look like it
    // credited the wrong person.
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          payments: [{ payer: greek.PERSON_IDS.galya, amount: "186.40" }],
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const meta = (container.querySelector(".head-meta") as HTMLElement).textContent ?? "";
    expect(meta).toContain("платил Галя (через Женю)");
  });
});

describe("ExpenseDetailPage — €0.00 comped", () => {
  it("renders a calm card for a €0.00 expense (not an error / empty reading)", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          expense: {
            id: greek.EXPENSE_IDS.freeTour,
            trip: greek.TRIP_ID,
            category: greek.CATEGORY_IDS.excursion,
            title: "",
            date: "2026-05-01",
            total: "0.00",
            status: "active",
          },
          breakdown: {
            per_individual: [],
            per_payer_charge: [],
            per_payer_balance: [],
            food_component: "0.00",
            alcohol_component: "0.00",
            food_per_eater: null,
            alcohol_per_drinker: null,
          },
          participations: [],
          payments: [],
          alcohol_lines: [],
          receipt: null,
          balances: greek.balancesAllSettled,
        }),
      ),
    );

    const { container } = renderDetail(greek.EXPENSE_IDS.freeTour);

    await waitFor(() => {
      const moneys = container.querySelectorAll(".money");
      const hasZero = Array.from(moneys).some((m) => /0[.,]00/.test(m.textContent ?? ""));
      expect(hasZero).toBe(true);
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Что-то пошло не так")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Удалить расход" })).toBeInTheDocument();
    // Nothing to split and nobody to split it between: no sentences, and no empty headings either.
    expect(container.querySelector(".split-story")).toBeNull();
  });
});

describe("ExpenseDetailPage — soft-deleted", () => {
  it("renders struck-through with a Restore control (NOT Delete) and restores → invalidates", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          expense: { ...greek.tavernaDetail.expense, status: "disabled" },
        }),
      ),
      http.post("*/api/expenses/:id/restore/", () =>
        HttpResponse.json(
          {
            id: greek.EXPENSE_IDS.taverna,
            trip: greek.TRIP_ID,
            category: greek.CATEGORY_IDS.food,
            date: "2026-05-02",
            total: "186.40",
            status: "active",
            created_by: 42,
            created_at: "2026-05-02T20:15:00Z",
          },
          { status: 200 },
        ),
      ),
    );

    const { container, invalidateSpy } = renderDetail();

    expect(await screen.findAllByText("Расход скрыт")).not.toHaveLength(0);
    const head = container.querySelector(".detail-head") as HTMLElement;
    expect(head.className).toContain("disabled");
    expect(screen.queryByRole("button", { name: "Удалить расход" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Восстановить расход" }));

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["balances", greek.TRIP_ID] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["history", greek.TRIP_ID] });
    });
    expect(await screen.findByText("Расход восстановлен")).toBeInTheDocument();
  });
});

describe("ExpenseDetailPage — empty-breakdown graceful degradation", () => {
  it("renders placeholders (never a fabricated share) when the breakdown lists are empty", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          expense: greek.tavernaDetail.expense,
          breakdown: {
            per_individual: [],
            per_payer_charge: [],
            per_payer_balance: [],
            food_component: "0.00",
            alcohol_component: "0.00",
          },
          participations: [],
          payments: [],
          alcohol_lines: [],
          receipt: null,
          balances: greek.balances,
        }),
      ),
    );

    const { container } = renderDetail();

    expect(await screen.findByRole("heading", { name: "Как разделили" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Между плательщиками" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Удалить расход" })).toBeInTheDocument();
    // No share rows were fabricated.
    expect(container.querySelector(".shares")).toBeNull();
  });
});

describe("ExpenseDetailPage — the wallet that paid", () => {
  it("credits the payment to the WALLET, not to whoever handed over the cash", async () => {
    // Галя settles through Женя and fronts the whole bill. `payments` is keyed by Галя (the
    // person), every roll-up row is keyed by Женя (the wallet) — read together they made the card
    // print «не платил» on the left of a row whose right side says «получает».
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          payments: [{ payer: greek.PERSON_IDS.galya, amount: "186.40" }],
          breakdown: {
            ...greek.tavernaDetail.breakdown,
            // The engine resolves the payment onto Женя's wallet before netting; so does this.
            per_payer_paid: [{ payer: greek.PERSON_IDS.zhenya, amount: "186.40" }],
          },
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Между плательщиками" });

    const rollup = container.querySelector(".rollup") as HTMLElement;
    const zhenyaRow = Array.from(rollup.querySelectorAll(".ru-row")).find((r) =>
      r.textContent?.includes("Женя и Галя"),
    ) as HTMLElement;
    const text = (zhenyaRow.textContent ?? "").replace(/\s+/g, " ");

    expect(text).toContain("заплатил");
    expect(text).not.toContain("не платил");
    expect(text).toContain("186");
    // …and the header still names the human who actually handed the money over.
    expect((container.querySelector(".head-meta") as HTMLElement).textContent).toContain(
      "платил Галя (через Женю)",
    );
  });
});

describe("ExpenseDetailPage — a duplicated participation row", () => {
  it("counts DISTINCT people in the sentence, matching what the engine divided by", async () => {
    // Nothing stops the same person arriving twice (no unique constraint on (expense, person)).
    // The server-side per-head nominal was fixed to divide by a set; the sentence's «на двоих»
    // and the alcohol name list are built client-side and had to follow.
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          participations: [
            { person: greek.PERSON_IDS.zhenya, ate: true, drank: true },
            { person: greek.PERSON_IDS.zhenya, ate: true, drank: true },
            { person: greek.PERSON_IDS.galya, ate: true, drank: false },
          ],
          breakdown: {
            ...greek.tavernaDetail.breakdown,
            food_component: "132.40",
            food_per_eater: "66.20",
            alcohol_component: "54.00",
            alcohol_per_drinker: "54.00",
          },
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const story = (container.querySelector(".split-story")?.textContent ?? "").replace(/\s+/g, " ");
    // Two distinct eaters, not three rows…
    expect(story).toContain("на двоих");
    // …and one drinker named once, not «Женя и Женя».
    expect(story).not.toContain("Женя и Женя");
  });
});

describe("ExpenseDetailPage — a wallet the server said nothing about", () => {
  it("omits the payment clause entirely when the server sent no per_payer_paid", async () => {
    // Deploy skew: a new bundle against a server that has the components but not per_payer_paid.
    // Collapsing the absent list to an empty one would print «не платил» on EVERY wallet — the
    // same self-contradiction beside «получает» that reading the person-keyed rows produced.
    const { per_payer_paid: _dropped, ...breakdownWithoutPaid } = greek.tavernaDetail.breakdown;
    void _dropped;
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({ ...greek.tavernaDetail, breakdown: breakdownWithoutPaid }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Между плательщиками" });

    const rollup = (container.querySelector(".rollup") as HTMLElement).textContent ?? "";
    expect(rollup).toContain("доля");
    expect(rollup).not.toContain("не платил");
    expect(rollup).not.toContain("заплатил");
  });

  it("lists a wallet that paid but consumed nothing — «одна строка на кошелёк» means every one", async () => {
    // CC-18 / CC-61: someone can front a meal they did not eat. Iterating the charge list alone
    // dropped them, so the person who paid the bill was missing from the roll-up and the balances
    // left on screen visibly stopped netting to zero.
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          breakdown: {
            ...greek.tavernaDetail.breakdown,
            per_individual: [{ person: greek.PERSON_IDS.tolya, amount: "186.40" }],
            per_payer_charge: [{ payer: greek.PERSON_IDS.tolya, amount: "186.40" }],
            per_payer_balance: [
              { payer: greek.PERSON_IDS.zhenya, amount: "186.40" },
              { payer: greek.PERSON_IDS.tolya, amount: "-186.40" },
            ],
            per_payer_paid: [{ payer: greek.PERSON_IDS.zhenya, amount: "186.40" }],
          },
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Между плательщиками" });

    const rows = Array.from(
      (container.querySelector(".rollup") as HTMLElement).querySelectorAll(".ru-row"),
    );
    expect(rows).toHaveLength(2);
    const zhenya = rows.find((r) => r.textContent?.includes("Женя и Галя")) as HTMLElement;
    const text = (zhenya.textContent ?? "").replace(/\s+/g, " ");
    // No charge to report, so the clause is silent rather than asserting something about the
    // trip that is really a fact about the payload — but the payment and the credit are there.
    expect(text).not.toContain("доля");
    expect(text).toContain("заплатил");
    expect(text).toContain("получает");
  });
});

describe("ExpenseDetailPage — a failed trip query", () => {
  it("does not sit on a skeleton forever when the TRIP fails but the expense loads", async () => {
    // The card gates its success render on the trip currency, which only the trip query supplies —
    // so without folding that query's error in, a 500 there left the page on its skeleton with no
    // message and no way out. The other three read screens already fold it in.
    server.use(http.get("*/api/trips/:id/", () => new HttpResponse(null, { status: 500 })));

    renderDetail();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Не получилось загрузить")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    expect(document.querySelector('[data-state="loading"]')).toBeNull();
  });
});

describe("ExpenseDetailPage — the page order", () => {
  it("puts the receipt BEFORE the actions, so the destructive control is not in the way", async () => {
    const { container } = renderDetail();
    await screen.findByRole("heading", { name: "Как разделили" });

    const nodes = Array.from(container.querySelectorAll("section, .attach-cta, .receipt-attached"));
    const receiptIdx = nodes.findIndex(
      (n) => n.className.includes("attach-cta") || n.className.includes("receipt-attached"),
    );
    const actionsIdx = nodes.findIndex((n) => n.textContent?.startsWith("Действия"));
    expect(receiptIdx).toBeGreaterThanOrEqual(0);
    expect(actionsIdx).toBeGreaterThanOrEqual(0);
    expect(receiptIdx).toBeLessThan(actionsIdx);
  });
});

// --------------------------------------------------------------------------- //
// Soft-delete: what the card becomes, and which server-owned views it moves     //
// --------------------------------------------------------------------------- //
describe("ExpenseDetailPage — right after our own soft-delete", () => {
  /** Serve the taverna detail until DELETE lands, then 404 it — what the real server does. */
  function serveDeleteThen404() {
    let deleted = false;
    server.use(
      http.get("*/api/expenses/:id/", () =>
        deleted
          ? HttpResponse.json({ detail: "Not found." }, { status: 404 })
          : HttpResponse.json(greek.tavernaDetail),
      ),
      http.delete("*/api/expenses/:id/", () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
  }

  async function softDelete(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: "Удалить расход" }));
    const sheet = await screen.findByRole("dialog");
    await user.type(within(sheet).getByLabelText("Причина удаления"), "дубль");
    await user.click(within(sheet).getByRole("button", { name: "Удалить расход" }));
  }

  it("reads «Расход скрыт» with Restore — NOT the red «Расход не найден»", async () => {
    // `retrieve` is active-only server-side, so the invalidated detail re-fetch answers 404 and the
    // error rung of the screen ladder outranks data: the card the user had just been reading was
    // replaced by «Расход не найден … или у вас нет доступа к этой поездке» — an access-denial
    // reading for an action they had just taken on purpose, with the promised «Восстановить» out
    // of reach on this screen entirely.
    const user = userEvent.setup();
    serveDeleteThen404();
    renderDetail();
    await softDelete(user);

    // The undo is on THIS screen (the toast that also says «Расход скрыт» carries no control, so
    // the button is the assertion that matters)…
    expect(await screen.findByRole("button", { name: "Восстановить расход" })).toBeInTheDocument();
    // …and the access-denial reading is nowhere near it.
    expect(screen.queryByText("Расход не найден")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "К списку поездок" })).not.toBeInTheDocument();
  });

  it("invalidates the reminders key — the balances banner was chasing this very booking", async () => {
    // compute_trip_reminders filters BOTH its lists by expense__status = ACTIVE, so a soft-delete
    // changes GET /trips/:id/reminders/. The key is deliberately separate from `balances`, so
    // invalidating balances does not touch it: without its own call the booking banner keeps
    // pointing at a row that now 404s.
    const user = userEvent.setup();
    serveDeleteThen404();
    const { invalidateSpy } = renderDetail();
    await softDelete(user);

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["reminders", greek.TRIP_ID] }),
    );
  });
});

// --------------------------------------------------------------------------- //
// A 409 IS NEWS ABOUT THE ROW ON SCREEN                                        //
//                                                                              //
// Every «повторять не нужно» banner in this feature is the server saying THE THING YOU ARE   //
// LOOKING AT IS OUT OF DATE — somebody else already did it, or your own earlier   //
// attempt did and lost its answer. The screens said so and then left the stale   //
// card exactly where it was: the delete sheet still offering «Удалить», the      //
// booking still open, the deposit still un-returned. Telling the user the data   //
// is stale and keeping it on screen is worse than either half alone.            //
// --------------------------------------------------------------------------- //
describe("ExpenseDetailPage — a 409 re-reads what it just learned is stale", () => {
  it("re-reads the card when the delete is refused because it is already deleted", async () => {
    const user = userEvent.setup();
    server.use(
      http.delete("*/api/expenses/:id/", () =>
        HttpResponse.json(
          { code: "ALREADY_DISABLED", detail: "expense is already disabled." },
          { status: 409 },
        ),
      ),
    );
    const { invalidateSpy } = renderDetail();

    await user.click(await screen.findByRole("button", { name: "Удалить расход" }));
    const sheet = await screen.findByRole("dialog");
    await user.type(within(sheet).getByLabelText("Причина удаления"), "дубль");
    await user.click(within(sheet).getByRole("button", { name: "Удалить расход" }));

    expect(await screen.findByText("Расход уже скрыт")).toBeInTheDocument();
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["expense", greek.TRIP_ID, greek.EXPENSE_IDS.taverna],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["balances", greek.TRIP_ID] });
    });
  });

  it("re-reads the card when the restore is refused because it is already active", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          expense: { ...greek.tavernaDetail.expense, status: "disabled" },
        }),
      ),
      http.post("*/api/expenses/:id/restore/", () =>
        HttpResponse.json(
          { code: "NOT_DISABLED", detail: "expense is not disabled." },
          { status: 409 },
        ),
      ),
    );
    const { invalidateSpy } = renderDetail();

    await user.click(await screen.findByRole("button", { name: "Восстановить расход" }));

    expect(await screen.findByText(/уже активен/)).toBeInTheDocument();
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["expense", greek.TRIP_ID, greek.EXPENSE_IDS.taverna],
      }),
    );
  });

  it("re-reads the card when the deposit was already marked returned", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("*/api/expenses/:id/", () => HttpResponse.json(greek.villaStayDetail)),
      http.post("*/api/expenses/:id/booking/deposit-return/", () =>
        HttpResponse.json(
          { code: "DEPOSIT_ALREADY_RETURNED", detail: "deposit is already returned." },
          { status: 409 },
        ),
      ),
    );
    const { invalidateSpy } = renderDetail(greek.EXPENSE_IDS.villa);

    await user.click(await screen.findByRole("button", { name: "Вернули" }));

    expect(await screen.findByText(/Залог уже отмечен возвращённым/)).toBeInTheDocument();
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["expense", greek.TRIP_ID, greek.EXPENSE_IDS.villa],
      }),
    );
  });
});

describe("ExpenseDetailPage — restoring", () => {
  it("invalidates the reminders key too — the banner has to come BACK", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          expense: { ...greek.tavernaDetail.expense, status: "disabled" },
        }),
      ),
      http.post("*/api/expenses/:id/restore/", () =>
        HttpResponse.json({
          id: greek.EXPENSE_IDS.taverna,
          trip: greek.TRIP_ID,
          category: greek.CATEGORY_IDS.food,
          date: "2026-05-02",
          total: "186.40",
          status: "active",
          created_by: 42,
          created_at: "2026-05-02T20:15:00Z",
        }),
      ),
    );
    const { invalidateSpy } = renderDetail();
    await user.click(await screen.findByRole("button", { name: "Восстановить расход" }));

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["reminders", greek.TRIP_ID] }),
    );
  });
});
