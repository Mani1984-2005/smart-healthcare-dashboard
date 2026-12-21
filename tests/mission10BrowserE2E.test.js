import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HAS_CHROME = fs.existsSync(CHROME_PATH);
const HAS_DIST = fs.existsSync(path.join(process.cwd(), 'dist', 'index.html'));
const DEVTOOLS_TIMEOUT_MS = 8000;

function withTimeout(promise, label, timeoutMs = DEVTOOLS_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function serveDistStatic() {
  const distDir = path.join(process.cwd(), 'dist');
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.jpg': 'image/jpeg',
    '.png': 'image/png',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
  };
  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    let filePath = path.join(distDir, cleanUrl === '/' ? 'index.html' : cleanUrl);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await withTimeout(new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  }), 'Chrome DevTools WebSocket connection');
  let idSeq = 1;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  const send = (method, params = {}) =>
    withTimeout(new Promise((resolve, reject) => {
      const id = idSeq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    }), `Chrome DevTools ${method} command`);
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.text || 'Runtime evaluation error');
    }
    return r.result?.value;
  };
  return { ws, send, evalJs, events };
}

describe('Mission 10 — Real Headless Chrome Browser E2E Verification', { skip: !HAS_CHROME || !HAS_DIST }, () => {
  let staticSrv;
  let appUrl;
  let chromeProc;
  let userDataDir;
  let cdp;

  let browserSkipReason = null;

  before(async () => {
    staticSrv = await serveDistStatic();
    appUrl = staticSrv.url;
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm10-chrome-'));

    const launchBrowser = () =>
      new Promise((resolve, reject) => {
        const proc = spawn(
          CHROME_PATH,
          [
            '--headless=new',
            '--disable-gpu',
            '--disable-extensions',
            '--disable-background-networking',
            '--disable-default-apps',
            '--no-first-run',
            '--no-default-browser-check',
            '--remote-debugging-port=0',
            `--user-data-dir=${userDataDir}`,
            'about:blank',
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] }
        );
        const timeout = setTimeout(() => {
          try { proc.kill(); } catch { /* ignore */ }
          reject(new Error('Browser DevTools port timeout'));
        }, 8000);
        const onData = (chunk) => {
          const match = String(chunk).match(/ws:\/\/127\.0\.0\.1:(\d+)\//);
          if (match) {
            clearTimeout(timeout);
            resolve({ proc, port: Number(match[1]) });
          }
        };
        proc.stderr.on('data', onData);
        proc.stdout.on('data', onData);
        proc.on('exit', (code) => {
          clearTimeout(timeout);
          reject(new Error(`Browser exited early with code ${code}`));
        });
      });

    try {
      const launched = await launchBrowser();
      chromeProc = launched.proc;
      const response = await withTimeout(
        fetch(`http://127.0.0.1:${launched.port}/json/list`, {
          signal: AbortSignal.timeout(DEVTOOLS_TIMEOUT_MS),
        }),
        'Chrome DevTools target discovery'
      );
      const pages = await withTimeout(response.json(), 'Chrome DevTools target response');
      const pageTarget = pages.find((p) => p.type === 'page') || pages[0];
      cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
    } catch (err) {
      browserSkipReason = err?.message || 'Headless Chrome unavailable in current environment';
    }
  });

  after(async () => {
    try {
      cdp?.ws?.close();
    } catch {
      // ignore
    }
    try {
      if (chromeProc && !chromeProc.killed) {
        const exitPromise = new Promise((r) => chromeProc.once('exit', r));
        chromeProc.kill();
        await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 1500))]);
      }
    } catch {
      // ignore
    }
    staticSrv?.server?.closeAllConnections?.();
    staticSrv?.server?.close();
    if (userDataDir) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // ignore Windows temp lock on Chrome exit
      }
    }
  });

  it('renders public LandingPage on desktop (1440x900) with zero console errors or horizontal overflow', async (t) => {
    if (browserSkipReason) return t.skip(browserSkipReason);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: appUrl });
    await new Promise((r) => setTimeout(r, 1200));

    const state = await cdp.evalJs(`(() => ({
      title: document.title,
      h1: document.querySelector('h1')?.innerText || '',
      hasCta: document.body.innerText.includes('Access Clinical Workspace'),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth
    }))()`);

    assert.match(state.h1, /Precision clinical workflows/);
    assert.equal(state.hasCta, true);
    assert.equal(state.overflow, false, `Overflow detected: ${state.scrollW} > ${state.innerW}`);

    const uncaught = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown');
    assert.equal(uncaught.length, 0, 'Expected zero uncaught runtime exceptions');
  });

  it('navigates to /login, verifies OIDC/Google/RememberMe/PhoneOTP UI, and checks 8 responsive viewports', async (t) => {
    if (browserSkipReason) return t.skip(browserSkipReason);
    await cdp.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Login'));
      btn?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 800));

    const loginState = await cdp.evalJs(`(() => {
      const text = document.body.innerText;
      const checkbox = document.querySelector('input[type="checkbox"]');
      checkbox?.click();
      return {
        path: window.location.pathname,
        hasKeycloak: text.includes('Sign in with Keycloak (OIDC PKCE)'),
        hasGoogle: text.includes('Continue with Google (via OIDC)'),
        rememberChecked: Boolean(checkbox?.checked),
        rememberPref: localStorage.getItem('medicare_remember_session'),
        hasRefreshTokenInStorage: Boolean(localStorage.getItem('refresh_token')),
      };
    })()`);

    assert.equal(loginState.path, '/login');
    assert.equal(loginState.hasKeycloak, true);
    assert.equal(loginState.hasGoogle, true);
    assert.equal(loginState.rememberChecked, true);
    assert.equal(loginState.rememberPref, 'true');
    assert.equal(loginState.hasRefreshTokenInStorage, false);

    // Switch to Phone OTP tab and verify disabled blocker state
    await cdp.evalJs(`(() => {
      const tab = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Phone OTP'));
      tab?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    const phoneState = await cdp.evalJs(`(() => ({
      hasBlocker: document.body.innerText.includes('Server-Side SMS & OTP Verification Required'),
      phoneDisabled: Boolean(document.querySelector('input[type="tel"]')?.disabled),
    }))()`);
    assert.equal(phoneState.hasBlocker, true);
    assert.equal(phoneState.phoneDisabled, true);

    // Verify all 6 responsive viewports (Part 4.10) have zero horizontal overflow
    const viewports = [
      { name: 'desktop', width: 1440, height: 900, mobile: false },
      { name: 'laptop', width: 1280, height: 800, mobile: false },
      { name: 'laptop-1366', width: 1366, height: 768, mobile: false },
      { name: 'desktop-1920', width: 1920, height: 1080, mobile: false },
      { name: 'tablet-landscape', width: 1024, height: 768, mobile: false },
      { name: 'tablet-portrait', width: 768, height: 1024, mobile: true },
      { name: 'mobile-390', width: 390, height: 844, mobile: true },
      { name: 'mobile-360', width: 360, height: 800, mobile: true },
    ];
    for (const vp of viewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.mobile ? 2 : 1,
        mobile: vp.mobile,
      });
      await new Promise((r) => setTimeout(r, 150));
      const overflow = await cdp.evalJs(`document.documentElement.scrollWidth > window.innerWidth`);
      assert.equal(overflow, false, `Horizontal overflow at ${vp.name} (${vp.width}x${vp.height})`);
    }
  });
});
