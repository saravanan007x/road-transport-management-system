#!/usr/bin/env bash
set -euo pipefail

# Verifies SHA-256 checksum, decrypts backup, and restores into a target PostgreSQL database.
# Usage: TARGET_DATABASE_URL=... BACKUP_PASSPHRASE=... ./scripts/restore-db.sh /path/to/backup.dump.enc [--allow-overwrite-existing]

BACKUP_FILE="${1:?Encrypted backup path is required}"
ALLOW_OVERWRITE="${2:-}"
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL is required}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required}"

DB_NAME="$(basename "${TARGET_DATABASE_URL%%\?*}")"
PG_TARGET_URL="$(echo "$TARGET_DATABASE_URL" | sed -E 's/([?&])schema=[^&]*&?/\1/g; s/[?&]$//')"
if [ "$ALLOW_OVERWRITE" != "--allow-overwrite-existing" ]; then
  if ! echo "$DB_NAME" | grep -qiE '(restore|verify|disposable|staging|test)'; then
    echo "SAFETY BLOCK: Target DB '${DB_NAME}' is not clearly disposable. Pass --allow-overwrite-existing explicitly." >&2
    exit 1
  fi
fi

if [ -f "${BACKUP_FILE}.sha256" ]; then
  echo "[restore] Verifying SHA-256 checksum..."
  sha256sum -c "${BACKUP_FILE}.sha256"
fi

TMP_PLAIN="$(mktemp "/tmp/webd3_restore_XXXXXX.dump")"
cleanup() { rm -f "$TMP_PLAIN"; }
trap cleanup EXIT

export WEBD3_BACKUP_PASS="$BACKUP_PASSPHRASE"
echo "[restore] Decrypting ${BACKUP_FILE}..."
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$BACKUP_FILE" -out "$TMP_PLAIN" -pass env:WEBD3_BACKUP_PASS

echo "[restore] Restoring into '${DB_NAME}'..."
pg_restore --clean --if-exists --no-owner --no-acl --exit-on-error --dbname="$PG_TARGET_URL" "$TMP_PLAIN"
echo "[restore] SUCCESS: Restored into '${DB_NAME}'."
