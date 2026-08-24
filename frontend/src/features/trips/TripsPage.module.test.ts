import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, it, expect } from "vitest";

// A CSS-module class name is HASHED at build time: `.tc-name` in TripsPage.module.css ships as
// `._tc-name_1i9t8_101`. Markup reaches it only through the imported `styles` object. So a rule
// written as a plain local class while the JSX writes the name as a literal string
// (`className="tc-name"`) matches nothing — and nothing says so: no build warning, no type error,
// and in this suite no rendering difference either, because Vitest stubs CSS modules with an
// identity proxy where `styles.x === "x"`. That is precisely why this has to be a SOURCE test.
//
// The screens next door (BalancesPage / HistoryPage / ReportsPage) already carry the answer: wrap
// the ported design-system class in `:global(...)` so the module scopes the WRAPPER and the inner
// name stays the literal the markup writes.

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(resolve(here, name), "utf8");

const moduleCss = read("TripsPage.module.css");
const sources = ["TripCard.tsx", "TripsPage.tsx"].map((name) => ({ name, code: read(name) }));

/** Class names the module will HASH: everything in a selector that is not inside `:global(…)`. */
function localClassNames(css: string): Set<string> {
  let text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/:global\s*\([^)]*\)/g, " ");
  // Collapse declaration blocks from the inside out, so what remains is selectors and at-rule
  // preludes only — no `.class` inside a `{ … }` can be mistaken for a selector.
  for (let previous = ""; previous !== text; ) {
    previous = text;
    text = text.replace(/\{[^{}]*\}/g, " ");
  }
  const out = new Set<string>();
  for (const [, name] of text.matchAll(/\.([A-Za-z_][\w-]*)/g)) out.add(name);
  return out;
}

/** Class names the JSX writes as literal strings — `styles.x` interpolations excluded. */
function literalClassNames(code: string): Set<string> {
  const out = new Set<string>();
  const attribute = /className=(?:"([^"]*)"|\{`([^`]*)`\})/g;
  for (const [, quoted, templated] of code.matchAll(attribute)) {
    const literal = (quoted ?? templated ?? "").replace(/\$\{[^}]*\}/g, " ");
    for (const name of literal.split(/\s+/)) if (name) out.add(name);
  }
  return out;
}

describe("TripsPage.module.css scoping", () => {
  const local = localClassNames(moduleCss);

  it.each(sources)("$name writes no class name the module hashes away", ({ code }) => {
    // Every hit is a rule that styles nothing: the trip NAME loses 19px/700/-0.015em and falls
    // back to plain 16px/400 body text, and the loading skeleton loses `display: flex` so its two
    // blocks stack instead of standing in the row they are imitating.
    const dead = [...literalClassNames(code)].filter((name) => local.has(name));
    expect(dead, "these classes are written globally in JSX but scoped locally in CSS").toEqual([]);
  });

  it("keeps the wrapper classes local — they come through the styles object", () => {
    // The other half of the contract: `.tripCard` / `.skCard` / `.tripGrid` MUST stay hashed,
    // otherwise the rules leak out of the screen. This is what stops the fix above from being
    // «wrap the whole file in :global and move on».
    for (const wrapper of ["tripCard", "skCard", "tripGrid", "tripsHead", "stateWrap"]) {
      expect(local.has(wrapper), `.${wrapper} must stay module-scoped`).toBe(true);
    }
    for (const { code } of sources) {
      expect(literalClassNames(code).has("tripCard"), "the wrapper is never a literal").toBe(false);
    }
  });
});
