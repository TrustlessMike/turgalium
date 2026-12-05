import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUST_INTEL_ENGINE_VERSION = 'turgalium-rust-intel-v1.0.0';
export const RUST_INTEL_PROTOCOL_FEE_BPS = 0 as const;
export const RUST_INTEL_MAX_SANE_APY_PCT = 250 as const;
export const RUST_INTEL_WEIGHT_SUM_BPS = 10_000 as const;
export const RUST_INTEL_MIN_WEIGHT_BPS = 400 as const;
export const RUST_INTEL_MAX_WEIGHT_BPS = 3500 as const;
export const RUST_INTEL_MAX_EPOCH_DELTA_BPS = 500 as const;

export const RUST_INTEL_REGIME_CODES = Object.freeze({
  HIGH_VOL_CHOP: 0,
  TRENDING_BULL: 1,
  RISK_OFF_STRESS: 2,
  LOW_VOL_COMPRESS: 3,
} as const);

export const RUST_INTEL_WEIGHT_ORDER = Object.freeze([
  'netApy',
  'tvlDepth',
  'rateStability',
  'ilPenalty',
  'utilizationPenalty',
  'oneClickBonus',
  'rewardDecayDiscount',
  'regimeFit',
] as const);

export type EngineRuntime = 'rust-wasm' | 'ts-fallback';
export type CompoundingModel = 'continuous' | 'daily' | 'epoch' | 'weekly' | 'simple';
export type MarketRegime =
  | 'HIGH_VOL_CHOP'
  | 'TRENDING_BULL'
  | 'RISK_OFF_STRESS'
  | 'LOW_VOL_COMPRESS';
export type StrategyCategory =
  | 'sol_lst'
  | 'stable_lending'
  | 'perps_lp'
  | 'dex_lp'
  | 'sol_lending'
  | 'other';
export type StrategyRiskTier = 'low' | 'moderate' | 'elevated';
export type RegimeFitLabel = 'STRONG_FIT' | 'FAVORABLE' | 'NEUTRAL' | 'DEFENSIVE' | 'HEADWIND';

export interface RateConversionRequest {
  compoundingModel: CompoundingModel;
  aprPct?: number;
  apyPct?: number;
  baseAprPct?: number;
  rewardAprPct?: number;
  rewardsAutoCompounded?: boolean;
  venueFeeBps?: number;
  amortizedSlippageBps?: number;
  collateralApyPct?: number;
  borrowApyPct?: number;
  ltv?: number;
}

export interface LeveragedCarrySummary {
  collateralApyPct: number;
  borrowApyPct: number;
  ltv: number;
  netCarryPct: number;
  leveragedEquityApyPct: number;
  leverageMultiplier: number;
  positiveCarry: boolean;
}

export interface RateConversionResult {
  engineRuntime: EngineRuntime;
  protocolFeeBps: 0;
  compoundingModel: CompoundingModel;
  compoundingPeriodsPerYear: number;
  aprPct: number;
  apyPct: number;
  aprBps: number;
  apyBps: number;
  baseAprPct: number;
  rewardAprPct: number;
  baseApyPct: number;
  rewardApyPct: number;
  netEffectiveApyPct: number;
  leveragedCarry: LeveragedCarrySummary | null;
}

export interface MarketConditionsInput {
  solChange24hPct: number;
  solRealizedVolPct: number;
  usdcBorrowAprPct: number;
  solBorrowAprPct: number;
  jlpApyPct: number;
  avgLendingUtilizationPct: number;
  topStableApyPct: number;
  topSolLstApyPct: number;
}

export interface RegimeClassification {
  engineRuntime: EngineRuntime;
  regime: MarketRegime;
  regimeCode: 0 | 1 | 2 | 3;
  confidencePct: number;
  rationale: string;
  regimeScores: Record<MarketRegime, number>;
}

export interface PolicyWeightsBps {
  netApy: number;
  tvlDepth: number;
  rateStability: number;
  ilPenalty: number;
  utilizationPenalty: number;
  oneClickBonus: number;
  rewardDecayDiscount: number;
  regimeFit: number;
}

export type WeightsTuple8 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface StrategyPolicyState {
  version: number;
  protocolFeeBps: 0;
  policyEpoch: number;
  observationsCount: number;
  maeBps: number;
  rmseBps: number;
  directionalAccuracyPct: number;
  lastWeightDeltaBps: number;
  weightsBps: PolicyWeightsBps;
  weightsArrayBps: WeightsTuple8;
  policyHash: string;
}

export interface StrategyCandidateInput {
  id: string;
  protocol: string;
  symbol: string;
  category: StrategyCategory;
  compoundingModel: CompoundingModel;
  aprPct?: number;
  apyPct?: number;
  baseAprPct?: number;
  rewardAprPct?: number;
  rewardsAutoCompounded?: boolean;
  venueFeeBps?: number;
  amortizedSlippageBps?: number;
  tvlUsd?: number | null;
  utilizationPct?: number | null;
  ilRisk: boolean;
  stablecoin: boolean;
  volatility30dPct?: number | null;
  riskTier: StrategyRiskTier;
  oneClickExecutable: boolean;
  protocolFeeBps?: number;
}

export interface RankedStrategyItem {
  id: string;
  protocol: string;
  symbol: string;
  category: StrategyCategory;
  compoundingModel: CompoundingModel;
  compoundingPeriodsPerYear: number;
  aprPct: number;
  apyPct: number;
  baseAprPct: number;
  rewardAprPct: number;
  netEffectiveApyPct: number;
  score: number;
  rank: number;
  regimeFitLabel: RegimeFitLabel;
  protocolFeeBps: 0;
  factorScores: PolicyWeightsBps;
}

export interface RejectedStrategyItem {
  id: string;
  reason: string;
}

export interface EvaluateAndRankResult {
  engineRuntime: EngineRuntime;
  engineVersion: string;
  protocolFeeBps: 0;
  policyEpoch: number;
  policyHash: string;
  regime: RegimeClassification;
  ranked: RankedStrategyItem[];
  rejected: RejectedStrategyItem[];
}

export interface StrategyObservationInput {
  strategyId: string;
  predictedApyPct: number;
  realizedApyPct: number;
  realizedVolPenalty: number;
  riskEvent: boolean;
  hadIlRisk?: boolean;
  hadHighUtilization?: boolean;
  hadHighRewardShare?: boolean;
  wasLowTvl?: boolean;
  wasOneClick?: boolean;
  regimeAligned?: boolean;
}

export interface SelfImproveResult {
  engineRuntime: EngineRuntime;
  protocolFeeBps: 0;
  state: StrategyPolicyState;
  batchMaeBps: number;
  batchRmseBps: number;
  batchDirectionalAccuracyPct: number;
  acceptedObservations: number;
  rejectedObservations: number;
}

export interface RustIntelEngineInfo {
  engineRuntime: EngineRuntime;
  engineVersion: string;
  wasmPath: string | null;
  wasmBytes: number;
  wasmSha256: string | null;
  protocolFeeBps: 0;
  fallbackReason: string | null;
}

interface TurgaliumWasmExports {
  memory: WebAssembly.Memory;
  alloc: (len: number) => number;
  dealloc: (ptr: number, len: number) => void;
  wasm_last_len: () => number;
  wasm_convert_rates: (ptr: number, len: number) => number;
  wasm_classify_regime: (ptr: number, len: number) => number;
  wasm_default_policy_state: () => number;
  wasm_eval_and_rank: (ptr: number, len: number) => number;
  wasm_self_improve: (ptr: number, len: number) => number;
  wasm_policy_hash: (ptr: number, len: number) => number;
}

interface LoadedWasmHandle {
  exports: TurgaliumWasmExports;
  info: RustIntelEngineInfo;
}

const DEFAULT_WEIGHTS_ARRAY: WeightsTuple8 = [2400, 1600, 1300, 1100, 900, 800, 700, 1200];
const PER_WEIGHT_MIN_BPS: WeightsTuple8 = [800, 800, 600, 600, 500, 400, 400, 500];
const PER_WEIGHT_MAX_BPS: WeightsTuple8 = [3500, 3000, 2600, 2500, 2200, 2000, 2000, 2500];

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let cachedRuntime: LoadedWasmHandle | null = null;
let cachedFallbackInfo: RustIntelEngineInfo | null = null;
let initPromise: Promise<RustIntelEngineInfo> | null = null;

function resolveCandidateWasmPaths(explicitPath?: string): string[] {
  const candidates: string[] = [];
  if (explicitPath) {
    candidates.push(path.resolve(explicitPath));
    return candidates;
  }
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.join(here, 'turgalium_intel.wasm'));
    // When executed from dist/src/solana/rust-intel-bridge.js, also check repo src/solana/
    candidates.push(path.resolve(here, '../../../src/solana/turgalium_intel.wasm'));
  } catch {
    // ignore URL resolution edge case
  }
  candidates.push(path.resolve(process.cwd(), 'dist', 'src', 'solana', 'turgalium_intel.wasm'));
  candidates.push(path.resolve(process.cwd(), 'src', 'solana', 'turgalium_intel.wasm'));
  return Array.from(new Set(candidates));
}

function findWasmFile(explicitPath?: string): string | null {
  for (const candidate of resolveCandidateWasmPaths(explicitPath)) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // continue searching
    }
  }
  return null;
}

function validateWasmExports(raw: WebAssembly.Exports): TurgaliumWasmExports {
  const required = [
    'memory',
    'alloc',
    'dealloc',
    'wasm_last_len',
    'wasm_convert_rates',
    'wasm_classify_regime',
    'wasm_default_policy_state',
    'wasm_eval_and_rank',
    'wasm_self_improve',
    'wasm_policy_hash',
  ];
  for (const key of required) {
    if (!(key in raw)) {
      throw new Error(`WASM module missing export '${key}'`);
    }
  }
  return raw as unknown as TurgaliumWasmExports;
}

function readAndFreeWasmResult(
  exports: TurgaliumWasmExports,
  outPtr: number
): Record<string, unknown> {
  const outLen = exports.wasm_last_len();
  if (!outPtr || outLen <= 0) {
    throw new Error('Rust WASM returned empty result buffer');
  }
  try {
    const outBytes = new Uint8Array(exports.memory.buffer, outPtr, outLen).slice();
    return JSON.parse(textDecoder.decode(outBytes)) as Record<string, unknown>;
  } finally {
    exports.dealloc(outPtr, outLen);
  }
}

function callWasmJson(
  exports: TurgaliumWasmExports,
  fn: (ptr: number, len: number) => number,
  payload: unknown
): Record<string, unknown> {
  const encoded = textEncoder.encode(JSON.stringify(payload));
  const inPtr = exports.alloc(encoded.length);
  if (!inPtr) {
    throw new Error('Rust WASM alloc returned null pointer');
  }
  try {
    new Uint8Array(exports.memory.buffer, inPtr, encoded.length).set(encoded);
    const outPtr = fn(inPtr, encoded.length);
    return readAndFreeWasmResult(exports, outPtr);
  } finally {
    exports.dealloc(inPtr, encoded.length);
  }
}

function encodeMaybeNonFinite(v: number | null | undefined): number | string | null | undefined {
  if (v === undefined || v === null) return v;
  if (Number.isNaN(v)) return 'NaN';
  if (v === Number.POSITIVE_INFINITY) return 'Infinity';
  if (v === Number.NEGATIVE_INFINITY) return '-Infinity';
  return v;
}

function fallbackEngineInfo(reason: string): RustIntelEngineInfo {
  return {
    engineRuntime: 'ts-fallback',
    engineVersion: RUST_INTEL_ENGINE_VERSION,
    wasmPath: null,
    wasmBytes: 0,
    wasmSha256: null,
    protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
    fallbackReason: reason,
  };
}

/**
 * Initialize and verify the compiled Rust WASM intelligence engine via Node `WebAssembly.instantiate`.
 * Reports `engineRuntime: 'rust-wasm'` on success or honestly falls back to `'ts-fallback'`.
 */
export async function initRustIntelEngine(options?: {
  wasmPath?: string;
  forceReload?: boolean;
}): Promise<RustIntelEngineInfo> {
  if (!options?.forceReload && !options?.wasmPath) {
    if (cachedRuntime) return cachedRuntime.info;
    if (cachedFallbackInfo) return cachedFallbackInfo;
    if (initPromise) return initPromise;
  }

  const loader = (async (): Promise<RustIntelEngineInfo> => {
    try {
      const wasmPath = findWasmFile(options?.wasmPath);
      if (!wasmPath) {
        const info = fallbackEngineInfo('turgalium_intel.wasm artifact not found');
        cachedRuntime = null;
        cachedFallbackInfo = info;
        return info;
      }

      const wasmBytes = fs.readFileSync(wasmPath);
      const wasmSha256 = crypto.createHash('sha256').update(wasmBytes).digest('hex');
      const instantiated = await WebAssembly.instantiate(wasmBytes, {});
      const exportsObj = validateWasmExports(instantiated.instance.exports);

      // Smoke-verify engine readiness and zero-fee invariant
      const probe = readAndFreeWasmResult(exportsObj, exportsObj.wasm_default_policy_state());
      if (probe.ok !== true) {
        throw new Error('WASM readiness probe failed');
      }

      const info: RustIntelEngineInfo = {
        engineRuntime: 'rust-wasm',
        engineVersion:
          typeof probe.engine_version === 'string'
            ? probe.engine_version
            : RUST_INTEL_ENGINE_VERSION,
        wasmPath,
        wasmBytes: wasmBytes.byteLength,
        wasmSha256,
        protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
        fallbackReason: null,
      };
      cachedRuntime = { exports: exportsObj, info };
      cachedFallbackInfo = null;
      return info;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const info = fallbackEngineInfo(reason);
      cachedRuntime = null;
      cachedFallbackInfo = info;
      return info;
    } finally {
      initPromise = null;
    }
  })();

  if (!options?.forceReload && !options?.wasmPath) {
    initPromise = loader;
  }
  return loader;
}

/**
 * Synchronously inspect the current engine runtime status.
 * If not yet initialized, attempts a synchronous WASM load so callers immediately see `'rust-wasm'`.
 */
export function getRustIntelEngineInfo(): RustIntelEngineInfo {
  if (cachedRuntime) return cachedRuntime.info;
  if (cachedFallbackInfo) return cachedFallbackInfo;

  try {
    const wasmPath = findWasmFile();
    if (!wasmPath) {
      cachedFallbackInfo = fallbackEngineInfo('turgalium_intel.wasm artifact not found');
      return cachedFallbackInfo;
    }
    const wasmBytes = fs.readFileSync(wasmPath);
    const wasmSha256 = crypto.createHash('sha256').update(wasmBytes).digest('hex');
    const mod = new WebAssembly.Module(wasmBytes);
    const instance = new WebAssembly.Instance(mod, {});
    const exportsObj = validateWasmExports(instance.exports);
    const probe = readAndFreeWasmResult(exportsObj, exportsObj.wasm_default_policy_state());
    if (probe.ok !== true) {
      throw new Error('WASM readiness probe failed');
    }
    const info: RustIntelEngineInfo = {
      engineRuntime: 'rust-wasm',
      engineVersion:
        typeof probe.engine_version === 'string'
          ? probe.engine_version
          : RUST_INTEL_ENGINE_VERSION,
      wasmPath,
      wasmBytes: wasmBytes.byteLength,
      wasmSha256,
      protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
      fallbackReason: null,
    };
    cachedRuntime = { exports: exportsObj, info };
    return info;
  } catch (err) {
    cachedFallbackInfo = fallbackEngineInfo(err instanceof Error ? err.message : String(err));
    return cachedFallbackInfo;
  }
}

export function resetRustIntelEngineForTests(): void {
  cachedRuntime = null;
  cachedFallbackInfo = null;
  initPromise = null;
}

// ---------- Synchronous exact math helpers (100% parity with Rust rates.rs) ----------

export function compoundingPeriodsPerYear(model: CompoundingModel): number {
  switch (model) {
    case 'continuous':
      return 0;
    case 'daily':
      return 365;
    case 'epoch':
      return 146;
    case 'weekly':
      return 52;
    case 'simple':
      return 1;
  }
}

export function aprToApyPct(aprPct: number, model: CompoundingModel): number {
  if (!Number.isFinite(aprPct)) {
    throw new RangeError('aprPct must be finite');
  }
  if (aprPct === 0) return 0;
  const r = aprPct / 100;
  let apyDec: number;
  if (model === 'continuous') {
    apyDec = Math.expm1(r);
  } else if (model === 'simple') {
    apyDec = r;
  } else {
    const n = compoundingPeriodsPerYear(model);
    const perPeriod = r / n;
    if (perPeriod <= -1) {
      throw new RangeError('aprPct causes per-period rate <= -100%');
    }
    apyDec = Math.expm1(n * Math.log1p(perPeriod));
  }
  const apyPct = apyDec * 100;
  if (!Number.isFinite(apyPct)) {
    throw new RangeError('aprToApyPct overflowed to non-finite value');
  }
  return apyPct;
}

export function apyToAprPct(apyPct: number, model: CompoundingModel): number {
  if (!Number.isFinite(apyPct)) {
    throw new RangeError('apyPct must be finite');
  }
  if (apyPct === 0) return 0;
  const y = apyPct / 100;
  if (y <= -1) {
    throw new RangeError('apyPct must be > -100%');
  }
  let aprDec: number;
  if (model === 'continuous') {
    aprDec = Math.log1p(y);
  } else if (model === 'simple') {
    aprDec = y;
  } else {
    const n = compoundingPeriodsPerYear(model);
    aprDec = n * Math.expm1(Math.log1p(y) / n);
  }
  const aprPct = aprDec * 100;
  if (!Number.isFinite(aprPct)) {
    throw new RangeError('apyToAprPct overflowed to non-finite value');
  }
  return aprPct;
}

export function aprToApyBps(aprBps: number, model: CompoundingModel): number {
  if (!Number.isFinite(aprBps) || aprBps < 0) {
    throw new RangeError('aprBps must be a non-negative finite number');
  }
  return Math.round(aprToApyPct(aprBps / 100, model) * 100);
}

export function apyToAprBps(apyBps: number, model: CompoundingModel): number {
  if (!Number.isFinite(apyBps) || apyBps < 0) {
    throw new RangeError('apyBps must be a non-negative finite number');
  }
  return Math.round(apyToAprPct(apyBps / 100, model) * 100);
}

export function computeLeveragedNetCarryPct(
  collateralApyPct: number,
  borrowApyPct: number,
  ltv: number
): number {
  if (!Number.isFinite(collateralApyPct) || !Number.isFinite(borrowApyPct) || !Number.isFinite(ltv)) {
    throw new RangeError('leveraged carry inputs must be finite');
  }
  if (ltv < 0 || ltv >= 0.99) {
    throw new RangeError('ltv must be in [0, 0.99)');
  }
  return collateralApyPct - ltv * borrowApyPct;
}

// ---------- Canonical state mappers & deterministic SHA-256 (parity with Rust policy.rs) ----------

function weightsFromArray(arr: WeightsTuple8): PolicyWeightsBps {
  return {
    netApy: arr[0],
    tvlDepth: arr[1],
    rateStability: arr[2],
    ilPenalty: arr[3],
    utilizationPenalty: arr[4],
    oneClickBonus: arr[5],
    rewardDecayDiscount: arr[6],
    regimeFit: arr[7],
  };
}

function weightsToArray(w: PolicyWeightsBps): WeightsTuple8 {
  return [
    w.netApy,
    w.tvlDepth,
    w.rateStability,
    w.ilPenalty,
    w.utilizationPenalty,
    w.oneClickBonus,
    w.rewardDecayDiscount,
    w.regimeFit,
  ];
}

function computeCanonicalPolicyHashTs(state: Omit<StrategyPolicyState, 'policyHash'>): string {
  const buf = Buffer.alloc(72);
  let off = 0;
  off += buf.write('turgalium-intel-policy-v1', off, 'ascii');
  buf.writeUInt8(state.version & 0xff, off);
  off += 1;
  buf.writeUInt16LE(RUST_INTEL_PROTOCOL_FEE_BPS, off);
  off += 2;
  buf.writeBigUInt64LE(BigInt(Math.max(0, Math.trunc(state.policyEpoch))), off);
  off += 8;
  buf.writeBigUInt64LE(BigInt(Math.max(0, Math.trunc(state.observationsCount))), off);
  off += 8;
  buf.writeUInt32LE(Math.max(0, Math.trunc(state.maeBps)) >>> 0, off);
  off += 4;
  buf.writeUInt32LE(Math.max(0, Math.trunc(state.rmseBps)) >>> 0, off);
  off += 4;
  const dirBps = Number.isFinite(state.directionalAccuracyPct)
    ? Math.round(Math.min(100, Math.max(0, state.directionalAccuracyPct)) * 100)
    : 0;
  buf.writeUInt16LE(dirBps & 0xffff, off);
  off += 2;
  buf.writeUInt16LE(Math.max(0, Math.trunc(state.lastWeightDeltaBps)) & 0xffff, off);
  off += 2;
  for (const w of state.weightsArrayBps) {
    buf.writeUInt16LE(Math.max(0, Math.trunc(w)) & 0xffff, off);
    off += 2;
  }
  return `0x${crypto.createHash('sha256').update(buf).digest('hex')}`;
}

export function createDefaultPolicyStateSync(): StrategyPolicyState {
  const weightsArrayBps: WeightsTuple8 = [...DEFAULT_WEIGHTS_ARRAY];
  const base = {
    version: 1,
    protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
    policyEpoch: 0,
    observationsCount: 0,
    maeBps: 0,
    rmseBps: 0,
    directionalAccuracyPct: 0,
    lastWeightDeltaBps: 0,
    weightsBps: weightsFromArray(weightsArrayBps),
    weightsArrayBps,
  };
  return {
    ...base,
    policyHash: computeCanonicalPolicyHashTs(base),
  };
}

function serializeStateToWasm(state: StrategyPolicyState | null): Record<string, unknown> | null {
  if (!state) return null;
  return {
    version: state.version,
    protocol_fee_bps: RUST_INTEL_PROTOCOL_FEE_BPS,
    policy_epoch: state.policyEpoch,
    observations_count: state.observationsCount,
    mae_bps: state.maeBps,
    rmse_bps: state.rmseBps,
    directional_accuracy_pct: state.directionalAccuracyPct,
    last_weight_delta_bps: state.lastWeightDeltaBps,
    weights_bps: {
      net_apy: state.weightsBps.netApy,
      tvl_depth: state.weightsBps.tvlDepth,
      rate_stability: state.weightsBps.rateStability,
      il_penalty: state.weightsBps.ilPenalty,
      utilization_penalty: state.weightsBps.utilizationPenalty,
      one_click_bonus: state.weightsBps.oneClickBonus,
      reward_decay_discount: state.weightsBps.rewardDecayDiscount,
      regime_fit: state.weightsBps.regimeFit,
    },
  };
}

function parseStateFromWasm(raw: Record<string, unknown>): StrategyPolicyState {
  const w = raw.weights_bps as Record<string, number>;
  const weightsBps: PolicyWeightsBps = {
    netApy: Number(w.net_apy),
    tvlDepth: Number(w.tvl_depth),
    rateStability: Number(w.rate_stability),
    ilPenalty: Number(w.il_penalty),
    utilizationPenalty: Number(w.utilization_penalty),
    oneClickBonus: Number(w.one_click_bonus),
    rewardDecayDiscount: Number(w.reward_decay_discount),
    regimeFit: Number(w.regime_fit),
  };
  return {
    version: Number(raw.version),
    protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
    policyEpoch: Number(raw.policy_epoch),
    observationsCount: Number(raw.observations_count),
    maeBps: Number(raw.mae_bps),
    rmseBps: Number(raw.rmse_bps),
    directionalAccuracyPct: Number(raw.directional_accuracy_pct),
    lastWeightDeltaBps: Number(raw.last_weight_delta_bps),
    weightsBps,
    weightsArrayBps: weightsToArray(weightsBps),
    policyHash: String(raw.policy_hash),
  };
}

function parseRegimeFromWasm(
  raw: Record<string, unknown>,
  engineRuntime: EngineRuntime
): RegimeClassification {
  const scores = raw.regime_scores as Record<MarketRegime, number>;
  return {
    engineRuntime,
    regime: raw.regime as MarketRegime,
    regimeCode: Number(raw.regime_code) as 0 | 1 | 2 | 3,
    confidencePct: Number(raw.confidence_pct),
    rationale: String(raw.rationale),
    regimeScores: {
      HIGH_VOL_CHOP: Number(scores.HIGH_VOL_CHOP),
      TRENDING_BULL: Number(scores.TRENDING_BULL),
      RISK_OFF_STRESS: Number(scores.RISK_OFF_STRESS),
      LOW_VOL_COMPRESS: Number(scores.LOW_VOL_COMPRESS),
    },
  };
}

function serializeMarketConditionsToWasm(c: MarketConditionsInput): Record<string, unknown> {
  return {
    sol_change_24h_pct: encodeMaybeNonFinite(c.solChange24hPct),
    sol_realized_vol_pct: encodeMaybeNonFinite(c.solRealizedVolPct),
    usdc_borrow_apr_pct: encodeMaybeNonFinite(c.usdcBorrowAprPct),
    sol_borrow_apr_pct: encodeMaybeNonFinite(c.solBorrowAprPct),
    jlp_apy_pct: encodeMaybeNonFinite(c.jlpApyPct),
    avg_lending_utilization_pct: encodeMaybeNonFinite(c.avgLendingUtilizationPct),
    top_stable_apy_pct: encodeMaybeNonFinite(c.topStableApyPct),
    top_sol_lst_apy_pct: encodeMaybeNonFinite(c.topSolLstApyPct),
  };
}

// ---------- TypeScript fallback implementations (parity with Rust when WASM unavailable) ----------

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.min(hi, Math.max(lo, x));
}

function clamp01(x: number): number {
  return clamp(x, 0, 1);
}

function ramp(x: number, lo: number, hi: number): number {
  if (Math.abs(hi - lo) < Number.EPSILON) return x >= hi ? 1 : 0;
  return clamp01((x - lo) / (hi - lo));
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function projectOntoBoundedSimplexTs(
  raw: number[],
  lo: WeightsTuple8,
  hi: WeightsTuple8
): WeightsTuple8 {
  const sanitized = raw.map((v, i) => (Number.isFinite(v) ? v : DEFAULT_WEIGHTS_ARRAY[i]));
  let lowLam = -50_000;
  let highLam = 50_000;
  for (let iter = 0; iter < 80; iter++) {
    const mid = 0.5 * (lowLam + highLam);
    let s = 0;
    for (let i = 0; i < 8; i++) {
      s += clamp(sanitized[i] + mid, lo[i], hi[i]);
    }
    if (s < RUST_INTEL_WEIGHT_SUM_BPS) {
      lowLam = mid;
    } else {
      highLam = mid;
    }
  }
  const lam = 0.5 * (lowLam + highLam);
  const cont = new Array<number>(8);
  const out = new Array<number>(8);
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    cont[i] = clamp(sanitized[i] + lam, lo[i], hi[i]);
    out[i] = clamp(Math.floor(cont[i]), lo[i], hi[i]);
    sum += out[i];
  }
  while (sum < RUST_INTEL_WEIGHT_SUM_BPS) {
    let bestIdx = -1;
    let bestFrac = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 8; i++) {
      if (out[i] < hi[i]) {
        const frac = cont[i] - out[i];
        if (frac > bestFrac + 1e-12) {
          bestFrac = frac;
          bestIdx = i;
        }
      }
    }
    if (bestIdx < 0) break;
    out[bestIdx] += 1;
    sum += 1;
  }
  while (sum > RUST_INTEL_WEIGHT_SUM_BPS) {
    let bestIdx = -1;
    let bestExcess = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 8; i++) {
      if (out[i] > lo[i]) {
        const excess = out[i] - cont[i];
        if (excess > bestExcess + 1e-12) {
          bestExcess = excess;
          bestIdx = i;
        }
      }
    }
    if (bestIdx < 0) break;
    out[bestIdx] -= 1;
    sum -= 1;
  }
  return out as WeightsTuple8;
}

function sanitizeStateTs(state: StrategyPolicyState | null): StrategyPolicyState {
  if (!state) return createDefaultPolicyStateSync();
  const arr = weightsToArray(state.weightsBps);
  const sum = arr.reduce((a, b) => a + b, 0);
  const valid =
    sum === RUST_INTEL_WEIGHT_SUM_BPS &&
    arr.every((w, i) => Number.isInteger(w) && w >= PER_WEIGHT_MIN_BPS[i] && w <= PER_WEIGHT_MAX_BPS[i]);
  const cleanArr = valid
    ? arr
    : projectOntoBoundedSimplexTs(arr, PER_WEIGHT_MIN_BPS, PER_WEIGHT_MAX_BPS);
  const base = {
    version: 1,
    protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
    policyEpoch: Math.max(0, Math.trunc(state.policyEpoch || 0)),
    observationsCount: Math.max(0, Math.trunc(state.observationsCount || 0)),
    maeBps: Math.max(0, Math.trunc(state.maeBps || 0)),
    rmseBps: Math.max(0, Math.trunc(state.rmseBps || 0)),
    directionalAccuracyPct: Number.isFinite(state.directionalAccuracyPct)
      ? clamp(state.directionalAccuracyPct, 0, 100)
      : 0,
    lastWeightDeltaBps: Math.max(0, Math.trunc(state.lastWeightDeltaBps || 0)),
    weightsBps: weightsFromArray(cleanArr),
    weightsArrayBps: cleanArr,
  };
  return {
    ...base,
    policyHash: computeCanonicalPolicyHashTs(base),
  };
}

function convertRatesTsFallback(req: RateConversionRequest): RateConversionResult {
  const model = req.compoundingModel;
  const rewardsAuto = req.rewardsAutoCompounded ?? true;
  const venueFeeBps = Math.min(10_000, Math.max(0, Math.trunc(req.venueFeeBps ?? 0)));
  const slippageBps = Math.max(0, Math.trunc(req.amortizedSlippageBps ?? 0));

  let baseAprPct: number;
  let rewardAprPct: number;
  let aprPct: number;
  let baseApyPct: number;
  let rewardApyPct: number;
  let apyPct: number;

  if (req.baseAprPct !== undefined) {
    if (!Number.isFinite(req.baseAprPct)) throw new RangeError('baseAprPct must be finite');
    rewardAprPct = req.rewardAprPct ?? 0;
    if (!Number.isFinite(rewardAprPct)) throw new RangeError('rewardAprPct must be finite');
    baseAprPct = req.baseAprPct;
    aprPct = baseAprPct + rewardAprPct;
    baseApyPct = aprToApyPct(baseAprPct, model);
    if (rewardsAuto) {
      apyPct = aprToApyPct(aprPct, model);
      rewardApyPct = apyPct - baseApyPct;
    } else {
      rewardApyPct = rewardAprPct;
      apyPct = baseApyPct + rewardAprPct;
    }
  } else if (req.aprPct !== undefined) {
    const reqReward = req.rewardAprPct ?? 0;
    if (!Number.isFinite(req.aprPct) || !Number.isFinite(reqReward)) {
      throw new RangeError('aprPct and rewardAprPct must be finite');
    }
    aprPct = req.aprPct;
    baseAprPct = Math.max(0, aprPct - reqReward);
    rewardAprPct = aprPct - baseAprPct;
    baseApyPct = aprToApyPct(baseAprPct, model);
    if (rewardsAuto) {
      apyPct = aprToApyPct(aprPct, model);
      rewardApyPct = apyPct - baseApyPct;
    } else {
      rewardApyPct = rewardAprPct;
      apyPct = baseApyPct + rewardAprPct;
    }
  } else if (req.apyPct !== undefined) {
    apyPct = req.apyPct;
    aprPct = apyToAprPct(apyPct, model);
    const reqReward = req.rewardAprPct ?? 0;
    if (!Number.isFinite(reqReward)) throw new RangeError('rewardAprPct must be finite');
    baseAprPct = reqReward > 0 && aprPct >= reqReward ? aprPct - reqReward : aprPct;
    rewardAprPct = aprPct - baseAprPct;
    baseApyPct = aprToApyPct(baseAprPct, model);
    rewardApyPct = apyPct - baseApyPct;
  } else {
    throw new RangeError('must supply at least one of baseAprPct, aprPct, or apyPct');
  }

  const feeDrag = apyPct > 0 ? apyPct * (venueFeeBps / 10_000) : 0;
  const netEffectiveApyPct = apyPct - feeDrag - slippageBps / 100;

  let leveragedCarry: LeveragedCarrySummary | null = null;
  const hasAnyCarry =
    req.collateralApyPct !== undefined || req.borrowApyPct !== undefined || req.ltv !== undefined;
  if (hasAnyCarry) {
    if (
      req.collateralApyPct === undefined ||
      req.borrowApyPct === undefined ||
      req.ltv === undefined
    ) {
      throw new RangeError('leveraged carry requires collateralApyPct, borrowApyPct, and ltv');
    }
    const netCarryPct = computeLeveragedNetCarryPct(
      req.collateralApyPct,
      req.borrowApyPct,
      req.ltv
    );
    const leverageMultiplier = 1 / (1 - req.ltv);
    leveragedCarry = {
      collateralApyPct: req.collateralApyPct,
      borrowApyPct: req.borrowApyPct,
      ltv: req.ltv,
      netCarryPct,
      leveragedEquityApyPct: netCarryPct * leverageMultiplier,
      leverageMultiplier,
      positiveCarry: netCarryPct > 0,
    };
  }

  return {
    engineRuntime: 'ts-fallback',
    protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
    compoundingModel: model,
    compoundingPeriodsPerYear: compoundingPeriodsPerYear(model),
    aprPct,
    apyPct,
    aprBps: Math.round(aprPct * 100),
    apyBps: Math.round(apyPct * 100),
    baseAprPct,
    rewardAprPct,
    baseApyPct,
    rewardApyPct,
    netEffectiveApyPct,
    leveragedCarry,
  };
}

function classifyMarketRegimeTsFallback(raw: MarketConditionsInput): RegimeClassification {
  const s = (v: number, fb: number, lo: number, hi: number): [number, boolean] =>
    Number.isFinite(v) ? [clamp(v, lo, hi), false] : [fb, true];
  const [sol24h, d1] = s(raw.solChange24hPct, 0, -90, 200);
  const [solVol, d2] = s(raw.solRealizedVolPct, 50, 0, 300);
  const [usdcBor, d3] = s(raw.usdcBorrowAprPct, 7, 0, 250);
  const [solBor, d4] = s(raw.solBorrowAprPct, 5, 0, 250);
  const [jlpApy, d5] = s(raw.jlpApyPct, 20, -50, 250);
  const [util, d6] = s(raw.avgLendingUtilizationPct, 65, 0, 100);
  const [topStable, d7] = s(raw.topStableApyPct, 6, 0, 250);
  const [topLst, d8] = s(raw.topSolLstApyPct, 7, 0, 250);
  const degraded = [d1, d2, d3, d4, d5, d6, d7, d8].filter(Boolean).length;

  const riskOffStress = clamp01(
    0.38 * ramp(-sol24h, 3.5, 11) +
      0.24 * ramp(util, 82, 96) +
      0.18 * (0.5 * (ramp(usdcBor, 16, 35) + ramp(solBor, 12, 28))) +
      0.15 * ramp(solVol, 75, 125) +
      0.05 * ramp(-jlpApy, 0, 15)
  );
  const trendingBull = clamp01(
    (0.45 * ramp(sol24h, 2, 8.5) +
      0.25 * (ramp(usdcBor, 6.5, 16) * (1 - 0.65 * ramp(util, 90, 98))) +
      0.18 * (0.5 * ramp(topLst, 6.2, 9.5) + 0.5 * ramp(jlpApy, 18, 42)) +
      0.12 * (1 - ramp(solVol, 90, 140))) *
      (1 - ramp(-sol24h, 0.5, 4))
  );
  const highVolChop = clamp01(
    0.42 * ramp(solVol, 55, 95) +
      0.25 * (1 - ramp(Math.abs(sol24h), 4.5, 11)) +
      0.23 * ramp(jlpApy, 22, 48) +
      0.1 * (1 - ramp(Math.abs(util - 72), 18, 35))
  );
  const lowVolCompress = clamp01(
    0.38 * (1 - ramp(solVol, 30, 62)) +
      0.22 * (1 - ramp(Math.abs(sol24h), 2, 6.5)) +
      0.25 * (0.55 * (1 - ramp(usdcBor, 5.5, 12)) + 0.45 * (1 - ramp(topStable, 5.5, 11))) +
      0.15 * (1 - ramp(util, 58, 82))
  );

  const ordered: Array<[MarketRegime, number]> = [
    ['RISK_OFF_STRESS', riskOffStress],
    ['HIGH_VOL_CHOP', highVolChop],
    ['TRENDING_BULL', trendingBull],
    ['LOW_VOL_COMPRESS', lowVolCompress],
  ];
  let bestIdx = 0;
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i][1] > ordered[bestIdx][1] + 1e-12) bestIdx = i;
  }
  const regime = ordered[bestIdx][0];
  const bestScore = ordered[bestIdx][1];
  let secondScore = 0;
  for (let i = 0; i < ordered.length; i++) {
    if (i !== bestIdx && ordered[i][1] > secondScore) secondScore = ordered[i][1];
  }
  const margin = Math.max(0, bestScore - secondScore);
  const confRaw = 42 + 36 * bestScore + 22 * clamp01(margin / 0.35) - degraded * 6;
  const confidencePct = Math.round(clamp(confRaw, 20, 99) * 10) / 10;

  const fmtSign = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}`;
  let rationale: string;
  if (regime === 'RISK_OFF_STRESS') {
    rationale = `Risk-off stress: SOL 24h ${fmtSign(sol24h)}%, vol ${solVol.toFixed(0)}%, lending util ${util.toFixed(0)}%, USDC borrow ${usdcBor.toFixed(1)}% APR; favor liquid stables & conservative LSTs.`;
  } else if (regime === 'TRENDING_BULL') {
    rationale = `Trending bull: SOL 24h ${fmtSign(sol24h)}%, USDC borrow ${usdcBor.toFixed(1)}% APR, top LST ${topLst.toFixed(1)}% APY, JLP ${jlpApy.toFixed(1)}% APY; favor SOL LSTs & positive-carry perps.`;
  } else if (regime === 'HIGH_VOL_CHOP') {
    rationale = `High-vol chop: realized vol ${solVol.toFixed(0)}%, SOL 24h ${fmtSign(sol24h)}%, JLP ${jlpApy.toFixed(1)}% APY capturing two-way flow; favor perp fee capture & low-IL stables.`;
  } else {
    rationale = `Low-vol compression: vol ${solVol.toFixed(0)}%, lending util ${util.toFixed(0)}%, top stable ${topStable.toFixed(1)}% APY, USDC borrow ${usdcBor.toFixed(1)}% APR; favor base LSTs & low-IL carry.`;
  }

  return {
    engineRuntime: 'ts-fallback',
    regime,
    regimeCode: RUST_INTEL_REGIME_CODES[regime],
    confidencePct,
    rationale,
    regimeScores: {
      HIGH_VOL_CHOP: Math.round(highVolChop * 1000) / 1000,
      TRENDING_BULL: Math.round(trendingBull * 1000) / 1000,
      RISK_OFF_STRESS: Math.round(riskOffStress * 1000) / 1000,
      LOW_VOL_COMPRESS: Math.round(lowVolCompress * 1000) / 1000,
    },
  };
}

function regimeFitScoreTs(
  regime: MarketRegime,
  category: StrategyCategory,
  ilRisk: boolean,
  stablecoin: boolean,
  riskTier: StrategyRiskTier
): number {
  let base = 60;
  if (regime === 'RISK_OFF_STRESS') {
    if (category === 'stable_lending') base = 95;
    else if (category === 'sol_lst') base = 76;
    else if (category === 'sol_lending') base = 66;
    else if (category === 'perps_lp') base = 28;
    else if (category === 'dex_lp') base = stablecoin && !ilRisk ? 64 : 20;
    else base = stablecoin ? 72 : 32;
  } else if (regime === 'HIGH_VOL_CHOP') {
    if (category === 'perps_lp') base = 93;
    else if (category === 'stable_lending') base = 84;
    else if (category === 'sol_lst') base = 78;
    else if (category === 'sol_lending') base = 70;
    else if (category === 'dex_lp') base = ilRisk ? 32 : 68;
    else base = 56;
  } else if (regime === 'TRENDING_BULL') {
    if (category === 'sol_lst') base = 95;
    else if (category === 'perps_lp') base = 86;
    else if (category === 'sol_lending') base = 80;
    else if (category === 'dex_lp') base = 72;
    else if (category === 'stable_lending') base = 66;
    else base = 64;
  } else {
    if (category === 'sol_lst') base = 89;
    else if (category === 'stable_lending') base = 84;
    else if (category === 'dex_lp') base = 78;
    else if (category === 'sol_lending') base = 74;
    else if (category === 'perps_lp') base = 54;
    else base = 62;
  }
  const adj =
    regime === 'RISK_OFF_STRESS' && riskTier === 'elevated'
      ? -12
      : regime === 'RISK_OFF_STRESS' && riskTier === 'low'
        ? 4
        : regime === 'HIGH_VOL_CHOP' && riskTier === 'elevated'
          ? -6
          : 0;
  return clamp(base + adj, 0, 100);
}

function regimeFitLabelTs(score: number): RegimeFitLabel {
  if (score >= 88) return 'STRONG_FIT';
  if (score >= 74) return 'FAVORABLE';
  if (score >= 58) return 'NEUTRAL';
  if (score >= 40) return 'DEFENSIVE';
  return 'HEADWIND';
}

function evaluateAndRankTsFallback(
  stateInput: StrategyPolicyState | null,
  conditions: MarketConditionsInput,
  candidates: StrategyCandidateInput[]
): EvaluateAndRankResult {
  const cleanState = sanitizeStateTs(stateInput);
  const regime = classifyMarketRegimeTsFallback(conditions);
  const weights = cleanState.weightsArrayBps;
  const ranked: Array<RankedStrategyItem & { _tvlSort: number }> = [];
  const rejected: RejectedStrategyItem[] = [];

  for (const c of candidates) {
    if (c.protocolFeeBps !== undefined && c.protocolFeeBps !== RUST_INTEL_PROTOCOL_FEE_BPS) {
      rejected.push({ id: c.id, reason: `NON_ZERO_PROTOCOL_FEE (${c.protocolFeeBps} bps)` });
      continue;
    }
    if (c.tvlUsd !== undefined && c.tvlUsd !== null && (!Number.isFinite(c.tvlUsd) || c.tvlUsd < 0)) {
      rejected.push({ id: c.id, reason: 'INVALID_TVL' });
      continue;
    }
    if (
      c.utilizationPct !== undefined &&
      c.utilizationPct !== null &&
      (!Number.isFinite(c.utilizationPct) || c.utilizationPct < 0 || c.utilizationPct > 100)
    ) {
      rejected.push({ id: c.id, reason: 'INVALID_UTILIZATION' });
      continue;
    }
    const maybeRates = [c.aprPct, c.apyPct, c.baseAprPct, c.rewardAprPct];
    if (maybeRates.some((v) => v !== undefined && !Number.isFinite(v))) {
      rejected.push({ id: c.id, reason: 'NON_FINITE_RATE' });
      continue;
    }

    let rateOut: RateConversionResult;
    try {
      rateOut = convertRatesTsFallback({
        compoundingModel: c.compoundingModel,
        aprPct: c.aprPct,
        apyPct: c.apyPct,
        baseAprPct: c.baseAprPct,
        rewardAprPct: c.rewardAprPct,
        rewardsAutoCompounded: c.rewardsAutoCompounded,
        venueFeeBps: c.venueFeeBps,
        amortizedSlippageBps: c.amortizedSlippageBps,
      });
    } catch (err) {
      rejected.push({
        id: c.id,
        reason: `INVALID_RATE: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    if (rateOut.apyPct > RUST_INTEL_MAX_SANE_APY_PCT || rateOut.aprPct > RUST_INTEL_MAX_SANE_APY_PCT) {
      rejected.push({
        id: c.id,
        reason: `APY_OUTLIER_GT_250_PCT (${rateOut.apyPct.toFixed(2)}%)`,
      });
      continue;
    }
    if (rateOut.apyPct <= -100) {
      rejected.push({ id: c.id, reason: 'INVALID_NEGATIVE_APY' });
      continue;
    }

    const netApy = rateOut.netEffectiveApyPct;
    const netApySub =
      netApy <= 0
        ? 0
        : clamp(
            100 * (1 - Math.exp(-Math.min(netApy, 60) / 16)) -
              (netApy > 45 ? Math.min(15, (netApy - 45) * 0.25) : 0),
            0,
            100
          );
    const tvlDepthSub =
      c.tvlUsd !== undefined && c.tvlUsd !== null
        ? c.tvlUsd >= 1
          ? clamp((Math.log10(c.tvlUsd) - 4) * 20, 5, 100)
          : 5
        : 22;
    const tierBase = c.riskTier === 'low' ? 90 : c.riskTier === 'elevated' ? 42 : 70;
    const rateStabilitySub =
      c.volatility30dPct !== undefined &&
      c.volatility30dPct !== null &&
      Number.isFinite(c.volatility30dPct) &&
      c.volatility30dPct >= 0
        ? clamp(0.55 * clamp(100 - c.volatility30dPct * 2.2, 10, 100) + 0.45 * tierBase, 0, 100)
        : tierBase;
    const ilPenaltySub = !c.ilRisk
      ? 100
      : c.stablecoin
        ? regime.regime === 'RISK_OFF_STRESS'
          ? 48
          : 65
        : regime.regime === 'RISK_OFF_STRESS'
          ? 15
          : regime.regime === 'HIGH_VOL_CHOP'
            ? 22
            : regime.regime === 'TRENDING_BULL'
              ? 42
              : 58;
    const utilizationPenaltySub =
      c.utilizationPct === undefined || c.utilizationPct === null
        ? 85
        : c.utilizationPct <= 70
          ? 100
          : c.utilizationPct <= 85
            ? 100 - (c.utilizationPct - 70) * 2
            : c.utilizationPct <= 95
              ? 70 - (c.utilizationPct - 85) * 5
              : clamp(20 - (c.utilizationPct - 95) * 3, 5, 20);
    const oneClickBonusSub = c.oneClickExecutable ? 100 : 30;
    const rewardDecayDiscountSub =
      rateOut.aprPct > 0.01 && rateOut.rewardAprPct > 0
        ? clamp(100 * (1 - 0.78 * clamp01(rateOut.rewardAprPct / rateOut.aprPct)), 15, 100)
        : 100;
    const regimeFitSub = regimeFitScoreTs(
      regime.regime,
      c.category,
      c.ilRisk,
      c.stablecoin,
      c.riskTier
    );

    const subs = [
      netApySub,
      tvlDepthSub,
      rateStabilitySub,
      ilPenaltySub,
      utilizationPenaltySub,
      oneClickBonusSub,
      rewardDecayDiscountSub,
      regimeFitSub,
    ];
    let weighted = 0;
    for (let i = 0; i < 8; i++) weighted += weights[i] * subs[i];
    const score = round2(clamp(weighted / RUST_INTEL_WEIGHT_SUM_BPS, 0, 100));

    ranked.push({
      id: c.id,
      protocol: c.protocol,
      symbol: c.symbol,
      category: c.category,
      compoundingModel: c.compoundingModel,
      compoundingPeriodsPerYear: rateOut.compoundingPeriodsPerYear,
      aprPct: rateOut.aprPct,
      apyPct: rateOut.apyPct,
      baseAprPct: rateOut.baseAprPct,
      rewardAprPct: rateOut.rewardAprPct,
      netEffectiveApyPct: rateOut.netEffectiveApyPct,
      score,
      rank: 0,
      regimeFitLabel: regimeFitLabelTs(regimeFitSub),
      protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
      factorScores: {
        netApy: round2(netApySub),
        tvlDepth: round2(tvlDepthSub),
        rateStability: round2(rateStabilitySub),
        ilPenalty: round2(ilPenaltySub),
        utilizationPenalty: round2(utilizationPenaltySub),
        oneClickBonus: round2(oneClickBonusSub),
        rewardDecayDiscount: round2(rewardDecayDiscountSub),
        regimeFit: round2(regimeFitSub),
      },
      _tvlSort: c.tvlUsd ?? 0,
    });
  }

  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      b.netEffectiveApyPct - a.netEffectiveApyPct ||
      b._tvlSort - a._tvlSort ||
      a.id.localeCompare(b.id)
  );
  const finalRanked: RankedStrategyItem[] = ranked.map(({ _tvlSort: _ignored, ...rest }, idx) => ({
    ...rest,
    rank: idx + 1,
  }));

  return {
    engineRuntime: 'ts-fallback',
    engineVersion: RUST_INTEL_ENGINE_VERSION,
    protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
    policyEpoch: cleanState.policyEpoch,
    policyHash: cleanState.policyHash,
    regime,
    ranked: finalRanked,
    rejected,
  };
}

function selfImproveTsFallback(
  stateInput: StrategyPolicyState | null,
  observations: StrategyObservationInput[]
): SelfImproveResult {
  const prevState = sanitizeStateTs(stateInput);
  const oldW = prevState.weightsArrayBps;
  const valid: StrategyObservationInput[] = [];
  let rejectedObservations = 0;

  for (const obs of observations) {
    if (
      !Number.isFinite(obs.predictedApyPct) ||
      !Number.isFinite(obs.realizedApyPct) ||
      !Number.isFinite(obs.realizedVolPenalty) ||
      Math.abs(obs.predictedApyPct) > RUST_INTEL_MAX_SANE_APY_PCT ||
      Math.abs(obs.realizedApyPct) > RUST_INTEL_MAX_SANE_APY_PCT
    ) {
      rejectedObservations += 1;
      continue;
    }
    valid.push(obs);
  }

  if (valid.length === 0) {
    const unchangedBase = { ...prevState, lastWeightDeltaBps: 0 };
    return {
      engineRuntime: 'ts-fallback',
      protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
      state: { ...unchangedBase, policyHash: computeCanonicalPolicyHashTs(unchangedBase) },
      batchMaeBps: 0,
      batchRmseBps: 0,
      batchDirectionalAccuracyPct: 0,
      acceptedObservations: 0,
      rejectedObservations,
    };
  }

  const n = valid.length;
  let sumAbs = 0;
  let sumSq = 0;
  let sumOver = 0;
  let sumOut = 0;
  let sumVol = 0;
  let riskEvents = 0;
  let ilHits = 0;
  let utilHits = 0;
  let rewardHits = 0;
  let lowTvlHits = 0;
  let oneClickClean = 0;
  let oneClickFail = 0;
  let regimeGood = 0;
  let regimeBad = 0;

  for (const obs of valid) {
    const err = obs.predictedApyPct - obs.realizedApyPct;
    const absBps = Math.abs(err) * 100;
    sumAbs += absBps;
    sumSq += absBps * absBps;
    const vp = clamp(obs.realizedVolPenalty, 0, 100);
    sumVol += vp;
    if (err > 0) sumOver += err;
    else if (!obs.riskEvent && vp < 5) sumOut += -err;
    if (obs.riskEvent) riskEvents += 1;

    const missed = err > 1.5 || obs.riskEvent || vp >= 8;
    if (obs.hadIlRisk === true && missed) ilHits += 1;
    if (obs.hadHighUtilization === true && missed) utilHits += 1;
    if (obs.hadHighRewardShare === true && err > 1) rewardHits += 1;
    if (obs.wasLowTvl === true && missed) lowTvlHits += 1;
    if (obs.wasOneClick === true) {
      if (!missed) oneClickClean += 1;
      else oneClickFail += 1;
    }
    if (obs.regimeAligned === true) {
      if (!missed) regimeGood += 1;
      else regimeBad += 1;
    }
  }

  const batchMaeF = sumAbs / n;
  const batchRmseF = Math.sqrt(sumSq / n);
  let totalPairs = 0;
  let concordant = 0;
  if (n >= 2) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dp = valid[i].predictedApyPct - valid[j].predictedApyPct;
        if (Math.abs(dp) > 0.05) {
          totalPairs += 1;
          const dr = valid[i].realizedApyPct - valid[j].realizedApyPct;
          if (dp * dr > 0 || (Math.abs(dr) <= 0.05 && Math.abs(dp) <= 0.25)) {
            concordant += 1;
          }
        }
      }
    }
  }
  const batchDirAcc =
    totalPairs > 0
      ? round2((concordant / totalPairs) * 100)
      : round2(
          (valid.filter((obs) => {
            const sameSign =
              (obs.predictedApyPct >= 0 && obs.realizedApyPct >= 0) ||
              (obs.predictedApyPct < 0 && obs.realizedApyPct < 0);
            const within =
              Math.abs(obs.predictedApyPct - obs.realizedApyPct) <= 2 ||
              obs.realizedApyPct >= obs.predictedApyPct * 0.75;
            return !obs.riskEvent && sameSign && within;
          }).length /
            n) *
            100
        );

  const prevN = prevState.observationsCount;
  const totalN = prevN + n;
  const nextMae = Math.round((prevState.maeBps * prevN + sumAbs) / totalN);
  const nextRmse = Math.round(
    Math.sqrt((prevState.rmseBps * prevState.rmseBps * prevN + sumSq) / totalN)
  );
  const nextDir = clamp(
    round2((prevState.directionalAccuracyPct * prevN + batchDirAcc * n) / totalN),
    0,
    100
  );

  const overNorm = clamp01(sumOver / n / 10);
  const outNorm = clamp01(sumOut / n / 10);
  const riskRate = clamp01(riskEvents / n);
  const volNorm = clamp01(sumVol / n / 20);
  const accEdge = (batchDirAcc / 100 - 0.5) * 2;
  const maeNorm = clamp01(batchMaeF / 400);

  const losses = [
    clamp(0.55 * overNorm + 0.65 * riskRate + 0.3 * volNorm - 0.45 * outNorm - 0.2 * Math.max(0, accEdge) * (1 - maeNorm), -1, 1),
    clamp(-0.55 * riskRate - 0.3 * volNorm - 0.45 * (lowTvlHits / n) + 0.15 * outNorm, -1, 1),
    clamp(-0.45 * overNorm - 0.5 * volNorm - 0.3 * riskRate + 0.15 * outNorm, -1, 1),
    clamp(-0.65 * (ilHits / n) - 0.35 * riskRate - 0.3 * volNorm + 0.1 * outNorm, -1, 1),
    clamp(-0.65 * (utilHits / n) - 0.4 * riskRate - 0.2 * overNorm + 0.1 * outNorm, -1, 1),
    clamp(0.45 * riskRate + 0.4 * (oneClickFail / n) - 0.35 * (oneClickClean / n) - 0.15 * Math.max(0, accEdge) * (1 - riskRate), -1, 1),
    clamp(-0.65 * (rewardHits / n) - 0.45 * overNorm + 0.15 * outNorm, -1, 1),
    clamp(-0.45 * accEdge * (1 - riskRate) - 0.35 * (regimeGood / n) + 0.45 * (regimeBad / n) + 0.25 * riskRate, -1, 1),
  ];

  const eta = 0.25;
  const unnorm = oldW.map((w, i) => w * Math.exp(-eta * losses[i]));
  const sumUnnorm = unnorm.reduce((a, b) => a + b, 0);
  const rawTarget = unnorm.map((u) => (u * RUST_INTEL_WEIGHT_SUM_BPS) / sumUnnorm);
  const lo = oldW.map((w, i) =>
    Math.max(PER_WEIGHT_MIN_BPS[i], Math.max(0, w - RUST_INTEL_MAX_EPOCH_DELTA_BPS))
  ) as WeightsTuple8;
  const hi = oldW.map((w, i) =>
    Math.min(PER_WEIGHT_MAX_BPS[i], w + RUST_INTEL_MAX_EPOCH_DELTA_BPS)
  ) as WeightsTuple8;
  const newW = projectOntoBoundedSimplexTs(rawTarget, lo, hi);
  let maxDelta = 0;
  for (let i = 0; i < 8; i++) {
    maxDelta = Math.max(maxDelta, Math.abs(newW[i] - oldW[i]));
  }

  const nextBase = {
    version: 1,
    protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
    policyEpoch: prevState.policyEpoch + 1,
    observationsCount: prevState.observationsCount + n,
    maeBps: nextMae,
    rmseBps: nextRmse,
    directionalAccuracyPct: nextDir,
    lastWeightDeltaBps: maxDelta,
    weightsBps: weightsFromArray(newW),
    weightsArrayBps: newW,
  };

  return {
    engineRuntime: 'ts-fallback',
    protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
    state: {
      ...nextBase,
      policyHash: computeCanonicalPolicyHashTs(nextBase),
    },
    batchMaeBps: Math.round(batchMaeF),
    batchRmseBps: Math.round(batchRmseF),
    batchDirectionalAccuracyPct: batchDirAcc,
    acceptedObservations: n,
    rejectedObservations,
  };
}

// ---------- Public async APIs backed by compiled Rust WASM (with honest TS fallback) ----------

export async function convertRates(req: RateConversionRequest): Promise<RateConversionResult> {
  await initRustIntelEngine();
  if (cachedRuntime) {
    const out = callWasmJson(cachedRuntime.exports, cachedRuntime.exports.wasm_convert_rates, {
      compounding_model: req.compoundingModel,
      ...(req.aprPct !== undefined ? { apr_pct: encodeMaybeNonFinite(req.aprPct) } : {}),
      ...(req.apyPct !== undefined ? { apy_pct: encodeMaybeNonFinite(req.apyPct) } : {}),
      ...(req.baseAprPct !== undefined
        ? { base_apr_pct: encodeMaybeNonFinite(req.baseAprPct) }
        : {}),
      ...(req.rewardAprPct !== undefined
        ? { reward_apr_pct: encodeMaybeNonFinite(req.rewardAprPct) }
        : {}),
      ...(req.rewardsAutoCompounded !== undefined
        ? { rewards_auto_compounded: req.rewardsAutoCompounded }
        : {}),
      ...(req.venueFeeBps !== undefined ? { venue_fee_bps: req.venueFeeBps } : {}),
      ...(req.amortizedSlippageBps !== undefined
        ? { amortized_slippage_bps: req.amortizedSlippageBps }
        : {}),
      ...(req.collateralApyPct !== undefined
        ? { collateral_apy_pct: encodeMaybeNonFinite(req.collateralApyPct) }
        : {}),
      ...(req.borrowApyPct !== undefined
        ? { borrow_apy_pct: encodeMaybeNonFinite(req.borrowApyPct) }
        : {}),
      ...(req.ltv !== undefined ? { ltv: encodeMaybeNonFinite(req.ltv) } : {}),
    });
    if (out.ok !== true) {
      throw new RangeError(String(out.error ?? 'Rust WASM convert_rates failed'));
    }
    const carryRaw = out.leveraged_carry as Record<string, unknown> | null;
    return {
      engineRuntime: 'rust-wasm',
      protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
      compoundingModel: out.compounding_model as CompoundingModel,
      compoundingPeriodsPerYear: Number(out.compounding_periods_per_year),
      aprPct: Number(out.apr_pct),
      apyPct: Number(out.apy_pct),
      aprBps: Number(out.apr_bps),
      apyBps: Number(out.apy_bps),
      baseAprPct: Number(out.base_apr_pct),
      rewardAprPct: Number(out.reward_apr_pct),
      baseApyPct: Number(out.base_apy_pct),
      rewardApyPct: Number(out.reward_apy_pct),
      netEffectiveApyPct: Number(out.net_effective_apy_pct),
      leveragedCarry: carryRaw
        ? {
            collateralApyPct: Number(carryRaw.collateral_apy_pct),
            borrowApyPct: Number(carryRaw.borrow_apy_pct),
            ltv: Number(carryRaw.ltv),
            netCarryPct: Number(carryRaw.net_carry_pct),
            leveragedEquityApyPct: Number(carryRaw.leveraged_equity_apy_pct),
            leverageMultiplier: Number(carryRaw.leverage_multiplier),
            positiveCarry: Boolean(carryRaw.positive_carry),
          }
        : null,
    };
  }
  return convertRatesTsFallback(req);
}

export async function classifyMarketRegime(
  conditions: MarketConditionsInput
): Promise<RegimeClassification> {
  await initRustIntelEngine();
  if (cachedRuntime) {
    const out = callWasmJson(
      cachedRuntime.exports,
      cachedRuntime.exports.wasm_classify_regime,
      serializeMarketConditionsToWasm(conditions)
    );
    if (out.ok !== true) {
      throw new Error(String(out.error ?? 'Rust WASM classify_regime failed'));
    }
    return parseRegimeFromWasm(out.result as Record<string, unknown>, 'rust-wasm');
  }
  return classifyMarketRegimeTsFallback(conditions);
}

export async function getDefaultPolicyState(): Promise<StrategyPolicyState> {
  await initRustIntelEngine();
  if (cachedRuntime) {
    const out = readAndFreeWasmResult(
      cachedRuntime.exports,
      cachedRuntime.exports.wasm_default_policy_state()
    );
    if (out.ok !== true) {
      throw new Error(String(out.error ?? 'Rust WASM default_policy_state failed'));
    }
    return parseStateFromWasm(out.state as Record<string, unknown>);
  }
  return createDefaultPolicyStateSync();
}

export async function evaluateAndRankStrategies(
  state: StrategyPolicyState | null,
  conditions: MarketConditionsInput,
  candidates: StrategyCandidateInput[]
): Promise<EvaluateAndRankResult> {
  await initRustIntelEngine();
  if (cachedRuntime) {
    const payload = {
      state: serializeStateToWasm(state),
      market_conditions: serializeMarketConditionsToWasm(conditions),
      candidates: candidates.map((c) => ({
        id: c.id,
        protocol: c.protocol,
        symbol: c.symbol,
        category: c.category,
        compounding_model: c.compoundingModel,
        ...(c.aprPct !== undefined ? { apr_pct: encodeMaybeNonFinite(c.aprPct) } : {}),
        ...(c.apyPct !== undefined ? { apy_pct: encodeMaybeNonFinite(c.apyPct) } : {}),
        ...(c.baseAprPct !== undefined
          ? { base_apr_pct: encodeMaybeNonFinite(c.baseAprPct) }
          : {}),
        ...(c.rewardAprPct !== undefined
          ? { reward_apr_pct: encodeMaybeNonFinite(c.rewardAprPct) }
          : {}),
        ...(c.rewardsAutoCompounded !== undefined
          ? { rewards_auto_compounded: c.rewardsAutoCompounded }
          : {}),
        ...(c.venueFeeBps !== undefined ? { venue_fee_bps: c.venueFeeBps } : {}),
        ...(c.amortizedSlippageBps !== undefined
          ? { amortized_slippage_bps: c.amortizedSlippageBps }
          : {}),
        ...(c.tvlUsd !== undefined ? { tvl_usd: encodeMaybeNonFinite(c.tvlUsd) } : {}),
        ...(c.utilizationPct !== undefined
          ? { utilization_pct: encodeMaybeNonFinite(c.utilizationPct) }
          : {}),
        il_risk: c.ilRisk,
        stablecoin: c.stablecoin,
        ...(c.volatility30dPct !== undefined
          ? { volatility_30d_pct: encodeMaybeNonFinite(c.volatility30dPct) }
          : {}),
        risk_tier: c.riskTier,
        one_click_executable: c.oneClickExecutable,
        ...(c.protocolFeeBps !== undefined
          ? { protocol_fee_bps: encodeMaybeNonFinite(c.protocolFeeBps) }
          : {}),
      })),
    };
    const out = callWasmJson(
      cachedRuntime.exports,
      cachedRuntime.exports.wasm_eval_and_rank,
      payload
    );
    if (out.ok !== true) {
      throw new Error(String(out.error ?? 'Rust WASM eval_and_rank failed'));
    }
    const rankedRaw = (out.ranked as Array<Record<string, unknown>>) || [];
    const rejectedRaw = (out.rejected as Array<Record<string, unknown>>) || [];
    return {
      engineRuntime: 'rust-wasm',
      engineVersion: String(out.engine_version ?? RUST_INTEL_ENGINE_VERSION),
      protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
      policyEpoch: Number(out.policy_epoch),
      policyHash: String(out.policy_hash),
      regime: parseRegimeFromWasm(out.regime as Record<string, unknown>, 'rust-wasm'),
      ranked: rankedRaw.map((r) => {
        const fs = r.factor_scores as Record<string, number>;
        return {
          id: String(r.id),
          protocol: String(r.protocol),
          symbol: String(r.symbol),
          category: r.category as StrategyCategory,
          compoundingModel: r.compounding_model as CompoundingModel,
          compoundingPeriodsPerYear: Number(r.compounding_periods_per_year),
          aprPct: Number(r.apr_pct),
          apyPct: Number(r.apy_pct),
          baseAprPct: Number(r.base_apr_pct),
          rewardAprPct: Number(r.reward_apr_pct),
          netEffectiveApyPct: Number(r.net_effective_apy_pct),
          score: Number(r.score),
          rank: Number(r.rank),
          regimeFitLabel: r.regime_fit_label as RegimeFitLabel,
          protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
          factorScores: {
            netApy: Number(fs.net_apy),
            tvlDepth: Number(fs.tvl_depth),
            rateStability: Number(fs.rate_stability),
            ilPenalty: Number(fs.il_penalty),
            utilizationPenalty: Number(fs.utilization_penalty),
            oneClickBonus: Number(fs.one_click_bonus),
            rewardDecayDiscount: Number(fs.reward_decay_discount),
            regimeFit: Number(fs.regime_fit),
          },
        };
      }),
      rejected: rejectedRaw.map((rej) => ({
        id: String(rej.id),
        reason: String(rej.reason),
      })),
    };
  }
  return evaluateAndRankTsFallback(state, conditions, candidates);
}

export async function selfImprovePolicy(
  state: StrategyPolicyState | null,
  observations: StrategyObservationInput[]
): Promise<SelfImproveResult> {
  await initRustIntelEngine();
  if (cachedRuntime) {
    const payload = {
      state: serializeStateToWasm(state),
      observations: observations.map((o) => ({
        strategy_id: o.strategyId,
        predicted_apy_pct: encodeMaybeNonFinite(o.predictedApyPct),
        realized_apy_pct: encodeMaybeNonFinite(o.realizedApyPct),
        realized_vol_penalty: encodeMaybeNonFinite(o.realizedVolPenalty),
        risk_event: o.riskEvent,
        ...(o.hadIlRisk !== undefined ? { had_il_risk: o.hadIlRisk } : {}),
        ...(o.hadHighUtilization !== undefined
          ? { had_high_utilization: o.hadHighUtilization }
          : {}),
        ...(o.hadHighRewardShare !== undefined
          ? { had_high_reward_share: o.hadHighRewardShare }
          : {}),
        ...(o.wasLowTvl !== undefined ? { was_low_tvl: o.wasLowTvl } : {}),
        ...(o.wasOneClick !== undefined ? { was_one_click: o.wasOneClick } : {}),
        ...(o.regimeAligned !== undefined ? { regime_aligned: o.regimeAligned } : {}),
      })),
    };
    const out = callWasmJson(
      cachedRuntime.exports,
      cachedRuntime.exports.wasm_self_improve,
      payload
    );
    if (out.ok !== true) {
      throw new Error(String(out.error ?? 'Rust WASM self_improve failed'));
    }
    return {
      engineRuntime: 'rust-wasm',
      protocolFeeBps: RUST_INTEL_PROTOCOL_FEE_BPS,
      state: parseStateFromWasm(out.state as Record<string, unknown>),
      batchMaeBps: Number(out.batch_mae_bps),
      batchRmseBps: Number(out.batch_rmse_bps),
      batchDirectionalAccuracyPct: Number(out.batch_directional_accuracy_pct),
      acceptedObservations: Number(out.accepted_observations),
      rejectedObservations: Number(out.rejected_observations),
    };
  }
  return selfImproveTsFallback(state, observations);
}
