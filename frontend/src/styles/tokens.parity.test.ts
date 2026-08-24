import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, it, expect } from "vitest";

// Token-pipeline parity (Success Criterion #4). The Style-Dictionary-generated
// src/styles/tokens.css must supply every flat CSS variable the ported stylesheets consume, and
// every colour it supplies must have a dark counterpart. If a var is missing, the component
// vocabulary renders against an undefined custom property — so this build-assertion fails by
// NAMING the missing var.
//
// Ф7 — THE CONTRACT IS DERIVED, NOT LISTED. Both halves of this gate used to be hand-maintained
// arrays of names, which made it check the one thing it could not: whether somebody REMEMBERED to
// add a name to the array. Measured on the pre-Ф7 file: `REQUIRED_VARS` named 50 of the 83 vars
// design-system.css actually reads, and `THEMED_VARS` named 29 of the 53 theme-varying tokens —
// the 24 duet colours (`--duet-1-a` … `--duet-8-c`), which carry a full second value set for dark,
// were outside the gate entirely. Adding `--newthing` to `:root` alone, or deleting `--duet-4-b`
// from BOTH dark blocks, left all 112 assertions green. The failure that buys is silent and
// theme-shaped: an element that keeps its LIGHT value on a near-black canvas, which no screenshot
// of the light theme and no test of either theme would ever show.
//
// So both lists are now computed from the files themselves:
//   · required  = every `var(--x)` the flat stylesheets reference (minus their own local props);
//   · themed    = every `:root` token whose VALUE contains a colour, minus a short, named,
//                 individually-justified exemption list.
// A new colour is therefore under the gate the moment it is written, not the moment it is
// remembered. The exemptions are asserted in BOTH directions — the name must still exist, and it
// must still be absent from dark — so the list cannot quietly outlive its own reason.

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(resolve(here, name), "utf8");

const tokensCss = read("tokens.css");

/** The stylesheets that consume flat tokens (CSS modules resolve through these same names). */
const CONSUMERS = ["design-system.css", "bookings.css", "read-screens.css", "shopping.css"] as const;

// Isolate the :root block so we assert on the generated declarations, not on
// anything that might appear elsewhere in the file.
const rootMatch = tokensCss.match(/:root\s*\{([\s\S]*?)\n\}/);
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

/* ── deriving the contract ────────────────────────────────────────────────── */

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** `--name: value` pairs of one block, in source order. */
function declarationsIn(block: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const [, name, value] of stripComments(block).matchAll(/(--[\w-]+)\s*:\s*([^;]*);/g)) {
    out.push({ name, value: value.trim() });
  }
  return out;
}

const names = (block: string) => new Set(declarationsIn(block).map((d) => d.name));

/**
 * A value that MENTIONS a colour anywhere. Deliberately not "is a colour": `--e1` is a box-shadow
 * whose oklch tints are what make it theme-varying, and it would be wrong to exclude it because
 * the value also carries lengths. Everything the design calls theme-invariant on purpose — space,
 * radius, type, motion, layout (D0: «радиусы, шрифты, отступы не меняются») — names no colour at
 * all, so the same one test separates them without a second list to maintain.
 */
const MENTIONS_COLOUR = /oklch\(|#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\bcolor\(/;

/**
 * Colour tokens that are theme-INVARIANT on purpose, each with the reason and where it is written
 * down. Anything not on this list is required to have a dark value; the list itself is asserted
 * below in both directions so it cannot rot into a blanket excuse.
 */
const THEME_INVARIANT: Record<string, string> = {
  // tokens.css: a photo needs a dark surround to be judged against in EITHER theme, and the
  // .34-alpha --scrim would let the page show through the lightbox.
  "--scrim-strong": "the receipt lightbox backdrop is dark in both themes",
  // tokens.build.json `brand.$description` and design-system.css:440: the identity tile is coral
  // in both themes exactly as an app icon is, so there is no dark counterpart.
  "--brand-from": "the identity tile is theme-invariant coral",
  "--brand-to": "the identity tile is theme-invariant coral",
  "--brand-on": "the ring and knife ON the coral tile",
  "--brand-segment": "the lifted wedge ON the coral tile",
};

const rootDeclarations = declarationsIn(root);
const rootNames = names(root);

/** Every colour the light theme defines that must be re-stated for dark. */
const THEMED_VARS = rootDeclarations
  .filter((d) => MENTIONS_COLOUR.test(d.value))
  .map((d) => d.name)
  .filter((name) => !(name in THEME_INVARIANT));

/**
 * Every flat token the consuming stylesheets read. A `var(--x, fallback)` is excluded: it renders
 * its own default and so cannot be the undefined-property bug this gate exists for (only
 * `--nav-cells`, which AppShell sets inline per render, is written that way). Custom properties a
 * stylesheet declares for itself (`--avatar-size`, `--tile-size`) are excluded the same way.
 */
const REQUIRED_VARS = [
  ...new Set(
    CONSUMERS.flatMap((file) => {
      const css = stripComments(read(file));
      const own = names(css);
      return [...css.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)]
        .filter(([, , next]) => next === ")")
        .map(([, name]) => name)
        .filter((name) => !own.has(name));
    }),
  ),
].sort();

/** True when `block` carries a real `--name:` declaration (not just the substring). */
function declares(block: string, cssVar: string): boolean {
  const escaped = cssVar.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  return new RegExp(`(^|[\\s;{])${escaped}\\s*:`, "m").test(block);
}

describe("the derivation itself", () => {
  // A derived contract fails OPEN: if either regex stopped matching, `it.each` over an empty array
  // reports zero tests and the suite still goes green — the exact failure mode this file was
  // rewritten to remove. These floors are far below the real counts (83 required / 53 themed at
  // the time of writing) and exist only to make a silently-empty derivation loud.
  it("found the vars the stylesheets read", () => {
    expect(REQUIRED_VARS.length, "no var() references were parsed at all").toBeGreaterThan(40);
  });

  it("found the colours that vary by theme", () => {
    expect(THEMED_VARS.length, "no colour-valued :root tokens were parsed at all").toBeGreaterThan(40);
  });

  it("puts every duet colour under the gate", () => {
    // The 24 duet colours are the concrete set that sat outside the old hand-written list while
    // carrying a complete second value set for dark. Naming them here keeps the fix honest: it is
    // not enough that SOME colours are derived.
    const duets = THEMED_VARS.filter((name) => name.startsWith("--duet-"));
    expect(duets.length, "the per-person duet palette must be theme-gated").toBe(24);
  });
});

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
    // The pre-hydration sibling: correct in the instant before theme-boot.js runs.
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

  it("declares nothing in dark that the light theme never named", () => {
    // The other direction: a dark-only token is a name design-system.css can never resolve in
    // light, and Style Dictionary would emit it without complaint.
    const orphans = [...names(dark)].filter((name) => !rootNames.has(name));
    expect(orphans, "these tokens exist only in the dark theme").toEqual([]);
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

describe("theme-invariant exemptions", () => {
  const exempt = Object.keys(THEME_INVARIANT);

  it.each(exempt)("%s is still a real token", (cssVar) => {
    // A renamed or deleted token would otherwise leave a dead exemption behind, and its successor
    // would join the gate unnoticed only if somebody happened to look.
    expect(declares(root, cssVar), `${cssVar} is exempted from dark parity but no longer exists`).toBe(true);
  });

  it.each(exempt)("%s is genuinely absent from the dark theme", (cssVar) => {
    // The reverse rot: the day one of these DOES get a dark value, the exemption is a lie and the
    // reason above needs rewriting rather than silently outliving the decision it records.
    expect(
      declares(dark, cssVar) || declares(system, cssVar),
      `${cssVar} now has a dark value — it is no longer theme-invariant, so drop the exemption`,
    ).toBe(false);
  });
});
