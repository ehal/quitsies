// theme.ts — the light/dark resolver (Ф1 §2).
//
// Three states, not two. «Система» is a real, persisted choice that DEFERS to the OS, not the
// absence of a choice — so the preference and the theme it resolves to are separate types, and
// only the resolved one ever reaches the DOM.
//
//   pref  : "system" | "light" | "dark"   — what the person chose (localStorage)
//   theme : "light" | "dark"              — what actually renders
//
// The DOM contract is a single attribute on <html>: `data-theme="system|light|dark"`, written
// VERBATIM (the resolution is left to CSS). tokens.css declares the dark value set under
// `[data-theme="dark"]` and, inside `@media (prefers-color-scheme: dark)`, under
// `[data-theme="system"]`. So a system-following user who flips their OS theme re-renders with no
// JS involved at all — no listener, no re-render, no flash.
//
// The attribute is written twice: once by an inline script in index.html BEFORE first paint (so a
// dark-preferring device never flashes a cream screen), and once here on mount, which is what
// keeps the two in sync after a change. Both read the same key with the same default; the key is
// exported so the inline script can be checked against it in a test rather than by eye.

import { useCallback, useEffect, useState } from "react";

/** What the person chose. «system» is a choice, not the lack of one. */
export type ThemePref = "system" | "light" | "dark";

/** What actually renders. */
export type ResolvedTheme = "light" | "dark";

/** localStorage key. Namespaced so it survives alongside anything else on the origin. */
export const THEME_STORAGE_KEY = "quitsies.theme";

/** The default: follow the device. */
export const DEFAULT_THEME_PREF: ThemePref = "system";

/** The media query that decides what «system» means. */
export const DARK_QUERY = "(prefers-color-scheme: dark)";

const PREFS: readonly ThemePref[] = ["system", "light", "dark"];

/** Narrow an unknown (a localStorage string, a URL param) to a ThemePref. */
export function isThemePref(value: unknown): value is ThemePref {
  return typeof value === "string" && (PREFS as readonly string[]).includes(value);
}

/**
 * The whole resolution rule: an explicit choice always wins over the device, «system» always
 * defers to it. Pure, so it is testable without a DOM.
 */
export function resolveTheme(pref: ThemePref, prefersDark: boolean): ResolvedTheme {
  if (pref === "light" || pref === "dark") return pref;
  return prefersDark ? "dark" : "light";
}

/** True when the device asks for dark. Safe in jsdom/SSR (no matchMedia → false). */
export function prefersDark(win: Window | undefined = globalThis.window): boolean {
  return typeof win?.matchMedia === "function" ? win.matchMedia(DARK_QUERY).matches : false;
}

/**
 * The stored preference, or the default. A private-mode / disabled-storage throw must not take
 * the app down over a cosmetic setting, so every storage access here is defensive.
 */
export function readThemePref(storage: Storage | undefined = safeStorage()): ThemePref {
  try {
    const raw = storage?.getItem(THEME_STORAGE_KEY);
    return isThemePref(raw) ? raw : DEFAULT_THEME_PREF;
  } catch {
    return DEFAULT_THEME_PREF;
  }
}

/** Persist the preference. Silent no-op when storage is unavailable. */
export function writeThemePref(pref: ThemePref, storage: Storage | undefined = safeStorage()): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    /* private mode / quota — the in-memory choice still applies for this session */
  }
}

/** Write the preference onto <html> as `data-theme`. CSS does the resolving. */
export function applyThemePref(pref: ThemePref, root: HTMLElement | undefined = document?.documentElement): void {
  root?.setAttribute("data-theme", pref);
}

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Read/write the preference from a component. Returns the stored pref and a setter that persists
 * it AND writes the attribute, so every surface that offers the control stays in sync.
 *
 * Deliberately NOT a context: there is exactly one consumer of the value (the control that shows
 * which option is selected) and exactly one effect (the attribute), and both are cheap. A
 * provider would add a re-render boundary around the whole app to move one string.
 */
export function useThemePref(): [ThemePref, (pref: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(() => readThemePref());

  // Keep <html> in step with the stored value on mount. The inline bootstrap in index.html has
  // already done this before paint; this covers the case where storage changed in another tab
  // before this one mounted, and makes the component the single writer from here on.
  useEffect(() => {
    applyThemePref(pref);
  }, [pref]);

  const choose = useCallback((next: ThemePref) => {
    writeThemePref(next);
    setPref(next);
  }, []);

  return [pref, choose];
}
