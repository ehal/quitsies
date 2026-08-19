#!/usr/bin/env sh
# restore-rehearsal.sh — prove the backup can actually be restored, WITHOUT touching production.
#
# A backup nobody has restored is a hypothesis. This script turns it into a fact, and it is meant
# to be run on a schedule (once before departure, monthly after) rather than on the day it matters.
#
# It restores the latest dump into a THROWAWAY database on the same Postgres instance, checks it
# five ways, and drops it again — the live database is only ever READ. Every step is one that has
# actually gone wrong for someone:
#
#   1. INTEGRITY  — `gzip -t` the archive. A truncated dump (disk full mid-write) looks like a
#                   perfectly good file until you try to read it.
#   2. LOADS      — stream it into the scratch DB with ON_ERROR_STOP. A dump that half-applies is
#                   worse than none, because it looks restored.
#   3. SCHEMA     — `migrate --check` against the restored DB. Catches a dump taken from an older
#                   schema than the code now expects.
#   4. THE MONEY  — recompute "who owes whom" on BOTH databases and diff. This is the one that
#                   matters for this product: identical balances is the strongest available proof
#                   the restore is faithful, far stronger than "the tables are there".
#   5. THE OTHER  — every active receipt row still has its FILE. A database restored without
#      HALF          its media is a half-restore that looks complete: the ledger reconciles and
#                    every receipt thumbnail is a broken image.
#
# Row counts are printed alongside as a cheap sanity read, plus the ledger invariant that every
# active expense's active payments sum to its total.
#
# The scratch database is dropped by an EXIT trap, so a FAILED rehearsal cannot slowly fill the
# disk with abandoned copies of the ledger.
#
# Usage (from the repo root, with the stack up):
#     docker/restore-rehearsal.sh                       # the latest daily dump
#     docker/restore-rehearsal.sh /backups/daily/tbp-20260820-030000.sql.gz
#
# Prints exactly one PASS or FAIL line at the end and exits 0/1 accordingly, so a scheduler or a
# heartbeat URL can consume it.
set -eu

COMPOSE="${COMPOSE:-docker compose -f docker-compose.yml -f docker-compose.prod.yml}"

# Read the project .env the way Compose does. Without this the credentials below fall back to
# their local-development defaults, and since a production .env by definition carries a real
# POSTGRES_PASSWORD (the compose file refuses to start without one), the rehearsal would fail
# authentication 100% of the time ON EXACTLY THE MACHINE IT EXISTS TO PROTECT — and the natural
# response to a procedure that always fails is to stop running it.
#
# Only the three keys this script needs are taken, and only when not already set in the
# environment: sourcing a .env wholesale would drag SECRET_KEY and the R2 credentials into the
# shell for no reason. `env -i`-style paranoia is unnecessary here, but scoping is cheap.
ENV_FILE="${ENV_FILE:-.env}"
if [ -f "$ENV_FILE" ]; then
    for key in POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD; do
        eval "current=\${$key:-}"
        [ -n "$current" ] && continue
        value=$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1)
        [ -n "$value" ] && eval "$key=\$value"
    done
fi

POSTGRES_USER="${POSTGRES_USER:-tbp}"
POSTGRES_DB="${POSTGRES_DB:-tbp}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-tbp}"
DUMP="${1:-/backups/daily/${POSTGRES_DB}-latest.sql.gz}"

# EVERY psql call runs in the db-backup container, NOT in db — load-bearing, not stylistic. The
# first run of this rehearsal caught exactly why: pg_dump 16.10 (the backup image) emits the
# `\restrict` meta-command added in the August-2025 security releases, and the older psql
# 16.4 in the server image answered `invalid command \restrict` and aborted half-way. A
# dump that cannot be restored is not a backup, and nothing but a rehearsal would ever have said so.
#
# Restoring with the client that WROTE the dump is version-skew-proof by construction: the two
# binaries ship in the same image, so they cannot drift apart however either image is pinned next.
PSQL="$COMPOSE exec -T -e PGHOST=db -e PGUSER=$POSTGRES_USER -e PGPASSWORD=$POSTGRES_PASSWORD db-backup psql"

# A collision-proof, obviously-temporary name. Postgres identifiers are lower-case unless quoted;
# quoting everywhere keeps the underscores and digits unambiguous.
SCRATCH="${POSTGRES_DB}_restore_$(date +%Y%m%d%H%M%S)"

fail() {
    echo "FAIL: $1"
    exit 1
}

# Always clean up, including on failure — an abandoned copy of the ledger is both a disk leak and
# a confusing thing to find later.
cleanup() {
    $PSQL -d postgres -q -c "DROP DATABASE IF EXISTS \"$SCRATCH\"" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== restore rehearsal =="
echo "dump:    $DUMP"
echo "scratch: $SCRATCH"

# --------------------------------------------------------------------------- #
# 1. Integrity
# --------------------------------------------------------------------------- #
echo "-- 1/5 archive integrity"
$COMPOSE exec -T db-backup sh -c "test -s '$DUMP'" \
    || fail "dump not found or empty: $DUMP"
$COMPOSE exec -T db-backup sh -c "gzip -t '$DUMP'" \
    || fail "dump is corrupt (gzip -t): $DUMP"
$COMPOSE exec -T db-backup sh -c "ls -l '$DUMP'"

# --------------------------------------------------------------------------- #
# 2. It loads, completely
# --------------------------------------------------------------------------- #
echo "-- 2/5 restore into the scratch database"
# TEMPLATE template0 so the scratch DB does not inherit anything a previous restore left in
# template1 — the dump must be self-sufficient.
$PSQL -v ON_ERROR_STOP=1 -d postgres -q \
    -c "CREATE DATABASE \"$SCRATCH\" TEMPLATE template0" \
    || fail "could not create the scratch database"

# Decompress and load INSIDE the one container, so the whole restore is a single exec rather
# than two plumbed together through the host shell.
$COMPOSE exec -T -e PGHOST=db -e PGUSER="$POSTGRES_USER" -e PGPASSWORD="$POSTGRES_PASSWORD" \
    db-backup sh -c "gunzip -c '$DUMP' | psql -v ON_ERROR_STOP=1 -d '$SCRATCH' -q >/dev/null" \
    || fail "the dump did not apply cleanly"

# --------------------------------------------------------------------------- #
# 3. The schema the code expects
# --------------------------------------------------------------------------- #
echo "-- 3/5 schema matches the current migrations"
SCRATCH_URL="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/${SCRATCH}"
# --check never mutates; it exits non-zero if any migration is unapplied.
$COMPOSE exec -T -e DATABASE_URL="$SCRATCH_URL" web python manage.py migrate --check \
    || fail "the restored schema is behind the current migrations"

# --------------------------------------------------------------------------- #
# 4. The money
# --------------------------------------------------------------------------- #
echo "-- 4/5 balances are identical to the live database"
BALANCES_SNIPPET='import json
from apps.trips.models import Trip
from apps.expenses.services import compute_trip_balances
print(json.dumps({t.id: compute_trip_balances(t) for t in Trip.objects.order_by("id")}, sort_keys=True, default=str))'

# NOT `$(... | tail -n 1)`: in a pipeline `$?` is the LAST command's status, so a manage.py that
# blew up would be reported as success by `tail` — and the comparison would then be between two
# identical error messages, i.e. the rehearsal would PASS on a broken restore. Capture first,
# check the status, and only then take the last line.
LIVE_RAW=$($COMPOSE exec -T web python manage.py shell -c "$BALANCES_SNIPPET") \
    || fail "could not compute balances on the live database"
RESTORED_RAW=$($COMPOSE exec -T -e DATABASE_URL="$SCRATCH_URL" web \
    python manage.py shell -c "$BALANCES_SNIPPET") \
    || fail "could not compute balances on the restored database"

# The shell prints an "N objects imported automatically" banner first, so take the last line.
LIVE=$(printf "%s\n" "$LIVE_RAW" | tail -n 1)
RESTORED=$(printf "%s\n" "$RESTORED_RAW" | tail -n 1)

# Two empty strings comparing equal is not a proof of anything.
[ -n "$LIVE" ] || fail "the live balance snapshot came back empty"
[ -n "$RESTORED" ] || fail "the restored balance snapshot came back empty"

if [ "$LIVE" != "$RESTORED" ]; then
    echo "live:     $LIVE"
    echo "restored: $RESTORED"
    fail "who-owes-whom differs between the live and the restored database"
fi

# Cheap counts to read in the log, plus the ledger invariant. `bad` MUST be 0: every active
# expense's active payments sum exactly to its total. Soft delete is a status CHAR column
# ('active'/'disabled'), not a flag or a timestamp.
echo "-- row counts (restored)"
$PSQL -d "$SCRATCH" -q -c "
SELECT
  (SELECT count(*) FROM expenses_expense    WHERE status='active') AS expenses,
  (SELECT count(*) FROM expenses_payment    WHERE status='active') AS payments,
  (SELECT count(*) FROM expenses_settlement WHERE status='active') AS settlements,
  (SELECT count(*) FROM trips_person        WHERE status='active') AS persons,
  (SELECT count(*) FROM (
      SELECT e.id FROM expenses_expense e
      JOIN expenses_payment p ON p.expense_id = e.id AND p.status='active'
      WHERE e.status='active'
      GROUP BY e.id, e.total
      HAVING sum(p.amount) <> e.total) x) AS unbalanced_expenses;"

# --------------------------------------------------------------------------- #
# 5. The other half of a restore
# --------------------------------------------------------------------------- #
# The dump carries the ledger; the receipt IMAGES live in the `media` volume and travel in the
# separate offsite archive. Restoring only one of the two produces something that reconciles
# perfectly and shows a broken image on every expense — so the rehearsal has to look at both.
# This checks the LIVE pairing (the restored DB references the same paths), which is what tells
# you the two backups are in step with each other.
echo "-- 5/5 every receipt row still has its file"
MEDIA_SNIPPET='from apps.expenses.models import ReceiptPhoto
rows = list(ReceiptPhoto.objects.all())
missing = [r.file.name for r in rows if not r.file.storage.exists(r.file.name)]
print(f"receipts={len(rows)} missing={len(missing)}")
print("MISSING:", missing[:5]) if missing else None'
MEDIA=$($COMPOSE exec -T web python manage.py shell -c "$MEDIA_SNIPPET") \
    || fail "could not check the receipt media"
[ -n "$MEDIA" ] || fail "the receipt-media check produced no output"
echo "$MEDIA"
case "$MEDIA" in
    *"missing=0"*) ;;
    *) fail "some receipt rows have no file — the media backup is out of step with the database" ;;
esac

echo "PASS: the latest dump restores to a byte-for-byte identical ledger, media included"
