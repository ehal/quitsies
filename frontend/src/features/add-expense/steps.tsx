// steps.tsx — the screen-specific presentational components for the A→H guided survey
// (design/add-expense.html markup; design/docs/screens/add-expense.md component tree). These are
// PRESENTATION ONLY — they render the survey's markup + emit events; AddExpensePage owns the
// useReducer state and all logic. No money math lives here (the LiveTally reads computeTally, the
// single permitted echo; the TrustAnchor renders ONLY a server-confirmed equation, never computed).
//
// Components: StepCard, CategoryGrid, PersonSwitchList, AlcoholLineList/AlcoholLine, TrustAnchor,
// PayerRowList/PayerRow, LiveTally. Markup classes (.step/.cat-grid/.person-row/.sw/.liq-line/
// .segmented/.stepper/.payer-row/.tally/.anchor) are screen-local (AddExpensePage.module.css); DS
// classes (.chip/.segmented/.field-error/.input/.select/.avatar) come from design-system.css.

import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { Avatar, Icon, Segmented } from "../../components";
import type { CategoryT } from "../../api/dto";
import type { TallyResult } from "./tally";
import type {
  AlcoholLine as AlcoholLineModel,
  AlcoholMode,
  PayerRow as PayerRowModel,
  SurveyMember,
} from "./surveyReducer";

// --------------------------------------------------------------------------- //
// StepCard — `.step` wrapper + `.step-head`. `done` marks the section complete; //
// `hidden` removes the branch.                                                  //
//                                                                               //
// The step ORDINAL is deliberately not rendered. It used to sit in an absolutely //
// positioned badge that forced `padding-left: 40px` on the section, which        //
// indented every CONTROL, not just the heading -- 40px of a 390px phone, enough  //
// that only two of four person chips fitted per row. And the ordinal was a lie:  //
// the sections are all on one scrolling page and renumber as you go (picking a   //
// category without alcohol, or toggling alcohol off, turned "step 7" into        //
// "step 5"), so it promised a sequence that does not exist. surveyReducer's      //
// stepNumber()/visibleSteps() remain -- they drive real logic and are tested.    //
// --------------------------------------------------------------------------- //
export interface StepCardProps {
  step: string;
  question: string;
  hint?: ReactNode;
  done?: boolean;
  hidden?: boolean;
  children: ReactNode;
}

export function StepCard({ step, question, hint, done, hidden, children }: StepCardProps) {
  return (
    <section className={`step${done ? " done" : ""}`} data-step={step} hidden={hidden}>
      <div className="step-head">
        <div className="step-q">{question}</div>
        {hint != null ? <div className="step-hint">{hint}</div> : null}
      </div>
      {children}
    </section>
  );
}

// --------------------------------------------------------------------------- //
// CategoryGrid — `.cat-grid` of `.cat` aria-pressed buttons + the «Своя» manage link. Single-select //
// over the TRIP'S OWN category list (UX-10), keyed by real server id; the selected category's       //
// `supports_alcohol` is what drives the branch reveal. The glyphs are screen-local inline SVGs.     //
// --------------------------------------------------------------------------- //

// Decoration ONLY. Nothing behavioural is ever derived from a category's NAME — that is precisely
// the closed-vocabulary coupling UX-10 removed — but a grid of identical squares is hard to scan on
// a phone, so a few common trip categories get a recognisable glyph and everything else gets a
// neutral tag. A wrong guess costs nothing: it is a picture next to a label the user wrote.
const NEUTRAL_GLYPH: ReactNode = (
  <path d="M4 4h7l9 9-7 7-9-9V4zM8.5 8.5h.01" />
);
const GLYPH_BY_KEYWORD: Array<[RegExp, ReactNode]> = [
  [
    /еда|food|ресторан|таверн|кафе|обед|ужин|завтрак|бар/i,
    <path d="M3 2v7a3 3 0 0 0 3 3v10M6 2v6M9 2v6M9 2v7a3 3 0 0 1-3 3M17 2c-1.5 0-3 2-3 6 0 3 1 4 3 4v10" />,
  ],
  [/магазин|store|продукт|market|супермаркет/i, <path d="M5 8h14l-1 12H6zM8 8V6a4 4 0 0 1 8 0v2" />],
  [/экскурс|excursion|тур|поход|музе/i, <path d="M3 17l4-9 5 2 4-6 5 4M3 17v3h18" />],
  [/паром|ferry|лодк|катер|яхт|boat/i, <path d="M3 17l2-6h14l2 6M6 11V7h12v4M4 21c2 0 2-1.5 4-1.5S10 21 12 21s2-1.5 4-1.5S18 21 20 21" />],
  [/такси|taxi|транспорт|автобус|метро|поезд|bus|train/i, <path d="M5 17h14M6 17v2H4v-2M20 19h-2v-2M4 17l1.5-6h13L20 17M8 11V7h8v4M7.5 14h.01M16.5 14h.01" />],
  [/жиль|отел|hotel|апарт|кварт|villa|вилл|дом/i, <path d="M4 11l8-6 8 6M6 10v10h12V10M10 20v-6h4v6" />],
  [/аренд|rental|машин|авто|car|скутер|байк/i, <path d="M5 16h14M6 16v2H4v-2M20 18h-2v-2M4 16l2-6h12l2 6M7.5 13h.01M16.5 13h.01" />],
];

/** Pick a decorative glyph for a category name (see the note above — presentation only). */
function glyphFor(name: string): ReactNode {
  for (const [pattern, glyph] of GLYPH_BY_KEYWORD) {
    if (pattern.test(name)) return glyph;
  }
  return NEUTRAL_GLYPH;
}

export interface CategoryGridProps {
  /** The trip's SELECTABLE categories (the caller filters out tombstones). */
  categories: CategoryT[];
  /** The selected category's server id; 0 while the list is still loading. */
  value: number;
  onChange: (category: CategoryT) => void;
  /** Where «Своя» goes — the trip-settings screen that owns the category list. */
  manageHref?: string;
}

export function CategoryGrid({ categories, value, onChange, manageHref }: CategoryGridProps) {
  return (
    <div className="cat-grid" role="group" aria-label="Категория">
      {categories.map((cat) => (
        <button
          key={cat.id}
          type="button"
          className="cat"
          aria-pressed={value === cat.id}
          onClick={() => onChange(cat)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
            {glyphFor(cat.name)}
          </svg>
          <span className="cat-name">{cat.name}</span>
        </button>
      ))}
      {manageHref ? (
        // Was a disabled «Скоро» stub. It is now the real door to the trip's category list, which
        // is the whole point of UX-10 — you notice you need «Паром» while entering the ferry
        // ticket, not later on a settings screen you had no reason to open.
        // Opens in a NEW TAB on purpose. This used to be an in-app navigation, and tapping it
        // mid-entry threw away the whole half-filled expense -- title, total, participants -- with
        // no prompt. The survey lives in component state, so leaving the route IS the data loss.
        // A separate tab keeps the form exactly as it was; the categories query refetches on focus
        // (see AddExpensePage) so the category you just created is there when you come back.
        <Link className="cat cat-add" to={manageHref} target="_blank" rel="noopener noreferrer">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Своя
        </Link>
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// PersonSwitchList — `.card.flat` list of `.person-row`: avatar + name + a `.sw` role=switch toggle. //
// An EXCLUDED member renders `.person-row.excluded` with "не участвует" (no switch).                 //
// --------------------------------------------------------------------------- //
export interface PersonSwitchListProps {
  members: SurveyMember[];
  included: Record<number, boolean>;
  /** The per-member boolean layer being toggled (ate or drank). */
  values: Record<number, boolean>;
  onToggle: (memberId: number) => void;
}

export function PersonSwitchList({ members, included, values, onToggle }: PersonSwitchListProps) {
  return (
    <div className="card flat person-list">
      {members.map((m) => {
        const inc = included[m.id];
        return (
          <div key={m.id} className={`person-row${inc ? "" : " excluded"}`}>
            <Avatar size="sm" payer={m.isPayerNode} name={m.name} />
            <span className="nm">{m.name}</span>
            {inc ? (
              <button
                type="button"
                className="sw"
                role="switch"
                aria-checked={!!values[m.id]}
                aria-label={m.name}
                onClick={() => onToggle(m.id)}
              />
            ) : (
              <span className="t-caption">не участвует</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// AlcoholLine / AlcoholLineList — `.liq-line` repeater: name + `.segmented` mode (По объёму/Поштучно) //
// + remove. By-volume → price + Литры; by-item → price + a `.stepper` integer counter.               //
// --------------------------------------------------------------------------- //
const MODE_OPTIONS: { value: AlcoholMode; label: string }[] = [
  { value: "by-volume", label: "По объёму" },
  { value: "by-item", label: "Поштучно" },
];

export interface AlcoholLineProps {
  line: AlcoholLineModel;
  canRemove: boolean;
  onMode: (mode: AlcoholMode) => void;
  onUnitPrice: (value: string) => void;
  onQty: (value: string) => void;
  onRemove: () => void;
}

export function AlcoholLine({
  line,
  canRemove,
  onMode,
  onUnitPrice,
  onQty,
  onRemove,
}: AlcoholLineProps) {
  // NOTE: there is no per-line name field on this row. The model has no column for it
  // (AlcoholLine is kind/unit_price/qty) and the serializer does not accept one, so the input
  // that used to sit here silently discarded whatever was typed -- worse than not offering it.
  // `line.name` stays in the reducer, ready for the day the column exists.
  const byVolume = line.mode === "by-volume";
  // Clamp the integer stepper at ≥0; qty is stored as a string (by-item ⇒ integer per CLAUDE.md §8).
  const count = Number.parseInt(line.qty, 10);
  const safeCount = Number.isFinite(count) ? count : 0;

  return (
    <div className="liq-line">
      <div className="liq-top">
        <Segmented options={MODE_OPTIONS} value={line.mode} onChange={onMode} aria-label="Способ" />
        {canRemove ? (
          <button type="button" className="x-btn" aria-label="Удалить позицию" onClick={onRemove}>
            <Icon name="close" size={16} />
          </button>
        ) : null}
      </div>
      <div className="liq-grid">
        <div>
          <span className="mini-label">Цена, €</span>
          <input
            className="input sm money-input liq-price"
            type="text"
            inputMode="decimal"
            value={line.unitPrice}
            aria-label="Цена за единицу"
            onChange={(e) => onUnitPrice(e.target.value)}
          />
        </div>
        {byVolume ? (
          <div className="q-vol">
            <span className="mini-label">Литры</span>
            <input
              className="input sm money-input liq-litres"
              type="text"
              inputMode="decimal"
              value={line.qty}
              aria-label="Объём в литрах"
              onChange={(e) => onQty(e.target.value)}
            />
          </div>
        ) : (
          <div className="q-item">
            <span className="mini-label">Количество</span>
            <div className="stepper">
              <button
                type="button"
                className="dec"
                aria-label="Уменьшить количество"
                onClick={() => onQty(String(Math.max(0, safeCount - 1)))}
              >
                −
              </button>
              <input
                className="liq-count"
                type="text"
                inputMode="numeric"
                value={line.qty}
                aria-label="Количество"
                onChange={(e) => onQty(e.target.value)}
              />
              <button
                type="button"
                className="inc"
                aria-label="Увеличить количество"
                onClick={() => onQty(String(safeCount + 1))}
              >
                +
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export interface AlcoholLineListProps {
  lines: AlcoholLineModel[];
  onMode: (id: string, mode: AlcoholMode) => void;
  onUnitPrice: (id: string, value: string) => void;
  onQty: (id: string, value: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
}

export function AlcoholLineList({
  lines,
  onMode,
  onUnitPrice,
  onQty,
  onRemove,
  onAdd,
}: AlcoholLineListProps) {
  return (
    <div>
      <div className="liq-list">
        {lines.map((line) => (
          <AlcoholLine
            key={line.id}
            line={line}
            canRemove={lines.length > 1}
            onMode={(m) => onMode(line.id, m)}
            onUnitPrice={(v) => onUnitPrice(line.id, v)}
            onQty={(v) => onQty(line.id, v)}
            onRemove={() => onRemove(line.id)}
          />
        ))}
      </div>
      <button type="button" className="link-btn" onClick={onAdd}>
        <Icon name="add" size={16} />
        Добавить позицию
      </button>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// TrustAnchor — `.anchor` server-confirmed equation «Еда + Алкоголь = Итого». THE CLIENT NEVER       //
// COMPUTES THIS (add-expense.md "Gotchas"). The create response has no food/alcohol split fields, so //
// until a server-confirmed equation exists we render a calm "посчитает сервер" placeholder.          //
// --------------------------------------------------------------------------- //
export interface TrustAnchorProps {
  /** A server-confirmed equation, when one exists. Omitted → the no-math placeholder. */
  equation?: ReactNode;
}

export function TrustAnchor({ equation }: TrustAnchorProps) {
  return (
    <div className="anchor">
      {equation != null ? (
        <>
          <div className="eq">{equation}</div>
          <div className="seal">
            <Icon name="check-circle" size={14} />
            подтверждено сервером
          </div>
        </>
      ) : (
        <div className="seal">
          <Icon name="check-circle" size={14} />
          Итог по каждому посчитается после сохранения
        </div>
      )}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// PayerRow / PayerRowList — `.payer-row`: avatar (synced to the selected member) + `.select` of      //
// included members + `.input` amount + remove. "+ Добавить плательщика".                              //
// --------------------------------------------------------------------------- //
export interface PayerRowProps {
  row: PayerRowModel;
  options: SurveyMember[];
  canRemove: boolean;
  invalid?: boolean;
  onMember: (memberId: number) => void;
  onAmount: (amount: string) => void;
  onRemove: () => void;
}

export function PayerRow({
  row,
  options,
  canRemove,
  invalid,
  onMember,
  onAmount,
  onRemove,
}: PayerRowProps) {
  const selected = options.find((m) => m.id === row.memberId);
  return (
    <div className="payer-row">
      <Avatar payer={selected?.isPayerNode ?? false} name={selected?.name ?? "?"} />
      <select
        className="select payer-sel"
        aria-label="Кто платил"
        value={String(row.memberId)}
        onChange={(e) => onMember(Number(e.target.value))}
      >
        {options.map((m) => (
          <option key={m.id} value={String(m.id)}>
            {m.name}
            {m.isPayerNode ? " (плательщик)" : ""}
          </option>
        ))}
      </select>
      <input
        className={`input money-input payer-amt${invalid ? " input-error" : ""}`}
        type="text"
        inputMode="decimal"
        value={row.amount}
        aria-label="Сумма плательщика"
        aria-invalid={invalid || undefined}
        onChange={(e) => onAmount(e.target.value)}
      />
      {canRemove ? (
        <button type="button" className="x-btn" aria-label="Убрать плательщика" onClick={onRemove}>
          <Icon name="close" size={16} />
        </button>
      ) : null}
    </div>
  );
}

export interface PayerRowListProps {
  payers: PayerRowModel[];
  options: SurveyMember[];
  invalid?: boolean;
  onMember: (index: number, memberId: number) => void;
  onAmount: (index: number, amount: string) => void;
  onRemove: (index: number) => void;
  onAdd: () => void;
}

export function PayerRowList({
  payers,
  options,
  invalid,
  onMember,
  onAmount,
  onRemove,
  onAdd,
}: PayerRowListProps) {
  return (
    <div>
      <div className="payer-list">
        {payers.map((row, index) => (
          <PayerRow
            key={index}
            row={row}
            options={options}
            canRemove={payers.length > 1}
            invalid={invalid}
            onMember={(memberId) => onMember(index, memberId)}
            onAmount={(amount) => onAmount(index, amount)}
            onRemove={() => onRemove(index)}
          />
        ))}
      </div>
      <button type="button" className="link-btn" onClick={onAdd}>
        <Icon name="add" size={16} />
        Добавить плательщика
      </button>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// LiveTally — `.tally role=status aria-live=polite` reading computeTally → exact/under/over. The     //
// dot + text + colour are colourblind-safe (not colour alone). DISPLAY of the single permitted echo. //
// --------------------------------------------------------------------------- //
export interface LiveTallyProps {
  tally: TallyResult;
  /** Pre-formatted display strings (paid / total / remaining) — built by the page via <Money>/Intl. */
  paidText: string;
  totalText: string;
  remainingText: string;
}

export function LiveTally({ tally, paidText, totalText, remainingText }: LiveTallyProps) {
  const verb = tally.status === "over" ? "превышение" : "осталось";
  return (
    <div className={`tally ${tally.status}`} role="status" aria-live="polite">
      <span className="dot" aria-hidden="true" />
      <span>
        оплачено {paidText} из {totalText} · {verb} {remainingText}
      </span>
    </div>
  );
}
