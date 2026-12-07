import { decodeMarginfiBankData } from './marginfi.js';
import { aprToApyPct } from './position-monitor.js';
import { BoundedTtlCache } from '../server/cache.js';
import { redactRpcUrl } from '../scanner/rpc.js';
import {
  computeKinkedBorrowApyPct,
  DEFAULT_SOLANA_RPC_URL,
  JUPITER_LITE_QUOTE_URL,
  type SolLoopExecutionLeg,
} from './sol-loop-strategies.js';

export const JLP_LOOP_ENGINE_VERSION = 'turgalium-jlp-loops-v1';

export const JLP_MINT = '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const JUPITER_PERPS_JLP_INFO_URL = 'https://perps-api.jup.ag/v1/jlp-info';

export const KAMINO_JLP_MARKET = 'DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek';
export const KAMINO_JLP_COLLATERAL_RESERVE = 'DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP';
export const KAMINO_JLP_USDC_RESERVE = 'Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp';

export const MARGINFI_MAIN_USDC_BANK = '2s37akK2eyBbp8DZgCm7RtsaEz8eJP3Nxd4urLHQv7yB';
export const MARGINFI_JLP_BANK = 'Amtw3n7GZe5SWmyhMhaFhDTi39zbTkLeWErBsmZXwpDa';

export type JlpLoopVenue = 'kamino_jlp' | 'marginfi' | 'jlp_spot';

export type JlpLoopStrategyId =
  | 'jlp-spot-1x'
  | 'tg-jlp-guarded-1_75x'
  | 'tg-jlp-guarded-2_5x'
  | 'kamino-jlp-static-3_5x'
  | 'marginfi-jlp-static-1_8x';

export interface JlpMarketSnapshot {
  version: string;
  fetchedAt: string;
  jlpPriceUsd: number;
  jlpLiveAprPct: number;
  jlpLiveApyPct: number;
  jlpAumUsd: number | null;
  /** Live Jupiter 10k USDC -> JLP -> USDC round-trip swap friction in bps. */
  roundTripLossBps: number;
  roundTripRoutes: string[];
  venues: {
    kaminoJlp: {
      marketAddress: string;
      jlpReserve: string;
      usdcReserve: string;
      usdcBorrowApyPct: number;
      usdcUtilizationPct: number;
      usdcSupplyUsd: number | null;
      jlpSupplyUsd: number | null;
      maxLtv: number;
      maintLtv: number;
    };
    marginfi: {
      usdcBank: string;
      jlpBank: string;
      usdcBorrowAprPct: number;
      usdcBorrowApyPct: number;
      usdcUtilizationPct: number;
      initWt: number;
      maintWt: number;
    };
  };
  degradedSources: string[];
}

export interface JlpStrategySpec {
  id: JlpLoopStrategyId;
  name: string;
  shortLabel: string;
  kind: 'spot_1x' | 'guarded_loop' | 'static_loop';
  venue: JlpLoopVenue;
  targetLeverage: number;
  /** LTV threshold (%) at which guarded strategies atomically delever back to 1x spot JLP before liquidation. */
  deleverLtvPct: number | null;
  /** USDC borrow APY ceiling (%) above which guarded strategies delever. */
  maxBorrowApyPct: number;
  minHoldDays: number;
  description: string;
}

export const JLP_STRATEGY_SPECS: readonly JlpStrategySpec[] = [
  {
    id: 'jlp-spot-1x',
    name: 'Jupiter JLP Unlevered (1x Spot)',
    shortLabel: 'JLP 1x Spot',
    kind: 'spot_1x',
    venue: 'jlp_spot',
    targetLeverage: 1.0,
    deleverLtvPct: null,
    maxBorrowApyPct: 100,
    minHoldDays: 0,
    description:
      'Zero-debt JLP basket (~65% SOL/ETH/BTC + 35% stables) earning 75% of Jupiter Perps fees with zero liquidation risk.',
  },
  {
    id: 'tg-jlp-guarded-1_75x',
    name: 'Turgalium Guarded Kamino JLP (1.75x)',
    shortLabel: 'tgJLP 1.75x Guarded',
    kind: 'guarded_loop',
    venue: 'kamino_jlp',
    targetLeverage: 1.75,
    deleverLtvPct: 62.0,
    maxBorrowApyPct: 14.0,
    minHoldDays: 10,
    description:
      '1.75x Kamino JLP/USDC loop (42.9% init LTV, ~51% crash buffer) with automatic flash-delever to 1x if LTV hits 62% or USDC borrow spikes.',
  },
  {
    id: 'tg-jlp-guarded-2_5x',
    name: 'Turgalium Guarded Kamino JLP (2.5x)',
    shortLabel: 'tgJLP 2.5x Guarded',
    kind: 'guarded_loop',
    venue: 'kamino_jlp',
    targetLeverage: 2.5,
    deleverLtvPct: 72.0,
    maxBorrowApyPct: 14.0,
    minHoldDays: 10,
    description:
      '2.5x Kamino JLP/USDC loop (60% init LTV, ~32% crash buffer) capturing high fee carry while delevering before liquidation cascades.',
  },
  {
    id: 'kamino-jlp-static-3_5x',
    name: 'Kamino JLP Static Multiply (3.5x)',
    shortLabel: 'Kamino JLP 3.5x Static',
    kind: 'static_loop',
    venue: 'kamino_jlp',
    targetLeverage: 3.5,
    deleverLtvPct: null,
    maxBorrowApyPct: 100,
    minHoldDays: 0,
    description:
      'Aggressive always-on 3.5x Kamino JLP multiply (71.4% LTV, only ~19% JLP crash to liquidation). Control test for high-leverage wipeout risk.',
  },
  {
    id: 'marginfi-jlp-static-1_8x',
    name: 'Marginfi JLP Static Loop (1.8x)',
    shortLabel: 'Marginfi JLP 1.8x Static',
    kind: 'static_loop',
    venue: 'marginfi',
    targetLeverage: 1.8,
    deleverLtvPct: null,
    maxBorrowApyPct: 100,
    minHoldDays: 0,
    description:
      'Static 1.8x Marginfi JLP/USDC loop with higher USDC borrow cost and tighter 65% maintenance weight (~32% crash to liquidation).',
  },
];

export interface JlpStrategyEvaluation {
  spec: JlpStrategySpec;
  denomination: 'USD';
  riskProfile: 'usd_crypto_beta_and_liquidation';
  liveMetrics: {
    venue: JlpLoopVenue;
    jlpFeeApyPct: number;
    usdcBorrowApyPct: number;
    usdcUtilizationPct: number;
    initLtvPct: number;
    maintLtvPct: number | null;
    /** Exact JLP USD price drop (%) that triggers forced liquidation. */
    crashToLiquidationPct: number | null;
    /** Instantaneous fee-carry headline APY (ignoring price vol, fee decay, & liquidation). */
    headlineFeeApyPct: number;
    entryExitFrictionPct: number;
  };
  simulation: {
    paths: number;
    horizonDays: number;
    /** Realized mean USD return (including fat-tailed JLP price moves, cyclical fee mean reversion, borrow spikes & liquidations). */
    realizedMeanUsdReturnPct: number;
    medianUsdReturnPct: number;
    p05UsdReturnPct: number;
    p95UsdReturnPct: number;
    usdVolatilityPct: number;
    maxUsdDrawdownP95Pct: number;
    /** Sharpe vs 4.5% risk-free T-bill / USDC benchmark. */
    usdSharpe: number;
    usdSortino: number;
    probLoseMoneyPct: number;
    liquidationRatePct: number;
    avgRebalancesPerYear: number;
    riskAdjustedScore: number;
  };
  condensation: {
    status: 'winner' | 'pruned';
    role: 'levered_jlp_winner' | 'spot_jlp_baseline' | null;
    rank: number;
    rationale: string;
  };
}

export interface JlpEvaluationResponse {
  version: string;
  generatedAt: string;
  denomination: 'USD';
  principalUsd: number;
  paths: number;
  horizonDays: number;
  market: JlpMarketSnapshot;
  condensedWinners: JlpStrategyEvaluation[];
  prunedStrategies: JlpStrategyEvaluation[];
  allStrategies: JlpStrategyEvaluation[];
}

export interface JlpExecutionPlan {
  version: string;
  generatedAt: string;
  strategyId: JlpLoopStrategyId;
  strategyName: string;
  action: 'enter' | 'unwind';
  denomination: 'USD';
  venue: JlpLoopVenue;
  principalUsd: number;
  targetLeverage: number;
  flashLoanUsdc: number;
  totalCollateralUsd: number;
  totalDebtUsdc: number;
  expectedLtvPct: number;
  healthFactor: number | null;
  crashToLiquidationPct: number | null;
  liveHeadlineApyPct: number;
  liveBorrowApyPct: number;
  liveJlpFeeApyPct: number;
  estimatedRoundTripFrictionUsd: number;
  estimatedRoundTripFrictionPct: number;
  breakevenDays: number | null;
  gateStatus: 'approved' | 'caution_high_volatility' | 'blocked_liquidation_risk';
  gateReason: string;
  atomicFlashSupported: boolean;
  legs: SolLoopExecutionLeg[];
  warnings: string[];
}

const JLP_MARKET_CACHE = new BoundedTtlCache<string, JlpMarketSnapshot>({
  maxEntries: 8,
  ttlMs: 45_000,
});

function roundTo(n: number, decimals = 4): number {
  if (!Number.isFinite(n)) return 0;
  const p = 10 ** decimals;
  return Math.round(n * p) / p;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function boxMullerPair(rng: () => number): [number, number] {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  const r = Math.sqrt(-2 * Math.log(u1));
  const theta = 2 * Math.PI * u2;
  return [r * Math.cos(theta), r * Math.sin(theta)];
}

/** Student-t(df=5) standardized to unit variance (matches fat-tailed Solana/crypto crash dynamics). */
function studentT5Unit(rng: () => number, z: number): number {
  let chi2 = 0;
  for (let i = 0; i < 5; i++) {
    const [g] = boxMullerPair(rng);
    chi2 += g * g;
  }
  const t = z / Math.sqrt(Math.max(0.25, chi2 / 5));
  // Var(t_5) = 5 / (5 - 2) = 5/3 -> divide by sqrt(5/3) for unit variance
  return clamp(t / Math.sqrt(5 / 3), -5.5, 5.5);
}

async function fetchJsonSafe<T>(url: string, init?: RequestInit, timeoutMs = 6_000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const safeUrl = redactRpcUrl(url);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${safeUrl}`);
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof Error && err.message.includes(url) && safeUrl !== url) {
      throw new Error(err.message.replaceAll(url, safeUrl));
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLiveJlpMarketSnapshot(options?: {
  rpcUrl?: string;
  forceRefresh?: boolean;
}): Promise<JlpMarketSnapshot> {
  const cacheKey = 'jlp-loop-market:v1';
  if (!options?.forceRefresh) {
    const cached = JLP_MARKET_CACHE.get(cacheKey);
    if (cached) return cached;
  }

  const rpcUrl = options?.rpcUrl?.trim() || DEFAULT_SOLANA_RPC_URL;
  const degradedSources: string[] = [];

  let jlpPriceUsd = 3.28;
  let jlpLiveAprPct = 28.0;
  let jlpLiveApyPct = 32.0;
  let jlpAumUsd: number | null = null;
  let gotJlpInfo = false;

  const jlpInfoP = fetchJsonSafe<Record<string, unknown>>(JUPITER_PERPS_JLP_INFO_URL, undefined, 5_500)
    .then((d) => {
      const apr = Number(d?.jlpAprPct ?? NaN);
      const apy = Number(d?.jlpApyPct ?? NaN);
      const price = Number(d?.jlpPriceUsdFormatted ?? NaN);
      const aum = Number(d?.aumUsdFormatted ?? NaN);
      if (Number.isFinite(apr) && apr > 0 && apr < 200) {
        jlpLiveAprPct = roundTo(apr, 2);
        gotJlpInfo = true;
      }
      if (Number.isFinite(apy) && apy > 0 && apy < 250) {
        jlpLiveApyPct = roundTo(apy, 2);
        gotJlpInfo = true;
      } else if (gotJlpInfo) {
        jlpLiveApyPct = roundTo(aprToApyPct(jlpLiveAprPct, 'daily') || jlpLiveAprPct, 2);
      }
      if (Number.isFinite(price) && price > 0.2) jlpPriceUsd = roundTo(price, 4);
      if (Number.isFinite(aum) && aum > 0) jlpAumUsd = Math.round(aum);
    })
    .catch((err) => {
      degradedSources.push(`jup_jlp_info:${err instanceof Error ? err.message : 'failed'}`);
    });

  let kamUsdcBorrowApy = 4.0;
  let kamUsdcUtil = 76.0;
  let kamUsdcSupplyUsd: number | null = null;
  let kamJlpSupplyUsd: number | null = null;
  let kamJlpMaxLtv = 0.84;
  let gotKam = false;

  const kamJlpP = fetchJsonSafe<Array<Record<string, unknown>>>(
    `https://api.kamino.finance/kamino-market/${KAMINO_JLP_MARKET}/reserves/metrics?env=mainnet-beta`,
    undefined,
    6_000,
  )
    .then((rows) => {
      if (!Array.isArray(rows)) return;
      for (const r of rows) {
        if (r.reserve === KAMINO_JLP_USDC_RESERVE || r.liquidityTokenMint === USDC_MINT) {
          const s = Number(r.totalSupply ?? 0);
          const b = Number(r.totalBorrow ?? 0);
          const supUsd = Number(r.totalSupplyUsd ?? 0);
          if (supUsd > 100_000) {
            kamUsdcBorrowApy = roundTo(Number(r.borrowApy ?? 0) * 100, 3);
            kamUsdcUtil = s > 0 ? roundTo((b / s) * 100, 2) : 75;
            kamUsdcSupplyUsd = Math.round(supUsd);
            gotKam = true;
          }
        }
        if (r.reserve === KAMINO_JLP_COLLATERAL_RESERVE || r.liquidityTokenMint === JLP_MINT) {
          const supUsd = Number(r.totalSupplyUsd ?? 0);
          const ltv = Number(r.maxLtv ?? 0);
          if (supUsd > 0) kamJlpSupplyUsd = Math.round(supUsd);
          if (ltv > 0.3 && ltv < 0.95) kamJlpMaxLtv = roundTo(ltv, 3);
        }
      }
    })
    .catch((err) => {
      degradedSources.push(`kamino_jlp:${err instanceof Error ? err.message : 'failed'}`);
    });

  let mfiUsdcBorrowApr = 4.53;
  let mfiUsdcBorrowApy = 4.63;
  let mfiUsdcUtil = 85.0;
  let mfiJlpInitWt = 0.5;
  let mfiJlpMaintWt = 0.65;
  let gotMfi = false;

  const mfiP = fetchJsonSafe<{
    result?: { value?: Array<{ data?: [string, string] } | null> };
  }>(
    rpcUrl,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getMultipleAccounts',
        params: [[MARGINFI_MAIN_USDC_BANK, MARGINFI_JLP_BANK], { encoding: 'base64' }],
      }),
    },
    6_500,
  )
    .then((json) => {
      const vals = json?.result?.value ?? [];
      if (vals[0]?.data?.[0]) {
        const b = decodeMarginfiBankData(MARGINFI_MAIN_USDC_BANK, Buffer.from(vals[0].data[0], 'base64'));
        if (b) {
          if (b.borrowingAprPct !== null) {
            mfiUsdcBorrowApr = roundTo(b.borrowingAprPct, 3);
            mfiUsdcBorrowApy = roundTo(aprToApyPct(b.borrowingAprPct, 'continuous') || b.borrowingAprPct, 3);
            gotMfi = true;
          }
          if (b.utilizationPct !== null) mfiUsdcUtil = roundTo(b.utilizationPct, 2);
        }
      }
      if (vals[1]?.data?.[0]) {
        const b = decodeMarginfiBankData(MARGINFI_JLP_BANK, Buffer.from(vals[1].data[0], 'base64'));
        if (b) {
          if (b.assetWeightInit > 0) mfiJlpInitWt = roundTo(b.assetWeightInit, 3);
          if (b.assetWeightMaint > 0) mfiJlpMaintWt = roundTo(b.assetWeightMaint, 3);
        }
      }
    })
    .catch((err) => {
      degradedSources.push(`marginfi_jlp_rpc:${err instanceof Error ? err.message : 'failed'}`);
    });

  let roundTripLossBps = 18.0;
  let roundTripRoutes: string[] = [];
  const jupP = (async () => {
    try {
      const amt = 10_000 * 1e6;
      const q1 = await fetchJsonSafe<{
        outAmount?: string;
        routePlan?: Array<{ swapInfo?: { label?: string } }>;
      }>(`${JUPITER_LITE_QUOTE_URL}?inputMint=${USDC_MINT}&outputMint=${JLP_MINT}&amount=${amt}&slippageBps=50`, undefined, 5_500);
      if (!q1?.outAmount) return;
      const q2 = await fetchJsonSafe<{
        outAmount?: string;
        routePlan?: Array<{ swapInfo?: { label?: string } }>;
      }>(`${JUPITER_LITE_QUOTE_URL}?inputMint=${JLP_MINT}&outputMint=${USDC_MINT}&amount=${q1.outAmount}&slippageBps=50`, undefined, 5_500);
      if (!q2?.outAmount) return;
      const outUsdc = Number(q2.outAmount) / 1e6;
      if (Number.isFinite(outUsdc) && outUsdc > 0) {
        roundTripLossBps = roundTo(Math.max(1.0, ((10_000 - outUsdc) / 10_000) * 10_000), 2);
        roundTripRoutes = Array.from(
          new Set(
            [...(q1.routePlan ?? []), ...(q2.routePlan ?? [])]
              .map((r) => r?.swapInfo?.label)
              .filter((x): x is string => Boolean(x)),
          ),
        );
      }
    } catch (err) {
      degradedSources.push(`jup_jlp_quote:${err instanceof Error ? err.message : 'failed'}`);
    }
  })();

  await Promise.all([jlpInfoP, kamJlpP, mfiP, jupP]);

  if (!gotJlpInfo && !gotKam && !gotMfi) {
    throw new Error('All live JLP/USDC upstream feeds failed; refusing to fabricate JLP loop rates.');
  }

  const snapshot: JlpMarketSnapshot = {
    version: JLP_LOOP_ENGINE_VERSION,
    fetchedAt: new Date().toISOString(),
    jlpPriceUsd,
    jlpLiveAprPct,
    jlpLiveApyPct,
    jlpAumUsd,
    roundTripLossBps,
    roundTripRoutes,
    venues: {
      kaminoJlp: {
        marketAddress: KAMINO_JLP_MARKET,
        jlpReserve: KAMINO_JLP_COLLATERAL_RESERVE,
        usdcReserve: KAMINO_JLP_USDC_RESERVE,
        usdcBorrowApyPct: kamUsdcBorrowApy,
        usdcUtilizationPct: kamUsdcUtil,
        usdcSupplyUsd: kamUsdcSupplyUsd,
        jlpSupplyUsd: kamJlpSupplyUsd,
        maxLtv: kamJlpMaxLtv,
        maintLtv: 0.88,
      },
      marginfi: {
        usdcBank: MARGINFI_MAIN_USDC_BANK,
        jlpBank: MARGINFI_JLP_BANK,
        usdcBorrowAprPct: mfiUsdcBorrowApr,
        usdcBorrowApyPct: mfiUsdcBorrowApy,
        usdcUtilizationPct: mfiUsdcUtil,
        initWt: mfiJlpInitWt,
        maintWt: mfiJlpMaintWt,
      },
    },
    degradedSources,
  };

  JLP_MARKET_CACHE.set(cacheKey, snapshot);
  return snapshot;
}

/**
 * Computes exact JLP USD price drop (%) that breaches maintenance LTV and triggers liquidation.
 * At leverage L, Debt = L - 1, Collateral = L. Liquidation when Debt / (Collateral * (1 - drop)) >= maintLtv.
 */
export function computeCrashToLiquidationPct(leverage: number, maintLtv: number | null): number | null {
  if (leverage <= 1.01 || !maintLtv || maintLtv <= 0 || maintLtv >= 1) return null;
  const criticalPriceRatio = (leverage - 1) / (leverage * maintLtv);
  return roundTo(Math.max(0, (1 - criticalPriceRatio) * 100), 1);
}

/**
 * Stress-tests 5 JLP strategies (1x Spot, 1.75x Guarded, 2.5x Guarded, 3.5x Static, Marginfi 1.8x Static)
 * under realistic fat-tailed Student-t(5) JLP price volatility (~38%/yr matching 65% crypto + 35% stable basket),
 * cyclical fee-APR mean reversion (live APY decaying conservatively toward 24% long-run average),
 * correlated USDC borrow spikes, real 17+ bps Jupiter swap friction, and forced liquidation penalties.
 */
export function evaluateAndCondenseJlpStrategies(
  market: JlpMarketSnapshot,
  options?: {
    principalUsd?: number;
    paths?: number;
    horizonDays?: number;
    seed?: number;
  },
): JlpEvaluationResponse {
  const principalUsd = clamp(Number(options?.principalUsd) || 10_000, 100, 10_000_000);
  const reqPaths = clamp(Math.round(Number(options?.paths) || 1000), 100, 3000);
  const paths = reqPaths % 2 === 0 ? reqPaths : reqPaths + 1;
  const horizonDays = clamp(Math.round(Number(options?.horizonDays) || 365), 30, 730);
  const seed = options?.seed ?? 20261208;

  const rng = createMulberry32(seed);
  const dt = 1 / 365;
  const sqrtDt = Math.sqrt(dt);
  const halfPaths = paths / 2;

  // Shared market risk factors (paths × horizonDays)
  const jlpPriceRetGrid = new Float32Array(paths * horizonDays); // daily price return of JLP basket ex-fees
  const jlpFeeApyGrid = new Float32Array(paths * horizonDays); // annualized fee APY (%)
  const kamBorrowGrid = new Float32Array(paths * horizonDays);
  const mfiBorrowGrid = new Float32Array(paths * horizonDays);

  // Realistic JLP basket dynamics:
  // ~65% SOL/ETH/BTC + 35% USDC/USDT => ~38% annualized USD basket volatility (fat-tailed t(5)),
  // zero speculative price drift assumed (neutral market test so yield carry & drawdown risk dominate honestly!).
  const annualBasketVol = 0.38;
  const liveFeeApy = market.jlpLiveApyPct;
  const longRunFeeApy = Math.min(liveFeeApy, 24.0); // conservative cyclical mean reversion
  const kamBaseU = market.venues.kaminoJlp.usdcUtilizationPct;
  const kamBaseB = market.venues.kaminoJlp.usdcBorrowApyPct;
  const mfiBaseU = market.venues.marginfi.usdcUtilizationPct;
  const mfiBaseB = market.venues.marginfi.usdcBorrowApyPct;

  for (let p = 0; p < halfPaths; p++) {
    const pA = p * 2;
    const pB = p * 2 + 1;
    let feeA = liveFeeApy;
    let feeB = liveFeeApy;
    let uKA = kamBaseU;
    let uKB = kamBaseU;
    let uMA = mfiBaseU;
    let uMB = mfiBaseU;

    for (let d = 0; d < horizonDays; d++) {
      const [zP, zU] = boxMullerPair(rng);
      const tP = studentT5Unit(rng, zP);
      const tPAnti = studentT5Unit(rng, -zP);

      // Daily basket return (log-normal with -0.5*sigma^2*dt drift so E[price] = 1.0 neutral!)
      const rA = Math.exp(-0.5 * annualBasketVol * annualBasketVol * dt + annualBasketVol * sqrtDt * tP) - 1;
      const rB = Math.exp(-0.5 * annualBasketVol * annualBasketVol * dt + annualBasketVol * sqrtDt * tPAnti) - 1;

      // Fee APY mean-reverts toward conservative longRunFeeApy, with temporary spikes on high-vol days
      const volBoostA = Math.abs(tP) > 1.8 ? 4.5 : 0;
      const volBoostB = Math.abs(tPAnti) > 1.8 ? 4.5 : 0;
      feeA = clamp(feeA + 2.5 * (longRunFeeApy + volBoostA - feeA) * dt + 8.0 * sqrtDt * zU, 8.0, 65.0);
      feeB = clamp(feeB + 2.5 * (longRunFeeApy + volBoostB - feeB) * dt + 8.0 * sqrtDt * -zU, 8.0, 65.0);

      // USDC borrow utilization (can surge in bull rallies when traders leverage long!)
      const bullSurgeA = rA > 0.03 ? 2.5 : 0;
      const bullSurgeB = rB > 0.03 ? 2.5 : 0;
      uKA = clamp(uKA + 6.0 * (kamBaseU - uKA) * dt + 10.0 * sqrtDt * (0.5 * zP + 0.86 * zU) + bullSurgeA, 45, 96.5);
      uKB = clamp(uKB + 6.0 * (kamBaseU - uKB) * dt + 10.0 * sqrtDt * (-0.5 * zP - 0.86 * zU) + bullSurgeB, 45, 96.5);
      uMA = clamp(uMA + 6.0 * (mfiBaseU - uMA) * dt + 10.0 * sqrtDt * (0.5 * zP + 0.86 * zU) + bullSurgeA, 45, 96.5);
      uMB = clamp(uMB + 6.0 * (mfiBaseU - uMB) * dt + 10.0 * sqrtDt * (-0.5 * zP - 0.86 * zU) + bullSurgeB, 45, 96.5);

      const iA = pA * horizonDays + d;
      const iB = pB * horizonDays + d;
      jlpPriceRetGrid[iA] = rA;
      jlpPriceRetGrid[iB] = rB;
      jlpFeeApyGrid[iA] = feeA;
      jlpFeeApyGrid[iB] = feeB;
      kamBorrowGrid[iA] = computeKinkedBorrowApyPct(uKA, kamBaseU, kamBaseB, 90.0);
      kamBorrowGrid[iB] = computeKinkedBorrowApyPct(uKB, kamBaseU, kamBaseB, 90.0);
      mfiBorrowGrid[iA] = computeKinkedBorrowApyPct(uMA, mfiBaseU, mfiBaseB, 90.0);
      mfiBorrowGrid[iB] = computeKinkedBorrowApyPct(uMB, mfiBaseU, mfiBaseB, 90.0);
    }
  }

  const rtFrac = market.roundTripLossBps / 10_000;
  const rfUsdPct = 4.5; // T-bill / idle USDC risk-free rate for USD Sharpe/Sortino

  const evaluations: JlpStrategyEvaluation[] = JLP_STRATEGY_SPECS.map((spec) => {
    const isKamino = spec.venue === 'kamino_jlp';
    const isMarginfi = spec.venue === 'marginfi';
    const liveBorrowApy = isKamino
      ? market.venues.kaminoJlp.usdcBorrowApyPct
      : isMarginfi
        ? market.venues.marginfi.usdcBorrowApyPct
        : 0;
    const liveUtil = isKamino
      ? market.venues.kaminoJlp.usdcUtilizationPct
      : isMarginfi
        ? market.venues.marginfi.usdcUtilizationPct
        : 0;
    const maintLtv = isKamino
      ? market.venues.kaminoJlp.maintLtv
      : isMarginfi
        ? market.venues.marginfi.maintWt
        : null;

    const initLtvPct = spec.targetLeverage > 1 ? roundTo(((spec.targetLeverage - 1) / spec.targetLeverage) * 100, 1) : 0;
    const crashToLiquidationPct = computeCrashToLiquidationPct(spec.targetLeverage, maintLtv);
    const headlineFeeApyPct =
      spec.kind === 'spot_1x'
        ? roundTo(market.jlpLiveApyPct, 2)
        : roundTo(spec.targetLeverage * market.jlpLiveApyPct - (spec.targetLeverage - 1) * liveBorrowApy, 2);
    const entryExitFrictionPct = roundTo(spec.targetLeverage * rtFrac * 100, 3);

    const finalReturns = new Float64Array(paths);
    const maxDds = new Float64Array(paths);
    let liqCount = 0;
    let loseMoneyCount = 0;
    let rebalTotal = 0;

    for (let p = 0; p < paths; p++) {
      // Explicit collateral (USD) and debt (USDC) accounting so LTV evolves accurately with JLP price moves!
      let equity = 1.0 * (1 - spec.targetLeverage * rtFrac * 0.5);
      let collateralUsd = equity * spec.targetLeverage;
      let debtUsd = collateralUsd - equity;
      let peak = equity;
      let maxDd = 0;
      let liquidated = false;
      let daysSinceFlip = 999;

      const rowOff = p * horizonDays;
      for (let d = 0; d < horizonDays; d++) {
        const idx = rowOff + d;
        const priceRet = jlpPriceRetGrid[idx]!;
        const feeApy = jlpFeeApyGrid[idx]!;
        const borrowApy = isMarginfi ? mfiBorrowGrid[idx]! : kamBorrowGrid[idx]!;
        daysSinceFlip++;

        // Accrue 1 day of JLP price move + fee compounding + USDC debt interest (no look-ahead)
        const feeDaily = Math.pow(1 + feeApy / 100, 1 / 365) - 1;
        const borrowDaily = Math.pow(1 + borrowApy / 100, 1 / 365) - 1;

        collateralUsd = Math.max(0, collateralUsd * (1 + priceRet) * (1 + feeDaily));
        debtUsd = debtUsd * (1 + borrowDaily);
        equity = collateralUsd - debtUsd;

        // Check forced liquidation
        if (debtUsd > 1e-6 && maintLtv) {
          const curLtv = collateralUsd > 1e-6 ? debtUsd / collateralUsd : 10;
          if (curLtv >= maintLtv || equity <= 0.02) {
            liquidated = true;
            // Liquidation penalty: 7% haircut on collateral + debt closed
            const postLiqEquity = Math.max(0.02, collateralUsd * 0.93 - debtUsd);
            equity = postLiqEquity;
            collateralUsd = postLiqEquity;
            debtUsd = 0;
          }
        }

        if (equity > peak) peak = equity;
        const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 100;
        if (dd > maxDd) maxDd = dd;

        // End-of-day guarded auto-delever / re-entry
        if (spec.kind === 'guarded_loop' && !liquidated && equity > 0.05) {
          const curLtvPct = collateralUsd > 1e-6 ? (debtUsd / collateralUsd) * 100 : 0;
          const isLevered = debtUsd > 1e-6;
          if (
            isLevered &&
            ((spec.deleverLtvPct !== null && curLtvPct >= spec.deleverLtvPct) || borrowApy >= spec.maxBorrowApyPct)
          ) {
            // Atomic flash-delever back to 1x JLP (pay exit swap spread on sold collateral)
            const swapCost = debtUsd * (rtFrac * 0.5) * 1.5;
            equity = Math.max(0.02, equity - swapCost);
            collateralUsd = equity;
            debtUsd = 0;
            daysSinceFlip = 0;
            rebalTotal++;
          } else if (
            !isLevered &&
            daysSinceFlip >= spec.minHoldDays &&
            borrowApy <= spec.maxBorrowApyPct - 3.0 &&
            feeApy - borrowApy >= 10.0
          ) {
            // Re-enter target leverage cleanly
            const addDebt = equity * (spec.targetLeverage - 1);
            const swapCost = addDebt * (rtFrac * 0.5);
            equity = Math.max(0.02, equity - swapCost);
            collateralUsd = equity * spec.targetLeverage;
            debtUsd = collateralUsd - equity;
            daysSinceFlip = 0;
            rebalTotal++;
          }
        }
      }

      // Final exit back to USDC
      const exitCost = collateralUsd * (rtFrac * 0.5);
      const finalEquity = Math.max(0.02, equity - exitCost);
      const annReturnPct = (Math.pow(finalEquity, 365 / horizonDays) - 1) * 100;
      finalReturns[p] = annReturnPct;
      maxDds[p] = maxDd;
      if (liquidated) liqCount++;
      if (finalEquity < 1.0) loseMoneyCount++;
    }

    const sortedR = Array.from(finalReturns).sort((a, b) => a - b);
    const sortedDd = Array.from(maxDds).sort((a, b) => a - b);
    const meanRet = sortedR.reduce((s, x) => s + x, 0) / paths;
    const medianRet = sortedR[Math.floor(paths * 0.5)]!;
    const p05Ret = sortedR[Math.floor(paths * 0.05)]!;
    const p95Ret = sortedR[Math.floor(paths * 0.95)]!;
    const volPct = Math.sqrt(sortedR.reduce((s, x) => s + (x - meanRet) ** 2, 0) / Math.max(1, paths - 1));
    const ddP95 = sortedDd[Math.floor(paths * 0.95)]!;

    let downSq = 0;
    for (let p = 0; p < paths; p++) {
      const diff = finalReturns[p]! - rfUsdPct;
      if (diff < 0) downSq += diff * diff;
    }
    const downDev = Math.sqrt(downSq / paths);
    const usdSharpe = volPct > 0.5 ? (meanRet - rfUsdPct) / volPct : 0;
    const usdSortino = downDev > 0.5 ? (meanRet - rfUsdPct) / downDev : 0;
    const probLoseMoneyPct = (loseMoneyCount / paths) * 100;
    const liquidationRatePct = (liqCount / paths) * 100;

    // Risk-adjusted USD score (0..98) calibrated below zero-USD-risk SOL loops (~80-90)
    // while cleanly separating healthy guarded JLP (50-68) from liquidation traps (0-25).
    const scoreRaw =
      62 +
      clamp(usdSharpe, -2, 2.5) * 14.0 +
      clamp(usdSortino, -2, 3.5) * 5.5 +
      clamp(medianRet, -40, 80) * 0.32 +
      clamp(p05Ret, -80, 20) * 0.22 -
      ddP95 * 0.28 -
      probLoseMoneyPct * 0.28 -
      liquidationRatePct * 3.8;

    return {
      spec,
      denomination: 'USD' as const,
      riskProfile: 'usd_crypto_beta_and_liquidation' as const,
      liveMetrics: {
        venue: spec.venue,
        jlpFeeApyPct: market.jlpLiveApyPct,
        usdcBorrowApyPct: roundTo(liveBorrowApy, 2),
        usdcUtilizationPct: roundTo(liveUtil, 1),
        initLtvPct,
        maintLtvPct: maintLtv !== null ? roundTo(maintLtv * 100, 1) : null,
        crashToLiquidationPct,
        headlineFeeApyPct,
        entryExitFrictionPct,
      },
      simulation: {
        paths,
        horizonDays,
        realizedMeanUsdReturnPct: roundTo(meanRet, 1),
        medianUsdReturnPct: roundTo(medianRet, 1),
        p05UsdReturnPct: roundTo(p05Ret, 1),
        p95UsdReturnPct: roundTo(p95Ret, 1),
        usdVolatilityPct: roundTo(volPct, 1),
        maxUsdDrawdownP95Pct: roundTo(ddP95, 1),
        usdSharpe: roundTo(usdSharpe, 2),
        usdSortino: roundTo(usdSortino, 2),
        probLoseMoneyPct: roundTo(probLoseMoneyPct, 1),
        liquidationRatePct: roundTo(liquidationRatePct, 2),
        avgRebalancesPerYear: roundTo((rebalTotal / paths) * (365 / horizonDays), 1),
        riskAdjustedScore: roundTo(clamp(scoreRaw, 0, 98.0), 1),
      },
      condensation: {
        status: 'pruned' as const,
        role: null,
        rank: 0,
        rationale: '',
      },
    };
  });

  evaluations.sort((a, b) => b.simulation.riskAdjustedScore - a.simulation.riskAdjustedScore);
  evaluations.forEach((ev, idx) => {
    ev.condensation.rank = idx + 1;
  });

  // Condense to Top 2 JLP Winners: #1 Best Levered JLP passing liquidation gate (<3% liq), + 1x Spot JLP baseline
  const selected = new Set<JlpLoopStrategyId>();
  const bestLevered = evaluations.find(
    (e) => e.spec.kind !== 'spot_1x' && e.simulation.liquidationRatePct <= 3.0 && e.simulation.usdSharpe > 0.35,
  );
  if (bestLevered) {
    selected.add(bestLevered.spec.id);
    bestLevered.condensation.status = 'winner';
    bestLevered.condensation.role = 'levered_jlp_winner';
    bestLevered.condensation.rationale =
      `Top risk-adjusted Levered JLP (Score ${bestLevered.simulation.riskAdjustedScore}, Median ${bestLevered.simulation.medianUsdReturnPct >= 0 ? '+' : ''}${bestLevered.simulation.medianUsdReturnPct}% USD, Sharpe ${bestLevered.simulation.usdSharpe}, ${bestLevered.simulation.liquidationRatePct}% liq rate vs ${bestLevered.liveMetrics.crashToLiquidationPct}% crash buffer).`;
  }

  const spotBaseline = evaluations.find((e) => e.spec.kind === 'spot_1x');
  if (spotBaseline) {
    selected.add(spotBaseline.spec.id);
    spotBaseline.condensation.status = 'winner';
    spotBaseline.condensation.role = 'spot_jlp_baseline';
    spotBaseline.condensation.rationale =
      `Zero-liquidation JLP baseline (Score ${spotBaseline.simulation.riskAdjustedScore}, Median ${spotBaseline.simulation.medianUsdReturnPct >= 0 ? '+' : ''}${spotBaseline.simulation.medianUsdReturnPct}% USD, Sharpe ${spotBaseline.simulation.usdSharpe}, 0% liquidation risk).`;
  }

  for (const ev of evaluations) {
    if (selected.has(ev.spec.id)) continue;
    const reasons: string[] = [];
    if (ev.simulation.liquidationRatePct > 3.0) {
      reasons.push(`excessive liquidation blowup risk (${ev.simulation.liquidationRatePct}% paths liquidated; only ${ev.liveMetrics.crashToLiquidationPct}% crash buffer)`);
    }
    if (ev.simulation.maxUsdDrawdownP95Pct > 65) {
      reasons.push(`severe P95 USD drawdown (${ev.simulation.maxUsdDrawdownP95Pct}%)`);
    }
    if (reasons.length === 0) {
      reasons.push(`dominated on USD risk-adjusted score (${ev.simulation.riskAdjustedScore}) and Sharpe (${ev.simulation.usdSharpe}) by condensed JLP winners`);
    }
    ev.condensation.rationale = `Pruned: ${reasons.join('; ')}.`;
  }

  return {
    version: JLP_LOOP_ENGINE_VERSION,
    generatedAt: new Date().toISOString(),
    denomination: 'USD',
    principalUsd,
    paths,
    horizonDays,
    market,
    condensedWinners: evaluations.filter((e) => e.condensation.status === 'winner'),
    prunedStrategies: evaluations.filter((e) => e.condensation.status === 'pruned'),
    allStrategies: evaluations,
  };
}

export async function buildJlpLoopExecutionPlan(params: {
  strategyId: JlpLoopStrategyId;
  action: 'enter' | 'unwind';
  principalUsd: number;
  targetLeverage?: number;
  market?: JlpMarketSnapshot;
}): Promise<JlpExecutionPlan> {
  const spec = JLP_STRATEGY_SPECS.find((s) => s.id === params.strategyId);
  if (!spec) throw new Error(`Unknown JLP loop strategy: ${params.strategyId}`);

  const principalUsd = clamp(Number(params.principalUsd), 100, 10_000_000);
  const market = params.market ?? (await fetchLiveJlpMarketSnapshot());

  const isKamino = spec.venue === 'kamino_jlp';
  const isMarginfi = spec.venue === 'marginfi';
  const maxSafeLev = isKamino ? 4.0 : isMarginfi ? 1.9 : 1.0;
  const targetLeverage =
    spec.kind === 'spot_1x'
      ? 1.0
      : roundTo(clamp(params.targetLeverage ?? spec.targetLeverage, 1.0, maxSafeLev), 2);

  const liveBorrowApy = isKamino
    ? market.venues.kaminoJlp.usdcBorrowApyPct
    : isMarginfi
      ? market.venues.marginfi.usdcBorrowApyPct
      : 0;
  const maintLtv = isKamino
    ? market.venues.kaminoJlp.maintLtv
    : isMarginfi
      ? market.venues.marginfi.maintWt
      : null;

  const flashLoanUsdc = roundTo(Math.max(0, (targetLeverage - 1) * principalUsd), 2);
  const totalCollateralUsd = roundTo(principalUsd * targetLeverage, 2);
  const totalDebtUsdc = flashLoanUsdc;
  const expectedLtvPct = totalCollateralUsd > 0 ? roundTo((totalDebtUsdc / totalCollateralUsd) * 100, 2) : 0;
  const healthFactor =
    totalDebtUsdc > 0 && maintLtv ? roundTo((totalCollateralUsd * maintLtv) / totalDebtUsdc, 3) : null;
  const crashToLiquidationPct = computeCrashToLiquidationPct(targetLeverage, maintLtv);

  const rtFrac = market.roundTripLossBps / 10_000;
  const estimatedRoundTripFrictionUsd = roundTo(totalCollateralUsd * rtFrac, 2);
  const estimatedRoundTripFrictionPct = roundTo((estimatedRoundTripFrictionUsd / principalUsd) * 100, 3);

  const liveHeadlineApyPct =
    targetLeverage <= 1.01
      ? market.jlpLiveApyPct
      : roundTo(targetLeverage * market.jlpLiveApyPct - (targetLeverage - 1) * liveBorrowApy, 2);
  const excessPct = liveHeadlineApyPct - market.jlpLiveApyPct;
  const breakevenDays =
    targetLeverage <= 1.01
      ? roundTo((estimatedRoundTripFrictionPct / Math.max(0.5, market.jlpLiveApyPct)) * 365, 1)
      : excessPct > 0.5
        ? roundTo((((targetLeverage - 1) * rtFrac * 100) / excessPct) * 365, 1)
        : null;

  let gateStatus: JlpExecutionPlan['gateStatus'] = 'caution_high_volatility';
  let gateReason = `Cross-asset USD risk: JLP carries ~38% annualized basket volatility (${crashToLiquidationPct ?? '∞'}% drop to liquidation).`;
  const warnings: string[] = [
    'JLP is ~65% SOL/ETH/BTC + 35% stablecoins — unlike SOL-only loops, USD crypto drops can trigger liquidation.',
  ];

  if (targetLeverage <= 1.01) {
    gateStatus = 'approved';
    gateReason = 'Zero-debt 1x JLP spot — earns full Jupiter Perps fee APY with zero liquidation risk.';
  } else if (crashToLiquidationPct !== null && crashToLiquidationPct < 25) {
    gateStatus = 'blocked_liquidation_risk';
    gateReason = `High liquidation risk: only a ${crashToLiquidationPct}% JLP drop liquidates ${targetLeverage}x leverage. Cap leverage <= 2.0x with auto-delever.`;
    warnings.push(gateReason);
  }

  const venueLabel = isKamino ? 'Kamino JLP Market' : isMarginfi ? 'Marginfi Main' : 'Jupiter Spot';
  const usdcPool = isKamino ? KAMINO_JLP_USDC_RESERVE : isMarginfi ? MARGINFI_MAIN_USDC_BANK : null;
  const jlpPool = isKamino ? KAMINO_JLP_COLLATERAL_RESERVE : isMarginfi ? MARGINFI_JLP_BANK : JLP_MINT;
  const estJlpQty = roundTo(totalCollateralUsd / Math.max(0.2, market.jlpPriceUsd), 4);

  const legs: SolLoopExecutionLeg[] = [];
  if (params.action === 'enter') {
    if (targetLeverage <= 1.01) {
      legs.push({
        step: 1,
        action: 'swap_jupiter',
        protocol: 'Jupiter v6',
        assetIn: 'USDC',
        assetOut: 'JLP',
        amountIn: principalUsd,
        estimatedAmountOut: estJlpQty,
        poolOrBank: JLP_MINT,
        note: `Direct 1x swap $${principalUsd.toLocaleString()} USDC -> ~${estJlpQty} JLP (${(market.roundTripLossBps / 2).toFixed(1)} bps est. half-spread).`,
      });
    } else {
      legs.push(
        {
          step: 1,
          action: 'flash_borrow',
          protocol: venueLabel,
          assetIn: 'USDC',
          assetOut: 'USDC',
          amountIn: flashLoanUsdc,
          estimatedAmountOut: flashLoanUsdc,
          poolOrBank: usdcPool,
          note: `Flash-borrow $${flashLoanUsdc.toLocaleString()} USDC to reach ${targetLeverage}x JLP exposure atomically.`,
        },
        {
          step: 2,
          action: 'swap_jupiter',
          protocol: 'Jupiter v6',
          assetIn: 'USDC',
          assetOut: 'JLP',
          amountIn: totalCollateralUsd,
          estimatedAmountOut: estJlpQty,
          poolOrBank: JLP_MINT,
          note: `Swap $${totalCollateralUsd.toLocaleString()} USDC into ~${estJlpQty} JLP via ${market.roundTripRoutes.slice(0, 3).join(' + ') || 'Jupiter'}.`,
        },
        {
          step: 3,
          action: 'deposit_collateral',
          protocol: venueLabel,
          assetIn: 'JLP',
          assetOut: 'JLP Collateral',
          amountIn: estJlpQty,
          estimatedAmountOut: estJlpQty,
          poolOrBank: jlpPool,
          note: `Deposit ~${estJlpQty} JLP collateral into ${venueLabel}.`,
        },
        {
          step: 4,
          action: 'borrow_usdc',
          protocol: venueLabel,
          assetIn: 'JLP Collateral',
          assetOut: 'USDC Debt',
          amountIn: totalDebtUsdc,
          estimatedAmountOut: totalDebtUsdc,
          poolOrBank: usdcPool,
          note: `Borrow $${totalDebtUsdc.toLocaleString()} USDC at ${liveBorrowApy.toFixed(2)}% live APY (${expectedLtvPct}% LTV, ${crashToLiquidationPct}% crash buffer).`,
        },
        {
          step: 5,
          action: 'repay_flash',
          protocol: venueLabel,
          assetIn: 'USDC',
          assetOut: 'Flash Closed',
          amountIn: flashLoanUsdc,
          estimatedAmountOut: flashLoanUsdc,
          poolOrBank: usdcPool,
          note: 'Repay atomic USDC flash loan within the same transaction.',
        },
      );
    }
  } else {
    const exitSwapFrictionUsd = roundTo(totalCollateralUsd * rtFrac * 0.5, 2);
    const swapOutUsdc = roundTo(totalCollateralUsd - exitSwapFrictionUsd, 2);
    if (targetLeverage <= 1.01) {
      legs.push({
        step: 1,
        action: 'swap_jupiter',
        protocol: 'Jupiter v6',
        assetIn: 'JLP',
        assetOut: 'USDC',
        amountIn: estJlpQty,
        estimatedAmountOut: swapOutUsdc,
        poolOrBank: JLP_MINT,
        note: `Exit 1x JLP back to $${swapOutUsdc.toLocaleString()} USDC.`,
      });
    } else {
      legs.push(
        {
          step: 1,
          action: 'flash_borrow',
          protocol: venueLabel,
          assetIn: 'USDC',
          assetOut: 'USDC',
          amountIn: totalDebtUsdc,
          estimatedAmountOut: totalDebtUsdc,
          poolOrBank: usdcPool,
          note: `Flash-borrow $${totalDebtUsdc.toLocaleString()} USDC to clear entire debt atomically.`,
        },
        {
          step: 2,
          action: 'repay_debt',
          protocol: venueLabel,
          assetIn: 'USDC',
          assetOut: 'Zero Debt',
          amountIn: totalDebtUsdc,
          estimatedAmountOut: totalDebtUsdc,
          poolOrBank: usdcPool,
          note: `Repay $${totalDebtUsdc.toLocaleString()} USDC debt on ${venueLabel}.`,
        },
        {
          step: 3,
          action: 'withdraw_collateral',
          protocol: venueLabel,
          assetIn: 'JLP Collateral',
          assetOut: 'JLP',
          amountIn: estJlpQty,
          estimatedAmountOut: estJlpQty,
          poolOrBank: jlpPool,
          note: `Withdraw ~${estJlpQty} JLP free of debt.`,
        },
        {
          step: 4,
          action: 'swap_jupiter',
          protocol: 'Jupiter v6',
          assetIn: 'JLP',
          assetOut: 'USDC',
          amountIn: estJlpQty,
          estimatedAmountOut: swapOutUsdc,
          poolOrBank: JLP_MINT,
          note: `Swap JLP back to $${swapOutUsdc.toLocaleString()} USDC via Jupiter.`,
        },
        {
          step: 5,
          action: 'repay_flash',
          protocol: venueLabel,
          assetIn: 'USDC',
          assetOut: 'Net USDC Returned',
          amountIn: totalDebtUsdc,
          estimatedAmountOut: roundTo(swapOutUsdc - totalDebtUsdc, 2),
          poolOrBank: usdcPool,
          note: `Repay $${totalDebtUsdc.toLocaleString()} USDC flash loan; net $${roundTo(swapOutUsdc - totalDebtUsdc, 2).toLocaleString()} USDC returned.`,
        },
      );
    }
  }

  return {
    version: JLP_LOOP_ENGINE_VERSION,
    generatedAt: new Date().toISOString(),
    strategyId: spec.id,
    strategyName: spec.name,
    action: params.action,
    denomination: 'USD',
    venue: spec.venue,
    principalUsd,
    targetLeverage,
    flashLoanUsdc,
    totalCollateralUsd,
    totalDebtUsdc,
    expectedLtvPct,
    healthFactor,
    crashToLiquidationPct,
    liveHeadlineApyPct,
    liveBorrowApyPct: liveBorrowApy,
    liveJlpFeeApyPct: market.jlpLiveApyPct,
    estimatedRoundTripFrictionUsd,
    estimatedRoundTripFrictionPct,
    breakevenDays,
    gateStatus,
    gateReason,
    atomicFlashSupported: isKamino || isMarginfi,
    legs,
    warnings,
  };
}
