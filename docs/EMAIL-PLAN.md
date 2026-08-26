# E-mail — what it takes, and in what order

Written 2026-08-26, the day of departure, to be executed **after** the trip. Nothing in here is
done. It exists so that the work can be started cold, from the top, without re-deriving the traps.

The short version: **registration is already by e-mail.** What is missing is proof that the address
belongs to whoever typed it, and — the dependency that makes this more than a settings flip —
**any mail sender at all**. Three separate things then break in ways that are invisible until you
try them, and one of them locks every existing account out of the app.

This supersedes the sketch in `docs/NEXT-STEPS.md` §3, which was right about the shape and wrong
about one detail — see §0.1.

---

## 0. The state today, verified in the code

| Fact | Where |
|---|---|
| `email` **is** the identity — no username column exists | `backend/apps/accounts/models.py` (`USERNAME_FIELD = "email"`) |
| Login and signup are e-mail-only | `ACCOUNT_LOGIN_METHODS = {"email"}`, `ACCOUNT_SIGNUP_FIELDS = ["email*", "password1*", "password2*"]` — `config/settings/base.py:276` |
| Nothing is ever verified | `ACCOUNT_EMAIL_VERIFICATION = "none"` — `config/settings/base.py:279` |
| Prod has **no sender** | `config/settings/prod.py` sets no `EMAIL_BACKEND` / `EMAIL_HOST` / `DEFAULT_FROM_EMAIL`; Django falls back to SMTP on `localhost:25`, which does not exist in the `web` container |
| Dev is unaffected | `EMAIL_BACKEND = console` — `config/settings/dev.py:41` |
| The Site row still says `example.com` | `SITE_ID = 1`, `django_site` id 1 = `example.com` (checked in `backend/db.sqlite3`) |
| Registration is throttled | `"register": "20/hour"` per IP — `config/settings/base.py:200` |
| Password reset **is routed and reachable** | `dj_rest_auth/urls.py` is included wholesale by `apps/accounts/urls.py`; there is no UI for it |

So "регистрация через почту" as an *identifier* has been done since Phase 2. Everything below is
about the second half: proving the address, and being able to reach the person who owns it.

### 0.1 The one thing that is actively broken today

`POST /api/auth/password/reset/` **500s on an existing address and 200s on an unknown one** — an
account-enumeration oracle, live in production right now, at `dj_rest_auth: 30/min`.

`NEXT-STEPS.md` §3 implies the cause is the missing SMTP sender. It is not, or not yet: the request
never reaches the sender. Measured, by probing the real endpoint against the real URL conf:

```
django.urls.exceptions.NoReverseMatch: Reverse for 'password_reset_confirm' not found.
  dj_rest_auth/forms.py:23  default_url_generator -> reverse('password_reset_confirm', ...)
```

`dj-rest-auth` builds the reset link by reversing the URL name `password_reset_confirm`, which
comes from `django.contrib.auth.urls` — and this project does not include it (`config/urls.py`
mounts only `admin/`, `api/healthz/`, `api/auth/`, the three domain routers and the schema). The
unknown-address branch never enters the loop that reverses, so it returns a clean 200.

**This matters for the stopgap.** Adding an `EMAIL_BACKEND` alone does *not* fix the 500 — the
NoReverseMatch fires first. See §5.

---

## 1. Decide the shape first — and one option that is ruled out

### 1.1 Ruled out: allauth's verification-by-code

allauth 65.18 offers `ACCOUNT_EMAIL_VERIFICATION_BY_CODE_ENABLED` — a 6-digit code in the mail
instead of a link. It looks like it would delete half this plan (no confirmation URL, no Site
domain, no SPA confirm route, no `?next=` surviving a round trip through an inbox).

**It cannot be used with dj-rest-auth 7.2 here.** Two independent reasons, both read out of the
installed packages:

1. `allauth/account/models.py:350` — `get_emailconfirmation_model()` **raises `NotImplementedError`**
   when the by-code flag is on. `dj_rest_auth.registration.views.VerifyEmailView` subclasses
   allauth's `ConfirmEmailView` and resolves the key through exactly that function.
2. The code is stashed in `request.session`
   (`allauth/account/internal/flows/email_verification_by_code.py`, `EMAIL_VERIFICATION_CODE_SESSION_KEY`).
   This API is token-only — `REST_AUTH["SESSION_LOGIN"] = False` — so there is no session to
   resume the flow from.

Do not spend an evening discovering this. Re-check only if dj-rest-auth ships first-class support.

### 1.2 The two real options

**Option A — invitation-only.** No sender, no DNS, no third party. Guard `RegisterView` behind a
valid invitation token so an account can only come into existence while redeeming one, and remove
the register tab from `AuthPage.tsx`. This is honestly what the product is today: a private ledger
for a group that already knows each other. **Roughly one evening**, and it closes the spam vector
completely.

**Option B — link-based verification.** Everything below. It is the right answer the moment the
address is shared anywhere, because verification, password reset and e-mailed invitations all want
the same sender, and having none is what makes the ledger unreachable by its own users.

**This plan is Option B.** If the app is still private when you come back to it, do A instead and
keep this document for later — A does not block B, and nothing in A has to be undone.

---

## 2. The traps

Each one is invisible from the settings file and expensive to find at the wrong moment.

### 2.1 Flipping to `mandatory` locks out every existing account

`dj_rest_auth/serializers.py:120` refuses login when
`EMAIL_VERIFICATION == MANDATORY and not user.emailaddress_set.filter(email=user.email, verified=True).exists()`.

Every account created so far has `verified = 0`, because allauth writes that row at signup and
nothing has ever flipped it — checked in `backend/db.sqlite3`:
`account_emailaddress` → `('demo@tbp.local', verified=0, primary=1)`.

**And some accounts have no row at all.** A user created outside the registration endpoint —
`manage.py createsuperuser`, or the test `UserFactory` — never gets one. Probed:
`factory user rows: []`.

So the flip, alone, signs out all six people and the superuser with «E-mail is not verified.», and
the only cure is a confirmation mail from the sender that does not exist yet. **Step 3 exists to
prevent this and must run before Step 5.**

### 2.2 Registration stops returning a session

`dj_rest_auth/registration/views.py:49-52` — under `mandatory`, `get_response_data` returns
`{"detail": "Verification e-mail sent."}`, and `perform_create` (`:83-88`) skips `jwt_encode`
entirely. **No cookies, no session.**

That is a frontend contract change, not a backend detail:

- `frontend/src/features/auth/AuthPage.tsx` calls `registerAccount` and then `onAuthSuccess` →
  navigate. Under `mandatory` there is nothing to navigate *as*.
- `frontend/src/api/auth.ts` zod-parses the response as `Jwt`. It will not parse.
- Two backend tests assert the current behaviour and will fail:
  `tests/backend/test_auth.py::test_register_email_creates_user` and the register half of the
  cookie assertions.

### 2.3 The confirmation link goes nowhere

Two compounding faults:

- `dj_rest_auth/registration/urls.py` registers `account_confirm_email` as **an empty
  `TemplateView`** — it exists only so allauth's `reverse()` succeeds. The link in the mail
  currently opens a blank 200 and verifies nothing. The library's own comment says to override it.
- The absolute URL is built from `django.contrib.sites`, and the Site row is `example.com`. Links
  would point at a domain that is not ours.

Both are fixed by Step 4, and neither is optional.

### 2.4 Our own duplicate-email guard burns mistyped addresses

`apps/accounts/serializers.py` — `RegisterSerializer.validate_email` rejects **any** address that
already has a `User` row. It was added deliberately: allauth's base only rejects a *verified*
duplicate, and with verification off that let a second signup reach the DB `UNIQUE` constraint as
a 500.

Under `mandatory` that reasoning inverts. allauth's base behaviour — allow the re-signup and
re-send the confirmation — is the *correct* one, because a typo'd address that is never confirmed
would otherwise squat the real address forever with no way to release it. Decide explicitly:
relax the override to "reject only if a `User` exists **and** its address is verified", or add a
reaper for unconfirmed accounts. Do not leave it as-is by accident.

### 2.5 The prod `web` container does not read `.env`

`docker-compose.prod.yml:77` — `env_file: !reset []`, then an explicit `environment:` allowlist.
This is deliberate least privilege: the server's `.env` also holds `BACKUP_GPG_PASSPHRASE` and the
R2 write credentials, and Django reads none of them.

**Every new `EMAIL_*` variable needs its own line in that block.** Putting it in `.env` and
nothing else means Django sees nothing and fails back to `localhost:25` exactly as today.

### 2.6 Hetzner blocks outbound port 25

Standard for new Cloud accounts. Use submission (587 + STARTTLS) or 465, or an HTTP API backend
that never opens an SMTP socket. Verify from *inside* the `web` container, not from the host —
that is the container that will be sending, the same lesson the R2 egress-IP check taught
(`docs/DEPLOY.md` §9).

---

## 3. Execution order

Each step has a done-check. Do not start a step before its predecessor's check passes.

### Step 1 — Pick a sender, prove the DNS

Resend / Postmark / SES / Mailgun — all free at this volume. `REDACTED-PROD-DOMAIN` is on **Cloudflare
Registrar**, so DNS is in the same account (`docs/DEPLOY.md` §2) and the records take minutes.

- Add SPF, DKIM and a DMARC record (`p=none` to start, so nothing is rejected while you watch).
- Consider a sending subdomain (`mail.REDACTED-PROD-DOMAIN`) so a deliverability mistake never touches the
  apex the app itself is served from.
- Records for mail are **DNS-only (grey cloud)** like everything else in §2 of DEPLOY.

**Done when:** the provider's dashboard shows the domain verified, and `dig TXT` from anywhere
returns the SPF and DKIM records.

### Step 2 — Wire the settings, prove a send from the container

Do this **before** touching allauth. A verification flow you cannot deliver is worse than none.

- `config/settings/prod.py`: `EMAIL_BACKEND`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_HOST_USER`,
  `EMAIL_HOST_PASSWORD`, `EMAIL_USE_TLS`, `DEFAULT_FROM_EMAIL`, all via `env(...)` with no
  insecure defaults — same discipline as `SECRET_KEY`.
- `docker-compose.prod.yml`, `web.environment`: one line per variable (§2.5).
- `.env.prod.example`: document all of them, with the port note from §2.6.
- Leave `dev.py` on the console backend.

**Done when:** from inside the running container,
`docker compose exec web python manage.py shell -c "from django.core.mail import send_mail; send_mail('tbp probe','ok',None,['<your gmail>'])"`
lands in a real inbox — **and** the message's `Authentication-Results` header shows `spf=pass`
and `dkim=pass`, and it is not in Spam. A link-based verification that lands in Spam is theatre.

### Step 3 — Grandfather the existing accounts

A data migration in `apps/accounts` (next number: `0003`). It must do **both** halves:

```python
def grandfather(apps, schema_editor):
    User = apps.get_model("accounts", "User")
    EmailAddress = apps.get_model("account", "EmailAddress")
    # 1. existing rows: everyone who was signed up before verification existed
    EmailAddress.objects.filter(verified=False).update(verified=True)
    # 2. accounts with NO row at all (createsuperuser, factories) — see trap 2.1
    have = set(EmailAddress.objects.values_list("user_id", flat=True))
    EmailAddress.objects.bulk_create([
        EmailAddress(user_id=u.id, email=u.email, verified=True, primary=True)
        for u in User.objects.exclude(id__in=have)
    ])
```

`dependencies` must name both `("accounts", "0002_user_display_name_user_photo")` and
`("account", "__first__")`. The reverse is `migrations.RunPython.noop` — un-verifying people is not
a rollback anyone wants.

**Done when:** on a copy of the prod database, `EmailAddress.objects.filter(verified=False).count()`
is 0, `User.objects.count()` equals `EmailAddress.objects.count()`, and a login still succeeds.
Restore a backup into a scratch stack and run it there first (`docs/DEPLOY.md` §10) — this
migration touches the table that gates every login.

### Step 4 — Point the confirmation link at the SPA

1. `ACCOUNT_ADAPTER = "apps.accounts.adapter.AccountAdapter"`, overriding
   `get_email_confirmation_url(request, emailconfirmation)`
   (`allauth/account/adapter.py:687`) to return `f"{FRONTEND_URL}/confirm-email/{emailconfirmation.key}"`.
   `FRONTEND_URL` comes from env — and gets a line in the compose allowlist (§2.5).
2. Fix the Site row anyway (`example.com` → `REDACTED-PROD-DOMAIN`), via a data migration, so nothing
   else that reaches for `get_current_site` quietly emits the wrong host.
3. `ACCOUNT_DEFAULT_HTTP_PROTOCOL = "https"`.
4. Override `templates/account/email/email_confirmation_*` — the app's copy is Russian, and the
   allauth defaults are English boilerplate that names a Site. The link comes from the adapter, so
   the template only carries the wording.

**Done when:** with the console backend in dev, registering prints a mail whose link is
`https://REDACTED-PROD-DOMAIN/confirm-email/<key>` and contains no `example.com`.

### Step 5 — Flip verification on

`ACCOUNT_EMAIL_VERIFICATION = "mandatory"`, plus `ACCOUNT_EMAIL_CONFIRMATION_EXPIRE_DAYS` and
`ACCOUNT_EMAIL_SUBJECT_PREFIX`. Resolve the §2.4 decision in the same commit.

**Done when:** an unverified account gets 400 «E-mail is not verified.» on login, a verified one
gets cookies, and `POST /api/auth/registration/verify-email/ {"key": ...}` flips the row.

### Step 6 — The frontend: three states that do not exist yet

- **«Проверьте почту»** after registration — `AuthPage` must stop expecting a session (§2.2), and
  `frontend/src/api/auth.ts` needs a response type that is a union, not `Jwt`.
- **Resend** — `POST /api/auth/registration/resend-email/ {"email"}`. Rate-limited server-side
  (allauth's own cooldown plus a DRF scope), with the button disabled meanwhile.
- **`/confirm-email/:key`** — a new route in `frontend/src/app/routes.tsx` (next to
  `/invite/:token`, which is the closest analog: unauthenticated, token in the path, three
  outcomes). It POSTs the key, then sends the person to `/login`.
- **The invite round trip.** `InvitePage` sends a logged-out visitor to
  `/register?next=/invite/<token>` and relies on `AuthPage.safeNext` to bring them back. An inbox
  now sits in the middle of that and `?next=` does not survive it. Either carry the target through
  the confirmation URL and re-validate it with the same `safeNext` guard on the way out, or accept
  that the invitee lands on `/trips` and must re-open the original link — **decide it, and write
  the decision down**, because silently losing an invitation is exactly the bug `AuthPage` already
  has a comment about not re-introducing.
- Unverified-login 400 must render as a readable state with a resend affordance, not the generic
  «Что-то пошло не так».

### Step 7 — Password reset, in the same pass

It needs the same sender, it is already half-wired, and it is the live defect from §0.1.

**And it is needed sooner than "when the app goes public", for a reason nothing in the code says
out loud.** The product does have a password recovery today, and it is deliberate: the profile's
«Сменить пароль» asks for no old password, because *being signed in is the proof*
(`OLD_PASSWORD_FIELD_ENABLED` is left at its False default, so dj-rest-auth pops the field —
pinned by `test_password_change_needs_no_old_password`). The person locked out of a second browser
fixes it from the one that still holds the cookie. `ProfilePage.tsx` says so in its header, and
`test_password_change_keeps_other_devices_signed_in` proves the half that makes it «я забыл свой»
rather than «у меня кто-то чужой».

**That path has a shelf life of `REFRESH_TOKEN_LIFETIME` — 7 days** (`SIMPLE_JWT`,
`config/settings/base.py`). It is renewed on every visit, so it holds for as long as the group is
actively using the app, and expires everywhere at once about a week after they stop. Which is
precisely when someone comes back to settle up: they arrive not as "locked out of the second
browser" but as "locked out of all of them", and for that state there is nothing at all except the
author and the Django admin. Between the end of a trip and the settling-up is exactly the window
this step covers.

- Custom `PASSWORD_RESET_SERIALIZER` overriding `get_email_options()`
  (`dj_rest_auth/serializers.py:235`) to pass a `url_generator` that returns
  `f"{FRONTEND_URL}/reset-password/{uid}/{token}"`. This replaces the broken
  `reverse('password_reset_confirm')` and is the actual fix for the 500 — an `EMAIL_BACKEND` is
  not.
- SPA route `/reset-password/:uid/:token` → `POST /api/auth/password/reset/confirm/`.
- «Забыли пароль?» on the login screen. `ProfilePage.tsx` carries a comment explaining that the
  authenticated password-change flow exists *because* there is no reset — update it when this
  lands, and keep «выйти на всех устройствах» (`RevokeAllSessionsView`) distinct from it.

### Step 8 — Throttles

A working sender turns two open endpoints into mail amplifiers aimed at **third-party** addresses.

- Give `password/reset/` and `registration/resend-email/` their own tight scopes — they currently
  inherit `dj_rest_auth: 30/min` and the library default. Per-IP **and** per-address.
- Drop `"register"` from `20/hour`; with verification in place it can be much lower.
- Remember `CACHES` is `LocMemCache` and gunicorn multiplies every rate by the worker count
  (`config/settings/base.py:240`). The comment there already names Redis as the fix; a mail
  amplifier is a better reason for it than throttle tidiness.

### Step 9 — Tests

- Backend: update the two register/login tests from §2.2; add unverified-login-refused,
  verify-email-then-login, resend, the reset happy path, and — the one that would have caught the
  lockout — **a test that runs the grandfather migration and asserts a pre-existing account can
  still log in after the flip** (`django_test_migrations` or a hand-rolled fixture).
- Frontend: MSW handlers in `frontend/src/test/handlers.ts` for the new endpoints, `AuthPage` tests
  for the «проверьте почту» state, a `routes.tsx` test for `/confirm-email/:key`.
- Run the purity gate too — `domain/` must stay Django-free and none of this belongs in it.

### Step 10 — Deploy and verify on the box

Follow `docs/DEPLOY.md` for the update procedure. Then, in order:

1. Register a **throwaway address on a real provider** (not your own domain) and confirm it
   end to end on a phone.
2. Confirm an existing account still logs in (the §2.1 check, in production this time).
3. Reset that throwaway account's password end to end.
4. Check the reset endpoint no longer 500s on a known address.
5. Watch DMARC reports for a week before tightening `p=none`.

---

## 4. What not to do

- **Do not flip `ACCOUNT_EMAIL_VERIFICATION` before Step 3.** It is one line and it signs everyone
  out.
- **Do not do any of this while anyone is travelling.** It is the whole authentication path, and a
  registration flow that breaks abroad has no workaround.
- **Do not test deliverability by clicking your own link.** Send to a Gmail and read the
  `Authentication-Results` header. "It arrived" is not the same as "it arrives for everyone".
- **Do not leave `SITE_ID` on `example.com`** and paper over it in a template. Anything else that
  reaches for the current site will emit the wrong host next.
- **Do not add `EMAIL_*` to `.env` alone** and assume prod picked it up (§2.5).

---

## 5. The stopgap, if this is never done

The live defect is §0.1: a 500 that is also an enumeration oracle, on an endpoint with no UI.

**An `EMAIL_BACKEND` line does not fix it** — `NoReverseMatch` fires before any sending is
attempted. The honest one-line fix is to stop routing an endpoint that cannot work: shadow
`password/reset/` and `password/reset/confirm/` in `apps/accounts/urls.py` with a view that
returns 404, declared **before** `path("", include("dj_rest_auth.urls"))` — the same
optional-slash `re_path(r"^…/?$")` form the throttled overrides already use, and for the same
reason (a no-slash request must not fall through to the library view).

Cost: ~15 minutes including a test that both forms 404. It removes the oracle and the 500s, and it
touches no path anyone logs in through. Step 7 reverts it.

---

## 6. Scope

| Piece | Estimate |
|---|---|
| Sender + DNS + proving a send from the container (Steps 1–2) | 1–2h, plus DNS propagation |
| Grandfather migration, rehearsed on a restored backup (Step 3) | 2h |
| Adapter, Site, templates, the flip (Steps 4–5) | 2h |
| Frontend: three states, two routes, the invite round trip (Step 6) | ~1 day — the largest piece |
| Password reset end to end (Step 7) | 3h |
| Throttles (Step 8) | 1h |
| Tests (Step 9) | 3h |
| Deploy + verification on the box (Step 10) | 1h |

**Realistically 2–3 focused evenings**, and the frontend is more than half of it. Option A (§1.2)
is one evening and buys most of the safety, if the app is still private.
