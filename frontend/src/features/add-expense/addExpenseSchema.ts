// addExpenseSchema.ts — the react-hook-form + zod schema for the add-expense STATIC fields (step A:
// date + total). The branching survey's participation/alcohol/payer state lives in the reducer (not
// RHF); only the scalar A-step fields are RHF-validated here, mirroring the server's per-step rules
// (the server is authoritative — a domain 400 routes back to its step). zod 4 + @hookform/resolvers 5.
//
// Per add-expense.md "Validation":
//   - total: required, numeric, ≥ 0. €0.00 "comped" is VALID — never an error (a calm normal expense).
//   - date:  required, a valid date.
// The payer-sum (Σ payers === total) is NOT an RHF rule — it is the live tally re-checked at submit
// (the single permitted client arithmetic); a mismatch reveals the payer-step error, not a field one.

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
