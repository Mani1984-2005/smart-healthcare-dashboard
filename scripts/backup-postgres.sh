#!/bin/sh
# =============================================================================
# MediCare Pro — Encrypted PostgreSQL Backup Script (Phase 4.7 DR)
# =============================================================================
# Usage:
#   BACKUP_DIR=/backups BACKUP_PASSPHRASE="..." ./scripts/backup-postgres.sh
#
# Environment variables:
#   PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE (or PGPASSWORD_FILE)
#   BACKUP_DIR          Directory to store backups (default: /backups)
#   RETENTION_DAYS      Number of days to retain backups (default: 30)
#   BACKUP_PASSPHRASE   Optional AES-256-CBC passphrase (recommended in prod)
# =============================================================================
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASE_FILE="${BACKUP_DIR}/medicare-pro-${PGDATABASE:-medicare_pro}-${STAMP}.dump"

if [ -n "${PGPASSWORD_FILE:-}" ]; then
  if [ ! -s "${PGPASSWORD_FILE}" ]; then
    echo "[backup] ERROR: PGPASSWORD_FILE is missing or empty: ${PGPASSWORD_FILE}" >&2
    exit 1
  fi
  PGPASSWORD="$(tr -d '\r\n' < "${PGPASSWORD_FILE}")"
  export PGPASSWORD
fi

if [ "${PGUSER:-}" = "medicare_app" ]; then
  echo "[backup] ERROR: Refusing full backup with runtime role medicare_app; use medicare_backup." >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

echo "[backup] Starting PostgreSQL custom-format dump at ${STAMP}..."
pg_dump --format=custom --no-owner --no-privileges --file="${BASE_FILE}"

if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "[backup] ERROR: node is required for AES-256-GCM encryption when BACKUP_PASSPHRASE is set." >&2
    rm -f "${BASE_FILE}"
    exit 1
  fi
  SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
  ENC_FILE="${BASE_FILE}.enc"
  if ! node "${SCRIPT_DIR}/backup-crypto.mjs" encrypt \
    --in "${BASE_FILE}" --out "${ENC_FILE}" --db "${PGDATABASE:-medicare_pro}"; then
    echo "[backup] ERROR: Backup encryption failed; removing unencrypted and partial files." >&2
    rm -f "${BASE_FILE}" "${ENC_FILE}"
    exit 1
  fi
  rm -f "${BASE_FILE}"
  TARGET_FILE="${ENC_FILE}"
else
  TARGET_FILE="${BASE_FILE}"
fi

sha256sum "${TARGET_FILE}" > "${TARGET_FILE}.sha256"
chmod 600 "${TARGET_FILE}" "${TARGET_FILE}.sha256"

# Prune backups older than RETENTION_DAYS while keeping at least 2 archives
TOTAL_BACKUPS="$(find "${BACKUP_DIR}" -maxdepth 1 -type f -name "medicare-pro-*.dump*" ! -name "*.sha256" | wc -l | tr -d ' ')"
if [ "${TOTAL_BACKUPS}" -gt 2 ]; then
  find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name "medicare-pro-*.dump*" \) -mtime +"${RETENTION_DAYS}" | sort | head -n "$((TOTAL_BACKUPS - 2))" | xargs -r rm -f
fi

echo "[backup] Backup complete: ${TARGET_FILE}"
echo "[backup] Checksum file:   ${TARGET_FILE}.sha256"
