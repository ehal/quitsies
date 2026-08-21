// Segmented.tsx — segmented single-select control (`.segmented` + active `button.active`,
// design-system.css L355-362). Used for the reports by-category / by-person switch, the alcohol
// by-volume / by-item switch, and the auth login / register toggle. Controlled: caller owns
// `value` + `onChange`.
//
// A11y (INF-5): this is a CLICK-ONLY single-select group, so it uses the radiogroup/radio pattern
// (role="radiogroup" + role="radio" + aria-checked), NOT tablist/tab. The tabs pattern would
// announce arrow-key navigation + a linked tabpanel to assistive tech — neither of which this
// component implements — whereas radio/aria-checked matches click-to-select exactly. The native
// <button>s remain Tab-focusable and Enter/Space-activatable.

export interface SegmentedOption<V extends string> {
  /** The value this segment selects. */
  value: V;
  /** The visible label. */
  label: string;
}

export interface SegmentedProps<V extends string> {
  /** The options, left to right. */
  options: SegmentedOption<V>[];
  /** The currently-active value. */
  value: V;
  /** Called with the newly-selected value. */
  onChange: (value: V) => void;
  /** Accessible group label. */
  "aria-label"?: string;
  /**
   * Id of the element that labels the group. Use this instead of `aria-label` when the label is
   * already ON SCREEN — a visible caption plus an invisible duplicate is two names for one thing,
   * and they drift.
   */
  "aria-labelledby"?: string;
  className?: string;
}

export function Segmented<V extends string>({
  options,
  value,
  onChange,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  className,
}: SegmentedProps<V>) {
  return (
    <div
      className={["segmented", className].filter(Boolean).join(" ")}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            className={active ? "active" : undefined}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export default Segmented;
