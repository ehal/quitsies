// ReceiptPanel.errors.test.ts — the upload failure copy.
//
// The receipt guards answer with a domain code and an ENGLISH detail («file exceeds 10 MB», «not a
// decodable image»). The panel used to render that detail verbatim under its own comment promising
// it never would, so a Russian-speaking user read the engine's wording after a failed upload. These
// assertions pin the translation and, for the code nobody has mapped yet, the Russian fallback.

import { describe, expect, it } from "vitest";

import { uploadErrorText } from "./ReceiptPanel";

/** An axios-shaped rejection carrying a domain 400. */
function domain400(code: string, detail: string) {
  return { response: { status: 400, data: { code, detail } } };
}

describe("uploadErrorText", () => {
  it("translates the size cap instead of echoing «file exceeds 10 MB»", () => {
    const text = uploadErrorText(domain400("RECEIPT_TOO_LARGE", "file exceeds 10 MB"));
    expect(text).toContain("10 МБ");
    expect(text).not.toContain("file exceeds");
  });

  it("translates a failed decode", () => {
    const text = uploadErrorText(domain400("RECEIPT_INVALID_IMAGE", "not a decodable image"));
    expect(text).toMatch(/изображение|повреждён/i);
    expect(text).not.toContain("decodable");
  });

  it("names the accepted formats instead of echoing the sniffed one", () => {
    const text = uploadErrorText(
      domain400("RECEIPT_UNSUPPORTED_FORMAT", "unsupported image format: GIF"),
    );
    expect(text).toContain("JPEG");
    expect(text).not.toContain("unsupported");
  });

  it("falls back to Russian — NOT to the server's sentence — on an unmapped code", () => {
    const text = uploadErrorText(domain400("RECEIPT_SOMETHING_NEW", "an English sentence"));
    expect(text).toBe("Файл не подошёл. Попробуйте другое изображение.");
  });

  it("still answers 403 and a network drop with their own copy", () => {
    expect(uploadErrorText({ response: { status: 403 } })).toContain("доступа");
    expect(uploadErrorText(new Error("network"))).toContain("Соединение");
  });
});
