// ReceiptPanel.test.tsx — the ATTACHED state has to be an exit, not a dead end.
//
// The panel is a four-state machine (NONE → UPLOADING → ATTACHED, or ERROR), and for a long time
// only three of them had a way forward. Once a photo was on the card the sole affordances were the
// thumbnail and «Открыть на весь экран»: a mis-tap in the gallery — the neighbouring table, a
// receipt from another shop, a selfie — was pinned to the bill for good, and the only way to get it
// off a €186.40 dinner was to delete the whole expense and re-enter the split. The section calls
// itself «вложение для доверия», so that was the one state where trust had no repair.
//
// The repair is an ordinary re-upload: `POST /api/expenses/:id/receipts/` accepts 0..N photos
// (tests/backend/test_receipts_api.py::test_multiple_receipts_per_expense) and the detail always
// serialises the NEWEST active one (`expense.receipts.order_by("-id").first()` —
// services.serialize_expense_result), so attaching the right photo is what puts it on the card.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { ReceiptPanel } from "./ReceiptPanel";
import type { ReceiptReadT } from "../../api/dto";

function renderPanel(receipt: ReceiptReadT | null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ReceiptPanel
        expenseId={greek.EXPENSE_IDS.taverna}
        tripId={greek.TRIP_ID}
        receipt={receipt}
      />
    </QueryClientProvider>,
  );
}

/** The hidden picker — deliberately not reachable by role, so the tests address it like the DOM. */
function fileInput(): HTMLInputElement {
  const el = document.querySelector('input[type="file"]');
  if (!el) throw new Error("no file input rendered");
  return el as HTMLInputElement;
}

describe("ReceiptPanel — a wrong photo is not a life sentence", () => {
  it("offers «Заменить» once a receipt is attached", async () => {
    renderPanel(greek.receipt);

    expect(screen.getByText("Чек прикреплён")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Заменить" })).toBeInTheDocument();
  });

  it("opens the picker from that button — the same user-initiated <input file>, never an auto dialog", async () => {
    const user = userEvent.setup();
    const clicks = vi.spyOn(HTMLInputElement.prototype, "click");
    renderPanel(greek.receipt);

    await user.click(screen.getByRole("button", { name: "Заменить" }));

    expect(clicks).toHaveBeenCalled();
    clicks.mockRestore();
  });

  it("uploads the replacement to the expense's own receipts endpoint and shows it", async () => {
    let posted = 0;
    const replacement: ReceiptReadT = { ...greek.receipt, id: greek.receipt.id + 1 };
    server.use(
      http.post("*/api/expenses/:id/receipts/", ({ params }) => {
        posted += 1;
        expect(String(params.id)).toBe(String(greek.EXPENSE_IDS.taverna));
        return HttpResponse.json(replacement, { status: 201 });
      }),
    );
    renderPanel(greek.receipt);

    fireEvent.change(fileInput(), {
      target: { files: [new File(["\x89PNG"], "right-one.png", { type: "image/png" })] },
    });

    await waitFor(() => expect(posted).toBe(1));
    // The card keeps showing a receipt — the NEWEST one is what the detail serialises, so the
    // wrong photo is off the bill without the bill itself being deleted and re-entered.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Открыть чек на весь экран" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Заменить" })).toBeInTheDocument();
  });
});
