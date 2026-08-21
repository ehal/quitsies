// screenState.test.ts — the ladder that decides what a data screen is showing.
//
// The ORDER is the contract, so the tests are written as "which reading wins when two things are
// true at once": that is where the real bugs lived (a 500 that read as an empty ledger; a screen
// that had resolved but had no currency yet and rendered through Intl anyway).

import { describe, expect, it } from "vitest";

import { screenState } from "./screenState";

describe("screenState", () => {
  it("returns data when the request succeeded with something to show", () => {
    expect(screenState({ isError: false, isLoading: false, isEmpty: false })).toBe("data");
  });

  it("returns empty when the request succeeded with nothing to show", () => {
    expect(screenState({ isError: false, isLoading: false, isEmpty: true })).toBe("empty");
  });

  it("returns loading while the request is in flight", () => {
    expect(screenState({ isError: false, isLoading: true, isEmpty: true })).toBe("loading");
  });

  it("error beats loading — a failed refetch must not look like a spinner forever", () => {
    expect(screenState({ isError: true, isLoading: true, isEmpty: false })).toBe("error");
  });

  it("error beats empty — THE bug this exists for: a 500 must never read as «долгов нет»", () => {
    expect(screenState({ isError: true, isLoading: false, isEmpty: true })).toBe("error");
  });

  it("loading beats empty — an unfinished request has not earned «nothing here»", () => {
    expect(screenState({ isError: false, isLoading: true, isEmpty: true })).toBe("loading");
  });

  it("treats a missing prerequisite as loading, not as ready", () => {
    // `ready: false` is "the trip currency has not arrived". Rendering an amount through Intl with
    // an empty currency code THROWS, so this must stay on the skeleton.
    expect(screenState({ isError: false, isLoading: false, ready: false, isEmpty: false })).toBe(
      "loading",
    );
  });

  it("defaults ready to true so a screen with no prerequisite need not pass it", () => {
    expect(screenState({ isError: false, isLoading: false, isEmpty: false })).toBe("data");
  });

  it("a failed screen is an error even before its prerequisite lands", () => {
    expect(screenState({ isError: true, isLoading: false, ready: false, isEmpty: true })).toBe(
      "error",
    );
  });
});
