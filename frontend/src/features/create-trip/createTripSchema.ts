// createTripSchema.ts — the client-side mirror of the server's TripSetupSerializer validation
// (backend/apps/expenses/serializers.py L318-377). zod 4 + react-hook-form: the form validates
// SHAPE client-side (non-blank name, allowlisted currency) for immediate feedback; the server is
// authoritative and re-validates (a 400 maps field errors back onto the form). The participants /
// settled_by_index index hygiene is owned by createTripReducer (the reducer guarantees in-range,
// non-self indices), so this schema only mirrors the name + currency rules. No money is validated
// here (there are no totals/payers on this screen — create-trip.md).

import { z } from "zod";

/**
 * The ISO-4217 currency allowlist — VERBATIM from the server (apps.common.constants
 * ALLOWED_CURRENCIES, shared by TripSerializer + TripSetupSerializer, WR-05). The mockup offered
 * RUB/TRY, but those are NOT on the server allowlist; JPY was also dropped (TRIP-4 — a 0-minor-unit
 * code the exponent-2 money path can't handle). Mirroring the server avoids a client-passes /
 * server-400 mismatch. Codes are upper-case 3-letter; all are 2-minor-unit.
 */
export const ALLOWED_CURRENCIES = [
  "EUR",
  "USD",
  "GBP",
  "CHF",
  "SEK",
  "NOK",
  "DKK",
  "PLN",
  "CZK",
  "CAD",
  "AUD",
] as const;

export type CurrencyCode = (typeof ALLOWED_CURRENCIES)[number];

/** Human-readable labels for the currency <select> (code — name). */
export const CURRENCY_LABELS: Record<CurrencyCode, string> = {
  EUR: "EUR — Евро (€)",
  USD: "USD — Доллар США ($)",
  GBP: "GBP — Фунт (£)",
  CHF: "CHF — Швейцарский франк",
  SEK: "SEK — Шведская крона",
  NOK: "NOK — Норвежская крона",
  DKK: "DKK — Датская крона",
  PLN: "PLN — Злотый",
  CZK: "CZK — Чешская крона",
  CAD: "CAD — Канадский доллар",
  AUD: "AUD — Австралийский доллар",
};

/**
 * The static-field schema (name + currency). Participants are managed by the reducer (not RHF),
 * so they are NOT in this schema — the submit handler validates "at least one named participant"
 * imperatively against the reducer draft (mirroring the server's participants rule).
 */
export const createTripSchema = z.object({
  name: z.string().trim().min(1, "Введите название поездки"),
  currency: z.enum(ALLOWED_CURRENCIES),
});

export type CreateTripFormValues = z.infer<typeof createTripSchema>;
