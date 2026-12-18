#!/usr/bin/env node
/**
 * MediCare Pro — Authenticated Backup Encryption (AES-256-GCM)
 *
 * Binary format (MCPG1 v1):
 *   [0..4]   Magic: "MCPG1" (5 bytes)
 *   [5]      Version: 0x01 (1 byte)
 *   [6..21]  PBKDF2 Salt (16 bytes)
 *   [22..33] GCM Nonce / IV (12 bytes)
 *   [34..49] GCM Auth Tag (16 bytes)
 *   [50..51] AAD Length uint16BE (2 bytes)
 *   [52..52+aadLen-1] AAD JSON UTF-8 (authenticated metadata)
 *   [52+aadLen..EOF]  AES-256-GCM ciphertext
 *
 * Key material is read from --key-file or BACKUP_PASSPHRASE env var (never CLI args).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAGIC = Buffer.from('MCPG1', 'ascii');
const VERSION = 1;
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const PBKDF2_ITER = 210000;
const KEY_LEN = 32;
const FIXED_HEADER_LEN = MAGIC.length + 1 + SALT_LEN + IV_LEN + TAG_LEN + 2; // 52 bytes

function readPassphrase(keyFile) {
  if (keyFile) {
    if (!fs.existsSync(keyFile)) {
      throw new Error(`Encryption key file not found: ${keyFile}`);
    }
    const raw = fs.readFileSync(keyFile, 'utf8').replace(/\r?\n$/, '');
    if (!raw.trim()) {
      throw new Error(`Encryption key file is empty: ${keyFile}`);
    }
    return raw;
  }
  const envPass = process.env.BACKUP_PASSPHRASE;
  if (!envPass || !envPass.trim()) {
    throw new Error('Missing encryption passphrase (provide --key-file or BACKUP_PASSPHRASE).');
  }
  return envPass.replace(/\r?\n$/, '');
}

export function encryptBackupFile({ inputPath, outputPath, keyFile = null, database = 'medicare_pro' }) {
  const passphrase = readPassphrase(keyFile);
  const plaintext = fs.readFileSync(inputPath);
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = crypto.pbkdf2Sync(passphrase, salt, PBKDF2_ITER, KEY_LEN, 'sha256');

  const metadata = JSON.stringify({
    alg: 'aes-256-gcm',
    kdf: 'pbkdf2-sha256',
    iter: PBKDF2_ITER,
    db: database,
    ts: new Date().toISOString(),
  });
  const aad = Buffer.from(metadata, 'utf8');
  if (aad.length > 65535) {
    throw new Error('AAD metadata exceeds uint16 limit.');
  }

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const header = Buffer.alloc(FIXED_HEADER_LEN);
  MAGIC.copy(header, 0);
  header.writeUInt8(VERSION, 5);
  salt.copy(header, 6);
  iv.copy(header, 22);
  tag.copy(header, 34);
  header.writeUInt16BE(aad.length, 50);

  fs.writeFileSync(outputPath, Buffer.concat([header, aad, ciphertext]));
  key.fill(0);
  return { outputPath, aad: metadata, bytes: header.length + aad.length + ciphertext.length };
}

export function decryptBackupFile({ inputPath, outputPath, keyFile = null }) {
  const passphrase = readPassphrase(keyFile);
  const buf = fs.readFileSync(inputPath);

  if (buf.length < FIXED_HEADER_LEN) {
    throw new Error('Invalid encrypted backup: file too short.');
  }
  if (!buf.subarray(0, 5).equals(MAGIC)) {
    throw new Error('Invalid encrypted backup: unrecognized magic header (expected MCPG1).');
  }
  const version = buf.readUInt8(5);
  if (version !== VERSION) {
    throw new Error(`Unsupported encrypted backup version: ${version}`);
  }

  const salt = buf.subarray(6, 22);
  const iv = buf.subarray(22, 34);
  const tag = buf.subarray(34, 50);
  const aadLen = buf.readUInt16BE(50);

  if (buf.length < FIXED_HEADER_LEN + aadLen) {
    throw new Error('Invalid encrypted backup: truncated AAD metadata.');
  }

  const aad = buf.subarray(52, 52 + aadLen);
  const ciphertext = buf.subarray(52 + aadLen);
  const key = crypto.pbkdf2Sync(passphrase, salt, PBKDF2_ITER, KEY_LEN, 'sha256');

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    decipher.setAAD(aad);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    fs.writeFileSync(outputPath, plaintext);
    return { outputPath, aad: aad.toString('utf8'), bytes: plaintext.length };
  } catch (err) {
    if (fs.existsSync(outputPath)) {
      fs.rmSync(outputPath, { force: true });
    }
    throw new Error(`GCM authentication/decryption failed: ${err.message}`);
  } finally {
    key.fill(0);
  }
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === 'encrypt' || arg === 'decrypt') {
      out.mode = arg;
    } else if (arg === '--in') {
      out.inputPath = argv[++i];
    } else if (arg === '--out') {
      out.outputPath = argv[++i];
    } else if (arg === '--key-file') {
      out.keyFile = argv[++i];
    } else if (arg === '--db') {
      out.database = argv[++i];
    }
  }
  return out;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.mode === 'encrypt') {
      const res = encryptBackupFile(args);
      console.log(`ENCRYPTED_OK bytes=${res.bytes}`);
    } else if (args.mode === 'decrypt') {
      const res = decryptBackupFile(args);
      console.log(`DECRYPTED_OK bytes=${res.bytes}`);
    } else {
      console.error('Usage: backup-crypto.mjs <encrypt|decrypt> --in <file> --out <file> [--key-file <file>] [--db <name>]');
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`CRYPTO_ERROR: ${err.message}`);
    process.exitCode = 1;
  }
}
