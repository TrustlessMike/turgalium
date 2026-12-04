import { StaleWhileRevalidateCache } from '../server/cache.js';
import type { ChainConfig, TokenDescriptor } from './types.js';

const NATIVE_FETCH = globalThis.fetch;
function isUsingNativeFetch(): boolean {
  return globalThis.fetch === NATIVE_FETCH;
}

const BALANCE_OF_SELECTOR = '70a08231'; // balanceOf(address)
const AGGREGATE3_SELECTOR = '82ad56cb'; // aggregate3((address,bool,bytes)[])

const ZEROS_64 = '0000000000000000000000000000000000000000000000000000000000000000';
const WORD_0 = ZEROS_64;
const WORD_1 = '0000000000000000000000000000000000000000000000000000000000000001';
const WORD_20 = '0000000000000000000000000000000000000000000000000000000000000020';
const WORD_60 = '0000000000000000000000000000000000000000000000000000000000000060';

// Precomputed 32-byte ABI uint words for 0..1024 and bounded address pad cache
const PAD32_UINT_LUT: readonly string[] = Array.from({ length: 1025 }, (_, i) => {
  const hex = i.toString(16);
  return ZEROS_64.slice(hex.length) + hex;
});
const PAD32_ADDR_CACHE = new Map<string, string>();
const MAX_PAD32_ADDR_CACHE = 4096;

const HEX_VAL = new Int8Array(128).fill(-1);
for (let c = 48; c <= 57; c++) HEX_VAL[c] = c - 48; // '0'-'9'
for (let c = 65; c <= 70; c++) HEX_VAL[c] = c - 55; // 'A'-'F'
for (let c = 97; c <= 102; c++) HEX_VAL[c] = c - 87; // 'a'-'f'

const POW10_BIG: readonly bigint[] = [
  1n,
  10n,
  100n,
  1_000n,
  10_000n,
  100_000n,
  1_000_000n,
  10_000_000n,
  100_000_000n,
  1_000_000_000n,
  10_000_000_000n,
  100_000_000_000n,
  1_000_000_000_000n,
  10_000_000_000_000n,
  100_000_000_000_000n,
  1_000_000_000_000_000n,
  10_000_000_000_000_000n,
  100_000_000_000_000_000n,
  1_000_000_000_000_000_000n,
];
const POW10_NUM: readonly number[] = [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8];
const MAX_SAFE_BIG = 9_007_199_254_740_991n;

function strip0x(hex: string): string {
  return hex.charCodeAt(0) === 48 && (hex.charCodeAt(1) === 120 || hex.charCodeAt(1) === 88)
    ? hex.slice(2)
    : hex;
}

function pad32(hex: string): string {
  const cached = PAD32_ADDR_CACHE.get(hex);
  if (cached !== undefined) return cached;
  const clean = strip0x(hex).toLowerCase();
  const len = clean.length;
  const out = len >= 64 ? clean : ZEROS_64.slice(len) + clean;
  if (len === 40) {
    if (PAD32_ADDR_CACHE.size >= MAX_PAD32_ADDR_CACHE) {
      PAD32_ADDR_CACHE.clear();
    }
    PAD32_ADDR_CACHE.set(hex, out);
  }
  return out;
}

function pad32Uint(n: number): string {
  if (n >= 0 && n <= 1024) return PAD32_UINT_LUT[n];
  const hex = n.toString(16);
  return ZEROS_64.slice(hex.length) + hex;
}

export function isValidEvmAddress(addr: string): boolean {
  if (typeof addr !== 'string') return false;
  const s = addr.trim();
  if (s.length !== 42 || s.charCodeAt(0) !== 48 || s.charCodeAt(1) !== 120) return false;
  for (let i = 2; i < 42; i++) {
    const code = s.charCodeAt(i);
    if (code >= 128 || HEX_VAL[code] < 0) return false;
  }
  return true;
}

export function formatUnits(raw: bigint, decimals: number): number {
  if (raw === 0n) return 0;
  if (raw > 0n && decimals >= 0 && decimals <= 18) {
    if (decimals === 0) return Number(raw);
    if (decimals > 8) {
      const scaled = raw / POW10_BIG[decimals - 8];
      if (scaled <= MAX_SAFE_BIG) return Number(scaled) / 1e8;
    } else if (raw <= MAX_SAFE_BIG) {
      return Number(raw) / POW10_NUM[decimals];
    }
  }
  const s = raw.toString().padStart(decimals + 1, '0');
  const intPart = s.slice(0, s.length - decimals);
  const fracPart = s.slice(s.length - decimals).slice(0, 8);
  return Number(`${intPart}.${fracPart}`);
}

/**
 * Encodes Multicall3.aggregate3((address target, bool allowFailure, bytes callData)[])
 * purely in TypeScript with zero heavy web3 dependencies.
 */
export function encodeMulticall3Aggregate3(
  calls: Array<{ target: string; allowFailure: boolean; callData: string }>
): string {
  const n = calls.length;
  // Total parts: 1 prefix + 2 header + n offsets + n * 4 tuple chunks (target, allowFailure, 0x60, dataLen+paddedData)
  const parts = new Array<string>(3 + n * 5);
  parts[0] = '0x' + AGGREGATE3_SELECTOR;
  parts[1] = WORD_20;
  parts[2] = pad32Uint(n);

  let runningBytes = n * 32;
  let prevCallData: string | undefined;
  let cachedDataBlock = '';
  let cachedDataPaddedBytes = 0;

  const offsetBase = 3;
  const bodyBase = 3 + n;

  for (let i = 0; i < n; i++) {
    const c = calls[i];
    parts[offsetBase + i] = pad32Uint(runningBytes);

    let dataBlock: string;
    let dataPaddedBytes: number;
    if (c.callData === prevCallData) {
      dataBlock = cachedDataBlock;
      dataPaddedBytes = cachedDataPaddedBytes;
    } else {
      const dataHex = strip0x(c.callData);
      const dataByteLen = dataHex.length >>> 1;
      const paddedHexLen = Math.ceil(dataHex.length / 64) * 64;
      const paddedData =
        paddedHexLen === dataHex.length
          ? dataHex
          : dataHex + ZEROS_64.slice(0, paddedHexLen - dataHex.length);
      dataBlock = pad32Uint(dataByteLen) + paddedData;
      dataPaddedBytes = paddedHexLen >>> 1;
      prevCallData = c.callData;
      cachedDataBlock = dataBlock;
      cachedDataPaddedBytes = dataPaddedBytes;
    }

    const b = bodyBase + i * 4;
    parts[b] = pad32(c.target);
    parts[b + 1] = c.allowFailure ? WORD_1 : WORD_0;
    parts[b + 2] = WORD_60;
    parts[b + 3] = dataBlock;

    // 4 static words (target, allowFailure, offset 0x60, dataByteLen) = 128 bytes + padded data bytes
    runningBytes += 128 + dataPaddedBytes;
  }

  return parts.join('');
}

const MAX_MULTICALL3_ITEMS = 1000;

/**
 * Redacts an RPC URL to `scheme://host[:port]` only, stripping any userinfo,
 * path segments, query parameters, or fragments where API keys (Alchemy/Helius/Infura) live.
 */
export function redactRpcUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '<unknown-rpc>';
  try {
    const parsed = new URL(rawUrl.trim());
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '<invalid-rpc-url>';
  }
}

function sanitizeRpcErrorText(text: string, rawUrl: string): string {
  const redacted = redactRpcUrl(rawUrl);
  return rawUrl ? text.split(rawUrl).join(redacted) : text;
}

/**
 * Reads a 32-byte big-endian ABI uint256 word from `buf` at `byteOffset` as a safe JS integer.
 * Returns -1 if any upper 26 bytes are non-zero (exceeds 48-bit safe integer).
 */
function readAbiUintSafe(buf: Buffer, byteOffset: number): number {
  if (
    (buf.readUInt32BE(byteOffset) |
      buf.readUInt32BE(byteOffset + 4) |
      buf.readUInt32BE(byteOffset + 8) |
      buf.readUInt32BE(byteOffset + 12) |
      buf.readUInt32BE(byteOffset + 16) |
      buf.readUInt32BE(byteOffset + 20) |
      buf.readUInt16BE(byteOffset + 24)) !==
    0
  ) {
    return -1;
  }
  const hi16 = buf.readUInt16BE(byteOffset + 26);
  const lo32 = buf.readUInt32BE(byteOffset + 28);
  return hi16 === 0 ? lo32 : hi16 * 0x100000000 + lo32;
}

/**
 * Decodes Multicall3.aggregate3 return bytes: (bool success, bytes returnData)[]
 * with strict hex, even-length, offset, count (<= 1000), and slice-bounds validation.
 */
export function decodeMulticall3Aggregate3(
  hexResult: string
): Array<{ success: boolean; returnData: string }> {
  if (typeof hexResult !== 'string') return [];
  const trimmed =
    hexResult.length > 0 && hexResult.charCodeAt(0) > 32 && hexResult.charCodeAt(hexResult.length - 1) > 32
      ? hexResult
      : hexResult.trim();
  const raw = strip0x(trimmed);
  const rawLen = raw.length;
  if (rawLen < 128 || (rawLen & 1) !== 0) return [];

  const totalBytes = rawLen >>> 1;
  // Native C++ hex decode also strictly validates all hex chars (truncates on first non-hex char)
  const buf = Buffer.from(raw, 'hex');
  if (buf.length !== totalBytes) return [];

  const arrayOffsetBytes = readAbiUintSafe(buf, 0);
  if (arrayOffsetBytes < 0 || arrayOffsetBytes + 32 > totalBytes) return [];

  const count = readAbiUintSafe(buf, arrayOffsetBytes);
  if (count <= 0 || count > MAX_MULTICALL3_ITEMS) return [];

  const tableByteStart = arrayOffsetBytes + 32;
  if (tableByteStart + count * 32 > totalBytes) return [];

  const out = new Array<{ success: boolean; returnData: string }>(count);

  for (let i = 0; i < count; i++) {
    const relOffsetBytes = readAbiUintSafe(buf, tableByteStart + i * 32);
    if (relOffsetBytes < 0 || relOffsetBytes > totalBytes) return [];
    const itemByteStart = tableByteStart + relOffsetBytes;
    if (itemByteStart < tableByteStart || itemByteStart + 64 > totalBytes) return [];

    const success = readAbiUintSafe(buf, itemByteStart) === 1;

    const bytesRelBytes = readAbiUintSafe(buf, itemByteStart + 32);
    if (bytesRelBytes < 0 || bytesRelBytes > totalBytes) return [];
    const bytesByteStart = itemByteStart + bytesRelBytes;
    if (bytesByteStart < itemByteStart || bytesByteStart + 32 > totalBytes) return [];

    const byteLen = readAbiUintSafe(buf, bytesByteStart);
    const dataByteStart = bytesByteStart + 32;
    if (byteLen < 0 || byteLen > totalBytes - dataByteStart) return [];

    out[i] = {
      success,
      returnData: '0x' + raw.slice(dataByteStart * 2, (dataByteStart + byteLen) * 2),
    };
  }
  return out;
}

const TRANSIENT_RPC_ERROR_CODES = new Set<number>([
  -32005, // limit exceeded
  -32603, // internal error
  -32016, // rate limit exceeded
  -32007, // quota / rate limit
  -32097, // rate limit
  429,
  502,
  503,
  504,
]);

const TRANSIENT_RPC_ERROR_RE =
  /\b429\b|limit exceeded|rate[\s_-]?limit|too many requests|timeout|timed out|compute units|quota|throttl|over capacity|service unavailable|bad gateway|internal error|temporarily unavailable|try again/i;

const RATE_LIMIT_RPC_ERROR_CODES = new Set<number>([-32005, -32016, -32007, -32097, 429]);
const RATE_LIMIT_RPC_ERROR_RE =
  /\b429\b|limit exceeded|rate[\s_-]?limit|too many requests|compute units|quota|throttl/i;

export const DEFAULT_RPC_CIRCUIT_BREAKER_COOLDOWN_MS = 60_000;
export const DEFAULT_RPC_RATE_LIMIT_THRESHOLD = 2;

export interface RpcCircuitBreakerConfig {
  circuitBreakerCooldownMs?: number;
  rateLimitErrorThreshold?: number;
  nowMs?: () => number;
  /** Explicitly opt in/out of L1 SWR metadata caching for read-only eth_blockNumber/eth_gasPrice/eth_getBalance calls. */
  useMetadataCache?: boolean;
  /** Bypass L1 RPC metadata cache and force a live RPC round-trip. */
  refresh?: boolean;
}

interface RpcEndpointCircuitState {
  url: string;
  consecutiveRateLimitErrors: number;
  cooldownUntilMs: number;
  tripCount: number;
  lastError?: string;
}

export interface RpcCircuitBreakerMetrics {
  circuitBreakerCooldownMs: number;
  rateLimitErrorThreshold: number;
  openEndpoints: Array<{
    url: string;
    cooldownRemainingMs: number;
    tripCount: number;
    lastError?: string;
  }>;
  totalCalls: number;
  totalBatchCalls: number;
  totalFailovers: number;
  circuitBreakerTrips: number;
  circuitBreakerSkips: number;
}

function getEnvDefaultCooldownMs(): number {
  const raw = process.env.TURGALIUM_RPC_COOLDOWN_MS?.trim();
  if (!raw) return DEFAULT_RPC_CIRCUIT_BREAKER_COOLDOWN_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_RPC_CIRCUIT_BREAKER_COOLDOWN_MS;
}

const rpcCircuitStates = new Map<string, RpcEndpointCircuitState>();
const rpcLatencyEwmaMs = new Map<string, number>();
const batchUnsupportedEndpoints = new Map<string, number>();
const BATCH_UNSUPPORTED_TTL_MS = 10 * 60_000;
const rpcMetadataSwrCache = new StaleWhileRevalidateCache<
  string,
  { result?: unknown; error?: { message?: string; code?: number } }
>({
  maxEntries: 512,
  freshTtlMs: 6_000,
  staleTtlMs: 18_000,
  nowMs: () => circuitBreakerNowMs(),
});
const CACHEABLE_RPC_METADATA_METHODS = new Set(['eth_blockNumber', 'eth_gasPrice', 'eth_getBalance']);
let circuitBreakerCooldownMs = getEnvDefaultCooldownMs();
let circuitBreakerThreshold = DEFAULT_RPC_RATE_LIMIT_THRESHOLD;
let circuitBreakerNowMs: () => number = () => Date.now();
let rpcTotalCalls = 0;
let rpcTotalBatchCalls = 0;
let rpcTotalFailovers = 0;
let rpcCircuitBreakerTrips = 0;
let rpcCircuitBreakerSkips = 0;

export function configureRpcCircuitBreaker(config: RpcCircuitBreakerConfig): void {
  if (config.circuitBreakerCooldownMs !== undefined) {
    circuitBreakerCooldownMs = Math.max(0, Math.floor(config.circuitBreakerCooldownMs));
  }
  if (config.rateLimitErrorThreshold !== undefined) {
    circuitBreakerThreshold = Math.max(1, Math.floor(config.rateLimitErrorThreshold));
  }
  if (config.nowMs !== undefined) {
    circuitBreakerNowMs = config.nowMs;
  }
}

export function resetRpcCircuitBreaker(): void {
  rpcCircuitStates.clear();
  rpcLatencyEwmaMs.clear();
  batchUnsupportedEndpoints.clear();
  rpcMetadataSwrCache.clear();
  circuitBreakerCooldownMs = getEnvDefaultCooldownMs();
  circuitBreakerThreshold = DEFAULT_RPC_RATE_LIMIT_THRESHOLD;
  circuitBreakerNowMs = () => Date.now();
  rpcTotalCalls = 0;
  rpcTotalBatchCalls = 0;
  rpcTotalFailovers = 0;
  rpcCircuitBreakerTrips = 0;
  rpcCircuitBreakerSkips = 0;
}

export function getRpcMetadataCacheStats() {
  return rpcMetadataSwrCache.stats();
}

export function isRateLimitRpcError(error?: JsonRpcErrorLike): boolean {
  if (!error || error.code === 3) return false;
  if (typeof error.code === 'number' && RATE_LIMIT_RPC_ERROR_CODES.has(error.code)) {
    return true;
  }
  return RATE_LIMIT_RPC_ERROR_RE.test(error.message ?? '');
}

export function isRpcEndpointInCooldown(
  rpcUrl: string,
  now = circuitBreakerNowMs()
): boolean {
  const state = rpcCircuitStates.get(rpcUrl);
  if (!state) return false;
  if (state.cooldownUntilMs > now) return true;
  if (state.cooldownUntilMs > 0) {
    state.cooldownUntilMs = 0;
    state.consecutiveRateLimitErrors = 0;
  }
  return false;
}

function recordRpcSuccess(rpcUrl: string, latencyMs?: number): void {
  const state = rpcCircuitStates.get(rpcUrl);
  if (state) {
    state.consecutiveRateLimitErrors = 0;
    state.cooldownUntilMs = 0;
  }
  if (latencyMs !== undefined && Number.isFinite(latencyMs) && latencyMs >= 0) {
    const prev = rpcLatencyEwmaMs.get(rpcUrl);
    rpcLatencyEwmaMs.set(rpcUrl, prev === undefined ? latencyMs : prev * 0.7 + latencyMs * 0.3);
  }
}

function recordRpcSlow(rpcUrl: string, elapsedMs: number): void {
  const prev = rpcLatencyEwmaMs.get(rpcUrl);
  rpcLatencyEwmaMs.set(rpcUrl, prev === undefined ? elapsedMs : Math.max(prev, prev * 0.5 + elapsedMs * 0.5));
}

function recordRpcRateLimitFailure(
  rpcUrl: string,
  reason: string,
  immediateTrip: boolean,
  opts?: RpcCircuitBreakerConfig
): void {
  const now = (opts?.nowMs ?? circuitBreakerNowMs)();
  const cooldownMs = opts?.circuitBreakerCooldownMs ?? circuitBreakerCooldownMs;
  const threshold = opts?.rateLimitErrorThreshold ?? circuitBreakerThreshold;

  let state = rpcCircuitStates.get(rpcUrl);
  if (!state) {
    state = {
      url: rpcUrl,
      consecutiveRateLimitErrors: 0,
      cooldownUntilMs: 0,
      tripCount: 0,
    };
    rpcCircuitStates.set(rpcUrl, state);
  }

  state.consecutiveRateLimitErrors += 1;
  state.lastError = reason;

  if ((immediateTrip || state.consecutiveRateLimitErrors >= threshold) && cooldownMs > 0) {
    state.cooldownUntilMs = now + cooldownMs;
    state.tripCount += 1;
    rpcCircuitBreakerTrips += 1;
  }
}

function selectRpcCandidates(
  rpcUrls: string[],
  opts?: RpcCircuitBreakerConfig
): string[] {
  const now = (opts?.nowMs ?? circuitBreakerNowMs)();
  const healthy: string[] = [];
  const cooled: Array<{ url: string; cooldownUntilMs: number }> = [];

  for (const url of rpcUrls) {
    if (isRpcEndpointInCooldown(url, now)) {
      const st = rpcCircuitStates.get(url);
      cooled.push({ url, cooldownUntilMs: st?.cooldownUntilMs ?? now });
    } else {
      healthy.push(url);
    }
  }

  if (healthy.length > 0) {
    if (cooled.length > 0) {
      rpcCircuitBreakerSkips += cooled.length;
    }
    // Latency-aware reordering only when primary has a measured slow EWMA (>= 350ms) and a backup is clearly faster
    if (healthy.length >= 2) {
      const primaryLatency = rpcLatencyEwmaMs.get(healthy[0]);
      if (primaryLatency !== undefined && primaryLatency >= 350) {
        let bestIdx = 0;
        let bestLat = primaryLatency;
        for (let i = 1; i < healthy.length; i++) {
          const lat = rpcLatencyEwmaMs.get(healthy[i]);
          if (lat !== undefined && lat < bestLat * 0.5 && lat < 200) {
            bestLat = lat;
            bestIdx = i;
          }
        }
        if (bestIdx > 0) {
          const fastest = healthy[bestIdx];
          healthy.splice(bestIdx, 1);
          healthy.unshift(fastest);
        }
      }
    }
    return healthy;
  }

  // If every endpoint is currently in cooldown, degrade gracefully by trying soonest-expiring first.
  return cooled.sort((a, b) => a.cooldownUntilMs - b.cooldownUntilMs).map((c) => c.url);
}

export function getRpcCircuitBreakerMetrics(now = circuitBreakerNowMs()): RpcCircuitBreakerMetrics {
  const openEndpoints: RpcCircuitBreakerMetrics['openEndpoints'] = [];
  for (const st of rpcCircuitStates.values()) {
    if (st.cooldownUntilMs > now) {
      openEndpoints.push({
        url: redactRpcUrl(st.url),
        cooldownRemainingMs: st.cooldownUntilMs - now,
        tripCount: st.tripCount,
        lastError: st.lastError ? sanitizeRpcErrorText(st.lastError, st.url) : undefined,
      });
    }
  }
  return {
    circuitBreakerCooldownMs,
    rateLimitErrorThreshold: circuitBreakerThreshold,
    openEndpoints,
    totalCalls: rpcTotalCalls,
    totalBatchCalls: rpcTotalBatchCalls,
    totalFailovers: rpcTotalFailovers,
    circuitBreakerTrips: rpcCircuitBreakerTrips,
    circuitBreakerSkips: rpcCircuitBreakerSkips,
  };
}

export interface JsonRpcErrorLike {
  message?: string;
  code?: number;
}

/**
 * Returns true for node/infrastructure/rate-limit JSON-RPC errors that MUST trigger
 * failover to the next configured RPC endpoint rather than being accepted as valid answers.
 */
export function isTransientJsonRpcError(error?: JsonRpcErrorLike): boolean {
  if (!error || error.code === 3) return false;
  if (typeof error.code === 'number' && TRANSIENT_RPC_ERROR_CODES.has(error.code)) {
    return true;
  }
  const msg = error.message ?? '';
  return TRANSIENT_RPC_ERROR_RE.test(msg);
}

/**
 * Returns true ONLY for genuine EVM execution reverts (EIP-1474 code 3 or explicit revert message),
 * never for rate-limit / timeout / internal node errors.
 */
export function isEvmExecutionRevertError(error?: JsonRpcErrorLike): boolean {
  if (!error) return false;
  if (error.code === 3) return true;
  if (isTransientJsonRpcError(error)) return false;
  const msg = error.message ?? '';
  return /execution reverted|revert/i.test(msg);
}

function isMulticall3BatchRequest(req: { method: string; params: unknown[] }): boolean {
  if (req.method !== 'eth_call') return false;
  const first = req.params[0] as { data?: string } | undefined;
  const data = typeof first?.data === 'string' ? first.data.toLowerCase() : '';
  return data.startsWith(`0x${AGGREGATE3_SELECTOR}`);
}

function isCriticalBatchRequest(req: { method: string; params: unknown[] }): boolean {
  return (
    req.method === 'eth_blockNumber' ||
    req.method === 'eth_getBalance' ||
    req.method === 'eth_call'
  );
}

function validateBatchResponses(
  requests: Array<{ id: number; method: string; params: unknown[] }>,
  responses: Array<{ id: number; result?: string; error?: { message: string; code?: number } }>
): { ok: true } | { ok: false; reason: string; rateLimited?: boolean; http429?: boolean } {
  if (!responses.length) {
    return { ok: false, reason: 'Empty batch response' };
  }

  const byId = new Map(responses.map((r) => [r.id, r]));

  for (const req of requests) {
    const resp = byId.get(req.id);
    if (resp?.error && isTransientJsonRpcError(resp.error)) {
      return {
        ok: false,
        reason: `RPC ${req.method} failed (${resp.error.code ?? 'err'}: ${resp.error.message ?? 'node error'})`,
        rateLimited: isRateLimitRpcError(resp.error),
        http429: resp.error.code === 429,
      };
    }

    if (isCriticalBatchRequest(req)) {
      if (!resp) {
        return { ok: false, reason: `Missing batch response for critical method ${req.method}` };
      }
      if (resp.error) {
        // Non-Multicall3 eth_call reverts are only acceptable if explicitly not Multicall3;
        // Multicall3 aggregate3(allowFailure=true), eth_blockNumber, and eth_getBalance must always return a result.
        if (req.method !== 'eth_call' || isMulticall3BatchRequest(req) || !isEvmExecutionRevertError(resp.error)) {
          return {
            ok: false,
            reason: `Critical RPC ${req.method} error (${resp.error.code ?? 'err'}: ${resp.error.message ?? 'failed'})`,
            rateLimited: isRateLimitRpcError(resp.error),
            http429: resp.error.code === 429,
          };
        }
      } else if (resp.result === undefined) {
        return { ok: false, reason: `Missing result for critical RPC ${req.method}` };
      }
    }
  }

  // If the batch had no critical methods, still require at least one concrete result without transient errors.
  const hasCritical = requests.some((r) => isCriticalBatchRequest(r));
  if (!hasCritical && !responses.some((r) => r.result !== undefined)) {
    const firstErr = responses.find((r) => r.error)?.error;
    return {
      ok: false,
      reason: firstErr?.message ?? 'Batch response contained no results',
      rateLimited: isRateLimitRpcError(firstErr),
      http429: firstErr?.code === 429,
    };
  }

  return { ok: true };
}

const RPC_HEDGE_DELAY_MS = 150;

type BatchAttemptOutcome =
  | { ok: true; data: Array<{ id: number; result?: string; error?: { message: string; code?: number } }> }
  | { ok: false; error: Error };

async function attemptBatchOnEndpoint(
  rpcUrl: string,
  bodyJson: string,
  requests: Array<{ id: number; method: string; params: unknown[] }>,
  timeoutMs: number,
  circuitOpts?: RpcCircuitBreakerConfig,
  externalController?: AbortController
): Promise<BatchAttemptOutcome> {
  const t0 = performance.now();
  const runParallelSingles = async () =>
    Promise.all(
      requests.map(async (r) => {
        const c2 = new AbortController();
        const t2 = setTimeout(() => c2.abort(), timeoutMs);
        try {
          const sRes = await fetch(rpcUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', ...r }),
            signal: c2.signal,
          });
          clearTimeout(t2);
          if (!sRes.ok) {
            return { id: r.id, error: { code: sRes.status, message: `HTTP ${sRes.status}` } };
          }
          return (await sRes.json()) as {
            id: number;
            result?: string;
            error?: { message: string; code?: number };
          };
        } catch (e2) {
          clearTimeout(t2);
          return { id: r.id, error: { message: e2 instanceof Error ? e2.message : String(e2) } };
        }
      })
    );

  // Skip doomed batch POST if this endpoint recently rejected JSON-RPC batch arrays
  const batchSkipUntil = batchUnsupportedEndpoints.get(rpcUrl);
  if (requests.length > 1 && batchSkipUntil !== undefined) {
    const now = (circuitOpts?.nowMs ?? circuitBreakerNowMs)();
    if (now < batchSkipUntil) {
      try {
        const singles = await runParallelSingles();
        const singleCheck = validateBatchResponses(requests, singles);
        if (singleCheck.ok) {
          recordRpcSuccess(rpcUrl, performance.now() - t0);
          return { ok: true, data: singles };
        }
        if (singleCheck.http429 || singleCheck.rateLimited) {
          recordRpcRateLimitFailure(rpcUrl, singleCheck.reason, Boolean(singleCheck.http429), circuitOpts);
        }
        return { ok: false, error: new Error(`${singleCheck.reason} (${redactRpcUrl(rpcUrl)})`) };
      } catch (eFallback) {
        return {
          ok: false,
          error:
            eFallback instanceof Error
              ? new Error(sanitizeRpcErrorText(eFallback.message, rpcUrl))
              : new Error(sanitizeRpcErrorText(String(eFallback), rpcUrl)),
        };
      }
    } else {
      batchUnsupportedEndpoints.delete(rpcUrl);
    }
  }

  const controller = externalController ?? new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyJson,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      const msg = `RPC HTTP ${res.status} (${redactRpcUrl(rpcUrl)})`;
      if (res.status === 429) {
        recordRpcRateLimitFailure(rpcUrl, msg, true, circuitOpts);
      }
      return { ok: false, error: new Error(msg) };
    }
    const parsed = await res.json();
    const arr = (Array.isArray(parsed) ? parsed : [parsed]) as Array<{
      id: number;
      result?: string;
      error?: { message: string; code?: number };
    }>;

    const batchCheck = validateBatchResponses(requests, arr);
    if (batchCheck.ok) {
      recordRpcSuccess(rpcUrl, performance.now() - t0);
      return { ok: true, data: arr };
    }

    const batchUnsupported =
      requests.length > 1 &&
      arr.length === 1 &&
      arr[0]?.result === undefined &&
      Boolean(arr[0]?.error) &&
      !isTransientJsonRpcError(arr[0]?.error);

    if (batchUnsupported) {
      // Remember this endpoint disables JSON-RPC batch arrays and fall back to parallel single calls
      try {
        const singles = await runParallelSingles();
        const singleCheck = validateBatchResponses(requests, singles);
        if (singleCheck.ok) {
          const now = (circuitOpts?.nowMs ?? circuitBreakerNowMs)();
          batchUnsupportedEndpoints.set(rpcUrl, now + BATCH_UNSUPPORTED_TTL_MS);
          recordRpcSuccess(rpcUrl, performance.now() - t0);
          return { ok: true, data: singles };
        }
        if (singleCheck.http429 || singleCheck.rateLimited) {
          recordRpcRateLimitFailure(rpcUrl, singleCheck.reason, Boolean(singleCheck.http429), circuitOpts);
        }
        return { ok: false, error: new Error(`${singleCheck.reason} (${redactRpcUrl(rpcUrl)})`) };
      } catch (eFallback) {
        return {
          ok: false,
          error:
            eFallback instanceof Error
              ? new Error(sanitizeRpcErrorText(eFallback.message, rpcUrl))
              : new Error(sanitizeRpcErrorText(String(eFallback), rpcUrl)),
        };
      }
    }

    if (batchCheck.http429 || batchCheck.rateLimited) {
      recordRpcRateLimitFailure(rpcUrl, batchCheck.reason, Boolean(batchCheck.http429), circuitOpts);
    }
    return { ok: false, error: new Error(`${batchCheck.reason} (${redactRpcUrl(rpcUrl)})`) };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      error:
        err instanceof Error
          ? new Error(sanitizeRpcErrorText(err.message, rpcUrl))
          : new Error(sanitizeRpcErrorText(String(err), rpcUrl)),
    };
  }
}

export async function evmJsonRpcBatch(
  rpcUrls: string[],
  requests: Array<{ id: number; method: string; params: unknown[] }>,
  timeoutMs = 4500,
  circuitOpts?: RpcCircuitBreakerConfig
): Promise<Array<{ id: number; result?: string; error?: { message: string; code?: number } }>> {
  rpcTotalBatchCalls += 1;
  const candidates = selectRpcCandidates(rpcUrls, circuitOpts);
  const bodyJson = JSON.stringify(requests.map((r) => ({ jsonrpc: '2.0', ...r })));
  let lastErr: unknown;
  let startIndex = 0;

  // Staggered hedged failover for candidates[0] vs candidates[1] when primary stalls >200ms
  if (candidates.length >= 2 && timeoutMs >= 600) {
    const hedgeDelayMs = Math.min(RPC_HEDGE_DELAY_MS, Math.floor(timeoutMs * 0.25));
    const ctrl0 = new AbortController();
    const ctrl1 = new AbortController();
    const t0 = performance.now();
    const p0 = attemptBatchOnEndpoint(candidates[0], bodyJson, requests, timeoutMs, circuitOpts, ctrl0);

    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
    let hedgedStarted = false;
    const hedgeResult = await new Promise<
      | { won: true; data: Array<{ id: number; result?: string; error?: { message: string; code?: number } }> }
      | { won: false; nextIndex: number; error: Error }
    >((resolve) => {
      let settled = false;
      let p0Done = false;
      let p1Done = false;
      let err0: Error | undefined;
      let err1: Error | undefined;

      const finish = (
        res:
          | { won: true; data: Array<{ id: number; result?: string; error?: { message: string; code?: number } }> }
          | { won: false; nextIndex: number; error: Error }
      ) => {
        if (settled) return;
        settled = true;
        if (hedgeTimer) clearTimeout(hedgeTimer);
        resolve(res);
      };

      p0.then((r0) => {
        p0Done = true;
        if (r0.ok) {
          if (hedgedStarted) ctrl1.abort();
          finish({ won: true, data: r0.data });
          return;
        }
        err0 = r0.error;
        if (!hedgedStarted) {
          finish({ won: false, nextIndex: 1, error: r0.error });
        } else if (p1Done) {
          finish({ won: false, nextIndex: 2, error: err1 ?? r0.error });
        }
      });

      hedgeTimer = setTimeout(() => {
        if (settled || p0Done) return;
        hedgedStarted = true;
        rpcTotalFailovers += 1;
        attemptBatchOnEndpoint(candidates[1], bodyJson, requests, timeoutMs, circuitOpts, ctrl1).then((r1) => {
          p1Done = true;
          if (r1.ok) {
            recordRpcSlow(candidates[0], Math.max(400, performance.now() - t0 + 250));
            ctrl0.abort();
            finish({ won: true, data: r1.data });
            return;
          }
          err1 = r1.error;
          if (p0Done) {
            finish({ won: false, nextIndex: 2, error: r1.error ?? err0! });
          }
        });
      }, hedgeDelayMs);
    });

    if (hedgeResult.won) {
      return hedgeResult.data;
    }
    lastErr = hedgeResult.error;
    startIndex = hedgeResult.nextIndex;
  }

  for (let i = startIndex; i < candidates.length; i++) {
    const rpcUrl = candidates[i];
    if (i > 0) rpcTotalFailovers += 1;
    const outcome = await attemptBatchOnEndpoint(rpcUrl, bodyJson, requests, timeoutMs, circuitOpts);
    if (outcome.ok) {
      return outcome.data;
    }
    lastErr = outcome.error;
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'All RPC endpoints failed'));
}

type CallAttemptOutcome<T> =
  | { ok: true; data: { result?: T; error?: { message?: string; code?: number } } }
  | { ok: false; error: Error };

async function attemptCallOnEndpoint<T>(
  rpcUrl: string,
  bodyJson: string,
  timeoutMs: number,
  circuitOpts?: RpcCircuitBreakerConfig,
  externalController?: AbortController
): Promise<CallAttemptOutcome<T>> {
  const t0 = performance.now();
  const controller = externalController ?? new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyJson,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      const msg = `RPC HTTP ${res.status} (${redactRpcUrl(rpcUrl)})`;
      if (res.status === 429) {
        recordRpcRateLimitFailure(rpcUrl, msg, true, circuitOpts);
      }
      return { ok: false, error: new Error(msg) };
    }
    const json = (await res.json()) as { result?: T; error?: { message?: string; code?: number } };
    if (json.result !== undefined) {
      recordRpcSuccess(rpcUrl, performance.now() - t0);
      return { ok: true, data: json };
    }
    if (json.error !== undefined) {
      // Short-circuit ONLY on genuine EVM execution reverts (code === 3 or /execution reverted|revert/i).
      // Infrastructure, rate-limit, and node errors MUST fail over to the next configured RPC URL.
      if (isEvmExecutionRevertError(json.error)) {
        recordRpcSuccess(rpcUrl, performance.now() - t0);
        return { ok: true, data: json };
      }
      const msg = sanitizeRpcErrorText(
        json.error.message ?? `RPC error ${json.error.code ?? ''}`,
        rpcUrl
      );
      if (isRateLimitRpcError(json.error)) {
        recordRpcRateLimitFailure(rpcUrl, msg, json.error.code === 429, circuitOpts);
      }
      return { ok: false, error: new Error(msg) };
    }
    return { ok: false, error: new Error('Empty JSON-RPC response') };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      error:
        err instanceof Error
          ? new Error(sanitizeRpcErrorText(err.message, rpcUrl))
          : new Error(sanitizeRpcErrorText(String(err), rpcUrl)),
    };
  }
}

export async function evmJsonRpcCall<T = string>(
  rpcUrls: string[],
  method: string,
  params: unknown[],
  timeoutMs = 3800,
  circuitOpts?: RpcCircuitBreakerConfig
): Promise<{ result?: T; error?: { message?: string; code?: number } }> {
  const enableMetaCache =
    CACHEABLE_RPC_METADATA_METHODS.has(method) &&
    (circuitOpts?.useMetadataCache === true ||
      (circuitOpts?.useMetadataCache !== false && isUsingNativeFetch()));

  if (enableMetaCache && rpcUrls.length > 0) {
    const cacheKey = `${rpcUrls[0]}:${method}:${params.length > 0 ? JSON.stringify(params) : ''}`;
    const outcome = await rpcMetadataSwrCache.run(
      cacheKey,
      () => evmJsonRpcCallUncached<T>(rpcUrls, method, params, timeoutMs, circuitOpts),
      {
        refresh: Boolean(circuitOpts?.refresh),
        cachePredicate: (val) => val.result !== undefined && val.error === undefined,
      }
    );
    return outcome.value as { result?: T; error?: { message?: string; code?: number } };
  }

  return evmJsonRpcCallUncached<T>(rpcUrls, method, params, timeoutMs, circuitOpts);
}

async function evmJsonRpcCallUncached<T = string>(
  rpcUrls: string[],
  method: string,
  params: unknown[],
  timeoutMs = 3800,
  circuitOpts?: RpcCircuitBreakerConfig
): Promise<{ result?: T; error?: { message?: string; code?: number } }> {
  rpcTotalCalls += 1;
  const candidates = selectRpcCandidates(rpcUrls, circuitOpts);
  const bodyJson = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  let lastErr: unknown;
  let startIndex = 0;

  if (candidates.length >= 2 && timeoutMs >= 600) {
    const hedgeDelayMs = Math.min(RPC_HEDGE_DELAY_MS, Math.floor(timeoutMs * 0.25));
    const ctrl0 = new AbortController();
    const ctrl1 = new AbortController();
    const t0 = performance.now();
    const p0 = attemptCallOnEndpoint<T>(candidates[0], bodyJson, timeoutMs, circuitOpts, ctrl0);

    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
    let hedgedStarted = false;
    const hedgeResult = await new Promise<
      | { won: true; data: { result?: T; error?: { message?: string; code?: number } } }
      | { won: false; nextIndex: number; error: Error }
    >((resolve) => {
      let settled = false;
      let p0Done = false;
      let p1Done = false;
      let err0: Error | undefined;
      let err1: Error | undefined;

      const finish = (
        res:
          | { won: true; data: { result?: T; error?: { message?: string; code?: number } } }
          | { won: false; nextIndex: number; error: Error }
      ) => {
        if (settled) return;
        settled = true;
        if (hedgeTimer) clearTimeout(hedgeTimer);
        resolve(res);
      };

      p0.then((r0) => {
        p0Done = true;
        if (r0.ok) {
          if (hedgedStarted) ctrl1.abort();
          finish({ won: true, data: r0.data });
          return;
        }
        err0 = r0.error;
        if (!hedgedStarted) {
          finish({ won: false, nextIndex: 1, error: r0.error });
        } else if (p1Done) {
          finish({ won: false, nextIndex: 2, error: err1 ?? r0.error });
        }
      });

      hedgeTimer = setTimeout(() => {
        if (settled || p0Done) return;
        hedgedStarted = true;
        rpcTotalFailovers += 1;
        attemptCallOnEndpoint<T>(candidates[1], bodyJson, timeoutMs, circuitOpts, ctrl1).then((r1) => {
          p1Done = true;
          if (r1.ok) {
            recordRpcSlow(candidates[0], Math.max(400, performance.now() - t0 + 250));
            ctrl0.abort();
            finish({ won: true, data: r1.data });
            return;
          }
          err1 = r1.error;
          if (p0Done) {
            finish({ won: false, nextIndex: 2, error: r1.error ?? err0! });
          }
        });
      }, hedgeDelayMs);
    });

    if (hedgeResult.won) {
      return hedgeResult.data;
    }
    lastErr = hedgeResult.error;
    startIndex = hedgeResult.nextIndex;
  }

  for (let i = startIndex; i < candidates.length; i++) {
    const rpcUrl = candidates[i];
    if (i > 0) rpcTotalFailovers += 1;
    const outcome = await attemptCallOnEndpoint<T>(rpcUrl, bodyJson, timeoutMs, circuitOpts);
    if (outcome.ok) {
      return outcome.data;
    }
    lastErr = outcome.error;
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'All RPC endpoints failed'));
}

export interface LiveChainScanOutput {
  chain: ChainConfig;
  ok: boolean;
  error?: string;
  blockNumber: number;
  gasPriceWei: bigint;
  nativeBalanceWei: bigint;
  tokenBalances: Map<string, bigint>;
  /** Optional Uniswap v3 / Aerodrome CL NFT manager balanceOf counts folded into the same Multicall3. */
  nftManagerCounts?: Map<string, bigint>;
}

/**
 * Queries one EVM chain in a SINGLE HTTP JSON-RPC batch:
 *   1. eth_blockNumber
 *   2. eth_gasPrice
 *   3. eth_getBalance(wallet)
 *   4. eth_call(Multicall3.aggregate3) for all registered ERC-20, DeFi receipt tokens,
 *      and optional Uniswap v3 / Aerodrome CL NFT position managers
 */
export async function scanSingleEvmChain(
  chain: ChainConfig,
  walletAddress: string,
  tokens: TokenDescriptor[],
  nftManagerAddresses?: string[]
): Promise<LiveChainScanOutput> {
  const balanceCallData = '0x' + BALANCE_OF_SELECTOR + pad32(walletAddress);
  const nftManagers = nftManagerAddresses?.length ? nftManagerAddresses : [];
  const totalCalls = tokens.length + nftManagers.length;
  const calls = new Array<{ target: string; allowFailure: boolean; callData: string }>(totalCalls);
  for (let i = 0; i < tokens.length; i++) {
    calls[i] = {
      target: tokens[i].address,
      allowFailure: true,
      callData: balanceCallData,
    };
  }
  for (let j = 0; j < nftManagers.length; j++) {
    calls[tokens.length + j] = {
      target: nftManagers[j],
      allowFailure: true,
      callData: balanceCallData,
    };
  }
  const multicallData = encodeMulticall3Aggregate3(calls);

  try {
    const urls = chain.rpcUrls?.length ? chain.rpcUrls : [chain.rpcUrl];
    const batch = await evmJsonRpcBatch(urls, [
      { id: 1, method: 'eth_blockNumber', params: [] },
      { id: 2, method: 'eth_gasPrice', params: [] },
      { id: 3, method: 'eth_getBalance', params: [walletAddress, 'latest'] },
      {
        id: 4,
        method: 'eth_call',
        params: [{ to: chain.multicall3, data: multicallData }, 'latest'],
      },
    ]);

    let blockHex: string | undefined;
    let gasHex = '0x3b9aca00';
    let balHex: string | undefined;
    let mcHex: string | undefined;
    for (let i = 0; i < batch.length; i++) {
      const r = batch[i];
      if (r.id === 1) blockHex = r.result;
      else if (r.id === 2 && r.result !== undefined) gasHex = r.result;
      else if (r.id === 3) balHex = r.result;
      else if (r.id === 4) mcHex = r.result;
    }

    if (blockHex === undefined || balHex === undefined || mcHex === undefined) {
      throw new Error(`Incomplete RPC batch response for ${chain.name}`);
    }

    const tokenBalances = new Map<string, bigint>();
    const decoded = decodeMulticall3Aggregate3(mcHex);
    const limit = Math.min(tokens.length, decoded.length);
    for (let i = 0; i < limit; i++) {
      const item = decoded[i];
      if (!item.success) continue;
      const ret = item.returnData;
      // ret starts with '0x'; need at least 66 chars (0x + 64 hex)
      if (ret.length < 66) continue;
      // Fast skip for all-zero balance words (avoids BigInt allocation on 80-95% of empty slots)
      let allZero = true;
      for (let j = 2; j < 66; j++) {
        if (ret.charCodeAt(j) !== 48) {
          allZero = false;
          break;
        }
      }
      if (allZero) continue;
      const val = BigInt(ret.length === 66 ? ret : ret.slice(0, 66));
      if (val > 0n) {
        tokenBalances.set(tokens[i].address.toLowerCase(), val);
      }
    }

    let nftManagerCounts: Map<string, bigint> | undefined;
    if (nftManagers.length > 0 && decoded.length >= tokens.length + nftManagers.length) {
      nftManagerCounts = new Map<string, bigint>();
      for (let j = 0; j < nftManagers.length; j++) {
        const item = decoded[tokens.length + j];
        if (!item?.success) continue;
        const ret = item.returnData;
        if (ret.length < 66) continue;
        let allZero = true;
        for (let k = 2; k < 66; k++) {
          if (ret.charCodeAt(k) !== 48) {
            allZero = false;
            break;
          }
        }
        if (allZero) continue;
        const val = BigInt(ret.length === 66 ? ret : ret.slice(0, 66));
        if (val > 0n) {
          nftManagerCounts.set(nftManagers[j].toLowerCase(), val);
        }
      }
    }

    return {
      chain,
      ok: true,
      blockNumber: Number(BigInt(blockHex)),
      gasPriceWei: BigInt(gasHex),
      nativeBalanceWei: BigInt(balHex),
      tokenBalances,
      ...(nftManagerCounts ? { nftManagerCounts } : {}),
    };
  } catch (err) {
    return {
      chain,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      blockNumber: 0,
      gasPriceWei: 1_000_000_000n,
      nativeBalanceWei: 0n,
      tokenBalances: new Map(),
    };
  }
}
