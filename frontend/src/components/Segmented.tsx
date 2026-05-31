// Segmented.tsx — segmented control / tabs (`.segmented` + active `button.active`,
// design-system.css L355-362). Used for the reports by-category / by-person tabs and the
// alcohol by-volume / by-item switch. Controlled: caller owns `value` + `onChange`.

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
  className?: string;
}

export function Segmented<V extends string>({
  options,
  value,
  onChange,
  "aria-label": ariaLabel,
  className,
}: SegmentedProps<V>) {
  return (
    <div
      className={["segmented", className].filter(Boolean).join(" ")}
      role="tablist"
      aria-label={ariaLabel}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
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
