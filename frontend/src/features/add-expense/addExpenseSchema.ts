// addExpenseSchema.ts — the zod schema for the expense form's two SCALARS (date + total), plus the
// free-typed-money predicates every other field on the form is checked with at submit.
//
// NO react-hook-form ANY MORE. v1 split ownership of the total between RHF and the survey reducer,
// and the live tally read the wrong one for a release («Итого по чеку» pinned at €0.00). In v2
// `expenseFormReducer` owns the whole draft — the total included, because typing it RECONCILES the
// alcohol, the dishes and the co-payers — so there is nothing left for a form library to own. The
// page runs `addExpenseSchema.safeParse({date, total})` at submit and routes the first issue to the
// amount card, which is the same rule mirrored at the same moment; the server stays authoritative
// and a domain 400 still routes back to its section.
//
// Per add-expense.md "Validation":
//   - total: required, numeric, ≥ 0. €0.00 "comped" is VALID — never an error (a calm normal expense).
//   - date:  required, a valid date.
// The payer-sum (Σ payers === total) is NOT a schema rule — it is the live tally re-checked at
// submit (the single permitted client arithmetic); a mismatch reveals the payer section's error.

import { z } from "zod";

/** A non-negative decimal money string ("0", "0.00", "186.40", "186,40"). Comped 0 is valid. */
const moneyString = z
  .string()
  .trim()
  .min(1, "Укажите сумму по чеку")
  .refine((v) => /^\d+([.,]\d{1,2})?$/.test(v), "Введите сумму числом, например 186.40")
  .refine((v) => Number(v.replace(",", ".")) >= 0, "Сумма не может быть отрицательной");

export const addExpenseSchema = z.object({
  date: z.string().trim().min(1, "Укажите дату").refine((v) => !Number.isNaN(Date.parse(v)), "Некорректная дата"),
  total: moneyString,
});

export type AddExpenseFormValues = z.infer<typeof addExpenseSchema>;

/**
 * True iff `v` is a NON-NEGATIVE decimal money/qty string with at most `decimals` fractional digits
 * (comma OR dot separator). FE-ADD-EXPENSE-2: the live tally TRUNCATES fractions, so an over-precise
 * ("2.001") payer amount / alcohol price / qty still reads EXACT in the tally yet 400s server-side
 * (DecimalField "no more than N decimal places"). Submit validates each free-typed money/qty with
 * this so the problem surfaces as a calm client step error instead of a raw English DRF round-trip.
 * `decimals <= 0` means a whole number (by-item alcohol count).
 *
 * THE TALLY NO LONGER HONORS A SIGN, so a negative ("-5.00") is a different case now: `computeTally`
 * floors every payer row to a 0 claim and reports `reconcilable: false` for as long as one is on
 * screen. Only THAT flag is unconditional. The `status` keeps following the arithmetic — the floored
 * rows are usually short of the bill, so it reads "under" (or "over"), exactly as it would without
 * the negative — and it is "invalid" only in the one case where the floored rows hit the total dead
 * on, which is precisely the case that used to read «сходится». So a negative can no longer paint
 * the counter mint; it does not turn every keystroke red either. It is still not submittable
 * (PAYMENT_AMOUNT_NOT_POSITIVE), and THIS is what says so at the field — the tally only refuses to
 * call it reconciled. This predicate is not consulted by the tally echo, which stays tolerant of
 * anything mid-typing: a blank or unparseable row reads as 0, never NaN.
 */
export const isValidMoney = (v: string, decimals = 2): boolean => {
  const s = v.trim();
  if (decimals <= 0) return /^\d+$/.test(s);
  return new RegExp(`^\\d+([.,]\\d{1,${decimals}})?$`).test(s);
};

/**
 * True iff `v` is a valid money string that is STRICTLY GREATER THAN ZERO — the guard for one Ф2
 * «отдельное блюдо» price.
 *
 * Why a dish needs its own predicate when a payer amount does not: a payer row of 0 is a normal
 * mid-typing state and a €0.00 comped BILL is a valid expense, but a dish of 0 (or of «», which an
 * untouched «Ещё блюдо» row holds) is not a thing that exists — the engine answers
 * PERSONAL_ITEM_NOT_POSITIVE and DRF answers «A valid number is required», both in English, both
 * after a round trip, for something the form can see before it sends anything.
 *
 * NO PARSING, NO FLOAT. Positivity is decided by asking whether the string contains a NON-ZERO
 * DIGIT, which for a string already known to match `^\d+([.,]\d{1,N})?$` is exactly «> 0»: «0»,
 * «0.00» and «0,000» contain none, and every larger value contains at least one. `Number(v) > 0`
 * would put an IEEE-754 value in the money path for no gain (CR-03).
 */
export const isPositiveMoney = (v: string, decimals = 2): boolean =>
  isValidMoney(v, decimals) && /[1-9]/.test(v);
