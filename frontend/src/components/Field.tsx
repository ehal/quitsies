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

// --------------------------------------------------------------------------- //
// RevealButton — the 44x44 password visibility toggle (`.reveal-btn`).         //
// --------------------------------------------------------------------------- //

export interface RevealButtonProps {
  /** Whether the password is currently legible. Drives both the glyph and `aria-pressed`. */
  shown: boolean;
  onToggle: () => void;
  /** Greyed out while the surrounding form is submitting. */
  disabled?: boolean;
}

/**
 * The eye that turns a password box legible, and back.
 *
 * IT IS A PRIMITIVE BECAUSE TWO SCREENS NEED IT. It began inside AuthPage, which is where the
 * product decided a NEW password is typed with the option to look at it — and the profile's
 * change-password box is the same job for the same reason, only more so: the person using it has
 * just proved they cannot remember passwords, and a masked box that silently disagrees with its
 * confirm field is the cheapest way to send them round again.
 *
 * `aria-pressed` rather than a label change alone: the control is a toggle whose STATE is the
 * information, and the accessible name says which way pressing it will go.
 *
 * Place it inside a `.input-wrap` next to an `<Input>` — that wrapper is what positions it and
 * reserves the padding so text never runs under it.
 */
export function RevealButton({ shown, onToggle, disabled }: RevealButtonProps) {
  return (
    <button
      type="button"
      className="reveal-btn"
      aria-pressed={shown}
      aria-label={shown ? "Скрыть пароль" : "Показать пароль"}
      disabled={disabled}
      onClick={onToggle}
    >
      {shown ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M3 3l18 18" />
          <path d="M10.6 6.2A9.9 9.9 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.1 3.9" />
          <path d="M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 4.3-1" />
          <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      )}
    </button>
  );
}

export default Field;
