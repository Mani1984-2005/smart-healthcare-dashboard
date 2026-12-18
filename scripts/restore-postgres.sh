#!/bin/sh
# =============================================================================
# MediCare Pro — PostgreSQL Verified Restore Script (Phase 4.7 DR)
# =============================================================================
# Usage:
#   BACKUP_PASSPHRASE="..." ./scripts/restore-postgres.sh /backups/medicare-pro-....dump.enc
#
# Always test restore into an isolated target database (e.g., medicare_pro_dr_test)
# before promoting or overwriting production data.
# =============================================================================
set -eu

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <backup-file.dump|backup-file.dump.enc>" >&2
  exit 1
fi

INPUT_FILE="$1"
if [ ! -f "${INPUT_FILE}" ]; then
  echo "[restore] ERROR: Backup file not found: ${INPUT_FILE}" >&2
  exit 1
fi

if [ -f "${INPUT_FILE}.sha256" ]; then
  echo "[restore] Verifying SHA-256 checksum..."
  sha256sum -c "${INPUT_FILE}.sha256"
fi

WORK_FILE="${INPUT_FILE}"
TEMP_DECRYPTED=""

case "${INPUT_FILE}" in
  *.enc)
    if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
      echo "[restore] ERROR: BACKUP_PASSPHRASE is required to decrypt ${INPUT_FILE}" >&2
      exit 1
    fi
    TEMP_DECRYPTED="$(mktemp /tmp/medicare-restore-XXXXXX.dump)"
    trap 'rm -f "${TEMP_DECRYPTED}"' EXIT
    SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
    node "${SCRIPT_DIR}/backup-crypto.mjs" decrypt \
      --in "${INPUT_FILE}" --out "${TEMP_DECRYPTED}"
    WORK_FILE="${TEMP_DECRYPTED}"
    ;;
esac

echo "[restore] Validating archive contents with pg_restore --list..."
pg_restore --list "${WORK_FILE}" >/dev/null

echo "[restore] Restoring into database '${PGDATABASE:-medicare_pro}' on ${PGHOST:-localhost}..."
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="${PGDATABASE:-medicare_pro}" "${WORK_FILE}"

echo "[restore] Running post-restore table integrity check..."
psql --dbname="${PGDATABASE:-medicare_pro}" -c "
  SELECT 'patients' AS tbl, COUNT(*) FROM patients
  UNION ALL SELECT 'prescriptions', COUNT(*) FROM prescriptions
  UNION ALL SELECT 'prescription_uploads', COUNT(*) FROM prescription_uploads
  UNION ALL SELECT 'audit_logs', COUNT(*) FROM audit_logs;
"

echo "[restore] Restore and integrity check completed."
