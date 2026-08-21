import { describe, expect, it } from "vitest";

import { DUET_COUNT, duetClass, duetIndex, hashId } from "./avatarDuet";
import { PERSON_IDS, persons } from "../test/fixtures/greek-trip";

// The promise this module makes is not «a nice colour». It is: the same person is the same colour
// on every phone in the group, today and after the next deploy. So the tests pin the OUTPUT
// VALUES, not just the shape — a refactor that quietly swaps the hash would keep every structural
// assertion green while re-colouring every avatar in every trip.

describe("hashId — the cross-device contract", () => {
  it("is a pure function of the string", () => {
    expect(hashId("11")).toBe(hashId("11"));
    expect(hashId("11")).not.toBe(hashId("12"));
  });

  it("stays inside unsigned 32 bits", () => {
    // The `>>> 0` is what puts the sign bit back after Math.imul. Without it the hash goes
    // negative and `% 8` returns negative indices — i.e. no duet at all, for ~half of everyone.
    for (const id of ["1", "999999", "person:abc", "e2b1c0d4-0000-4000-8000-000000000000", ""]) {
      const hash = hashId(id);
      expect(Number.isInteger(hash)).toBe(true);
      expect(hash).toBeGreaterThanOrEqual(0);
      expect(hash).toBeLessThanOrEqual(0xffffffff);
    }
  });

  it("is FNV-1a/32 — pinned to published vectors", () => {
    // If these two change, every existing avatar has silently changed colour. That is a product
    // decision, not a refactor, and it should have to edit this test to happen.
    expect(hashId("")).toBe(0x811c9dc5);
    expect(hashId("a")).toBe(0xe40c292c);
  });
});

describe("duetIndex — hash(id) % 8", () => {
  it("is the spec's expression, literally", () => {
    for (const id of ["11", "12", "13", "7", "abc"]) {
      expect(duetIndex(id)).toBe(hashId(id) % DUET_COUNT);
    }
  });

  it("always lands in 0..7", () => {
    for (let id = 1; id <= 500; id += 1) {
      const index = duetIndex(id);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(DUET_COUNT);
    }
  });

  it("treats the number 11 and the string «11» as the same person", () => {
    // Person.id arrives as a number from the API and may arrive as a string from a route param.
    // If those disagreed, the same face would change colour between two screens.
    expect(duetIndex(11)).toBe(duetIndex("11"));
  });

  it("is stable across devices — the same id yields the same duet every call", () => {
    // «Один и тот же участник получает один и тот же дуэт на двух устройствах» (Ф1 acceptance).
    // Nothing device-local feeds the hash, so re-running it IS the two-device case: the values
    // below are pinned, so a second machine computing them can only agree.
    const pinned: Record<number, number> = {
      [PERSON_IDS.zhenya]: 7,
      [PERSON_IDS.galya]: 2,
      [PERSON_IDS.tolya]: 5,
      [PERSON_IDS.vika]: 0,
      [PERSON_IDS.timofey]: 3,
      [PERSON_IDS.yulya]: 6,
    };
    for (const [id, expected] of Object.entries(pinned)) {
      expect(duetIndex(Number(id)), `person ${id}`).toBe(expected);
    }
  });

  it("gives the six people of the Greek trip six different duets", () => {
    // Not guaranteed by the hash for every possible roster — with 8 buckets and 6 draws a clash
    // is ordinary — but it IS true of the fixture, and it is the fixture every screenshot and
    // every screen test renders. A change that collides two of them is worth seeing.
    const indices = persons.map((p) => duetIndex(p.id));
    expect(new Set(indices).size).toBe(persons.length);
  });
});

describe("duetIndex — distribution", () => {
  it("uses all 8 duets, roughly evenly, over a realistic id range", () => {
    // Trip person ids are small sequential integers, which is the input most likely to expose a
    // weak hash (a bad one buckets 1..N into two or three duets and the trip looks two-tone).
    const buckets = new Array<number>(DUET_COUNT).fill(0);
    const N = 800;
    for (let id = 1; id <= N; id += 1) buckets[duetIndex(id)] += 1;

    expect(buckets.every((count) => count > 0)).toBe(true);
    // ±35% of the ideal share. The measured spread over 1..800 is 99–101 against an ideal 100,
    // so this bound is loose enough not to be brittle and tight enough to catch a real skew.
    const ideal = N / DUET_COUNT;
    for (const count of buckets) {
      expect(count).toBeGreaterThan(ideal * 0.65);
      expect(count).toBeLessThan(ideal * 1.35);
    }
  });

  it("does not collapse when ids are UUID-like strings", () => {
    // The bot and the mobile app may key on something other than a small integer.
    const buckets = new Set<number>();
    for (let i = 0; i < 200; i += 1) {
      buckets.add(duetIndex(`person-${i}-a5f3c1`));
    }
    expect(buckets.size).toBe(DUET_COUNT);
  });
});

describe("duetClass", () => {
  it("is 1-based, so the class matches the palette as the design numbers it", () => {
    expect(duetClass(PERSON_IDS.vika)).toBe("duet-1"); // index 0 → «1 терракота»
    expect(duetClass(PERSON_IDS.zhenya)).toBe("duet-8"); // index 7 → «8 шалфей»
  });

  it("never emits duet-0 or duet-9", () => {
    for (let id = 1; id <= 300; id += 1) {
      expect(duetClass(id)).toMatch(/^duet-[1-8]$/);
    }
  });
});
