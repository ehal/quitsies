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

describe("tokens.css parity (Success Criterion #4)", () => {
  it("has a :root block", () => {
    expect(root, "generated tokens.css must contain a :root block").not.toBe("");
  });

  it.each(REQUIRED_VARS)(
    "generated :root declares %s",
    (cssVar) => {
      // Match a real declaration `--name:` (not just a substring elsewhere).
      const declared = new RegExp(
        `(^|[\\s;{])${cssVar.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\s*:`,
        "m",
      ).test(root);
      expect(declared, `tokens.css :root is missing ${cssVar}`).toBe(true);
    },
  );
});
