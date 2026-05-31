// a11y.sweep.test.tsx — the phase-closing accessibility / responsive SWEEP. It enforces the
// statically-checkable halves of the UI-SPEC Hard Interaction Contracts across the WHOLE source tree
// (pixel-level "no horizontal scroll 1024–1920" + visual fidelity stay Manual-Only per VALIDATION.md /
// 05-HUMAN-UAT). Three gates:
//
//   (1) STATIC source scan — NO file under src/ may call `scrollIntoView` (the design ban: it breaks
//       the embedded preview — T-05-39) and NO file may render SERVER text via dangerouslySetInnerHTML
//       (React escaping is the XSS default — T-05-40). Offenders are listed by path:line.
//   (2) INTERACTIVE controls — a representative focusable set (Button, Chip) exposes an accessible
//       name and a real focusable element (so the design-system.css :focus-visible ring has a target).
//   (3) TOKEN PARITY re-check — the generated tokens.css :root still declares the critical design
//       tokens the component vocabulary consumes (the full contract lives in tokens.parity.test.ts;
//       this is the phase-gate re-assertion).
//
// Gate (1) matches actual USAGE, not prose: a `scrollIntoView` CALL always reads `.scrollIntoView(`
// (member access + invocation) and a `dangerouslySetInnerHTML` USE always reads as the JSX prop
// `dangerouslySetInnerHTML=` — so a comment that merely documents the ban ("NEVER scrollIntoView")
// does not trip the gate. The needles are assembled from fragments so THIS file never matches itself.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve, relative } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button, Chip } from "./components";

const SELF = fileURLToPath(import.meta.url); // this scanner's own absolute path
const HERE = dirname(SELF); // .../frontend/src
const SRC_ROOT = HERE;

// Assemble the forbidden-USAGE needles from fragments so this test's own source does not contain the
// literal token (which would make the scanner flag itself). We match the *call*/*prop* form, not bare
// mentions, so documentation of the ban in comments is allowed.
const SCROLL_INTO_VIEW = "scrollIntoView";
const DANGEROUS_HTML = "dangerously" + "SetInnerHTML";
const SCROLL_INTO_VIEW_CALL = "." + SCROLL_INTO_VIEW + "("; // `.scrollIntoView(`
const DANGEROUS_HTML_PROP = DANGEROUS_HTML + "="; // the JSX prop `dangerouslySetInnerHTML=`

/** Recursively collect every .ts/.tsx source file under src/ (skip node_modules / build output). */
function collectSources(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
      collectSources(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      // Skip THIS scanner: it must name the forbidden tokens in its own comments/strings to do its
      // job, so scanning itself would always self-trip. Every OTHER source file is still scanned.
      if (resolve(full) === resolve(SELF)) continue;
      acc.push(full);
    }
  }
  return acc;
}

const SOURCES = collectSources(SRC_ROOT);

describe("a11y sweep — static source bans", () => {
  it("collected a non-trivial set of source files to scan", () => {
    // Guard against a broken walk silently passing the bans (e.g. 0 files scanned).
    expect(SOURCES.length).toBeGreaterThan(30);
  });

  it(`no file under src/ calls ${SCROLL_INTO_VIEW} (design ban — breaks the embedded preview)`, () => {
    const offenders: string[] = [];
    for (const file of SOURCES) {
      const text = readFileSync(file, "utf8");
      const lines = text.split(/\r?\n/);
      lines.forEach((ln, i) => {
        // Match the CALL form (`.scrollIntoView(`), so a comment documenting the ban is allowed.
        if (ln.includes(SCROLL_INTO_VIEW_CALL)) offenders.push(`${relative(SRC_ROOT, file)}:${i + 1}`);
      });
    }
    expect(offenders, `${SCROLL_INTO_VIEW_CALL} found in: ${offenders.join(", ")}`).toEqual([]);
  });

  it(`no file under src/ renders server text via ${DANGEROUS_HTML} (XSS — React escaping is the default)`, () => {
    const offenders: string[] = [];
    for (const file of SOURCES) {
      const text = readFileSync(file, "utf8");
      const lines = text.split(/\r?\n/);
      lines.forEach((ln, i) => {
        // Match the JSX PROP form (`dangerouslySetInnerHTML=`), so a comment mention is allowed.
        if (ln.includes(DANGEROUS_HTML_PROP)) offenders.push(`${relative(SRC_ROOT, file)}:${i + 1}`);
      });
    }
    expect(offenders, `${DANGEROUS_HTML_PROP} found in: ${offenders.join(", ")}`).toEqual([]);
  });
});

describe("a11y sweep — interactive controls expose a focusable, named affordance", () => {
  it("Button renders a real focusable <button> with an accessible name", () => {
    render(<Button>Сохранить</Button>);
    const btn = screen.getByRole("button", { name: "Сохранить" });
    expect(btn.tagName).toBe("BUTTON");
    // A native <button> is focusable (the design-system.css :focus-visible ring has a target).
    btn.focus();
    expect(btn).toHaveFocus();
  });

  it("Chip renders a focusable switch control with its label as the accessible name", () => {
    render(<Chip on>Толя</Chip>);
    // Chip is an interactive selectable control — a real <button role="switch"> (not a bare <span>),
    // so its on/off state is announced and it is keyboard-focusable with a :focus-visible ring target.
    const chip = screen.getByRole("switch", { name: "Толя" });
    expect(chip.tagName).toBe("BUTTON");
    expect(chip).toHaveAttribute("aria-checked", "true");
    chip.focus();
    expect(chip).toHaveFocus();
  });
});

describe("a11y sweep — token parity re-check (phase gate)", () => {
  const tokensCss = readFileSync(resolve(SRC_ROOT, "styles/tokens.css"), "utf8");
  const rootMatch = tokensCss.match(/:root\s*\{([\s\S]*?)\}/);
  const root = rootMatch ? rootMatch[1] : "";

  it("generated tokens.css has a :root block", () => {
    expect(root, "tokens.css must contain a :root block").not.toBe("");
  });

  // A critical cross-section of the full parity contract (tokens.parity.test.ts owns the exhaustive
  // list). These are the tokens the focus ring, surfaces, money colors, radii, and motion depend on.
  const CRITICAL_VARS = [
    "--accent-ring", // the :focus-visible ring
    "--surface",
    "--surface-sunken",
    "--fg-muted",
    "--fg-subtle",
    "--border",
    "--credit",
    "--debit",
    "--danger",
    "--r-md",
    "--r-pill",
    "--font-display",
    "--dur-base",
  ] as const;

  it.each(CRITICAL_VARS)("tokens.css :root declares %s", (cssVar) => {
    const declared = new RegExp(
      `(^|[\\s;{])${cssVar.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\s*:`,
      "m",
    ).test(root);
    expect(declared, `tokens.css :root is missing ${cssVar}`).toBe(true);
  });
});
