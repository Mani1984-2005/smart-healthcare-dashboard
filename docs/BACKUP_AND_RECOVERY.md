# MediCare Pro — Backup, Disaster Recovery & Rollback Guide (Phase 4.7)

> **Verification Status**: Backup and restore scripts (`scripts/backup-postgres.sh`, `scripts/restore-postgres.sh`) are implemented and syntax-verified, **but the documented automated backup procedure is currently UNVERIFIED** because the prior cron example used `medicare_app`, which lacks `SELECT` access on `18` tables (including `custom_sql_migrations` and `_prisma_migrations`). **Do not use `medicare_app` for full database backups, and do not claim production recoverability until a dedicated backup role is provisioned and an end-to-end isolated restore drill is executed and logged.**

## 1. Recovery Objectives (Pilot Targets)

| Metric | Pilot Target | Mechanism |
|---|---|---|
| **RPO** (Recovery Point Objective) | ≤ 6 hours (≤ 15 min with WAL archiving) | Scheduled encrypted `pg_dump` every 6 hours + WAL archiving for full hospital scale |
| **RTO** (Recovery Time Objective) | ≤ 60 minutes | Custom-format `pg_restore` into fresh PostgreSQL 16 container + private upload volume snapshot |
| **Backup Retention** | 30 days daily, 12 monthly encrypted archives | Managed via `RETENTION_DAYS` in `scripts/backup-postgres.sh` + offsite object storage replication |

## 2. Automated Encrypted Backup Procedure

### Docker Compose On-Demand / Cron Execution
```bash
# Run an encrypted backup using the compose backup profile
BACKUP_PASSPHRASE="<from-secrets-manager>" \
  docker compose --env-file .env.production --profile backup run --rm \
  -e BACKUP_PASSPHRASE pg-backup
```

### Direct Host / Cron Schedule (every 6 hours — UNVERIFIED until `medicare_backup` is provisioned)
> **Credential Prerequisite (NOT YET PROVISIONED):** Do **not** use `medicare_app` (runtime role, lacks `SELECT` on `18` tables) or `medicare_migrator` (schema-owner/DDL role) for automated backups. Provision a dedicated least-privilege backup role (`medicare_backup` — **proposed, does not exist yet**) with `LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, `NOREPLICATION`, and read-only `pg_read_all_data` (or explicit `SELECT` on all tables and sequences), and supply its password via a protected `PGPASSFILE` / secret manager—never in scripts, Git, command-line arguments, or logs.

```cron
0 */6 * * * root PGHOST=postgres PGPORT=5432 PGUSER=medicare_backup PGPASSFILE=/etc/medicare-pro/backup.pgpass PGDATABASE=medicare_pro BACKUP_DIR=/var/backups/medicare-pro RETENTION_DAYS=30 /opt/medicare-pro/scripts/backup-postgres.sh >> /var/log/medicare-backup.log 2>&1
```

### Private Clinical Documents Backup
Always synchronize `PRIVATE_STORAGE_DIR` (`/data/private-prescription-uploads`) and `UPLOAD_DIR` (`/data/uploads`) alongside PostgreSQL backups using encrypted volume snapshots or server-side encrypted object storage (`aws s3 sync --sse aws:kms` / `gsutil rsync`).

## 3. Restore Procedure

1. **Provision an isolated target database** (never restore directly over an unverified live database):
   ```bash
   createdb -h "$PGHOST" -U "$PGUSER" medicare_pro_restore_verify
   ```
2. **Execute the verified restore script**:
   ```bash
   PGDATABASE=medicare_pro_restore_verify \
   BACKUP_PASSPHRASE="<from-secrets-manager>" \
   ./scripts/restore-postgres.sh /backups/medicare-pro-medicare_pro-YYYYMMDDTHHMMSSZ.dump.enc
   ```
3. **Verify script outputs**:
   - `sha256sum -c` passes (`OK`).
   - Authenticated AES-256-GCM (`MCPG1`) tag verification and decryption succeed.
   - `pg_restore --list` validates archive integrity.
   - Post-restore row counts match expected pre-incident counts for `patients`, `prescriptions`, `prescription_uploads`, and `audit_logs`.
4. **Promote verified database** during maintenance window and validate `GET /api/health/ready` returns HTTP `200` (`status: "ready"`).

## 4. Mandatory Pre-Pilot Restore Drill Checklist

- [ ] Execute `scripts/backup-postgres.sh` against staging PostgreSQL 16 with `BACKUP_PASSPHRASE` set.
- [ ] Copy `.dump.enc` and `.sha256` to a clean isolated PostgreSQL instance.
- [ ] Run `scripts/restore-postgres.sh` and record elapsed RTO minutes and post-restore table row counts.
- [ ] Confirm application boots against restored database and `/api/health/ready` returns `200`.
- [ ] Archive drill sign-off timestamp and operator name in hospital operations log.

## 5. Application Rollback Procedure

### Docker Compose Rollback
```bash
# 1. Stop affected release containers
docker compose --env-file .env.production stop backend frontend

# 2. Pin previous verified image tags in .env.production and restart
docker compose --env-file .env.production up -d --no-deps backend frontend

# 3. Verify readiness
curl -fsS http://127.0.0.1:5000/api/health/ready
```

### Kubernetes Rollback
```bash
kubectl rollout undo deployment/backend -n medicare-pro
kubectl rollout undo deployment/frontend -n medicare-pro
kubectl rollout status deployment/backend -n medicare-pro --timeout=180s
kubectl rollout status deployment/frontend -n medicare-pro --timeout=180s
```

> All database migrations (`schema.sql`, `schema_ai.sql`, `schema_enterprise.sql`, `schema_workflow.sql`, `ocr_schema.sql`, `schema_multitenant.sql`) are additive and idempotent, enabling safe application binary rollback without destructive down-migrations.

## 6. Incident Escalation Runbook

| Severity | Examples | Initial Response | Escalation Path |
|---|---|---|---|
| **SEV-1 (Critical)** | Suspected unauthorized PHI access, cross-tenant data exposure, database outage, clinical safety alert suppression | Immediately revoke affected tokens (`POST /api/auth/logout` / Keycloak session revocation), isolate affected service, preserve `audit_logs` and structured logs with `requestId`. | On-call SRE + Hospital IT Security Lead + Clinical Safety Officer within 15 minutes. |
| **SEV-2 (High)** | OCR worker unavailable, MedGemma timeout/degradation, degraded readiness (`/api/health/ready` returning 503) | Confirm safe fallback to deterministic clinical rules or manual prescription entry; inspect `/api/health/ready` and container logs. | Platform Engineering within 30 minutes. |
| **SEV-3 (Medium)** | Single-module UI issue, non-critical export formatting issue | Capture `X-Request-Id`, reproduce in staging, log in defect register. | Next business day triage. |
