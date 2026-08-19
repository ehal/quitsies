#!/usr/bin/env sh
# Web container entrypoint — migrate-on-start then serve (DEL-01 / threat T-02-21).
#
# `db` is gated by a compose healthcheck (depends_on: service_healthy), so Postgres is
# already accepting connections before this runs. `set -e` aborts on a failed migration so
# the web service never serves against an un-migrated / empty schema.
set -e

# Apply all pending migrations against the configured DATABASE_URL.
python manage.py migrate --noinput

# Collect static (admin + drf-spectacular UI) into STATIC_ROOT for whitenoise.
python manage.py collectstatic --noinput

# Serve via gunicorn (the production WSGI server; matches the VPS deploy).
#
# --access-logfile/--error-logfile "-": without them gunicorn emits NO request lines, so even
# with Django's LOGGING fixed there is nothing to correlate a 500 against. Both go to the
# container's stdout/stderr, which the prod overlay caps and rotates.
#
# GUNICORN_WORKERS is env-driven (default 3, unchanged): the DRF throttle counters live in a
# per-PROCESS LocMemCache (see CACHES in config/settings/base.py), so N workers means every
# published auth rate is really N x that rate. A public deploy serving one small group should
# set GUNICORN_WORKERS=1 in its .env to make `login: 10/min` mean 10/min.
exec gunicorn config.wsgi:application \
    --bind 0.0.0.0:8000 \
    --workers "${GUNICORN_WORKERS:-3}" \
    --access-logfile - \
    --error-logfile -
