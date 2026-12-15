import { fetchSolanaVaults, type SolanaVaultItem } from './vaults.js';

export const PORTFOLIO_MONTE_CARLO_VERSION = 'turgalium-portfolio-mc-v1';

export const DEFAULT_PORTFOLIO_MC_PRINCIPAL_USD = 25_000;
export const DEFAULT_PORTFOLIO_MC_HORIZON_DAYS = 365;
export const DEFAULT_PORTFOLIO_MC_TARGET_RETURN_PCT = 25;
export const DEFAULT_PORTFOLIO_MC_MAX_DRAWDOWN_PCT = 15;
export const DEFAULT_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD = 500;
export const DEFAULT_PORTFOLIO_MC_PATHS = 1_000;
export const MIN_PORTFOLIO_MC_PATHS = 200;
export const MAX_PORTFOLIO_MC_PATHS = 5_000;
export const DEFAULT_PORTFOLIO_MC_SEED = 20261215;

export const MIN_PORTFOLIO_MC_PRINCIPAL_USD = 100;
export const MAX_PORTFOLIO_MC_PRINCIPAL_USD = 100_000_000;
export const MIN_PORTFOLIO_MC_HORIZON_DAYS = 7;
export const MAX_PORTFOLIO_MC_HORIZON_DAYS = 1_825;
export const MIN_PORTFOLIO_MC_TARGET_RETURN_PCT = 1;
export const MAX_PORTFOLIO_MC_TARGET_RETURN_PCT = 300;
export const MIN_PORTFOLIO_MC_MAX_DRAWDOWN_PCT = 2;
export const MAX_PORTFOLIO_MC_MAX_DRAWDOWN_PCT = 60;
export const MAX_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD = 1_000_000;

export const PORTFOLIO_ALLOCATION_KEYS = [
  'stable_yield',
  'sol_staking',
  'jlp_fees',
  'sol_loop',
] as const;

export type PortfolioAllocationKey = (typeof PORTFOLIO_ALLOCATION_KEYS)[number];

export type PortfolioRegimeId = 'all_weather' | 'bull' | 'sideways' | 'bear' | 'stress';

export type PortfolioRiskProfile = 'balanced' | 'preserve' | 'growth' | 'aggressive' | 'custom';

export type PortfolioArchetypeId =
  | 'safe_vaults'
  | 'sol_staking_shield'
  | 'balanced_all_weather'
  | 'jlp_fee_harvester'
  | 'kelly_growth_loops'
  | 'custom';

export type PortfolioRiskLevel = 'Low' | 'Moderate' | 'Moderate-High' | 'High';

export type CustomPortfolioWeights = Partial<Record<PortfolioAllocationKey, number>>;

export interface PortfolioMarketYieldCalibration {
  stableYieldApyPct: number;
  solStakingApyPct: number;
  jlpFeeApyPct: number;
  solLoopNetApyPct: number;
  borrowBaseApyPct: number;
}

/**
 * Calibrated baseline yields aligned with Turgalium's Solana vaults,
 * Kamino/Sanctum LST staking, Jupiter Perps JLP fee capture, and guarded loops.
 */
export const CALIBRATED_BASELINE_YIELDS: Readonly<PortfolioMarketYieldCalibration> = {
  stableYieldApyPct: 9.2,
  solStakingApyPct: 7.4,
  jlpFeeApyPct: 24.0,
  solLoopNetApyPct: 29.5,
  borrowBaseApyPct: 7.5,
};

export interface PortfolioRegimeMeta {
  id: PortfolioRegimeId;
  label: string;
  shortDescription: string;
}

export const PORTFOLIO_REGIMES: readonly PortfolioRegimeMeta[] = [
  {
    id: 'all_weather',
    label: 'All-Weather Blend',
    shortDescription:
      'Realistic mix that shifts across calm, rising, choppy, and pullback markets over time.',
  },
  {
    id: 'bull',
    label: 'Bull Market',
    shortDescription:
      'Rising SOL prices, healthy trading volume, and stronger DeFi fee income.',
  },
  {
    id: 'sideways',
    label: 'Calm Sideways',
    shortDescription:
      'Range-bound SOL prices where steady vault interest and trading fees do the heavy lifting.',
  },
  {
    id: 'bear',
    label: 'Bear Market',
    shortDescription:
      'Sustained crypto downturn that tests downside cushions and stable yield buffers.',
  },
  {
    id: 'stress',
    label: 'Flash Crash Stress',
    shortDescription:
      'Sudden sharp drop, volatility spike, and liquidation pressure on leveraged loops.',
  },
];

export interface PortfolioAllocationItem {
  key: PortfolioAllocationKey;
  label: string;
  weightPct: number;
  expectedApyPct: number;
  color: string;
}

export interface PortfolioMetrics {
  successScore: number;
  cleanWinProbPct: number;
  goalSuccessProbPct: number;
  profitProbPct: number;
  safeDrawdownProbPct: number;
  survivalProbPct: number;
  medianEndUsd: number;
  medianProfitUsd: number;
  medianReturnPct: number;
  p05EndUsd: number;
  p10EndUsd: number;
  p25EndUsd: number;
  p50EndUsd: number;
  p75EndUsd: number;
  p90EndUsd: number;
  p95EndUsd: number;
  meanEndUsd: number;
  expectedMaxDrawdownPct: number;
  p95MaxDrawdownPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  cagrPct: number;
}

export interface PortfolioFanChartPoint {
  day: number;
  label: string;
  contributedUsd: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface PortfolioHistogramBin {
  minUsd: number;
  maxUsd: number;
  count: number;
  pct: number;
  meetsGoal: boolean;
  isProfit: boolean;
}

export interface PortfolioScenarioBreakdownRow {
  regimeId: PortfolioRegimeId;
  regimeLabel: string;
  goalSuccessProbPct: number;
  profitProbPct: number;
  safeDrawdownProbPct: number;
  medianEndUsd: number;
  medianReturnPct: number;
  p95MaxDrawdownPct: number;
}

export interface PortfolioEvaluation {
  id: PortfolioArchetypeId;
  name: string;
  tagline: string;
  riskLevel: PortfolioRiskLevel;
  isRecommended: boolean;
  isCustom: boolean;
  allocations: PortfolioAllocationItem[];
  metrics: PortfolioMetrics;
  fanChart: PortfolioFanChartPoint[];
  histogram: PortfolioHistogramBin[];
  plainEnglish: {
    bestFor: string;
    watchOut: string;
  };
  scenarioBreakdown: PortfolioScenarioBreakdownRow[];
}

export interface PortfolioBestRecommendation {
  portfolioId: PortfolioArchetypeId;
  portfolioName: string;
  headline: string;
  whyItWins: string[];
  mainRisk: string;
  successScore: number;
  goalSuccessProbPct: number;
  profitProbPct: number;
  safeDrawdownProbPct: number;
  survivalProbPct: number;
  medianEndUsd: number;
  medianProfitUsd: number;
  conservativeEndUsd: number;
  optimisticEndUsd: number;
  bestRegime: string;
  toughestRegime: string;
}

export interface PortfolioWinningLeverPatch {
  principalUsd?: number;
  horizonDays?: number;
  targetReturnPct?: number;
  maxDrawdownTolerancePct?: number;
  monthlyContributionUsd?: number;
  riskProfile?: PortfolioRiskProfile;
  regimeFocus?: PortfolioRegimeId;
  customWeights?: Record<PortfolioAllocationKey, number>;
}

export interface PortfolioWinningLever {
  id: string;
  title: string;
  impactSummary: string;
  deltaGoalSuccessProbPct: number;
  patch: PortfolioWinningLeverPatch;
}

export interface PortfolioBestScenarioByGoal {
  goalLabel: string;
  bestPortfolioId: PortfolioArchetypeId;
  bestPortfolioName: string;
  winRatePct: number;
  medianEndUsd: number;
  summary: string;
}

export interface PortfolioMonteCarloNormalizedInputs {
  principalUsd: number;
  horizonDays: number;
  targetReturnPct: number;
  targetValueUsd: number;
  totalContributedUsd: number;
  maxDrawdownTolerancePct: number;
  monthlyContributionUsd: number;
  riskProfile: PortfolioRiskProfile;
  regimeFocus: PortfolioRegimeId;
}

export interface WalletHoldingSleeveInput {
  symbol?: string;
  name?: string;
  protocol?: string;
  kind?: string;
  usdValue?: number;
  grossUsd?: number;
  valueUsd?: number;
  netUsdcSingle?: number;
}

export interface PortfolioCurrentWalletComparison {
  weights: Record<PortfolioAllocationKey, number>;
  metrics: PortfolioMetrics;
  vsRecommended: {
    deltaGoalSuccessProbPct: number;
    deltaCleanWinProbPct: number;
    deltaMedianEndUsd: number;
    deltaMaxDrawdownPct: number;
    headline: string;
  };
}

export interface PortfolioLiveRatesSummary {
  source: 'calibrated_baseline' | 'live_solana_vaults' | 'calibrated_baseline_fallback';
  fetchedAt: string | null;
  ratesCount: number;
  note: string;
}

export interface PortfolioMonteCarloInput {
  principalUsd?: number;
  horizonDays?: number;
  targetReturnPct?: number;
  maxDrawdownTolerancePct?: number;
  monthlyContributionUsd?: number;
  riskProfile?: PortfolioRiskProfile;
  regimeFocus?: PortfolioRegimeId;
  paths?: number;
  seed?: number;
  customWeights?: CustomPortfolioWeights;
  currentWalletWeights?: CustomPortfolioWeights;
  marketYields?: Partial<PortfolioMarketYieldCalibration>;
  dataSource?: 'calibrated_baseline' | 'live_solana_vaults' | 'calibrated_baseline_fallback';
}

export interface LivePortfolioMonteCarloInput extends PortfolioMonteCarloInput {
  useLiveRates?: boolean;
  liveTimeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface PortfolioMonteCarloResponse {
  ok: true;
  version: string;
  generatedAt: string;
  seed: number;
  pathsPerPortfolio: number;
  totalSimulatedPaths: number;
  computeMs: number;
  dataSource: 'calibrated_baseline' | 'live_solana_vaults' | 'calibrated_baseline_fallback';
  liveRatesSummary?: PortfolioLiveRatesSummary;
  inputs: PortfolioMonteCarloNormalizedInputs;
  bestRecommendation: PortfolioBestRecommendation;
  portfolios: PortfolioEvaluation[];
  regimes: PortfolioRegimeMeta[];
  winningLevers: PortfolioWinningLever[];
  bestScenarioByGoal: PortfolioBestScenarioByGoal[];
  currentWalletComparison?: PortfolioCurrentWalletComparison;
}

export interface PortfolioOptimizeResponse {
  ok: true;
  version: string;
  computeMs: number;
  candidatesEvaluated: number;
  optimizedWeights: Record<PortfolioAllocationKey, number>;
  baselineBestPortfolioId: PortfolioArchetypeId;
  baselineBestPortfolioName: string;
  baselineCleanWinProbPct: number;
  optimizedCleanWinProbPct: number;
  deltaCleanWinProbPct: number;
  baselineGoalSuccessProbPct: number;
  optimizedGoalSuccessProbPct: number;
  deltaGoalSuccessProbPct: number;
  headline: string;
  explanation: string;
  simulation: PortfolioMonteCarloResponse;
}

export interface PortfolioPresetSpec {
  id: PortfolioArchetypeId;
  name: string;
  tagline: string;
  riskLevel: PortfolioRiskLevel;
  isCustom: boolean;
  weights: Record<PortfolioAllocationKey, number>;
  bestFor: string;
  watchOut: string;
}

const DEFAULT_CUSTOM_WEIGHTS: Record<PortfolioAllocationKey, number> = {
  stable_yield: 35,
  sol_staking: 25,
  jlp_fees: 25,
  sol_loop: 15,
};

export const PORTFOLIO_PRESET_SPECS: readonly PortfolioPresetSpec[] = [
  {
    id: 'safe_vaults',
    name: 'Steady Dollar Vaults',
    tagline: 'Dollar-pegged Solana vaults built to protect cash and earn calm, steady yield.',
    riskLevel: 'Low',
    isCustom: false,
    weights: { stable_yield: 100, sol_staking: 0, jlp_fees: 0, sol_loop: 0 },
    bestFor: 'Protecting your balance, short time horizons, and avoiding big crypto swings.',
    watchOut: 'Returns are capped around stablecoin vault yields, so steep growth goals can take longer.',
  },
  {
    id: 'sol_staking_shield',
    name: 'SOL Staking Shield',
    tagline: 'Liquid-staked SOL (JitoSOL, jupSOL, INF) softened by a 35% steady dollar buffer.',
    riskLevel: 'Moderate',
    isCustom: false,
    weights: { stable_yield: 35, sol_staking: 65, jlp_fees: 0, sol_loop: 0 },
    bestFor: 'Long-term SOL believers who want staking yield with a cash cushion during pullbacks.',
    watchOut: 'Still moves closely with SOL price, so prolonged bear markets can cause noticeable dips.',
  },
  {
    id: 'balanced_all_weather',
    name: 'All-Weather Solana Core',
    tagline: 'Diversified blend of dollar vaults, SOL staking, and Jupiter Perps fee income.',
    riskLevel: 'Moderate',
    isCustom: false,
    weights: { stable_yield: 35, sol_staking: 20, jlp_fees: 45, sol_loop: 0 },
    bestFor: 'Balancing steady growth and downside comfort across changing market conditions.',
    watchOut: 'Severe market-wide crypto crashes still create temporary dips before fees help recover.',
  },
  {
    id: 'jlp_fee_harvester',
    name: 'JLP Fee Harvester',
    tagline: 'Captures Jupiter Perps trading fees with a 25% dollar cash reserve for stability.',
    riskLevel: 'Moderate-High',
    isCustom: false,
    weights: { stable_yield: 25, sol_staking: 0, jlp_fees: 75, sol_loop: 0 },
    bestFor: 'Earning strong fee income in sideways or active markets without using borrowed leverage.',
    watchOut: 'JLP tracks a basket of SOL, ETH, and BTC, so sharp crypto sell-offs still pull it down.',
  },
  {
    id: 'kelly_growth_loops',
    name: 'Smart Kelly Growth',
    tagline: 'Capped-leverage SOL and JLP yield loops anchored by staked SOL and a dollar reserve.',
    riskLevel: 'High',
    isCustom: false,
    weights: { stable_yield: 10, sol_staking: 15, jlp_fees: 20, sol_loop: 55 },
    bestFor: 'Ambitious return targets in rising or steady markets when you can handle bumpy rides.',
    watchOut: 'Flash crashes and borrowing spikes can force deleveraging or trigger sharp drawdowns.',
  },
  {
    id: 'custom',
    name: 'Your Custom Mix',
    tagline: 'Your own allocation across dollar vaults, SOL staking, JLP fees, and growth loops.',
    riskLevel: 'Moderate',
    isCustom: true,
    weights: { ...DEFAULT_CUSTOM_WEIGHTS },
    bestFor: 'Testing your personal allocation ideas side-by-side against curated Solana portfolios.',
    watchOut: 'Heavy exposure to volatile or leveraged sleeves increases temporary drops in tough markets.',
  },
];

const SLEEVE_META: Readonly<
  Record<PortfolioAllocationKey, { label: string; color: string }>
> = {
  stable_yield: { label: 'USD Yield Vaults', color: '#0F9D8A' },
  sol_staking: { label: 'SOL Staking (LSTs)', color: '#6366F1' },
  jlp_fees: { label: 'JLP Fee Harvester', color: '#2563EB' },
  sol_loop: { label: 'SOL/JLP Growth Loops', color: '#D97706' },
};

const VALID_REGIMES = new Set<PortfolioRegimeId>([
  'all_weather',
  'bull',
  'sideways',
  'bear',
  'stress',
]);

const VALID_RISK_PROFILES = new Set<PortfolioRiskProfile>([
  'balanced',
  'preserve',
  'growth',
  'aggressive',
  'custom',
]);

const REGIME_LABEL_MAP: Record<PortfolioRegimeId, string> = {
  all_weather: 'All-Weather Blend',
  bull: 'Bull Market',
  sideways: 'Calm Sideways',
  bear: 'Bear Market',
  stress: 'Flash Crash Stress',
};

const RISK_FREE_PCT = 4.2;

// ---------------------------------------------------------------------------
// Math & Formatting Utilities
// ---------------------------------------------------------------------------

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function round1(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function formatUsdShort(usd: number): string {
  const safe = Number.isFinite(usd) ? Math.round(usd) : 0;
  const sign = safe < 0 ? '-' : '';
  return `${sign}$${Math.abs(safe).toLocaleString('en-US')}`;
}

function formatHorizonHuman(days: number): string {
  if (days === 365) return '1 year';
  if (days === 730) return '2 years';
  if (days === 1095) return '3 years';
  if (days === 180) return '6 months';
  if (days === 90) return '3 months';
  if (days % 365 === 0) return `${days / 365} years`;
  if (days >= 60 && days % 30 === 0) return `${days / 30} months`;
  return `${days} days`;
}

function formatStepLabel(day: number, horizonDays: number): string {
  if (day <= 0) return 'Start';
  if (day === horizonDays) {
    if (horizonDays === 365) return '1 Yr';
    if (horizonDays === 730) return '2 Yr';
    if (horizonDays === 1095) return '3 Yr';
    if (horizonDays === 180) return '6 Mo';
    if (horizonDays === 90) return '3 Mo';
  }
  if (horizonDays <= 45) return `Day ${day}`;
  if (horizonDays <= 420) {
    const months = Math.max(1, Math.round(day / 30.4375));
    return `Mo ${months}`;
  }
  const months = Math.max(1, Math.round(day / 30.4375));
  if (months % 12 === 0) return `Yr ${months / 12}`;
  return `Mo ${months}`;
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

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (SplitMix32 -> Xoshiro128**) + Student-t(5)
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

  nextUniform(): number {
    return this.nextUint32() / 4294967296;
  }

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

  /** Unit-variance Student-t(df=5) fat-tailed shock clamped cleanly to avoid numerical overflow. */
  nextStudentT5Unit(): number {
    const z = this.nextNormal();
    let chi2 = 0;
    for (let i = 0; i < 5; i++) {
      const g = this.nextNormal();
      chi2 += g * g;
    }
    const raw = z / Math.sqrt(Math.max(1e-6, chi2 / 5));
    return clamp(raw * Math.sqrt(3 / 5), -6.0, 6.0);
  }
}

// ---------------------------------------------------------------------------
// Input Normalization & Allocation Helpers
// ---------------------------------------------------------------------------

export function normalizeCustomWeights(
  raw?: CustomPortfolioWeights
): Record<PortfolioAllocationKey, number> {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CUSTOM_WEIGHTS };
  }
  const clean: Record<PortfolioAllocationKey, number> = {
    stable_yield: 0,
    sol_staking: 0,
    jlp_fees: 0,
    sol_loop: 0,
  };
  let maxVal = 0;
  for (const key of PORTFOLIO_ALLOCATION_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const rawVal: unknown = raw[key];
    const v =
      typeof rawVal === 'number'
        ? rawVal
        : typeof rawVal === 'string' && rawVal.trim() !== ''
        ? Number(rawVal)
        : Number.NaN;
    if (Number.isFinite(v) && v > 0) {
      clean[key] = v;
      if (v > maxVal) maxVal = v;
    }
  }
  if (maxVal <= 0 || !Number.isFinite(maxVal)) {
    return { ...DEFAULT_CUSTOM_WEIGHTS };
  }

  // Scale positive finite weights by maxVal before summing to avoid IEEE-754 overflow (e.g. 1e308 + 1e308 -> Infinity)
  let sum = 0;
  for (const key of PORTFOLIO_ALLOCATION_KEYS) {
    if (clean[key] > 0) {
      clean[key] /= maxVal;
      sum += clean[key];
    }
  }
  if (sum <= 0 || !Number.isFinite(sum)) {
    return { ...DEFAULT_CUSTOM_WEIGHTS };
  }

  // Largest-remainder rounding to 0.1% so sum is guaranteed to equal exactly 100.0
  const scaled = PORTFOLIO_ALLOCATION_KEYS.map((key) => {
    const exactTenths = (clean[key] / sum) * 1000;
    const floorTenths = Math.floor(exactTenths);
    return { key, floorTenths, frac: exactTenths - floorTenths };
  });
  let totalTenths = scaled.reduce((acc, item) => acc + item.floorTenths, 0);
  const byRemainder = [...scaled].sort((a, b) => b.frac - a.frac);
  let idx = 0;
  while (totalTenths < 1000 && idx < byRemainder.length) {
    byRemainder[idx]!.floorTenths += 1;
    totalTenths += 1;
    idx += 1;
  }

  const out: Record<PortfolioAllocationKey, number> = {
    stable_yield: 0,
    sol_staking: 0,
    jlp_fees: 0,
    sol_loop: 0,
  };
  for (const item of scaled) {
    out[item.key] = item.floorTenths / 10;
  }
  return out;
}

/**
 * Normalizes optional current-wallet weights; returns `null` when absent or no positive finite
 * sleeve weight is supplied (unlike `normalizeCustomWeights`, never invents a fallback allocation).
 */
function normalizeOptionalWalletWeights(
  raw?: CustomPortfolioWeights | null
): Record<PortfolioAllocationKey, number> | null {
  if (!raw || typeof raw !== 'object') return null;
  let hasPositive = false;
  for (const key of PORTFOLIO_ALLOCATION_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const rawVal: unknown = raw[key];
    const v =
      typeof rawVal === 'number'
        ? rawVal
        : typeof rawVal === 'string' && rawVal.trim() !== ''
        ? Number(rawVal)
        : Number.NaN;
    if (Number.isFinite(v) && v > 0) {
      hasPositive = true;
      break;
    }
  }
  if (!hasPositive) return null;
  return normalizeCustomWeights(raw);
}

const LOOP_HOLDING_RE =
  /\b(LOOP|KLOOP|MULTIPLY|LEVERAG\w*|LOOPS?)\b|SOL[\s/_-]*LOOP|JLP[\s/_-]*LOOP|KAMINO\s+MULTIPLY|DRIFT\s+SUPER/i;
const JLP_HOLDING_RE =
  /\b(JLP|GLP|GMX|FLP|ALP|MLP|HLP|TGVOL)\b|JUPITER\s+PERP|PERP(?:S|ETUAL)?\s*(?:LP|FEE|POOL)|FEE\s+HARVEST/i;
const STABLE_SYMBOL_RE =
  /(?:USDC|USDT|USDS|SUSDS|SDAI|USDE|SUSDE|FDUSD|PYUSD|USDB|FRAX|SFRAX|CRVUSD|LUSD|GHO|EURC|EURS|TUSD|BUSD|USDG|USDD|USDY|OUSG|USD0|RLUSD|JLUSDC|KUSDC|AUSDC|CUSDC|AUSDT|ADAI|USDP|GUSD|HYUSD|CUSD|USDBC|AXLUSDC|USD\+|USD\*|MIM|\bDAI\b|AETHDAI|AARBDAI|CDAI)/i;
const STABLE_NAME_RE = /\b(STABLECOIN|USD\s+YIELD|DOLLAR\s+VAULT|T-?BILL|TREASURY\s+BILL)\b/i;

/**
 * Classifies scanned wallet holdings into Turgalium's 4 portfolio sleeves
 * (`stable_yield`, `sol_staking`, `jlp_fees`, `sol_loop`) summing to exact 100.0%.
 * Returns `null` when holdings are empty or total classified USD <= 0.
 */
export function classifyWalletHoldingsToSleeves(
  holdings?: readonly WalletHoldingSleeveInput[] | null
): Record<PortfolioAllocationKey, number> | null {
  if (!Array.isArray(holdings) || holdings.length === 0) return null;

  const usdBySleeve: Record<PortfolioAllocationKey, number> = {
    stable_yield: 0,
    sol_staking: 0,
    jlp_fees: 0,
    sol_loop: 0,
  };
  let totalUsd = 0;

  for (const item of holdings) {
    if (!item || typeof item !== 'object') continue;
    const rawCandidates = [item.usdValue, item.grossUsd, item.valueUsd, item.netUsdcSingle];
    let usd = 0;
    for (const c of rawCandidates) {
      if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
        usd = c;
        break;
      }
    }
    if (usd <= 0) continue;

    const sym = typeof item.symbol === 'string' ? item.symbol.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const protocol = typeof item.protocol === 'string' ? item.protocol.trim() : '';
    const combined = `${sym} ${name} ${protocol}`;

    let sleeve: PortfolioAllocationKey;
    if (LOOP_HOLDING_RE.test(combined)) {
      sleeve = 'sol_loop';
    } else if (JLP_HOLDING_RE.test(combined)) {
      sleeve = 'jlp_fees';
    } else if (STABLE_SYMBOL_RE.test(sym) || STABLE_NAME_RE.test(name)) {
      sleeve = 'stable_yield';
    } else {
      sleeve = 'sol_staking';
    }

    usdBySleeve[sleeve] += usd;
    totalUsd += usd;
  }

  if (totalUsd <= 0 || !Number.isFinite(totalUsd)) return null;
  return normalizeCustomWeights(usdBySleeve);
}

function classifyCustomRiskLevel(
  weights: Record<PortfolioAllocationKey, number>
): PortfolioRiskLevel {
  const riskIndex =
    0.05 * weights.stable_yield +
    0.58 * weights.sol_staking +
    0.66 * weights.jlp_fees +
    1.0 * weights.sol_loop;
  if (riskIndex <= 22) return 'Low';
  if (riskIndex <= 46) return 'Moderate';
  if (riskIndex <= 68) return 'Moderate-High';
  return 'High';
}

function buildAllocationsArray(
  weights: Record<PortfolioAllocationKey, number>,
  yields: PortfolioMarketYieldCalibration
): PortfolioAllocationItem[] {
  const apyByKey: Record<PortfolioAllocationKey, number> = {
    stable_yield: yields.stableYieldApyPct,
    sol_staking: yields.solStakingApyPct,
    jlp_fees: yields.jlpFeeApyPct,
    sol_loop: yields.solLoopNetApyPct,
  };

  const items: PortfolioAllocationItem[] = [];
  for (const key of PORTFOLIO_ALLOCATION_KEYS) {
    const weightPct = round1(weights[key]);
    if (weightPct > 0) {
      items.push({
        key,
        label: SLEEVE_META[key].label,
        weightPct,
        expectedApyPct: round2(apyByKey[key]),
        color: SLEEVE_META[key].color,
      });
    }
  }
  return items;
}

function normalizeYieldCalibration(
  overrides?: Partial<PortfolioMarketYieldCalibration>
): PortfolioMarketYieldCalibration {
  return {
    stableYieldApyPct: round2(
      clamp(
        overrides?.stableYieldApyPct ?? CALIBRATED_BASELINE_YIELDS.stableYieldApyPct,
        2.0,
        20.0
      )
    ),
    solStakingApyPct: round2(
      clamp(
        overrides?.solStakingApyPct ?? CALIBRATED_BASELINE_YIELDS.solStakingApyPct,
        3.0,
        14.0
      )
    ),
    jlpFeeApyPct: round2(
      clamp(
        overrides?.jlpFeeApyPct ?? CALIBRATED_BASELINE_YIELDS.jlpFeeApyPct,
        10.0,
        45.0
      )
    ),
    solLoopNetApyPct: round2(
      clamp(
        overrides?.solLoopNetApyPct ?? CALIBRATED_BASELINE_YIELDS.solLoopNetApyPct,
        12.0,
        55.0
      )
    ),
    borrowBaseApyPct: round2(
      clamp(
        overrides?.borrowBaseApyPct ?? CALIBRATED_BASELINE_YIELDS.borrowBaseApyPct,
        2.0,
        25.0
      )
    ),
  };
}

interface ResolvedConfig {
  principalUsd: number;
  horizonDays: number;
  targetReturnPct: number;
  targetValueUsd: number;
  totalContributedUsd: number;
  maxDrawdownTolerancePct: number;
  monthlyContributionUsd: number;
  riskProfile: PortfolioRiskProfile;
  regimeFocus: PortfolioRegimeId;
  paths: number;
  seed: number;
  customWeights: Record<PortfolioAllocationKey, number>;
  currentWalletWeights: Record<PortfolioAllocationKey, number> | null;
  yields: PortfolioMarketYieldCalibration;
  dataSource: 'calibrated_baseline' | 'live_solana_vaults' | 'calibrated_baseline_fallback';
}

export function normalizePortfolioMonteCarloInput(
  input?: PortfolioMonteCarloInput
): ResolvedConfig {
  const rawPrincipal =
    input?.principalUsd !== undefined && Number.isFinite(Number(input.principalUsd))
      ? Number(input.principalUsd)
      : DEFAULT_PORTFOLIO_MC_PRINCIPAL_USD;
  const principalUsd = round2(
    clamp(rawPrincipal, MIN_PORTFOLIO_MC_PRINCIPAL_USD, MAX_PORTFOLIO_MC_PRINCIPAL_USD)
  );

  const rawHorizon =
    input?.horizonDays !== undefined && Number.isFinite(Number(input.horizonDays))
      ? Math.round(Number(input.horizonDays))
      : DEFAULT_PORTFOLIO_MC_HORIZON_DAYS;
  const horizonDays = Math.round(
    clamp(rawHorizon, MIN_PORTFOLIO_MC_HORIZON_DAYS, MAX_PORTFOLIO_MC_HORIZON_DAYS)
  );

  const rawTarget =
    input?.targetReturnPct !== undefined && Number.isFinite(Number(input.targetReturnPct))
      ? Number(input.targetReturnPct)
      : DEFAULT_PORTFOLIO_MC_TARGET_RETURN_PCT;
  const targetReturnPct = round2(
    clamp(rawTarget, MIN_PORTFOLIO_MC_TARGET_RETURN_PCT, MAX_PORTFOLIO_MC_TARGET_RETURN_PCT)
  );

  const rawDd =
    input?.maxDrawdownTolerancePct !== undefined &&
    Number.isFinite(Number(input.maxDrawdownTolerancePct))
      ? Number(input.maxDrawdownTolerancePct)
      : DEFAULT_PORTFOLIO_MC_MAX_DRAWDOWN_PCT;
  const maxDrawdownTolerancePct = round2(
    clamp(rawDd, MIN_PORTFOLIO_MC_MAX_DRAWDOWN_PCT, MAX_PORTFOLIO_MC_MAX_DRAWDOWN_PCT)
  );

  const rawMonthly =
    input?.monthlyContributionUsd !== undefined &&
    Number.isFinite(Number(input.monthlyContributionUsd))
      ? Number(input.monthlyContributionUsd)
      : DEFAULT_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD;
  const monthlyContributionUsd = round2(
    clamp(rawMonthly, 0, MAX_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD)
  );

  const riskProfile: PortfolioRiskProfile =
    input?.riskProfile && VALID_RISK_PROFILES.has(input.riskProfile)
      ? input.riskProfile
      : 'balanced';

  const regimeFocus: PortfolioRegimeId =
    input?.regimeFocus && VALID_REGIMES.has(input.regimeFocus)
      ? input.regimeFocus
      : 'all_weather';

  const rawPaths =
    input?.paths !== undefined && Number.isFinite(Number(input.paths))
      ? Math.round(Number(input.paths))
      : DEFAULT_PORTFOLIO_MC_PATHS;
  const paths = Math.round(clamp(rawPaths, MIN_PORTFOLIO_MC_PATHS, MAX_PORTFOLIO_MC_PATHS));

  const seed =
    input?.seed !== undefined && Number.isFinite(Number(input.seed))
      ? Math.floor(Math.abs(Number(input.seed))) >>> 0
      : DEFAULT_PORTFOLIO_MC_SEED;

  const totalDcaUsd = monthlyContributionUsd * ((horizonDays * 12) / 365);
  const totalContributedUsd = round2(principalUsd + totalDcaUsd);
  // Target value = all contributed money + targetReturnPct% growth on starting capital
  // Guaranteed strictly > totalContributedUsd whenever targetReturnPct > 0, and adding DCA genuinely helps hit the goal.
  const targetValueUsd = round2(totalContributedUsd + principalUsd * (targetReturnPct / 100));

  return {
    principalUsd,
    horizonDays,
    targetReturnPct,
    targetValueUsd,
    totalContributedUsd,
    maxDrawdownTolerancePct,
    monthlyContributionUsd,
    riskProfile,
    regimeFocus,
    paths,
    seed,
    customWeights: normalizeCustomWeights(input?.customWeights),
    currentWalletWeights: normalizeOptionalWalletWeights(input?.currentWalletWeights),
    yields: normalizeYieldCalibration(input?.marketYields),
    dataSource: input?.dataSource ?? 'calibrated_baseline',
  };
}

// ---------------------------------------------------------------------------
// Time Grid & Fan Chart Checkpoint Schedule
// ---------------------------------------------------------------------------

interface SimSchedule {
  stepDays: number[];
  cumDays: number[];
  numSteps: number;
  fanStepIndices: number[]; // indices into 0..numSteps-1 to record for fan chart (always ends at numSteps-1)
}

function buildSimSchedule(horizonDays: number): SimSchedule {
  let targetSteps: number;
  if (horizonDays <= 28) {
    targetSteps = horizonDays;
  } else if (horizonDays <= 90) {
    targetSteps = 18;
  } else if (horizonDays <= 365) {
    targetSteps = 24;
  } else if (horizonDays <= 730) {
    targetSteps = 32;
  } else {
    targetSteps = 40;
  }

  const dayMarks: number[] = [];
  let prev = 0;
  for (let i = 1; i <= targetSteps; i++) {
    const d = i === targetSteps ? horizonDays : Math.round((horizonDays * i) / targetSteps);
    if (d > prev && d <= horizonDays) {
      dayMarks.push(d);
      prev = d;
    }
  }
  if (dayMarks[dayMarks.length - 1] !== horizonDays) {
    dayMarks.push(horizonDays);
  }

  const stepDays: number[] = [];
  const cumDays: number[] = [];
  let last = 0;
  for (const d of dayMarks) {
    stepDays.push(d - last);
    cumDays.push(d);
    last = d;
  }

  const numSteps = stepDays.length;
  // Pick up to 16 crisp checkpoints for the fan chart (always including the final step)
  const maxCheckpoints = Math.min(numSteps, 14);
  const fanSet = new Set<number>();
  for (let i = 1; i <= maxCheckpoints; i++) {
    const stepIdx =
      i === maxCheckpoints
        ? numSteps - 1
        : Math.min(numSteps - 1, Math.round(((numSteps - 1) * i) / maxCheckpoints));
    fanSet.add(stepIdx);
  }
  const fanStepIndices = Array.from(fanSet).sort((a, b) => a - b);

  return { stepDays, cumDays, numSteps, fanStepIndices };
}

// ---------------------------------------------------------------------------
// Correlated Multi-Asset Regime-Switching GARCH(1,1) + Student-t(5) Market Grid
// ---------------------------------------------------------------------------

// Internal macro states: 0 = SIDEWAYS, 1 = BULL, 2 = BEAR, 3 = STRESS
const ALL_WEATHER_INIT_CDF = [0.32, 0.70, 0.90, 1.0] as const;
const ALL_WEATHER_EXIT_RATE = [4.8, 5.2, 6.8, 9.5] as const;
const ALL_WEATHER_NEXT_CDF: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.0, 0.60, 0.88, 1.0], // From SIDEWAYS -> 60% BULL, 28% BEAR, 12% STRESS
  [0.48, 0.48, 0.86, 1.0], // From BULL -> 48% SIDEWAYS, 38% BEAR, 14% STRESS
  [0.36, 0.78, 0.78, 1.0], // From BEAR -> 36% SIDEWAYS, 42% BULL, 22% STRESS
  [0.34, 0.64, 1.0, 1.0], // From STRESS -> 34% SIDEWAYS, 30% BULL, 36% BEAR
];

// Calibrated per-state annualized parameters (arithmetic spot drift, spot vol, yield multipliers)
const SOL_SPOT_DRIFT = [0.06, 0.42, -0.24, -0.46] as const;
const SOL_SPOT_VOL = [0.32, 0.44, 0.56, 0.78] as const;
const JLP_SPOT_DRIFT = [0.03, 0.24, -0.14, -0.28] as const;
const JLP_SPOT_VOL = [0.16, 0.22, 0.30, 0.44] as const;

const STABLE_YIELD_MULT = [0.96, 1.12, 0.84, 0.76] as const;
const STABLE_VOL = [0.005, 0.005, 0.011, 0.022] as const;
const STABLE_DEPEG_LAMBDA = [0.003, 0.003, 0.012, 0.042] as const;

const SOL_STAKE_MULT = [0.96, 1.08, 0.92, 0.90] as const;
const JLP_FEE_MULT = [0.95, 1.20, 0.84, 0.86] as const;
const BORROW_RATE_MULT = [0.92, 1.08, 1.18, 1.85] as const;

function sampleInitialAllWeatherState(u: number): number {
  for (let i = 0; i < 4; i++) {
    if (u < (ALL_WEATHER_INIT_CDF[i] ?? 1)) return i;
  }
  return 0;
}

function transitionAllWeatherState(
  current: number,
  dtYears: number,
  uExit: number,
  uNext: number
): number {
  const exitProb = 1 - Math.exp(-(ALL_WEATHER_EXIT_RATE[current] ?? 5.5) * dtYears);
  if (uExit >= exitProb) return current;
  const cdf = ALL_WEATHER_NEXT_CDF[current]!;
  for (let s = 0; s < 4; s++) {
    if (s === current) continue;
    if (uNext < (cdf[s] ?? 1)) return s;
  }
  return (current + 1) % 4;
}

function fixedStateForRegime(regime: PortfolioRegimeId): number {
  switch (regime) {
    case 'sideways':
      return 0;
    case 'bull':
      return 1;
    case 'bear':
      return 2;
    case 'stress':
      return 3;
    default:
      return 0;
  }
}

interface SleeveReturnGrid {
  regime: PortfolioRegimeId;
  paths: number;
  numSteps: number;
  schedule: SimSchedule;
  rStable: Float64Array;
  rSol: Float64Array;
  rJlp: Float64Array;
  rLoop: Float64Array;
  loopLiquidated: Uint8Array;
}

/**
 * Generates shared correlated 4-sleeve return matrices across `paths × numSteps`
 * using antithetic Student-t(5) shocks, causal GARCH(1,1) volatility clustering,
 * regime-switching transitions (or focused regime parameters), rare depeg / flash-crash jumps,
 * and explicit collateral-vs-debt liquidation accounting for the `sol_loop` sleeve.
 */
function generateSleeveReturnGrid(
  regime: PortfolioRegimeId,
  paths: number,
  schedule: SimSchedule,
  yields: PortfolioMarketYieldCalibration,
  baseSeed: number
): SleeveReturnGrid {
  const numSteps = schedule.numSteps;
  const total = paths * numSteps;
  const rStable = new Float64Array(total);
  const rSol = new Float64Array(total);
  const rJlp = new Float64Array(total);
  const rLoop = new Float64Array(total);
  const loopLiquidated = new Uint8Array(paths);

  const rng = new DeterministicRng(
    hashSeed(baseSeed, `turgalium:portfolio-mc:v1:${regime}:${schedule.cumDays[numSteps - 1] ?? 365}`)
  );

  // Correlated Cholesky structure: SOL & JLP corr = 0.78; stable slight flight/stress corr
  const corrJlpSol = 0.78;
  const orthJlp = Math.sqrt(1 - corrJlpSol * corrJlpSol);

  const stableBaseRate = Math.log(1 + yields.stableYieldApyPct / 100);
  const solStakeBaseRate = Math.log(1 + yields.solStakingApyPct / 100);
  const jlpFeeBaseRate = Math.log(1 + yields.jlpFeeApyPct / 100);
  const borrowBaseRate = Math.log(1 + yields.borrowBaseApyPct / 100);

  // Loop leverage target parameters (capped Kelly loop ~2.1x with auto-delever at 72% LTV, liquidation at 84% LTV)
  const loopTargetLev = 2.1;
  const loopDeleverLtv = 0.72;
  const loopMaintLtv = 0.84;
  const loopSwapSlippage = 0.0025; // 25 bps per unwind/relever leg

  const pairCount = Math.ceil(paths / 2);
  const stepStates = new Uint8Array(numSteps);
  const stepTSol = new Float64Array(numSteps);
  const stepTOrth = new Float64Array(numSteps);
  const stepZStable = new Float64Array(numSteps);
  const stepUCrash = new Float64Array(numSteps);
  const stepUCrashSev = new Float64Array(numSteps);
  const stepUDepeg = new Float64Array(numSteps);
  const stepUDepegSev = new Float64Array(numSteps);

  const isAllWeather = regime === 'all_weather';
  const fixedState = fixedStateForRegime(regime);

  for (let pair = 0; pair < pairCount; pair++) {
    let state = isAllWeather ? sampleInitialAllWeatherState(rng.nextUniform()) : fixedState;

    for (let s = 0; s < numSteps; s++) {
      const dtYears = (schedule.stepDays[s] ?? 15) / 365;
      if (isAllWeather && s > 0) {
        state = transitionAllWeatherState(state, dtYears, rng.nextUniform(), rng.nextUniform());
      }
      stepStates[s] = state;
      stepTSol[s] = rng.nextStudentT5Unit();
      stepTOrth[s] = rng.nextStudentT5Unit();
      stepZStable[s] = rng.nextNormal();
      stepUCrash[s] = rng.nextUniform();
      stepUCrashSev[s] = rng.nextUniform();
      stepUDepeg[s] = rng.nextUniform();
      stepUDepegSev[s] = rng.nextUniform();
    }

    for (let leg = 0; leg < 2; leg++) {
      const p = pair * 2 + leg;
      if (p >= paths) break;
      const sign = leg === 0 ? 1 : -1;
      const rowOffset = p * numSteps;

      // Causal GARCH(1,1) conditional variance multiplier around unit mean (omega + alpha + beta = 1.0)
      let garchVar = regime === 'stress' ? 1.25 : 1.0;

      // Explicit collateral/debt tracking for the leveraged `sol_loop` sleeve
      let loopEquity = 1.0;
      let loopCollateral = loopTargetLev;
      let loopDebt = loopTargetLev - 1.0;
      let loopCooldownDays = 0;
      let pathLoopLiq = 0;

      for (let s = 0; s < numSteps; s++) {
        const idx = rowOffset + s;
        const st = stepStates[s] ?? 0;
        const dtDays = schedule.stepDays[s] ?? 15;
        const dtYears = dtDays / 365;
        const sqrtDt = Math.sqrt(dtYears);

        const volScale = clamp(Math.sqrt(garchVar), 0.75, 1.45);
        const rawTSol = sign * (stepTSol[s] ?? 0);
        const zSol = rawTSol * volScale;
        const zOrth = sign * (stepTOrth[s] ?? 0) * volScale;
        const zJlp = corrJlpSol * zSol + orthJlp * zOrth;
        const zStb = sign * (stepZStable[s] ?? 0);

        // Antithetic uniforms for Poisson tail events
        const uCrash = leg === 0 ? stepUCrash[s]! : 1 - stepUCrash[s]!;
        const uCrashSev = leg === 0 ? stepUCrashSev[s]! : 1 - stepUCrashSev[s]!;
        const uDepeg = leg === 0 ? stepUDepeg[s]! : 1 - stepUDepeg[s]!;
        const uDepegSev = leg === 0 ? stepUDepegSev[s]! : 1 - stepUDepegSev[s]!;

        // 1. Flash-crash jump shock (primarily in stress state, rare in bear)
        let crashSolMult = 1.0;
        let crashJlpMult = 1.0;
        const crashLambda = regime === 'stress' ? 1.15 : st === 3 ? 0.55 : st === 2 ? 0.12 : 0.0;
        if (crashLambda > 0) {
          const pCrash = 1 - Math.exp(-crashLambda * dtYears);
          if (uCrash < pCrash) {
            const dropSol = 0.16 + 0.18 * uCrashSev; // 16%..34% flash drop on SOL
            crashSolMult = 1 - dropSol;
            crashJlpMult = 1 - dropSol * 0.58; // JLP has ~35% stablecoin cushion
          }
        }

        // 2. Stable USD Yield sleeve (low vol + rare credit/depeg shock in stress)
        const stbYield = stableBaseRate * (STABLE_YIELD_MULT[st] ?? 1.0);
        const stbVol = STABLE_VOL[st] ?? 0.006;
        let stbFactor = Math.exp(
          (stbYield - 0.5 * stbVol * stbVol) * dtYears + stbVol * sqrtDt * zStb
        );
        const pDepeg = 1 - Math.exp(-(STABLE_DEPEG_LAMBDA[st] ?? 0.005) * dtYears);
        if (uDepeg < pDepeg) {
          const depegDrop = 0.015 + 0.04 * uDepegSev; // 1.5%..5.5% multi-vault tail credit/depeg dip
          stbFactor *= 1 - depegDrop;
        }
        rStable[idx] = clamp(stbFactor - 1, -0.25, 0.25);

        // 3. SOL Staking (LST) sleeve: SOL spot + organic staking/MEV yield
        const solDrift = SOL_SPOT_DRIFT[st] ?? 0;
        const solVol = SOL_SPOT_VOL[st] ?? 0.50;
        const solYield = solStakeBaseRate * (SOL_STAKE_MULT[st] ?? 1.0);
        const solFactor =
          Math.exp((solDrift + solYield - 0.5 * solVol * solVol) * dtYears + solVol * sqrtDt * zSol) *
          crashSolMult;
        rSol[idx] = clamp(solFactor - 1, -0.78, 2.2);

        // 4. JLP Fee Harvester sleeve: ~65% crypto beta + ~35% stables + cyclical perp fees
        const jlpDrift = JLP_SPOT_DRIFT[st] ?? 0;
        const jlpVol = JLP_SPOT_VOL[st] ?? 0.28;
        // High volatility trading volume gives a modest cyclical fee boost unless in severe crash
        const volFeeBoost = Math.abs(zSol) > 1.8 && st !== 3 ? 1.12 : 1.0;
        const jlpYield = jlpFeeBaseRate * (JLP_FEE_MULT[st] ?? 1.0) * volFeeBoost;
        const jlpFactor =
          Math.exp((jlpDrift + jlpYield - 0.5 * jlpVol * jlpVol) * dtYears + jlpVol * sqrtDt * zJlp) *
          crashJlpMult;
        rJlp[idx] = clamp(jlpFactor - 1, -0.62, 1.6);

        // 5. Smart Kelly Growth Loops sleeve (`sol_loop`):
        // Underlying collateral = 55% JLP + 45% SOL-LST with explicit debt, borrow spikes & liquidation modeling
        const prevLoopEq = Math.max(0.03, loopEquity);
        const colRet = 0.55 * rJlp[idx]! + 0.45 * rSol[idx]!;
        // Slight extra active spread alpha when calm/bull from LST-SOL E-mode carry
        const emodeCarryBonus = st === 0 || st === 1 ? 0.025 * dtYears : 0;
        const borrowMult = BORROW_RATE_MULT[st] ?? 1.0;
        const borrowRate = borrowBaseRate * borrowMult * (crashSolMult < 1 ? 1.35 : 1.0);
        const debtGrowth = Math.exp(borrowRate * dtYears);

        loopCollateral = Math.max(0, loopCollateral * (1 + colRet + emodeCarryBonus));
        loopDebt = loopDebt * debtGrowth;
        loopEquity = loopCollateral - loopDebt;

        if (loopDebt > 1e-6) {
          const ltv = loopCollateral > 1e-6 ? loopDebt / loopCollateral : 10;
          if (ltv >= loopMaintLtv || loopEquity <= 0.04) {
            // Forced liquidation: 10% collateral liquidation penalty, debt wiped
            pathLoopLiq = 1;
            const residual = Math.max(0.04, loopCollateral * 0.90 - loopDebt);
            loopEquity = residual;
            loopCollateral = residual;
            loopDebt = 0;
            loopCooldownDays = 45;
          } else if (ltv >= loopDeleverLtv || (st === 3 && crashSolMult < 0.85)) {
            // Guarded auto-delever back to 1x spot before liquidation
            const unwindCost = loopDebt * loopSwapSlippage * 1.4;
            loopEquity = Math.max(0.05, loopEquity - unwindCost);
            loopCollateral = loopEquity;
            loopDebt = 0;
            loopCooldownDays = 25;
          }
        } else {
          loopCooldownDays = Math.max(0, loopCooldownDays - dtDays);
          if (loopCooldownDays === 0 && (st === 0 || st === 1) && loopEquity > 0.08) {
            // Re-enter guarded target leverage once market stabilizes
            const addDebt = loopEquity * (loopTargetLev - 1);
            const enterCost = addDebt * loopSwapSlippage;
            loopEquity = Math.max(0.05, loopEquity - enterCost);
            loopCollateral = loopEquity * loopTargetLev;
            loopDebt = loopCollateral - loopEquity;
          }
        }

        const stepLoopRet = clamp(loopEquity / prevLoopEq - 1, -0.85, 2.8);
        rLoop[idx] = stepLoopRet;
        // Re-anchor loop equity cleanly to prevent float underflow on multi-year stress
        if (loopEquity < 0.05) {
          loopEquity = 0.05;
          loopCollateral = 0.05;
          loopDebt = 0;
        }

        // Update causal GARCH(1,1) variance AFTER step s shock (standardized innovation keeps E[garchVar] ≈ 1.0)
        const sq = Math.min(7.5, rawTSol * rawTSol);
        garchVar = clamp(0.16 + 0.10 * sq + 0.74 * garchVar, 0.55, 2.10);
      }

      loopLiquidated[p] = pathLoopLiq;
    }
  }

  return {
    regime,
    paths,
    numSteps,
    schedule,
    rStable,
    rSol,
    rJlp,
    rLoop,
    loopLiquidated,
  };
}

// ---------------------------------------------------------------------------
// Portfolio Path Evaluation & Metrics Aggregation
// ---------------------------------------------------------------------------

interface RawPortfolioSimOutput {
  metrics: PortfolioMetrics;
  rawSuccessScore: number;
  fanChart: PortfolioFanChartPoint[];
  histogram: PortfolioHistogramBin[];
  endWealths: Float64Array;
  maxDrawdowns: Float64Array;
}

function computeSuccessScore(params: {
  riskProfile: PortfolioRiskProfile;
  goalSuccessProbPct: number;
  profitProbPct: number;
  safeDrawdownProbPct: number;
  survivalProbPct: number;
  sharpeRatio: number;
  medianReturnPct: number;
}): { raw: number; rounded: number } {
  const sharpeNorm = clamp(((params.sharpeRatio + 0.5) / 3.0) * 100, 0, 100);
  const upsideNorm = clamp(((params.medianReturnPct + 10) / 70) * 100, 0, 100);

  let raw: number;
  switch (params.riskProfile) {
    case 'preserve':
      raw =
        0.44 * params.safeDrawdownProbPct +
        0.24 * params.survivalProbPct +
        0.20 * params.profitProbPct +
        0.08 * params.goalSuccessProbPct +
        0.04 * sharpeNorm;
      break;
    case 'growth':
      raw =
        0.56 * params.goalSuccessProbPct +
        0.16 * params.profitProbPct +
        0.14 * params.safeDrawdownProbPct +
        0.07 * params.survivalProbPct +
        0.07 * sharpeNorm;
      break;
    case 'aggressive':
      raw =
        0.62 * params.goalSuccessProbPct +
        0.14 * upsideNorm +
        0.10 * params.profitProbPct +
        0.07 * params.safeDrawdownProbPct +
        0.07 * params.survivalProbPct;
      break;
    case 'balanced':
    case 'custom':
    default:
      raw =
        0.50 * params.goalSuccessProbPct +
        0.24 * params.safeDrawdownProbPct +
        0.14 * params.profitProbPct +
        0.07 * params.survivalProbPct +
        0.05 * sharpeNorm;
      break;
  }

  const clamped = clamp(raw, 0, 100);
  return { raw: clamped, rounded: round1(clamped) };
}

function buildHistogram(
  sortedEnd: Float64Array,
  totalContributedUsd: number,
  targetValueUsd: number
): PortfolioHistogramBin[] {
  const n = sortedEnd.length;
  const numBins = 14;
  if (n === 0) return [];

  const qLo = quantileSorted(sortedEnd, 0.01);
  const qHi = quantileSorted(sortedEnd, 0.99);
  const minAll = sortedEnd[0] ?? 0;
  const maxAll = sortedEnd[n - 1] ?? minAll;

  let lo = qLo;
  let hi = qHi;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi - lo < 1) {
    lo = Math.max(0, minAll - 0.5);
    hi = Math.max(lo + 1, maxAll + 0.5);
  }

  const binWidth = (hi - lo) / numBins;
  const counts = new Int32Array(numBins);

  for (let i = 0; i < n; i++) {
    const val = sortedEnd[i]!;
    let b = Math.floor((val - lo) / binWidth);
    if (b < 0) b = 0;
    else if (b >= numBins) b = numBins - 1;
    counts[b] = (counts[b] ?? 0) + 1;
  }

  const bins: PortfolioHistogramBin[] = [];
  for (let b = 0; b < numBins; b++) {
    const minUsd = round2(lo + b * binWidth);
    const maxUsd = round2(lo + (b + 1) * binWidth);
    const count = counts[b] ?? 0;
    const pct = round2((count / n) * 100);
    const midUsd = (minUsd + maxUsd) / 2;
    const meetsGoal = midUsd >= targetValueUsd;
    const isProfit = meetsGoal || midUsd >= totalContributedUsd;
    bins.push({
      minUsd,
      maxUsd: Math.max(minUsd, maxUsd),
      count,
      pct,
      meetsGoal,
      isProfit,
    });
  }
  return bins;
}

function evaluatePortfolioOnGrid(
  weights: Record<PortfolioAllocationKey, number>,
  grid: SleeveReturnGrid,
  params: {
    principalUsd: number;
    horizonDays: number;
    monthlyContributionUsd: number;
    totalContributedUsd: number;
    targetValueUsd: number;
    maxDrawdownTolerancePct: number;
    riskProfile: PortfolioRiskProfile;
    computeFanAndHistogram: boolean;
  }
): RawPortfolioSimOutput {
  const { paths, numSteps, schedule, rStable, rSol, rJlp, rLoop, loopLiquidated } = grid;
  const w0 = weights.stable_yield / 100;
  const w1 = weights.sol_staking / 100;
  const w2 = weights.jlp_fees / 100;
  const w3 = weights.sol_loop / 100;

  const endWealths = new Float64Array(paths);
  const maxDrawdowns = new Float64Array(paths);
  const annReturns = new Float64Array(paths);

  const fanIndices = schedule.fanStepIndices;
  const numFan = params.computeFanAndHistogram ? fanIndices.length : 0;
  const fanBuffers: Float64Array[] = [];
  const stepToFanPos = new Int16Array(numSteps).fill(-1);
  if (params.computeFanAndHistogram) {
    for (let k = 0; k < numFan; k++) {
      fanBuffers.push(new Float64Array(paths));
      stepToFanPos[fanIndices[k]!] = k;
    }
  }

  // Exact per-step contributions that sum to totalContributedUsd - principalUsd
  const stepContribs = new Float64Array(numSteps);
  const cumContribs = new Float64Array(numSteps);
  const totalDca = Math.max(0, params.totalContributedUsd - params.principalUsd);
  let runningContrib = params.principalUsd;
  let prevRoundedContrib = round2(params.principalUsd);
  for (let s = 0; s < numSteps; s++) {
    const stepC =
      s === numSteps - 1
        ? Math.max(0, params.totalContributedUsd - runningContrib)
        : totalDca * ((schedule.stepDays[s] ?? 0) / params.horizonDays);
    stepContribs[s] = stepC;
    runningContrib += stepC;
    const clampedRounded = Math.min(
      params.totalContributedUsd,
      Math.max(prevRoundedContrib, round2(runningContrib))
    );
    cumContribs[s] = clampedRounded;
    prevRoundedContrib = clampedRounded;
  }
  cumContribs[numSteps - 1] = params.totalContributedUsd;

  const avgInvestedCapital = Math.max(1, params.principalUsd + 0.5 * totalDca);
  const survivalFloorUsd = 0.75 * params.totalContributedUsd;

  let goalHits = 0;
  let profitHits = 0;
  let safeDdHits = 0;
  let cleanWinHits = 0;
  let survivalHits = 0;
  let sumEnd = 0;
  let sumDd = 0;

  for (let p = 0; p < paths; p++) {
    const rowOff = p * numSteps;
    let wealth = params.principalUsd;
    // Time-weighted unit NAV tracks true investment drawdown independent of DCA deposits
    let nav = 1.0;
    let peakNav = 1.0;
    let maxDdPct = 0;

    for (let s = 0; s < numSteps; s++) {
      const idx = rowOff + s;
      const portRet =
        w0 * rStable[idx]! + w1 * rSol[idx]! + w2 * rJlp[idx]! + w3 * rLoop[idx]!;
      const growth = Math.max(0.02, 1 + portRet);

      // Contribute half before step return and half after (clean midpoint DCA timing)
      const contrib = stepContribs[s]!;
      wealth = Math.max(0.01, (wealth + 0.5 * contrib) * growth + 0.5 * contrib);

      nav = Math.max(0.001, nav * growth);
      if (nav > peakNav) peakNav = nav;
      const ddPct = peakNav > 0 ? ((peakNav - nav) / peakNav) * 100 : 0;
      if (ddPct > maxDdPct) maxDdPct = ddPct;

      if (params.computeFanAndHistogram) {
        const fanPos = stepToFanPos[s]!;
        if (fanPos >= 0) {
          fanBuffers[fanPos]![p] = wealth;
        }
      }
    }

    const clampedDd = clamp(maxDdPct, 0, 99.9);
    endWealths[p] = wealth;
    maxDrawdowns[p] = clampedDd;
    sumEnd += wealth;
    sumDd += clampedDd;

    const hitGoal = wealth >= params.targetValueUsd;
    const safeDd = clampedDd <= params.maxDrawdownTolerancePct;
    if (hitGoal) goalHits += 1;
    if (wealth >= params.totalContributedUsd) profitHits += 1;
    if (safeDd) safeDdHits += 1;
    if (hitGoal && safeDd) cleanWinHits += 1;

    const severeLoopWipeout = w3 >= 0.4 && loopLiquidated[p] === 1 && clampedDd > 55;
    if (!severeLoopWipeout && wealth >= survivalFloorUsd) {
      survivalHits += 1;
    }

    const dietzRet = (wealth - params.totalContributedUsd) / avgInvestedCapital;
    const annRetPct = clamp(
      (Math.pow(Math.max(0.02, 1 + dietzRet), 365 / params.horizonDays) - 1) * 100,
      -99,
      500
    );
    annReturns[p] = annRetPct;
  }

  const sortedEnd = Float64Array.from(endWealths).sort();
  const sortedDd = Float64Array.from(maxDrawdowns).sort();

  const p05EndUsd = round2(quantileSorted(sortedEnd, 0.05));
  const p10EndUsd = Math.max(p05EndUsd, round2(quantileSorted(sortedEnd, 0.10)));
  const p25EndUsd = Math.max(p10EndUsd, round2(quantileSorted(sortedEnd, 0.25)));
  const p50EndUsd = Math.max(p25EndUsd, round2(quantileSorted(sortedEnd, 0.50)));
  const p75EndUsd = Math.max(p50EndUsd, round2(quantileSorted(sortedEnd, 0.75)));
  const p90EndUsd = Math.max(p75EndUsd, round2(quantileSorted(sortedEnd, 0.90)));
  const p95EndUsd = Math.max(p90EndUsd, round2(quantileSorted(sortedEnd, 0.95)));

  const medianEndUsd = p50EndUsd;
  const meanEndUsd = round2(sumEnd / paths);
  const medianProfitUsd = round2(medianEndUsd - params.totalContributedUsd);
  const medianReturnPct = round2((medianProfitUsd / Math.max(1, params.totalContributedUsd)) * 100);

  const cleanWinProbPct = round1(clamp((cleanWinHits / paths) * 100, 0, 100));
  const goalSuccessProbPct = round1(clamp((goalHits / paths) * 100, 0, 100));
  const profitProbPct = round1(clamp((profitHits / paths) * 100, 0, 100));
  const safeDrawdownProbPct = round1(clamp((safeDdHits / paths) * 100, 0, 100));
  const survivalProbPct = round1(clamp((survivalHits / paths) * 100, 0, 100));

  const expectedMaxDrawdownPct = round1(clamp(sumDd / paths, 0, 99.9));
  const p95MaxDrawdownPct = round1(
    clamp(Math.max(expectedMaxDrawdownPct, quantileSorted(sortedDd, 0.95)), 0, 99.9)
  );

  // Risk-adjusted ratios (Sharpe, Sortino, annualized CAGR)
  let sumAnn = 0;
  for (let p = 0; p < paths; p++) sumAnn += annReturns[p]!;
  const meanAnn = sumAnn / paths;
  let varAnn = 0;
  let downSq = 0;
  for (let p = 0; p < paths; p++) {
    const r = annReturns[p]!;
    const dMean = r - meanAnn;
    varAnn += dMean * dMean;
    const dRf = r - RISK_FREE_PCT;
    if (dRf < 0) downSq += dRf * dRf;
  }
  const stdAnn = Math.sqrt(varAnn / Math.max(1, paths - 1));
  const downDev = Math.sqrt(downSq / paths);
  const sharpeRatio = round2(
    stdAnn > 0.25 ? clamp((meanAnn - RISK_FREE_PCT) / stdAnn, -10, 10) : meanAnn > RISK_FREE_PCT ? 4.0 : 0
  );
  const sortinoRatio = round2(
    downDev > 0.25
      ? clamp((meanAnn - RISK_FREE_PCT) / downDev, -10, 12)
      : meanAnn > RISK_FREE_PCT
      ? 6.0
      : 0
  );

  const medianDietzRet = medianProfitUsd / avgInvestedCapital;
  const cagrPct = round2(
    clamp(
      (Math.pow(Math.max(0.02, 1 + medianDietzRet), 365 / params.horizonDays) - 1) * 100,
      -99.9,
      500
    )
  );

  const scoreObj = computeSuccessScore({
    riskProfile: params.riskProfile,
    goalSuccessProbPct,
    profitProbPct,
    safeDrawdownProbPct,
    survivalProbPct,
    sharpeRatio,
    medianReturnPct,
  });

  const metrics: PortfolioMetrics = {
    successScore: scoreObj.rounded,
    cleanWinProbPct,
    goalSuccessProbPct,
    profitProbPct,
    safeDrawdownProbPct,
    survivalProbPct,
    medianEndUsd,
    medianProfitUsd,
    medianReturnPct,
    p05EndUsd,
    p10EndUsd,
    p25EndUsd,
    p50EndUsd,
    p75EndUsd,
    p90EndUsd,
    p95EndUsd,
    meanEndUsd,
    expectedMaxDrawdownPct,
    p95MaxDrawdownPct,
    sharpeRatio,
    sortinoRatio,
    cagrPct,
  };

  let fanChart: PortfolioFanChartPoint[] = [];
  let histogram: PortfolioHistogramBin[] = [];

  if (params.computeFanAndHistogram) {
    const startVal = round2(params.principalUsd);
    fanChart = [
      {
        day: 0,
        label: 'Start',
        contributedUsd: startVal,
        p10: startVal,
        p25: startVal,
        p50: startVal,
        p75: startVal,
        p90: startVal,
      },
    ];

    for (let k = 0; k < numFan; k++) {
      const stepIdx = fanIndices[k]!;
      const day = schedule.cumDays[stepIdx]!;
      const isFinal = stepIdx === numSteps - 1;
      if (isFinal) {
        fanChart.push({
          day,
          label: formatStepLabel(day, params.horizonDays),
          contributedUsd: params.totalContributedUsd,
          p10: p10EndUsd,
          p25: p25EndUsd,
          p50: p50EndUsd,
          p75: p75EndUsd,
          p90: p90EndUsd,
        });
      } else {
        const sortedStep = fanBuffers[k]!.sort();
        const s10 = round2(quantileSorted(sortedStep, 0.10));
        const s25 = Math.max(s10, round2(quantileSorted(sortedStep, 0.25)));
        const s50 = Math.max(s25, round2(quantileSorted(sortedStep, 0.50)));
        const s75 = Math.max(s50, round2(quantileSorted(sortedStep, 0.75)));
        const s90 = Math.max(s75, round2(quantileSorted(sortedStep, 0.90)));
        fanChart.push({
          day,
          label: formatStepLabel(day, params.horizonDays),
          contributedUsd: cumContribs[stepIdx]!,
          p10: s10,
          p25: s25,
          p50: s50,
          p75: s75,
          p90: s90,
        });
      }
    }

    histogram = buildHistogram(sortedEnd, params.totalContributedUsd, params.targetValueUsd);
  }

  return {
    metrics,
    rawSuccessScore: scoreObj.raw,
    fanChart,
    histogram,
    endWealths,
    maxDrawdowns,
  };
}

// ---------------------------------------------------------------------------
// Best-Scenario Optimizer & Interactive Winning Levers
// ---------------------------------------------------------------------------

interface EvaluatedPortfolioBundle {
  spec: PortfolioPresetSpec;
  weights: Record<PortfolioAllocationKey, number>;
  mainSim: RawPortfolioSimOutput;
  breakdown: PortfolioScenarioBreakdownRow[];
}

function buildBestScenarioByGoal(
  bundles: EvaluatedPortfolioBundle[],
  cfg: ResolvedConfig
): PortfolioBestScenarioByGoal[] {
  const paths = cfg.paths;

  const pickWinner = (
    scoreFn: (b: EvaluatedPortfolioBundle) => { winRatePct: number; tieBreak: number }
  ) => {
    let best = bundles[0]!;
    let bestRes = scoreFn(best);
    for (let i = 1; i < bundles.length; i++) {
      const candidate = bundles[i]!;
      const res = scoreFn(candidate);
      if (
        res.winRatePct > bestRes.winRatePct + 0.05 ||
        (Math.abs(res.winRatePct - bestRes.winRatePct) <= 0.05 && res.tieBreak > bestRes.tieBreak)
      ) {
        best = candidate;
        bestRes = res;
      }
    }
    return { best, winRatePct: round1(clamp(bestRes.winRatePct, 0, 100)) };
  };

  // 1. Capital Preservation: finish profitable with temporary drop <= 8%
  const preservePick = pickWinner((b) => {
    let hits = 0;
    const ends = b.mainSim.endWealths;
    const dds = b.mainSim.maxDrawdowns;
    for (let p = 0; p < paths; p++) {
      if (ends[p]! >= cfg.totalContributedUsd && dds[p]! <= 8.0) hits += 1;
    }
    return {
      winRatePct: (hits / paths) * 100,
      tieBreak: -b.mainSim.metrics.p95MaxDrawdownPct,
    };
  });

  // 2. Steady Income: earn >= +10% on starting capital while keeping dips <= max(15%, tolerance)
  const incomeTargetUsd = cfg.totalContributedUsd + cfg.principalUsd * 0.10;
  const incomeMaxDd = Math.max(15, cfg.maxDrawdownTolerancePct);
  const incomePick = pickWinner((b) => {
    let hits = 0;
    const ends = b.mainSim.endWealths;
    const dds = b.mainSim.maxDrawdowns;
    for (let p = 0; p < paths; p++) {
      if (ends[p]! >= incomeTargetUsd && dds[p]! <= incomeMaxDd) hits += 1;
    }
    return {
      winRatePct: (hits / paths) * 100,
      tieBreak: b.mainSim.metrics.sharpeRatio * 10 + b.mainSim.metrics.profitProbPct,
    };
  });

  // 3. Balanced Growth: hit the user's own target return while staying inside drawdown comfort
  const balancedPick = pickWinner((b) => {
    let hits = 0;
    const ends = b.mainSim.endWealths;
    const dds = b.mainSim.maxDrawdowns;
    for (let p = 0; p < paths; p++) {
      if (ends[p]! >= cfg.targetValueUsd && dds[p]! <= cfg.maxDrawdownTolerancePct) hits += 1;
    }
    return {
      winRatePct: (hits / paths) * 100,
      tieBreak: b.mainSim.rawSuccessScore,
    };
  });

  // 4. High-Upside Target: hit stretch upside milestone (at least +40% or 1.4x user target)
  const stretchPct = Math.min(200, Math.max(40, Math.round(cfg.targetReturnPct * 1.4)));
  const stretchTargetUsd = cfg.totalContributedUsd + cfg.principalUsd * (stretchPct / 100);
  const upsidePick = pickWinner((b) => {
    let hits = 0;
    const ends = b.mainSim.endWealths;
    for (let p = 0; p < paths; p++) {
      if (ends[p]! >= stretchTargetUsd) hits += 1;
    }
    return {
      winRatePct: (hits / paths) * 100,
      tieBreak: b.mainSim.metrics.p90EndUsd,
    };
  });

  return [
    {
      goalLabel: 'Capital Preservation',
      bestPortfolioId: preservePick.best.spec.id,
      bestPortfolioName: preservePick.best.spec.name,
      winRatePct: preservePick.winRatePct,
      medianEndUsd: preservePick.best.mainSim.metrics.medianEndUsd,
      summary: `Finishes ahead with temporary dips under 8% in ${preservePick.winRatePct}% of runs.`,
    },
    {
      goalLabel: 'Steady Income',
      bestPortfolioId: incomePick.best.spec.id,
      bestPortfolioName: incomePick.best.spec.name,
      winRatePct: incomePick.winRatePct,
      medianEndUsd: incomePick.best.mainSim.metrics.medianEndUsd,
      summary: `Clears +10% growth while staying within the ${incomeMaxDd}% dip cap in ${incomePick.winRatePct}% of runs.`,
    },
    {
      goalLabel: 'Balanced Growth',
      bestPortfolioId: balancedPick.best.spec.id,
      bestPortfolioName: balancedPick.best.spec.name,
      winRatePct: balancedPick.winRatePct,
      medianEndUsd: balancedPick.best.mainSim.metrics.medianEndUsd,
      summary: `Hits your +${cfg.targetReturnPct}% target inside your ${cfg.maxDrawdownTolerancePct}% dip limit in ${balancedPick.winRatePct}% of runs.`,
    },
    {
      goalLabel: 'High-Upside Target',
      bestPortfolioId: upsidePick.best.spec.id,
      bestPortfolioName: upsidePick.best.spec.name,
      winRatePct: upsidePick.winRatePct,
      medianEndUsd: upsidePick.best.mainSim.metrics.medianEndUsd,
      summary: `Reaches a +${stretchPct}% stretch goal in ${upsidePick.winRatePct}% of runs (top-10% upside ${formatUsdShort(upsidePick.best.mainSim.metrics.p90EndUsd)}).`,
    },
  ];
}

function evaluateBestGoalProbOnGrid(
  specsWithWeights: Array<{
    spec: PortfolioPresetSpec;
    weights: Record<PortfolioAllocationKey, number>;
  }>,
  grid: SleeveReturnGrid,
  cfg: ResolvedConfig
): {
  bestPortfolioId: PortfolioArchetypeId;
  bestPortfolioName: string;
  goalSuccessProbPct: number;
  safeDrawdownProbPct: number;
  medianEndUsd: number;
  successScore: number;
} {
  let best = {
    bestPortfolioId: specsWithWeights[0]!.spec.id,
    bestPortfolioName: specsWithWeights[0]!.spec.name,
    goalSuccessProbPct: 0,
    safeDrawdownProbPct: 0,
    medianEndUsd: 0,
    successScore: -1,
    rawScore: -1,
  };

  for (const item of specsWithWeights) {
    const res = evaluatePortfolioOnGrid(item.weights, grid, {
      principalUsd: cfg.principalUsd,
      horizonDays: cfg.horizonDays,
      monthlyContributionUsd: cfg.monthlyContributionUsd,
      totalContributedUsd: cfg.totalContributedUsd,
      targetValueUsd: cfg.targetValueUsd,
      maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
      riskProfile: cfg.riskProfile,
      computeFanAndHistogram: false,
    });
    if (
      res.rawSuccessScore > best.rawScore + 1e-6 ||
      (Math.abs(res.rawSuccessScore - best.rawScore) <= 1e-6 &&
        res.metrics.goalSuccessProbPct > best.goalSuccessProbPct)
    ) {
      best = {
        bestPortfolioId: item.spec.id,
        bestPortfolioName: item.spec.name,
        goalSuccessProbPct: res.metrics.goalSuccessProbPct,
        safeDrawdownProbPct: res.metrics.safeDrawdownProbPct,
        medianEndUsd: res.metrics.medianEndUsd,
        successScore: res.metrics.successScore,
        rawScore: res.rawSuccessScore,
      };
    }
  }
  return best;
}

function buildWinningLevers(
  cfg: ResolvedConfig,
  mainGrid: SleeveReturnGrid,
  specsWithWeights: Array<{
    spec: PortfolioPresetSpec;
    weights: Record<PortfolioAllocationKey, number>;
  }>,
  baseBest: PortfolioEvaluation
): PortfolioWinningLever[] {
  const baseProb = baseBest.metrics.goalSuccessProbPct;
  const candidates: Array<PortfolioWinningLever & { priority: number }> = [];

  const roundStep50 = (val: number) => Math.max(50, Math.round(val / 50) * 50);

  // Lever 1: Extend time horizon (uses exact new schedule + same seed)
  if (cfg.horizonDays < 1095) {
    const nextHorizon =
      cfg.horizonDays < 180
        ? 365
        : cfg.horizonDays < 365
        ? 365
        : cfg.horizonDays < 730
        ? 730
        : 1095;
    if (nextHorizon > cfg.horizonDays) {
      const patchedCfg = normalizePortfolioMonteCarloInput({
        principalUsd: cfg.principalUsd,
        horizonDays: nextHorizon,
        targetReturnPct: cfg.targetReturnPct,
        maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
        monthlyContributionUsd: cfg.monthlyContributionUsd,
        riskProfile: cfg.riskProfile,
        regimeFocus: cfg.regimeFocus,
        paths: cfg.paths,
        seed: cfg.seed,
        customWeights: cfg.customWeights,
        marketYields: cfg.yields,
      });
      const nextSchedule = buildSimSchedule(nextHorizon);
      const nextGrid = generateSleeveReturnGrid(
        patchedCfg.regimeFocus,
        patchedCfg.paths,
        nextSchedule,
        patchedCfg.yields,
        patchedCfg.seed
      );
      const sim = evaluateBestGoalProbOnGrid(specsWithWeights, nextGrid, patchedCfg);
      const delta = round1(sim.goalSuccessProbPct - baseProb);
      candidates.push({
        id: 'extend_horizon',
        title: `Give your plan ${formatHorizonHuman(nextHorizon)} instead of ${formatHorizonHuman(cfg.horizonDays)}`,
        impactSummary:
          delta > 0
            ? `Boosts your odds of hitting your goal by +${delta}% (to ${sim.goalSuccessProbPct}%) with a typical balance of ${formatUsdShort(sim.medianEndUsd)}.`
            : `Grows your typical ending balance to ${formatUsdShort(sim.medianEndUsd)} by giving yields more time to compound.`,
        deltaGoalSuccessProbPct: delta,
        patch: { horizonDays: nextHorizon },
        priority: delta > 0 ? 100 + delta : 10,
      });
    }
  }

  // Lever 2: Increase monthly contribution (DCA) — reuses mainGrid instantaneously!
  if (cfg.monthlyContributionUsd < 50_000) {
    const addAmount =
      cfg.monthlyContributionUsd === 0
        ? Math.min(2_500, roundStep50(Math.max(250, cfg.principalUsd * 0.02)))
        : Math.min(5_000, roundStep50(Math.max(250, cfg.monthlyContributionUsd * 0.5)));
    const nextMonthly = round2(Math.min(MAX_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD, cfg.monthlyContributionUsd + addAmount));
    const patchedCfg = normalizePortfolioMonteCarloInput({
      principalUsd: cfg.principalUsd,
      horizonDays: cfg.horizonDays,
      targetReturnPct: cfg.targetReturnPct,
      maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
      monthlyContributionUsd: nextMonthly,
      riskProfile: cfg.riskProfile,
      regimeFocus: cfg.regimeFocus,
      paths: cfg.paths,
      seed: cfg.seed,
      customWeights: cfg.customWeights,
      marketYields: cfg.yields,
    });
    const sim = evaluateBestGoalProbOnGrid(specsWithWeights, mainGrid, patchedCfg);
    const delta = round1(sim.goalSuccessProbPct - baseProb);
    candidates.push({
      id: 'boost_monthly_dca',
      title:
        cfg.monthlyContributionUsd === 0
          ? `Add ${formatUsdShort(nextMonthly)}/month automatically`
          : `Boost monthly additions by +${formatUsdShort(addAmount)} (to ${formatUsdShort(nextMonthly)}/mo)`,
      impactSummary:
        delta > 0
          ? `Raises goal odds by +${delta}% (to ${sim.goalSuccessProbPct}%) and lifts typical ending value to ${formatUsdShort(sim.medianEndUsd)}.`
          : `Lifts your typical ending value to ${formatUsdShort(sim.medianEndUsd)} through steady dollar-cost averaging.`,
      deltaGoalSuccessProbPct: delta,
      patch: { monthlyContributionUsd: nextMonthly },
      priority: delta > 0 ? 90 + delta : 15,
    });
  }

  // Lever 3: Set a more achievable return milestone (if target is ambitious)
  if (cfg.targetReturnPct >= 14) {
    const nextTarget = Math.max(8, Math.round(cfg.targetReturnPct * 0.72));
    if (nextTarget < cfg.targetReturnPct) {
      const patchedCfg = normalizePortfolioMonteCarloInput({
        principalUsd: cfg.principalUsd,
        horizonDays: cfg.horizonDays,
        targetReturnPct: nextTarget,
        maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
        monthlyContributionUsd: cfg.monthlyContributionUsd,
        riskProfile: cfg.riskProfile,
        regimeFocus: cfg.regimeFocus,
        paths: cfg.paths,
        seed: cfg.seed,
        customWeights: cfg.customWeights,
        marketYields: cfg.yields,
      });
      const sim = evaluateBestGoalProbOnGrid(specsWithWeights, mainGrid, patchedCfg);
      const delta = round1(sim.goalSuccessProbPct - baseProb);
      candidates.push({
        id: 'realistic_target',
        title: `Aim for a +${nextTarget}% milestone instead of +${cfg.targetReturnPct}%`,
        impactSummary:
          delta > 0
            ? `Jumps your odds of success by +${delta}% (to ${sim.goalSuccessProbPct}%) without taking extra downside risk.`
            : `Creates a steadier target path with ${sim.goalSuccessProbPct}% goal odds.`,
        deltaGoalSuccessProbPct: delta,
        patch: { targetReturnPct: nextTarget },
        priority: delta > 0 ? 85 + delta : 8,
      });
    }
  }

  // Lever 4: Switch strategy focus / dial down leverage or unlock stronger yield sleeve
  const targetRiskProfile: PortfolioRiskProfile | null =
    cfg.regimeFocus === 'stress' || cfg.regimeFocus === 'bear'
      ? cfg.riskProfile !== 'preserve'
        ? 'preserve'
        : null
      : cfg.riskProfile === 'preserve'
      ? 'balanced'
      : cfg.riskProfile === 'balanced' && baseProb < 78
      ? 'growth'
      : cfg.riskProfile === 'aggressive' && baseBest.metrics.safeDrawdownProbPct < 60
      ? 'balanced'
      : null;

  if (targetRiskProfile) {
    const patchedCfg = normalizePortfolioMonteCarloInput({
      principalUsd: cfg.principalUsd,
      horizonDays: cfg.horizonDays,
      targetReturnPct: cfg.targetReturnPct,
      maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
      monthlyContributionUsd: cfg.monthlyContributionUsd,
      riskProfile: targetRiskProfile,
      regimeFocus: cfg.regimeFocus,
      paths: cfg.paths,
      seed: cfg.seed,
      customWeights: cfg.customWeights,
      marketYields: cfg.yields,
    });
    const sim = evaluateBestGoalProbOnGrid(specsWithWeights, mainGrid, patchedCfg);
    const delta = round1(sim.goalSuccessProbPct - baseProb);
    const isDefensiveShift = targetRiskProfile === 'preserve' || targetRiskProfile === 'balanced';
    const title =
      targetRiskProfile === 'preserve'
        ? `Switch to ${sim.bestPortfolioName} for downside safety`
        : targetRiskProfile === 'growth'
        ? `Shift to a Growth focus (${sim.bestPortfolioName})`
        : `Switch to a Balanced mix (${sim.bestPortfolioName})`;
    const impactSummary =
      delta > 0
        ? `Improves goal odds by +${delta}% (to ${sim.goalSuccessProbPct}%) with ${sim.bestPortfolioName}.`
        : isDefensiveShift
        ? `Lifts drawdown safety to ${sim.safeDrawdownProbPct}% by reducing crypto and leverage swings.`
        : `Aligns your portfolio pick with ${sim.bestPortfolioName} (${sim.goalSuccessProbPct}% goal odds).`;
    candidates.push({
      id: 'switch_strategy_focus',
      title,
      impactSummary,
      deltaGoalSuccessProbPct: delta,
      patch: { riskProfile: targetRiskProfile },
      priority: delta > 0 ? 88 + delta : isDefensiveShift ? 55 : 20,
    });
  }

  // Lever 5: Widen temporary drawdown comfort (if tight)
  if (cfg.maxDrawdownTolerancePct <= 20) {
    const nextDd = Math.min(35, Math.round(cfg.maxDrawdownTolerancePct + 10));
    const patchedCfg = normalizePortfolioMonteCarloInput({
      principalUsd: cfg.principalUsd,
      horizonDays: cfg.horizonDays,
      targetReturnPct: cfg.targetReturnPct,
      maxDrawdownTolerancePct: nextDd,
      monthlyContributionUsd: cfg.monthlyContributionUsd,
      riskProfile: cfg.riskProfile,
      regimeFocus: cfg.regimeFocus,
      paths: cfg.paths,
      seed: cfg.seed,
      customWeights: cfg.customWeights,
      marketYields: cfg.yields,
    });
    const sim = evaluateBestGoalProbOnGrid(specsWithWeights, mainGrid, patchedCfg);
    const delta = round1(sim.goalSuccessProbPct - baseProb);
    const ddGain = round1(sim.safeDrawdownProbPct - baseBest.metrics.safeDrawdownProbPct);
    candidates.push({
      id: 'widen_drawdown_comfort',
      title: `Allow temporary dips up to ${nextDd}%`,
      impactSummary:
        delta > 0
          ? `Unlocks ${sim.bestPortfolioName} and lifts goal odds by +${delta}% (to ${sim.goalSuccessProbPct}%).`
          : `Raises comfort-zone success to ${sim.safeDrawdownProbPct}% (+${Math.max(0, ddGain)}%) so short dips don't knock you off plan.`,
      deltaGoalSuccessProbPct: delta,
      patch: { maxDrawdownTolerancePct: nextDd },
      priority: delta > 0 ? 84 + delta : 30 + Math.max(0, ddGain) * 0.2,
    });
  }

  // Fallback lever if extreme boundary inputs skipped all standard levers
  if (candidates.length === 0) {
    const fallbackProfile: PortfolioRiskProfile =
      cfg.riskProfile === 'preserve' ? 'balanced' : 'preserve';
    const patchedCfg = normalizePortfolioMonteCarloInput({
      principalUsd: cfg.principalUsd,
      horizonDays: cfg.horizonDays,
      targetReturnPct: cfg.targetReturnPct,
      maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
      monthlyContributionUsd: cfg.monthlyContributionUsd,
      riskProfile: fallbackProfile,
      regimeFocus: cfg.regimeFocus,
      paths: cfg.paths,
      seed: cfg.seed,
      customWeights: cfg.customWeights,
      marketYields: cfg.yields,
    });
    const sim = evaluateBestGoalProbOnGrid(specsWithWeights, mainGrid, patchedCfg);
    const delta = round1(sim.goalSuccessProbPct - baseProb);
    candidates.push({
      id: 'compare_risk_profile',
      title:
        fallbackProfile === 'preserve'
          ? 'Compare a Capital-Protection Focus'
          : 'Compare a Balanced Growth Focus',
      impactSummary: `Evaluates ${sim.bestPortfolioName} (${sim.goalSuccessProbPct}% goal odds, ${sim.safeDrawdownProbPct}% drawdown comfort).`,
      deltaGoalSuccessProbPct: delta,
      patch: { riskProfile: fallbackProfile },
      priority: 1,
    });
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates.slice(0, 4).map(({ priority: _p, ...lever }) => lever);
}

// ---------------------------------------------------------------------------
// Plain-English Winner Summary Builder
// ---------------------------------------------------------------------------

function buildBestRecommendation(
  winner: PortfolioEvaluation,
  cfg: ResolvedConfig
): PortfolioBestRecommendation {
  const m = winner.metrics;

  // Identify best and toughest market regimes from scenarioBreakdown
  let bestRow = winner.scenarioBreakdown[0]!;
  let toughestRow = winner.scenarioBreakdown[0]!;
  for (const row of winner.scenarioBreakdown) {
    if (
      row.goalSuccessProbPct > bestRow.goalSuccessProbPct ||
      (row.goalSuccessProbPct === bestRow.goalSuccessProbPct &&
        row.medianReturnPct > bestRow.medianReturnPct)
    ) {
      bestRow = row;
    }
    if (
      row.medianReturnPct < toughestRow.medianReturnPct ||
      (row.medianReturnPct === toughestRow.medianReturnPct &&
        row.p95MaxDrawdownPct > toughestRow.p95MaxDrawdownPct)
    ) {
      toughestRow = row;
    }
  }

  const regimeText = REGIME_LABEL_MAP[cfg.regimeFocus];
  const regimeArticle = /^[AEIOU]/i.test(regimeText) ? 'an' : 'a';
  const toughestArticle = /^[AEIOU]/i.test(toughestRow.regimeLabel) ? 'an' : 'a';
  const headline =
    m.goalSuccessProbPct >= 65
      ? `${winner.name} gives you a strong ${m.goalSuccessProbPct}% chance to reach your +${cfg.targetReturnPct}% goal in ${regimeArticle} ${regimeText} market.`
      : m.profitProbPct >= 75
      ? `${winner.name} offers the best balance for your goal (${m.goalSuccessProbPct}% goal odds, ${m.profitProbPct}% chance to finish ahead).`
      : `${winner.name} holds up best under ${regimeText} conditions, protecting your downside while targeting ${formatUsdShort(m.medianEndUsd)}.`;

  const whyItWins: string[] = [
    `Reaches your ${formatUsdShort(cfg.targetValueUsd)} goal in ${m.goalSuccessProbPct}% of ${cfg.paths.toLocaleString('en-US')} simulated runs, with a typical ending balance of ${formatUsdShort(m.medianEndUsd)}.`,
    `Stays inside your ${cfg.maxDrawdownTolerancePct}% temporary-drop limit in ${m.safeDrawdownProbPct}% of runs (typical dip: ${m.expectedMaxDrawdownPct}%).`,
    `Finishes profitably in ${m.profitProbPct}% of scenarios, with strong-market upside up to ${formatUsdShort(m.p90EndUsd)} and a conservative floor of ${formatUsdShort(m.p10EndUsd)}.`,
  ];

  const mainRisk =
    winner.id === 'safe_vaults'
      ? `Yields can drift lower in quiet markets, and hitting aggressive growth goals (+${cfg.targetReturnPct}%) may require more time or extra monthly additions.`
      : `In ${toughestArticle} ${toughestRow.regimeLabel} market, worst-case dips can reach ${toughestRow.p95MaxDrawdownPct}% (conservative ending floor: ${formatUsdShort(m.p10EndUsd)}).`;

  return {
    portfolioId: winner.id,
    portfolioName: winner.name,
    headline,
    whyItWins,
    mainRisk,
    successScore: m.successScore,
    goalSuccessProbPct: m.goalSuccessProbPct,
    profitProbPct: m.profitProbPct,
    safeDrawdownProbPct: m.safeDrawdownProbPct,
    survivalProbPct: m.survivalProbPct,
    medianEndUsd: m.medianEndUsd,
    medianProfitUsd: m.medianProfitUsd,
    conservativeEndUsd: m.p10EndUsd,
    optimisticEndUsd: m.p90EndUsd,
    bestRegime: bestRow.regimeLabel,
    toughestRegime: toughestRow.regimeLabel,
  };
}

function buildCurrentWalletComparison(
  walletWeights: Record<PortfolioAllocationKey, number>,
  mainGrid: SleeveReturnGrid,
  cfg: ResolvedConfig,
  winner: PortfolioEvaluation
): PortfolioCurrentWalletComparison {
  const walletSim = evaluatePortfolioOnGrid(walletWeights, mainGrid, {
    principalUsd: cfg.principalUsd,
    horizonDays: cfg.horizonDays,
    monthlyContributionUsd: cfg.monthlyContributionUsd,
    totalContributedUsd: cfg.totalContributedUsd,
    targetValueUsd: cfg.targetValueUsd,
    maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
    riskProfile: cfg.riskProfile,
    computeFanAndHistogram: false,
  });

  const wm = walletSim.metrics;
  const rm = winner.metrics;

  // Standard benchmark delta convention (currentWallet - recommended):
  // negative deltaGoalSuccess/deltaCleanWin/deltaMedianEnd means Recommended outperforms your current wallet;
  // positive deltaMaxDrawdownPct means your current wallet has deeper typical dips than Recommended.
  const deltaGoalSuccessProbPct = round1(wm.goalSuccessProbPct - rm.goalSuccessProbPct);
  const deltaCleanWinProbPct = round1(wm.cleanWinProbPct - rm.cleanWinProbPct);
  const deltaMedianEndUsd = round2(wm.medianEndUsd - rm.medianEndUsd);
  const deltaMaxDrawdownPct = round1(wm.expectedMaxDrawdownPct - rm.expectedMaxDrawdownPct);

  let headline: string;
  if (deltaCleanWinProbPct < -0.5 || deltaGoalSuccessProbPct < -0.5) {
    const cleanLift = round1(Math.max(0, -deltaCleanWinProbPct));
    const goalLift = round1(Math.max(0, -deltaGoalSuccessProbPct));
    const ddCut = round1(Math.max(0, deltaMaxDrawdownPct));
    headline =
      cleanLift > 0
        ? `Switching from your current wallet to ${winner.name} lifts clean-win odds by +${cleanLift}% (${wm.cleanWinProbPct}% → ${rm.cleanWinProbPct}%)${ddCut >= 0.5 ? ` and trims typical dips by ${ddCut}%` : ''}.`
        : `Switching from your current wallet to ${winner.name} lifts goal odds by +${goalLift}% (${wm.goalSuccessProbPct}% → ${rm.goalSuccessProbPct}%)${ddCut >= 0.5 ? ` with ${ddCut}% smaller typical dips` : ''}.`;
  } else if (deltaCleanWinProbPct > 0.5 || deltaGoalSuccessProbPct > 0.5) {
    const leadMetric = deltaCleanWinProbPct > 0.5 ? 'clean-win' : 'goal';
    const leadVal = round1(deltaCleanWinProbPct > 0.5 ? deltaCleanWinProbPct : deltaGoalSuccessProbPct);
    headline = `Your current wallet leads ${winner.name} by +${leadVal}% on ${leadMetric} odds${deltaMaxDrawdownPct > 1 ? `, with +${deltaMaxDrawdownPct}% deeper typical dips` : ' with comparable downside risk'}.`;
  } else {
    headline = `Your current wallet is closely aligned with ${winner.name} (${wm.cleanWinProbPct}% vs ${rm.cleanWinProbPct}% clean-win odds, typical balance ${formatUsdShort(wm.medianEndUsd)}).`;
  }

  return {
    weights: walletWeights,
    metrics: wm,
    vsRecommended: {
      deltaGoalSuccessProbPct,
      deltaCleanWinProbPct,
      deltaMedianEndUsd,
      deltaMaxDrawdownPct,
      headline,
    },
  };
}

// ---------------------------------------------------------------------------
// Public Pure Synchronous Engine
// ---------------------------------------------------------------------------

function runPortfolioMonteCarloInternal(
  input?: PortfolioMonteCarloInput,
  precomputedMainGrid?: SleeveReturnGrid,
  liveRatesSummary?: PortfolioLiveRatesSummary
): PortfolioMonteCarloResponse {
  const t0 = performance.now();
  const cfg = normalizePortfolioMonteCarloInput(input);
  const schedule = buildSimSchedule(cfg.horizonDays);

  // Build the 6 portfolio specs with normalized custom weights
  const specsWithWeights = PORTFOLIO_PRESET_SPECS.map((spec) => {
    if (!spec.isCustom) {
      return { spec, weights: spec.weights };
    }
    const customSpec: PortfolioPresetSpec = {
      ...spec,
      riskLevel: classifyCustomRiskLevel(cfg.customWeights),
      weights: cfg.customWeights,
    };
    return { spec: customSpec, weights: cfg.customWeights };
  });

  // 1. Generate (or reuse CRN) shared correlated sleeve return grid for the focused regime at full `cfg.paths`
  const mainGrid =
    precomputedMainGrid &&
    precomputedMainGrid.regime === cfg.regimeFocus &&
    precomputedMainGrid.paths === cfg.paths &&
    precomputedMainGrid.numSteps === schedule.numSteps
      ? precomputedMainGrid
      : generateSleeveReturnGrid(
          cfg.regimeFocus,
          cfg.paths,
          schedule,
          cfg.yields,
          cfg.seed
        );

  // 2. Generate grids for the other 4 regimes (full paths up to 1,200; capped at 1,000 for huge runs to stay sub-150ms)
  const breakdownPaths = cfg.paths <= 1_200 ? cfg.paths : 1_000;
  const gridByRegime = new Map<PortfolioRegimeId, SleeveReturnGrid>();
  gridByRegime.set(cfg.regimeFocus, mainGrid);
  for (const reg of PORTFOLIO_REGIMES) {
    if (reg.id === cfg.regimeFocus) continue;
    gridByRegime.set(
      reg.id,
      generateSleeveReturnGrid(reg.id, breakdownPaths, schedule, cfg.yields, cfg.seed)
    );
  }

  // 3. Evaluate all 6 portfolios on the focused regime + all 5 regimes for scenarioBreakdown
  const bundles: EvaluatedPortfolioBundle[] = specsWithWeights.map(({ spec, weights }) => {
    const mainSim = evaluatePortfolioOnGrid(weights, mainGrid, {
      principalUsd: cfg.principalUsd,
      horizonDays: cfg.horizonDays,
      monthlyContributionUsd: cfg.monthlyContributionUsd,
      totalContributedUsd: cfg.totalContributedUsd,
      targetValueUsd: cfg.targetValueUsd,
      maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
      riskProfile: cfg.riskProfile,
      computeFanAndHistogram: true,
    });

    const breakdown: PortfolioScenarioBreakdownRow[] = PORTFOLIO_REGIMES.map((reg) => {
      if (reg.id === cfg.regimeFocus) {
        return {
          regimeId: reg.id,
          regimeLabel: reg.label,
          goalSuccessProbPct: mainSim.metrics.goalSuccessProbPct,
          profitProbPct: mainSim.metrics.profitProbPct,
          safeDrawdownProbPct: mainSim.metrics.safeDrawdownProbPct,
          medianEndUsd: mainSim.metrics.medianEndUsd,
          medianReturnPct: mainSim.metrics.medianReturnPct,
          p95MaxDrawdownPct: mainSim.metrics.p95MaxDrawdownPct,
        };
      }
      const regGrid = gridByRegime.get(reg.id)!;
      const regSim = evaluatePortfolioOnGrid(weights, regGrid, {
        principalUsd: cfg.principalUsd,
        horizonDays: cfg.horizonDays,
        monthlyContributionUsd: cfg.monthlyContributionUsd,
        totalContributedUsd: cfg.totalContributedUsd,
        targetValueUsd: cfg.targetValueUsd,
        maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
        riskProfile: cfg.riskProfile,
        computeFanAndHistogram: false,
      });
      return {
        regimeId: reg.id,
        regimeLabel: reg.label,
        goalSuccessProbPct: regSim.metrics.goalSuccessProbPct,
        profitProbPct: regSim.metrics.profitProbPct,
        safeDrawdownProbPct: regSim.metrics.safeDrawdownProbPct,
        medianEndUsd: regSim.metrics.medianEndUsd,
        medianReturnPct: regSim.metrics.medianReturnPct,
        p95MaxDrawdownPct: regSim.metrics.p95MaxDrawdownPct,
      };
    });

    return { spec, weights, mainSim, breakdown };
  });

  // 4. Rank portfolios by successScore descending (strict deterministic tie-breaking)
  bundles.sort((a, b) => {
    if (b.mainSim.metrics.successScore !== a.mainSim.metrics.successScore) {
      return b.mainSim.metrics.successScore - a.mainSim.metrics.successScore;
    }
    if (Math.abs(b.mainSim.rawSuccessScore - a.mainSim.rawSuccessScore) > 1e-9) {
      return b.mainSim.rawSuccessScore - a.mainSim.rawSuccessScore;
    }
    if (b.mainSim.metrics.goalSuccessProbPct !== a.mainSim.metrics.goalSuccessProbPct) {
      return b.mainSim.metrics.goalSuccessProbPct - a.mainSim.metrics.goalSuccessProbPct;
    }
    if (b.mainSim.metrics.safeDrawdownProbPct !== a.mainSim.metrics.safeDrawdownProbPct) {
      return b.mainSim.metrics.safeDrawdownProbPct - a.mainSim.metrics.safeDrawdownProbPct;
    }
    return b.mainSim.metrics.medianEndUsd - a.mainSim.metrics.medianEndUsd;
  });

  const winnerId = bundles[0]!.spec.id;

  const portfolios: PortfolioEvaluation[] = bundles.map((b) => ({
    id: b.spec.id,
    name: b.spec.name,
    tagline: b.spec.tagline,
    riskLevel: b.spec.riskLevel,
    isRecommended: b.spec.id === winnerId,
    isCustom: b.spec.isCustom,
    allocations: buildAllocationsArray(b.weights, cfg.yields),
    metrics: b.mainSim.metrics,
    fanChart: b.mainSim.fanChart,
    histogram: b.mainSim.histogram,
    plainEnglish: {
      bestFor: b.spec.bestFor,
      watchOut: b.spec.watchOut,
    },
    scenarioBreakdown: b.breakdown,
  }));

  const winnerPortfolio = portfolios[0]!;
  const bestRecommendation = buildBestRecommendation(winnerPortfolio, cfg);
  const bestScenarioByGoal = buildBestScenarioByGoal(bundles, cfg);
  const winningLevers = buildWinningLevers(cfg, mainGrid, specsWithWeights, winnerPortfolio);

  const currentWalletComparison = cfg.currentWalletWeights
    ? buildCurrentWalletComparison(cfg.currentWalletWeights, mainGrid, cfg, winnerPortfolio)
    : undefined;

  const totalSimulatedPaths =
    cfg.paths * portfolios.length +
    breakdownPaths * portfolios.length * (PORTFOLIO_REGIMES.length - 1);

  const computeMs = round2(Math.max(0.1, performance.now() - t0));

  const resolvedLiveRatesSummary: PortfolioLiveRatesSummary = liveRatesSummary ?? {
    source: cfg.dataSource,
    fetchedAt: null,
    ratesCount: 0,
    note: 'Using deterministic calibrated Solana DeFi baseline rates.',
  };

  const response: PortfolioMonteCarloResponse = {
    ok: true,
    version: PORTFOLIO_MONTE_CARLO_VERSION,
    generatedAt: new Date().toISOString(),
    seed: cfg.seed,
    pathsPerPortfolio: cfg.paths,
    totalSimulatedPaths,
    computeMs,
    dataSource: cfg.dataSource,
    liveRatesSummary: resolvedLiveRatesSummary,
    inputs: {
      principalUsd: cfg.principalUsd,
      horizonDays: cfg.horizonDays,
      targetReturnPct: cfg.targetReturnPct,
      targetValueUsd: cfg.targetValueUsd,
      totalContributedUsd: cfg.totalContributedUsd,
      maxDrawdownTolerancePct: cfg.maxDrawdownTolerancePct,
      monthlyContributionUsd: cfg.monthlyContributionUsd,
      riskProfile: cfg.riskProfile,
      regimeFocus: cfg.regimeFocus,
    },
    bestRecommendation,
    portfolios,
    regimes: PORTFOLIO_REGIMES.map((r) => ({ ...r })),
    winningLevers,
    bestScenarioByGoal,
  };

  if (currentWalletComparison) {
    response.currentWalletComparison = currentWalletComparison;
  }

  return response;
}

/**
 * Deterministic, fast, multi-asset Portfolio Monte Carlo Scenario Engine.
 * Runs correlated fat-tailed Student-t(5) + GARCH(1,1) + regime-switching simulations
 * across 6 portfolios and 5 market regimes, ranks the winning strategy, and computes
 * best-by-goal picks and interactive simulated "what-if" levers.
 */
export function runPortfolioMonteCarlo(
  input?: PortfolioMonteCarloInput
): PortfolioMonteCarloResponse {
  return runPortfolioMonteCarloInternal(input);
}

// ---------------------------------------------------------------------------
// Reverse Monte Carlo Goal Optimizer (Common Random Numbers + Coarse-to-Fine)
// ---------------------------------------------------------------------------

interface CandidateObjectiveEval {
  key: string;
  weights: Record<PortfolioAllocationKey, number>;
  cleanWinProbPct: number;
  cleanWinRate: number;
  goalSuccessProbPct: number;
  safeDrawdownProbPct: number;
  survivalProbPct: number;
  sharpeRatio: number;
  meanEndUsd: number;
  tieBreakScore: number;
}

function weightTupleKey(w: Record<PortfolioAllocationKey, number>): string {
  return `${w.stable_yield}|${w.sol_staking}|${w.jlp_fees}|${w.sol_loop}`;
}

function compareCandidateObjectiveDesc(
  a: CandidateObjectiveEval,
  b: CandidateObjectiveEval
): number {
  if (a.cleanWinProbPct !== b.cleanWinProbPct) {
    return b.cleanWinProbPct - a.cleanWinProbPct;
  }
  if (Math.abs(a.cleanWinRate - b.cleanWinRate) > 1e-9) {
    return b.cleanWinRate - a.cleanWinRate;
  }
  if (Math.abs(a.tieBreakScore - b.tieBreakScore) > 1e-6) {
    return b.tieBreakScore - a.tieBreakScore;
  }
  if (a.goalSuccessProbPct !== b.goalSuccessProbPct) {
    return b.goalSuccessProbPct - a.goalSuccessProbPct;
  }
  if (a.safeDrawdownProbPct !== b.safeDrawdownProbPct) {
    return b.safeDrawdownProbPct - a.safeDrawdownProbPct;
  }
  if (a.survivalProbPct !== b.survivalProbPct) {
    return b.survivalProbPct - a.survivalProbPct;
  }
  if (a.sharpeRatio !== b.sharpeRatio) {
    return b.sharpeRatio - a.sharpeRatio;
  }
  if (Math.abs(a.meanEndUsd - b.meanEndUsd) > 1e-4) {
    return b.meanEndUsd - a.meanEndUsd;
  }
  if (a.weights.stable_yield !== b.weights.stable_yield) {
    return b.weights.stable_yield - a.weights.stable_yield;
  }
  if (a.weights.jlp_fees !== b.weights.jlp_fees) {
    return b.weights.jlp_fees - a.weights.jlp_fees;
  }
  return b.weights.sol_staking - a.weights.sol_staking;
}

function buildStepContribsForConfig(
  schedule: SimSchedule,
  cfg: ResolvedConfig
): Float64Array {
  const numSteps = schedule.numSteps;
  const stepContribs = new Float64Array(numSteps);
  const totalDca = Math.max(0, cfg.totalContributedUsd - cfg.principalUsd);
  let runningContrib = cfg.principalUsd;
  for (let s = 0; s < numSteps; s++) {
    const stepC =
      s === numSteps - 1
        ? Math.max(0, cfg.totalContributedUsd - runningContrib)
        : totalDca * ((schedule.stepDays[s] ?? 0) / cfg.horizonDays);
    stepContribs[s] = stepC;
    runningContrib += stepC;
  }
  return stepContribs;
}

function evaluateCandidateFastOnGrid(
  weights: Record<PortfolioAllocationKey, number>,
  grid: SleeveReturnGrid,
  evalPaths: number,
  stepContribs: Float64Array,
  cfg: ResolvedConfig,
  annScratch: Float64Array
): CandidateObjectiveEval {
  const paths = Math.min(evalPaths, grid.paths);
  const { numSteps, rStable, rSol, rJlp, rLoop, loopLiquidated } = grid;
  const w0 = weights.stable_yield / 100;
  const w1 = weights.sol_staking / 100;
  const w2 = weights.jlp_fees / 100;
  const w3 = weights.sol_loop / 100;

  const totalDca = Math.max(0, cfg.totalContributedUsd - cfg.principalUsd);
  const avgInvestedCapital = Math.max(1, cfg.principalUsd + 0.5 * totalDca);
  const survivalFloorUsd = 0.75 * cfg.totalContributedUsd;
  const annPow = 365 / cfg.horizonDays;

  let goalHits = 0;
  let safeDdHits = 0;
  let cleanWinHits = 0;
  let survivalHits = 0;
  let sumEnd = 0;
  let sumAnn = 0;

  for (let p = 0; p < paths; p++) {
    const rowOff = p * numSteps;
    let wealth = cfg.principalUsd;
    let nav = 1.0;
    let peakNav = 1.0;
    let maxDdPct = 0;

    for (let s = 0; s < numSteps; s++) {
      const idx = rowOff + s;
      const portRet =
        w0 * rStable[idx]! + w1 * rSol[idx]! + w2 * rJlp[idx]! + w3 * rLoop[idx]!;
      const growth = Math.max(0.02, 1 + portRet);
      const contrib = stepContribs[s]!;
      wealth = Math.max(0.01, (wealth + 0.5 * contrib) * growth + 0.5 * contrib);

      nav = Math.max(0.001, nav * growth);
      if (nav > peakNav) peakNav = nav;
      const ddPct = peakNav > 0 ? ((peakNav - nav) / peakNav) * 100 : 0;
      if (ddPct > maxDdPct) maxDdPct = ddPct;
    }

    const clampedDd = clamp(maxDdPct, 0, 99.9);
    sumEnd += wealth;

    const hitGoal = wealth >= cfg.targetValueUsd;
    const safeDd = clampedDd <= cfg.maxDrawdownTolerancePct;
    if (hitGoal) goalHits += 1;
    if (safeDd) safeDdHits += 1;
    if (hitGoal && safeDd) cleanWinHits += 1;

    const severeLoopWipeout = w3 >= 0.4 && loopLiquidated[p] === 1 && clampedDd > 55;
    if (!severeLoopWipeout && wealth >= survivalFloorUsd) {
      survivalHits += 1;
    }

    const dietzRet = (wealth - cfg.totalContributedUsd) / avgInvestedCapital;
    const annRetPct = clamp(
      (Math.pow(Math.max(0.02, 1 + dietzRet), annPow) - 1) * 100,
      -99,
      500
    );
    annScratch[p] = annRetPct;
    sumAnn += annRetPct;
  }

  const meanAnn = sumAnn / paths;
  let varAnn = 0;
  for (let p = 0; p < paths; p++) {
    const dMean = annScratch[p]! - meanAnn;
    varAnn += dMean * dMean;
  }
  const stdAnn = Math.sqrt(varAnn / Math.max(1, paths - 1));
  const sharpeRatio = round2(
    stdAnn > 0.25 ? clamp((meanAnn - RISK_FREE_PCT) / stdAnn, -10, 10) : meanAnn > RISK_FREE_PCT ? 4.0 : 0
  );

  const cleanWinRate = cleanWinHits / paths;
  const cleanWinProbPct = round1(clamp(cleanWinRate * 100, 0, 100));
  const goalSuccessProbPct = round1(clamp((goalHits / paths) * 100, 0, 100));
  const safeDrawdownProbPct = round1(clamp((safeDdHits / paths) * 100, 0, 100));
  const survivalProbPct = round1(clamp((survivalHits / paths) * 100, 0, 100));
  const sharpeNorm = clamp(((sharpeRatio + 0.5) / 3.0) * 100, 0, 100);
  const tieBreakScore =
    0.45 * goalSuccessProbPct +
    0.30 * safeDrawdownProbPct +
    0.15 * survivalProbPct +
    0.10 * sharpeNorm;

  return {
    key: weightTupleKey(weights),
    weights,
    cleanWinProbPct,
    cleanWinRate,
    goalSuccessProbPct,
    safeDrawdownProbPct,
    survivalProbPct,
    sharpeRatio,
    meanEndUsd: sumEnd / paths,
    tieBreakScore,
  };
}

const BASELINE_ARCHETYPE_SPECS: readonly PortfolioPresetSpec[] = PORTFOLIO_PRESET_SPECS.filter(
  (s) => !s.isCustom
);

const EXTRA_STAGE1_ANCHORS: ReadonlyArray<Record<PortfolioAllocationKey, number>> = [
  { stable_yield: 90, sol_staking: 0, jlp_fees: 10, sol_loop: 0 },
  { stable_yield: 90, sol_staking: 10, jlp_fees: 0, sol_loop: 0 },
  { stable_yield: 70, sol_staking: 0, jlp_fees: 30, sol_loop: 0 },
  { stable_yield: 70, sol_staking: 10, jlp_fees: 20, sol_loop: 0 },
  { stable_yield: 50, sol_staking: 0, jlp_fees: 50, sol_loop: 0 },
  { stable_yield: 50, sol_staking: 10, jlp_fees: 40, sol_loop: 0 },
  { stable_yield: 50, sol_staking: 20, jlp_fees: 30, sol_loop: 0 },
  { stable_yield: 30, sol_staking: 0, jlp_fees: 70, sol_loop: 0 },
  { stable_yield: 30, sol_staking: 10, jlp_fees: 50, sol_loop: 10 },
  { stable_yield: 10, sol_staking: 0, jlp_fees: 90, sol_loop: 0 },
  { stable_yield: 10, sol_staking: 10, jlp_fees: 70, sol_loop: 10 },
  { stable_yield: 10, sol_staking: 0, jlp_fees: 70, sol_loop: 20 },
  { stable_yield: 0, sol_staking: 10, jlp_fees: 70, sol_loop: 20 },
  { stable_yield: 0, sol_staking: 0, jlp_fees: 50, sol_loop: 50 },
];

function generateStage1SimplexCandidates(): Array<Record<PortfolioAllocationKey, number>> {
  const seen = new Set<string>();
  const out: Array<Record<PortfolioAllocationKey, number>> = [];
  const add = (w: Record<PortfolioAllocationKey, number>) => {
    const k = weightTupleKey(w);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(w);
    }
  };

  // 20%-step 4-simplex grid: C(5+3, 3) = 56 points
  for (let s0 = 0; s0 <= 100; s0 += 20) {
    for (let s1 = 0; s1 <= 100 - s0; s1 += 20) {
      for (let s2 = 0; s2 <= 100 - s0 - s1; s2 += 20) {
        const s3 = 100 - s0 - s1 - s2;
        add({ stable_yield: s0, sol_staking: s1, jlp_fees: s2, sol_loop: s3 });
      }
    }
  }
  for (const spec of BASELINE_ARCHETYPE_SPECS) {
    add({ ...spec.weights });
  }
  for (const anchor of EXTRA_STAGE1_ANCHORS) {
    add({ ...anchor });
  }
  return out;
}

const STAGE1_CANDIDATES = generateStage1SimplexCandidates();

function generateLocal5PctNeighbors(
  center: Record<PortfolioAllocationKey, number>,
  include10Pct: boolean
): Array<Record<PortfolioAllocationKey, number>> {
  const vals = [center.stable_yield, center.sol_staking, center.jlp_fees, center.sol_loop];
  const out: Array<Record<PortfolioAllocationKey, number>> = [];
  const steps = include10Pct ? [5, 10] : [5];

  for (const step of steps) {
    for (let i = 0; i < 4; i++) {
      if (vals[i]! + step > 100) continue;
      for (let j = 0; j < 4; j++) {
        if (i === j || vals[j]! - step < 0) continue;
        const next = [vals[0]!, vals[1]!, vals[2]!, vals[3]!];
        next[i] = next[i]! + step;
        next[j] = next[j]! - step;
        out.push({
          stable_yield: next[0]!,
          sol_staking: next[1]!,
          jlp_fees: next[2]!,
          sol_loop: next[3]!,
        });
      }
    }
  }

  // Balanced 2-pair 5% transfers (+5, +5, -5, -5)
  const pairSplits: ReadonlyArray<readonly [number, number, number, number]> = [
    [0, 1, 2, 3],
    [0, 2, 1, 3],
    [0, 3, 1, 2],
    [1, 2, 0, 3],
    [1, 3, 0, 2],
    [2, 3, 0, 1],
  ];
  for (const [p1, p2, m1, m2] of pairSplits) {
    if (vals[p1]! <= 95 && vals[p2]! <= 95 && vals[m1]! >= 5 && vals[m2]! >= 5) {
      const next = [vals[0]!, vals[1]!, vals[2]!, vals[3]!];
      next[p1] = next[p1]! + 5;
      next[p2] = next[p2]! + 5;
      next[m1] = next[m1]! - 5;
      next[m2] = next[m2]! - 5;
      out.push({
        stable_yield: next[0]!,
        sol_staking: next[1]!,
        jlp_fees: next[2]!,
        sol_loop: next[3]!,
      });
    }
  }

  return out;
}

function formatWeightsSummary(w: Record<PortfolioAllocationKey, number>): string {
  const parts: string[] = [];
  if (w.stable_yield > 0) parts.push(`${w.stable_yield}% USD Vaults`);
  if (w.sol_staking > 0) parts.push(`${w.sol_staking}% SOL Staking`);
  if (w.jlp_fees > 0) parts.push(`${w.jlp_fees}% JLP Fees`);
  if (w.sol_loop > 0) parts.push(`${w.sol_loop}% Growth Loops`);
  return parts.join(' / ');
}

function optimizePortfolioMixInternal(
  input?: PortfolioMonteCarloInput,
  liveRatesSummary?: PortfolioLiveRatesSummary
): PortfolioOptimizeResponse {
  const t0 = performance.now();
  const cfg = normalizePortfolioMonteCarloInput(input);
  const schedule = buildSimSchedule(cfg.horizonDays);
  const stepContribs = buildStepContribsForConfig(schedule, cfg);

  // Common Random Numbers (CRN): generate ONE correlated market grid at max(cfg.paths, 500).
  // Because `generateSleeveReturnGrid` fills paths sequentially in antithetic pairs, the first
  // 300, 500, and `cfg.paths` rows are bit-for-bit identical to separate grids with the same seed.
  const gridPaths = Math.max(cfg.paths, 500);
  const crnGrid = generateSleeveReturnGrid(
    cfg.regimeFocus,
    gridPaths,
    schedule,
    cfg.yields,
    cfg.seed
  );
  const annScratch = new Float64Array(gridPaths);

  let candidatesEvaluated = 0;

  // Stage 1: Coarse simplex grid (~74 candidates) at fast paths = 300
  const stage1Paths = Math.min(300, gridPaths);
  const stage1Results: CandidateObjectiveEval[] = [];
  for (const w of STAGE1_CANDIDATES) {
    stage1Results.push(
      evaluateCandidateFastOnGrid(w, crnGrid, stage1Paths, stepContribs, cfg, annScratch)
    );
    candidatesEvaluated += 1;
  }
  stage1Results.sort(compareCandidateObjectiveDesc);
  const topStage1 = stage1Results.slice(0, 4);

  // Stage 2: Local 5%-step refinement around top 4 candidates (+ all 5 baselines) at paths = 500
  const stage2Paths = Math.min(500, gridPaths);
  const stage2Map = new Map<string, Record<PortfolioAllocationKey, number>>();
  const addStage2 = (w: Record<PortfolioAllocationKey, number>) => {
    const k = weightTupleKey(w);
    if (!stage2Map.has(k)) stage2Map.set(k, w);
  };
  for (const top of topStage1) {
    addStage2(top.weights);
    for (const n of generateLocal5PctNeighbors(top.weights, true)) {
      addStage2(n);
    }
  }
  for (const spec of BASELINE_ARCHETYPE_SPECS) {
    addStage2({ ...spec.weights });
  }

  const stage2Evaluated = new Map<string, CandidateObjectiveEval>();
  for (const [k, w] of stage2Map) {
    const res = evaluateCandidateFastOnGrid(w, crnGrid, stage2Paths, stepContribs, cfg, annScratch);
    stage2Evaluated.set(k, res);
    candidatesEvaluated += 1;
  }

  // Quick 5%-step coordinate hill-climb (up to 2 passes) from Stage 2 leader
  let stage2List = Array.from(stage2Evaluated.values()).sort(compareCandidateObjectiveDesc);
  let stage2Leader = stage2List[0]!;
  for (let pass = 0; pass < 2; pass++) {
    let improved = false;
    for (const n of generateLocal5PctNeighbors(stage2Leader.weights, false)) {
      const k = weightTupleKey(n);
      if (stage2Evaluated.has(k)) continue;
      const res = evaluateCandidateFastOnGrid(n, crnGrid, stage2Paths, stepContribs, cfg, annScratch);
      stage2Evaluated.set(k, res);
      candidatesEvaluated += 1;
      if (compareCandidateObjectiveDesc(res, stage2Leader) < 0) {
        stage2Leader = res;
        improved = true;
      }
    }
    if (!improved) break;
  }

  stage2List = Array.from(stage2Evaluated.values()).sort(compareCandidateObjectiveDesc);

  // Stage 3: Exact CRN finalist comparison on full `cfg.paths` (guarantees dominance over all 5 baselines!)
  const finalistMap = new Map<string, Record<PortfolioAllocationKey, number>>();
  for (const top of stage2List.slice(0, 6)) {
    finalistMap.set(top.key, top.weights);
  }
  for (const spec of BASELINE_ARCHETYPE_SPECS) {
    const w = { ...spec.weights };
    finalistMap.set(weightTupleKey(w), w);
  }

  const finalistResults = new Map<string, CandidateObjectiveEval>();
  for (const [k, w] of finalistMap) {
    const res = evaluateCandidateFastOnGrid(w, crnGrid, cfg.paths, stepContribs, cfg, annScratch);
    finalistResults.set(k, res);
    candidatesEvaluated += 1;
  }

  // Pick strict best baseline archetype under exact clean-win objective
  let bestBaselineSpec = BASELINE_ARCHETYPE_SPECS[0]!;
  let bestBaselineEval = finalistResults.get(weightTupleKey(bestBaselineSpec.weights))!;
  for (let i = 1; i < BASELINE_ARCHETYPE_SPECS.length; i++) {
    const spec = BASELINE_ARCHETYPE_SPECS[i]!;
    const ev = finalistResults.get(weightTupleKey(spec.weights))!;
    if (compareCandidateObjectiveDesc(ev, bestBaselineEval) < 0) {
      bestBaselineSpec = spec;
      bestBaselineEval = ev;
    }
  }

  // Pick strict overall winner across all finalists (including baselines)
  const rankedFinalists = Array.from(finalistResults.values()).sort(compareCandidateObjectiveDesc);
  const winnerEval = rankedFinalists[0]!;
  const optimizedWeights = normalizeCustomWeights(winnerEval.weights);

  // Final exact full simulation with `riskProfile: 'custom'` and `customWeights = optimizedWeights`
  const reusableMainGrid = crnGrid.paths === cfg.paths ? crnGrid : undefined;
  const simulation = runPortfolioMonteCarloInternal(
    {
      ...input,
      riskProfile: 'custom',
      customWeights: optimizedWeights,
      dataSource: cfg.dataSource,
      marketYields: cfg.yields,
    },
    reusableMainGrid,
    liveRatesSummary
  );

  const customPortfolio = simulation.portfolios.find((p) => p.id === 'custom')!;
  const baselinePortfolio = simulation.portfolios.find((p) => p.id === bestBaselineSpec.id)!;

  const baselineCleanWinProbPct = baselinePortfolio.metrics.cleanWinProbPct;
  const optimizedCleanWinProbPct = customPortfolio.metrics.cleanWinProbPct;
  const deltaCleanWinProbPct = round1(optimizedCleanWinProbPct - baselineCleanWinProbPct);

  const baselineGoalSuccessProbPct = baselinePortfolio.metrics.goalSuccessProbPct;
  const optimizedGoalSuccessProbPct = customPortfolio.metrics.goalSuccessProbPct;
  const deltaGoalSuccessProbPct = round1(optimizedGoalSuccessProbPct - baselineGoalSuccessProbPct);

  const regimeLabel = REGIME_LABEL_MAP[cfg.regimeFocus];
  const mixText = formatWeightsSummary(optimizedWeights);
  const matchesBaselineWeights =
    weightTupleKey(optimizedWeights) === weightTupleKey(bestBaselineSpec.weights);

  const headline =
    deltaCleanWinProbPct > 0
      ? `Optimized mix boosts clean-win odds to ${optimizedCleanWinProbPct}% (+${deltaCleanWinProbPct}% vs ${bestBaselineSpec.name}) for your +${cfg.targetReturnPct}% goal within your ${cfg.maxDrawdownTolerancePct}% dip limit.`
      : matchesBaselineWeights
      ? `${bestBaselineSpec.name} is already at the efficient frontier (${optimizedCleanWinProbPct}% clean-win odds) for your +${cfg.targetReturnPct}% goal in ${regimeLabel}.`
      : `Optimized mix matches top clean-win odds (${optimizedCleanWinProbPct}%) while refining risk-adjusted balance vs ${bestBaselineSpec.name}.`;

  const explanation =
    `Searched ${candidatesEvaluated} portfolio mixes across the 4-sleeve Solana simplex using Common Random Numbers (${cfg.paths.toLocaleString('en-US')} paths, ${regimeLabel}). ` +
    `Optimal allocation: ${mixText} — achieving ${optimizedCleanWinProbPct}% joint clean-win probability (${optimizedGoalSuccessProbPct}% goal odds, ${customPortfolio.metrics.safeDrawdownProbPct}% drawdown comfort, ${formatUsdShort(customPortfolio.metrics.medianEndUsd)} typical ending balance) vs ${bestBaselineSpec.name} (${baselineCleanWinProbPct}% clean-win, ${baselineGoalSuccessProbPct}% goal odds).`;

  const computeMs = round2(Math.max(0.1, performance.now() - t0));

  return {
    ok: true,
    version: PORTFOLIO_MONTE_CARLO_VERSION,
    computeMs,
    candidatesEvaluated,
    optimizedWeights,
    baselineBestPortfolioId: bestBaselineSpec.id,
    baselineBestPortfolioName: bestBaselineSpec.name,
    baselineCleanWinProbPct,
    optimizedCleanWinProbPct,
    deltaCleanWinProbPct,
    baselineGoalSuccessProbPct,
    optimizedGoalSuccessProbPct,
    deltaGoalSuccessProbPct,
    headline,
    explanation,
    simulation,
  };
}

/**
 * Reverse Monte Carlo Goal Optimizer.
 * Finds the 4-sleeve allocation maximizing joint clean-win probability
 * (`goalSuccess` AND `maxDrawdown <= maxDrawdownTolerancePct`) with smart
 * tie-breaking across `goalSuccessProbPct`, `safeDrawdownProbPct`,
 * `survivalProbPct`, and `sharpeRatio`.
 */
export function optimizePortfolioMix(
  input?: PortfolioMonteCarloInput
): PortfolioOptimizeResponse {
  return optimizePortfolioMixInternal(input);
}

// ---------------------------------------------------------------------------
// Optional Live Vault Rate Calibration Wrapper (Fast Timeout + Safe Fallback)
// ---------------------------------------------------------------------------

function extractLiveMarketYieldsWithStats(
  vaults: SolanaVaultItem[]
): { yields: Partial<PortfolioMarketYieldCalibration> | null; ratesCount: number } {
  if (!Array.isArray(vaults) || vaults.length === 0) {
    return { yields: null, ratesCount: 0 };
  }

  const stableApys: number[] = [];
  const solApys: number[] = [];
  const jlpApys: number[] = [];

  for (const v of vaults) {
    const apy = Number(v.apyPct);
    if (!Number.isFinite(apy) || apy <= 0 || apy > 120) continue;
    const sym = `${v.symbol} ${v.assetSymbol} ${v.receiptSymbol}`.toUpperCase();
    if (/JLP|TGVOL/.test(sym)) {
      jlpApys.push(apy);
    } else if (/SOL/.test(sym) && !v.ilRisk) {
      solApys.push(apy);
    } else if (/USD/.test(sym) && !v.ilRisk) {
      stableApys.push(apy);
    }
  }

  const medianOf = (arr: number[]): number | undefined => {
    if (arr.length === 0) return undefined;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };

  const stableMed = medianOf(stableApys);
  const solMed = medianOf(solApys);
  const jlpMed = medianOf(jlpApys);
  const ratesCount = stableApys.length + solApys.length + jlpApys.length;
  if (stableMed === undefined && solMed === undefined && jlpMed === undefined) {
    return { yields: null, ratesCount: 0 };
  }

  const overrides: Partial<PortfolioMarketYieldCalibration> = {};
  if (stableMed !== undefined) overrides.stableYieldApyPct = clamp(stableMed, 4.0, 15.0);
  if (solMed !== undefined) overrides.solStakingApyPct = clamp(solMed, 4.5, 11.0);
  if (jlpMed !== undefined) {
    // Blend live JLP fee APY conservatively with long-run 24% mean-reversion anchor
    const blendedJlp = 0.45 * clamp(jlpMed, 12.0, 42.0) + 0.55 * CALIBRATED_BASELINE_YIELDS.jlpFeeApyPct;
    overrides.jlpFeeApyPct = round2(blendedJlp);
    overrides.solLoopNetApyPct = round2(clamp(blendedJlp * 1.22, 18.0, 46.0));
  }
  return { yields: overrides, ratesCount };
}

async function resolveLiveMarketCalibration(input?: LivePortfolioMonteCarloInput): Promise<{
  marketYields: Partial<PortfolioMarketYieldCalibration> | undefined;
  dataSource: 'calibrated_baseline' | 'live_solana_vaults' | 'calibrated_baseline_fallback';
  liveRatesSummary: PortfolioLiveRatesSummary;
}> {
  if (!input?.useLiveRates) {
    const source = input?.dataSource ?? 'calibrated_baseline';
    return {
      marketYields: input?.marketYields,
      dataSource: source,
      liveRatesSummary: {
        source,
        fetchedAt: null,
        ratesCount: 0,
        note: 'Using deterministic calibrated Solana DeFi baseline rates.',
      },
    };
  }

  const timeoutMs = clamp(input.liveTimeoutMs ?? 1_200, 40, 1_500);
  let liveYields: Partial<PortfolioMarketYieldCalibration> | null = null;
  let ratesCount = 0;
  let fetchedAt: string | null = null;

  try {
    const liveVaultsPromise = fetchSolanaVaults({
      fetchFn: input.fetchFn,
      timeoutMs,
    });
    const timeoutPromise = new Promise<null>((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });
    const result = await Promise.race([liveVaultsPromise, timeoutPromise]);
    if (result && Array.isArray(result.vaults) && result.vaults.length > 0) {
      const extracted = extractLiveMarketYieldsWithStats(result.vaults);
      liveYields = extracted.yields;
      ratesCount = extracted.ratesCount;
      if (liveYields) {
        fetchedAt = typeof result.fetchedAt === 'string' && result.fetchedAt ? result.fetchedAt : new Date().toISOString();
      }
    }
  } catch {
    liveYields = null;
    ratesCount = 0;
  }

  if (liveYields) {
    return {
      marketYields: { ...liveYields, ...input.marketYields },
      dataSource: 'live_solana_vaults',
      liveRatesSummary: {
        source: 'live_solana_vaults',
        fetchedAt,
        ratesCount,
        note: `Calibrated from ${ratesCount} live Solana vault rate${ratesCount === 1 ? '' : 's'}.`,
      },
    };
  }

  return {
    marketYields: input.marketYields,
    dataSource: 'calibrated_baseline_fallback',
    liveRatesSummary: {
      source: 'calibrated_baseline_fallback',
      fetchedAt: null,
      ratesCount: 0,
      note: 'Live Solana vault rates unavailable or timed out; using calibrated baseline rates.',
    },
  };
}

/**
 * Async wrapper for HTTP API routes & MCP tools.
 * Defaults to instant, 100% deterministic calibrated baselines (<60ms) unless
 * `useLiveRates: true` is passed, in which case it attempts a tightly bounded live
 * Solana vault calibration (<= 1500ms) and falls back gracefully if live RPC/APIs
 * are slow or unavailable.
 */
export async function runLivePortfolioMonteCarlo(
  input?: LivePortfolioMonteCarloInput
): Promise<PortfolioMonteCarloResponse> {
  const resolved = await resolveLiveMarketCalibration(input);
  return runPortfolioMonteCarloInternal(
    {
      ...input,
      marketYields: resolved.marketYields,
      dataSource: resolved.dataSource,
    },
    undefined,
    resolved.liveRatesSummary
  );
}

/**
 * Async wrapper around `optimizePortfolioMix` supporting optional bounded live Solana vault
 * rate calibration (`useLiveRates: true`, timeout <= 1500ms) with safe baseline fallback.
 */
export async function optimizeLivePortfolioMix(
  input?: LivePortfolioMonteCarloInput
): Promise<PortfolioOptimizeResponse> {
  const resolved = await resolveLiveMarketCalibration(input);
  return optimizePortfolioMixInternal(
    {
      ...input,
      marketYields: resolved.marketYields,
      dataSource: resolved.dataSource,
    },
    resolved.liveRatesSummary
  );
}
