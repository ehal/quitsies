# Deployment & public access

How to make the stack reachable from outside `localhost` — a tunnel from the laptop for quick
sharing (Option A), and a real always-on deploy the laptop can be shut down on (Option B).

The stack is dockerized (`docker-compose.yml`): `db` (Postgres 16) + `web` (Django/gunicorn on
`:8000`) + `frontend` (nginx serving the built SPA on `:80` and reverse-proxying `/api/*` to
`web`). Because nginx serves the SPA **and** proxies the API, the browser sees a **single
origin** — the httpOnly cookie-JWT stays first-party and CORS is not in play. The production
overlay (`docker-compose.prod.yml`) adds `caddy` in front for TLS and unpublishes everything
else, so **only 80/443 are reachable**.

```
                    ┌────────── the only published ports ──────────┐
browser ── https ──▶ caddy :443  ──▶  frontend :80 (nginx)  ──▶  web :8000 (gunicorn)  ──▶  db
                     ↑ TLS + ACME       ↑ SPA + /api proxy          ↑ Django/DRF
                     sets                forwards
                     X-Forwarded-Proto:  it verbatim
                     https               (the `map` block)
```

---

## Option A — Tunnel from the laptop

Quickest way to a public HTTPS URL with no server. The laptop must stay on and online; both the
Docker stack and the tunnel agent must be running. Good for "send a friend a link to look at
it", not for 24/7 availability.

### Active configuration (ngrok, free static domain)

- **Permanent URL:** `https://REDACTED-NGROK-DOMAIN` (reserved to the
  account; restarting the agent yields the same URL).
- ngrok agent must be **≥ 3.20** (account minimum). If `winget` installed an old build, run
  `ngrok update`. Authtoken is saved in `~/AppData/Local/ngrok/ngrok.yml`.
- The reserved domain is on the **`.ngrok-free.dev`** TLD, not `.app`.

`.env` must allow the tunnel host or Django rejects requests (400 `DisallowedHost` / 403 CSRF
"Origin checking failed"):

```
DEBUG=False               # REQUIRED over a PUBLIC tunnel (CONFIG-INFRA-5): with DEBUG=True a 500
                          # leaks the full traceback, settings (incl. SECRET_KEY) and SQL to anyone
                          # who hits the URL. config.settings.dev REFUSES to start with DEBUG=True
                          # while a tunnel host is in ALLOWED_HOSTS — fail fast.
ALLOWED_HOSTS=localhost,127.0.0.1,.trycloudflare.com,.ngrok-free.app,.ngrok-free.dev
CSRF_TRUSTED_ORIGINS=http://localhost:5173,https://*.trycloudflare.com,https://*.ngrok-free.app,https://*.ngrok-free.dev
JWT_COOKIE_SECURE=False   # fine over the tunnel: https to the browser, http to nginx; a
                          # non-Secure SameSite=Lax cookie is still stored and sent over https
```

> ⚠️ **Verify this before trusting it.** An earlier revision of this document claimed the local
> `.env` was already configured with `DEBUG=False`; it was not. `DEBUG=True` together with those
> `ALLOWED_HOSTS` entries makes `config.settings.dev` raise `ImproperlyConfigured` at settings
> import — under Docker that means gunicorn never starts and `restart: unless-stopped` turns it
> into a silent crash-loop while nginx happily serves the SPA and 502s every `/api` call. Check
> the actual file, not this paragraph.

After editing `.env`, recreate the web container so it picks up the new values:

```powershell
docker compose up -d --force-recreate web
```

### Run it (manual, terminal stays open)

```powershell
docker compose up -d                                                   # stack on :5173
ngrok http --url=https://REDACTED-NGROK-DOMAIN 5173 # tunnel
```

### Run it as a Windows service (survives reboot, no terminal)

The tunnel is defined in `~/AppData/Local/ngrok/ngrok.yml`:

```yaml
version: "2"
authtoken: <token>
tunnels:
  tbp:
    proto: http
    addr: 5173
    domain: REDACTED-NGROK-DOMAIN
```

In an **elevated** PowerShell (Run as Administrator):

```powershell
ngrok service install     # registers the Windows service (auto-start on boot)
ngrok service start
Get-Service ngrok         # expect Running
```

Manage later (also elevated): `ngrok service stop` / `start` / `ngrok service uninstall`. Also
set Docker Desktop → Settings → General → **Start Docker Desktop when you sign in**.

### Gotchas

- Free ngrok = **one simultaneous agent session** — you cannot run a manual `ngrok http` and the
  service at the same time (`Get-Process ngrok | Stop-Process`).
- Visitors see a one-time ngrok **interstitial warning page** — they click "Visit Site".
- Crypto-wallet extensions (OKX, MetaMask) may warn on the domain — false positive: `*.ngrok-free.*`
  is flagged wholesale by anti-phishing lists. Unrelated to the app.

### Ceiling

Even as a service this is still the laptop: it must be on and online. For true always-on, use
Option B.

---

## Option B — VPS deploy (always-on, laptop can be off)

**Status: implemented.** `docker-compose.prod.yml`, `Caddyfile` and `.env.prod.example` are in
the repo, and the `X-Forwarded-Proto` fix that used to break this topology is applied in
`frontend/nginx.conf`.

### 0. What you need

| Component | Pick | Cost |
|---|---|---|
| VPS | **any 2 vCPU / 4 GB box, Ubuntu 24.04.** Hetzner CAX (Arm) or CX/CPX (x86), Falkenstein or Helsinki. Alternatives: netcup VPS 500 G12, Timeweb Cloud Amsterdam (Russian cards), Vultr Warsaw (crypto top-up) | ~€4–8/mo |
| Domain | required for HTTPS. Cloudflare Registrar (`.com` ~$10/yr) | ~$10/yr |
| Object storage | Cloudflare R2 bucket + an API token scoped to it (Object Read & Write) — required by §9 | free tier |

**4 GB is the floor, not a luxury.** Steady state is ~1.0–1.2 GB, but the frontend image builds
**in the container** (`npm ci` + `vite build`), which peaks at ~0.8–1.5 GB. On a 2 GB box, add
swap or the build gets OOM-killed.

**Do not pin a SKU.** Hetzner's plan names and per-location availability both change; the exact
model matters far less than the 4 GB. If the plan you wanted is sold out, try another datacenter
before trying another plan — availability is per-location.

**Arm (Hetzner CAX) is fine when you can get one** — but do not count on that. Observed
2026-08-20: Hetzner's whole *cost-optimized* line (CX23/33/43/53 **and** CAX11/21/31/41) was sold
out simultaneously, which is structural rather than bad luck — that line runs on older hardware
generations, and Hetzner says so on the page: "the number of available servers is limited". The
*regular-performance* CPX line was fully available at the same moment, at roughly 3x the price.
Plan for the CPX price and treat a cost-optimized box as a lucky find.

The Arm compatibility itself was verified 2026-08-20, so if you do get a CAX, this is not an
assumption:

* all seven images the stack pulls publish `linux/arm64` — `python:3.13-slim`, `node:22-slim`,
  `nginx:1.27-alpine`, `postgres:16.15`, `caddy:2-alpine`,
  `prodrigestivill/postgres-backup-local:16-alpine`, `offen/docker-volume-backup:v2`;
* the frontend's native build binaries are in `package-lock.json` for the right libc —
  `@rolldown/binding-linux-arm64-gnu` and `lightningcss-linux-arm64-gnu` (`node:22-slim` is
  Debian/glibc, so the `-gnu` variant is the one that matters, not `-musl`);
* both compiled Python dependencies ship `cp313` `manylinux_2_28_aarch64` wheels
  (`psycopg-binary`, `Pillow`), so `pip install` does not need a compiler — which is just as well,
  since the image installs `libpq5` but no build toolchain.

Two consequences if you go Arm:

* **the image must be built ON the server** (which is what §5 does anyway). An image built on an
  x86 laptop will not run on an Arm box; if you ever need to build elsewhere, it is
  `docker buildx build --platform linux/arm64`.
* a missing wheel would fail the build **loudly, in about three minutes**, not silently at
  runtime — so if something has regressed since the check above, you find out immediately.

> ✅ **Verified locally on 2026-08-19** (Docker Desktop, prod overlay against `localhost`, where
> Caddy issues an internal-CA certificate instead of going to Let's Encrypt). Both images build;
> migrations apply to an empty Postgres; register → trip setup → expense → balances returns the
> correct single €50.00 transfer; a 7.6 MB receipt uploads, is re-encoded and served; the ledger
> and the receipt both survive `down` + `up`; only Caddy publishes ports; HSTS is emitted, which
> proves the `X-Forwarded-Proto` chain end to end; and nginx both starts without its upstream and
> picks up a recreated `web` container's new IP without being restarted.
>
> **Not covered by that run — the two things only a real deploy exercises:** ACME/Let's Encrypt
> certificate issuance against a public domain (localhost uses Caddy's internal CA), and anything
> DNS-related. Budget time for those on the day.

### 1. Server setup (one time)

```bash
ssh root@<IP>
curl -fsSL https://get.docker.com | sh          # Docker + compose plugin

# Firewall. NOTE: this does NOT govern Docker-published ports — Docker inserts its own DNAT
# rules ahead of ufw's INPUT chain. It is the prod overlay's `ports: !reset []` that keeps
# :8000 and :5173 off the public interface, not ufw.
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable

# Unattended security updates + a swapfile for the in-container frontend build.
apt-get install -y unattended-upgrades && dpkg-reconfigure -plow unattended-upgrades
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# SSH hardening: key-only.
sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sed -i 's/^#*PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
systemctl restart ssh
```

### 2. DNS

One `A` record per name in the Caddyfile, all pointing at `<IP>`: `app.yourdomain.com`
(`TBP_DOMAIN`, the only origin the app is ever served from) plus every name in
`TBP_REDIRECT_FROM` — normally the apex and `www`. Caddy answers the redirects itself, so the
redirect names never reach Django and must NOT be added to `ALLOWED_HOSTS`.

On Cloudflare keep **every** one of those records **DNS-only (grey cloud)**: an orange-clouded
record is proxied, and the proxy intercepts Caddy's Let's Encrypt HTTP-01 challenge. Miss one and
that hostname is the one that fails.

Let them propagate *before* starting Caddy — Let's Encrypt rate-limits 5 failed validations per
hostname per hour, so a premature first attempt can lock you out for an hour.

### 3. Ship the code

The repo is intentionally **local-only with no git remote** (and stays that way — do not add a
remote / push). Copy the working tree, **excluding `.env`**:

```bash
rsync -av --exclude node_modules --exclude .git --exclude .env \
      --exclude 'db.sqlite3' --exclude frontend/dist \
      /path/to/trip-budget-planner/ root@<IP>:/opt/tbp/
```

`--exclude .env` is load-bearing: the local `.env` is a dev/tunnel file and will crash-loop the
web container on the server (see the Option A warning above). No rsync on Windows → use
`scp -r` or run rsync from WSL.

### 4. Production `.env` — created **on the server**

```bash
ssh root@<IP>
cd /opt/tbp
cp .env.prod.example .env
python3 -c "import secrets; print(secrets.token_urlsafe(64))"   # -> SECRET_KEY
nano .env        # fill SECRET_KEY, the domain in 4 places, POSTGRES_PASSWORD + DATABASE_URL
```

Read the comments in `.env.prod.example` — particularly `SECURE_HSTS_SECONDS=300` for the first
boot and `GUNICORN_WORKERS=1` (which makes the auth throttle rates mean what they say, because
the throttle cache is per-process).

### 5. Bring it up

```bash
cd /opt/tbp

# Preflight. The compose file guards every required variable with `${VAR:?...}`, but that fires
# only on an EMPTY value -- a template placeholder is not empty. `TBP_DOMAIN=app.example.com`
# therefore sails straight through, and Caddy asks Let's Encrypt for a certificate on
# example.com: 5 failed validations per hostname per hour, and you cannot take them back.
# No output = nothing left to fill in.
grep -nE 'example\.com|<accountid>|CHANGE-ME' .env \
  && echo '^^^ FILL THESE IN FIRST - do not start Caddy on a placeholder domain'

docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

`docker/entrypoint.sh` already runs `migrate` and `collectstatic` on start — do **not** run
`migrate` by hand afterwards.

### 6. Verify before you rely on it

```bash
# 1. Every container up, web + frontend HEALTHY (not just "running").
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps

# 2. The probe answers through the whole chain.
curl -fsS https://app.yourdomain.com/api/healthz/        # -> {"status":"ok","database":"ok"}

# 3. HTTPS redirect works and does NOT loop (this is the fix that used to be missing).
curl -sSI http://app.yourdomain.com/api/healthz/ | head -1     # -> 308 from Caddy
curl -sS -o /dev/null -w '%{num_redirects} %{http_code}\n' -L \
     https://app.yourdomain.com/api/schema/                    # -> "0 200", never a redirect chain

# 4. HSTS is actually emitted (it is gated on request.is_secure(), so this proves the
#    X-Forwarded-Proto chain end to end).
curl -sSI https://app.yourdomain.com/api/healthz/ | grep -i strict-transport

# 5. The front door actually opens: every name in TBP_REDIRECT_FROM must 301 to the app host,
#    over HTTPS (so each of them got its own certificate) and preserving the path.
for host in yourdomain.com www.yourdomain.com; do
  curl -sSI "https://$host/trips" | grep -iE '^(HTTP|location)'   # -> 301 + app.yourdomain.com/trips
done
```

Then register an account in a browser, create a trip, add an expense, and check balances.
**Only after that** raise `SECURE_HSTS_SECONDS` to `31536000` in `.env` and
`docker compose ... up -d web`.

### 7. Day-to-day operations

```bash
cd /opt/tbp
COMPOSE="docker compose -f docker-compose.yml -f docker-compose.prod.yml"

$COMPOSE logs -f web             # request + error logs (both now actually exist)
$COMPOSE ps                      # health status
$COMPOSE exec web python manage.py shell     # break-glass data access — see below
$COMPOSE up -d --build           # redeploy after an rsync
```

**Rollback.** The image is built on the server, so a failed `npm ci` can leave you with nothing
to fall back to. Tag the current images before every rebuild:

```bash
docker image tag tbp-web:latest tbp-web:prev && docker image tag tbp-frontend:latest tbp-frontend:prev
```

**`/admin/` is deliberately NOT proxied.** `frontend/nginx.conf` proxies only `/api/`, so the
Django admin is unreachable from the internet — one less brute-forceable login on a public
domain. `createsuperuser` is therefore not useful; use `manage.py shell` over SSH for any manual
data work.

### 8. Adding another person to a trip

Use the app: **Настройки поездки → создайте приглашение** (`/trips/<id>/members`). It mints a
single-use link bound to one participant; whoever opens it registers and lands already resolved
to their own row, so their personal balance renders immediately.

The link is shown **exactly once**, in the response that creates it — the server stores only its
SHA-256, so there is nothing to show again. Lose it and mint a new one. Links expire after 14
days and can be revoked (an audited soft-delete, like every other removal here).

The old shell workaround (`Membership.objects.create(...)`) is no longer needed and should not be
used: it skips the consent step and leaves the new member unlinked to any participant.

Note that `role` is stored but never enforced — every member can soft-delete or restore anything
in the trip.

### 9. Backups

Two services in the prod overlay, split on purpose — *"the dump ran"* and *"the dump left the
machine"* are different failures, and one service would hide the second behind the first.

| | `db-backup` | `offsite-backup` |
|---|---|---|
| image | `prodrigestivill/postgres-backup-local:16-alpine` | `offen/docker-volume-backup:v2` |
| does | `pg_dump` → `pgdumps` volume | archives `pgdumps` + `media`, GPG-encrypts, PUTs to R2 |
| when | `BACKUP_SCHEDULE` (default `@daily`, in `BACKUP_TZ`) + once on start | `OFFSITE_CRON` (default 03:15) |
| keeps | 7 daily / 4 weekly / 6 monthly | `OFFSITE_RETENTION_DAYS` (default 30) |

**Why a logical dump and not a copy of `pgdata`.** A file-level copy of a live data directory is
a torn snapshot that may not restore at all — and you find that out on the day you need it.
`pg_dump` takes a transactionally consistent view while the server keeps serving. Nothing should
ever archive `pgdata` while Postgres is running.

**Why the media is in there too.** A database restored without its receipt files is a
half-restore that *looks* complete: the ledger reconciles perfectly and every receipt is a broken
image. The two must be backed up and restored together.

**Encryption is not optional.** `BACKUP_GPG_PASSPHRASE` is required — the compose file refuses to
start rather than upload the whole ledger, plus every receipt photo, in the clear to a third
party. **Keep the passphrase somewhere that is not this server**; a passphrase whose only copy is
on the machine you are backing up protects you from nothing.

Cloudflare R2 setup: create the bucket first (nothing here creates it), then issue an API token
scoped to that single bucket with Object Read & Write. `R2_ENDPOINT` is the **host only**, no
scheme; `R2_REGION` is the literal `auto`.

```bash
$COMPOSE logs db-backup offsite-backup      # both are quiet when healthy
$COMPOSE exec db-backup /backup.sh          # force a dump right now
$COMPOSE exec db-backup ls -l /backups/daily
$COMPOSE run --rm offsite-backup backup     # force an archive + upload right now
```

Set `BACKUP_HEARTBEAT_URL` / `GC_HEARTBEAT_URL` (healthchecks.io, Better Stack heartbeats). A
scheduled job that **quietly stops running** is the normal failure mode — the logs look fine
because there are none — and a dead-man's switch is the only thing that makes that loud.

### 10. Restore rehearsal

> A backup nobody has restored is a hypothesis.

```bash
docker/restore-rehearsal.sh          # exits 0 and prints one PASS line
```

It restores the latest dump into a **throwaway** database on the same instance, checks it five
ways, and drops it again — the live database is only ever read, and an EXIT trap removes the
scratch copy even when a step fails.

1. `gzip -t` the archive — a truncated dump (disk full mid-write) looks like a good file.
2. Load it with `ON_ERROR_STOP` — a dump that half-applies is worse than none, because it looks
   restored.
3. `migrate --check` against the restored DB — catches a dump older than the current schema.
4. Recompute **who owes whom** on both databases and diff. For this product that is the strongest
   available proof the restore is faithful; "the tables are there" is not.
5. Every active receipt row still has its file — the other half of a restore.

**Run it once before departure and monthly after.** It found a real defect the first time it ran:
the backup image's `pg_dump` 16.10 emits the `\restrict` meta-command (added in the August-2025
security releases) and the older `psql` in the server image answered `invalid command \restrict`
and aborted. Every dump taken until then was unrestorable by that path, and nothing else would
have said so. The script now restores with the client that *wrote* the dump, which is
version-skew-proof by construction.

To rehearse the whole pipeline — including the encrypted upload — without touching Cloudflare,
`docker-compose.backup-test.yml` substitutes a local MinIO for R2:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
               -f docker-compose.backup-test.yml up -d
```

(dev only — throwaway credentials, plain HTTP, no Caddy; see the file's header for the
decrypt-and-list check that proves the archive is real.)

### 11. Monitoring

**Uptime (Better Stack / UptimeRobot / healthchecks.io).**

| | |
|---|---|
| URL | `https://<domain>/api/healthz/` |
| expect | HTTP 200 **and** the body containing `"database":"ok"` |
| interval | 3 min, alert after 2 consecutive failures |
| channels | email + Telegram |

The keyword check is the point: a status-code-only monitor goes green on an nginx error page
served while Django is down. `/api/healthz/` is the only unauthenticated route and returns no
counts, version or settings, so publishing it to a monitor leaks nothing. Its exact body is
pinned by a test — if you ever extend it, that test failing is the review gate.

**Errors (Sentry).** Set `SENTRY_DSN` and every unhandled 500 and every ERROR log record becomes
an issue. Leave it empty and nothing happens at all: no import, no socket, no thread.

Two things are hard-coded in `config/observability.py` and cannot be overridden by env: PII is
never sent, and request **bodies** are never captured. The second is load-bearing — invitation
tokens travel in POST bodies precisely so they stay out of access logs, and Sentry's default body
capture would ship them to a third party on any 500 during an accept.

One quota caveat: sentry-sdk turns ERROR log records into events, so a flapping database emits
one event per healthcheck per worker. On a free-tier project that is how you burn a month's quota
in an afternoon.

**Idempotency-key GC.** The `gc` service sweeps `IdempotencyKey` rows older than
`GC_RETENTION_DAYS` (default 30) every `GC_INTERVAL_SECONDS` (default daily). They are pure
double-submit bookkeeping with no user-facing value after the dedupe window, and nothing pruned
them before. Deliberately a loop in the app image rather than a scheduler container: ofelia would
be the compose-native answer but needs the docker socket, and exec access to the daemon is
root-equivalent on the host — too much authority for a job that deletes bookkeeping rows.

```bash
$COMPOSE logs gc                                                  # one line per sweep
$COMPOSE run --rm --entrypoint sh gc -c \
  'python manage.py cleanup_idempotency_keys --dry-run'           # preview, deletes nothing
```

### Heartbeats — wired 2026-08-25, and what each one does and does NOT catch

Three healthchecks.io checks, all alerting by e-mail. The ping URLs are capability URLs (anyone
holding one can ping it), so they live in `/opt/tbp/.env` and are deliberately NOT written down
here -- read them off the server, or off the healthchecks dashboard.

| check | fed by | period / grace | catches |
|---|---|---|---|
| `tbp-db-backup` | `BACKUP_HEARTBEAT_URL` (success) + `BACKUP_ERROR_URL` (`/fail`) | 1 day / 2 h | the nightly dump failing **and** the nightly dump silently stopping |
| `tbp-gc` | `GC_HEARTBEAT_URL` | 1 day / 3 h | the idempotency sweep dying or wedging |
| `tbp-offsite-backup` | `BACKUP_NOTIFICATION_URL` (shoutrrr `generic+…/fail`) | 365 days / 2 h | the offsite copy **failing** -- and nothing else, see below |

**Why the offsite check has a 365-day period, which looks like a mistake and is not.** The
`offen/docker-volume-backup` container runs at `NOTIFICATION_LEVEL: error`, so it notifies only
when a run FAILS -- it never sends a success ping. A check fed only by `/fail` must therefore have
no meaningful dead-man's timer, or it goes red every single day while the copy is perfectly fine.
The cost of that choice is stated plainly: **an offsite job that silently stops running is not
covered by anything.** What *is* covered is the whole box going down, because then `tbp-db-backup`
falls silent too. Closing the remaining hole means either flipping the container to
`NOTIFICATION_LEVEL: info` (and losing the ability to tell success from failure, since both would
ping the same URL) or pinging from outside the container -- neither is worth doing blind.

Proven on 2026-08-25, not assumed: recreating `db-backup` fired the post-backup webhook and the
log shows `OK` from hc-ping; the `gc` sweep's silent `urlopen` ping landed too (both checks went
green within seconds); and a deliberate `POST …/fail` turned `tbp-offsite-backup` red and sent the
alert mail, after which a success ping cleared it. An alarm nobody has ever seen fire is not an
alarm.

### Still missing (do these before a trip you actually depend on)

- **Sentry is not wired.** `SENTRY_DSN` is still empty, so an unhandled 500 reaches nobody -- it
  exists only in the container log until that log rotates away. Needs a Sentry account; mind the
  quota caveat in §11 (a flapping database emits one event per healthcheck per worker).
- **Nothing actively polls `/api/healthz/`.** healthchecks.io is a *passive* heartbeat service: it
  notices jobs that stop calling it, not a web app that starts returning 502. The uptime monitor
  described at the top of §11 (Better Stack / UptimeRobot, keyword check on `"database":"ok"`) is
  still a separate signup that has not been done.
*(The R2 client-IP filter that used to sit here was applied 2026-08-25 — see below.)*

### R2 token locked to the server — done 2026-08-25

`tbp-offsite-backup` now carries a Client IP Address Filtering **include** of
`REDACTED-VPS-IP/32` (Cloudflare normalises a bare address to /32). A leaked token is useless
anywhere but the box.

The order mattered and was kept: heartbeats first. Without one, a filter that breaks takes the
backups down **silently**; with one, a broken token makes the offsite run fail, which pings
`/fail` and mails. Two checks before saving, because this is the failure mode that hides:

- **the egress IP is the one being allowed** — `curl https://api.ipify.org` from the host AND
  from inside the `offsite-backup` container, since it is the container that talks to R2. Both
  answered `REDACTED-VPS-IP`. A container behind a different egress would have been locked out by
  a filter that looks correct on the dashboard.
- **a real run after the change** — `docker compose … exec offsite-backup backup` uploaded and
  then LISTED the existing archives, so write and list both survive.

Watch this if the VPS ever changes address (a Hetzner rebuild, a floating IP, an added proxy):
the filter is now a thing that must move with it. Use `Edit` on the token, never `Roll` — rolling
mints a new secret and `.env` would still hold the old one.

---

## Status

**LIVE.** https://REDACTED-PROD-DOMAIN, on a Hetzner CX33 in Helsinki, since 2026-08-20.

All of §6 passes from outside the box: `{"status":"ok","database":"ok"}` through
Caddy -> nginx -> gunicorn, http -> https as a 308 with no loop, zero redirects on a normal API
call, HSTS emitted on Django-served paths, and the apex and `www` each 301 into the app host with
the path preserved. Three Let's Encrypt certificates live in the `caddy_data` volume -- never
`down -v`, that volume is what stops a re-issue burning the rate limit.

The backup chain is proven end to end against Cloudflare R2, not a stand-in: dump -> tar -> GPG ->
upload, then pulled back down, refused a wrong passphrase, decrypted with the right one, and the
dump inside counted 33 tables against 33 in the live database. §10 restores it into a scratch
database and passes.

Two later steps that the list above used to carry as "pending" are done, and are recorded here so
the next reader does not redo them. **`SECURE_HSTS_SECONDS` is `31536000`** (raised 2026-08-20
after real browser use, header confirmed live) -- a one-way door, already walked through. And
**§10 was re-run against real trip data**, not the empty ledger it first passed on: 2 expenses /
2 payments / 1 active settlement / 4 persons / 0 unbalanced, per-table row counts matching the
live database including the audit entries, and the R2 archive pulled back down contained both the
dumps and `media/receipts/…` -- so the media really is off-box.

Two ordering bugs were found by doing that rather than trusting the logs, both fixed
(`0861eda`, `0d1015c`): `gc` and `db-backup` each waited only on Postgres being healthy, which
happens well before `web` has migrated. `gc` merely printed a traceback at every boot;
`db-backup` silently archived an **empty** database into the daily, weekly and monthly slots at
once, and said "SQL backup created successfully" while doing it. Both now wait on
`web: service_healthy`, which answers through gunicorn and therefore means "there is a schema".

**Option A (ngrok)** remains documented above as the laptop-tethered fallback; the reserved
domain `REDACTED-NGROK-DOMAIN` still works if the VPS ever goes away
mid-trip. An installed PWA is bound to its install origin, so installing from the tunnel and
installing from `REDACTED-PROD-DOMAIN` are two different apps -- use the real domain.
