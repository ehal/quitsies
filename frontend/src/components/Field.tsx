// Field.tsx — form primitives wrapping the `.field` / `.label` / `.hint` / `.field-error`
// + `.input` / `.input-error` / `.input-affix` + `.select` classes (design-system.css
// L281-301). Radius `--r-sm` by role. Inputs/selects get the accent focus ring from CSS.
//
// Exports: Field (the labelled wrapper), Input, Select.

import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from "react";
import { Icon } from "./Icon";

// --------------------------------------------------------------------------- //
// Field — labelled wrapper: <label> + control + hint/error                     //
// --------------------------------------------------------------------------- //
export interface FieldProps {
  /** The control's id — wires the <label> `htmlFor` to it. */
  htmlFor?: string;
  /** The label text. Omit for an unlabelled field group. */
  label?: ReactNode;
  /** Subtle helper text under the control. */
  hint?: ReactNode;
  /** Error message — renders the `.field-error` row with an alert glyph. */
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Field({ htmlFor, label, hint, error, className, children }: FieldProps) {
  return (
    <div className={["field", className].filter(Boolean).join(" ")}>
      {label != null ? (
        <label className="label" htmlFor={htmlFor}>
          {label}
        </label>
      ) : null}
      {children}
      {hint != null && error == null ? <span className="hint">{hint}</span> : null}
      {error != null ? (
        <span className="field-error" role="alert">
          <Icon name="alert" size={14} />
          {error}
        </span>
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Input — `.input` (+ `.input-error`, optional left affix via `.input-affix`)  //
// --------------------------------------------------------------------------- //
export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className"> {
  /** `.input-error` border + `aria-invalid`. */
  invalid?: boolean;
  /** Right-aligned tabular money input (`.money-input`). */
  money?: boolean;
  /** A leading affix (e.g. "€") rendered via the `.input-affix` wrapper. */
  affix?: ReactNode;
  className?: string;
}

export function Input({ invalid = false, money = false, affix, className, ...rest }: InputProps) {
  const classes = ["input", invalid ? "input-error" : null, money ? "money-input" : null, className]
    .filter(Boolean)
    .join(" ");
  const input = <input className={classes} aria-invalid={invalid || undefined} {...rest} />;

  if (affix != null) {
    return (
      <div className="input-affix">
        <span className="affix">{affix}</span>
        {input}
      </div>
    );
  }
  return input;
}

// --------------------------------------------------------------------------- //
// Select — `.select` (+ `.input-error`)                                        //
// --------------------------------------------------------------------------- //
export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "className"> {
  invalid?: boolean;
  className?: string;
  children: ReactNode;
}

export function Select({ invalid = false, className, children, ...rest }: SelectProps) {
  const classes = ["select", invalid ? "input-error" : null, className].filter(Boolean).join(" ");
  return (
    <select className={classes} aria-invalid={invalid || undefined} {...rest}>
      {children}
    </select>
  );
}

export default Field;
