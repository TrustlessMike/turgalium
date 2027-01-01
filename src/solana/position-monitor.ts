import { PublicKey } from '@solana/web3.js';
import { KAMINO_MAIN_USDC } from './kamino-market.js';
import { KAMINO_SHARES } from './strategy-policy.js';
import { SOLANA_TOKEN_PROGRAM_ID, solanaAddressToBytes32 } from '../bridge/cctp.js';
import {
  SOLANA_EMPTY_ATA_RENT_LAMPORTS,
  SOLANA_TOKEN_2022_PROGRAM_ID,
  type SolanaTokenProgramKind,
} from '../bridge/solana-rent.js';
import { PROTOCOL_FEE_BPS } from '../scanner/chains.js';
import { redactRpcUrl } from '../scanner/rpc.js';
import { BoundedTtlCache, InFlightCoalescer } from '../server/cache.js';
import {
  JUPITER_LEND_EARN_TOKENS_URL,
  KAMINO_MAIN_MARKET_RESERVES_URL,
  SOLANA_JUPITER_LEND_JLUSDC_MINT,
  SOLANA_JUPSOL_MINT,
  SOLANA_USDC_MINT,
  SOLANA_WSOL_MINT,
} from './yield-park.js';
import {
  decodeMarginfiAccountData,
  decodeMarginfiBankData,
  evaluateMarginfiAccount,
  MARGINFI_PROGRAM_ID,
  type DecodedMarginfiAccount,
  type DecodedMarginfiBank,
} from './marginfi.js';

export const SOLANA_POSITION_MONITOR_VERSION = 'turgalium-solana-position-monitor-v1';

export const DEFAULT_POSITION_MONITOR_CACHE_TTL_MS = 15_000;
export const DEFAULT_POSITION_MONITOR_SWR_MS = 30_000;
export const DEFAULT_POSITION_MONITOR_TIMEOUT_MS = 3_500;
export const DEFAULT_POSITION_MONITOR_DUST_MAX_USD = 50;

export const JUPITER_PRICE_V3_LITE_URL = 'https://lite-api.jup.ag/price/v3';
export const JUPITER_PRICE_V3_PRO_URL = 'https://api.jup.ag/price/v3';
export const JUPITER_TOKENS_V2_SEARCH_URL = 'https://lite-api.jup.ag/tokens/v2/search';
export const JUPITER_PERPS_JLP_INFO_URL = 'https://perps-api.jup.ag/v1/jlp-info';
export const DEFILLAMA_COINS_CURRENT_URL = 'https://coins.llama.fi/prices/current';
export const SANCTUM_SOL_VALUE_URL = 'https://extra-api.sanctum.so/v1/sol-value/current';
export const SANCTUM_APY_INCEPTION_URL = 'https://extra-api.sanctum.so/v1/apy/inception';
export const JITO_STAKE_POOL_STATS_URL = 'https://kobe.mainnet.jito.network/api/v1/stake_pool_stats';
export const MARINADE_APY_30D_URL = 'https://api.marinade.finance/msol/apy/30d';
export const SOLBLAZE_APY_URL = 'https://stake.solblaze.org/api/v1/apy';
export const KAMINO_MAIN_MARKET_ADDRESS = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
export const KAMINO_JLP_MARKET_ADDRESS = 'DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek';
export const KAMINO_KVAULTS_URL = 'https://api.kamino.finance/kvaults/vaults';
export const SAVE_RESERVES_API_URL = 'https://api.save.finance/v1/reserves/';
export const METEORA_VAULTS_INFO_URL = 'https://merv2-api.meteora.ag/vault_info';

const SOLANA_JLP_MINT = '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4';

const SPL_TOKEN_PROGRAM_BASE58 = SOLANA_TOKEN_PROGRAM_ID.toBase58();
const TOKEN_2022_PROGRAM_BASE58 = SOLANA_TOKEN_2022_PROGRAM_ID.toBase58();

export type SolanaPositionCategory =
  | 'liquid_staking'
  | 'lending'
  | 'liquidity'
  | 'stablecoin'
  | 'token';

export type SolanaPositionCategoryLabel =
  | 'Liquid Staking'
  | 'Lending'
  | 'Liquidity'
  | 'Stablecoin'
  | 'Liquid';

export type SolanaPositionPriceSource = 'jupiter' | 'defillama' | 'protocol' | 'unavailable';

export type SolanaCompoundingModel = 'continuous' | 'daily' | 'epoch' | 'weekly' | 'simple';

export function compoundingPeriodsPerYear(model: SolanaCompoundingModel): number {
  switch (model) {
    case 'continuous':
      return 0;
    case 'daily':
      return 365;
    case 'epoch':
      return 146; // ~2.5-day Solana epochs
    case 'weekly':
      return 52;
    case 'simple':
      return 1;
  }
}

export function aprToApyPct(aprPct: number, model: SolanaCompoundingModel): number {
  if (!Number.isFinite(aprPct) || aprPct <= 0) return 0;
  const r = aprPct / 100;
  let apy: number;
  switch (model) {
    case 'continuous':
      apy = Math.exp(r) - 1;
      break;
    case 'daily':
      apy = Math.pow(1 + r / 365, 365) - 1;
      break;
    case 'epoch':
      apy = Math.pow(1 + r / 146, 146) - 1;
      break;
    case 'weekly':
      apy = Math.pow(1 + r / 52, 52) - 1;
      break;
    case 'simple':
    default:
      apy = r;
      break;
  }
  return Math.round(apy * 100 * 100) / 100;
}

export function apyToAprPct(apyPct: number, model: SolanaCompoundingModel): number {
  if (!Number.isFinite(apyPct) || apyPct <= 0) return 0;
  const y = apyPct / 100;
  let apr: number;
  switch (model) {
    case 'continuous':
      apr = Math.log(1 + y);
      break;
    case 'daily':
      apr = 365 * (Math.pow(1 + y, 1 / 365) - 1);
      break;
    case 'epoch':
      apr = 146 * (Math.pow(1 + y, 1 / 146) - 1);
      break;
    case 'weekly':
      apr = 52 * (Math.pow(1 + y, 1 / 52) - 1);
      break;
    case 'simple':
    default:
      apr = y;
      break;
  }
  return Math.round(apr * 100 * 100) / 100;
}

export function computeLeveragedNetCarryPct(
  collateralApyPct: number,
  borrowApyPct: number,
  ltvRatio: number
): number {
  if (
    !Number.isFinite(collateralApyPct) ||
    !Number.isFinite(borrowApyPct) ||
    !Number.isFinite(ltvRatio) ||
    ltvRatio < 0
  ) {
    return 0;
  }
  return Math.round((collateralApyPct - ltvRatio * borrowApyPct) * 100) / 100;
}

export type SolanaPositionApySource =
  | 'sanctum'
  | 'jito'
  | 'marinade'
  | 'solblaze'
  | 'jupiter_lend'
  | 'jupiter_perps'
  | 'kamino'
  | 'marginfi'
  | 'save'
  | 'meteora'
  | 'unavailable';

export interface SolanaPositionSuggestedAction {
  type: 'park_usdc' | 'reclaim_rent' | 'sweep_dust' | 'view_protocol';
  label: string;
  appUrl?: string;
}

export interface SolanaPositionItem {
  id: string;
  mint: string;
  tokenAccount: string | null;
  programKind: 'native' | 'spl-token' | 'token-2022' | 'protocol';
  symbol: string;
  name: string;
  protocol: string;
  protocolId: string;
  logoKey: string;
  category: SolanaPositionCategory;
  categoryLabel: SolanaPositionCategoryLabel;
  balanceUi: number;
  balanceRaw: string;
  decimals: number;
  priceUsd: number | null;
  priceSource: SolanaPositionPriceSource;
  usdValue: number | null;
  solExchangeRate: number | null;
  solValue: number | null;
  aprPct?: number | null;
  apyPct: number | null;
  supplyAprPct?: number | null;
  supplyApyPct?: number | null;
  baseAprPct?: number | null;
  rewardAprPct?: number | null;
  compoundingModel?: SolanaCompoundingModel | null;
  compoundingPeriodsPerYear?: number | null;
  apySource: SolanaPositionApySource;
  projectedDailyYieldUsd: number | null;
  projectedMonthlyYieldUsd: number | null;
  projectedAnnualYieldUsd: number | null;
  isDust: boolean;
  isProtected: boolean;
  frozen: boolean;
  riskTier: 'low' | 'moderate' | 'elevated';
  healthStatus: 'none' | 'healthy' | 'caution' | 'at_risk';
  healthFactor: number | null;
  ltvPct: number | null;
  debtUsd: number | null;
  borrowAprPct?: number | null;
  borrowApyPct?: number | null;
  netCarryApyPct?: number | null;
  borrowSummary?: string | null;
  netUsdValue?: number | null;
  isIsolatedBadDebt?: boolean;
  emodeActive?: boolean;
  accountAddress?: string | null;
  appUrl: string | null;
  suggestedAction: SolanaPositionSuggestedAction | null;
}

export interface SolanaMonitorRentAccountItem {
  tokenAccount: string;
  mint: string;
  programKind: SolanaTokenProgramKind;
  rentLamports: number;
  rentSol: number;
  kind: 'empty' | 'dust';
  symbol: string;
}

export interface SolanaIncomingTransferInput {
  id?: string;
  bridge?: string;
  sourceChain?: string;
  sourceTxHash?: string;
  solanaTxHash?: string;
  amountUsd?: number;
  assetSymbol?: string;
  status?: string;
}

export interface SolanaIncomingTransferItem {
  id: string;
  bridge: string;
  sourceChain: string | null;
  sourceTxHash: string | null;
  solanaTxHash: string | null;
  amountUsd: number | null;
  assetSymbol: string;
  status: 'pending' | 'relaying' | 'attested' | 'settled' | 'failed';
  solanaConfirmation: 'processed' | 'confirmed' | 'finalized' | 'failed' | 'not_found' | null;
}

export interface SolanaMonitorRecommendedAction {
  id: string;
  type: 'reclaim_rent' | 'park_usdc' | 'sweep_dust';
  label: string;
  detail: string;
  estimatedValueUsd: number | null;
  estimatedSol: number | null;
  priority: number;
}

export interface SolanaPositionMonitorSummary {
  totalUsd: number;
  liquidUsd: number;
  stakedYieldUsd: number;
  grossDefiUsd?: number;
  defiUsd: number;
  yieldingUsd: number;
  dustUsd: number;
  totalDebtUsd: number;
  isolatedBadDebtUsd?: number;
  isolatedBadDebtAccountsCount?: number;
  annualBorrowCostUsd?: number;
  netAnnualYieldUsd?: number;
  solBalance: number;
  usdcBalance: number;
  hasUsdcAta: boolean;
  solPriceUsd: number | null;
  reclaimableRentLamports: number;
  reclaimableRentSol: number;
  reclaimableRentUsd: number | null;
  emptyTokenAccountsCount: number;
  dustTokenAccountsCount: number;
  totalPositionsCount: number;
  yieldingPositionsCount: number;
  weightedAvgAprPct?: number | null;
  weightedAvgApyPct: number | null;
  projectedDailyYieldUsd: number;
  projectedMonthlyYieldUsd: number;
  projectedAnnualYieldUsd: number;
}

export interface SolanaPositionMonitorResult {
  monitorVersion: typeof SOLANA_POSITION_MONITOR_VERSION;
  address: string;
  protocolFeeBps: number;
  fetchedAt: string;
  slot: number | null;
  durationMs: number;
  rpcEndpointRedacted: string | null;
  cacheHit: boolean;
  cacheAgeMs: number;
  cacheTtlMs: number;
  isLiveOnChain: boolean;
  rpcUnavailable: boolean;
  degradedSources: string[];
  summary: SolanaPositionMonitorSummary;
  positions: SolanaPositionItem[];
  rentAccounts: {
    emptyCount: number;
    dustCount: number;
    reclaimableLamports: number;
    reclaimableSol: number;
    reclaimableUsd: number | null;
    accounts: SolanaMonitorRentAccountItem[];
  };
  incomingTransfers: {
    pendingCount: number;
    attestedCount: number;
    settledCount: number;
    failedCount: number;
    totalPendingUsd: number;
    items: SolanaIncomingTransferItem[];
  };
  recommendedActions: SolanaMonitorRecommendedAction[];
}

export interface SolanaPositionMonitorOverviewPayload {
  fetchedAt: string;
  slot: number | null;
  rpcEndpointRedacted: string | null;
  cacheHit: boolean;
  isLiveOnChain: boolean;
  degradedSources: string[];
  protocolFeeBps: number;
  summary: SolanaPositionMonitorSummary;
  topPositions: SolanaPositionItem[];
  recommendedActions: SolanaMonitorRecommendedAction[];
}

export interface FetchSolanaPositionMonitorOptions {
  address: string;
  refresh?: boolean;
  dustMaxUsd?: number;
  includeEmptyAccounts?: boolean;
  recentTxHashes?: string[];
  incomingTransfers?: SolanaIncomingTransferInput[];
  rpcUrls?: string[];
  timeoutMs?: number;
  cacheTtlMs?: number;
  swrMs?: number;
  jupiterApiKey?: string;
  skipCache?: boolean;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
}

interface KnownSolanaAssetMeta {
  mint: string;
  symbol: string;
  name: string;
  protocol: string;
  protocolId: string;
  logoKey: string;
  category: SolanaPositionCategory;
  riskTier: 'low' | 'moderate' | 'elevated';
  isProtected: boolean;
  appUrl: string | null;
  saveReserveId?: string;
  underlyingMint?: string;
  sanctumSupported?: boolean;
}

const CATEGORY_LABELS: Readonly<Record<SolanaPositionCategory, SolanaPositionCategoryLabel>> =
  Object.freeze({
    liquid_staking: 'Liquid Staking',
    lending: 'Lending',
    liquidity: 'Liquidity',
    stablecoin: 'Stablecoin',
    token: 'Liquid',
  });

/**
 * Verified Solana mainnet registry for native SOL, LSTs, lending receipt tokens,
 * liquidity tokens, stablecoins, and blue-chip SPL tokens.
 */
export const SOLANA_KNOWN_ASSETS: Readonly<Record<string, KnownSolanaAssetMeta>> = Object.freeze({
  // Native / Wrapped SOL
  [SOLANA_WSOL_MINT]: {
    mint: SOLANA_WSOL_MINT,
    symbol: 'SOL',
    name: 'Wrapped SOL',
    protocol: 'Solana Native',
    protocolId: 'solana',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },

  // Liquid Staking Tokens (LSTs)
  [SOLANA_JUPSOL_MINT]: {
    mint: SOLANA_JUPSOL_MINT,
    symbol: 'JupSOL',
    name: 'Jupiter Staked SOL',
    protocol: 'Jupiter / Sanctum',
    protocolId: 'jupiter',
    logoKey: 'jupsol',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://jup.ag/swap/SOL-JupSOL',
  },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: {
    mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
    symbol: 'JitoSOL',
    name: 'Jito Staked SOL',
    protocol: 'Jito',
    protocolId: 'jito',
    logoKey: 'solana',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://www.jito.network/staking/',
  },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: {
    mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
    symbol: 'mSOL',
    name: 'Marinade Staked SOL',
    protocol: 'Marinade',
    protocolId: 'marinade',
    logoKey: 'solana',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://marinade.finance/app/',
  },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: {
    mint: 'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',
    symbol: 'bSOL',
    name: 'BlazeStake Staked SOL',
    protocol: 'BlazeStake',
    protocolId: 'blazestake',
    logoKey: 'solana',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://stake.solblaze.org/',
  },
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': {
    mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
    symbol: 'INF',
    name: 'Sanctum Infinity',
    protocol: 'Sanctum',
    protocolId: 'sanctum',
    logoKey: 'sanctum',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://app.sanctum.so/infinity',
  },
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: {
    mint: 'he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A',
    symbol: 'hSOL',
    name: 'Helius Staked SOL',
    protocol: 'Helius / Sanctum',
    protocolId: 'sanctum',
    logoKey: 'sanctum',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://app.sanctum.so/lsts/hsol',
  },
  Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ: {
    mint: 'Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ',
    symbol: 'dSOL',
    name: 'Drift Staked SOL',
    protocol: 'Drift / Sanctum',
    protocolId: 'drift',
    logoKey: 'sanctum',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://app.drift.trade/earn/stake',
  },
  vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7: {
    mint: 'vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7',
    symbol: 'vSOL',
    name: 'The Vault Staked SOL',
    protocol: 'The Vault',
    protocolId: 'thevault',
    logoKey: 'vault',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://thevault.finance/',
  },
  LSTxxxnJzKDFSLr4dUkPcmCf5VyryEqzPLz5j4bpxFp: {
    mint: 'LSTxxxnJzKDFSLr4dUkPcmCf5VyryEqzPLz5j4bpxFp',
    symbol: 'LST',
    name: 'Marginfi Staked SOL',
    protocol: 'Marginfi (Project 0)',
    protocolId: 'marginfi',
    logoKey: 'sanctum',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://app.0.xyz/',
  },
  BonK1YhkXEGLZzwtcvRTip3gAL9nCeQD7ppZBLXhtTs: {
    mint: 'BonK1YhkXEGLZzwtcvRTip3gAL9nCeQD7ppZBLXhtTs',
    symbol: 'bonkSOL',
    name: 'Bonk Staked SOL',
    protocol: 'Sanctum',
    protocolId: 'sanctum',
    logoKey: 'sanctum',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://app.sanctum.so/lsts/bonksol',
  },
  '7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj': {
    mint: '7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj',
    symbol: 'stSOL',
    name: 'Lido Staked SOL',
    protocol: 'Lido',
    protocolId: 'lido',
    logoKey: 'lido',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://solana.lido.fi/',
  },
  hy1oXYgrBW6PVcJ4s6s2FKavRdwgWTXdfE69AxT7kPT: {
    mint: 'hy1oXYgrBW6PVcJ4s6s2FKavRdwgWTXdfE69AxT7kPT',
    symbol: 'hyloSOL',
    name: 'Hylo Staked SOL',
    protocol: 'Hylo',
    protocolId: 'hylo',
    logoKey: 'solana',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://hylo.so/',
  },

  // Jupiter Lend Earn Tokens (static fallback metadata; enriched live via JUPITER_LEND_EARN_TOKENS_URL)
  [SOLANA_JUPITER_LEND_JLUSDC_MINT]: {
    mint: SOLANA_JUPITER_LEND_JLUSDC_MINT,
    symbol: 'jlUSDC',
    name: 'Jupiter Lend USDC',
    protocol: 'Jupiter Lend',
    protocolId: 'jupiter_lend',
    logoKey: 'jupiter',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://jup.ag/lend/earn',
    underlyingMint: SOLANA_USDC_MINT,
  },
  '2uQsyo1fXXQkDtcpXnLofWy88PxcvnfH2L8FPSE62FVU': {
    mint: '2uQsyo1fXXQkDtcpXnLofWy88PxcvnfH2L8FPSE62FVU',
    symbol: 'jlWSOL',
    name: 'Jupiter Lend SOL',
    protocol: 'Jupiter Lend',
    protocolId: 'jupiter_lend',
    logoKey: 'jupiter',
    category: 'lending',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://jup.ag/lend/earn',
    underlyingMint: SOLANA_WSOL_MINT,
  },
  Cmn4v2wipYV41dkakDvCgFJpxhtaaKt11NyWV8pjSE8A: {
    mint: 'Cmn4v2wipYV41dkakDvCgFJpxhtaaKt11NyWV8pjSE8A',
    symbol: 'jlUSDT',
    name: 'Jupiter Lend USDT',
    protocol: 'Jupiter Lend',
    protocolId: 'jupiter_lend',
    logoKey: 'jupiter',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://jup.ag/lend/earn',
    underlyingMint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  },
  '7GxATsNMnaC88vdwd2t3mwrFuQwwGvmYPrUQ4D6FotXk': {
    mint: '7GxATsNMnaC88vdwd2t3mwrFuQwwGvmYPrUQ4D6FotXk',
    symbol: 'jlJupUSD',
    name: 'Jupiter Lend JupUSD',
    protocol: 'Jupiter Lend',
    protocolId: 'jupiter_lend',
    logoKey: 'jupiter',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://jup.ag/lend/earn',
    underlyingMint: 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD',
  },
  j14XLJZSVMcUYpAfajdZRpnfHUpJieZHS4aPektLWvh: {
    mint: 'j14XLJZSVMcUYpAfajdZRpnfHUpJieZHS4aPektLWvh',
    symbol: 'jlUSDS',
    name: 'Jupiter Lend USDS',
    protocol: 'Jupiter Lend',
    protocolId: 'jupiter_lend',
    logoKey: 'jupiter',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://jup.ag/lend/earn',
    underlyingMint: 'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',
  },
  '9fvHrYNw1A8Evpcj7X2yy4k4fT7nNHcA9L6UsamNHAif': {
    mint: '9fvHrYNw1A8Evpcj7X2yy4k4fT7nNHcA9L6UsamNHAif',
    symbol: 'jlUSDG',
    name: 'Jupiter Lend USDG',
    protocol: 'Jupiter Lend',
    protocolId: 'jupiter_lend',
    logoKey: 'jupiter',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://jup.ag/lend/earn',
    underlyingMint: '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH',
  },
  GcV9tEj62VncGithz4o4N9x6HWXARxuRgEAYk9zahNA8: {
    mint: 'GcV9tEj62VncGithz4o4N9x6HWXARxuRgEAYk9zahNA8',
    symbol: 'jlEURC',
    name: 'Jupiter Lend EURC',
    protocol: 'Jupiter Lend',
    protocolId: 'jupiter_lend',
    logoKey: 'jupiter',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://jup.ag/lend/earn',
    underlyingMint: 'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr',
  },

  // Save (Solend) Main Pool cTokens
  '993dVFL2uXWYeoXuEBFXR4BijeXdTv4s6BzsCjJZuwqk': {
    mint: '993dVFL2uXWYeoXuEBFXR4BijeXdTv4s6BzsCjJZuwqk',
    symbol: 'cUSDC',
    name: 'Save USDC Deposit',
    protocol: 'Save (Solend)',
    protocolId: 'save',
    logoKey: 'vault',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://save.finance/dashboard',
    saveReserveId: 'BgxfHJDzm44T7XG68MYKx7YisTjZu73tVovyZSjJMpmw',
    underlyingMint: SOLANA_USDC_MINT,
  },
  '5h6ssFpeDeRbzsEHDbTQNH7nVGgsKrZydxdSTnLm6QdV': {
    mint: '5h6ssFpeDeRbzsEHDbTQNH7nVGgsKrZydxdSTnLm6QdV',
    symbol: 'cSOL',
    name: 'Save SOL Deposit',
    protocol: 'Save (Solend)',
    protocolId: 'save',
    logoKey: 'vault',
    category: 'lending',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://save.finance/dashboard',
    saveReserveId: '8PbodeaosQP19SjYFx855UMqWxH2HynZLdBXmsrbac36',
    underlyingMint: SOLANA_WSOL_MINT,
  },
  BTsbZDV7aCMRJ3VNy9ygV4Q2UeEo9GpR8D6VvmMZzNr8: {
    mint: 'BTsbZDV7aCMRJ3VNy9ygV4Q2UeEo9GpR8D6VvmMZzNr8',
    symbol: 'cUSDT',
    name: 'Save USDT Deposit',
    protocol: 'Save (Solend)',
    protocolId: 'save',
    logoKey: 'vault',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://save.finance/dashboard',
    saveReserveId: '8K9WC8xoh2rtQNY7iEGXtQafbDCi563SdWhCAhuMP2xE',
    underlyingMint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  },
  '3JFC4cB56Er45nWVe29Bhnn5GnwQzSmHVf6eUq9ac91h': {
    mint: '3JFC4cB56Er45nWVe29Bhnn5GnwQzSmHVf6eUq9ac91h',
    symbol: 'cmSOL',
    name: 'Save mSOL Deposit',
    protocol: 'Save (Solend)',
    protocolId: 'save',
    logoKey: 'vault',
    category: 'lending',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://save.finance/dashboard',
    saveReserveId: 'CCpirWrgNuBVLdkP2haxLTbD6XqEgaYuVXixbbpxUB6',
    underlyingMint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  },

  // Yield / Liquidity Vault Tokens
  [KAMINO_MAIN_USDC.collateral]: {
    mint: KAMINO_MAIN_USDC.collateral, symbol: 'Kamino USDC cTokens', name: 'Kamino Main Market USDC',
    protocol: 'Kamino Finance', protocolId: 'kamino', logoKey: 'kamino', category: 'lending',
    riskTier: 'low', isProtected: true, underlyingMint: SOLANA_USDC_MINT,
    appUrl: 'https://app.kamino.finance/lending',
  },
  '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4': {
    mint: '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4',
    symbol: 'JLP',
    name: 'Jupiter Perps LP',
    protocol: 'Jupiter Perps',
    protocolId: 'jupiter',
    logoKey: 'jupiter',
    category: 'liquidity',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://jup.ag/perps-earn',
  },
  '3RpEekjLE5cdcG15YcXJUpxSepemvq2FpmMcgo342BwC': {
    mint: '3RpEekjLE5cdcG15YcXJUpxSepemvq2FpmMcgo342BwC',
    symbol: 'mUSDC-LP',
    name: 'Meteora Dynamic USDC Vault',
    protocol: 'Meteora',
    protocolId: 'meteora',
    logoKey: 'vault',
    category: 'liquidity',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://app.meteora.ag/vaults',
    underlyingMint: SOLANA_USDC_MINT,
  },
  FZN7QZ8ZUUAxMPfxYEYkH3cXUASzH8EqA6B4tyCL8f1j: {
    mint: 'FZN7QZ8ZUUAxMPfxYEYkH3cXUASzH8EqA6B4tyCL8f1j',
    symbol: 'mSOL-LP',
    name: 'Meteora Dynamic SOL Vault',
    protocol: 'Meteora',
    protocolId: 'meteora',
    logoKey: 'vault',
    category: 'liquidity',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://app.meteora.ag/vaults',
    underlyingMint: SOLANA_WSOL_MINT,
  },
  EZun6G5514FeqYtUv26cBHWLqXjAEdjGuoX6ThBpBtKj: {
    mint: 'EZun6G5514FeqYtUv26cBHWLqXjAEdjGuoX6ThBpBtKj',
    symbol: 'mUSDT-LP',
    name: 'Meteora Dynamic USDT Vault',
    protocol: 'Meteora',
    protocolId: 'meteora',
    logoKey: 'vault',
    category: 'liquidity',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://app.meteora.ag/vaults',
    underlyingMint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  },
  '21bR3D4QR4GzopVco44PVMBXwHFpSYrbrdeNwdKk7umb': {
    mint: '21bR3D4QR4GzopVco44PVMBXwHFpSYrbrdeNwdKk7umb',
    symbol: 'mmSOL-LP',
    name: 'Meteora Dynamic mSOL Vault',
    protocol: 'Meteora',
    protocolId: 'meteora',
    logoKey: 'vault',
    category: 'liquidity',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://app.meteora.ag/vaults',
    underlyingMint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  },
  Eh6XEPhSwoLv5wFApukmnaVSHQ6sAnoD9BmgmwQoN2sN: {
    mint: 'Eh6XEPhSwoLv5wFApukmnaVSHQ6sAnoD9BmgmwQoN2sN',
    symbol: 'sUSDe',
    name: 'Ethena Staked USDe',
    protocol: 'Ethena',
    protocolId: 'ethena',
    logoKey: 'ethena',
    category: 'lending',
    riskTier: 'low',
    isProtected: true,
    appUrl: 'https://app.ethena.fi/',
  },

  // Stablecoins
  [SOLANA_USDC_MINT]: {
    mint: SOLANA_USDC_MINT,
    symbol: 'USDC',
    name: 'USD Coin',
    protocol: 'Circle',
    protocolId: 'circle',
    logoKey: 'usdc',
    category: 'stablecoin',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: {
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    symbol: 'USDT',
    name: 'Tether USD',
    protocol: 'Tether',
    protocolId: 'tether',
    logoKey: 'usdt',
    category: 'stablecoin',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': {
    mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
    symbol: 'PYUSD',
    name: 'PayPal USD',
    protocol: 'PayPal',
    protocolId: 'paypal',
    logoKey: 'usdc',
    category: 'stablecoin',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: {
    mint: 'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',
    symbol: 'USDS',
    name: 'Sky USDS',
    protocol: 'Sky',
    protocolId: 'sky',
    logoKey: 'sky',
    category: 'stablecoin',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr: {
    mint: 'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr',
    symbol: 'EURC',
    name: 'Euro Coin',
    protocol: 'Circle',
    protocolId: 'circle',
    logoKey: 'circle',
    category: 'stablecoin',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH': {
    mint: '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH',
    symbol: 'USDG',
    name: 'Global Dollar',
    protocol: 'Paxos',
    protocolId: 'paxos',
    logoKey: 'usdc',
    category: 'stablecoin',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD: {
    mint: 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD',
    symbol: 'JupUSD',
    name: 'Jupiter USD',
    protocol: 'Jupiter',
    protocolId: 'jupiter',
    logoKey: 'jupiter',
    category: 'stablecoin',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },

  // Ecosystem / Major Liquid SPL Tokens
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: {
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    symbol: 'JUP',
    name: 'Jupiter',
    protocol: 'Jupiter',
    protocolId: 'jupiter',
    logoKey: 'jupiter',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://jup.ag/',
  },
  KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS: {
    mint: 'KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS',
    symbol: 'KMNO',
    name: 'Kamino',
    protocol: 'Kamino Finance',
    protocolId: 'kamino',
    logoKey: 'kamino',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://app.kamino.finance/',
  },
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R': {
    mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
    symbol: 'RAY',
    name: 'Raydium',
    protocol: 'Raydium',
    protocolId: 'raydium',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://raydium.io/',
  },
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: {
    mint: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
    symbol: 'ORCA',
    name: 'Orca',
    protocol: 'Orca',
    protocolId: 'orca',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://www.orca.so/',
  },
  DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7: {
    mint: 'DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7',
    symbol: 'DRIFT',
    name: 'Drift Protocol',
    protocol: 'Drift',
    protocolId: 'drift',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://app.drift.trade/',
  },
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: {
    mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
    symbol: 'JTO',
    name: 'Jito Governance',
    protocol: 'Jito',
    protocolId: 'jito',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://www.jito.network/',
  },
  MNDEFzGvMt87ueuHvVU9VcTqsAP5b3fTGPsHuuPA5ey: {
    mint: 'MNDEFzGvMt87ueuHvVU9VcTqsAP5b3fTGPsHuuPA5ey',
    symbol: 'MNDE',
    name: 'Marinade',
    protocol: 'Marinade',
    protocolId: 'marinade',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://marinade.finance/',
  },
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: {
    mint: 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij',
    symbol: 'cbBTC',
    name: 'Coinbase Wrapped BTC',
    protocol: 'Coinbase',
    protocolId: 'coinbase',
    logoKey: 'wbtc',
    category: 'token',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': {
    mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh',
    symbol: 'WBTC',
    name: 'Wrapped BTC (Portal)',
    protocol: 'Solana SPL',
    protocolId: 'solana',
    logoKey: 'wbtc',
    category: 'token',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': {
    mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
    symbol: 'WETH',
    name: 'Wrapped ETH (Portal)',
    protocol: 'Solana SPL',
    protocolId: 'solana',
    logoKey: 'ethereum',
    category: 'token',
    riskTier: 'low',
    isProtected: true,
    appUrl: null,
  },
  storenSbvkfzircixnaosc5CbzNZVrHJ6S3EKrS1yqR: {
    mint: 'storenSbvkfzircixnaosc5CbzNZVrHJ6S3EKrS1yqR',
    symbol: 'stORE',
    name: 'Staked ORE',
    protocol: 'ORE',
    protocolId: 'ore',
    logoKey: 'solana',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://ore.supply/',
    sanctumSupported: false,
  },
  oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp: {
    mint: 'oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp',
    symbol: 'ORE',
    name: 'ORE',
    protocol: 'ORE',
    protocolId: 'ore',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://ore.supply/',
  },
  CorvuSSoLxPKLoXWXSfn8pFSMhCRHhe7Uwqe874cmwvg: {
    mint: 'CorvuSSoLxPKLoXWXSfn8pFSMhCRHhe7Uwqe874cmwvg',
    symbol: 'corvusSOL',
    name: 'Corvus SOL',
    protocol: 'Corvus',
    protocolId: 'corvus',
    logoKey: 'solana',
    category: 'liquid_staking',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: 'https://app.0.xyz/',
    sanctumSupported: false,
  },
  A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS: {
    mint: 'A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS',
    symbol: 'ZEC',
    name: 'Zcash (Wormhole)',
    protocol: 'Wormhole',
    protocolId: 'solana',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'moderate',
    isProtected: true,
    appUrl: null,
  },
  CLoUDKc4Ane7HeQcPpE3YHnznRxhMimJ4MyaUqyHFzAu: {
    mint: 'CLoUDKc4Ane7HeQcPpE3YHnznRxhMimJ4MyaUqyHFzAu',
    symbol: 'CLOUD',
    name: 'Sanctum CLOUD',
    protocol: 'Sanctum',
    protocolId: 'sanctum',
    logoKey: 'sanctum',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://app.sanctum.so/',
  },
  FRAGV56ChY2z2EuWmVquTtgDBdyKPBLEBpXx4U9SKTaF: {
    mint: 'FRAGV56ChY2z2EuWmVquTtgDBdyKPBLEBpXx4U9SKTaF',
    symbol: 'FVT',
    name: 'Fragmetric Vote Token',
    protocol: 'Fragmetric',
    protocolId: 'fragmetric',
    logoKey: 'solana',
    category: 'token',
    riskTier: 'moderate',
    isProtected: false,
    appUrl: 'https://app.fragmetric.xyz/',
  },
});

const LST_MINTS = new Set<string>(
  Object.values(SOLANA_KNOWN_ASSETS)
    .filter((a) => a.category === 'liquid_staking' && a.sanctumSupported !== false)
    .map((a) => a.mint)
);

interface RawParsedTokenAccountEntry {
  pubkey?: string;
  account?: {
    lamports?: number;
    owner?: string;
    data?: {
      program?: string;
      parsed?: {
        type?: string;
        info?: {
          mint?: string;
          owner?: string;
          state?: string;
          closeAuthority?: string | null;
          isNative?: boolean;
          tokenAmount?: {
            amount?: string;
            decimals?: number;
            uiAmount?: number | null;
            uiAmountString?: string;
          };
          extensions?: Array<{
            extension?: string;
            state?: Record<string, unknown>;
          }>;
        };
      };
    };
  };
}

interface ParsedOnChainTokenAccount {
  tokenAccount: string;
  mint: string;
  owner: string;
  programKind: SolanaTokenProgramKind;
  amountRaw: string;
  uiAmount: number;
  decimals: number;
  state: string;
  frozen: boolean;
  closeable: boolean;
  closeAuthority: string | null;
  rentLamports: number;
}

interface JupiterLendTokenInfo {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  assetMint: string;
  assetSymbol: string;
  assetPriceUsd: number | null;
  convertToAssetsRatio: number | null;
  aprPct: number | null;
  baseAprPct: number | null;
  rewardAprPct: number | null;
  apyPct: number | null;
}

interface KaminoReserveInfo {
  reserve: string;
  liquidityToken: string;
  liquidityTokenMint: string;
  supplyAprPct: number | null;
  supplyApyPct: number | null;
  borrowAprPct: number | null;
  borrowApyPct: number | null;
  maxLtv: number | null;
  totalSupplyUsd: number;
}

interface KaminoVaultInfo {
  address: string;
  name: string;
  tokenMint: string;
  tokenMintDecimals: number;
  sharesMint: string;
  sharesMintDecimals: number;
  shareToUnderlyingRatio: number | null;
}

interface SaveReserveLiveInfo {
  collateralMint: string;
  liquidityMint: string;
  cTokenExchangeRate: number | null;
  supplyApyPct: number | null;
}

interface MeteoraVaultLiveInfo {
  lpMint: string;
  tokenAddress: string;
  virtualPrice: number | null;
  usdRate: number | null;
  apyPct: number | null;
}

interface CachedPositionSnapshot {
  result: SolanaPositionMonitorResult;
  cachedAtMs: number;
}

// Module-level short-TTL SWR caches + in-flight coalescers
const positionSnapshotCache = new BoundedTtlCache<string, CachedPositionSnapshot>({
  maxEntries: 128,
  ttlMs: DEFAULT_POSITION_MONITOR_CACHE_TTL_MS + DEFAULT_POSITION_MONITOR_SWR_MS,
});
const positionInFlight = new Map<string, Promise<SolanaPositionMonitorResult>>();

const jupiterLendMetaCache = new BoundedTtlCache<string, Map<string, JupiterLendTokenInfo>>({
  maxEntries: 4,
  ttlMs: 60_000,
});
const jupiterLendCoalescer = new InFlightCoalescer<string, Map<string, JupiterLendTokenInfo>>(
  jupiterLendMetaCache
);

const kaminoReservesMetaCache = new BoundedTtlCache<string, Map<string, KaminoReserveInfo>>({
  maxEntries: 4,
  ttlMs: 60_000,
});
const kaminoReservesCoalescer = new InFlightCoalescer<string, Map<string, KaminoReserveInfo>>(
  kaminoReservesMetaCache
);

const kaminoVaultsMetaCache = new BoundedTtlCache<string, Map<string, KaminoVaultInfo>>({
  maxEntries: 4,
  ttlMs: 300_000,
});
const kaminoVaultsCoalescer = new InFlightCoalescer<string, Map<string, KaminoVaultInfo>>(
  kaminoVaultsMetaCache
);

const kaminoVaultApyCache = new BoundedTtlCache<
  string,
  { apyPct: number | null; tokenPriceUsd: number | null }
>({
  maxEntries: 64,
  ttlMs: 60_000,
});

const sanctumLstMetaCache = new BoundedTtlCache<
  string,
  {
    solValues: Map<string, number>;
    apys: Map<string, number>;
    solValueDegraded: boolean;
    apyDegraded: boolean;
  }
>({
  maxEntries: 8,
  ttlMs: 60_000,
});

const saveReservesMetaCache = new BoundedTtlCache<string, Map<string, SaveReserveLiveInfo>>({
  maxEntries: 8,
  ttlMs: 60_000,
});

const meteoraVaultsMetaCache = new BoundedTtlCache<string, Map<string, MeteoraVaultLiveInfo>>({
  maxEntries: 4,
  ttlMs: 60_000,
});

const jlpApyCache = new BoundedTtlCache<
  string,
  { aprPct: number | null; apyPct: number; priceUsd: number | null }
>({
  maxEntries: 2,
  ttlMs: 60_000,
});

const jupiterTokenMetaCache = new BoundedTtlCache<string, { symbol: string; name: string }>({
  maxEntries: 256,
  ttlMs: 300_000,
});

const marginfiBankCache = new BoundedTtlCache<string, DecodedMarginfiBank>({
  maxEntries: 128,
  ttlMs: 30_000,
});

export function clearSolanaPositionMonitorCaches(): void {
  positionSnapshotCache.clear();
  positionInFlight.clear();
  jupiterLendCoalescer.clear();
  kaminoReservesCoalescer.clear();
  kaminoVaultsCoalescer.clear();
  kaminoVaultApyCache.clear();
  sanctumLstMetaCache.clear();
  saveReservesMetaCache.clear();
  meteoraVaultsMetaCache.clear();
  jlpApyCache.clear();
  jupiterTokenMetaCache.clear();
  marginfiBankCache.clear();
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function round6(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

function round8(v: number): number {
  return Math.round(v * 100_000_000) / 100_000_000;
}

function formatPriceUsd(v: number): number {
  if (v >= 1) return round4(v);
  if (v >= 0.0001) return round6(v);
  return Number(v.toPrecision(4));
}

function sanitizeLabel(raw: unknown, fallback: string, maxLen = 40): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F<>`"'\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function shortMint(mint: string): string {
  const s = mint.trim();
  if (s.length <= 10) return s;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function getDefaultSolanaRpcUrls(): string[] {
  return Array.from(
    new Set(
      [
        process.env.SOLANA_RPC_URL?.trim(),
        process.env.SOLANA_RPC_FALLBACK_URL?.trim(),
        'https://api.mainnet-beta.solana.com',
        'https://solana-rpc.publicnode.com',
        'https://solana.publicnode.com',
      ].filter((u): u is string => Boolean(u))
    )
  );
}

export function validateSolanaMonitorAddress(rawAddress: unknown): string {
  const clean = typeof rawAddress === 'string' ? rawAddress.trim() : '';
  if (!clean) {
    throw new Error('address must be a non-empty Solana base58 public key.');
  }
  try {
    solanaAddressToBytes32(clean);
    return new PublicKey(clean).toBase58();
  } catch (err) {
    throw new Error(
      `Invalid Solana address: ${err instanceof Error ? err.message : 'expected valid base58 public key'}.`
    );
  }
}

async function fetchJsonSafe<T>(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, status: res.status, data: null };
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch {
    clearTimeout(timer);
    return { ok: false, status: 0, data: null };
  }
}

async function solanaRpcCallWithFailover<T>(
  fetchFn: typeof fetch,
  rpcUrls: string[],
  method: string,
  params: unknown[],
  timeoutMs: number
): Promise<{ ok: true; result: T; endpointRedacted: string } | { ok: false; error: string }> {
  let lastError = `All Solana RPC endpoints failed for ${method}.`;
  for (const rpcUrl of rpcUrls) {
    const safeUrl = redactRpcUrl(rpcUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        lastError = `Solana RPC HTTP ${res.status} from ${safeUrl}`;
        continue;
      }
      const json = (await res.json()) as {
        result?: T;
        error?: { code?: number; message?: string };
      };
      if (json.error) {
        lastError = json.error.message
          ? json.error.message.split(rpcUrl).join(safeUrl)
          : `Solana RPC error ${json.error.code ?? ''}`;
        continue;
      }
      if (json.result !== undefined) {
        return { ok: true, result: json.result, endpointRedacted: safeUrl };
      }
      lastError = `Solana RPC returned empty result for ${method}`;
    } catch (err) {
      clearTimeout(timer);
      const raw = err instanceof Error ? err.message : String(err);
      lastError = raw.split(rpcUrl).join(safeUrl);
    }
  }
  return { ok: false, error: lastError };
}

function hasWithheldToken2022Fees(
  extensions?: Array<{ extension?: string; state?: Record<string, unknown> }>
): boolean {
  if (!Array.isArray(extensions)) return false;
  for (const ext of extensions) {
    if (ext?.extension === 'transferFeeAmount') {
      const withheld = ext.state?.withheldAmount;
      if (typeof withheld === 'number' && withheld > 0) return true;
      if (typeof withheld === 'string' && /^\d+$/.test(withheld) && BigInt(withheld) > 0n) {
        return true;
      }
    }
  }
  return false;
}

function parseTokenAccounts(
  rawEntries: RawParsedTokenAccountEntry[] | undefined,
  ownerAddress: string,
  programKind: SolanaTokenProgramKind
): ParsedOnChainTokenAccount[] {
  if (!Array.isArray(rawEntries)) return [];
  const out: ParsedOnChainTokenAccount[] = [];
  for (const entry of rawEntries) {
    const pubkey = typeof entry?.pubkey === 'string' ? entry.pubkey.trim() : '';
    const info = entry?.account?.data?.parsed?.info;
    if (!pubkey || !info || typeof info.mint !== 'string') continue;
    const mint = info.mint.trim();
    if (!mint) continue;
    const accountOwner = typeof info.owner === 'string' ? info.owner.trim() : ownerAddress;
    const tokenAmount = info.tokenAmount;
    const amountRaw = typeof tokenAmount?.amount === 'string' ? tokenAmount.amount.trim() : '0';
    if (!/^\d+$/.test(amountRaw)) continue;
    const decimals =
      typeof tokenAmount?.decimals === 'number' &&
      Number.isInteger(tokenAmount.decimals) &&
      tokenAmount.decimals >= 0 &&
      tokenAmount.decimals <= 18
        ? tokenAmount.decimals
        : 0;
    const uiAmountFromStr =
      typeof tokenAmount?.uiAmountString === 'string' ? Number(tokenAmount.uiAmountString) : NaN;
    const uiAmount =
      typeof tokenAmount?.uiAmount === 'number' && Number.isFinite(tokenAmount.uiAmount)
        ? tokenAmount.uiAmount
        : Number.isFinite(uiAmountFromStr)
        ? uiAmountFromStr
        : Number(amountRaw) / Math.pow(10, decimals);

    const state = typeof info.state === 'string' ? info.state.toLowerCase() : 'initialized';
    const frozen = state === 'frozen';
    const closeAuthority =
      typeof info.closeAuthority === 'string' && info.closeAuthority.trim()
        ? info.closeAuthority.trim()
        : null;
    const withheldFees =
      programKind === 'token-2022' && hasWithheldToken2022Fees(info.extensions);
    const closeable =
      !frozen &&
      state === 'initialized' &&
      accountOwner === ownerAddress &&
      (!closeAuthority || closeAuthority === ownerAddress) &&
      !withheldFees;
    const rawLamports = entry.account?.lamports;
    const rentLamports =
      typeof rawLamports === 'number' && Number.isFinite(rawLamports) && rawLamports > 0
        ? Math.round(rawLamports)
        : SOLANA_EMPTY_ATA_RENT_LAMPORTS;

    out.push({
      tokenAccount: pubkey,
      mint,
      owner: accountOwner,
      programKind,
      amountRaw,
      uiAmount: Number.isFinite(uiAmount) && uiAmount >= 0 ? uiAmount : 0,
      decimals,
      state,
      frozen,
      closeable,
      closeAuthority,
      rentLamports,
    });
  }
  return out;
}

function normalizeRateToPct(rawVal: unknown, maxReasonablePct = 200): number | null {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return null;
  // Values >= 100 are typically bps (e.g. 371 -> 3.71%), values < 1 are decimal (0.065 -> 6.5%), otherwise already pct
  let pct = num;
  if (num > 100) {
    pct = num / 100;
  } else if (num < 1) {
    pct = num * 100;
  }
  if (!Number.isFinite(pct) || pct <= 0 || pct > maxReasonablePct) return null;
  return round2(pct);
}

function normalizeDecimalApyToPct(rawVal: unknown, maxReasonablePct = 200): number | null {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return null;
  const pct = num <= 2 ? num * 100 : num;
  if (!Number.isFinite(pct) || pct <= 0 || pct > maxReasonablePct) return null;
  return round2(pct);
}

async function fetchJupiterLendTokensMap(
  fetchFn: typeof fetch,
  timeoutMs: number,
  skipCache: boolean
): Promise<{ map: Map<string, JupiterLendTokenInfo>; degraded: boolean }> {
  if (!skipCache) {
    const cached = jupiterLendMetaCache.get('default');
    if (cached) return { map: cached, degraded: false };
  }
  const loader = async (): Promise<Map<string, JupiterLendTokenInfo>> => {
    const res = await fetchJsonSafe<Array<Record<string, unknown>>>(
      fetchFn,
      JUPITER_LEND_EARN_TOKENS_URL,
      { method: 'GET', headers: { Accept: 'application/json' } },
      Math.min(timeoutMs, 2_500)
    );
    if (!res.ok || !Array.isArray(res.data)) {
      throw new Error('jupiter_lend_unavailable');
    }
    const map = new Map<string, JupiterLendTokenInfo>();
    for (const item of res.data) {
      const mint = typeof item?.address === 'string' ? item.address.trim() : '';
      if (!mint) continue;
      const decimals =
        typeof item?.decimals === 'number' && Number.isInteger(item.decimals)
          ? item.decimals
          : 6;
      const assetObj =
        item?.asset && typeof item.asset === 'object'
          ? (item.asset as Record<string, unknown>)
          : undefined;
      const assetMint =
        typeof item?.assetAddress === 'string'
          ? item.assetAddress.trim()
          : typeof assetObj?.address === 'string'
          ? assetObj.address.trim()
          : '';
      const assetSymbol = sanitizeLabel(assetObj?.symbol ?? assetObj?.uiSymbol, 'TOKEN', 16);
      const symbol = sanitizeLabel(item?.symbol, `jl${assetSymbol}`, 20);
      const name = sanitizeLabel(item?.name, `Jupiter Lend ${assetSymbol}`, 40);
      const rawPrice = Number(assetObj?.price ?? NaN);
      const assetPriceUsd = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null;

      let convertToAssetsRatio: number | null = null;
      const convRaw = Number(item?.convertToAssets ?? NaN);
      if (Number.isFinite(convRaw) && convRaw > 0) {
        convertToAssetsRatio = convRaw / Math.pow(10, decimals);
      }

      // Jupiter Lend reports `totalRate = supplyRate + rewardsRate` in continuous APR bps (e.g. "327" -> 3.27% APR -> 3.32% APY)
      const parseJupLendRatePct = (raw: unknown): number | null => {
        if (raw === null || raw === undefined || raw === '') return null;
        const num = Number(raw);
        if (!Number.isFinite(num) || num < 0) return null;
        if (num === 0) return 0;
        const pct =
          typeof raw === 'string' && /^\d+$/.test(raw.trim())
            ? num / 100
            : normalizeRateToPct(num, 250);
        return pct !== null && pct >= 0 && pct <= 250 ? round2(pct) : null;
      };

      let aprPct: number | null = null;
      let baseAprPct: number | null = null;
      let rewardAprPct: number | null = null;
      let apyPct: number | null = null;

      if (item?.totalRate !== undefined || item?.supplyRate !== undefined) {
        const totApr = parseJupLendRatePct(item?.totalRate ?? item?.supplyRate);
        if (totApr !== null && totApr > 0) {
          aprPct = totApr;
          const supApr = parseJupLendRatePct(item?.supplyRate);
          const rewApr = parseJupLendRatePct(item?.rewardsRate);
          baseAprPct = supApr !== null ? supApr : totApr;
          rewardAprPct = rewApr !== null ? rewApr : 0;
          apyPct = aprToApyPct(aprPct, 'continuous');
        }
      } else if (item?.apy !== undefined) {
        const directApy = parseJupLendRatePct(item?.apy);
        if (directApy !== null && directApy > 0) {
          apyPct = directApy;
          aprPct = apyToAprPct(directApy, 'continuous');
          baseAprPct = aprPct;
          rewardAprPct = 0;
        }
      }

      map.set(mint, {
        mint,
        symbol,
        name,
        decimals,
        assetMint,
        assetSymbol,
        assetPriceUsd,
        convertToAssetsRatio,
        aprPct,
        baseAprPct,
        rewardAprPct,
        apyPct,
      });
    }
    return map;
  };

  try {
    if (skipCache) {
      const map = await loader();
      return { map, degraded: false };
    }
    const { value } = await jupiterLendCoalescer.run('default', loader, {
      cachePredicate: (m) => m.size > 0,
    });
    return { map: value, degraded: false };
  } catch {
    return { map: new Map(), degraded: true };
  }
}

async function fetchKaminoReservesMap(
  fetchFn: typeof fetch,
  timeoutMs: number,
  skipCache: boolean
): Promise<{ map: Map<string, KaminoReserveInfo>; degraded: boolean }> {
  if (!skipCache) {
    const cached = kaminoReservesMetaCache.get('default');
    if (cached) return { map: cached, degraded: false };
  }
  const loader = async (): Promise<Map<string, KaminoReserveInfo>> => {
    const res = await fetchJsonSafe<Array<Record<string, unknown>>>(
      fetchFn,
      KAMINO_MAIN_MARKET_RESERVES_URL,
      { method: 'GET', headers: { Accept: 'application/json' } },
      Math.min(timeoutMs, 2_500)
    );
    if (!res.ok || !Array.isArray(res.data)) {
      throw new Error('kamino_reserves_unavailable');
    }
    const map = new Map<string, KaminoReserveInfo>();
    for (const r of res.data) {
      const reserve = typeof r?.reserve === 'string' ? r.reserve.trim() : '';
      if (!reserve) continue;
      const liquidityToken = sanitizeLabel(r?.liquidityToken ?? r?.symbol, 'TOKEN', 20);
      const liquidityTokenMint =
        typeof r?.liquidityTokenMint === 'string' ? r.liquidityTokenMint.trim() : '';
      // Kamino `/reserves/metrics` reports continuously compounded APYs (verified vs borrowCurve in /metrics/history)
      const supplyApyPct = normalizeDecimalApyToPct(r?.supplyApy ?? r?.apy, 250);
      const supplyAprPct = supplyApyPct !== null ? apyToAprPct(supplyApyPct, 'continuous') : null;
      const borrowApyPct = normalizeDecimalApyToPct(r?.borrowApy, 250);
      const borrowAprPct = borrowApyPct !== null ? apyToAprPct(borrowApyPct, 'continuous') : null;
      const rawMaxLtv = Number(r?.maxLtv ?? NaN);
      const maxLtv = Number.isFinite(rawMaxLtv) && rawMaxLtv > 0 ? rawMaxLtv : null;
      const rawTvl = Number(r?.totalSupplyUsd ?? 0);
      map.set(reserve, {
        reserve,
        liquidityToken,
        liquidityTokenMint,
        supplyAprPct,
        supplyApyPct,
        borrowAprPct,
        borrowApyPct,
        maxLtv,
        totalSupplyUsd: Number.isFinite(rawTvl) && rawTvl > 0 ? rawTvl : 0,
      });
    }
    return map;
  };

  try {
    if (skipCache) {
      return { map: await loader(), degraded: false };
    }
    const { value } = await kaminoReservesCoalescer.run('default', loader, {
      cachePredicate: (m) => m.size > 0,
    });
    return { map: value, degraded: false };
  } catch {
    return { map: new Map(), degraded: true };
  }
}

async function fetchKaminoVaultsMap(
  fetchFn: typeof fetch,
  timeoutMs: number,
  skipCache: boolean
): Promise<{ map: Map<string, KaminoVaultInfo>; degraded: boolean }> {
  if (!skipCache) {
    const cached = kaminoVaultsMetaCache.get('default');
    if (cached) return { map: cached, degraded: false };
  }
  const loader = async (): Promise<Map<string, KaminoVaultInfo>> => {
    const res = await fetchJsonSafe<Array<Record<string, unknown>>>(
      fetchFn,
      KAMINO_KVAULTS_URL,
      { method: 'GET', headers: { Accept: 'application/json' } },
      Math.min(timeoutMs, 2_800)
    );
    if (!res.ok || !Array.isArray(res.data)) {
      throw new Error('kamino_vaults_unavailable');
    }
    const map = new Map<string, KaminoVaultInfo>();
    for (const v of res.data) {
      const address = typeof v?.address === 'string' ? v.address.trim() : '';
      const st =
        v?.state && typeof v.state === 'object' ? (v.state as Record<string, unknown>) : null;
      const sharesMint = typeof st?.sharesMint === 'string' ? st.sharesMint.trim() : '';
      const tokenMint = typeof st?.tokenMint === 'string' ? st.tokenMint.trim() : '';
      if (!address || !sharesMint || !tokenMint) continue;
      const tokenMintDecimals =
        typeof st?.tokenMintDecimals === 'number' ? st.tokenMintDecimals : 6;
      const sharesMintDecimals =
        typeof st?.sharesMintDecimals === 'number' ? st.sharesMintDecimals : tokenMintDecimals;
      const prevAum = Number(st?.prevAum ?? NaN);
      const sharesIssued = Number(st?.sharesIssued ?? NaN);
      let shareToUnderlyingRatio: number | null = null;
      if (
        Number.isFinite(prevAum) &&
        prevAum > 0 &&
        Number.isFinite(sharesIssued) &&
        sharesIssued > 0
      ) {
        const aumUi = prevAum / Math.pow(10, tokenMintDecimals);
        const sharesUi = sharesIssued / Math.pow(10, sharesMintDecimals);
        if (sharesUi > 0) {
          shareToUnderlyingRatio = aumUi / sharesUi;
        }
      }
      map.set(sharesMint, {
        address,
        name: sanitizeLabel(st?.name, 'Kamino Vault', 40),
        tokenMint,
        tokenMintDecimals,
        sharesMint,
        sharesMintDecimals,
        shareToUnderlyingRatio,
      });
    }
    return map;
  };

  try {
    if (skipCache) {
      return { map: await loader(), degraded: false };
    }
    const { value } = await kaminoVaultsCoalescer.run('default', loader, {
      cachePredicate: (m) => m.size > 0,
    });
    return { map: value, degraded: false };
  } catch {
    return { map: new Map(), degraded: true };
  }
}

async function fetchKaminoVaultMetrics(
  fetchFn: typeof fetch,
  vaultAddress: string,
  timeoutMs: number,
  skipCache: boolean
): Promise<{ apyPct: number | null; tokenPriceUsd: number | null; degraded: boolean }> {
  if (!skipCache) {
    const cached = kaminoVaultApyCache.get(vaultAddress);
    if (cached) return { ...cached, degraded: false };
  }
  const url = `${KAMINO_KVAULTS_URL}/${encodeURIComponent(vaultAddress)}/metrics`;
  const res = await fetchJsonSafe<Record<string, unknown>>(
    fetchFn,
    url,
    { method: 'GET', headers: { Accept: 'application/json' } },
    Math.min(timeoutMs, 2_000)
  );
  if (!res.ok || !res.data) {
    return { apyPct: null, tokenPriceUsd: null, degraded: true };
  }
  const apyPct =
    normalizeDecimalApyToPct(res.data.apy7d) ??
    normalizeDecimalApyToPct(res.data.apy24h) ??
    normalizeDecimalApyToPct(res.data.apy30d) ??
    normalizeDecimalApyToPct(res.data.apy);
  const rawPrice = Number(res.data.tokenPrice ?? NaN);
  const tokenPriceUsd = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null;
  const val = { apyPct, tokenPriceUsd };
  if (!skipCache) kaminoVaultApyCache.set(vaultAddress, val);
  return { ...val, degraded: false };
}

interface ParsedKaminoObligationLeg {
  reserveAddress: string;
  mint: string | null;
  symbol: string | null;
  amountUi: number;
  usdValue: number | null;
  isBorrow: boolean;
}

interface ParsedKaminoObligation {
  obligationAddress: string;
  deposits: ParsedKaminoObligationLeg[];
  borrows: ParsedKaminoObligationLeg[];
  totalDepositUsd: number;
  totalBorrowUsd: number;
  ltvPct: number | null;
  healthFactor: number | null;
}

function parseKaminoObligationsResponse(raw: unknown): ParsedKaminoObligation[] {
  if (!Array.isArray(raw)) return [];
  const obligations: ParsedKaminoObligation[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i] as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object') continue;
    const obligationAddress = sanitizeLabel(
      entry.obligationAddress ?? entry.address ?? `obligation-${i}`,
      `obligation-${i}`,
      64
    );
    const state =
      entry.state && typeof entry.state === 'object'
        ? (entry.state as Record<string, unknown>)
        : entry;
    const stats =
      entry.refreshedStats && typeof entry.refreshedStats === 'object'
        ? (entry.refreshedStats as Record<string, unknown>)
        : null;

    const rawDeposits = Array.isArray(state.deposits)
      ? state.deposits
      : Array.isArray(entry.deposits)
      ? entry.deposits
      : [];
    const rawBorrows = Array.isArray(state.borrows)
      ? state.borrows
      : Array.isArray(entry.borrows)
      ? entry.borrows
      : [];

    const deposits: ParsedKaminoObligationLeg[] = [];
    for (const d of rawDeposits as Array<Record<string, unknown>>) {
      const reserveAddress = typeof d?.depositReserve === 'string'
        ? d.depositReserve.trim()
        : typeof d?.reserveAddress === 'string'
        ? d.reserveAddress.trim()
        : typeof d?.reserve === 'string'
        ? d.reserve.trim()
        : '';
      if (!reserveAddress || reserveAddress === '11111111111111111111111111111111') continue;
      const marketVal = Number(d?.marketValueSf ?? d?.marketValueUsd ?? d?.usdValue ?? NaN);
      const usdVal =
        Number.isFinite(marketVal) && marketVal > 0
          ? marketVal > 1e15
            ? marketVal / Math.pow(2, 60)
            : marketVal
          : null;
      const amountUi = Number(d?.depositedAmountUi ?? d?.amountUi ?? d?.amount ?? 0);
      if ((usdVal === null || usdVal <= 0.001) && (!Number.isFinite(amountUi) || amountUi <= 0)) {
        continue;
      }
      deposits.push({
        reserveAddress,
        mint: typeof d?.mintAddress === 'string' ? d.mintAddress.trim() : typeof d?.mint === 'string' ? d.mint.trim() : null,
        symbol: typeof d?.symbol === 'string' ? sanitizeLabel(d.symbol, '', 16) || null : null,
        amountUi: Number.isFinite(amountUi) && amountUi > 0 ? amountUi : 0,
        usdValue: usdVal !== null ? round2(usdVal) : null,
        isBorrow: false,
      });
    }

    const borrows: ParsedKaminoObligationLeg[] = [];
    for (const b of rawBorrows as Array<Record<string, unknown>>) {
      const reserveAddress = typeof b?.borrowReserve === 'string'
        ? b.borrowReserve.trim()
        : typeof b?.reserveAddress === 'string'
        ? b.reserveAddress.trim()
        : typeof b?.reserve === 'string'
        ? b.reserve.trim()
        : '';
      if (!reserveAddress || reserveAddress === '11111111111111111111111111111111') continue;
      const marketVal = Number(b?.marketValueSf ?? b?.marketValueUsd ?? b?.usdValue ?? NaN);
      const usdVal =
        Number.isFinite(marketVal) && marketVal > 0
          ? marketVal > 1e15
            ? marketVal / Math.pow(2, 60)
            : marketVal
          : null;
      const amountUi = Number(b?.borrowedAmountUi ?? b?.amountUi ?? b?.amount ?? 0);
      if ((usdVal === null || usdVal <= 0.001) && (!Number.isFinite(amountUi) || amountUi <= 0)) {
        continue;
      }
      borrows.push({
        reserveAddress,
        mint: typeof b?.mintAddress === 'string' ? b.mintAddress.trim() : typeof b?.mint === 'string' ? b.mint.trim() : null,
        symbol: typeof b?.symbol === 'string' ? sanitizeLabel(b.symbol, '', 16) || null : null,
        amountUi: Number.isFinite(amountUi) && amountUi > 0 ? amountUi : 0,
        usdValue: usdVal !== null ? round2(usdVal) : null,
        isBorrow: true,
      });
    }

    if (deposits.length === 0 && borrows.length === 0) continue;

    const statsDepositUsd = Number(stats?.userTotalDeposit ?? NaN);
    const statsBorrowUsd = Number(stats?.userTotalBorrow ?? NaN);
    const totalDepositUsd =
      Number.isFinite(statsDepositUsd) && statsDepositUsd > 0
        ? round2(statsDepositUsd)
        : round2(deposits.reduce((s, d) => s + (d.usdValue ?? 0), 0));
    const totalBorrowUsd =
      Number.isFinite(statsBorrowUsd) && statsBorrowUsd >= 0
        ? round2(statsBorrowUsd)
        : round2(borrows.reduce((s, b) => s + (b.usdValue ?? 0), 0));

    const rawLtv = Number(stats?.loanToValue ?? NaN);
    const ltvPct =
      Number.isFinite(rawLtv) && rawLtv >= 0
        ? round2(rawLtv <= 1.5 ? rawLtv * 100 : rawLtv)
        : totalDepositUsd > 0 && totalBorrowUsd > 0
        ? round2((totalBorrowUsd / totalDepositUsd) * 100)
        : totalBorrowUsd === 0
        ? 0
        : null;

    const rawLiqLtv = Number(stats?.borrowLiquidationLimit ?? NaN);
    const rawLiqRatio = Number(stats?.liquidationLtv ?? NaN);
    let healthFactor: number | null = null;
    if (totalBorrowUsd > 0) {
      if (Number.isFinite(rawLiqLtv) && rawLiqLtv > 0) {
        healthFactor = round2(rawLiqLtv / totalBorrowUsd);
      } else if (Number.isFinite(rawLiqRatio) && rawLiqRatio > 0 && ltvPct !== null && ltvPct > 0) {
        const liqPct = rawLiqRatio <= 1.5 ? rawLiqRatio * 100 : rawLiqRatio;
        healthFactor = round2(liqPct / ltvPct);
      }
    }

    obligations.push({
      obligationAddress,
      deposits,
      borrows,
      totalDepositUsd,
      totalBorrowUsd,
      ltvPct,
      healthFactor,
    });
  }
  return obligations;
}

async function fetchKaminoUserObligations(
  fetchFn: typeof fetch,
  ownerAddress: string,
  timeoutMs: number
): Promise<{ obligations: ParsedKaminoObligation[]; degraded: boolean }> {
  const mainUrl = `https://api.kamino.finance/kamino-market/${KAMINO_MAIN_MARKET_ADDRESS}/users/${encodeURIComponent(ownerAddress)}/obligations`;
  const res = await fetchJsonSafe<unknown>(
    fetchFn,
    mainUrl,
    { method: 'GET', headers: { Accept: 'application/json' } },
    Math.min(timeoutMs, 2_500)
  );
  if (!res.ok) {
    return { obligations: [], degraded: true };
  }
  return { obligations: parseKaminoObligationsResponse(res.data), degraded: false };
}

interface RawProgramAccountEntry {
  pubkey?: string;
  account?: {
    data?: [string, string] | string;
  };
}

async function fetchMarginfiUserAccounts(
  fetchFn: typeof fetch,
  rpcUrls: string[],
  ownerAddress: string,
  timeoutMs: number
): Promise<{ accounts: DecodedMarginfiAccount[]; degraded: boolean }> {
  const res = await solanaRpcCallWithFailover<
    RawProgramAccountEntry[] | { value?: RawProgramAccountEntry[] }
  >(
    fetchFn,
    rpcUrls,
    'getProgramAccounts',
    [
      MARGINFI_PROGRAM_ID,
      {
        encoding: 'base64',
        commitment: 'confirmed',
        filters: [{ memcmp: { offset: 40, bytes: ownerAddress } }],
      },
    ],
    Math.min(timeoutMs, 3_200)
  );
  if (!res.ok) {
    return { accounts: [], degraded: true };
  }
  const rawList = Array.isArray(res.result)
    ? res.result
    : Array.isArray(res.result?.value)
    ? res.result.value
    : [];
  const accounts: DecodedMarginfiAccount[] = [];
  for (const item of rawList) {
    const pubkey = typeof item?.pubkey === 'string' ? item.pubkey.trim() : '';
    const rawData = item?.account?.data;
    const b64 = Array.isArray(rawData)
      ? typeof rawData[0] === 'string'
        ? rawData[0]
        : ''
      : typeof rawData === 'string'
      ? rawData
      : '';
    if (!pubkey || !b64) continue;
    const decoded = decodeMarginfiAccountData(pubkey, Buffer.from(b64, 'base64'));
    if (decoded && decoded.authority === ownerAddress && decoded.balances.length > 0) {
      accounts.push(decoded);
    }
  }
  return { accounts, degraded: false };
}

async function fetchMarginfiBanks(
  fetchFn: typeof fetch,
  rpcUrls: string[],
  bankAddresses: string[],
  timeoutMs: number,
  skipCache: boolean
): Promise<{ map: Map<string, DecodedMarginfiBank>; degraded: boolean }> {
  const map = new Map<string, DecodedMarginfiBank>();
  const unique = Array.from(new Set(bankAddresses.filter(Boolean)));
  if (unique.length === 0) return { map, degraded: false };

  const missing: string[] = [];
  for (const pk of unique) {
    if (!skipCache) {
      const cached = marginfiBankCache.get(pk);
      if (cached) {
        map.set(pk, cached);
        continue;
      }
    }
    missing.push(pk);
  }
  if (missing.length === 0) return { map, degraded: false };

  const res = await solanaRpcCallWithFailover<{
    value?: Array<{ data?: [string, string] | string } | null>;
  }>(
    fetchFn,
    rpcUrls,
    'getMultipleAccounts',
    [missing.slice(0, 64), { encoding: 'base64', commitment: 'confirmed' }],
    Math.min(timeoutMs, 3_000)
  );
  if (!res.ok || !Array.isArray(res.result?.value)) {
    return { map, degraded: true };
  }
  for (let i = 0; i < missing.length && i < res.result.value.length; i += 1) {
    const entry = res.result.value[i];
    const pk = missing[i];
    const rawData = entry?.data;
    const b64 = Array.isArray(rawData)
      ? typeof rawData[0] === 'string'
        ? rawData[0]
        : ''
      : typeof rawData === 'string'
      ? rawData
      : '';
    if (!b64) continue;
    const bank = decodeMarginfiBankData(pk, Buffer.from(b64, 'base64'));
    if (bank) {
      map.set(pk, bank);
      if (!skipCache) marginfiBankCache.set(pk, bank);
    }
  }
  return { map, degraded: map.size < unique.length };
}

async function fetchJupiterPerpsJlpApy(
  fetchFn: typeof fetch,
  timeoutMs: number,
  skipCache: boolean
): Promise<{ aprPct: number | null; apyPct: number | null; priceUsd: number | null }> {
  if (!skipCache) {
    const cached = jlpApyCache.get('default');
    if (cached) return cached;
  }
  const res = await fetchJsonSafe<Record<string, unknown>>(
    fetchFn,
    JUPITER_PERPS_JLP_INFO_URL,
    { method: 'GET', headers: { Accept: 'application/json' } },
    Math.min(timeoutMs, 2_200)
  );
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { aprPct: null, apyPct: null, priceUsd: null };
  }
  const rawApr = Number(res.data.jlpAprPct ?? NaN);
  const rawAprBps = Number(res.data.jlpAprBps ?? NaN);
  const rawApy = Number(res.data.jlpApyPct ?? NaN);
  const rawApyBps = Number(res.data.jlpApyBps ?? NaN);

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

  // Jupiter Perps compounds fees daily (verified: aprToApy(jlpAprPct, 'daily') === jlpApyPct)
  if (apyPct !== null && aprPct === null) {
    aprPct = apyToAprPct(apyPct, 'daily');
  } else if (aprPct !== null && apyPct === null) {
    apyPct = aprToApyPct(aprPct, 'daily');
  }
  if (apyPct !== null && apyPct > 250) {
    apyPct = null;
    aprPct = null;
  }

  const rawPrice = Number(res.data.jlpPriceUsdFormatted ?? NaN);
  const priceUsd = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null;
  if (apyPct !== null && !skipCache) {
    jlpApyCache.set('default', { aprPct, apyPct, priceUsd });
  }
  return { aprPct, apyPct, priceUsd };
}

async function fetchJupiterTokenMetaBatch(
  fetchFn: typeof fetch,
  mints: string[],
  timeoutMs: number,
  skipCache: boolean
): Promise<Map<string, { symbol: string; name: string }>> {
  const out = new Map<string, { symbol: string; name: string }>();
  const toQuery: string[] = [];
  for (const m of mints.slice(0, 12)) {
    if (!skipCache) {
      const cached = jupiterTokenMetaCache.get(m);
      if (cached) {
        out.set(m, cached);
        continue;
      }
    }
    toQuery.push(m);
  }
  if (toQuery.length === 0) return out;
  const url = `${JUPITER_TOKENS_V2_SEARCH_URL}?query=${encodeURIComponent(toQuery.join(','))}`;
  const res = await fetchJsonSafe<Array<Record<string, unknown>>>(
    fetchFn,
    url,
    { method: 'GET', headers: { Accept: 'application/json' } },
    Math.min(timeoutMs, 2_000)
  );
  if (!res.ok || !Array.isArray(res.data)) return out;
  const wanted = new Set(toQuery);
  for (const entry of res.data) {
    const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!id || !wanted.has(id)) continue;
    const symbol = sanitizeLabel(entry?.symbol, '', 16);
    const name = sanitizeLabel(entry?.name, symbol, 40);
    if (symbol) {
      const meta = { symbol, name: name || symbol };
      out.set(id, meta);
      if (!skipCache) jupiterTokenMetaCache.set(id, meta);
    }
  }
  return out;
}

async function fetchSanctumLstData(
  fetchFn: typeof fetch,
  mints: string[],
  timeoutMs: number,
  skipCache: boolean
): Promise<{
  solValues: Map<string, number>;
  apys: Map<string, number>;
  solValueDegraded: boolean;
  apyDegraded: boolean;
}> {
  const sortedMints = Array.from(new Set(mints)).sort();
  if (sortedMints.length === 0) {
    return { solValues: new Map(), apys: new Map(), solValueDegraded: false, apyDegraded: false };
  }
  const cacheKey = sortedMints.join(',');
  if (!skipCache) {
    const cached = sanctumLstMetaCache.get(cacheKey);
    if (cached) return cached;
  }

  const qs = sortedMints.map((m) => `lst=${encodeURIComponent(m)}`).join('&');
  const t = Math.min(timeoutMs, 2_500);

  const [svRes, apyRes] = await Promise.all([
    fetchJsonSafe<{ solValues?: Record<string, string | number> }>(
      fetchFn,
      `${SANCTUM_SOL_VALUE_URL}?${qs}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      t
    ),
    fetchJsonSafe<{ apys?: Record<string, number> }>(
      fetchFn,
      `${SANCTUM_APY_INCEPTION_URL}?${qs}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      t
    ),
  ]);

  const solValues = new Map<string, number>();
  const svObj = svRes.ok ? svRes.data?.solValues : null;
  if (svObj && typeof svObj === 'object') {
    for (const mint of sortedMints) {
      if (!Object.hasOwn(svObj, mint)) continue;
      const rawLamports = Number(svObj[mint]);
      if (Number.isFinite(rawLamports) && rawLamports > 0) {
        solValues.set(mint, round6(rawLamports / 1e9));
      }
    }
  }

  const apys = new Map<string, number>();
  const apyObj = apyRes.ok ? apyRes.data?.apys : null;
  if (apyObj && typeof apyObj === 'object') {
    for (const mint of sortedMints) {
      if (!Object.hasOwn(apyObj, mint)) continue;
      const pct = normalizeDecimalApyToPct(apyObj[mint]);
      if (pct !== null) {
        apys.set(mint, pct);
      }
    }
  }

  const result = {
    solValues,
    apys,
    solValueDegraded: !svRes.ok,
    apyDegraded: !apyRes.ok,
  };
  if (!skipCache && (!result.solValueDegraded || !result.apyDegraded)) {
    sanctumLstMetaCache.set(cacheKey, result);
  }
  return result;
}

async function fetchLstFallbackApys(
  fetchFn: typeof fetch,
  missingLstMints: string[],
  timeoutMs: number
): Promise<Map<string, { apyPct: number; source: SolanaPositionApySource }>> {
  const out = new Map<string, { apyPct: number; source: SolanaPositionApySource }>();
  const tasks: Array<Promise<void>> = [];
  const t = Math.min(timeoutMs, 2_200);

  if (missingLstMints.includes('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')) {
    tasks.push(
      fetchJsonSafe<{ apy?: Array<{ data?: number }> }>(
        fetchFn,
        JITO_STAKE_POOL_STATS_URL,
        { method: 'GET', headers: { Accept: 'application/json' } },
        t
      ).then((res) => {
        const arr = res.ok ? res.data?.apy : null;
        const latest = Array.isArray(arr) && arr.length > 0 ? arr[arr.length - 1]?.data : NaN;
        const pct = normalizeDecimalApyToPct(latest);
        if (pct !== null) {
          out.set('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', { apyPct: pct, source: 'jito' });
        }
      })
    );
  }

  if (missingLstMints.includes('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So')) {
    tasks.push(
      fetchJsonSafe<{ value?: number }>(
        fetchFn,
        MARINADE_APY_30D_URL,
        { method: 'GET', headers: { Accept: 'application/json' } },
        t
      ).then((res) => {
        const pct = normalizeDecimalApyToPct(res.ok ? res.data?.value : NaN);
        if (pct !== null) {
          out.set('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', {
            apyPct: pct,
            source: 'marinade',
          });
        }
      })
    );
  }

  if (missingLstMints.includes('bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1')) {
    tasks.push(
      fetchJsonSafe<{ apy?: number; total?: number }>(
        fetchFn,
        SOLBLAZE_APY_URL,
        { method: 'GET', headers: { Accept: 'application/json' } },
        t
      ).then((res) => {
        const raw = res.ok ? (res.data?.apy ?? res.data?.total) : NaN;
        const num = Number(raw);
        if (Number.isFinite(num) && num > 0 && num <= 100) {
          out.set('bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', {
            apyPct: round2(num),
            source: 'solblaze',
          });
        }
      })
    );
  }

  await Promise.all(tasks);
  return out;
}

async function fetchSaveReservesLive(
  fetchFn: typeof fetch,
  reserveIds: string[],
  timeoutMs: number,
  skipCache: boolean
): Promise<{ map: Map<string, SaveReserveLiveInfo>; degraded: boolean }> {
  const unique = Array.from(new Set(reserveIds)).sort();
  if (unique.length === 0) return { map: new Map(), degraded: false };
  const key = unique.join(',');
  if (!skipCache) {
    const cached = saveReservesMetaCache.get(key);
    if (cached) return { map: cached, degraded: false };
  }
  const url = `${SAVE_RESERVES_API_URL}?ids=${encodeURIComponent(unique.join(','))}`;
  const res = await fetchJsonSafe<{ results?: Array<Record<string, unknown>> }>(
    fetchFn,
    url,
    { method: 'GET', headers: { Accept: 'application/json' } },
    Math.min(timeoutMs, 2_500)
  );
  if (!res.ok || !Array.isArray(res.data?.results)) {
    return { map: new Map(), degraded: true };
  }
  const map = new Map<string, SaveReserveLiveInfo>();
  for (const item of res.data.results) {
    const reserve = item?.reserve as Record<string, unknown> | undefined;
    const collateral = reserve?.collateral as Record<string, unknown> | undefined;
    const liquidity = reserve?.liquidity as Record<string, unknown> | undefined;
    const rates = item?.rates as Record<string, unknown> | undefined;
    const collateralMint =
      typeof collateral?.mintPubkey === 'string' ? collateral.mintPubkey.trim() : '';
    const liquidityMint =
      typeof liquidity?.mintPubkey === 'string' ? liquidity.mintPubkey.trim() : '';
    if (!collateralMint) continue;
    const rawExch = Number(item?.cTokenExchangeRate ?? NaN);
    const cTokenExchangeRate = Number.isFinite(rawExch) && rawExch > 0 ? rawExch : null;
    const rawRate = Number(rates?.supplyInterest ?? NaN);
    const supplyApyPct =
      Number.isFinite(rawRate) && rawRate > 0 && rawRate <= 200 ? round2(rawRate) : null;
    map.set(collateralMint, {
      collateralMint,
      liquidityMint,
      cTokenExchangeRate,
      supplyApyPct,
    });
  }
  if (!skipCache && map.size > 0) saveReservesMetaCache.set(key, map);
  return { map, degraded: false };
}

async function fetchMeteoraVaultsLive(
  fetchFn: typeof fetch,
  timeoutMs: number,
  skipCache: boolean
): Promise<{ map: Map<string, MeteoraVaultLiveInfo>; degraded: boolean }> {
  if (!skipCache) {
    const cached = meteoraVaultsMetaCache.get('default');
    if (cached) return { map: cached, degraded: false };
  }
  const res = await fetchJsonSafe<Array<Record<string, unknown>>>(
    fetchFn,
    METEORA_VAULTS_INFO_URL,
    { method: 'GET', headers: { Accept: 'application/json' } },
    Math.min(timeoutMs, 2_500)
  );
  if (!res.ok || !Array.isArray(res.data)) {
    return { map: new Map(), degraded: true };
  }
  const map = new Map<string, MeteoraVaultLiveInfo>();
  for (const v of res.data) {
    const lpMint = typeof v?.lp_mint === 'string' ? v.lp_mint.trim() : '';
    const tokenAddress = typeof v?.token_address === 'string' ? v.token_address.trim() : '';
    if (!lpMint) continue;
    const rawVp = Number(v?.virtual_price ?? NaN);
    const virtualPrice = Number.isFinite(rawVp) && rawVp > 0 ? rawVp : null;
    const rawUsd = Number(v?.usd_rate ?? NaN);
    const usdRate = Number.isFinite(rawUsd) && rawUsd > 0 ? rawUsd : null;
    const rawApy =
      Number(v?.closest_apy ?? 0) > 0
        ? v?.closest_apy
        : Number(v?.average_apy ?? 0) > 0
        ? v?.average_apy
        : NaN;
    const apyPct = normalizeDecimalApyToPct(rawApy);
    map.set(lpMint, { lpMint, tokenAddress, virtualPrice, usdRate, apyPct });
  }
  if (!skipCache && map.size > 0) meteoraVaultsMetaCache.set('default', map);
  return { map, degraded: false };
}

async function fetchLiveSolanaTokenPrices(
  fetchFn: typeof fetch,
  mints: string[],
  opts: { timeoutMs: number; jupiterApiKey?: string }
): Promise<{
  prices: Map<string, { priceUsd: number; source: 'jupiter' | 'defillama'; symbol?: string }>;
  solPriceUsd: number | null;
  jupiterDegraded: boolean;
  defillamaDegraded: boolean;
}> {
  const prices = new Map<
    string,
    { priceUsd: number; source: 'jupiter' | 'defillama'; symbol?: string }
  >();
  const queryMints = Array.from(new Set([SOLANA_WSOL_MINT, ...mints.filter(Boolean)]));
  const priceTimeout = Math.min(opts.timeoutMs, 2_800);
  const apiKey = (opts.jupiterApiKey ?? process.env.JUPITER_API_KEY)?.trim();
  const jupBase = apiKey ? JUPITER_PRICE_V3_PRO_URL : JUPITER_PRICE_V3_LITE_URL;
  const jupHeaders: Record<string, string> = apiKey
    ? { Accept: 'application/json', 'x-api-key': apiKey }
    : { Accept: 'application/json' };

  let jupiterDegraded = false;
  let defillamaDegraded = false;

  // 1. Primary: Jupiter Price API v3 (chunks of 50 in parallel)
  const jupChunks: string[][] = [];
  for (let i = 0; i < queryMints.length; i += 50) {
    jupChunks.push(queryMints.slice(i, i + 50));
  }
  await Promise.all(
    jupChunks.map(async (chunk) => {
      const url = `${jupBase}?ids=${encodeURIComponent(chunk.join(','))}`;
      const res = await fetchJsonSafe<Record<string, unknown>>(
        fetchFn,
        url,
        { method: 'GET', headers: jupHeaders },
        priceTimeout
      );
      if (!res.ok || !res.data || typeof res.data !== 'object') {
        jupiterDegraded = true;
        return;
      }
      // Support both v3 top-level `{ [mint]: { usdPrice } }` and v2 `{ data: { [mint]: { price } } }`
      const container =
        res.data.data && typeof res.data.data === 'object' && !Array.isArray(res.data.data)
          ? (res.data.data as Record<string, Record<string, unknown> | null>)
          : (res.data as Record<string, Record<string, unknown> | null>);
      for (const mint of chunk) {
        if (!Object.hasOwn(container, mint)) continue;
        const entry = container[mint];
        const rawP = Number(entry?.usdPrice ?? entry?.price ?? NaN);
        if (Number.isFinite(rawP) && rawP > 0) {
          const sym =
            typeof entry?.mintSymbol === 'string' && entry.mintSymbol.trim()
              ? sanitizeLabel(entry.mintSymbol, '', 16) || undefined
              : undefined;
          prices.set(mint, { priceUsd: rawP, source: 'jupiter', symbol: sym });
        }
      }
    })
  );

  // 2. Fallback + symbol enrichment: DeFiLlama Coins API for any missing mints (chunks of 40)
  const missing = queryMints.filter((m) => !prices.has(m));
  if (missing.length > 0) {
    const llamaKeys = missing.map((m) =>
      m === SOLANA_WSOL_MINT ? 'coingecko:solana' : `solana:${m}`
    );
    const llamaChunks: Array<{ keys: string[]; mints: string[] }> = [];
    for (let i = 0; i < llamaKeys.length; i += 40) {
      llamaChunks.push({
        keys: llamaKeys.slice(i, i + 40),
        mints: missing.slice(i, i + 40),
      });
    }
    await Promise.all(
      llamaChunks.map(async ({ keys, mints: chunkMints }) => {
        const url = `${DEFILLAMA_COINS_CURRENT_URL}/${keys.map(encodeURIComponent).join(',')}`;
        const res = await fetchJsonSafe<{
          coins?: Record<string, { price?: number; symbol?: string }>;
        }>(fetchFn, url, { method: 'GET', headers: { Accept: 'application/json' } }, priceTimeout);
        if (!res.ok || !res.data?.coins || typeof res.data.coins !== 'object') {
          defillamaDegraded = true;
          return;
        }
        const coinsObj = res.data.coins;
        for (let j = 0; j < keys.length; j += 1) {
          const k = keys[j];
          const mint = chunkMints[j];
          if (!Object.hasOwn(coinsObj, k)) continue;
          const entry = coinsObj[k];
          const p = Number(entry?.price ?? NaN);
          if (Number.isFinite(p) && p > 0) {
            const sym =
              typeof entry?.symbol === 'string' && entry.symbol.trim()
                ? sanitizeLabel(entry.symbol, '', 16) || undefined
                : undefined;
            prices.set(mint, { priceUsd: p, source: 'defillama', symbol: sym });
          }
        }
      })
    );
  }

  return {
    prices,
    solPriceUsd: prices.get(SOLANA_WSOL_MINT)?.priceUsd ?? null,
    jupiterDegraded,
    defillamaDegraded,
  };
}

function normalizeIncomingTransfers(
  incoming?: SolanaIncomingTransferInput[],
  recentTxHashes?: string[]
): { items: SolanaIncomingTransferItem[]; txHashesToQuery: string[] } {
  const items: SolanaIncomingTransferItem[] = [];
  const seenSigs = new Set<string>();
  const txHashesToQuery: string[] = [];

  const isValidSolSig = (s: string): boolean => /^[1-9A-HJ-NP-Za-km-z]{32,128}$/.test(s);

  if (Array.isArray(incoming)) {
    for (let i = 0; i < Math.min(incoming.length, 20); i += 1) {
      const tr = incoming[i];
      if (!tr || typeof tr !== 'object') continue;
      const solTx =
        typeof tr.solanaTxHash === 'string' && isValidSolSig(tr.solanaTxHash.trim())
          ? tr.solanaTxHash.trim()
          : null;
      if (solTx && !seenSigs.has(solTx) && txHashesToQuery.length < 10) {
        seenSigs.add(solTx);
        txHashesToQuery.push(solTx);
      }
      const rawStatus = typeof tr.status === 'string' ? tr.status.trim().toLowerCase() : 'pending';
      const status: SolanaIncomingTransferItem['status'] =
        rawStatus === 'landed' || rawStatus === 'settled' || rawStatus === 'confirmed'
          ? 'settled'
          : rawStatus === 'attested'
          ? 'attested'
          : rawStatus === 'relaying' || rawStatus === 'confirming'
          ? 'relaying'
          : rawStatus === 'failed'
          ? 'failed'
          : 'pending';
      const rawAmt = Number(tr.amountUsd ?? NaN);
      items.push({
        id: sanitizeLabel(tr.id, `transfer-${i + 1}`, 48),
        bridge: sanitizeLabel(tr.bridge, 'bridge', 32),
        sourceChain: tr.sourceChain ? sanitizeLabel(tr.sourceChain, '', 24) || null : null,
        sourceTxHash: tr.sourceTxHash ? sanitizeLabel(tr.sourceTxHash, '', 96) || null : null,
        solanaTxHash: solTx,
        amountUsd: Number.isFinite(rawAmt) && rawAmt >= 0 ? round2(rawAmt) : null,
        assetSymbol: sanitizeLabel(tr.assetSymbol, 'USDC', 16),
        status,
        solanaConfirmation: null,
      });
    }
  }

  if (Array.isArray(recentTxHashes)) {
    for (const rawHash of recentTxHashes.slice(0, 10)) {
      if (typeof rawHash !== 'string') continue;
      const sig = rawHash.trim();
      if (!isValidSolSig(sig) || seenSigs.has(sig)) continue;
      seenSigs.add(sig);
      if (txHashesToQuery.length < 10) txHashesToQuery.push(sig);
      items.push({
        id: `tx-${sig.slice(0, 8)}`,
        bridge: 'solana_tx',
        sourceChain: null,
        sourceTxHash: null,
        solanaTxHash: sig,
        amountUsd: null,
        assetSymbol: 'SOL',
        status: 'pending',
        solanaConfirmation: null,
      });
    }
  }

  return { items, txHashesToQuery };
}

function computeYieldProjections(usdValue: number | null, apyPct: number | null): {
  daily: number | null;
  monthly: number | null;
  annual: number | null;
} {
  if (usdValue === null || apyPct === null || usdValue <= 0 || apyPct <= 0) {
    return { daily: null, monthly: null, annual: null };
  }
  const annual = round2((usdValue * apyPct) / 100);
  const monthly = round2(annual / 12);
  const daily = round4(annual / 365);
  return { daily, monthly, annual };
}

async function computeFreshSolanaPositionMonitor(
  ownerClean: string,
  opts: FetchSolanaPositionMonitorOptions,
  dustMaxUsd: number,
  cacheTtlMs: number,
  startedAt: number
): Promise<SolanaPositionMonitorResult> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_POSITION_MONITOR_TIMEOUT_MS;
  const rpcUrls =
    Array.isArray(opts.rpcUrls) && opts.rpcUrls.length > 0
      ? opts.rpcUrls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      : getDefaultSolanaRpcUrls();
  const skipMetaCache = Boolean(opts.skipCache || opts.fetchFn !== undefined);
  const includeEmptyAccounts = opts.includeEmptyAccounts !== false;
  const degradedSources = new Set<string>();

  const { items: incomingItems, txHashesToQuery } = normalizeIncomingTransfers(
    opts.incomingTransfers,
    opts.recentTxHashes
  );

  // Phase 1: Parallel on-chain Solana RPC (SOL + SPL Token + Token-2022 + Marginfi accounts + optional sig statuses)
  //          + Kamino user obligations + Jupiter Lend earn token metadata
  const [
    balanceRes,
    splTokenRes,
    token2022Res,
    sigStatusRes,
    kaminoObligationsRes,
    jupLendMetaRes,
    marginfiAccountsRes,
  ] = await Promise.all([
    solanaRpcCallWithFailover<{ context?: { slot?: number }; value?: number }>(
      fetchFn,
      rpcUrls,
      'getBalance',
      [ownerClean, { commitment: 'confirmed' }],
      timeoutMs
    ),
    solanaRpcCallWithFailover<{
      context?: { slot?: number };
      value?: RawParsedTokenAccountEntry[];
    }>(
      fetchFn,
      rpcUrls,
      'getTokenAccountsByOwner',
      [ownerClean, { programId: SPL_TOKEN_PROGRAM_BASE58 }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      timeoutMs
    ),
    solanaRpcCallWithFailover<{
      context?: { slot?: number };
      value?: RawParsedTokenAccountEntry[];
    }>(
      fetchFn,
      rpcUrls,
      'getTokenAccountsByOwner',
      [ownerClean, { programId: TOKEN_2022_PROGRAM_BASE58 }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      timeoutMs
    ),
    txHashesToQuery.length > 0
      ? solanaRpcCallWithFailover<{
          value?: Array<{
            confirmationStatus?: string;
            err?: unknown;
          } | null>;
        }>(
          fetchFn,
          rpcUrls,
          'getSignatureStatuses',
          [txHashesToQuery, { searchTransactionHistory: true }],
          timeoutMs
        )
      : Promise.resolve(null),
    fetchKaminoUserObligations(fetchFn, ownerClean, timeoutMs),
    fetchJupiterLendTokensMap(fetchFn, timeoutMs, skipMetaCache),
    fetchMarginfiUserAccounts(fetchFn, rpcUrls, ownerClean, timeoutMs),
  ]);

  if (kaminoObligationsRes.degraded) degradedSources.add('kamino_lending');
  if (jupLendMetaRes.degraded) degradedSources.add('jupiter_lend');
  if (marginfiAccountsRes.degraded) degradedSources.add('marginfi_lending');

  // If BOTH balance AND SPL Token RPC failed completely -> honest degraded snapshot (never fake!)
  if (!balanceRes.ok && !splTokenRes.ok) {
    degradedSources.add('solana_rpc');
    const fetchedAt = new Date((opts.nowMs ?? Date.now)()).toISOString();
    return {
      monitorVersion: SOLANA_POSITION_MONITOR_VERSION,
      address: ownerClean,
      protocolFeeBps: PROTOCOL_FEE_BPS,
      fetchedAt,
      slot: null,
      durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
      rpcEndpointRedacted: null,
      cacheHit: false,
      cacheAgeMs: 0,
      cacheTtlMs,
      isLiveOnChain: false,
      rpcUnavailable: true,
      degradedSources: Array.from(degradedSources),
      summary: {
        totalUsd: 0,
        liquidUsd: 0,
        stakedYieldUsd: 0,
        grossDefiUsd: 0,
        defiUsd: 0,
        yieldingUsd: 0,
        dustUsd: 0,
        totalDebtUsd: 0,
        annualBorrowCostUsd: 0,
        netAnnualYieldUsd: 0,
        solBalance: 0,
        usdcBalance: 0,
        hasUsdcAta: false,
        solPriceUsd: null,
        reclaimableRentLamports: 0,
        reclaimableRentSol: 0,
        reclaimableRentUsd: null,
        emptyTokenAccountsCount: 0,
        dustTokenAccountsCount: 0,
        totalPositionsCount: 0,
        yieldingPositionsCount: 0,
        weightedAvgAprPct: null,
        weightedAvgApyPct: null,
        projectedDailyYieldUsd: 0,
        projectedMonthlyYieldUsd: 0,
        projectedAnnualYieldUsd: 0,
      },
      positions: [],
      rentAccounts: {
        emptyCount: 0,
        dustCount: 0,
        reclaimableLamports: 0,
        reclaimableSol: 0,
        reclaimableUsd: null,
        accounts: [],
      },
      incomingTransfers: buildIncomingTransferSummary(incomingItems),
      recommendedActions: [],
    };
  }

  if (!balanceRes.ok) degradedSources.add('solana_balance_rpc');
  if (!splTokenRes.ok) degradedSources.add('solana_spl_rpc');
  if (!token2022Res.ok) degradedSources.add('solana_token_2022_rpc');

  const rpcEndpointRedacted = balanceRes.ok
    ? balanceRes.endpointRedacted
    : splTokenRes.ok
    ? splTokenRes.endpointRedacted
    : token2022Res.ok
    ? token2022Res.endpointRedacted
    : null;

  const candidateSlots = [
    balanceRes.ok ? balanceRes.result?.context?.slot : undefined,
    splTokenRes.ok ? splTokenRes.result?.context?.slot : undefined,
    token2022Res.ok ? token2022Res.result?.context?.slot : undefined,
  ].filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s > 0);
  const slot = candidateSlots.length > 0 ? Math.max(...candidateSlots) : null;

  const solLamports =
    balanceRes.ok && typeof balanceRes.result?.value === 'number' && balanceRes.result.value >= 0
      ? Math.round(balanceRes.result.value)
      : 0;
  const solBalance = round8(solLamports / 1e9);

  const parsedSplAccounts = splTokenRes.ok
    ? parseTokenAccounts(splTokenRes.result?.value, ownerClean, 'spl-token')
    : [];
  const parsed2022Accounts = token2022Res.ok
    ? parseTokenAccounts(token2022Res.result?.value, ownerClean, 'token-2022')
    : [];
  const allTokenAccounts = [...parsedSplAccounts, ...parsed2022Accounts];

  // Update incoming transfer confirmation statuses from live getSignatureStatuses
  if (sigStatusRes && sigStatusRes.ok && Array.isArray(sigStatusRes.result?.value)) {
    const statusBySig = new Map<
      string,
      'processed' | 'confirmed' | 'finalized' | 'failed' | 'not_found'
    >();
    for (let i = 0; i < txHashesToQuery.length; i += 1) {
      const st = sigStatusRes.result.value[i];
      const sig = txHashesToQuery[i];
      if (!st) {
        statusBySig.set(sig, 'not_found');
      } else if (st.err !== null && st.err !== undefined) {
        statusBySig.set(sig, 'failed');
      } else if (st.confirmationStatus === 'finalized') {
        statusBySig.set(sig, 'finalized');
      } else if (st.confirmationStatus === 'confirmed') {
        statusBySig.set(sig, 'confirmed');
      } else {
        statusBySig.set(sig, 'processed');
      }
    }
    for (const item of incomingItems) {
      if (!item.solanaTxHash) continue;
      const conf = statusBySig.get(item.solanaTxHash) ?? null;
      item.solanaConfirmation = conf;
      if (conf === 'finalized' || conf === 'confirmed') {
        item.status = 'settled';
      } else if (conf === 'failed') {
        item.status = 'failed';
      }
    }
  } else if (txHashesToQuery.length > 0 && sigStatusRes && !sigStatusRes.ok) {
    degradedSources.add('solana_signature_status_rpc');
  }

  // Partition token accounts into non-zero holdings vs empty closeable rent accounts
  const nonZeroAccounts: ParsedOnChainTokenAccount[] = [];
  const emptyRentAccounts: SolanaMonitorRentAccountItem[] = [];
  let hasUsdcAta = false;
  let usdcBalance = 0;

  for (const acc of allTokenAccounts) {
    if (acc.mint === SOLANA_USDC_MINT) {
      hasUsdcAta = true;
      usdcBalance += acc.uiAmount;
    }
    if (BigInt(acc.amountRaw) === 0n) {
      if (acc.closeable) {
        const known = SOLANA_KNOWN_ASSETS[acc.mint];
        emptyRentAccounts.push({
          tokenAccount: acc.tokenAccount,
          mint: acc.mint,
          programKind: acc.programKind,
          rentLamports: acc.rentLamports,
          rentSol: round8(acc.rentLamports / 1e9),
          kind: 'empty',
          symbol: known?.symbol ?? shortMint(acc.mint),
        });
      }
      continue;
    }
    nonZeroAccounts.push(acc);
  }
  usdcBalance = round6(usdcBalance);

  // Resolve Marginfi banks first when user has active Marginfi accounts so bank mints join Phase 2 pricing/LST/JLP fetches
  const marginfiBankAddresses = Array.from(
    new Set(
      marginfiAccountsRes.accounts.flatMap((a) => a.balances.map((b) => b.bankAddress))
    )
  );
  const marginfiBanksRes =
    marginfiBankAddresses.length > 0
      ? await fetchMarginfiBanks(fetchFn, rpcUrls, marginfiBankAddresses, timeoutMs, skipMetaCache)
      : { map: new Map<string, DecodedMarginfiBank>(), degraded: false };
  if (marginfiBanksRes.degraded) degradedSources.add('marginfi_lending');

  const marginfiBankMints = Array.from(
    new Set(Array.from(marginfiBanksRes.map.values()).map((b) => b.mint))
  );

  // Identify which optional live protocol feeds are actually needed for this wallet
  const heldMints = Array.from(new Set(nonZeroAccounts.map((a) => a.mint)));
  const allRelevantMints = Array.from(new Set([...heldMints, ...marginfiBankMints]));
  const heldLstMints = allRelevantMints.filter((m) => LST_MINTS.has(m));
  const hasJlpExposure = allRelevantMints.includes(SOLANA_JLP_MINT);
  const heldSaveReserveIds = heldMints
    .map((m) => SOLANA_KNOWN_ASSETS[m]?.saveReserveId)
    .filter((id): id is string => Boolean(id));
  const hasMeteoraVaults = heldMints.some((m) => SOLANA_KNOWN_ASSETS[m]?.protocolId === 'meteora');
  const unknownHeldMints = heldMints.filter(
    (m) => !Object.hasOwn(SOLANA_KNOWN_ASSETS, m) && !jupLendMetaRes.map.has(m)
  );
  const hasKaminoObligations = kaminoObligationsRes.obligations.length > 0;
  const hasReserveTokens = heldMints.includes(KAMINO_MAIN_USDC.collateral);

  // Include underlying mints of held Jupiter Lend / Save / Meteora / Marginfi tokens in price fetch
  const mintsToPrice = new Set<string>(allRelevantMints);
  for (const m of heldMints) {
    const jl = jupLendMetaRes.map.get(m);
    if (jl?.assetMint) mintsToPrice.add(jl.assetMint);
    const known = SOLANA_KNOWN_ASSETS[m];
    if (known?.underlyingMint) mintsToPrice.add(known.underlyingMint);
  }

  // Phase 2: Parallel live enrichment ONLY for protocols present in this wallet
  const [
    priceRes,
    sanctumRes,
    kaminoReservesRes,
    reserveSupply,
    kaminoVaultsRes,
    saveRes,
    meteoraRes,
    jlpInfoRes,
  ] = await Promise.all([
    fetchLiveSolanaTokenPrices(fetchFn, Array.from(mintsToPrice), {
      timeoutMs,
      jupiterApiKey: opts.jupiterApiKey,
    }),
    heldLstMints.length > 0
      ? fetchSanctumLstData(fetchFn, heldLstMints, timeoutMs, skipMetaCache)
      : Promise.resolve({
          solValues: new Map<string, number>(),
          apys: new Map<string, number>(),
          solValueDegraded: false,
          apyDegraded: false,
        }),
    hasKaminoObligations || hasReserveTokens
      ? fetchKaminoReservesMap(fetchFn, timeoutMs, skipMetaCache)
      : Promise.resolve({ map: new Map<string, KaminoReserveInfo>(), degraded: false }),
    hasReserveTokens
      ? solanaRpcCallWithFailover<{value:{amount:string;decimals:number}}>(fetchFn, rpcUrls, 'getTokenSupply',
          [KAMINO_MAIN_USDC.collateral,{commitment:'confirmed'}],timeoutMs)
      : null,
    unknownHeldMints.length > 0
      ? fetchKaminoVaultsMap(fetchFn, timeoutMs, skipMetaCache)
      : Promise.resolve({ map: new Map<string, KaminoVaultInfo>(), degraded: false }),
    heldSaveReserveIds.length > 0
      ? fetchSaveReservesLive(fetchFn, heldSaveReserveIds, timeoutMs, skipMetaCache)
      : Promise.resolve({ map: new Map<string, SaveReserveLiveInfo>(), degraded: false }),
    hasMeteoraVaults
      ? fetchMeteoraVaultsLive(fetchFn, timeoutMs, skipMetaCache)
      : Promise.resolve({ map: new Map<string, MeteoraVaultLiveInfo>(), degraded: false }),
    hasJlpExposure
      ? fetchJupiterPerpsJlpApy(fetchFn, timeoutMs, skipMetaCache)
      : Promise.resolve({ aprPct: null, apyPct: null, priceUsd: null }),
  ]);

  if (priceRes.jupiterDegraded) degradedSources.add('jupiter_price');
  if (priceRes.defillamaDegraded) degradedSources.add('defillama_prices');
  if (sanctumRes.solValueDegraded) degradedSources.add('sanctum_sol_value');
  if (sanctumRes.apyDegraded) degradedSources.add('sanctum_apy');
  if (kaminoReservesRes.degraded) degradedSources.add('kamino_reserves');
  if (kaminoVaultsRes.degraded) degradedSources.add('kamino_vaults');
  if (saveRes.degraded) degradedSources.add('save_lending');
  if (meteoraRes.degraded) degradedSources.add('meteora_vaults');

  // Optional fallback APYs for held JitoSOL/mSOL/bSOL ONLY if Sanctum APY was missing for them
  const missingLstApyMints = heldLstMints.filter((m) => !sanctumRes.apys.has(m));
  const matchedKaminoVaults: KaminoVaultInfo[] = [];
  for (const m of unknownHeldMints) {
    const kv = kaminoVaultsRes.map.get(m);
    if (kv) matchedKaminoVaults.push(kv);
  }
  const unknownPricedNoSymbol = allRelevantMints.filter((m) => {
    if (Object.hasOwn(SOLANA_KNOWN_ASSETS, m) || jupLendMetaRes.map.has(m) || kaminoVaultsRes.map.has(m)) {
      return false;
    }
    const pr = priceRes.prices.get(m);
    return Boolean(pr && !pr.symbol);
  });

  // Phase 2b: Parallel targeted fallbacks, Kamino kVault live APYs, & unknown-token symbol resolution
  const [lstFallbackApys, kaminoVaultMetricsEntries, jupTokenMetaMap] = await Promise.all([
    missingLstApyMints.length > 0
      ? fetchLstFallbackApys(fetchFn, missingLstApyMints, timeoutMs)
      : Promise.resolve(new Map<string, { apyPct: number; source: SolanaPositionApySource }>()),
    matchedKaminoVaults.length > 0
      ? Promise.all(
          matchedKaminoVaults.slice(0, 8).map(async (kv) => {
            const metrics = await fetchKaminoVaultMetrics(
              fetchFn,
              kv.address,
              timeoutMs,
              skipMetaCache
            );
            if (metrics.degraded) degradedSources.add('kamino_vault_metrics');
            return [kv.sharesMint, metrics] as const;
          })
        )
      : Promise.resolve([] as Array<readonly [string, { apyPct: number | null; tokenPriceUsd: number | null; degraded: boolean }]>),
    unknownPricedNoSymbol.length > 0
      ? fetchJupiterTokenMetaBatch(fetchFn, unknownPricedNoSymbol, timeoutMs, skipMetaCache)
      : Promise.resolve(new Map<string, { symbol: string; name: string }>()),
  ]);
  const kaminoVaultMetricsByMint = new Map(kaminoVaultMetricsEntries);

  // If Kamino kVault underlying mint wasn't in our price map yet, enrich from vault metrics tokenPrice
  const solPriceUsd = priceRes.solPriceUsd;

  const positions: SolanaPositionItem[] = [];
  const dustRentAccounts: SolanaMonitorRentAccountItem[] = [];

  // 1. Native SOL position
  if (solLamports > 0) {
    const solEntry = priceRes.prices.get(SOLANA_WSOL_MINT);
    const usdValue = solPriceUsd !== null ? round2(solBalance * solPriceUsd) : null;
    positions.push({
      id: 'native:sol',
      mint: SOLANA_WSOL_MINT,
      tokenAccount: null,
      programKind: 'native',
      symbol: 'SOL',
      name: 'Solana',
      protocol: 'Solana Native',
      protocolId: 'solana',
      logoKey: 'solana',
      category: 'token',
      categoryLabel: CATEGORY_LABELS.token,
      balanceUi: solBalance,
      balanceRaw: String(solLamports),
      decimals: 9,
      priceUsd: solPriceUsd !== null ? round4(solPriceUsd) : null,
      priceSource: solEntry ? solEntry.source : 'unavailable',
      usdValue,
      solExchangeRate: 1,
      solValue: solBalance,
      aprPct: null,
      apyPct: null,
      supplyAprPct: null,
      supplyApyPct: null,
      baseAprPct: null,
      rewardAprPct: null,
      compoundingModel: null,
      compoundingPeriodsPerYear: null,
      apySource: 'unavailable',
      projectedDailyYieldUsd: null,
      projectedMonthlyYieldUsd: null,
      projectedAnnualYieldUsd: null,
      isDust: false,
      isProtected: true,
      frozen: false,
      riskTier: 'low',
      healthStatus: 'none',
      healthFactor: null,
      ltvPct: null,
      debtUsd: null,
      appUrl: null,
      suggestedAction: null,
    });
  }

  // Count duplicate mints to ensure deterministic unique IDs
  const mintCounts = new Map<string, number>();
  for (const acc of nonZeroAccounts) {
    mintCounts.set(acc.mint, (mintCounts.get(acc.mint) ?? 0) + 1);
  }

  // 2. SPL Token & Token-2022 holdings (LSTs, Jupiter Lend, Kamino kVaults, Save cTokens, Stablecoins, Tokens)
  for (const acc of nonZeroAccounts) {
    const known = SOLANA_KNOWN_ASSETS[acc.mint];
    const jupLend = jupLendMetaRes.map.get(acc.mint);
    const kaminoVault = kaminoVaultsRes.map.get(acc.mint);
    const saveLive = saveRes.map.get(acc.mint);
    const meteoraLive = meteoraRes.map.get(acc.mint);
    const directPrice = priceRes.prices.get(acc.mint);

    const id =
      (mintCounts.get(acc.mint) ?? 1) > 1
        ? `spl:${acc.mint}:${acc.tokenAccount.slice(0, 6)}`
        : `spl:${acc.mint}`;

    const jupTokenMeta = jupTokenMetaMap.get(acc.mint);
    let symbol =
      known?.symbol ??
      jupLend?.symbol ??
      directPrice?.symbol ??
      jupTokenMeta?.symbol ??
      shortMint(acc.mint);
    let name = known?.name ?? jupLend?.name ?? jupTokenMeta?.name ?? symbol;
    let protocol = known?.protocol ?? (acc.programKind === 'token-2022' ? 'Token-2022' : 'Solana SPL');
    let protocolId = known?.protocolId ?? 'solana';
    let logoKey = known?.logoKey ?? 'solana';
    let category: SolanaPositionCategory = known?.category ?? 'token';
    let riskTier: 'low' | 'moderate' | 'elevated' = known?.riskTier ?? 'moderate';
    let isProtected = known?.isProtected ?? false;
    let appUrl = known?.appUrl ?? null;

    let priceUsd: number | null = directPrice ? directPrice.priceUsd : null;
    let priceSource: SolanaPositionPriceSource = directPrice ? directPrice.source : 'unavailable';
    let solExchangeRate: number | null = null;
    let solValue: number | null = null;
    let aprPct: number | null = null;
    let apyPct: number | null = null;
    let supplyAprPct: number | null = null;
    let supplyApyPct: number | null = null;
    let baseAprPct: number | null = null;
    let rewardAprPct: number | null = null;
    let compoundingModel: SolanaCompoundingModel | null = null;
    let apySource: SolanaPositionApySource = 'unavailable';

    // A) Liquid Staking Tokens (LSTs — compound per ~2.5-day Solana epoch, n = 146)
    if (category === 'liquid_staking') {
      const sanctumRate = sanctumRes.solValues.get(acc.mint) ?? null;
      if (sanctumRate !== null) {
        solExchangeRate = sanctumRate;
        solValue = round6(acc.uiAmount * sanctumRate);
        if (priceUsd === null && solPriceUsd !== null) {
          priceUsd = sanctumRate * solPriceUsd;
          priceSource = 'protocol';
        }
      } else if (priceUsd !== null && solPriceUsd !== null && solPriceUsd > 0) {
        solExchangeRate = round6(priceUsd / solPriceUsd);
        solValue = round6((acc.uiAmount * priceUsd) / solPriceUsd);
      }

      const sanctumApy = sanctumRes.apys.get(acc.mint) ?? null;
      if (sanctumApy !== null) {
        apyPct = sanctumApy;
        apySource = 'sanctum';
      } else {
        const fb = lstFallbackApys.get(acc.mint);
        if (fb) {
          apyPct = fb.apyPct;
          apySource = fb.source;
        }
      }
      if (apyPct !== null) {
        compoundingModel = 'epoch';
        aprPct = apyToAprPct(apyPct, 'epoch');
        baseAprPct = aprPct;
        rewardAprPct = 0;
      }
    }

    // B) Jupiter Lend Earn receipt tokens (jlUSDC, jlWSOL, jlUSDT, jlJupUSD — continuous APR -> APY)
    if (jupLend) {
      symbol = jupLend.symbol;
      name = jupLend.name;
      protocol = 'Jupiter Lend';
      protocolId = 'jupiter_lend';
      logoKey = 'jupiter';
      category = 'lending';
      isProtected = true;
      appUrl = 'https://jup.ag/lend/earn';
      riskTier = jupLend.assetMint === SOLANA_WSOL_MINT ? 'moderate' : 'low';

      const underlyingPrice =
        jupLend.assetPriceUsd ?? priceRes.prices.get(jupLend.assetMint)?.priceUsd ?? null;
      if (jupLend.convertToAssetsRatio !== null && underlyingPrice !== null) {
        priceUsd = jupLend.convertToAssetsRatio * underlyingPrice;
        priceSource = 'protocol';
      } else if (priceUsd === null && underlyingPrice !== null) {
        priceUsd = underlyingPrice;
        priceSource = 'protocol';
      }

      if (jupLend.apyPct !== null) {
        compoundingModel = 'continuous';
        apyPct = jupLend.apyPct;
        aprPct = jupLend.aprPct ?? apyToAprPct(jupLend.apyPct, 'continuous');
        supplyAprPct = aprPct;
        supplyApyPct = apyPct;
        baseAprPct = jupLend.baseAprPct ?? aprPct;
        rewardAprPct = jupLend.rewardAprPct ?? 0;
        apySource = 'jupiter_lend';
      }
    }

    // C) Save (Solend) cTokens (continuous slot-level compounding)
    if (saveLive) {
      const underlyingPrice = priceRes.prices.get(saveLive.liquidityMint)?.priceUsd ?? null;
      if (saveLive.cTokenExchangeRate !== null && underlyingPrice !== null) {
        priceUsd = saveLive.cTokenExchangeRate * underlyingPrice;
        priceSource = 'protocol';
      }
      if (saveLive.supplyApyPct !== null) {
        compoundingModel = 'continuous';
        apyPct = saveLive.supplyApyPct;
        aprPct = apyToAprPct(apyPct, 'continuous');
        supplyAprPct = aprPct;
        supplyApyPct = apyPct;
        baseAprPct = aprPct;
        rewardAprPct = 0;
        apySource = 'save';
      }
    }

    // A reserve cToken and a Prime vault share have different prices and exit paths.
    if (acc.mint === KAMINO_MAIN_USDC.collateral) {
      const reserve=kaminoReservesRes.map.get(KAMINO_MAIN_USDC.reserve);
      const supply=reserveSupply?.ok ? reserveSupply.result?.value : null;
      const issued=supply?.decimals===6 ? Number(supply.amount)/1e6 : 0;
      if (reserve?.liquidityTokenMint===SOLANA_USDC_MINT) {
        if (reserve.totalSupplyUsd>0 && Number.isFinite(issued) && issued>0) {
          priceUsd=reserve.totalSupplyUsd/issued;
          priceSource='protocol';
        }
        if (reserve.supplyApyPct!==null) {
          compoundingModel='continuous';
          supplyApyPct=apyPct=reserve.supplyApyPct;
          baseAprPct=supplyAprPct=aprPct=reserve.supplyAprPct;
          rewardAprPct=0;
          apySource='kamino';
        }
      }
      if (priceUsd===null||apyPct===null) degradedSources.add('kamino_reserves');
    }
    if (acc.mint === KAMINO_SHARES && !kaminoVault) {
      symbol='Kamino Prime shares';
      name='Kamino USDC Prime';
      protocol='Kamino Finance';
      protocolId=logoKey='kamino';
      category='lending';
      isProtected=true;
      appUrl='https://app.kamino.finance/earn';
    }
    // D) Kamino kVault Share Tokens (continuous compounding)
    if (kaminoVault) {
      const kvMetrics = kaminoVaultMetricsByMint.get(acc.mint);
      const underlyingKnown = SOLANA_KNOWN_ASSETS[kaminoVault.tokenMint];
      symbol = `k${underlyingKnown?.symbol ?? 'Vault'}`;
      name = kaminoVault.name;
      protocol = 'Kamino Finance';
      protocolId = 'kamino';
      logoKey = 'kamino';
      category = 'lending';
      isProtected = true;
      riskTier = underlyingKnown?.category === 'stablecoin' ? 'low' : 'moderate';
      appUrl = 'https://app.kamino.finance/liquidity';

      const underlyingPrice =
        kvMetrics?.tokenPriceUsd ?? priceRes.prices.get(kaminoVault.tokenMint)?.priceUsd ?? null;
      if (kaminoVault.shareToUnderlyingRatio !== null && underlyingPrice !== null) {
        priceUsd = kaminoVault.shareToUnderlyingRatio * underlyingPrice;
        priceSource = 'protocol';
      }
      if (kvMetrics?.apyPct !== null && kvMetrics?.apyPct !== undefined) {
        compoundingModel = 'continuous';
        apyPct = kvMetrics.apyPct;
        aprPct = apyToAprPct(apyPct, 'continuous');
        supplyAprPct = aprPct;
        supplyApyPct = apyPct;
        baseAprPct = aprPct;
        rewardAprPct = 0;
        apySource = 'kamino';
      }
    }

    // E) Meteora Dynamic Vault LP tokens (continuous auto-compounding)
    if (meteoraLive) {
      const underlyingPrice =
        meteoraLive.usdRate ?? priceRes.prices.get(meteoraLive.tokenAddress)?.priceUsd ?? null;
      if (meteoraLive.virtualPrice !== null && underlyingPrice !== null) {
        priceUsd = meteoraLive.virtualPrice * underlyingPrice;
        priceSource = 'protocol';
      }
      if (meteoraLive.apyPct !== null) {
        compoundingModel = 'continuous';
        apyPct = meteoraLive.apyPct;
        aprPct = apyToAprPct(apyPct, 'continuous');
        baseAprPct = aprPct;
        rewardAprPct = 0;
        apySource = 'meteora';
      }
    }

    // F) Jupiter Perps JLP live APR + APY enrichment (daily compounding, n = 365)
    if (acc.mint === SOLANA_JLP_MINT && apyPct === null && jlpInfoRes.apyPct !== null) {
      compoundingModel = 'daily';
      apyPct = jlpInfoRes.apyPct;
      aprPct = jlpInfoRes.aprPct ?? apyToAprPct(jlpInfoRes.apyPct, 'daily');
      baseAprPct = aprPct;
      rewardAprPct = 0;
      apySource = 'jupiter_perps';
      if (priceUsd === null && jlpInfoRes.priceUsd !== null) {
        priceUsd = jlpInfoRes.priceUsd;
        priceSource = 'protocol';
      }
    }

    const usdValue = priceUsd !== null ? round2(acc.uiAmount * priceUsd) : null;
    if (solValue === null && usdValue !== null && solPriceUsd !== null && solPriceUsd > 0) {
      solValue = round6(usdValue / solPriceUsd);
    }

    const isDust =
      !isProtected &&
      acc.closeable &&
      !acc.frozen &&
      category === 'token' &&
      usdValue !== null &&
      usdValue > 0 &&
      usdValue <= dustMaxUsd;

    if (isDust) {
      dustRentAccounts.push({
        tokenAccount: acc.tokenAccount,
        mint: acc.mint,
        programKind: acc.programKind,
        rentLamports: acc.rentLamports,
        rentSol: round8(acc.rentLamports / 1e9),
        kind: 'dust',
        symbol,
      });
    }

    const { daily, monthly, annual } = computeYieldProjections(usdValue, apyPct);

    let suggestedAction: SolanaPositionSuggestedAction | null = null;
    if (acc.mint === SOLANA_USDC_MINT && acc.uiAmount >= 10) {
      suggestedAction = {
        type: 'park_usdc',
        label: 'Park Idle USDC',
      };
    } else if (isDust) {
      suggestedAction = {
        type: 'sweep_dust',
        label: 'Sweep Dust',
      };
    } else if (appUrl && (category === 'lending' || category === 'liquidity' || category === 'liquid_staking')) {
      suggestedAction = {
        type: 'view_protocol',
        label: `Open ${protocol.split(' ')[0]}`,
        appUrl,
      };
    }

    positions.push({
      id,
      mint: acc.mint,
      tokenAccount: acc.tokenAccount,
      programKind: acc.programKind,
      symbol,
      name,
      protocol,
      protocolId,
      logoKey,
      category,
      categoryLabel: CATEGORY_LABELS[category],
      balanceUi: round6(acc.uiAmount),
      balanceRaw: acc.amountRaw,
      decimals: acc.decimals,
      priceUsd: priceUsd !== null ? formatPriceUsd(priceUsd) : null,
      priceSource,
      usdValue,
      solExchangeRate,
      solValue,
      aprPct,
      apyPct,
      supplyAprPct,
      supplyApyPct,
      baseAprPct,
      rewardAprPct,
      compoundingModel,
      compoundingPeriodsPerYear: compoundingModel ? compoundingPeriodsPerYear(compoundingModel) : null,
      apySource,
      projectedDailyYieldUsd: daily,
      projectedMonthlyYieldUsd: monthly,
      projectedAnnualYieldUsd: annual,
      isDust,
      isProtected,
      frozen: acc.frozen,
      riskTier,
      healthStatus: category === 'lending' ? 'healthy' : 'none',
      healthFactor: null,
      ltvPct: null,
      debtUsd: null,
      appUrl,
      suggestedAction,
    });
  }

  // 3. Kamino Main Market live lending obligations (deposits + debt/LTV/health, continuous APY <-> APR)
  let totalDebtUsd = 0;
  let isolatedBadDebtUsd = 0;
  let isolatedBadDebtAccountsCount = 0;
  let annualBorrowCostUsd = 0;
  for (const ob of kaminoObligationsRes.obligations) {
    totalDebtUsd += ob.totalBorrowUsd;
    const kaminoBorrowParts: string[] = [];
    let kaminoBorrowApyNum = 0;
    let kaminoBorrowAprNum = 0;
    let kaminoBorrowDen = 0;
    for (const b of ob.borrows) {
      const bReserve = kaminoReservesRes.map.get(b.reserveAddress);
      const bSym =
        b.symbol ??
        bReserve?.liquidityToken ??
        (b.mint ? SOLANA_KNOWN_ASSETS[b.mint]?.symbol : null) ??
        shortMint(b.mint ?? b.reserveAddress);
      const bApy = bReserve?.borrowApyPct ?? null;
      const bApr = bReserve?.borrowAprPct ?? (bApy !== null ? apyToAprPct(bApy, 'continuous') : null);
      if (b.usdValue !== null && b.usdValue > 0 && bApy !== null && bApy > 0) {
        kaminoBorrowApyNum += b.usdValue * bApy;
        kaminoBorrowAprNum += b.usdValue * (bApr ?? bApy);
        kaminoBorrowDen += b.usdValue;
        // Compounded APY accurately reflects annualized borrow cost
        annualBorrowCostUsd += (b.usdValue * bApy) / 100;
      }
      const amtStr = b.amountUi > 0 ? `${round2(b.amountUi).toLocaleString('en-US')} ${bSym}` : bSym;
      kaminoBorrowParts.push(
        bApr !== null && bApy !== null
          ? `${amtStr} @ ${bApr.toFixed(2)}% APR (${bApy.toFixed(2)}% APY)`
          : bApy !== null
          ? `${amtStr} @ ${bApy.toFixed(2)}% APY`
          : amtStr
      );
    }
    const kaminoBorrowApyPct =
      kaminoBorrowDen > 0 ? round2(kaminoBorrowApyNum / kaminoBorrowDen) : null;
    const kaminoBorrowAprPct =
      kaminoBorrowDen > 0 ? round2(kaminoBorrowAprNum / kaminoBorrowDen) : null;
    const kaminoBorrowSummary =
      kaminoBorrowParts.length > 0 ? `${kaminoBorrowParts.join(' + ')} borrowed` : null;

    const healthStatus: 'healthy' | 'caution' | 'at_risk' =
      ob.totalBorrowUsd <= 0
        ? 'healthy'
        : ob.healthFactor !== null && ob.healthFactor < 1.15
        ? 'at_risk'
        : ob.healthFactor !== null && ob.healthFactor < 1.5
        ? 'caution'
        : 'healthy';
    const riskTier: 'low' | 'moderate' | 'elevated' =
      healthStatus === 'at_risk'
        ? 'elevated'
        : healthStatus === 'caution' || ob.totalBorrowUsd > 0
        ? 'moderate'
        : 'low';

    for (let idx = 0; idx < ob.deposits.length; idx += 1) {
      const dep = ob.deposits[idx];
      const reserveMeta = kaminoReservesRes.map.get(dep.reserveAddress);
      const mint = dep.mint ?? reserveMeta?.liquidityTokenMint ?? dep.reserveAddress;
      const known = SOLANA_KNOWN_ASSETS[mint];
      const symbol = dep.symbol ?? reserveMeta?.liquidityToken ?? known?.symbol ?? shortMint(mint);
      const usdValue = dep.usdValue;
      const supplyApyPct = reserveMeta?.supplyApyPct ?? null;
      const supplyAprPct =
        reserveMeta?.supplyAprPct ??
        (supplyApyPct !== null ? apyToAprPct(supplyApyPct, 'continuous') : null);
      const apyPct = supplyApyPct;
      const aprPct = supplyAprPct;
      const priceUsd =
        priceRes.prices.get(mint)?.priceUsd ??
        (usdValue !== null && dep.amountUi > 0 ? usdValue / dep.amountUi : null);
      const balanceUi =
        dep.amountUi > 0
          ? round6(dep.amountUi)
          : usdValue !== null && priceUsd !== null && priceUsd > 0
          ? round6(usdValue / priceUsd)
          : 0;
      const { daily, monthly, annual } = computeYieldProjections(usdValue, apyPct);
      const attachDebt = idx === 0 && ob.totalBorrowUsd > 0;
      const netCarryApyPct =
        attachDebt && apyPct !== null && kaminoBorrowApyPct !== null && ob.ltvPct !== null
          ? computeLeveragedNetCarryPct(apyPct, kaminoBorrowApyPct, ob.ltvPct / 100)
          : null;

      positions.push({
        id: `kamino:${ob.obligationAddress.slice(0, 8)}:${dep.reserveAddress.slice(0, 8)}`,
        mint,
        tokenAccount: null,
        programKind: 'protocol',
        symbol,
        name: `Kamino ${symbol} Supply`,
        protocol: 'Kamino Finance',
        protocolId: 'kamino',
        logoKey: 'kamino',
        category: 'lending',
        categoryLabel: CATEGORY_LABELS.lending,
        balanceUi,
        balanceRaw: String(Math.round(balanceUi * 1e6)),
        decimals: 6,
        priceUsd: priceUsd !== null ? formatPriceUsd(priceUsd) : null,
        priceSource: priceUsd !== null ? 'protocol' : 'unavailable',
        usdValue,
        solExchangeRate: null,
        solValue:
          usdValue !== null && solPriceUsd !== null && solPriceUsd > 0
            ? round6(usdValue / solPriceUsd)
            : null,
        aprPct,
        apyPct,
        supplyAprPct,
        supplyApyPct,
        baseAprPct: supplyAprPct,
        rewardAprPct: supplyAprPct !== null ? 0 : null,
        compoundingModel: apyPct !== null || attachDebt ? 'continuous' : null,
        compoundingPeriodsPerYear: apyPct !== null || attachDebt ? 0 : null,
        apySource: apyPct !== null ? 'kamino' : 'unavailable',
        projectedDailyYieldUsd: daily,
        projectedMonthlyYieldUsd: monthly,
        projectedAnnualYieldUsd: annual,
        isDust: false,
        isProtected: true,
        frozen: false,
        riskTier,
        healthStatus,
        healthFactor: ob.healthFactor,
        ltvPct: ob.ltvPct,
        // Attach obligation total debt on first deposit row so callers see debt context without double-counting
        debtUsd: attachDebt ? ob.totalBorrowUsd : null,
        borrowAprPct: attachDebt ? kaminoBorrowAprPct : null,
        borrowApyPct: attachDebt ? kaminoBorrowApyPct : null,
        netCarryApyPct,
        borrowSummary: attachDebt ? kaminoBorrowSummary : null,
        netUsdValue: attachDebt ? round2(ob.totalDepositUsd - ob.totalBorrowUsd) : usdValue,
        emodeActive: false,
        accountAddress: ob.obligationAddress,
        appUrl: 'https://app.kamino.finance/lending',
        suggestedAction: {
          type: 'view_protocol',
          label: 'Manage Kamino',
          appUrl: 'https://app.kamino.finance/lending',
        },
      });
    }
  }

  // 4. Marginfi / Project 0 live on-chain lending & leveraged accounts (BankCache rates are continuous APR -> compounded APY)
  if (marginfiAccountsRes.accounts.length > 0 && marginfiBanksRes.map.size > 0) {
    const livePriceMap = new Map<string, number>();
    for (const [mint, entry] of priceRes.prices.entries()) {
      livePriceMap.set(mint, entry.priceUsd);
    }
    if (jlpInfoRes.priceUsd !== null && !livePriceMap.has(SOLANA_JLP_MINT)) {
      livePriceMap.set(SOLANA_JLP_MINT, jlpInfoRes.priceUsd);
    }

    for (const rawAcc of marginfiAccountsRes.accounts) {
      const evaluated = evaluateMarginfiAccount(rawAcc, marginfiBanksRes.map, livePriceMap);
      if (!evaluated) continue;
      if (evaluated.incompleteBanks) {
        degradedSources.add('marginfi_lending');
      }

      const isBadDebt = evaluated.isIsolatedBadDebt;
      if (isBadDebt) {
        isolatedBadDebtUsd += evaluated.totalBorrowUsd;
        isolatedBadDebtAccountsCount += 1;
      } else {
        totalDebtUsd += evaluated.totalBorrowUsd;
      }
      const borrowParts: string[] = [];
      let mfiBorrowApyNum = 0;
      let mfiBorrowDen = 0;
      for (const b of evaluated.borrows) {
        const bKnown = SOLANA_KNOWN_ASSETS[b.mint];
        const bMeta = jupTokenMetaMap.get(b.mint);
        const bSym = bKnown?.symbol ?? bMeta?.symbol ?? shortMint(b.mint);
        const legBorrowAprPct = b.borrowAprPct;
        const legBorrowApyPct =
          legBorrowAprPct !== null && legBorrowAprPct > 0
            ? aprToApyPct(legBorrowAprPct, 'continuous')
            : legBorrowAprPct === 0
            ? 0
            : null;
        if (!isBadDebt && b.usdValue !== null && b.usdValue > 0 && legBorrowApyPct !== null && legBorrowApyPct > 0) {
          // Use compounded borrow APY for accurate annualized borrow cost & net carry
          annualBorrowCostUsd += (b.usdValue * legBorrowApyPct) / 100;
          mfiBorrowApyNum += b.usdValue * legBorrowApyPct;
          mfiBorrowDen += b.usdValue;
        }
        const amtStr = `${round2(b.amountUi).toLocaleString('en-US')} ${bSym}`;
        borrowParts.push(
          legBorrowAprPct !== null && legBorrowAprPct > 0 && legBorrowApyPct !== null
            ? `${amtStr} @ ${legBorrowAprPct.toFixed(2)}% APR (${legBorrowApyPct.toFixed(2)}% APY)`
            : amtStr
        );
      }
      const borrowSummary =
        borrowParts.length > 0
          ? isBadDebt
            ? `Isolated bad debt (${borrowParts.join(' + ')}) · non-recourse (excluded from net equity)`
            : `${borrowParts.join(' + ')} borrowed`
          : null;
      const marginfiBorrowAprPct = evaluated.weightedBorrowAprPct;
      const marginfiBorrowApyPct =
        mfiBorrowDen > 0
          ? round2(mfiBorrowApyNum / mfiBorrowDen)
          : marginfiBorrowAprPct !== null && marginfiBorrowAprPct > 0
          ? aprToApyPct(marginfiBorrowAprPct, 'continuous')
          : null;

      const riskTier: 'low' | 'moderate' | 'elevated' = isBadDebt
        ? 'low'
        : evaluated.healthStatus === 'at_risk'
        ? 'elevated'
        : evaluated.healthStatus === 'caution' || evaluated.totalBorrowUsd > 0
        ? 'moderate'
        : 'low';

      for (let idx = 0; idx < evaluated.deposits.length; idx += 1) {
        const dep = evaluated.deposits[idx];
        const known = SOLANA_KNOWN_ASSETS[dep.mint];
        const tokenMeta = jupTokenMetaMap.get(dep.mint);
        const symbol = known?.symbol ?? tokenMeta?.symbol ?? shortMint(dep.mint);
        const usdValue = dep.usdValue;

        // Marginfi BankCache lending rate is continuous APR -> compound continuously for exact supplyApyPct
        const supplyAprPct = dep.supplyAprPct;
        const supplyApyPct =
          supplyAprPct !== null && supplyAprPct > 0
            ? aprToApyPct(supplyAprPct, 'continuous')
            : supplyAprPct === 0
            ? 0
            : null;
        const supplyAprVal = supplyAprPct ?? 0;
        const supplyApyVal = supplyApyPct ?? 0;

        let underlyingApy = 0;
        let underlyingApr = 0;
        let compModel: SolanaCompoundingModel = 'continuous';
        let apySource: SolanaPositionApySource = supplyAprVal > 0 ? 'marginfi' : 'unavailable';
        if (dep.mint === SOLANA_JLP_MINT && jlpInfoRes.apyPct !== null) {
          underlyingApy = jlpInfoRes.apyPct;
          underlyingApr = jlpInfoRes.aprPct ?? apyToAprPct(jlpInfoRes.apyPct, 'daily');
          compModel = 'daily';
          apySource = 'jupiter_perps';
        } else if (LST_MINTS.has(dep.mint)) {
          const sApy = sanctumRes.apys.get(dep.mint) ?? lstFallbackApys.get(dep.mint)?.apyPct ?? null;
          if (sApy !== null) {
            underlyingApy = sApy;
            underlyingApr = apyToAprPct(sApy, 'epoch');
            compModel = 'epoch';
            apySource = sanctumRes.apys.has(dep.mint)
              ? 'sanctum'
              : (lstFallbackApys.get(dep.mint)?.source ?? 'sanctum');
          }
        }
        const combinedApyRaw =
          supplyApyVal > 0 || underlyingApy > 0
            ? ((1 + supplyApyVal / 100) * (1 + underlyingApy / 100) - 1) * 100
            : 0;
        const combinedApy = combinedApyRaw > 0 ? round2(combinedApyRaw) : null;
        const combinedApr =
          supplyAprVal + underlyingApr > 0 ? round2(supplyAprVal + underlyingApr) : null;
        const { daily, monthly, annual } = computeYieldProjections(usdValue, combinedApy);
        const attachDebt = idx === 0 && evaluated.totalBorrowUsd > 0;
        const netCarryApyPct =
          attachDebt &&
          combinedApy !== null &&
          marginfiBorrowApyPct !== null &&
          evaluated.ltvPct !== null
            ? computeLeveragedNetCarryPct(combinedApy, marginfiBorrowApyPct, evaluated.ltvPct / 100)
            : null;

        positions.push({
          id: `marginfi:${evaluated.accountAddress.slice(0, 8)}:${dep.bankAddress.slice(0, 8)}`,
          mint: dep.mint,
          tokenAccount: null,
          programKind: 'protocol',
          symbol,
          name: `Marginfi ${symbol} Collateral`,
          protocol: 'Marginfi (Project 0)',
          protocolId: 'marginfi',
          logoKey: known?.logoKey ?? 'solana',
          category: 'lending',
          categoryLabel: CATEGORY_LABELS.lending,
          balanceUi: dep.amountUi,
          balanceRaw: dep.amountRaw,
          decimals: dep.decimals,
          priceUsd: dep.priceUsd !== null ? formatPriceUsd(dep.priceUsd) : null,
          priceSource: livePriceMap.has(dep.mint)
            ? (priceRes.prices.get(dep.mint)?.source ?? 'protocol')
            : dep.oraclePriceUsd !== null
            ? 'protocol'
            : 'unavailable',
          usdValue,
          solExchangeRate: null,
          solValue:
            usdValue !== null && solPriceUsd !== null && solPriceUsd > 0
              ? round6(usdValue / solPriceUsd)
              : null,
          aprPct: combinedApr,
          apyPct: combinedApy,
          supplyAprPct,
          supplyApyPct,
          baseAprPct: combinedApr,
          rewardAprPct: combinedApr !== null ? 0 : null,
          compoundingModel: combinedApy !== null || attachDebt ? compModel : null,
          compoundingPeriodsPerYear:
            combinedApy !== null || attachDebt ? compoundingPeriodsPerYear(compModel) : null,
          apySource,
          projectedDailyYieldUsd: daily,
          projectedMonthlyYieldUsd: monthly,
          projectedAnnualYieldUsd: annual,
          isDust: false,
          isProtected: true,
          frozen: false,
          riskTier,
          healthStatus: isBadDebt ? 'none' : evaluated.healthStatus,
          healthFactor: isBadDebt ? null : evaluated.healthFactor,
          ltvPct: isBadDebt ? null : evaluated.ltvPct,
          debtUsd: attachDebt ? evaluated.totalBorrowUsd : null,
          borrowAprPct: attachDebt ? marginfiBorrowAprPct : null,
          borrowApyPct: attachDebt ? marginfiBorrowApyPct : null,
          netCarryApyPct: isBadDebt ? null : netCarryApyPct,
          borrowSummary: attachDebt ? borrowSummary : null,
          netUsdValue: isBadDebt ? 0 : attachDebt ? evaluated.netEquityUsd : usdValue,
          isIsolatedBadDebt: isBadDebt || undefined,
          emodeActive: evaluated.emodeActive,
          accountAddress: evaluated.accountAddress,
          appUrl: 'https://app.0.xyz/',
          suggestedAction: {
            type: 'view_protocol',
            label: 'Manage Marginfi',
            appUrl: 'https://app.0.xyz/',
          },
        });
      }
    }
  }
  totalDebtUsd = round2(totalDebtUsd);
  isolatedBadDebtUsd = round2(isolatedBadDebtUsd);
  annualBorrowCostUsd = round2(annualBorrowCostUsd);

  // Deterministic ordering: highest USD value first, then yielding > liquid, then symbol
  positions.sort((a, b) => {
    const va = a.usdValue ?? -1;
    const vb = b.usdValue ?? -1;
    if (vb !== va) return vb - va;
    const ya = a.apyPct !== null ? 1 : 0;
    const yb = b.apyPct !== null ? 1 : 0;
    if (yb !== ya) return yb - ya;
    return a.symbol.localeCompare(b.symbol);
  });

  // Portfolio summary rollups (single pass)
  let liquidUsd = 0;
  let stakedYieldUsd = 0;
  let grossDefiUsd = 0;
  let dustUsd = 0;
  let yieldingPositionsCount = 0;
  let weightedApyNumerator = 0;
  let weightedApyDenominator = 0;
  let weightedAprNumerator = 0;
  let weightedAprDenominator = 0;
  let projectedAnnualYieldUsd = 0;

  for (const p of positions) {
    const val = p.usdValue ?? 0;
    if (p.category === 'liquid_staking') {
      stakedYieldUsd += val;
      if (val >= 0.01) yieldingPositionsCount += 1;
    } else if (p.category === 'lending' || p.category === 'liquidity') {
      grossDefiUsd += val;
      if (val >= 0.01) yieldingPositionsCount += 1;
    } else if (p.isDust) {
      dustUsd += val;
    } else {
      liquidUsd += val;
    }

    if (p.usdValue !== null && p.usdValue >= 0.01 && p.apyPct !== null && p.apyPct > 0) {
      weightedApyNumerator += p.usdValue * p.apyPct;
      weightedApyDenominator += p.usdValue;
      projectedAnnualYieldUsd += (p.usdValue * p.apyPct) / 100;
    }
    if (p.usdValue !== null && p.usdValue >= 0.01 && p.aprPct !== null && p.aprPct !== undefined && p.aprPct > 0) {
      weightedAprNumerator += p.usdValue * p.aprPct;
      weightedAprDenominator += p.usdValue;
    }
  }

  liquidUsd = round2(liquidUsd);
  stakedYieldUsd = round2(stakedYieldUsd);
  grossDefiUsd = round2(grossDefiUsd);
  const defiUsd = round2(Math.max(0, grossDefiUsd - totalDebtUsd));
  const yieldingUsd = round2(stakedYieldUsd + defiUsd);
  dustUsd = round2(dustUsd);
  const totalUsd = round2(liquidUsd + stakedYieldUsd + defiUsd + dustUsd);
  const weightedAvgApyPct =
    weightedApyDenominator > 0 ? round2(weightedApyNumerator / weightedApyDenominator) : null;
  const weightedAvgAprPct =
    weightedAprDenominator > 0 ? round2(weightedAprNumerator / weightedAprDenominator) : null;
  projectedAnnualYieldUsd = round2(projectedAnnualYieldUsd);
  const netAnnualYieldUsd = round2(projectedAnnualYieldUsd - annualBorrowCostUsd);
  const projectedMonthlyYieldUsd = round2(projectedAnnualYieldUsd / 12);
  const projectedDailyYieldUsd = round4(projectedAnnualYieldUsd / 365);

  // Rent accounts summary (empty closeable accounts are immediately reclaimable via CloseAccount)
  const reclaimableRentLamports = emptyRentAccounts.reduce((s, a) => s + a.rentLamports, 0);
  const reclaimableRentSol = round8(reclaimableRentLamports / 1e9);
  const reclaimableRentUsd =
    solPriceUsd !== null ? round2(reclaimableRentSol * solPriceUsd) : null;

  const dustRentLamports = dustRentAccounts.reduce((s, a) => s + a.rentLamports, 0);
  const dustRentSol = round8(dustRentLamports / 1e9);
  const dustRentUsd = solPriceUsd !== null ? round2(dustRentSol * solPriceUsd) : null;

  const combinedRentAccounts = includeEmptyAccounts
    ? [...emptyRentAccounts, ...dustRentAccounts]
    : [...dustRentAccounts];

  // Prioritized 1-tap recommended actions
  const recommendedActions: SolanaMonitorRecommendedAction[] = [];
  if (emptyRentAccounts.length > 0) {
    recommendedActions.push({
      id: 'reclaim_rent',
      type: 'reclaim_rent',
      label: 'Reclaim Rent',
      detail: `Close ${emptyRentAccounts.length} empty token ${emptyRentAccounts.length === 1 ? 'account' : 'accounts'} (+${reclaimableRentSol.toFixed(4)} SOL)`,
      estimatedValueUsd: reclaimableRentUsd,
      estimatedSol: reclaimableRentSol,
      priority: 1,
    });
  }
  if (usdcBalance >= 10) {
    recommendedActions.push({
      id: 'park_usdc',
      type: 'park_usdc',
      label: 'Park Idle USDC',
      detail: `Review lending options for $${round2(usdcBalance).toLocaleString('en-US')} in idle USDC. Capital is at risk.`,
      estimatedValueUsd: round2(usdcBalance),
      estimatedSol: null,
      priority: 2,
    });
  }
  if (dustRentAccounts.length > 0) {
    recommendedActions.push({
      id: 'sweep_dust',
      type: 'sweep_dust',
      label: 'Sweep SPL Dust',
      detail: `Consolidate ${dustRentAccounts.length} dust ${dustRentAccounts.length === 1 ? 'token' : 'tokens'} + reclaim rent`,
      estimatedValueUsd: round2(dustUsd + (dustRentUsd ?? 0)),
      estimatedSol: dustRentSol,
      priority: 3,
    });
  }
  recommendedActions.sort((a, b) => a.priority - b.priority);

  const fetchedAt = new Date((opts.nowMs ?? Date.now)()).toISOString();
  return {
    monitorVersion: SOLANA_POSITION_MONITOR_VERSION,
    address: ownerClean,
    protocolFeeBps: PROTOCOL_FEE_BPS,
    fetchedAt,
    slot,
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
    rpcEndpointRedacted,
    cacheHit: false,
    cacheAgeMs: 0,
    cacheTtlMs,
    isLiveOnChain: true,
    rpcUnavailable: false,
    degradedSources: Array.from(degradedSources),
    summary: {
      totalUsd,
      liquidUsd,
      stakedYieldUsd,
      grossDefiUsd,
      defiUsd,
      yieldingUsd,
      dustUsd,
      totalDebtUsd,
      isolatedBadDebtUsd,
      isolatedBadDebtAccountsCount,
      annualBorrowCostUsd,
      netAnnualYieldUsd,
      solBalance,
      usdcBalance,
      hasUsdcAta,
      solPriceUsd: solPriceUsd !== null ? round4(solPriceUsd) : null,
      reclaimableRentLamports,
      reclaimableRentSol,
      reclaimableRentUsd,
      emptyTokenAccountsCount: emptyRentAccounts.length,
      dustTokenAccountsCount: dustRentAccounts.length,
      totalPositionsCount: positions.length,
      yieldingPositionsCount,
      weightedAvgAprPct,
      weightedAvgApyPct,
      projectedDailyYieldUsd,
      projectedMonthlyYieldUsd,
      projectedAnnualYieldUsd,
    },
    positions,
    rentAccounts: {
      emptyCount: emptyRentAccounts.length,
      dustCount: dustRentAccounts.length,
      reclaimableLamports: reclaimableRentLamports,
      reclaimableSol: reclaimableRentSol,
      reclaimableUsd: reclaimableRentUsd,
      accounts: combinedRentAccounts,
    },
    incomingTransfers: buildIncomingTransferSummary(incomingItems),
    recommendedActions,
  };
}

function buildIncomingTransferSummary(items: SolanaIncomingTransferItem[]): {
  pendingCount: number;
  attestedCount: number;
  settledCount: number;
  failedCount: number;
  totalPendingUsd: number;
  items: SolanaIncomingTransferItem[];
} {
  let pendingCount = 0;
  let attestedCount = 0;
  let settledCount = 0;
  let failedCount = 0;
  let totalPendingUsd = 0;
  for (const item of items) {
    if (item.status === 'settled') {
      settledCount += 1;
    } else if (item.status === 'failed') {
      failedCount += 1;
    } else if (item.status === 'attested') {
      attestedCount += 1;
      totalPendingUsd += item.amountUsd ?? 0;
    } else {
      pendingCount += 1;
      totalPendingUsd += item.amountUsd ?? 0;
    }
  }
  return {
    pendingCount,
    attestedCount,
    settledCount,
    failedCount,
    totalPendingUsd: round2(totalPendingUsd),
    items,
  };
}

/**
 * Converts a full `SolanaPositionMonitorResult` into the lightweight summary payload
 * embedded inside `POST /api/solana/overview`.
 */
export function toPositionMonitorOverviewPayload(
  result: SolanaPositionMonitorResult
): SolanaPositionMonitorOverviewPayload {
  return {
    fetchedAt: result.fetchedAt,
    slot: result.slot,
    rpcEndpointRedacted: result.rpcEndpointRedacted,
    cacheHit: result.cacheHit,
    isLiveOnChain: result.isLiveOnChain,
    degradedSources: result.degradedSources,
    protocolFeeBps: result.protocolFeeBps,
    summary: result.summary,
    topPositions: result.positions.slice(0, 8),
    recommendedActions: result.recommendedActions,
  };
}

/**
 * Fetches a comprehensive, live on-chain Solana Position Monitor snapshot for any valid
 * Solana base58 pubkey, with 15s SWR caching, in-flight request coalescing, multi-RPC
 * failover, and strict zero-fabrication degradation semantics.
 */
export async function fetchSolanaPositionMonitor(
  opts: FetchSolanaPositionMonitorOptions
): Promise<SolanaPositionMonitorResult> {
  const startedAt = performance.now();
  const ownerClean = validateSolanaMonitorAddress(opts.address);

  const dustMaxUsd = opts.dustMaxUsd ?? DEFAULT_POSITION_MONITOR_DUST_MAX_USD;
  if (
    typeof dustMaxUsd !== 'number' ||
    !Number.isFinite(dustMaxUsd) ||
    dustMaxUsd <= 0 ||
    dustMaxUsd > 5_000
  ) {
    throw new Error('dustMaxUsd must be a finite number between 0 and 5000.');
  }

  const cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_POSITION_MONITOR_CACHE_TTL_MS;
  const swrMs = opts.swrMs ?? DEFAULT_POSITION_MONITOR_SWR_MS;
  const nowFn = opts.nowMs ?? (() => Date.now());
  const includeEmpty = opts.includeEmptyAccounts !== false;
  const hasTransfersOrTxs =
    (Array.isArray(opts.incomingTransfers) && opts.incomingTransfers.length > 0) ||
    (Array.isArray(opts.recentTxHashes) && opts.recentTxHashes.length > 0);
  const useSharedCache = !opts.skipCache && !opts.fetchFn && !hasTransfersOrTxs;
  const cacheKey = `${ownerClean}:${round2(dustMaxUsd)}:${includeEmpty ? '1' : '0'}`;

  if (useSharedCache && !opts.refresh) {
    const cached = positionSnapshotCache.get(cacheKey);
    if (cached) {
      const ageMs = Math.max(0, nowFn() - cached.cachedAtMs);
      if (ageMs < cacheTtlMs) {
        return {
          ...cached.result,
          cacheHit: true,
          cacheAgeMs: ageMs,
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        };
      }
      if (swrMs > 0 && ageMs < cacheTtlMs + swrMs) {
        // Stale-while-revalidate: serve stale immediately (<1ms) & refresh in background once
        if (!positionInFlight.has(cacheKey)) {
          const bg = computeFreshSolanaPositionMonitor(
            ownerClean,
            opts,
            dustMaxUsd,
            cacheTtlMs,
            performance.now()
          )
            .then((fresh) => {
              if (!fresh.rpcUnavailable) {
                positionSnapshotCache.set(cacheKey, {
                  result: fresh,
                  cachedAtMs: nowFn(),
                });
              }
              return fresh;
            })
            .catch(() => cached.result)
            .finally(() => {
              if (positionInFlight.get(cacheKey) === bg) {
                positionInFlight.delete(cacheKey);
              }
            });
          positionInFlight.set(cacheKey, bg);
        }
        return {
          ...cached.result,
          cacheHit: true,
          cacheAgeMs: ageMs,
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        };
      }
    }

    // In-flight coalescing for concurrent cache misses
    const existing = positionInFlight.get(cacheKey);
    if (existing) {
      const coalesced = await existing;
      return {
        ...coalesced,
        cacheHit: false,
        cacheAgeMs: 0,
        durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
      };
    }
  }

  const task = computeFreshSolanaPositionMonitor(
    ownerClean,
    opts,
    dustMaxUsd,
    cacheTtlMs,
    startedAt
  ).then((fresh) => {
    if (useSharedCache && !fresh.rpcUnavailable) {
      positionSnapshotCache.set(cacheKey, {
        result: fresh,
        cachedAtMs: nowFn(),
      });
    }
    return fresh;
  });

  if (useSharedCache) {
    positionInFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      if (positionInFlight.get(cacheKey) === task) {
        positionInFlight.delete(cacheKey);
      }
    }
  }

  return task;
}
