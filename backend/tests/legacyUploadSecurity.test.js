import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'url';
import express from 'express';

import {
  sniffHeicContent,
  getPrivateStorageRoot,
} from '../src/services/privateStorage.service.js';
import { UPLOAD_ROOT_DIR } from '../src/middleware/upload.js';
import prescriptionRoutes from '../src/routes/prescriptions.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PNG_FIXTURE = path.join(__dirname, 'fixtures', 'synthetic_prescription.png');

describe('Legacy Upload Security (SEC-02)', () => {
  let server;
  let baseUrl;
  let tmpDir;

  before(async () => {
    tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'medicare-sec02-'));
    const app = express();
    app.use('/api/prescriptions', prescriptionRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (tmpDir) await fsPromises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it('sniffHeicContent accepts valid ISOBMFF ftyp+heic signature and rejects spoofed bytes', async () => {
    const validHeic = path.join(tmpDir, 'valid.heic');
    const ftypHeader = Buffer.from([
      0x00, 0x00, 0x00, 0x18,
      0x66, 0x74, 0x79, 0x70, // ftyp
      0x68, 0x65, 0x69, 0x63, // heic
      0x00, 0x00, 0x00, 0x00,
    ]);
    await fsPromises.writeFile(validHeic, ftypHeader);
    assert.equal(await sniffHeicContent(validHeic), 'image/heic');

    const spoofedHeic = path.join(tmpDir, 'spoofed.heic');
    await fsPromises.writeFile(spoofedHeic, Buffer.from('#!/bin/sh\necho pwned\n'));
    assert.equal(await sniffHeicContent(spoofedHeic), null);
  });

  it('rejects malicious payload disguised as image/heic and cleans up file', async () => {
    const privateBefore = new Set(fs.readdirSync(getPrivateStorageRoot()));
    const uploadsBefore = new Set(fs.readdirSync(UPLOAD_ROOT_DIR));

    const form = new FormData();
    form.append('uploadSource', 'image');
    form.append(
      'prescription',
      new Blob([Buffer.from('<script>alert(1)</script>')], { type: 'image/heic' }),
      'evil.heic'
    );

    const res = await fetch(`${baseUrl}/api/prescriptions/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(res.status, 415);

    const privateAfter = fs.readdirSync(getPrivateStorageRoot());
    const uploadsAfter = fs.readdirSync(UPLOAD_ROOT_DIR);
    assert.deepEqual(
      privateAfter.filter((f) => !privateBefore.has(f)),
      [],
      'rejected HEIC file must be deleted from PRIVATE_STORAGE_DIR'
    );
    assert.deepEqual(
      uploadsAfter.filter((f) => !uploadsBefore.has(f)),
      [],
      'legacy UPLOAD_ROOT_DIR must not receive new files'
    );
  });

  it('rejects PNG bytes declared as application/pdf (MIME mismatch)', async () => {
    const pngBytes = await fsPromises.readFile(PNG_FIXTURE);
    const form = new FormData();
    form.append('uploadSource', 'pdf');
    form.append(
      'prescription',
      new Blob([pngBytes], { type: 'application/pdf' }),
      'mismatched.pdf'
    );

    const res = await fetch(`${baseUrl}/api/prescriptions/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(res.status, 415);
  });
});
