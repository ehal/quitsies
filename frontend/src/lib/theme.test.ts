import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_THEME_PREF,
  THEME_STORAGE_KEY,
  applyThemePref,
  isThemePref,
  prefersDark,
  readThemePref,
  resolveTheme,
  writeThemePref,
} from "./theme";

// A storage double that can be made to throw, which is what Safari private mode does.
function storageDouble(initial: Record<string, string> = {}, mode: "ok" | "throws" = "ok"): Storage {
  const map = new Map(Object.entries(initial));
  const boom = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: mode === "throws" ? boom : (k: string) => map.get(k) ?? null,
    setItem: mode === "throws" ? boom : (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  } as Storage;
}

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  vi.unstubAllGlobals();
});

describe("resolveTheme — «система» vs an explicit choice", () => {
  it("follows the device when the preference is «система»", () => {
    // Ф1 test: system + prefers-dark → dark.
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("lets an explicit choice override the device, in BOTH directions", () => {
    // The half people actually complain about is the second one: a dark-preferring phone whose
    // owner wants this one app light.
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", true)).toBe("dark");
  });
});

describe("isThemePref", () => {
  it("accepts the three preferences and nothing else", () => {
    expect(isThemePref("system")).toBe(true);
    expect(isThemePref("light")).toBe(true);
    expect(isThemePref("dark")).toBe(true);
    for (const junk of ["", "DARK", "auto", null, undefined, 3, {}]) {
      expect(isThemePref(junk), String(junk)).toBe(false);
    }
  });
});

describe("readThemePref / writeThemePref", () => {
  it("round-trips a choice", () => {
    const storage = storageDouble();
    writeThemePref("dark", storage);
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(readThemePref(storage)).toBe("dark");
  });

  it("survives a reload — a stored choice is what a fresh read returns", () => {
    // «переключатель работает и переживает перезагрузку» (Ф1 acceptance). A reload is exactly a
    // fresh read of the same storage, which is what this asserts.
    const storage = storageDouble({ [THEME_STORAGE_KEY]: "light" });
    expect(readThemePref(storage)).toBe("light");
  });

  it("falls back to «система» on an empty or corrupted value", () => {
    expect(readThemePref(storageDouble())).toBe(DEFAULT_THEME_PREF);
    expect(readThemePref(storageDouble({ [THEME_STORAGE_KEY]: "midnight" }))).toBe("system");
  });

  it("does not throw when storage does", () => {
    // Private mode must not take the app down over a cosmetic setting.
    const storage = storageDouble({}, "throws");
    expect(readThemePref(storage)).toBe(DEFAULT_THEME_PREF);
    expect(() => writeThemePref("dark", storage)).not.toThrow();
  });
});

describe("applyThemePref", () => {
  it("writes the PREFERENCE, not the resolved theme, onto <html>", () => {
    // The resolution lives in CSS: [data-theme="dark"] and, inside the prefers-color-scheme
    // block, [data-theme="system"]. Writing "dark" for a system-following user would freeze them
    // out of ever following the device again.
    applyThemePref("system");
    expect(document.documentElement.getAttribute("data-theme")).toBe("system");
    applyThemePref("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
});

describe("prefersDark", () => {
  it("reads the media query when the browser has one", () => {
    const matchMedia = vi.fn(() => ({ matches: true })) as unknown as Window["matchMedia"];
    expect(prefersDark({ matchMedia } as Window)).toBe(true);
  });

  it("answers «light» rather than throwing when matchMedia is absent", () => {
    expect(prefersDark(undefined)).toBe(false);
    expect(prefersDark({} as Window)).toBe(false);
  });
});
