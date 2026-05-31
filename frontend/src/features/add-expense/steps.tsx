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

import { Avatar, Icon, Segmented } from "../../components";
import type { TallyResult } from "./tally";
import type {
  AlcoholLine as AlcoholLineModel,
  AlcoholMode,
  CategorySlug,
  PayerRow as PayerRowModel,
  SurveyMember,
} from "./surveyReducer";

// --------------------------------------------------------------------------- //
// StepCard — `.step` wrapper + circular `.step-num` badge + `.step-head`.       //
// `done` paints the badge coral; `hidden` removes the branch; `stepNumber` is   //
// the RENUMBERED 1-based index (derived by stepNumber(), never hardcoded).       //
// --------------------------------------------------------------------------- //
export interface StepCardProps {
  step: string;
  stepNumber: number;
  question: string;
  hint?: ReactNode;
  done?: boolean;
  hidden?: boolean;
  children: ReactNode;
}

export function StepCard({ step, stepNumber, question, hint, done, hidden, children }: StepCardProps) {
  return (
    <section className={`step${done ? " done" : ""}`} data-step={step} hidden={hidden}>
      <span className="step-num">{stepNumber}</span>
      <div className="step-head">
        <div className="step-q">{question}</div>
        {hint != null ? <div className="step-hint">{hint}</div> : null}
      </div>
      {children}
    </section>
  );
}

// --------------------------------------------------------------------------- //
// CategoryGrid — `.cat-grid` of `.cat` aria-pressed buttons + a disabled `.cat-add`. Single-select; //
// drives the food/alcohol branch reveal. The glyphs are screen-local inline SVGs (design markup).   //
// --------------------------------------------------------------------------- //
const CAT_GLYPH: Record<CategorySlug, ReactNode> = {
  food: <path d="M3 2v7a3 3 0 0 0 3 3v10M6 2v6M9 2v6M9 2v7a3 3 0 0 1-3 3M17 2c-1.5 0-3 2-3 6 0 3 1 4 3 4v10" />,
  store: <path d="M5 8h14l-1 12H6zM8 8V6a4 4 0 0 1 8 0v2" />,
  exc: <path d="M3 17l4-9 5 2 4-6 5 4M3 17v3h18" />,
};
const CAT_LABEL: Record<CategorySlug, string> = { food: "Еда", store: "Магазин", exc: "Экскурсия" };
const CAT_ORDER: CategorySlug[] = ["food", "store", "exc"];

export interface CategoryGridProps {
  value: CategorySlug;
  onChange: (category: CategorySlug) => void;
}

export function CategoryGrid({ value, onChange }: CategoryGridProps) {
  return (
    <div className="cat-grid" role="group" aria-label="Категория">
      {CAT_ORDER.map((cat) => (
        <button
          key={cat}
          type="button"
          className="cat"
          data-cat={cat}
          aria-pressed={value === cat}
          onClick={() => onChange(cat)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
            {CAT_GLYPH[cat]}
          </svg>
          <span className="cat-name">{CAT_LABEL[cat]}</span>
        </button>
      ))}
      <button type="button" className="cat cat-add" disabled aria-disabled="true" title="Скоро">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
        Своя
      </button>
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
  onName: (value: string) => void;
  onMode: (mode: AlcoholMode) => void;
  onUnitPrice: (value: string) => void;
  onQty: (value: string) => void;
  onRemove: () => void;
}

export function AlcoholLine({
  line,
  canRemove,
  onName,
  onMode,
  onUnitPrice,
  onQty,
  onRemove,
}: AlcoholLineProps) {
  const byVolume = line.mode === "by-volume";
  // Clamp the integer stepper at ≥0; qty is stored as a string (by-item ⇒ integer per CLAUDE.md §8).
  const count = Number.parseInt(line.qty, 10);
  const safeCount = Number.isFinite(count) ? count : 0;

  return (
    <div className="liq-line">
      <div className="liq-top">
        <input
          className="input sm liq-name"
          type="text"
          value={line.name}
          placeholder="Напр. Ouzo, графин"
          aria-label="Название позиции"
          onChange={(e) => onName(e.target.value)}
        />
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
  onName: (id: string, value: string) => void;
  onMode: (id: string, mode: AlcoholMode) => void;
  onUnitPrice: (id: string, value: string) => void;
  onQty: (id: string, value: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
}

export function AlcoholLineList({
  lines,
  onName,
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
            onName={(v) => onName(line.id, v)}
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
          Еду и алкоголь разложит сервер — клиент суммы не считает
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
