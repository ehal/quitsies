import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, it, expect } from "vitest";

// Token-pipeline parity (Success Criterion #4). The Style-Dictionary-generated
// src/styles/tokens.css must supply every flat :root CSS variable that the
// ported design-system.css component classes consume. If any var is missing,
// the component vocabulary renders against an undefined custom property — so
// this build-assertion fails by NAMING the missing var.

const here = dirname(fileURLToPath(import.meta.url));
const tokensCss = readFileSync(resolve(here, "tokens.css"), "utf8");

// Isolate the :root block so we assert on the generated declarations, not on
// anything that might appear elsewhere in the file.
const rootMatch = tokensCss.match(/:root\s*\{([\s\S]*?)\}/);
const root = rootMatch ? rootMatch[1] : "";

// Ф1 — the dark theme is a SECOND value set for the SAME names, emitted into two further blocks
// of this same file. Both are asserted below: a name that exists only in :root silently keeps its
// LIGHT value in dark mode (a white card on a near-black canvas), which is exactly the class of
// hole the Ф1 sweep was closing. The `\n\}` anchor stops each match at the first closing brace in
// column 0, so the @media wrapper does not swallow its own block.
const darkMatch = tokensCss.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
const dark = darkMatch ? darkMatch[1] : "";
const systemMatch = tokensCss.match(/@media \(prefers-color-scheme: dark\)\s*\{([\s\S]*?)\n\}/);
const system = systemMatch ? systemMatch[1] : "";

// Every flat var design-system.css references (the full contract).
const REQUIRED_VARS = [
  // color — semantic
  "--bg",
  "--surface",
  "--surface-raised",
  "--surface-sunken",
  "--fg",
  "--fg-muted",
  "--fg-subtle",
  "--border",
  "--border-strong",
  "--accent",
  "--accent-hover",
  "--accent-press",
  "--accent-weak",
  "--accent-ring",
  "--on-accent",
  "--credit",
  "--credit-weak",
  "--debit",
  "--debit-weak",
  "--danger",
  "--danger-weak",
  "--danger-ring",
  "--toast-bg",
  "--toast-fg",
  "--scrim",
  // The one colour token that is theme-invariant by design (the receipt lightbox backdrop), so it
  // is absent from THEMED_VARS below rather than duplicated with the same value.
  "--scrim-strong",
  "--skeleton-hi",
  // space
  "--sp-1",
  "--sp-4",
  "--sp-16",
  // radius
  "--r-sm",
  "--r-md",
  "--r-lg",
  "--r-xl",
  "--r-pill",
  // elevation
  "--e1",
  "--e2",
  "--e3",
  // type
  "--font-display",
  "--font-body",
  "--font-mono",
  // motion
  "--dur-fast",
  "--dur-base",
  "--dur-slow",
  "--ease-out",
  "--ease-inout",
  "--ease-spring",
  // layout
  "--container",
  "--rail-w",
  "--shell-max",
] as const;

// The theme-VARYING subset: every colour plus the three elevations. Radii, spacing, type and
// motion are theme-invariant by design (D0: «радиусы, шрифты, отступы не меняются») and are
// deliberately absent from the dark blocks — demanding duplicates of them would assert nothing.
const THEMED_VARS = [
  "--bg",
  "--surface",
  "--surface-raised",
  "--surface-sunken",
  "--fg",
  "--fg-muted",
  "--fg-subtle",
  "--border",
  "--border-strong",
  "--accent",
  "--accent-hover",
  "--accent-press",
  "--accent-weak",
  "--accent-ring",
  "--on-accent",
  "--credit",
  "--credit-weak",
  "--debit",
  "--debit-weak",
  "--danger",
  "--danger-weak",
  "--danger-ring",
  "--toast-bg",
  "--toast-fg",
  "--scrim",
  "--skeleton-hi",
  "--e1",
  "--e2",
  "--e3",
] as const;

/** True when `block` carries a real `--name:` declaration (not just the substring). */
function declares(block: string, cssVar: string): boolean {
  const escaped = cssVar.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  return new RegExp(`(^|[\\s;{])${escaped}\\s*:`, "m").test(block);
}

describe("tokens.css parity (Success Criterion #4)", () => {
  it("has a :root block", () => {
    expect(root, "generated tokens.css must contain a :root block").not.toBe("");
  });

  it.each(REQUIRED_VARS)("generated :root declares %s", (cssVar) => {
    expect(declares(root, cssVar), `tokens.css :root is missing ${cssVar}`).toBe(true);
  });
});

describe("tokens.css dark parity (Ф1)", () => {
  it('carries a [data-theme="dark"] block', () => {
    expect(dark, 'generated tokens.css must carry a [data-theme="dark"] block').not.toBe("");
  });

  it("carries a prefers-color-scheme block for «как в системе»", () => {
    expect(system, "generated tokens.css must carry a prefers-color-scheme block").not.toBe("");
    // The default the app writes on <html>. Without this selector «Система» would render light
    // on a dark-preferring OS — the setting would look broken rather than absent.
    expect(system).toContain('[data-theme="system"]');
    // The pre-hydration sibling: correct in the instant before the inline bootstrap script runs.
    expect(system).toContain(":root:not([data-theme])");
  });

  it.each(THEMED_VARS)('[data-theme="dark"] re-declares %s', (cssVar) => {
    expect(declares(dark, cssVar), `${cssVar} keeps its LIGHT value in the dark theme`).toBe(true);
  });

  it.each(THEMED_VARS)("the prefers-color-scheme block re-declares %s", (cssVar) => {
    expect(
      declares(system, cssVar),
      `${cssVar} keeps its LIGHT value for «Система» on a dark-preferring OS`,
    ).toBe(true);
  });

  it("the two dark blocks carry identical declarations", () => {
    // Both are generated from ONE source (tokens.dark.json). If they ever diverged, an explicit
    // «Тёмная» and a system-resolved dark would render differently — a difference no user could
    // explain and no screenshot would catch.
    const declarationsOf = (block: string) =>
      block
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("--"))
        .join("\n");
    expect(declarationsOf(system)).toBe(declarationsOf(dark));
  });
});
