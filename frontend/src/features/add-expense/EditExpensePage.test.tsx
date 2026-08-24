// EditExpensePage.test.tsx — the v2 form BEYOND the create path: edit mode, the draft, the undo
// toast and the «Как вчера» accelerator. (AddExpensePage.test.tsx owns the create path itself.)
//
// EDIT MODE. Before it existed, a typo in a bill's total cost a delete plus the whole seven-step
// survey again — so on a real trip people simply stopped correcting small mistakes and the ledger
// drifted from what was actually spent. What has to hold:
//
//   1. The form comes up as the bill was RECORDED — total, title, who took part, who drank, the
//      alcohol line, the dish rows, the payer amount. Not as a blank form, and above all not as
//      the all-included default, which would silently re-include someone the user had excluded.
//   2. The audit reason is the confirm step, and a blank one never becomes a request.
//   3. The PUT carries the FULL composite body (it is a replace, not a patch) with the edited
//      values, `personal_items` included, and no Idempotency-Key (a replay converges).
//   4. A category that has since been removed is called out instead of 400-ing on submit.
//   5. «Правка из карточки» opens the form with the named section already open and scrolled to.
//
// AND THE THREE THINGS NO SCREEN IN THIS APP DID BEFORE Ф2:
//
//   6. THE DRAFT survives leaving the screen, is cleared by a successful write, and is NEVER
//      written in edit mode (an edit already has a durable record; a private unconfirmed copy of
//      it would be a bill that exists in no ledger).
//   7. THE UNDO TOAST reports the SERVER's echo, and «Отменить» is a real audited soft-delete with
//      the system reason — with the route change waiting on the toast, because an undo the router
//      can unmount is not an undo.
//   8. «КАК ВЧЕРА» copies the composition of the last meal and NOT ONE AMOUNT from it, shows only
//      «в пустой форме» within 48 hours, and applies nothing without a tap.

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
import { AddExpensePage, EditExpensePage } from "./AddExpensePage";
import { draftStorageKey } from "./formDraft";
import { UNDO_SYSTEM_REASON } from "./undoDelete";

const EDIT_PATH = `/trips/${greek.TRIP_ID}/expenses/${greek.EXPENSE_IDS.taverna}/edit`;

interface EditOptions {
  /** Appended to the edit URL, e.g. `"?section=alcohol"` — the «правка из карточки» anchor. */
  search?: string;
}

function renderEdit({ search = "" }: EditOptions = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`${EDIT_PATH}${search}`]}>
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

function renderCreate() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/expenses/new`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="expenses/new" element={<AddExpensePage />} />
                    <Route path="balances" element={<div>BALANCES HOME</div>} />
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
  // jsdom has no layout engine — stub scrollTo so the page's window.scrollTo is observable and
  // harmless. (The element focus-scroll API is banned by a11y.sweep.test.tsx, which greps the
  // source for its call form — so it cannot even be NAMED here. This is the sanctioned one.)
  vi.stubGlobal("scrollTo", vi.fn());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── the v2 vocabulary ──────────────────────────────────────────────────────

const amountField = () => screen.getByLabelText("Сумма по чеку") as HTMLInputElement;
const titleField = () => screen.getByLabelText("Название расхода") as HTMLInputElement;
const saveButton = () => screen.getAllByRole("button", { name: "Сохранить изменения" })[0];

/** Expand a collapsed fact row by the words it starts with («Участвуют …», «Алкоголь — …»). */
async function expandRow(user: ReturnType<typeof userEvent.setup>, prefix: RegExp) {
  await user.click(screen.getByRole("button", { name: prefix }));
}

/** Wait for the hydrated form — the loading gate lifts only once expense + roster + categories are in. */
async function waitForHydrated() {
  await waitFor(() => expect(amountField().value).toBe("186.40"));
}

/** Wait until the create form's roster has arrived and the fact rows are on screen. */
async function waitForCreateForm() {
  await screen.findByRole("button", { name: /^Участвуют/ });
  await waitFor(() =>
    expect(
      within(screen.getByRole("radiogroup", { name: "Категория" })).getByRole("radio", {
        name: "Еда",
      }),
    ).toHaveAttribute("aria-checked", "true"),
  );
}

const draftSlot = () => window.localStorage.getItem(draftStorageKey(greek.TRIP_ID));

describe("EditExpensePage — hydration (UX-04)", () => {
  it("comes up pre-filled with the recorded bill", async () => {
    const user = userEvent.setup();
    renderEdit();
    await waitForHydrated();

    expect(titleField().value).toBe("Ужин в таверне");
    // A recorded title is a human's title whoever typed it — it must never regenerate under an edit.
    expect(screen.getByText("отредактировано")).toBeInTheDocument();
    // The date is stated on the collapsed opener, not in a bare text input any more (pattern 17).
    expect(screen.getByRole("button", { name: /^Дата:/ })).toBeInTheDocument();

    // The recorded payer amount — NOT the "0.00" a fresh form seeds, and not overwritten by the
    // elastic primary (hydrate freezes the payer block so it cannot be).
    await expandRow(user, /^Платил/);
    expect((screen.getByLabelText("Сумма плательщика — Женя") as HTMLInputElement).value).toBe(
      "186.40",
    );
    // The recorded category is «Еда», which supports alcohol → «Ели» and «Алкоголь» are asked.
    expect(screen.getByRole("button", { name: /^Ели/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Алкоголь/ })).toBeInTheDocument();
  });

  it("restores who drank — the layer a fresh form would have reset to nobody", async () => {
    const user = userEvent.setup();
    renderEdit();
    await waitForHydrated();
    await expandRow(user, /^Алкоголь/);

    // The Taverna fixture: all six ate, four drank (not Галя, not Вика).
    const drinkers = within(screen.getByRole("group", { name: "Кто пил" }));
    expect(drinkers.getByRole("switch", { name: "Женя" })).toHaveAttribute("aria-checked", "true");
    expect(drinkers.getByRole("switch", { name: "Галя" })).toHaveAttribute("aria-checked", "false");
    expect(drinkers.getByRole("switch", { name: "Вика" })).toHaveAttribute("aria-checked", "false");
    expect(drinkers.getByRole("switch", { name: "Тимофей" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("restores the alcohol line's price and quantity", async () => {
    const user = userEvent.setup();
    renderEdit();
    await waitForHydrated();
    await expandRow(user, /^Алкоголь/);

    const line = greek.tavernaDetail.alcohol_lines[0];
    // qty 2 ≠ 1, so the bill did not come from the one-number field and hydrates as «Подробно».
    expect((screen.getByLabelText("Цена позиции 1") as HTMLInputElement).value).toBe(
      line.unit_price,
    );
    // The server sends litres at decimal_places=4 ("2.0000"); the input shows the same NUMBER
    // without the trailing-zero tail, or the submit guard would refuse the server's own string.
    expect((screen.getByLabelText("Литры позиции 1") as HTMLInputElement).value).toBe("2");
  });

  it("excludes a participant who has no row on the recorded expense", async () => {
    // A person added to the trip AFTER this bill was entered has no participation row. A fresh
    // form pre-selects EVERYONE, so hydrating carelessly would quietly add them to the split.
    const user = userEvent.setup();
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
    await expandRow(user, /^Участвуют/);

    const chips = within(screen.getByRole("group", { name: "Кто участвует" }));
    expect(chips.getByRole("switch", { name: "Юля" })).toHaveAttribute("aria-checked", "false");
    expect(chips.getByRole("switch", { name: "Женя" })).toHaveAttribute("aria-checked", "true");
  });

  it("keeps a payer who never sat at the table both SELECTABLE and selected", async () => {
    // THE OTHER HALF OF THE RULE ABOVE, and it bites in the opposite direction. Three couples, one
    // spouse settles for the pair — so a payer node can front a bill it was not at, and the server
    // stores that as a payment with NO participation row. Hydration reads absence of a row as «did
    // not take part» (it must: that is what stops a member added later from joining the split), and
    // the payer `<select>` used to be built from the PARTICIPANTS alone. With no matching <option>
    // the browser paints the first name in the list while the state still holds the real one: the
    // row's avatar and label go blank, and an untouched save moves a recorded €186.40 onto Женя.
    const user = userEvent.setup();
    let captured: { payments?: unknown } | null = null;
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          participations: greek.tavernaDetail.participations.filter(
            (p) => p.person !== greek.PERSON_IDS.tolya,
          ),
          payments: [{ payer: greek.PERSON_IDS.tolya, amount: "186.40" }],
        }),
      ),
      http.put("*/api/expenses/:id/", async ({ request }) => {
        captured = (await request.json()) as { payments?: unknown };
        return HttpResponse.json(greek.tavernaDetail);
      }),
    );
    renderEdit();
    await waitForHydrated();
    await expandRow(user, /^Платил/);

    const select = screen.getByLabelText("Основной плательщик") as HTMLSelectElement;
    expect(within(select).getByRole("option", { name: "Толя" })).toBeInTheDocument();
    // What the DOM shows and what the state holds are the same person. This is the assertion that
    // fails without the fix — `value` falls back to the first <option> when none matches.
    expect(select.value).toBe(String(greek.PERSON_IDS.tolya));
    expect((screen.getByLabelText("Сумма плательщика — Толя") as HTMLInputElement).value).toBe(
      "186.40",
    );

    // He is still NOT a participant: the options widened, the split did not.
    await expandRow(user, /^Участвуют/);
    expect(
      within(screen.getByRole("group", { name: "Кто участвует" })).getByRole("switch", {
        name: "Толя",
      }),
    ).toHaveAttribute("aria-checked", "false");

    // …and an untouched save puts the recorded payment back where the ledger had it.
    await user.click(saveButton());
    await user.type(screen.getByLabelText("Причина правки"), "проверка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(captured).not.toBeNull());
    expect((captured as unknown as { payments: unknown }).payments).toEqual([
      { payer: greek.PERSON_IDS.tolya, amount: "186.40" },
    ]);
  });

  it("hydrates a recorded dish into «Отдельные блюда» and PUTs it straight back", async () => {
    // OVER THE WIRE, not through a seeded cache. This test used to hand the page a pre-filled
    // query because `api/dto.ts` declared neither `personal_items` nor `breakdown.personal_component`
    // and zod strips what it was not told about — so a dish sent over MSW died at the parse
    // boundary. Both keys are declared since the Ф3 merge (docs/NEXT-STEPS.md §4.1), and the
    // seeding it justified was hiding the very thing worth proving: that the ordinary network
    // response really does reach the dish rows.
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.get("*/api/expenses/:id/", () => HttpResponse.json(greek.tavernaWithDishDetail)),
      http.put("*/api/expenses/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.tavernaDetail);
      }),
    );
    renderEdit();
    await waitForHydrated();

    // Юля did not share the table's food, so the dish section is on screen — and OPEN without a
    // tap, because money the user cannot see must never be able to change the split.
    expect((screen.getByLabelText("Цена блюда — Юля") as HTMLInputElement).value).toBe("24.40");
    expect(screen.getByRole("button", { name: /^Ели 5 из 6/ })).toBeInTheDocument();

    // …and an untouched save sends it back exactly as recorded.
    await user.click(saveButton());
    await user.type(screen.getByLabelText("Причина правки"), "проверка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(captured).not.toBeNull());
    expect((captured as unknown as { personal_items: unknown }).personal_items).toEqual([
      { person: greek.PERSON_IDS.yulya, title: "Отдельно: Юля", amount: "24.40" },
    ]);
  });

  it("reads a dish owner written the brief's way (`member_id`) instead of losing the row", async () => {
    // `ExpenseDetail` tolerates BOTH spellings of the owner — the server's `person` and the Ф2
    // brief's `member_id` — and ExpenseDetailPage reads them as a pair. The hydration here used to
    // cast the whole array to `{ person: number }[]`, which silently typed away the optionality:
    // a `member_id` row hydrated with an UNDEFINED owner, giving a dish row with no avatar, no
    // name and no way back to a person.
    const wireWithBriefSpelling = {
      ...greek.tavernaWithDishDetail,
      personal_items: [
        { member_id: greek.PERSON_IDS.yulya, title: "Отдельно: Юля", amount: "24.40" },
      ],
    };
    server.use(
      http.get("*/api/expenses/:id/", () => HttpResponse.json(wireWithBriefSpelling)),
    );
    renderEdit();
    await waitForHydrated();

    expect((screen.getByLabelText("Цена блюда — Юля") as HTMLInputElement).value).toBe("24.40");
  });

  it("drops a dish row that names no owner at all", async () => {
    // Neither spelling present: there is nobody to charge and nobody to draw. Hydrating it would
    // put an ownerless row in the form and send it back on the next untouched save.
    const ownerless = {
      ...greek.tavernaWithDishDetail,
      personal_items: [{ title: "ничьё", amount: "24.40" }],
    };
    server.use(http.get("*/api/expenses/:id/", () => HttpResponse.json(ownerless)));
    renderEdit();
    await waitForHydrated();

    expect(screen.queryByLabelText(/^Цена блюда/)).toBeNull();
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

    await user.click(saveButton());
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
    await user.clear(amountField());
    await user.type(amountField(), "180.40");
    await expandRow(user, /^Платил/);
    const payerAmt = screen.getByLabelText("Сумма плательщика — Женя") as HTMLInputElement;
    await user.clear(payerAmt);
    await user.type(payerAmt, "180.40");

    await user.click(saveButton());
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

  it("an UNTOUCHED save sends the bill back byte-identical (the f2747ef regression)", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.put("*/api/expenses/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.tavernaDetail);
      }),
    );
    renderEdit();
    await waitForHydrated();

    await user.click(saveButton());
    await user.type(screen.getByLabelText("Причина правки"), "проверка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured).toEqual({
      trip: greek.TRIP_ID,
      category: greek.CATEGORY_IDS.food,
      title: "Ужин в таверне",
      date: "2026-05-02",
      total: "186.40",
      participations: greek.tavernaDetail.participations,
      // «2.0000» came back as «2» at the hydrate boundary, which is what makes an untouched save
      // submittable at all — the guard validates a by-item count with /^\d+$/.
      alcohol: [{ kind: "volume", unit_price: "27.00", qty: "2" }],
      payments: [{ payer: greek.PERSON_IDS.zhenya, amount: "186.40" }],
      // Ф2: ALWAYS present, `[]` on a dishless bill — one payload shape, one idempotency hash.
      personal_items: [],
      reason: "проверка",
    });
  });

  it("keeps the form editable when the server rejects the edit", async () => {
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

    await user.click(saveButton());
    await user.type(screen.getByLabelText("Причина правки"), "правка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    // The sheet closes so the offending section is reachable, and the rejection is routed TO that
    // section (G, the payer step) rather than becoming a page-level banner.
    await waitFor(() => expect(screen.queryByText("Сохранить изменения?")).not.toBeInTheDocument());
    const payerStep = document.querySelector('[data-step="G"]') as HTMLElement;
    // AND IT IS THE RUSSIAN COPY THAT RENDERS. This assertion used to pin the opposite — the
    // server's own «sum(payments) must equal expense total», verbatim, under a Russian field label
    // — which docs/NEXT-STEPS.md §4.5 recorded as a deliberate but unresolved trade-off with two
    // sanctioned ways out. This is the one that does not need the backend: `stepMessageFor` wins
    // whenever it has a specific sentence, and it has one for every code that resolves to a step.
    await waitFor(() =>
      expect(within(payerStep).getByRole("alert").textContent).toContain(
        "Сумма плательщиков не сходится с итогом.",
      ),
    );
    expect(within(payerStep).getByRole("alert").textContent).not.toContain("sum(payments)");
    expect(amountField().value).toBe("186.40");
  });

  it("keeps the sheet OPEN on a retryable failure, and never reopens showing a stale one", async () => {
    // Where the user can fix it decides where they stay. A 5xx is retried FROM the sheet — closing
    // it would throw away the reason just typed — and the failure must not survive the close, or
    // the next «Сохранить изменения» opens onto the last attempt's error.
    const user = userEvent.setup();
    let puts = 0;
    server.use(
      http.put("*/api/expenses/:id/", () => {
        puts += 1;
        return new HttpResponse(null, { status: 500 });
      }),
    );
    renderEdit();
    await waitForHydrated();

    await user.click(saveButton());
    await user.type(screen.getByLabelText("Причина правки"), "правка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(puts).toBe(1));
    expect(await screen.findByText(/Проверьте соединение/)).toBeInTheDocument();
    // Still open, with the typed reason intact.
    expect(screen.getByText("Сохранить изменения?")).toBeInTheDocument();
    expect((screen.getByLabelText("Причина правки") as HTMLInputElement).value).toBe("правка");

    // The sheet's own «Отмена», not the shell header's close icon of the same name.
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Отмена" }),
    );
    await waitFor(() => expect(screen.queryByText("Сохранить изменения?")).not.toBeInTheDocument());

    await user.click(saveButton());
    expect(await screen.findByText("Сохранить изменения?")).toBeInTheDocument();
    expect(screen.queryByText(/Проверьте соединение/)).not.toBeInTheDocument();
  });
});

describe("EditExpensePage — «правка из карточки» opens on the right section", () => {
  it("expands and scrolls to the section the link names", async () => {
    renderEdit({ search: "?section=alcohol" });
    await waitForHydrated();

    // Expanded WITHOUT a tap — the card asked for this section by name.
    expect(await screen.findByRole("group", { name: "Кто пил" })).toBeInTheDocument();
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalled());
  });

  it("reaches a section that owns no error code at all", async () => {
    // «Ели» has no domain rejection pointing at it, so it has no `data-step`. The anchor uses its
    // own `data-section` vocabulary precisely so a card can still link to it.
    renderEdit({ search: "?section=eaters" });
    await waitForHydrated();
    expect(await screen.findByRole("group", { name: "Кто ел общее" })).toBeInTheDocument();
  });

  it("opens at the top for a section name it does not recognise", async () => {
    renderEdit({ search: "?section=teleport" });
    await waitForHydrated();
    // Nothing expanded — a query parameter nobody understands must not stop the form opening.
    expect(screen.queryByRole("group", { name: "Кто пил" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Кто участвует" })).not.toBeInTheDocument();
  });

  it("survives a section name that would break the selector it is spliced into", async () => {
    // `?section=` is whatever a pasted URL says, and the anchor becomes a CSS attribute selector.
    // An unbalanced quote (`"]`) turns that querySelector into a SyntaxError thrown from inside an
    // effect — which takes down the whole form, not just the scroll. The allowlist in `parseAnchor`
    // is the ONLY thing standing between a URL and that selector, which is why it is an allowlist
    // and not a sanitiser.
    renderEdit({ search: "?section=%22%5D" });
    await waitForHydrated();
    expect(screen.getByRole("button", { name: /^Участвуют/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Сохранить изменения" })).toBeInTheDocument();
  });

  it("opens at the top when the card names no section", async () => {
    renderEdit();
    await waitForHydrated();
    expect(screen.queryByRole("group", { name: "Кто пил" })).not.toBeInTheDocument();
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
    expect(saveButton()).toBeDisabled();
  });

  it("a 409 on a FROZEN DEPOSIT is not read as «расход уже сохранён»", async () => {
    // Two guards share HTTP 409 on this route and mean opposite things. The replay guards say
    // «your write may already have landed»; DEPOSIT_ALREADY_RETURNED says «your write was refused,
    // in full, and here is the field that refused it» (apps/expenses/services.py::_apply_booking,
    // status pinned by tests/backend/test_expenses_review_fixes.py). The generic banner answered
    // the second with the first: nothing was written, no duplicate existed to hunt for, and the
    // person who had just unticked «залог» was told to go check the balances.
    const user = userEvent.setup();
    server.use(
      http.put("*/api/expenses/:id/", () =>
        HttpResponse.json(
          {
            code: "DEPOSIT_ALREADY_RETURNED",
            detail: "this deposit is already marked as returned; it can no longer be changed.",
          },
          { status: 409 },
        ),
      ),
    );
    renderEdit();
    await waitForHydrated();

    await user.click(saveButton());
    await user.type(screen.getByLabelText("Причина правки"), "убрал залог");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(
      await screen.findByText(/Залог уже отмечен возвращённым — его сумму и того, кто его держит/),
    ).toBeInTheDocument();
    // …and it names the way to keep the REST of the edit, which is the question the fact alone
    // leaves unanswered.
    expect(screen.getByText(/остальные правки пройдут/)).toBeInTheDocument();
    // The replay banner is false here, word for word.
    expect(screen.queryByText("Похоже, расход уже сохранён")).not.toBeInTheDocument();
    expect(screen.queryByText(/this deposit is already marked/i)).not.toBeInTheDocument();
  });

  it("a domain code with no survey step is answered from the shared map, not from the wire", async () => {
    // BOOKING_OVERPAID resolves to no step, so it becomes a page banner. The engine's own sentence
    // prints the money in RAW MINOR UNITS — «paid 55000 > price 24000» about a €550 attempt on a
    // €240 booking — which is the money-mis-statement this product exists to prevent, arriving
    // through the error channel.
    const user = userEvent.setup();
    server.use(
      http.put("*/api/expenses/:id/", () =>
        HttpResponse.json(
          {
            code: "BOOKING_OVERPAID",
            detail: "a booking cannot be paid beyond its full price (paid 55000 > price 24000)",
          },
          { status: 400 },
        ),
      ),
    );
    renderEdit();
    await waitForHydrated();

    await user.click(saveButton());
    await user.type(screen.getByLabelText("Причина правки"), "поправил сумму");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(
      await screen.findByText("Сумма больше, чем осталось внести по этой брони."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/55000/)).not.toBeInTheDocument();
  });

  it("says so plainly when the expense cannot be loaded", async () => {
    server.use(http.get("*/api/expenses/:id/", () => new HttpResponse(null, { status: 404 })));
    renderEdit();
    expect(await screen.findByText("Не удалось открыть расход")).toBeInTheDocument();
  });

  it("offers a way out when the expense cannot be loaded instead of hanging on the spinner", async () => {
    server.use(http.get("*/api/expenses/:id/", () => new HttpResponse(null, { status: 500 })));
    renderEdit();

    expect(await screen.findByText("Не удалось открыть расход")).toBeInTheDocument();
    // The old screen had no control at all here — «Загружаем расход…» forever.
    expect(screen.getByRole("button", { name: "К истории" })).toBeInTheDocument();
  });

  it('saves an untouched by-item alcohol line, whose qty the server returns as "3.0000"', async () => {
    // `qty` is a DecimalField(decimal_places=4), so a whole COUNT of shots comes back as "3.0000" —
    // and the submit guard validates a by-item quantity with /^\d+$/, correctly, because a count of
    // shots is a whole number. The string the server itself produced therefore failed the client's
    // own check, and pressing «Сохранить изменения» did nothing at all: no sheet, no request, no
    // message. The fix trims the all-zero fraction at the hydrate boundary.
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

    await user.click(saveButton());
    // The confirm sheet is the proof the guard let it through.
    expect(await screen.findByText("Сохранить изменения?")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Причина правки"), "правка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(puts).toBe(1));
  });

  it("waits for the category list before deciding whether the bill asks «кто ел»", async () => {
    // The hydrate freezes `categorySupportsAlcohol` ONCE. When the categories query had not
    // resolved, the recorded category could not be found and the fallback said false — hiding the
    // eater section and making toPayload send ate:true for EVERYONE, silently re-splitting a bill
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
    await expandRow(user, /^Ели/);
    const eaters = within(screen.getByRole("group", { name: "Кто ел общее" }));
    // …and Галя must still be marked as not eating.
    expect(eaters.getByRole("switch", { name: "Галя" })).toHaveAttribute("aria-checked", "false");

    await user.click(saveButton());
    await user.type(screen.getByLabelText("Причина правки"), "правка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as { participations: { person: number; ate: boolean }[] };
    const galya = body.participations.find((p) => p.person === greek.PERSON_IDS.galya);
    // The whole point: an untouched save must not quietly re-include her in the split.
    expect(galya?.ate).toBe(false);
  });
});

describe("the draft — «черновик новой записи живёт до записи» (Ф2 §11)", () => {
  it("survives leaving the screen and comes back on the next mount", async () => {
    const user = userEvent.setup();
    const first = renderCreate();
    await waitForCreateForm();
    await user.keyboard("100.00");
    await waitFor(() => expect(draftSlot()).not.toBeNull());

    // Leaving the screen for trip settings, a backgrounded phone, a reload — all the same thing
    // to React, and all the thing that used to throw the bill away.
    first.unmount();

    renderCreate();
    await waitForCreateForm();
    await waitFor(() => expect(amountField().value).toBe("100.00"));
  });

  it("does NOT write a draft for a form nobody has touched", async () => {
    renderCreate();
    await waitForCreateForm();
    // Seeding the roster and picking the trip's first category is the machine talking. Persisting
    // that would suppress «Как вчера» on the next open of a form that is genuinely empty.
    expect(draftSlot()).toBeNull();
  });

  it("clears the draft the moment the bill is recorded", async () => {
    const user = userEvent.setup();
    renderCreate();
    await waitForCreateForm();
    await user.keyboard("100.00");
    await waitFor(() => expect(draftSlot()).not.toBeNull());

    await user.click(screen.getByRole("button", { name: /^Записать/ }));
    await screen.findByText(/^Записано ·/);
    expect(draftSlot()).toBeNull();
  });

  it("is NEVER written in edit mode", async () => {
    const user = userEvent.setup();
    renderEdit();
    await waitForHydrated();

    await user.clear(amountField());
    await user.type(amountField(), "180.40");
    await expandRow(user, /^Участвуют/);
    await user.click(
      within(screen.getByRole("group", { name: "Кто участвует" })).getByRole("switch", {
        name: "Юля",
      }),
    );

    // An edit already has a durable record. A private unconfirmed copy of it would be a bill that
    // exists in no ledger — and an untouched «Сохранить изменения» would PUT the ghost back.
    expect(draftSlot()).toBeNull();
  });

  it("stays cleared when a key is pressed during the undo window", async () => {
    // THE DUPLICATE-WRITE PATH A REVIEWER FOUND. `onSuccess` clears the slot, but for the five
    // seconds the toast is up only the CTA is locked — every field is still live, and the draft
    // effect used to fire on any state change. One keystroke re-armed the draft with the bill that
    // had JUST been recorded, and leaving never cleared it again; the next visit to «Новый расход»
    // restored a bill that was already in the ledger, pre-filled and enabled. It would then have
    // gone in a SECOND time under a fresh Idempotency-Key — the guard that cannot catch this.
    const user = userEvent.setup();
    const first = renderCreate();
    await waitForCreateForm();
    await user.keyboard("186.40");
    await waitFor(() => expect(draftSlot()).not.toBeNull());

    await user.click(screen.getByRole("button", { name: /^Записать/ }));
    await screen.findByText("Записано · €186.40");
    expect(draftSlot()).toBeNull();

    // The bill is in the ledger. Anything typed now is typing on top of a record, not a draft.
    await user.clear(amountField());
    await user.type(amountField(), "999.00");
    await user.type(titleField(), " и ещё");
    expect(amountField().value).toBe("999.00");
    expect(draftSlot()).toBeNull();

    // …and the next open of the screen is a NEW expense, not the recorded one served back up.
    first.unmount();
    renderCreate();
    await waitForCreateForm();
    expect(amountField().value).toBe("");
    expect(screen.getByRole("button", { name: "Записать расход" })).toBeDisabled();
  });

  it("clears the slot again when the form is emptied back out", async () => {
    const user = userEvent.setup();
    renderCreate();
    await waitForCreateForm();
    await user.keyboard("100.00");
    await waitFor(() => expect(draftSlot()).not.toBeNull());

    await user.clear(amountField());
    await waitFor(() => expect(draftSlot()).toBeNull());
  });
});

describe("the undo toast — Ш6 / pattern 15", () => {
  async function record(user: ReturnType<typeof userEvent.setup>) {
    renderCreate();
    await waitForCreateForm();
    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: /^Записать/ }));
    await screen.findByText("Записано · €186.40");
  }

  it("reports the SERVER's echo of the bill, with «Отменить» beside it", async () => {
    const user = userEvent.setup();
    await record(user);
    // The amount is the server's, not the form's — a toast that reported what the form THINKS it
    // sent could claim something the ledger does not say.
    expect(screen.getByText("Записано · €186.40")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Отменить" })).toBeInTheDocument();
    // And nothing can be written twice while the window is open.
    expect(screen.getByRole("button", { name: /^Записать/ })).toBeDisabled();
  });

  it("«Отменить» soft-deletes the record with the system reason and the feed-hide request", async () => {
    const user = userEvent.setup();
    let deleted: { id: string; body: unknown } | null = null;
    server.use(
      http.delete("*/api/expenses/:id/", async ({ request, params }) => {
        deleted = { id: String(params.id), body: await request.json() };
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await record(user);
    await user.click(screen.getByRole("button", { name: "Отменить" }));

    await waitFor(() => expect(deleted).not.toBeNull());
    const call = deleted as unknown as { id: string; body: unknown };
    expect(call.id).toBe(String(greek.EXPENSE_IDS.taverna));
    // Two keys and nothing else — the reason IS the convention that makes undone rows recognisable
    // in the audit trail, and `hide_from_feed` is a REQUEST the service is free to downgrade.
    expect(call.body).toEqual({ reason: UNDO_SYSTEM_REASON, hide_from_feed: true });
    expect(UNDO_SYSTEM_REASON).toBe("отменено сразу после записи");
  });

  it("an undo hands the form back with everything still in it", async () => {
    const user = userEvent.setup();
    await record(user);
    await user.click(screen.getByRole("button", { name: "Отменить" }));

    await waitFor(() => expect(screen.queryByText(/^Записано ·/)).not.toBeInTheDocument());
    // The bill is out of the ledger, so what is on screen is an unwritten draft again — including
    // in storage, because it must survive leaving this screen exactly as it did before «Записать».
    expect(amountField().value).toBe("186.40");
    expect(screen.getByRole("button", { name: /^Записать/ })).toBeEnabled();
    await waitFor(() => expect(draftSlot()).not.toBeNull());
    expect(screen.queryByText("BALANCES HOME")).not.toBeInTheDocument();
  });

  it(
    "keeps the record, says so, and does not sail off to the balances when the undo fails",
    async () => {
      const user = userEvent.setup();
      server.use(http.delete("*/api/expenses/:id/", () => new HttpResponse(null, { status: 500 })));
      await record(user);
      await user.click(screen.getByRole("button", { name: "Отменить" }));

      expect(await screen.findByText("Отмена не прошла")).toBeInTheDocument();
      // An undo that silently "succeeds" while the bill stays in the ledger is the one outcome
      // worse than no undo at all — so the toast stays up and the screen does not navigate away
      // from it. Waited out PAST the five seconds the toast would otherwise have run, because a
      // failure that is merely slower than the timer is not a failure that has been handled.
      await new Promise((r) => setTimeout(r, 5600));
      expect(screen.getByText("Записано · €186.40")).toBeInTheDocument();
      expect(screen.getByText("Отмена не прошла")).toBeInTheDocument();
      expect(screen.queryByText("BALANCES HOME")).not.toBeInTheDocument();
    },
    20000,
  );

  it("reports what the SERVER stored, not what the form thinks it sent", async () => {
    // The project's core rule at its smallest visible point: the client never presents its own
    // figure as authoritative. If the server normalised, clamped or re-rounded the bill, the toast
    // says what is IN THE LEDGER — the number an «Отменить» would be undoing.
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/", () =>
        HttpResponse.json(
          {
            ...greek.tavernaDetail,
            expense: { ...greek.tavernaDetail.expense, total: "186.00" },
          },
          { status: 201 },
        ),
      ),
    );
    renderCreate();
    await waitForCreateForm();
    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: /^Записать/ }));

    expect(await screen.findByText("Записано · €186.00")).toBeInTheDocument();
    expect(screen.queryByText("Записано · €186.40")).not.toBeInTheDocument();
  });

  it("treats a 409 as already undone rather than as a failure", async () => {
    // The delete landed and the response was lost, or a second device did it. Telling the user
    // their undo failed would send them hunting for a row that is not there.
    const user = userEvent.setup();
    server.use(
      http.delete("*/api/expenses/:id/", () =>
        HttpResponse.json({ code: "ALREADY_DISABLED", detail: "already disabled" }, { status: 409 }),
      ),
    );
    await record(user);
    await user.click(screen.getByRole("button", { name: "Отменить" }));

    await waitFor(() => expect(screen.queryByText(/^Записано ·/)).not.toBeInTheDocument());
    expect(screen.queryByText("Отмена не прошла")).not.toBeInTheDocument();
  });

  it(
    "runs for five seconds and only THEN leaves for the balances",
    async () => {
      const user = userEvent.setup();
      await record(user);

      // THREE seconds in, the undo is still on offer and the route has not changed. Three, not a
      // token few hundred milliseconds: the primitive's own default is 2.4s, so anything shorter
      // would pass just as happily against a toast that never asked for five (Ш6: «тост 5с»). This
      // is also the whole reason the navigation moved onto the toast — the old 700ms hop unmounted
      // the screen before «Отменить» could ever be pressed.
      await new Promise((r) => setTimeout(r, 3200));
      expect(screen.getByRole("button", { name: "Отменить" })).toBeInTheDocument();
      expect(screen.queryByText("BALANCES HOME")).not.toBeInTheDocument();

      expect(
        await screen.findByText("BALANCES HOME", undefined, { timeout: 8000 }),
      ).toBeInTheDocument();
    },
    20000,
  );
});

describe("«Как вчера» — Ш0 / pattern 16", () => {
  /**
   * Only `Date` is faked — `setTimeout` stays real, so RTL and user-event behave normally. The
   * Greek fixture's newest food bill was WRITTEN at 2026-05-02T20:15:00Z; standing the clock a few
   * hours later puts it inside the 48-hour window, and a few days later puts it outside.
   */
  function atClock(iso: string) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  }

  it("offers the last meal's composition on an empty form", async () => {
    atClock("2026-05-03T12:00:00Z");
    renderCreate();
    await waitForCreateForm();

    expect(await screen.findByText("Как вчера")).toBeInTheDocument();
    // The head word depends on the local meal window the bill was WRITTEN in, which depends on the
    // machine's timezone; the composition does not.
    expect(screen.getByText(/ели все, пили Женя, Толя, Тимофей и Юля$/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Применить" })).toBeInTheDocument();
  });

  it("applies nothing without a tap", async () => {
    atClock("2026-05-03T12:00:00Z");
    const user = userEvent.setup();
    renderCreate();
    await waitForCreateForm();
    await screen.findByText("Как вчера");

    // The row is on screen and the form is still the form's own default: nobody drinks.
    expect(screen.getByRole("button", { name: "Алкоголь — нет" })).toBeInTheDocument();
    await expandRow(user, /^Алкоголь/);
    const drinkers = within(screen.getByRole("group", { name: "Кто пил" }));
    expect(drinkers.getByRole("switch", { name: "Женя" })).toHaveAttribute("aria-checked", "false");
  });

  it("«Применить» copies the composition and NOT one amount from it", async () => {
    atClock("2026-05-03T12:00:00Z");
    const user = userEvent.setup();
    renderCreate();
    await waitForCreateForm();
    await screen.findByText("Как вчера");

    await user.click(screen.getByRole("button", { name: "Применить" }));

    // The four drinkers of the taverna bill came across…
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Алкоголь — пили четверо/ })).toBeInTheDocument(),
    );
    await expandRow(user, /^Алкоголь/);
    const drinkers = within(screen.getByRole("group", { name: "Кто пил" }));
    expect(drinkers.getByRole("switch", { name: "Женя" })).toHaveAttribute("aria-checked", "true");
    expect(drinkers.getByRole("switch", { name: "Галя" })).toHaveAttribute("aria-checked", "false");
    // …and NOT €186.40, NOT the €54.00 of drinks. «Остаётся ввести сумму» — that is the feature.
    expect(amountField().value).toBe("");
    expect((screen.getByLabelText("Сумма алкоголя из счёта") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Записать расход" })).toBeDisabled();
  });

  it("stands down once the form is no longer empty", async () => {
    atClock("2026-05-03T12:00:00Z");
    const user = userEvent.setup();
    renderCreate();
    await waitForCreateForm();
    await screen.findByText("Как вчера");

    await user.keyboard("42.00");
    // «в пустой форме» is its own precondition — re-applying over an entry in progress would
    // rewrite a table the user has already adjusted.
    await waitFor(() => expect(screen.queryByText("Как вчера")).not.toBeInTheDocument());
  });

  it("is absent when the newest food bill is older than 48 hours", async () => {
    atClock("2026-05-06T12:00:00Z");
    renderCreate();
    await waitForCreateForm();
    // Give the accelerator's own fetch every chance to resolve before claiming it is not there.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Участвуют/ })).toBeInTheDocument(),
    );
    expect(screen.queryByText("Как вчера")).not.toBeInTheDocument();
  });

  it("is absent in EDIT mode, where there is nothing empty to accelerate", async () => {
    atClock("2026-05-03T12:00:00Z");
    renderEdit();
    await waitForHydrated();
    expect(screen.queryByText("Как вчера")).not.toBeInTheDocument();
  });
});
