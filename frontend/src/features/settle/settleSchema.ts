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
    // Money as a STRING (never z.number()): non-negative decimal; server re-validates.
    amount: z
      .string()
      .trim()
      .min(1, "Укажите сумму")
      .regex(DECIMAL_STRING, "Укажите сумму больше нуля")
      .refine((v) => Number(v.replace(",", ".")) >= 0, "Укажите сумму больше нуля"),
    // Required transfer date (YYYY-MM-DD). The design marks it optional, but the API requires it.
    date: z.string().min(1, "Укажите дату"),
  })
  // A directed edge needs two DISTINCT payers (mirrors the server's from_payer != to_payer).
  .refine((v) => v.from_payer !== v.to_payer, {
    message: "Плательщик и получатель должны отличаться",
    path: ["to_payer"],
  });

export type SettleFormValues = z.infer<typeof settleSchema>;
