# Trip Budget Planner — frontend image (the responsive React SPA, surface #1).
#
# Multi-stage: a Node BUILD stage compiles the app to static assets, then a tiny nginx RUNTIME
# stage serves them. The browser talks to ONE origin: nginx serves the SPA and reverse-proxies
# `/api/*` to the Django `web` service (so the httpOnly cookie-JWT is same-origin — no CORS in
# this topology). This mirrors the Architectural Responsibility Map (static-asset serving = a
# CDN/static host; the API stays on `web`).
#
# Build context is ./frontend (see docker-compose.yml `build.context`). The FULL Docker image
# smoke (build + up + serve) is DEFERRED HUMAN-UAT — the Docker daemon is absent on the dev host
# (mirrors the Phase-4 deferred media smoke). `docker compose config` validates the wiring here.

# ── Stage 1: build the static SPA ────────────────────────────────────────────
# Node 22 LTS (RESEARCH stack: Vite 8 needs Node 20+/22+). Pin the major for reproducibility.
FROM node:22-slim AS build

WORKDIR /app

# Install deps first (layer-cached until the lockfile changes). `npm ci` is reproducible (uses
# package-lock.json exactly) — never `npm install` in an image.
COPY package.json package-lock.json ./
RUN npm ci

# Copy the rest of the frontend (src, tokens build input, configs).
COPY . .

# Regenerate the design tokens (Style Dictionary) BEFORE the bundle so vite bundles the freshly
# compiled tokens.css, then produce the production build (tsc -b && vite build → /app/dist).
RUN npm run tokens && npm run build

# ── Stage 2: serve the static assets via nginx ───────────────────────────────
# nginx:alpine is a tiny static server; it also reverse-proxies /api to the Django `web` service.
FROM nginx:1.27-alpine AS runtime

# SPA history-fallback + /api reverse-proxy config (replaces the stock default site).
COPY nginx.conf /etc/nginx/conf.d/default.conf

# The compiled SPA assets.
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

# nginx:alpine's default CMD already runs nginx in the foreground; keep it.
