import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptBackupFile, decryptBackupFile } from '../../scripts/backup-crypto.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

describe('Encrypted PostgreSQL Backup (DB-01)', () => {
  it('encrypts and decrypts backup payloads losslessly with AES-256-GCM', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicare-backup-test-'));
    const prevPass = process.env.BACKUP_PASSPHRASE;
    process.env.BACKUP_PASSPHRASE = 'test-passphrase-for-ci-only';

    try {
      const plainPath = path.join(tmpDir, 'sample.dump');
      const encPath = path.join(tmpDir, 'sample.dump.enc');
      const decPath = path.join(tmpDir, 'sample.restored.dump');
      const samplePayload = Buffer.from('PGDMP-synthetic-test-payload-' + crypto.randomBytes(64).toString('hex'));
      fs.writeFileSync(plainPath, samplePayload);

      const encMeta = encryptBackupFile({
        inputPath: plainPath,
        outputPath: encPath,
        database: 'medicare_pro_test',
      });
      assert.ok(encMeta.bytes > samplePayload.length);
      assert.ok(fs.existsSync(encPath));
      assert.equal(fs.readFileSync(encPath).subarray(0, 5).toString('ascii'), 'MCPG1');

      const decMeta = decryptBackupFile({ inputPath: encPath, outputPath: decPath });
      assert.equal(decMeta.bytes, samplePayload.length);
      assert.deepEqual(fs.readFileSync(decPath), samplePayload);
    } finally {
      if (prevPass === undefined) delete process.env.BACKUP_PASSPHRASE;
      else process.env.BACKUP_PASSPHRASE = prevPass;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects wrong passphrase and tampered ciphertext', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicare-backup-tamper-'));
    const prevPass = process.env.BACKUP_PASSPHRASE;
    process.env.BACKUP_PASSPHRASE = 'correct-passphrase';

    try {
      const plainPath = path.join(tmpDir, 'sample.dump');
      const encPath = path.join(tmpDir, 'sample.dump.enc');
      const decPath = path.join(tmpDir, 'sample.restored.dump');
      fs.writeFileSync(plainPath, Buffer.from('synthetic-pgdump-content'));
      encryptBackupFile({ inputPath: plainPath, outputPath: encPath });

      // Wrong passphrase
      process.env.BACKUP_PASSPHRASE = 'wrong-passphrase';
      assert.throws(() => decryptBackupFile({ inputPath: encPath, outputPath: decPath }));
      assert.equal(fs.existsSync(decPath), false);

      // Tampered ciphertext byte
      process.env.BACKUP_PASSPHRASE = 'correct-passphrase';
      const bytes = fs.readFileSync(encPath);
      bytes[bytes.length - 1] ^= 0xff;
      fs.writeFileSync(encPath, bytes);
      assert.throws(() => decryptBackupFile({ inputPath: encPath, outputPath: decPath }));
    } finally {
      if (prevPass === undefined) delete process.env.BACKUP_PASSPHRASE;
      else process.env.BACKUP_PASSPHRASE = prevPass;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed when BACKUP_PASSPHRASE is missing or empty', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicare-backup-empty-'));
    const prevPass = process.env.BACKUP_PASSPHRASE;
    delete process.env.BACKUP_PASSPHRASE;
    try {
      const plainPath = path.join(tmpDir, 'sample.dump');
      const encPath = path.join(tmpDir, 'sample.dump.enc');
      fs.writeFileSync(plainPath, Buffer.from('data'));
      assert.throws(
        () => encryptBackupFile({ inputPath: plainPath, outputPath: encPath }),
        /Missing encryption passphrase/
      );
    } finally {
      if (prevPass === undefined) delete process.env.BACKUP_PASSPHRASE;
      else process.env.BACKUP_PASSPHRASE = prevPass;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('provides Node.js in the pg-backup Compose image for backup-crypto.mjs', () => {
    const dockerfile = fs.readFileSync(path.join(REPO_ROOT, 'scripts/backup.Dockerfile'), 'utf8');
    assert.match(dockerfile, /FROM\s+postgres:16-alpine/);
    assert.match(dockerfile, /apk\s+add\s+.*nodejs/);

    const compose = fs.readFileSync(path.join(REPO_ROOT, 'docker-compose.yml'), 'utf8');
    assert.match(compose, /pg-backup:\s*\r?\n\s+build:\s*\r?\n\s+context:\s*\.\/scripts\s*\r?\n\s+dockerfile:\s*backup\.Dockerfile/);
  });
});
