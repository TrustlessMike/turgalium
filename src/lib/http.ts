/**
 * Shared HTTP timeout, JSON fetch, and bounded-concurrency utilities.
 * Consolidates repeated AbortController + setTimeout + worker-pool boilerplate across `src/`.
 */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

// Avoid per-call `globalThis.fetch.bind(globalThis)` closure allocations while still
// dynamically dispatching to `globalThis.fetch` (preserving test fetch stubs).
export const defaultFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

export async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = 4200,
  fetcher: FetchLike = defaultFetch,
  parentSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const onParentAbort = parentSignal ? () => controller.abort() : undefined;
  if (parentSignal && onParentAbort) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetcher(url, init ? { ...init, signal: controller.signal } : { signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

export async function fetchJsonWithTimeout<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = 4200,
  fetcher: FetchLike = defaultFetch,
  parentSignal?: AbortSignal
): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(url, init, timeoutMs, fetcher, parentSignal);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/**
 * Races primary endpoint against a staggered backup endpoint (`hedgeDelayMs`) to eliminate
 * slow-primary tail latency without doubling outbound traffic when the primary is healthy.
 */
export async function raceHedgedFailover<T>(
  urls: readonly string[],
  attempt: (url: string, signal: AbortSignal) => Promise<T>,
  opts?: { hedgeDelayMs?: number; timeoutMs?: number }
): Promise<T> {
  if (urls.length === 0) {
    throw new Error('No endpoints configured for failover.');
  }
  const hedgeDelayMs = opts?.hedgeDelayMs ?? 150;
  const timeoutMs = opts?.timeoutMs ?? 4500;
  let lastErr: unknown;
  let startIndex = 0;

  if (urls.length >= 2 && timeoutMs >= 600) {
    const delay = Math.min(hedgeDelayMs, Math.floor(timeoutMs * 0.25));
    const ctrl0 = new AbortController();
    const ctrl1 = new AbortController();

    const hedged = await new Promise<
      { won: true; value: T } | { won: false; nextIndex: number; error: unknown }
    >((resolve) => {
      let settled = false;
      let p0Done = false;
      let p1Done = false;
      let hedgedStarted = false;
      let err0: unknown;
      let err1: unknown;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (
        res: { won: true; value: T } | { won: false; nextIndex: number; error: unknown }
      ) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(res);
      };

      attempt(urls[0], ctrl0.signal).then(
        (value) => {
          p0Done = true;
          if (hedgedStarted) ctrl1.abort();
          finish({ won: true, value });
        },
        (err) => {
          p0Done = true;
          err0 = err;
          if (!hedgedStarted) {
            finish({ won: false, nextIndex: 1, error: err });
          } else if (p1Done) {
            finish({ won: false, nextIndex: 2, error: err1 ?? err });
          }
        }
      );

      timer = setTimeout(() => {
        if (settled || p0Done) return;
        hedgedStarted = true;
        attempt(urls[1], ctrl1.signal).then(
          (value) => {
            p1Done = true;
            ctrl0.abort();
            finish({ won: true, value });
          },
          (err) => {
            p1Done = true;
            err1 = err;
            if (p0Done) {
              finish({ won: false, nextIndex: 2, error: err ?? err0 });
            }
          }
        );
      }, delay);
    });

    if (hedged.won) return hedged.value;
    lastErr = hedged.error;
    startIndex = hedged.nextIndex;
  }

  for (let i = startIndex; i < urls.length; i += 1) {
    const ctrl = new AbortController();
    try {
      return await attempt(urls[i], ctrl.signal);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'All endpoints failed'));
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length));

  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, runWorker));
  return results;
}

export async function settleWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) return [];
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let cursor = 0;
  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length));

  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      try {
        results[idx] = { status: 'fulfilled', value: await worker(items[idx], idx) };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, runWorker));
  return results;
}
