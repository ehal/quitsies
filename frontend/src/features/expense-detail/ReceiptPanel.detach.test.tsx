// ReceiptPanel.detach.test.tsx — «Открепить»: the OTHER half of the ATTACHED state's way out.
//
// «Заменить» repairs a wrong photo when a right one exists. When it does not — a selfie, the
// neighbouring table's bill, somebody's card number in frame — the only correct move is to take the
// photo OFF the bill, and until now the SPA had no way to: `DELETE /api/receipts/{pk}/` was
// written, audited and tested server-side (views.ReceiptDetailView.delete → services.detach_receipt,
// tests/backend/test_receipts_api.py) while `api/receipts.ts` knew only `uploadReceipt` and
// `receiptUrl`.
//
// THE REASON IS THE POINT, NOT THE DELETE. The endpoint requires a non-blank `{reason}` in the body
// and would happily take a constant — which would satisfy the contract while writing an audit row
// that says nothing. So the sheet ASKS, exactly the way DeleteExpenseSheet asks, and these tests
// pin that: nothing is sent on a blank reason, the typed reason travels in the DELETE body, and the
// two refusals the server can answer with (409 ALREADY_DISABLED / 400 REASON_REQUIRED) each land
// where they belong instead of on a generic banner.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { ReceiptPanel } from "./ReceiptPanel";

function renderPanel() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ReceiptPanel
        expenseId={greek.EXPENSE_IDS.taverna}
        tripId={greek.TRIP_ID}
        receipt={greek.receipt}
      />
    </QueryClientProvider>,
  );
  return { ...utils, invalidateSpy };
}

/** Open the detach sheet from the ATTACHED state. */
async function openSheet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Открепить" }));
  return screen.getByRole("heading", { name: "Открепить чек?" });
}

describe("ReceiptPanel — «Открепить» is an audited soft delete, and it asks for the reason", () => {
  it("offers «Открепить» alongside «Заменить» once a receipt is attached", () => {
    renderPanel();

    expect(screen.getByRole("button", { name: "Заменить" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Открепить" })).toBeInTheDocument();
  });

  it("sends NOTHING while the reason is blank — the client guard, before the server's", async () => {
    const user = userEvent.setup();
    let deletes = 0;
    server.use(
      http.delete("*/api/receipts/:id/", () => {
        deletes += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderPanel();

    await openSheet(user);
    await user.click(screen.getByRole("button", { name: "Открепить чек" }));

    expect(await screen.findByText("Нужна причина для записи в аудит.")).toBeInTheDocument();
    expect(deletes).toBe(0);
    // Still on the bill: a refused confirm must not look like a successful one.
    expect(screen.getByRole("button", { name: "Открыть чек на весь экран" })).toBeInTheDocument();
  });

  it("DELETEs the receipt with the typed reason IN THE BODY, and the panel goes back to «нет чека»", async () => {
    const user = userEvent.setup();
    let seenId: string | undefined;
    let seenBody: unknown;
    server.use(
      http.delete("*/api/receipts/:id/", async ({ params, request }) => {
        seenId = String(params.id);
        seenBody = await request.json().catch(() => null);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderPanel();

    await openSheet(user);
    await user.type(
      screen.getByLabelText("Причина"),
      "не тот снимок — чужой стол",
    );
    await user.click(screen.getByRole("button", { name: "Открепить чек" }));

    await waitFor(() => expect(seenId).toBe(String(greek.receipt.id)));
    // The reason travels in the DELETE body — the same shape deleteExpense uses, because it is the
    // same accountability contract. A DELETE with no body would 400 REASON_REQUIRED.
    expect(seenBody).toEqual({ reason: "не тот снимок — чужой стол" });

    // The photo is off the bill NOW, not once a refetch happens to land: the panel knows the id it
    // just detached, so neither the still-stale `receipt` prop nor a retained upload result may
    // redraw the thumbnail over it.
    await waitFor(() => expect(screen.getByText("Чек не прикреплён")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Открыть чек на весь экран" })).toBeNull();
    expect(screen.getByRole("button", { name: "Прикрепить чек" })).toBeInTheDocument();
  });

  it("answers a 409 re-detach calmly — it is news, not a failure", async () => {
    const user = userEvent.setup();
    server.use(
      http.delete("*/api/receipts/:id/", () =>
        HttpResponse.json(
          { code: "ALREADY_DISABLED", detail: "receipt is already disabled." },
          { status: 409 },
        ),
      ),
    );
    const { invalidateSpy } = renderPanel();

    await openSheet(user);
    await user.type(screen.getByLabelText("Причина"), "дубль");
    await user.click(screen.getByRole("button", { name: "Открепить чек" }));

    expect(await screen.findByText("Чек уже откреплён")).toBeInTheDocument();
    expect(screen.getByText(/повторять не нужно/)).toBeInTheDocument();
    // …and the card the panel sits on is RE-READ. The receipt is off the bill server-side — that
    // is what the 409 says — so the detail that still carries it is stale by the panel's own
    // account. Announcing that and leaving it on screen is the half-fix.
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["expense", greek.TRIP_ID, greek.EXPENSE_IDS.taverna],
      }),
    );
  });

  it("mirrors the server's REASON_REQUIRED onto the FIELD, in this sheet's own words", async () => {
    const user = userEvent.setup();
    server.use(
      http.delete("*/api/receipts/:id/", () =>
        HttpResponse.json(
          { code: "REASON_REQUIRED", detail: "a reason is required for this action." },
          { status: 400 },
        ),
      ),
    );
    renderPanel();

    await openSheet(user);
    // A reason the client accepts but the server refuses (it strips to nothing server-side).
    await user.type(screen.getByLabelText("Причина"), "x");
    await user.click(screen.getByRole("button", { name: "Открепить чек" }));

    // NOT the shared map's line for that code («обновите страницу и повторите») — here the box
    // above is what is empty, and reloading the page would not fill it.
    expect(await screen.findByText("Нужна причина для записи в аудит.")).toBeInTheDocument();
    expect(screen.queryByText(/обновите страницу/i)).toBeNull();
  });

  it("keeps the typed reason on a 5xx — the sheet stays open and retryable", async () => {
    const user = userEvent.setup();
    server.use(
      http.delete("*/api/receipts/:id/", () => new HttpResponse(null, { status: 500 })),
    );
    renderPanel();

    await openSheet(user);
    await user.type(screen.getByLabelText("Причина"), "чужой стол");
    await user.click(screen.getByRole("button", { name: "Открепить чек" }));

    expect(await screen.findByText("Не удалось открепить")).toBeInTheDocument();
    expect(screen.getByLabelText("Причина")).toHaveValue("чужой стол");
    // The receipt is still on the bill — a failed detach must not look like a successful one.
    expect(screen.getByRole("button", { name: "Открыть чек на весь экран" })).toBeInTheDocument();
  });
});
