// SettlePage.test.tsx — proves the record-payment sheet's load-bearing contracts (RTL + MSW +
// user-event), against the verbatim Greek-trip fixtures:
//
//   1. Prefill-from-edge: mounting /trips/:id/settle with router state { from: Толя, to: Женя,
//      amt: "100.00" } pre-fills the «Кто платит»/«Кому» selects with the REAL payer ids and the
//      amount input with the edge amount.
//   2. Submit: the MSW handler receives POST /api/settlements/ with EXACTLY
//      {trip, from_payer, to_payer, amount, date} and NO `note`; the success Toast «Платёж записан»
//      fires; and BOTH ['balances', id] and ['history', id] are invalidated.
//   3. from === to is blocked CLIENT-side (the same-payer refine) — no POST is issued.
//
// The page reads useActiveTrip() (persons + payerNodes + currency) — so each render wraps it in an
// ActiveTripProvider mounted at the real /trips/:tripId/* layout route (it fetches trip + persons via
// the shared MSW server). A fresh QueryClient per render isolates the cache; we spy on its
// invalidateQueries to assert the precise post-success invalidation. The MemoryRouter seeds the
// prefill router state and a /trips/:id/balances sentinel to observe the close-to-balances navigation.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { SettlePage } from "./SettlePage";

interface Prefill {
  from?: number;
  to?: number;
  amt?: string;
}

function renderSettle(prefill: Prefill = { from: greek.PERSON_IDS.tolya, to: greek.PERSON_IDS.zhenya, amt: "100.00" }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter
        initialEntries={[{ pathname: `/trips/${greek.TRIP_ID}/settle`, state: prefill }]}
      >
        <Routes>
          <Route
            path="/trips/:tripId/*"
            element={
              <ActiveTripProvider>
                <Routes>
                  <Route path="settle" element={<SettlePage />} />
                  <Route path="balances" element={<div>BALANCES HOME</div>} />
                </Routes>
              </ActiveTripProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, invalidateSpy };
}

describe("SettlePage — prefill", () => {
  it("pre-fills the from/to payer selects + amount from the balances edge (real payer ids)", async () => {
    renderSettle();

    // The «Кто платит» select is the debtor (Толя, id 13); «Кому» is the creditor (Женя, id 11).
    const fromSel = (await screen.findByLabelText("Кто платит")) as HTMLSelectElement;
    const toSel = screen.getByLabelText("Кому") as HTMLSelectElement;
    await waitFor(() => expect(fromSel.value).toBe(String(greek.PERSON_IDS.tolya)));
    expect(toSel.value).toBe(String(greek.PERSON_IDS.zhenya));

    // The amount input carries the edge amount string verbatim.
    const amount = screen.getByLabelText("Сумма") as HTMLInputElement;
    expect(amount.value).toBe("100.00");

    // The direction flow names the prefilled pair (presentation only).
    expect(screen.getByText("платит")).toBeInTheDocument();
    expect(screen.getByText("получает")).toBeInTheDocument();
  });
});

describe("SettlePage — submit", () => {
  it("refuses a €0.00 transfer instead of recording one that moves nothing", async () => {
    // Found by the smoke set (О-02) on a live stand: the schema's predicate read `>= 0` while the
    // message next to it promised «больше нуля», so a typed 0 validated, was POSTed, and came back
    // 201 — the server's own guard is non-negative by a documented decision (CR-02: it exists to
    // stop negatives 500-ing, and the DB CHECK is ck_settlement_amount_nonneg). The sheet then
    // closed on success. Two €0.00 rows ended up in the ledger, and the screen said nothing.
    const user = userEvent.setup();
    let posted = 0;
    server.use(
      http.post("*/api/settlements/", () => {
        posted += 1;
        return HttpResponse.json(greek.settlements[0], { status: 201 });
      }),
    );

    renderSettle();
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );

    const amount = screen.getByLabelText("Сумма");
    await user.clear(amount);
    await user.type(amount, "0");
    await user.click(screen.getByRole("button", { name: "Записать оплату" }));

    expect(await screen.findByText("Укажите сумму больше нуля")).toBeInTheDocument();
    // The point is the SILENCE this replaces: nothing must reach the server, and the sheet must
    // not report success for a row that moves no money.
    expect(posted).toBe(0);
    expect(screen.queryByText("Платёж записан")).toBeNull();
  });

  it("POSTs {trip,from_payer,to_payer,amount,date} (NO note), toasts, and invalidates balances+history", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/settlements/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.settlements[0], { status: 201 });
      }),
    );

    const { invalidateSpy } = renderSettle();
    // Wait for the prefill to settle (selects populated from persons).
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );

    await user.click(screen.getByRole("button", { name: "Записать оплату" }));

    // The success toast fires…
    expect(await screen.findByText("Платёж записан")).toBeInTheDocument();

    // …the POST body is EXACTLY the real settlement shape (NO note).
    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as {
      trip: number;
      from_payer: number;
      to_payer: number;
      amount: string;
      date: string;
    };
    expect(body.trip).toBe(greek.TRIP_ID);
    expect(body.from_payer).toBe(greek.PERSON_IDS.tolya);
    expect(body.to_payer).toBe(greek.PERSON_IDS.zhenya);
    expect(body.amount).toBe("100.00");
    expect(typeof body.date).toBe("string");
    expect(body.date.length).toBeGreaterThan(0);
    // No `note` (and no design-shaped fromPayerId/toPayerId) ever leaves the client.
    const json = JSON.stringify(body);
    expect(json).not.toMatch(/"note"|"fromPayerId"|"toPayerId"/);

    // Both balances + history are invalidated (so the new netted edges + the transfer row re-fetch).
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["balances", greek.TRIP_ID] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["history", greek.TRIP_ID] });
    });

    // …then the sheet closes back to balances.
    expect(await screen.findByText("BALANCES HOME")).toBeInTheDocument();
  });

  it("blocks a from === to attempt client-side (no POST is issued)", async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post("*/api/settlements/", () => {
        calls += 1;
        return HttpResponse.json(greek.settlements[0], { status: 201 });
      }),
    );

    // Prefill BOTH ends as the same payer → the schema's from != to refine must reject on submit.
    renderSettle({ from: greek.PERSON_IDS.tolya, to: greek.PERSON_IDS.tolya, amt: "50.00" });
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );

    await user.click(screen.getByRole("button", { name: "Записать оплату" }));

    // The client-side same-payer error surfaces and the request is NOT sent.
    expect(
      await screen.findByText("Плательщик и получатель должны отличаться"),
    ).toBeInTheDocument();
    expect(calls).toBe(0);
  });
});

// --------------------------------------------------------------------------- //
// Ф0 fix 7 — the sheet explains itself ONCE                                     //
// --------------------------------------------------------------------------- //
describe("SettlePage — the explanation", () => {
  it("says «это запись, а не перевод» once, not twice in two different sentences", () => {
    const { container } = renderSettle();

    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    // The one surviving explanation is the ledger note.
    expect(text).toContain("Это запись в реестре долгов, а не платёж");
    // The subtitle that said the same thing in other words is gone — one fact, one sentence.
    expect(text).not.toContain("это не перевод и не списание");
    expect(text.match(/не перевод|а не платёж/g) ?? []).toHaveLength(1);
  });
});

// --------------------------------------------------------------------------- //
// An unanswered POST is not a failed POST                                       //
// --------------------------------------------------------------------------- //
describe("SettlePage — a 5xx/network failure does not invite a duplicate transfer", () => {
  it("says the payment may already be recorded, and resends on ONE deliberate tap", async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post("*/api/settlements/", () => {
        calls += 1;
        return new HttpResponse(null, { status: 502 });
      }),
    );

    renderSettle();
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );

    const submit = screen.getByRole("button", { name: "Записать оплату" });
    await user.click(submit);
    await waitFor(() => expect(calls).toBe(1));

    // The truth of a 502 is "unknown", not "failed": a transfer has no uniqueness rule (two
    // identical payments are legitimate — people do pay twice), so the write may well have landed.
    expect(
      await screen.findByText(/мог(л[аи])? сохранит|уже записан/i),
    ).toBeInTheDocument();

    // The primary action is locked: one more tap on it must not send anything.
    const lockedSubmit = screen.getByRole("button", { name: /Записать оплату|Записываю/ });
    expect(lockedSubmit).toBeDisabled();
    await user.click(lockedSubmit);
    expect(calls).toBe(1);

    // Re-sending stays POSSIBLE — it just has to be asked for. ONE tap does it, because that is
    // what the button says; it used to only unlock the CTA, leaving the label a half-truth.
    await user.click(screen.getByRole("button", { name: "Отправить ещё раз" }));
    await waitFor(() => expect(calls).toBe(2));
  });

  it("promises the retry is safe instead of threatening two indistinguishable rows", async () => {
    // The banner predates the Idempotency-Key. It told people a retry would put two identical
    // transfers in the ledger «и отличить их будет невозможно» — which the key made false: the
    // same key with the same body replays the ORIGINAL settlement (SettlementViewSet.create).
    // Frightening the user away from a harmless button is the failure mode this guards.
    const user = userEvent.setup();
    server.use(http.post("*/api/settlements/", () => new HttpResponse(null, { status: 502 })));

    renderSettle();
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Записать оплату" }));

    expect(await screen.findByText(/Отправить ещё раз безопасно/)).toBeInTheDocument();
    expect(screen.getByText(/вернёт ту же запись/)).toBeInTheDocument();
    expect(screen.queryByText(/окажутся два\s+перевода|отличить их/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Всё равно/ })).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// Finding 20 — a domain rejection speaks Russian, never the engine's own words  //
// --------------------------------------------------------------------------- //
describe("SettlePage — a 400 {code, detail} rejection", () => {
  it("renders the mapped Russian message, not the server's English detail", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/settlements/", () =>
        HttpResponse.json(
          {
            code: "PAYMENT_AMOUNT_NOT_POSITIVE",
            detail: "a payment amount must be positive (got 0 minor units)",
          },
          { status: 400 },
        ),
      ),
    );

    renderSettle();
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Записать оплату" }));

    expect(await screen.findByText("Сумма должна быть больше нуля.")).toBeInTheDocument();
    expect(screen.queryByText(/minor units/)).not.toBeInTheDocument();
  });

  it("falls back to a Russian sentence when the code has no mapping yet", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/settlements/", () =>
        HttpResponse.json(
          {
            code: "SETTLEMENT_SOMETHING_NEW",
            detail: "a settlement cannot exceed the open edge (12000 > 5000)",
          },
          { status: 400 },
        ),
      ),
    );

    renderSettle();
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Записать оплату" }));

    // The raw detail is the engine's own sentence: English, with the amounts in RAW MINOR UNITS
    // («12000 > 5000» about a €120 transfer). It must never reach a field label.
    expect(await screen.findByText("Не удалось записать платёж")).toBeInTheDocument();
    expect(screen.queryByText(/12000 > 5000/)).not.toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// Finding 18 — one write, one ledger invalidation                               //
// --------------------------------------------------------------------------- //
describe("SettlePage — the post-success invalidation", () => {
  it("invalidates the whole ledger set, reports and reminders included", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/settlements/", () =>
        HttpResponse.json(greek.settlements[0], { status: 201 }),
      ),
    );

    const { invalidateSpy } = renderSettle();
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Записать оплату" }));

    await waitFor(() => {
      for (const key of ["balances", "history", "reports", "reminders", "settlements"]) {
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: [key, greek.TRIP_ID] });
      }
    });
  });
});

// --------------------------------------------------------------------------- //
// Finding 41, the client half — the retry carries the SAME Idempotency-Key      //
// --------------------------------------------------------------------------- //
describe("SettlePage — Idempotency-Key", () => {
  it("re-sends the same key for the same payload, so a server that dedupes replays it", async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    server.use(
      http.post("*/api/settlements/", ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        return new HttpResponse(null, { status: 502 });
      }),
    );

    renderSettle();
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );

    await user.click(screen.getByRole("button", { name: "Записать оплату" }));
    await waitFor(() => expect(keys).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Отправить ещё раз" }));
    await waitFor(() => expect(keys).toHaveLength(2));

    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]); // the unanswered POST and its retry are ONE attempt
  });

  it("mints a fresh key once the payload changes, so an edited amount is not deduped away", async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    server.use(
      http.post("*/api/settlements/", ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        return new HttpResponse(null, { status: 502 });
      }),
    );

    renderSettle();
    await waitFor(() =>
      expect((screen.getByLabelText("Кто платит") as HTMLSelectElement).value).toBe(
        String(greek.PERSON_IDS.tolya),
      ),
    );

    await user.click(screen.getByRole("button", { name: "Записать оплату" }));
    await waitFor(() => expect(keys).toHaveLength(1));

    // The user corrects the amount before re-sending: that is a DIFFERENT payment, and re-using
    // the key would make the server either replay the old one or 409 on the payload mismatch.
    const amount = screen.getByLabelText("Сумма") as HTMLInputElement;
    await user.clear(amount);
    await user.type(amount, "60.00");
    await user.click(screen.getByRole("button", { name: "Отправить ещё раз" }));
    await waitFor(() => expect(keys).toHaveLength(2));

    expect(keys[1]).not.toBe(keys[0]);
  });
});
