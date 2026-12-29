import { BoundedTtlCache } from '../server/cache.js';
import { redactRpcUrl } from '../scanner/rpc.js';
import { JUPSOL_MINT, KAMINO_MAIN_JUPSOL_RESERVE, KAMINO_MAIN_MARKET, KAMINO_MAIN_SOL_RESERVE, WSOL_MINT } from './kamino-market.js';

export const SOL_HISTORICAL_BACKTEST_VERSION = 'turgalium-sol-hist-backtest-v2';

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
  /** False means no INF observation. Ignore the numeric placeholder on that date. */
  infAvailable?: boolean;
  kaminoSupply: number;
  kaminoBorrow: number;
  kaminoBorrowSource?: 'kamino_reserve' | 'supply_estimate';
  /** Paired daily Kamino valuations, SOL per jupSOL. Diagnostic only, never an entry signal. */
  jupSolOracleRatio?: number;
  jupSolReserveRatio?: number;
  marginfiSupply: number;
  marginfiBorrow: number;
  /** False means neither Marginfi field is available for that date. */
  marginfiAvailable?: boolean;
  /** Daily SOL/USDT closing price from Binance.US, treating one USDT as one USD. */
  solPriceUsd?: number;
  /** Independent Coinbase Exchange SOL/USD close. Never fills a gap in the primary series. */
  coinbaseSolPriceUsd?: number;
  /** Optional real daily Kamino USDC supply APY (%) for All-Weather cash-leg & 50/50 benchmark backtesting. */
  kaminoUsdcApy?: number;
  /** Daily BTC/USDT closing price from Binance.US, treating one USDT as one USD. */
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
  calmarRatio: number | null;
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
  fixedStressSolCagrPct: number;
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
    kaminoBorrowSource: 'kamino_reserve' | 'supply_estimate' | 'provided';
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
    splitMode: 'sol_price_cycle' | 'walk_forward_halves';
    splitDate: string;
    peakDate: string | null;
    peakSolUsd: number | null;
    bullLegDays: number;
    bullLegSolPct: number;
    bearLegDays: number;
    bearLegSolPct: number;
  };
  strategy: AllWeatherBenchmarkRow;
  entryComparisons: AllWeatherComparison[];
  holdoutCash: UsdReplaySummary | null;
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
  /** Same positions and trades as the base path. Only costs are stressed. */
  fixedExposureStress: { cagrPct: number; maxDrawdownPct: number };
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
  source: 'defillama_historical_charts' | 'defillama_and_kamino' | 'provided_series';
  /** Count of observations retained for v1 clients. Elapsed days are one fewer. */
  totalDays: number;
  elapsedDays: number;
  dataQuality: {
    kaminoBorrowObservedDays: number;
    kaminoBorrowEstimatedDays: number;
    kaminoBorrowProvidedDays: number;
    missingMarginfiDays: number;
    missingInfDays: number;
    missingSolPriceDays: number;
    missingUsdcDays: number;
  };
  forwardTest: SolForwardTest | null;
  startDate: string;
  endDate: string;
  window1Range: { start: string; end: string; days: number };
  window2Range: { start: string; end: string; days: number };
  marketBenchmark: MarketBenchmarkSummary | null;
  solYieldScorecard: SolYieldScorecard;
  collateralSensitivity: {
    oracle: CollateralReplay | null;
    reserve: CollateralReplay | null;
  };
  allWeatherScorecard: AllWeatherScorecard | null;
  /** Identical USD scenarios with only SOL closes changed, on the exact same dates. */
  coinbaseComparison: Array<Omit<AllWeatherComparison, 'usdCurve'>> | null;
  regimeStatsLast365d: {
    avgJupSolApyPct: number;
    avgMsolApyPct: number;
    avgJitoSolApyPct: number;
    avgKaminoSolSupplyPct: number;
    /** @deprecated Alias for avgKaminoSolBorrowPct. Check dataQuality for the source mix. */
    avgEstKaminoSolBorrowPct: number;
    avgKaminoSolBorrowPct: number;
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

interface HistoricalInputs {
  series: HistoricalDayRates[];
  marketExtras: { btcReturnPct: number | null; ethReturnPct: number | null };
  degradedSources: string[];
}

const HISTORY_CACHE = new BoundedTtlCache<string, HistoricalInputs>({
  maxEntries: 4,
  ttlMs: 30 * 60_000, // 30m cache for daily historical series
});

function roundTo(n: number, d = 2): number {
  if (!Number.isFinite(n)) throw new Error('Non-finite historical backtest result.');
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** Legacy supply-based approximation, used only when the Kamino reserve quote is unavailable. */
export function estimateKaminoSolBorrowFromSupply(supplyApyPct: number, stressShiftPct = 0): number {
  const s = Math.max(0, supplyApyPct);
  return s * 1.24 + Math.min(s, 3.5) * 0.14 + stressShiftPct;
}

export function estimateMarginfiSolBorrowFromSupply(supplyApyPct: number, stressShiftPct = 0): number {
  const s = Math.max(0, supplyApyPct);
  // At s=4.46% -> 5.12%; smoothly monotonic everywhere
  return s * 1.12 + Math.min(s, 4.5) * 0.03 + stressShiftPct;
}

const HISTORY_DAY_MS = 86_400_000;

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseChartTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?$/.test(value)) return null;
  const ms = Date.parse(value);
  // Date.parse rolls 2025-02-30 forward into March.
  return Number.isFinite(ms) && utcDay(ms) === value.slice(0, 10) ? ms : null;
}

async function historyJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${redactRpcUrl(url)}`);
  return (await res.json()) as T;
}

// Keep the latest observation per UTC day, independent of input order. Two
// different values at the same timestamp leave the day unavailable.
function dailyObservations() {
  const values = new Map<string, number>();
  const latest = new Map<string, number>();
  const add = (ms: number, value: number) => {
    const day = utcDay(ms);
    if (ms > (latest.get(day) ?? -Infinity)) {
      latest.set(day, ms);
      values.set(day, value);
    } else if (ms === latest.get(day) && values.get(day) !== value) {
      values.delete(day);
    }
  };
  return { values, add };
}

async function fetchPoolChart(poolId: string, closedBeforeMs: number): Promise<Map<string, number>> {
  const url = `https://yields.llama.fi/chart/${encodeURIComponent(poolId)}`;
  const json = await historyJson<{ data?: Array<{ timestamp?: string; apy?: number }> }>(url, AbortSignal.timeout(8_000));
  if (!Array.isArray(json?.data)) throw new Error('Missing daily APY data');
  const out = dailyObservations();
  for (const p of json.data) {
    const ms = parseChartTimestamp(p?.timestamp);
    const apy = p?.apy;
    // A negative yield or high-rate spike is material to a risk backtest.
    if (ms === null || ms >= closedBeforeMs || typeof apy !== 'number' || !Number.isFinite(apy) || apy <= -100) continue;
    out.add(ms, apy);
  }
  return out.values;
}

async function fetchKaminoReserve(symbol: 'SOL' | 'JupSOL', startMs: number, endExclusiveMs: number) {
  const reserve = symbol === 'SOL' ? KAMINO_MAIN_SOL_RESERVE : KAMINO_MAIN_JUPSOL_RESERVE;
  const mint = symbol === 'SOL' ? WSOL_MINT : JUPSOL_MINT;
  const url = new URL(`https://api.kamino.finance/kamino-market/${KAMINO_MAIN_MARKET}/reserves/${reserve}/metrics/history`);
  url.searchParams.set('env', 'mainnet-beta');
  url.searchParams.set('start', new Date(startMs).toISOString());
  url.searchParams.set('end', new Date(endExclusiveMs).toISOString());
  url.searchParams.set('frequency', 'day');
  const json = await historyJson<{
    reserve?: string;
    history?: Array<{
      timestamp?: string;
      metrics?: Record<string, unknown>;
    }>;
  }>(url.toString(), AbortSignal.timeout(7_000));
  if (json?.reserve !== reserve || !Array.isArray(json.history)) {
    throw new Error(`Missing or mismatched Kamino ${symbol} reserve`);
  }
  const borrow = dailyObservations();
  const oracle = dailyObservations();
  const price = dailyObservations();
  for (const r of json.history) {
    const ms = parseChartTimestamp(r?.timestamp);
    if (ms === null || ms < startMs || ms >= endExclusiveMs || ms % HISTORY_DAY_MS !== 0) continue;
    const m = r?.metrics;
    if (m?.symbol !== symbol || m.mintAddress !== mint || m.status !== 'Active') continue;
    const oracleUsd = candleNumber(m.assetOraclePriceUSD);
    const priceUsd = candleNumber(m.assetPriceUSD);
    if (Number.isFinite(oracleUsd) && oracleUsd > 0) oracle.add(ms, oracleUsd);
    if (Number.isFinite(priceUsd) && priceUsd > 0) price.add(ms, priceUsd);
    // Daily buckets are dated 00:00 UTC. Kamino reports decimal APYs, unlike DeFiLlama's percentages.
    const apy = m.borrowInterestAPY;
    if (symbol === 'SOL' && typeof apy === 'number' && Number.isFinite(apy * 100) && apy >= 0) {
      borrow.add(ms, apy * 100);
    }
  }
  if (symbol === 'SOL' ? !borrow.values.size : !price.values.size && !oracle.values.size) {
    throw new Error(`No valid Kamino ${symbol} observations`);
  }
  return { borrow: borrow.values, oracle: oracle.values, price: price.values };
}

function pairedRatios(collateral: Map<string, number>, underlying: Map<string, number>) {
  const ratios = new Map<string, number>();
  for (const [day, mark] of collateral) {
    const sol = underlying.get(day);
    if (sol && Number.isFinite(mark / sol) && mark / sol > 0) ratios.set(day, mark / sol);
  }
  return ratios;
}

function candleNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
}

// Binance.US orders OHLC fields as open/high/low/close, Coinbase as low/high/open/close.
function validCandleClose(row: unknown[], lowIndex: 1 | 3): number | null {
  const low = candleNumber(row[lowIndex]);
  const high = candleNumber(row[2]);
  const open = candleNumber(row[lowIndex === 1 ? 3 : 1]);
  const close = candleNumber(row[4]);
  const volume = candleNumber(row[5]);
  if (![low, high, open, close, volume].every(Number.isFinite) || low <= 0 || volume <= 0) return null;
  return low <= open && open <= high && low <= close && close <= high ? close : null;
}

async function fetchBinanceDailyCloses(symbol: string, startMs: number, endExclusiveMs: number): Promise<Map<string, number>> {
  // Binance.US caps the response at 1,000 bars. Bound each page by date so a malformed
  // or repeated page can never advance the cursor unpredictably or stall the request.
  const pageMs = 1_000 * HISTORY_DAY_MS;
  const signal = AbortSignal.timeout(7_000);
  const out = dailyObservations();
  for (let cursor = startMs; cursor < endExclusiveMs; cursor += pageMs) {
    const pageEnd = Math.min(cursor + pageMs, endExclusiveMs);
    const url = `https://api.binance.us/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&startTime=${cursor}&endTime=${pageEnd - 1}&limit=1000`;
    const rows = await historyJson<unknown[]>(url, signal);
    if (!Array.isArray(rows)) throw new Error('Missing daily candles');
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 7) continue;
      const open = r[0];
      if (!Number.isSafeInteger(open) || open < cursor || open >= pageEnd || open % HISTORY_DAY_MS !== 0) continue;
      if (r[6] !== open + HISTORY_DAY_MS - 1) continue;
      if (r.length > 8 && (!Number.isSafeInteger(r[8]) || r[8] <= 0)) continue;
      const close = validCandleClose(r, 3);
      if (close !== null) out.add(open, close);
    }
  }
  return out.values;
}

async function fetchCoinbaseSolDailyCloses(startMs: number, endExclusiveMs: number): Promise<Map<string, number>> {
  // Exchange returns up to 300 buckets, newest first. Adjacent requests can
  // include a shared endpoint, and the service sometimes returns earlier rows.
  const pageMs = 275 * HISTORY_DAY_MS;
  const signal = AbortSignal.timeout(7_000);
  const out = dailyObservations();
  for (let cursor = startMs; cursor < endExclusiveMs; cursor += pageMs) {
    const pageEnd = Math.min(cursor + pageMs, endExclusiveMs);
    const url = 'https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=86400' +
      `&start=${utcDay(cursor)}T00:00:00Z&end=${utcDay(pageEnd)}T00:00:00Z`;
    const rows = await historyJson<unknown[]>(url, signal);
    if (!Array.isArray(rows)) throw new Error('Missing daily SOL-USD candles');
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 6 || !Number.isSafeInteger(r[0])) continue;
      const ms = r[0] * 1000;
      if (ms < cursor || ms > pageEnd || ms >= endExclusiveMs || ms % HISTORY_DAY_MS !== 0) continue;
      const close = validCandleClose(r, 1);
      if (close !== null) out.add(ms, close);
    }
  }
  return out.values;
}

async function fetchYahooDailyCloses(symbol: string, startMs: number, endExclusiveMs: number): Promise<Map<string, number>> {
  const period1 = (startMs - 3 * HISTORY_DAY_MS) / 1000;
  const period2 = endExclusiveMs / 1000;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d`;
  const json = await historyJson<{
    chart?: {
      result?: Array<{
        timestamp?: number[];
        indicators?: { adjclose?: Array<{ adjclose?: Array<number | null> }> };
      }>;
    };
  }>(url, AbortSignal.timeout(7_000));
  const result = json?.chart?.result?.[0];
  const ts = result?.timestamp;
  const adj = result?.indicators?.adjclose?.[0]?.adjclose;
  if (!Array.isArray(ts) || !Array.isArray(adj)) throw new Error('Missing adjusted closes');
  const out = dailyObservations();
  for (let i = 0; i < Math.min(ts.length, adj.length); i++) {
    const t = ts[i];
    const px = adj[i];
    if (Number.isSafeInteger(t) && t >= period1 && t < period2 && typeof px === 'number' && Number.isFinite(px) && px > 0) {
      out.add(t * 1000, px);
    }
  }
  return out.values;
}

export async function fetchRealSolHistoricalSeries(options?: { forceRefresh?: boolean }): Promise<HistoricalInputs> {
  // Take one UTC cutoff across all providers, including calls that straddle midnight.
  const closedBeforeMs = Math.floor(Date.now() / HISTORY_DAY_MS) * HISTORY_DAY_MS;
  const cacheKey = `defillama-sol-hist:v6:${closedBeforeMs}`;
  if (options?.forceRefresh) HISTORY_CACHE.delete(cacheKey);
  const cached = HISTORY_CACHE.get(cacheKey);
  if (cached) return structuredClone(cached);

  const degradedSources: string[] = [];
  let failedFetch = false;
  const read = async (key: string, request: Promise<Map<string, number>>): Promise<Map<string, number>> => {
    try {
      const values = await request;
      if (!values.size) throw new Error('No valid observations');
      return values;
    } catch (err) {
      failedFetch = true;
      degradedSources.push(`${key}: ${err instanceof Error ? err.message : 'failed'}`);
      return new Map();
    }
  };
  type PoolKey = keyof typeof DEFILLAMA_SOL_HISTORICAL_POOLS;
  const keys = Object.keys(DEFILLAMA_SOL_HISTORICAL_POOLS) as PoolKey[];
  const pools = new Map(await Promise.all(keys.map(async (key) => [
    key, await read(key, fetchPoolChart(DEFILLAMA_SOL_HISTORICAL_POOLS[key], closedBeforeMs)),
  ] as const)));

  const jitoMap = pools.get('JitoSOL')!;
  const msolMap = pools.get('mSOL')!;
  const jupMap = pools.get('jupSOL')!;
  const infMap = pools.get('INF')!;
  const kamMap = pools.get('kaminoSOL')!;
  const mfiMap = pools.get('marginfiSOL')!;
  const kamUsdcMap = pools.get('kaminoUSDC')!;

  // Every replay step represents one calendar day. A gap must not silently collapse into one step.
  const aligned = Array.from(jitoMap.keys())
    .filter((d) => msolMap.has(d) && jupMap.has(d) && kamMap.has(d))
    .sort();
  let start = Math.max(0, aligned.length - 1);
  while (start > 0 && Date.parse(aligned[start]!) - Date.parse(aligned[start - 1]!) === HISTORY_DAY_MS) start--;
  const commonDays = aligned.slice(start);
  if (commonDays.length < 60) {
    throw new Error('Insufficient aligned historical DeFiLlama SOL yield series (<60 consecutive completed days).');
  }
  if (start > 0) degradedSources.push(`core_yields: excluded ${start} observations before the latest gap`);

  const firstDay = commonDays[0]!;
  const lastDay = commonDays[commonDays.length - 1]!;
  const startMs = Date.parse(firstDay);
  const endExclusiveMs = Date.parse(lastDay) + HISTORY_DAY_MS;
  if (endExclusiveMs < closedBeforeMs) {
    degradedSources.push(`core_yields: last aligned day ${lastDay}, expected ${utcDay(closedBeforeMs - HISTORY_DAY_MS)}`);
  }

  const readReserve = async (symbol: 'SOL' | 'JupSOL') => {
    try {
      return await fetchKaminoReserve(symbol, startMs, endExclusiveMs);
    } catch (err) {
      failedFetch = true;
      degradedSources.push(`Kamino ${symbol}: ${err instanceof Error ? err.message : 'failed'}`);
      return { borrow: new Map<string, number>(), price: new Map<string, number>(), oracle: new Map<string, number>() };
    }
  };
  const [solPriceMap, coinbasePriceMap, btcPriceMap, ethPriceMap, spyPriceMap, native, staked] = await Promise.all([
    read('sol_usd_klines', fetchBinanceDailyCloses('SOLUSDT', startMs, endExclusiveMs)),
    read('coinbase_sol_usd', fetchCoinbaseSolDailyCloses(startMs, endExclusiveMs)),
    read('btc_usd_klines', fetchBinanceDailyCloses('BTCUSDT', startMs, endExclusiveMs)),
    read('eth_usd_klines', fetchBinanceDailyCloses('ETHUSDT', startMs, endExclusiveMs)),
    read('spy_yahoo', fetchYahooDailyCloses('SPY', startMs, endExclusiveMs)),
    readReserve('SOL'),
    readReserve('JupSOL'),
  ]);
  const kaminoBorrowMap = native.borrow;
  const oracleRatios = pairedRatios(staked.oracle, native.oracle);
  const reserveRatios = pairedRatios(staked.price, native.price);

  // Only the exchange-traded SPY benchmark observes weekends and holidays. Never
  // carry a stale 24/7 close, an absent stablecoin yield, or a different asset's APY.
  const spyAligned = new Map<string, number>();
  for (const day of commonDays) {
    for (let age = 0; age <= 3; age++) {
      const px = spyPriceMap.get(utcDay(Date.parse(day) - age * HISTORY_DAY_MS));
      if (px !== undefined) {
        spyAligned.set(day, px);
        break;
      }
    }
  }

  const checkCoverage = (source: string, data: Map<string, number>, consequence: string) => {
    const missing = commonDays.reduce((n, day) => n + Number(!data.has(day)), 0);
    if (missing) degradedSources.push(`${source}: ${missing}/${commonDays.length} days missing, ${consequence}`);
  };
  checkCoverage('INF', infMap, 'full-period INF benchmark unavailable');
  checkCoverage('marginfiSOL', mfiMap, 'venue unavailable on those dates');
  checkCoverage('kaminoUSDC', kamUsdcMap, 'cash comparison unavailable');
  checkCoverage('kamino_borrow', kaminoBorrowMap, 'borrow estimated from supply on those dates');
  checkCoverage('jupSOL_oracle', oracleRatios, 'oracle sensitivity unavailable');
  checkCoverage('jupSOL_reserve', reserveRatios, 'reserve price sensitivity unavailable');
  checkCoverage('sol_usd_klines', solPriceMap, 'USD comparisons unavailable');
  checkCoverage('coinbase_sol_usd', coinbasePriceMap, 'Coinbase price comparison unavailable');
  checkCoverage('btc_usd_klines', btcPriceMap, 'BTC curve unavailable');
  checkCoverage('spy_yahoo', spyAligned, 'SPY curve unavailable');

  const series = commonDays.map((day): HistoricalDayRates => {
    const kaminoSupply = kamMap.get(day)!;
    const kaminoBorrow = kaminoBorrowMap.get(day);
    const marginfiSupply = mfiMap.get(day);
    const inf = infMap.get(day);
    return {
      day,
      jito: jitoMap.get(day)!,
      msol: msolMap.get(day)!,
      jupsol: jupMap.get(day)!,
      inf: inf ?? 0,
      ...(inf === undefined ? { infAvailable: false } : {}),
      kaminoSupply,
      kaminoBorrow: kaminoBorrow ?? estimateKaminoSolBorrowFromSupply(kaminoSupply),
      kaminoBorrowSource: kaminoBorrow === undefined ? 'supply_estimate' : 'kamino_reserve',
      ...(oracleRatios.has(day) ? { jupSolOracleRatio: oracleRatios.get(day) } : {}),
      ...(reserveRatios.has(day) ? { jupSolReserveRatio: reserveRatios.get(day) } : {}),
      marginfiSupply: marginfiSupply ?? 0,
      marginfiBorrow: marginfiSupply === undefined ? 0 : estimateMarginfiSolBorrowFromSupply(marginfiSupply),
      ...(marginfiSupply === undefined ? { marginfiAvailable: false } : {}),
      ...(solPriceMap.has(day) ? { solPriceUsd: solPriceMap.get(day) } : {}),
      ...(coinbasePriceMap.has(day) ? { coinbaseSolPriceUsd: coinbasePriceMap.get(day) } : {}),
      ...(kamUsdcMap.has(day) ? { kaminoUsdcApy: kamUsdcMap.get(day) } : {}),
      ...(btcPriceMap.has(day) ? { btcPriceUsd: btcPriceMap.get(day) } : {}),
      ...(spyAligned.has(day) ? { spyPriceUsd: spyAligned.get(day) } : {}),
    };
  });

  const marketReturn = (prices: Map<string, number>): number | null => {
    const first = prices.get(firstDay);
    const last = prices.get(lastDay);
    if (first === undefined || last === undefined) return null;
    const changePct = (last / first - 1) * 100;
    // Keep full precision until both the percentage and the dollar endpoint are computed.
    return Number.isFinite(changePct * 100) ? changePct : null;
  };
  const marketExtras = { btcReturnPct: marketReturn(btcPriceMap), ethReturnPct: marketReturn(ethPriceMap) };
  if (marketExtras.ethReturnPct === null) degradedSources.push('eth_usd_klines: ETH endpoint return unavailable');
  const inputs = { series, marketExtras, degradedSources: degradedSources.sort() };
  // Preserve warnings for structural coverage gaps. A failed network request is retried next time.
  if (!failedFetch) HISTORY_CACHE.set(cacheKey, structuredClone(inputs));
  return inputs;
}

function validateSeries(series: HistoricalDayRates[]): void {
  if (!Array.isArray(series) || series.length < 60) {
    throw new Error('Historical backtest requires at least 60 aligned daily observations.');
  }
  let prev = 0;
  for (const [i, row] of series.entries()) {
    const ms = Date.parse(`${row?.day}T00:00:00Z`);
    if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== row.day ||
        (i > 0 && ms - prev !== HISTORY_DAY_MS)) {
      throw new Error(`Expected consecutive, ascending UTC dates at observation ${i}.`);
    }
    prev = ms;
    for (const key of ['jito', 'msol', 'jupsol', 'inf', 'kaminoSupply', 'kaminoBorrow',
                       'marginfiSupply', 'marginfiBorrow', 'kaminoUsdcApy'] as const) {
      if (key === 'kaminoUsdcApy' && row[key] === undefined) continue;
      if (key === 'inf' && row.infAvailable === false) continue;
      if ((key === 'marginfiSupply' || key === 'marginfiBorrow') && row.marginfiAvailable === false) continue;
      const rate = row[key];
      if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= -100) {
        throw new Error(`Invalid ${key} APY on ${row.day}.`);
      }
    }
    for (const key of ['solPriceUsd', 'coinbaseSolPriceUsd', 'btcPriceUsd', 'spyPriceUsd',
                       'jupSolOracleRatio', 'jupSolReserveRatio'] as const) {
      const price = row[key];
      if (price !== undefined && (!Number.isFinite(price) || price <= 0)) {
        throw new Error(`Invalid ${key} on ${row.day}.`);
      }
    }
  }
}

// A rate snapshot proxies that day's accrual, not a realized trade or a tradable close.
// Debt and collateral compound independently. Netting annual percentages before
// taking a daily root would clip large borrow spikes to the same artificial loss.
function daily(apyPct: number): number {
  return Math.expm1(Math.log1p(apyPct / 100) / 365);
}

function loopReturn(leverage: number, staking: number, borrow: number): number {
  return leverage * daily(staking) - (leverage - 1) * daily(borrow);
}

function cagr(growth: number, days: number): number {
  const value = Math.expm1(Math.log(growth) * (365 / days)) * 100;
  if (!Number.isFinite(value)) throw new Error('Non-finite annualized backtest return.');
  return value;
}

function cycleSplit(series: HistoricalDayRates[]) {
  const hasPrices = series.every((r) => r.solPriceUsd !== undefined);
  let idx = 0;
  if (hasPrices) {
    for (let i = 1; i < series.length; i++) {
      if (series[i]!.solPriceUsd! > series[idx]!.solPriceUsd!) idx = i;
    }
  }
  // The peak is used for retrospective attribution only. An endpoint high
  // or plateau reaching the end does not establish a subsequent down leg.
  const peaked = idx > 0 && idx < series.length - 1 && series[idx]!.solPriceUsd! > series.at(-1)!.solPriceUsd!;
  return {
    splitIdx: peaked ? idx : Math.floor((series.length - 1) / 2),
    splitMode: peaked ? 'sol_price_cycle' as const : 'walk_forward_halves' as const,
  };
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
            marginfiSupply: emaMSup ?? 0,
            marginfiBorrow: emaMBor ?? 0,
          };
    out.push({ today, prev, ema });

    emaJup = emaJup === null ? today.jupsol : alpha * today.jupsol + (1 - alpha) * emaJup;
    emaMsol = emaMsol === null ? today.msol : alpha * today.msol + (1 - alpha) * emaMsol;
    emaKSup = emaKSup === null ? today.kaminoSupply : alpha * today.kaminoSupply + (1 - alpha) * emaKSup;
    emaKBor = emaKBor === null ? today.kaminoBorrow : alpha * today.kaminoBorrow + (1 - alpha) * emaKBor;
    emaMSup = today.marginfiAvailable === false ? null
      : emaMSup === null ? today.marginfiSupply : alpha * today.marginfiSupply + (1 - alpha) * emaMSup;
    emaMBor = today.marginfiAvailable === false ? null
      : emaMBor === null ? today.marginfiBorrow : alpha * today.marginfiBorrow + (1 - alpha) * emaMBor;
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
  ) => { dailyReturn: number; swapCostFrac: number; flipped: boolean };
}

// Modeled one-way swap costs (bps/10000): JitoSOL 0.48bp, jupSOL 0.66bp, mSOL 0.77bp, INF 2.77bp
const HALF_JITO = 0.000048;
const HALF_JUP = 0.000066;
const HALF_MSOL = 0.000077;
const HALF_INF = 0.000277;

function lendingSignal(prev: HistoricalDayRates, ema: CausalDayPoint['ema']) {
  const marginfi = prev.marginfiAvailable !== false;
  return {
    bestSupEma: marginfi ? Math.max(ema.kaminoSupply, ema.marginfiSupply) : ema.kaminoSupply,
    bestSupSpot: marginfi ? Math.max(prev.kaminoSupply, prev.marginfiSupply) : prev.kaminoSupply,
    bestSupV: marginfi && prev.marginfiSupply > prev.kaminoSupply + 0.15 ? 'm' : 'k',
  };
}

function unleveredReturn(mode: string, today: HistoricalDayRates): number {
  if (mode === 'lend_k') return daily(today.kaminoSupply);
  if (mode === 'lend_m') return today.marginfiAvailable === false ? 0 : daily(today.marginfiSupply);
  return daily(today.jupsol);
}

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
        // First interval starts at 1x regardless of future rates.
        s.mode = 'spot';
        s.lev = 1;
        s.hold = 0;
        cost = HALF_JUP * m;
      } else {
        s.hold++;
        const { bestSupEma, bestSupSpot, bestSupV } = lendingSignal(prev, ema);
        if (s.mode === 'lend_m' && prev.marginfiAvailable === false) {
          // A missing close earns no unobserved interest. Move venues only once
          // the gap is known, never by consulting the as-yet-unseen day's quote.
          s.mode = 'lend_k';
          s.hold = 0;
          flipped = true;
        }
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

      const dailyReturn = s.mode === 'loop'
        ? loopReturn(s.lev, today.jupsol, today.kaminoBorrow)
        : unleveredReturn(s.mode, today);
      return { dailyReturn, swapCostFrac: cost, flipped };
    },
  },
  {
    id: 'tg-sol-ema-jupsol-7_5x',
    name: 'Turgalium EMA-Guarded Kamino jupSOL (1x–7.5x)',
    shortLabel: 'tgSOL-jupSOL 7.5x EMA',
    kind: 'ema_guarded_loop',
    maxLeverage: 7.5,
    description:
      'Runs 7.5x Kamino jupSOL loop only when both 3d-EMA spread >= +70 bps and spot spread >= +55 bps; returns to 1x jupSOL after the spread falls below the exit threshold.',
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
      const dailyReturn = s.mode === 'loop'
        ? loopReturn(s.lev, today.jupsol, today.kaminoBorrow)
        : daily(today.jupsol);
      return { dailyReturn, swapCostFrac: cost, flipped };
    },
  },
  {
    id: 'tg-sol-zerolev-flip',
    name: 'Turgalium Zero-Leverage Flipper (1x jupSOL ↔ Lend SOL)',
    shortLabel: 'tgSOL-ZeroLev-Flip',
    kind: 'zero_lev_flip',
    maxLeverage: 1.0,
    description:
      'No borrowing. Holds 1x jupSOL in calm markets and flips to native Kamino/Marginfi SOL lending whenever supply APY spikes above staking.',
    step: ({ today, prev, ema }, s, first, m) => {
      let cost = 0;
      let flipped = false;
      if (first) {
        s.mode = 'spot';
        s.hold = 0;
        cost = HALF_JUP * m;
      } else {
        s.hold++;
        const { bestSupEma, bestSupSpot, bestSupV } = lendingSignal(prev, ema);
        if (s.mode === 'lend_m' && prev.marginfiAvailable === false) {
          // A missing close earns no unobserved interest. Move venues only once
          // the gap is known, never by consulting the as-yet-unseen day's quote.
          s.mode = 'lend_k';
          s.hold = 0;
          flipped = true;
        }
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
      return { dailyReturn: unleveredReturn(s.mode, today), swapCostFrac: cost, flipped };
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
      const dailyReturn = s.mode === 'loop'
        ? loopReturn(s.lev, today.msol, today.kaminoBorrow)
        : daily(today.msol);
      return { dailyReturn, swapCostFrac: cost, flipped };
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
      return { dailyReturn: daily(today.jupsol), swapCostFrac: first ? HALF_JUP * m : 0, flipped: false };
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
      return { dailyReturn: daily(today.inf), swapCostFrac: first ? HALF_INF * m : 0, flipped: false };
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
      return { dailyReturn: daily(today.jito), swapCostFrac: first ? HALF_JITO * m : 0, flipped: false };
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
      return { dailyReturn: daily(today.jito * 0.92 * 0.95), swapCostFrac: 0, flipped: false };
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
      return { dailyReturn: daily(today.jito * 0.92 * 0.65), swapCostFrac: 0, flipped: false };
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
      return { dailyReturn: 0, swapCostFrac: 0, flipped: false };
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
        dailyReturn: loopReturn(6, today.jupsol, today.kaminoBorrow),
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
        dailyReturn: loopReturn(6, today.jito, today.kaminoBorrow),
        swapCostFrac: first ? 6.0 * HALF_JITO * m : 0,
        flipped: false,
      };
    },
  },
];

interface SolPath {
  /** Index zero is the opening valuation. Each subsequent index closes one interval. */
  growth: Float64Array;
  modes: string[];
  changes: number[];
  lastState: SimState;
}

function newPosition(): SimState {
  return { mode: 'init', lev: 1, hold: 0 };
}

function netFactor(result: ReturnType<StrategyDef['step']>): number {
  const factor = (1 + result.dailyReturn) * (1 - result.swapCostFrac);
  if (!Number.isFinite(factor) || factor <= 0) throw new Error('Invalid daily equity factor.');
  return factor;
}

function replay(
  timeline: CausalDayPoint[],
  def: StrategyDef,
  slipMult = 1,
  extraBorrowCost = 0,
): SolPath {
  const state = newPosition();
  const growth = new Float64Array(timeline.length);
  const changes: number[] = [];
  const modes = ['init'];
  growth[0] = 1;
  for (let i = 1; i < timeline.length; i++) {
    const point = timeline[i]!;
    // A fixed-exposure shock changes the realized debt cost, never the decision inputs.
    const pt = extraBorrowCost === 0 ? point : {
      ...point,
      today: { ...point.today, kaminoBorrow: point.today.kaminoBorrow + extraBorrowCost },
    };
    const result = def.step(pt, state, i === 1, slipMult);
    growth[i] = growth[i - 1]! * netFactor(result);
    if (result.flipped) changes.push(i);
    modes.push(state.mode);
  }
  return { growth, modes, changes, lastState: state };
}

interface CollateralReplay {
  endSolPer100: number;
  cagrPct: number;
  maxDrawdownPct: number;
  depletedOn: string | null;
}

// Reprice the existing EMA decisions, replacing staking accrual with the change
// in SOL per jupSOL. A daily mark is neither a swap fill nor a liquidation test.
function repriceGuardedCollateral(
  timeline: CausalDayPoint[],
  field: 'jupSolOracleRatio' | 'jupSolReserveRatio',
): CollateralReplay | null {
  if (!timeline.every((pt) => pt.today[field] !== undefined)) return null;
  const def = HISTORICAL_STRATEGIES.find((s) => s.id === 'tg-sol-ema-jupsol-7_5x')!;
  const state = newPosition();
  let nav = 1, peak = 1, drawdown = 0;
  for (let i = 1; i < timeline.length; i++) {
    const pt = timeline[i]!;
    const { swapCostFrac } = def.step(pt, state, i === 1, 1);
    const change = pt.today[field]! / pt.prev[field]! - 1;
    const ret = state.lev * change - (state.lev - 1) * daily(pt.today.kaminoBorrow);
    nav *= (1 - swapCostFrac) * (1 + ret);
    if (nav <= 0) {
      return { endSolPer100: 0, cagrPct: -100, maxDrawdownPct: 100, depletedOn: pt.today.day };
    }
    peak = Math.max(peak, nav);
    drawdown = Math.max(drawdown, 1 - nav / peak);
  }
  return {
    endSolPer100: roundTo(nav * 100),
    cagrPct: roundTo(cagr(nav, timeline.length - 1)),
    maxDrawdownPct: roundTo(drawdown * 100),
    depletedOn: null,
  };
}

function measure(
  path: SolPath,
  start: number,
  end: number,
  benchmarkCagrPct = 0,
): HistoricalBacktestMetrics {
  // Windows share a valuation at the boundary, never a return. Entry costs,
  // leverage, EMA history and cooldowns are continuous across that boundary.
  const { growth, changes, modes } = path;
  const days = end - start;
  let peak = growth[start]!;
  let maxDd = 0;
  let negDays = 0;
  let loopDays = 0;
  let lendDays = 0;
  let mean = 0;
  let m2 = 0;
  for (let i = start + 1; i <= end; i++) {
    const eq = growth[i]!;
    const ret = eq / growth[i - 1]! - 1;
    const delta = ret - mean;
    mean += delta / (i - start);
    m2 += delta * (ret - mean);
    if (ret < 0) negDays++;
    if (modes[i] === 'loop') loopDays++;
    if (modes[i]!.startsWith('lend_')) lendDays++;
    peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, 1 - eq / peak);
  }
  const flips = changes.filter((i) => i > start && i <= end).length;
  const factor = growth[end]! / growth[start]!;
  const cagrPct = cagr(factor, days);
  const annVolPct = Math.sqrt(Math.max(0, m2 / days) * 365) * 100;
  const benchmarkDaily = daily(benchmarkCagrPct);
  return {
    cagrPct,
    totalReturnPct: (factor - 1) * 100,
    endSolPer100: factor * 100,
    maxDrawdownPct: maxDd * 100,
    annVolPct,
    solSharpe: annVolPct > 0.05 ? ((mean - benchmarkDaily) * 36500) / annVolPct : 0,
    negDays,
    flips,
    flipsPerYear: roundTo((flips * 365) / days, 1),
    loopTimePct: roundTo((loopDays / days) * 100, 1),
    lendTimePct: roundTo((lendDays / days) * 100, 1),
  };
}

// Rounding belongs to the response boundary. All thresholds and rankings use
// unrounded measurements, including the half-percent drawdown limit.
function displayMetrics(m: HistoricalBacktestMetrics): HistoricalBacktestMetrics {
  return {
    ...m,
    cagrPct: roundTo(m.cagrPct),
    totalReturnPct: roundTo(m.totalReturnPct),
    endSolPer100: roundTo(m.endSolPer100),
    maxDrawdownPct: roundTo(m.maxDrawdownPct),
    annVolPct: roundTo(m.annVolPct),
    solSharpe: roundTo(m.solSharpe),
  };
}

function summarizePath(series: HistoricalDayRates[], path: SolPath, benchmarkCagrPct: number) {
  const hasUsd = series.every((r) => r.solPriceUsd !== undefined);
  const stride = Math.max(1, Math.floor(series.length / 65));
  const curve: SolHistoricalStrategyResult['equityCurve'] = [];
  let peakUsd = 10_000;
  let maxDdUsd = 0;
  let lastUsd = 10_000;
  for (let i = 0; i < series.length; i++) {
    const row = series[i]!;
    const growth = path.growth[i]!;
    if (hasUsd) {
      lastUsd = 10_000 * growth * (row.solPriceUsd! / series[0]!.solPriceUsd!);
      peakUsd = Math.max(peakUsd, lastUsd);
      maxDdUsd = Math.max(maxDdUsd, 1 - lastUsd / peakUsd);
    }
    if (i % stride === 0 || i === series.length - 1) {
      curve.push({ day: row.day, sol: roundTo(growth * 100, 3), ...(hasUsd ? { usd: roundTo(lastUsd) } : {}) });
    }
  }
  return {
    metrics: measure(path, 0, series.length - 1, benchmarkCagrPct),
    usdSummary: hasUsd ? {
      endUsdPer10k: roundTo(lastUsd),
      usdTotalReturnPct: roundTo((lastUsd / 10_000 - 1) * 100),
      usdMaxDrawdownPct: roundTo(maxDdUsd * 100),
    } : null,
    curve,
  };
}

interface EvaluatedPath {
  def: StrategyDef;
  base: SolPath;
  stressed: SolPath;
  fixed: SolPath;
}

function evaluatePaths(full: CausalDayPoint[], stressed: CausalDayPoint[]): Map<SolHistoricalStrategyId, EvaluatedPath> {
  const paths = new Map<SolHistoricalStrategyId, EvaluatedPath>();
  for (const def of HISTORICAL_STRATEGIES) {
    if (def.id === 'spot-inf-1x' && full.some(({ today }) => today.infAvailable === false)) continue;
    paths.set(def.id, {
      def,
      base: replay(full, def),
      stressed: replay(stressed, def, 3),
      fixed: replay(full, def, 3, 0.5),
    });
  }
  return paths;
}

function forwardSplit(elapsedDays: number): number | null {
  // Minimum 60 prior daily returns and 30 fresh daily returns.
  return elapsedDays < 90 ? null : Math.floor((elapsedDays * 2) / 3);
}

export interface SolForwardTest {
  training: { start: string; end: string; days: number };
  holdout: { start: string; end: string; days: number };
  selectionRule: string;
  selectedId: SolHistoricalStrategyId;
  selectedLabel: string;
  candidates: Array<{ id: SolHistoricalStrategyId; scorePct: number; eligible: boolean }>;
  rows: Array<{
    id: SolHistoricalStrategyId;
    label: string;
    endSolPer100: number;
    totalReturnPct: number;
    maxDrawdownPct: number;
    stressedEndSolPer100: number;
    fixedStressEndSolPer100: number;
    endUsdPer10k: number | null;
    usdMaxDrawdownPct: number | null;
    flips: number;
    curve: SolHistoricalStrategyResult['equityCurve'];
  }>;
  extraSolVsJupSol: number;
  extraSolVsJitoSol: number;
}

/**
 * A chronological shadow test of the selection rule. The full-history leaderboard
 * and the ex-post market peak never enter the decision. All candidates start the
 * second period flat with equal capital, paying their own opening costs.
 */
function runForwardTest(series: HistoricalDayRates[], timeline: CausalDayPoint[], stressed: CausalDayPoint[]): SolForwardTest | null {
  const days = series.length - 1;
  const split = forwardSplit(days);
  if (split === null) return null;
  const candidates = HISTORICAL_STRATEGIES.filter((s) =>
    s.kind === 'regime_flip' || s.kind === 'ema_guarded_loop' || s.kind === 'zero_lev_flip' ||
    s.id === 'spot-jupsol-1x' || s.id === 'spot-jitosol-1x',
  );
  const training = timeline.slice(0, split + 1);
  const trainingStress = stressed.slice(0, split + 1);
  const scores = candidates.map((def) => {
    const base = measure(replay(training, def), 0, split);
    const adaptive = measure(replay(trainingStress, def, 3), 0, split);
    const fixed = measure(replay(training, def, 3, 0.5), 0, split);
    return {
      id: def.id,
      scorePct: Math.min(base.cagrPct, adaptive.cagrPct, fixed.cagrPct),
      eligible: Math.max(base.maxDrawdownPct, adaptive.maxDrawdownPct, fixed.maxDrawdownPct) <= 0.5,
      def,
    };
  });
  const ranked = scores.filter((s) => s.eligible).sort((a, b) =>
    b.scorePct - a.scorePct || a.def.maxLeverage - b.def.maxLeverage || a.id.localeCompare(b.id),
  );
  const selected = ranked[0]?.def ?? HISTORICAL_STRATEGIES.find((s) => s.id === 'legacy-idle-sol')!;
  const holdout = timeline.slice(split);
  const holdoutStress = stressed.slice(split);
  const observations = series.slice(split);
  const testDefs = ranked.length ? candidates : [...candidates, selected];
  const rows = testDefs.map((def) => {
    const base = summarizePath(observations, replay(holdout, def), 0);
    const adaptive = replay(holdoutStress, def, 3);
    const fixed = replay(holdout, def, 3, 0.5);
    return {
      id: def.id,
      label: def.shortLabel,
      endSolPer100: roundTo(base.metrics.endSolPer100),
      totalReturnPct: roundTo(base.metrics.totalReturnPct),
      maxDrawdownPct: roundTo(base.metrics.maxDrawdownPct),
      stressedEndSolPer100: roundTo(adaptive.growth.at(-1)! * 100),
      fixedStressEndSolPer100: roundTo(fixed.growth.at(-1)! * 100),
      endUsdPer10k: base.usdSummary?.endUsdPer10k ?? null,
      usdMaxDrawdownPct: base.usdSummary?.usdMaxDrawdownPct ?? null,
      flips: base.metrics.flips,
      curve: base.curve,
    };
  });
  const end = (id: SolHistoricalStrategyId) => rows.find((row) => row.id === id)!.endSolPer100;
  return {
    training: { start: series[0]!.day, end: series[split]!.day, days: split },
    holdout: { start: series[split]!.day, end: series[days]!.day, days: days - split },
    selectionRule: 'Highest minimum SOL CAGR across base, adaptive and fixed-position stress, with at most 0.50% SOL drawdown in each. Ties favor lower leverage, then ID. Otherwise hold idle SOL.',
    selectedId: selected.id,
    selectedLabel: selected.shortLabel,
    candidates: scores.map(({ id, scorePct, eligible }) => ({ id, scorePct: roundTo(scorePct), eligible })),
    rows,
    extraSolVsJupSol: roundTo(end(selected.id) - end('spot-jupsol-1x')),
    extraSolVsJitoSol: roundTo(end(selected.id) - end('spot-jitosol-1x')),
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
  paths = evaluatePaths(fullTl, stressTl),
): SolYieldScorecard {
  const n = series.length;
  const hasSolUsd = series.every(
    (r) => typeof r.solPriceUsd === 'number' && Number.isFinite(r.solPriceUsd) && r.solPriceUsd > 0,
  );

  const { splitIdx, splitMode } = cycleSplit(series);
  const leg1 = splitMode === 'sol_price_cycle' ? 'Bull' : 'First period';
  const leg2 = splitMode === 'sol_price_cycle' ? 'Bear' : 'Second period';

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
    { id: 'tg-sol-zerolev-flip', label: 'tgSOL-ZeroLev-Flip (no borrowing)', role: 'companion_strategy' },
    { id: 'spot-jupsol-1x', label: '1x jupSOL spot', role: 'lst_benchmark' },
    { id: 'spot-jitosol-1x', label: '1x JitoSOL Spot (LST Standard)', role: 'lst_benchmark' },
    { id: 'legacy-native-validator', label: 'Legacy Native Validator (5% fee)', role: 'legacy_benchmark' },
    { id: 'legacy-exchange-staking', label: 'Coinbase Legacy Stake (35% fee)', role: 'legacy_benchmark' },
    { id: 'static-kamino-jupsol-6x', label: 'Static 6x Kamino jupSOL (Control)', role: 'control_trap' },
  ];

  const primary = paths.get('tg-sol-ema-jupsol-7_5x')!.base;
  const primaryMode = primary.lastState.mode;
  const primaryHold = primary.lastState.hold;
  const lastFlip = primary.changes.at(-1);
  const primaryDaysInMode = n - (lastFlip ?? 1);
  const primaryLastFlipDate = lastFlip === undefined ? null : series[lastFlip - 1]!.day;
  const rawRows = specs.map((spec) => {
    const { base, stressed, fixed } = paths.get(spec.id)!;
    const full = measure(base, 0, n - 1);
    const solCurve = [];
    for (let i = 0; i < n; i++) {
      if (i % stride === 0 || i === n - 1) {
        solCurve.push({ day: series[i]!.day, sol: roundTo(base.growth[i]! * 100, 3) });
      }
    }
    return {
      ...spec,
      bullSolCagrPct: cagr(base.growth[splitIdx]!, splitIdx),
      bearSolCagrPct: cagr(base.growth[n - 1]! / base.growth[splitIdx]!, n - 1 - splitIdx),
      fullSolCagrPct: full.cagrPct,
      endSolPer100: full.endSolPer100,
      maxSolDrawdownPct: full.maxDrawdownPct,
      stressSolCagrPct: cagr(stressed.growth[n - 1]!, n - 1),
      fixedStressSolCagrPct: cagr(fixed.growth[n - 1]!, n - 1),
      flips: full.flips,
      solCurve,
    };
  });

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
  const fmtSign = (v: number): string => `${v >= 0 ? '+' : ''}${roundTo(v)}`;
  const recommendedAction =
    liveMode === 'LOOP_7_5X'
      ? `Historical model selected the 7.5x Kamino jupSOL loop (jupSOL ${roundTo(lastDay.jupsol, 2)}% vs Kamino borrow ${roundTo(lastDay.kaminoBorrow, 2)}%, 3d-EMA spread ${fmtSign(liveEmaSpreadPct)}%).`
      : `Historical model selected 1x jupSOL (jupSOL ${roundTo(lastDay.jupsol, 2)}% vs Kamino borrow ${roundTo(lastDay.kaminoBorrow, 2)}%, 3d-EMA spread ${fmtSign(liveEmaSpreadPct)}%).`;

  const ddReductionVsStaticPct =
    static6x.maxSolDrawdownPct > 0
      ? ((static6x.maxSolDrawdownPct - strat.maxSolDrawdownPct) / static6x.maxSolDrawdownPct) * 100
      : 0;
  const extraVsCex = roundTo(strat.endSolPer100 - legacyCex.endSolPer100, 2);
  const worstStress = Math.min(strat.stressSolCagrPct, strat.fixedStressSolCagrPct);
  const stressBuffer = roundTo(worstStress - jito1x.fullSolCagrPct, 2);

  const gates: AllWeatherGateResult[] = [
    {
      id: 'beats_passive_lsts',
      label: 'Beats jupSOL and JitoSOL in both periods with under 0.5% SOL drawdown',
      passed:
        strat.bullSolCagrPct > jup1x.bullSolCagrPct &&
        strat.bearSolCagrPct > jup1x.bearSolCagrPct &&
        strat.fullSolCagrPct > jup1x.fullSolCagrPct &&
        strat.bullSolCagrPct > jito1x.bullSolCagrPct &&
        strat.bearSolCagrPct > jito1x.bearSolCagrPct &&
        strat.fullSolCagrPct > jito1x.fullSolCagrPct &&
        strat.maxSolDrawdownPct < 0.5,
      summary: `${leg1} ${fmtSign(strat.bullSolCagrPct)}% vs ${fmtSign(jup1x.bullSolCagrPct)}% · ${leg2} ${fmtSign(strat.bearSolCagrPct)}% vs ${fmtSign(jup1x.bearSolCagrPct)}% (${roundTo(strat.maxSolDrawdownPct)}% Max SOL DD)`,
    },
    {
      id: 'beats_legacy_staking',
      label: 'Beats Legacy Validator & Coinbase Staking',
      passed: strat.endSolPer100 > legacyNative.endSolPer100 && strat.endSolPer100 > legacyCex.endSolPer100,
      summary: `${fmtSign(strat.extraSolVsLegacyNative)} extra SOL vs Native 5% (${fmtSign(extraVsCex)} SOL vs Coinbase 35%) per 100 SOL`,
    },
    {
      id: 'survives_3x_stress',
      label: 'Beats JitoSOL in both cost shocks',
      passed: worstStress > jito1x.fullSolCagrPct,
      summary: `Adaptive ${fmtSign(strat.stressSolCagrPct)}% · Fixed positions ${fmtSign(strat.fixedStressSolCagrPct)}% vs JitoSOL ${fmtSign(jito1x.fullSolCagrPct)}% (smaller margin ${fmtSign(stressBuffer)} pp)`,
    },
    {
      id: 'avoids_static_trap',
      label: 'Beats static 6x in period two and cuts drawdown by at least 80%',
      passed: strat.bearSolCagrPct > static6x.bearSolCagrPct && ddReductionVsStaticPct >= 80,
      summary: `${leg2} ${fmtSign(strat.bearSolCagrPct)}% vs Static 6x ${fmtSign(static6x.bearSolCagrPct)}% · cut SOL DD by ${roundTo(ddReductionVsStaticPct, 1)}% (${roundTo(strat.maxSolDrawdownPct)}% vs ${roundTo(static6x.maxSolDrawdownPct)}%)`,
    },
  ];

  const displayedRows = rows.map((row) => ({
    ...row,
    bullSolCagrPct: roundTo(row.bullSolCagrPct),
    bearSolCagrPct: roundTo(row.bearSolCagrPct),
    fullSolCagrPct: roundTo(row.fullSolCagrPct),
    endSolPer100: roundTo(row.endSolPer100),
    maxSolDrawdownPct: roundTo(row.maxSolDrawdownPct),
    stressSolCagrPct: roundTo(row.stressSolCagrPct),
    fixedStressSolCagrPct: roundTo(row.fixedStressSolCagrPct),
  }));
  return {
    strategyId: 'tg-sol-ema-jupsol-7_5x',
    strategyName: 'tgSOL-jupSOL 7.5x EMA (100% SOL-Denominated Yield)',
    liveSignal: {
      asOfDate: lastDay.day,
      mode: liveMode,
      jupSolApyPct: roundTo(lastDay.jupsol, 2),
      kaminoBorrowApyPct: roundTo(lastDay.kaminoBorrow, 2),
      kaminoBorrowSource: lastDay.kaminoBorrowSource ?? 'provided',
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
      peakSolUsd: splitMode === 'sol_price_cycle' ? roundTo(series[splitIdx]!.solPriceUsd!, 2) : null,
      bullDays: splitIdx,
      bullSolPriceChangePct: hasSolUsd
        ? roundTo(((series[splitIdx]!.solPriceUsd! / series[0]!.solPriceUsd!) - 1) * 100, 1)
        : null,
      bullAvgJupSolApyPct: roundTo(avgOf(1, splitIdx + 1, (r) => r.jupsol), 2),
      bullAvgKaminoBorrowPct: roundTo(avgOf(1, splitIdx + 1, (r) => r.kaminoBorrow), 2),
      bearDays: n - 1 - splitIdx,
      bearSolPriceChangePct: hasSolUsd
        ? roundTo(((series[n - 1]!.solPriceUsd! / series[splitIdx]!.solPriceUsd!) - 1) * 100, 1)
        : null,
      bearAvgJupSolApyPct: roundTo(avgOf(splitIdx + 1, n, (r) => r.jupsol), 2),
      bearAvgKaminoBorrowPct: roundTo(avgOf(splitIdx + 1, n, (r) => r.kaminoBorrow), 2),
    },
    strategy: displayedRows.find((row) => row.id === strat.id)!,
    rows: displayedRows,
    gates,
    gatesPassedCount: gates.filter((g) => g.passed).length,
    gatesTotalCount: gates.length,
  };
}

export interface UsdReplaySummary {
  endUsdPer10k: number;
  returnPct: number;
  maxDrawdownPct: number;
  switches: number;
}

export interface AllWeatherComparison {
  /** Fraction rotated from USDC to the SOL strategy at each bullish entry. Exposure subsequently drifts. */
  solEntryPct: 100 | 50;
  base: UsdReplaySummary;
  holdout: UsdReplaySummary | null;
  holdoutDelayedTrend: UsdReplaySummary | null;
  holdoutHigherCosts: UsdReplaySummary | null;
  holdoutCombined: UsdReplaySummary | null;
  higherCosts: UsdReplaySummary;
  delayedTrend: UsdReplaySummary;
  usdCurve: AllWeatherBenchmarkRow['usdCurve'];
}

function usdReplaySummary(values: Float64Array, switches: number): UsdReplaySummary {
  let peak = 10_000;
  let drawdown = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, 1 - value / peak);
  }
  const end = values.at(-1)!;
  return {
    endUsdPer10k: roundTo(end),
    returnPct: roundTo((end / 10_000 - 1) * 100),
    maxDrawdownPct: roundTo(drawdown * 100),
    switches,
  };
}

// USD trend model, reduced-exposure comparison, and passive benchmarks.
export function computeAllWeatherScorecard(
  series: HistoricalDayRates[],
  fullTl: CausalDayPoint[],
  stressTl = buildCausalTimeline(series, 0.5),
): AllWeatherScorecard | null {
  const n = series.length;
  if (n < 60) return null;
  const hasSolUsd = series.every((r) => typeof r.solPriceUsd === 'number' && Number.isFinite(r.solPriceUsd) && r.solPriceUsd > 0);
  const hasUsdcApy = series.every((r) => typeof r.kaminoUsdcApy === 'number' && Number.isFinite(r.kaminoUsdcApy));
  if (!hasSolUsd || !hasUsdcApy) return null;

  const solP = series.map((r) => r.solPriceUsd!);
  const { splitIdx, splitMode } = cycleSplit(series);
  const flipDef = HISTORICAL_STRATEGIES.find((s) => s.id === 'tg-sol-regime-flip')!;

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
  const exact = new Map<AllWeatherBenchmarkRow['id'], { end: number; dd: number }>();
  const summarizeUsdCurve = (
    id: AllWeatherBenchmarkRow['id'],
    label: string,
    role: AllWeatherBenchmarkRow['role'],
    eq: Float64Array,
    flips: number,
    rfCagrPct: number,
  ): AllWeatherBenchmarkRow => {
    const endUsd = eq[n - 1]!;
    const peakLegUsd = eq[splitIdx]!;
    const bullLegPct = ((peakLegUsd / 10_000) - 1) * 100;
    const bearLegPct = peakLegUsd > 0 ? ((endUsd / peakLegUsd) - 1) * 100 : 0;
    const fullCyclePct = ((endUsd / 10_000) - 1) * 100;
    const cagrPct = cagr(endUsd / 10_000, n - 1);

    let pk = 10_000;
    let maxDd = 0;
    const rets: number[] = [];
    const usdCurve: Array<{ day: string; usd: number }> = [];
    for (let i = 0; i < n; i++) {
      const v = eq[i]!;
      if (v > pk) pk = v;
      const dd = pk > 0 ? ((pk - v) / pk) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
      if (i > 0) rets.push(v / eq[i - 1]! - 1);
      if (i === 0 || i === n - 1 || i % stride === 0) {
        usdCurve.push({ day: series[i]!.day, usd: roundTo(v, 2) });
      }
    }
    const meanR = rets.reduce((s, x) => s + x, 0) / Math.max(1, rets.length);
    const annVol =
      Math.sqrt(rets.reduce((s, x) => s + (x - meanR) ** 2, 0) / Math.max(1, rets.length)) * Math.sqrt(365) * 100;
    const usdSharpe = annVol > 0.05 ? ((meanR - daily(rfCagrPct)) * 36500) / annVol : 0;
    const calmarRatio = maxDd > 0 ? roundTo(cagrPct / maxDd) : null;
    exact.set(id, { end: endUsd, dd: maxDd });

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
      calmarRatio,
      endSolPer10k: roundTo(endUsd / solP[n - 1]!, 2),
      flips,
      usdCurve,
    };
  };

  // 1. USDC lending benchmark, with a $1 USDC valuation throughout.
  const eqCash = new Float64Array(n);
  eqCash[0] = 10_000;
  for (let i = 1; i < n; i++) eqCash[i] = eqCash[i - 1]! * (1 + daily(series[i]!.kaminoUsdcApy!));
  const cashCagrPct = cagr(eqCash[n - 1]! / 10_000, n - 1);
  const cashRow = summarizeUsdCurve('bench-kamino-usdc-cash', 'Kamino USDC lending', 'cash_floor', eqCash, 0, cashCagrPct);

  // A fresh SOL sleeve pays the SOL/USDC switch and jupSOL acquisition.
  // Between switches, leave both sleeves alone apart from their own accruals.
  const simulate = (solEntryPct: 50 | 100, options: {
    start?: number;
    delayTrend?: boolean;
    stressCosts?: boolean;
  } = {}) => {
    const { start = 0, delayTrend = false, stressCosts = false } = options;
    const timeline = stressCosts ? stressTl : fullTl;
    const multiplier = stressCosts ? 3 : 1;
    const afterSwap = 1 - 0.001 * multiplier;
    const equity = new Float64Array(n - start);
    let position = newPosition();
    let inSol = false;
    let solQty = 0;
    let usdcQty = 10_000;
    let switches = 0;
    let lastFlipDate: string | null = null;
    let daysInRegime = 0;
    equity[0] = 10_000;
    for (let i = start + 1; i < n; i++) {
      const signal = delayTrend ? i - 1 : i;
      if (signal >= 10) {
        const wantSol = ema30[signal]! > ema60[signal]! * 1.005;
        const wantCash = ema30[signal]! < ema60[signal]! * 0.995;
        if (!inSol && wantSol) {
          position = newPosition();
          const rotated = usdcQty * (solEntryPct / 100);
          solQty = (rotated * afterSwap) / solP[i - 1]!;
          usdcQty -= rotated;
          inSol = true;
          switches++;
          lastFlipDate = series[i - 1]!.day;
          daysInRegime = 0;
        } else if (inSol && wantCash) {
          const unwindCost = position.mode.startsWith('lend_') ? 0 : position.lev * HALF_JUP * multiplier;
          usdcQty += solQty * (1 - unwindCost) * solP[i - 1]! * afterSwap;
          solQty = 0;
          inSol = false;
          switches++;
          lastFlipDate = series[i - 1]!.day;
          daysInRegime = 0;
        }
      }
      daysInRegime++;
      if (inSol) {
        solQty *= netFactor(flipDef.step(timeline[i]!, position, position.mode === 'init', multiplier));
      }
      usdcQty *= 1 + daily(series[i]!.kaminoUsdcApy!);
      equity[i - start] = usdcQty + solQty * solP[i]!;
    }
    return { equity, inSol, lastFlipDate, daysInRegime, switches, summary: usdReplaySummary(equity, switches) };
  };

  const original = simulate(100);
  const { inSol, lastFlipDate, daysInRegime } = original;
  const stratRow = summarizeUsdCurve(
    'tg-sol-all-weather-30-60',
    'tgSOL-AllWeather (30d/60d)',
    'strategy',
    original.equity,
    original.switches,
    cashCagrPct,
  );

  const split = forwardSplit(n - 1);
  const entryComparisons = ([100, 50] as const).map((solEntryPct) => {
    const base = solEntryPct === 100 ? original : simulate(solEntryPct);
    const usdCurve = [];
    for (let i = 0; i < n; i++) {
      if (i % stride === 0 || i === n - 1) usdCurve.push({ day: series[i]!.day, usd: roundTo(base.equity[i]!) });
    }
    return {
      solEntryPct,
      base: base.summary,
      holdout: split === null ? null : simulate(solEntryPct, { start: split }).summary,
      holdoutDelayedTrend: split === null ? null : simulate(solEntryPct, { start: split, delayTrend: true }).summary,
      holdoutHigherCosts: split === null ? null : simulate(solEntryPct, { start: split, stressCosts: true }).summary,
      holdoutCombined: split === null ? null : simulate(solEntryPct, { start: split, stressCosts: true, delayTrend: true }).summary,
      higherCosts: simulate(solEntryPct, { stressCosts: true }).summary,
      delayedTrend: simulate(solEntryPct, { delayTrend: true }).summary,
      usdCurve,
    };
  });
  // Rebase the cash benchmark to the same $10,000 at the holdout boundary.
  const holdoutCash = split === null ? null : usdReplaySummary(
    eqCash.slice(split).map((v) => (v / eqCash[split]!) * 10_000), 0,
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
  eq5050[0] = 10_000;
  for (let i = 1; i < n; i++) {
    b50Sol *= 1 + daily(series[i]!.jito * 0.92 * 0.95);
    b50Usd *= 1 + daily(series[i]!.kaminoUsdcApy!);
    if (i % 91 === 0) {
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
  eqNativeSol[0] = 10_000;
  for (let i = 1; i < n; i++) {
    natQty *= 1 + daily(series[i]!.jito * 0.92 * 0.95);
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

  const strategyExact = exact.get(stratRow.id)!;
  const nativeExact = exact.get(benchNativeRow.id)!;
  const beatsOnBoth = (row: AllWeatherBenchmarkRow) => {
    const target = exact.get(row.id)!;
    return strategyExact.end > target.end && strategyExact.dd < target.dd;
  };
  const gap = (target: AllWeatherBenchmarkRow) => (strategyExact.end - exact.get(target.id)!.end) / 100;
  const signed = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
  const ddGap = strategyExact.dd - exact.get(bench5050Row.id)!.dd;
  const solStackDelta = (strategyExact.end - nativeExact.end) / solP[n - 1]!;

  const gates: AllWeatherGateResult[] = [
    {
      id: 'alpha_vs_50_50',
      label: 'Beats 50/50 Passive Benchmark',
      passed: beatsOnBoth(bench5050Row),
      summary: `${signed(gap(bench5050Row))} pp USD return and ${signed(ddGap)} pp maximum drawdown vs 50/50 staked SOL and USDC`,
    },
    {
      id: 'beats_cash_floor',
      label: 'Clears Cash / USDC Floor',
      passed: strategyExact.end > exact.get(cashRow.id)!.end,
      summary: `${signed(gap(cashRow))} pp USD return vs Kamino USDC lending (${cashRow.fullCyclePct}%)`,
    },
    {
      id: 'sol_preservation',
      label: 'Halves USD drawdown and matches or beats native staking in SOL',
      passed: nativeExact.dd > 0 && strategyExact.dd <= nativeExact.dd / 2 && strategyExact.end >= nativeExact.end,
      summary: `Maximum USD drawdown of ${stratRow.maxDrawdownPct}% vs ${benchNativeRow.maxDrawdownPct}% for native staking, ${signed(solStackDelta)} SOL difference per $10,000`,
    },
    {
      id: 'macro_btc_spy',
      label: 'Beats Spot BTC Risk-Adjusted',
      passed: btcRow !== null && beatsOnBoth(btcRow),
      summary:
        (btcRow ? `${signed(gap(btcRow))} pp USD return vs BTC (${stratRow.maxDrawdownPct}% vs ${btcRow.maxDrawdownPct}% drawdown)` : 'BTC prices unavailable') +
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
          ? `Historical model selected SOL via tgSOL-Regime-Flip (30d EMA $${roundTo(liveEma30, 2)} vs 60d EMA $${roundTo(liveEma60, 2)}, spread ${emaSpreadPct >= 0 ? '+' : ''}${emaSpreadPct}%).`
          : `Historical model selected Kamino USDC (30d EMA $${roundTo(liveEma30, 2)} vs 60d EMA $${roundTo(liveEma60, 2)}, spread ${emaSpreadPct >= 0 ? '+' : ''}${emaSpreadPct}%).`,
    },
    cycleSplit: {
      splitMode,
      splitDate: series[splitIdx]!.day,
      peakDate: splitMode === 'sol_price_cycle' ? series[splitIdx]!.day : null,
      peakSolUsd: splitMode === 'sol_price_cycle' ? roundTo(solP[splitIdx]!, 2) : null,
      bullLegDays: splitIdx,
      bullLegSolPct: roundTo(((solP[splitIdx]! / solP[0]!) - 1) * 100, 1),
      bearLegDays: n - 1 - splitIdx,
      bearLegSolPct: roundTo(((solP[n - 1]! / solP[splitIdx]!) - 1) * 100, 1),
    },
    strategy: stratRow,
    entryComparisons,
    holdoutCash,
    benchmarks,
    gates,
    gatesPassedCount: gates.filter((g) => g.passed).length,
    gatesTotalCount: gates.length,
  };
}

/**
 * SOL and USD replay. Half-period and peak-based comparisons describe the
 * observed path. Only forwardTest selects on a strictly earlier sample.
 */
export function runSolHistoricalBacktest(
  series: HistoricalDayRates[],
  degradedSources: string[] = [],
  marketExtras: { btcReturnPct: number | null; ethReturnPct: number | null } = {
    btcReturnPct: null,
    ethReturnPct: null,
  },
): SolHistoricalBacktestResponse {
  validateSeries(series);
  for (const key of ['btcReturnPct', 'ethReturnPct'] as const) {
    if (marketExtras[key] !== null && !Number.isFinite(marketExtras[key])) {
      throw new Error(`Invalid ${key} benchmark return.`);
    }
  }
  const elapsedDays = series.length - 1;
  const fullTl = buildCausalTimeline(series);
  const stressTl = buildCausalTimeline(series, 0.5);
  const paths = evaluatePaths(fullTl, stressTl);
  const last365Count = Math.min(365, elapsedDays);
  const last365Series = series.slice(-last365Count);
  const half = Math.floor(elapsedDays / 2);
  const dataQuality = {
    kaminoBorrowObservedDays: series.filter((r) => r.kaminoBorrowSource === 'kamino_reserve').length,
    kaminoBorrowEstimatedDays: series.filter((r) => r.kaminoBorrowSource === 'supply_estimate').length,
    kaminoBorrowProvidedDays: series.filter((r) => !r.kaminoBorrowSource).length,
    missingMarginfiDays: series.filter((r) => r.marginfiAvailable === false).length,
    missingInfDays: series.filter((r) => r.infAvailable === false).length,
    missingSolPriceDays: series.filter((r) => r.solPriceUsd === undefined).length,
    missingUsdcDays: series.filter((r) => r.kaminoUsdcApy === undefined).length,
  };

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
    const bestSupply = r.marginfiAvailable === false ? r.kaminoSupply : Math.max(r.kaminoSupply, r.marginfiSupply);
    if (bestSupply > r.jupsol + 0.3) lendWinsDays++;
  }
  const n365 = last365Series.length;

  // Benchmark CAGRs (1x JitoSOL + Legacy Staking baselines)
  const benchmark = paths.get('spot-jitosol-1x')!.base;
  const benchFull = measure(benchmark, 0, elapsedDays).cagrPct;
  const bench365 = measure(benchmark, elapsedDays - last365Count, elapsedDays).cagrPct;
  const legacyNativeRun = summarizePath(series, paths.get('legacy-native-validator')!.base, benchFull);
  const legacyCexRun = summarizePath(series, paths.get('legacy-exchange-staking')!.base, benchFull);
  const legacyIdleRun = summarizePath(series, paths.get('legacy-idle-sol')!.base, benchFull);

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
      btcReturnPct: marketExtras.btcReturnPct === null ? null : roundTo(marketExtras.btcReturnPct),
      btcEndUsdPer10k:
        marketExtras.btcReturnPct !== null ? roundTo(10_000 * (1 + marketExtras.btcReturnPct / 100), 2) : null,
      ethReturnPct: marketExtras.ethReturnPct === null ? null : roundTo(marketExtras.ethReturnPct),
      ethEndUsdPer10k:
        marketExtras.ethReturnPct !== null ? roundTo(10_000 * (1 + marketExtras.ethReturnPct / 100), 2) : null,
    };
  }

  const allStrategies: SolHistoricalStrategyResult[] = Array.from(paths.values(), ({ def, base, stressed, fixed }) => {
    const fullRun = summarizePath(series, base, benchFull);
    const r365 = measure(base, elapsedDays - last365Count, elapsedDays, bench365);
    const w1 = measure(base, 0, half);
    const w2 = measure(base, half, elapsedDays);
    const stress = measure(stressed, 0, elapsedDays, benchFull);
    const fixedStress = measure(fixed, 0, elapsedDays, benchFull);

    // Retrospective composite score. No holdout result is used to tune these weights.
    const minWindowCagr = Math.min(w1.cagrPct, w2.cagrPct);
    const excessFull = fullRun.metrics.cagrPct - benchFull;
    const excess365 = r365.cagrPct - bench365;
    const scoreRaw =
      48 +
      excessFull * 8.5 +
      excess365 * 5.0 +
      (Math.min(stress.cagrPct, fixedStress.cagrPct) - benchFull) * 4.0 +
      (minWindowCagr - 5.0) * 3.0 +
      clamp(fullRun.metrics.solSharpe, -3, 6) * 2.2 -
      fullRun.metrics.maxDrawdownPct * 12.0 -
      Math.max(stress.maxDrawdownPct, fixedStress.maxDrawdownPct) * 4.0 -
      (fullRun.metrics.negDays / elapsedDays) * 45.0;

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
        label: 'Adaptive · 3x swap costs and +50 bps borrowing',
        cagrPct: stress.cagrPct,
        maxDrawdownPct: stress.maxDrawdownPct,
      },
      fixedExposureStress: { cagrPct: fixedStress.cagrPct, maxDrawdownPct: fixedStress.maxDrawdownPct },
      riskAdjustedScore: clamp(scoreRaw, 0, 98.0),
      condensation: {
        status: def.kind === 'legacy_benchmark' ? 'benchmark' : 'pruned',
        role: null,
        rank: 0,
        rationale:
          def.kind === 'legacy_benchmark'
            ? `Legacy benchmark (${roundTo(fullRun.metrics.cagrPct)}% ${elapsedDays}d SOL CAGR, ${roundTo(fullRun.metrics.endSolPer100)} SOL per 100 SOL).`
            : '',
      },
      equityCurve: fullRun.curve,
    };
  });

  allStrategies.sort((a, b) => b.riskAdjustedScore - a.riskAdjustedScore ||
    b.fullHistory.cagrPct - a.fullHistory.cagrPct || a.maxLeverage - b.maxLeverage);
  allStrategies.forEach((s, idx) => {
    s.condensation.rank = idx + 1;
  });

  // Retrospective role leaders must beat passive SOL in base and both stress paths.
  const passesHistGates = (s: SolHistoricalStrategyResult) =>
    s.kind !== 'legacy_benchmark' &&
    s.fullHistory.cagrPct > benchFull &&
    s.fixedExposureStress.cagrPct > benchFull &&
    s.fullHistory.maxDrawdownPct <= 0.5 &&
    s.walkForward.window1CagrPct > 5.0 &&
    s.walkForward.window2CagrPct > 5.0 &&
    s.stressTest.cagrPct > benchFull;

  const picked = new Set<SolHistoricalStrategyId>();

  const spanLabel = `${elapsedDays}d`;

  const bestFlip = allStrategies.find((s) => s.kind === 'regime_flip' && passesHistGates(s));
  if (bestFlip) {
    picked.add(bestFlip.id);
    bestFlip.condensation.status = 'winner';
    bestFlip.condensation.role = 'all_weather_flip';
    bestFlip.condensation.rationale =
      `Top historical regime switcher (+${roundTo(bestFlip.fullHistory.cagrPct)}% ${spanLabel} CAGR, +${bestFlip.alphaVsLegacy.extraSolPer100VsNativeValidator} SOL vs legacy native staking, ${roundTo(bestFlip.fullHistory.maxDrawdownPct)}% Max DD).`;
  }

  const bestGuarded = allStrategies.find(
    (s) => s.kind === 'ema_guarded_loop' && !picked.has(s.id) && passesHistGates(s),
  );
  if (bestGuarded) {
    picked.add(bestGuarded.id);
    bestGuarded.condensation.status = 'winner';
    bestGuarded.condensation.role = 'guarded_loop_alpha';
    bestGuarded.condensation.rationale =
      `Top historical guarded loop (+${roundTo(bestGuarded.fullHistory.cagrPct)}% ${spanLabel} CAGR, ${roundTo(bestGuarded.fullHistory.maxDrawdownPct)}% DD, ${bestGuarded.fullHistory.flipsPerYear} switches/yr, adaptive stress CAGR +${roundTo(bestGuarded.stressTest.cagrPct)}%).`;
  }

  const bestZeroLev = allStrategies.find(
    (s) => (s.kind === 'zero_lev_flip' || s.kind === 'spot_1x') && !picked.has(s.id) && passesHistGates(s),
  );
  if (bestZeroLev) {
    picked.add(bestZeroLev.id);
    bestZeroLev.condensation.status = 'winner';
    bestZeroLev.condensation.role = 'zero_leverage_king';
    bestZeroLev.condensation.rationale =
      `Top historical unlevered strategy (+${roundTo(bestZeroLev.fullHistory.cagrPct)}% ${spanLabel} CAGR, +${bestZeroLev.alphaVsLegacy.extraSolPer100VsNativeValidator} SOL vs legacy native staking, ${roundTo(bestZeroLev.fullHistory.maxDrawdownPct)}% Max DD).`;
  }

  for (const s of allStrategies) {
    if (picked.has(s.id) || s.kind === 'legacy_benchmark') continue;
    const reasons: string[] = [];
    if (s.fullHistory.cagrPct <= benchFull) {
      reasons.push(`did not beat 1x JitoSOL in base conditions (${roundTo(s.fullHistory.cagrPct)}% vs ${roundTo(benchFull)}%)`);
    }
    if (s.fixedExposureStress.cagrPct <= benchFull) {
      reasons.push(`did not beat 1x JitoSOL with fixed-position stress (${roundTo(s.fixedExposureStress.cagrPct)}% vs ${roundTo(benchFull)}%)`);
    }
    if (Math.min(s.walkForward.window1CagrPct, s.walkForward.window2CagrPct) <= 5) {
      reasons.push(`at least one half returned 5% CAGR or less (${roundTo(s.walkForward.window1CagrPct)}%, ${roundTo(s.walkForward.window2CagrPct)}%)`);
    }
    if (s.fullHistory.maxDrawdownPct > 0.5) {
      reasons.push(`elevated historical SOL drawdown (${roundTo(s.fullHistory.maxDrawdownPct)}%)`);
    }
    if (s.stressTest.cagrPct <= benchFull) {
      reasons.push(`underperformed 1x JitoSOL under 3x slippage + 50bp borrow stress (${roundTo(s.stressTest.cagrPct)}% vs ${roundTo(benchFull)}%)`);
    }
    if (reasons.length === 0) {
      reasons.push(`outside the top eligible role choices (score ${roundTo(s.riskAdjustedScore)})`);
    }
    s.condensation.rationale = `Pruned: ${reasons.join('; ')}.`;
  }

  for (const s of allStrategies) {
    s.fullHistory = displayMetrics(s.fullHistory);
    s.last365d = displayMetrics(s.last365d);
    s.riskAdjustedScore = roundTo(s.riskAdjustedScore, 1);
    s.walkForward.window1CagrPct = roundTo(s.walkForward.window1CagrPct);
    s.walkForward.window2CagrPct = roundTo(s.walkForward.window2CagrPct);
    s.walkForward.window1MaxDdPct = roundTo(s.walkForward.window1MaxDdPct);
    s.walkForward.window2MaxDdPct = roundTo(s.walkForward.window2MaxDdPct);
    for (const scenario of [s.stressTest, s.fixedExposureStress]) {
      scenario.cagrPct = roundTo(scenario.cagrPct);
      scenario.maxDrawdownPct = roundTo(scenario.maxDrawdownPct);
    }
  }

  const solYieldScorecard = computeSolYieldScorecard(series, fullTl, stressTl, paths);
  const allWeatherScorecard = computeAllWeatherScorecard(series, fullTl, stressTl);
  let coinbaseComparison: SolHistoricalBacktestResponse['coinbaseComparison'] = null;
  if (allWeatherScorecard && series.every((r) => r.coinbaseSolPriceUsd !== undefined)) {
    const alternate = series.map((r) => ({ ...r, solPriceUsd: r.coinbaseSolPriceUsd }));
    const check = computeAllWeatherScorecard(alternate, buildCausalTimeline(alternate));
    coinbaseComparison = check?.entryComparisons.map(({ usdCurve, ...summary }) => summary) ?? null;
  }

  return {
    version: SOL_HISTORICAL_BACKTEST_VERSION,
    generatedAt: new Date().toISOString(),
    source: dataQuality.kaminoBorrowObservedDays ? 'defillama_and_kamino'
      : dataQuality.kaminoBorrowEstimatedDays ? 'defillama_historical_charts' : 'provided_series',
    totalDays: series.length,
    startDate: series[0]!.day,
    endDate: series[series.length - 1]!.day,
    elapsedDays,
    dataQuality,
    forwardTest: runForwardTest(series, fullTl, stressTl),
    window1Range: { start: series[0]!.day, end: series[half]!.day, days: half },
    window2Range: { start: series[half]!.day, end: series[elapsedDays]!.day, days: elapsedDays - half },
    marketBenchmark,
    solYieldScorecard,
    collateralSensitivity: {
      oracle: repriceGuardedCollateral(fullTl, 'jupSolOracleRatio'),
      reserve: repriceGuardedCollateral(fullTl, 'jupSolReserveRatio'),
    },
    allWeatherScorecard,
    coinbaseComparison,
    regimeStatsLast365d: {
      avgJupSolApyPct: roundTo(sumJup / n365, 2),
      avgMsolApyPct: roundTo(sumMsol / n365, 2),
      avgJitoSolApyPct: roundTo(sumJito / n365, 2),
      avgKaminoSolSupplyPct: roundTo(sumKamSup / n365, 2),
      avgEstKaminoSolBorrowPct: roundTo(sumKamBor / n365, 2),
      avgKaminoSolBorrowPct: roundTo(sumKamBor / n365, 2),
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
