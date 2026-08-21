// formSections.test.tsx — the component-level contract for the v2 form's presentational sections.
//
// jsdom HAS NO LAYOUT: `getBoundingClientRect()` returns zeros, so "is this chevron a 44px hit
// target?" cannot be asked of the DOM. The geometry acceptance criteria are therefore pinned in TWO
// halves, and both have to hold for the criterion to be met:
//
//   · the DOM half — does the element carry the class the design assigns it? (rendered here)
//   · the CSS half — does that class carry the size the FLOW artboards specify? (read out of
//     AddExpensePage.module.css as text, the same trick a11y.sweep.test.tsx uses for its bans)
//
// Asserting only the first would pass a 12px chevron; asserting only the second would pass a rule
// nothing renders. The stylesheet is also swept for literal colours — a single `oklch(` or `#fff`
// in it would mean the form stops following phase 1's dark theme, silently, in one place.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ComponentProps } from "react";

import { Avatar, Money } from "../../components";
import {
  AlcoholSection,
  AmountCard,
  CategoryChips,
  DatePanel,
  FactRow,
  FactRowCard,
  FaceToggleRow,
  PaymentCounter,
  PayerSection,
  PersonalItemsSection,
  ReconcileNotice,
  ReconcileStrip,
  SectionCard,
  collectiveCount,
  currencySymbol,
} from "./formSections";
import type {
  NoticeDishRow,
  NoticePayerRow,
  ReconcileNoticeReport,
  SectionMember,
} from "./formSections";
import styles from "./AddExpensePage.module.css";

// ──────────────────────────────────────────────────────────────────────────────
// Fixtures — the artboards' own people and numbers, so the drawings double as
// test data (Греция, июнь 2026: Женя+Галя, Толя+Вика, Тимофей+Юля).
// ──────────────────────────────────────────────────────────────────────────────

const MEMBERS: SectionMember[] = [
  { id: 1, name: "Женя", isPayerNode: true },
  { id: 2, name: "Галя" },
  { id: 3, name: "Толя", isPayerNode: true },
  { id: 4, name: "Вика" },
  { id: 5, name: "Тимофей", isPayerNode: true },
  { id: 6, name: "Юля" },
];

const ALL_ON: Record<number, boolean> = { 1: true, 2: true, 3: true, 4: true, 5: true, 6: true };

// ──────────────────────────────────────────────────────────────────────────────
// The stylesheet, read as text.
// ──────────────────────────────────────────────────────────────────────────────

const CSS_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "AddExpensePage.module.css");
const CSS_RAW = readFileSync(CSS_PATH, "utf8");
/** Comments removed — a selector list may be interrupted by one, and prose must not be scanned. */
const CSS = CSS_RAW.replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * Every declaration block whose selector list contains EXACTLY `selector` (so `.face` does not
 * pick up `.faceAvatar`, and `.counterInvalid` is found even when it shares a rule with
 * `.counterOver`). Nested @media blocks are matched too — the inner rules parse as their own
 * `prelude { … }` pairs because the prelude pattern cannot cross a brace.
 */
function blocksFor(selector: string): string[] {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(CSS)) !== null) {
    const selectors = m[1].split(",").map((s) => s.trim());
    if (selectors.includes(selector)) out.push(m[2]);
  }
  return out;
}

/** All declarations for a selector, whitespace-collapsed, as one searchable string. */
function declarations(selector: string): string {
  const blocks = blocksFor(selector);
  expect(blocks.length, `no rule found for ${selector} in AddExpensePage.module.css`).toBeGreaterThan(0);
  return blocks.join(" ").replace(/\s+/g, " ");
}

// ──────────────────────────────────────────────────────────────────────────────
// 1. Geometry — the FLOW artboards, not the pattern sheet
// ──────────────────────────────────────────────────────────────────────────────

describe("geometry contract (the flow artboards win over the pattern sheet)", () => {
  it("the fact row is 52px tall with the artboard's asymmetric padding", () => {
    const css = declarations(".factRow");
    expect(css).toMatch(/min-height:\s*52px/);
    expect(css).toMatch(/padding:\s*0 4px 0 16px/);
  });

  it("the chevron sits in a 44×44 wrapper (the pattern sheet's bare 14px glyph would fail ≥44px)", () => {
    const css = declarations(".chevron");
    expect(css).toMatch(/width:\s*44px/);
    expect(css).toMatch(/height:\s*44px/);
  });

  it("the erase «×» and the row remove «×» are 44×44 hit targets", () => {
    for (const selector of [".eraseBtn", ".rowRemove"]) {
      const css = declarations(selector);
      expect(css, selector).toMatch(/width:\s*44px/);
      expect(css, selector).toMatch(/height:\s*44px/);
    }
  });

  it("a face toggle is at least 44×44, and its avatar is drawn at 44px", () => {
    const face = declarations(".face");
    expect(face).toMatch(/min-width:\s*44px/);
    expect(face).toMatch(/min-height:\s*44px/);
    const avatar = declarations(".faceAvatar");
    expect(avatar).toMatch(/width:\s*44px/);
    expect(avatar).toMatch(/height:\s*44px/);
  });

  it("the dish row is 28 / 46 / 96 (Ш4), not the pattern sheet's 26 / 42 / 84", () => {
    expect(declarations(".dishAvatar :global(.avatar)")).toMatch(/width:\s*28px/);
    expect(declarations(".dishTitleField")).toMatch(/min-height:\s*46px/);
    const price = declarations(".dishPrice");
    expect(price).toMatch(/width:\s*96px/);
    expect(price).toMatch(/min-height:\s*46px/);
  });

  it("the payer field is 106×46 (Ш5), not the pattern sheet's 96×42", () => {
    const css = declarations(".payerField");
    expect(css).toMatch(/width:\s*106px/);
    expect(css).toMatch(/min-height:\s*46px/);
  });

  it("the auto (unfrozen) payer field is dashed and sunken — «пунктирная рамка + бейдж авто»", () => {
    const css = declarations(".payerFieldAuto");
    expect(css).toMatch(/border-style:\s*dashed/);
    expect(css).toMatch(/background:\s*var\(--surface-sunken\)/);
  });
});

describe("the stylesheet stays token-only, so the dark theme needs no second file", () => {
  it("declares no literal colour anywhere — every colour is var(--…)", () => {
    // Colour FUNCTIONS and hex literals only: `color-mix(in oklab, var(--accent) 12%, transparent)`
    // composes tokens and is allowed, an `oklch(64% 0.17 34)` is a hole in the theme.
    const offenders = CSS.split(/\r?\n/)
      .map((line, i) => [i + 1, line] as const)
      .filter(([, line]) => /oklch\(|#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(line));
    expect(offenders.map(([n, l]) => `${n}: ${l.trim()}`)).toEqual([]);
  });

  it("gives the «invalid» counter a real treatment — it must read as a problem, not as a blank", () => {
    // The state exists in the pure layer (a payer row that is not a usable claim) and pattern 7
    // draws no swatch for it. Left unstyled it renders as a neutral card with an invisible dot on a
    // bill submit will refuse.
    const css = declarations(".counterInvalid");
    expect(css).toMatch(/background:\s*var\(--danger-weak\)/);
    expect(css).toMatch(/color:\s*var\(--danger\)/);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 2. Fact rows and section cards — the aria-expanded backbone
// ──────────────────────────────────────────────────────────────────────────────

describe("FactRow — the whole row is the button, and it says the fact", () => {
  it("exposes aria-expanded and an accessible name that carries the VALUE, not «настроить»", () => {
    render(
      <FactRowCard>
        <FactRow expanded={false} onToggle={() => {}}>
          Участвуют <b>все 6</b> · по €31.07
        </FactRow>
      </FactRowCard>,
    );
    const row = screen.getByRole("button");
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row).toHaveAccessibleName("Участвуют все 6 · по €31.07");
    expect(row.className).toContain(styles.factRow);
  });

  it("flips aria-expanded when open and calls onToggle on click", async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      <FactRow expanded={false} onToggle={onToggle}>
        Алкоголь — <b>нет</b>
      </FactRow>,
    );
    await user.click(screen.getByRole("button"));
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <FactRow expanded onToggle={onToggle}>
        Алкоголь — <b>нет</b>
      </FactRow>,
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "true");
  });

  it("wraps its chevron in the 44px hit target and points aria-controls at the panel", () => {
    const { container } = render(
      <FactRow expanded={false} onToggle={() => {}} controls="sec-eaters">
        Ели <b>все 6</b>
      </FactRow>,
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-controls", "sec-eaters");
    expect(container.querySelector(`.${styles.chevron}`)).not.toBeNull();
  });

  it("renders a leading avatar through the phase-1 Avatar (duet colours), never a raw span", () => {
    const { container } = render(
      <FactRow
        expanded={false}
        onToggle={() => {}}
        leading={<Avatar name="Женя" personId={1} payer aria-hidden />}
      >
        Платил <b>Женя (вы)</b> · вся сумма
      </FactRow>,
    );
    // The row's accessible name must still be the fact — a decorative avatar adds nothing to it.
    expect(screen.getByRole("button")).toHaveAccessibleName("Платил Женя (вы) · вся сумма");
    expect(container.querySelector(`.${styles.factLead}`)).not.toBeNull();
    // …and it is the phase-1 Avatar with its duet colour, not a hand-rolled initials span.
    expect(container.querySelector(".avatar.duet")).not.toBeNull();
  });
});

describe("SectionCard — the expanded twin of a fact row", () => {
  it("keeps the same chevron affordance (aria-expanded=true), the title, the suffix and the footer", async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    render(
      <SectionCard
        title="Кто ел общее"
        suffix="· 5 из 6"
        onToggle={onToggle}
        panelId="sec-eaters"
        footer={<ReconcileStrip>еда €108.00 на пятерых</ReconcileStrip>}
      >
        <p>тело секции</p>
      </SectionCard>,
    );
    const head = screen.getByRole("button", { name: "Кто ел общее · 5 из 6" });
    expect(head).toHaveAttribute("aria-expanded", "true");
    expect(head).toHaveAttribute("aria-controls", "sec-eaters");
    await user.click(head);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.getByText("еда €108.00 на пятерых")).toBeInTheDocument();
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 3. Face toggles — ring + badge, never colour alone
// ──────────────────────────────────────────────────────────────────────────────

describe("FaceToggleRow — role=switch, and selectedness is never colour alone", () => {
  it("renders one switch per member with the name as its accessible name", () => {
    render(
      <FaceToggleRow label="Кто ел общее" members={MEMBERS} selected={ALL_ON} onToggle={() => {}} />,
    );
    const group = screen.getByRole("group", { name: "Кто ел общее" });
    const switches = within(group).getAllByRole("switch");
    expect(switches).toHaveLength(6);
    expect(switches.map((s) => s.getAttribute("aria-label"))).toEqual([
      "Женя",
      "Галя",
      "Толя",
      "Вика",
      "Тимофей",
      "Юля",
    ]);
    for (const s of switches) expect(s).toHaveAttribute("aria-checked", "true");
  });

  it("a cleared member is aria-checked=false AND loses the check badge (not just the colour)", () => {
    const { container } = render(
      <FaceToggleRow
        label="Кто ел общее"
        members={MEMBERS}
        selected={{ ...ALL_ON, 6: false }}
        onToggle={() => {}}
      />,
    );
    const yulia = screen.getByRole("switch", { name: "Юля" });
    expect(yulia).toHaveAttribute("aria-checked", "false");
    expect(yulia.className).toContain(styles.faceOff);
    // Five badges for five selected faces; the cleared one has none.
    expect(container.querySelectorAll(`.${styles.faceBadge}`)).toHaveLength(5);
    expect(yulia.querySelector(`.${styles.faceBadge}`)).toBeNull();
  });

  it("reports the tapped member and renders avatars through the phase-1 duet component", async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <FaceToggleRow label="Кто пил" members={MEMBERS} selected={{ 1: true, 3: true }} onToggle={onToggle} />,
    );
    await user.click(screen.getByRole("switch", { name: "Толя" }));
    expect(onToggle).toHaveBeenCalledWith(3);
    // `.avatar.duet` is phase 1's marker: the gradient duet was chosen from `personId`. A hand-rolled
    // initials span would not carry it — that is the point of the assertion.
    expect(container.querySelectorAll(".avatar.duet")).toHaveLength(6);
  });

  it("every face carries the ≥44px class", () => {
    const { container } = render(
      <FaceToggleRow label="Кто пил" members={MEMBERS} selected={{}} onToggle={() => {}} />,
    );
    const faces = container.querySelectorAll(`.${styles.face}`);
    expect(faces).toHaveLength(6);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 4. The amount card, the category chips, the date panel
// ──────────────────────────────────────────────────────────────────────────────

function renderAmountCard(overrides: Partial<ComponentProps<typeof AmountCard>> = {}) {
  const props = {
    value: "186.40",
    onChange: vi.fn(),
    currency: "EUR",
    dateWord: "сегодня",
    dateExpanded: false,
    onOpenDate: vi.fn(),
    datePanelId: "date-panel",
    title: "Ужин в пятницу, 21.08",
    titleEdited: false,
    onTitleChange: vi.fn(),
    onEraseTitle: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<AmountCard {...props} />) };
}

describe("AmountCard — the first field, the date opener and the auto-title", () => {
  it("is a decimal-keypad input labelled «Сумма по чеку» and reports what is typed", () => {
    const { props } = renderAmountCard();
    const input = screen.getByLabelText("Сумма по чеку");
    expect(input).toHaveAttribute("inputmode", "decimal");
    expect(input).toHaveValue("186.40");
    fireEvent.change(input, { target: { value: "186,40" } });
    expect(props.onChange).toHaveBeenCalledWith("186,40");
  });

  it("renders the currency as a SIGN, and the label «Сумма по чеку» beside it", () => {
    renderAmountCard();
    expect(screen.getByText("Сумма по чеку")).toBeInTheDocument();
    expect(screen.getByText("€")).toBeInTheDocument();
  });

  it("the date opener carries aria-expanded and points at the panel", async () => {
    const user = userEvent.setup();
    const { props } = renderAmountCard();
    const opener = screen.getByRole("button", { name: "Дата: сегодня" });
    expect(opener).toHaveAttribute("aria-expanded", "false");
    expect(opener).toHaveAttribute("aria-controls", "date-panel");
    await user.click(opener);
    expect(props.onOpenDate).toHaveBeenCalledTimes(1);
  });

  it("shows the generated title as an erasable 44px «×» (pattern 12)", async () => {
    const user = userEvent.setup();
    const { props } = renderAmountCard();
    expect(screen.getByLabelText("Название расхода")).toHaveValue("Ужин в пятницу, 21.08");
    const erase = screen.getByRole("button", { name: "Стереть название" });
    expect(erase.className).toContain(styles.eraseBtn);
    await user.click(erase);
    expect(props.onEraseTitle).toHaveBeenCalledTimes(1);
  });

  it("an edited title reads «отредактировано» and offers no «×» — it no longer regenerates", () => {
    renderAmountCard({ title: "Таверна у порта", titleEdited: true });
    expect(screen.getByText("отредактировано")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Стереть название" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Название расхода").className).toContain(styles.titleInputEdited);
  });
});

describe("CategoryChips — single select over the trip's own list", () => {
  const CATEGORIES = [
    { id: 10, name: "Еда", supports_alcohol: true },
    { id: 11, name: "Магазин", supports_alcohol: false },
    { id: 12, name: "Экскурсия", supports_alcohol: false },
  ];

  it("marks the selected chip with aria-checked AND a glyph — never colour alone", () => {
    render(<CategoryChips categories={CATEGORIES} value={10} onChange={() => {}} />);
    const chips = screen.getAllByRole("radio");
    expect(chips.map((c) => c.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    // The selected chip gains the category glyph; the unselected ones carry no svg at all.
    expect(chips[0].querySelector("svg")).not.toBeNull();
    expect(chips[1].querySelector("svg")).toBeNull();
  });

  it("hands back the WHOLE category (the caller needs supports_alcohol)", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<CategoryChips categories={CATEGORIES} value={10} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Магазин" }));
    expect(onChange).toHaveBeenCalledWith(CATEGORIES[1]);
  });

  it("«+» opens the trip's category list in a NEW TAB — leaving the route loses the draft", () => {
    render(<CategoryChips categories={CATEGORIES} value={10} onChange={() => {}} addHref="/trips/1/settings" />);
    const add = screen.getByRole("link", { name: "Своя категория" });
    expect(add).toHaveAttribute("target", "_blank");
    expect(add.getAttribute("rel")).toContain("noopener");
  });
});

describe("DatePanel — pattern 17", () => {
  it("offers «Сегодня · Вчера · Дата…» and marks the current preset", async () => {
    const onPreset = vi.fn();
    const user = userEvent.setup();
    render(
      <DatePanel
        preset="yesterday"
        onPreset={onPreset}
        date="2026-08-20"
        onDate={() => {}}
        showMeals={false}
        meal={null}
        onMeal={() => {}}
      />,
    );
    const group = screen.getByRole("radiogroup", { name: "Когда это было" });
    const chips = within(group).getAllByRole("radio");
    expect(chips.map((c) => c.textContent)).toEqual(["Сегодня", "Вчера", "Дата…"]);
    expect(chips[1]).toHaveAttribute("aria-checked", "true");
    await user.click(chips[0]);
    expect(onPreset).toHaveBeenCalledWith("today");
  });

  it("shows the meal chips only for a category the bill can carry drinks on", () => {
    const { rerender } = render(
      <DatePanel
        preset="yesterday"
        onPreset={() => {}}
        date="2026-08-20"
        onDate={() => {}}
        showMeals={false}
        meal="dinner"
        onMeal={() => {}}
      />,
    );
    expect(screen.queryByRole("radiogroup", { name: "Приём пищи" })).not.toBeInTheDocument();

    rerender(
      <DatePanel
        preset="yesterday"
        onPreset={() => {}}
        date="2026-08-20"
        onDate={() => {}}
        showMeals
        meal="dinner"
        onMeal={() => {}}
      />,
    );
    const meals = within(screen.getByRole("radiogroup", { name: "Приём пищи" })).getAllByRole("radio");
    expect(meals.map((c) => c.textContent)).toEqual(["Завтрак", "Обед", "Ужин"]);
    expect(meals[2]).toHaveAttribute("aria-checked", "true");
  });

  it("«Дата…» reveals the native calendar field", () => {
    const onDate = vi.fn();
    render(
      <DatePanel
        preset="custom"
        onPreset={() => {}}
        date="2026-08-18"
        onDate={onDate}
        showMeals={false}
        meal={null}
        onMeal={() => {}}
      />,
    );
    const field = screen.getByLabelText("Дата расхода");
    expect(field).toHaveValue("2026-08-18");
    fireEvent.change(field, { target: { value: "2026-08-17" } });
    expect(onDate).toHaveBeenCalledWith("2026-08-17");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 5. Alcohol, dishes, payers
// ──────────────────────────────────────────────────────────────────────────────

describe("AlcoholSection — one number, the drinkers, and the mint sentence", () => {
  it("renders the verbatim helper line, the sum field and «по €27.00 на пившего»", () => {
    const onAmountChange = vi.fn();
    render(
      <AlcoholSection
        members={MEMBERS}
        drank={{ 1: true, 3: true }}
        onToggleDrinker={() => {}}
        amount="54.00"
        onAmountChange={onAmountChange}
        perDrinker={<Money value="27.00" currency="EUR" />}
        onOpenDetails={() => {}}
        onToggle={() => {}}
        reconcile="еда €132.40 на шестерых + алкоголь €54.00 на двоих"
      />,
    );
    expect(screen.getByText("Кто пил — делим алкоголь только между ними")).toBeInTheDocument();
    const sum = screen.getByLabelText("Сумма алкоголя из счёта");
    expect(sum).toHaveValue("54.00");
    fireEvent.change(sum, { target: { value: "60" } });
    expect(onAmountChange).toHaveBeenCalledWith("60");
    expect(screen.getByText(/на пившего/)).toHaveTextContent("по €27.00 на пившего");
    expect(
      screen.getByText("еда €132.40 на шестерых + алкоголь €54.00 на двоих"),
    ).toBeInTheDocument();
  });

  it("offers the door to the detailed items with the multiplication sign, U+00D7", async () => {
    const onOpenDetails = vi.fn();
    const user = userEvent.setup();
    render(
      <AlcoholSection
        members={MEMBERS}
        drank={{}}
        onToggleDrinker={() => {}}
        amount=""
        onAmountChange={() => {}}
        onOpenDetails={onOpenDetails}
        onToggle={() => {}}
      />,
    );
    const link = screen.getByRole("button", { name: /Подробно: позиции/ });
    expect(link).toHaveTextContent("Подробно: позиции (цена × литры / поштучно)");
    await user.click(link);
    expect(onOpenDetails).toHaveBeenCalledTimes(1);
  });
});

describe("PersonalItemsSection — Ш4, the dish that belongs to one person", () => {
  const ITEMS = [{ id: "d1", memberId: 6, title: "", amount: "24.40" }];

  it("counts the rows in the header and offers «Отдельно: Юля» as an erasable placeholder", async () => {
    const onEraseTitle = vi.fn();
    const user = userEvent.setup();
    render(
      <PersonalItemsSection
        items={ITEMS}
        members={MEMBERS}
        onTitleChange={() => {}}
        onEraseTitle={onEraseTitle}
        onAmountChange={() => {}}
        onAdd={() => {}}
        onToggle={() => {}}
        reconcile="еда €108.00 на пятерых + отдельно: Юля €24.40 + алкоголь €54.00 на двоих"
      />,
    );
    expect(screen.getByRole("button", { name: "Отдельные блюда · 1" })).toBeInTheDocument();
    const title = screen.getByLabelText("Название блюда — Юля");
    expect(title).toHaveAttribute("placeholder", "Отдельно: Юля");
    await user.click(screen.getByRole("button", { name: "Стереть название блюда — Юля" }));
    expect(onEraseTitle).toHaveBeenCalledWith("d1");
  });

  it("reports the price the owner typed and adds another dish on «Ещё блюдо»", async () => {
    const onAmountChange = vi.fn();
    const onAdd = vi.fn();
    const user = userEvent.setup();
    render(
      <PersonalItemsSection
        items={ITEMS}
        members={MEMBERS}
        onTitleChange={() => {}}
        onEraseTitle={() => {}}
        onAmountChange={onAmountChange}
        onAdd={onAdd}
        onToggle={() => {}}
      />,
    );
    const price = screen.getByLabelText("Цена блюда — Юля");
    expect(price).toHaveValue("24.40");
    expect(price).toHaveAttribute("inputmode", "decimal");
    fireEvent.change(price, { target: { value: "24,40" } });
    expect(onAmountChange).toHaveBeenCalledWith("d1", "24,40");
    await user.click(screen.getByRole("button", { name: "Ещё блюдо" }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("renders the row-remove «×» only when the page asks for one", () => {
    const { rerender } = render(
      <PersonalItemsSection
        items={ITEMS}
        members={MEMBERS}
        onTitleChange={() => {}}
        onEraseTitle={() => {}}
        onAmountChange={() => {}}
        onAdd={() => {}}
        onToggle={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: /Убрать блюдо/ })).not.toBeInTheDocument();

    const onRemove = vi.fn();
    rerender(
      <PersonalItemsSection
        items={ITEMS}
        members={MEMBERS}
        onTitleChange={() => {}}
        onEraseTitle={() => {}}
        onAmountChange={() => {}}
        onAdd={() => {}}
        onRemove={onRemove}
        onToggle={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Убрать блюдо — Юля" }));
    expect(onRemove).toHaveBeenCalledWith("d1");
  });
});

describe("PayerSection — «авто» vs «вручную» (pattern 13)", () => {
  function renderPayers(overrides: Partial<ComponentProps<typeof PayerSection>> = {}) {
    const props = {
      members: MEMBERS,
      primaryMemberId: 1,
      primaryAmount: "100.00",
      onPrimaryAmountChange: vi.fn(),
      frozen: false,
      coPayers: [{ memberId: 3, amount: "86.40" }],
      onCoPayerMemberChange: vi.fn(),
      onCoPayerAmountChange: vi.fn(),
      onRemoveCoPayer: vi.fn(),
      onAddCoPayer: vi.fn(),
      onToggle: vi.fn(),
      billLabel: "· счёт €186.40",
      ...overrides,
    };
    return { props, ...render(<PayerSection {...props} />) };
  }

  it("the live primary is badged «авто» and its field carries the dashed treatment", () => {
    renderPayers();
    expect(screen.getByRole("button", { name: "Кто платил · счёт €186.40" })).toBeInTheDocument();
    expect(screen.getByText("авто")).toBeInTheDocument();
    const field = screen.getByLabelText("Сумма плательщика — Женя");
    expect(field).toHaveValue("100.00");
    expect(field.className).toContain(styles.payerFieldAuto);
  });

  it("a hand-edited primary is badged «вручную» and loses the dashed treatment", () => {
    renderPayers({ frozen: true, primaryAmount: "90.00" });
    expect(screen.getByText("вручную")).toBeInTheDocument();
    expect(screen.getByLabelText("Сумма плательщика — Женя").className).not.toContain(
      styles.payerFieldAuto,
    );
  });

  it("reports a co-payer's typed amount by ROW INDEX and offers «Добавить плательщика»", async () => {
    const user = userEvent.setup();
    const { props } = renderPayers();
    fireEvent.change(screen.getByLabelText("Сумма плательщика — Толя"), {
      target: { value: "86,40" },
    });
    expect(props.onCoPayerAmountChange).toHaveBeenCalledWith(0, "86,40");
    await user.click(screen.getByRole("button", { name: "Добавить плательщика" }));
    expect(props.onAddCoPayer).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Убрать плательщика — Толя" }));
    expect(props.onRemoveCoPayer).toHaveBeenCalledWith(0);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 6. The payment counter (pattern 7) — including the state pattern 7 never drew
// ──────────────────────────────────────────────────────────────────────────────

describe("PaymentCounter — dot + word + colour, and no false green", () => {
  const money = (v: string) => <Money value={v} currency="EUR" />;

  it("is neutral on an empty form: «введите сумму счёта», never «сходится» (audit 15)", () => {
    render(<PaymentCounter state="neutral" />);
    const counter = screen.getByRole("status");
    expect(counter).toHaveTextContent("введите сумму счёта");
    expect(counter.textContent).not.toContain("сходится");
    expect(counter.className).toContain(styles.counterNeutral);
  });

  it("reads «— сходится» when the rows reconcile", () => {
    render(<PaymentCounter state="exact" paid={money("186.40")} total={money("186.40")} />);
    expect(screen.getByRole("status")).toHaveTextContent("оплачено €186.40 из €186.40 — сходится");
  });

  it("reads «осталось» under and «превышение» over", () => {
    const { rerender } = render(
      <PaymentCounter state="under" paid={money("176.40")} total={money("186.40")} remaining={money("10.00")} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "оплачено €176.40 из €186.40 · осталось €10.00",
    );
    rerender(
      <PaymentCounter state="over" paid={money("200.00")} total={money("186.40")} remaining={money("13.60")} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "оплачено €200.00 из €186.40 · превышение €13.60",
    );
  });

  it("«invalid» names the problem and takes the danger treatment, not the neutral one", () => {
    render(<PaymentCounter state="invalid" paid={money("186.40")} total={money("186.40")} />);
    const counter = screen.getByRole("status");
    // The rows add up — that is exactly why this must NOT say «сходится».
    expect(counter.textContent).not.toContain("сходится");
    expect(counter).toHaveTextContent("есть отрицательная сумма");
    expect(counter.className).toContain(styles.counterInvalid);
    expect(counter.className).not.toContain(styles.counterNeutral);
  });

  it("shows «Выровнять» only when the caller supplies the action", async () => {
    const onLevelUp = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      <PaymentCounter state="under" paid={money("176.40")} total={money("186.40")} remaining={money("10.00")} />,
    );
    expect(screen.queryByRole("button", { name: "Выровнять" })).not.toBeInTheDocument();

    rerender(
      <PaymentCounter
        state="under"
        paid={money("176.40")}
        total={money("186.40")}
        remaining={money("10.00")}
        onLevelUp={onLevelUp}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Выровнять" }));
    expect(onLevelUp).toHaveBeenCalledTimes(1);
  });

  it("is a polite live region, so the counter is heard as it changes", () => {
    render(<PaymentCounter state="neutral" />);
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 6b. ReconcileNotice — the value that moved without anybody touching its field
// ──────────────────────────────────────────────────────────────────────────────

describe("ReconcileNotice — naming what the form moved by itself", () => {
  // The reviewer's own case: чек 186.40 → Толя 86.40 → the total corrected to 50.00. The reducer
  // rewrites Толя's field and reports it; ROW 1 is Толя, and `members[1]` is Галя — so an index
  // read against the wrong array names the wrong person, which is the bug this component prevents.
  const PAYER_ROWS: NoticePayerRow[] = [{ memberId: 1 }, { memberId: 3 }];
  const DISHES: NoticeDishRow[] = [{ memberId: 6, title: "" }];

  const TOTAL_MOVED_TOLYA: ReconcileNoticeReport = {
    source: "total",
    components: [],
    coPayers: [{ index: 1, fromMinor: 8640, toMinor: 5000 }],
  };

  const NOTHING: ReconcileNoticeReport = { source: null, components: [], coPayers: [] };

  function renderNotice(
    report: ReconcileNoticeReport,
    overrides: Partial<ComponentProps<typeof ReconcileNotice>> = {},
  ) {
    return render(
      <ReconcileNotice
        report={report}
        members={MEMBERS}
        payerRows={PAYER_ROWS}
        dishes={DISHES}
        currency="EUR"
        minorUnits={2}
        onDismiss={() => {}}
        {...overrides}
      />,
    );
  }

  it("names the person whose number moved and the value it now holds", () => {
    renderNotice(TOTAL_MOVED_TOLYA);
    expect(screen.getByRole("status")).toHaveTextContent("Толя — теперь €50.00");
  });

  it("reads the co-payer index against payers.rows — never against the roster", () => {
    renderNotice(TOTAL_MOVED_TOLYA);
    const notice = screen.getByRole("status");
    // `members[1]` is Галя; only `payerRows[1]` is Толя. Naming the wrong human about money is
    // worse than naming nobody, which is why the reducer remaps the index before it ever ships.
    expect(notice.textContent).not.toContain("Галя");
    expect(notice).toHaveTextContent("Толя");
  });

  it("names the alcohol field, and a dish by the words its own row shows", () => {
    const { rerender } = renderNotice({
      source: "total",
      components: [
        { kind: "alcohol", index: null, fromMinor: 5400, toMinor: 560 },
        { kind: "dish", index: 0, fromMinor: 2440, toMinor: 0 },
      ],
      coPayers: [],
    });
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Алкоголь — теперь €5.60");
    // The dish row's title is empty, so the row shows the placeholder built from its owner.
    expect(notice).toHaveTextContent("Отдельно: Юля — теперь €0.00");

    rerender(
      <ReconcileNotice
        report={{
          source: "total",
          components: [{ kind: "dish", index: 0, fromMinor: 2440, toMinor: 1200 }],
          coPayers: [],
        }}
        members={MEMBERS}
        payerRows={PAYER_ROWS}
        dishes={[{ memberId: 6, title: "Мидии" }]}
        currency="EUR"
        minorUnits={2}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Мидии — теперь €12.00");
  });

  it("never shows the value that used to be in the field", () => {
    renderNotice(TOTAL_MOVED_TOLYA);
    // `fromMinor` can be NEGATIVE (a pasted «-50.00» reads as a 0 claim), and <Money> renders
    // magnitude — a «было …» line would be a lie in exactly the case that needs the truth.
    expect(screen.getByRole("status").textContent).not.toContain("86.40");
  });

  it("says WHICH action moved the numbers — a corrected total or «Выровнять»", () => {
    const { rerender } = renderNotice(TOTAL_MOVED_TOLYA);
    expect(screen.getByRole("status")).toHaveTextContent("Сумма чека изменилась");

    rerender(
      <ReconcileNotice
        report={{ ...TOTAL_MOVED_TOLYA, source: "level-up" }}
        members={MEMBERS}
        payerRows={PAYER_ROWS}
        dishes={DISHES}
        currency="EUR"
        minorUnits={2}
        onDismiss={() => {}}
      />,
    );
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Выровняли по чеку");
    expect(notice.textContent).not.toContain("Сумма чека изменилась");
  });

  it("reads as a NOTICE, not as an error — status role, amber tokens, no danger", () => {
    const { container } = renderNotice(TOTAL_MOVED_TOLYA);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(container.querySelector(`.${styles.notice}`)).not.toBeNull();

    // The CSS half: the same --debit pair the «осталось» counter uses, never the danger one.
    const css = declarations(".notice");
    expect(css).toMatch(/background:\s*var\(--debit-weak\)/);
    expect(css).toMatch(/color:\s*var\(--debit\)/);
    expect(css).not.toMatch(/--danger/);
  });

  it("is announced: a polite live region that exists BEFORE it has anything to say", () => {
    const { rerender } = renderNotice(NOTHING);
    const region = screen.getByRole("status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region.textContent).toBe("");

    // The same node then fills — which is what a screen reader actually announces. A region that
    // is mounted together with its first message is routinely missed.
    rerender(
      <ReconcileNotice
        report={TOTAL_MOVED_TOLYA}
        members={MEMBERS}
        payerRows={PAYER_ROWS}
        dishes={DISHES}
        currency="EUR"
        minorUnits={2}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByRole("status")).toBe(region);
    expect(region).toHaveTextContent("Толя — теперь €50.00");
  });

  it("costs no layout while it is empty (.formBody stacks with `* + *` margins)", () => {
    expect(declarations(".noticeLive:empty")).toMatch(/display:\s*none/);
  });

  it("says nothing when the reconcile moved nothing", () => {
    renderNotice({ source: "total", components: [], coPayers: [] });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("is dismissible — «Понятно» hands the page its `dismissAdjustments`", async () => {
    const onDismiss = vi.fn();
    const user = userEvent.setup();
    renderNotice(TOTAL_MOVED_TOLYA, { onDismiss });
    await user.click(screen.getByRole("button", { name: "Понятно" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("respects the trip's minor units — a 0-decimal currency renders no fraction", () => {
    renderNotice(TOTAL_MOVED_TOLYA, { currency: "JPY", minorUnits: 0 });
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Толя — теперь ¥5 000");
    expect(notice.textContent).not.toContain("50.00");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 6c. The collective numeral — «Платили двое», not «Платили двоих»
// ──────────────────────────────────────────────────────────────────────────────

describe("collectiveCount — the NOMINATIVE collective the fact rows are drawn with", () => {
  it("answers the artboard's own words from two upwards", () => {
    expect(collectiveCount(2)).toBe("двое");
    expect(collectiveCount(3)).toBe("трое");
    expect(collectiveCount(6)).toBe("шестеро");
    expect(collectiveCount(10)).toBe("десятеро");
  });

  it("is not the genitive form, which is what `headCountPhrase` minus «на » gives", () => {
    // «на двоих» reads correctly AFTER an amount («алкоголь €54.00 на двоих»); stripping the «на »
    // leaves a genitive where the payer row needs a SUBJECT, and the row rendered «Платили двоих».
    expect(collectiveCount(2)).not.toBe("двоих");
    expect(collectiveCount(6)).not.toBe("шестерых");
  });

  it("falls back to the bare count past ten, where no collective form is needed", () => {
    expect(collectiveCount(12)).toBe("12 человек");
    expect(collectiveCount(1)).toBe("1 человек");
  });

  it("makes the multi-payer fact row read «Платили двое»", () => {
    render(
      <FactRowCard>
        <FactRow expanded={false} onToggle={() => {}}>
          Платили <b>{collectiveCount(2)}</b> · <Money value="186.40" currency="EUR" />
        </FactRow>
      </FactRowCard>,
    );
    const row = screen.getByRole("button");
    expect(row).toHaveTextContent("Платили двое");
    expect(row.textContent).not.toContain("двоих");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 7. The currency guard over the whole tree
// ──────────────────────────────────────────────────────────────────────────────

describe("currency — the euro SIGN, never the literal «EUR»", () => {
  it("currencySymbol derives the sign from the ISO code", () => {
    expect(currencySymbol("EUR")).toBe("€");
    expect(currencySymbol("USD")).not.toContain("EUR");
  });

  it("no section renders the string «EUR» anywhere in the tree", () => {
    const money = (v: string) => <Money value={v} currency="EUR" />;
    const { container } = render(
      <div>
        <AmountCard
          value="186.40"
          onChange={() => {}}
          currency="EUR"
          dateWord="сегодня"
          dateExpanded={false}
          onOpenDate={() => {}}
          title="Ужин в пятницу, 21.08"
          titleEdited={false}
          onTitleChange={() => {}}
          onEraseTitle={() => {}}
        />
        <CategoryChips
          categories={[{ id: 10, name: "Еда" }]}
          value={10}
          onChange={() => {}}
          addHref="/trips/1/settings"
        />
        <FactRowCard>
          <FactRow expanded={false} onToggle={() => {}}>
            Участвуют <b>все 6</b> · по {money("31.07")}
          </FactRow>
        </FactRowCard>
        <DatePanel
          preset="today"
          onPreset={() => {}}
          date="2026-08-21"
          onDate={() => {}}
          showMeals
          meal="dinner"
          onMeal={() => {}}
        />
        <AlcoholSection
          members={MEMBERS}
          drank={{ 1: true, 3: true }}
          onToggleDrinker={() => {}}
          amount="54.00"
          onAmountChange={() => {}}
          perDrinker={money("27.00")}
          onOpenDetails={() => {}}
          onToggle={() => {}}
          reconcile={<>еда {money("132.40")} на шестерых + алкоголь {money("54.00")} на двоих</>}
        />
        <PersonalItemsSection
          items={[{ id: "d1", memberId: 6, title: "", amount: "24.40" }]}
          members={MEMBERS}
          onTitleChange={() => {}}
          onEraseTitle={() => {}}
          onAmountChange={() => {}}
          onAdd={() => {}}
          onToggle={() => {}}
          reconcile={<>отдельно: Юля {money("24.40")}</>}
        />
        <PayerSection
          members={MEMBERS}
          primaryMemberId={1}
          primaryAmount="100.00"
          onPrimaryAmountChange={() => {}}
          frozen={false}
          coPayers={[{ memberId: 3, amount: "86.40" }]}
          onCoPayerMemberChange={() => {}}
          onCoPayerAmountChange={() => {}}
          onRemoveCoPayer={() => {}}
          onAddCoPayer={() => {}}
          onToggle={() => {}}
          billLabel={<> · счёт {money("186.40")}</>}
          counter={
            <PaymentCounter state="exact" paid={money("186.40")} total={money("186.40")} />
          }
        />
        <ReconcileNotice
          report={{
            source: "total",
            components: [{ kind: "alcohol", index: null, fromMinor: 5400, toMinor: 560 }],
            coPayers: [{ index: 1, fromMinor: 8640, toMinor: 5000 }],
          }}
          members={MEMBERS}
          payerRows={[{ memberId: 1 }, { memberId: 3 }]}
          dishes={[{ memberId: 6, title: "" }]}
          currency="EUR"
          minorUnits={2}
          onDismiss={() => {}}
        />
      </div>,
    );

    const text = container.textContent ?? "";
    expect(text).not.toContain("EUR");
    expect(text).toContain("€");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 8. Source-level bans this unit owns
// ──────────────────────────────────────────────────────────────────────────────

describe("source bans", () => {
  const SOURCE = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "formSections.tsx"),
    "utf8",
  );

  it("no section renders a formNoValidate escape hatch (acceptance criterion 7)", () => {
    // The prop form only — a comment naming the ban must stay legal.
    expect(SOURCE).not.toContain("formNoValidate=");
  });

  it("every styles.X the sections use is a class the stylesheet actually defines", () => {
    // NOTHING ELSE CATCHES THIS. Under vitest the CSS module is a proxy that answers ANY key with a
    // plausible-looking string, so a renamed or misspelled class renders happily in every test above
    // — and ships as `class="undefined"`, unstyled, in the real build. Comparing the two files as
    // text is the only place the typo has to show itself.
    const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const used = new Set(Array.from(code.matchAll(/styles\.([A-Za-z0-9_]+)/g), (m) => m[1]));
    const defined = new Set(Array.from(CSS.matchAll(/\.([A-Za-z][A-Za-z0-9_-]*)/g), (m) => m[1]));
    const missing = Array.from(used)
      .filter((name) => !defined.has(name))
      .sort();
    expect(missing).toEqual([]);
  });
});
