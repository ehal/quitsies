// settlements.test.ts — regression for the cursor-paginated settlement feed wrapper.
//
// FE-FEATURES-REST-1 / AUDIT-FE-HISTORY-NAV-1: listSettlements MUST drain every cursor page (follow
// `next`) — a trip with >50 settlements would otherwise silently lose the older ones from History.
// These tests drive the real wrapper against per-case MSW handlers (a two-page feed and a one-page
// feed) and assert the union of all pages is returned with a nulled terminal cursor.

import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import * as greek from "../test/fixtures/greek-trip";
import { server } from "../test/handlers";
import { listSettlements } from "./settlements";

const base = greek.settlements[0];
const S1 = { ...base, id: 9001, trip: greek.TRIP_ID };
const S2 = { ...base, id: 9002, trip: greek.TRIP_ID };

describe("listSettlements — drains every cursor page (FE-FEATURES-REST-1)", () => {
  it("follows `next` across two pages and returns the union with next:null", async () => {
    let page1Hits = 0;
    let page2Hits = 0;
    server.use(
      http.get("*/api/settlements/", ({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        if (cursor === "PAGE2") {
          page2Hits += 1;
          return HttpResponse.json({ next: null, previous: "x", results: [S2] });
        }
        page1Hits += 1;
        return HttpResponse.json({
          next: "https://x/api/settlements/?trip=1&cursor=PAGE2",
          previous: null,
          results: [S1],
        });
      }),
    );

    const page = await listSettlements(greek.TRIP_ID);
    expect(page.results.map((s) => s.id)).toEqual([S1.id, S2.id]); // union of both pages, in order
    expect(page.next).toBeNull(); // terminal cursor nulled
    expect(page1Hits).toBe(1);
    expect(page2Hits).toBe(1);
  });

  it("a single terminal page makes exactly one request", async () => {
    let hits = 0;
    server.use(
      http.get("*/api/settlements/", () => {
        hits += 1;
        return HttpResponse.json({ next: null, previous: null, results: [S1] });
      }),
    );
    const page = await listSettlements(greek.TRIP_ID);
    expect(page.results.map((s) => s.id)).toEqual([S1.id]);
    expect(hits).toBe(1);
  });
});
