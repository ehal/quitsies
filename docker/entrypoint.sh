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

# Serve via gunicorn (the production WSGI server; matches the future VPS deploy).
exec gunicorn config.wsgi:application --bind 0.0.0.0:8000 --workers 3
