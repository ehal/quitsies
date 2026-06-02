# Deployment & public access

How to make the locally-running stack reachable from outside `localhost` — for friends and
phone testing now, and for a real always-on deploy later.

The stack is fully dockerized (`docker-compose.yml`): `db` (Postgres 16) + `web` (Django/gunicorn
on `:8000`) + `frontend` (nginx serving the built SPA on `:80`, published to host `:5173`, and
reverse-proxying `/api/*` to `web`). Because nginx serves the SPA **and** proxies the API, the
browser sees a **single origin** — the httpOnly cookie-JWT stays first-party and CORS is not in
play. Expose **port 5173**, never 8000.

---

## Option A — Tunnel from the laptop (current setup)

Quickest way to a public HTTPS URL with no server. The laptop must stay on and online; both the
Docker stack and the tunnel agent must be running. Good for "send friends a link to look at it",
not for 24/7 availability.

### Active configuration (ngrok, free static domain)

- **Permanent URL:** `https://REDACTED-NGROK-DOMAIN` (reserved to the account;
  always the same address — restarting the agent yields the same URL).
- ngrok agent must be **≥ 3.20** (account minimum). If `winget` installed an old build, run
  `ngrok update`. Authtoken is already saved in `~/AppData/Local/ngrok/ngrok.yml`.
- The reserved domain is on the **`.ngrok-free.dev`** TLD (current ngrok free domains), not `.app`.

`.env` must allow the tunnel host or Django rejects requests (400 `DisallowedHost` /
403 CSRF "Origin checking failed"). Already configured:

```
DEBUG=False               # REQUIRED over a PUBLIC tunnel (CONFIG-INFRA-5): with DEBUG=True a 500
                          # leaks the full traceback, settings (incl. SECRET_KEY) and SQL to anyone
                          # who hits the URL. config.settings.dev now REFUSES to start with DEBUG=True
                          # while a tunnel host (ngrok/cloudflare) is in ALLOWED_HOSTS — fail fast.
ALLOWED_HOSTS=localhost,127.0.0.1,.trycloudflare.com,.ngrok-free.app,.ngrok-free.dev
CSRF_TRUSTED_ORIGINS=http://localhost:5173,https://*.trycloudflare.com,https://*.ngrok-free.app,https://*.ngrok-free.dev
JWT_COOKIE_SECURE=False   # fine over the tunnel: https to the browser, http to nginx; a
                          # non-Secure SameSite=Lax cookie is still stored and sent over https
```

> Even better than `DEBUG=False` on the dev stack: run the tunnel against the prod overlay
> (`docker-compose.prod.yml` + `config.settings.prod`, which hard-codes `DEBUG=False`) once Option B's
> overlay is built. For now, `DEBUG=False` in this `.env` is the required minimum for a public URL.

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
ngrok service install     # registers the Windows service from the config above (auto-start on boot)
ngrok service start
Get-Service ngrok         # expect Running
```

Manage later (also elevated): `ngrok service stop` / `start` / `ngrok service uninstall`.

Also set Docker Desktop → Settings → General → **Start Docker Desktop when you sign in** so the
stack returns after a reboot (containers already use `restart: unless-stopped`).

### Gotchas

- Free ngrok = **one simultaneous agent session** — you can't run a manual `ngrok http` and the
  service at the same time. Stop one before starting the other (`Get-Process ngrok | Stop-Process`).
- Friends see a one-time ngrok **interstitial warning page** — they click "Visit Site".
- Crypto-wallet extensions (OKX, MetaMask) may warn on the domain — false positive: `*.ngrok-free.*`
  and other shared tunnel hosts are flagged wholesale by anti-phishing lists. Unrelated to the app.
- Each friend registers their own account (separate per-instance DB).

### Ceiling

Even as a service this is still the laptop: it must be on and online (the service won't wake a
sleeping/off machine). For true always-on, use Option B.

---

## Option B — VPS deploy (always-on, laptop can be off)

The genuinely stable path. Same `docker compose`, on a cheap server, behind a real domain with
auto-renewing HTTPS. The project's `prod.py` settings are built for this (DEBUG off, secure
cookies, HSTS, `SECURE_PROXY_SSL_HEADER`, env-driven `ALLOWED_HOSTS`).

### What you need

| Component | Pick | Cost |
|---|---|---|
| VPS | Hetzner CX22 (2 vCPU / 4 GB, Ubuntu 24.04). Alt: Timeweb/Selectel (RU cards), DigitalOcean, Vultr | ~€4/mo |
| Domain | required for HTTPS. Cloudflare Registrar / Namecheap (`.com` ~$10/yr), **or** free `name.duckdns.org` | $0–10/yr |

### Code work still required (NOT yet done — do via GSD before first deploy)

The current compose is local-only; a prod overlay is needed:

1. **`docker-compose.prod.yml`** — add a **Caddy** reverse-proxy service (automatic Let's Encrypt
   certs, ports 80/443) in front of `frontend`; override `web` env to `config.settings.prod`.
2. **`frontend/nginx.conf` tweak** — today nginx hard-sets `X-Forwarded-Proto: $scheme`. Behind
   Caddy that `$scheme` is `http`, so Django (with `SECURE_SSL_REDIRECT`) would redirect-loop. nginx
   must instead **trust and forward Caddy's `X-Forwarded-Proto`**. This is the one subtle change.
3. **`.env.prod.example`** — documented prod env template (see below).

### Production `.env` (key differences from local)

```
DJANGO_SETTINGS_MODULE=config.settings.prod
DEBUG=False
SECRET_KEY=<fresh long random>
ALLOWED_HOSTS=trips.yourdomain.com
CSRF_TRUSTED_ORIGINS=https://trips.yourdomain.com
JWT_COOKIE_SECURE=True
POSTGRES_PASSWORD=<strong password>
DATABASE_URL=postgres://tbp:<password>@db:5432/tbp
```

### One-time server setup

```bash
ssh root@<IP>
curl -fsSL https://get.docker.com | sh          # Docker + compose plugin
ufw allow OpenSSH; ufw allow 80; ufw allow 443; ufw enable
```

### Ship the code

The repo is intentionally **local-only with no git remote** (and stays that way — do not add a
remote / push). Copy the working tree with rsync (skip `node_modules`, `.git`, the dev sqlite):

```bash
rsync -av --exclude node_modules --exclude .git --exclude db.sqlite3 \
  /path/to/trip-budget-planner/ root@<IP>:/opt/tbp/
```

(No rsync on Windows → use `scp -r` or run rsync from WSL.)

### DNS

`A` record `trips.yourdomain.com → <IP>`. On DuckDNS, point it via the DuckDNS token. On Cloudflare,
keep the record **DNS-only (grey cloud)** so Caddy's Let's Encrypt HTTP-01 challenge isn't
intercepted by the proxy.

### Bring it up

```bash
cd /opt/tbp
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
docker compose exec web python manage.py migrate
docker compose exec web python manage.py createsuperuser   # optional
```

Result: `https://trips.yourdomain.com` running 24/7, certificate auto-renewing, laptop-independent.

---

## Status

- **Now:** Option A (ngrok), reserved domain `REDACTED-NGROK-DOMAIN`. Decide
  manual-run vs Windows service.
- **Later:** Option B (VPS). Domain + provider undecided; the prod overlay (Caddy + nginx tweak +
  `.env.prod.example`) is not yet built — implement via GSD when ready to deploy.
