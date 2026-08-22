// formSections.tsx — the PRESENTATIONAL vocabulary of the v2 expense form (Ф2). It replaces
// steps.tsx, whose composites were built for the deleted A→H survey.
//
// EVERY COMPONENT HERE IS DUMB. It takes props and renders; it holds no form state, no effects and
// no derived money. `AddExpensePage` owns the reducer, `expenseFormReducer` owns the transitions,
// and the four pure modules own the arithmetic:
//   autoTitle.ts       — the title placeholder
//   payerBalance.ts    — the «резиновый» primary, the clamp, «Выровнять», the counter STATE
//   componentClamps.ts — alcohol/dish clamps and the shared-food remainder
//   tally.ts           — the single sanctioned Σ, in integer minor units
// NO MONEY MATH LIVES IN THIS FILE, not even a `+`. Money arrives already formatted, as
// `ReactNode`, and is rendered verbatim. The one numeric-looking helper below (`currencySymbol`)
// is pure Intl formatting via lib/money — the module the no-money-math guard already covers.
// Client figures are ОРИЕНТИР and ship with their disclaimer; the server computes the real split
// (CLAUDE.md core value).
//
// ONE COMPONENT TAKES INTEGERS RATHER THAN FORMATTED TEXT: `ReconcileNotice`. It reads the
// reconcilers' own report, and the reconcilers answer in integer minor units — so it renders each
// value with `formatMinorUnits` (expenseFormReducer's INVERSE of `toMinorUnits`: an integer→text
// rendering with no addition, no comparison and no decision) and hands the resulting string to
// `<Money>`, the SPA's one Intl renderer. That adds no arithmetic anywhere: the numbers were
// decided by componentClamps/payerBalance before the report was built. Making the page pre-format
// them instead would have meant the page, not this file, deciding which row of a `lowered[]` entry
// is which person — the very mapping the notice exists to do.
//
// GEOMETRY — THE FLOW ARTBOARDS WIN. Where `Компоненты.dc.html` (the pattern sheet, a smaller demo
// card) and `Флоу - добавление расхода.dc.html` (the shipping screens) disagree, the flow file is
// the spec: fact row `min-height: 52px` / `padding: 0 4px 0 16px` with the chevron in a 44×44
// wrapper (the pattern sheet's bare 14px chevron would fail the ≥44px acceptance criterion); dish
// row avatar 28 / fields 46 / price 96; payer field 106×46. Every one of those numbers lives in
// AddExpensePage.module.css and is pinned by formSections.test.tsx, which reads the stylesheet as
// text — jsdom has no layout, so the DOM half (does this element carry that class?) and the CSS
// half (does that class carry that size?) are asserted separately.
//
// ONE GEOMETRY ACROSS THEMES. The dark artboard D2 drifts (40px amount vs 38, 16px card padding vs
// 14, and a text button «Убрать» where the light sheet has a chevron). That is dark-sheet drift,
// not a second design: two collapse affordances would mean two `aria-expanded` stories. We
// normalise on the LIGHT artboards and theme only colours — which costs nothing here, because the
// stylesheet is `var(--…)` throughout and phase 1's dark token set therefore applies for free.
//
// COPY IS VERBATIM from the artboards, Russian included, down to the «…» (U+2026), the «·»
// (U+00B7), the «—» (U+2014) and the guillemets. Currency renders the euro SIGN — the brief's
// "EUR186.40" is a transliteration artefact; every artboard writes «€186.40». The only place a
// currency IDENTIFIER appears at all is the amount card's top-right label, and it renders the
// symbol for the trip's currency rather than the three-letter code, so a non-EUR trip reads in its
// own sign and the «no literal EUR» guard in the test file holds over the whole tree.
//
// REUSE, DO NOT REBUILD. `Avatar` (phase 1 gives it deterministic gradient duets from `personId` —
// never reimplement initials or gradients, never render a raw `<span className="avatar">`),
// `CategoryIcon`, `Reconcile` (it IS the mint reconciliation strip) and `Money` are consumed as
// they are. Nothing here is exported from components/index.ts: the barrel is phase 1's, and a
// feature-local composite file is the established precedent (steps.tsx was never in it either).
//
// A11Y CONTRACTS the sections must keep (acceptance criteria, pinned in the test file):
//   · a fact row is ONE <button> spanning the row, ≥52px, carrying `aria-expanded` — and its
//     accessible name is the FACT («Участвуют все 6 · по €31.07»), never «настроить»;
//   · a face toggle is `role="switch"` + `aria-checked`, and selectedness is a RING PLUS A CHECK
//     BADGE — never colour alone;
//   · every chevron, erase «×» and face is a ≥44px hit target;
//   · the payment counter is `role="status" aria-live="polite"`;
//   · so is the reconcile notice — a value that moved WITHOUT the user touching its field is seen
//     by a sighted user and is otherwise invisible to a blind one, so it must be spoken.

import type { ReactNode, Ref } from "react";

import { Avatar, CategoryIcon, Icon, Money, Reconcile } from "../../components";
import { formatParts } from "../../lib/money";
import type { Meal } from "./autoTitle";
import type { ComponentAdjustment } from "./componentClamps";
import { formatMinorUnits } from "./expenseFormReducer";
import type { CoPayerAdjustment, CounterState } from "./payerBalance";
import styles from "./AddExpensePage.module.css";

/** Join class names, dropping the falsy branches (`cond && styles.x`). */
function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/**
 * The trip's currency as a SIGN — «€», «$» — derived from the ISO code through the platform's Intl
 * data, exactly as <Money> does. Display only: `formatParts` parses nothing that is ever summed
 * (see lib/money.ts). Used for the amount card's currency label, which the artboard draws as the
 * literal «EUR»; the sign is what every other money string on these screens uses, and it stays
 * truthful for a trip that is not in euros.
 */
export function currencySymbol(currency: string): string {
  return formatParts("0", currency, 0).cur;
}

/**
 * The NOMINATIVE collective numeral — «двое», «трое», «шестеро». Two fact rows are drawn with it:
 * «пили двое» (Ш4's collapsed alcohol row) and «Платили двое» (the multi-payer row).
 *
 * IT IS NOT THE GENITIVE ONE. `headCountPhrase` answers «на двоих» because it is read after an
 * amount («алкоголь €54.00 на двоих»); stripping its «на » leaves «двоих», which is the wrong case
 * for a SUBJECT and the payer row rendered exactly that — «Платили двоих» where the artboard reads
 * «Платили двое». Both forms are correct Russian and only one of them is the copy, so this lives
 * here as a named helper rather than as a `.replace()` at a call site.
 *
 * It starts at TWO. «Платил один» / «пил один» would have to agree with that person's gender, which
 * no roster field records — the single-payer row says the NAME instead («Платил Женя (вы)»), and a
 * lone drinker falls back to the gender-free genitive phrase («€54.00 на одного»). Beyond ten the
 * fallback is the bare count, which needs no collective form: «Платили 12 человек».
 */
const HEAD_COLLECTIVE: Readonly<Record<number, string>> = {
  2: "двое",
  3: "трое",
  4: "четверо",
  5: "пятеро",
  6: "шестеро",
  7: "семеро",
  8: "восьмеро",
  9: "девятеро",
  10: "десятеро",
};

export function collectiveCount(n: number): string {
  return HEAD_COLLECTIVE[n] ?? `${n} человек`;
}

/** A person as the sections render them. Structural — the reducer's member type satisfies it. */
export interface SectionMember {
  id: number;
  name: string;
  /** True for a payer node (`settled_by === null`) — drives the accent ring on the avatar. */
  isPayerNode?: boolean;
}

// --------------------------------------------------------------------------- //
// Inline glyphs. Icon.tsx has no chevron-down/up and it is phase 1's file, so   //
// the two the artboards use are drawn here, with the artboards' own paths and   //
// stroke weights (16×16 · 1.75 in a fact row, 13×13 · 2 on the inline link).    //
// --------------------------------------------------------------------------- //

function Chevron({ up, size = 16, strokeWidth = 1.75 }: { up: boolean; size?: number; strokeWidth?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable={false}
    >
      <path d={up ? "M18 15l-6-6-6 6" : "M6 9l6 6 6-6"} />
    </svg>
  );
}

function CloseGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable={false}
    >
      <path d="M18 6L6 18M6 6l12 12" />
    </svg>
  );
}

function CheckGlyph({ size = 10, strokeWidth = 3.2 }: { size?: number; strokeWidth?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable={false}
    >
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

function PlusGlyph({ size = 15 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable={false}
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

// --------------------------------------------------------------------------- //
// AmountCard — Ш1/Ш2. «Сумма по чеку» + the currency sign, the big right-       //
// aligned number, and under a hairline the date opener + the auto-title field.  //
// --------------------------------------------------------------------------- //

export interface AmountCardProps {
  /** The typed bill total as a decimal STRING — never a number (comma or dot, parsed elsewhere). */
  value: string;
  onChange: (value: string) => void;
  /** ISO-4217 code; only its SIGN is rendered (see `currencySymbol`). */
  currency: string;
  /**
   * What this number IS — the visible caption AND the field's accessible name, always the same
   * string so nothing can drift between them.
   *
   * «Сумма по чеку» by default. Ф6 passes «Цена брони» while a prepayment is on, because the field
   * then stops meaning "what this bill cost" and starts meaning "what this thing costs" — and the
   * label is the only thing on screen that says so.
   */
  label?: string;
  /** Server/schema rejection on the total — paints the field, never blocks typing. */
  invalid?: boolean;
  /** The amount is the form's first field and opens focused (Ш1) — F6 owns the focus call. */
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
  /** The word after «Дата: » — «сегодня» / «вчера» / «21.08». */
  dateWord: ReactNode;
  /** Whether the date panel (pattern 17) is open; the opener carries `aria-expanded`. */
  dateExpanded: boolean;
  onOpenDate: () => void;
  /** The id of the DatePanel this opener controls. */
  datePanelId?: string;
  /** The auto-title (pattern 12). Empty is legal — the feed then falls back to the category. */
  title: string;
  /** True once the user edited it by hand: dark 600 + «отредактировано», no erase «×». */
  titleEdited: boolean;
  onTitleChange: (value: string) => void;
  /** The erase «×» — clears the text AND freezes regeneration (the reducer's job). */
  onEraseTitle: () => void;
}

export function AmountCard({
  value,
  onChange,
  currency,
  label = "Сумма по чеку",
  invalid,
  inputRef,
  autoFocus,
  dateWord,
  dateExpanded,
  onOpenDate,
  datePanelId,
  title,
  titleEdited,
  onTitleChange,
  onEraseTitle,
}: AmountCardProps) {
  return (
    <div className={cx(styles.amountCard, invalid && styles.amountCardInvalid)}>
      <div className={styles.amountHead}>
        <span className={styles.amountLabel}>{label}</span>
        <span className={styles.amountCurrency}>{currencySymbol(currency)}</span>
      </div>
      {/*
        The artboard draws the number as «186» at 38px with a nested «.40» at 21px. A text input
        cannot carry two type sizes inside one value, and the field must stay a real input:
        `inputMode="decimal"` is what raises the OS decimal keypad, which is the whole point of Ш1
        (the drawn keypad there is mock chrome standing in for it). So the field is one 38/800
        right-aligned tabular input and the grey «0.00» lives in the placeholder.
      */}
      <input
        ref={inputRef}
        className={styles.amountInput}
        type="text"
        inputMode="decimal"
        autoFocus={autoFocus}
        value={value}
        placeholder="0.00"
        aria-label={label}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className={styles.amountMeta}>
        <button
          type="button"
          className={styles.dateOpener}
          aria-expanded={dateExpanded}
          aria-controls={datePanelId}
          onClick={onOpenDate}
        >
          Дата: <b>{dateWord}</b>
        </button>
        <span className={styles.titleField}>
          <input
            className={cx(styles.titleInput, titleEdited && styles.titleInputEdited)}
            type="text"
            value={title}
            placeholder="Название"
            aria-label="Название расхода"
            onChange={(e) => onTitleChange(e.target.value)}
          />
          {titleEdited ? (
            <span className={styles.titleBadge}>отредактировано</span>
          ) : (
            <button
              type="button"
              className={styles.eraseBtn}
              aria-label="Стереть название"
              onClick={onEraseTitle}
            >
              <CloseGlyph size={13} />
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// FactRow / FactRowCard — pattern 3. The backbone of the short form: a section  //
// whose default is already right lives as a row that STATES the fact and opens  //
// on a chevron. The whole row is the button (min 52px) and carries              //
// `aria-expanded`.                                                             //
// --------------------------------------------------------------------------- //

export interface FactRowProps {
  /**
   * The fact itself — «Участвуют <b>все 6</b> · по €31.07». It becomes the button's accessible
   * name, which is why the row says the VALUE and never «настроить» (pattern 3's a11y line).
   */
  children: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  /** Optional leading avatar (the payer row draws one at 26px). */
  leading?: ReactNode;
  /** The id of the panel this row opens, for `aria-controls`. */
  controls?: string;
}

export function FactRow({ children, expanded, onToggle, leading, controls }: FactRowProps) {
  return (
    <button
      type="button"
      className={styles.factRow}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
    >
      {leading != null ? <span className={styles.factLead}>{leading}</span> : null}
      <span className={styles.factLabel}>{children}</span>
      <span className={styles.chevron}>
        <Chevron up={expanded} />
      </span>
    </button>
  );
}

/** The card that groups consecutive fact rows; rows 2..n get the hairline divider. */
export function FactRowCard({ children }: { children: ReactNode }) {
  return <div className={styles.factCard}>{children}</div>;
}

// --------------------------------------------------------------------------- //
// SectionCard — the EXPANDED treatment (1.5px accent + a 3px accent glow). Its  //
// header row is the same 52px button with the chevron flipped up: one           //
// affordance for open and closed alike, so `aria-expanded` reads consistently.  //
// --------------------------------------------------------------------------- //

export interface SectionCardProps {
  /** «Кто ел общее», «Отдельные блюда», «Алкоголь в счёте», «Кто платил». */
  title: ReactNode;
  /**
   * The muted counter suffix — the VALUE only: «· 5 из 6», «· 1», «· счёт €186.40». The separating
   * space is emitted by this component as its own text node, because the accessible-name algorithm
   * TRIMS each child element's text: a space living inside the suffix span disappears from the
   * name, and the header announces «Кто платил· счёт €186.40».
   */
  suffix?: ReactNode;
  onToggle: () => void;
  children: ReactNode;
  /** The full-bleed strip that closes the card (mint reconciliation / payment counter). */
  footer?: ReactNode;
  /** id for the body, so the collapsed FactRow can point `aria-controls` at it. */
  panelId?: string;
  bodyClassName?: string;
}

export function SectionCard({
  title,
  suffix,
  onToggle,
  children,
  footer,
  panelId,
  bodyClassName,
}: SectionCardProps) {
  return (
    <div className={styles.section}>
      <button
        type="button"
        className={cx(styles.factRow, styles.sectionHead)}
        aria-expanded={true}
        aria-controls={panelId}
        onClick={onToggle}
      >
        <span className={styles.sectionTitle}>
          {title}
          {suffix != null ? (
            <>
              {" "}
              <span className={styles.sectionSuffix}>{suffix}</span>
            </>
          ) : null}
        </span>
        <span className={styles.chevron}>
          <Chevron up />
        </span>
      </button>
      <div id={panelId} className={cx(styles.sectionBody, bodyClassName)}>
        {children}
      </div>
      {footer}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// FaceToggleRow — pattern 1, in-form size. 44px faces, `role="switch"`, and     //
// selectedness carried by a RING PLUS A CHECK BADGE (never colour alone).       //
// --------------------------------------------------------------------------- //

export interface FaceToggleRowProps {
  /** The group's accessible name — «Кто участвует», «Кто ел общее», «Кто пил». */
  label: string;
  members: readonly SectionMember[];
  /** memberId → on. Absent reads as off. */
  selected: Readonly<Record<number, boolean>>;
  onToggle: (memberId: number) => void;
  /** Render the name under each face (the labelled pattern-1 grid). Default: bare faces. */
  withNames?: boolean;
}

export function FaceToggleRow({ label, members, selected, onToggle, withNames }: FaceToggleRowProps) {
  return (
    <div
      className={cx(styles.faceRow, withNames && styles.faceGrid)}
      role="group"
      aria-label={label}
    >
      {members.map((m) => {
        const on = selected[m.id] === true;
        return (
          <button
            key={m.id}
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={m.name}
            className={cx(styles.face, on ? styles.faceOn : styles.faceOff)}
            onClick={() => onToggle(m.id)}
          >
            <span className={styles.faceAvatar}>
              <Avatar name={m.name} personId={m.id} payer={m.isPayerNode ?? false} aria-hidden />
              {on ? (
                <span className={styles.faceBadge}>
                  <CheckGlyph />
                </span>
              ) : null}
            </span>
            {withNames ? <span className={styles.faceName}>{m.name}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// CategoryChips — the trip's OWN category list (UX-10), single-select pills.    //
// The selected chip carries the accent ring AND the category glyph; the rest    //
// carry neither, so selection is never colour alone.                            //
// --------------------------------------------------------------------------- //

export interface CategoryChipsProps<T extends { id: number; name: string }> {
  categories: readonly T[];
  /** The selected category's server id; 0 while the list is still loading. */
  value: number;
  /** Hands back the WHOLE category — the caller needs its `supports_alcohol`. */
  onChange: (category: T) => void;
  /**
   * Where the «+» chip goes — the trip-settings screen that owns the list. Rendered as a plain
   * anchor with target="_blank": leaving the route mid-entry is what throws a half-filled bill
   * away, and a new tab is the workaround that predates draft persistence. A bare <a> also keeps
   * this file free of a router dependency.
   */
  addHref?: string;
}

export function CategoryChips<T extends { id: number; name: string }>({
  categories,
  value,
  onChange,
  addHref,
}: CategoryChipsProps<T>) {
  return (
    <div className={styles.chipRow}>
      <div className={styles.chipGroup} role="radiogroup" aria-label="Категория">
        {categories.map((cat) => {
          const on = cat.id === value;
          return (
            <button
              key={cat.id}
              type="button"
              role="radio"
              aria-checked={on}
              className={cx(styles.catChip, on && styles.catChipOn)}
              onClick={() => onChange(cat)}
            >
              {on ? <CategoryIcon name={cat.name} size={16} className={styles.catChipGlyph} /> : null}
              {cat.name}
            </button>
          );
        })}
      </div>
      {addHref ? (
        <a
          className={styles.catChipAdd}
          href={addHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Своя категория"
        >
          <PlusGlyph size={16} />
        </a>
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// DatePanel — pattern 17 / Ш7. Opened by tapping «Дата: сегодня» in the amount   //
// card. Meal chips exist ONLY for a category the bill can carry drinks on.      //
// --------------------------------------------------------------------------- //

/**
 * The three date chips. The third is spelled «custom», not «pick», because `expenseFormReducer`
 * already spells it that way — the page hands its `state.datePreset` straight to this panel, and a
 * second spelling for the same value would need a translation nobody would remember to keep.
 */
export type DatePreset = "today" | "yesterday" | "custom";

export interface DatePanelProps {
  preset: DatePreset;
  onPreset: (preset: DatePreset) => void;
  /** The `YYYY-MM-DD` behind «Дата…» (the native calendar). */
  date: string;
  onDate: (value: string) => void;
  /** The category's `supports_alcohol` — «для категорий без еды чипов приёма нет». */
  showMeals: boolean;
  meal: Meal | null;
  onMeal: (meal: Meal) => void;
  id?: string;
}

/**
 * The three chips the panel offers. «Поздний ужин» (`late`) is deliberately absent: it is derived
 * from the clock for TODAY (mealForTime), and for another day the artboard offers three chips with
 * «Ужин» as the default — «самый частый вечерний кейс».
 */
const MEAL_CHIPS: ReadonlyArray<{ value: Meal; label: string }> = [
  { value: "breakfast", label: "Завтрак" },
  { value: "lunch", label: "Обед" },
  { value: "dinner", label: "Ужин" },
];

const DATE_CHIPS: ReadonlyArray<{ value: DatePreset; label: string }> = [
  { value: "today", label: "Сегодня" },
  { value: "yesterday", label: "Вчера" },
  // U+2026 HORIZONTAL ELLIPSIS, as drawn — not three dots.
  { value: "custom", label: "Дата…" },
];

export function DatePanel({
  preset,
  onPreset,
  date,
  onDate,
  showMeals,
  meal,
  onMeal,
  id,
}: DatePanelProps) {
  return (
    <div className={styles.datePanel} id={id}>
      <div className={styles.dateGroupLabel}>Когда это было</div>
      <div className={styles.dateChips} role="radiogroup" aria-label="Когда это было">
        {DATE_CHIPS.map((chip) => {
          const on = chip.value === preset;
          return (
            <button
              key={chip.value}
              type="button"
              role="radio"
              aria-checked={on}
              className={cx(styles.dateChip, on && styles.dateChipOn)}
              onClick={() => onPreset(chip.value)}
            >
              {on ? <CheckGlyph size={14} strokeWidth={2.2} /> : null}
              {chip.label}
            </button>
          );
        })}
      </div>
      {preset === "custom" ? (
        <input
          className={styles.dateInput}
          type="date"
          value={date}
          aria-label="Дата расхода"
          onChange={(e) => onDate(e.target.value)}
        />
      ) : null}
      {showMeals ? (
        <>
          <div className={cx(styles.dateGroupLabel, styles.dateGroupLabelSecond)}>
            Приём пищи — для автоназвания
          </div>
          <div className={styles.dateChips} role="radiogroup" aria-label="Приём пищи">
            {MEAL_CHIPS.map((chip) => {
              const on = chip.value === meal;
              return (
                <button
                  key={chip.value}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={cx(styles.dateChip, on && styles.dateChipOn)}
                  onClick={() => onMeal(chip.value)}
                >
                  {on ? <CheckGlyph size={14} strokeWidth={2.2} /> : null}
                  {chip.label}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// ReconcileStrip — the mint «сходится» sentence, full-bleed at the bottom of a  //
// section card. `Reconcile` already paints --credit on --credit-weak with the   //
// check glyph; this only squares off its corners and sets the in-card metrics.  //
// --------------------------------------------------------------------------- //

export interface ReconcileStripProps {
  /** «еда €108.00 на пятерых + отдельно: Юля €24.40 + алкоголь €54.00 на двоих». */
  children: ReactNode;
}

export function ReconcileStrip({ children }: ReconcileStripProps) {
  return <Reconcile className={styles.strip}>{children}</Reconcile>;
}

// --------------------------------------------------------------------------- //
// PaymentCounter — pattern 7. Dot + word + colour, `role="status"`.            //
// --------------------------------------------------------------------------- //

export interface PaymentCounterProps {
  /** The state from `counterStateFor` — this component classifies NOTHING itself. */
  state: CounterState;
  /** Pre-formatted money — «€186.40». The counter renders, it never computes. */
  paid?: ReactNode;
  total?: ReactNode;
  remaining?: ReactNode;
  /**
   * «Выровнять». Rendered whenever it is supplied — the caller gates it with
   * `shouldOfferLevelUp`, which is the one predicate that knows when the action lands on «exact»
   * (and it is true for `under`, `over` AND `invalid`, frozen or not).
   */
  onLevelUp?: () => void;
  /** Standalone rounded pill instead of the in-card full-bleed strip. */
  standalone?: boolean;
}

const COUNTER_CLASS: Record<CounterState, string> = {
  neutral: styles.counterNeutral,
  exact: styles.counterExact,
  under: styles.counterUnder,
  over: styles.counterOver,
  invalid: styles.counterInvalid,
};

export function PaymentCounter({
  state,
  paid,
  total,
  remaining,
  onLevelUp,
  standalone,
}: PaymentCounterProps) {
  let text: ReactNode;
  if (state === "neutral") {
    // «зелёный не загорается на 0=0» — an empty form is not a reconciled bill (audit 15).
    text = "введите сумму счёта";
  } else if (state === "exact") {
    text = (
      <>
        оплачено {paid} из {total} — сходится
      </>
    );
  } else if (state === "under") {
    text = (
      <>
        оплачено {paid} из {total} · осталось {remaining}
      </>
    );
  } else if (state === "over") {
    text = (
      <>
        оплачено {paid} из {total} · превышение {remaining}
      </>
    );
  } else {
    // "invalid": the rows ADD UP to the bill but one of them is not a usable amount (a typed or
    // pasted negative, floored to a 0 claim). Pattern 7 draws four states and has no copy for this
    // fifth one — the pure layer says so in as many words — so it gets the plainest true sentence
    // and the danger palette. It must read as a PROBLEM: submit will refuse this bill.
    text = (
      <>
        оплачено {paid} из {total} · есть отрицательная сумма
      </>
    );
  }

  return (
    <div
      className={cx(styles.counter, COUNTER_CLASS[state], standalone && styles.counterStandalone)}
      role="status"
      aria-live="polite"
    >
      <span className={styles.counterDot} aria-hidden="true" />
      <span className={styles.counterText}>{text}</span>
      {onLevelUp ? (
        <button type="button" className={styles.levelUp} onClick={onLevelUp}>
          Выровнять
        </button>
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// ReconcileNotice — THE ONE PLACE THAT NAMES A NUMBER THE FORM MOVED BY ITSELF. //
// --------------------------------------------------------------------------- //
//
// WHAT IT IS FOR. `setTotal` re-runs both reconcilers on every keystroke in «Сумма по чеку», and a
// total corrected DOWNWARDS makes them rewrite money somebody typed: чек «186.40» → Толя «86.40» →
// the total corrected to «50.00», and Толя's field now reads «50.00» with nothing on screen saying
// so. That is the one seam in this client that changes a number under a person's hands.
// `expenseFormReducer` already builds the mitigation — it keeps `ReconcileReport` and even remaps
// the co-payer indices into `payers.rows` indices so a caller can look up a NAME — and until this
// component existed nothing consumed it. This renders it.
//
// IT IS A NOTICE, NOT AN ERROR. Nothing went wrong: the bill simply cannot hold what it held, and
// the form has already put the numbers right. So it takes the AMBER pair — `--debit` on
// `--debit-weak`, the same tokens `.counterUnder` («осталось €50.00») uses — and not the red one,
// which on these screens means «submit will refuse this». It is dismissible, because after it has
// been read it is history; `dismissAdjustments` is the action behind `onDismiss`.
//
// IT SPEAKS. A sighted user sees the field change; a blind user gets no signal at all unless the
// change is announced, which is why the notice lives inside a `role="status" aria-live="polite"`
// region — and why that region is rendered EVEN WHEN THERE IS NOTHING TO SAY. A live region that
// appears together with its first message is routinely missed by screen readers; one stable node
// whose CONTENT changes is what actually gets read out. `.noticeLive:empty` keeps the empty one out
// of the layout.
//
// IT NAMES THE THING AND THE NEW VALUE, AND NEVER THE OLD ONE. `fromMinor` is deliberately not
// rendered: it can be NEGATIVE (a pasted «-50.00» that `asClaim` reads as a 0 claim), and <Money>
// shows magnitude — «было €50.00 → теперь €0.00» would be a lie in exactly the case where the user
// most needs the truth. What moved and what the form set it to is the whole message.
//
// IT DOES NOT CLAIM THE PRESENT. The item reads «Алкоголь → €40.00», not «Алкоголь — теперь €40.00»,
// because nothing invalidates the report when the user afterwards overwrites the very field it named:
// the notice would go on asserting a current value that is no longer current, and a surface that lies
// about a money field is the one thing this form exists to prevent. Under the past-tense head («эти
// суммы пересчитаны») the arrow reads as what the form DID, which stays true however the user edits
// afterwards — and «→» carries no tense and no gender, so it fits «Алкоголь», «Отдельно: Юля» and a
// payer's name alike.

/**
 * The reducer's `ReconcileReport`, structurally — same three fields, read-only. Declared here
 * rather than imported so this file keeps depending on the pure modules that DEFINE the adjustment
 * shapes (componentClamps / payerBalance) rather than on the state machine; `ReconcileReport` is
 * assignable to it, so the page can pass `state.adjustments` unchanged.
 */
export interface ReconcileNoticeReport {
  /** `null` — nothing to say. «total» — the bill changed; «level-up» — «Выровнять» was tapped. */
  source: "total" | "level-up" | null;
  /** Alcohol first, then dish rows; `index` is the row's index in `personalItems` (`null` = alcohol). */
  components: readonly ComponentAdjustment[];
  /** `index` is the row's index in `payers.rows` — the reducer already remapped it (see its docs). */
  coPayers: readonly CoPayerAdjustment[];
}

/** A dish row as the notice reads it — `components[].index` indexes THIS array (`personalItems`). */
export interface NoticeDishRow {
  memberId: number;
  title: string;
}

/** A payer row as the notice reads it — `coPayers[].index` indexes THIS array (`payers.rows`). */
export interface NoticePayerRow {
  memberId: number;
}

export interface ReconcileNoticeProps {
  /** `state.adjustments`, verbatim. */
  report: ReconcileNoticeReport;
  /** The full roster — the notice turns a `memberId` into a NAME, so an excluded owner still reads. */
  members: readonly SectionMember[];
  /** `state.payers.rows`, in ITS order — this is what makes a co-payer index a person. */
  payerRows: readonly NoticePayerRow[];
  /** `state.personalItems`, in ITS order — likewise for a dish row. */
  dishes: readonly NoticeDishRow[];
  /** ISO-4217 code for `<Money>`; only its sign is ever drawn. */
  currency: string;
  /** The trip currency's minor-unit count — `state.minorUnits`, never assumed to be 2. */
  minorUnits: number;
  /** «Понятно» — the page dispatches `dismissAdjustments`. */
  onDismiss: () => void;
}

/** One line of the notice: what moved, and what it now holds. */
interface NoticeEntry {
  key: string;
  label: string;
  toMinor: number;
}

const NOTICE_HEAD: Readonly<Record<"total" | "level-up", string>> = {
  // Always true: this report is only built when the total actually changed…
  total: "Сумма чека изменилась — эти суммы пересчитаны:",
  // …and this one only when «Выровнять» was tapped.
  "level-up": "Выровняли по чеку — эти суммы пересчитаны:",
};

export function ReconcileNotice({
  report,
  members,
  payerRows,
  dishes,
  currency,
  minorUnits,
  onDismiss,
}: ReconcileNoticeProps) {
  const nameOf = (memberId: number | undefined): string =>
    (memberId === undefined ? undefined : members.find((m) => m.id === memberId)?.name) ?? "";

  const entries: NoticeEntry[] = [];
  if (report.source !== null) {
    report.components.forEach((adj, i) => {
      if (adj.kind === "alcohol") {
        // The single «Сумма алкоголя из счёта» field — it has no row, and `index` is null for it.
        entries.push({ key: `alcohol-${i}`, label: "Алкоголь", toMinor: adj.toMinor });
        return;
      }
      const row = adj.index === null ? undefined : dishes[adj.index];
      const name = nameOf(row?.memberId);
      // What the ROW says on screen: the typed title if there is one, else the placeholder the dish
      // section renders from its owner's name. The notice must name what the user can point at.
      const typed = row?.title.trim() ?? "";
      const label = typed || (name ? `Отдельно: ${name}` : "Отдельное блюдо");
      entries.push({ key: `dish-${adj.index}-${i}`, label, toMinor: adj.toMinor });
    });
    report.coPayers.forEach((adj, i) => {
      const name = nameOf(payerRows[adj.index]?.memberId);
      entries.push({ key: `payer-${adj.index}-${i}`, label: name || "Плательщик", toMinor: adj.toMinor });
    });
  }

  const head = report.source === null ? null : NOTICE_HEAD[report.source];

  return (
    <div className={styles.noticeLive} role="status" aria-live="polite">
      {head !== null && entries.length > 0 ? (
        <div className={styles.notice}>
          <Icon name="info" size={18} className={styles.noticeIcon} />
          <div className={styles.noticeBody}>
            <p className={styles.noticeHead}>{head}</p>
            <ul className={styles.noticeList}>
              {entries.map((entry) => (
                <li className={styles.noticeItem} key={entry.key}>
                  {entry.label} →{" "}
                  <Money
                    value={formatMinorUnits(entry.toMinor, minorUnits)}
                    currency={currency}
                    minorUnits={minorUnits}
                  />
                </li>
              ))}
            </ul>
            <button type="button" className={styles.noticeDismiss} onClick={onDismiss}>
              Понятно
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// AlcoholSection — Ш3. Drinker faces + ONE «Сумма алкоголя из счёта» number     //
// (one «по объёму × 1» line on the server) + the door to the detailed items.    //
// --------------------------------------------------------------------------- //

export interface AlcoholSectionProps {
  members: readonly SectionMember[];
  /** memberId → drank. */
  drank: Readonly<Record<number, boolean>>;
  onToggleDrinker: (memberId: number) => void;
  /** The single alcohol total as a typed STRING; the caller clamps it (componentClamps). */
  amount: string;
  onAmountChange: (value: string) => void;
  amountInvalid?: boolean;
  /** «по €27.00 на пившего» — pre-formatted, ориентир; omitted when there are no drinkers. */
  perDrinker?: ReactNode;
  /** «Подробно: позиции (цена × литры / поштучно)» — the existing per-item editor. */
  onOpenDetails?: () => void;
  onToggle: () => void;
  /** The mint sentence (`ReconcileStrip`), built by the page from the pure layer. */
  reconcile?: ReactNode;
  panelId?: string;
}

export function AlcoholSection({
  members,
  drank,
  onToggleDrinker,
  amount,
  onAmountChange,
  amountInvalid,
  perDrinker,
  onOpenDetails,
  onToggle,
  reconcile,
  panelId,
}: AlcoholSectionProps) {
  return (
    <SectionCard
      title="Алкоголь в счёте"
      onToggle={onToggle}
      panelId={panelId}
      footer={reconcile != null ? <ReconcileStrip>{reconcile}</ReconcileStrip> : undefined}
    >
      <p className={styles.sectionHelp}>Кто пил — делим алкоголь только между ними</p>
      <FaceToggleRow label="Кто пил" members={members} selected={drank} onToggle={onToggleDrinker} />
      <div className={styles.amountRow}>
        <label className={styles.amountFieldWrap}>
          <span className={styles.fieldLabel}>Сумма алкоголя из счёта</span>
          <input
            className={cx(styles.alcoholInput, amountInvalid && styles.inputInvalid)}
            type="text"
            inputMode="decimal"
            value={amount}
            aria-invalid={amountInvalid || undefined}
            onChange={(e) => onAmountChange(e.target.value)}
          />
        </label>
        {perDrinker != null ? (
          <span className={styles.perDrinker}>
            по <b>{perDrinker}</b> на пившего
          </span>
        ) : null}
      </div>
      {onOpenDetails ? (
        <button type="button" className={styles.detailsLink} onClick={onOpenDetails}>
          Подробно: позиции (цена × литры / поштучно)
          <Chevron up={false} size={13} strokeWidth={2} />
        </button>
      ) : null}
    </SectionCard>
  );
}

// --------------------------------------------------------------------------- //
// PersonalItemsSection — Ш4 / pattern 14. One row per dish: avatar, an erasable //
// «Отдельно: Имя» title, and the price. The section is visible only when        //
// somebody's «ел» is cleared — that condition is the reducer's, not this file's. //
// --------------------------------------------------------------------------- //

export interface PersonalItemRow {
  /** Client-only key (never sent). */
  id: string;
  /** The owner — `person` on the wire, NOT `member_id` (docs/NEXT-STEPS.md §4.1). */
  memberId: number;
  title: string;
  /** Price as a typed STRING; the caller clamps it (componentClamps). */
  amount: string;
}

export interface PersonalItemsSectionProps {
  items: readonly PersonalItemRow[];
  members: readonly SectionMember[];
  onTitleChange: (id: string, value: string) => void;
  /** The «×» inside the title field — clears the title, exactly as the artboard draws it. */
  onEraseTitle: (id: string) => void;
  onAmountChange: (id: string, value: string) => void;
  /** «Ещё блюдо» — «блюд сколько угодно». */
  onAdd: () => void;
  /**
   * Optional trailing «×» that drops the WHOLE row. Not on the artboard (a dish row disappears by
   * itself when the eater checkbox is restored, and an unwanted extra row can simply be left
   * empty), so it renders only when the page asks for it.
   */
  onRemove?: (id: string) => void;
  onToggle: () => void;
  reconcile?: ReactNode;
  panelId?: string;
}

export function PersonalItemsSection({
  items,
  members,
  onTitleChange,
  onEraseTitle,
  onAmountChange,
  onAdd,
  onRemove,
  onToggle,
  reconcile,
  panelId,
}: PersonalItemsSectionProps) {
  return (
    <SectionCard
      title="Отдельные блюда"
      suffix={`· ${items.length}`}
      onToggle={onToggle}
      panelId={panelId}
      footer={reconcile != null ? <ReconcileStrip>{reconcile}</ReconcileStrip> : undefined}
    >
      {items.map((row) => {
        const owner = members.find((m) => m.id === row.memberId);
        const name = owner?.name ?? "";
        // The artboard's «Отдельно: Юля» is a PLACEHOLDER the user may overwrite or erase, and it
        // is built from the owner's name so the row says whose plate it is even when empty.
        const placeholder = name ? `Отдельно: ${name}` : "Отдельно";
        return (
          <div className={styles.dishRow} key={row.id}>
            <span className={styles.dishAvatar}>
              <Avatar
                size="sm"
                name={name}
                personId={owner?.id}
                payer={owner?.isPayerNode ?? false}
                aria-hidden
              />
            </span>
            <span className={styles.dishTitleField}>
              <input
                className={styles.dishTitleInput}
                type="text"
                value={row.title}
                placeholder={placeholder}
                aria-label={`Название блюда — ${name || "участник"}`}
                onChange={(e) => onTitleChange(row.id, e.target.value)}
              />
              <button
                type="button"
                className={styles.eraseBtn}
                aria-label={`Стереть название блюда — ${name || "участник"}`}
                onClick={() => onEraseTitle(row.id)}
              >
                <CloseGlyph size={12} />
              </button>
            </span>
            <input
              className={styles.dishPrice}
              type="text"
              inputMode="decimal"
              value={row.amount}
              aria-label={`Цена блюда — ${name || "участник"}`}
              onChange={(e) => onAmountChange(row.id, e.target.value)}
            />
            {onRemove ? (
              <button
                type="button"
                className={styles.rowRemove}
                aria-label={`Убрать блюдо — ${name || "участник"}`}
                onClick={() => onRemove(row.id)}
              >
                <CloseGlyph size={12} />
              </button>
            ) : null}
          </div>
        );
      })}
      <button type="button" className={styles.addLink} onClick={onAdd}>
        <PlusGlyph />
        Ещё блюдо
      </button>
    </SectionCard>
  );
}

// --------------------------------------------------------------------------- //
// PayerSection — Ш5 / pattern 13. The primary is «резиновый»: its field is       //
// dashed and badged «авто» while it is derived, solid and badged «вручную» once //
// the user types into it. Co-payer amounts are clamped by the remainder.        //
// --------------------------------------------------------------------------- //

export interface PayerFieldRow {
  memberId: number;
  /** The typed amount as a STRING. */
  amount: string;
}

export interface PayerSectionProps {
  members: readonly SectionMember[];
  /** Who holds the elastic remainder. */
  primaryMemberId: number;
  /** What the primary FIELD shows — `resolvePrimaryMinor`, formatted by the caller. */
  primaryAmount: string;
  onPrimaryAmountChange: (value: string) => void;
  /** Supply to let the primary be re-assigned; omit to render the name as plain text. */
  onPrimaryMemberChange?: (memberId: number) => void;
  /** True once the primary was hand-edited: «вручную», solid field, no redistribution. */
  frozen: boolean;
  coPayers: readonly PayerFieldRow[];
  onCoPayerMemberChange: (index: number, memberId: number) => void;
  onCoPayerAmountChange: (index: number, value: string) => void;
  onRemoveCoPayer: (index: number) => void;
  onAddCoPayer: () => void;
  onToggle: () => void;
  /** «· счёт €186.40» — pre-formatted; the separating space is the section card's (see `suffix`). */
  billLabel?: ReactNode;
  /** The `PaymentCounter`, composed by the page. */
  counter?: ReactNode;
  panelId?: string;
}

export function PayerSection({
  members,
  primaryMemberId,
  primaryAmount,
  onPrimaryAmountChange,
  onPrimaryMemberChange,
  frozen,
  coPayers,
  onCoPayerMemberChange,
  onCoPayerAmountChange,
  onRemoveCoPayer,
  onAddCoPayer,
  onToggle,
  billLabel,
  counter,
  panelId,
}: PayerSectionProps) {
  const primary = members.find((m) => m.id === primaryMemberId);
  const primaryName = primary?.name ?? "";

  return (
    <SectionCard
      title="Кто платил"
      suffix={billLabel}
      onToggle={onToggle}
      panelId={panelId}
      footer={counter}
    >
      <div className={styles.payerRow}>
        <Avatar
          className={styles.payerAvatar}
          name={primaryName}
          personId={primary?.id}
          payer={primary?.isPayerNode ?? false}
          aria-hidden
        />
        <span className={styles.payerName}>
          {onPrimaryMemberChange ? (
            <select
              className={styles.payerSelect}
              aria-label="Основной плательщик"
              value={String(primaryMemberId)}
              onChange={(e) => onPrimaryMemberChange(Number(e.target.value))}
            >
              {members.map((m) => (
                <option key={m.id} value={String(m.id)}>
                  {m.name}
                </option>
              ))}
            </select>
          ) : (
            <span className={styles.payerNameText}>{primaryName}</span>
          )}
          <span className={cx(styles.payerBadge, frozen ? styles.payerBadgeManual : styles.payerBadgeAuto)}>
            {frozen ? "вручную" : "авто"}
          </span>
        </span>
        <input
          className={cx(styles.payerField, !frozen && styles.payerFieldAuto)}
          type="text"
          inputMode="decimal"
          value={primaryAmount}
          aria-label={`Сумма плательщика — ${primaryName || "основной"}`}
          onChange={(e) => onPrimaryAmountChange(e.target.value)}
        />
      </div>

      {coPayers.map((row, index) => {
        const member = members.find((m) => m.id === row.memberId);
        const name = member?.name ?? "";
        return (
          <div className={styles.payerRow} key={`${row.memberId}-${index}`}>
            <Avatar
              className={styles.payerAvatar}
              name={name}
              personId={member?.id}
              payer={member?.isPayerNode ?? false}
              aria-hidden
            />
            <span className={styles.payerName}>
              <select
                className={styles.payerSelect}
                aria-label="Соплательщик"
                value={String(row.memberId)}
                onChange={(e) => onCoPayerMemberChange(index, Number(e.target.value))}
              >
                {members.map((m) => (
                  <option key={m.id} value={String(m.id)}>
                    {m.name}
                  </option>
                ))}
              </select>
            </span>
            <input
              className={styles.payerField}
              type="text"
              inputMode="decimal"
              value={row.amount}
              aria-label={`Сумма плательщика — ${name || "соплательщик"}`}
              onChange={(e) => onCoPayerAmountChange(index, e.target.value)}
            />
            <button
              type="button"
              className={styles.rowRemove}
              aria-label={`Убрать плательщика — ${name || "соплательщик"}`}
              onClick={() => onRemoveCoPayer(index)}
            >
              <CloseGlyph size={12} />
            </button>
          </div>
        );
      })}

      <button type="button" className={styles.addLink} onClick={onAddCoPayer}>
        <PlusGlyph />
        Добавить плательщика
      </button>
    </SectionCard>
  );
}
