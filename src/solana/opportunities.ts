import { KAMINO_MAIN_USDC } from './kamino-market.js';
import { SOLANA_JUPITER_LEND_JLUSDC_MINT } from './strategy-policy.js';
import { PROTOCOL_FEE_BPS } from '../scanner/chains.js';
import { BoundedTtlCache, InFlightCoalescer } from '../server/cache.js';
import {
  JUPITER_LEND_EARN_TOKENS_URL,
  KAMINO_MAIN_MARKET_RESERVES_URL,
  SOLANA_JUPSOL_MINT,
  SOLANA_USDC_MINT,
  SOLANA_WSOL_MINT,
} from './yield-park.js';
import {
  aprToApyPct,
  apyToAprPct,
  compoundingPeriodsPerYear,
  fetchSolanaPositionMonitor,
  JUPITER_PERPS_JLP_INFO_URL,
  KAMINO_JLP_MARKET_ADDRESS,
  SANCTUM_APY_INCEPTION_URL,
  type SolanaCompoundingModel,
  type SolanaPositionItem,
} from './position-monitor.js';

export const SOLANA_OPPORTUNITIES_VERSION = 'turgalium-solana-opportunities-v1';
export const DEFILLAMA_YIELDS_POOLS_URL = 'https://yields.llama.fi/pools';
export const KAMINO_JLP_MARKET_RESERVES_URL = `https://api.kamino.finance/kamino-market/${KAMINO_JLP_MARKET_ADDRESS}/reserves/metrics`;

export const DEFAULT_OPPORTUNITIES_CACHE_TTL_MS = 60_000;
export const DEFAULT_OPPORTUNITIES_TIMEOUT_MS = 4_500;

export type SolanaOpportunityBucket = 'sol' | 'stablecoin' | 'other';
export type SolanaOpportunityRiskTier = 'low' | 'moderate' | 'elevated';
export type SolanaInAppStrategyId =
  | 'jupsol'
  | 'jitosol'
  | 'msol'
  | 'inf'
  | 'hylosol'
  | 'jlp'
  | 'jupiter_lend_usdc'
  | 'kamino_usdc';

const ONE_CLICK_SWAP_STRATEGIES = new Set<SolanaInAppStrategyId>([
  'jupsol',
  'jitosol',
  'msol',
  'inf',
  'hylosol',
  'jlp',
]);

export interface SolanaOpportunityItem {
  id: string;
  bucket: SolanaOpportunityBucket;
  protocol: string;
  protocolSlug: string;
  symbol: string;
  poolMeta: string | null;
  aprPct: number;
  apyPct: number;
  baseAprPct: number;
  rewardAprPct: number;
  apyBasePct: number;
  apyRewardPct: number;
  compoundingModel: SolanaCompoundingModel;
  compoundingPeriodsPerYear: number;
  netEffectiveApyPct: number;
  tvlUsd: number | null;
  ilRisk: boolean;
  stablecoin: boolean;
  riskTier: SolanaOpportunityRiskTier;
  source: 'defillama' | 'jupiter_lend' | 'jupiter_perps' | 'kamino' | 'sanctum';
  appUrl: string | null;
  inAppStrategyId: SolanaInAppStrategyId | null;
  oneClickExecutable: boolean;
}

export interface SolanaBorrowOpportunityItem {
  id: string;
  protocol: string;
  market: string;
  assetSymbol: string;
  assetMint: string;
  borrowAprPct: number;
  borrowApyPct: number;
  supplyAprPct: number | null;
  supplyApyPct: number | null;
  compoundingModel: SolanaCompoundingModel;
  compoundingPeriodsPerYear: number;
  utilizationPct: number | null;
  tvlUsd: number;
  appUrl: string | null;
}

export interface SolanaPersonalizedOpportunity {
  id: string;
  kind: 'borrow_refinance' | 'yield_upgrade' | 'risk_alert';
  severity: 'info' | 'opportunity' | 'warning';
  assetSymbol: string;
  title: string;
  detail: string;
  currentProtocol: string;
  currentRatePct: number | null;
  targetProtocol: string | null;
  targetRatePct: number | null;
  rateDeltaPct: number | null;
  positionUsd: number;
  estimatedAnnualBenefitUsd: number | null;
  appUrl: string | null;
  inAppStrategyId: SolanaInAppStrategyId | null;
}

export interface SolanaOpportunitiesSummary {
  bestSolApyPct: number | null;
  bestStableApyPct: number | null;
  bestOtherApyPct: number | null;
  cheapestUsdcBorrowAprPct: number | null;
  cheapestUsdcBorrowApyPct: number | null;
  cheapestSolBorrowAprPct: number | null;
  cheapestSolBorrowApyPct: number | null;
  totalAnnualUpgradeUsd: number;
  insightsCount: number;
  totalPoolsAnalyzed: number;
}

export interface SolanaOpportunitiesResult {
  opportunitiesVersion: typeof SOLANA_OPPORTUNITIES_VERSION;
  address: string | null;
  protocolFeeBps: number;
  fetchedAt: string;
  durationMs: number;
  cacheHit: boolean;
  degradedSources: string[];
  summary: SolanaOpportunitiesSummary;
  personalizedInsights: SolanaPersonalizedOpportunity[];
  solYields: SolanaOpportunityItem[];
  stablecoinYields: SolanaOpportunityItem[];
  otherAssetYields: SolanaOpportunityItem[];
  borrowMarkets: SolanaBorrowOpportunityItem[];
}

export interface FetchSolanaOpportunitiesOptions {
  address?: string;
  positions?: SolanaPositionItem[];
  refresh?: boolean;
  minTvlUsd?: number;
  timeoutMs?: number;
  skipCache?: boolean;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
}

interface RawMarketSnapshot {
  solYields: SolanaOpportunityItem[];
  stablecoinYields: SolanaOpportunityItem[];
  otherAssetYields: SolanaOpportunityItem[];
  borrowMarkets: SolanaBorrowOpportunityItem[];
  degradedSources: string[];
  totalPoolsAnalyzed: number;
  fetchedAtMs: number;
}

const marketSnapshotCache = new BoundedTtlCache<string, RawMarketSnapshot>({
  maxEntries: 4,
  ttlMs: DEFAULT_OPPORTUNITIES_CACHE_TTL_MS,
});
const marketSnapshotCoalescer = new InFlightCoalescer<string, RawMarketSnapshot>(
  marketSnapshotCache
);

export function clearSolanaOpportunitiesCaches(): void {
  marketSnapshotCoalescer.clear();
}

const PROTOCOL_METADATA: Readonly<Record<string, { label: string; appUrl: string }>> =
  Object.freeze({
    'kamino-lend': { label: 'Kamino Lend', appUrl: 'https://app.kamino.finance/lending' },
    'kamino-liquidity': { label: 'Kamino Liquidity', appUrl: 'https://app.kamino.finance/liquidity' },
    'jupiter-lend': { label: 'Jupiter Lend', appUrl: 'https://jup.ag/lend/earn' },
    'jupiter-staked-sol': { label: 'Jupiter Staked SOL', appUrl: 'https://jup.ag/swap/SOL-JupSOL' },
    'jupiter-perpetual-exchange': { label: 'Jupiter Perps', appUrl: 'https://jup.ag/perps-earn' },
    'jito-liquid-staking': { label: 'Jito Staking', appUrl: 'https://www.jito.network/staking/' },
    'marinade-liquid-staking': { label: 'Marinade', appUrl: 'https://marinade.finance/app/' },
    'hylo-lsts': { label: 'Hylo', appUrl: 'https://hylo.so/' },
    'phantom-sol': { label: 'Phantom Staked SOL', appUrl: 'https://phantom.com/' },
    'backpack-sol': { label: 'Backpack Staked SOL', appUrl: 'https://backpack.exchange/' },
    'bonk-staked-sol': { label: 'Bonk Staked SOL', appUrl: 'https://app.sanctum.so/lsts/bonksol' },
    'sanctum-infinity': { label: 'Sanctum Infinity', appUrl: 'https://app.sanctum.so/infinity' },
    sanctum: { label: 'Sanctum', appUrl: 'https://app.sanctum.so/' },
    'loopscale-lending': { label: 'Loopscale', appUrl: 'https://app.loopscale.com/' },
    save: { label: 'Save (Solend)', appUrl: 'https://save.finance/dashboard' },
    'orca-dex': { label: 'Orca Whirlpools', appUrl: 'https://www.orca.so/pools' },
    'raydium-amm': { label: 'Raydium', appUrl: 'https://raydium.io/liquidity-pools/' },
    'meteora-dlmm': { label: 'Meteora DLMM', appUrl: 'https://app.meteora.ag/' },
    'meteora-damm-v2': { label: 'Meteora DAMM', appUrl: 'https://app.meteora.ag/' },
    'project-0': { label: 'Marginfi (Project 0)', appUrl: 'https://app.0.xyz/' },
    marginfi: { label: 'Marginfi (Project 0)', appUrl: 'https://app.0.xyz/' },
    kyros: { label: 'Kyros', appUrl: 'https://app.kyros.fi/' },
    'drift-trade': { label: 'Drift', appUrl: 'https://app.drift.trade/earn' },
    'neutral-trade': { label: 'Neutral Trade', appUrl: 'https://www.neutral.trade/' },
    'vectis-finance': { label: 'Vectis', appUrl: 'https://app.vectis.finance/' },
  });

const SANCTUM_BENCHMARK_LSTS: ReadonlyArray<{
  mint: string;
  symbol: string;
  protocol: string;
  protocolSlug: string;
  appUrl: string;
  inAppStrategyId: SolanaInAppStrategyId | null;
}> = [
  {
    mint: SOLANA_JUPSOL_MINT,
    symbol: 'JupSOL',
    protocol: 'Jupiter / Sanctum',
    protocolSlug: 'jupiter-staked-sol',
    appUrl: 'https://jup.ag/swap/SOL-JupSOL',
    inAppStrategyId: 'jupsol',
  },
  {
    mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
    symbol: 'INF',
    protocol: 'Sanctum Infinity',
    protocolSlug: 'sanctum-infinity',
    appUrl: 'https://app.sanctum.so/infinity',
    inAppStrategyId: 'inf',
  },
  {
    mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
    symbol: 'JitoSOL',
    protocol: 'Jito Staking',
    protocolSlug: 'jito-liquid-staking',
    appUrl: 'https://www.jito.network/staking/',
    inAppStrategyId: 'jitosol',
  },
  {
    mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
    symbol: 'mSOL',
    protocol: 'Marinade',
    protocolSlug: 'marinade-liquid-staking',
    appUrl: 'https://marinade.finance/app/',
    inAppStrategyId: 'msol',
  },
  {
    mint: 'hy1oXYgrBW6PVcJ4s6s2FKavRdwgWTXdfE69AxT7kPT',
    symbol: 'hyloSOL',
    protocol: 'Hylo',
    protocolSlug: 'hylo-lsts',
    appUrl: 'https://hylo.so/',
    inAppStrategyId: 'hylosol',
  },
  {
    mint: 'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',
    symbol: 'bSOL',
    protocol: 'BlazeStake',
    protocolSlug: 'sanctum',
    appUrl: 'https://stake.solblaze.org/',
    inAppStrategyId: null,
  },
];

const LENDING_SLUGS = new Set([
  'kamino-lend',
  'jupiter-lend',
  'save',
  'marginfi',
  'project-0',
  'loopscale-lending',
  'drift-trade',
]);

const LST_SLUGS = new Set([
  'jupiter-staked-sol',
  'jito-liquid-staking',
  'marinade-liquid-staking',
  'hylo-lsts',
  'phantom-sol',
  'backpack-sol',
  'bonk-staked-sol',
  'sanctum-infinity',
  'sanctum',
]);

const SPOT_AMM_SLUGS = new Set([
  'orca-dex',
  'raydium-amm',
  'meteora-dlmm',
  'meteora-damm-v2',
]);

function inferDeFiLlamaCompoundingModel(
  projectSlug: string,
  bucket: SolanaOpportunityBucket,
  symbol: string,
  ilRisk: boolean
): SolanaCompoundingModel {
  if (LST_SLUGS.has(projectSlug) || (bucket === 'sol' && !ilRisk && !LENDING_SLUGS.has(projectSlug))) {
    return 'epoch';
  }
  if (LENDING_SLUGS.has(projectSlug)) {
    return 'continuous';
  }
  if (projectSlug === 'jupiter-perpetual-exchange' || symbol.toUpperCase() === 'JLP') {
    return 'daily';
  }
  if (ilRisk && SPOT_AMM_SLUGS.has(projectSlug)) {
    return 'simple';
  }
  return 'daily';
}

function resolveInAppStrategyId(
  projectSlug: string,
  symbol: string,
  poolMeta: string | null
): SolanaInAppStrategyId | null {
  const sym = symbol.toUpperCase().trim();
  if (projectSlug === 'jupiter-staked-sol' || sym === 'JUPSOL') return 'jupsol';
  if (projectSlug === 'jito-liquid-staking' || sym === 'JITOSOL') return 'jitosol';
  if (projectSlug === 'marinade-liquid-staking' || sym === 'MSOL') return 'msol';
  if (projectSlug === 'sanctum-infinity' || sym === 'INF') return 'inf';
  if (projectSlug === 'hylo-lsts' || sym === 'HYLOSOL') return 'hylosol';
  if (projectSlug === 'jupiter-perpetual-exchange' || sym === 'JLP') return 'jlp';
  if (projectSlug === 'jupiter-lend' && sym === 'USDC') return 'jupiter_lend_usdc';
  if (projectSlug === 'kamino-lend' && sym === 'USDC' && (!poolMeta || /main market/i.test(poolMeta))) {
    return 'kamino_usdc';
  }
  return null;
}

/**
 * Computes net effective APY after conservative amortized 1-year entry/exit slippage cost,
 * always preserving Turgalium's strict 0% protocol fee invariant (`PROTOCOL_FEE_BPS === 0`).
 */
export function computeNetEffectiveApyPct(
  apyPct: number,
  opts: {
    ilRisk: boolean;
    bucket: SolanaOpportunityBucket;
    protocolSlug: string;
    inAppStrategyId: SolanaInAppStrategyId | null;
  }
): number {
  if (!Number.isFinite(apyPct) || apyPct <= 0) return 0;
  // Amortized 1-year venue entry/exit slippage in bps (Turgalium fee is hardcoded 0 bps)
  let amortizedSlippageBps = 0;
  if (opts.ilRisk) {
    amortizedSlippageBps = 40;
  } else if (opts.inAppStrategyId === 'jlp' || opts.protocolSlug === 'jupiter-perpetual-exchange') {
    amortizedSlippageBps = 25;
  } else if (opts.inAppStrategyId && ONE_CLICK_SWAP_STRATEGIES.has(opts.inAppStrategyId)) {
    amortizedSlippageBps = 10;
  } else if (opts.bucket === 'sol' && !LENDING_SLUGS.has(opts.protocolSlug)) {
    amortizedSlippageBps = 10;
  }
  const dragPct = (PROTOCOL_FEE_BPS + amortizedSlippageBps) / 100;
  return round2(Math.max(0, apyPct - dragPct));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function sanitizeText(raw: unknown, fallback: string, maxLen = 40): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F<>`"'\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function formatProtocolLabel(slug: string): { label: string; appUrl: string | null } {
  const clean = slug.toLowerCase().trim();
  const known = PROTOCOL_METADATA[clean];
  if (known) return known;
  const title = clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return { label: sanitizeText(title, 'Solana Protocol', 32), appUrl: null };
}

async function fetchJsonSafe<T>(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number
): Promise<{ ok: boolean; data: T | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, data: null };
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch {
    clearTimeout(timer);
    return { ok: false, data: null };
  }
}

interface DeFiLlamaPoolRow {
  pool?: string;
  chain?: string;
  project?: string;
  symbol?: string;
  tvlUsd?: number;
  apy?: number;
  apyBase?: number | null;
  apyReward?: number | null;
  ilRisk?: string;
  stablecoin?: boolean;
  outlier?: boolean;
  poolMeta?: string | null;
}

function isSolSingleAssetSymbol(symbol: string): boolean {
  const s = symbol.toUpperCase().trim();
  if (s.includes('-') || s.includes('/')) return false;
  if (/USD|EUR|BTC|ETH|JLP/i.test(s)) return false;
  return /SOL$|^SOL$|^INF$/i.test(s);
}

function classifyRiskTier(item: {
  stablecoin: boolean;
  ilRisk: boolean;
  bucket: SolanaOpportunityBucket;
  apyPct: number;
  protocolSlug: string;
}): SolanaOpportunityRiskTier {
  if (item.ilRisk || item.apyPct > 35) return 'elevated';
  if (item.stablecoin && !item.ilRisk) {
    if (
      item.apyPct <= 14 &&
      (item.protocolSlug.includes('kamino') ||
        item.protocolSlug.includes('jupiter') ||
        item.protocolSlug.includes('save') ||
        item.protocolSlug.includes('marginfi'))
    ) {
      return 'low';
    }
    return item.apyPct > 18 ? 'elevated' : 'moderate';
  }
  if (item.bucket === 'sol' && !item.ilRisk) return 'moderate';
  return 'moderate';
}

const CORE_BORROW_ASSETS = new Set([
  'USDC',
  'SOL',
  'WSOL',
  'USDT',
  'PYUSD',
  'USDS',
  'USDG',
  'EURC',
  'CBBTC',
  'WBTC',
  'ETH',
  'WETH',
]);

function dedupeAndSortYields(items: SolanaOpportunityItem[], limit: number): SolanaOpportunityItem[] {
  const bestByKey = new Map<string, SolanaOpportunityItem>();
  for (const item of items) {
    const metaKey = (item.poolMeta ?? '').toLowerCase().trim();
    const key = `${item.protocolSlug}:${item.symbol.toUpperCase()}:${metaKey}`;
    const existing = bestByKey.get(key);
    const curTvl = item.tvlUsd ?? -1;
    const prevTvl = existing?.tvlUsd ?? -1;
    if (!existing || curTvl > prevTvl || (curTvl === prevTvl && item.apyPct > existing.apyPct)) {
      bestByKey.set(key, item);
    }
  }
  return Array.from(bestByKey.values())
    .sort((a, b) => {
      if (b.apyPct !== a.apyPct) return b.apyPct - a.apyPct;
      return (b.tvlUsd ?? -1) - (a.tvlUsd ?? -1);
    })
    .slice(0, limit);
}

function selectBalancedOtherYields(items: SolanaOpportunityItem[], limit: number): SolanaOpportunityItem[] {
  const deduped = dedupeAndSortYields(items, 80);
  // Keep top no-IL / blue-chip yield assets (e.g. Jupiter Perps JLP, cbBTC-WBTC) alongside top high-TVL LPs
  const noIl = deduped.filter((x) => !x.ilRisk).slice(0, 5);
  const noIlIds = new Set(noIl.map((x) => x.id));
  const lpHighTvl = deduped
    .filter((x) => !noIlIds.has(x.id) && (x.tvlUsd ?? 0) >= 1_500_000)
    .slice(0, Math.max(4, limit - noIl.length));
  return [...noIl, ...lpHighTvl]
    .sort((a, b) => {
      if (b.apyPct !== a.apyPct) return b.apyPct - a.apyPct;
      return (b.tvlUsd ?? -1) - (a.tvlUsd ?? -1);
    })
    .slice(0, limit);
}

async function fetchLiveMarketSnapshot(
  fetchFn: typeof fetch,
  minTvlUsd: number,
  timeoutMs: number,
  nowMs: () => number
): Promise<RawMarketSnapshot> {
  const degradedSources = new Set<string>();
  const sanctumQs = SANCTUM_BENCHMARK_LSTS.map((l) => `lst=${encodeURIComponent(l.mint)}`).join('&');

  const [llamaRes, jupLendRes, kaminoMainRes, kaminoJlpRes, jlpInfoRes, sanctumRes] =
    await Promise.all([
      fetchJsonSafe<{ data?: DeFiLlamaPoolRow[] }>(fetchFn, DEFILLAMA_YIELDS_POOLS_URL, timeoutMs),
      fetchJsonSafe<Array<Record<string, unknown>>>(
        fetchFn,
        JUPITER_LEND_EARN_TOKENS_URL,
        Math.min(timeoutMs, 3_000)
      ),
      fetchJsonSafe<Array<Record<string, unknown>>>(
        fetchFn,
        KAMINO_MAIN_MARKET_RESERVES_URL,
        Math.min(timeoutMs, 3_000)
      ),
      fetchJsonSafe<Array<Record<string, unknown>>>(
        fetchFn,
        KAMINO_JLP_MARKET_RESERVES_URL,
        Math.min(timeoutMs, 3_000)
      ),
      fetchJsonSafe<Record<string, unknown>>(
        fetchFn,
        JUPITER_PERPS_JLP_INFO_URL,
        Math.min(timeoutMs, 2_500)
      ),
      fetchJsonSafe<{ apys?: Record<string, number> }>(
        fetchFn,
        `${SANCTUM_APY_INCEPTION_URL}?${sanctumQs}`,
        Math.min(timeoutMs, 2_500)
      ),
    ]);

  if (!llamaRes.ok || !Array.isArray(llamaRes.data?.data)) degradedSources.add('defillama_yields');
  if (!jupLendRes.ok || !Array.isArray(jupLendRes.data)) degradedSources.add('jupiter_lend');
  if (!kaminoMainRes.ok || !Array.isArray(kaminoMainRes.data)) degradedSources.add('kamino_main_market');
  if (!kaminoJlpRes.ok || !Array.isArray(kaminoJlpRes.data)) degradedSources.add('kamino_jlp_market');
  if (!jlpInfoRes.ok || !jlpInfoRes.data || typeof jlpInfoRes.data !== 'object') degradedSources.add('jupiter_perps');
  if (!sanctumRes.ok || !sanctumRes.data?.apys) degradedSources.add('sanctum_apy');

  const solYields: SolanaOpportunityItem[] = [];
  const stablecoinYields: SolanaOpportunityItem[] = [];
  const otherAssetYields: SolanaOpportunityItem[] = [];
  const borrowMarkets: SolanaBorrowOpportunityItem[] = [];
  let totalPoolsAnalyzed = 0;

  // 1. DeFiLlama Solana Yields (broad cross-protocol view: LSTs, Kamino curated vaults, Loopscale, Orca, Raydium, Meteora)
  if (llamaRes.ok && Array.isArray(llamaRes.data?.data)) {
    for (const row of llamaRes.data.data) {
      if (row?.chain !== 'Solana') continue;
      totalPoolsAnalyzed += 1;
      const tvl = Number(row.tvlUsd ?? 0);
      const apy = Number(row.apy ?? 0);
      if (!Number.isFinite(tvl) || tvl < minTvlUsd) continue;
      if (!Number.isFinite(apy) || apy <= 0.05 || apy > 250) continue;
      if (row.outlier === true) continue;

      const projectSlug = sanitizeText(row.project, 'solana', 40).toLowerCase();
      const symbol = sanitizeText(row.symbol, 'TOKEN', 28);
      const poolMeta = row.poolMeta ? sanitizeText(row.poolMeta, '', 40) || null : null;
      const ilRisk = String(row.ilRisk ?? '').toLowerCase() === 'yes';
      const stablecoin = row.stablecoin === true;
      const apyBase =
        row.apyBase !== null &&
        row.apyBase !== undefined &&
        Number.isFinite(Number(row.apyBase)) &&
        Number(row.apyBase) >= 0
          ? round2(Number(row.apyBase))
          : round2(apy);
      const apyReward =
        row.apyReward !== null &&
        row.apyReward !== undefined &&
        Number.isFinite(Number(row.apyReward)) &&
        Number(row.apyReward) > 0
          ? round2(Number(row.apyReward))
          : 0;
      const { label: protocol, appUrl } = formatProtocolLabel(projectSlug);

      let bucket: SolanaOpportunityBucket = 'other';
      if (stablecoin && !ilRisk) {
        bucket = 'stablecoin';
      } else if (!ilRisk && isSolSingleAssetSymbol(symbol)) {
        bucket = 'sol';
      }

      const inAppStrategyId = resolveInAppStrategyId(projectSlug, symbol, poolMeta);
      const compoundingModel = inferDeFiLlamaCompoundingModel(
        projectSlug,
        bucket,
        symbol,
        ilRisk
      );
      const apyPct = round2(apy);
      const aprPct = apyToAprPct(apyPct, compoundingModel);
      const baseAprPct =
        apyReward > 0
          ? apyToAprPct(apyBase, compoundingModel)
          : aprPct;
      const rewardAprPct =
        apyReward > 0 ? round2(Math.max(0, aprPct - baseAprPct)) : 0;

      const item: SolanaOpportunityItem = {
        id: `llama:${sanitizeText(row.pool, `${projectSlug}:${symbol}`, 64)}`,
        bucket,
        protocol,
        protocolSlug: projectSlug,
        symbol,
        poolMeta,
        aprPct,
        apyPct,
        baseAprPct,
        rewardAprPct,
        apyBasePct: apyBase,
        apyRewardPct: apyReward,
        compoundingModel,
        compoundingPeriodsPerYear: compoundingPeriodsPerYear(compoundingModel),
        netEffectiveApyPct: computeNetEffectiveApyPct(apyPct, {
          ilRisk,
          bucket,
          protocolSlug: projectSlug,
          inAppStrategyId,
        }),
        tvlUsd: Math.round(tvl),
        ilRisk,
        stablecoin,
        riskTier: classifyRiskTier({
          stablecoin,
          ilRisk,
          bucket,
          apyPct,
          protocolSlug: projectSlug,
        }),
        source: 'defillama',
        appUrl,
        inAppStrategyId,
        oneClickExecutable: Boolean(inAppStrategyId && ONE_CLICK_SWAP_STRATEGIES.has(inAppStrategyId)),
      };

      if (bucket === 'sol') solYields.push(item);
      else if (bucket === 'stablecoin') stablecoinYields.push(item);
      else otherAssetYields.push(item);
    }
  }

  // 2. Jupiter Lend Earn Live Markets (direct API — `totalRate = supplyRate + rewardsRate` in continuous APR bps!)
  if (jupLendRes.ok && Array.isArray(jupLendRes.data)) {
    for (const entry of jupLendRes.data) {
      totalPoolsAnalyzed += 1;
      const assetObj =
        entry?.asset && typeof entry.asset === 'object'
          ? (entry.asset as Record<string, unknown>)
          : null;
      const assetSym = sanitizeText(assetObj?.symbol ?? entry?.symbol, '', 16);
      if (!assetSym) continue;
      const decimals = typeof entry?.decimals === 'number' ? entry.decimals : 6;
      const totalAssets = Number(entry?.totalAssets ?? 0) / Math.pow(10, decimals);
      const price = Number(assetObj?.price ?? 0);
      const tvlUsd = Number.isFinite(totalAssets * price) ? Math.round(totalAssets * price) : 0;
      if (!Number.isFinite(tvlUsd) || tvlUsd < minTvlUsd) continue;

      const totalRateBps = Number(entry?.totalRate ?? 0);
      const supplyBps = Number(entry?.supplyRate ?? totalRateBps);
      const rewardBps = Number(entry?.rewardsRate ?? 0);
      const aprPct =
        Number.isFinite(totalRateBps) && totalRateBps > 0 ? round2(totalRateBps / 100) : 0;
      if (aprPct <= 0 || aprPct > 250) continue;
      const apyPct = aprToApyPct(aprPct, 'continuous');
      if (apyPct <= 0 || apyPct > 250) continue;

      const baseAprPct =
        Number.isFinite(supplyBps) && supplyBps >= 0 ? round2(supplyBps / 100) : aprPct;
      const rewardAprPct =
        Number.isFinite(rewardBps) && rewardBps > 0 ? round2(rewardBps / 100) : 0;
      const apyBasePct = aprToApyPct(baseAprPct, 'continuous');
      const apyRewardPct = round2(Math.max(0, apyPct - apyBasePct));

      const isSol = /^(SOL|WSOL)$/i.test(assetSym);
      const isStable = /USD|EUR/i.test(assetSym);
      const bucket: SolanaOpportunityBucket = isSol ? 'sol' : isStable ? 'stablecoin' : 'other';
      const inAppStrategyId: SolanaInAppStrategyId | null =
        entry?.address === SOLANA_JUPITER_LEND_JLUSDC_MINT && (assetObj?.address ?? entry?.assetAddress) === SOLANA_USDC_MINT
          ? 'jupiter_lend_usdc' : null;

      const item: SolanaOpportunityItem = {
        id: `jup-lend:${sanitizeText(entry?.address, assetSym, 48)}`,
        bucket,
        protocol: 'Jupiter Lend',
        protocolSlug: 'jupiter-lend',
        symbol: isSol ? 'SOL' : assetSym,
        poolMeta: sanitizeText(entry?.symbol, `jl${assetSym}`, 20),
        aprPct,
        apyPct,
        baseAprPct,
        rewardAprPct,
        apyBasePct,
        apyRewardPct,
        compoundingModel: 'continuous',
        compoundingPeriodsPerYear: 0,
        netEffectiveApyPct: computeNetEffectiveApyPct(apyPct, {
          ilRisk: false,
          bucket,
          protocolSlug: 'jupiter-lend',
          inAppStrategyId,
        }),
        tvlUsd,
        ilRisk: false,
        stablecoin: isStable,
        riskTier: isStable ? 'low' : 'moderate',
        source: 'jupiter_lend',
        appUrl: 'https://jup.ag/lend/earn',
        inAppStrategyId,
        oneClickExecutable: false,
      };
      if (bucket === 'sol') solYields.push(item);
      else if (bucket === 'stablecoin') stablecoinYields.push(item);
      else otherAssetYields.push(item);
    }
  }

  // 3. Jupiter Perps JLP (direct live APR & daily-compounded APY + AUM — 1-click executable via Jupiter Swap V0)
  if (jlpInfoRes.ok && jlpInfoRes.data && typeof jlpInfoRes.data === 'object') {
    const rawApr = Number(jlpInfoRes.data.jlpAprPct ?? NaN);
    const rawAprBps = Number(jlpInfoRes.data.jlpAprBps ?? NaN);
    const rawApy = Number(jlpInfoRes.data.jlpApyPct ?? NaN);
    const rawApyBps = Number(jlpInfoRes.data.jlpApyBps ?? NaN);
    let aprPct =
      Number.isFinite(rawApr) && rawApr > 0 && rawApr <= 250
        ? round2(rawApr)
        : Number.isFinite(rawAprBps) && rawAprBps > 0 && rawAprBps <= 25_000
        ? round2(rawAprBps / 100)
        : null;
    let apyPct =
      Number.isFinite(rawApy) && rawApy > 0 && rawApy <= 250
        ? round2(rawApy)
        : Number.isFinite(rawApyBps) && rawApyBps > 0 && rawApyBps <= 25_000
        ? round2(rawApyBps / 100)
        : null;
    if (apyPct !== null && aprPct === null) {
      aprPct = apyToAprPct(apyPct, 'daily');
    } else if (aprPct !== null && apyPct === null) {
      apyPct = aprToApyPct(aprPct, 'daily');
    }

    const aumUsd = Number(jlpInfoRes.data.aumUsdFormatted ?? 0);
    if (
      apyPct !== null &&
      aprPct !== null &&
      apyPct > 0 &&
      apyPct <= 250 &&
      Number.isFinite(aumUsd) &&
      aumUsd >= minTvlUsd
    ) {
      totalPoolsAnalyzed += 1;
      otherAssetYields.push({
        id: 'jupiter-perps:jlp',
        bucket: 'other',
        protocol: 'Jupiter Perps',
        protocolSlug: 'jupiter-perpetual-exchange',
        symbol: 'JLP',
        poolMeta: 'SOL/ETH/BTC/USDC Perps LP',
        aprPct,
        apyPct,
        baseAprPct: aprPct,
        rewardAprPct: 0,
        apyBasePct: apyPct,
        apyRewardPct: 0,
        compoundingModel: 'daily',
        compoundingPeriodsPerYear: 365,
        netEffectiveApyPct: computeNetEffectiveApyPct(apyPct, {
          ilRisk: false,
          bucket: 'other',
          protocolSlug: 'jupiter-perpetual-exchange',
          inAppStrategyId: 'jlp',
        }),
        tvlUsd: Math.round(aumUsd),
        ilRisk: false,
        stablecoin: false,
        riskTier: 'moderate',
        source: 'jupiter_perps',
        appUrl: 'https://jup.ag/perps-earn',
        inAppStrategyId: 'jlp',
        oneClickExecutable: true,
      });
    }
  }

  // 4. Sanctum Benchmark LSTs (epoch-compounded n=146; honest unknown-TVL fallback ONLY at default minTvlUsd <= $1M; never fabricate TVL!)
  if (minTvlUsd <= 1_000_000 && sanctumRes.ok && sanctumRes.data?.apys && typeof sanctumRes.data.apys === 'object') {
    const apysObj = sanctumRes.data.apys;
    const seenSolSyms = new Set(solYields.map((x) => x.symbol.toUpperCase()));
    for (const lst of SANCTUM_BENCHMARK_LSTS) {
      if (!Object.hasOwn(apysObj, lst.mint)) continue;
      const raw = Number(apysObj[lst.mint]);
      if (!Number.isFinite(raw) || raw <= 0 || raw > 2) continue;
      const apyPct = round2(raw * 100);
      const aprPct = apyToAprPct(apyPct, 'epoch');
      if (!seenSolSyms.has(lst.symbol.toUpperCase())) {
        totalPoolsAnalyzed += 1;
        solYields.push({
          id: `sanctum:${lst.mint.slice(0, 10)}`,
          bucket: 'sol',
          protocol: lst.protocol,
          protocolSlug: lst.protocolSlug,
          symbol: lst.symbol,
          poolMeta: 'Sanctum LST',
          aprPct,
          apyPct,
          baseAprPct: aprPct,
          rewardAprPct: 0,
          apyBasePct: apyPct,
          apyRewardPct: 0,
          compoundingModel: 'epoch',
          compoundingPeriodsPerYear: 146,
          netEffectiveApyPct: computeNetEffectiveApyPct(apyPct, {
            ilRisk: false,
            bucket: 'sol',
            protocolSlug: lst.protocolSlug,
            inAppStrategyId: lst.inAppStrategyId,
          }),
          tvlUsd: null,
          ilRisk: false,
          stablecoin: false,
          riskTier: 'moderate',
          source: 'sanctum',
          appUrl: lst.appUrl,
          inAppStrategyId: lst.inAppStrategyId,
          oneClickExecutable: Boolean(
            lst.inAppStrategyId && ONE_CLICK_SWAP_STRATEGIES.has(lst.inAppStrategyId)
          ),
        });
      }
    }
  }

  // 5. Kamino Main Market + Kamino JLP Market (live continuously-compounded APYs -> exact APR = ln(1+APY))
  const ingestKaminoMarket = (
    rows: Array<Record<string, unknown>> | null,
    marketLabel: string,
    marketId: string
  ) => {
    if (!Array.isArray(rows)) return;
    for (const r of rows) {
      totalPoolsAnalyzed += 1;
      const symbol = sanitizeText(r?.liquidityToken ?? r?.symbol, '', 16);
      const mint = typeof r?.liquidityTokenMint === 'string' ? r.liquidityTokenMint.trim() : '';
      const rawTvl = Number(r?.totalSupplyUsd ?? 0);
      if (!symbol || !Number.isFinite(rawTvl) || rawTvl < 250_000) continue;
      const tvlUsd = Math.round(rawTvl);
      const rawBorrowUsd = Number(r?.totalBorrowUsd ?? NaN);
      const utilizationPct =
        Number.isFinite(rawBorrowUsd) && rawBorrowUsd >= 0 && rawTvl > 0
          ? round2(Math.min(100, (rawBorrowUsd / rawTvl) * 100))
          : null;

      const supRaw = Number(r?.supplyApy ?? 0);
      const borRaw = Number(r?.borrowApy ?? 0);
      const rawSupplyApyPct =
        Number.isFinite(supRaw) && supRaw > 0 ? round2(supRaw <= 2 ? supRaw * 100 : supRaw) : null;
      const supplyApyPct =
        rawSupplyApyPct !== null && rawSupplyApyPct <= 250 ? rawSupplyApyPct : null;
      const supplyAprPct =
        supplyApyPct !== null ? apyToAprPct(supplyApyPct, 'continuous') : null;

      // Kamino `/reserves/metrics` returns continuously compounded borrowApy -> invert with ln(1 + apy) for true APR
      const rawBorrowApyPct =
        Number.isFinite(borRaw) && borRaw > 0 ? round2(borRaw <= 2 ? borRaw * 100 : borRaw) : null;
      const borrowApyPct =
        rawBorrowApyPct !== null && rawBorrowApyPct <= 250 ? rawBorrowApyPct : null;
      const borrowAprPct =
        borrowApyPct !== null ? apyToAprPct(borrowApyPct, 'continuous') : null;

      if (
        borrowAprPct !== null &&
        borrowApyPct !== null &&
        borrowAprPct > 0 &&
        borrowApyPct <= 250 &&
        CORE_BORROW_ASSETS.has(symbol.toUpperCase())
      ) {
        borrowMarkets.push({
          id: `kamino-borrow:${marketId}:${symbol.toUpperCase()}`,
          protocol: 'Kamino Lend',
          market: marketLabel,
          assetSymbol: symbol.toUpperCase(),
          assetMint: mint,
          borrowAprPct,
          borrowApyPct,
          supplyAprPct,
          supplyApyPct,
          compoundingModel: 'continuous',
          compoundingPeriodsPerYear: 0,
          utilizationPct,
          tvlUsd,
          appUrl: 'https://app.kamino.finance/lending',
        });
      }

      if (
        supplyApyPct !== null &&
        supplyAprPct !== null &&
        supplyApyPct > 0.2 &&
        supplyApyPct <= 250 &&
        tvlUsd >= minTvlUsd
      ) {
        const isSol = /^(SOL|WSOL)$/i.test(symbol);
        const isStable = /^(USDC|USDT|PYUSD|USDS|USDG|EURC)$/i.test(symbol);
        if (isSol || isStable) {
          const inAppStrategyId: SolanaInAppStrategyId | null =
            marketId === 'main' && r?.reserve === KAMINO_MAIN_USDC.reserve && mint === SOLANA_USDC_MINT
              ? 'kamino_usdc' : null;
          const bucket: SolanaOpportunityBucket = isSol ? 'sol' : 'stablecoin';
          const item: SolanaOpportunityItem = {
            id: `kamino-supply:${marketId}:${symbol.toUpperCase()}`,
            bucket,
            protocol: 'Kamino Lend',
            protocolSlug: 'kamino-lend',
            symbol: symbol.toUpperCase(),
            poolMeta: marketLabel,
            aprPct: supplyAprPct,
            apyPct: supplyApyPct,
            baseAprPct: supplyAprPct,
            rewardAprPct: 0,
            apyBasePct: supplyApyPct,
            apyRewardPct: 0,
            compoundingModel: 'continuous',
            compoundingPeriodsPerYear: 0,
            netEffectiveApyPct: computeNetEffectiveApyPct(supplyApyPct, {
              ilRisk: false,
              bucket,
              protocolSlug: 'kamino-lend',
              inAppStrategyId,
            }),
            tvlUsd,
            ilRisk: false,
            stablecoin: isStable,
            riskTier: isStable ? 'low' : 'moderate',
            source: 'kamino',
            appUrl: 'https://app.kamino.finance/lending',
            inAppStrategyId,
            oneClickExecutable: false,
          };
          if (isSol) solYields.push(item);
          else stablecoinYields.push(item);
        }
      }
    }
  };

  ingestKaminoMarket(kaminoMainRes.ok ? kaminoMainRes.data : null, 'Main Market', 'main');
  ingestKaminoMarket(kaminoJlpRes.ok ? kaminoJlpRes.data : null, 'JLP Market', 'jlp');

  // Prioritize core liquidity markets (USDC, SOL, USDT, stablecoins) then sort cheapest borrow APR first
  borrowMarkets.sort((a, b) => {
    const rank = (s: string) =>
      s === 'USDC' ? 0 : s === 'SOL' || s === 'WSOL' ? 1 : s === 'USDT' || s === 'USDG' || s === 'USDS' || s === 'PYUSD' ? 2 : 3;
    const ra = rank(a.assetSymbol);
    const rb = rank(b.assetSymbol);
    if (ra !== rb) return ra - rb;
    return a.borrowAprPct - b.borrowAprPct;
  });

  return {
    solYields: dedupeAndSortYields(solYields, 12),
    stablecoinYields: dedupeAndSortYields(stablecoinYields, 12),
    otherAssetYields: selectBalancedOtherYields(otherAssetYields, 12),
    borrowMarkets: borrowMarkets.slice(0, 20),
    degradedSources: Array.from(degradedSources),
    totalPoolsAnalyzed,
    fetchedAtMs: nowMs(),
  };
}

function parseSingleBorrowedAssetFromSummary(summary: string | null | undefined): string | null {
  if (!summary) return null;
  // Avoid applying a single-asset refinance spread across multi-asset debt summaries ("USDC + SOL")
  if (summary.includes(' + ')) return null;
  const match = summary.match(/[\d,.]+\s+([A-Za-z0-9]+)\s*@/);
  return match ? match[1].toUpperCase() : null;
}

function protocolFamilyKey(protocolName: string): string {
  const low = protocolName.toLowerCase();
  if (low.includes('kamino')) return 'kamino';
  if (low.includes('marginfi') || low.includes('project 0')) return 'marginfi';
  if (low.includes('jupiter')) return 'jupiter';
  if (low.includes('save') || low.includes('solend')) return 'save';
  return low.split(/[\s(]/)[0] || low;
}

/**
 * Generates personalized Solana portfolio insights:
 *  1. High-LTV / low Health Factor risk alerts
 *  2. Borrow refinance savings (e.g. Marginfi USDC/SOL debt vs Kamino JLP/Main Market borrow APR)
 *  3. Idle SOL / USDC / stablecoin yield upgrades
 */
export function buildPersonalizedSolanaInsights(
  positions: SolanaPositionItem[],
  market: Pick<RawMarketSnapshot, 'solYields' | 'stablecoinYields' | 'otherAssetYields' | 'borrowMarkets'>
): SolanaPersonalizedOpportunity[] {
  const insights: SolanaPersonalizedOpportunity[] = [];
  const bestSol = market.solYields[0] ?? null;
  const bestLowRiskStable =
    market.stablecoinYields.find((s) => s.riskTier === 'low') ?? market.stablecoinYields[0] ?? null;

  for (const pos of positions) {
    const usd = pos.usdValue ?? 0;

    // 1. Liquidation / Health Factor Risk Alert
    if (
      pos.debtUsd !== null &&
      pos.debtUsd > 25 &&
      ((pos.healthFactor !== null && pos.healthFactor < 1.2) || (pos.ltvPct !== null && pos.ltvPct >= 80))
    ) {
      const hfStr = pos.healthFactor !== null ? `HF ${pos.healthFactor.toFixed(2)}` : '';
      const ltvStr = pos.ltvPct !== null ? `${pos.ltvPct.toFixed(1)}% LTV` : '';
      const emodeStr = pos.emodeActive ? ' (E-Mode)' : '';
      const netStr =
        pos.netUsdValue !== null && pos.netUsdValue !== undefined
          ? ` · Net $${pos.netUsdValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : '';
      insights.push({
        id: `risk:${pos.id}`,
        kind: 'risk_alert',
        severity: 'warning',
        assetSymbol: pos.symbol,
        title: `Tight margin on ${pos.protocol} ${pos.symbol}${emodeStr}`,
        detail: `${[hfStr, ltvStr].filter(Boolean).join(' · ')} with $${pos.debtUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })} debt${netStr}. Consider adding collateral or deleveraging.`,
        currentProtocol: pos.protocol,
        currentRatePct: pos.borrowApyPct ?? null,
        targetProtocol: pos.protocol,
        targetRatePct: null,
        rateDeltaPct: null,
        positionUsd: round2(usd),
        estimatedAnnualBenefitUsd: null,
        appUrl: pos.appUrl,
        inAppStrategyId: null,
      });
    }

    // 2. Borrow Refinance Opportunity (match exact single borrowed asset & collateral market)
    if (
      pos.debtUsd !== null &&
      pos.debtUsd >= 100 &&
      pos.borrowApyPct !== null &&
      pos.borrowApyPct !== undefined &&
      pos.borrowApyPct > 0
    ) {
      const borrowedAsset = parseSingleBorrowedAssetFromSummary(pos.borrowSummary);
      if (borrowedAsset) {
        const currentFamily = protocolFamilyKey(pos.protocol);
        const isJlpCollateral = pos.symbol.toUpperCase() === 'JLP';
        const candidateMarkets = market.borrowMarkets.filter(
          (m) =>
            m.assetSymbol === borrowedAsset &&
            protocolFamilyKey(m.protocol) !== currentFamily &&
            (isJlpCollateral ? true : m.market !== 'JLP Market')
        );
        const bestBorrow = candidateMarkets[0] ?? null;
        // Compare apples-to-apples compounded borrow APY for accurate annual savings
        const currentBorrowApy = pos.borrowApyPct;
        const currentBorrowApr = pos.borrowAprPct ?? apyToAprPct(currentBorrowApy, 'continuous');
        const targetBorrowApy = bestBorrow ? bestBorrow.borrowApyPct : null;
        if (bestBorrow && targetBorrowApy !== null && currentBorrowApy - targetBorrowApy >= 0.4) {
          const deltaPct = round2(currentBorrowApy - targetBorrowApy);
          const annualSavings = round2((pos.debtUsd * deltaPct) / 100);
          insights.push({
            id: `refi:${pos.id}:${bestBorrow.id}`,
            kind: 'borrow_refinance',
            severity: 'opportunity',
            assetSymbol: borrowedAsset,
            title: `Refinance ${pos.symbol} / ${borrowedAsset} debt (-${deltaPct.toFixed(2)}% APY)`,
            detail: `Paying ${currentBorrowApr.toFixed(2)}% APR (${currentBorrowApy.toFixed(2)}% APY) on ${pos.protocol} vs ${bestBorrow.borrowAprPct.toFixed(2)}% APR (${targetBorrowApy.toFixed(2)}% APY) on ${bestBorrow.protocol} (${bestBorrow.market}) — saves ~$${annualSavings.toLocaleString('en-US', { maximumFractionDigits: 0 })}/yr on $${pos.debtUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })} debt.`,
            currentProtocol: pos.protocol,
            currentRatePct: currentBorrowApy,
            targetProtocol: `${bestBorrow.protocol} (${bestBorrow.market})`,
            targetRatePct: targetBorrowApy,
            rateDeltaPct: deltaPct,
            positionUsd: round2(pos.debtUsd),
            estimatedAnnualBenefitUsd: annualSavings,
            appUrl: bestBorrow.appUrl,
            inAppStrategyId: null,
          });
        }
      }
    }

    // 3. Idle SOL Yield Upgrade (keep 0.05 SOL gas buffer)
    if (pos.mint === SOLANA_WSOL_MINT && pos.programKind === 'native' && pos.balanceUi > 0.15 && usd >= 25 && bestSol) {
      const deployableUsd =
        pos.priceUsd !== null ? round2(Math.max(0, (pos.balanceUi - 0.05) * pos.priceUsd)) : usd;
      if (deployableUsd >= 15) {
        const annualGain = round2((deployableUsd * bestSol.apyPct) / 100);
        insights.push({
          id: `upgrade:sol:${bestSol.id}`,
          kind: 'yield_upgrade',
          severity: 'opportunity',
          assetSymbol: 'SOL',
          title: `Stake idle SOL into ${bestSol.symbol} (+${bestSol.apyPct.toFixed(2)}% APY)`,
          detail: `${pos.balanceUi.toFixed(3)} native SOL earns 0.00%. Staking excess SOL (keeping 0.05 SOL gas) earns ~$${annualGain.toLocaleString('en-US', { maximumFractionDigits: 2 })}/yr.`,
          currentProtocol: 'Solana Native',
          currentRatePct: 0,
          targetProtocol: bestSol.protocol,
          targetRatePct: bestSol.apyPct,
          rateDeltaPct: bestSol.apyPct,
          positionUsd: deployableUsd,
          estimatedAnnualBenefitUsd: annualGain,
          appUrl: bestSol.appUrl,
          inAppStrategyId: bestSol.inAppStrategyId,
        });
      }
    }

    // 4. Idle Stablecoin Yield Upgrade (USDC / USDT / PYUSD / USDS)
    if (pos.category === 'stablecoin' && usd >= 10 && bestLowRiskStable) {
      const annualGain = round2((usd * bestLowRiskStable.apyPct) / 100);
      insights.push({
        id: `upgrade:stable:${pos.mint}:${bestLowRiskStable.id}`,
        kind: 'yield_upgrade',
        severity: 'opportunity',
        assetSymbol: pos.symbol,
        title: `Deploy idle ${pos.symbol} into ${bestLowRiskStable.protocol} (+${bestLowRiskStable.apyPct.toFixed(2)}% APY)`,
        detail: `$${usd.toLocaleString('en-US', { maximumFractionDigits: 2 })} idle ${pos.symbol} can earn ~$${annualGain.toLocaleString('en-US', { maximumFractionDigits: 2 })}/yr at the current rate. The rate can change and you can lose money.`,
        currentProtocol: pos.protocol,
        currentRatePct: 0,
        targetProtocol: bestLowRiskStable.protocol,
        targetRatePct: bestLowRiskStable.apyPct,
        rateDeltaPct: bestLowRiskStable.apyPct,
        positionUsd: round2(usd),
        estimatedAnnualBenefitUsd: annualGain,
        appUrl: bestLowRiskStable.appUrl,
        inAppStrategyId:
          pos.mint === SOLANA_USDC_MINT ? bestLowRiskStable.inAppStrategyId : null,
      });
    }
  }

  // Sort: highest dollar benefit opportunities & urgent risk alerts first
  insights.sort((a, b) => {
    const score = (x: SolanaPersonalizedOpportunity) =>
      x.kind === 'risk_alert' ? 100_000 : x.estimatedAnnualBenefitUsd ?? 0;
    return score(b) - score(a);
  });

  return insights.slice(0, 8);
}

/**
 * Fetches live Solana best-rate & profit-seeking yield/borrow opportunities across SOL/LSTs,
 * stablecoins, and DeFi/LP assets, optionally personalized against a wallet's live positions.
 */
export async function fetchSolanaOpportunities(
  opts: FetchSolanaOpportunitiesOptions = {}
): Promise<SolanaOpportunitiesResult> {
  const startedAt = performance.now();
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_OPPORTUNITIES_TIMEOUT_MS;
  const minTvlUsd = opts.minTvlUsd ?? 1_000_000;
  const nowFn = opts.nowMs ?? (() => Date.now());
  const useCache = !opts.skipCache && !opts.fetchFn && !opts.refresh;
  // Exact integer minTvlUsd cache key (BoundedTtlCache already enforces a strict max-entry cap)
  const cacheKey = `tvl:${Math.round(minTvlUsd)}`;

  let market: RawMarketSnapshot;
  let cacheHit = false;

  if (useCache) {
    const cached = marketSnapshotCache.get(cacheKey);
    if (cached) {
      market = cached;
      cacheHit = true;
    } else {
      const { value, cached: hit } = await marketSnapshotCoalescer.run(
        cacheKey,
        () => fetchLiveMarketSnapshot(fetchFn, minTvlUsd, timeoutMs, nowFn),
        { cachePredicate: (m) => m.totalPoolsAnalyzed > 0 }
      );
      market = value;
      cacheHit = hit;
    }
  } else {
    market = await fetchLiveMarketSnapshot(fetchFn, minTvlUsd, timeoutMs, nowFn);
    if (!opts.skipCache && !opts.fetchFn && market.totalPoolsAnalyzed > 0) {
      marketSnapshotCache.set(cacheKey, market);
    }
  }

  let positions = Array.isArray(opts.positions) ? opts.positions : [];
  let cleanAddress: string | null = null;
  if (opts.address && opts.address.trim()) {
    cleanAddress = opts.address.trim();
    if (positions.length === 0) {
      try {
        const monitor = await fetchSolanaPositionMonitor({
          address: cleanAddress,
          refresh: Boolean(opts.refresh),
          timeoutMs: Math.min(timeoutMs, 3_500),
          fetchFn: opts.fetchFn,
          skipCache: opts.skipCache,
        });
        cleanAddress = monitor.address;
        positions = monitor.positions;
      } catch {
        // Non-fatal: still return full live market opportunities
      }
    }
  }

  const personalizedInsights =
    positions.length > 0 ? buildPersonalizedSolanaInsights(positions, market) : [];

  const cheapestUsdcBorrowMarket =
    market.borrowMarkets.find((b) => b.assetSymbol === 'USDC') ?? null;
  const cheapestSolBorrowMarket =
    market.borrowMarkets.find((b) => b.assetSymbol === 'SOL' || b.assetSymbol === 'WSOL') ?? null;
  const cheapestUsdcBorrow = cheapestUsdcBorrowMarket?.borrowAprPct ?? null;
  const cheapestUsdcBorrowApy = cheapestUsdcBorrowMarket?.borrowApyPct ?? null;
  const cheapestSolBorrow = cheapestSolBorrowMarket?.borrowAprPct ?? null;
  const cheapestSolBorrowApy = cheapestSolBorrowMarket?.borrowApyPct ?? null;
  const totalAnnualUpgradeUsd = round2(
    personalizedInsights.reduce((s, item) => s + (item.estimatedAnnualBenefitUsd ?? 0), 0)
  );

  return {
    opportunitiesVersion: SOLANA_OPPORTUNITIES_VERSION,
    address: cleanAddress,
    protocolFeeBps: PROTOCOL_FEE_BPS,
    fetchedAt: new Date(nowFn()).toISOString(),
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
    cacheHit,
    degradedSources: market.degradedSources,
    summary: {
      bestSolApyPct: market.solYields[0]?.apyPct ?? null,
      bestStableApyPct: market.stablecoinYields[0]?.apyPct ?? null,
      bestOtherApyPct: market.otherAssetYields[0]?.apyPct ?? null,
      cheapestUsdcBorrowAprPct: cheapestUsdcBorrow,
      cheapestUsdcBorrowApyPct: cheapestUsdcBorrowApy,
      cheapestSolBorrowAprPct: cheapestSolBorrow,
      cheapestSolBorrowApyPct: cheapestSolBorrowApy,
      totalAnnualUpgradeUsd,
      insightsCount: personalizedInsights.length,
      totalPoolsAnalyzed: market.totalPoolsAnalyzed,
    },
    personalizedInsights,
    solYields: market.solYields,
    stablecoinYields: market.stablecoinYields,
    otherAssetYields: market.otherAssetYields,
    borrowMarkets: market.borrowMarkets,
  };
}
