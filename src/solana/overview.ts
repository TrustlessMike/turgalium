import { solanaAddressToBytes32 } from '../bridge/cctp.js';
import { PROTOCOL_FEE_BPS } from '../scanner/chains.js';
import {
  fetchSolanaWalletBalances,
  type SolanaWalletBalance,
} from '../scanner/discovery.js';
import {
  fetchSolanaPositionMonitor,
  toPositionMonitorOverviewPayload,
  type FetchSolanaPositionMonitorOptions,
  type SolanaPositionMonitorOverviewPayload,
  type SolanaPositionMonitorResult,
} from './position-monitor.js';
import {
  scanSolanaSplDust,
  type SolanaSplDustScanResult,
} from './spl-dust.js';
import {
  fetchSolanaYieldStrategiesWithLiveApy,
  type SolanaYieldStrategyWithApy,
} from './yield-park.js';

export interface SolanaOverviewParams {
  address: string;
  dustMaxUsd?: number;
  dustOutputAsset?: 'USDC' | 'SOL';
  refresh?: boolean;
  timeoutMs?: number;
  includePositionMonitor?: boolean;
  fetchBalancesFn?: (address: string) => Promise<SolanaWalletBalance>;
  scanDustFn?: (
    address: string,
    opts?: { maxDustUsd?: number; timeoutMs?: number }
  ) => Promise<SolanaSplDustScanResult>;
  fetchYieldStrategiesFn?: (opts?: {
    timeoutMs?: number;
    fetchLiveApy?: boolean;
  }) => Promise<SolanaYieldStrategyWithApy[]>;
  fetchPositionMonitorFn?: (
    opts: FetchSolanaPositionMonitorOptions
  ) => Promise<SolanaPositionMonitorResult>;
}

export interface SolanaOverviewResult {
  address: string;
  durationMs: number;
  dustOutputAsset: 'USDC' | 'SOL';
  balances: SolanaWalletBalance | null;
  dust: SolanaSplDustScanResult | null;
  yieldStrategies: SolanaYieldStrategyWithApy[];
  rpcUnavailable: boolean;
  positionMonitor: SolanaPositionMonitorOverviewPayload | null;
}

function buildFallbackOverviewPositionSummary(
  balances: SolanaWalletBalance | null,
  dust: SolanaSplDustScanResult | null,
  rpcUnavailable: boolean
): SolanaPositionMonitorOverviewPayload {
  const solBalance = balances?.solBalance ?? 0;
  const usdcBalance = balances?.usdcBalance ?? 0;
  const solPriceUsd = dust && dust.solPriceSource !== 'fallback' ? dust.solPriceUsd : null;
  const solUsd = solPriceUsd !== null ? Math.round(solBalance * solPriceUsd * 100) / 100 : 0;
  const liquidUsd = Math.round((solUsd + usdcBalance) * 100) / 100;
  const dustUsd = dust?.totalDustUsd ?? 0;
  const totalUsd = Math.round((liquidUsd + dustUsd) * 100) / 100;
  const reclaimableRentLamports = dust?.reclaimableRentLamports ?? 0;
  const reclaimableRentSol = dust?.reclaimableRentSol ?? 0;
  const reclaimableRentUsd =
    solPriceUsd !== null ? Math.round(reclaimableRentSol * solPriceUsd * 100) / 100 : null;

  return {
    fetchedAt: balances?.checkedAt ?? new Date().toISOString(),
    slot: balances?.slot ?? null,
    rpcEndpointRedacted: null,
    cacheHit: false,
    isLiveOnChain: !rpcUnavailable && Boolean(balances || dust),
    degradedSources: rpcUnavailable ? ['solana_rpc'] : [],
    protocolFeeBps: PROTOCOL_FEE_BPS,
    summary: {
      totalUsd,
      liquidUsd,
      stakedYieldUsd: 0,
      defiUsd: 0,
      yieldingUsd: 0,
      dustUsd,
      totalDebtUsd: 0,
      solBalance,
      usdcBalance,
      hasUsdcAta: balances?.hasUsdcAta ?? false,
      solPriceUsd,
      reclaimableRentLamports,
      reclaimableRentSol,
      reclaimableRentUsd,
      emptyTokenAccountsCount: dust?.skippedZeroBalanceCount ?? 0,
      dustTokenAccountsCount: dust?.dustCount ?? 0,
      totalPositionsCount: (solBalance > 0 ? 1 : 0) + (usdcBalance > 0 ? 1 : 0) + (dust?.dustCount ?? 0),
      yieldingPositionsCount: 0,
      weightedAvgApyPct: null,
      projectedDailyYieldUsd: 0,
      projectedMonthlyYieldUsd: 0,
      projectedAnnualYieldUsd: 0,
    },
    topPositions: [],
    recommendedActions: [],
  };
}

/**
 * Fetches Solana wallet balances (SOL + USDC + ATA status), SPL dust scan,
 * live principal-safe yield strategies/APY summary, and a lightweight live
 * Position Monitor summary in parallel in a single server call.
 */
export async function fetchSolanaOverview(
  params: SolanaOverviewParams
): Promise<SolanaOverviewResult> {
  const startedAt = performance.now();
  const cleanAddr = typeof params.address === 'string' ? params.address.trim() : '';
  if (!cleanAddr) {
    throw new Error('address must be a non-empty Solana base58 public key.');
  }
  try {
    solanaAddressToBytes32(cleanAddr);
  } catch (err) {
    throw new Error(
      `Invalid Solana address: ${err instanceof Error ? err.message : 'expected base58 public key'}.`
    );
  }

  const dustOutputAsset: 'USDC' | 'SOL' =
    typeof params.dustOutputAsset === 'string' && params.dustOutputAsset.trim().toUpperCase() === 'SOL'
      ? 'SOL'
      : 'USDC';

  if (params.dustMaxUsd !== undefined) {
    if (
      typeof params.dustMaxUsd !== 'number' ||
      !Number.isFinite(params.dustMaxUsd) ||
      params.dustMaxUsd <= 0 ||
      params.dustMaxUsd > 10_000
    ) {
      throw new Error('dustMaxUsd must be a finite number between 0 and 10000.');
    }
  }

  const fetchBalancesFn = params.fetchBalancesFn ?? fetchSolanaWalletBalances;
  const scanDustFn = params.scanDustFn ?? scanSolanaSplDust;
  const fetchYieldStrategiesFn =
    params.fetchYieldStrategiesFn ?? fetchSolanaYieldStrategiesWithLiveApy;

  const hasCustomBalanceOrDustMock = Boolean(params.fetchBalancesFn || params.scanDustFn);
  const shouldFetchLiveMonitor =
    params.includePositionMonitor !== false &&
    (Boolean(params.fetchPositionMonitorFn) || !hasCustomBalanceOrDustMock);
  const fetchMonitorFn = params.fetchPositionMonitorFn ?? fetchSolanaPositionMonitor;

  let balancesError = false;
  let dustError = false;

  const [balances, dust, yieldStrategies, fullMonitor] = await Promise.all([
    fetchBalancesFn(cleanAddr).catch(() => {
      balancesError = true;
      return null;
    }),
    scanDustFn(cleanAddr, {
      maxDustUsd: params.dustMaxUsd,
      timeoutMs: params.timeoutMs,
    }).catch(() => {
      dustError = true;
      return null;
    }),
    fetchYieldStrategiesFn({
      timeoutMs: params.timeoutMs ?? 2_500,
      fetchLiveApy: true,
    }),
    shouldFetchLiveMonitor
      ? fetchMonitorFn({
          address: cleanAddr,
          dustMaxUsd:
            params.dustMaxUsd !== undefined ? Math.min(params.dustMaxUsd, 5_000) : undefined,
          refresh: params.refresh,
          timeoutMs: params.timeoutMs,
        }).catch(() => null)
      : Promise.resolve(null),
  ]);

  const rpcUnavailable = balancesError || dustError;
  const positionMonitor: SolanaPositionMonitorOverviewPayload | null =
    params.includePositionMonitor === false
      ? null
      : fullMonitor
      ? toPositionMonitorOverviewPayload(fullMonitor)
      : buildFallbackOverviewPositionSummary(balances, dust, rpcUnavailable);

  const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
  return {
    address: balances?.address ?? dust?.ownerAddress ?? cleanAddr,
    durationMs,
    dustOutputAsset,
    balances,
    dust,
    yieldStrategies,
    rpcUnavailable,
    positionMonitor,
  };
}
