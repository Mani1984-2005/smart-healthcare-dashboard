import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { createRateLimiter } from '../src/middleware/rateLimiters.js';

describe('Health Endpoint Rate Limiting (Task 5)', () => {
  it('allows /api/health/live and /api/health/ready past apiLimiter while rate-limiting clinical routes', async () => {
    const app = express();
    const strictApiLimiter = createRateLimiter({
      max: 2,
      message: 'Too many requests',
      skip: (req) => req.path === '/health/live' || req.path === '/health/ready',
    });

    app.use('/api', strictApiLimiter);
    app.get('/api/health/live', (_req, res) => res.json({ status: 'alive' }));
    app.get('/api/health/ready', (_req, res) => res.json({ status: 'ready' }));
    app.get('/api/patients', (_req, res) => res.json({ ok: true }));

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      for (let i = 0; i < 5; i += 1) {
        const liveRes = await fetch(`${baseUrl}/api/health/live`);
        assert.equal(liveRes.status, 200);
        const readyRes = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(readyRes.status, 200);
      }

      assert.equal((await fetch(`${baseUrl}/api/patients`)).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/patients`)).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/patients`)).status, 429);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
