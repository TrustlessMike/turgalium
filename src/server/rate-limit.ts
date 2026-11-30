import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export interface RateLimiterOptions {
  enabled?: boolean;
  maxRequests?: number;
  windowMs?: number;
  maxKeys?: number;
  trustProxy?: boolean;
  trustFlyClientIp?: boolean;
  nowMs?: () => number;
}

export interface RateLimitDecision {
  allowed: boolean;
  key: string;
  limit: number;
  remaining: number;
  retryAfterSec: number;
  resetAtMs: number;
}

export interface RateLimiterStats {
  enabled: boolean;
  maxRequests: number;
  windowMs: number;
  activeKeys: number;
  allowedTotal: number;
  blockedTotal: number;
}

const DEFAULT_MAX_REQUESTS = 240;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_KEYS = 10_000;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function parseBoolEnv(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const norm = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(norm)) return true;
  if (['0', 'false', 'no', 'off'].includes(norm)) return false;
  return undefined;
}

function normalizeClientIp(raw: string | undefined): string {
  if (!raw) return 'unknown';
  const cleaned = raw.trim();
  if (cleaned.startsWith('::ffff:')) {
    return cleaned.slice('::ffff:'.length);
  }
  return cleaned || 'unknown';
}

/**
 * Extracts a stable per-verified-token or per-IP rate-limit bucket key.
 *
 * Security invariants:
 *   - NEVER keys on unverified `Authorization: Bearer <random>` headers (prevents trivial quota bypass).
 *   - Only uses `token:<id>` when the caller supplies an already-verified plugin `verifiedTokenId`.
 *   - Only trusts `Fly-Client-IP` when `trustFlyClientIp` is true (i.e. `FLY_APP_NAME` is set).
 *   - Under `trustProxy: true`, reads the rightmost untrusted IP in `X-Forwarded-For` rather than
 *     the client-spoofable leftmost entry.
 */
const TOKEN_KEY_CACHE = new Map<string, string>();
const MAX_TOKEN_KEY_CACHE = 1024;

export function extractRateLimitKey(
  req: IncomingMessage,
  trustProxy = false,
  opts: { verifiedTokenId?: string | null; trustFlyClientIp?: boolean } = {}
): string {
  const verifiedTokenId =
    typeof opts.verifiedTokenId === 'string' ? opts.verifiedTokenId.trim() : '';
  if (verifiedTokenId) {
    let cached = TOKEN_KEY_CACHE.get(verifiedTokenId);
    if (!cached) {
      const digest = crypto.createHash('sha256').update(verifiedTokenId).digest('hex').slice(0, 16);
      cached = `token:${digest}`;
      if (TOKEN_KEY_CACHE.size >= MAX_TOKEN_KEY_CACHE) {
        const oldest = TOKEN_KEY_CACHE.keys().next().value;
        if (oldest !== undefined) TOKEN_KEY_CACHE.delete(oldest);
      }
      TOKEN_KEY_CACHE.set(verifiedTokenId, cached);
    }
    return cached;
  }

  if (trustProxy) {
    const allowFlyClientIp = opts.trustFlyClientIp ?? Boolean(process.env.FLY_APP_NAME?.trim());
    if (allowFlyClientIp) {
      const flyIp = req.headers['fly-client-ip'];
      const flyIpVal = Array.isArray(flyIp) ? flyIp[0] : flyIp;
      if (typeof flyIpVal === 'string' && flyIpVal.trim()) {
        return `ip:${normalizeClientIp(flyIpVal)}`;
      }
    }
    const xff = req.headers['x-forwarded-for'];
    const xffVal = Array.isArray(xff) ? xff.join(',') : xff;
    if (typeof xffVal === 'string' && xffVal.trim()) {
      // Extract rightmost non-empty comma-separated entry without intermediate split/map/filter arrays
      let end = xffVal.length;
      while (end > 0) {
        const comma = xffVal.lastIndexOf(',', end - 1);
        const seg = xffVal.slice(comma + 1, end).trim();
        if (seg) return `ip:${normalizeClientIp(seg)}`;
        if (comma === -1) break;
        end = comma;
      }
    }
  }

  return `ip:${normalizeClientIp(req.socket?.remoteAddress)}`;
}

interface RingBucket {
  buf: Float64Array;
  head: number;
  count: number;
  lastTs: number;
}

/**
 * Exact sliding-window rate limiter with bounded key cardinality, zero-allocation
 * O(1) amortized ring-buffer buckets, and injectable clock.
 */
export class SlidingWindowRateLimiter {
  readonly enabled: boolean;
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly trustProxy: boolean;
  readonly trustFlyClientIp: boolean;
  private readonly maxKeys: number;
  private readonly nowMs: () => number;
  private readonly buckets = new Map<string, RingBucket>();
  private allowedTotal = 0;
  private blockedTotal = 0;

  constructor(opts: RateLimiterOptions = {}, env: NodeJS.ProcessEnv = process.env) {
    const envDisabled = parseBoolEnv(env.TURGALIUM_RATE_LIMIT_DISABLED);
    this.enabled = opts.enabled ?? (envDisabled === true ? false : true);
    const rawMaxReq =
      typeof opts.maxRequests === 'number' && Number.isFinite(opts.maxRequests)
        ? opts.maxRequests
        : parsePositiveInt(env.TURGALIUM_RATE_LIMIT_MAX, DEFAULT_MAX_REQUESTS);
    this.maxRequests = Math.max(1, Math.floor(rawMaxReq));
    const rawWindowMs =
      typeof opts.windowMs === 'number' && Number.isFinite(opts.windowMs)
        ? opts.windowMs
        : parsePositiveInt(env.TURGALIUM_RATE_LIMIT_WINDOW_MS, DEFAULT_WINDOW_MS);
    this.windowMs = Math.max(100, Math.floor(rawWindowMs));
    const rawMaxKeys =
      typeof opts.maxKeys === 'number' && Number.isFinite(opts.maxKeys)
        ? opts.maxKeys
        : DEFAULT_MAX_KEYS;
    this.maxKeys = Math.max(100, Math.floor(rawMaxKeys));
    const envTrustProxy = parseBoolEnv(env.TURGALIUM_TRUST_PROXY);
    this.trustFlyClientIp = opts.trustFlyClientIp ?? Boolean(env.FLY_APP_NAME?.trim());
    this.trustProxy = opts.trustProxy ?? (envTrustProxy ?? this.trustFlyClientIp);
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  consume(key: string): RateLimitDecision {
    const now = this.nowMs();
    if (!this.enabled) {
      this.allowedTotal += 1;
      return {
        allowed: true,
        key,
        limit: this.maxRequests,
        remaining: this.maxRequests,
        retryAfterSec: 0,
        resetAtMs: now + this.windowMs,
      };
    }

    const cutoff = now - this.windowMs;
    let bucket = this.buckets.get(key);

    if (bucket !== undefined) {
      // O(1) amortized eviction of expired timestamps from ring buffer head
      const buf = bucket.buf;
      const cap = buf.length;
      let head = bucket.head;
      let count = bucket.count;

      if (count > 0 && now < bucket.lastTs) {
        // Non-monotonic clock fallback: compact in-place retaining timestamps > cutoff
        let write = 0;
        for (let i = 0; i < count; i += 1) {
          const ts = buf[(head + i) % cap];
          if (ts > cutoff) {
            buf[write++] = ts;
          }
        }
        bucket.head = 0;
        bucket.count = write;
        bucket.lastTs = write > 0 ? buf[write - 1] : -Infinity;
      } else {
        while (count > 0 && buf[head] <= cutoff) {
          head += 1;
          if (head === cap) head = 0;
          count -= 1;
        }
        bucket.head = head;
        bucket.count = count;
      }

      if (bucket.count >= this.maxRequests) {
        // Always refresh LRU order on blocked hits so actively hammering keys survive Pass 2 eviction
        bucket.lastTs = now;
        this.buckets.delete(key);
        this.buckets.set(key, bucket);
        this.blockedTotal += 1;
        const oldestTs = bucket.count > 0 ? bucket.buf[bucket.head] : now;
        const resetAtMs = oldestTs + this.windowMs;
        const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
        return {
          allowed: false,
          key,
          limit: this.maxRequests,
          remaining: 0,
          retryAfterSec,
          resetAtMs,
        };
      }

      // Grow ring buffer lazily up to maxRequests if needed
      if (bucket.count === bucket.buf.length) {
        const nextCap = Math.min(this.maxRequests, bucket.buf.length * 2);
        const nextBuf = new Float64Array(nextCap);
        const oldBuf = bucket.buf;
        const oldCap = oldBuf.length;
        const firstPart = Math.min(bucket.count, oldCap - bucket.head);
        nextBuf.set(oldBuf.subarray(bucket.head, bucket.head + firstPart), 0);
        if (firstPart < bucket.count) {
          nextBuf.set(oldBuf.subarray(0, bucket.count - firstPart), firstPart);
        }
        bucket.buf = nextBuf;
        bucket.head = 0;
      }

      const writeIdx = (bucket.head + bucket.count) % bucket.buf.length;
      bucket.buf[writeIdx] = now;
      bucket.count += 1;
      bucket.lastTs = now;

      // Refresh Map LRU order whenever table approaches capacity so active keys are never evicted ahead of idle keys
      if (this.buckets.size > (this.maxKeys >>> 1)) {
        this.buckets.delete(key);
        this.buckets.set(key, bucket);
      }
    } else {
      const initCap = Math.min(this.maxRequests, 16);
      const buf = new Float64Array(initCap);
      buf[0] = now;
      bucket = { buf, head: 0, count: 1, lastTs: now };
      this.buckets.set(key, bucket);
      if (this.buckets.size > this.maxKeys) {
        this.evictIfNeeded(cutoff);
      }
    }

    this.allowedTotal += 1;
    const resetAtMs = bucket.buf[bucket.head] + this.windowMs;
    return {
      allowed: true,
      key,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - bucket.count),
      retryAfterSec: 0,
      resetAtMs,
    };
  }

  consumeRequest(req: IncomingMessage, verifiedTokenId?: string | null): RateLimitDecision {
    const key = extractRateLimitKey(req, this.trustProxy, {
      verifiedTokenId,
      trustFlyClientIp: this.trustFlyClientIp,
    });
    return this.consume(key);
  }

  private evictIfNeeded(cutoff: number): void {
    if (this.buckets.size <= this.maxKeys) return;
    // Pass 1: remove stale keys with no active timestamps
    for (const [k, bucket] of this.buckets.entries()) {
      if (bucket.count === 0 || bucket.lastTs <= cutoff) {
        this.buckets.delete(k);
        if (this.buckets.size <= this.maxKeys) return;
      }
    }
    // Pass 2: evict oldest LRU keys
    for (const k of this.buckets.keys()) {
      this.buckets.delete(k);
      if (this.buckets.size <= this.maxKeys) break;
    }
  }

  getStats(): RateLimiterStats {
    return {
      enabled: this.enabled,
      maxRequests: this.maxRequests,
      windowMs: this.windowMs,
      activeKeys: this.buckets.size,
      allowedTotal: this.allowedTotal,
      blockedTotal: this.blockedTotal,
    };
  }

  reset(): void {
    this.buckets.clear();
    this.allowedTotal = 0;
    this.blockedTotal = 0;
  }
}

export function buildRateLimitHeaders(decision: RateLimitDecision): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(decision.limit),
    'X-RateLimit-Remaining': String(decision.remaining),
    'X-RateLimit-Reset': String(Math.ceil(decision.resetAtMs / 1000)),
  };
  if (!decision.allowed) {
    headers['Retry-After'] = String(Math.max(1, decision.retryAfterSec));
  }
  return headers;
}
