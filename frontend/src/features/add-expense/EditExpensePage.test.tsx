// EditExpensePage.test.tsx — the SAME survey screen in edit mode (UX-04).
//
// Before this existed, a typo in a bill's total cost a delete plus the whole seven-step survey
// again — so on a real trip people simply stopped correcting small mistakes, and the ledger drifted
// from what was actually spent. What has to hold:
//
//   1. The form comes up as the bill was RECORDED — total, title, who took part, who drank, the
//      alcohol line, the payer amount. Not as a blank survey, and above all not as
//      `initialSurveyState`'s all-included default, which would silently re-include someone the
//      user had excluded.
//   2. The audit reason is the confirm step, and a blank one never becomes a request.
//   3. The PUT carries the FULL composite body (it is a replace, not a patch) with the edited
//      values, and no Idempotency-Key (a replay converges; there is nothing to dedupe).
//   4. A category that has since been removed is called out instead of 400-ing on submit.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { SessionProvider } from "../../app/SessionProvider";
import { EditExpensePage } from "./AddExpensePage";

const EDIT_PATH = `/trips/${greek.TRIP_ID}/expenses/${greek.EXPENSE_IDS.taverna}/edit`;

function renderEdit() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[EDIT_PATH]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="expenses/:expenseId/edit" element={<EditExpensePage />} />
                    <Route path="expenses/:expenseId" element={<div>DETAIL</div>} />
                    <Route path="history" element={<div>HISTORY</div>} />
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

beforeEach(() => {
  // jsdom has no layout engine — stub scrollTo so the page's safeScrollTo is observable + harmless.
  vi.stubGlobal("scrollTo", vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The participant-chips region (step B). */
function chipsRegion(): HTMLElement {
  return screen.getByRole("group", { name: "Участники" });
}

/** Wait for the hydrated form (the loading gate lifts only once the expense AND roster are in). */
async function waitForHydrated() {
  await waitFor(() =>
    expect((screen.getByLabelText("Сумма по чеку") as HTMLInputElement).value).toBe("186.40"),
  );
}

describe("EditExpensePage — hydration (UX-04)", () => {
  it("comes up pre-filled with the recorded bill", async () => {
    renderEdit();
    await waitForHydrated();

    expect((screen.getByLabelText("Название (необязательно)") as HTMLInputElement).value).toBe(
      "Ужин в таверне",
    );
    expect((screen.getByLabelText("Дата") as HTMLInputElement).value).toBe("2026-05-02");
    // The recorded payer amount — NOT the "0.00" a fresh survey seeds, and not overwritten by the
    // total-mirror (the hydrate action sets payerAmountTouched so it cannot be).
    expect((screen.getByLabelText("Сумма плательщика") as HTMLInputElement).value).toBe("186.40");
    // The recorded category is «Еда», which supports alcohol → steps C–F are revealed.
    expect(screen.getByText("Кто ел?")).toBeInTheDocument();
    expect(screen.getByText("Кто пил?")).toBeInTheDocument();
  });

  it("restores who drank — the layer a fresh survey would have reset to nobody", async () => {
    renderEdit();
    await waitForHydrated();

    // The Taverna fixture: all six ate, four drank (not Галя, not Вика).
    const drankStep = document.querySelector('[data-step="E"]') as HTMLElement;
    const drankSwitch = (name: string) => within(drankStep).getByRole("switch", { name });
    expect(drankSwitch("Женя")).toHaveAttribute("aria-checked", "true");
    expect(drankSwitch("Галя")).toHaveAttribute("aria-checked", "false");
    expect(drankSwitch("Вика")).toHaveAttribute("aria-checked", "false");
    expect(drankSwitch("Тимофей")).toHaveAttribute("aria-checked", "true");
  });

  it("restores the alcohol line's price and quantity", async () => {
    renderEdit();
    await waitForHydrated();

    const line = greek.tavernaDetail.alcohol_lines[0];
    const linesStep = document.querySelector('[data-step="F"]') as HTMLElement;
    const values = within(linesStep)
      .getAllByRole("textbox")
      .map((el) => (el as HTMLInputElement).value);
    expect(values).toContain(line.unit_price);
    // The server sends litres at decimal_places=4 ("2.0000"); the input shows the same NUMBER
    // without the trailing-zero tail, so the field reads "2" rather than "2.0000".
    const shownQty = values.find((v) => Number(v) === Number(line.qty));
    expect(shownQty).toBe("2");
    expect(values).not.toContain("2.0000");
  });

  it("excludes a participant who has no row on the recorded expense", async () => {
    // A person added to the trip AFTER this bill was entered has no participation row. A fresh
    // survey pre-selects EVERYONE, so hydrating carelessly would quietly add them to the split.
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          participations: greek.tavernaDetail.participations.filter(
            (p) => p.person !== greek.PERSON_IDS.yulya,
          ),
        }),
      ),
    );
    renderEdit();
    await waitForHydrated();

    expect(within(chipsRegion()).getByRole("switch", { name: "Юля" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(within(chipsRegion()).getByRole("switch", { name: "Женя" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });
});

describe("EditExpensePage — the audited save", () => {
  it("asks for a reason and refuses to send a blank one", async () => {
    const user = userEvent.setup();
    let requests = 0;
    server.use(
      http.put("*/api/expenses/:id/", () => {
        requests += 1;
        return HttpResponse.json(greek.tavernaDetail);
      }),
    );
    renderEdit();
    await waitForHydrated();

    await user.click(screen.getAllByRole("button", { name: "Сохранить изменения" })[0]);
    // The sheet, not the request.
    expect(await screen.findByText("Сохранить изменения?")).toBeInTheDocument();
    expect(requests).toBe(0);

    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    // Blank reason → a field error and STILL no request (the server would refuse it anyway with
    // AUDIT_ACTOR_REASON_REQUIRED; catching it here keeps the round-trip out of the way).
    expect(await screen.findByText(/Нужна причина/)).toBeInTheDocument();
    expect(requests).toBe(0);
  });

  it("PUTs the full composite body with the edited total, and no Idempotency-Key", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    let idemHeader: string | null = "unset";
    server.use(
      http.put("*/api/expenses/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        idemHeader = request.headers.get("Idempotency-Key");
        return HttpResponse.json(greek.tavernaDetail);
      }),
    );
    renderEdit();
    await waitForHydrated();

    // The scenario the whole ticket exists for: the total was typed wrong.
    const total = screen.getByLabelText("Сумма по чеку") as HTMLInputElement;
    await user.clear(total);
    await user.type(total, "180.40");
    const payerAmt = screen.getByLabelText("Сумма плательщика") as HTMLInputElement;
    await user.clear(payerAmt);
    await user.type(payerAmt, "180.40");

    await user.click(screen.getAllByRole("button", { name: "Сохранить изменения" })[0]);
    await user.type(screen.getByLabelText("Причина правки"), "ошиблись в сумме");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as {
      trip: number;
      category: number;
      title: string;
      total: string;
      reason: string;
      participations: { person: number; ate: boolean; drank: boolean }[];
      alcohol: { kind: string; unit_price: string; qty: string }[];
      payments: { payer: number; amount: string }[];
    };
    // A PUT is a full REPLACE, not a patch: every composite part must be present or the server
    // 400s listing the missing required fields.
    expect(body.trip).toBe(greek.TRIP_ID);
    expect(body.category).toBe(greek.CATEGORY_IDS.food);
    expect(body.title).toBe("Ужин в таверне");
    expect(body.total).toBe("180.40");
    expect(body.reason).toBe("ошиблись в сумме");
    expect(body.participations).toHaveLength(6);
    expect(body.alcohol).toHaveLength(1);
    expect(body.payments).toEqual([{ payer: greek.PERSON_IDS.zhenya, amount: "180.40" }]);
    // No dedupe key: a replayed full replace converges on the same end state.
    expect(idemHeader).toBeNull();

    expect(await screen.findByText("Расход изменён")).toBeInTheDocument();
  });

  it("keeps the survey editable when the server rejects the edit", async () => {
    const user = userEvent.setup();
    server.use(
      http.put("*/api/expenses/:id/", () =>
        HttpResponse.json(
          { code: "PAYMENTS_SUM_MISMATCH", detail: "sum(payments) must equal expense total" },
          { status: 400 },
        ),
      ),
    );
    renderEdit();
    await waitForHydrated();

    await user.click(screen.getAllByRole("button", { name: "Сохранить изменения" })[0]);
    await user.type(screen.getByLabelText("Причина правки"), "правка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    // The sheet closes so the offending step is reachable, and the rejection is routed TO that step
    // (G, the payer step) rather than becoming a page-level banner — the typed input is preserved.
    await waitFor(() => expect(screen.queryByText("Сохранить изменения?")).not.toBeInTheDocument());
    const payerStep = document.querySelector('[data-step="G"]') as HTMLElement;
    await waitFor(() =>
      expect(within(payerStep).getByRole("alert").textContent).toContain(
        "sum(payments) must equal expense total",
      ),
    );
    expect((screen.getByLabelText("Сумма по чеку") as HTMLInputElement).value).toBe("186.40");
  });
});

describe("EditExpensePage — edge cases", () => {
  it("warns when the recorded category has since been removed", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          expense: { ...greek.tavernaDetail.expense, category: greek.CATEGORY_IDS.removedTaxi },
          alcohol_lines: [],
        }),
      ),
    );
    renderEdit();
    await waitForHydrated();

    expect(await screen.findByText("Категория этого расхода убрана")).toBeInTheDocument();
    // Submit is gated: the server would reject a bill filed under a tombstone.
    expect(screen.getAllByRole("button", { name: "Сохранить изменения" })[0]).toBeDisabled();
  });

  it("says so plainly when the expense cannot be loaded", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () => new HttpResponse(null, { status: 404 })),
    );
    renderEdit();

    expect(await screen.findByText("Не удалось открыть расход")).toBeInTheDocument();
  });
});


describe("EditExpensePage — regressions the first review caught", () => {
  it("saves an untouched by-item alcohol line, whose qty the server returns as \"3.0000\"", async () => {
    // `qty` is a DecimalField(decimal_places=4), so a whole COUNT of shots comes back as
    // "3.0000" — and the submit guard validates a by-item quantity with /^\d+$/, correctly,
    // because a count of shots is a whole number. The string the server itself produced therefore
    // failed the client's own check, and pressing «Сохранить изменения» did nothing at all: no
    // sheet, no request, no message. The fix trims the all-zero fraction at the hydrate boundary.
    const user = userEvent.setup();
    let puts = 0;
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          alcohol_lines: [{ kind: "item", unit_price: "4.50", qty: "3.0000" }],
        }),
      ),
      http.put("*/api/expenses/:id/", () => {
        puts += 1;
        return HttpResponse.json(greek.tavernaDetail);
      }),
    );
    renderEdit();
    await waitForHydrated();

    await user.click(screen.getAllByRole("button", { name: "Сохранить изменения" })[0]);
    // The confirm sheet is the proof the guard let it through.
    expect(await screen.findByText("Сохранить изменения?")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Причина правки"), "правка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(puts).toBe(1));
  });

  it("waits for the category list before deciding whether the bill asks «кто ел»", async () => {
    // The hydrate freezes `categorySupportsAlcohol` ONCE. When the categories query had not
    // resolved, the recorded category could not be found and the fallback said false — hiding
    // steps C/D and making toPayload send ate:true for EVERYONE, silently re-splitting a bill
    // where someone had not eaten. Delaying /categories/ makes that ordering deterministic.
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.get("*/api/categories/", async () => {
        await new Promise((r) => setTimeout(r, 80));
        return HttpResponse.json(greek.categories);
      }),
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          alcohol_lines: [],
          participations: greek.tavernaDetail.participations.map((p) => ({
            ...p,
            drank: false,
            // Галя did NOT eat: her share is €0 and the others split the bill.
            ate: p.person !== greek.PERSON_IDS.galya,
          })),
        }),
      ),
      http.put("*/api/expenses/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.tavernaDetail);
      }),
    );
    const user = userEvent.setup();
    renderEdit();
    await waitForHydrated();

    // «Еда» supports alcohol, so the eater question must be on screen…
    expect(screen.getByText("Кто ел?")).toBeInTheDocument();
    // …and Галя must still be marked as not eating.
    const ateStep = document.querySelector('[data-step="C"]') as HTMLElement;
    expect(within(ateStep).getByRole("switch", { name: "Галя" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    await user.click(screen.getAllByRole("button", { name: "Сохранить изменения" })[0]);
    await user.type(screen.getByLabelText("Причина правки"), "правка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as {
      participations: { person: number; ate: boolean }[];
    };
    const galya = body.participations.find((p) => p.person === greek.PERSON_IDS.galya);
    // The whole point: an untouched save must not quietly re-include her in the split.
    expect(galya?.ate).toBe(false);
  });

  it("offers a way out when the expense cannot be loaded instead of hanging on the spinner", async () => {
    server.use(http.get("*/api/expenses/:id/", () => new HttpResponse(null, { status: 500 })));
    renderEdit();

    expect(await screen.findByText("Не удалось открыть расход")).toBeInTheDocument();
    // The old screen had no control at all here — «Загружаем расход…» forever.
    expect(screen.getByRole("button", { name: "К истории" })).toBeInTheDocument();
  });
});
