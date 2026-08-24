// places.test.ts — the two outbound links a stay carries.
//
// `listingHref` is a SECURITY boundary, not a formatter: it is user-entered text going into an
// `href`, which is the one place React's escaping does nothing for you. Most of this file is
// therefore about what must NOT come out of it.

import { describe, expect, it } from "vitest";

import { listingHref, listingLabel, mapsHref } from "./places";

describe("mapsHref — «Маршрут»", () => {
  it("builds a maps search for the address", () => {
    expect(mapsHref("Chania, Theotokopoulou 43")).toBe(
      "https://www.google.com/maps/search/?api=1&query=Chania%2C%20Theotokopoulou%2043",
    );
  });

  it("encodes Cyrillic and punctuation rather than truncating at the comma", () => {
    const href = mapsHref("Ханья, ул. Кораблей 5") as string;
    expect(href.startsWith("https://www.google.com/maps/search/?api=1&query=")).toBe(true);
    // The whole address survives the round trip.
    expect(decodeURIComponent(href.split("query=")[1])).toBe("Ханья, ул. Кораблей 5");
  });

  it("is null when there is nothing to route to", () => {
    expect(mapsHref("")).toBeNull();
    expect(mapsHref("   ")).toBeNull();
  });
});

describe("listingHref — what may become an href", () => {
  it("accepts what people actually paste, and makes it navigable", () => {
    // Scheme-less: without the prefix an anchor resolves it as a RELATIVE SPA route.
    expect(listingHref("booking.com/villa-chania-old-town")).toBe(
      "https://booking.com/villa-chania-old-town",
    );
  });

  it("leaves an explicit http(s) url alone", () => {
    expect(listingHref("https://airbnb.com/rooms/1")).toBe("https://airbnb.com/rooms/1");
    expect(listingHref("http://example.org/x")).toBe("http://example.org/x");
  });

  it("REFUSES a javascript: url — this is stored XSS aimed at the whole trip", () => {
    expect(listingHref("javascript:alert(1)")).toBeNull();
    expect(listingHref("JavaScript:alert(1)")).toBeNull();
    expect(listingHref("  javascript:alert(1)")).toBeNull();
    // Whitespace inside the scheme is the classic bypass; the probe strips it before comparing.
    expect(listingHref("java\nscript:alert(1)")).toBeNull();
    expect(listingHref("java script:alert(1)")).toBeNull();
  });

  it("REFUSES data:, vbscript: and file: too", () => {
    expect(listingHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(listingHref("vbscript:msgbox(1)")).toBeNull();
    expect(listingHref("file:///etc/passwd")).toBeNull();
  });

  it("is null for an empty value", () => {
    expect(listingHref("")).toBeNull();
    expect(listingHref("   ")).toBeNull();
  });

  it("strips the WHOLE C0 block, exactly as the server's probe does", () => {
    // The two probes must answer one question one way. The server keeps every character with
    // `ord(ch) > 0x20` (apps/expenses/serializers.py validate_listing_url); this one used to
    // strip JS `\s`, which misses `\x01`-`\x08` and `\x0e`-`\x1b` — so a value the server
    // rejects at the write boundary was still recognised as a link here. Legacy rows written
    // before the server's guard existed are exactly the ones this second lock is for.
    expect(listingHref("\u0001javascript:alert(1)")).toBeNull();
    expect(listingHref("java\u0001script:alert(1)")).toBeNull();
    expect(listingHref("java\u001bscript:alert(1)")).toBeNull();
    expect(listingHref("\u0008data:text/html,x")).toBeNull();
  });

  it("leaves a Unicode space alone — the server does too, and it is not a scheme", () => {
    // U+00A0 is NOT removed from an `href` by an HTML parser, so it cannot hide a scheme.
    // Both ends now accept it, and the missing `https?://` prefix is what keeps it inert.
    expect(listingHref("java\u00a0script:alert(1)")).toBe("https://java\u00a0script:alert(1)");
  });

  it("does not mistake a path containing the word javascript for the scheme", () => {
    expect(listingHref("example.com/javascript:guide")).toBe(
      "https://example.com/javascript:guide",
    );
  });
});

describe("listingLabel — how the link reads", () => {
  it("drops the scheme, because that is not what a person recognises", () => {
    expect(listingLabel("https://booking.com/villa-chania-old-town")).toBe(
      "booking.com/villa-chania-old-town",
    );
    expect(listingLabel("http://example.org/x")).toBe("example.org/x");
  });

  it("drops a trailing slash", () => {
    expect(listingLabel("https://booking.com/")).toBe("booking.com");
  });

  it("returns a scheme-less value unchanged", () => {
    expect(listingLabel("booking.com/villa")).toBe("booking.com/villa");
  });
});
