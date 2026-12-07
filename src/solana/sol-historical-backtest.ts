import { BoundedTtlCache } from '../server/cache.js';
import { redactRpcUrl } from '../scanner/rpc.js';

export const SOL_HISTORICAL_BACKTEST_VERSION = 'turgalium-sol-hist-backtest-v1';

export const DEFILLAMA_SOL_HISTORICAL_POOLS = {
  JitoSOL: '0e7d0722-9054-4907-8593-567b353c0900',
  mSOL: 'b3f93865-5ec8-4662-90a0-11808e0aa2bd',
  jupSOL: '52bd72a7-9e81-4112-abb4-71673e8de9bf',
  INF: '3075a746-bdd1-4aac-bcd5-b035abee2622',
  kaminoSOL: '525b2dab-ea6a-4cbc-a07f-84ce561d1f83',
  marginfiSOL: 'e50fcaac-4200-476b-873c-aa3bcba0b35b',
  kaminoUSDC: 'd2141a59-c199-4be7-8d4b-c8223954836b',
} as const;

export type SolHistoricalStrategyId =
  | 'tg-sol-regime-flip'
  | 'tg-sol-ema-jupsol-7_5x'
  | 'tg-sol-zerolev-flip'
  | 'tg-sol-ema-msol-7_5x'
  | 'spot-jupsol-1x'
  | 'spot-inf-1x'
  | 'spot-jitosol-1x'
  | 'legacy-native-validator'
  | 'legacy-exchange-staking'
  | 'legacy-idle-sol'
  | 'static-kamino-jupsol-6x'
  | 'static-kamino-jitosol-6x';

export interface HistoricalDayRates {
  day: string;
  jito: number;
  msol: number;
  jupsol: number;
  inf: number;
  kaminoSupply: number;
  kaminoBorrow: number;
  marginfiSupply: number;
  marginfiBorrow: number;
  /** Optional real daily SOL/USD closing price (from Binance.US klines) for exact USD market-return attribution. */
  solPriceUsd?: number;
  /** Optional real daily Kamino USDC supply APY (%) for All-Weather cash-leg & 50/50 benchmark backtesting. */
  kaminoUsdcApy?: number;
  /** Optional real daily BTC/USD closing price (from Binance.US klines). */
  btcPriceUsd?: number;
  /** Optional real daily S&P 500 SPY adjusted closing price (from Yahoo Finance). */
  spyPriceUsd?: number;
}

export interface AllWeatherBenchmarkRow {
  id:
    | 'tg-sol-all-weather-30-60'
    | 'bench-50-50-staked-sol-usdc'
    | 'bench-kamino-usdc-cash'
    | 'bench-legacy-native-sol'
    | 'bench-spot-btc'
    | 'bench-sp500-spy';
  label: string;
  role: 'strategy' | 'primary_benchmark' | 'cash_floor' | 'crypto_benchmark' | 'macro_benchmark';
  bullLegPct: number;
  bearLegPct: number;
  fullCyclePct: number;
  cagrPct: number;
  endUsdPer10k: number;
  maxDrawdownPct: number;
  usdSharpe: number;
  calmarRatio: number;
  endSolPer10k: number;
  flips: number;
  usdCurve: Array<{ day: string; usd: number }>;
}

export interface AllWeatherGateResult {
  id: string;
  label: string;
  passed: boolean;
  summary: string;
}

export interface SolYieldBenchmarkRow {
  id:
    | 'tg-sol-ema-jupsol-7_5x'
    | 'tg-sol-regime-flip'
    | 'tg-sol-zerolev-flip'
    | 'spot-jupsol-1x'
    | 'spot-jitosol-1x'
    | 'legacy-native-validator'
    | 'legacy-exchange-staking'
    | 'static-kamino-jupsol-6x';
  label: string;
  role: 'strategy' | 'companion_strategy' | 'lst_benchmark' | 'legacy_benchmark' | 'control_trap';
  bullSolCagrPct: number;
  bearSolCagrPct: number;
  fullSolCagrPct: number;
  endSolPer100: number;
  extraSolVsLegacyNative: number;
  maxSolDrawdownPct: number;
  stressSolCagrPct: number;
  flips: number;
  solCurve: Array<{ day: string; sol: number }>;
}

export interface SolYieldScorecard {
  strategyId: 'tg-sol-ema-jupsol-7_5x';
  strategyName: string;
  liveSignal: {
    asOfDate: string;
    mode: 'LOOP_7_5X' | 'SPOT_1X_JUPSOL';
    jupSolApyPct: number;
    kaminoBorrowApyPct: number;
    kaminoSupplyApyPct: number;
    emaSpreadPct: number;
    spotSpreadPct: number;
    daysInCurrentMode: number;
    lastFlipDate: string | null;
    recommendedAction: string;
  };
  cycleSplit: {
    splitMode: 'sol_price_cycle' | 'walk_forward_halves';
    splitDate: string;
    peakSolUsd: number | null;
    bullDays: number;
    bullSolPriceChangePct: number | null;
    bullAvgJupSolApyPct: number;
    bullAvgKaminoBorrowPct: number;
    bearDays: number;
    bearSolPriceChangePct: number | null;
    bearAvgJupSolApyPct: number;
    bearAvgKaminoBorrowPct: number;
  };
  strategy: SolYieldBenchmarkRow;
  rows: SolYieldBenchmarkRow[];
  gates: AllWeatherGateResult[];
  gatesPassedCount: number;
  gatesTotalCount: number;
}

export interface AllWeatherScorecard {
  strategyId: 'tg-sol-all-weather-30-60';
  strategyName: string;
  liveSignal: {
    asOfDate: string;
    regime: 'BULL_SOL_REGIME_FLIP' | 'BEAR_USDC_YIELD';
    solPriceUsd: number;
    ema30Usd: number;
    ema60Usd: number;
    emaSpreadPct: number;
    daysInCurrentRegime: number;
    lastFlipDate: string | null;
    recommendedAction: string;
  };
  cycleSplit: {
    peakDate: string;
    peakSolUsd: number;
    bullLegDays: number;
    bullLegSolPct: number;
    bearLegDays: number;
    bearLegSolPct: number;
  };
  strategy: AllWeatherBenchmarkRow;
  benchmarks: AllWeatherBenchmarkRow[];
  gates: AllWeatherGateResult[];
  gatesPassedCount: number;
  gatesTotalCount: number;
}

export interface MarketBenchmarkSummary {
  source: 'binance_us_daily_klines';
  solStartUsd: number;
  solEndUsd: number;
  solHighUsd: number;
  solLowUsd: number;
  solSpotReturnPct: number;
  solSpotEndUsdPer10k: number;
  solSpotMaxDrawdownPct: number;
  btcReturnPct: number | null;
  btcEndUsdPer10k: number | null;
  ethReturnPct: number | null;
  ethEndUsdPer10k: number | null;
}

export interface HistoricalUsdMetrics {
  /** Ending USD value of $10,000 initially deployed into SOL at startDate. */
  endUsdPer10k: number;
  usdTotalReturnPct: number;
  usdMaxDrawdownPct: number;
  /** Real USD return minus Idle Spot SOL market return (percentage points). */
  usdAlphaVsSpotSolPct: number;
  /** Dollar advantage per $10,000 over holding idle spot SOL. */
  extraUsdPer10kVsSpot: number;
  /** Dollar advantage per $10,000 over Legacy Native Validator Staking (5% fee). */
  extraUsdPer10kVsLegacyNative: number;
  /** Dollar advantage per $10,000 over Legacy Exchange Staking (Coinbase 35% fee). */
  extraUsdPer10kVsExchangeStaking: number;
  /** Value of stacked SOL if SOL simply rebounds back to startDate entry price. */
  reboundValueAtStartPriceUsd: number;
}

export interface HistoricalBacktestMetrics {
  cagrPct: number;
  totalReturnPct: number;
  endSolPer100: number;
  maxDrawdownPct: number;
  annVolPct: number;
  solSharpe: number;
  negDays: number;
  flips: number;
  flipsPerYear: number;
  loopTimePct: number;
  lendTimePct: number;
}

export interface SolHistoricalStrategyResult {
  id: SolHistoricalStrategyId;
  name: string;
  shortLabel: string;
  kind: 'regime_flip' | 'ema_guarded_loop' | 'zero_lev_flip' | 'spot_1x' | 'legacy_benchmark' | 'static_loop';
  maxLeverage: number;
  description: string;
  fullHistory: HistoricalBacktestMetrics;
  last365d: HistoricalBacktestMetrics;
  usdMetrics: HistoricalUsdMetrics | null;
  alphaVsLegacy: {
    extraSolPer100VsIdle: number;
    extraSolPer100VsExchangeStaking: number;
    extraSolPer100VsNativeValidator: number;
  };
  walkForward: {
    window1CagrPct: number;
    window1MaxDdPct: number;
    window2CagrPct: number;
    window2MaxDdPct: number;
  };
  stressTest: {
    label: string;
    cagrPct: number;
    maxDrawdownPct: number;
  };
  riskAdjustedScore: number;
  condensation: {
    status: 'winner' | 'benchmark' | 'pruned';
    role: 'all_weather_flip' | 'guarded_loop_alpha' | 'zero_leverage_king' | null;
    rank: number;
    rationale: string;
  };
  equityCurve: Array<{ day: string; sol: number; usd?: number }>;
}

export interface SolHistoricalBacktestResponse {
  version: string;
  generatedAt: string;
  source: 'defillama_historical_charts';
  totalDays: number;
  startDate: string;
  endDate: string;
  window1Range: { start: string; end: string; days: number };
  window2Range: { start: string; end: string; days: number };
  marketBenchmark: MarketBenchmarkSummary | null;
  solYieldScorecard: SolYieldScorecard;
  allWeatherScorecard: AllWeatherScorecard | null;
  regimeStatsLast365d: {
    avgJupSolApyPct: number;
    avgMsolApyPct: number;
    avgJitoSolApyPct: number;
    avgKaminoSolSupplyPct: number;
    avgEstKaminoSolBorrowPct: number;
    negativeLoopCarryDays: number;
    negativeLoopCarryPct: number;
    lendSolBeatsStakingDays: number;
    lendSolBeatsStakingPct: number;
  };
  condensedWinners: SolHistoricalStrategyResult[];
  legacyBenchmarks: SolHistoricalStrategyResult[];
  prunedStrategies: SolHistoricalStrategyResult[];
  allStrategies: SolHistoricalStrategyResult[];
  degradedSources: string[];
}

const HISTORY_CACHE = new BoundedTtlCache<
  string,
  { series: HistoricalDayRates[]; marketExtras: { btcReturnPct: number | null; ethReturnPct: number | null } }
>({
  maxEntries: 4,
  ttlMs: 30 * 60_000, // 30m cache for daily historical series
});

function roundTo(n: number, d = 2): number {
  if (!Number.isFinite(n)) return 0;
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Maps observed Kamino/Marginfi daily SOL lending supply APY to utilization-consistent SOL borrow APY,
 * smoothly and monotonically calibrated against live on-chain ratios (Kamino 3.37% -> 4.62%; Marginfi 4.46% -> 5.12%).
 */
export function estimateKaminoSolBorrowFromSupply(supplyApyPct: number, stressShiftPct = 0): number {
  const s = Math.max(0, supplyApyPct);
  // Smooth monotonic curve: mult decays gently with utilization while keeping d(borrow)/d(supply) > 0 everywhere
  // At s=3.37% -> 4.66%; at s=10% -> 12.80%; at s=30% -> 37.80%
  return s * 1.24 + Math.min(s, 3.5) * 0.14 + stressShiftPct;
}

export function estimateMarginfiSolBorrowFromSupply(supplyApyPct: number, stressShiftPct = 0): number {
  const s = Math.max(0, supplyApyPct);
  // At s=4.46% -> 5.12%; smoothly monotonic everywhere
  return s * 1.12 + Math.min(s, 4.5) * 0.03 + stressShiftPct;
}

async function fetchPoolChart(poolId: string): Promise<Map<string, number>> {
  const url = `https://yields.llama.fi/chart/${encodeURIComponent(poolId)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${redactRpcUrl(url)}`);
    const json = (await res.json()) as { data?: Array<{ timestamp?: string; apy?: number }> };
    const out = new Map<string, number>();
    for (const p of json?.data ?? []) {
      const day = typeof p.timestamp === 'string' ? p.timestamp.slice(0, 10) : '';
      const apy = Number(p.apy);
      if (day && Number.isFinite(apy) && apy >= 0 && apy < 200) {
        out.set(day, apy);
      }
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBinanceDailyCloses(symbol: string, startMs: number): Promise<Map<string, number>> {
  const url = `https://api.binance.us/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&startTime=${startMs}&limit=1000`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${redactRpcUrl(url)}`);
    const rows = (await res.json()) as Array<[number, string, string, string, string]>;
    const out = new Map<string, number>();
    for (const r of rows ?? []) {
      if (!Array.isArray(r) || r.length < 5) continue;
      const day = new Date(Number(r[0])).toISOString().slice(0, 10);
      const close = Number(r[4]);
      if (day && Number.isFinite(close) && close > 0) {
        out.set(day, close);
      }
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooDailyCloses(symbol: string, startMs: number, endMs: number): Promise<Map<string, number>> {
  const period1 = Math.floor((startMs - 7 * 86_400_000) / 1000); // 7d pre-buffer so day 0 has a valid trading close on weekends
  const period2 = Math.floor((endMs + 86_400_000) / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7_000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'user-agent': 'Mozilla/5.0' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${redactRpcUrl(url)}`);
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            adjclose?: Array<{ adjclose?: Array<number | null> }>;
            quote?: Array<{ close?: Array<number | null> }>;
          };
        }>;
      };
    };
    const r0 = json?.chart?.result?.[0];
    const ts = r0?.timestamp ?? [];
    const adj = r0?.indicators?.adjclose?.[0]?.adjclose ?? r0?.indicators?.quote?.[0]?.close ?? [];
    const out = new Map<string, number>();
    for (let i = 0; i < Math.min(ts.length, adj.length); i++) {
      const t = ts[i];
      const px = adj[i];
      if (typeof t === 'number' && typeof px === 'number' && Number.isFinite(px) && px > 0) {
        const day = new Date(t * 1000).toISOString().slice(0, 10);
        out.set(day, px);
      }
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRealSolHistoricalSeries(options?: {
  forceRefresh?: boolean;
}): Promise<{
  series: HistoricalDayRates[];
  marketExtras: { btcReturnPct: number | null; ethReturnPct: number | null };
  degradedSources: string[];
}> {
  const cacheKey = 'defillama-sol-hist:v3';
  if (!options?.forceRefresh) {
    const cached = HISTORY_CACHE.get(cacheKey);
    if (cached && cached.series.length >= 60) {
      return { series: cached.series, marketExtras: cached.marketExtras, degradedSources: [] };
    }
  }

  const degradedSources: string[] = [];
  const entries = Object.entries(DEFILLAMA_SOL_HISTORICAL_POOLS) as Array<
    [keyof typeof DEFILLAMA_SOL_HISTORICAL_POOLS, string]
  >;

  const maps = new Map<keyof typeof DEFILLAMA_SOL_HISTORICAL_POOLS, Map<string, number>>();
  await Promise.all(
    entries.map(async ([key, poolId]) => {
      try {
        maps.set(key, await fetchPoolChart(poolId));
      } catch (err) {
        degradedSources.push(`${key}:${err instanceof Error ? err.message : 'failed'}`);
        maps.set(key, new Map());
      }
    }),
  );

  const jitoMap = maps.get('JitoSOL')!;
  const msolMap = maps.get('mSOL')!;
  const jupMap = maps.get('jupSOL')!;
  const infMap = maps.get('INF')!;
  const kamMap = maps.get('kaminoSOL')!;
  const mfiMap = maps.get('marginfiSOL')!;
  const kamUsdcMap = maps.get('kaminoUSDC')!;

  const commonDays = Array.from(jitoMap.keys())
    .filter((d) => msolMap.has(d) && jupMap.has(d) && kamMap.has(d))
    .sort();

  if (commonDays.length < 60) {
    throw new Error('Insufficient aligned historical DeFiLlama SOL yield series (<60 days); refusing to fabricate backtest.');
  }

  // Fetch real daily SOL, BTC, ETH (Binance.US) and S&P 500 SPY (Yahoo Finance) closing prices
  const firstDay = commonDays[0]!;
  const lastDay = commonDays[commonDays.length - 1]!;
  const startMs = Date.parse(`${firstDay}T00:00:00Z`);
  const endMs = Date.parse(`${lastDay}T23:59:59Z`);
  let solPriceMap = new Map<string, number>();
  let btcPriceMap = new Map<string, number>();
  let spyPriceMap = new Map<string, number>();
  let btcReturnPct: number | null = null;
  let ethReturnPct: number | null = null;

  await Promise.all([
    fetchBinanceDailyCloses('SOLUSDT', startMs)
      .then((m) => {
        solPriceMap = m;
      })
      .catch((err) => degradedSources.push(`sol_usd_klines:${err instanceof Error ? err.message : 'failed'}`)),
    fetchBinanceDailyCloses('BTCUSDT', startMs)
      .then((m) => {
        btcPriceMap = m;
        const p0 = m.get(firstDay);
        const p1 = m.get(lastDay);
        if (p0 && p1 && p0 > 0) btcReturnPct = roundTo(((p1 / p0) - 1) * 100, 2);
      })
      .catch((err) => degradedSources.push(`btc_usd_klines:${err instanceof Error ? err.message : 'failed'}`)),
    fetchBinanceDailyCloses('ETHUSDT', startMs)
      .then((m) => {
        const p0 = m.get(firstDay);
        const p1 = m.get(lastDay);
        if (p0 && p1 && p0 > 0) ethReturnPct = roundTo(((p1 / p0) - 1) * 100, 2);
      })
      .catch((err) => degradedSources.push(`eth_usd_klines:${err instanceof Error ? err.message : 'failed'}`)),
    fetchYahooDailyCloses('SPY', startMs, endMs)
      .then((m) => {
        spyPriceMap = m;
      })
      .catch((err) => degradedSources.push(`spy_yahoo:${err instanceof Error ? err.message : 'failed'}`)),
  ]);

  // Seed initial SPY price from the latest trading day <= firstDay (causal weekend carry-forward)
  let lastKnownSolUsd: number | undefined;
  let lastKnownBtcUsd: number | undefined;
  let lastKnownSpyUsd: number | undefined;
  let lastKnownKamUsdcApy: number | undefined;
  for (const [d, px] of Array.from(spyPriceMap.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    if (d <= firstDay) lastKnownSpyUsd = px;
  }
  for (const [d, apy] of Array.from(kamUsdcMap.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    if (d <= firstDay) lastKnownKamUsdcApy = apy;
  }

  const series: HistoricalDayRates[] = commonDays.map((day) => {
    const jito = jitoMap.get(day)!;
    const msol = msolMap.get(day)!;
    const jupsol = jupMap.get(day)!;
    const inf = infMap.get(day) ?? msol;
    const kaminoSupply = kamMap.get(day)!;
    const marginfiSupply = mfiMap.get(day) ?? kaminoSupply;
    const kaminoUsdcRaw = kamUsdcMap.get(day);
    if (kaminoUsdcRaw !== undefined) lastKnownKamUsdcApy = kaminoUsdcRaw;
    const closeUsd = solPriceMap.get(day);
    if (closeUsd !== undefined) lastKnownSolUsd = closeUsd;
    const btcUsd = btcPriceMap.get(day);
    if (btcUsd !== undefined) lastKnownBtcUsd = btcUsd;
    const spyUsd = spyPriceMap.get(day);
    if (spyUsd !== undefined) lastKnownSpyUsd = spyUsd;
    return {
      day,
      jito,
      msol,
      jupsol,
      inf,
      kaminoSupply,
      kaminoBorrow: estimateKaminoSolBorrowFromSupply(kaminoSupply, 0),
      marginfiSupply,
      marginfiBorrow: estimateMarginfiSolBorrowFromSupply(marginfiSupply, 0),
      ...(lastKnownSolUsd !== undefined ? { solPriceUsd: lastKnownSolUsd } : {}),
      ...(lastKnownKamUsdcApy !== undefined ? { kaminoUsdcApy: lastKnownKamUsdcApy } : {}),
      ...(lastKnownBtcUsd !== undefined ? { btcPriceUsd: lastKnownBtcUsd } : {}),
      ...(lastKnownSpyUsd !== undefined ? { spyPriceUsd: lastKnownSpyUsd } : {}),
    };
  });

  const marketExtras = { btcReturnPct, ethReturnPct };
  if (degradedSources.length === 0) {
    HISTORY_CACHE.set(cacheKey, { series, marketExtras });
  }
  return { series, marketExtras, degradedSources };
}

interface CausalDayPoint {
  today: HistoricalDayRates;
  prev: HistoricalDayRates;
  ema: {
    jupsol: number;
    msol: number;
    kaminoSupply: number;
    kaminoBorrow: number;
    marginfiSupply: number;
    marginfiBorrow: number;
  };
}

function buildCausalTimeline(series: HistoricalDayRates[], borrowStressShift = 0): CausalDayPoint[] {
  const alpha = 2 / (3 + 1); // 3-day EMA (strictly causal: snapshot prior to day t!)
  let emaJup: number | null = null;
  let emaMsol: number | null = null;
  let emaKSup: number | null = null;
  let emaKBor: number | null = null;
  let emaMSup: number | null = null;
  let emaMBor: number | null = null;

  const adjusted: HistoricalDayRates[] =
    borrowStressShift === 0
      ? series
      : series.map((r) => ({
          ...r,
          kaminoBorrow: r.kaminoBorrow + borrowStressShift,
          marginfiBorrow: r.marginfiBorrow + borrowStressShift,
        }));

  const out: CausalDayPoint[] = [];
  for (let i = 0; i < adjusted.length; i++) {
    const today = adjusted[i]!;
    const prev = i > 0 ? adjusted[i - 1]! : today;
    const ema =
      emaJup === null
        ? {
            jupsol: today.jupsol,
            msol: today.msol,
            kaminoSupply: today.kaminoSupply,
            kaminoBorrow: today.kaminoBorrow,
            marginfiSupply: today.marginfiSupply,
            marginfiBorrow: today.marginfiBorrow,
          }
        : {
            jupsol: emaJup,
            msol: emaMsol!,
            kaminoSupply: emaKSup!,
            kaminoBorrow: emaKBor!,
            marginfiSupply: emaMSup!,
            marginfiBorrow: emaMBor!,
          };
    out.push({ today, prev, ema });

    emaJup = emaJup === null ? today.jupsol : alpha * today.jupsol + (1 - alpha) * emaJup;
    emaMsol = emaMsol === null ? today.msol : alpha * today.msol + (1 - alpha) * emaMsol;
    emaKSup = emaKSup === null ? today.kaminoSupply : alpha * today.kaminoSupply + (1 - alpha) * emaKSup;
    emaKBor = emaKBor === null ? today.kaminoBorrow : alpha * today.kaminoBorrow + (1 - alpha) * emaKBor;
    emaMSup = emaMSup === null ? today.marginfiSupply : alpha * today.marginfiSupply + (1 - alpha) * emaMSup;
    emaMBor = emaMBor === null ? today.marginfiBorrow : alpha * today.marginfiBorrow + (1 - alpha) * emaMBor;
  }
  return out;
}

interface SimState {
  mode: string;
  lev: number;
  hold: number;
}

interface StrategyDef {
  id: SolHistoricalStrategyId;
  name: string;
  shortLabel: string;
  kind: SolHistoricalStrategyResult['kind'];
  maxLeverage: number;
  description: string;
  step: (
    pt: CausalDayPoint,
    state: SimState,
    isFirst: boolean,
    slipMult: number,
  ) => { dailyApyPct: number; swapCostFrac: number; flipped: boolean };
}

// Live verified half-spread swap costs (bps/10000): JitoSOL 0.48bp, jupSOL 0.66bp, mSOL 0.77bp, INF 2.77bp
const HALF_JITO = 0.000048;
const HALF_JUP = 0.000066;
const HALF_MSOL = 0.000077;
const HALF_INF = 0.000277;

const HISTORICAL_STRATEGIES: readonly StrategyDef[] = [
  {
    id: 'tg-sol-regime-flip',
    name: 'Turgalium 3-State Regime Flipper (jupSOL 7.5x ↔ Lend SOL)',
    shortLabel: 'tgSOL-Regime-Flip',
    kind: 'regime_flip',
    maxLeverage: 7.5,
    description:
      'Counter-cyclical SOL engine: loops 7.5x jupSOL when 3d-EMA spread >= +70 bps, parks at 1x jupSOL in neutral spreads, and flips to native Kamino/Marginfi SOL lending whenever supply APY spikes above staking (+45 bps).',
    step: ({ today, prev, ema }, s, first, m) => {
      let cost = 0;
      let flipped = false;
      if (first) {
        // Strictly causal day-0 entry: enter 1x spot unconditionally without inspecting day-0 rates
        s.mode = 'spot';
        s.lev = 1;
        s.hold = 0;
        cost = HALF_JUP * m;
      } else {
        s.hold++;
        const bestSupEma = Math.max(ema.kaminoSupply, ema.marginfiSupply);
        const bestSupSpot = Math.max(prev.kaminoSupply, prev.marginfiSupply);
        const bestSupV = prev.marginfiSupply > prev.kaminoSupply + 0.15 ? 'm' : 'k';
        const spEma = ema.jupsol - ema.kaminoBorrow;
        const spSpot = prev.jupsol - prev.kaminoBorrow;

        if (s.mode === 'loop' && (spEma <= 0.25 || spSpot <= 0.05 || bestSupSpot > prev.jupsol + 0.5)) {
          const goLend = bestSupSpot > prev.jupsol + 0.5;
          cost += (goLend ? s.lev : s.lev - 1) * HALF_JUP * m;
          s.mode = goLend ? `lend_${bestSupV}` : 'spot';
          s.lev = 1;
          s.hold = 0;
          flipped = true;
        } else if (s.mode.startsWith('lend_')) {
          if (s.hold >= 3 && bestSupEma < ema.jupsol - 0.15 && bestSupSpot < prev.jupsol) {
            if (spEma >= 0.7 && spSpot >= 0.55) {
              s.mode = 'loop';
              s.lev = 7.5;
              cost += 7.5 * HALF_JUP * m;
            } else {
              s.mode = 'spot';
              s.lev = 1;
              cost += HALF_JUP * m;
            }
            s.hold = 0;
            flipped = true;
          }
        } else if (s.mode === 'spot') {
          if (bestSupSpot > prev.jupsol + 0.45 && bestSupEma > ema.jupsol + 0.15) {
            s.mode = `lend_${bestSupV}`;
            s.lev = 1;
            cost += HALF_JUP * m;
            s.hold = 0;
            flipped = true;
          } else if (s.hold >= 6 && spEma >= 0.7 && spSpot >= 0.55) {
            s.mode = 'loop';
            s.lev = 7.5;
            cost += 6.5 * HALF_JUP * m;
            s.hold = 0;
            flipped = true;
          }
        }
      }

      const dailyApyPct =
        s.mode === 'loop'
          ? s.lev * today.jupsol - (s.lev - 1) * today.kaminoBorrow
          : s.mode === 'lend_k'
            ? today.kaminoSupply
            : s.mode === 'lend_m'
              ? today.marginfiSupply
              : today.jupsol;
      return { dailyApyPct, swapCostFrac: cost, flipped };
    },
  },
  {
    id: 'tg-sol-ema-jupsol-7_5x',
    name: 'Turgalium EMA-Guarded Kamino jupSOL (1x–7.5x)',
    shortLabel: 'tgSOL-jupSOL 7.5x EMA',
    kind: 'ema_guarded_loop',
    maxLeverage: 7.5,
    description:
      'Runs 7.5x Kamino jupSOL loop only when both 3d-EMA spread >= +70 bps and spot spread >= +55 bps; atomically unwinds to 1x jupSOL (1.31 bps RT) before negative-carry regimes.',
    step: ({ today, prev, ema }, s, first, m) => {
      let cost = 0;
      let flipped = false;
      if (first) {
        s.mode = 'spot';
        s.lev = 1;
        s.hold = 0;
        cost = HALF_JUP * m;
      } else {
        s.hold++;
        const spEma = ema.jupsol - ema.kaminoBorrow;
        const spSpot = prev.jupsol - prev.kaminoBorrow;
        if (s.mode === 'loop' && (spEma <= 0.25 || spSpot <= 0.05)) {
          cost += (s.lev - 1) * HALF_JUP * m;
          s.mode = 'spot';
          s.lev = 1;
          s.hold = 0;
          flipped = true;
        } else if (s.mode === 'spot' && s.hold >= 6 && spEma >= 0.7 && spSpot >= 0.55) {
          s.mode = 'loop';
          s.lev = 7.5;
          cost += 6.5 * HALF_JUP * m;
          s.hold = 0;
          flipped = true;
        }
      }
      const dailyApyPct =
        s.mode === 'loop' ? s.lev * today.jupsol - (s.lev - 1) * today.kaminoBorrow : today.jupsol;
      return { dailyApyPct, swapCostFrac: cost, flipped };
    },
  },
  {
    id: 'tg-sol-zerolev-flip',
    name: 'Turgalium Zero-Leverage Flipper (1x jupSOL ↔ Lend SOL)',
    shortLabel: 'tgSOL-ZeroLev-Flip',
    kind: 'zero_lev_flip',
    maxLeverage: 1.0,
    description:
      'Zero borrowing and zero liquidation risk ever. Holds 1x jupSOL in calm markets and flips to native Kamino/Marginfi SOL lending whenever supply APY spikes above staking.',
    step: ({ today, prev, ema }, s, first, m) => {
      let cost = 0;
      let flipped = false;
      if (first) {
        s.mode = 'spot';
        s.hold = 0;
        cost = HALF_JUP * m;
      } else {
        s.hold++;
        const bestSupEma = Math.max(ema.kaminoSupply, ema.marginfiSupply);
        const bestSupSpot = Math.max(prev.kaminoSupply, prev.marginfiSupply);
        const bestSupV = prev.marginfiSupply > prev.kaminoSupply + 0.15 ? 'm' : 'k';
        if (s.mode === 'spot' && bestSupSpot > prev.jupsol + 0.4 && bestSupEma > ema.jupsol + 0.1) {
          s.mode = `lend_${bestSupV}`;
          cost += HALF_JUP * m;
          s.hold = 0;
          flipped = true;
        } else if (s.mode.startsWith('lend_') && s.hold >= 3 && bestSupEma < ema.jupsol - 0.15 && bestSupSpot < prev.jupsol) {
          s.mode = 'spot';
          cost += HALF_JUP * m;
          s.hold = 0;
          flipped = true;
        }
      }
      const dailyApyPct =
        s.mode === 'lend_k' ? today.kaminoSupply : s.mode === 'lend_m' ? today.marginfiSupply : today.jupsol;
      return { dailyApyPct, swapCostFrac: cost, flipped };
    },
  },
  {
    id: 'tg-sol-ema-msol-7_5x',
    name: 'Turgalium EMA-Guarded Kamino mSOL (1x–7.5x)',
    shortLabel: 'tgSOL-mSOL 7.5x EMA',
    kind: 'ema_guarded_loop',
    maxLeverage: 7.5,
    description:
      '3d-EMA guarded Kamino mSOL loop; historically noisier epoch APY swings than jupSOL produce higher turnover.',
    step: ({ today, prev, ema }, s, first, m) => {
      let cost = 0;
      let flipped = false;
      if (first) {
        s.mode = 'spot';
        s.lev = 1;
        s.hold = 0;
        cost = HALF_MSOL * m;
      } else {
        s.hold++;
        const spEma = ema.msol - ema.kaminoBorrow;
        const spSpot = prev.msol - prev.kaminoBorrow;
        if (s.mode === 'loop' && (spEma <= 0.25 || spSpot <= 0.05)) {
          cost += (s.lev - 1) * HALF_MSOL * m;
          s.mode = 'spot';
          s.lev = 1;
          s.hold = 0;
          flipped = true;
        } else if (s.mode === 'spot' && s.hold >= 6 && spEma >= 0.7 && spSpot >= 0.55) {
          s.mode = 'loop';
          s.lev = 7.5;
          cost += 6.5 * HALF_MSOL * m;
          s.hold = 0;
          flipped = true;
        }
      }
      const dailyApyPct =
        s.mode === 'loop' ? s.lev * today.msol - (s.lev - 1) * today.kaminoBorrow : today.msol;
      return { dailyApyPct, swapCostFrac: cost, flipped };
    },
  },
  {
    id: 'spot-jupsol-1x',
    name: 'Jupiter jupSOL Unlevered (1x Spot)',
    shortLabel: 'jupSOL 1x Spot',
    kind: 'spot_1x',
    maxLeverage: 1.0,
    description: 'Buy-and-hold 1x jupSOL staking with zero leverage and zero rebalancing.',
    step: ({ today }, s, first, m) => {
      if (first) s.mode = 'spot';
      return { dailyApyPct: today.jupsol, swapCostFrac: first ? HALF_JUP * m : 0, flipped: false };
    },
  },
  {
    id: 'spot-inf-1x',
    name: 'Sanctum INF Unlevered (1x Spot)',
    shortLabel: 'INF 1x Spot',
    kind: 'spot_1x',
    maxLeverage: 1.0,
    description: 'Buy-and-hold 1x Sanctum Infinity basket.',
    step: ({ today }, s, first, m) => {
      if (first) s.mode = 'spot';
      return { dailyApyPct: today.inf, swapCostFrac: first ? HALF_INF * m : 0, flipped: false };
    },
  },
  {
    id: 'spot-jitosol-1x',
    name: 'JitoSOL Unlevered Benchmark (1x Spot)',
    shortLabel: 'JitoSOL 1x Benchmark',
    kind: 'spot_1x',
    maxLeverage: 1.0,
    description: 'Buy-and-hold 1x JitoSOL baseline benchmark.',
    step: ({ today }, s, first, m) => {
      if (first) s.mode = 'spot';
      return { dailyApyPct: today.jito, swapCostFrac: first ? HALF_JITO * m : 0, flipped: false };
    },
  },
  {
    id: 'legacy-native-validator',
    name: 'Legacy Native Validator Staking (5% Commission)',
    shortLabel: 'Legacy Native Stake (5% fee)',
    kind: 'legacy_benchmark',
    maxLeverage: 1.0,
    description:
      'Direct non-custodial validator delegation (Phantom/Ledger/Solflare native stake account): base inflation ex-Jito MEV boost net of 5% validator commission, ~2-day cooldown lockup, zero DeFi smart-contract risk.',
    step: ({ today }, s, first) => {
      if (first) s.mode = 'legacy_native';
      // Base native protocol yield (ex-Jito MEV tip premium ~8%) net of 5% standard validator fee -> 0.92 * 0.95 = 0.874 * JitoSOL
      return { dailyApyPct: today.jito * 0.92 * 0.95, swapCostFrac: 0, flipped: false };
    },
  },
  {
    id: 'legacy-exchange-staking',
    name: 'Legacy Exchange Staking (Coinbase 35% Fee)',
    shortLabel: 'Coinbase Legacy Stake (35% fee)',
    kind: 'legacy_benchmark',
    maxLeverage: 1.0,
    description:
      'Centralized exchange staking benchmark (Coinbase standard 35% commission on base native staking rewards, net ~3.5–3.8% APY).',
    step: ({ today }, s, first) => {
      if (first) s.mode = 'legacy_cex';
      // Base native protocol yield (0.92 * JitoSOL) net of Coinbase 35% commission -> 0.92 * 0.65 = 0.598 * JitoSOL
      return { dailyApyPct: today.jito * 0.92 * 0.65, swapCostFrac: 0, flipped: false };
    },
  },
  {
    id: 'legacy-idle-sol',
    name: 'Idle Spot SOL (Pure Market Return · 0% Yield)',
    shortLabel: 'Spot SOL Market (0% yield)',
    kind: 'legacy_benchmark',
    maxLeverage: 1.0,
    description: 'Holding unstaked spot SOL in a wallet — pure SOL/USD market return with zero staking yield.',
    step: (_pt, s, first) => {
      if (first) s.mode = 'idle';
      return { dailyApyPct: 0, swapCostFrac: 0, flipped: false };
    },
  },
  {
    id: 'static-kamino-jupsol-6x',
    name: 'Static 6x Kamino jupSOL Loop (Control)',
    shortLabel: 'Static 6x jupSOL',
    kind: 'static_loop',
    maxLeverage: 6.0,
    description: 'Always-on 6x Kamino jupSOL loop with no borrow-spike guard (control benchmark).',
    step: ({ today }, s, first, m) => {
      if (first) {
        s.mode = 'loop';
        s.lev = 6.0;
      }
      return {
        dailyApyPct: 6.0 * today.jupsol - 5.0 * today.kaminoBorrow,
        swapCostFrac: first ? 6.0 * HALF_JUP * m : 0,
        flipped: false,
      };
    },
  },
  {
    id: 'static-kamino-jitosol-6x',
    name: 'Static 6x Kamino JitoSOL Loop (Control)',
    shortLabel: 'Static 6x JitoSOL',
    kind: 'static_loop',
    maxLeverage: 6.0,
    description: 'Always-on 6x Kamino JitoSOL loop with no borrow-spike guard (control benchmark).',
    step: ({ today }, s, first, m) => {
      if (first) {
        s.mode = 'loop';
        s.lev = 6.0;
      }
      return {
        dailyApyPct: 6.0 * today.jito - 5.0 * today.kaminoBorrow,
        swapCostFrac: first ? 6.0 * HALF_JITO * m : 0,
        flipped: false,
      };
    },
  },
];

function executeBacktestSlice(
  timeline: CausalDayPoint[],
  def: StrategyDef,
  slipMult: number,
  benchmarkCagrPct: number,
  recordCurve: boolean,
): {
  metrics: HistoricalBacktestMetrics;
  usdSummary: { endUsdPer10k: number; usdTotalReturnPct: number; usdMaxDrawdownPct: number } | null;
  curve: Array<{ day: string; sol: number; usd?: number }>;
} {
  let eq = 1.0;
  let peak = 1.0;
  let maxDd = 0;
  let flips = 0;
  let negDays = 0;
  let loopDays = 0;
  let lendDays = 0;
  const dailyRets: number[] = [];
  const curve: Array<{ day: string; sol: number; usd?: number }> = [];
  const state: SimState = { mode: 'init', lev: 1.0, hold: 999 };
  const stride = Math.max(1, Math.floor(timeline.length / 65));

  const startSolUsd = timeline[0]?.today.solPriceUsd;
  const hasUsdPrices = typeof startSolUsd === 'number' && startSolUsd > 0 && timeline.every((p) => typeof p.today.solPriceUsd === 'number' && p.today.solPriceUsd > 0);
  const initialSolFor10k = hasUsdPrices ? 10_000 / startSolUsd : 0;
  let peakUsd = 10_000;
  let maxDdUsd = 0;
  let lastUsd = 10_000;

  for (let i = 0; i < timeline.length; i++) {
    const pt = timeline[i]!;
    const res = def.step(pt, state, i === 0, slipMult);
    const rDay = Math.pow(1 + Math.max(-95, res.dailyApyPct) / 100, 1 / 365) - 1;
    const netDay = (1 + rDay) * (1 - res.swapCostFrac) - 1;
    if (res.flipped) flips++;
    if (netDay < 0) negDays++;
    if (state.mode === 'loop') loopDays++;
    if (state.mode.startsWith('lend_')) lendDays++;
    eq *= 1 + netDay;
    dailyRets.push(netDay);

    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;

    if (hasUsdPrices) {
      lastUsd = eq * initialSolFor10k * pt.today.solPriceUsd!;
      if (lastUsd > peakUsd) peakUsd = lastUsd;
      const ddUsd = peakUsd > 0 ? ((peakUsd - lastUsd) / peakUsd) * 100 : 0;
      if (ddUsd > maxDdUsd) maxDdUsd = ddUsd;
    }

    if (recordCurve && (i === 0 || i === timeline.length - 1 || i % stride === 0)) {
      curve.push(
        hasUsdPrices
          ? { day: pt.today.day, sol: roundTo(eq * 100, 3), usd: roundTo(lastUsd, 2) }
          : { day: pt.today.day, sol: roundTo(eq * 100, 3) },
      );
    }
  }

  const nDays = Math.max(1, timeline.length);
  const cagrPct = (Math.pow(Math.max(0.05, eq), 365 / nDays) - 1) * 100;
  const meanD = dailyRets.reduce((s, x) => s + x, 0) / nDays;
  const annVolPct =
    Math.sqrt(dailyRets.reduce((s, x) => s + (x - meanD) ** 2, 0) / nDays) * Math.sqrt(365) * 100;
  const solSharpe = annVolPct > 0.05 ? (cagrPct - benchmarkCagrPct) / annVolPct : 0;

  return {
    metrics: {
      cagrPct: roundTo(cagrPct, 2),
      totalReturnPct: roundTo((eq - 1) * 100, 2),
      endSolPer100: roundTo(eq * 100, 2),
      maxDrawdownPct: roundTo(maxDd, 2),
      annVolPct: roundTo(annVolPct, 2),
      solSharpe: roundTo(solSharpe, 2),
      negDays,
      flips,
      flipsPerYear: roundTo((flips * 365) / nDays, 1),
      loopTimePct: roundTo((loopDays / nDays) * 100, 1),
      lendTimePct: roundTo((lendDays / nDays) * 100, 1),
    },
    usdSummary: hasUsdPrices
      ? {
          endUsdPer10k: roundTo(lastUsd, 2),
          usdTotalReturnPct: roundTo(((lastUsd / 10_000) - 1) * 100, 2),
          usdMaxDrawdownPct: roundTo(maxDdUsd, 2),
        }
      : null,
    curve,
  };
}

/**
 * Computes the pure 100% SOL-denominated Bull vs Bear Yield Scorecard & live mode signal,
 * benchmarking Turgalium's top pure-SOL strategies against 1x jupSOL, 1x JitoSOL,
 * Legacy Native Validator (5% fee), Coinbase Legacy Staking (35% fee), and Static 6x Kamino Loop.
 */
export function computeSolYieldScorecard(
  series: HistoricalDayRates[],
  fullTl: CausalDayPoint[],
  stressTl: CausalDayPoint[],
): SolYieldScorecard {
  const n = series.length;
  const hasSolUsd = series.every(
    (r) => typeof r.solPriceUsd === 'number' && Number.isFinite(r.solPriceUsd) && r.solPriceUsd > 0,
  );

  let splitIdx = Math.floor(n / 2);
  let splitMode: 'sol_price_cycle' | 'walk_forward_halves' = 'walk_forward_halves';
  if (hasSolUsd) {
    let peakIdx = 0;
    for (let i = 1; i < n; i++) {
      if (series[i]!.solPriceUsd! > series[peakIdx]!.solPriceUsd!) peakIdx = i;
    }
    splitIdx = Math.max(1, Math.min(n - 2, peakIdx));
    splitMode = 'sol_price_cycle';
  }

  const avgOf = (start: number, end: number, fn: (r: HistoricalDayRates) => number): number => {
    const count = Math.max(1, end - start);
    let sum = 0;
    for (let i = start; i < end; i++) sum += fn(series[i]!);
    return sum / count;
  };

  const stride = Math.max(1, Math.floor(n / 65));
  const specs: Array<{
    id: SolYieldBenchmarkRow['id'];
    label: string;
    role: SolYieldBenchmarkRow['role'];
  }> = [
    { id: 'tg-sol-ema-jupsol-7_5x', label: 'tgSOL-jupSOL 7.5x EMA', role: 'strategy' },
    { id: 'tg-sol-regime-flip', label: 'tgSOL-Regime-Flip (7.5x ↔ 1x ↔ Lend)', role: 'companion_strategy' },
    { id: 'tg-sol-zerolev-flip', label: 'tgSOL-ZeroLev-Flip (0x Borrow)', role: 'companion_strategy' },
    { id: 'spot-jupsol-1x', label: '1x jupSOL Spot (Top Passive LST)', role: 'lst_benchmark' },
    { id: 'spot-jitosol-1x', label: '1x JitoSOL Spot (LST Standard)', role: 'lst_benchmark' },
    { id: 'legacy-native-validator', label: 'Legacy Native Validator (5% fee)', role: 'legacy_benchmark' },
    { id: 'legacy-exchange-staking', label: 'Coinbase Legacy Stake (35% fee)', role: 'legacy_benchmark' },
    { id: 'static-kamino-jupsol-6x', label: 'Static 6x Kamino jupSOL (Control)', role: 'control_trap' },
  ];

  // Track primary strategy live state across the full causal timeline
  let primaryMode: 'loop' | 'spot' = 'spot';
  let primaryDaysInMode = 0;
  let primaryLastFlipDate: string | null = null;
  let primaryHold = 0;

  const rawRows: Array<Omit<SolYieldBenchmarkRow, 'extraSolVsLegacyNative'>> = [];

  for (const spec of specs) {
    const def = HISTORICAL_STRATEGIES.find((s) => s.id === spec.id)!;
    const state: SimState = { mode: 'init', lev: 1.0, hold: 999 };
    const eq = new Float64Array(n);
    let cur = 1.0;
    let peak = 1.0;
    let maxDd = 0;
    let flips = 0;
    const solCurve: Array<{ day: string; sol: number }> = [];

    for (let i = 0; i < n; i++) {
      const pt = fullTl[i]!;
      const res = def.step(pt, state, i === 0, 1.0);
      const rDay = Math.pow(1 + Math.max(-95, res.dailyApyPct) / 100, 1 / 365) - 1;
      const netDay = (1 + rDay) * (1 - res.swapCostFrac) - 1;
      if (res.flipped) {
        flips++;
        if (spec.id === 'tg-sol-ema-jupsol-7_5x') {
          primaryLastFlipDate = pt.today.day;
          primaryDaysInMode = 0;
        }
      }
      if (spec.id === 'tg-sol-ema-jupsol-7_5x') {
        primaryDaysInMode++;
        primaryMode = state.mode === 'loop' ? 'loop' : 'spot';
        primaryHold = state.hold;
      }
      cur *= 1 + netDay;
      eq[i] = cur;
      if (cur > peak) peak = cur;
      const dd = peak > 0 ? ((peak - cur) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
      if (i === 0 || i === n - 1 || i % stride === 0) {
        solCurve.push({ day: pt.today.day, sol: roundTo(cur * 100, 3) });
      }
    }

    const stressMetrics = executeBacktestSlice(stressTl, def, 3.0, 0, false).metrics;
    const eqStart = Math.max(1e-6, eq[0]!);
    const eqSplit = Math.max(1e-6, eq[splitIdx]!);
    const eqEnd = Math.max(1e-6, eq[n - 1]!);
    const bullSolCagrPct = (Math.pow(eqSplit / eqStart, 365 / Math.max(1, splitIdx)) - 1) * 100;
    const bearSolCagrPct = (Math.pow(eqEnd / eqSplit, 365 / Math.max(1, n - 1 - splitIdx)) - 1) * 100;
    const fullSolCagrPct = (Math.pow(eqEnd, 365 / n) - 1) * 100;

    rawRows.push({
      id: spec.id,
      label: spec.label,
      role: spec.role,
      bullSolCagrPct: roundTo(bullSolCagrPct, 2),
      bearSolCagrPct: roundTo(bearSolCagrPct, 2),
      fullSolCagrPct: roundTo(fullSolCagrPct, 2),
      endSolPer100: roundTo(eqEnd * 100, 2),
      maxSolDrawdownPct: roundTo(maxDd, 2),
      stressSolCagrPct: stressMetrics.cagrPct,
      flips,
      solCurve,
    });
  }

  const legacyNativeEnd = rawRows.find((r) => r.id === 'legacy-native-validator')!.endSolPer100;
  const rows: SolYieldBenchmarkRow[] = rawRows.map((r) => ({
    ...r,
    extraSolVsLegacyNative: roundTo(r.endSolPer100 - legacyNativeEnd, 2),
  }));

  const strat = rows.find((r) => r.id === 'tg-sol-ema-jupsol-7_5x')!;
  const jup1x = rows.find((r) => r.id === 'spot-jupsol-1x')!;
  const jito1x = rows.find((r) => r.id === 'spot-jitosol-1x')!;
  const legacyNative = rows.find((r) => r.id === 'legacy-native-validator')!;
  const legacyCex = rows.find((r) => r.id === 'legacy-exchange-staking')!;
  const static6x = rows.find((r) => r.id === 'static-kamino-jupsol-6x')!;

  // Compute end-of-series live 3d-EMA signal incorporating day n - 1 observed rates (unrounded floats matching step())
  const lastPt = fullTl[n - 1]!;
  const lastDay = lastPt.today;
  const alpha3 = 0.5; // 2 / (3 + 1)
  const liveEmaJup = alpha3 * lastDay.jupsol + (1 - alpha3) * lastPt.ema.jupsol;
  const liveEmaKamBor = alpha3 * lastDay.kaminoBorrow + (1 - alpha3) * lastPt.ema.kaminoBorrow;
  const rawEmaSpread = liveEmaJup - liveEmaKamBor;
  const rawSpotSpread = lastDay.jupsol - lastDay.kaminoBorrow;
  const liveEmaSpreadPct = roundTo(rawEmaSpread, 2);
  const liveSpotSpreadPct = roundTo(rawSpotSpread, 2);

  let liveMode: 'LOOP_7_5X' | 'SPOT_1X_JUPSOL' =
    primaryMode === 'loop' ? 'LOOP_7_5X' : 'SPOT_1X_JUPSOL';
  let flippedAtClose = false;
  if (primaryMode === 'loop' && (rawEmaSpread <= 0.25 || rawSpotSpread <= 0.05)) {
    liveMode = 'SPOT_1X_JUPSOL';
    flippedAtClose = true;
  } else if (primaryMode === 'spot' && primaryHold + 1 >= 6 && rawEmaSpread >= 0.7 && rawSpotSpread >= 0.55) {
    liveMode = 'LOOP_7_5X';
    flippedAtClose = true;
  }

  const liveDaysInMode = flippedAtClose ? 0 : primaryDaysInMode;
  const liveLastFlipDate = flippedAtClose ? lastDay.day : primaryLastFlipDate;
  const fmtSign = (v: number): string => `${v >= 0 ? '+' : ''}${v}`;
  const recommendedAction =
    liveMode === 'LOOP_7_5X'
      ? `RUN 7.5x KAMINO jupSOL LOOP (jupSOL ${roundTo(lastDay.jupsol, 2)}% vs Kamino borrow ${roundTo(lastDay.kaminoBorrow, 2)}%, 3d-EMA spread ${fmtSign(liveEmaSpreadPct)}%).`
      : `HOLD 1x jupSOL SPOT (jupSOL ${roundTo(lastDay.jupsol, 2)}% vs Kamino borrow ${roundTo(lastDay.kaminoBorrow, 2)}%, 3d-EMA spread ${fmtSign(liveEmaSpreadPct)}%; wait for >= +0.70% EMA & +0.55% spot spread to loop).`;

  const ddReductionVsStaticPct =
    static6x.maxSolDrawdownPct > 0
      ? roundTo(((static6x.maxSolDrawdownPct - strat.maxSolDrawdownPct) / static6x.maxSolDrawdownPct) * 100, 1)
      : 0;
  const extraVsCex = roundTo(strat.endSolPer100 - legacyCex.endSolPer100, 2);
  const stressBuffer = roundTo(strat.stressSolCagrPct - jito1x.fullSolCagrPct, 2);

  const gates: AllWeatherGateResult[] = [
    {
      id: 'beats_passive_lsts',
      label: 'Beats 1x jupSOL & JitoSOL in Bull + Bear',
      passed:
        strat.bullSolCagrPct > jup1x.bullSolCagrPct &&
        strat.bearSolCagrPct > jup1x.bearSolCagrPct &&
        strat.fullSolCagrPct > jup1x.fullSolCagrPct &&
        strat.bullSolCagrPct > jito1x.bullSolCagrPct &&
        strat.bearSolCagrPct > jito1x.bearSolCagrPct &&
        strat.fullSolCagrPct > jito1x.fullSolCagrPct &&
        strat.maxSolDrawdownPct < 0.5,
      summary: `Bull ${fmtSign(strat.bullSolCagrPct)}% vs ${fmtSign(jup1x.bullSolCagrPct)}% · Bear ${fmtSign(strat.bearSolCagrPct)}% vs ${fmtSign(jup1x.bearSolCagrPct)}% (${strat.maxSolDrawdownPct}% Max SOL DD)`,
    },
    {
      id: 'beats_legacy_staking',
      label: 'Beats Legacy Validator & Coinbase Staking',
      passed: strat.endSolPer100 > legacyNative.endSolPer100 && strat.endSolPer100 > legacyCex.endSolPer100,
      summary: `${fmtSign(strat.extraSolVsLegacyNative)} extra SOL vs Native 5% (${fmtSign(extraVsCex)} SOL vs Coinbase 35%) per 100 SOL`,
    },
    {
      id: 'survives_3x_stress',
      label: 'Beats 1x JitoSOL Under 3× Stress',
      passed: strat.stressSolCagrPct > jito1x.fullSolCagrPct,
      summary: `${fmtSign(strat.stressSolCagrPct)}% stressed SOL CAGR vs ${fmtSign(jito1x.fullSolCagrPct)}% 1x JitoSOL (${fmtSign(stressBuffer)}% buffer)`,
    },
    {
      id: 'avoids_static_trap',
      label: 'Avoids Static 6x Bear Blowup',
      passed: strat.bearSolCagrPct > static6x.bearSolCagrPct && ddReductionVsStaticPct >= 80,
      summary: `Bear ${fmtSign(strat.bearSolCagrPct)}% vs Static 6x ${fmtSign(static6x.bearSolCagrPct)}% · cut SOL DD by ${ddReductionVsStaticPct}% (${strat.maxSolDrawdownPct}% vs ${static6x.maxSolDrawdownPct}%)`,
    },
  ];

  return {
    strategyId: 'tg-sol-ema-jupsol-7_5x',
    strategyName: 'tgSOL-jupSOL 7.5x EMA (100% SOL-Denominated Yield)',
    liveSignal: {
      asOfDate: lastDay.day,
      mode: liveMode,
      jupSolApyPct: roundTo(lastDay.jupsol, 2),
      kaminoBorrowApyPct: roundTo(lastDay.kaminoBorrow, 2),
      kaminoSupplyApyPct: roundTo(lastDay.kaminoSupply, 2),
      emaSpreadPct: liveEmaSpreadPct,
      spotSpreadPct: liveSpotSpreadPct,
      daysInCurrentMode: liveDaysInMode,
      lastFlipDate: liveLastFlipDate,
      recommendedAction,
    },
    cycleSplit: {
      splitMode,
      splitDate: series[splitIdx]!.day,
      peakSolUsd: hasSolUsd ? roundTo(series[splitIdx]!.solPriceUsd!, 2) : null,
      bullDays: splitIdx,
      bullSolPriceChangePct: hasSolUsd
        ? roundTo(((series[splitIdx]!.solPriceUsd! / series[0]!.solPriceUsd!) - 1) * 100, 1)
        : null,
      bullAvgJupSolApyPct: roundTo(avgOf(0, splitIdx + 1, (r) => r.jupsol), 2),
      bullAvgKaminoBorrowPct: roundTo(avgOf(0, splitIdx + 1, (r) => r.kaminoBorrow), 2),
      bearDays: n - 1 - splitIdx,
      bearSolPriceChangePct: hasSolUsd
        ? roundTo(((series[n - 1]!.solPriceUsd! / series[splitIdx]!.solPriceUsd!) - 1) * 100, 1)
        : null,
      bearAvgJupSolApyPct: roundTo(avgOf(splitIdx, n, (r) => r.jupsol), 2),
      bearAvgKaminoBorrowPct: roundTo(avgOf(splitIdx, n, (r) => r.kaminoBorrow), 2),
    },
    strategy: strat,
    rows,
    gates,
    gatesPassedCount: gates.filter((g) => g.passed).length,
    gatesTotalCount: gates.length,
  };
}

/**
 * Computes the strictly causal `tgSOL-AllWeather (30d/60d Dual-EMA: tgSOL-Regime-Flip <-> Kamino USDC)`
 * strategy, its live current regime signal, and the 4-Benchmark Institutional Scorecard
 * (50/50 Legacy Staked SOL + USDC, Kamino USDC Cash Floor, Legacy Native Staked SOL, Spot BTC, S&P 500 SPY).
 */
export function computeAllWeatherScorecard(
  series: HistoricalDayRates[],
  fullTl: CausalDayPoint[],
): AllWeatherScorecard | null {
  const n = series.length;
  if (n < 60) return null;
  const hasSolUsd = series.every((r) => typeof r.solPriceUsd === 'number' && Number.isFinite(r.solPriceUsd) && r.solPriceUsd > 0);
  const hasUsdcApy = series.every((r) => typeof r.kaminoUsdcApy === 'number' && Number.isFinite(r.kaminoUsdcApy));
  if (!hasSolUsd || !hasUsdcApy) return null;

  const solP = series.map((r) => r.solPriceUsd!);
  const usdcApy = series.map((r) => Math.max(-95, r.kaminoUsdcApy!));
  const nativeSolApy = series.map((r) => r.jito * 0.92 * 0.95);

  // Locate exact cycle SOL peak for Bull Leg / Bear Leg attribution
  let peakIdx = 0;
  for (let i = 1; i < n; i++) {
    if (solP[i]! > solP[peakIdx]!) peakIdx = i;
  }
  const safePeakIdx = Math.max(1, Math.min(n - 2, peakIdx));

  // Precompute strictly causal daily SOL return of tgSOL-Regime-Flip (day i uses day i-1 rates only)
  const flipDef = HISTORICAL_STRATEGIES.find((s) => s.id === 'tg-sol-regime-flip')!;
  const flipState: SimState = { mode: 'init', lev: 1.0, hold: 999 };
  const flipDailySolRet = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const res = flipDef.step(fullTl[i]!, flipState, i === 0, 1.0);
    const rDay = Math.pow(1 + Math.max(-95, res.dailyApyPct) / 100, 1 / 365) - 1;
    flipDailySolRet[i] = (1 + rDay) * (1 - res.swapCostFrac) - 1;
  }

  // Precompute strictly causal 30d & 60d EMAs of SOL price:
  // ema30[i] and ema60[i] incorporate prices ONLY through day i - 1 (zero day-i look-ahead!)
  const a30 = 2 / 31;
  const a60 = 2 / 61;
  const ema30 = new Float64Array(n);
  const ema60 = new Float64Array(n);
  ema30[0] = solP[0]!;
  ema60[0] = solP[0]!;
  for (let i = 1; i < n; i++) {
    ema30[i] = a30 * solP[i - 1]! + (1 - a30) * ema30[i - 1]!;
    ema60[i] = a60 * solP[i - 1]! + (1 - a60) * ema60[i - 1]!;
  }
  // End-of-series live EMA including today's final observed close for current live signal
  const liveEma30 = a30 * solP[n - 1]! + (1 - a30) * ema30[n - 1]!;
  const liveEma60 = a60 * solP[n - 1]! + (1 - a60) * ema60[n - 1]!;

  // Helper to score any $10,000 USD equity curve consistently
  const stride = Math.max(1, Math.floor(n / 65));
  const summarizeUsdCurve = (
    id: AllWeatherBenchmarkRow['id'],
    label: string,
    role: AllWeatherBenchmarkRow['role'],
    eq: Float64Array,
    flips: number,
    rfCagrPct: number,
  ): AllWeatherBenchmarkRow => {
    const endUsd = eq[n - 1]!;
    const peakLegUsd = eq[safePeakIdx]!;
    const bullLegPct = ((peakLegUsd / 10_000) - 1) * 100;
    const bearLegPct = peakLegUsd > 0 ? ((endUsd / peakLegUsd) - 1) * 100 : 0;
    const fullCyclePct = ((endUsd / 10_000) - 1) * 100;
    const cagrPct = (Math.pow(Math.max(0.01, endUsd / 10_000), 365 / n) - 1) * 100;

    let pk = 10_000;
    let maxDd = 0;
    const rets: number[] = [];
    const usdCurve: Array<{ day: string; usd: number }> = [];
    for (let i = 0; i < n; i++) {
      const v = eq[i]!;
      if (v > pk) pk = v;
      const dd = pk > 0 ? ((pk - v) / pk) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
      if (i > 0) rets.push(v / Math.max(1e-6, eq[i - 1]!) - 1);
      if (i === 0 || i === n - 1 || i % stride === 0) {
        usdCurve.push({ day: series[i]!.day, usd: roundTo(v, 2) });
      }
    }
    const meanR = rets.reduce((s, x) => s + x, 0) / Math.max(1, rets.length);
    const annVol =
      Math.sqrt(rets.reduce((s, x) => s + (x - meanR) ** 2, 0) / Math.max(1, rets.length)) * Math.sqrt(365) * 100;
    const usdSharpe = annVol > 0.5 ? (cagrPct - rfCagrPct) / annVol : 0;
    const calmarRatio = maxDd > 0.5 ? cagrPct / maxDd : cagrPct > 0 ? 10 : 0;

    return {
      id,
      label,
      role,
      bullLegPct: roundTo(bullLegPct, 1),
      bearLegPct: roundTo(bearLegPct, 1),
      fullCyclePct: roundTo(fullCyclePct, 1),
      cagrPct: roundTo(cagrPct, 2),
      endUsdPer10k: roundTo(endUsd, 2),
      maxDrawdownPct: roundTo(maxDd, 1),
      usdSharpe: roundTo(usdSharpe, 2),
      calmarRatio: roundTo(calmarRatio, 2),
      endSolPer10k: roundTo(endUsd / solP[n - 1]!, 2),
      flips,
      usdCurve,
    };
  };

  // 1. Risk-Free Cash Floor: 100% Kamino USDC
  const eqCash = new Float64Array(n);
  let cashVal = 10_000;
  for (let i = 0; i < n; i++) {
    cashVal *= Math.pow(1 + usdcApy[i]! / 100, 1 / 365);
    eqCash[i] = cashVal;
  }
  const cashCagrPct = (Math.pow(cashVal / 10_000, 365 / n) - 1) * 100;
  const cashRow = summarizeUsdCurve('bench-kamino-usdc-cash', 'Kamino USDC (Cash Floor)', 'cash_floor', eqCash, 0, cashCagrPct);

  // 2. Strategy: tgSOL-AllWeather (30d/60d Dual-EMA: tgSOL-Regime-Flip <-> Kamino USDC, strictly causal, 10bps swap fee)
  // Day 0 enters USDC unconditionally (zero day-0 price look-ahead); switches starting day 10 using prior-close EMAs.
  const eqAllWeather = new Float64Array(n);
  let inSol = false;
  let solQty = 0;
  let usdcQty = 10_000;
  let awFlips = 0;
  let lastFlipDate: string | null = null;
  let daysInRegime = 0;
  for (let i = 0; i < n; i++) {
    if (i >= 10) {
      const wantSol = ema30[i]! > ema60[i]! * 1.005;
      const wantCash = ema30[i]! < ema60[i]! * 0.995;
      if (!inSol && wantSol) {
        solQty = (usdcQty * 0.999) / solP[i - 1]!;
        usdcQty = 0;
        inSol = true;
        awFlips++;
        lastFlipDate = series[i]!.day;
        daysInRegime = 0;
      } else if (inSol && wantCash) {
        usdcQty = solQty * solP[i - 1]! * 0.999;
        solQty = 0;
        inSol = false;
        awFlips++;
        lastFlipDate = series[i]!.day;
        daysInRegime = 0;
      }
    }
    daysInRegime++;
    if (inSol) {
      solQty *= 1 + flipDailySolRet[i]!;
      eqAllWeather[i] = solQty * solP[i]!;
    } else {
      usdcQty *= Math.pow(1 + usdcApy[i]! / 100, 1 / 365);
      eqAllWeather[i] = usdcQty;
    }
  }
  const stratRow = summarizeUsdCurve(
    'tg-sol-all-weather-30-60',
    'tgSOL-AllWeather (30d/60d)',
    'strategy',
    eqAllWeather,
    awFlips,
    cashCagrPct,
  );

  // Determine live signal as of final close (respecting hysteresis)
  const prevRegime: 'BULL_SOL_REGIME_FLIP' | 'BEAR_USDC_YIELD' = inSol ? 'BULL_SOL_REGIME_FLIP' : 'BEAR_USDC_YIELD';
  let liveRegime: 'BULL_SOL_REGIME_FLIP' | 'BEAR_USDC_YIELD' = prevRegime;
  if (!inSol && liveEma30 > liveEma60 * 1.005) liveRegime = 'BULL_SOL_REGIME_FLIP';
  else if (inSol && liveEma30 < liveEma60 * 0.995) liveRegime = 'BEAR_USDC_YIELD';
  const flippedAtClose = liveRegime !== prevRegime;
  const liveDaysInRegime = flippedAtClose ? 0 : daysInRegime;
  const liveLastFlipDate = flippedAtClose ? series[n - 1]!.day : lastFlipDate;
  const emaSpreadPct = roundTo(((liveEma30 / liveEma60) - 1) * 100, 2);

  // 3. Primary Apples-to-Apples Benchmark: 50% Legacy Native Staked SOL / 50% Kamino USDC (Quarterly Rebalanced, 10bps fee)
  const eq5050 = new Float64Array(n);
  let b50Sol = 5_000 / solP[0]!;
  let b50Usd = 5_000;
  let b50Flips = 0;
  for (let i = 0; i < n; i++) {
    b50Sol *= Math.pow(1 + nativeSolApy[i]! / 100, 1 / 365);
    b50Usd *= Math.pow(1 + usdcApy[i]! / 100, 1 / 365);
    if (i > 0 && i % 91 === 0) {
      const tot = b50Usd + b50Sol * solP[i]!;
      const trade = Math.abs(b50Sol * solP[i]! - tot * 0.5);
      const net = tot - trade * 0.001;
      b50Usd = net * 0.5;
      b50Sol = (net * 0.5) / solP[i]!;
      b50Flips++;
    }
    eq5050[i] = b50Usd + b50Sol * solP[i]!;
  }
  const bench5050Row = summarizeUsdCurve(
    'bench-50-50-staked-sol-usdc',
    '50/50 Legacy Native SOL + USDC',
    'primary_benchmark',
    eq5050,
    b50Flips,
    cashCagrPct,
  );

  // 4. Legacy Native Staked SOL (100% SOL @ 5% validator commission)
  const eqNativeSol = new Float64Array(n);
  let natQty = 10_000 / solP[0]!;
  for (let i = 0; i < n; i++) {
    natQty *= Math.pow(1 + nativeSolApy[i]! / 100, 1 / 365);
    eqNativeSol[i] = natQty * solP[i]!;
  }
  const benchNativeRow = summarizeUsdCurve(
    'bench-legacy-native-sol',
    '100% Legacy Native Staked SOL',
    'crypto_benchmark',
    eqNativeSol,
    0,
    cashCagrPct,
  );

  const benchmarks: AllWeatherBenchmarkRow[] = [bench5050Row, cashRow, benchNativeRow];

  // 5. Spot BTC Benchmark (only if real daily BTC closes present)
  let btcRow: AllWeatherBenchmarkRow | null = null;
  if (series.every((r) => typeof r.btcPriceUsd === 'number' && Number.isFinite(r.btcPriceUsd) && r.btcPriceUsd > 0)) {
    const eqBtc = new Float64Array(n);
    const btcQty = 10_000 / series[0]!.btcPriceUsd!;
    for (let i = 0; i < n; i++) eqBtc[i] = btcQty * series[i]!.btcPriceUsd!;
    btcRow = summarizeUsdCurve('bench-spot-btc', '100% Spot BTC', 'crypto_benchmark', eqBtc, 0, cashCagrPct);
    benchmarks.push(btcRow);
  }

  // 6. S&P 500 (SPY) Macro Benchmark (only if real daily Yahoo SPY adjusted closes present)
  let spyRow: AllWeatherBenchmarkRow | null = null;
  if (series.every((r) => typeof r.spyPriceUsd === 'number' && Number.isFinite(r.spyPriceUsd) && r.spyPriceUsd > 0)) {
    const eqSpy = new Float64Array(n);
    const spyQty = 10_000 / series[0]!.spyPriceUsd!;
    for (let i = 0; i < n; i++) eqSpy[i] = spyQty * series[i]!.spyPriceUsd!;
    spyRow = summarizeUsdCurve('bench-sp500-spy', 'S&P 500 (SPY Total Return)', 'macro_benchmark', eqSpy, 0, cashCagrPct);
    benchmarks.push(spyRow);
  }

  // 4 Institutional Gate Verdicts
  const alpha5050Pct = roundTo(stratRow.fullCyclePct - bench5050Row.fullCyclePct, 1);
  const ddSaved5050Pct = roundTo(bench5050Row.maxDrawdownPct - stratRow.maxDrawdownPct, 1);
  const alphaCashPct = roundTo(stratRow.fullCyclePct - cashRow.fullCyclePct, 1);
  const ddReductionVsSolPct =
    benchNativeRow.maxDrawdownPct > 0
      ? roundTo(((benchNativeRow.maxDrawdownPct - stratRow.maxDrawdownPct) / benchNativeRow.maxDrawdownPct) * 100, 1)
      : 0;
  const solStackDelta = roundTo(stratRow.endSolPer10k - benchNativeRow.endSolPer10k, 1);

  const gates: AllWeatherGateResult[] = [
    {
      id: 'alpha_vs_50_50',
      label: 'Beats 50/50 Passive Benchmark',
      passed: stratRow.fullCyclePct > bench5050Row.fullCyclePct && stratRow.maxDrawdownPct < bench5050Row.maxDrawdownPct,
      summary: `${alpha5050Pct >= 0 ? '+' : ''}${alpha5050Pct}% USD alpha & ${ddSaved5050Pct >= 0 ? '-' : '+'}${Math.abs(ddSaved5050Pct)}% Max DD vs 50/50 Staked SOL+USDC`,
    },
    {
      id: 'beats_cash_floor',
      label: 'Clears Cash / USDC Floor',
      passed: stratRow.fullCyclePct > cashRow.fullCyclePct,
      summary: `${alphaCashPct >= 0 ? '+' : ''}${alphaCashPct}% above 100% Kamino USDC (+${cashRow.fullCyclePct}%) over full cycle`,
    },
    {
      id: 'sol_preservation',
      label: 'Cuts SOL Crash >50% & Grows SOL',
      passed: ddReductionVsSolPct >= 50 && stratRow.endSolPer10k >= benchNativeRow.endSolPer10k,
      summary: `Cut Max DD by ${ddReductionVsSolPct}% (${stratRow.maxDrawdownPct}% vs ${benchNativeRow.maxDrawdownPct}%) & stacked ${solStackDelta >= 0 ? '+' : ''}${solStackDelta} extra SOL`,
    },
    {
      id: 'macro_btc_spy',
      label: 'Beats Spot BTC Risk-Adjusted',
      passed: btcRow !== null && stratRow.fullCyclePct > btcRow.fullCyclePct && stratRow.maxDrawdownPct < btcRow.maxDrawdownPct,
      summary:
        (btcRow ? `vs BTC: ${roundTo(stratRow.fullCyclePct - btcRow.fullCyclePct, 1) >= 0 ? '+' : ''}${roundTo(stratRow.fullCyclePct - btcRow.fullCyclePct, 1)}% USD (${stratRow.maxDrawdownPct}% vs ${btcRow.maxDrawdownPct}% DD)` : 'BTC feed unavailable (fail-closed)') +
        (spyRow ? ` · vs SPY (${spyRow.fullCyclePct >= 0 ? '+' : ''}${spyRow.fullCyclePct}%, ${spyRow.maxDrawdownPct}% DD)` : ''),
    },
  ];

  return {
    strategyId: 'tg-sol-all-weather-30-60',
    strategyName: 'tgSOL-AllWeather (30d/60d Trend: tgSOL-Regime-Flip ↔ Kamino USDC)',
    liveSignal: {
      asOfDate: series[n - 1]!.day,
      regime: liveRegime,
      solPriceUsd: roundTo(solP[n - 1]!, 2),
      ema30Usd: roundTo(liveEma30, 2),
      ema60Usd: roundTo(liveEma60, 2),
      emaSpreadPct,
      daysInCurrentRegime: liveDaysInRegime,
      lastFlipDate: liveLastFlipDate,
      recommendedAction:
        liveRegime === 'BULL_SOL_REGIME_FLIP'
          ? `HOLD SOL via tgSOL-Regime-Flip (30d EMA $${roundTo(liveEma30, 2)} vs 60d EMA $${roundTo(liveEma60, 2)}, spread ${emaSpreadPct >= 0 ? '+' : ''}${emaSpreadPct}%).`
          : `STAY IN USDC YIELD on Kamino/Marginfi (30d EMA $${roundTo(liveEma30, 2)} vs 60d EMA $${roundTo(liveEma60, 2)}, spread ${emaSpreadPct >= 0 ? '+' : ''}${emaSpreadPct}%; wait for bullish >+0.5% crossover).`,
    },
    cycleSplit: {
      peakDate: series[safePeakIdx]!.day,
      peakSolUsd: roundTo(solP[safePeakIdx]!, 2),
      bullLegDays: safePeakIdx,
      bullLegSolPct: roundTo(((solP[safePeakIdx]! / solP[0]!) - 1) * 100, 1),
      bearLegDays: n - 1 - safePeakIdx,
      bearLegSolPct: roundTo(((solP[n - 1]! / solP[safePeakIdx]!) - 1) * 100, 1),
    },
    strategy: stratRow,
    benchmarks,
    gates,
    gatesPassedCount: gates.filter((g) => g.passed).length,
    gatesTotalCount: gates.length,
  };
}

/**
 * Runs a strictly causal (zero look-ahead) historical backtest across all 12 SOL-based strategies & legacy benchmarks
 * over the full real series, last 365 days, 2 walk-forward windows, and a 3x-slippage / +50bp-borrow stress test,
 * plus the `tgSOL-AllWeather` 4-Benchmark Institutional Scorecard.
 */
export function runSolHistoricalBacktest(
  series: HistoricalDayRates[],
  degradedSources: string[] = [],
  marketExtras: { btcReturnPct: number | null; ethReturnPct: number | null } = {
    btcReturnPct: null,
    ethReturnPct: null,
  },
): SolHistoricalBacktestResponse {
  if (series.length < 60) {
    throw new Error('Historical backtest requires at least 60 aligned daily observations.');
  }

  const fullTl = buildCausalTimeline(series, 0);
  const last365Count = Math.min(365, series.length);
  const last365Series = series.slice(-last365Count);
  // Slice the already-built causal timeline so last365d and W2 preserve genuine pre-window EMA warmup
  const last365Tl = fullTl.slice(-last365Count);
  const half = Math.floor(series.length / 2);
  const w1Series = series.slice(0, half);
  const w2Series = series.slice(half);
  const w1Tl = fullTl.slice(0, half);
  const w2Tl = fullTl.slice(half);
  const stressTl = buildCausalTimeline(series, 0.5);

  // Regime statistics over last 365 days
  let sumJup = 0;
  let sumMsol = 0;
  let sumJito = 0;
  let sumKamSup = 0;
  let sumKamBor = 0;
  let negLoopDays = 0;
  let lendWinsDays = 0;
  for (const r of last365Series) {
    sumJup += r.jupsol;
    sumMsol += r.msol;
    sumJito += r.jito;
    sumKamSup += r.kaminoSupply;
    sumKamBor += r.kaminoBorrow;
    if (r.kaminoBorrow > r.jupsol) negLoopDays++;
    if (Math.max(r.kaminoSupply, r.marginfiSupply) > r.jupsol + 0.3) lendWinsDays++;
  }
  const n365 = last365Series.length;

  // Benchmark CAGRs (1x JitoSOL + Legacy Staking baselines)
  const benchDef = HISTORICAL_STRATEGIES.find((s) => s.id === 'spot-jitosol-1x')!;
  const legacyNativeDef = HISTORICAL_STRATEGIES.find((s) => s.id === 'legacy-native-validator')!;
  const legacyCexDef = HISTORICAL_STRATEGIES.find((s) => s.id === 'legacy-exchange-staking')!;
  const legacyIdleDef = HISTORICAL_STRATEGIES.find((s) => s.id === 'legacy-idle-sol')!;

  const benchFull = executeBacktestSlice(fullTl, benchDef, 1.0, 0, false).metrics.cagrPct;
  const bench365 = executeBacktestSlice(last365Tl, benchDef, 1.0, 0, false).metrics.cagrPct;
  const legacyNativeRun = executeBacktestSlice(fullTl, legacyNativeDef, 1.0, benchFull, false);
  const legacyCexRun = executeBacktestSlice(fullTl, legacyCexDef, 1.0, benchFull, false);
  const legacyIdleRun = executeBacktestSlice(fullTl, legacyIdleDef, 1.0, benchFull, false);

  const hasMarketPrices = legacyIdleRun.usdSummary !== null;
  let marketBenchmark: MarketBenchmarkSummary | null = null;
  if (hasMarketPrices) {
    const prices = series.map((r) => r.solPriceUsd!);
    const solStartUsd = prices[0]!;
    const solEndUsd = prices[prices.length - 1]!;
    marketBenchmark = {
      source: 'binance_us_daily_klines',
      solStartUsd: roundTo(solStartUsd, 2),
      solEndUsd: roundTo(solEndUsd, 2),
      solHighUsd: roundTo(Math.max(...prices), 2),
      solLowUsd: roundTo(Math.min(...prices), 2),
      solSpotReturnPct: legacyIdleRun.usdSummary!.usdTotalReturnPct,
      solSpotEndUsdPer10k: legacyIdleRun.usdSummary!.endUsdPer10k,
      solSpotMaxDrawdownPct: legacyIdleRun.usdSummary!.usdMaxDrawdownPct,
      btcReturnPct: marketExtras.btcReturnPct,
      btcEndUsdPer10k:
        marketExtras.btcReturnPct !== null ? roundTo(10_000 * (1 + marketExtras.btcReturnPct / 100), 2) : null,
      ethReturnPct: marketExtras.ethReturnPct,
      ethEndUsdPer10k:
        marketExtras.ethReturnPct !== null ? roundTo(10_000 * (1 + marketExtras.ethReturnPct / 100), 2) : null,
    };
  }

  const allStrategies: SolHistoricalStrategyResult[] = HISTORICAL_STRATEGIES.map((def) => {
    const fullRun = executeBacktestSlice(fullTl, def, 1.0, benchFull, true);
    const r365 = executeBacktestSlice(last365Tl, def, 1.0, bench365, false).metrics;
    const w1 = executeBacktestSlice(w1Tl, def, 1.0, 0, false).metrics;
    const w2 = executeBacktestSlice(w2Tl, def, 1.0, 0, false).metrics;
    const stress = executeBacktestSlice(stressTl, def, 3.0, benchFull, false).metrics;

    // Composite walk-forward + stress-tested risk-adjusted score (0..98)
    const minWindowCagr = Math.min(w1.cagrPct, w2.cagrPct);
    const excessFull = fullRun.metrics.cagrPct - benchFull;
    const excess365 = r365.cagrPct - bench365;
    const scoreRaw =
      48 +
      excessFull * 8.5 +
      excess365 * 5.0 +
      (stress.cagrPct - benchFull) * 4.0 +
      (minWindowCagr - 5.0) * 3.0 +
      clamp(fullRun.metrics.solSharpe, -3, 6) * 2.2 -
      fullRun.metrics.maxDrawdownPct * 12.0 -
      stress.maxDrawdownPct * 4.0 -
      (fullRun.metrics.negDays / series.length) * 45.0;

    const usdMetrics: HistoricalUsdMetrics | null =
      fullRun.usdSummary && legacyIdleRun.usdSummary && legacyNativeRun.usdSummary && legacyCexRun.usdSummary
        ? {
            endUsdPer10k: fullRun.usdSummary.endUsdPer10k,
            usdTotalReturnPct: fullRun.usdSummary.usdTotalReturnPct,
            usdMaxDrawdownPct: fullRun.usdSummary.usdMaxDrawdownPct,
            usdAlphaVsSpotSolPct: roundTo(
              fullRun.usdSummary.usdTotalReturnPct - legacyIdleRun.usdSummary.usdTotalReturnPct,
              2,
            ),
            extraUsdPer10kVsSpot: roundTo(
              fullRun.usdSummary.endUsdPer10k - legacyIdleRun.usdSummary.endUsdPer10k,
              2,
            ),
            extraUsdPer10kVsLegacyNative: roundTo(
              fullRun.usdSummary.endUsdPer10k - legacyNativeRun.usdSummary.endUsdPer10k,
              2,
            ),
            extraUsdPer10kVsExchangeStaking: roundTo(
              fullRun.usdSummary.endUsdPer10k - legacyCexRun.usdSummary.endUsdPer10k,
              2,
            ),
            reboundValueAtStartPriceUsd: roundTo(fullRun.metrics.endSolPer100 * 100, 2),
          }
        : null;

    return {
      id: def.id,
      name: def.name,
      shortLabel: def.shortLabel,
      kind: def.kind,
      maxLeverage: def.maxLeverage,
      description: def.description,
      fullHistory: fullRun.metrics,
      last365d: r365,
      usdMetrics,
      alphaVsLegacy: {
        extraSolPer100VsIdle: roundTo(fullRun.metrics.endSolPer100 - legacyIdleRun.metrics.endSolPer100, 2),
        extraSolPer100VsExchangeStaking: roundTo(
          fullRun.metrics.endSolPer100 - legacyCexRun.metrics.endSolPer100,
          2,
        ),
        extraSolPer100VsNativeValidator: roundTo(
          fullRun.metrics.endSolPer100 - legacyNativeRun.metrics.endSolPer100,
          2,
        ),
      },
      walkForward: {
        window1CagrPct: w1.cagrPct,
        window1MaxDdPct: w1.maxDrawdownPct,
        window2CagrPct: w2.cagrPct,
        window2MaxDdPct: w2.maxDrawdownPct,
      },
      stressTest: {
        label: '3x Slippage + 50 bps Borrow Stress',
        cagrPct: stress.cagrPct,
        maxDrawdownPct: stress.maxDrawdownPct,
      },
      riskAdjustedScore: roundTo(clamp(scoreRaw, 0, 98.0), 1),
      condensation: {
        status: def.kind === 'legacy_benchmark' ? 'benchmark' : 'pruned',
        role: null,
        rank: 0,
        rationale:
          def.kind === 'legacy_benchmark'
            ? `Legacy benchmark (${fullRun.metrics.cagrPct}% ${series.length}d SOL CAGR; ${fullRun.metrics.endSolPer100} SOL per 100 SOL).`
            : '',
      },
      equityCurve: fullRun.curve,
    };
  });

  allStrategies.sort((a, b) => b.riskAdjustedScore - a.riskAdjustedScore);
  allStrategies.forEach((s, idx) => {
    s.condensation.rank = idx + 1;
  });

  // Honest walk-forward condensation: Top 3 distinct roles passing strict drawdown & stress gates (excluding legacy benchmarks)
  const passesHistGates = (s: SolHistoricalStrategyResult) =>
    s.kind !== 'legacy_benchmark' &&
    s.fullHistory.maxDrawdownPct <= 0.5 &&
    s.walkForward.window1CagrPct > 5.0 &&
    s.walkForward.window2CagrPct > 5.0 &&
    s.stressTest.cagrPct > benchFull;

  const picked = new Set<SolHistoricalStrategyId>();

  const spanLabel = `${series.length}d`;

  const bestFlip = allStrategies.find((s) => s.kind === 'regime_flip' && passesHistGates(s));
  if (bestFlip) {
    picked.add(bestFlip.id);
    bestFlip.condensation.status = 'winner';
    bestFlip.condensation.role = 'all_weather_flip';
    bestFlip.condensation.rationale =
      `#1 All-Weather SOL Winner (+${bestFlip.fullHistory.cagrPct}% ${spanLabel} CAGR, +${bestFlip.alphaVsLegacy.extraSolPer100VsNativeValidator} SOL vs legacy native staking, ${bestFlip.fullHistory.maxDrawdownPct}% Max DD).`;
  }

  const bestGuarded = allStrategies.find(
    (s) => s.kind === 'ema_guarded_loop' && !picked.has(s.id) && passesHistGates(s),
  );
  if (bestGuarded) {
    picked.add(bestGuarded.id);
    bestGuarded.condensation.status = 'winner';
    bestGuarded.condensation.role = 'guarded_loop_alpha';
    bestGuarded.condensation.rationale =
      `Best Low-Turnover Guarded Loop (+${bestGuarded.fullHistory.cagrPct}% ${spanLabel} CAGR, ${bestGuarded.fullHistory.maxDrawdownPct}% DD, only ${bestGuarded.fullHistory.flipsPerYear} flips/yr, highest 3x-slippage stress CAGR +${bestGuarded.stressTest.cagrPct}%).`;
  }

  const bestZeroLev = allStrategies.find(
    (s) => (s.kind === 'zero_lev_flip' || s.kind === 'spot_1x') && !picked.has(s.id) && passesHistGates(s),
  );
  if (bestZeroLev) {
    picked.add(bestZeroLev.id);
    bestZeroLev.condensation.status = 'winner';
    bestZeroLev.condensation.role = 'zero_leverage_king';
    bestZeroLev.condensation.rationale =
      `Zero-Leverage King (+${bestZeroLev.fullHistory.cagrPct}% ${spanLabel} CAGR, +${bestZeroLev.alphaVsLegacy.extraSolPer100VsNativeValidator} SOL vs legacy native staking, ${bestZeroLev.fullHistory.maxDrawdownPct}% Max DD).`;
  }

  for (const s of allStrategies) {
    if (picked.has(s.id) || s.kind === 'legacy_benchmark') continue;
    const reasons: string[] = [];
    if (s.walkForward.window2CagrPct < 0) {
      reasons.push(`lost SOL in W2 rate-spike window (${s.walkForward.window2CagrPct}% W2 CAGR)`);
    }
    if (s.fullHistory.maxDrawdownPct > 0.5) {
      reasons.push(`elevated historical SOL drawdown (${s.fullHistory.maxDrawdownPct}%)`);
    }
    if (s.stressTest.cagrPct <= benchFull) {
      reasons.push(`underperformed 1x JitoSOL under 3x slippage + 50bp borrow stress (${s.stressTest.cagrPct}% vs ${benchFull}%)`);
    }
    if (reasons.length === 0) {
      reasons.push(`dominated on walk-forward CAGR & score (${s.riskAdjustedScore}) by condensed winners`);
    }
    s.condensation.rationale = `Pruned: ${reasons.join('; ')}.`;
  }

  const solYieldScorecard = computeSolYieldScorecard(series, fullTl, stressTl);
  const allWeatherScorecard = computeAllWeatherScorecard(series, fullTl);

  return {
    version: SOL_HISTORICAL_BACKTEST_VERSION,
    generatedAt: new Date().toISOString(),
    source: 'defillama_historical_charts',
    totalDays: series.length,
    startDate: series[0]!.day,
    endDate: series[series.length - 1]!.day,
    window1Range: { start: w1Series[0]!.day, end: w1Series[w1Series.length - 1]!.day, days: w1Series.length },
    window2Range: { start: w2Series[0]!.day, end: w2Series[w2Series.length - 1]!.day, days: w2Series.length },
    marketBenchmark,
    solYieldScorecard,
    allWeatherScorecard,
    regimeStatsLast365d: {
      avgJupSolApyPct: roundTo(sumJup / n365, 2),
      avgMsolApyPct: roundTo(sumMsol / n365, 2),
      avgJitoSolApyPct: roundTo(sumJito / n365, 2),
      avgKaminoSolSupplyPct: roundTo(sumKamSup / n365, 2),
      avgEstKaminoSolBorrowPct: roundTo(sumKamBor / n365, 2),
      negativeLoopCarryDays: negLoopDays,
      negativeLoopCarryPct: roundTo((negLoopDays / n365) * 100, 1),
      lendSolBeatsStakingDays: lendWinsDays,
      lendSolBeatsStakingPct: roundTo((lendWinsDays / n365) * 100, 1),
    },
    condensedWinners: allStrategies.filter((s) => s.condensation.status === 'winner'),
    legacyBenchmarks: allStrategies.filter((s) => s.condensation.status === 'benchmark'),
    prunedStrategies: allStrategies.filter((s) => s.condensation.status === 'pruned'),
    allStrategies,
    degradedSources,
  };
}
