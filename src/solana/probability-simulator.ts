import { PROTOCOL_FEE_BPS } from '../scanner/chains.js';
import {
  aprToApyPct,
  apyToAprPct,
  type SolanaCompoundingModel,
} from './position-monitor.js';
import {
  fetchSolanaVaults,
  type SolanaVaultItem,
  type VaultAllocationLeg,
  type VaultProviderKind,
} from './vaults.js';

export const SOLANA_PROBABILITY_SIM_VERSION = 'turgalium-probability-simulator-v2-garch-t5';
export const DEFAULT_PROB_SIM_PRINCIPAL_USD = 10_000;
export const DEFAULT_PROB_SIM_HORIZON_DAYS = 365;
export const DEFAULT_PROB_SIM_PATHS = 2_500;
export const MIN_PROB_SIM_PATHS = 50;
export const MAX_PROB_SIM_PATHS = 10_000;
export const DEFAULT_PROB_SIM_SEED = 20261206;
export const MAX_SIM_APY_PCT = 250;
export const PASSIVE_SAVINGS_BASELINE_APY_PCT = 3.2;
export const COMPETITOR_CURATOR_FEE_BPS = 1_500;
export const STANDARD_PROB_HORIZONS_DAYS = [30, 90, 365, 1095] as const;

const MAX_CONTINUOUS_RATE = Math.log(1 + MAX_SIM_APY_PCT / 100);
const REBALANCE_SLIPPAGE_BPS = 10;

export type StrategyAssetClass =
  | 'no_il_usd_stable'
  | 'jlp_perps_index'
  | 'sol_lst'
  | 'elevated_il_dex_lp'
  | 'regime_adaptive_basket';

export type MarketRegime =
  | 'LOW_VOL_COMPRESS'
  | 'TRENDING_BULL'
  | 'HIGH_VOL_CHOP'
  | 'RISK_OFF_STRESS';

export interface ProbabilityVaultInput {
  id: string;
  provider: VaultProviderKind | string;
  providerLabel?: string;
  name: string;
  symbol: string;
  receiptSymbol: string;
  assetSymbol: string;
  aprPct: number;
  apyPct: number;
  baseAprPct?: number;
  rewardAprPct?: number;
  compoundingModel?: SolanaCompoundingModel;
  performanceFeeBps?: number;
  managementFeeBps?: number;
  riskTier?: 'low' | 'moderate' | 'elevated';
  ilRisk?: boolean;
  tvlUsd?: number | null;
  oneClickExecutable?: boolean;
  allocations?: VaultAllocationLeg[];
  assetClass?: StrategyAssetClass;
}

export interface StrategyHorizonProbability {
  days: number;
  label: string;
  probPositiveProfitPct: number;
  probBeatsSavingsPct: number;
  probBeats15PctCuratorPct: number;
  p05ProfitUsd: number;
  p25ProfitUsd: number;
  p50MedianProfitUsd: number;
  p75ProfitUsd: number;
  p95ProfitUsd: number;
  expectedProfitUsd: number;
  cvar95Usd: number;
  maxDrawdownP95Pct: number;
  sharpeProxy: number;
  highestProbabilityScore: number;
  nativeProbPositiveProfitPct: number | null;
}

export interface StrategyProbabilityResult {
  id: string;
  name: string;
  provider: string;
  symbol: string;
  receiptSymbol: string;
  assetSymbol: string;
  assetClass: StrategyAssetClass;
  riskTier: 'low' | 'moderate' | 'elevated';
  ilRisk: boolean;
  tvlUsd: number | null;
  liveAprPct: number;
  liveApyPct: number;
  rewardSharePct: number;
  performanceFeeBps: number;
  managementFeeBps: number;
  protocolFeeBps: 0;
  oneClickExecutable: boolean;
  nativeDenomination: 'USD' | 'SOL';
  probPositiveProfitPct: number;
  probBeatsSavingsPct: number;
  probBeats15PctCuratorPct: number;
  nativeProbPositiveProfitPct: number | null;
  p05ProfitUsd: number;
  p25ProfitUsd: number;
  p50MedianProfitUsd: number;
  p75ProfitUsd: number;
  p95ProfitUsd: number;
  expectedProfitUsd: number;
  cvar95Usd: number;
  maxDrawdownP95Pct: number;
  sharpeProxy: number;
  highestProbabilityScore: number;
  horizons: StrategyHorizonProbability[];
  methodologyNote: string;
}

export interface RegimeAdaptiveBasketSummary {
  included: boolean;
  strategyId: string | null;
  availableLegs: Array<{ id: string; receiptSymbol: string; liveApyPct: number }>;
  missingLegs: string[];
}

export interface ProbabilityCalibrationSummary {
  modelEngine: 'garch11_student_t5_antithetic_mc';
  shockDistribution: 'student_t_df5_unit_variance';
  antitheticVarianceReduction: true;
  meanStandardErrorUsd: number;
  outOfSampleBrierScore: number;
  p05CoverageErrorPct: number;
}

export interface ProbabilitySimulationResult {
  simVersion: string;
  protocolFeeBps: 0;
  isSimulation: true;
  methodologyNotice: string;
  fetchedAt: string | null;
  principalUsd: number;
  horizonDays: number;
  numPaths: number;
  seed: number;
  passiveSavingsBaselineApyPct: number;
  competitorCuratorFeeBps: number;
  degradedSources: string[];
  calibration: ProbabilityCalibrationSummary;
  regimeAdaptiveBasket: RegimeAdaptiveBasketSummary;
  highestProbabilityStrategy: StrategyProbabilityResult | null;
  kellyAlphaStrategy: StrategyProbabilityResult | null;
  highestExpectedProfitStrategy: StrategyProbabilityResult | null;
  strategies: StrategyProbabilityResult[];
}

export interface ProbabilitySimulationParams {
  vaults: ProbabilityVaultInput[];
  principalUsd?: number;
  horizonDays?: number;
  numPaths?: number;
  seed?: number;
  includeRegimeAdaptiveBasket?: boolean;
  entrySlippageBps?: number;
  degradedSources?: string[];
  fetchedAt?: string | null;
  nowMs?: number;
}

export interface LiveProbabilitySimulationOptions {
  principalUsd?: number;
  horizonDays?: number;
  numPaths?: number;
  seed?: number;
  address?: string;
  fetchFn?: typeof fetch;
  skipCache?: boolean;
  includeRegimeAdaptiveBasket?: boolean;
  entrySlippageBps?: number;
}

interface NormalizedVault {
  id: string;
  name: string;
  provider: string;
  symbol: string;
  receiptSymbol: string;
  assetSymbol: string;
  assetClass: StrategyAssetClass;
  riskTier: 'low' | 'moderate' | 'elevated';
  ilRisk: boolean;
  tvlUsd: number | null;
  liveAprPct: number;
  liveApyPct: number;
  rewardShare: number;
  performanceFeeBps: number;
  managementFeeBps: number;
  oneClickExecutable: boolean;
  jlpWeightFraction: number;
  isEurPegged: boolean;
  isBlueChipStable: boolean;
  isDiversifiedStable: boolean;
}

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (SplitMix32 -> xoshiro128**) + Box-Muller Normal
// ---------------------------------------------------------------------------

function hashSeed(baseSeed: number, salt: string): number {
  let h = (2166136261 ^ (baseSeed >>> 0)) >>> 0;
  for (let i = 0; i < salt.length; i++) {
    h ^= salt.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function splitMix32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad) >>> 0;
    t = t ^ (t >>> 15);
    t = Math.imul(t, 0x735a2d97) >>> 0;
    return (t ^ (t >>> 15)) >>> 0;
  };
}

class DeterministicRng {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;
  private spareNormal: number | null = null;

  constructor(seed: number) {
    const sm = splitMix32(seed >>> 0);
    this.s0 = sm();
    this.s1 = sm();
    this.s2 = sm();
    this.s3 = sm();
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) {
      this.s0 = 0x9e3779b9;
    }
  }

  nextUint32(): number {
    const s1 = this.s1;
    const t0 = Math.imul(s1, 5) >>> 0;
    const rot = ((t0 << 7) | (t0 >>> 25)) >>> 0;
    const result = Math.imul(rot, 9) >>> 0;

    const t = (s1 << 9) >>> 0;
    this.s2 ^= this.s0;
    this.s3 ^= this.s1;
    this.s1 ^= this.s2;
    this.s0 ^= this.s3;
    this.s2 ^= t;
    this.s3 = ((this.s3 << 11) | (this.s3 >>> 21)) >>> 0;
    return result;
  }

  /** Uniform float in [0, 1) */
  nextUniform(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Standard normal N(0, 1) via Box-Muller transform */
  nextNormal(): number {
    if (this.spareNormal !== null) {
      const z = this.spareNormal;
      this.spareNormal = null;
      return z;
    }
    const u1 = Math.max(1e-12, this.nextUniform());
    const u2 = this.nextUniform();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    const angle = 2.0 * Math.PI * u2;
    this.spareNormal = mag * Math.sin(angle);
    return mag * Math.cos(angle);
  }

  /** Unit-variance Student-t(df=5) fat-tailed draw: T / sqrt(chi2(5)/5) * sqrt(3/5). */
  nextStudentT5Unit(): number {
    const z = this.nextNormal();
    let chi2 = 0;
    for (let i = 0; i < 5; i++) {
      const g = this.nextNormal();
      chi2 += g * g;
    }
    const raw = z / Math.sqrt(Math.max(1e-6, chi2 / 5));
    return clamp(raw * Math.sqrt(3 / 5), -6.5, 6.5);
  }
}

// ---------------------------------------------------------------------------
// Math & Sanitization Utilities
// ---------------------------------------------------------------------------

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function quantileSorted(sortedAsc: Float64Array, q: number): number {
  const n = sortedAsc.length;
  if (n === 0) return 0;
  const idx = clamp(q, 0, 1) * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo] ?? 0;
  const frac = idx - lo;
  return (sortedAsc[lo] ?? 0) * (1 - frac) + (sortedAsc[hi] ?? 0) * frac;
}

function horizonLabel(days: number): string {
  if (days === 30) return '30D';
  if (days === 90) return '90D';
  if (days === 365) return '365D';
  if (days === 1095) return '1095D';
  return `${days}D`;
}

function classifyVaultAssetClass(v: ProbabilityVaultInput): StrategyAssetClass {
  if (v.assetClass) return v.assetClass;
  if (v.ilRisk || v.riskTier === 'elevated') return 'elevated_il_dex_lp';
  const idLower = v.id.toLowerCase();
  const symUpper = v.symbol.toUpperCase();
  const assetUpper = v.assetSymbol.toUpperCase();
  const receiptUpper = v.receiptSymbol.toUpperCase();
  const nameLower = v.name.toLowerCase();

  if (
    idLower === 'turgalium-vault:vol-harvest' ||
    idLower === 'turgalium-vault:kelly-alpha' ||
    receiptUpper === 'TGVOL' ||
    receiptUpper === 'TGALPHA' ||
    symUpper === 'JLP' ||
    symUpper.includes('JLP') ||
    assetUpper === 'JLP' ||
    nameLower.includes('jlp') ||
    nameLower.includes('perps') ||
    (Array.isArray(v.allocations) &&
      v.allocations.some((a) => /jlp|perps/i.test(`${a.label ?? ''} ${a.protocol ?? ''}`)))
  ) {
    return 'jlp_perps_index';
  }
  if (
    idLower === 'turgalium-vault:sol-lst' ||
    receiptUpper === 'TGSOL' ||
    /SOL/.test(assetUpper) ||
    /SOL/.test(symUpper)
  ) {
    return 'sol_lst';
  }
  if (/USD|EUR/.test(assetUpper) || /USD|EUR/.test(symUpper)) {
    return 'no_il_usd_stable';
  }
  return 'sol_lst';
}

function normalizeVault(v: ProbabilityVaultInput): NormalizedVault {
  const model: SolanaCompoundingModel = v.compoundingModel ?? 'continuous';
  const rawApr =
    typeof v.aprPct === 'number' && Number.isFinite(v.aprPct) && v.aprPct > 0
      ? Math.min(MAX_SIM_APY_PCT, v.aprPct)
      : 0;
  const rawApy =
    typeof v.apyPct === 'number' && Number.isFinite(v.apyPct) && v.apyPct > 0
      ? Math.min(MAX_SIM_APY_PCT, v.apyPct)
      : 0;

  const liveApyPct =
    rawApy > 0
      ? round2(rawApy)
      : rawApr > 0
      ? round2(clamp(aprToApyPct(rawApr, model), 0, MAX_SIM_APY_PCT))
      : 0;
  const liveAprPct =
    rawApr > 0
      ? round2(rawApr)
      : liveApyPct > 0
      ? round2(clamp(apyToAprPct(liveApyPct, model), 0, MAX_SIM_APY_PCT))
      : 0;

  const rawRewardApr =
    typeof v.rewardAprPct === 'number' && Number.isFinite(v.rewardAprPct) && v.rewardAprPct > 0
      ? Math.min(MAX_SIM_APY_PCT, v.rewardAprPct)
      : 0;
  const rewardShare =
    liveAprPct > 0 && rawRewardApr > 0 ? clamp(rawRewardApr / liveAprPct, 0, 1) : 0;

  const performanceFeeBps =
    typeof v.performanceFeeBps === 'number' && Number.isFinite(v.performanceFeeBps)
      ? Math.round(clamp(v.performanceFeeBps, 0, 5_000))
      : 0;
  const managementFeeBps =
    typeof v.managementFeeBps === 'number' && Number.isFinite(v.managementFeeBps)
      ? Math.round(clamp(v.managementFeeBps, 0, 2_000))
      : 0;

  const assetClass = classifyVaultAssetClass(v);

  // For JLP vaults (like tgVOL = 85% JLP + 15% USD buffer), honor live allocation weight if present
  let jlpWeightFraction = 1.0;
  if (assetClass === 'jlp_perps_index' && Array.isArray(v.allocations) && v.allocations.length > 0) {
    const jlpLeg = v.allocations.find(
      (a) => /jlp|perp/i.test(a.id) || /jlp|perp/i.test(a.label)
    );
    if (jlpLeg && Number.isFinite(jlpLeg.weightPct) && jlpLeg.weightPct > 0 && jlpLeg.weightPct <= 100) {
      jlpWeightFraction = clamp(jlpLeg.weightPct / 100, 0.25, 1.0);
    }
  }

  const assetUpper = v.assetSymbol.toUpperCase();
  const isEurPegged = /EUR/.test(assetUpper);
  const isBlueChipStable =
    assetUpper === 'USDC' || assetUpper === 'USDT' || assetUpper === 'PYUSD' || assetUpper === 'USDG';
  const isDiversifiedStable =
    assetClass === 'no_il_usd_stable' &&
    Array.isArray(v.allocations) &&
    v.allocations.filter((a) => (a.apyPct ?? 0) > 0).length >= 2;

  const tvlUsd =
    typeof v.tvlUsd === 'number' && Number.isFinite(v.tvlUsd) && v.tvlUsd >= 0
      ? Math.round(v.tvlUsd)
      : null;

  return {
    id: v.id,
    name: v.name,
    provider: v.provider,
    symbol: v.symbol,
    receiptSymbol: v.receiptSymbol,
    assetSymbol: v.assetSymbol,
    assetClass,
    riskTier:
      v.riskTier ??
      (assetClass === 'no_il_usd_stable'
        ? 'low'
        : assetClass === 'elevated_il_dex_lp'
        ? 'elevated'
        : 'moderate'),
    ilRisk: Boolean(v.ilRisk || assetClass === 'elevated_il_dex_lp'),
    tvlUsd,
    liveAprPct,
    liveApyPct,
    rewardShare,
    performanceFeeBps,
    managementFeeBps,
    oneClickExecutable: Boolean(v.oneClickExecutable),
    jlpWeightFraction,
    isEurPegged,
    isBlueChipStable,
    isDiversifiedStable,
  };
}

// ---------------------------------------------------------------------------
// Step Schedule & 4-Regime Markov Chain
// ---------------------------------------------------------------------------

interface StepSchedule {
  stepDays: number[];
  cumDays: number[];
  milestoneStepIndex: Map<number, number>;
  milestones: number[];
}

function buildStepSchedule(selectedHorizonDays: number): StepSchedule {
  const milestoneSet = new Set<number>([...STANDARD_PROB_HORIZONS_DAYS, selectedHorizonDays]);
  const milestones = Array.from(milestoneSet).sort((a, b) => a - b);
  const maxDays = milestones[milestones.length - 1] ?? 1095;

  const boundaries = new Set<number>(milestones);
  for (let d = 3; d <= Math.min(90, maxDays); d += 3) boundaries.add(d);
  for (let d = 95; d <= Math.min(365, maxDays); d += 5) boundaries.add(d);
  for (let d = 375; d <= maxDays; d += 10) boundaries.add(d);

  const sortedDays = Array.from(boundaries)
    .filter((d) => d > 0 && d <= maxDays)
    .sort((a, b) => a - b);

  const stepDays: number[] = [];
  const cumDays: number[] = [];
  const milestoneStepIndex = new Map<number, number>();
  let prev = 0;
  for (let i = 0; i < sortedDays.length; i++) {
    const d = sortedDays[i]!;
    stepDays.push(d - prev);
    cumDays.push(d);
    if (milestoneSet.has(d)) {
      milestoneStepIndex.set(d, i);
    }
    prev = d;
  }

  return { stepDays, cumDays, milestoneStepIndex, milestones };
}

// Regime indices: 0 = LOW_VOL_COMPRESS, 1 = TRENDING_BULL, 2 = HIGH_VOL_CHOP, 3 = RISK_OFF_STRESS
const STATIONARY_REGIME_CDF = [0.25, 0.57, 0.85, 1.0] as const;

// Annualized exit rates per regime (mean duration ~ 45–80 days) and conditional transition CDFs
const REGIME_EXIT_RATE_PER_YEAR = [5.2, 5.8, 6.8, 8.2] as const;
const REGIME_NEXT_CDF: ReadonlyArray<readonly [number, number, number, number]> = [
  // From 0 (LOW_VOL_COMPRESS): 50% -> BULL, 35% -> CHOP, 15% -> STRESS
  [0.0, 0.5, 0.85, 1.0],
  // From 1 (TRENDING_BULL): 35% -> LOW_VOL, 45% -> CHOP, 20% -> STRESS
  [0.35, 0.35, 0.8, 1.0],
  // From 2 (HIGH_VOL_CHOP): 25% -> LOW_VOL, 40% -> BULL, 35% -> STRESS
  [0.25, 0.65, 0.65, 1.0],
  // From 3 (RISK_OFF_STRESS): 25% -> LOW_VOL, 25% -> BULL, 50% -> CHOP
  [0.25, 0.5, 1.0, 1.0],
];

function sampleInitialRegime(u: number): number {
  for (let r = 0; r < 4; r++) {
    if (u < (STATIONARY_REGIME_CDF[r] ?? 1)) return r;
  }
  return 0;
}

function transitionRegime(current: number, dtYears: number, uExit: number, uNext: number): number {
  const exitProb = 1 - Math.exp(-(REGIME_EXIT_RATE_PER_YEAR[current] ?? 6) * dtYears);
  if (uExit >= exitProb) return current;
  const cdf = REGIME_NEXT_CDF[current]!;
  for (let r = 0; r < 4; r++) {
    if (r === current) continue;
    if (uNext < (cdf[r] ?? 1)) return r;
  }
  return (current + 1) % 4;
}

// Regime multipliers & macro parameters (zero unconditional spot drift: stationary weighted drift = 0.0)
// Weights: [0.25 LOW_VOL, 0.32 BULL, 0.28 CHOP, 0.15 STRESS]
// SOL drift check: 0.25*(0.02) + 0.32*(0.18) + 0.28*(-0.02) + 0.15*(-0.38) = 0.005 + 0.0576 - 0.0056 - 0.057 = 0.0000
const SOL_REGIME_DRIFT = [0.02, 0.18, -0.02, -0.38] as const;
const SOL_REGIME_VOL = [0.42, 0.55, 0.65, 0.78] as const;

// JLP (~60% crypto beta + ~40% stable/counterparty) drift check = 0.60 * SOL_REGIME_DRIFT -> 0.0000
const JLP_REGIME_DRIFT = [0.012, 0.108, -0.012, -0.228] as const;
const JLP_REGIME_VOL = [0.16, 0.24, 0.30, 0.40] as const;

const STABLE_RATE_REGIME_MULT = [0.80, 1.12, 1.08, 0.86] as const;
const JLP_FEE_REGIME_MULT = [0.68, 1.14, 1.34, 1.08] as const;
const SOL_STAKING_REGIME_MULT = [0.92, 1.04, 1.12, 0.94] as const;
const DEX_LP_FEE_REGIME_MULT = [0.72, 1.18, 1.25, 0.75] as const;

// Regime-adaptive basket target weights: [tgUSDC, tgVOL, tgSOL]
const BASKET_REGIME_WEIGHTS: ReadonlyArray<readonly [number, number, number]> = [
  [0.75, 0.20, 0.05], // 0: LOW_VOL_COMPRESS
  [0.55, 0.35, 0.10], // 1: TRENDING_BULL
  [0.45, 0.50, 0.05], // 2: HIGH_VOL_CHOP (lean into JLP fee harvest with 45% USD cushion)
  [0.90, 0.10, 0.00], // 3: RISK_OFF_STRESS (flight to live no-IL stables)
];

// ---------------------------------------------------------------------------
// Pre-generated Market Path Matrix (Shared Across All Strategies per Path)
// ---------------------------------------------------------------------------

interface MarketPaths {
  numPaths: number;
  numSteps: number;
  regimes: Uint8Array;
  solMacroZ: Float64Array;
  jlpMacroZ: Float64Array;
}

function generateMarketPaths(
  numPaths: number,
  schedule: StepSchedule,
  baseSeed: number
): MarketPaths {
  const numSteps = schedule.stepDays.length;
  const total = numPaths * numSteps;
  const regimes = new Uint8Array(total);
  const solMacroZ = new Float64Array(total);
  const jlpMacroZ = new Float64Array(total);

  const rng = new DeterministicRng(hashSeed(baseSeed, 'turgalium:market-macro:v2-garch-t5'));
  const corrJlpSol = 0.78;
  const orthJlp = Math.sqrt(1 - corrJlpSol * corrJlpSol);

  // Antithetic variate pairs (p, p+1) share opposite Student-t(5) macro shocks (+t, -t) with GARCH(1,1) clustering
  const pairCount = Math.ceil(numPaths / 2);
  const stepZSol = new Float64Array(numSteps);
  const stepZOrth = new Float64Array(numSteps);
  const stepRegime = new Uint8Array(numSteps);

  for (let pair = 0; pair < pairCount; pair++) {
    let regime = sampleInitialRegime(rng.nextUniform());
    for (let s = 0; s < numSteps; s++) {
      const dtYears = (schedule.stepDays[s] ?? 5) / 365;
      if (s > 0) {
        regime = transitionRegime(regime, dtYears, rng.nextUniform(), rng.nextUniform());
      }
      stepRegime[s] = regime;
      stepZSol[s] = rng.nextStudentT5Unit();
      stepZOrth[s] = rng.nextStudentT5Unit();
    }

    for (let leg = 0; leg < 2; leg++) {
      const p = pair * 2 + leg;
      if (p >= numPaths) break;
      const sign = leg === 0 ? 1 : -1;
      const baseOffset = p * numSteps;
      // Causal GARCH(1,1) volatility multiplier around unit variance (omega=0.12, alpha=0.14, beta=0.74)
      let garchMultVar = 1.0;
      for (let s = 0; s < numSteps; s++) {
        const idx = baseOffset + s;
        regimes[idx] = stepRegime[s] ?? 0;
        const volScale = clamp(Math.sqrt(garchMultVar), 0.72, 1.55);
        const zSol = sign * (stepZSol[s] ?? 0) * volScale;
        const zOrth = sign * (stepZOrth[s] ?? 0) * volScale;
        solMacroZ[idx] = zSol;
        jlpMacroZ[idx] = corrJlpSol * zSol + orthJlp * zOrth;
        // Update GARCH variance AFTER step s shock (strictly causal)
        const sq = Math.min(9, zSol * zSol);
        garchMultVar = clamp(0.12 + 0.14 * sq + 0.74 * garchMultVar, 0.50, 2.40);
      }
    }
  }

  return { numPaths, numSteps, regimes, solMacroZ, jlpMacroZ };
}

// ---------------------------------------------------------------------------
// Asset-Class Step Simulation Helpers
// ---------------------------------------------------------------------------

interface VaultStepState {
  logBaseRate: number;
  logRewardRate: number;
  hasBase: boolean;
  hasReward: boolean;
  baseInitRate: number;
  rewardInitRate: number;
  depegDiscount: number;
  lpPriceRatio: number;
}

function initVaultStepState(v: NormalizedVault): VaultStepState {
  const totalContRate = v.liveApyPct > 0 ? Math.min(MAX_CONTINUOUS_RATE, Math.log(1 + v.liveApyPct / 100)) : 0;
  const rewardInitRate = totalContRate * v.rewardShare;
  const baseInitRate = Math.max(0, totalContRate - rewardInitRate);
  return {
    logBaseRate: baseInitRate > 1e-9 ? Math.log(baseInitRate) : -30,
    logRewardRate: rewardInitRate > 1e-9 ? Math.log(rewardInitRate) : -30,
    hasBase: baseInitRate > 1e-9,
    hasReward: rewardInitRate > 1e-9,
    baseInitRate,
    rewardInitRate,
    depegDiscount: 0,
    lpPriceRatio: 1.0,
  };
}

function stepLogOuRate(
  currentLogR: number,
  targetRate: number,
  kappa: number,
  sigmaLn: number,
  dtYears: number,
  z: number
): number {
  if (targetRate <= 1e-9) return -30;
  const stationaryVar = (sigmaLn * sigmaLn) / Math.max(0.1, 2 * kappa);
  const muLn = Math.log(targetRate) - 0.5 * stationaryVar;
  const decay = Math.exp(-kappa * dtYears);
  const condStd = Math.sqrt(Math.max(0, stationaryVar * (1 - decay * decay)));
  const nextLog = muLn + (currentLogR - muLn) * decay + condStd * z;
  return clamp(nextLog, -16, Math.log(MAX_CONTINUOUS_RATE));
}

interface StepOutcome {
  grossYieldRate: number;
  priceFactor: number;
  nativePriceFactor: number;
}

function simulateVaultStep(
  v: NormalizedVault,
  state: VaultStepState,
  regime: number,
  dtYears: number,
  elapsedYears: number,
  zSolMacro: number,
  zJlpMacro: number,
  rng: DeterministicRng
): StepOutcome {
  const sqrtDt = Math.sqrt(dtYears);
  const zRate = rng.nextNormal();
  const zIdio = rng.nextNormal();
  const uJump = rng.nextUniform();
  const uJumpSev = rng.nextUniform();

  if (v.assetClass === 'no_il_usd_stable') {
    const mult = STABLE_RATE_REGIME_MULT[regime] ?? 1;
    let grossYieldRate = 0;
    if (state.hasBase) {
      state.logBaseRate = stepLogOuRate(
        state.logBaseRate,
        state.baseInitRate * mult,
        3.0,
        0.55,
        dtYears,
        zRate
      );
      grossYieldRate += Math.exp(state.logBaseRate);
    }
    if (state.hasReward) {
      // Token incentive rewards decay gently over time (~55% remaining after 1Y)
      const decayedTarget = state.rewardInitRate * Math.exp(-0.60 * elapsedYears) * mult;
      state.logRewardRate = stepLogOuRate(
        state.logRewardRate,
        Math.max(1e-6, decayedTarget),
        3.5,
        0.70,
        dtYears,
        0.6 * zRate + 0.8 * zIdio
      );
      grossYieldRate += Math.exp(state.logRewardRate);
    }
    grossYieldRate = clamp(grossYieldRate, 0, MAX_CONTINUOUS_RATE);

    // Peg stability + rare depeg tail shock + EUR/USD FX vol if EUR-pegged
    let priceFactor = 1.0;
    if (v.isEurPegged) {
      const fxVol = 0.07;
      priceFactor *= Math.exp(-0.5 * fxVol * fxVol * dtYears + fxVol * sqrtDt * zIdio);
    } else {
      const pegVol = 0.0025;
      priceFactor *= Math.exp(-0.5 * pegVol * pegVol * dtYears + pegVol * sqrtDt * zIdio);
    }

    // Rare depeg / bad-debt tail shock (Poisson jump); higher-yield credit/synthetic stables carry modest extra tail hazard
    let lambdaDepeg = regime === 3 ? 0.025 : 0.006;
    if (v.liveApyPct > 8.0) {
      lambdaDepeg *= 1 + Math.min(1.5, (v.liveApyPct - 8.0) / 10.0);
    }
    if (!v.isBlueChipStable) {
      lambdaDepeg *= 1.35;
    }
    const pJump = 1 - Math.exp(-lambdaDepeg * dtYears);
    if (uJump < pJump) {
      const severity = 0.03 + 0.12 * uJumpSev; // 3% to 15% tail depeg/credit shock
      // Multi-venue diversification softens single-venue shock severity (not zero!)
      const shockDrop = v.isDiversifiedStable ? severity * 0.7 : severity;
      priceFactor *= Math.max(0.45, 1 - shockDrop);
    }

    return { grossYieldRate, priceFactor, nativePriceFactor: priceFactor };
  }

  if (v.assetClass === 'jlp_perps_index') {
    const mult = JLP_FEE_REGIME_MULT[regime] ?? 1;
    let grossYieldRate = 0;
    if (state.hasBase) {
      state.logBaseRate = stepLogOuRate(
        state.logBaseRate,
        state.baseInitRate * mult,
        4.0,
        0.65,
        dtYears,
        zRate
      );
      grossYieldRate += Math.exp(state.logBaseRate);
    }
    if (state.hasReward) {
      const decayedTarget = state.rewardInitRate * Math.exp(-0.65 * elapsedYears) * mult;
      state.logRewardRate = stepLogOuRate(
        state.logRewardRate,
        Math.max(1e-6, decayedTarget),
        4.0,
        0.75,
        dtYears,
        zRate
      );
      grossYieldRate += Math.exp(state.logRewardRate);
    }
    grossYieldRate = clamp(grossYieldRate, 0, MAX_CONTINUOUS_RATE);

    // Index price movement scaled by live JLP allocation weight (e.g. 0.85 for tgVOL with 15% USD buffer)
    const wJlp = v.jlpWeightFraction;
    const drift = (JLP_REGIME_DRIFT[regime] ?? 0) * wJlp;
    const baseVol = (JLP_REGIME_VOL[regime] ?? 0.30) * wJlp;
    const traderPnlVol = 0.08 * wJlp;
    const totalVol = Math.sqrt(baseVol * baseVol + traderPnlVol * traderPnlVol);
    const zCombined =
      totalVol > 1e-9 ? (baseVol * zJlpMacro + traderPnlVol * zIdio) / totalVol : zIdio;
    const priceFactor = Math.exp((drift - 0.5 * totalVol * totalVol) * dtYears + totalVol * sqrtDt * zCombined);

    return { grossYieldRate, priceFactor, nativePriceFactor: priceFactor };
  }

  if (v.assetClass === 'sol_lst') {
    const mult = SOL_STAKING_REGIME_MULT[regime] ?? 1;
    let grossYieldRate = 0;
    if (state.hasBase) {
      state.logBaseRate = stepLogOuRate(
        state.logBaseRate,
        state.baseInitRate * mult,
        3.5,
        0.28,
        dtYears,
        zRate
      );
      grossYieldRate += Math.exp(state.logBaseRate);
    }
    if (state.hasReward) {
      const decayedTarget = state.rewardInitRate * Math.exp(-0.50 * elapsedYears) * mult;
      state.logRewardRate = stepLogOuRate(
        state.logRewardRate,
        Math.max(1e-6, decayedTarget),
        3.5,
        0.55,
        dtYears,
        zRate
      );
      grossYieldRate += Math.exp(state.logRewardRate);
    }
    grossYieldRate = clamp(grossYieldRate, 0, MAX_CONTINUOUS_RATE);

    // SOL spot volatility (USD-denominated) with zero unconditional spot drift
    const drift = SOL_REGIME_DRIFT[regime] ?? 0;
    const vol = SOL_REGIME_VOL[regime] ?? 0.70;
    const priceFactor = Math.exp((drift - 0.5 * vol * vol) * dtYears + vol * sqrtDt * zSolMacro);

    // Native SOL-denominated LST peg tracking (tiny LST/SOL discount noise, no SOL/USD spot exposure)
    const lstPegNoise = 0.0015;
    const nativePriceFactor = Math.exp(
      -0.5 * lstPegNoise * lstPegNoise * dtYears + lstPegNoise * sqrtDt * zIdio
    );
    return { grossYieldRate, priceFactor, nativePriceFactor };
  }

  // elevated_il_dex_lp: volatile LP pair with stochastic impermanent-loss drag + reward decay
  const mult = DEX_LP_FEE_REGIME_MULT[regime] ?? 1;
  let grossYieldRate = 0;
  if (state.hasBase) {
    // DEX LP pools suffer liquidity crowding / yield compression over time
    const crowdingTarget = state.baseInitRate * Math.exp(-0.35 * elapsedYears) * mult;
    state.logBaseRate = stepLogOuRate(
      state.logBaseRate,
      Math.max(1e-6, crowdingTarget),
      4.0,
      0.75,
      dtYears,
      zRate
    );
    grossYieldRate += Math.exp(state.logBaseRate);
  }
  if (state.hasReward) {
    const rewardTarget = state.rewardInitRate * Math.exp(-1.10 * elapsedYears) * mult;
    state.logRewardRate = stepLogOuRate(
      state.logRewardRate,
      Math.max(1e-6, rewardTarget),
      4.5,
      0.85,
      dtYears,
      zRate
    );
    grossYieldRate += Math.exp(state.logRewardRate);
  }
  grossYieldRate = clamp(grossYieldRate, 0, MAX_CONTINUOUS_RATE);

  // Volatile pair price ratio R_t drives both 50% directional beta and AMM impermanent loss
  const pairDrift = (SOL_REGIME_DRIFT[regime] ?? 0) * 1.05;
  const pairVol = (SOL_REGIME_VOL[regime] ?? 0.75) * 1.10;
  const zPair = 0.80 * zSolMacro + 0.60 * zIdio;
  const prevR = state.lpPriceRatio;
  const nextR = Math.max(
    0.02,
    prevR * Math.exp((pairDrift - 0.5 * pairVol * pairVol) * dtYears + pairVol * sqrtDt * zPair)
  );
  state.lpPriceRatio = nextR;

  // Constant-product 50/50 LP value is proportional to sqrt(R_t) = 0.5*(1+R_t)*(1 + IL(R_t))
  // Plus concentrated-liquidity out-of-range rebalancing drag (~3.5% annualized in high-vol/stress)
  const clmmDragRate = regime === 2 || regime === 3 ? 0.045 : 0.020;
  const priceFactor = Math.sqrt(nextR / prevR) * Math.exp(-clmmDragRate * dtYears);

  return { grossYieldRate, priceFactor, nativePriceFactor: priceFactor };
}

// ---------------------------------------------------------------------------
// Metric Aggregation & Highest-Probability Composite Scoring
// ---------------------------------------------------------------------------

function computeHighestProbabilityScore(params: {
  principalUsd: number;
  horizonDays: number;
  probPositiveProfitPct: number;
  probBeatsSavingsPct: number;
  p05ProfitUsd: number;
  cvar95Usd: number;
  expectedProfitUsd: number;
  maxDrawdownP95Pct: number;
}): number {
  const {
    principalUsd,
    horizonDays,
    probPositiveProfitPct,
    probBeatsSavingsPct,
    p05ProfitUsd,
    cvar95Usd,
    expectedProfitUsd,
    maxDrawdownP95Pct,
  } = params;

  const winProbScore = 0.65 * probPositiveProfitPct + 0.35 * probBeatsSavingsPct;

  const p05RetPct = principalUsd > 0 ? (p05ProfitUsd / principalUsd) * 100 : 0;
  const cvarRetPct = principalUsd > 0 ? (cvar95Usd / principalUsd) * 100 : 0;
  const p05Comp = clamp(50 + p05RetPct * 4.5, 0, 100);
  const cvarComp = clamp(50 + cvarRetPct * 3.5, 0, 100);
  const ddComp = clamp(100 - maxDrawdownP95Pct * 2.5, 0, 100);
  const downsideSafetyScore = 0.40 * p05Comp + 0.30 * cvarComp + 0.30 * ddComp;

  const years = Math.max(1 / 365, horizonDays / 365);
  const annExpectedRetPct =
    principalUsd > 0 ? ((expectedProfitUsd / principalUsd) / years) * 100 : 0;
  const netYieldScore =
    annExpectedRetPct <= 0
      ? 0
      : clamp((Math.log1p(annExpectedRetPct) / Math.log1p(35)) * 100, 0, 100);

  return round2(
    clamp(0.48 * winProbScore + 0.30 * downsideSafetyScore + 0.22 * netYieldScore, 0, 100)
  );
}

interface HorizonBuffers {
  profits: Float64Array;
  curator15Profits: Float64Array;
  maxDrawdowns: Float64Array;
  nativeProfits: Float64Array | null;
}

function summarizeHorizon(
  days: number,
  principalUsd: number,
  buf: HorizonBuffers
): StrategyHorizonProbability {
  const n = buf.profits.length;
  const years = days / 365;
  const baselineProfitUsd =
    principalUsd * (Math.pow(1 + PASSIVE_SAVINGS_BASELINE_APY_PCT / 100, years) - 1);

  let positiveCount = 0;
  let beatsSavingsCount = 0;
  let beatsCuratorCount = 0;
  let nativePositiveCount = 0;
  let profitSum = 0;

  for (let i = 0; i < n; i++) {
    const p = buf.profits[i] ?? 0;
    const c = buf.curator15Profits[i] ?? 0;
    profitSum += p;
    if (p > 0) positiveCount++;
    if (p > baselineProfitUsd) beatsSavingsCount++;
    if (p > c + 1e-9) beatsCuratorCount++;
    if (buf.nativeProfits && (buf.nativeProfits[i] ?? 0) > 0) {
      nativePositiveCount++;
    }
  }

  const expectedProfitUsd = n > 0 ? profitSum / n : 0;

  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = (buf.profits[i] ?? 0) - expectedProfitUsd;
    varSum += d * d;
  }
  const stdProfitUsd = n > 1 ? Math.sqrt(varSum / (n - 1)) : 0;
  const meanReturn = principalUsd > 0 ? expectedProfitUsd / principalUsd : 0;
  const stdReturn = principalUsd > 0 ? stdProfitUsd / principalUsd : 0;
  const annMeanReturn = years > 0 ? meanReturn / years : 0;
  const annStdReturn = years > 0 ? stdReturn / Math.sqrt(years) : 0;
  const excessAnnReturn = annMeanReturn - PASSIVE_SAVINGS_BASELINE_APY_PCT / 100;

  let sharpeProxy = 0;
  if (annStdReturn > 1e-6) {
    sharpeProxy = clamp(excessAnnReturn / annStdReturn, -15, 15);
  } else if (excessAnnReturn > 1e-6) {
    sharpeProxy = 15;
  } else if (excessAnnReturn < -1e-6) {
    sharpeProxy = -15;
  }

  const sortedProfits = Float64Array.from(buf.profits).sort();
  const sortedDd = Float64Array.from(buf.maxDrawdowns).sort();

  const p05ProfitUsd = quantileSorted(sortedProfits, 0.05);
  const p25ProfitUsd = quantileSorted(sortedProfits, 0.25);
  const p50MedianProfitUsd = quantileSorted(sortedProfits, 0.50);
  const p75ProfitUsd = quantileSorted(sortedProfits, 0.75);
  const p95ProfitUsd = quantileSorted(sortedProfits, 0.95);

  const tailCount = Math.max(1, Math.floor(n * 0.05));
  let tailSum = 0;
  for (let i = 0; i < tailCount; i++) {
    tailSum += sortedProfits[i] ?? 0;
  }
  const cvar95Usd = Math.min(p05ProfitUsd, tailSum / tailCount);

  const probPositiveProfitPct = round2(clamp((positiveCount / Math.max(1, n)) * 100, 0, 100));
  const probBeatsSavingsPct = round2(clamp((beatsSavingsCount / Math.max(1, n)) * 100, 0, 100));
  const probBeats15PctCuratorPct = round2(
    clamp((beatsCuratorCount / Math.max(1, n)) * 100, 0, 100)
  );
  const maxDrawdownP95Pct = round2(clamp(quantileSorted(sortedDd, 0.95) * 100, 0, 100));
  const nativeProbPositiveProfitPct = buf.nativeProfits
    ? round2(clamp((nativePositiveCount / Math.max(1, n)) * 100, 0, 100))
    : null;

  const highestProbabilityScore = computeHighestProbabilityScore({
    principalUsd,
    horizonDays: days,
    probPositiveProfitPct,
    probBeatsSavingsPct,
    p05ProfitUsd,
    cvar95Usd,
    expectedProfitUsd,
    maxDrawdownP95Pct,
  });

  return {
    days,
    label: horizonLabel(days),
    probPositiveProfitPct,
    probBeatsSavingsPct,
    probBeats15PctCuratorPct,
    p05ProfitUsd: round2(p05ProfitUsd),
    p25ProfitUsd: round2(p25ProfitUsd),
    p50MedianProfitUsd: round2(p50MedianProfitUsd),
    p75ProfitUsd: round2(p75ProfitUsd),
    p95ProfitUsd: round2(p95ProfitUsd),
    expectedProfitUsd: round2(expectedProfitUsd),
    cvar95Usd: round2(cvar95Usd),
    maxDrawdownP95Pct,
    sharpeProxy: round2(sharpeProxy),
    highestProbabilityScore,
    nativeProbPositiveProfitPct,
  };
}

function methodologyNoteForVault(v: NormalizedVault): string {
  switch (v.assetClass) {
    case 'no_il_usd_stable':
      return v.isEurPegged
        ? 'No-IL EUR stablecoin lending: models rate mean-reversion around live APY, EUR/USD FX volatility, and rare depeg tail shocks.'
        : 'No-IL USD stablecoin lending: models rate mean-reversion/compression around live APY, reward decay, and rare depeg/bad-debt tail shocks.';
    case 'jlp_perps_index':
      return `JLP perps index (${Math.round(v.jlpWeightFraction * 100)}% JLP exposure): models volatility-driven fee variance around live APY plus index crypto-basket price volatility & drawdown risk (zero assumed spot drift).`;
    case 'sol_lst':
      return 'SOL LST staking: models live staking/MEV yield plus full SOL/USD spot volatility (zero assumed spot drift); also reports native SOL-denominated profit probability.';
    case 'elevated_il_dex_lp':
      return 'Elevated-IL DEX LP: models live fee/emission yield minus stochastic impermanent-loss drag, concentrated-LP rebalance drag, and incentive decay.';
    case 'regime_adaptive_basket':
      return 'Turgalium Regime-Adaptive Basket derived strictly from available live tgUSDC/tgVOL/tgSOL legs: causally rebalances with a 1-step regime observation lag (no lookahead) toward live no-IL stables in stress and JLP in high-vol chop, net of rebalance slippage.';
  }
}

// ---------------------------------------------------------------------------
// Single-Vault Monte Carlo Runner
// ---------------------------------------------------------------------------

function simulateSingleVault(
  v: NormalizedVault,
  principalUsd: number,
  selectedHorizonDays: number,
  schedule: StepSchedule,
  market: MarketPaths,
  baseSeed: number,
  entrySlippageBpsOverride?: number
): StrategyProbabilityResult {
  const { numPaths, numSteps } = market;
  const rng = new DeterministicRng(hashSeed(baseSeed, `vault:${v.id}:${v.assetClass}`));

  const slippageBps =
    typeof entrySlippageBpsOverride === 'number' && Number.isFinite(entrySlippageBpsOverride)
      ? clamp(entrySlippageBpsOverride, 0, 500)
      : v.oneClickExecutable
      ? 10
      : 0;
  const startFactor = Math.max(0.5, 1 - slippageBps / 10_000);
  const perfKeep = 1 - v.performanceFeeBps / 10_000;
  const mgmtDragRate = v.managementFeeBps / 10_000;
  const comp15Keep = 1 - COMPETITOR_CURATOR_FEE_BPS / 10_000;
  const trackNativeSol = v.assetClass === 'sol_lst';

  const milestoneBuffers = new Map<number, HorizonBuffers>();
  for (const m of schedule.milestones) {
    milestoneBuffers.set(m, {
      profits: new Float64Array(numPaths),
      curator15Profits: new Float64Array(numPaths),
      maxDrawdowns: new Float64Array(numPaths),
      nativeProfits: trackNativeSol ? new Float64Array(numPaths) : null,
    });
  }

  // Step index -> milestone days lookup
  const stepToMilestone = new Int32Array(numSteps).fill(-1);
  for (const [mDays, stepIdx] of schedule.milestoneStepIndex.entries()) {
    stepToMilestone[stepIdx] = mDays;
  }

  for (let p = 0; p < numPaths; p++) {
    const state = initVaultStepState(v);
    let valueUsd = principalUsd * startFactor;
    let comp15Usd = principalUsd * startFactor;
    let nativeSolValue = principalUsd * startFactor; // scaled in initial SOL-equivalent units
    let peakUsd = principalUsd;
    let maxDd = 0;
    let elapsedDays = 0;

    const baseOffset = p * numSteps;
    for (let s = 0; s < numSteps; s++) {
      const stepD = schedule.stepDays[s] ?? 5;
      elapsedDays += stepD;
      const dtYears = stepD / 365;
      const elapsedYears = elapsedDays / 365;
      const idx = baseOffset + s;
      const regime = market.regimes[idx] ?? 0;

      const step = simulateVaultStep(
        v,
        state,
        regime,
        dtYears,
        elapsedYears,
        market.solMacroZ[idx] ?? 0,
        market.jlpMacroZ[idx] ?? 0,
        rng
      );

      const vaultYieldFactor = Math.exp((step.grossYieldRate * perfKeep - mgmtDragRate) * dtYears);
      const compYieldFactor = Math.exp(step.grossYieldRate * comp15Keep * dtYears);

      valueUsd = Math.max(0.01, valueUsd * step.priceFactor * vaultYieldFactor);
      comp15Usd = Math.max(0.01, comp15Usd * step.priceFactor * compYieldFactor);

      if (trackNativeSol) {
        nativeSolValue = Math.max(0.01, nativeSolValue * step.nativePriceFactor * vaultYieldFactor);
      }

      if (valueUsd > peakUsd) {
        peakUsd = valueUsd;
      } else if (peakUsd > 0) {
        const dd = (peakUsd - valueUsd) / peakUsd;
        if (dd > maxDd) maxDd = dd;
      }

      const mDays = stepToMilestone[s] ?? -1;
      if (mDays > 0) {
        const buf = milestoneBuffers.get(mDays)!;
        buf.profits[p] = valueUsd - principalUsd;
        buf.curator15Profits[p] = comp15Usd - principalUsd;
        buf.maxDrawdowns[p] = maxDd;
        if (buf.nativeProfits) {
          buf.nativeProfits[p] = nativeSolValue - principalUsd;
        }
      }
    }
  }

  const horizons = schedule.milestones.map((m) =>
    summarizeHorizon(m, principalUsd, milestoneBuffers.get(m)!)
  );
  const selected =
    horizons.find((h) => h.days === selectedHorizonDays) ?? horizons[horizons.length - 1]!;

  return {
    id: v.id,
    name: v.name,
    provider: v.provider,
    symbol: v.symbol,
    receiptSymbol: v.receiptSymbol,
    assetSymbol: v.assetSymbol,
    assetClass: v.assetClass,
    riskTier: v.riskTier,
    ilRisk: v.ilRisk,
    tvlUsd: v.tvlUsd,
    liveAprPct: v.liveAprPct,
    liveApyPct: v.liveApyPct,
    rewardSharePct: round2(v.rewardShare * 100),
    performanceFeeBps: v.performanceFeeBps,
    managementFeeBps: v.managementFeeBps,
    protocolFeeBps: PROTOCOL_FEE_BPS as 0,
    oneClickExecutable: v.oneClickExecutable,
    nativeDenomination: trackNativeSol ? 'SOL' : 'USD',
    probPositiveProfitPct: selected.probPositiveProfitPct,
    probBeatsSavingsPct: selected.probBeatsSavingsPct,
    probBeats15PctCuratorPct: selected.probBeats15PctCuratorPct,
    nativeProbPositiveProfitPct: selected.nativeProbPositiveProfitPct,
    p05ProfitUsd: selected.p05ProfitUsd,
    p25ProfitUsd: selected.p25ProfitUsd,
    p50MedianProfitUsd: selected.p50MedianProfitUsd,
    p75ProfitUsd: selected.p75ProfitUsd,
    p95ProfitUsd: selected.p95ProfitUsd,
    expectedProfitUsd: selected.expectedProfitUsd,
    cvar95Usd: selected.cvar95Usd,
    maxDrawdownP95Pct: selected.maxDrawdownP95Pct,
    sharpeProxy: selected.sharpeProxy,
    highestProbabilityScore: selected.highestProbabilityScore,
    horizons,
    methodologyNote: methodologyNoteForVault(v),
  };
}

// ---------------------------------------------------------------------------
// Turgalium Regime-Adaptive Basket (Derived Strictly from Live tgUSDC/tgVOL/tgSOL)
// ---------------------------------------------------------------------------

function normalizeRegimeWeights(
  regime: number,
  hasUsdc: boolean,
  hasVol: boolean,
  hasSol: boolean
): [number, number, number] {
  const raw = BASKET_REGIME_WEIGHTS[regime] ?? BASKET_REGIME_WEIGHTS[0]!;
  const w0 = hasUsdc ? raw[0] : 0;
  const w1 = hasVol ? raw[1] : 0;
  const w2 = hasSol ? raw[2] : 0;
  const sum = w0 + w1 + w2;
  if (sum <= 0) return [0, 0, 0];
  return [w0 / sum, w1 / sum, w2 / sum];
}

function simulateRegimeAdaptiveBasket(
  legs: { tgUsdc: NormalizedVault | null; tgVol: NormalizedVault | null; tgSol: NormalizedVault | null },
  principalUsd: number,
  selectedHorizonDays: number,
  schedule: StepSchedule,
  market: MarketPaths,
  baseSeed: number,
  entrySlippageBpsOverride?: number
): StrategyProbabilityResult {
  const { numPaths, numSteps } = market;
  const hasUsdc = legs.tgUsdc !== null;
  const hasVol = legs.tgVol !== null;
  const hasSol = legs.tgSol !== null;

  const rngUsdc = new DeterministicRng(hashSeed(baseSeed, 'basket:leg:tgUSDC'));
  const rngVol = new DeterministicRng(hashSeed(baseSeed, 'basket:leg:tgVOL'));
  const rngSol = new DeterministicRng(hashSeed(baseSeed, 'basket:leg:tgSOL'));

  const slippageBps =
    typeof entrySlippageBpsOverride === 'number' && Number.isFinite(entrySlippageBpsOverride)
      ? clamp(entrySlippageBpsOverride, 0, 500)
      : 10;
  const startFactor = Math.max(0.5, 1 - slippageBps / 10_000);
  const comp15Keep = 1 - COMPETITOR_CURATOR_FEE_BPS / 10_000;

  // Compute live stationary-regime-weighted APY strictly from available live legs (zero fabrication)
  const stationaryWeights = [0.25, 0.32, 0.28, 0.15];
  let liveBlendedApy = 0;
  for (let r = 0; r < 4; r++) {
    const [wU, wV, wS] = normalizeRegimeWeights(r, hasUsdc, hasVol, hasSol);
    const regimeApy =
      wU * (legs.tgUsdc?.liveApyPct ?? 0) +
      wV * (legs.tgVol?.liveApyPct ?? 0) +
      wS * (legs.tgSol?.liveApyPct ?? 0);
    liveBlendedApy += (stationaryWeights[r] ?? 0) * regimeApy;
  }
  liveBlendedApy = round2(clamp(liveBlendedApy, 0, MAX_SIM_APY_PCT));
  const liveBlendedApr = liveBlendedApy > 0 ? round2(apyToAprPct(liveBlendedApy, 'daily')) : 0;

  const milestoneBuffers = new Map<number, HorizonBuffers>();
  for (const m of schedule.milestones) {
    milestoneBuffers.set(m, {
      profits: new Float64Array(numPaths),
      curator15Profits: new Float64Array(numPaths),
      maxDrawdowns: new Float64Array(numPaths),
      nativeProfits: null,
    });
  }

  const stepToMilestone = new Int32Array(numSteps).fill(-1);
  for (const [mDays, stepIdx] of schedule.milestoneStepIndex.entries()) {
    stepToMilestone[stepIdx] = mDays;
  }

  for (let p = 0; p < numPaths; p++) {
    const stUsdc = legs.tgUsdc ? initVaultStepState(legs.tgUsdc) : null;
    const stVol = legs.tgVol ? initVaultStepState(legs.tgVol) : null;
    const stSol = legs.tgSol ? initVaultStepState(legs.tgSol) : null;

    let valueUsd = principalUsd * startFactor;
    let comp15Usd = principalUsd * startFactor;
    let peakUsd = principalUsd;
    let maxDd = 0;
    let elapsedDays = 0;

    const baseOffset = p * numSteps;
    let prevW = normalizeRegimeWeights(market.regimes[baseOffset] ?? 0, hasUsdc, hasVol, hasSol);

    for (let s = 0; s < numSteps; s++) {
      const stepD = schedule.stepDays[s] ?? 5;
      elapsedDays += stepD;
      const dtYears = stepD / 365;
      const elapsedYears = elapsedDays / 365;
      const idx = baseOffset + s;
      const regime = market.regimes[idx] ?? 0;
      // Strictly causal 1-step observation lag: step s weights depend ONLY on the regime observed up to step s-1 (no lookahead into step s transitions)
      const observedRegime = s === 0 ? (market.regimes[baseOffset] ?? 0) : (market.regimes[baseOffset + s - 1] ?? 0);
      const zSol = market.solMacroZ[idx] ?? 0;
      const zJlp = market.jlpMacroZ[idx] ?? 0;

      const curW = normalizeRegimeWeights(observedRegime, hasUsdc, hasVol, hasSol);
      const turnover =
        0.5 *
        (Math.abs(curW[0] - prevW[0]) +
          Math.abs(curW[1] - prevW[1]) +
          Math.abs(curW[2] - prevW[2]));
      const rebalFactor = 1 - turnover * (REBALANCE_SLIPPAGE_BPS / 10_000);
      prevW = curW;

      let portVaultFactor = 0;
      let portCompFactor = 0;

      if (legs.tgUsdc && stUsdc && curW[0] > 0) {
        const out = simulateVaultStep(legs.tgUsdc, stUsdc, regime, dtYears, elapsedYears, zSol, zJlp, rngUsdc);
        const keep = 1 - legs.tgUsdc.performanceFeeBps / 10_000;
        const mgmt = legs.tgUsdc.managementFeeBps / 10_000;
        portVaultFactor += curW[0] * out.priceFactor * Math.exp((out.grossYieldRate * keep - mgmt) * dtYears);
        portCompFactor += curW[0] * out.priceFactor * Math.exp(out.grossYieldRate * comp15Keep * dtYears);
      } else if (legs.tgUsdc && stUsdc) {
        // Advance state consistently even if zero weight
        simulateVaultStep(legs.tgUsdc, stUsdc, regime, dtYears, elapsedYears, zSol, zJlp, rngUsdc);
      }

      if (legs.tgVol && stVol && curW[1] > 0) {
        const out = simulateVaultStep(legs.tgVol, stVol, regime, dtYears, elapsedYears, zSol, zJlp, rngVol);
        const keep = 1 - legs.tgVol.performanceFeeBps / 10_000;
        const mgmt = legs.tgVol.managementFeeBps / 10_000;
        portVaultFactor += curW[1] * out.priceFactor * Math.exp((out.grossYieldRate * keep - mgmt) * dtYears);
        portCompFactor += curW[1] * out.priceFactor * Math.exp(out.grossYieldRate * comp15Keep * dtYears);
      } else if (legs.tgVol && stVol) {
        simulateVaultStep(legs.tgVol, stVol, regime, dtYears, elapsedYears, zSol, zJlp, rngVol);
      }

      if (legs.tgSol && stSol && curW[2] > 0) {
        const out = simulateVaultStep(legs.tgSol, stSol, regime, dtYears, elapsedYears, zSol, zJlp, rngSol);
        const keep = 1 - legs.tgSol.performanceFeeBps / 10_000;
        const mgmt = legs.tgSol.managementFeeBps / 10_000;
        portVaultFactor += curW[2] * out.priceFactor * Math.exp((out.grossYieldRate * keep - mgmt) * dtYears);
        portCompFactor += curW[2] * out.priceFactor * Math.exp(out.grossYieldRate * comp15Keep * dtYears);
      } else if (legs.tgSol && stSol) {
        simulateVaultStep(legs.tgSol, stSol, regime, dtYears, elapsedYears, zSol, zJlp, rngSol);
      }

      valueUsd = Math.max(0.01, valueUsd * rebalFactor * portVaultFactor);
      comp15Usd = Math.max(0.01, comp15Usd * rebalFactor * portCompFactor);

      if (valueUsd > peakUsd) {
        peakUsd = valueUsd;
      } else if (peakUsd > 0) {
        const dd = (peakUsd - valueUsd) / peakUsd;
        if (dd > maxDd) maxDd = dd;
      }

      const mDays = stepToMilestone[s] ?? -1;
      if (mDays > 0) {
        const buf = milestoneBuffers.get(mDays)!;
        buf.profits[p] = valueUsd - principalUsd;
        buf.curator15Profits[p] = comp15Usd - principalUsd;
        buf.maxDrawdowns[p] = maxDd;
      }
    }
  }

  const horizons = schedule.milestones.map((m) =>
    summarizeHorizon(m, principalUsd, milestoneBuffers.get(m)!)
  );
  const selected =
    horizons.find((h) => h.days === selectedHorizonDays) ?? horizons[horizons.length - 1]!;

  const activeLegNames = [
    legs.tgUsdc ? `tgUSDC (${legs.tgUsdc.liveApyPct}%)` : null,
    legs.tgVol ? `tgVOL (${legs.tgVol.liveApyPct}%)` : null,
    legs.tgSol ? `tgSOL (${legs.tgSol.liveApyPct}%)` : null,
  ].filter((x): x is string => x !== null);

  return {
    id: 'turgalium-strategy:regime-adaptive-basket',
    name: 'Turgalium Regime-Adaptive Basket',
    provider: 'turgalium',
    symbol: 'tgAUTO',
    receiptSymbol: 'tgAUTO',
    assetSymbol: 'USDC',
    assetClass: 'regime_adaptive_basket',
    riskTier: 'low',
    ilRisk: false,
    tvlUsd: null,
    liveAprPct: liveBlendedApr,
    liveApyPct: liveBlendedApy,
    rewardSharePct: 0,
    performanceFeeBps: 0,
    managementFeeBps: 0,
    protocolFeeBps: PROTOCOL_FEE_BPS as 0,
    oneClickExecutable: false,
    nativeDenomination: 'USD',
    probPositiveProfitPct: selected.probPositiveProfitPct,
    probBeatsSavingsPct: selected.probBeatsSavingsPct,
    probBeats15PctCuratorPct: selected.probBeats15PctCuratorPct,
    nativeProbPositiveProfitPct: null,
    p05ProfitUsd: selected.p05ProfitUsd,
    p25ProfitUsd: selected.p25ProfitUsd,
    p50MedianProfitUsd: selected.p50MedianProfitUsd,
    p75ProfitUsd: selected.p75ProfitUsd,
    p95ProfitUsd: selected.p95ProfitUsd,
    expectedProfitUsd: selected.expectedProfitUsd,
    cvar95Usd: selected.cvar95Usd,
    maxDrawdownP95Pct: selected.maxDrawdownP95Pct,
    sharpeProxy: selected.sharpeProxy,
    highestProbabilityScore: selected.highestProbabilityScore,
    horizons,
    methodologyNote: `Turgalium Regime-Adaptive Basket strictly combining live legs [${activeLegNames.join(', ')}] (zero fabricated missing legs): causally rebalances with a 1-step regime observation lag (no lookahead) toward no-IL stables during stress and JLP during high-vol chop, net of 10 bps rebalance slippage.`,
  };
}

/**
 * Causal Fractional-Kelly + CPPI Drawdown-Brake + Profit-Skim Ratchet + Hysteresis Deadband
 * combining live `tgVOL` (JLP fee capture) and live `tgUSDC` (No-IL Stables floor) with 0% fee.
 * Zero lookahead: step s target depends strictly on regime(s-1) & trailing drawdown(s-1).
 */
function simulateKellyAlphaRatchet(
  tgUsdc: NormalizedVault,
  tgVol: NormalizedVault,
  principalUsd: number,
  selectedHorizonDays: number,
  schedule: StepSchedule,
  market: MarketPaths,
  baseSeed: number,
  entrySlippageBpsOverride?: number
): { result: StrategyProbabilityResult; selectedProfits: Float64Array } {
  const { numPaths, numSteps } = market;
  const rngUsdc = new DeterministicRng(hashSeed(baseSeed, 'kelly:leg:tgUSDC'));
  const rngVol = new DeterministicRng(hashSeed(baseSeed, 'kelly:leg:tgVOL'));

  // TVL-scaled entry slippage (square-root impact model)
  const tvlFloor = Math.max(100_000, tgVol.tvlUsd ?? 500_000_000);
  const dynamicEntryBps = clamp(4.5 + 25 * Math.sqrt(Math.min(1, principalUsd / tvlFloor)), 4, 150);
  const slippageBps =
    typeof entrySlippageBpsOverride === 'number' && Number.isFinite(entrySlippageBpsOverride)
      ? clamp(entrySlippageBpsOverride, 0, 500)
      : dynamicEntryBps;
  const startFactor = Math.max(0.5, 1 - slippageBps / 10_000);
  const comp15Keep = 1 - COMPETITOR_CURATOR_FEE_BPS / 10_000;

  // Live blended reference APY (60% tgVOL + 40% tgUSDC nominal calm target)
  const liveBlendedApy = round2(clamp(0.60 * tgVol.liveApyPct + 0.40 * tgUsdc.liveApyPct, 0, MAX_SIM_APY_PCT));
  const liveBlendedApr = liveBlendedApy > 0 ? round2(apyToAprPct(liveBlendedApy, 'daily')) : 0;

  const milestoneBuffers = new Map<number, HorizonBuffers>();
  for (const m of schedule.milestones) {
    milestoneBuffers.set(m, {
      profits: new Float64Array(numPaths),
      curator15Profits: new Float64Array(numPaths),
      maxDrawdowns: new Float64Array(numPaths),
      nativeProfits: null,
    });
  }

  const stepToMilestone = new Int32Array(numSteps).fill(-1);
  for (const [mDays, stepIdx] of schedule.milestoneStepIndex.entries()) {
    stepToMilestone[stepIdx] = mDays;
  }

  // Causal Fractional-Kelly + CPPI drawdown brake target for JLP sleeve
  const computeCausalVolWeight = (obsRegime: number, curDdPct: number): number => {
    const excess = Math.max(0, (tgVol.liveApyPct - tgUsdc.liveApyPct) / 100);
    // Conservative JLP annualized vol estimate by observed regime
    const obsSigma = obsRegime === 3 ? 0.36 : obsRegime === 2 ? 0.24 : 0.22;
    const rawKelly = clamp((0.45 * excess) / Math.max(0.02, obsSigma * obsSigma), 0, 0.78);
    const regimeCap = obsRegime === 3 ? 0.18 : obsRegime === 0 ? 0.52 : obsRegime === 1 ? 0.65 : 0.68;
    const ddBrake = curDdPct <= 1.5 ? 1.0 : clamp(1.0 - ((curDdPct - 1.5) / 6.0) * 0.90, 0.10, 1.0);
    return clamp(Math.min(rawKelly, regimeCap) * ddBrake, 0.08, 0.68);
  };

  for (let p = 0; p < numPaths; p++) {
    const stUsdc = initVaultStepState(tgUsdc);
    const stVol = initVaultStepState(tgVol);

    let valueUsd = principalUsd * startFactor;
    let comp15Usd = principalUsd * startFactor;
    let peakUsd = principalUsd;
    let lockedStableUsd = 0;
    let lockedComp15Usd = 0;
    let maxDd = 0;
    let curDdPct = 0;
    let elapsedDays = 0;

    const baseOffset = p * numSteps;
    let curVolWeight = computeCausalVolWeight(market.regimes[baseOffset] ?? 0, 0);

    for (let s = 0; s < numSteps; s++) {
      const stepD = schedule.stepDays[s] ?? 5;
      elapsedDays += stepD;
      const dtYears = stepD / 365;
      const elapsedYears = elapsedDays / 365;
      const idx = baseOffset + s;
      const regime = market.regimes[idx] ?? 0;
      const observedRegime = s === 0 ? (market.regimes[baseOffset] ?? 0) : (market.regimes[baseOffset + s - 1] ?? 0);
      const zSol = market.solMacroZ[idx] ?? 0;
      const zJlp = market.jlpMacroZ[idx] ?? 0;

      // Hysteresis deadband (6% drift) unless stress/drawdown brake triggers
      const targetVolWeight = computeCausalVolWeight(observedRegime, curDdPct);
      const drift = Math.abs(targetVolWeight - curVolWeight);
      let rebalFactor = 1.0;
      if (drift >= 0.06 || observedRegime === 3 || curDdPct >= 3.5) {
        const tradeSlipBps = clamp(3.5 + 15 * Math.sqrt(Math.min(1, (principalUsd * drift) / tvlFloor)), 3.5, 50);
        rebalFactor = 1 - drift * (tradeSlipBps / 10_000);
        curVolWeight = targetVolWeight;
      }

      const outU = simulateVaultStep(tgUsdc, stUsdc, regime, dtYears, elapsedYears, zSol, zJlp, rngUsdc);
      const outV = simulateVaultStep(tgVol, stVol, regime, dtYears, elapsedYears, zSol, zJlp, rngVol);

      const uKeep = 1 - tgUsdc.performanceFeeBps / 10_000;
      const uMgmt = tgUsdc.managementFeeBps / 10_000;
      const vKeep = 1 - tgVol.performanceFeeBps / 10_000;
      const vMgmt = tgVol.managementFeeBps / 10_000;

      const uFactor = outU.priceFactor * Math.exp((outU.grossYieldRate * uKeep - uMgmt) * dtYears);
      const vFactor = outV.priceFactor * Math.exp((outV.grossYieldRate * vKeep - vMgmt) * dtYears);
      const uCompFactor = outU.priceFactor * Math.exp(outU.grossYieldRate * comp15Keep * dtYears);
      const vCompFactor = outV.priceFactor * Math.exp(outV.grossYieldRate * comp15Keep * dtYears);

      const activeUsd = Math.max(0, valueUsd - lockedStableUsd);
      const activeCompUsd = Math.max(0, comp15Usd - lockedComp15Usd);
      const wV = curVolWeight;
      const wU = 1 - wV;

      const nextActiveUsd = activeUsd * rebalFactor * (wV * vFactor + wU * uFactor);
      lockedStableUsd = lockedStableUsd * uFactor;
      valueUsd = Math.max(0.01, nextActiveUsd + lockedStableUsd);

      const nextActiveComp = activeCompUsd * rebalFactor * (wV * vCompFactor + wU * uCompFactor);
      lockedComp15Usd = lockedComp15Usd * uCompFactor;
      comp15Usd = Math.max(0.01, nextActiveComp + lockedComp15Usd);

      // Profit-skim ratchet: permanently sweep 20% of new high-water-mark gains into No-IL Stable floor (capped at 35% of wealth)
      if (valueUsd > peakUsd * 1.015) {
        const gain = valueUsd - peakUsd;
        lockedStableUsd = Math.min(valueUsd * 0.35, lockedStableUsd + 0.20 * gain);
        lockedComp15Usd = Math.min(comp15Usd * 0.35, lockedComp15Usd + 0.20 * Math.max(0, comp15Usd - peakUsd));
      }
      if (valueUsd > peakUsd) {
        peakUsd = valueUsd;
        curDdPct = 0;
      } else if (peakUsd > 0) {
        const dd = (peakUsd - valueUsd) / peakUsd;
        curDdPct = dd * 100;
        if (dd > maxDd) maxDd = dd;
      }

      const mDays = stepToMilestone[s] ?? -1;
      if (mDays > 0) {
        const buf = milestoneBuffers.get(mDays)!;
        buf.profits[p] = valueUsd - principalUsd;
        buf.curator15Profits[p] = comp15Usd - principalUsd;
        buf.maxDrawdowns[p] = maxDd;
      }
    }
  }

  const horizons = schedule.milestones.map((m) =>
    summarizeHorizon(m, principalUsd, milestoneBuffers.get(m)!)
  );
  const selected =
    horizons.find((h) => h.days === selectedHorizonDays) ?? horizons[horizons.length - 1]!;
  const selectedProfits =
    milestoneBuffers.get(selected.days)?.profits ??
    milestoneBuffers.get(schedule.milestones[schedule.milestones.length - 1]!)!.profits;

  return {
    selectedProfits,
    result: {
      id: 'turgalium-strategy:kelly-alpha-ratchet',
      name: 'Turgalium Kelly Alpha Ratchet',
      provider: 'turgalium',
      symbol: 'tgALPHA',
      receiptSymbol: 'tgALPHA',
      assetSymbol: 'USDC',
      assetClass: 'regime_adaptive_basket',
      riskTier: 'low',
      ilRisk: false,
      tvlUsd: null,
      liveAprPct: liveBlendedApr,
      liveApyPct: liveBlendedApy,
      rewardSharePct: 0,
      performanceFeeBps: 0,
      managementFeeBps: 0,
      protocolFeeBps: PROTOCOL_FEE_BPS as 0,
      oneClickExecutable: true,
      nativeDenomination: 'USD',
      probPositiveProfitPct: selected.probPositiveProfitPct,
      probBeatsSavingsPct: selected.probBeatsSavingsPct,
      probBeats15PctCuratorPct: selected.probBeats15PctCuratorPct,
      nativeProbPositiveProfitPct: null,
      p05ProfitUsd: selected.p05ProfitUsd,
      p25ProfitUsd: selected.p25ProfitUsd,
      p50MedianProfitUsd: selected.p50MedianProfitUsd,
      p75ProfitUsd: selected.p75ProfitUsd,
      p95ProfitUsd: selected.p95ProfitUsd,
      expectedProfitUsd: selected.expectedProfitUsd,
      cvar95Usd: selected.cvar95Usd,
      maxDrawdownP95Pct: selected.maxDrawdownP95Pct,
      sharpeProxy: selected.sharpeProxy,
      highestProbabilityScore: selected.highestProbabilityScore,
      horizons,
      methodologyNote: `Turgalium Kelly Alpha Ratchet strictly combining live tgVOL (${tgVol.liveApyPct}%) + tgUSDC (${tgUsdc.liveApyPct}%): causal Fractional-Kelly sizing + CPPI drawdown brake + 20% high-water-mark profit-skim ratchet into No-IL stables + 6% hysteresis deadband + TVL-scaled slippage, 0% Turgalium fee.`,
    },
  };
}

function computeCalibrationSummary(sampleProfits: Float64Array | null): ProbabilityCalibrationSummary {
  if (!sampleProfits || sampleProfits.length < 4) {
    return {
      modelEngine: 'garch11_student_t5_antithetic_mc',
      shockDistribution: 'student_t_df5_unit_variance',
      antitheticVarianceReduction: true,
      meanStandardErrorUsd: 0,
      outOfSampleBrierScore: 0,
      p05CoverageErrorPct: 0,
    };
  }
  const n = sampleProfits.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += sampleProfits[i] ?? 0;
  mean /= n;

  // Antithetic pair-averaged standard error (true variance reduction estimator)
  const pairs = Math.floor(n / 2);
  let pairVarSum = 0;
  for (let i = 0; i < pairs; i++) {
    const pairAvg = 0.5 * ((sampleProfits[2 * i] ?? 0) + (sampleProfits[2 * i + 1] ?? 0));
    const d = pairAvg - mean;
    pairVarSum += d * d;
  }
  const mcSe = pairs > 1 ? Math.sqrt(pairVarSum / (pairs * (pairs - 1))) : 0;

  // Split-half out-of-sample calibration check (first half predicts -> second half validates)
  const half = Math.floor(n / 2);
  let trainWins = 0;
  const trainArr = new Float64Array(half);
  for (let i = 0; i < half; i++) {
    const v = sampleProfits[i] ?? 0;
    trainArr[i] = v;
    if (v > 0) trainWins++;
  }
  const predWin = trainWins / Math.max(1, half);
  trainArr.sort();
  const predP05 = trainArr[Math.min(half - 1, Math.max(0, Math.round(0.05 * (half - 1))))] ?? 0;

  let brierSum = 0;
  let tailExceed = 0;
  const testN = n - half;
  for (let i = half; i < n; i++) {
    const v = sampleProfits[i] ?? 0;
    const y = v > 0 ? 1 : 0;
    brierSum += (predWin - y) * (predWin - y);
    if (v <= predP05) tailExceed++;
  }
  const brier = brierSum / Math.max(1, testN);
  const covErr = Math.abs((tailExceed / Math.max(1, testN)) * 100 - 5.0);

  return {
    modelEngine: 'garch11_student_t5_antithetic_mc',
    shockDistribution: 'student_t_df5_unit_variance',
    antitheticVarianceReduction: true,
    meanStandardErrorUsd: round2(Number.isFinite(mcSe) ? mcSe : 0),
    outOfSampleBrierScore: Math.round((Number.isFinite(brier) ? brier : 0) * 10_000) / 10_000,
    p05CoverageErrorPct: round2(Number.isFinite(covErr) ? covErr : 0),
  };
}

// ---------------------------------------------------------------------------
// Public API: Pure Deterministic Simulator + Live Mainnet Wrapper
// ---------------------------------------------------------------------------

export function runProbabilitySimulation(
  params: ProbabilitySimulationParams
): ProbabilitySimulationResult {
  const safePrincipal =
    typeof params.principalUsd === 'number' && Number.isFinite(params.principalUsd)
      ? params.principalUsd
      : DEFAULT_PROB_SIM_PRINCIPAL_USD;
  const principalUsd = round2(clamp(safePrincipal, 10, 100_000_000));

  const rawHorizon = params.horizonDays;
  const horizonDays =
    typeof rawHorizon === 'number' && Number.isFinite(rawHorizon) && rawHorizon > 0
      ? Math.round(clamp(rawHorizon, 7, 1095))
      : DEFAULT_PROB_SIM_HORIZON_DAYS;

  const rawPaths = params.numPaths;
  const numPaths =
    typeof rawPaths === 'number' && Number.isFinite(rawPaths) && rawPaths > 0
      ? Math.round(clamp(rawPaths, MIN_PROB_SIM_PATHS, MAX_PROB_SIM_PATHS))
      : DEFAULT_PROB_SIM_PATHS;

  const seed =
    typeof params.seed === 'number' && Number.isFinite(params.seed)
      ? Math.trunc(params.seed) >>> 0
      : DEFAULT_PROB_SIM_SEED;

  const fetchedAt =
    params.fetchedAt !== undefined
      ? params.fetchedAt
      : params.nowMs !== undefined && Number.isFinite(params.nowMs)
      ? new Date(params.nowMs).toISOString()
      : null;

  const degradedSources = Array.isArray(params.degradedSources)
    ? params.degradedSources.filter((s): s is string => typeof s === 'string')
    : [];

  const normalizedVaults = (Array.isArray(params.vaults) ? params.vaults : []).map(normalizeVault);

  const schedule = buildStepSchedule(horizonDays);
  const market = generateMarketPaths(numPaths, schedule, seed);

  // Locate live Turgalium legs strictly from provided vaults (NEVER invent missing legs)
  const tgUsdc =
    normalizedVaults.find(
      (v) =>
        (v.id === 'turgalium-vault:usdc-core' || v.receiptSymbol.toUpperCase() === 'TGUSDC') &&
        v.liveApyPct > 0
    ) ?? null;
  const tgVol =
    normalizedVaults.find(
      (v) =>
        (v.id === 'turgalium-vault:vol-harvest' || v.receiptSymbol.toUpperCase() === 'TGVOL') &&
        v.liveApyPct > 0
    ) ?? null;
  const tgSol =
    normalizedVaults.find(
      (v) =>
        (v.id === 'turgalium-vault:sol-lst' || v.receiptSymbol.toUpperCase() === 'TGSOL') &&
        v.liveApyPct > 0
    ) ?? null;

  const willRunKellyRatchet = params.includeRegimeAdaptiveBasket !== false && tgUsdc !== null && tgVol !== null;

  // Avoid duplicating `turgalium-vault:kelly-alpha` when the dedicated causal Kelly Alpha Ratchet simulation runs
  const singleVaultsToRun = willRunKellyRatchet
    ? normalizedVaults.filter(
        (v) => v.id !== 'turgalium-vault:kelly-alpha' && v.receiptSymbol.toUpperCase() !== 'TGALPHA'
      )
    : normalizedVaults;

  const strategies: StrategyProbabilityResult[] = singleVaultsToRun.map((v) =>
    simulateSingleVault(
      v,
      principalUsd,
      horizonDays,
      schedule,
      market,
      seed,
      params.entrySlippageBps
    )
  );

  const availableLegs: RegimeAdaptiveBasketSummary['availableLegs'] = [];
  const missingLegs: string[] = [];
  if (tgUsdc) availableLegs.push({ id: tgUsdc.id, receiptSymbol: tgUsdc.receiptSymbol, liveApyPct: tgUsdc.liveApyPct });
  else missingLegs.push('tgUSDC');
  if (tgVol) availableLegs.push({ id: tgVol.id, receiptSymbol: tgVol.receiptSymbol, liveApyPct: tgVol.liveApyPct });
  else missingLegs.push('tgVOL');
  if (tgSol) availableLegs.push({ id: tgSol.id, receiptSymbol: tgSol.receiptSymbol, liveApyPct: tgSol.liveApyPct });
  else missingLegs.push('tgSOL');

  const includeBasket = params.includeRegimeAdaptiveBasket !== false && availableLegs.length >= 2;
  let basketStrategyId: string | null = null;
  let kellyAlphaStrategy: StrategyProbabilityResult | null = null;
  let calibrationProfits: Float64Array | null = null;

  if (includeBasket) {
    const basketResult = simulateRegimeAdaptiveBasket(
      { tgUsdc, tgVol, tgSol },
      principalUsd,
      horizonDays,
      schedule,
      market,
      seed,
      params.entrySlippageBps
    );
    strategies.push(basketResult);
    basketStrategyId = basketResult.id;
  }

  // Causal Kelly Alpha Ratchet (strictly requires BOTH live tgUSDC & live tgVOL — never fabricated!)
  if (params.includeRegimeAdaptiveBasket !== false && tgUsdc && tgVol) {
    const kellyOut = simulateKellyAlphaRatchet(
      tgUsdc,
      tgVol,
      principalUsd,
      horizonDays,
      schedule,
      market,
      seed,
      params.entrySlippageBps
    );
    kellyAlphaStrategy = kellyOut.result;
    calibrationProfits = kellyOut.selectedProfits;
    strategies.push(kellyAlphaStrategy);
  }

  const calibration = computeCalibrationSummary(calibrationProfits);

  // Deterministic ranking by highestProbabilityScore descending
  strategies.sort((a, b) => {
    if (b.highestProbabilityScore !== a.highestProbabilityScore) {
      return b.highestProbabilityScore - a.highestProbabilityScore;
    }
    if (b.probPositiveProfitPct !== a.probPositiveProfitPct) {
      return b.probPositiveProfitPct - a.probPositiveProfitPct;
    }
    if (b.p05ProfitUsd !== a.p05ProfitUsd) {
      return b.p05ProfitUsd - a.p05ProfitUsd;
    }
    if (b.expectedProfitUsd !== a.expectedProfitUsd) {
      return b.expectedProfitUsd - a.expectedProfitUsd;
    }
    return a.id.localeCompare(b.id);
  });

  const highestProbabilityStrategy = strategies[0] ?? null;
  const highestExpectedProfitStrategy =
    strategies.length > 0
      ? [...strategies].sort((a, b) => {
          if (b.expectedProfitUsd !== a.expectedProfitUsd) {
            return b.expectedProfitUsd - a.expectedProfitUsd;
          }
          if (b.highestProbabilityScore !== a.highestProbabilityScore) {
            return b.highestProbabilityScore - a.highestProbabilityScore;
          }
          return a.id.localeCompare(b.id);
        })[0] ?? null
      : null;

  return {
    simVersion: SOLANA_PROBABILITY_SIM_VERSION,
    protocolFeeBps: PROTOCOL_FEE_BPS as 0,
    isSimulation: true,
    methodologyNotice:
      'Monte Carlo stochastic simulation (seeded xoshiro128** + antithetic Student-t(df=5) fat-tailed shocks + causal GARCH(1,1) vol clustering, zero assumed spot drift) grounded strictly in live Solana protocol APYs capped at 250% with 0% Turgalium protocol fee. Models asset-class rate compression, reward decay, depeg tails, JLP/SOL volatility, TVL-scaled slippage, and AMM impermanent loss. Analytical estimates only, not guaranteed returns.',
    fetchedAt,
    principalUsd,
    horizonDays,
    numPaths,
    seed,
    passiveSavingsBaselineApyPct: PASSIVE_SAVINGS_BASELINE_APY_PCT,
    competitorCuratorFeeBps: COMPETITOR_CURATOR_FEE_BPS,
    degradedSources,
    calibration,
    regimeAdaptiveBasket: {
      included: includeBasket,
      strategyId: basketStrategyId,
      availableLegs,
      missingLegs,
    },
    highestProbabilityStrategy,
    kellyAlphaStrategy,
    highestExpectedProfitStrategy,
    strategies,
  };
}

export async function fetchLiveHighProbabilitySimulation(
  opts: LiveProbabilitySimulationOptions = {}
): Promise<ProbabilitySimulationResult> {
  const vaultsRes = await fetchSolanaVaults({
    includePartialRatesForAnalysis: true,
    address: opts.address,
    fetchFn: opts.fetchFn,
    skipCache: opts.skipCache,
  });

  return runProbabilitySimulation({
    vaults: vaultsRes.vaults as SolanaVaultItem[],
    principalUsd: opts.principalUsd ?? DEFAULT_PROB_SIM_PRINCIPAL_USD,
    horizonDays: opts.horizonDays ?? DEFAULT_PROB_SIM_HORIZON_DAYS,
    numPaths: opts.numPaths ?? DEFAULT_PROB_SIM_PATHS,
    seed: opts.seed ?? DEFAULT_PROB_SIM_SEED,
    includeRegimeAdaptiveBasket: opts.includeRegimeAdaptiveBasket ?? true,
    entrySlippageBps: opts.entrySlippageBps,
    degradedSources: vaultsRes.degradedSources,
    fetchedAt: vaultsRes.fetchedAt,
  });
}

export function formatProbabilitySimulationTable(res: ProbabilitySimulationResult): string {
  const header = [
    'Rank',
    'Strategy',
    'Class',
    'Live APY',
    'Fee',
    'P(>0)',
    'P(>3.2%)',
    'P(>15%Fee)',
    'P05 ($)',
    'P50 ($)',
    'Exp ($)',
    'CVaR95 ($)',
    'DD95',
    'Sharpe',
    'Score',
    'NativeP(>0)',
  ];
  const rows = res.strategies.map((s, idx) => [
    String(idx + 1),
    `${s.name} (${s.receiptSymbol})`,
    s.assetClass,
    `${s.liveApyPct.toFixed(2)}%`,
    `${(s.performanceFeeBps / 100).toFixed(1)}%`,
    `${s.probPositiveProfitPct.toFixed(1)}%`,
    `${s.probBeatsSavingsPct.toFixed(1)}%`,
    `${s.probBeats15PctCuratorPct.toFixed(1)}%`,
    `$${s.p05ProfitUsd.toFixed(0)}`,
    `$${s.p50MedianProfitUsd.toFixed(0)}`,
    `$${s.expectedProfitUsd.toFixed(0)}`,
    `$${s.cvar95Usd.toFixed(0)}`,
    `${s.maxDrawdownP95Pct.toFixed(1)}%`,
    s.sharpeProxy.toFixed(2),
    s.highestProbabilityScore.toFixed(1),
    s.nativeProbPositiveProfitPct !== null ? `${s.nativeProbPositiveProfitPct.toFixed(1)}%` : '-',
  ]);

  const lines = [
    `Solana High-Probability Simulation | Principal: $${res.principalUsd.toLocaleString('en-US')} | Horizon: ${res.horizonDays}D | Paths: ${res.numPaths} | Seed: ${res.seed} | Fetched: ${res.fetchedAt ?? 'n/a'}`,
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ];
  return lines.join('\n');
}
