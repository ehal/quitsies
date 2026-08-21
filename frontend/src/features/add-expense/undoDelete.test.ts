// undoDelete.test.ts — the spec for the write toast's «Отменить» (Ш6 / pattern 15).
//
// These run against the REAL axios client through MSW, not a hand-mocked module, because the thing
// worth pinning is what LANDS ON THE WIRE. A DELETE body is the one request shape that quietly
// disappears — several HTTP stacks drop it, and both of this undo's guarantees live in it:
// the system reason (the only mark an undone bill leaves in the audit trail) and `hide_from_feed`
// (the only thing that keeps a bill un-done one second after writing it out of the history feed).
// A test that asserted the arguments passed to a mocked wrapper would stay green while the server
// received neither.

import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import { UNDO_SYSTEM_REASON, undoDeleteBody, undoExpense } from "./undoDelete";

const EXPENSE_ID = 9001;

/** Capture the next DELETE /api/expenses/:id/ — its path id and its parsed JSON body. */
function captureDelete(status = 204) {
  const seen: { id?: string; body?: unknown; contentType?: string | null } = {};
  server.use(
    http.delete("*/api/expenses/:id/", async ({ request, params }) => {
      seen.id = String(params.id);
      seen.contentType = request.headers.get("content-type");
      // .json() throws if the body never arrived — which is exactly the failure being guarded.
      seen.body = await request.json();
      return status === 204
        ? new HttpResponse(null, { status: 204 })
        : HttpResponse.json({ code: "ALREADY_DISABLED", detail: "already disabled." }, { status });
    }),
  );
  return seen;
}

describe("UNDO_SYSTEM_REASON — the verbatim system reason", () => {
  it("is the exact Russian string from the brief §9 / pattern 15", () => {
    // Pasted verbatim, never translated and never paraphrased: this constant IS the convention
    // that makes an undone bill's audit row recognisable to a human reading the trail.
    expect(UNDO_SYSTEM_REASON).toBe("отменено сразу после записи");
  });

  it("carries no id, amount or timestamp — it is a constant, not a template", () => {
    expect(UNDO_SYSTEM_REASON).not.toMatch(/[€\d{}]/);
  });
});

describe("undoDeleteBody — the wire shape", () => {
  it("is exactly {reason, hide_from_feed} — no other reason, no extra keys", () => {
    expect(Object.keys(undoDeleteBody()).sort()).toEqual(["hide_from_feed", "reason"]);
  });

  it("sets the system reason and requests the feed hide", () => {
    expect(undoDeleteBody()).toEqual({
      reason: UNDO_SYSTEM_REASON,
      hide_from_feed: true,
    });
  });

  it("returns a fresh object each call (a shared body could be mutated by a caller)", () => {
    const first = undoDeleteBody();
    const second = undoDeleteBody();
    expect(first).not.toBe(second);
    expect(first).toEqual(second);
  });
});

describe("undoExpense — a REAL server delete, with the system reason and the hide flag", () => {
  it("DELETEs the announced expense id", async () => {
    const seen = captureDelete();

    await undoExpense(EXPENSE_ID);

    expect(seen.id).toBe(String(EXPENSE_ID));
  });

  it("sends the system reason and hide_from_feed IN THE BODY, as JSON", async () => {
    const seen = captureDelete();

    await undoExpense(EXPENSE_ID);

    expect(seen.contentType).toContain("application/json");
    expect(seen.body).toEqual({ reason: UNDO_SYSTEM_REASON, hide_from_feed: true });
  });

  it("sends hide_from_feed as the BOOLEAN true, not the string \"true\"", async () => {
    const seen = captureDelete();

    await undoExpense(EXPENSE_ID);

    // `_wants_feed_hidden` is strict about what counts; a stringified flag is the kind of thing a
    // hand-built query string or a form encoder would produce, and it would silently not hide.
    const body = seen.body as { hide_from_feed: unknown };
    expect(body.hide_from_feed).toBe(true);
  });

  it("sends NO OTHER REASON — the body carries the two keys and nothing else", async () => {
    const seen = captureDelete();

    await undoExpense(EXPENSE_ID);

    expect(Object.keys(seen.body as object).sort()).toEqual(["hide_from_feed", "reason"]);
  });

  it("resolves with no value on 204 (the delete carries no body to parse)", async () => {
    captureDelete();

    await expect(undoExpense(EXPENSE_ID)).resolves.toBeUndefined();
  });

  it("REJECTS on a conflict instead of swallowing it (a double tap must not look undone)", async () => {
    captureDelete(409);

    await expect(undoExpense(EXPENSE_ID)).rejects.toMatchObject({
      response: { status: 409 },
    });
  });
});
