# Operations Runbook

## Health & readiness

- `GET /api/health` — backend liveness/readiness (used by Docker/K8s probes)
- `GET /healthz` — frontend nginx liveness

## Logs

- Backend: structured logs via `backend/src/utils/logger.js`, written to
  stdout (`morgan` in `combined` format for `NODE_ENV=production`) — collect
  via your platform's standard container log pipeline (CloudWatch, Loki,
  Stackdriver, etc.). No PHI should be logged at info level; review
  `logger.js` call sites before enabling debug-level logging in production.
- Postgres: enable `log_statement=ddl` and connection logging at minimum;
  avoid `log_statement=all` in production (would log query parameters,
  including patient data, into infrastructure logs).

## Common incidents

**Backend pod CrashLoopBackOff on startup**
1. Check `kubectl logs -n medicare-pro deploy/backend` — most common cause
   is a missing/incorrect `PGPASSWORD` or the DB not yet reachable.
2. `server.js` intentionally starts the HTTP server even if the initial DB
   check fails (see `checkDbConnection` warning log), so a crash usually
   means an uncaught exception elsewhere — check the stack trace.

**OCR requests timing out / high backend CPU**
- Tesseract.js OCR is CPU-bound and synchronous per-request. Check HPA
  status (`kubectl get hpa -n medicare-pro`) — if maxed out at 10 replicas
  under sustained load, raise `maxReplicas` and confirm node pool capacity
  before raising limits further.

**Uploads returning 404 after a backend rollout**
- Confirm the `uploads-pvc` (K8s) or `uploads` volume (compose) is actually
  shared across replicas — if a replica was run without the shared
  volume/RWX storage class, previously uploaded files won't be visible from
  it. This is the signal to migrate to object storage (see DEPLOYMENT.md §2).

**Approval workflow stuck / handler not firing**
- Handlers are registered at boot in `workflowBootstrap.js`. Confirm it's
  actually invoked from `server.js` startup — check for a
  `"✅ Workflow approval handlers registered"` log line at boot.

## Backups

- Postgres: nightly `pg_dump` (or provider-managed snapshots) plus WAL
  archiving if RPO < 24h is required. Restore drills should be scheduled,
  not assumed to work.
- Uploads: snapshot the RWX volume, or rely on object-storage versioning if
  migrated per DEPLOYMENT.md.

## Idempotency record retention & cleanup

- `public.appointment_reschedule_idempotency` retains keys for **24 hours**
  (`expires_at = now() + interval '24 hours'`). Expired rows are ignored at
  query time (`expires_at > now()`) and are never treated as guaranteed replays.
- Runtime role `medicare_app` has `SELECT, INSERT` only on this table (no
  `DELETE`), so periodic pruning must run as `medicare_migrator` or a database
  administrator.
- Run bounded batch cleanup (`LIMIT 500` per batch by default) via:
  ```powershell
  node scripts/cleanup-idempotency.mjs
  ```
  Override batch size or env file with `--batch-size 1000` or
  `MIGRATOR_ENV_FILE` (defaults to `E:\MediCare-Secrets\.medicare_migrator.env`
  when `DATABASE_URL` is not set).

## Rotating secrets

```bash
kubectl create secret generic medicare-pro-secrets -n medicare-pro \
  --from-literal=PGUSER=medicare_app \
  --from-literal=PGPASSWORD="$(openssl rand -base64 32)" \
  --from-literal=JWT_SECRET="$(openssl rand -base64 48)" \
  --from-literal=CLIENT_ORIGIN=https://medicare-pro.example-hospital.org \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl rollout restart deployment/backend -n medicare-pro
```

Rotating `PGPASSWORD` also requires `ALTER ROLE ... PASSWORD` on the DB
itself before the restart, or the backend will fail to reconnect.

## Rotating `medicare_migrator` credentials

`medicare_migrator` is strictly separated from the runtime `medicare_app`
identity. Never store `medicare_migrator` credentials in the repository `.env`,
never pass passwords as CLI arguments (`psql` / shell flags), and never print
secret contents to stdout or logs.

### 1. Local Windows (`E:\MediCare-Secrets\.medicare_migrator.env`)

1. **Pre-checks:** Confirm no migration is running, and verify `E:\MediCare-Secrets`
   and `E:\MediCare-Secrets\.medicare_migrator.env` have inheritance disabled
   (`AreAccessRulesProtected = True`) with access restricted to the authorized
   operator, `NT AUTHORITY\SYSTEM`, and `BUILTIN\Administrators`.
2. **Generate, rotate in PostgreSQL, and update in-place via Node (no CLI secrets):**
   Run an in-memory Node script from `backend/` that:
   - Reads the existing credentials from `E:\MediCare-Secrets\.medicare_migrator.env`.
   - Generates a new cryptographic password (`crypto.randomBytes(24).toString('base64url')`).
   - Connects as `medicare_migrator` (or `postgres` admin) over `pg` and executes
     `ALTER ROLE medicare_migrator WITH PASSWORD ...` without logging the SQL or password.
   - Replaces the `PGPASSWORD=` line in `E:\MediCare-Secrets\.medicare_migrator.env`
     in-place (preserving existing NTFS ACLs).
3. **Verify:**
   - Confirm an authentication attempt with the **previous** password fails with
     PostgreSQL SQLSTATE `28P01`.
   - Open a fresh `pg.Pool` from `E:\MediCare-Secrets\.medicare_migrator.env` and
     verify `SELECT current_user` returns `medicare_migrator`.
   - Re-verify `icacls E:\MediCare-Secrets\.medicare_migrator.env` shows no broad
     `Users`, `Authenticated Users`, or `Everyone` ACEs.
   - Confirm repository `.env` remains on `PGUSER=medicare_app`.

### 2. Docker Compose (file-backed secret)

Docker Compose mounts `./secrets/migrator_pg_password.txt` (or `$MIGRATOR_PASSWORD_FILE`)
into the `migrate` service at `/run/secrets/migrator_pg_password`. Compose does
**not** automatically refresh mounted secrets inside already-running containers.

1. **Rotate in PostgreSQL first** using a secure administrative connection
   (`ALTER ROLE medicare_migrator WITH PASSWORD ...`).
2. **Update the external secret file** (never commit to Git; keep `secrets/` ignored):
   ```bash
   install -m 0600 /dev/null ./secrets/migrator_pg_password.txt
   openssl rand -base64 32 | tr -d '\n' > ./secrets/migrator_pg_password.txt
   ```
   *(Update the PostgreSQL role to match the newly generated secret without printing it.)*
3. **Validate Compose configuration** without starting containers:
   ```bash
   docker compose --profile migrate --env-file .env.production config -q
   ```
4. **Execute migrations only during an approved maintenance window** (since
   `migrate` is a one-shot `profiles: ["migrate"]` container, each `run --rm`
   mounts the updated secret file fresh):
   ```bash
   docker compose --env-file .env.production --profile migrate run --rm migrate
   ```
5. **Verify migration identity:** Confirm `migrate` logs show migration
   completion without errors and `medicare_app` runtime containers remain
   unaffected.

### 3. Kubernetes (`medicare-pro-migrator-secrets`)

`Job/db-migrate` mounts `medicare-pro-migrator-secrets` separately from the
runtime `medicare-pro-secrets`. Never commit real Secret values to `deploy/k8s/`.

1. **Rotate in PostgreSQL** (`ALTER ROLE medicare_migrator WITH PASSWORD ...`).
2. **Update the external Secret out-of-band** without echoing values to logs:
   ```bash
   kubectl create secret generic medicare-pro-migrator-secrets -n medicare-pro \
     --from-literal=PGUSER=medicare_migrator \
     --from-literal=PGPASSWORD="$(openssl rand -base64 32)" \
     --dry-run=client -o yaml | kubectl apply -f -
   ```
   *(Or sync via External Secrets Operator / Vault.)*
3. **Recreate the migration Job when appropriate** (Jobs are immutable once run):
   ```bash
   kubectl delete job/db-migrate -n medicare-pro --ignore-not-found
   kubectl apply -f deploy/k8s/40-migrate-job.yaml
   ```
4. **Verify without exposing Secret values:**
   - Check `kubectl get job/db-migrate -n medicare-pro` and `kubectl logs -n medicare-pro job/db-migrate`.
   - Confirm only `PGUSER` is `medicare_migrator` via non-secret pod env/manifest
     inspection (`kubectl get job/db-migrate -n medicare-pro -o jsonpath='{.spec.template.spec.containers[0].envFrom}'`);
     never run `kubectl get secret ... -o yaml` in shared terminals or CI logs.

## Migrator credential recovery procedures

PostgreSQL password changes and secret-file updates **must be coordinated**:
rotating only one side causes immediate authentication failure (`28P01`). Do
**not** restore an old password as the default recovery strategy—always
provision a fresh cryptographic secret.

- **Lost or corrupted secret file (`E:\MediCare-Secrets\.medicare_migrator.env` or `./secrets/migrator_pg_password.txt`):**
  1. Connect to `medicare_pro` as the `postgres` administrative role (never as `medicare_app`).
  2. Generate a new cryptographic password, execute `ALTER ROLE medicare_migrator WITH PASSWORD ...`, and write the new secret file with restrictive ACLs (`AreAccessRulesProtected = True` on Windows; `0600` on Linux).
  3. Verify `SELECT current_user` as `medicare_migrator` and confirm `medicare_app` runtime connectivity is unaffected.
- **Incorrect credential / failed migration authentication (`28P01` or fail-closed error):**
  1. Check whether `migrate.js` failed closed due to a missing secret file (`PGPASSWORD_FILE` / `MIGRATOR_ENV_FILE`) or role mismatch (`medicare_app` rejected in production), versus a PostgreSQL `28P01` password mismatch.
  2. Re-synchronize by generating a new password, applying `ALTER ROLE medicare_migrator` as `postgres`, and atomically updating the target secret store (Windows file, Docker secret file, or `medicare-pro-migrator-secrets`).
  3. Re-run `migrate` only after verifying `SELECT current_user = 'medicare_migrator'`.
- **Emergency rotation (suspected compromise):**
  1. Immediately terminate active `medicare_migrator` sessions (`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'medicare_migrator';`) as `postgres`.
  2. Rotate `medicare_migrator` to a new cryptographic password in PostgreSQL and update the protected secret store.
  3. Audit `custom_sql_migrations`, `pg_roles`, and PostgreSQL logs for unauthorized DDL before resuming migrations.
