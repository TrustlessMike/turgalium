import { ASSETS, KAMINO_PRIME, KAMINO_SHARES, type LegKey } from './strategy-policy.js';
import { STRATEGY_PROGRAMS, type StrategyKey } from './strategy-programs.js';
import { programStatus } from './strategy-rpc.js';
import { PROTOCOL_FEE_BPS } from '../scanner/chains.js';
import { BoundedTtlCache, InFlightCoalescer } from '../server/cache.js';
import {
  aprToApyPct,
  apyToAprPct,
  compoundingPeriodsPerYear,
  fetchSolanaPositionMonitor,
  type SolanaCompoundingModel,
  type SolanaPositionItem,
} from './position-monitor.js';
import {
  fetchSolanaOpportunities,
  type SolanaInAppStrategyId,
} from './opportunities.js';
import {
  JUPITER_LEND_EARN_TOKENS_URL,
  SOLANA_USDC_MINT,
  SOLANA_WSOL_MINT,
} from './yield-park.js';
import {
  TURGALIUM_VAULT_DEPLOYMENT_STATUS,
  VAULT_MANAGEMENT_FEE_BPS,
  VAULT_PERFORMANCE_FEE_BPS,
} from './vault-program.js';

export const SOLANA_VAULTS_VERSION = 'turgalium-solana-vaults-v1';
export const KAMINO_KVAULTS_LIST_URL = 'https://api.kamino.finance/kvaults/vaults';
export const KAMINO_KVAULTS_METRICS_BASE = 'https://api.kamino.finance/kvaults/vaults';

export const DEFAULT_VAULTS_CACHE_TTL_MS = 60_000;
export const DEFAULT_VAULTS_TIMEOUT_MS = 4_500;

export type VaultProviderKind = 'turgalium' | 'jupiter_earn' | 'kamino_vault';

export interface VaultAllocationLeg {
  asset?: LegKey;
  id: string;
  label: string;
  protocol: string;
  weightPct: number;
  investedUsd: number | null;
  aprPct: number | null;
  apyPct: number | null;
  capUsd: number | null;
}

export interface VaultLiquidityProfile {
  instantWithdrawableUsd: number | null;
  instantBufferPct: number | null;
  withdrawalLimitUsd: number | null;
  expandPercentPct: number | null;
  expandDurationHours: number | null;
  smoothingLabel: string;
}

export interface SolanaVaultItem {
  strategyKey?: StrategyKey;
  id: string;
  provider: VaultProviderKind;
  providerLabel: string;
  curator: string;
  name: string;
  symbol: string;
  receiptSymbol: string;
  assetSymbol: string;
  assetMint: string;
  receiptMint: string | null;
  vaultAddress: string;
  tvlUsd: number | null;
  aprPct: number;
  apyPct: number;
  baseAprPct: number;
  rewardAprPct: number;
  apy7dPct: number | null;
  apy30dPct: number | null;
  compoundingModel: SolanaCompoundingModel;
  compoundingPeriodsPerYear: number;
  sharePrice: number | null;
  performanceFeeBps: number;
  managementFeeBps: number;
  protocolFeeBps: 0;
  riskTier: 'low' | 'moderate' | 'elevated';
  ilRisk: boolean;
  holdersCount: number | null;
  allocations: VaultAllocationLeg[];
  liquidity: VaultLiquidityProfile;
  oneClickExecutable: boolean;
  executionStrategyId: SolanaInAppStrategyId | null;
  supportedSourceAssets: Array<'USDC' | 'SOL'>;
  contractStatus: {
    deployed: boolean;
    label: string;
    programId: string | null;
    vaultPda: string | null;
  };
  appUrl: string | null;
  userPosition: {
    depositedUsd: number;
    sharesUi: number;
    idleSourceUi: number;
  } | null;
}

export interface SolanaVaultsResponse {
  vaultsVersion: string;
  protocolFeeBps: 0;
  fetchedAt: string;
  durationMs: number;
  cacheHit: boolean;
  address: string | null;
  degradedSources: string[];
  summary: {
    totalVaultsCount: number;
    turgaliumVaultsCount: number;
    jupiterVaultsCount: number;
    kaminoVaultsCount: number;
    totalTrackedTvlUsd: number;
    topVaultApyPct: number | null;
    topVaultAprPct: number | null;
    userTotalVaultUsd: number;
    turgaliumFeeAdvantageLabel: string;
  };
  contracts: {
    solanaProgramId: string;
    evmContractName: string;
    deployed: boolean;
    statusLabel: string;
    performanceFeeBps: 0;
    managementFeeBps: 0;
  };
  vaults: SolanaVaultItem[];
}

interface RawVaultsMarketSnapshot {
  fetchedAtMs: number;
  degradedSources: string[];
  vaults: SolanaVaultItem[];
}

const CURATED_KAMINO_VAULTS: ReadonlyArray<{
  address: string;
  name: string;
  curator: string;
  assetSymbol: string;
  assetMint: string;
  receiptSymbol: string;
  riskTier: 'low' | 'moderate';
}> = [
  {
    address: 'HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E',
    name: 'Kamino USDC Prime',
    curator: 'Steakhouse',
    assetSymbol: 'USDC',
    assetMint: SOLANA_USDC_MINT,
    receiptSymbol: 'kVUSDC',
    riskTier: 'low',
  },
];

const KNOWN_ASSET_BY_MINT: Readonly<Record<string, { symbol: string; decimals: number }>> = {
  [SOLANA_USDC_MINT]: { symbol: 'USDC', decimals: 6 },
  [SOLANA_WSOL_MINT]: { symbol: 'SOL', decimals: 9 },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: 'USDT', decimals: 6 },
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH': { symbol: 'USDG', decimals: 6 },
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': { symbol: 'PYUSD', decimals: 6 },
  JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD: { symbol: 'JupUSD', decimals: 6 },
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: { symbol: 'USDS', decimals: 6 },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: 'JitoSOL', decimals: 9 },
  '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4': { symbol: 'JLP', decimals: 6 },
};

const vaultsCache = new BoundedTtlCache<string, RawVaultsMarketSnapshot>({
  maxEntries: 4,
  ttlMs: DEFAULT_VAULTS_CACHE_TTL_MS,
});
const vaultsCoalescer = new InFlightCoalescer<string, RawVaultsMarketSnapshot>(vaultsCache);

export function clearSolanaVaultsCaches(): void {
  vaultsCache.clear();
  vaultsCoalescer.clear();
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function sanitizeText(raw: unknown, fallback = '', maxLen = 48): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[<>`"'\\]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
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
    if (!res.ok) return { ok: false, data: null };
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeDecimalRatePct(raw: unknown, maxPct = 250): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  const pct = n <= 2.5 ? n * 100 : n;
  if (!Number.isFinite(pct) || pct > maxPct) return null;
  return round2(pct);
}

/**
 * Fetches live Jupiter Lend Earn fToken vaults (Fluid liquidity layer).
 */
async function fetchJupiterEarnVaults(
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<{ vaults: SolanaVaultItem[]; degraded: boolean }> {
  let res = await fetchJsonSafe<Array<Record<string, unknown>>>(
    fetchFn,
    JUPITER_LEND_EARN_TOKENS_URL,
    timeoutMs
  );
  if (!res.ok || !Array.isArray(res.data)) {
    res = await fetchJsonSafe<Array<Record<string, unknown>>>(
      fetchFn,
      JUPITER_LEND_EARN_TOKENS_URL,
      Math.min(timeoutMs, 3_500)
    );
  }
  if (!res.ok || !Array.isArray(res.data)) {
    return { vaults: [], degraded: true };
  }

  const out: SolanaVaultItem[] = [];
  for (const row of res.data) {
    const receiptMint = typeof row?.address === 'string' ? row.address.trim() : '';
    const assetObj =
      row?.asset && typeof row.asset === 'object' ? (row.asset as Record<string, unknown>) : null;
    const assetMint =
      typeof row?.assetAddress === 'string'
        ? row.assetAddress.trim()
        : typeof assetObj?.address === 'string'
        ? assetObj.address.trim()
        : '';
    const assetSymbol = sanitizeText(
      KNOWN_ASSET_BY_MINT[assetMint]?.symbol ?? assetObj?.symbol,
      '',
      16
    );
    const receiptSymbol = sanitizeText(row?.symbol, `jl${assetSymbol}`, 18);
    if (!receiptMint || !assetMint || !assetSymbol) continue;

    const decimals =
      typeof row?.decimals === 'number' && Number.isInteger(row.decimals) && row.decimals >= 0 && row.decimals <= 12
        ? row.decimals
        : KNOWN_ASSET_BY_MINT[assetMint]?.decimals ?? 6;
    const scale = Math.pow(10, decimals);

    const totalAssetsUi = Number(row?.totalAssets ?? 0) / scale;
    const priceUsd = Number(assetObj?.price ?? 0);
    const tvlUsd =
      Number.isFinite(totalAssetsUi * priceUsd) && totalAssetsUi * priceUsd >= 50_000
        ? Math.round(totalAssetsUi * priceUsd)
        : null;
    if (tvlUsd === null) continue;

    // Jupiter Lend Earn reports continuous APR in bps (totalRate = supplyRate + rewardsRate)
    const supplyBps = Number(row?.supplyRate ?? 0);
    const rewardBps = Number(row?.rewardsRate ?? 0);
    const totalBps = Number(row?.totalRate ?? supplyBps + rewardBps);
    const aprPct = Number.isFinite(totalBps) && totalBps > 0 ? round2(totalBps / 100) : 0;
    if (aprPct <= 0 || aprPct > 250) continue;
    const baseAprPct = Number.isFinite(supplyBps) && supplyBps >= 0 ? round2(supplyBps / 100) : aprPct;
    const rewardAprPct = Number.isFinite(rewardBps) && rewardBps > 0 ? round2(rewardBps / 100) : 0;
    const apyPct = aprToApyPct(aprPct, 'continuous');
    if (apyPct <= 0 || apyPct > 250) continue;

    const convertToAssetsRaw = Number(row?.convertToAssets ?? 0);
    const sharePrice =
      Number.isFinite(convertToAssetsRaw) && convertToAssetsRaw > 0
        ? round4(convertToAssetsRaw / scale)
        : null;

    const liq =
      row?.liquiditySupplyData && typeof row.liquiditySupplyData === 'object'
        ? (row.liquiditySupplyData as Record<string, unknown>)
        : null;
    const withdrawableUi = liq ? Number(liq.withdrawable ?? 0) / scale : NaN;
    const limitUi = liq ? Number(liq.withdrawalLimit ?? 0) / scale : NaN;
    const expandPctRaw = liq ? Number(liq.expandPercent ?? 0) : NaN;
    const expandDurationSecs = liq ? Number(liq.expandDuration ?? 0) : NaN;

    const instantWithdrawableUsd =
      Number.isFinite(withdrawableUi * priceUsd) && withdrawableUi >= 0
        ? Math.round(withdrawableUi * priceUsd)
        : null;
    const withdrawalLimitUsd =
      Number.isFinite(limitUi * priceUsd) && limitUi > 0 ? Math.round(limitUi * priceUsd) : null;
    const instantBufferPct =
      instantWithdrawableUsd !== null && tvlUsd > 0
        ? round2(Math.min(100, (instantWithdrawableUsd / tvlUsd) * 100))
        : null;
    const expandPercentPct =
      Number.isFinite(expandPctRaw) && expandPctRaw > 0 ? round2(expandPctRaw / 100) : null;
    const expandDurationHours =
      Number.isFinite(expandDurationSecs) && expandDurationSecs > 0
        ? round2(expandDurationSecs / 3600)
        : null;

    const isStable = /USD|EUR/i.test(assetSymbol);
    const utilizedPct = instantBufferPct !== null ? round2(Math.max(0, 100 - instantBufferPct)) : 100;

    out.push({
      id: `jupiter-earn:${assetSymbol.toLowerCase()}`,
      provider: 'jupiter_earn',
      providerLabel: 'Jupiter Earn',
      curator: 'Jupiter · Fluid Liquidity',
      name: `Jupiter Earn ${assetSymbol}`,
      symbol: assetSymbol,
      receiptSymbol,
      assetSymbol,
      assetMint,
      receiptMint,
      vaultAddress: receiptMint,
      tvlUsd,
      aprPct,
      apyPct,
      baseAprPct,
      rewardAprPct,
      apy7dPct: null,
      apy30dPct: null,
      compoundingModel: 'continuous',
      compoundingPeriodsPerYear: compoundingPeriodsPerYear('continuous'),
      sharePrice,
      performanceFeeBps: 0,
      managementFeeBps: 0,
      protocolFeeBps: PROTOCOL_FEE_BPS as 0,
      riskTier: isStable ? 'low' : 'moderate',
      ilRisk: false,
      holdersCount: null,
      allocations: [
        {
          id: `${receiptMint}:liquidity`,
          label: 'Unified Liquidity Layer (Deployed)',
          protocol: 'Jupiter Lend',
          weightPct: utilizedPct,
          investedUsd:
            instantWithdrawableUsd !== null ? Math.max(0, tvlUsd - instantWithdrawableUsd) : tvlUsd,
          aprPct,
          apyPct,
          capUsd: null,
        },
        ...(instantBufferPct !== null && instantBufferPct > 0
          ? [
              {
                id: `${receiptMint}:buffer`,
                label: 'Instant Withdrawal Buffer',
                protocol: 'Jupiter Earn',
                weightPct: instantBufferPct,
                investedUsd: instantWithdrawableUsd,
                aprPct: 0,
                apyPct: 0,
                capUsd: withdrawalLimitUsd,
              },
            ]
          : []),
      ],
      liquidity: {
        instantWithdrawableUsd,
        instantBufferPct,
        withdrawalLimitUsd,
        expandPercentPct,
        expandDurationHours,
        smoothingLabel:
          expandDurationHours !== null && expandPercentPct !== null
            ? `Auto-smoothing (${expandPercentPct}% / ${expandDurationHours}h)`
            : 'Unified liquidity pool',
      },
      oneClickExecutable: false,
      executionStrategyId: null,
      ...(assetMint === SOLANA_USDC_MINT && receiptMint === ASSETS.jupiter_lend_usdc.mint ? {strategyKey:'jupiter_lend_usdc' as const} : {}),
      supportedSourceAssets: isStable ? ['USDC'] : ['SOL', 'USDC'],
      contractStatus: {
        deployed: true,
        label: 'Live Mainnet fToken',
        programId: null,
        vaultPda: receiptMint,
      },
      appUrl: 'https://jup.ag/lend/earn',
      userPosition: null,
    });
  }

  out.sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0));
  return { vaults: out, degraded: false };
}

/**
 * Fetches live Kamino curated vaults (`kvaults`) + per-vault metrics for top liquid USDC/SOL/USDG vaults.
 */
async function fetchKaminoCuratedVaults(
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<{ vaults: SolanaVaultItem[]; degraded: boolean }> {
  const listRes = await fetchJsonSafe<Array<Record<string, unknown>>>(
    fetchFn,
    KAMINO_KVAULTS_LIST_URL,
    Math.min(timeoutMs, 3_500)
  );
  if (!listRes.ok || !Array.isArray(listRes.data)) {
    return { vaults: [], degraded: true };
  }

  // Pick top active vaults by prevAum across major known assets (USDC, SOL, USDG, USDT, PYUSD, JitoSOL)
  const candidates: Array<{
    address: string;
    state: Record<string, unknown>;
    assetSymbol: string;
    assetMint: string;
    decimals: number;
    prevAumApprox: number;
  }> = [];

  for (const entry of listRes.data) {
    const address = typeof entry?.address === 'string' ? entry.address.trim() : '';
    const state =
      entry?.state && typeof entry.state === 'object'
        ? (entry.state as Record<string, unknown>)
        : null;
    if (!address || !state) continue;
    const mint = typeof state.tokenMint === 'string' ? state.tokenMint.trim() : '';
    const known = KNOWN_ASSET_BY_MINT[mint];
    if (!known) continue;
    const prevAumRaw = Number(state.prevAum ?? 0);
    if (!Number.isFinite(prevAumRaw) || prevAumRaw <= 0) continue;
    const decimals =
      typeof state.tokenMintDecimals === 'number' ? state.tokenMintDecimals : known.decimals;
    const approxUi = prevAumRaw / Math.pow(10, decimals);
    if (approxUi < 25_000) continue;
    candidates.push({
      address,
      state,
      assetSymbol: known.symbol,
      assetMint: mint,
      decimals,
      prevAumApprox: approxUi,
    });
  }

  // Prioritize flagship curated vault + largest liquid vaults per asset (max 5 parallel metric calls)
  const preferredAddresses = new Set(
    CURATED_KAMINO_VAULTS.filter((v) => v.name).map((v) => v.address)
  );
  candidates.sort((a, b) => {
    const ap = preferredAddresses.has(a.address) ? 1 : 0;
    const bp = preferredAddresses.has(b.address) ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return b.prevAumApprox - a.prevAumApprox;
  });

  const picked: typeof candidates = [];
  const seenPerAsset = new Map<string, number>();
  for (const c of candidates) {
    const cnt = seenPerAsset.get(c.assetSymbol) ?? 0;
    if (cnt >= 2 && c.assetSymbol !== 'USDC') continue;
    if (cnt >= 3) continue;
    picked.push(c);
    seenPerAsset.set(c.assetSymbol, cnt + 1);
    if (picked.length >= 5) break;
  }

  const metricResults = await Promise.all(
    picked.map(async (c) => {
      const mRes = await fetchJsonSafe<Record<string, unknown>>(
        fetchFn,
        `${KAMINO_KVAULTS_METRICS_BASE}/${encodeURIComponent(c.address)}/metrics`,
        Math.min(timeoutMs, 3_000)
      );
      return { candidate: c, metrics: mRes.ok ? mRes.data : null };
    })
  );

  const out: SolanaVaultItem[] = [];
  for (const { candidate, metrics } of metricResults) {
    if (!metrics) continue;
    const availUsd = Number(metrics.tokensAvailableUsd ?? 0);
    const invUsd = Number(metrics.tokensInvestedUsd ?? 0);
    const tvlUsd =
      Number.isFinite(availUsd + invUsd) && availUsd + invUsd >= 100_000
        ? Math.round(availUsd + invUsd)
        : null;
    if (tvlUsd === null) continue;

    const apyLive = normalizeDecimalRatePct(metrics.apyActual ?? metrics.apy);
    const apy7dPct = normalizeDecimalRatePct(metrics.apy7d);
    const apy30dPct = normalizeDecimalRatePct(metrics.apy30d);
    const apyPct = apyLive ?? apy7dPct ?? 0;
    if (apyPct <= 0 || apyPct > 250) continue;

    const aprPct = apyToAprPct(apyPct, 'continuous');
    const rewardApy = normalizeDecimalRatePct(metrics.apyIncentives ?? metrics.apyFarmRewards) ?? 0;
    const rewardAprPct = rewardApy > 0 ? apyToAprPct(rewardApy, 'continuous') : 0;
    const baseAprPct = round2(Math.max(0, aprPct - rewardAprPct));

    const sharePriceRaw = Number(metrics.tokensPerShare ?? metrics.sharePrice ?? 0);
    const sharePrice =
      Number.isFinite(sharePriceRaw) && sharePriceRaw > 0 ? round4(sharePriceRaw) : null;
    const holdersRaw = Number(metrics.numberOfHolders ?? 0);
    const holdersCount =
      Number.isFinite(holdersRaw) && holdersRaw > 0 ? Math.round(holdersRaw) : null;

    const perfFeeRaw = Number(candidate.state.performanceFeeBps ?? 0);
    const mgmtFeeRaw = Number(candidate.state.managementFeeBps ?? 0);
    const performanceFeeBps =
      Number.isFinite(perfFeeRaw) && perfFeeRaw >= 0 && perfFeeRaw <= 5_000
        ? Math.round(perfFeeRaw)
        : 0;
    const managementFeeBps =
      Number.isFinite(mgmtFeeRaw) && mgmtFeeRaw >= 0 && mgmtFeeRaw <= 2_000
        ? Math.round(mgmtFeeRaw)
        : 0;

    // Parse active Kamino reserve allocation strategy weights
    const rawStrat = Array.isArray(candidate.state.vaultAllocationStrategy)
      ? (candidate.state.vaultAllocationStrategy as Array<Record<string, unknown>>)
      : [];
    const activeLegs = rawStrat.filter(
      (s) => Number(s?.targetAllocationWeight ?? 0) > 0 || Number(s?.ctokenAllocation ?? 0) > 0
    );
    const totalWeight = activeLegs.reduce((acc, s) => acc + Math.max(0, Number(s?.targetAllocationWeight ?? 0)), 0);
    const allocations: VaultAllocationLeg[] = activeLegs
      .map((s, idx) => {
        const w = Math.max(0, Number(s?.targetAllocationWeight ?? 0));
        const weightPct =
          totalWeight > 0 ? round2((w / totalWeight) * 100) : round2(100 / Math.max(1, activeLegs.length));
        const reservePk = typeof s?.reserve === 'string' ? s.reserve.trim() : `reserve-${idx + 1}`;
        return {
          id: `${candidate.address}:${reservePk.slice(0, 8)}`,
          label: `KLend Reserve #${idx + 1} (${reservePk.slice(0, 4)}…${reservePk.slice(-4)})`,
          protocol: 'Kamino Lend',
          weightPct,
          investedUsd: totalWeight > 0 ? Math.round((invUsd * w) / totalWeight) : null,
          aprPct,
          apyPct,
          capUsd: null,
        };
      })
      .filter((leg) => leg.weightPct >= 0.5)
      .sort((a, b) => b.weightPct - a.weightPct)
      .slice(0, 5);

    const instantWithdrawableUsd =
      Number.isFinite(availUsd) && availUsd >= 0 ? Math.round(availUsd) : null;
    const instantBufferPct =
      instantWithdrawableUsd !== null && tvlUsd > 0
        ? round2(Math.min(100, (instantWithdrawableUsd / tvlUsd) * 100))
        : null;

    const meta = CURATED_KAMINO_VAULTS.find((v) => v.address === candidate.address);
    const rawName = sanitizeText(candidate.state.name, '', 40);
    const name =
      meta?.name || rawName || `Kamino ${candidate.assetSymbol} Vault (${candidate.address.slice(0, 4)}…)`;
    const isStable = /USD|EUR/i.test(candidate.assetSymbol);

    out.push({
      id: `kamino-vault:${candidate.address.slice(0, 10)}`,
      provider: 'kamino_vault',
      providerLabel: 'Kamino Vault',
      curator: meta?.curator || 'Kamino Curated',
      name,
      symbol: candidate.assetSymbol,
      receiptSymbol: meta?.receiptSymbol || `kV${candidate.assetSymbol}`,
      assetSymbol: candidate.assetSymbol,
      assetMint: candidate.assetMint,
      receiptMint:
        typeof candidate.state.sharesMint === 'string' ? candidate.state.sharesMint.trim() : null,
      vaultAddress: candidate.address,
      tvlUsd,
      aprPct,
      apyPct,
      baseAprPct,
      rewardAprPct,
      apy7dPct,
      apy30dPct,
      compoundingModel: 'continuous',
      compoundingPeriodsPerYear: compoundingPeriodsPerYear('continuous'),
      sharePrice,
      performanceFeeBps,
      managementFeeBps,
      protocolFeeBps: PROTOCOL_FEE_BPS as 0,
      riskTier: isStable ? 'low' : 'moderate',
      ilRisk: false,
      holdersCount,
      allocations:
        allocations.length > 0
          ? allocations
          : [
              {
                id: `${candidate.address}:deployed`,
                label: 'Kamino Lending Reserves',
                protocol: 'Kamino Lend',
                weightPct: 100,
                investedUsd: Math.round(invUsd),
                aprPct,
                apyPct,
                capUsd: null,
              },
            ],
      liquidity: {
        instantWithdrawableUsd,
        instantBufferPct,
        withdrawalLimitUsd: null,
        expandPercentPct: null,
        expandDurationHours: null,
        smoothingLabel: 'On-demand KLend disinvest',
      },
      oneClickExecutable: false,
      executionStrategyId: null,
      ...(candidate.address === KAMINO_PRIME && candidate.assetMint === SOLANA_USDC_MINT &&
        candidate.state.sharesMint === KAMINO_SHARES ? {strategyKey:'kamino_prime_usdc' as const} : {}),
      supportedSourceAssets: isStable ? ['USDC'] : ['SOL', 'USDC'],
      contractStatus: {
        deployed: true,
        label: 'Live Mainnet kvault',
        programId: 'KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XUWH9jWu',
        vaultPda: candidate.address,
      },
      appUrl: `https://app.kamino.finance/earn/${encodeURIComponent(candidate.address)}`,
      userPosition: null,
    });
  }

  out.sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0));
  return { vaults: out, degraded: false };
}

/**
 * Builds Turgalium's 0%-Fee Curated Strategy Vaults modeled directly on `TurgaliumVault`
 * (Kamino multi-strategy allocations + Jupiter fToken share-price & withdrawal smoothing),
 * dynamically selecting the HIGHEST-YIELDING verified low-IL live Solana legs (zero low-yield
 * hardcoding, zero fabricated APYs or TVLs, strict <= 250% cap & 0% Turgalium fee).
 */
function buildTurgaliumCuratedVaults(
  jupVaults: SolanaVaultItem[],
  kaminoVaults: SolanaVaultItem[],
  opps: Awaited<ReturnType<typeof fetchSolanaOpportunities>> | null
): SolanaVaultItem[] {
  const out: SolanaVaultItem[] = [];

  const SOL_LST_EXEC_MAP: Record<string, LegKey> = {
    HYLOSOL: 'hylosol',
    JITOSOL: 'jitosol',
    MSOL: 'msol',
    INF: 'inf',
    JUPSOL: 'jupsol',
  };

  // 1. Turgalium Peak SOL LST Vault — dynamically picks top 3 highest-APY verified no-IL SOL LSTs
  // solYields includes lending SOL and lending LSTs. Sanctum is keyed by
  // staking mint upstream. For DeFiLlama require an actual staking protocol.
  const stakingProtocols = new Set([
    'jupiter-staked-sol', 'jito-liquid-staking', 'marinade-liquid-staking', 'hylo-lsts',
    'phantom-sol', 'backpack-sol', 'bonk-staked-sol', 'sanctum-infinity', 'sanctum',
  ]);
  const solCandidates = (opps?.solYields ?? [])
    .filter(
      (s) =>
        (s.source === 'sanctum' || (s.source === 'defillama' && stakingProtocols.has(s.protocolSlug))) &&
        !/^W?SOL$/i.test(s.symbol) &&
        !s.ilRisk &&
        s.apyPct > 0 &&
        s.apyPct <= 250 &&
        (s.tvlUsd === null || s.tvlUsd >= 5_000_000)
    )
    .sort((a, b) => b.apyPct - a.apyPct);
  const pickedSol: typeof solCandidates = [];
  const seenSol = new Set<string>();
  for (const s of solCandidates) {
    const key = s.symbol.toUpperCase();
    if (!Object.hasOwn(SOL_LST_EXEC_MAP,key) || seenSol.has(key)) continue;
    seenSol.add(key);
    pickedSol.push(s);
    if (pickedSol.length >= 3) break;
  }

  // A partial feed can still contribute to simulations. Only the full mix
  // gets a strategy key and appears in the customer vault list.
  const solWeightTemplate = pickedSol.length===3 ? [45,35,20] : pickedSol.length===2 ? [60,40] : [100];
  if (pickedSol.length > 0) {
    const wSum = solWeightTemplate.reduce((a, b) => a + b, 0);
    const blendedApy = round2(
      pickedSol.reduce((s, item, i) => s + (item.apyPct * (solWeightTemplate[i] ?? 0)) / wSum, 0)
    );
    const blendedApr = apyToAprPct(blendedApy, 'epoch');
    out.push({
      id: 'turgalium-vault:sol-lst', strategyKey: pickedSol.length===3 ? 'sol-lst' : undefined,
      provider: 'turgalium',
      providerLabel: 'Turgalium Vault',
      curator: 'Turgalium · wallet controlled',
      name: 'Turgalium Peak SOL LST Vault',
      symbol: 'Peak SOL',
      receiptSymbol: 'tgSOL',
      assetSymbol: 'SOL',
      assetMint: SOLANA_WSOL_MINT,
      receiptMint: null,
      vaultAddress: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
      tvlUsd: null,
      aprPct: blendedApr,
      apyPct: blendedApy,
      baseAprPct: blendedApr,
      rewardAprPct: 0,
      apy7dPct: null,
      apy30dPct: null,
      compoundingModel: 'epoch',
      compoundingPeriodsPerYear: compoundingPeriodsPerYear('epoch'),
      sharePrice: null,
      performanceFeeBps: VAULT_PERFORMANCE_FEE_BPS,
      managementFeeBps: VAULT_MANAGEMENT_FEE_BPS,
      protocolFeeBps: PROTOCOL_FEE_BPS as 0,
      riskTier: 'moderate',
      ilRisk: false,
      holdersCount: null,
      allocations: pickedSol.map((item, i) => ({
        id: `tg-sol:${i}`,
        asset: SOL_LST_EXEC_MAP[item.symbol.toUpperCase()],
        label: `${item.protocol} (${item.symbol})`,
        protocol: item.protocol,
        weightPct: round2(((solWeightTemplate[i] ?? 0) / wSum) * 100),
        investedUsd: null,
        aprPct: item.aprPct,
        apyPct: item.apyPct,
        capUsd: null,
      })),
      liquidity: {
        instantWithdrawableUsd: null,
        instantBufferPct: 0,
        withdrawalLimitUsd: null,
        expandPercentPct: 0,
        expandDurationHours: 0,
        smoothingLabel: 'Redeem underlying assets or withdraw tokens to your wallet',
      },
      oneClickExecutable: false,
      executionStrategyId: null,
      supportedSourceAssets: ['SOL'],
      contractStatus: {
        deployed: TURGALIUM_VAULT_DEPLOYMENT_STATUS.deployed,
        label: TURGALIUM_VAULT_DEPLOYMENT_STATUS.statusLabel,
        programId: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
        vaultPda: null,
      },
      appUrl: null,
      userPosition: null,
    });
  }

  // Only include positions that the execution builder can actually enter and redeem.
  // The symbol alone is insufficient to identify a USDC vault.
  const pickedStables = [...jupVaults, ...kaminoVaults].flatMap(v => {
    if (v.assetMint !== SOLANA_USDC_MINT || v.ilRisk || !(v.apyPct > 0 && v.apyPct <= 250)) return [];
    const asset = v.provider === 'jupiter_earn' && v.receiptMint === ASSETS.jupiter_lend_usdc.mint
      ? 'jupiter_lend_usdc' as const
      : v.provider === 'kamino_vault' && v.vaultAddress === KAMINO_PRIME && v.receiptMint === KAMINO_SHARES
        ? 'kamino_prime_usdc' as const : null;
    if (!asset) return [];
    return [{asset, label:v.name, protocol:v.providerLabel, aprPct:v.aprPct, apyPct:v.apyPct, appUrl:v.appUrl}];
  }).sort((a,b)=>b.apyPct-a.apyPct);
  const bestStableBuffer = pickedStables[0] ?? null;

  // 2. Volatility Harvest uses both JLP and a separate USDC lending position.
  const jlp = opps?.otherAssetYields.find(
    (s) =>
      (s.source === 'jupiter_perps' ||
        (s.source === 'defillama' && s.protocolSlug === 'jupiter-perpetual-exchange')) &&
      s.symbol.toUpperCase() === 'JLP' &&
      Number.isFinite(s.apyPct) &&
      s.apyPct > 0 &&
      s.apyPct <= 250
  );
  if (jlp && bestStableBuffer) {
    const bufApy = bestStableBuffer?.apyPct ?? 0;
    const bufApr = bestStableBuffer?.aprPct ?? 0;
    const jlpWeight = 85;
    const bufferWeight = 15;
    const blendedApy = round2((jlp.apyPct * jlpWeight + bufApy * bufferWeight) / 100);
    const blendedApr = apyToAprPct(blendedApy, 'daily');

    out.push({
      id: 'turgalium-vault:vol-harvest', strategyKey: 'vol-harvest',
      provider: 'turgalium',
      providerLabel: 'Turgalium Vault',
      curator: 'Turgalium · wallet controlled',
      name: 'Turgalium Volatility Harvest (JLP) Vault',
      symbol: 'JLP',
      receiptSymbol: 'tgVOL',
      assetSymbol: 'USDC',
      assetMint: SOLANA_USDC_MINT,
      receiptMint: null,
      vaultAddress: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
      tvlUsd: null,
      aprPct: blendedApr,
      apyPct: blendedApy,
      baseAprPct: blendedApr,
      rewardAprPct: 0,
      apy7dPct: null,
      apy30dPct: null,
      compoundingModel: 'daily',
      compoundingPeriodsPerYear: compoundingPeriodsPerYear('daily'),
      sharePrice: null,
      performanceFeeBps: VAULT_PERFORMANCE_FEE_BPS,
      managementFeeBps: VAULT_MANAGEMENT_FEE_BPS,
      protocolFeeBps: PROTOCOL_FEE_BPS as 0,
      riskTier: 'moderate',
      ilRisk: false,
      holdersCount: null,
      allocations: [
        {
          id: 'tg-vol:jlp', asset: 'jlp',
          label: 'Jupiter Perps JLP (Volatility Fee Pool)',
          protocol: 'Jupiter Perps',
          weightPct: jlpWeight,
          investedUsd: null,
          aprPct: jlp.aprPct,
          apyPct: jlp.apyPct,
          capUsd: null,
        },
        {
          id: 'tg-vol:buffer', asset: bestStableBuffer.asset,
          label: bestStableBuffer ? `USDC yield allocation (${bestStableBuffer.label})` : 'Instant USDC Liquidity Buffer',
          protocol: bestStableBuffer?.protocol ?? 'Jupiter Earn',
          weightPct: bufferWeight,
          investedUsd: null,
          aprPct: bufApr,
          apyPct: bufApy,
          capUsd: null,
        },
      ],
      liquidity: {
        instantWithdrawableUsd: null,
        instantBufferPct: 0,
        withdrawalLimitUsd: null,
        expandPercentPct: 0,
        expandDurationHours: 0,
        smoothingLabel: 'Redeem underlying assets or withdraw tokens to your wallet',
      },
      oneClickExecutable: false,
      executionStrategyId: null,
      supportedSourceAssets: ['USDC'],
      contractStatus: {
        deployed: TURGALIUM_VAULT_DEPLOYMENT_STATUS.deployed,
        label: TURGALIUM_VAULT_DEPLOYMENT_STATUS.statusLabel,
        programId: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
        vaultPda: null,
      },
      appUrl: 'https://jup.ag/perps-earn',
      userPosition: null,
    });

    // 2b. Turgalium Kelly Alpha Vault (60% Live JLP + 40% Live Top No-IL USD Buffer — CPPI Drawdown Brake & 20% Profit-Skim Ratchet)
    if (bestStableBuffer) {
      const kellyJlpWeight = 60;
      const kellyUsdWeight = 40;
      const kellyApy = round2((jlp.apyPct * kellyJlpWeight + bufApy * kellyUsdWeight) / 100);
      const kellyApr = apyToAprPct(kellyApy, 'daily');

      out.push({
        id: 'turgalium-vault:kelly-alpha', strategyKey: 'kelly-alpha',
        provider: 'turgalium',
        providerLabel: 'Turgalium Vault',
        curator: 'Turgalium · wallet controlled',
        name: 'Turgalium Kelly Alpha Ratchet Vault',
        symbol: 'JLP-USD',
        receiptSymbol: 'tgALPHA',
        assetSymbol: 'USDC',
        assetMint: SOLANA_USDC_MINT,
        receiptMint: null,
        vaultAddress: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
        tvlUsd: null,
        aprPct: kellyApr,
        apyPct: kellyApy,
        baseAprPct: kellyApr,
        rewardAprPct: 0,
        apy7dPct: null,
        apy30dPct: null,
        compoundingModel: 'daily',
        compoundingPeriodsPerYear: compoundingPeriodsPerYear('daily'),
        sharePrice: null,
        performanceFeeBps: VAULT_PERFORMANCE_FEE_BPS,
        managementFeeBps: VAULT_MANAGEMENT_FEE_BPS,
        protocolFeeBps: PROTOCOL_FEE_BPS as 0,
        riskTier: 'low',
        ilRisk: false,
        holdersCount: null,
        allocations: [
          {
            id: 'tg-alpha:jlp', asset: 'jlp',
            label: 'Jupiter Perps JLP (Fractional-Kelly Sleeve)',
            protocol: 'Jupiter Perps',
            weightPct: kellyJlpWeight,
            investedUsd: null,
            aprPct: jlp.aprPct,
            apyPct: jlp.apyPct,
            capUsd: null,
          },
          {
            id: 'tg-alpha:buffer', asset: bestStableBuffer.asset,
            label: `USDC yield allocation (${bestStableBuffer.label})`,
            protocol: bestStableBuffer.protocol,
            weightPct: kellyUsdWeight,
            investedUsd: null,
            aprPct: bufApr,
            apyPct: bufApy,
            capUsd: null,
          },
        ],
        liquidity: {
          instantWithdrawableUsd: null,
          instantBufferPct: 0,
          withdrawalLimitUsd: null,
          expandPercentPct: 0,
          expandDurationHours: 0,
          smoothingLabel: 'Redeem underlying assets or withdraw tokens to your wallet',
        },
        oneClickExecutable: false,
        executionStrategyId: null,
        supportedSourceAssets: ['USDC'],
        contractStatus: {
          deployed: TURGALIUM_VAULT_DEPLOYMENT_STATUS.deployed,
          label: TURGALIUM_VAULT_DEPLOYMENT_STATUS.statusLabel,
          programId: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
          vaultPda: null,
        },
        appUrl: 'https://jup.ag/perps-earn',
        userPosition: null,
      });
    }
  }

  // 3. Require both verified venues. Missing data must never concentrate the deposit.
  const usdWeightTemplate = pickedStables.length===2 ? [60,40] : [100];
  if (pickedStables.length > 0) {
    const wSum = usdWeightTemplate.reduce((a, b) => a + b, 0);
    const blendedApy = round2(
      pickedStables.reduce((s, item, i) => s + (item.apyPct * (usdWeightTemplate[i] ?? 0)) / wSum, 0)
    );
    const blendedApr = apyToAprPct(blendedApy, 'continuous');

    out.push({
      id: 'turgalium-vault:usdc-core', strategyKey: pickedStables.length===2 ? 'usdc-core' : undefined,
      provider: 'turgalium',
      providerLabel: 'Turgalium Vault',
      curator: 'Turgalium · wallet controlled',
      name: 'Turgalium High-Yield Stablecoin Vault',
      symbol: 'USDC',
      receiptSymbol: 'tgUSDC',
      assetSymbol: 'USDC',
      assetMint: SOLANA_USDC_MINT,
      receiptMint: null,
      vaultAddress: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
      tvlUsd: null,
      aprPct: blendedApr,
      apyPct: blendedApy,
      baseAprPct: blendedApr,
      rewardAprPct: 0,
      apy7dPct: null,
      apy30dPct: null,
      compoundingModel: 'continuous',
      compoundingPeriodsPerYear: compoundingPeriodsPerYear('continuous'),
      sharePrice: null,
      performanceFeeBps: VAULT_PERFORMANCE_FEE_BPS,
      managementFeeBps: VAULT_MANAGEMENT_FEE_BPS,
      protocolFeeBps: PROTOCOL_FEE_BPS as 0,
      riskTier: 'low',
      ilRisk: false,
      holdersCount: null,
      allocations: pickedStables.map((l, i) => ({
        id: `tg-usdc:${i}`, asset: l.asset,
        label: l.label,
        protocol: l.protocol,
        weightPct: round2(((usdWeightTemplate[i] ?? 0) / wSum) * 100),
        investedUsd: null,
        aprPct: l.aprPct,
        apyPct: l.apyPct,
        capUsd: null,
      })),
      liquidity: {
        instantWithdrawableUsd: null,
        instantBufferPct: 0,
        withdrawalLimitUsd: null,
        expandPercentPct: 0,
        expandDurationHours: 0,
        smoothingLabel: 'Redeem underlying assets or withdraw tokens to your wallet',
      },
      oneClickExecutable: false,
      executionStrategyId: null,
      supportedSourceAssets: ['USDC'],
      contractStatus: {
        deployed: TURGALIUM_VAULT_DEPLOYMENT_STATUS.deployed,
        label: TURGALIUM_VAULT_DEPLOYMENT_STATUS.statusLabel,
        programId: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
        vaultPda: null,
      },
      appUrl: pickedStables[0]?.appUrl ?? 'https://jup.ag/lend/earn',
      userPosition: null,
    });
  }

  return out;
}

async function fetchLiveVaultsSnapshot(
  fetchFn: typeof fetch,
  timeoutMs: number,
  nowFn: () => number
): Promise<RawVaultsMarketSnapshot> {
  const degradedSources: string[] = [];

  const [jupRes, kaminoRes, oppRes] = await Promise.all([
    fetchJupiterEarnVaults(fetchFn, timeoutMs),
    fetchKaminoCuratedVaults(fetchFn, timeoutMs),
    fetchSolanaOpportunities({ fetchFn, timeoutMs, skipCache: false }).catch(() => null),
  ]);

  if (jupRes.degraded) degradedSources.push('jupiter_earn_vaults');
  if (kaminoRes.degraded) degradedSources.push('kamino_kvaults');

  const turgaliumVaults = buildTurgaliumCuratedVaults(jupRes.vaults, kaminoRes.vaults, oppRes);

  // Order: Turgalium 0%-fee curated vaults first (by APY), then top Jupiter Earn & Kamino live vaults (by TVL)
  turgaliumVaults.sort((a, b) => b.apyPct - a.apyPct);
  const externalVaults = [...jupRes.vaults, ...kaminoRes.vaults].sort(
    (a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0)
  );

  return {
    fetchedAtMs: nowFn(),
    degradedSources,
    vaults: [...turgaliumVaults, ...externalVaults],
  };
}

function attachUserPositions(
  vaults: SolanaVaultItem[],
  positions: SolanaPositionItem[]
): { vaults: SolanaVaultItem[]; userTotalVaultUsd: number } {
  if (!positions.length) {
    return { vaults: vaults.map(v=>({...v})), userTotalVaultUsd: 0 };
  }
  const byMint = new Map<string, SolanaPositionItem>();
  let idleSol = 0;
  let idleUsdc = 0;
  for (const p of positions) {
    if (p.mint) byMint.set(p.mint, p);
    if (p.mint === SOLANA_WSOL_MINT && p.programKind === 'native') {
      idleSol = Math.max(0, p.balanceUi - 0.05);
    }
    if (p.mint === SOLANA_USDC_MINT && p.category === 'stablecoin') {
      idleUsdc += p.balanceUi;
    }
  }

  let userTotalVaultUsd = 0;
  const enriched = vaults.map((v) => {
    const matched = v.receiptMint ? byMint.get(v.receiptMint) : undefined;
    const depositedUsd = matched && matched.usdValue !== null ? round2(matched.usdValue) : 0;
    const sharesUi = matched ? round4(matched.balanceUi) : 0;
    if (depositedUsd > 0 && v.provider !== 'turgalium') {
      userTotalVaultUsd += depositedUsd;
    }
    const idleSourceUi =
      v.supportedSourceAssets[0] === 'SOL' ? round4(idleSol) : round2(idleUsdc);
    return {
      ...v,
      userPosition: {
        depositedUsd,
        sharesUi,
        idleSourceUi,
      },
    };
  });

  return { vaults: enriched, userTotalVaultUsd: round2(userTotalVaultUsd) };
}

export interface FetchSolanaVaultsOptions {
  verifyPrograms?: boolean;
  includePartialRatesForAnalysis?: boolean;
  address?: string;
  refresh?: boolean;
  skipCache?: boolean;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  positions?: SolanaPositionItem[];
}

export async function fetchSolanaVaults(
  opts: FetchSolanaVaultsOptions = {}
): Promise<SolanaVaultsResponse> {
  const startedAt = performance.now();
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_VAULTS_TIMEOUT_MS;
  const nowFn = opts.nowMs ?? (() => Date.now());
  const useCache = !opts.skipCache && !opts.fetchFn && !opts.refresh;
  // Status is independent of cached market data. Every wallet review checks the bytes again.
  const status = opts.verifyPrograms ? programStatus().catch(()=>null) : null;

  let snap: RawVaultsMarketSnapshot;
  let cacheHit = false;
  if (useCache) {
    const cached = vaultsCache.get('default');
    if (cached) {
      snap = cached;
      cacheHit = true;
    } else {
      const { value, cached: hit } = await vaultsCoalescer.run(
        'default',
        () => fetchLiveVaultsSnapshot(fetchFn, timeoutMs, nowFn),
        { cachePredicate: (m) => m.vaults.length > 0 }
      );
      snap = value;
      cacheHit = hit;
    }
  } else {
    snap = await fetchLiveVaultsSnapshot(fetchFn, timeoutMs, nowFn);
    if (!opts.skipCache && !opts.fetchFn && snap.vaults.length > 0) {
      vaultsCache.set('default', snap);
    }
  }

  let positions = Array.isArray(opts.positions) ? opts.positions : [];
  let cleanAddress: string | null = null;
  if (opts.address && opts.address.trim()) {
    cleanAddress = opts.address.trim();
    if (positions.length === 0) {
      try {
        const mon = await fetchSolanaPositionMonitor({
          address: cleanAddress,
          refresh: Boolean(opts.refresh),
          timeoutMs: Math.min(timeoutMs, 3_500),
          fetchFn: opts.fetchFn,
          skipCache: opts.skipCache,
        });
        cleanAddress = mon.address;
        positions = mon.positions;
      } catch {
        // Non-fatal: still return full live vaults catalog
      }
    }
  }

  const visible=opts.includePartialRatesForAnalysis ? snap.vaults :
    snap.vaults.filter(v=>v.provider!=='turgalium' || v.strategyKey);
  const { vaults, userTotalVaultUsd } = attachUserPositions(visible, positions);
  const programs=await status;
  const statusLabel=programs?.active ? 'Verified on Solana mainnet' :
    opts.verifyPrograms ? 'Mainnet programs unverified' : TURGALIUM_VAULT_DEPLOYMENT_STATUS.statusLabel;
  for (const v of vaults) if (v.provider==='turgalium') {
    v.contractStatus={...v.contractStatus,deployed:!!programs?.active,label:statusLabel};
  }

  const turgaliumVaultsCount = vaults.filter((v) => v.provider === 'turgalium').length;
  const jupiterVaultsCount = vaults.filter((v) => v.provider === 'jupiter_earn').length;
  const kaminoVaultsCount = vaults.filter((v) => v.provider === 'kamino_vault').length;
  const totalTrackedTvlUsd = vaults.reduce((s, v) => s + (v.tvlUsd ?? 0), 0);
  const topByApy = [...vaults].sort((a, b) => b.apyPct - a.apyPct)[0] ?? null;

  return {
    vaultsVersion: SOLANA_VAULTS_VERSION,
    protocolFeeBps: PROTOCOL_FEE_BPS as 0,
    fetchedAt: new Date(snap.fetchedAtMs).toISOString(),
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
    cacheHit,
    address: cleanAddress,
    degradedSources: snap.degradedSources,
    summary: {
      totalVaultsCount: vaults.length,
      turgaliumVaultsCount,
      jupiterVaultsCount,
      kaminoVaultsCount,
      totalTrackedTvlUsd,
      topVaultApyPct: topByApy?.apyPct ?? null,
      topVaultAprPct: topByApy?.aprPct ?? null,
      userTotalVaultUsd,
      turgaliumFeeAdvantageLabel: '0% Turgalium fee vs 10–15% curator fee',
    },
    contracts: {
      solanaProgramId: STRATEGY_PROGRAMS.mainnet.vault.toBase58(),
      evmContractName: TURGALIUM_VAULT_DEPLOYMENT_STATUS.evmContractName,
      deployed: !!programs?.active,
      statusLabel,
      performanceFeeBps: VAULT_PERFORMANCE_FEE_BPS,
      managementFeeBps: VAULT_MANAGEMENT_FEE_BPS,
    },
    vaults,
  };
}
