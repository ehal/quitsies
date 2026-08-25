// settleSchema.ts — the client-side mirror of the server's SettlementSerializer.validate
// (backend/apps/expenses/serializers.py L234-238 + same-trip / from_payer != to_payer guard). zod 4
// + react-hook-form: the form validates SHAPE client-side for immediate feedback; the SERVER is
// authoritative and re-validates (a 400 maps field errors back onto the form — convenience mirror,
// per threat T-05-22). The design's free-text annotation field has no backend home (PATTERNS.md
// "settlement DTO"; dto.ts Settlement), so it is deliberately ABSENT from this schema and the body.
//
// Money is a decimal STRING in/out (DRF coerce_to_string; CLAUDE.md "money as strings") — never a
// number. The amount is validated as a non-negative decimal string (the server enforces
// non-negative + same-trip + from != to authoritatively).

import { z } from "zod";

/** A decimal-money string: digits with an optional 1–2(+) place fraction (e.g. "100", "42.50"). */
const DECIMAL_STRING = /^\d+([.,]\d+)?$/;

export const settleSchema = z
  .object({
    // Payer ids are the REAL server person ids of the payer nodes (never slugs).
    from_payer: z.number({ error: "Выберите, кто платит" }).int(),
    to_payer: z.number({ error: "Выберите, кому" }).int(),
    // Money as a STRING (never z.number()): a POSITIVE decimal.
    //
    // The predicate used to read `>= 0` while the message beside it promised «больше нуля», so a
    // typed `0` sailed through, reached the server — which accepts it, deliberately: its guard is
    // `amount >= 0` and the DB CHECK is `ck_settlement_amount_nonneg` (CR-02, negatives only) —
    // and came back 201. The sheet then closed on success, which reads as «оплата записана» while
    // a €0.00 row that moves nothing sits in the ledger and in История. Found by the smoke set's
    // О-02, which asks for exactly this rejection.
    //
    // Fixed on the CLIENT alone, on purpose: the server's non-negative rule is a documented
    // boundary decision about not 500-ing on negatives, not an invitation to record zeroes, and
    // tightening it there would be a contract change reaching the bot and mobile too.
    amount: z
      .string()
      .trim()
      .min(1, "Укажите сумму")
      .regex(DECIMAL_STRING, "Укажите сумму больше нуля")
      .refine((v) => Number(v.replace(",", ".")) > 0, "Укажите сумму больше нуля"),
    // Required transfer date (YYYY-MM-DD). The design marks it optional, but the API requires it.
    date: z.string().min(1, "Укажите дату"),
  })
  // A directed edge needs two DISTINCT payers (mirrors the server's from_payer != to_payer).
  .refine((v) => v.from_payer !== v.to_payer, {
    message: "Плательщик и получатель должны отличаться",
    path: ["to_payer"],
  });

export type SettleFormValues = z.infer<typeof settleSchema>;
