// errors.test.ts — RED-first spec for the status/code → UiError mapping + domain-code→step map.
//
// The 400 branch is load-bearing: the real backend returns domain rejections as 400 {code,detail}
// (NOT 422), serializer field errors as 400 {field:[msgs]}, and a small carve-out of conflicts as
// 409 {code} (ALREADY_DISABLED / NOT_DISABLED / IDEMPOTENCY_KEY_PAYLOAD_MISMATCH). A LOGIN-endpoint
// 400 is invalid-credentials (DRF non-field error), NEVER a refresh trigger (Pitfall 2). The
// add-expense survey maps a domain code back to its step (ambiguous-multi-payer → payer step G,
// never auto-decompose). Codes verified from domain/errors.py + backend/apps/expenses/views.py.

import { describe, expect, it } from "vitest";

import {
  domainCodeToStep,
  domainMessage,
  isClientAnswer,
  isLoginCredentialsError,
  isNotFound,
  toUiError,
} from "./errors";

/** Build an axios-style error with a response status + body. */
function axiosError(status: number, data?: unknown, url?: string) {
  return { response: { status, data, config: { url } }, config: { url } };
}

// --------------------------------------------------------------------------- //
// toUiError — table-driven status/shape → UiError.kind.
// --------------------------------------------------------------------------- //
describe("toUiError — status/shape → UiError", () => {
  it("409 with a code → conflict (carries the code)", () => {
    const u = toUiError(axiosError(409, { code: "ALREADY_DISABLED", detail: "x" }));
    expect(u.kind).toBe("conflict");
    if (u.kind === "conflict") expect(u.code).toBe("ALREADY_DISABLED");
  });

  it.each([
    "ALREADY_DISABLED",
    "NOT_DISABLED",
    "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
  ])("409 conflict code %s → conflict", (code) => {
    const u = toUiError(axiosError(409, { code, detail: "x" }));
    expect(u.kind).toBe("conflict");
    if (u.kind === "conflict") expect(u.code).toBe(code);
  });

  it("400 WITH a code → domain (code + detail)", () => {
    const u = toUiError(
      axiosError(400, { code: "PAYMENTS_SUM_MISMATCH", detail: "sum != total" }),
    );
    expect(u.kind).toBe("domain");
    if (u.kind === "domain") {
      expect(u.code).toBe("PAYMENTS_SUM_MISMATCH");
      expect(u.detail).toBe("sum != total");
    }
  });

  it("400 WITHOUT a code → fields (DRF serializer field errors)", () => {
    const u = toUiError(axiosError(400, { total: ["must be >= 0"], category: ["invalid"] }));
    expect(u.kind).toBe("fields");
    if (u.kind === "fields") expect(u.fields.total).toEqual(["must be >= 0"]);
  });

  it("403 → forbidden", () => {
    expect(toUiError(axiosError(403)).kind).toBe("forbidden");
  });

  it("401 → unauthorized (the interceptor owns refresh/redirect)", () => {
    expect(toUiError(axiosError(401)).kind).toBe("unauthorized");
  });

  it.each([500, 502, 503])("%i → retry", (status) => {
    expect(toUiError(axiosError(status)).kind).toBe("retry");
  });

  it("a network error (no response) → retry", () => {
    expect(toUiError({ message: "Network Error" }).kind).toBe("retry");
  });
});

// --------------------------------------------------------------------------- //
// isClientAnswer — the retry predicate. This is the guard on a 25-second bug.
// --------------------------------------------------------------------------- //
describe("isClientAnswer — what the retry predicate refuses to repeat", () => {
  it.each([404, 403])("%i is an ANSWER — asking again cannot change it", (status) => {
    expect(isClientAnswer(axiosError(status))).toBe(true);
  });

  it.each([500, 502, 503])("%i is a fault, not an answer — it stays retryable", (status) => {
    expect(isClientAnswer(axiosError(status))).toBe(false);
  });

  it("a network error (no response at all) stays retryable", () => {
    expect(isClientAnswer({ message: "Network Error" })).toBe(false);
    expect(isClientAnswer(null)).toBe(false);
  });

  // THE REGRESSION GUARD. Widening this predicate to «never retry any 4xx» looks tidier and would
  // silently delete the interceptor's last-chance path: a second tab can rotate the refresh cookie
  // a millisecond before ours does, and the outer retry is the final opportunity to pick the fresh
  // cookie up instead of evicting a live session to /login. If you came here to add 401, read
  // isClientAnswer's docblock and api/client.ts first — then don't.
  it("401 is DELIBERATELY retryable — it is the second-tab cookie-rotation rescue", () => {
    expect(isClientAnswer(axiosError(401))).toBe(false);
  });

  it("400/409 are mutation rejections and never reach a query — not this predicate's business", () => {
    expect(isClientAnswer(axiosError(400))).toBe(false);
    expect(isClientAnswer(axiosError(409))).toBe(false);
  });
});

describe("isNotFound — the 404 that means «удалили ИЛИ не ваше»", () => {
  it("is true only for 404", () => {
    expect(isNotFound(axiosError(404))).toBe(true);
    expect(isNotFound(axiosError(403))).toBe(false);
    expect(isNotFound(axiosError(500))).toBe(false);
    expect(isNotFound({ message: "Network Error" })).toBe(false);
  });

  // The trip permission raises Http404 rather than 403 so a stranger cannot confirm a trip exists,
  // which is why a trip route's no-access reading has to come from the STATUS and not from
  // toUiError's `forbidden` kind — that kind is unreachable there.
  it("a 404 still maps to the retryable UiError kind — the screens read the status directly", () => {
    expect(toUiError(axiosError(404)).kind).toBe("retry");
  });
});

// --------------------------------------------------------------------------- //
// Login-endpoint 400 is invalid-credentials, NOT a refresh (Pitfall 2 — two 401s/400s).
// --------------------------------------------------------------------------- //
describe("login-endpoint 400 → invalid credentials (never refresh)", () => {
  it("isLoginCredentialsError is TRUE for a 400 from /auth/login/", () => {
    const err = axiosError(400, { non_field_errors: ["Unable to log in"] }, "/auth/login/");
    expect(isLoginCredentialsError(err, "/auth/login/")).toBe(true);
  });

  it("isLoginCredentialsError reads the request url from the error when not passed", () => {
    const err = axiosError(400, { non_field_errors: ["bad creds"] }, "/auth/login/");
    expect(isLoginCredentialsError(err)).toBe(true);
  });

  it("is FALSE for a 400 from a non-login endpoint (e.g. /expenses/)", () => {
    const err = axiosError(400, { total: ["bad"] }, "/expenses/");
    expect(isLoginCredentialsError(err, "/expenses/")).toBe(false);
  });

  it("is FALSE for a 401 from the login endpoint (only 400 = creds failure)", () => {
    const err = axiosError(401, {}, "/auth/login/");
    expect(isLoginCredentialsError(err, "/auth/login/")).toBe(false);
  });

  it("a login 400 still maps to a UiError (fields) — the form, not a refresh", () => {
    const u = toUiError(axiosError(400, { non_field_errors: ["bad creds"] }, "/auth/login/"));
    // toUiError stays generic (no code → fields); the login form uses isLoginCredentialsError
    // to render the inline invalid-credentials banner rather than triggering refresh.
    expect(u.kind).toBe("fields");
  });
});

// --------------------------------------------------------------------------- //
// domainCodeToStep — map the engine code back to the add-expense survey step.
// --------------------------------------------------------------------------- //
describe("domainCodeToStep — add-expense survey step mapping", () => {
  it.each([
    ["NEGATIVE_TOTAL", "A"],
    ["NO_PARTICIPANTS", "B"],
    ["FOOD_REQUIRES_EATER", "B"],
    ["ALCOHOL_EXCEEDS_TOTAL", "E"],
    ["ALCOHOL_REQUIRES_DRINKER", "F"],
    ["ALCOHOL_LINE_INVALID", "F"],
    ["PAYMENTS_SUM_MISMATCH", "G"],
    ["PAYMENT_AMOUNT_NOT_POSITIVE", "G"],
    ["AMBIGUOUS_MULTI_PAYER_NETTING", "G"],
    // Ф2 «Отдельные блюда». Unmapped, these three fell through to the generic banner carrying the
    // engine's raw English detail («personal item owner 6 has no participation row…») with no
    // scroll to the row that caused it. All three are about a dish row, so all three come back to
    // the dish section — named, not lettered, because the letters shift when it appears.
    ["PERSONAL_ITEM_NOT_POSITIVE", "DISH"],
    ["PERSONAL_ITEM_UNKNOWN_PERSON", "DISH"],
    ["PERSONAL_EXCEEDS_TOTAL", "DISH"],
  ] as const)("%s → step %s", (code, step) => {
    expect(domainCodeToStep(code)).toBe(step);
  });

  it("ambiguous-multi-payer returns focus to the payer step G (never auto-decompose)", () => {
    expect(domainCodeToStep("AMBIGUOUS_MULTI_PAYER_NETTING")).toBe("G");
  });

  it("an unknown/unmapped code → undefined (no step jump)", () => {
    expect(domainCodeToStep("SOME_FUTURE_CODE")).toBeUndefined();
  });
});

// --------------------------------------------------------------------------- //
// domainMessage — the code→Russian map. What is under test is COVERAGE, not prose: an unmapped
// code is not a neutral outcome here, it is the caller's fallback standing in for a sentence that
// should exist, and before this map existed it was the SERVER's English standing in for it.
// --------------------------------------------------------------------------- //
describe("domainMessage — a domain code never reaches a person in English", () => {
  const FALLBACK = "FALLBACK";

  it("PAYER_IN_LEDGER is mapped, and says what to do instead", () => {
    // «Оплата через» on a participant the ledger already names raises this (apps/trips/services.py
    // ::assert_payer_not_in_ledger). It had NO entry, so TripSettingsPage printed the server's own
    // «This participant already appears in recorded expenses or transfers…» to a Russian user.
    const msg = domainMessage("PAYER_IN_LEDGER", FALLBACK);
    expect(msg).not.toBe(FALLBACK);
    expect(msg).toMatch(/платит сам за себя/);
    // The refusal is permanent for the rest of the trip, so the copy has to name the way out.
    expect(msg).toMatch(/переводом на экране балансов/);
  });

  it("DEPOSIT_ALREADY_RETURNED states the FACT both of its two raise sites share", () => {
    // The double tap on «Вернули» and an edit of a frozen deposit answer with the SAME code. The
    // shared map may therefore only claim what is true of both — never «правка не сохранена».
    const msg = domainMessage("DEPOSIT_ALREADY_RETURNED", FALLBACK);
    expect(msg).toMatch(/уже отмечен возвращённым/);
    // …and it says that the record is now closed, which the bare statement of fact did not: both
    // callers land here only because something the user just tried was REFUSED.
    expect(msg).toMatch(/больше не изменить/);
    // Never the edit-path consequence — on the tap path nothing was being saved to begin with.
    expect(msg).not.toMatch(/сохран/i);
  });

  it("an unmapped code degrades to the CALLER's Russian fallback, never to the wire text", () => {
    expect(domainMessage("SOME_FUTURE_CODE", FALLBACK)).toBe(FALLBACK);
  });

  // ------------------------------------------------------------------------- //
  // The three codes the audit of the whole map against the server's own found missing. Each one
  // is reachable from a real screen and each one used to arrive as somebody's generic fallback.
  // ------------------------------------------------------------------------- //

  it("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH tells the user to LOOK before re-sending", () => {
    // A 409, and SettlePage routes conflicts through this map (`ui.kind === "domain" || "conflict"`
    // → domainMessage). Unmapped it read «Не удалось записать платёж» — which invites exactly the
    // second tap that the key was spent to prevent.
    const msg = domainMessage("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH", FALLBACK);
    expect(msg).not.toBe(FALLBACK);
    expect(msg).toMatch(/посмотрите, что/i);
    expect(msg).toMatch(/дважды/);
  });

  it("CATEGORY_KIND_LOCKED has a SCREEN-NEUTRAL baseline in the shared map", () => {
    // TripSettingsPage keeps its own, screen-tuned line (it can offer «Заведите новую категорию»);
    // the shared map holds the sentence any other surface can print. It must therefore state the
    // refusal without the settings screen's advice.
    const msg = domainMessage("CATEGORY_KIND_LOCKED", FALLBACK);
    expect(msg).not.toBe(FALLBACK);
    expect(msg).toMatch(/брони/);
    expect(msg).not.toMatch(/Заведите новую категорию/);
  });

  it("STAY_DATES_INVALID names the two date fields, not «не удалось сохранить»", () => {
    // The engine's code, so AddExpensePage cannot route it to a survey step — it lands on the
    // shared map or on the generic banner.
    const msg = domainMessage("STAY_DATES_INVALID", FALLBACK);
    expect(msg).not.toBe(FALLBACK);
    expect(msg).toMatch(/выезд/i);
    expect(msg).toMatch(/заезд/i);
  });

  it("SHOPPING_ITEM_NOT_IN_LIST says the row is gone, not that the tap failed", () => {
    const msg = domainMessage("SHOPPING_ITEM_NOT_IN_LIST", FALLBACK);
    expect(msg).not.toBe(FALLBACK);
    expect(msg).toMatch(/больше нет/);
  });

  it.each([
    "BOOKING_OVERPAID",
    "BOOKING_ABSENT",
    "BOOKING_CLOSED",
    "DEPOSIT_ABSENT",
    "DEPOSIT_ALREADY_RETURNED",
    "PAYMENT_AMOUNT_NOT_POSITIVE",
    "SHOPPING_LIST_ARCHIVED_READONLY",
    "SHOPPING_LIST_ALREADY_ARCHIVED",
    "SHOPPING_CHECKOUT_NO_ITEMS",
    "RECEIPT_TOO_LARGE",
    "RECEIPT_INVALID_IMAGE",
    "RECEIPT_UNSUPPORTED_FORMAT",
    "REASON_REQUIRED",
    "AUDIT_ACTOR_REASON_REQUIRED",
    "PAYER_IN_LEDGER",
    "STAY_DATES_INVALID",
    "SHOPPING_ITEM_NOT_IN_LIST",
    "CATEGORY_KIND_LOCKED",
    "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
  ])("%s has Russian copy, not a fallback and not Latin prose", (code) => {
    const msg = domainMessage(code, FALLBACK);
    expect(msg).not.toBe(FALLBACK);
    expect(msg).toMatch(/[а-яё]/i);
    // No English sentence smuggled in: nothing but the odd unit/format token may be Latin.
    expect(msg).not.toMatch(/(the|this|already|cannot|must)/i);
  });
});
