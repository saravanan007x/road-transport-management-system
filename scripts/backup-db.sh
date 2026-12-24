#!/usr/bin/env bash
set -euo pipefail

# AES-256-CBC (PBKDF2) encrypted PostgreSQL backup with SHA-256 verification and retention pruning.
# Usage: DATABASE_URL=... BACKUP_PASSPHRASE=... OUTPUT_DIR=/var/backups/webd3 RETENTION_DAYS=30 ./scripts/backup-db.sh

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required (min 16 chars)}"
OUTPUT_DIR="${OUTPUT_DIR:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"

if [ "${#BACKUP_PASSPHRASE}" -lt 16 ]; then
  echo "ERROR: BACKUP_PASSPHRASE must be at least 16 characters" >&2
  exit 1
fi

mkdir -p "$OUTPUT_DIR"
chmod 700 "$OUTPUT_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DB_NAME="$(basename "${DATABASE_URL%%\?*}" | tr -cd '[:alnum:]_-')"
PG_URL="$(echo "$DATABASE_URL" | sed -E 's/([?&])schema=[^&]*&?/\1/g; s/[?&]$//')"
BASE_NAME="webd3_${DB_NAME}_${TIMESTAMP}"
TMP_DUMP="$(mktemp "${OUTPUT_DIR}/${BASE_NAME}.XXXXXX.dump")"
ENC_FILE="${OUTPUT_DIR}/${BASE_NAME}.dump.enc"
SHA_FILE="${ENC_FILE}.sha256"

cleanup() { rm -f "$TMP_DUMP"; }
trap cleanup EXIT

echo "[backup] Dumping database '${DB_NAME}'..."
pg_dump --format=custom --no-owner --no-acl --file="$TMP_DUMP" "$PG_URL"

echo "[backup] Encrypting backup with AES-256-CBC (PBKDF2 200k iterations)..."
export WEBD3_BACKUP_PASS="$BACKUP_PASSPHRASE"
openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 -in "$TMP_DUMP" -out "$ENC_FILE" -pass env:WEBD3_BACKUP_PASS
chmod 600 "$ENC_FILE"

sha256sum "$ENC_FILE" > "$SHA_FILE"
chmod 600 "$SHA_FILE"

echo "[backup] Verifying encrypted artifact readability..."
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$ENC_FILE" -out /dev/null -pass env:WEBD3_BACKUP_PASS

if [ "$RETENTION_DAYS" -gt 0 ]; then
  find "$OUTPUT_DIR" -type f -name "webd3_${DB_NAME}_*.dump.enc*" -mtime "+${RETENTION_DAYS}" -delete
fi

echo "[backup] SUCCESS: ${ENC_FILE} ($(wc -c < "$ENC_FILE") bytes)"
