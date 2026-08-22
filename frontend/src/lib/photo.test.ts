// photo.test.ts — the two pure halves of picking a profile photo (Ф4 «Тесты»).
//
// `centerSquareBox` is pinned against the SAME numbers as its Python twin in
// tests/backend/test_profile_photo_api.py::TestCenterSquareBox. That duplication is the point: the
// preview the person approves is drawn by this function and the bytes that get stored are cropped
// by the other one, so the moment they disagree the preview is lying about what will be saved.
// Both files assert 800x600 -> (100,0,700,600), 600x800 -> (0,100,600,700), and the odd-leftover
// case 101x100 -> (0,0,100,100). If you change one, change both.

import { describe, expect, it } from "vitest";

import {
  centerSquareBox,
  MAX_PHOTO_BYTES,
  PHOTO_REJECTION_TEXT,
  validatePhotoFile,
} from "./photo";

/** A File of a given type/size without allocating the bytes (a 6 MB Blob per case is wasteful). */
function fakeFile(type: string, size: number): File {
  const file = new File([""], "pic", { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("centerSquareBox", () => {
  it("crops the sides of a landscape image", () => {
    expect(centerSquareBox(800, 600)).toEqual([100, 0, 700, 600]);
  });

  it("crops the top and bottom of a portrait image", () => {
    expect(centerSquareBox(600, 800)).toEqual([0, 100, 600, 700]);
  });

  it("leaves a square image untouched", () => {
    expect(centerSquareBox(512, 512)).toEqual([0, 0, 512, 512]);
  });

  it("drops an odd leftover pixel on the far side — the same side the server drops it", () => {
    expect(centerSquareBox(101, 100)).toEqual([0, 0, 100, 100]);
    expect(centerSquareBox(100, 101)).toEqual([0, 0, 100, 100]);
  });

  it("always returns a square inside the image", () => {
    for (const [w, h] of [
      [1, 1],
      [3, 7],
      [1920, 1080],
      [17, 4000],
    ]) {
      const [left, top, right, bottom] = centerSquareBox(w, h);
      expect(right - left).toBe(Math.min(w, h));
      expect(bottom - top).toBe(Math.min(w, h));
      expect(left).toBeGreaterThanOrEqual(0);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(w);
      expect(bottom).toBeLessThanOrEqual(h);
    }
  });
});

describe("validatePhotoFile", () => {
  it("accepts an ordinary photo", () => {
    expect(validatePhotoFile(fakeFile("image/jpeg", 2_000_000))).toBeNull();
  });

  it("accepts every format the server allows", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp"]) {
      expect(validatePhotoFile(fakeFile(type, 1000))).toBeNull();
    }
  });

  it("rejects a non-image", () => {
    expect(validatePhotoFile(fakeFile("application/pdf", 1000))).toBe("type");
  });

  it("rejects a file with no type at all", () => {
    // A drag-and-drop from some file managers arrives with an empty type. Refusing is right:
    // the alternative is a decode failure two steps later with a worse message.
    expect(validatePhotoFile(fakeFile("", 1000))).toBe("type");
  });

  it("rejects a file over the 5 MB cap — the same cap the server enforces", () => {
    expect(validatePhotoFile(fakeFile("image/jpeg", MAX_PHOTO_BYTES + 1))).toBe("size");
    expect(validatePhotoFile(fakeFile("image/jpeg", MAX_PHOTO_BYTES))).toBeNull();
  });

  it("checks the type BEFORE the size, so a huge PDF is called a PDF", () => {
    expect(validatePhotoFile(fakeFile("application/pdf", MAX_PHOTO_BYTES * 10))).toBe("type");
  });

  it("has copy for every rejection it can return", () => {
    expect(PHOTO_REJECTION_TEXT.type).toBeTruthy();
    expect(PHOTO_REJECTION_TEXT.size).toContain("5 МБ");
  });
});
