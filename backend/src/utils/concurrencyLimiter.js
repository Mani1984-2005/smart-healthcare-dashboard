import { AppError } from './AppError.js';

function createAbortError(message, code = 'OCR_ABORTED') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = code;
  return err;
}

/**
 * Zero-dependency bounded concurrency limiter with single-release semantics,
 * AbortSignal cancellation while queued, and bounded queue wait timeout.
 */
export function createConcurrencyLimiter({
  maxConcurrent = 2,
  maxQueueWaitMs = 15000,
  busyCode = 'OCR_BUSY',
  busyMessage = 'OCR service is busy. Please retry shortly.',
} = {}) {
  let limit = Math.max(1, Number.isFinite(Number(maxConcurrent)) ? Math.floor(Number(maxConcurrent)) : 2);
  let waitMs = Math.max(100, Number.isFinite(Number(maxQueueWaitMs)) ? Math.floor(Number(maxQueueWaitMs)) : 15000);
  let active = 0;
  const queue = [];

  function makeSingleRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
      drain();
    };
  }

  function drain() {
    while (active < limit && queue.length > 0) {
      const waiter = queue.shift();
      if (waiter.settled) continue;
      waiter.settleGrant();
    }
  }

  function acquire({ signal } = {}) {
    if (signal?.aborted) {
      return Promise.reject(
        createAbortError(
          signal.reason?.message || 'Operation aborted before acquiring concurrency slot.',
          'OCR_ABORTED'
        )
      );
    }

    if (active < limit) {
      active += 1;
      return Promise.resolve(makeSingleRelease());
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        settled: false,
        settleGrant: null,
      };

      let timer = null;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
        const idx = queue.indexOf(waiter);
        if (idx !== -1) {
          queue.splice(idx, 1);
        }
      };

      const onAbort = () => {
        if (waiter.settled) return;
        waiter.settled = true;
        cleanup();
        reject(
          createAbortError(
            signal.reason?.message || 'Operation aborted while waiting for concurrency slot.',
            'OCR_ABORTED'
          )
        );
      };

      waiter.settleGrant = () => {
        if (waiter.settled) return;
        waiter.settled = true;
        cleanup();
        active += 1;
        resolve(makeSingleRelease());
      };

      timer = setTimeout(() => {
        if (waiter.settled) return;
        waiter.settled = true;
        cleanup();
        reject(new AppError(busyMessage, 503, busyCode));
      }, waitMs);
      timer.unref?.();

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      queue.push(waiter);
    });
  }

  async function run(fn, { signal } = {}) {
    const release = await acquire({ signal });
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function configure({ maxConcurrent: nextMax, maxQueueWaitMs: nextWait } = {}) {
    if (nextMax !== undefined) {
      limit = Math.max(1, Number.isFinite(Number(nextMax)) ? Math.floor(Number(nextMax)) : limit);
    }
    if (nextWait !== undefined) {
      waitMs = Math.max(50, Number.isFinite(Number(nextWait)) ? Math.floor(Number(nextWait)) : waitMs);
    }
    drain();
  }

  function getStats() {
    return {
      active,
      queued: queue.length,
      maxConcurrent: limit,
      maxQueueWaitMs: waitMs,
    };
  }

  return { acquire, run, configure, getStats };
}
