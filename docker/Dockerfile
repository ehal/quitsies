# Trip Budget Planner — backend web image.
#
# Base: python:3.13-slim (the deployment target; local dev stays on 3.11.9). Every pinned
# package in requirements.txt advertises 3.10–3.14 support (RESEARCH Standard Stack); if a
# wheel ever lags on 3.13, fall back to python:3.12-slim (RESEARCH Assumption A2) — document
# the choice in the SUMMARY if you do.
FROM python:3.13-slim

# Fail fast, no .pyc, unbuffered logs (so gunicorn/migrate output streams to docker logs).
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# libpq runtime for psycopg3 (psycopg[binary] bundles libpq, but having the client libs
# present keeps pg_isready-style tooling and any future psycopg[c] switch working).
RUN apt-get update \
    && apt-get install -y --no-install-recommends libpq5 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python deps first (layer-cached until requirements change).
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

# Copy the pure domain/ engine (the backend imports it) and the Django backend/.
# domain/ must sit beside backend/ on PYTHONPATH so `import domain...` resolves.
COPY domain/ /app/domain/
COPY backend/ /app/backend/

# The entrypoint migrates then serves; keep it executable.
COPY docker/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

# Drop root (CONFIG-INFRA-2): a code-exec/path-traversal bug in the app (it accepts + serves
# user-uploaded receipt bytes) should not run with full container privileges. Create an
# unprivileged uid and own the two writable trees — STATIC_ROOT (collectstatic writes it on
# start) and MEDIA_ROOT (receipt uploads + the compose named volume). Pre-creating + chowning
# /app/backend/media lets Docker propagate appuser ownership to the EMPTY named volume on first
# mount, so collectstatic and receipt writes succeed as the non-root user.
RUN useradd -r -u 10001 -d /app appuser \
    && mkdir -p /app/backend/media/receipts /app/backend/staticfiles \
    && chown -R appuser:appuser /app

# Run from the Django project root so manage.py / config.wsgi resolve; domain/ is one level
# up on PYTHONPATH.
WORKDIR /app/backend
ENV PYTHONPATH=/app

USER appuser

EXPOSE 8000

ENTRYPOINT ["/app/entrypoint.sh"]
