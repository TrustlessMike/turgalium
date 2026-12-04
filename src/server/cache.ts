/**
 * Bounded LRU + TTL cache to prevent unbounded memory growth / DoS
 * in in-memory caches such as `scanCache`.
 */
export interface BoundedTtlCacheOptions {
  maxEntries: number;
  ttlMs: number;
  nowMs?: () => number;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
  seq: number;
}

export class BoundedTtlCache<K, V> {
  private readonly store = new Map<K, CacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly nowMs: () => number;

  // Monotonic FIFO expiration queue (O(1) amortized TTL pruning independent of LRU reordering)
  private expiryKeys: K[] = [];
  private expiryTimes: number[] = [];
  private expirySeqs: number[] = [];
  private expiryHead = 0;
  private nextSeq = 1;
  private lastExpiresAt = -Infinity;
  private expirySorted = true;

  constructor(opts: BoundedTtlCacheOptions) {
    const rawMax = Number.isFinite(opts.maxEntries) ? opts.maxEntries : 1;
    const rawTtl = Number.isFinite(opts.ttlMs) ? opts.ttlMs : 1;
    this.maxEntries = Math.max(1, Math.floor(rawMax));
    this.ttlMs = Math.max(1, Math.floor(rawTtl));
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  get size(): number {
    this.pruneExpired();
    return this.store.size;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (this.nowMs() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU order on hit
    if (this.store.size > 1) {
      this.store.delete(key);
      this.store.set(key, entry);
    }
    return entry.value;
  }

  has(key: K): boolean {
    return this.get(key) !== undefined;
  }

  set(key: K, value: V): this {
    const now = this.nowMs();
    const expiresAt = now + this.ttlMs;
    const seq = this.nextSeq++;

    // Only prune expired entries on set() when approaching/at capacity (expired items are rejected on get/size/iter)
    if (
      this.store.size >= this.maxEntries &&
      (!this.expirySorted || (this.expiryHead < this.expiryTimes.length && now >= this.expiryTimes[this.expiryHead]))
    ) {
      this.pruneExpired(now);
    }

    this.store.delete(key);
    this.store.set(key, { value, expiresAt, seq });

    if (expiresAt < this.lastExpiresAt) {
      this.expirySorted = false;
    } else {
      this.lastExpiresAt = expiresAt;
      this.expiryKeys.push(key);
      this.expiryTimes.push(expiresAt);
      this.expirySeqs.push(seq);
    }

    if (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    // Periodically compact dead queue slots from overwritten/evicted keys
    if (this.expirySorted && this.expiryKeys.length > this.maxEntries * 4 + 256) {
      this.compactExpiryQueue();
    }
    return this;
  }

  delete(key: K): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
    this.expiryKeys = [];
    this.expiryTimes = [];
    this.expirySeqs = [];
    this.expiryHead = 0;
    this.lastExpiresAt = -Infinity;
    this.expirySorted = true;
  }

  values(): IterableIterator<V> {
    this.pruneExpired();
    const list: V[] = [];
    for (const entry of this.store.values()) {
      list.push(entry.value);
    }
    return list[Symbol.iterator]();
  }

  entries(): IterableIterator<[K, V]> {
    this.pruneExpired();
    const list: Array<[K, V]> = [];
    for (const [k, entry] of this.store.entries()) {
      list.push([k, entry.value]);
    }
    return list[Symbol.iterator]();
  }

  pruneExpired(now = this.nowMs()): number {
    if (this.store.size === 0) {
      if (this.expiryKeys.length > 0) {
        this.expiryKeys = [];
        this.expiryTimes = [];
        this.expirySeqs = [];
        this.expiryHead = 0;
        this.lastExpiresAt = -Infinity;
        this.expirySorted = true;
      }
      return 0;
    }

    if (!this.expirySorted) {
      let removed = 0;
      for (const [key, entry] of this.store.entries()) {
        if (now >= entry.expiresAt) {
          this.store.delete(key);
          removed += 1;
        }
      }
      return removed;
    }

    let removed = 0;
    const keys = this.expiryKeys;
    const times = this.expiryTimes;
    const seqs = this.expirySeqs;
    const len = times.length;
    let head = this.expiryHead;

    while (head < len && times[head] <= now) {
      const k = keys[head];
      const entry = this.store.get(k);
      if (entry !== undefined && entry.seq === seqs[head]) {
        this.store.delete(k);
        removed += 1;
      }
      head += 1;
    }

    this.expiryHead = head;
    if (head === len) {
      this.expiryKeys = [];
      this.expiryTimes = [];
      this.expirySeqs = [];
      this.expiryHead = 0;
    } else if (head >= 1024 && head * 2 >= len) {
      this.expiryKeys = keys.slice(head);
      this.expiryTimes = times.slice(head);
      this.expirySeqs = seqs.slice(head);
      this.expiryHead = 0;
    }

    return removed;
  }

  private compactExpiryQueue(): void {
    const newKeys: K[] = [];
    const newTimes: number[] = [];
    const newSeqs: number[] = [];
    for (let i = this.expiryHead; i < this.expiryKeys.length; i += 1) {
      const k = this.expiryKeys[i];
      const entry = this.store.get(k);
      if (entry !== undefined && entry.seq === this.expirySeqs[i]) {
        newKeys.push(k);
        newTimes.push(this.expiryTimes[i]);
        newSeqs.push(this.expirySeqs[i]);
      }
    }
    this.expiryKeys = newKeys;
    this.expiryTimes = newTimes;
    this.expirySeqs = newSeqs;
    this.expiryHead = 0;
  }
}

/**
 * In-flight promise coalescer with optional BoundedTtlCache backing.
 * Concurrent identical callers share a single upstream request; completed values
 * are optionally cached for the cache's TTL while `refresh: true` bypasses both
 * cache reads and existing in-flight promises.
 */
export class InFlightCoalescer<K, V> {
  private readonly inFlight = new Map<K, Promise<V>>();
  private readonly cache?: BoundedTtlCache<K, V>;

  constructor(cache?: BoundedTtlCache<K, V>) {
    this.cache = cache;
  }

  get inFlightSize(): number {
    return this.inFlight.size;
  }

  getCached(key: K): V | undefined {
    return this.cache?.get(key);
  }

  clear(): void {
    this.inFlight.clear();
    this.cache?.clear();
  }

  async run(
    key: K,
    factory: () => Promise<V>,
    opts?: { refresh?: boolean; cachePredicate?: (value: V) => boolean }
  ): Promise<{ value: V; cached: boolean; coalesced: boolean }> {
    const refresh = Boolean(opts?.refresh);

    if (!refresh && this.cache) {
      const hit = this.cache.get(key);
      if (hit !== undefined) {
        return { value: hit, cached: true, coalesced: false };
      }
    }

    if (!refresh) {
      const existing = this.inFlight.get(key);
      if (existing) {
        const value = await existing;
        return { value, cached: false, coalesced: true };
      }
    }

    let promise!: Promise<V>;
    promise = (async () => {
      try {
        const value = await factory();
        if (this.cache && (!opts?.cachePredicate || opts.cachePredicate(value))) {
          this.cache.set(key, value);
        }
        return value;
      } finally {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      }
    })();

    this.inFlight.set(key, promise);
    const value = await promise;
    return { value, cached: false, coalesced: false };
  }
}

export interface SwrCacheOptions {
  maxEntries: number;
  freshTtlMs: number;
  /** Extra stale-while-revalidate window AFTER freshTtlMs expires (defaults to 3x freshTtlMs). */
  staleTtlMs?: number;
  nowMs?: () => number;
}

export type SwrCacheStatus = 'hit' | 'stale' | 'coalesced' | 'miss';

export interface SwrCacheResult<V> {
  value: V;
  status: SwrCacheStatus;
  cached: boolean;
  stale: boolean;
  coalesced: boolean;
  ageMs: number;
  freshTtlMs: number;
}

interface SwrEntry<V> {
  value: V;
  createdAt: number;
  freshUntil: number;
  staleUntil: number;
}

export interface SwrCacheStats {
  size: number;
  inFlight: number;
  hits: number;
  staleHits: number;
  misses: number;
  coalesced: number;
  backgroundRevalidations: number;
}

/**
 * Bounded LRU Stale-While-Revalidate (SWR) cache with in-flight promise coalescing.
 *
 * - Within `freshTtlMs`: returns immediately (`status: 'hit'`, sub-microsecond L1 lookup).
 * - Within `freshTtlMs .. freshTtlMs + staleTtlMs`: returns stale value immediately
 *   (`status: 'stale'`) while firing at most one coalesced background refresh.
 * - On cold miss: coalesces concurrent identical callers into a single `factory()` invocation.
 * - With `refresh: true`: bypasses fresh, stale, and existing in-flight entries to force live reload.
 * - Strictly bounded to `maxEntries` via O(1) Map LRU eviction (NaN/non-finite safe).
 */
export class StaleWhileRevalidateCache<K, V> {
  private readonly store = new Map<K, SwrEntry<V>>();
  private readonly inFlight = new Map<K, Promise<V>>();
  private readonly maxEntries: number;
  readonly freshTtlMs: number;
  readonly staleTtlMs: number;
  private readonly nowMs: () => number;

  private hitsCount = 0;
  private staleHitsCount = 0;
  private missesCount = 0;
  private coalescedCount = 0;
  private bgRevalidationsCount = 0;

  constructor(opts: SwrCacheOptions) {
    const rawMax = Number.isFinite(opts.maxEntries) ? opts.maxEntries : 1;
    const rawFresh = Number.isFinite(opts.freshTtlMs) ? opts.freshTtlMs : 1;
    this.maxEntries = Math.max(1, Math.floor(rawMax));
    this.freshTtlMs = Math.max(1, Math.floor(rawFresh));
    const rawStale =
      opts.staleTtlMs !== undefined && Number.isFinite(opts.staleTtlMs)
        ? opts.staleTtlMs
        : this.freshTtlMs * 3;
    this.staleTtlMs = Math.max(0, Math.floor(rawStale));
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  get size(): number {
    this.pruneExpired();
    return this.store.size;
  }

  get inFlightSize(): number {
    return this.inFlight.size;
  }

  stats(): SwrCacheStats {
    return {
      size: this.store.size,
      inFlight: this.inFlight.size,
      hits: this.hitsCount,
      staleHits: this.staleHitsCount,
      misses: this.missesCount,
      coalesced: this.coalescedCount,
      backgroundRevalidations: this.bgRevalidationsCount,
    };
  }

  /**
   * Synchronous zero-Promise L1 peek. Returns `'fresh'` or `'stale'` entry if still within
   * the SWR window, or `undefined` if missing / fully expired.
   */
  peek(key: K): { state: 'fresh' | 'stale'; value: V; ageMs: number } | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    const now = this.nowMs();
    if (now >= entry.staleUntil) {
      this.store.delete(key);
      return undefined;
    }
    if (this.store.size > 1) {
      this.store.delete(key);
      this.store.set(key, entry);
    }
    const ageMs = Math.max(0, now - entry.createdAt);
    return {
      state: now < entry.freshUntil ? 'fresh' : 'stale',
      value: entry.value,
      ageMs,
    };
  }

  set(key: K, value: V): this {
    const now = this.nowMs();
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      this.pruneExpired(now);
    }
    this.store.delete(key);
    this.store.set(key, {
      value,
      createdAt: now,
      freshUntil: now + this.freshTtlMs,
      staleUntil: now + this.freshTtlMs + this.staleTtlMs,
    });
    if (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    return this;
  }

  delete(key: K): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
    this.inFlight.clear();
  }

  pruneExpired(now = this.nowMs()): number {
    let removed = 0;
    for (const [k, entry] of this.store.entries()) {
      if (now >= entry.staleUntil) {
        this.store.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  private launchFetch(
    key: K,
    factory: (ctx: { isBackgroundRevalidate: boolean }) => Promise<V>,
    isBackgroundRevalidate: boolean,
    cachePredicate?: (value: V) => boolean
  ): Promise<V> {
    let promise!: Promise<V>;
    promise = (async () => {
      try {
        const value = await factory({ isBackgroundRevalidate });
        if (!cachePredicate || cachePredicate(value)) {
          this.set(key, value);
        }
        return value;
      } finally {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      }
    })();
    this.inFlight.set(key, promise);
    return promise;
  }

  async run(
    key: K,
    factory: (ctx: { isBackgroundRevalidate: boolean }) => Promise<V>,
    opts?: {
      refresh?: boolean;
      cachePredicate?: (value: V) => boolean;
      allowBackgroundRevalidate?: boolean;
    }
  ): Promise<SwrCacheResult<V>> {
    const refresh = Boolean(opts?.refresh);

    if (!refresh) {
      const hit = this.peek(key);
      if (hit) {
        if (hit.state === 'fresh') {
          this.hitsCount += 1;
          return {
            value: hit.value,
            status: 'hit',
            cached: true,
            stale: false,
            coalesced: false,
            ageMs: hit.ageMs,
            freshTtlMs: this.freshTtlMs,
          };
        }
        // Stale-While-Revalidate: return immediately and refresh in background (coalesced)
        this.staleHitsCount += 1;
        if (opts?.allowBackgroundRevalidate !== false && !this.inFlight.has(key)) {
          this.bgRevalidationsCount += 1;
          void this.launchFetch(key, factory, true, opts?.cachePredicate).catch(() => undefined);
        }
        return {
          value: hit.value,
          status: 'stale',
          cached: true,
          stale: true,
          coalesced: false,
          ageMs: hit.ageMs,
          freshTtlMs: this.freshTtlMs,
        };
      }

      const existing = this.inFlight.get(key);
      if (existing) {
        this.coalescedCount += 1;
        const value = await existing;
        return {
          value,
          status: 'coalesced',
          cached: false,
          stale: false,
          coalesced: true,
          ageMs: 0,
          freshTtlMs: this.freshTtlMs,
        };
      }
    }

    this.missesCount += 1;
    const value = await this.launchFetch(key, factory, false, opts?.cachePredicate);
    return {
      value,
      status: 'miss',
      cached: false,
      stale: false,
      coalesced: false,
      ageMs: 0,
      freshTtlMs: this.freshTtlMs,
    };
  }
}
