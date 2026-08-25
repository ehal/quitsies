// AddExpensePage.test.tsx — the Ф2 form v2, proven at the SCREEN level against the Greek-trip
// fixtures (RTL + MSW + user-event). The pure layer is pinned in its own suites (autoTitle,
// payerBalance, componentClamps, tally, expenseFormReducer, toPayload, formSections); what is
// proven HERE is only what emerges when they are wired together:
//
//   1. THE HEADLINE. A typical dinner — everyone eats, two drink — costs FIVE in-form pointer
//      interactions and TWO typed numbers, with no typed text at all, and produces an exact POST
//      body. (The sixth tap of the design's «6 тапов» is the «+» that opened this screen, which
//      lives in the nav, not in this component.)
//   2. The CTA: disabled without an amount, labelled with the live amount, and carrying the live
//      coverage subtext — whose per-head figure never appears without its «ориентир» disclaimer.
//   3. Auto-balance end to end: a co-payer types 86.40 on a €186.40 bill and the primary shows
//      100.00 without anyone touching it (Ш5).
//   4. The clamps AT THE UI LAYER: alcohol is bounded by what the dishes have not claimed and a
//      dish by what alcohol has not.
//   5. Domain-400 → section routing, including the three DISH codes, whose anchor and render site
//      did not exist before this change (docs/NEXT-STEPS.md §4.5 — they would have shown SILENCE).
//   6. The submit guards that keep an over-precise or missing money string from becoming a raw
//      English DRF 400.
//
// The page reads useActiveTrip() (persons/currency/minorUnits) and useSession() (which participant
// the viewer claimed → the default payer), so every render mounts the real /trips/:tripId/* layout
// route over the shared MSW server. window.scrollTo is stubbed (jsdom has no layout) so the
// "window.scrollTo, never the element focus-scroll API" contract stays observable.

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

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const utils = render(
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
                    <Route path="settings" element={<div>SETTINGS SCREEN</div>} />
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

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * A fixed clock for the headline, built from LOCAL components and never from a `Z` literal:
 * `mealForTime` and `formatLocalDay` both read a LOCAL clock, so "2026-08-21T20:15:00Z" would name a
 * different meal — and, west of Greenwich, a different calendar day — in every timezone the suite
 * runs in (lastLikeYesterday.test.ts states the same rule in capitals). Friday 21.08.2026 20:15 is
 * inside the «Ужин» window.
 */
const FRIDAY_DINNER = new Date(2026, 7, 21, 20, 15, 0);
const FRIDAY_DINNER_DAY = "2026-08-21";

/** The amount card's big field — first on the screen and focused on open (Ш1). */
const amountField = () => screen.getByLabelText("Сумма по чеку") as HTMLInputElement;

/** The auto-title field inside the amount card (pattern 12). */
const titleField = () => screen.getByLabelText("Название расхода") as HTMLInputElement;

/** The record button, whatever it currently calls itself. */
const cta = () => screen.getByRole("button", { name: /^(Записать|Сохраняю)/ });

/**
 * The payment counter's live region, addressed through the section that owns it.
 *
 * A bare `getByRole("status")` is ambiguous on this screen and has to stay that way: the reconcile
 * notice mounts a SECOND `role="status"` region, permanently and deliberately — a live region that
 * appears together with its first message is routinely missed by screen readers, so it is on the
 * page from the first paint with nothing in it. Both regions are real, and each one is queried
 * through the section it belongs to.
 */
const paymentCounter = () =>
  within(document.querySelector('[data-section="payers"]') as HTMLElement).getByRole("status");

/**
 * The reconcile notice, or null. Deliberately found among the LIVE REGIONS rather than by its own
 * text: half the claim is that what it says is announced, so a query that could pass against a
 * plain `<div>` would not be testing the thing.
 */
const reconcileNotice = () =>
  screen.queryAllByRole("status").find((el) => el.textContent?.includes("пересчитаны")) ?? null;

/** Wait until the roster has arrived and the fact rows are on screen. */
async function waitForForm() {
  await screen.findByRole("button", { name: /^Участвуют/ });
}

/** Wait until the trip's own category chips have resolved and one is selected (UX-10). */
async function waitForCategories() {
  // 5s, not the 1000ms default. Whichever describe runs FIRST in this file pays the cold-start cost
  // — module graph, MSW boot, the first React render — and the default budget expires with «Еда»
  // still aria-checked=false. It surfaced when a recovered describe was inserted at the top of the
  // file: that test went red in the full suite and green standalone, while the very next test using
  // this same helper passed in the same run. A per-file ordering accident, not pollution and not a
  // product defect — so the fix belongs in the budget, and raising it here hardens all ~30 callers.
  await waitFor(
    () =>
      expect(
        within(screen.getByRole("radiogroup", { name: "Категория" })).getByRole("radio", {
          name: "Еда",
        }),
      ).toHaveAttribute("aria-checked", "true"),
    { timeout: 5000 },
  );
}

describe("AddExpensePage — the trip's own category list (UX-10)", () => {
  // RECOVERED AT THE Ф2/Ф6 MERGE. The old form had this assertion; the v2 rewrite dropped the
  // whole describe it lived in, and Ф6's ONLY change to this file was a line inside it (adding
  // «Жильё» as a fourth default). Re-pointed at the v2 radiogroup rather than lost with the file
  // it was written for.
  it("offers the trip's own categories, «Жильё» included, and never a REMOVED one", async () => {
    renderPage();
    await waitForCategories();
    const tiles = within(screen.getByRole("radiogroup", { name: "Категория" }))
      .getAllByRole("radio")
      .map((b) => b.textContent);
    // Ф6 added «Жильё» (kind: "stay") as a fourth DEFAULT category, so the picker is five tiles
    // wide here: the four active seeds plus the trip's own «Паром». «Такси» is `status:"disabled"`
    // and is filtered out, which is what this assertion has always been about.
    expect(tiles).toEqual(["Еда", "Магазин", "Экскурсии", "Паром", "Жильё"]);
    expect(tiles).not.toContain("Такси");
  });

  it("offers «Своя» as a link to the trip's settings screen", async () => {
    renderPage();
    await waitForCategories();
    // You notice you need «Паром» while entering the ferry ticket — that is where the door to the
    // category list has to be.
    expect(screen.getByRole("link", { name: "Своя категория" })).toHaveAttribute(
      "href",
      `/trips/${greek.TRIP_ID}/settings`,
    );
  });
});

describe("AddExpensePage — a roster with nobody in it", () => {
  it("refuses to draw the survey over an empty roster, and points at the door that fixes it", async () => {
    // The EDIT path has refused this since it was written. CREATE drew the whole survey over
    // nobody: every participant block empty, «Записать» live, and the only thing between the tap
    // and a 400 was the server. Reachable without contrivance — settings removes participants one
    // at a time and does not refuse the last one.
    const user = userEvent.setup();
    server.use(
      http.get("*/api/persons/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );
    renderPage();

    expect(await screen.findByText("В поездке нет участников")).toBeInTheDocument();
    // Not merely a warning ABOVE a working form: the form must not be there at all.
    expect(screen.queryByRole("button", { name: /Записать/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Категория" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Добавить участников" }));
    expect(await screen.findByText("SETTINGS SCREEN")).toBeInTheDocument();
  });
});

describe("AddExpensePage — the headline: a typical dinner is 5 in-form taps and 2 numbers", () => {
  it("records the bill with five pointer interactions, no typed text, and an exact POST body", async () => {
    // Pin the clock BEFORE the mount: `initialFormState` reads `new Date()` ONCE, at mount, for
    // both «сегодня» and the meal window. Only `Date` is faked, so `setTimeout` stays real and
    // RTL/user-event behave normally — the same `toFake` the «Как вчера» suite below uses.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FRIDAY_DINNER);
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    let idemHeader: string | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        idemHeader = request.headers.get("Idempotency-Key");
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );

    // Every pointer interaction in the form goes through here, so the count is the test.
    let taps = 0;
    const tap = async (el: Element) => {
      taps += 1;
      await user.click(el);
    };

    renderPage();
    await waitForForm();
    await waitForCategories();

    // TAP 0 — «Сумма первая, в фокусе при открытии»: the field is already focused, so the bill
    // total is typed with no tap at all. `keyboard` (not `type`) is what proves it: it goes to
    // whatever holds focus.
    expect(document.activeElement).toBe(amountField());
    await user.keyboard("186.40"); // NUMBER 1 of 2
    expect(amountField().value).toBe("186.40");

    // TAP 1 — «Алкоголь — нет» opens the section AND is the «включить» of the tap table.
    await tap(screen.getByRole("button", { name: "Алкоголь — нет" }));

    // TAPS 2 and 3 — the two drinkers.
    const drinkerFaces = within(screen.getByRole("group", { name: "Кто пил" }));
    await tap(drinkerFaces.getByRole("switch", { name: "Женя" }));
    await tap(drinkerFaces.getByRole("switch", { name: "Толя" }));

    // TAP 4 — the alcohol amount field, then NUMBER 2 of 2.
    const alcohol = screen.getByLabelText("Сумма алкоголя из счёта") as HTMLInputElement;
    await tap(alcohol);
    await user.keyboard("54.00");
    expect(alcohol.value).toBe("54.00");

    // The title was never touched — it wrote itself (pattern 12), and it is what gets submitted.
    // The optional «о» is LOAD-BEARING and must not be tidied away: `autoTitle.ts` stores the
    // preposition together with the weekday because Russian needs «во» before «вторник» (the «вт»
    // cluster) and «в» on the other six days. This assertion reads the REAL system clock, so a
    // regex that only accepts «в » is green six days a week and red every Tuesday — which is
    // exactly how it reached master.
    const autoTitle = titleField().value;
    // AN EXACT STRING, AND THE PINNED CLOCK ABOVE IS WHAT BUYS IT. This used to be a shape regex
    // reading the REAL system clock — `/^(Завтрак|Обед|Ужин|Поздний ужин) в .+, \d{2}\.\d{2}$/` —
    // and it was green six days a week and RED EVERY TUESDAY: `autoTitle.ts` keeps the preposition
    // with the weekday because Russian needs «во» before «вторник» (the «вт» cluster), and « в »
    // cannot match «во вторник». It reached master that way and survived five review rounds,
    // because the day it fails is a property of the calendar, not of the diff. The grammar itself
    // is pinned one level down in autoTitle.test.ts (all seven weekdays); what THIS assertion owes
    // the suite is that the field filled itself and that the same string reaches the POST body.
    expect(autoTitle).toBe("Ужин в пятницу, 21.08");

    // TAP 5 — «Записать €186.40».
    await tap(screen.getByRole("button", { name: "Записать €186.40" }));

    // OUT-OF-UNIT, flagged: F7/F8 replaced the v1 success toast with the Ш6 undo toast, whose copy
    // is the SERVER's echo of what it stored. Same claim (the write landed), v2 vocabulary.
    expect(await screen.findByText("Записано · €186.40")).toBeInTheDocument();
    await waitFor(() => expect(captured).not.toBeNull());

    // FIVE taps in the form. The design's sixth is the «+» that opened the screen.
    expect(taps).toBe(5);

    // THE EXACT BODY — the real composite shape, money as strings, `person`/`payer` key names,
    // and `personal_items: []` rather than an omitted key.
    expect(captured).toEqual({
      trip: greek.TRIP_ID,
      category: greek.CATEGORY_IDS.food,
      title: autoTitle,
      // The pinned day, NOT a fresh `formatLocalDay(new Date())`: the component captured `today`
      // once at mount and this assertion runs seconds later, so recomputing it here made the test
      // fail whenever a run happened to straddle local midnight.
      date: FRIDAY_DINNER_DAY,
      total: "186.40",
      participations: [
        { person: greek.PERSON_IDS.zhenya, ate: true, drank: true },
        { person: greek.PERSON_IDS.galya, ate: true, drank: false },
        { person: greek.PERSON_IDS.tolya, ate: true, drank: true },
        { person: greek.PERSON_IDS.vika, ate: true, drank: false },
        { person: greek.PERSON_IDS.timofey, ate: true, drank: false },
        { person: greek.PERSON_IDS.yulya, ate: true, drank: false },
      ],
      // «Сумма одним числом» = ONE «по объёму × 1» position on the wire.
      alcohol: [{ kind: "volume", unit_price: "54.00", qty: "1" }],
      // Nobody touched the payer: the elastic primary took the whole bill (invariant 8).
      payments: [{ payer: greek.PERSON_IDS.zhenya, amount: "186.40" }],
      personal_items: [],
    });
    expect(typeof idemHeader).toBe("string");
    expect((idemHeader as unknown as string).length).toBeGreaterThan(0);
  });

  it("invalidates the server-owned views and opens the undo window", async () => {
    const user = userEvent.setup();
    const { invalidateSpy } = renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("100.00");
    await user.click(cta());

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["balances", greek.TRIP_ID] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["history", greek.TRIP_ID] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["reports", greek.TRIP_ID] });
    });
    // OUT-OF-UNIT, flagged: the route no longer changes at 700ms. F7/F8 made the write's five-second
    // undo toast the ONLY place a successful create navigates from — an undo the router can unmount
    // is not an undo — so what lands here is the toast, and «then balances» is pinned in
    // EditExpensePage.test.tsx («the undo toast» suite), which is willing to wait the five seconds.
    expect(await screen.findByText("Записано · €186.40")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Отменить" })).toBeInTheDocument();
  });
});

describe("AddExpensePage — the CTA and its live subtext", () => {
  it("is disabled until there is an amount, then names the amount it will record", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    // «Кнопка disabled без суммы» — and it says what it would do, not what is missing.
    expect(screen.getByRole("button", { name: "Записать расход" })).toBeDisabled();

    await user.keyboard("186.40");

    const record = screen.getByRole("button", { name: "Записать €186.40" });
    expect(record).toBeEnabled();

    // …and it TRACKS the amount rather than being computed once. (It renders the parsed value, so
    // «42» reads «€42.00» — the button says what will actually be recorded, not what was typed.)
    await user.clear(amountField());
    await user.keyboard("42");
    expect(screen.getByRole("button", { name: "Записать €42.00" })).toBeInTheDocument();
  });

  it("carries the live coverage subtext «сегодня · на шестерых · по €31.07»", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    expect(screen.getByText("сегодня · на шестерых · по €31.07")).toBeInTheDocument();

    // It is LIVE on both halves: excluding a participant changes the head count AND the estimate.
    await user.click(screen.getByRole("button", { name: /^Участвуют/ }));
    await user.click(
      within(screen.getByRole("group", { name: "Кто участвует" })).getByRole("switch", {
        name: "Юля",
      }),
    );
    expect(screen.getByText("сегодня · на пятерых · по €37.28")).toBeInTheDocument();

    // …and on the date word.
    await user.click(screen.getByRole("button", { name: /^Дата:/ }));
    await user.click(screen.getByRole("radio", { name: "Вчера" }));
    expect(screen.getByText("вчера · на пятерых · по €37.28")).toBeInTheDocument();
  });

  it("never shows the per-head estimate without its «ориентир» disclaimer", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    // Nothing to estimate yet → no estimate anywhere, and no disclaimer either.
    expect(screen.queryByText(/ориентир/)).not.toBeInTheDocument();

    await user.keyboard("186.40");

    // The estimate appears in the fact row and in the CTA subtext — and the sentence that says the
    // client does not decide the split appears with it. The client NEVER presents its own money as
    // authoritative (CLAUDE.md core value).
    expect(screen.getByRole("button", { name: "Участвуют все 6 · по €31.07" })).toBeInTheDocument();
    expect(
      screen.getByText("«по €31.07» — ориентир; точные доли посчитает сервер"),
    ).toBeInTheDocument();
  });

  it("keeps the disclaimer when the ONLY estimate left is the alcohol one", async () => {
    // THE REACHABLE STATE A REVIEWER FOUND. The disclaimer used to be gated on the PARTICIPANT
    // estimate, which exists only while the total is positive — but the per-drinker caption and the
    // mint sentence are gated on the ALCOHOL amount instead. Clear «Сумма по чеку» with alcohol
    // already entered and the screen carried client-computed money with nothing saying it was an
    // ориентир: exactly what CLAUDE.md's core value forbids the client to do.
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: "Алкоголь — нет" }));
    const drinkers = within(screen.getByRole("group", { name: "Кто пил" }));
    await user.click(drinkers.getByRole("switch", { name: "Женя" }));
    await user.click(drinkers.getByRole("switch", { name: "Толя" }));
    await user.type(screen.getByLabelText("Сумма алкоголя из счёта"), "54.00");

    // Now the bill total goes — a correction that starts by emptying the field.
    await user.clear(amountField());

    // The participant estimate is gone with it: no fact-row figure, no CTA subtext.
    expect(screen.getByRole("button", { name: "Участвуют все 6" })).toBeInTheDocument();
    expect(screen.queryByText(/^сегодня · на шестерых/)).not.toBeInTheDocument();

    // …but the per-drinker one is still on screen, and it is still the CLIENT's arithmetic.
    expect(screen.getByText("€27.00")).toBeInTheDocument();
    expect(screen.getByText("алкоголь €54.00 на двоих")).toBeInTheDocument();
    expect(
      screen.getByText("«по €27.00 на пившего» — ориентир; точные доли посчитает сервер"),
    ).toBeInTheDocument();
  });

  it("says nothing about an ориентир it is not showing", async () => {
    // The other half of the same gate: the per-drinker figure EXISTS as soon as there is alcohol
    // and a drinker, but it is DRAWN only inside the expanded one-number card. Collapse the card
    // and the disclaimer must go with the figure it is about — a disclaimer quoting a number that
    // is not on screen is its own kind of noise.
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: "Алкоголь — нет" }));
    await user.click(
      within(screen.getByRole("group", { name: "Кто пил" })).getByRole("switch", { name: "Женя" }),
    );
    await user.type(screen.getByLabelText("Сумма алкоголя из счёта"), "54.00");
    await user.clear(amountField());
    expect(
      screen.getByText("«по €54.00 на пившего» — ориентир; точные доли посчитает сервер"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Алкоголь/ }));
    expect(screen.getByRole("button", { name: "Алкоголь — €54.00, на одного" })).toBeInTheDocument();
    expect(screen.queryByText(/ориентир/)).not.toBeInTheDocument();
  });
});

describe("AddExpensePage — the fact rows (pattern 3)", () => {
  it("states the value in the accessible name and carries aria-expanded", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    // The four defaults, verbatim from Ш1: «участвуют все, едят все, алкоголь не пьёт никто,
    // платит автор всей суммой». The name is the FACT — never «настроить».
    const participants = screen.getByRole("button", { name: "Участвуют все 6" });
    expect(participants).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Ели все 6" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Алкоголь — нет" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Платил Женя (вы) · вся сумма" }),
    ).toBeInTheDocument();

    // «Отдельные блюда» is absent until somebody's «ел» is cleared.
    expect(screen.queryByRole("button", { name: /Отдельные блюда/ })).not.toBeInTheDocument();

    await user.click(participants);
    // «после правки блок ОСТАЁТСЯ раскрытым» — the header keeps announcing expanded.
    expect(screen.getByRole("button", { name: /^Кто участвует/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("spells a multi-payer row «Платили двое» — the artboard's nominative, not «двоих»", async () => {
    // The count used to be `headCountPhrase(n).replace("на ", "")`, which strips the preposition off
    // a GENITIVE phrase built for a different sentence («алкоголь €54.00 на двоих»). What is left is
    // the wrong case for a subject: the row read «Платили двоих» against an artboard that reads
    // «Платили двое». Both are correct Russian and only one of them is the copy.
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: /^Платил/ }));
    await user.click(screen.getByRole("button", { name: "Добавить плательщика" }));
    // Collapse it again — the FACT ROW is where the head count is spelled out.
    await user.click(screen.getByRole("button", { name: /^Кто платил/ }));

    expect(screen.getByRole("button", { name: /^Платили двое/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Платили двоих/ })).not.toBeInTheDocument();
  });

  it("reveals «Отдельные блюда» when an eater checkbox is cleared, above «Алкоголь»", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.click(screen.getByRole("button", { name: "Ели все 6" }));
    await user.click(
      within(screen.getByRole("group", { name: "Кто ел общее" })).getByRole("switch", {
        name: "Юля",
      }),
    );

    // The section appears AND opens itself — the user just answered the question it asks about.
    const dishes = screen.getByRole("button", { name: /^Отдельные блюда/ });
    expect(dishes).toHaveAttribute("aria-expanded", "true");

    // Fixed section order: «Отдельные блюда» sits BEFORE «Алкоголь» (the flow footnote; Ш4 draws
    // it that way, and Ш3 omits it only because that bill has no dish).
    const anchors = Array.from(document.querySelectorAll("[data-step]")).map((el) =>
      el.getAttribute("data-step"),
    );
    expect(anchors).toEqual(["A", "B", "DISH", "E F", "G"]);
  });
});

describe("AddExpensePage — payer auto-balance, end to end (Ш5)", () => {
  it("a co-payer types 86.40 and the primary shows 100.00 without being touched", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: /^Платил/ }));
    await user.click(screen.getByRole("button", { name: "Добавить плательщика" }));

    // The new row defaults to the next included member; make it Толя, as the artboard draws.
    await user.selectOptions(
      screen.getByLabelText("Соплательщик"),
      String(greek.PERSON_IDS.tolya),
    );
    const coPayer = screen.getByLabelText("Сумма плательщика — Толя") as HTMLInputElement;
    await user.clear(coPayer);
    await user.type(coPayer, "86.40");

    // «Толя ввёл 86.40 при чеке 186.40 → у Жени само 100.00» — nobody touched Женя's field.
    expect((screen.getByLabelText("Сумма плательщика — Женя") as HTMLInputElement).value).toBe(
      "100.00",
    );
    // The primary is still DERIVED: the badge reads «авто», not «вручную».
    expect(screen.getByText("авто")).toBeInTheDocument();
    expect(screen.queryByText("вручную")).not.toBeInTheDocument();
    // …and the counter goes mint.
    expect(paymentCounter()).toHaveTextContent(
      "оплачено €186.40 из €186.40 — сходится",
    );
    // Nothing to level up on a bill that reconciles.
    expect(screen.queryByRole("button", { name: "Выровнять" })).not.toBeInTheDocument();
  });

  it("a manual edit of the primary freezes the balance, and «Выровнять» tops it back up", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: /^Платил/ }));

    const primary = screen.getByLabelText("Сумма плательщика — Женя") as HTMLInputElement;
    await user.clear(primary);
    await user.type(primary, "90.00");

    // «Ручная правка основного замораживает авто-баланс (бейдж «вручную»)».
    expect(screen.getByText("вручную")).toBeInTheDocument();
    expect(paymentCounter()).toHaveTextContent(
      "оплачено €90.00 из €186.40 · осталось €96.40",
    );

    await user.click(screen.getByRole("button", { name: "Выровнять" }));

    expect((screen.getByLabelText("Сумма плательщика — Женя") as HTMLInputElement).value).toBe(
      "186.40",
    );
    expect(paymentCounter()).toHaveTextContent(
      "оплачено €186.40 из €186.40 — сходится",
    );
    // …and the badge is back to «авто» — the elastic primary took over again.
    expect(screen.getByText("авто")).toBeInTheDocument();
  });
});

describe("AddExpensePage — «блюда + алкоголь ≤ суммы чека», clamped at the UI layer", () => {
  /** Reveal «Отдельные блюда» by clearing Юля's «ел», then add one empty dish row. */
  async function revealDishRow(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Ели все 6" }));
    await user.click(
      within(screen.getByRole("group", { name: "Кто ел общее" })).getByRole("switch", {
        name: "Юля",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Ещё блюдо" }));
  }

  it("clamps a dish by what alcohol and the bill leave", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: "Алкоголь — нет" }));
    await user.type(screen.getByLabelText("Сумма алкоголя из счёта"), "54.00");
    await revealDishRow(user);

    const price = screen.getByLabelText("Цена блюда — Юля") as HTMLInputElement;
    await user.type(price, "500");

    // 186.40 − 54.00 = 132.40 is all that is left for dishes; the field is rewritten to the bound
    // rather than being allowed to describe a bill that cannot exist.
    expect(price.value).toBe("132.40");
  });

  it("clamps the alcohol sum by what the dishes have not claimed", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await revealDishRow(user);
    await user.type(screen.getByLabelText("Цена блюда — Юля"), "24.40");

    await user.click(screen.getByRole("button", { name: /^Алкоголь/ }));
    const alcohol = screen.getByLabelText("Сумма алкоголя из счёта") as HTMLInputElement;
    await user.type(alcohol, "500");

    expect(alcohol.value).toBe("162.00"); // 186.40 − 24.40
  });

  it("submits the dish under the real wire key (`personal_items[].person`)", async () => {
    const user = userEvent.setup();
    let captured: { personal_items?: unknown } | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        captured = (await request.json()) as { personal_items?: unknown };
        return HttpResponse.json(greek.tavernaWithDishDetail, { status: 201 });
      }),
    );
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await revealDishRow(user);
    await user.type(screen.getByLabelText("Цена блюда — Юля"), "24.40");
    await user.click(cta());

    await waitFor(() => expect(captured).not.toBeNull());
    // `person`, NOT the brief's `member_id` (docs/NEXT-STEPS.md §4.1); no `title`, because the
    // «Отдельно: Юля» on screen is a PLACEHOLDER nobody typed.
    expect((captured as unknown as { personal_items: unknown[] }).personal_items).toEqual([
      { person: greek.PERSON_IDS.yulya, amount: "24.40" },
    ]);
  });
});

// --------------------------------------------------------------------------- //
// Correcting the bill total: the money survives the retype, and what the form   //
// moves by itself is NAMED. (The blocker two reviewers found, at the screen.)    //
// --------------------------------------------------------------------------- //
//
// The reducer stopped destroying money mid-retype and started reporting what it moved; nothing
// consumed either half. These are the two claims that only exist once the page is wired: that the
// bound is applied when the EDIT ENDS (a blur, not a keystroke), and that the person whose number
// was rewritten is told so, out loud, in a live region, with a way to dismiss it.
describe("AddExpensePage — a corrected total, and the notice that names what it moved", () => {
  /** Женя fronts €186.40 and Толя puts in €86.40 of it — the bill from the design's own example. */
  async function billWithCoPayer(user: ReturnType<typeof userEvent.setup>) {
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: /^Платил/ }));
    await user.click(screen.getByRole("button", { name: "Добавить плательщика" }));
    await user.selectOptions(
      screen.getByLabelText("Соплательщик"),
      String(greek.PERSON_IDS.tolya),
    );
    const coPayer = screen.getByLabelText("Сумма плательщика — Толя") as HTMLInputElement;
    await user.clear(coPayer);
    await user.type(coPayer, "86.40");
    return coPayer;
  }

  it("leaves the typed money ALONE while the total is being retyped", async () => {
    const user = userEvent.setup();
    const coPayer = await billWithCoPayer(user);

    // Select-all-then-retype: the field passes through empty and then through «5» — five euros,
    // a bill that holds none of Толя's €86.40. Clamping THERE is what used to shred the form.
    await user.clear(amountField());
    expect(coPayer.value).toBe("86.40");
    await user.type(amountField(), "5");
    expect(coPayer.value).toBe("86.40");
    // …and nothing has been announced, because nothing has happened.
    expect(reconcileNotice()).toBeNull();

    await user.type(amountField(), "0.00");
    expect(amountField().value).toBe("50.00");
    expect(coPayer.value).toBe("86.40");
  });

  it("applies the bound when the edit ENDS, and says whose number it moved", async () => {
    const user = userEvent.setup();
    const coPayer = await billWithCoPayer(user);

    await user.clear(amountField());
    await user.type(amountField(), "50.00");
    // Leaving the field is the commit — «внимание ушло с суммы, правка закончена».
    await user.tab();

    // The bill can no longer hold €86.40, so it holds €50.00 — and the form SAYS so, naming Толя
    // rather than letting his field change under his hands.
    expect(coPayer.value).toBe("50.00");
    const notice = reconcileNotice();
    expect(notice).not.toBeNull();
    expect(notice).toHaveTextContent("Сумма чека изменилась — эти суммы пересчитаны:");
    expect(notice).toHaveTextContent("Толя → €50.00");
    // It is a NOTICE, not an error: `role="status"`, announced politely, never `role="alert"`.
    expect(notice).toHaveAttribute("aria-live", "polite");
  });

  it("names the alcohol too, and reads it out of a live region that was already there", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForForm();
    await waitForCategories();

    // The live region is on the page from the first paint, with nothing in it — one that appears
    // together with its first message is routinely missed by screen readers.
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: "Алкоголь — нет" }));
    await user.type(screen.getByLabelText("Сумма алкоголя из счёта"), "54.00");

    await user.clear(amountField());
    await user.type(amountField(), "30.00");
    await user.tab();

    expect((screen.getByLabelText("Сумма алкоголя из счёта") as HTMLInputElement).value).toBe(
      "30.00",
    );
    expect(reconcileNotice()).toHaveTextContent("Алкоголь → €30.00");
  });

  it("«Понятно» clears the notice — and does NOT put the money back", async () => {
    const user = userEvent.setup();
    const coPayer = await billWithCoPayer(user);

    await user.clear(amountField());
    await user.type(amountField(), "50.00");
    await user.tab();
    const notice = reconcileNotice() as HTMLElement;
    expect(notice).not.toBeNull();

    await user.click(within(notice).getByRole("button", { name: "Понятно" }));

    // Dismissing is «прочитал», not «отмени»: the bound stands, the report is history.
    expect(reconcileNotice()).toBeNull();
    expect(coPayer.value).toBe("50.00");
    expect(amountField().value).toBe("50.00");
  });

  it("a PASTED «€186.40» costs the alcohol nothing, and is refused at the amount card", async () => {
    // The whole loss, end to end, in the order it actually happens: the bill is entered, the person
    // goes back to the amount field and pastes the figure out of a notes app WITH THE SYMBOL, then
    // touches something else. The parser cannot read «€186.40», and the commit used to take that
    // as a €0.00 bill and zero the €54.00 alcohol — two sections below the field being looked at.
    const user = userEvent.setup();
    let posted = 0;
    server.use(
      http.post("*/api/expenses/", () => {
        posted += 1;
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: "Алкоголь — нет" }));
    await user.click(
      within(screen.getByRole("group", { name: "Кто пил" })).getByRole("switch", { name: "Женя" }),
    );
    await user.type(screen.getByLabelText("Сумма алкоголя из счёта"), "54.00");

    await user.clear(amountField());
    await user.paste("€186.40");
    await user.tab();

    // NOTHING MOVED. The alcohol is where the person put it, and no notice claims otherwise.
    expect((screen.getByLabelText("Сумма алкоголя из счёта") as HTMLInputElement).value).toBe(
      "54.00",
    );
    expect(reconcileNotice()).toBeNull();

    // And the unreadable total is refused LOUDLY, in Russian, at the field it belongs to — not
    // quietly turned into a €0.00 bill that posts.
    await user.click(cta());
    expect(await screen.findByText(/Введите сумму числом/)).toBeInTheDocument();
    expect(posted).toBe(0);
  });

  it("commits the pending total on SUBMIT, where no blur ever happens", async () => {
    const user = userEvent.setup();
    let captured: { total?: string; alcohol?: unknown } | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        captured = (await request.json()) as { total?: string; alcohol?: unknown };
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("186.40");
    await user.click(screen.getByRole("button", { name: "Алкоголь — нет" }));
    await user.click(
      within(screen.getByRole("group", { name: "Кто пил" })).getByRole("switch", { name: "Женя" }),
    );
    await user.type(screen.getByLabelText("Сумма алкоголя из счёта"), "54.00");

    await user.clear(amountField());
    await user.type(amountField(), "30.00");
    // Enter inside the amount field submits the form WITHOUT blurring it — the one exit the blur
    // hook cannot cover, and the reason `submit()` commits by calling the transition itself.
    await user.keyboard("{Enter}");

    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as { total: string; alcohol: { unit_price: string }[] };
    expect(body.total).toBe("30.00");
    // The bill that was SENT holds what the bill says it holds — never €54.00 of alcohol in a
    // €30.00 dinner, which is a server rejection (ALCOHOL_EXCEEDS_TOTAL) at best.
    expect(body.alcohol).toEqual([{ kind: "volume", unit_price: "30.00", qty: "1" }]);
    // …and the screen shows what was sent, so nothing moved behind the user's back.
    expect((screen.getByLabelText("Сумма алкоголя из счёта") as HTMLInputElement).value).toBe(
      "30.00",
    );
  });
});

describe("AddExpensePage — a domain 400 routes to its section", () => {
  /** Fill the smallest submittable bill: an amount is all the elastic primary needs. */
  async function fillMinimal(user: ReturnType<typeof userEvent.setup>) {
    await waitForForm();
    await waitForCategories();
    await user.keyboard("100.00");
  }

  it("PAYMENTS_SUM_MISMATCH reveals the payer error, scrolls, and does NOT navigate", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/", () =>
        HttpResponse.json(
          { code: "PAYMENTS_SUM_MISMATCH", detail: "Сумма плательщиков не сходится с итогом." },
          { status: 400 },
        ),
      ),
    );
    const { container } = renderPage();
    await fillMinimal(user);
    await user.click(cta());

    const anchor = await waitFor(() => {
      const el = container.querySelector('[data-step~="G"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await waitFor(() =>
      expect(anchor).toHaveTextContent("Сумма плательщиков не сходится с итогом."),
    );
    expect(window.scrollTo).toHaveBeenCalled();
    expect(screen.queryByText("BALANCES HOME")).not.toBeInTheDocument();
    // OUT-OF-UNIT, flagged: the same negative, against the v2 toast copy — a rejected bill must not
    // open an undo window over a record that was never written.
    expect(screen.queryByText(/^Записано ·/)).not.toBeInTheDocument();
  });

  it("PERSONAL_EXCEEDS_TOTAL renders its Russian copy at the DISH anchor (NEXT-STEPS §4.5)", async () => {
    const user = userEvent.setup();
    // No `detail`: the server's English wins when it exists, so the ONLY way to see the Russian
    // copy is a code with no detail — which is also the case that used to render nothing at all,
    // because the three dish codes resolve to a step and the step had no render site.
    server.use(
      http.post("*/api/expenses/", () =>
        HttpResponse.json({ code: "PERSONAL_EXCEEDS_TOTAL" }, { status: 400 }),
      ),
    );
    const { container } = renderPage();
    await fillMinimal(user);
    await user.click(cta());

    const message =
      "Отдельные блюда и алкоголь вместе не могут быть дороже всего счёта.";
    expect(await screen.findByText(message)).toBeInTheDocument();
    // The anchor EXISTS even though this bill has no dish row at all — PERSONAL_ITEM_UNKNOWN_PERSON
    // is precisely the rejection whose owner is no longer a dish candidate.
    const anchor = container.querySelector('[data-step~="DISH"]');
    expect(anchor).not.toBeNull();
    expect(anchor as HTMLElement).toHaveTextContent(message);
    expect(window.scrollTo).toHaveBeenCalled();
    // It is a SECTION error, not the generic banner.
    expect(screen.queryByText("Не удалось сохранить расход")).not.toBeInTheDocument();
  });

  it("AMBIGUOUS_MULTI_PAYER_NETTING returns to the payer section and does NOT auto-decompose", async () => {
    const user = userEvent.setup();
    const bodies: { payments: unknown[] }[] = [];
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        bodies.push((await request.json()) as { payments: unknown[] });
        return HttpResponse.json({ code: "AMBIGUOUS_MULTI_PAYER_NETTING" }, { status: 400 });
      }),
    );
    renderPage();
    await fillMinimal(user);
    await user.click(cta());

    // The copy now names the way OUT, not just the shape of the problem (docs/NEXT-STEPS.md §4.4).
    expect(await screen.findByText(/упростите: пусть счёт оплатит один человек/)).toBeInTheDocument();
    expect(window.scrollTo).toHaveBeenCalled();
    // The SPA never decomposes an ambiguous split for the user: one payment was sent, and one payer
    // row is still on screen.
    expect(bodies).toHaveLength(1);
    expect(bodies[0].payments).toHaveLength(1);
    expect(screen.getAllByLabelText(/^Сумма плательщика/)).toHaveLength(1);
  });

  it("a 409 is a conflict banner, not a field error", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/", () =>
        HttpResponse.json({ code: "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH" }, { status: 409 }),
      ),
    );
    renderPage();
    await fillMinimal(user);
    await user.click(cta());

    expect(await screen.findByText("Похоже, расход уже сохранён")).toBeInTheDocument();
  });

  it("a 5xx keeps the input and REUSES the same Idempotency-Key on retry", async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    server.use(
      http.post("*/api/expenses/", ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        return HttpResponse.json({ detail: "boom" }, { status: 500 });
      }),
    );
    renderPage();
    await fillMinimal(user);
    await user.click(cta());

    expect(
      await screen.findByText("Сервер не ответил. Введённое сохранено — попробуйте ещё раз."),
    ).toBeInTheDocument();
    expect(amountField().value).toBe("100.00"); // nothing was discarded

    await user.click(cta());
    await waitFor(() => expect(keys).toHaveLength(2));
    // A retry of the SAME attempt must replay server-side, never duplicate the expense.
    expect(keys[0]).toBe(keys[1]);
    expect(typeof keys[0]).toBe("string");
  });
});

describe("AddExpensePage — the client-side submit guards (no raw English 400s)", () => {
  it("refuses an over-precise payer amount that the truncating tally reads as EXACT", async () => {
    const user = userEvent.setup();
    let posts = 0;
    server.use(
      http.post("*/api/expenses/", () => {
        posts += 1;
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("100.00");
    await user.click(screen.getByRole("button", { name: /^Платил/ }));
    const primary = screen.getByLabelText("Сумма плательщика — Женя") as HTMLInputElement;
    await user.clear(primary);
    await user.type(primary, "100.001"); // truncates to 100.00 → the tally calls it exact
    await user.click(cta());

    expect(
      await screen.findByText(
        "Проверьте суммы плательщиков: число без минуса и без лишних знаков после запятой.",
      ),
    ).toBeInTheDocument();
    expect(posts).toBe(0);
  });

  it("refuses a dish row with no price instead of sending an empty money string", async () => {
    const user = userEvent.setup();
    let posts = 0;
    server.use(
      http.post("*/api/expenses/", () => {
        posts += 1;
        return HttpResponse.json(greek.tavernaWithDishDetail, { status: 201 });
      }),
    );
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("100.00");
    await user.click(screen.getByRole("button", { name: "Ели все 6" }));
    await user.click(
      within(screen.getByRole("group", { name: "Кто ел общее" })).getByRole("switch", {
        name: "Юля",
      }),
    );
    // An ADDED row with no price would reach DRF as «A valid number is required».
    await user.click(screen.getByRole("button", { name: "Ещё блюдо" }));
    await user.click(cta());
    const dishMessage =
      "Укажите цену отдельного блюда: число больше нуля, без лишних знаков после запятой.";
    expect(await screen.findByText(dishMessage)).toBeInTheDocument();
    expect(posts).toBe(0); // the attempt never left the browser

    // Nor does a row priced ZERO — a well-formed money string the engine still refuses
    // (PERSONAL_ITEM_NOT_POSITIVE). «Блюдо за 0» is not a thing: a person who ate nothing and
    // ordered nothing simply has no dish row at all.
    await user.type(screen.getByLabelText("Цена блюда — Юля"), "0.00");
    await user.click(cta());
    expect(await screen.findByText(dishMessage)).toBeInTheDocument();
    expect(posts).toBe(0);

    // …and a real price goes through.
    await user.clear(screen.getByLabelText("Цена блюда — Юля"));
    await user.type(screen.getByLabelText("Цена блюда — Юля"), "24.40");
    await user.click(cta());
    await waitFor(() => expect(posts).toBe(1));
  });

  it("still submits a cleared «ел» with NO dish — «человек платит 0 за еду»", async () => {
    const user = userEvent.setup();
    let captured: { participations: { person: number; ate: boolean }[] } | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        captured = (await request.json()) as { participations: { person: number; ate: boolean }[] };
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );
    renderPage();
    await waitForForm();
    await waitForCategories();

    await user.keyboard("100.00");
    await user.click(screen.getByRole("button", { name: "Ели все 6" }));
    await user.click(
      within(screen.getByRole("group", { name: "Кто ел общее" })).getByRole("switch", {
        name: "Юля",
      }),
    );
    await user.click(cta());

    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as {
      participations: { person: number; ate: boolean }[];
      personal_items: unknown[];
    };
    // She is STILL a participation row — absence would mean «не участвует», which is a different
    // bill — she just did not eat the shared food, and she has no dish.
    expect(body.participations).toContainEqual({
      person: greek.PERSON_IDS.yulya,
      ate: false,
      drank: false,
    });
    expect(body.personal_items).toEqual([]);
  });
});

describe("ExpenseSurveyPage — the EDIT path still round-trips (F7 owns its screen; this is the seam)", () => {
  // The v2 rewrite replaced the whole render of a component that serves BOTH modes. Edit mode's own
  // screen — the section anchor, dish hydration, the draft — is F7's unit; what is pinned here is
  // only that the rewrite did not break the round trip: the recorded bill comes back into the form
  // and an UNTOUCHED save PUTs it back unchanged (the f2747ef regression, where a bill silently
  // re-split over people who had not eaten).
  function renderEdit() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <MemoryRouter
            initialEntries={[
              `/trips/${greek.TRIP_ID}/expenses/${greek.EXPENSE_IDS.taverna}/edit`,
            ]}
          >
            <Routes>
              <Route
                path="/trips/:tripId/*"
                element={
                  <ActiveTripProvider>
                    <Routes>
                      <Route path="expenses/:expenseId/edit" element={<EditExpensePage />} />
                      <Route path="expenses/:expenseId" element={<div>EXPENSE CARD</div>} />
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

  it("hydrates the recorded bill and PUTs it back unchanged, with a reason and no Idempotency-Key", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    let idemHeader: string | null = null;
    server.use(
      http.put("*/api/expenses/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        idemHeader = request.headers.get("Idempotency-Key");
        return HttpResponse.json(greek.tavernaDetail);
      }),
    );

    renderEdit();
    await waitFor(() => expect(amountField().value).toBe("186.40"));
    expect(titleField().value).toBe("Ужин в таверне");
    // A recorded title is a human's title whoever typed it — it must never regenerate under an edit.
    expect(screen.getByText("отредактировано")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Сохранить изменения" }));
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
      // «Поштучно»/«по объёму» rows round-trip as entered — and the server's 4-decimal «2.0000»
      // comes back as «2», which is what makes an untouched save submittable at all.
      alcohol: [{ kind: "volume", unit_price: "27.00", qty: "2" }],
      payments: [{ payer: greek.PERSON_IDS.zhenya, amount: "186.40" }],
      personal_items: [],
      reason: "проверка",
    });
    // A PUT is a full replace — a replay converges, so it carries no idempotency key.
    expect(idemHeader).toBeNull();
  });
});

describe("AddExpensePage — WR-04: never submit a guessed category id", () => {
  it("keeps the CTA disabled while the trip's category list is unresolved", async () => {
    const user = userEvent.setup();
    let posts = 0;
    server.use(
      http.get("*/api/categories/", () => new Promise<Response>(() => {})), // hangs forever
      http.post("*/api/expenses/", () => {
        posts += 1;
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );
    renderPage();
    await waitForForm();

    await user.keyboard("100.00");
    const record = screen.getByRole("button", { name: /^Записать/ });
    expect(record).toBeDisabled();

    await user.click(record);
    expect(posts).toBe(0);
  });
});
