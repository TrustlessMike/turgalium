/**
 * Shared HTTP timeout, JSON fetch, bounded-concurrency, and runtime dispatcher safety utilities.
 * Consolidates repeated AbortController + setTimeout + worker-pool boilerplate across `src/`.
 */

const UNDICI_GLOBAL_DISPATCHER_V2 = Symbol.for('undici.globalDispatcher.2');
const UNDICI_GLOBAL_DISPATCHER_V1 = Symbol.for('undici.globalDispatcher.1');
const SAFE_HTTP_DISPATCHER_MARKER = Symbol.for('turgalium.undici.h2Disabled');

interface UndiciDispatcherLike {
  constructor?: (new (options?: Record<string, unknown>) => UndiciDispatcherLike) & { name?: string };
  closed?: boolean;
  destroyed?: boolean;
  close?: () => Promise<void> | void;
  [key: symbol]: unknown;
}

export interface SafeHttpDispatcherResult {
  configured: boolean;
  alreadyConfigured: boolean;
  allowH2: boolean | null;
  dispatcherSymbol: string | null;
  reason:
    | 'configured'
    | 'already_configured'
    | 'no_undici_dispatcher'
    | 'custom_dispatcher'
    | 'error';
  constructorName?: string;
  error?: string;
}

function isObjectRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === 'object' && value !== null;
}

function findOwnSymbolValue(target: object, description: string): unknown {
  for (const sym of Object.getOwnPropertySymbols(target)) {
    if (sym.description === description) {
      return (target as Record<symbol, unknown>)[sym];
    }
  }
  return undefined;
}

function readAgentOptions(dispatcher: object): Record<string, unknown> | undefined {
  const opts = findOwnSymbolValue(dispatcher, 'options');
  return isObjectRecord(opts) ? (opts as Record<string, unknown>) : undefined;
}

function isH2AlreadyDisabled(dispatcher: UndiciDispatcherLike): boolean {
  if (dispatcher[SAFE_HTTP_DISPATCHER_MARKER] === true) return true;
  const opts = readAgentOptions(dispatcher);
  return opts?.allowH2 === false;
}

/**
 * Mitigates a Node 26 (`undici 8.x` + `nghttp2 1.70`) runtime deadlock where concurrent outbound
 * `fetch()` requests with `AbortController` timeouts can enter an infinite native HTTP/2 write
 * loop (`Http2Session::SendPendingData -> nghttp2_session_mem_send2`), ballooning RSS to 7–14 GB
 * and permanently freezing the server event loop.
 *
 * Idempotently replaces Node's built-in default `undici` global `Agent` dispatcher with an
 * instance of the exact same `Agent` constructor configured with `{ allowH2: false }` (HTTP/1.1
 * only) — zero external dependencies, preserves existing safe Agent options/factory, never
 * clobbers custom dispatchers (e.g. `MockAgent`/`ProxyAgent`), and never throws.
 */
export function configureSafeGlobalHttpDispatcher(opts?: {
  globalObject?: Record<PropertyKey, unknown>;
}): SafeHttpDispatcherResult {
  try {
    const globalObj = (opts?.globalObject ?? globalThis) as Record<PropertyKey, unknown>;
    const usingRealGlobal = globalObj === (globalThis as unknown as Record<PropertyKey, unknown>);

    // Node lazily initializes undici's globalDispatcher symbols on first Web Fetch global usage.
    // Instantiating a local Request object materializes them synchronously with zero network I/O.
    if (
      usingRealGlobal &&
      globalObj[UNDICI_GLOBAL_DISPATCHER_V2] === undefined &&
      globalObj[UNDICI_GLOBAL_DISPATCHER_V1] === undefined &&
      typeof globalThis.Request === 'function' &&
      typeof globalThis.fetch === 'function'
    ) {
      try {
        void new globalThis.Request('http://127.0.0.1');
      } catch {
        // Ignore non-Node Request implementations
      }
    }

    const v2 = globalObj[UNDICI_GLOBAL_DISPATCHER_V2];
    const v1 = globalObj[UNDICI_GLOBAL_DISPATCHER_V1];
    const targetSymbol =
      v2 !== undefined
        ? UNDICI_GLOBAL_DISPATCHER_V2
        : v1 !== undefined
          ? UNDICI_GLOBAL_DISPATCHER_V1
          : null;

    if (!targetSymbol) {
      return {
        configured: false,
        alreadyConfigured: false,
        allowH2: null,
        dispatcherSymbol: null,
        reason: 'no_undici_dispatcher',
      };
    }

    const current = globalObj[targetSymbol];
    if (!isObjectRecord(current)) {
      return {
        configured: false,
        alreadyConfigured: false,
        allowH2: null,
        dispatcherSymbol: targetSymbol.description ?? null,
        reason: 'no_undici_dispatcher',
      };
    }

    const dispatcher = current as unknown as UndiciDispatcherLike;
    if (isH2AlreadyDisabled(dispatcher)) {
      return {
        configured: true,
        alreadyConfigured: true,
        allowH2: false,
        dispatcherSymbol: targetSymbol.description ?? null,
        reason: 'already_configured',
        constructorName: dispatcher.constructor?.name,
      };
    }

    const AgentCtor = dispatcher.constructor;
    const ctorName = typeof AgentCtor === 'function' ? AgentCtor.name : '';
    if (typeof AgentCtor !== 'function' || ctorName !== 'Agent') {
      return {
        configured: false,
        alreadyConfigured: false,
        allowH2: null,
        dispatcherSymbol: targetSymbol.description ?? null,
        reason: 'custom_dispatcher',
        constructorName: ctorName || 'unknown',
      };
    }

    const existingOpts = readAgentOptions(dispatcher);
    const existingFactory = findOwnSymbolValue(dispatcher, 'factory');
    const nextOptions: Record<string, unknown> = {
      ...(existingOpts ?? {}),
      ...(typeof existingFactory === 'function' ? { factory: existingFactory } : {}),
      allowH2: false,
    };

    if (
      nextOptions.connect &&
      typeof nextOptions.connect === 'object' &&
      typeof nextOptions.connect !== 'function'
    ) {
      nextOptions.connect = {
        ...(nextOptions.connect as Record<string, unknown>),
        allowH2: false,
      };
    }

    const replacement = new AgentCtor(nextOptions);
    Object.defineProperty(replacement, SAFE_HTTP_DISPATCHER_MARKER, {
      value: true,
      configurable: true,
    });

    globalObj[targetSymbol] = replacement;

    // Keep Node 26's legacy Dispatcher1Wrapper (undici.globalDispatcher.1) synchronized with v2
    // so legacy undici v1 consumers never dispatch against the gracefully closed old Agent.
    if (targetSymbol === UNDICI_GLOBAL_DISPATCHER_V2 && isObjectRecord(v1)) {
      const v1Ctor = v1.constructor;
      if (
        typeof v1Ctor === 'function' &&
        typeof v1Ctor.name === 'string' &&
        v1Ctor.name.includes('Dispatcher1Wrapper')
      ) {
        try {
          globalObj[UNDICI_GLOBAL_DISPATCHER_V1] = new (v1Ctor as new (
            inner: unknown
          ) => unknown)(replacement);
        } catch {
          // Non-fatal: v2 global dispatcher (used by globalThis.fetch) is already hardened.
        }
      }
    }

    // Gracefully close the replaced default dispatcher (drains any in-flight work; immediate if idle).
    if (typeof dispatcher.close === 'function' && !dispatcher.closed && !dispatcher.destroyed) {
      try {
        void Promise.resolve(dispatcher.close()).catch(() => {});
      } catch {
        // Never fail startup on cleanup of replaced dispatcher
      }
    }

    return {
      configured: true,
      alreadyConfigured: false,
      allowH2: false,
      dispatcherSymbol: targetSymbol.description ?? null,
      reason: 'configured',
      constructorName: ctorName,
    };
  } catch (err) {
    return {
      configured: false,
      alreadyConfigured: false,
      allowH2: null,
      dispatcherSymbol: null,
      reason: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// Auto-harden Node's global undici dispatcher immediately when any module imports `src/lib/http.ts`
// (covers `src/server/index.ts`, Vercel `api/index.mjs` via `dist/src/server/app.js`, MCP, and tests).
configureSafeGlobalHttpDispatcher();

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
