import { KAMINO_MAIN_USDC } from './kamino-market.js';
import { VersionedTransaction } from '@solana/web3.js';
import { solanaAddressToBytes32 } from '../bridge/cctp.js';
import { PROTOCOL_FEE_BPS } from '../scanner/chains.js';

import {
  SOLANA_USDC_MINT, SOLANA_WSOL_MINT, SOLANA_JUPSOL_MINT, SOLANA_JITOSOL_MINT, SOLANA_MSOL_MINT, SOLANA_INF_MINT, SOLANA_HYLOSOL_MINT, SOLANA_JLP_MINT, SOLANA_JUPITER_LEND_JLUSDC_MINT
} from './strategy-policy.js';
export {
  SOLANA_USDC_MINT, SOLANA_WSOL_MINT, SOLANA_JUPSOL_MINT, SOLANA_JITOSOL_MINT, SOLANA_MSOL_MINT, SOLANA_INF_MINT, SOLANA_HYLOSOL_MINT, SOLANA_JLP_MINT, SOLANA_JUPITER_LEND_JLUSDC_MINT
} from './strategy-policy.js';

export const JUPITER_SWAP_LITE_BASE = 'https://lite-api.jup.ag/swap/v1';
export const JUPITER_SWAP_PRO_BASE = 'https://api.jup.ag/swap/v1';
export const JUPITER_LEND_EARN_TOKENS_URL = 'https://lite-api.jup.ag/lend/v1/earn/tokens';
export const JUPITER_PERPS_INFO_URL = 'https://perps-api.jup.ag/v1/jlp-info';
export const KAMINO_MAIN_MARKET_RESERVES_URL =
  'https://api.kamino.finance/kamino-market/7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF/reserves/metrics';

export const MIN_PRESERVE_PCT = 50;
export const DEFAULT_PRESERVE_PCT = 100;
export const MAX_PRESERVE_PCT = 100;
export const MAX_TOTAL_USDC_AMOUNT = 100_000_000;
export const MAX_TOTAL_SOL_AMOUNT = 1_000_000;
export const DEFAULT_SLIPPAGE_BPS = 50;
export const MAX_SLIPPAGE_BPS = 500;
export const MAX_JUPITER_PRICE_IMPACT_PCT = 5;
export const DEFAULT_YIELD_PARK_TIMEOUT_MS = 4_500;

export type YieldParkCompoundingModel = 'continuous' | 'daily' | 'epoch' | 'weekly' | 'simple';
export type SolanaSourceAsset = 'USDC' | 'SOL';

export type SolanaYieldStrategyId =
  | 'jupsol'
  | 'jitosol'
  | 'msol'
  | 'inf'
  | 'hylosol'
  | 'jlp'
  | 'jupiter_lend_usdc'
  | 'kamino_usdc';

export type CoreYieldParkStrategyId = 'jupsol' | 'jupiter_lend_usdc' | 'kamino_usdc';

export interface SolanaYieldStrategyMeta {
  id: SolanaYieldStrategyId;
  name: string;
  protocol: string;
  symbol: string;
  outputMint: string | null;
  outputDecimals: number;
  assetClass: 'liquid_staked_sol' | 'usdc_savings' | 'perps_lp';
  executionMode: 'jupiter_swap_v0' | 'strategy_review';
  compoundingModel?: YieldParkCompoundingModel;
  compoundingPeriodsPerYear?: number;
  supportedSourceAssets?: SolanaSourceAsset[];
  baselineApyPct: number;
  apyRangePct: [number, number];
  riskTier: 'low' | 'moderate' | 'elevated';
  preservesUsdPeg: boolean;
  description: string;
  appUrl: string;
}

export interface SolanaYieldStrategyWithApy extends SolanaYieldStrategyMeta {
  estimatedAprPct?: number;
  estimatedApyPct: number;
  apySource: 'live' | 'baseline_estimate';
}

function round2Local(v: number): number {
  return Math.round(v * 100) / 100;
}

function aprToApyLocal(aprPct: number, model: YieldParkCompoundingModel): number {
  if (!Number.isFinite(aprPct) || aprPct <= 0) return 0;
  const r = aprPct / 100;
  const apy =
    model === 'continuous'
      ? Math.exp(r) - 1
      : model === 'daily'
      ? Math.pow(1 + r / 365, 365) - 1
      : model === 'epoch'
      ? Math.pow(1 + r / 146, 146) - 1
      : model === 'weekly'
      ? Math.pow(1 + r / 52, 52) - 1
      : r;
  return round2Local(apy * 100);
}

function apyToAprLocal(apyPct: number, model: YieldParkCompoundingModel): number {
  if (!Number.isFinite(apyPct) || apyPct <= 0) return 0;
  const y = apyPct / 100;
  const apr =
    model === 'continuous'
      ? Math.log(1 + y)
      : model === 'daily'
      ? 365 * (Math.pow(1 + y, 1 / 365) - 1)
      : model === 'epoch'
      ? 146 * (Math.pow(1 + y, 1 / 146) - 1)
      : model === 'weekly'
      ? 52 * (Math.pow(1 + y, 1 / 52) - 1)
      : y;
  return round2Local(apr * 100);
}

export const SOLANA_ALL_STRATEGIES: Readonly<Record<SolanaYieldStrategyId, SolanaYieldStrategyMeta>> =
  Object.freeze({
    jupsol: {
      id: 'jupsol',
      name: 'Jupiter Staked SOL (JupSOL)',
      protocol: 'Jupiter / Sanctum LST',
      symbol: 'JupSOL',
      outputMint: SOLANA_JUPSOL_MINT,
      outputDecimals: 9,
      assetClass: 'liquid_staked_sol',
      executionMode: 'jupiter_swap_v0',
      compoundingModel: 'epoch',
      compoundingPeriodsPerYear: 146,
      supportedSourceAssets: ['USDC', 'SOL'],
      baselineApyPct: 6.5,
      apyRangePct: [5.5, 8.2],
      riskTier: 'moderate',
      preservesUsdPeg: false,
      description:
        'Convert USDC or SOL directly into JupSOL via Jupiter Swap V0 for native Solana staking + MEV yield compounding every ~2.5-day epoch.',
      appUrl: 'https://jup.ag/swap/SOL-JupSOL',
    },
    jitosol: {
      id: 'jitosol',
      name: 'Jito Staked SOL (JitoSOL)',
      protocol: 'Jito Staking',
      symbol: 'JitoSOL',
      outputMint: SOLANA_JITOSOL_MINT,
      outputDecimals: 9,
      assetClass: 'liquid_staked_sol',
      executionMode: 'jupiter_swap_v0',
      compoundingModel: 'epoch',
      compoundingPeriodsPerYear: 146,
      supportedSourceAssets: ['USDC', 'SOL'],
      baselineApyPct: 6.1,
      apyRangePct: [5.0, 8.0],
      riskTier: 'moderate',
      preservesUsdPeg: false,
      description:
        'Swap USDC or SOL into JitoSOL via Jupiter Swap V0 to capture native SOL staking plus Jito MEV rewards across Solana epochs.',
      appUrl: 'https://www.jito.network/staking/',
    },
    msol: {
      id: 'msol',
      name: 'Marinade Staked SOL (mSOL)',
      protocol: 'Marinade',
      symbol: 'mSOL',
      outputMint: SOLANA_MSOL_MINT,
      outputDecimals: 9,
      assetClass: 'liquid_staked_sol',
      executionMode: 'jupiter_swap_v0',
      compoundingModel: 'epoch',
      compoundingPeriodsPerYear: 146,
      supportedSourceAssets: ['USDC', 'SOL'],
      baselineApyPct: 6.0,
      apyRangePct: [5.0, 7.5],
      riskTier: 'moderate',
      preservesUsdPeg: false,
      description:
        'Swap USDC or SOL into mSOL via Jupiter Swap V0 for decentralized validator-delegated Solana staking yield.',
      appUrl: 'https://marinade.finance/app/',
    },
    inf: {
      id: 'inf',
      name: 'Sanctum Infinity (INF)',
      protocol: 'Sanctum Infinity',
      symbol: 'INF',
      outputMint: SOLANA_INF_MINT,
      outputDecimals: 9,
      assetClass: 'liquid_staked_sol',
      executionMode: 'jupiter_swap_v0',
      compoundingModel: 'epoch',
      compoundingPeriodsPerYear: 146,
      supportedSourceAssets: ['USDC', 'SOL'],
      baselineApyPct: 6.5,
      apyRangePct: [5.5, 8.5],
      riskTier: 'moderate',
      preservesUsdPeg: false,
      description:
        'Swap USDC or SOL into Sanctum INF via Jupiter Swap V0 for diversified multi-LST basket yield plus swap fee accrual.',
      appUrl: 'https://app.sanctum.so/infinity',
    },
    hylosol: {
      id: 'hylosol',
      name: 'Hylo Staked SOL (hyloSOL)',
      protocol: 'Hylo',
      symbol: 'hyloSOL',
      outputMint: SOLANA_HYLOSOL_MINT,
      outputDecimals: 9,
      assetClass: 'liquid_staked_sol',
      executionMode: 'jupiter_swap_v0',
      compoundingModel: 'epoch',
      compoundingPeriodsPerYear: 146,
      supportedSourceAssets: ['USDC', 'SOL'],
      baselineApyPct: 5.8,
      apyRangePct: [5.0, 7.8],
      riskTier: 'moderate',
      preservesUsdPeg: false,
      description:
        'Swap USDC or SOL into Hylo hyloSOL via Jupiter Swap V0 for zero-fee liquid SOL staking yield.',
      appUrl: 'https://hylo.so/',
    },
    jlp: {
      id: 'jlp',
      name: 'Jupiter Perps LP (JLP)',
      protocol: 'Jupiter Perps',
      symbol: 'JLP',
      outputMint: SOLANA_JLP_MINT,
      outputDecimals: 6,
      assetClass: 'perps_lp',
      executionMode: 'jupiter_swap_v0',
      compoundingModel: 'daily',
      compoundingPeriodsPerYear: 365,
      supportedSourceAssets: ['USDC', 'SOL'],
      baselineApyPct: 22.0,
      apyRangePct: [10.0, 45.0],
      riskTier: 'moderate',
      preservesUsdPeg: false,
      description:
        'Swap USDC or SOL into Jupiter Perps JLP via Jupiter Swap V0 to earn SOL/ETH/BTC/USDC perp trading & borrow fee yield (compounded daily).',
      appUrl: 'https://jup.ag/perps-earn',
    },
    jupiter_lend_usdc: {
      id: 'jupiter_lend_usdc',
      name: 'Jupiter Lend USDC (jlUSDC)',
      protocol: 'Jupiter Lend',
      symbol: 'jlUSDC',
      outputMint: SOLANA_JUPITER_LEND_JLUSDC_MINT,
      outputDecimals: 6,
      assetClass: 'usdc_savings',
      executionMode: 'strategy_review',
      compoundingModel: 'continuous',
      compoundingPeriodsPerYear: 0,
      supportedSourceAssets: ['USDC'],
      baselineApyPct: 5.5,
      apyRangePct: [3.0, 9.5],
      riskTier: 'low',
      preservesUsdPeg: true,
      description:
        'Park preserved USDC in Jupiter Lend Earn (jlUSDC) to earn USD-denominated lending yield while keeping principal USD-pegged.',
      appUrl: 'https://jup.ag/lend/earn',
    },
    kamino_usdc: {
      id: 'kamino_usdc',
      name: 'Kamino USDC Lending',
      protocol: 'Kamino Finance',
      symbol: 'Kamino USDC cTokens',
      outputMint: KAMINO_MAIN_USDC.collateral,
      outputDecimals: 6,
      assetClass: 'usdc_savings',
      executionMode: 'strategy_review',
      compoundingModel: 'continuous',
      compoundingPeriodsPerYear: 0,
      supportedSourceAssets: ['USDC'],
      baselineApyPct: 5.0,
      apyRangePct: [2.5, 8.8],
      riskTier: 'low',
      preservesUsdPeg: true,
      description:
        'Lend USDC in Kamino Main Market and receive cTokens. Withdrawals depend on reserve liquidity.',
      appUrl: 'https://app.kamino.finance/lending',
    },
  });

export const SOLANA_YIELD_STRATEGIES: Readonly<Record<SolanaYieldStrategyId, SolanaYieldStrategyMeta>> =
  SOLANA_ALL_STRATEGIES;

const CORE_POST_ARRIVAL_STRATEGY_IDS: ReadonlyArray<CoreYieldParkStrategyId> = [
  'jupsol',
  'jupiter_lend_usdc',
  'kamino_usdc',
];

export interface YieldPreservationSplit {
  totalUsdcAmount: number;
  totalUsdcRaw: string;
  preservePct: number;
  liquidReservePct: number;
  yieldUsdc: number;
  yieldUsdcRaw: string;
  liquidReserveUsdc: number;
  liquidReserveRaw: string;
}

export interface JupiterSwapQuoteSummary {
  apiBaseUrl: string;
  inputMint: string;
  outputMint: string;
  inAmountRaw: string;
  outAmountRaw: string;
  otherAmountThresholdRaw: string;
  estimatedOutputUi: number;
  minOutputUi: number;
  slippageBps: number;
  priceImpactPct: number;
  routeLabels: string[];
  rawQuoteResponse: Record<string, unknown>;
}

export interface YieldParkTransactionPayload {
  version: 0;
  feePayer: string;
  lastValidBlockHeight: number | null;
  prioritizationFeeLamports: number | null;
  serializedByteLength: number;
  swapTransactionBase64: string;
}

export interface BuildSolanaYieldParkParams {
  ownerAddress: string;
  totalUsdcAmount: number;
  preservePct?: number;
  strategy?: SolanaYieldStrategyId;
  sourceAsset?: SolanaSourceAsset;
  slippageBps?: number;
  buildTransaction?: boolean;
  priorityFeeMicroLamports?: number;
  fetchLiveApy?: boolean;
  jupiterApiKey?: string;
  timeoutMs?: number;
}

type LendingReview = Awaited<ReturnType<typeof import('./strategy-execution.js').prepareLendingDeposit>>;

async function lendingReview(owner:string, id:SolanaYieldStrategyId, amount:string, slippage:number, priority?:number) {
  if (id!=='jupiter_lend_usdc' && id!=='kamino_usdc') throw new Error('Unsupported lending strategy.');
  if (slippage!==50 || (priority!==undefined && priority!==5000)) {
    throw new Error('Lending reviews use fixed limits of 50 bps and 5000 micro-lamports per compute unit.');
  }
  const {prepareLendingDeposit}=await import('./strategy-execution.js');
  return prepareLendingDeposit(owner,id,amount);
}

export interface SolanaYieldParkPlan {
  executionMode?: SolanaYieldStrategyMeta['executionMode'];
  planVersion: 'turgalium-solana-yield-park-v1';
  protocolFeeBps: number;
  ownerAddress: string;
  sourceAsset: SolanaSourceAsset;
  strategy: SolanaYieldStrategyMeta;
  split: YieldPreservationSplit;
  apy: {
    estimatedAprPct: number;
    estimatedApyPct: number;
    compoundingModel: YieldParkCompoundingModel;
    compoundingPeriodsPerYear: number;
    source: 'live' | 'baseline_estimate';
    apyRangePct: [number, number];
  };
  projections: {
    projectedAnnualYieldUsd: number;
    projectedMonthlyYieldUsd: number;
    projectedDailyYieldUsd: number;
  };
  jupiterQuote: JupiterSwapQuoteSummary | null;
  transaction: YieldParkTransactionPayload | null;
  review?: LendingReview;
  warnings: string[];
}

export interface BuildSolanaStrategyExecuteParams {
  ownerAddress: string;
  strategyId: SolanaYieldStrategyId;
  sourceAsset?: SolanaSourceAsset;
  amountUi: number;
  slippageBps?: number;
  buildTransaction?: boolean;
  priorityFeeMicroLamports?: number;
  fetchLiveApy?: boolean;
  solPriceUsd?: number | null;
  jupiterApiKey?: string;
  timeoutMs?: number;
}

export interface SolanaStrategyExecuteResult {
  executeVersion: 'turgalium-solana-strategy-execute-v1';
  protocolFeeBps: number;
  ownerAddress: string;
  strategyId: SolanaYieldStrategyId;
  executionMode: 'jupiter_swap_v0' | 'strategy_review';
  oneClickExecutable: boolean;
  sourceAsset: SolanaSourceAsset;
  inputMint: string;
  outputMint: string | null;
  amountUi: number;
  amountRaw: string;
  strategy: {
    id: SolanaYieldStrategyId;
    name: string;
    protocol: string;
    symbol: string;
    riskTier: 'low' | 'moderate' | 'elevated';
    preservesUsdPeg: boolean;
    appUrl: string;
  };
  rates: {
    aprPct: number;
    apyPct: number;
    compoundingModel: YieldParkCompoundingModel;
    compoundingPeriodsPerYear: number;
    source: 'live' | 'baseline_estimate';
  };
  projections: {
    projectedAnnualYieldUsd: number | null;
    projectedMonthlyYieldUsd: number | null;
    projectedDailyYieldUsd: number | null;
  };
  quote: Omit<JupiterSwapQuoteSummary, 'rawQuoteResponse'> | null;
  transactionBase64: string | null;
  transaction: YieldParkTransactionPayload | null;
  review?: LendingReview;
  warnings: string[];
}

export function listSolanaYieldStrategies(): SolanaYieldStrategyMeta[] {
  return CORE_POST_ARRIVAL_STRATEGY_IDS.map((id) => SOLANA_ALL_STRATEGIES[id]);
}

export function listAllSolanaYieldStrategies(): SolanaYieldStrategyMeta[] {
  return Object.values(SOLANA_ALL_STRATEGIES);
}

/**
 * Computes exact integer micro-USDC preservation allocation so `yieldUsdcRaw + liquidReserveRaw === totalUsdcRaw`
 * with zero floating-point drift. Defaults to 100% allocation to yield (`50 <= preservePct <= 100`).
 */
export function calculateYieldPreservationSplit(
  totalUsdcAmount: number,
  preservePct = DEFAULT_PRESERVE_PCT
): YieldPreservationSplit {
  if (typeof totalUsdcAmount !== 'number' || !Number.isFinite(totalUsdcAmount) || totalUsdcAmount <= 0) {
    throw new Error('totalUsdcAmount must be a finite positive number.');
  }
  if (totalUsdcAmount > MAX_TOTAL_USDC_AMOUNT) {
    throw new Error(`totalUsdcAmount exceeds maximum allowed bound (${MAX_TOTAL_USDC_AMOUNT} USDC).`);
  }
  if (
    typeof preservePct !== 'number' ||
    !Number.isFinite(preservePct) ||
    preservePct < MIN_PRESERVE_PCT ||
    preservePct > MAX_PRESERVE_PCT
  ) {
    throw new Error(
      `preservePct must be a finite number between ${MIN_PRESERVE_PCT} and ${MAX_PRESERVE_PCT} (Preservation-First guard).`
    );
  }

  const totalRaw = BigInt(Math.round(totalUsdcAmount * 1_000_000));
  if (totalRaw <= 0n) {
    throw new Error('totalUsdcAmount is too small (must be at least 0.000001 USDC).');
  }

  // Basis-points precision for preservePct (e.g., 100 -> 10000 bps, 92.5 -> 9250 bps)
  const preserveBps = BigInt(Math.round(preservePct * 100));
  const yieldRaw = (totalRaw * preserveBps) / 10_000n;
  if (yieldRaw <= 0n) {
    throw new Error('Preserved yield allocation rounds to 0 micro-USDC; increase totalUsdcAmount.');
  }
  const reserveRaw = totalRaw - yieldRaw;

  const normalizedPreservePct = Number(preservePct.toFixed(2));
  const liquidReservePct = Number((100 - normalizedPreservePct).toFixed(2));

  return {
    totalUsdcAmount: Number((Number(totalRaw) / 1_000_000).toFixed(6)),
    totalUsdcRaw: totalRaw.toString(),
    preservePct: normalizedPreservePct,
    liquidReservePct,
    yieldUsdc: Number((Number(yieldRaw) / 1_000_000).toFixed(6)),
    yieldUsdcRaw: yieldRaw.toString(),
    liquidReserveUsdc: Number((Number(reserveRaw) / 1_000_000).toFixed(6)),
    liquidReserveRaw: reserveRaw.toString(),
  };
}

function getJupiterSwapEndpoint(explicitApiKey?: string): {
  baseUrl: string;
  headers: Record<string, string>;
} {
  const apiKey = (explicitApiKey ?? process.env.JUPITER_API_KEY)?.trim();
  if (apiKey) {
    return {
      baseUrl: JUPITER_SWAP_PRO_BASE,
      headers: {
        Accept: 'application/json',
        'x-api-key': apiKey,
      },
    };
  }
  return {
    baseUrl: JUPITER_SWAP_LITE_BASE,
    headers: {
      Accept: 'application/json',
    },
  };
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; data: T | null; errorText?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      let errorText = `HTTP ${res.status}`;
      try {
        const body = await res.text();
        if (body) errorText = `HTTP ${res.status}: ${body.slice(0, 200)}`;
      } catch {
        // ignore
      }
      return { ok: false, status: res.status, data: null, errorText };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      status: 0,
      data: null,
      errorText: err instanceof Error ? err.message : String(err),
    };
  }
}

const SANCTUM_LST_MINT_BY_STRATEGY: Readonly<Partial<Record<SolanaYieldStrategyId, string>>> = {
  jupsol: SOLANA_JUPSOL_MINT,
  jitosol: SOLANA_JITOSOL_MINT,
  msol: SOLANA_MSOL_MINT,
  inf: SOLANA_INF_MINT,
  hylosol: SOLANA_HYLOSOL_MINT,
};

const inFlightLiveRate = new Map<
  SolanaYieldStrategyId,
  Promise<{ aprPct: number; apyPct: number } | null>
>();

export async function fetchLiveStrategyRate(
  strategyId: SolanaYieldStrategyId,
  timeoutMs: number
): Promise<{ aprPct: number; apyPct: number } | null> {
  const existing = inFlightLiveRate.get(strategyId);
  if (existing) return existing;

  const task = (async (): Promise<{ aprPct: number; apyPct: number } | null> => {
    const lstMint = SANCTUM_LST_MINT_BY_STRATEGY[strategyId];
    if (lstMint) {
      const url = `https://extra-api.sanctum.so/v1/apy/inception?lst=${encodeURIComponent(lstMint)}`;
      const res = await fetchJsonWithTimeout<{ apys?: Record<string, number> }>(
        url,
        { method: 'GET', headers: { Accept: 'application/json' } },
        Math.min(timeoutMs, 2_500)
      );
      if (!res.ok || !res.data?.apys || typeof res.data.apys !== 'object') return null;
      const rawApy = Number(res.data.apys[lstMint] ?? NaN);
      if (Number.isFinite(rawApy) && rawApy > 0) {
        const pct = rawApy < 1 ? rawApy * 100 : rawApy;
        if (pct > 0 && pct <= 250) {
          const apyPct = round2Local(pct);
          return { aprPct: apyToAprLocal(apyPct, 'epoch'), apyPct };
        }
      }
      return null;
    }

    if (strategyId === 'jlp') {
      const res = await fetchJsonWithTimeout<Record<string, unknown>>(
        JUPITER_PERPS_INFO_URL,
        { method: 'GET', headers: { Accept: 'application/json' } },
        Math.min(timeoutMs, 2_500)
      );
      if (!res.ok || !res.data || typeof res.data !== 'object') return null;
      const rawApr = Number(res.data.jlpAprPct ?? NaN);
      const rawApy = Number(res.data.jlpApyPct ?? NaN);
      let aprPct = Number.isFinite(rawApr) && rawApr > 0 && rawApr <= 250 ? round2Local(rawApr) : null;
      let apyPct = Number.isFinite(rawApy) && rawApy > 0 && rawApy <= 250 ? round2Local(rawApy) : null;
      if (apyPct !== null && aprPct === null) aprPct = apyToAprLocal(apyPct, 'daily');
      if (aprPct !== null && apyPct === null) apyPct = aprToApyLocal(aprPct, 'daily');
      if (aprPct !== null && apyPct !== null && apyPct <= 250) {
        return { aprPct, apyPct };
      }
      return null;
    }

    if (strategyId === 'jupiter_lend_usdc') {
      const res = await fetchJsonWithTimeout<Array<Record<string, unknown>>>(
        JUPITER_LEND_EARN_TOKENS_URL,
        { method: 'GET', headers: { Accept: 'application/json' } },
        Math.min(timeoutMs, 2_500)
      );
      if (!res.ok || !Array.isArray(res.data)) return null;
      for (const item of res.data) {
        const assetObj = item?.asset as Record<string, unknown> | undefined;
        const underlyingAddress = String(assetObj?.address ?? item?.assetAddress ?? '');
        if (underlyingAddress === SOLANA_USDC_MINT && item?.address === SOLANA_JUPITER_LEND_JLUSDC_MINT) {
          // Jupiter Lend `totalRate`/`supplyRate` is continuous APR in bps -> convert to exact APY!
          const rawField = item?.totalRate ?? item?.supplyRate ?? item?.apy;
          const rawRate = Number(rawField ?? NaN);
          if (Number.isFinite(rawRate) && rawRate > 0) {
            const isBpsStr = typeof rawField === 'string' && /^\d+$/.test(rawField.trim());
            const pct = isBpsStr
              ? rawRate / 100
              : rawRate > 100
              ? rawRate / 100
              : rawRate < 1
              ? rawRate * 100
              : rawRate;
            if (pct > 0 && pct <= 250) {
              if (item?.totalRate !== undefined || item?.supplyRate !== undefined) {
                const aprPct = round2Local(pct);
                const apyPct = aprToApyLocal(aprPct, 'continuous');
                if (apyPct <= 250) return { aprPct, apyPct };
              } else {
                const apyPct = round2Local(pct);
                return { aprPct: apyToAprLocal(apyPct, 'continuous'), apyPct };
              }
            }
          }
        }
      }
      return null;
    }

    const res = await fetchJsonWithTimeout<Array<Record<string, unknown>>>(
      KAMINO_MAIN_MARKET_RESERVES_URL,
      { method: 'GET', headers: { Accept: 'application/json' } },
      Math.min(timeoutMs, 2_500)
    );
    if (!res.ok || !Array.isArray(res.data)) return null;
    const usdcCandidates = res.data.filter(reserve =>
      reserve?.liquidityTokenMint === SOLANA_USDC_MINT && reserve?.reserve === KAMINO_MAIN_USDC.reserve);
    for (const reserve of usdcCandidates) {
      const rawApy = Number(reserve?.supplyApy ?? reserve?.apy ?? NaN);
      if (Number.isFinite(rawApy) && rawApy > 0) {
        const pct = rawApy < 1 ? rawApy * 100 : rawApy;
        if (pct > 0 && pct <= 250) {
          const apyPct = round2Local(pct);
          return { aprPct: apyToAprLocal(apyPct, 'continuous'), apyPct };
        }
      }
    }
    return null;
  })().finally(() => {
    inFlightLiveRate.delete(strategyId);
  });

  inFlightLiveRate.set(strategyId, task);
  return task;
}

export async function fetchLiveSavingsApy(
  strategyId: SolanaYieldStrategyId,
  timeoutMs: number
): Promise<number | null> {
  const rate = await fetchLiveStrategyRate(strategyId, timeoutMs);
  return rate ? rate.apyPct : null;
}

/**
 * Returns core Solana yield strategies enriched with live APR & APY lookups
 * fetched in parallel (with graceful fallback to baseline estimates).
 */
export async function fetchSolanaYieldStrategiesWithLiveApy(opts?: {
  timeoutMs?: number;
  fetchLiveApy?: boolean;
  includeAll?: boolean;
}): Promise<SolanaYieldStrategyWithApy[]> {
  const timeoutMs = opts?.timeoutMs ?? 2_500;
  const fetchLive = opts?.fetchLiveApy !== false;
  const strategies = opts?.includeAll
    ? listAllSolanaYieldStrategies()
    : listSolanaYieldStrategies();

  const liveRates = fetchLive
    ? await Promise.all(
        strategies.map((meta) => fetchLiveStrategyRate(meta.id, timeoutMs).catch(() => null))
      )
    : strategies.map(() => null);

  return strategies.map((meta, idx) => {
    const live = liveRates[idx];
    if (live !== null) {
      return {
        ...meta,
        estimatedAprPct: live.aprPct,
        estimatedApyPct: live.apyPct,
        apySource: 'live' as const,
      };
    }
    const model = meta.compoundingModel ?? 'continuous';
    return {
      ...meta,
      estimatedAprPct: apyToAprLocal(meta.baselineApyPct, model),
      estimatedApyPct: meta.baselineApyPct,
      apySource: 'baseline_estimate' as const,
    };
  });
}

async function quoteAndBuildJupiterV0Swap(params: {
  ownerClean: string;
  inputMint: string;
  outputMint: string;
  outputDecimals: number;
  inAmountRaw: string;
  slippageBps: number;
  buildTransaction: boolean;
  priorityFeeMicroLamports?: number;
  jupiterApiKey?: string;
  timeoutMs: number;
  pairLabel: string;
}): Promise<{
  jupiterQuote: JupiterSwapQuoteSummary;
  transaction: YieldParkTransactionPayload | null;
}> {
  const { baseUrl, headers } = getJupiterSwapEndpoint(params.jupiterApiKey);
  const quoteUrl =
    `${baseUrl}/quote?inputMint=${params.inputMint}` +
    `&outputMint=${params.outputMint}` +
    `&amount=${params.inAmountRaw}` +
    `&slippageBps=${params.slippageBps}` +
    `&restrictIntermediateTokens=true`;

  const quoteRes = await fetchJsonWithTimeout<Record<string, unknown>>(
    quoteUrl,
    { method: 'GET', headers },
    params.timeoutMs
  );

  if (!quoteRes.ok || !quoteRes.data) {
    throw new Error(
      `Jupiter Swap quote failed for ${params.pairLabel} (${quoteRes.errorText ?? 'unknown error'}).`
    );
  }

  const q = quoteRes.data;
  const quotedInputMint = typeof q.inputMint === 'string' ? q.inputMint.trim() : '';
  const quotedOutputMint = typeof q.outputMint === 'string' ? q.outputMint.trim() : '';
  const quotedInAmount = typeof q.inAmount === 'string' ? q.inAmount.trim() : '';
  if (quotedInputMint !== params.inputMint) {
    throw new Error(
      `Jupiter Swap quote inputMint mismatch: got "${quotedInputMint || 'missing'}", expected ${params.inputMint}.`
    );
  }
  if (quotedOutputMint !== params.outputMint) {
    throw new Error(
      `Jupiter Swap quote outputMint mismatch: got "${quotedOutputMint || 'missing'}", expected ${params.outputMint}.`
    );
  }
  if (!/^\d+$/.test(quotedInAmount) || quotedInAmount !== params.inAmountRaw) {
    throw new Error(
      `Jupiter Swap quote inAmount mismatch: got "${quotedInAmount || 'missing'}", expected ${params.inAmountRaw}.`
    );
  }

  const outAmountRaw = typeof q.outAmount === 'string' ? q.outAmount.trim() : '';
  const otherAmountThresholdRaw =
    q.otherAmountThreshold === undefined
      ? outAmountRaw
      : typeof q.otherAmountThreshold === 'string'
      ? q.otherAmountThreshold.trim()
      : '';
  if (!/^\d+$/.test(outAmountRaw) || BigInt(outAmountRaw) <= 0n) {
    throw new Error('Jupiter Swap quote returned invalid or zero outAmount.');
  }
  if (!/^\d+$/.test(otherAmountThresholdRaw) || BigInt(otherAmountThresholdRaw) <= 0n) {
    throw new Error('Jupiter Swap quote returned invalid or zero otherAmountThreshold.');
  }

  const rawPriceImpact = Number(q.priceImpactPct ?? 0);
  if (!Number.isFinite(rawPriceImpact) || rawPriceImpact < 0) {
    throw new Error('Jupiter Swap quote returned invalid priceImpactPct.');
  }
  const priceImpactPct = Number((rawPriceImpact * 100).toFixed(4));
  if (priceImpactPct > MAX_JUPITER_PRICE_IMPACT_PCT) {
    throw new Error(
      `Jupiter Swap quote price impact (${priceImpactPct}%) exceeds maximum safe limit (${MAX_JUPITER_PRICE_IMPACT_PCT}%).`
    );
  }

  const routePlan = Array.isArray(q.routePlan) ? q.routePlan : [];
  const routeLabels = routePlan
    .map((hop) => {
      const swapInfo = (hop as Record<string, unknown>)?.swapInfo as
        | Record<string, unknown>
        | undefined;
      return typeof swapInfo?.label === 'string' ? swapInfo.label : null;
    })
    .filter((label): label is string => Boolean(label));

  const outDivisor = Math.pow(10, params.outputDecimals);
  const jupiterQuote: JupiterSwapQuoteSummary = {
    apiBaseUrl: baseUrl,
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    inAmountRaw: params.inAmountRaw,
    outAmountRaw,
    otherAmountThresholdRaw,
    estimatedOutputUi: Number((Number(outAmountRaw) / outDivisor).toFixed(6)),
    minOutputUi: Number((Number(otherAmountThresholdRaw) / outDivisor).toFixed(6)),
    slippageBps: params.slippageBps,
    priceImpactPct,
    routeLabels,
    rawQuoteResponse: q,
  };

  let transaction: YieldParkTransactionPayload | null = null;
  if (params.buildTransaction) {
    const swapBody: Record<string, unknown> = {
      quoteResponse: q,
      userPublicKey: params.ownerClean,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      asLegacyTransaction: false,
    };
    if (params.priorityFeeMicroLamports !== undefined) {
      swapBody.computeUnitPriceMicroLamports = params.priorityFeeMicroLamports;
    } else {
      swapBody.prioritizationFeeLamports = 'auto';
    }

    const swapRes = await fetchJsonWithTimeout<{
      swapTransaction?: string;
      lastValidBlockHeight?: number;
      prioritizationFeeLamports?: number;
    }>(
      `${baseUrl}/swap`,
      {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(swapBody),
      },
      params.timeoutMs
    );

    if (!swapRes.ok || !swapRes.data?.swapTransaction) {
      throw new Error(
        `Jupiter Swap transaction build failed (${swapRes.errorText ?? 'missing swapTransaction'}).`
      );
    }

    const txBase64 = swapRes.data.swapTransaction.trim();
    const txBytes = Buffer.from(txBase64, 'base64');
    let parsedTx: VersionedTransaction;
    try {
      parsedTx = VersionedTransaction.deserialize(txBytes);
    } catch {
      throw new Error('Jupiter Swap returned malformed VersionedTransaction bytes.');
    }
    if (parsedTx.version !== 0) {
      throw new Error(
        `Expected VersionedTransaction v0 from Jupiter Swap, got version "${String(parsedTx.version)}".`
      );
    }
    const feePayer = parsedTx.message.staticAccountKeys[0]?.toBase58();
    if (!feePayer || feePayer !== params.ownerClean) {
      throw new Error(
        `Jupiter Swap transaction feePayer mismatch: got ${feePayer ?? 'none'}, expected ${params.ownerClean}.`
      );
    }

    transaction = {
      version: 0,
      feePayer,
      lastValidBlockHeight:
        typeof swapRes.data.lastValidBlockHeight === 'number'
          ? swapRes.data.lastValidBlockHeight
          : null,
      prioritizationFeeLamports:
        typeof swapRes.data.prioritizationFeeLamports === 'number'
          ? swapRes.data.prioritizationFeeLamports
          : null,
      serializedByteLength: txBytes.length,
      swapTransactionBase64: txBase64,
    };
  }

  return { jupiterQuote, transaction };
}

/**
 * Builds a post-arrival yield plan. The allocation percentage controls how much
 * of the input is invested. It does not guarantee repayment:
 *  - Liquid strategies (`jupsol`, `jitosol`, `msol`, `inf`, `hylosol`, `jlp`): fetches live
 *    Jupiter Swap API quote (`USDC|SOL -> target`) and optionally builds & verifies an unsigned
 *    `VersionedTransaction` (V0) via Jupiter `/swap` with 0% Turgalium fee.
 *  - Lending strategies return a simulated, wallet-reviewed deposit when requested.
 */
export async function buildSolanaYieldParkPlan(
  params: BuildSolanaYieldParkParams
): Promise<SolanaYieldParkPlan> {
  const ownerClean = typeof params.ownerAddress === 'string' ? params.ownerAddress.trim() : '';
  if (!ownerClean) {
    throw new Error('ownerAddress is required.');
  }
  try {
    solanaAddressToBytes32(ownerClean);
  } catch (err) {
    throw new Error(
      `Invalid Solana ownerAddress: ${err instanceof Error ? err.message : 'expected valid base58 public key'}.`
    );
  }

  const strategyId: SolanaYieldStrategyId = params.strategy ?? 'jupsol';
  if (typeof strategyId !== 'string' || !Object.hasOwn(SOLANA_ALL_STRATEGIES, strategyId)) {
    throw new Error(
      `Unsupported yield strategy "${String(params.strategy)}". Allowed: ${Object.keys(SOLANA_ALL_STRATEGIES).join(', ')}.`
    );
  }
  const strategy = SOLANA_ALL_STRATEGIES[strategyId];

  const sourceAsset: SolanaSourceAsset = params.sourceAsset ?? 'USDC';
  if (sourceAsset !== 'USDC' && sourceAsset !== 'SOL') {
    throw new Error(`Unsupported sourceAsset "${String(params.sourceAsset)}". Allowed: USDC, SOL.`);
  }
  const supportedSources = strategy.supportedSourceAssets ?? ['USDC'];
  if (!supportedSources.includes(sourceAsset)) {
    throw new Error(`${strategy.name} does not support sourceAsset "${sourceAsset}". Supported: ${supportedSources.join(', ')}.`);
  }

  const slippageBps = params.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new Error(`slippageBps must be an integer between 1 and ${MAX_SLIPPAGE_BPS}.`);
  }

  if (params.priorityFeeMicroLamports !== undefined) {
    if (
      !Number.isInteger(params.priorityFeeMicroLamports) ||
      params.priorityFeeMicroLamports < 0 ||
      params.priorityFeeMicroLamports > 10_000_000
    ) {
      throw new Error('priorityFeeMicroLamports must be an integer between 0 and 10,000,000.');
    }
  }

  const split = calculateYieldPreservationSplit(
    params.totalUsdcAmount,
    params.preservePct ?? DEFAULT_PRESERVE_PCT
  );

  const timeoutMs = params.timeoutMs ?? DEFAULT_YIELD_PARK_TIMEOUT_MS;
  const warnings: string[] = [];

  const model = strategy.compoundingModel ?? 'continuous';
  const periods = strategy.compoundingPeriodsPerYear ?? 0;
  let estimatedApyPct = strategy.baselineApyPct;
  let estimatedAprPct = apyToAprLocal(strategy.baselineApyPct, model);
  let apySource: 'live' | 'baseline_estimate' = 'baseline_estimate';
  let jupiterQuote: JupiterSwapQuoteSummary | null = null;
  let transaction: YieldParkTransactionPayload | null = null;
  let review: LendingReview | undefined;

  if (strategy.executionMode === 'jupiter_swap_v0' && strategy.outputMint) {
    const inputMint = sourceAsset === 'SOL' ? SOLANA_WSOL_MINT : SOLANA_USDC_MINT;
    const inAmountRaw =
      sourceAsset === 'SOL'
        ? BigInt(Math.round(split.yieldUsdc * 1_000_000_000)).toString()
        : split.yieldUsdcRaw;

    const swapResult = await quoteAndBuildJupiterV0Swap({
      ownerClean,
      inputMint,
      outputMint: strategy.outputMint,
      outputDecimals: strategy.outputDecimals,
      inAmountRaw,
      slippageBps,
      buildTransaction: Boolean(params.buildTransaction),
      priorityFeeMicroLamports: params.priorityFeeMicroLamports,
      jupiterApiKey: params.jupiterApiKey,
      timeoutMs,
      pairLabel: `${sourceAsset} -> ${strategy.symbol}`,
    });
    jupiterQuote = swapResult.jupiterQuote;
    transaction = swapResult.transaction;
  } else {
    if (params.fetchLiveApy !== false) {
      const liveRate = await fetchLiveStrategyRate(strategyId, timeoutMs);
      if (liveRate !== null) {
        estimatedAprPct = liveRate.aprPct;
        estimatedApyPct = liveRate.apyPct;
        apySource = 'live';
      }
    }
    if (params.buildTransaction) {
      review=await lendingReview(ownerClean,strategyId,split.yieldUsdcRaw,slippageBps,params.priorityFeeMicroLamports);
    }
  }

  const projectedAnnualYieldUsd = Number(((split.yieldUsdc * estimatedApyPct) / 100).toFixed(2));
  const projectedMonthlyYieldUsd = Number((projectedAnnualYieldUsd / 12).toFixed(2));
  const projectedDailyYieldUsd = Number((projectedAnnualYieldUsd / 365).toFixed(4));

  return {
    planVersion: 'turgalium-solana-yield-park-v1',
    protocolFeeBps: PROTOCOL_FEE_BPS,
    ownerAddress: ownerClean,
    sourceAsset,
    strategy,
    split,
    apy: {
      estimatedAprPct,
      estimatedApyPct,
      compoundingModel: model,
      compoundingPeriodsPerYear: periods,
      source: apySource,
      apyRangePct: strategy.apyRangePct,
    },
    projections: {
      projectedAnnualYieldUsd,
      projectedMonthlyYieldUsd,
      projectedDailyYieldUsd,
    },
    jupiterQuote,
    executionMode: strategy.executionMode,
    transaction,
    ...(review ? {review} : {}),
    warnings,
  };
}

/**
 * Builds a clean 1-click strategy execution transaction (or vault deposit preview) for ANY supported
 * Solana strategy (`jupsol`, `jitosol`, `msol`, `inf`, `hylosol`, `jlp`, `jupiter_lend_usdc`, `kamino_usdc`)
 * from either `USDC` or `SOL` with strict 0% Turgalium fee, slippage & price-impact caps, and
 * full VersionedTransaction V0 deserialization & feePayer verification.
 */
export async function buildSolanaStrategyExecutePlan(
  params: BuildSolanaStrategyExecuteParams
): Promise<SolanaStrategyExecuteResult> {
  const ownerClean = typeof params.ownerAddress === 'string' ? params.ownerAddress.trim() : '';
  if (!ownerClean) {
    throw new Error('ownerAddress is required.');
  }
  try {
    solanaAddressToBytes32(ownerClean);
  } catch (err) {
    throw new Error(
      `Invalid Solana ownerAddress: ${err instanceof Error ? err.message : 'expected valid base58 public key'}.`
    );
  }

  const strategyId = params.strategyId;
  if (typeof strategyId !== 'string' || !Object.hasOwn(SOLANA_ALL_STRATEGIES, strategyId)) {
    throw new Error(
      `Unsupported strategyId "${String(params.strategyId)}". Allowed: ${Object.keys(SOLANA_ALL_STRATEGIES).join(', ')}.`
    );
  }
  const strategy = SOLANA_ALL_STRATEGIES[strategyId];

  const sourceAsset: SolanaSourceAsset = params.sourceAsset ?? 'USDC';
  if (sourceAsset !== 'USDC' && sourceAsset !== 'SOL') {
    throw new Error(`sourceAsset must be 'USDC' or 'SOL'.`);
  }
  const supportedSources = strategy.supportedSourceAssets ?? ['USDC'];
  if (!supportedSources.includes(sourceAsset)) {
    throw new Error(
      `${strategy.name} requires sourceAsset ${supportedSources.join(' or ')}.`
    );
  }

  const amountUi = params.amountUi;
  const maxAmount = sourceAsset === 'SOL' ? MAX_TOTAL_SOL_AMOUNT : MAX_TOTAL_USDC_AMOUNT;
  const minAmount = sourceAsset === 'SOL' ? 0.001 : 0.01;
  if (
    typeof amountUi !== 'number' ||
    !Number.isFinite(amountUi) ||
    amountUi < minAmount ||
    amountUi > maxAmount
  ) {
    throw new Error(
      `amountUi for ${sourceAsset} must be a finite number between ${minAmount} and ${maxAmount}.`
    );
  }

  const slippageBps = params.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new Error(`slippageBps must be an integer between 1 and ${MAX_SLIPPAGE_BPS}.`);
  }

  if (params.priorityFeeMicroLamports !== undefined) {
    if (
      !Number.isInteger(params.priorityFeeMicroLamports) ||
      params.priorityFeeMicroLamports < 0 ||
      params.priorityFeeMicroLamports > 10_000_000
    ) {
      throw new Error('priorityFeeMicroLamports must be an integer between 0 and 10,000,000.');
    }
  }

  const inputMint = sourceAsset === 'SOL' ? SOLANA_WSOL_MINT : SOLANA_USDC_MINT;
  const inputScale = sourceAsset === 'SOL' ? 1_000_000_000 : 1_000_000;
  const amountRawBig = BigInt(Math.round(amountUi * inputScale));
  if (amountRawBig <= 0n) {
    throw new Error('amountUi rounds to 0 atomic units.');
  }
  const amountRaw = amountRawBig.toString();
  const timeoutMs = params.timeoutMs ?? DEFAULT_YIELD_PARK_TIMEOUT_MS;
  const buildTx = params.buildTransaction !== false;
  const warnings: string[] = [];

  const model = strategy.compoundingModel ?? 'continuous';
  const periods = strategy.compoundingPeriodsPerYear ?? 0;
  let aprPct = apyToAprLocal(strategy.baselineApyPct, model);
  let apyPct = strategy.baselineApyPct;
  let rateSource: 'live' | 'baseline_estimate' = 'baseline_estimate';

  const ratePromise =
    params.fetchLiveApy !== false
      ? fetchLiveStrategyRate(strategyId, timeoutMs).catch(() => null)
      : Promise.resolve(null);

  let quoteSummary: Omit<JupiterSwapQuoteSummary, 'rawQuoteResponse'> | null = null;
  let transaction: YieldParkTransactionPayload | null = null;
  let review: LendingReview | undefined;

  if (strategy.executionMode === 'jupiter_swap_v0' && strategy.outputMint) {
    const [swapResult, liveRate] = await Promise.all([
      quoteAndBuildJupiterV0Swap({
        ownerClean,
        inputMint,
        outputMint: strategy.outputMint,
        outputDecimals: strategy.outputDecimals,
        inAmountRaw: amountRaw,
        slippageBps,
        buildTransaction: buildTx,
        priorityFeeMicroLamports: params.priorityFeeMicroLamports,
        jupiterApiKey: params.jupiterApiKey,
        timeoutMs,
        pairLabel: `${sourceAsset} -> ${strategy.symbol}`,
      }),
      ratePromise,
    ]);

    const { rawQuoteResponse: _omit, ...cleanQuote } = swapResult.jupiterQuote;
    quoteSummary = cleanQuote;
    transaction = swapResult.transaction;

    if (liveRate !== null) {
      aprPct = liveRate.aprPct;
      apyPct = liveRate.apyPct;
      rateSource = 'live';
    }
  } else {
    const liveRate = await ratePromise;
    if (liveRate !== null) {
      aprPct = liveRate.aprPct;
      apyPct = liveRate.apyPct;
      rateSource = 'live';
    }
    if (buildTx) {
      review=await lendingReview(ownerClean,strategyId,amountRaw,slippageBps,params.priorityFeeMicroLamports);
    }
  }

  const usdPrincipal =
    sourceAsset === 'USDC'
      ? amountUi
      : typeof params.solPriceUsd === 'number' &&
        Number.isFinite(params.solPriceUsd) &&
        params.solPriceUsd > 0
      ? amountUi * params.solPriceUsd
      : null;

  const projectedAnnualYieldUsd =
    usdPrincipal !== null ? round2Local((usdPrincipal * apyPct) / 100) : null;
  const projectedMonthlyYieldUsd =
    projectedAnnualYieldUsd !== null ? round2Local(projectedAnnualYieldUsd / 12) : null;
  const projectedDailyYieldUsd =
    projectedAnnualYieldUsd !== null ? Number((projectedAnnualYieldUsd / 365).toFixed(4)) : null;

  return {
    executeVersion: 'turgalium-solana-strategy-execute-v1',
    protocolFeeBps: PROTOCOL_FEE_BPS,
    ownerAddress: ownerClean,
    strategyId,
    executionMode: strategy.executionMode,
    oneClickExecutable: strategy.executionMode === 'jupiter_swap_v0',
    sourceAsset,
    inputMint,
    outputMint: strategy.outputMint,
    amountUi: Number(amountUi.toFixed(sourceAsset === 'SOL' ? 9 : 6)),
    amountRaw,
    strategy: {
      id: strategy.id,
      name: strategy.name,
      protocol: strategy.protocol,
      symbol: strategy.symbol,
      riskTier: strategy.riskTier,
      preservesUsdPeg: strategy.preservesUsdPeg,
      appUrl: strategy.appUrl,
    },
    rates: {
      aprPct,
      apyPct,
      compoundingModel: model,
      compoundingPeriodsPerYear: periods,
      source: rateSource,
    },
    projections: {
      projectedAnnualYieldUsd,
      projectedMonthlyYieldUsd,
      projectedDailyYieldUsd,
    },
    quote: quoteSummary,
    transactionBase64: transaction?.swapTransactionBase64 ?? null,
    transaction,
    ...(review ? {review} : {}),
    warnings,
  };
}
