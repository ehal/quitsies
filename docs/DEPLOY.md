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
| VPS | Hetzner **CX23** (2 vCPU / 4 GB, Ubuntu 24.04), Falkenstein or Helsinki. Alternatives: netcup VPS 500 G12, Timeweb Cloud Amsterdam (Russian cards), Vultr Warsaw (crypto top-up) | ~€6/mo |
| Domain | required for HTTPS. Cloudflare Registrar (`.com` ~$10/yr) | ~$10/yr |

4 GB is the floor, not a luxury: steady state is ~1.0–1.2 GB, but the frontend image builds
**in the container** (`npm ci` + `vite build`), which peaks at ~0.8–1.5 GB. On a 2 GB box, add
swap or the build gets OOM-killed.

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

`A` record `trips.yourdomain.com → <IP>`. On Cloudflare keep the record **DNS-only (grey
cloud)** so Caddy's Let's Encrypt HTTP-01 challenge is not intercepted by the proxy. Let it
propagate *before* starting Caddy — Let's Encrypt rate-limits 5 failed validations per hostname
per hour, so a premature first attempt can lock you out for an hour.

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
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

`docker/entrypoint.sh` already runs `migrate` and `collectstatic` on start — do **not** run
`migrate` by hand afterwards.

### 6. Verify before you rely on it

```bash
# 1. Every container up, web + frontend HEALTHY (not just "running").
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps

# 2. The probe answers through the whole chain.
curl -fsS https://trips.yourdomain.com/api/healthz/        # -> {"status":"ok","database":"ok"}

# 3. HTTPS redirect works and does NOT loop (this is the fix that used to be missing).
curl -sSI http://trips.yourdomain.com/api/healthz/ | head -1     # -> 308 from Caddy
curl -sS -o /dev/null -w '%{num_redirects} %{http_code}\n' -L \
     https://trips.yourdomain.com/api/schema/                    # -> "0 200", never a redirect chain

# 4. HSTS is actually emitted (it is gated on request.is_secure(), so this proves the
#    X-Forwarded-Proto chain end to end).
curl -sSI https://trips.yourdomain.com/api/healthz/ | grep -i strict-transport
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

### 8. Adding another person to a trip (until invites ship)

There is currently **no invite endpoint and no admin route** — `Membership` is registered as a
read-only admin, so even a superuser gets 403 on the add page. Access is gated purely on
`Membership` rows, so the only way in is the shell:

```bash
$COMPOSE exec web python manage.py shell
```
```python
from django.contrib.auth import get_user_model
from apps.trips.models import Membership, Trip

user = get_user_model().objects.get(email="friend@example.com")   # they register themselves first
trip = Trip.objects.get(name="Greek Island")
Membership.objects.create(user=user, trip=trip, role="member")
```

They then see the trip at `GET /api/trips/` and can use the whole app. Note that `role` is
stored but never enforced — every member can soft-delete or restore anything in the trip.

### Still missing (do these before a trip you actually depend on)

- **Postgres + media backups.** There is no backup mechanism at all; the ledger lives only in
  the `pgdata` volume and receipts in `media`. One `docker compose down -v` or one host incident
  loses everything, and there is no data migration that could rebuild it.
- **Error tracking + uptime alerting** (Sentry / Better Stack) — the logs now exist, but nothing
  tells you to go read them.
- **`cleanup_idempotency_keys` cron** — the command exists, nothing schedules it.

---

## Status

- **Now:** Option A (ngrok), reserved domain `REDACTED-NGROK-DOMAIN`.
- **Ready to run:** Option B — prod overlay, Caddy TLS, `X-Forwarded-Proto` fix, `/api/healthz/`,
  log capping and healthchecks are all in the repo. Outstanding before it is trustworthy for a
  real trip: backups, error tracking, uptime alerting (list above).
