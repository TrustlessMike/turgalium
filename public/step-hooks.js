// Turgalium Step-Hook Execution Engine, Speculative Pre-Warmer & Instant Client SWR Cache
// Pure ES module (browser + Node testable). Strictly non-custodial, 0% protocol fee.

const CLIENT_SWR_PREFIX = 'turgalium_swr_v1:';
const CLIENT_SWR_INDEX_KEY = 'turgalium_swr_v1:__index__';
const CLIENT_SWR_MAX_AGE_MS = 180_000; // 3 minutes stale-while-revalidate window
const CLIENT_SWR_MAX_ENTRIES = 5;

const ULTRA_FAST_CHAINS = new Set([
  'arbitrum',
  'monad',
  'sonic',
  'hyperevm',
  'base',
  'optimism',
  'unichain',
  'ink',
  'worldchain',
  'blast',
  'solana',
]);

const FAST_CHAINS = new Set([
  'polygon',
  'avalanche',
  'bnb',
  'linea',
  'scroll',
  'mantle',
  'zksync',
  'berachain',
  'gnosis',
]);

/**
 * Chain-block-time-aware adaptive receipt / EIP-5792 status polling schedule (ms).
 * Replaces flat 1500-2000ms sleeps with sub-second initial checks on fast chains.
 */
export function getAdaptivePollScheduleMs(chain) {
  const key = String(chain || '').toLowerCase();
  if (ULTRA_FAST_CHAINS.has(key)) {
    return [250, 350, 500, 750, 1000, 1200];
  }
  if (FAST_CHAINS.has(key)) {
    return [400, 600, 900, 1200, 1500];
  }
  return [750, 1200, 1800, 2500];
}

function getSafeStorage(storageOverride) {
  if (storageOverride) return storageOverride;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Private browsing or blocked storage
  }
  return null;
}

function buildSwrStorageKey(family, address) {
  return `${CLIENT_SWR_PREFIX}${String(family || 'evm').toLowerCase()}:${String(address || '').trim().toLowerCase()}`;
}

/**
 * Reads an instant (<1ms) cached workspace hydration snapshot for SWR rendering.
 * Returns null if missing, corrupt, or older than CLIENT_SWR_MAX_AGE_MS.
 */
export function readClientHydrateSnapshot(family, address, opts = {}) {
  const store = getSafeStorage(opts.storage);
  if (!store || !address) return null;
  const key = buildSwrStorageKey(family, address);
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.scan || !parsed.plan || parsed.scan?.mode === 'preset') {
      return null;
    }
    const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();
    const maxAgeMs = typeof opts.maxAgeMs === 'number' ? opts.maxAgeMs : CLIENT_SWR_MAX_AGE_MS;
    const savedAt = Number(parsed.savedAt || 0);
    if (!Number.isFinite(savedAt) || savedAt <= 0 || nowMs - savedAt > maxAgeMs) {
      store.removeItem(key);
      return null;
    }
    return {
      ...parsed,
      ageMs: Math.max(0, nowMs - savedAt),
      fromClientSwr: true,
    };
  } catch {
    return null;
  }
}

/**
 * Stores a non-sensitive workspace hydration snapshot in bounded LRU localStorage
 * so reloads & revisits render in <2ms while fresh live RPC state revalidates silently.
 */
export function writeClientHydrateSnapshot(family, address, payload, opts = {}) {
  const store = getSafeStorage(opts.storage);
  if (!store || !address || !payload?.scan || !payload?.plan) return false;
  // Never cache demo presets under real wallet keys
  if (payload.scan?.mode === 'preset') return false;

  const key = buildSwrStorageKey(family, address);
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();
  const compact = {
    version: 1,
    savedAt: nowMs,
    family: String(family || 'evm').toLowerCase(),
    address: String(address).trim(),
    scan: payload.scan,
    plan: payload.plan,
    preservation: payload.preservation ?? null,
    solanaBalances: payload.solanaBalances ?? null,
    solanaOverview: payload.solanaOverview ?? null,
  };

  try {
    const serialized = JSON.stringify(compact);
    if (serialized.length > 450_000) return false; // Guard localStorage budget
    store.setItem(key, serialized);

    let index = [];
    try {
      const idxRaw = store.getItem(CLIENT_SWR_INDEX_KEY);
      index = idxRaw ? JSON.parse(idxRaw) : [];
      if (!Array.isArray(index)) index = [];
    } catch {
      index = [];
    }
    index = [key, ...index.filter((k) => k !== key)];
    while (index.length > CLIENT_SWR_MAX_ENTRIES) {
      const evicted = index.pop();
      if (evicted) {
        try {
          store.removeItem(evicted);
        } catch {
          // ignore
        }
      }
    }
    store.setItem(CLIENT_SWR_INDEX_KEY, JSON.stringify(index));
    return true;
  } catch {
    return false;
  }
}

export function clearClientHydrateSnapshots(opts = {}) {
  const store = getSafeStorage(opts.storage);
  if (!store) return;
  try {
    const idxRaw = store.getItem(CLIENT_SWR_INDEX_KEY);
    const index = idxRaw ? JSON.parse(idxRaw) : [];
    if (Array.isArray(index)) {
      for (const k of index) {
        try {
          store.removeItem(k);
        } catch {
          // ignore
        }
      }
    }
    store.removeItem(CLIENT_SWR_INDEX_KEY);
  } catch {
    // ignore
  }
}

/**
 * In-memory speculative pre-warmer with TTL + in-flight promise coalescing.
 * Pre-warms `prepare-chain-batch` and `flash-unwind-plan` immediately after hydrate so
 * clicking Sweep or Flash Unwind hits <1ms in-memory hot data instead of waiting 1-3s.
 */
export function createSpeculativePrewarmer({
  batchTtlMs = 25_000,
  flashTtlMs = 15_000,
  nowFn = () => Date.now(),
} = {}) {
  const batchEntries = new Map();
  const batchInFlight = new Map();
  const flashEntries = new Map();
  const flashInFlight = new Map();

  function getFresh(map, key, ttlMs) {
    const entry = map.get(key);
    if (!entry) return null;
    if (nowFn() - entry.ts > ttlMs) {
      map.delete(key);
      return null;
    }
    return entry.value;
  }

  async function prewarmChainBatch(fingerprint, fetcher) {
    if (!fingerprint || typeof fetcher !== 'function') return null;
    const cached = getFresh(batchEntries, fingerprint, batchTtlMs);
    if (cached) return cached;
    if (batchInFlight.has(fingerprint)) return batchInFlight.get(fingerprint);

    const p = Promise.resolve()
      .then(() => fetcher())
      .then((res) => {
        if (res && Array.isArray(res.calls) && res.calls.length > 0) {
          batchEntries.set(fingerprint, { value: res, ts: nowFn() });
          if (batchEntries.size > 16) {
            const oldestKey = batchEntries.keys().next().value;
            if (oldestKey) batchEntries.delete(oldestKey);
          }
        }
        return res;
      })
      .catch(() => null)
      .finally(() => {
        batchInFlight.delete(fingerprint);
      });
    batchInFlight.set(fingerprint, p);
    return p;
  }

  async function consumeChainBatch(fingerprint) {
    if (!fingerprint) return null;
    const cached = getFresh(batchEntries, fingerprint, batchTtlMs);
    if (cached) return cached;
    if (batchInFlight.has(fingerprint)) {
      return await batchInFlight.get(fingerprint);
    }
    return null;
  }

  async function prewarmFlashUnwindPlan(key, fetcher) {
    if (!key || typeof fetcher !== 'function') return null;
    const cached = getFresh(flashEntries, key, flashTtlMs);
    if (cached) return cached;
    if (flashInFlight.has(key)) return flashInFlight.get(key);

    const p = Promise.resolve()
      .then(() => fetcher())
      .then((res) => {
        if (res && res.supported === true) {
          flashEntries.set(key, { value: res, ts: nowFn() });
          if (flashEntries.size > 8) {
            const oldestKey = flashEntries.keys().next().value;
            if (oldestKey) flashEntries.delete(oldestKey);
          }
        }
        return res;
      })
      .catch(() => null)
      .finally(() => {
        flashInFlight.delete(key);
      });
    flashInFlight.set(key, p);
    return p;
  }

  async function consumeFlashUnwindPlan(key) {
    if (!key) return null;
    const cached = getFresh(flashEntries, key, flashTtlMs);
    if (cached) return cached;
    if (flashInFlight.has(key)) {
      return await flashInFlight.get(key);
    }
    return null;
  }

  function clearAll() {
    batchEntries.clear();
    batchInFlight.clear();
    flashEntries.clear();
    flashInFlight.clear();
  }

  function stats() {
    return {
      warmBatches: batchEntries.size,
      inFlightBatches: batchInFlight.size,
      warmFlashPlans: flashEntries.size,
      inFlightFlashPlans: flashInFlight.size,
    };
  }

  return {
    prewarmChainBatch,
    consumeChainBatch,
    prewarmFlashUnwindPlan,
    consumeFlashUnwindPlan,
    clearAll,
    stats,
  };
}

/**
 * Deterministic Step-Hook Execution Pipeline Runner.
 * Runs ordered steps with lifecycle hooks (`onBeforeStep`, `onStepConfirmed`, `onStepFailed`,
 * `onPipelineComplete`), dependency-safe fail-closed aborts, and background pre-warming of step N+1.
 */
export function createStepHookRunner(hooks = {}) {
  return {
    async run(steps, context = {}) {
      const list = Array.isArray(steps) ? steps : [];
      const results = new Map();
      const failedIds = new Set();
      const summary = {
        total: list.length,
        succeeded: 0,
        failed: 0,
        skipped: 0,
        aborted: false,
        steps: [],
      };

      for (let i = 0; i < list.length; i++) {
        const step = list[i];
        const deps = Array.isArray(step.dependsOn) ? step.dependsOn : [];
        const blockedBy = deps.find((d) => failedIds.has(d));
        if (blockedBy) {
          failedIds.add(step.id);
          summary.skipped += 1;
          const rec = {
            id: step.id,
            status: 'skipped',
            reason: `Aborted because prerequisite step "${blockedBy}" failed.`,
          };
          summary.steps.push(rec);
          results.set(step.id, rec);
          await hooks.onStepSkipped?.(step, rec, context);
          continue;
        }

        // Speculatively pre-warm next step's hook while this step runs
        const nextStep = list[i + 1];
        if (nextStep && typeof nextStep.prewarm === 'function') {
          Promise.resolve().then(() => nextStep.prewarm(context)).catch(() => {});
        }

        const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        try {
          await hooks.onBeforeStep?.(step, i, list.length, context);
          const output = typeof step.run === 'function' ? await step.run(context, results) : null;
          const durationMs = Math.max(
            0,
            Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) / 100
          );
          const rec = { id: step.id, status: 'confirmed', durationMs, output };
          summary.succeeded += 1;
          summary.steps.push(rec);
          results.set(step.id, rec);
          await hooks.onStepConfirmed?.(step, rec, context);
        } catch (err) {
          const durationMs = Math.max(
            0,
            Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) / 100
          );
          const message = err instanceof Error ? err.message : String(err || 'Step failed');
          failedIds.add(step.id);
          summary.failed += 1;
          const rec = { id: step.id, status: 'failed', durationMs, error: message, rawError: err };
          summary.steps.push(rec);
          results.set(step.id, rec);
          await hooks.onStepFailed?.(step, rec, context);
          if (step.abortPipelineOnError) {
            summary.aborted = true;
            break;
          }
        }
      }

      await hooks.onPipelineComplete?.(summary, context);
      return summary;
    },
  };
}
