#!/bin/sh
# =============================================================================
# MediCare Pro — Encrypted PostgreSQL Backup Script (Phase 4.7 DR)
# =============================================================================
# Usage:
#   BACKUP_DIR=/backups BACKUP_PASSPHRASE="..." ./scripts/backup-postgres.sh
#
# Environment variables:
#   PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE (standard libpq vars)
#   BACKUP_DIR          Directory to store backups (default: /backups)
#   RETENTION_DAYS      Number of days to retain backups (default: 30)
#   BACKUP_PASSPHRASE   Optional AES-256-CBC passphrase (recommended in prod)
# =============================================================================
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASE_FILE="${BACKUP_DIR}/medicare-pro-${PGDATABASE:-medicare_pro}-${STAMP}.dump"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

echo "[backup] Starting PostgreSQL custom-format dump at ${STAMP}..."
pg_dump --format=custom --no-owner --no-privileges --file="${BASE_FILE}"

if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "[backup] ERROR: openssl is required when BACKUP_PASSPHRASE is set." >&2
    rm -f "${BASE_FILE}"
    exit 1
  fi
  ENC_FILE="${BASE_FILE}.enc"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
    -in "${BASE_FILE}" -out "${ENC_FILE}" -pass env:BACKUP_PASSPHRASE
  rm -f "${BASE_FILE}"
  TARGET_FILE="${ENC_FILE}"
else
  TARGET_FILE="${BASE_FILE}"
fi

sha256sum "${TARGET_FILE}" > "${TARGET_FILE}.sha256"
chmod 600 "${TARGET_FILE}" "${TARGET_FILE}.sha256"

# Prune backups older than RETENTION_DAYS
find "${BACKUP_DIR}" -type f \( -name "medicare-pro-*.dump*" \) -mtime +"${RETENTION_DAYS}" -delete

echo "[backup] Backup complete: ${TARGET_FILE}"
echo "[backup] Checksum file:   ${TARGET_FILE}.sha256"
