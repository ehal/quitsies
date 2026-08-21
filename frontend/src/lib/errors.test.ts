// errors.test.ts — RED-first spec for the status/code → UiError mapping + domain-code→step map.
//
// The 400 branch is load-bearing: the real backend returns domain rejections as 400 {code,detail}
// (NOT 422), serializer field errors as 400 {field:[msgs]}, and a small carve-out of conflicts as
// 409 {code} (ALREADY_DISABLED / NOT_DISABLED / IDEMPOTENCY_KEY_PAYLOAD_MISMATCH). A LOGIN-endpoint
// 400 is invalid-credentials (DRF non-field error), NEVER a refresh trigger (Pitfall 2). The
// add-expense survey maps a domain code back to its step (ambiguous-multi-payer → payer step G,
// never auto-decompose). Codes verified from domain/errors.py + backend/apps/expenses/views.py.

import { describe, expect, it } from "vitest";

import { domainCodeToStep, isLoginCredentialsError, toUiError } from "./errors";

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
