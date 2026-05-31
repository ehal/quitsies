// authSchemas.ts — zod schemas + inferred types for the two auth-form modes.
//
// LOGIN  → { email, password }                         (the POST /api/auth/login/ body)
// REGISTER → { email, password1, password2 }           (the POST /api/auth/registration/ body)
//
// CRITICAL: there is NO `name` field. The design mockup shows an "Имя" input, but allauth's
// ACCOUNT_SIGNUP_FIELDS is email/password1/password2 only — there is NO backend home for a display
// name (05-PATTERNS "Remaining screens" AuthPage row, api/auth.ts register wrapper). Adding it
// would submit a field the server ignores/ rejects. Client validation is SHAPE ONLY (email looks
// like an email, passwords non-empty + match) — the credential check is the server's (a 400).

import { z } from "zod";

/** Login form — mirrors the POST /api/auth/login/ body exactly. */
export const loginSchema = z.object({
  email: z.string().email("Введите корректный адрес почты"),
  password: z.string().min(1, "Введите пароль"),
});

/**
 * Register form — mirrors the POST /api/auth/registration/ body exactly: email + the two
 * password fields allauth expects. The refine enforces password1 === password2 client-side
 * (the server also checks); password strength is deferred to the server's 400 field message
 * (avoid divergent client rules). NO `name`.
 */
export const registerSchema = z
  .object({
    email: z.string().email("Введите корректный адрес почты"),
    password1: z.string().min(1, "Введите пароль"),
    password2: z.string().min(1, "Повторите пароль"),
  })
  .refine((data) => data.password1 === data.password2, {
    message: "Пароли не совпадают",
    path: ["password2"],
  });

export type LoginValues = z.infer<typeof loginSchema>;
export type RegisterValues = z.infer<typeof registerSchema>;
