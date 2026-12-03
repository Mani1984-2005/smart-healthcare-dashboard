import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const backendDir = path.join(rootDir, 'backend');
const backendPort = Number(process.env.BACKEND_PORT || 5000);

const children = [];
let shuttingDown = false;

function isPortListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function waitForBackend(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortListening(port)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function ensureBackendDependencies() {
  const expressPkg = path.join(backendDir, 'node_modules', 'express', 'package.json');
  if (fs.existsSync(expressPkg)) {
    return Promise.resolve();
  }

  if ((process.env.NODE_ENV || '').trim().toLowerCase() === 'production') {
    return Promise.reject(
      new Error('Backend dependencies are missing in production mode. Pre-install with `npm --prefix backend ci --omit=dev`.')
    );
  }

  const lockfilePath = path.join(backendDir, 'package-lock.json');
  if (!fs.existsSync(lockfilePath)) {
    return Promise.reject(
      new Error('backend/package-lock.json is missing; refusing to regenerate lockfile during dev startup.')
    );
  }

  console.log('[dev] Restoring backend dependencies from backend/package-lock.json (npm ci)...');
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  return new Promise((resolve, reject) => {
    const installer = spawn(npmCmd, ['ci', '--no-audit', '--no-fund'], {
      cwd: backendDir,
      stdio: 'inherit',
      env: { ...process.env },
    });
    installer.on('error', reject);
    installer.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Backend dependency restoration (npm ci) exited with code ${code}`));
    });
  });
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
  process.exit(exitCode);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function main() {
  const alreadyRunning = await isPortListening(backendPort);

  if (!alreadyRunning) {
    await ensureBackendDependencies();

    let backendExitCode = null;
    const backend = spawn(process.execPath, ['src/server.js'], {
      cwd: backendDir,
      stdio: 'inherit',
      env: { ...process.env },
    });
    children.push(backend);
    backend.on('exit', (code) => {
      backendExitCode = code ?? 1;
      if (!shuttingDown && code && code !== 0) {
        console.error(`[dev] Backend process exited unexpectedly with code ${code}`);
        shutdown(code);
      }
    });

    const backendReady = await waitForBackend(backendPort, 10000);
    if (!backendReady || backendExitCode !== null) {
      throw new Error(
        `Backend failed to start listening on port ${backendPort}` +
          (backendExitCode !== null ? ` (exit code ${backendExitCode})` : ' within 10s')
      );
    }
  }

  const viteBin = path.join(rootDir, 'node_modules', '.bin', 'vite');
  const vite = spawn(viteBin, ['--host', '0.0.0.0', '--port', '3000'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env },
  });
  children.push(vite);

  vite.on('exit', (code) => {
    shutdown(code ?? 0);
  });
}

main().catch((err) => {
  console.error('[dev] Failed to start development servers:', err);
  shutdown(1);
});
