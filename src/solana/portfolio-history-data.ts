import { BoundedTtlCache, InFlightCoalescer } from '../server/cache.js';
import {
  JLP_MINT,
  KAMINO_JLP_COLLATERAL_RESERVE,
  KAMINO_JLP_MARKET,
  KAMINO_JLP_USDC_RESERVE,
  USDC_MINT,
} from './jlp-loop-strategies.js';
import { JUPSOL_MINT, KAMINO_MAIN_JUPSOL_RESERVE, KAMINO_MAIN_MARKET } from './kamino-market.js';

/** One aligned Kamino daily observation. Both USDC reserves are marked independently. */
export interface PortfolioHistoryDay {
  day: string;
  jupSolUsd: number;
  jlpUsd: number;
  usdcUsd: number;
  debtUsdcUsd: number;
  usdcSupplyApyPct: number;
  usdcBorrowApyPct: number;
}

const DAY = 86_400_000;
const MIN_RETURNS = 90;
const MAX_RETURNS = 730;
const history = new InFlightCoalescer(
  new BoundedTtlCache<string, PortfolioHistoryDay[]>({ maxEntries: 6, ttlMs: 30 * 60_000 }),
);

interface Reserve {
  market: string;
  reserve: string;
  symbol: string;
  mint: string;
  rate?: 'supplyInterestAPY' | 'borrowInterestAPY';
}

const reserves = [
  { market: KAMINO_MAIN_MARKET, reserve: KAMINO_MAIN_JUPSOL_RESERVE, symbol: 'JupSOL', mint: JUPSOL_MINT },
  { market: KAMINO_JLP_MARKET, reserve: KAMINO_JLP_COLLATERAL_RESERVE, symbol: 'JLP', mint: JLP_MINT },
  {
    market: KAMINO_MAIN_MARKET, reserve: 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59',
    symbol: 'USDC', mint: USDC_MINT, rate: 'supplyInterestAPY',
  },
  {
    market: KAMINO_JLP_MARKET, reserve: KAMINO_JLP_USDC_RESERVE,
    symbol: 'USDC', mint: USDC_MINT, rate: 'borrowInterestAPY',
  },
] as const satisfies readonly Reserve[];

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseDay(value: string): number {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms) || day(ms) !== value) throw new Error('Expected a valid UTC date in YYYY-MM-DD format.');
  return ms;
}

interface Quote {
  price: number;
  apyPct?: number;
}

async function readReserve(spec: Reserve, start: number, end: number, signal: AbortSignal): Promise<Map<number, Quote>> {
  const label = `Kamino ${spec.symbol} ${spec.rate ?? 'price'}`;
  const url = new URL(`https://api.kamino.finance/kamino-market/${spec.market}/reserves/${spec.reserve}/metrics/history`);
  url.searchParams.set('env', 'mainnet-beta');
  url.searchParams.set('start', new Date(start).toISOString());
  url.searchParams.set('end', new Date(end + DAY).toISOString()); // API end is exclusive
  url.searchParams.set('frequency', 'day');
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${label} history returned HTTP ${response.status}.`);
  const data = await response.json() as {
    reserve?: string;
    history?: Array<{ timestamp?: string; metrics?: Record<string, unknown> }>;
  };
  if (data?.reserve !== spec.reserve || !Array.isArray(data.history) || !data.history.length) {
    throw new Error(`Missing or mismatched ${label} reserve history.`);
  }

  const quotes = new Map<number, Quote>();
  for (const row of data.history) {
    const stamp = row?.timestamp;
    if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z$/.test(stamp)) {
      throw new Error(`Invalid ${label} UTC timestamp.`);
    }
    const date = stamp.slice(0, 10);
    const ms = parseDay(date);
    if (ms < start || ms > end) throw new Error(`${label} timestamp outside the requested range on ${date}.`);
    const metrics = row.metrics;
    if (metrics?.status !== 'Active' || metrics.symbol !== spec.symbol || metrics.mintAddress !== spec.mint) {
      throw new Error(`Inactive or mismatched ${label} reserve on ${date}.`);
    }
    const raw = metrics.assetPriceUSD;
    const price = typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : raw;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
      throw new Error(`Invalid ${label} USD price on ${date}.`);
    }
    const quote: Quote = { price };
    if (spec.rate) {
      const rate = metrics[spec.rate];
      if (typeof rate !== 'number' || !Number.isFinite(rate * 100) || rate < 0) {
        throw new Error(`Invalid ${label} on ${date}.`);
      }
      quote.apyPct = rate * 100;
    }
    const prior = quotes.get(ms);
    if (prior && (prior.price !== price || prior.apyPct !== quote.apyPct)) {
      throw new Error(`Conflicting ${label} observations on ${date}.`);
    }
    quotes.set(ms, quote);
  }
  // With one unique mark per UTC day within [start, end], any missing start or
  // interior date places a later mark beyond the last expected contiguous day.
  for (let i = 0; i < quotes.size; i++) {
    const ms = start + i * DAY;
    if (!quotes.has(ms)) throw new Error(`Missing ${label} observation on ${day(ms)}.`);
  }
  return quotes;
}

/**
 * Inclusive UTC range. A return needs two marks. Default to 730 completed
 * intervals through yesterday. Only an implicit end can absorb publication lag.
 */
export async function fetchPortfolioHistory(options: {
  startDate?: string;
  endDate?: string;
} = {}): Promise<PortfolioHistoryDay[]> {
  const today = Math.floor(Date.now() / DAY) * DAY;
  const rolling = options.endDate === undefined;
  const end = options.endDate === undefined ? today - DAY : parseDay(options.endDate);
  const start = options.startDate === undefined ? end - MAX_RETURNS * DAY : parseDay(options.startDate);
  const returns = (end - start) / DAY;
  if (end >= today) throw new Error('Portfolio history requires completed UTC days.');
  if (returns < MIN_RETURNS || returns > MAX_RETURNS) throw new Error('Portfolio history requires 90–730 daily returns.');
  const key = `${today}:${start}:${end}:${rolling ? 'rolling' : 'exact'}`;
  const { value } = await history.run(key, async () => {
    const signal = AbortSignal.timeout(12_000);
    const feeds = await Promise.all(reserves.map((spec) => readReserve(spec, start, end, signal)));
    const count = Math.min(...feeds.map((feed) => feed.size));
    const missing = returns + 1 - count;
    if (missing > (rolling ? 2 : 0) || count <= MIN_RETURNS) {
      throw new Error(`Incomplete Kamino portfolio history through ${day(end)}. Last aligned date is ${day(start + (count - 1) * DAY)}.`);
    }
    const [stake, jlp, stable, debt] = feeds;
    return Array.from({ length: count }, (_, i): PortfolioHistoryDay => {
      const ms = start + i * DAY;
      const supply = stable.get(ms)!;
      const borrow = debt.get(ms)!;
      return {
        day: day(ms),
        jupSolUsd: stake.get(ms)!.price,
        jlpUsd: jlp.get(ms)!.price,
        usdcUsd: supply.price,
        debtUsdcUsd: borrow.price,
        usdcSupplyApyPct: supply.apyPct!,
        usdcBorrowApyPct: borrow.apyPct!,
      };
    });
  });
  // A caller can change its own simulation inputs without mutating a shared cache entry.
  return value.map((row) => ({ ...row }));
}
