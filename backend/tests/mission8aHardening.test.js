import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';

import {
  gracefulShutdown,
  handleUncaughtException,
  __resetLifecycleForTests,
} from '../src/server.js';
import { terminateOcrWorker } from '../src/services/ocr.service.js';
import {
  recordAudit,
  auditContextFromRequest,
  getAuditFailureCount,
  __resetAuditMetricsForTests,
} from '../src/services/audit.service.js';
import pool from '../src/config/db.js';
import prescriptionUploadsRoutes from '../src/routes/prescriptionUploads.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import {
  insertUpload,
  insertAuditEntry,
  withTransaction,
} from '../src/services/prescriptionUploads.service.js';

describe('Mission 8A — Backend Lifecycle, Audit Integrity & OCR GET Hardening', () => {
  before(async () => {
    await pool.query('SELECT 1');
  });

  it('Task 1: handleUncaughtException closes server/DB, terminates OCR worker, deduplicates shutdown, and exits 1', async () => {
    __resetLifecycleForTests();
    const calls = { close: 0, ocr: 0, db: 0, exits: [] };
    const fakeServer = { close: (cb) => { calls.close += 1; cb(); } };
    const fakePool = { end: async () => { calls.db += 1; } };
    const fakeOcr = async () => { calls.ocr += 1; };
    const fakeExit = (code) => { calls.exits.push(code); };

    const p1 = handleUncaughtException(new Error('boom'), {
      server: fakeServer,
      dbPool: fakePool,
      terminateOcrFn: fakeOcr,
      exitFn: fakeExit,
    });
    const p2 = gracefulShutdown('SIGTERM', {
      server: fakeServer,
      dbPool: fakePool,
      terminateOcrFn: fakeOcr,
      exitFn: fakeExit,
    });
    await Promise.all([p1, p2]);

    assert.equal(calls.close, 1);
    assert.equal(calls.ocr, 1);
    assert.equal(calls.db, 1);
    assert.deepEqual(calls.exits, [1]);
  });

  it('Task 2: gracefulShutdown handles OCR worker errors & hung workers without hanging and exits 0 on SIGTERM', async () => {
    __resetLifecycleForTests();
    const exits = [];
    await gracefulShutdown('SIGTERM', {
      server: { close: (cb) => cb() },
      dbPool: { end: async () => {} },
      terminateOcrFn: async () => { throw new Error('worker crashed'); },
      exitFn: (c) => exits.push(c),
    });
    assert.deepEqual(exits, [0]);

    __resetLifecycleForTests();
    const exitsTimeout = [];
    await gracefulShutdown('SIGINT', {
      server: { close: (cb) => cb() },
      dbPool: { end: async () => {} },
      terminateOcrFn: () => new Promise(() => {}), // never resolves
      ocrTerminateTimeoutMs: 30,
      exitFn: (c) => exitsTimeout.push(c),
    });
    assert.deepEqual(exitsTimeout, [0]);

    // Safe no-op when no worker is initialized
    await terminateOcrWorker();
    await terminateOcrWorker();
  });

  it('Task 3: auditContextFromRequest derives trusted req.hospitalId, persists hospital_id, and counts failures', async () => {
    __resetAuditMetricsForTests();
    const hospId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO hospitals (id, name, code) VALUES ($1, 'Mission 8A Hospital', $2) ON CONFLICT (id) DO NOTHING`,
      [hospId, `M8A-${hospId.slice(0, 8)}`]
    );
    const fakeReq = {
      ip: '127.0.0.1',
      headers: {
        'user-agent': 'mission8a-test',
        'x-hospital-id': crypto.randomUUID(), // untrusted client header must be ignored
      },
      hospitalId: hospId,
    };

    const ctx = auditContextFromRequest(fakeReq);
    assert.equal(ctx.hospitalId, hospId);

    const ok = await recordAudit({
      action: 'PRESCRIPTION_VIEWED',
      details: { testMarker: 'mission8a' },
      ...ctx,
    });
    assert.equal(ok, true);

    const { rows } = await pool.query(
      `SELECT hospital_id FROM audit_logs WHERE action = 'PRESCRIPTION_VIEWED' AND hospital_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [hospId]
    );
    assert.equal(rows[0].hospital_id, hospId);

    // Simulated DB failure increments operational failure counter and returns false without throwing
    const beforeFail = getAuditFailureCount();
    const failOk = await recordAudit(
      { action: 'PRESCRIPTION_VIEWED', ...ctx },
      { query: async () => { throw new Error('db down'); } }
    );
    assert.equal(failOk, false);
    assert.equal(getAuditFailureCount(), beforeFail + 1);
  });

  it('Task 4: GET /api/prescription-uploads/:id hoists ocrWarnings, truncated, and pagesProcessed from OCR_COMPLETED audit', async () => {
    const uploadId = await withTransaction(async (client) => {
      const row = await insertUpload(client, {
        originalFilename: 'multi-page.pdf',
        storedFilename: `test-${Date.now()}.pdf`,
        filePath: '/tmp/nonexistent.pdf',
        fileSizeBytes: 1024,
        mimeType: 'application/pdf',
        uploadSource: 'pdf',
        checksumSha256: crypto.createHash('sha256').update(crypto.randomUUID()).digest('hex'),
        imageWidth: null,
        imageHeight: null,
        patientId: null,
        doctorId: null,
        hospitalId: null,
      });
      await insertAuditEntry(client, {
        uploadId: row.id,
        action: 'OCR_COMPLETED',
        details: {
          engine: 'PaddleOCR (scanned-pdf)',
          pageCount: 15,
          pagesProcessed: 10,
          truncated: true,
          warnings: [
            'Scanned PDF has 15 pages; only the first 10 pages were processed (limit: 10). Remaining pages were not processed.',
          ],
        },
        actorLabel: 'test',
        ipAddress: '127.0.0.1',
        userAgent: 'mission8a-test',
      });
      return row.id;
    });

    const app = express();
    app.use('/api/prescription-uploads', prescriptionUploadsRoutes);
    app.use(errorHandler);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      const res = await fetch(`${baseUrl}/api/prescription-uploads/${uploadId}`);
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.data.pagesProcessed, 10);
      assert.equal(json.data.truncated, true);
      assert.equal(json.data.ocrWarnings.length, 1);
      assert.match(json.data.ocrWarnings[0], /only the first 10 pages were processed/i);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
