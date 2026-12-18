# SPRINT 1 — Dependency-Ordered Production Activation Plan (Task 6)

**Status:** PROPOSED FOR APPROVAL (Do not activate without explicit sign-off)

---

1. **Offline Key Escrow (Prerequisite #1):**
   - Operator copies `E:\MediCare-Secrets\.backup_encryption.key` to offline vault/safe, verifies SHA-256 fingerprint `a971c0975a7ad7fab2acf6d73506a5f7eec26cca6b4cec58d39d12dc4eb4252f`, and executes one non-production decryption check.
2. **Authentication Activation (Prerequisite #2):**
   - Provision Keycloak realm & clients -> populate `KEYCLOAK_*` and `VITE_KEYCLOAK_*` in `.env` -> map live `users.patient_id` -> enable `AUTH_ENABLED=true` and `STRICT_TENANT_ISOLATION=true` -> verify 401/403/200 flows across Express, Frontend, and MVI.
3. **Six-Hour Automated Backups (Prerequisite #3):**
   - Register Windows Scheduled Task `MediCarePro-PostgresBackup-6H` invoking `scripts/backup-postgres.ps1` every 6 hours (`RPO <= 6h`) and verify the first scheduled `.dump.enc` + `.sha256` run.
4. **Failure Alerting (Prerequisite #4):**
   - Wire `scripts/backup-postgres.ps1` non-zero exit / `[ERROR]` events to Windows Application Event Log and/or approved operations alert webhook.
5. **Offsite Backup Replication (Prerequisite #5):**
   - Configure encrypted-only sync (`*.dump.enc` + `*.sha256` + `logs/`, never `.key` or `.env`) to approved secondary storage/NAS/bucket and verify remote SHA-256 checksums.
6. **Full Disaster Recovery Verification (Prerequisite #6):**
   - Pull an offsite `.dump.enc` + `.sha256`, decrypt using the **escrowed** key, restore into an isolated PG `18.4` cluster, run `scripts/reconstruct-roles-grants.sql`, verify `medicare_app` + `/api/health/ready`, and record signed RTO/RPO drill evidence.
