import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveMigrationCredentials } from '../src/db/migrate.js';

describe('Migration Credential Resolution & Least-Privilege Isolation', () => {
  it('loads password from PGPASSWORD_FILE (Docker Compose file-backed secret)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-secret-'));
    try {
      const secretFile = path.join(tmpDir, 'migrator_pg_password.txt');
      fs.writeFileSync(secretFile, 'synthetic-test-secret\n', 'utf8');

      const creds = resolveMigrationCredentials({
        NODE_ENV: 'production',
        PGHOST: 'postgres',
        PGPORT: '5432',
        PGDATABASE: 'medicare_pro',
        PGUSER: 'medicare_migrator',
        PGPASSWORD_FILE: secretFile,
      });

      assert.equal(creds.user, 'medicare_migrator');
      assert.equal(creds.password, 'synthetic-test-secret');
      assert.equal(creds.host, 'postgres');
      assert.equal(creds.port, 5432);
      assert.equal(creds.database, 'medicare_pro');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('loads migrator credentials from MIGRATOR_ENV_FILE without relying on runtime .env', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-env-'));
    try {
      const envFile = path.join(tmpDir, '.medicare_migrator.env');
      fs.writeFileSync(
        envFile,
        'PGHOST=127.0.0.1\nPGPORT=5432\nPGDATABASE=medicare_pro\nPGUSER=medicare_migrator\nPGPASSWORD=synthetic-env-secret\n',
        'utf8'
      );

      const creds = resolveMigrationCredentials({
        NODE_ENV: 'production',
        PGUSER: 'medicare_app',
        PGPASSWORD: 'runtime-password',
        MIGRATOR_ENV_FILE: envFile,
      });

      assert.equal(creds.user, 'medicare_migrator');
      assert.equal(creds.password, 'synthetic-env-secret');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed when PGPASSWORD_FILE or MIGRATOR_ENV_FILE is missing or empty', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-fail-'));
    try {
      const emptyFile = path.join(tmpDir, 'empty.txt');
      fs.writeFileSync(emptyFile, '   \n', 'utf8');

      assert.throws(
        () =>
          resolveMigrationCredentials({
            NODE_ENV: 'production',
            PGUSER: 'medicare_migrator',
            PGPASSWORD_FILE: path.join(tmpDir, 'does-not-exist.txt'),
          }),
        /not found/i
      );

      assert.throws(
        () =>
          resolveMigrationCredentials({
            NODE_ENV: 'production',
            PGUSER: 'medicare_migrator',
            PGPASSWORD_FILE: emptyFile,
          }),
        /empty/i
      );

      assert.throws(
        () =>
          resolveMigrationCredentials({
            NODE_ENV: 'production',
            MIGRATOR_ENV_FILE: path.join(tmpDir, 'missing.env'),
          }),
        /MIGRATOR_ENV_FILE not found/i
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed in production when falling back to runtime role medicare_app', () => {
    assert.throws(
      () =>
        resolveMigrationCredentials({
          NODE_ENV: 'production',
          PGUSER: 'medicare_app',
          PGPASSWORD: 'some-password',
          PGDATABASE: 'medicare_pro',
        }),
      /cannot fall back to medicare_app/i
    );

    assert.throws(
      () =>
        resolveMigrationCredentials({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://medicare_app:secret@postgres:5432/medicare_pro',
        }),
      /cannot use runtime role "medicare_app"/i
    );
  });

  it('fails closed in production when migration password is missing', () => {
    assert.throws(
      () =>
        resolveMigrationCredentials({
          NODE_ENV: 'production',
          PGUSER: 'medicare_migrator',
          PGDATABASE: 'medicare_pro',
        }),
      /missing migration password/i
    );
  });
});
