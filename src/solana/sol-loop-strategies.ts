import { decodeMarginfiBankData } from './marginfi.js';
import { aprToApyPct } from './position-monitor.js';
import { BoundedTtlCache } from '../server/cache.js';
import { redactRpcUrl } from '../scanner/rpc.js';

type DecodedMarginfiBank = ReturnType<typeof decodeMarginfiBankData>;

export const SOL_LOOP_ENGINE_VERSION = 'turgalium-sol-loops-v1';

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const MARGINFI_MAIN_SOL_BANK = 'CCKtUs6Cgwo4aaQUmBPmyoApH2gUDErxNZCAntD6LYGh';
export const MARGINFI_SOL_EMODE_TAG = 501;
export const KAMINO_MAIN_MARKET = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
export const KAMINO_MAIN_SOL_RESERVE = 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q';

export const DEFAULT_SOLANA_RPC_URL =
  process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com';
export const JUPITER_LITE_QUOTE_URL = 'https://lite-api.jup.ag/swap/v1/quote';
export const SANCTUM_INCEPTION_APY_URL = 'https://extra-api.sanctum.so/v1/apy/inception';
export const SANCTUM_SOL_VALUE_URL = 'https://extra-api.sanctum.so/v1/sol-value/current';
export const DEFILLAMA_POOLS_URL = 'https://yields.llama.fi/pools';

export type SolLoopVenue = 'marginfi' | 'kamino' | 'sanctum_spot';

export interface SolLstCatalogEntry {
  symbol: string;
  name: string;
  mint: string;
  marginfiBank: string | null;
  kaminoSupported: boolean;
  /** Kamino Main Market SOL-LST E-Mode init/maint LTV (documented on-chain Multiply E-Mode params). */
  kaminoEmodeInitWt: number | null;
  kaminoEmodeMaintWt: number | null;
  defillamaProject: string | null;
  /** Liquidity depth tier used for stress-regime slippage & tail depeg modeling. */
  liquidityTier: 'deep' | 'medium' | 'thin';
}

export const SOL_LST_CATALOG: readonly SolLstCatalogEntry[] = [
  {
    symbol: 'JitoSOL',
    name: 'Jito Staked SOL',
    mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
    marginfiBank: 'Bohoc1ikHLD7xKJuzTyiTyCwzaL5N7ggJQu75A8mKYM8',
    kaminoSupported: true,
    kaminoEmodeInitWt: 0.9,
    kaminoEmodeMaintWt: 0.95,
    defillamaProject: 'jito-liquid-staking',
    liquidityTier: 'deep',
  },
  {
    symbol: 'mSOL',
    name: 'Marinade Staked SOL',
    mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
    marginfiBank: '22DcjMZrMwC5Bpa5AGBsmjc5V9VuQrXG6N9ZtdUNyYGE',
    kaminoSupported: true,
    kaminoEmodeInitWt: 0.9,
    kaminoEmodeMaintWt: 0.95,
    defillamaProject: 'marinade-liquid-staking',
    liquidityTier: 'deep',
  },
  {
    symbol: 'jupSOL',
    name: 'Jupiter Staked SOL',
    mint: 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v',
    marginfiBank: '8LaUZadNqtzuCG7iCvZd7d5cbquuYfv19KjAg6GPuuCb',
    kaminoSupported: true,
    kaminoEmodeInitWt: 0.9,
    kaminoEmodeMaintWt: 0.95,
    defillamaProject: 'jupiter-staked-sol',
    liquidityTier: 'deep',
  },
  {
    symbol: 'INF',
    name: 'Sanctum Infinity',
    mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
    marginfiBank: 'AwLRW3aPMMftXEjgWhTkYwM9CGBHdtKecvahCJZBwAqY',
    kaminoSupported: false,
    kaminoEmodeInitWt: null,
    kaminoEmodeMaintWt: null,
    defillamaProject: 'sanctum-infinity',
    liquidityTier: 'medium',
  },
  {
    symbol: 'bSOL',
    name: 'BlazeStake Staked SOL',
    mint: 'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',
    marginfiBank: '6hS9i46WyTq1KXcoa2Chas2Txh9TJAVr6n1t3tnrE23K',
    kaminoSupported: true,
    kaminoEmodeInitWt: 0.85,
    kaminoEmodeMaintWt: 0.9,
    defillamaProject: 'solblaze',
    liquidityTier: 'medium',
  },
  {
    symbol: 'hSOL',
    name: 'Helius Staked SOL',
    mint: 'he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A',
    marginfiBank: 'GJCi1uj3kYPZ64puA5sLUiCQfFapxT2xnREzrbDzFkYY',
    kaminoSupported: true,
    kaminoEmodeInitWt: 0.85,
    kaminoEmodeMaintWt: 0.9,
    defillamaProject: 'helius-staked-sol',
    liquidityTier: 'medium',
  },
  {
    symbol: 'dSOL',
    name: 'Drift Staked SOL',
    mint: 'Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ',
    marginfiBank: '8W3GgWFFnHdd98GKGzvNNi9Wzjoq2CU4wW6cHz6cKxk1',
    kaminoSupported: true,
    kaminoEmodeInitWt: 0.85,
    kaminoEmodeMaintWt: 0.9,
    defillamaProject: 'drift-staked-sol',
    liquidityTier: 'thin',
  },
  {
    symbol: 'corvusSOL',
    name: 'Corvus Labs Staked SOL',
    mint: 'CorvuSSoLxPKLoXWXSfn8pFSMhCRHhe7Uwqe874cmwvg',
    marginfiBank: '4ecRL7M2fdmWjZd81PTZ9Sqg1e47ZpiwhkeDbsBJtqax',
    kaminoSupported: false,
    kaminoEmodeInitWt: null,
    kaminoEmodeMaintWt: null,
    defillamaProject: null,
    liquidityTier: 'thin',
  },
];

export interface SolBorrowVenueLive {
  venue: 'marginfi' | 'kamino';
  label: string;
  poolAddress: string;
  supplyApyPct: number;
  borrowAprPct: number;
  borrowApyPct: number;
  utilizationPct: number;
  kinkUtilizationPct: number;
  headroomToKinkPct: number;
  totalSupplyUsd: number | null;
  oracleSolPriceUsd: number | null;
  source: 'onchain_rpc' | 'kamino_api';
}

export interface SolLstLiveMetrics {
  symbol: string;
  name: string;
  mint: string;
  liquidityTier: 'deep' | 'medium' | 'thin';
  /** Conservative live organic staking APY used for realistic modeling. */
  liveStakingApyPct: number;
  /** Sanctum since-inception APY (often higher due to past MEV epochs). */
  inceptionApyPct: number | null;
  stakingApySource: 'defillama_live' | 'sanctum_discounted_inception';
  sanctumSolValue: number | null;
  /** Jupiter live executable exit SOL per 1 LST (at probe size). */
  executableSolPerLst: number | null;
  /** Exact round-trip SOL -> LST -> SOL friction in bps from live Jupiter quotes. */
  roundTripLossBps: number;
  roundTripRoutes: string[];
  /** Positive gap means Marginfi oracle values LST higher than executable Jupiter unwind price. */
  oracleVsExecutableGapBps: number | null;
  marginfi: {
    bankAddress: string | null;
    lendingAprPct: number;
    emodeInitWt: number | null;
    emodeMaintWt: number | null;
    maxLeverage: number | null;
    oraclePriceUsd: number | null;
  };
  kamino: {
    supported: boolean;
    supplyApyPct: number;
    emodeInitWt: number | null;
    emodeMaintWt: number | null;
    maxLeverage: number | null;
    supplyUsd: number | null;
  };
}

export interface SolLoopMarketSnapshot {
  version: string;
  fetchedAt: string;
  probePrincipalSol: number;
  borrowVenues: {
    marginfi: SolBorrowVenueLive;
    kamino: SolBorrowVenueLive;
  };
  lsts: SolLstLiveMetrics[];
  degradedSources: string[];
}

export type SolLoopStrategyId =
  | 'spot-inf-1x'
  | 'spot-jitosol-1x'
  | 'marginfi-corvus-static-6x'
  | 'kamino-jitosol-static-6x'
  | 'kamino-msol-static-6x'
  | 'tg-spread-gated-kamino-jitosol'
  | 'tg-spread-gated-kamino-msol'
  | 'tg-cross-venue-smart-router'
  | 'tg-sol-regime-flip'
  | 'tg-sol-zerolev-flip';

export type SolLoopStrategyKind =
  | 'spot_1x'
  | 'static_loop'
  | 'spread_gated_loop'
  | 'cross_venue_router'
  | 'regime_flip'
  | 'zero_lev_flip';
export type SolLoopLeverageTier = '3x' | '5.5x' | '7.5x';

export const SOL_LOOP_LEVERAGE_TIERS: readonly {
  id: SolLoopLeverageTier;
  label: string;
  guardedTarget: number;
  routerTarget: number;
}[] = [
  { id: '3x', label: '3x Conservative', guardedTarget: 3.0, routerTarget: 3.0 },
  { id: '5.5x', label: '5.5x Balanced', guardedTarget: 5.5, routerTarget: 5.0 },
  { id: '7.5x', label: '7.5x Sweet Spot', guardedTarget: 7.5, routerTarget: 6.5 },
];

export function resolveTieredSolLoopSpecs(tier: SolLoopLeverageTier = '7.5x'): SolLoopStrategySpec[] {
  const cfg = SOL_LOOP_LEVERAGE_TIERS.find((t) => t.id === tier) ?? SOL_LOOP_LEVERAGE_TIERS[2]!;
  return SOL_LOOP_STRATEGY_SPECS.map((s) => {
    if (s.kind === 'spread_gated_loop' || s.kind === 'regime_flip') {
      return {
        ...s,
        name: s.name.replace(/\(1x–[\d.]+x\)/, `(1x–${cfg.guardedTarget}x)`).replace(/[\d.]+x ↔/, `${cfg.guardedTarget}x ↔`),
        targetLeverage: cfg.guardedTarget,
        maxLeverage: Math.max(cfg.guardedTarget, 8.0),
        description: s.description.replace(/[\d.]+x Kamino/, `${cfg.guardedTarget}x Kamino`).replace(/[\d.]+x jupSOL/, `${cfg.guardedTarget}x jupSOL`),
      };
    }
    if (s.kind === 'cross_venue_router') {
      return {
        ...s,
        name: s.name.replace(/\(1x–[\d.]+x\)/, `(1x–${cfg.routerTarget}x)`),
        targetLeverage: cfg.routerTarget,
        maxLeverage: Math.max(cfg.routerTarget, 7.5),
      };
    }
    return { ...s };
  });
}

export interface SolLoopStrategySpec {
  id: SolLoopStrategyId;
  name: string;
  shortLabel: string;
  kind: SolLoopStrategyKind;
  venue: SolLoopVenue | 'multi';
  primaryLst: string;
  defensiveLst: string;
  targetLeverage: number;
  maxLeverage: number;
  /** Spread-gated entry threshold in percentage points (LST APY - Borrow APY). */
  enterSpreadPct: number;
  /** Spread-gated exit/delever threshold in percentage points. */
  exitSpreadPct: number;
  /** Borrow utilization ceiling above which adaptive strategies delever to 1x. */
  maxBorrowUtilPct: number;
  /** Minimum days between state flips to avoid swap-churn whipsaw. */
  minHoldDays: number;
  description: string;
}

export const SOL_LOOP_STRATEGY_SPECS: readonly SolLoopStrategySpec[] = [
  {
    id: 'spot-inf-1x',
    name: 'Sanctum INF Unlevered (1x)',
    shortLabel: 'INF 1x Spot',
    kind: 'spot_1x',
    venue: 'sanctum_spot',
    primaryLst: 'INF',
    defensiveLst: 'INF',
    targetLeverage: 1.0,
    maxLeverage: 1.0,
    enterSpreadPct: 0,
    exitSpreadPct: 0,
    maxBorrowUtilPct: 100,
    minHoldDays: 0,
    description:
      'Zero-borrow Sanctum Infinity basket earning staking yield plus LST router swap fees with zero borrow-rate or liquidation risk.',
  },
  {
    id: 'spot-jitosol-1x',
    name: 'JitoSOL Unlevered Benchmark (1x)',
    shortLabel: 'JitoSOL 1x',
    kind: 'spot_1x',
    venue: 'sanctum_spot',
    primaryLst: 'JitoSOL',
    defensiveLst: 'JitoSOL',
    targetLeverage: 1.0,
    maxLeverage: 1.0,
    enterSpreadPct: 0,
    exitSpreadPct: 0,
    maxBorrowUtilPct: 100,
    minHoldDays: 0,
    description:
      'Ultra-liquid unlevered JitoSOL staking baseline (sub-1 bps swap spread) used as the SOL risk-free benchmark.',
  },
  {
    id: 'marginfi-corvus-static-6x',
    name: 'Marginfi corvusSOL Static Loop (5.5x)',
    shortLabel: 'corvusSOL 5.5x Static',
    kind: 'static_loop',
    venue: 'marginfi',
    primaryLst: 'corvusSOL',
    defensiveLst: 'corvusSOL',
    targetLeverage: 5.5,
    maxLeverage: 5.5,
    enterSpreadPct: -99,
    exitSpreadPct: -99,
    maxBorrowUtilPct: 100,
    minHoldDays: 0,
    description:
      'Naive always-on Marginfi corvusSOL/SOL loop with no borrow-rate guard. Control benchmark testing headline APY vs real SOL bleed.',
  },
  {
    id: 'kamino-jitosol-static-6x',
    name: 'Kamino JitoSOL Static Loop (6x)',
    shortLabel: 'Kamino JitoSOL 6x Static',
    kind: 'static_loop',
    venue: 'kamino',
    primaryLst: 'JitoSOL',
    defensiveLst: 'JitoSOL',
    targetLeverage: 6.0,
    maxLeverage: 6.0,
    enterSpreadPct: -99,
    exitSpreadPct: -99,
    maxBorrowUtilPct: 100,
    minHoldDays: 0,
    description:
      'Always-on 6x Kamino E-Mode JitoSOL loop exploiting Kamino cheaper SOL borrow and sub-1 bps swap depth, without utilization auto-delevering.',
  },
  {
    id: 'kamino-msol-static-6x',
    name: 'Kamino mSOL Static Loop (6x)',
    shortLabel: 'Kamino mSOL 6x Static',
    kind: 'static_loop',
    venue: 'kamino',
    primaryLst: 'mSOL',
    defensiveLst: 'mSOL',
    targetLeverage: 6.0,
    maxLeverage: 6.0,
    enterSpreadPct: -99,
    exitSpreadPct: -99,
    maxBorrowUtilPct: 100,
    minHoldDays: 0,
    description:
      'Always-on 6x Kamino E-Mode mSOL loop targeting higher Marinade live staking spread, without utilization auto-delevering.',
  },
  {
    id: 'tg-spread-gated-kamino-jitosol',
    name: 'Turgalium Spread-Gated JitoSOL Loop (1x–7.5x)',
    shortLabel: 'tgSOL-Jito Guarded',
    kind: 'spread_gated_loop',
    venue: 'kamino',
    primaryLst: 'JitoSOL',
    defensiveLst: 'JitoSOL',
    targetLeverage: 7.5,
    maxLeverage: 8.0,
    enterSpreadPct: 0.55,
    exitSpreadPct: 0.15,
    maxBorrowUtilPct: 89.0,
    minHoldDays: 7,
    description:
      'Runs 7.5x Kamino JitoSOL only when net carry exceeds +55 bps and SOL util < 89%. Atomically unwinds to 1x JitoSOL (0.94 bps exit) on kink spikes.',
  },
  {
    id: 'tg-spread-gated-kamino-msol',
    name: 'Turgalium Spread-Gated mSOL Loop (1x–7.5x)',
    shortLabel: 'tgSOL-mSOL Guarded',
    kind: 'spread_gated_loop',
    venue: 'kamino',
    primaryLst: 'mSOL',
    defensiveLst: 'mSOL',
    targetLeverage: 7.5,
    maxLeverage: 8.0,
    enterSpreadPct: 0.65,
    exitSpreadPct: 0.2,
    maxBorrowUtilPct: 89.0,
    minHoldDays: 7,
    description:
      'Runs 7.5x Kamino mSOL when Marinade live spread > +65 bps and SOL util < 89%, auto-delevering to 1x mSOL before negative-carry spikes.',
  },
  {
    id: 'tg-cross-venue-smart-router',
    name: 'Turgalium Cross-Venue Smart Carry Router (1x–6.5x)',
    shortLabel: 'tgSOL-Router',
    kind: 'cross_venue_router',
    venue: 'multi',
    primaryLst: 'mSOL',
    defensiveLst: 'INF',
    targetLeverage: 6.5,
    maxLeverage: 7.5,
    enterSpreadPct: 0.7,
    exitSpreadPct: 0.25,
    maxBorrowUtilPct: 88.5,
    minHoldDays: 10,
    description:
      'Dynamically selects the cheapest SOL borrow venue (Kamino vs Marginfi) + highest net-of-slippage LST (mSOL/JitoSOL), scaling leverage by utilization headroom and parking in 1x Sanctum INF during borrow spikes.',
  },
  {
    id: 'tg-sol-regime-flip',
    name: 'Turgalium 3-State Regime Flipper (jupSOL 7.5x ↔ Lend SOL)',
    shortLabel: 'tgSOL-Regime-Flip',
    kind: 'regime_flip',
    venue: 'kamino',
    primaryLst: 'jupSOL',
    defensiveLst: 'jupSOL',
    targetLeverage: 7.5,
    maxLeverage: 8.0,
    enterSpreadPct: 0.55,
    exitSpreadPct: 0.2,
    maxBorrowUtilPct: 89.0,
    minHoldDays: 6,
    description:
      '622-day backtest #1 all-weather SOL winner (+8.82% CAGR, 0.11% DD): loops 7.5x jupSOL on Kamino in calm spreads and flips into native Kamino/Marginfi SOL lending during >90% kink panic spikes.',
  },
  {
    id: 'tg-sol-zerolev-flip',
    name: 'Turgalium Zero-Leverage Flipper (1x jupSOL ↔ Lend SOL)',
    shortLabel: 'tgSOL-ZeroLev-Flip',
    kind: 'zero_lev_flip',
    venue: 'sanctum_spot',
    primaryLst: 'jupSOL',
    defensiveLst: 'jupSOL',
    targetLeverage: 1.0,
    maxLeverage: 1.0,
    enterSpreadPct: 0,
    exitSpreadPct: 0,
    maxBorrowUtilPct: 100,
    minHoldDays: 3,
    description:
      'Zero borrowing and zero liquidation risk ever (+6.71% 622-day CAGR, 0.00% DD): holds 1x jupSOL in calm markets and flips to native SOL lending whenever Kamino/Marginfi supply APY spikes above staking.',
  },
];

export interface SolLoopStrategyEvaluation {
  spec: SolLoopStrategySpec;
  liveMetrics: {
    activeVenue: SolLoopVenue;
    activeLst: string;
    lstStakingApyPct: number;
    borrowApyPct: number;
    borrowUtilizationPct: number;
    instantSpreadPct: number;
    /** What a naive loop UI advertises right now (ignoring swap cost & kink spikes). */
    headlineInstantApyPct: number;
    /** Upfront round-trip entry + exit swap drag in percent of equity at target leverage. */
    entryExitFrictionPct: number;
    /** Days of current excess carry needed to earn back round-trip swap friction. */
    breakevenDays: number | null;
    /** Live gate signal right now: loop active, lending native SOL during rate spikes, or parked at 1x defensive LST. */
    liveMode: 'loop_active' | 'parked_1x_defensive' | 'lend_native_sol' | 'spot_1x' | 'negative_carry_warning';
    liveRecommendedLeverage: number;
    liquidationDepegPct: number | null;
  };
  simulation: {
    paths: number;
    horizonDays: number;
    realizedMeanSolApyPct: number;
    medianSolApyPct: number;
    p05SolApyPct: number;
    p95SolApyPct: number;
    /** Headline UI APY minus realized Monte Carlo SOL APY (bps). */
    hiddenDragBps: number;
    /** Realized mean SOL APY minus unlevered 1x JitoSOL benchmark. */
    excessOverBenchmarkApyPct: number;
    solVolatilityPct: number;
    maxSolDrawdownMeanPct: number;
    maxSolDrawdownP95Pct: number;
    /** Excess SOL APY over 1x JitoSOL divided by SOL return volatility. */
    solSharpe: number;
    /** Excess SOL APY divided by downside deviation below 1x JitoSOL. */
    solSortino: number;
    calmarRatio: number;
    probBeatBenchmarkPct: number;
    probLoseSolPct: number;
    avgNegativeCarryDays: number;
    avgDaysLevered: number;
    avgRebalancesPerYear: number;
    liquidationRatePct: number;
    riskAdjustedScore: number;
  };
  condensation: {
    status: 'winner' | 'pruned';
    role: 'aggressive_carry' | 'balanced_carry' | 'defensive_floor' | null;
    rank: number;
    rationale: string;
  };
}

export interface SolLoopEvaluationResponse {
  version: string;
  generatedAt: string;
  principalSol: number;
  leverageTier: SolLoopLeverageTier;
  paths: number;
  horizonDays: number;
  benchmarkStrategyId: 'spot-jitosol-1x';
  benchmarkMeanSolApyPct: number;
  market: SolLoopMarketSnapshot;
  condensedWinners: SolLoopStrategyEvaluation[];
  prunedStrategies: SolLoopStrategyEvaluation[];
  allStrategies: SolLoopStrategyEvaluation[];
}

export interface SolLoopExecutionLeg {
  step: number;
  action:
    | 'flash_borrow'
    | 'swap_jupiter'
    | 'deposit_collateral'
    | 'borrow_sol'
    | 'borrow_usdc'
    | 'repay_flash'
    | 'repay_debt'
    | 'withdraw_collateral';
  protocol: string;
  assetIn: string;
  assetOut: string;
  amountIn: number;
  estimatedAmountOut: number;
  poolOrBank: string | null;
  note: string;
}

export interface SolLoopExecutionPlan {
  version: string;
  generatedAt: string;
  strategyId: SolLoopStrategyId;
  strategyName: string;
  action: 'enter' | 'unwind';
  venue: SolLoopVenue;
  lstSymbol: string;
  lstMint: string;
  principalSol: number;
  targetLeverage: number;
  flashLoanSol: number;
  totalCollateralSolValue: number;
  totalDebtSol: number;
  expectedLtvPct: number;
  healthFactor: number | null;
  liquidationDepegPct: number | null;
  liveHeadlineApyPct: number;
  liveBorrowApyPct: number;
  liveLstStakingApyPct: number;
  estimatedRoundTripFrictionSol: number;
  estimatedRoundTripFrictionPct: number;
  breakevenDays: number | null;
  executableNetSolAfterInstantUnwind: number;
  gateStatus: 'approved' | 'caution_park_1x' | 'blocked_negative_carry';
  gateReason: string;
  atomicFlashSupported: boolean;
  legs: SolLoopExecutionLeg[];
  warnings: string[];
}

export interface PositionSolLoopAudit {
  isSolLstLoop: boolean;
  lstSymbol: string;
  lstAmount: number;
  solDebtAmount: number;
  impliedLeverage: number;
  oracleNetSol: number;
  executableNetSol: number;
  oracleVsExecutableGapSol: number;
  lstStakingApyPct: number;
  solBorrowApyPct: number;
  netSolCarryApyPct: number;
  excessVsUnleveredApyPct: number;
  isBleedingSol: boolean;
  isUnderperformingSpot: boolean;
  verdict: string;
}

const MARKET_CACHE = new BoundedTtlCache<string, SolLoopMarketSnapshot>({
  maxEntries: 16,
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

/**
 * Realistic Solana lending-pool kinked interest-rate curve.
 * Anchored so that at `baseUtilPct`, the curve equals `baseBorrowApyPct`, and steeply ramps past `kinkUtilPct`
 * (matching Marginfi/Kamino piecewise-linear kink models where >90% utilization jumps to 15%-40% APY).
 */
export function computeKinkedBorrowApyPct(
  utilizationPct: number,
  baseUtilPct: number,
  baseBorrowApyPct: number,
  kinkUtilPct = 90.0,
): number {
  const safeUtil = Number.isFinite(utilizationPct) ? utilizationPct : 80.0;
  const safeBaseUtil = Number.isFinite(baseUtilPct) ? baseUtilPct : 80.0;
  const safeBaseBorrow = Number.isFinite(baseBorrowApyPct) ? clamp(baseBorrowApyPct, 0, 1_000_000) : 0;
  const safeKink = Number.isFinite(kinkUtilPct) ? kinkUtilPct : 90.0;

  const u = clamp(safeUtil, 10, 99.5);
  const clampedBaseU = clamp(safeBaseUtil, 20, 99.5);
  const kink = clamp(safeKink, 10, 99.5);

  // Anchor accurately whether today's observed baseUtilPct is below OR above the kink:
  // If baseUtilPct > kinkUtilPct, strip out the post-kink surcharge first to recover the calm rate at kink.
  let atKink: number;
  if (clampedBaseU <= kink) {
    atKink = (safeBaseBorrow / clampedBaseU) * kink;
  } else {
    const excessBase = clampedBaseU - kink;
    const basePostKinkSurcharge = excessBase * 3.25 + excessBase * excessBase * 0.12;
    atKink = Math.max(1.0, safeBaseBorrow - basePostKinkSurcharge);
  }
  if (!Number.isFinite(atKink) || atKink < 0) {
    atKink = 0;
  }

  if (u <= kink) {
    const slope = atKink / kink;
    return Math.max(0.5, slope * u);
  }
  const excessU = u - kink;
  const postKink = atKink + excessU * 3.25 + excessU * excessU * 0.12;
  return Number.isFinite(postKink) ? Math.max(0.5, postKink) : 0.5;
}

async function fetchJsonWithTimeout<T>(url: string, init?: RequestInit, timeoutMs = 6_000): Promise<T> {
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

/**
 * Fetches live on-chain Marginfi SOL + LST banks, Kamino Main Market reserves,
 * Sanctum APY/SOL values, DeFiLlama live staking APYs, and live Jupiter round-trip quotes.
 */
export async function fetchLiveSolLoopMarketSnapshot(options?: {
  principalSol?: number;
  rpcUrl?: string;
  forceRefresh?: boolean;
}): Promise<SolLoopMarketSnapshot> {
  const probePrincipalSol = clamp(Number(options?.principalSol) || 100, 1, 10_000);
  const cacheKey = `sol-loop-market:${Math.round(probePrincipalSol)}`;
  if (!options?.forceRefresh) {
    const cached = MARKET_CACHE.get(cacheKey);
    if (cached) return cached;
  }

  const rpcUrl = options?.rpcUrl?.trim() || DEFAULT_SOLANA_RPC_URL;
  const degradedSources: string[] = [];

  // 1. Batched RPC fetch of Marginfi SOL bank + all catalog LST banks (1 RPC call)
  const marginfiBankAddresses: string[] = [
    MARGINFI_MAIN_SOL_BANK,
    ...SOL_LST_CATALOG.map((c) => c.marginfiBank).filter((b): b is string => Boolean(b)),
  ];

  const marginfiBanksByAddress = new Map<string, DecodedMarginfiBank>();
  const marginfiRpcPromise = fetchJsonWithTimeout<{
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
        params: [marginfiBankAddresses, { encoding: 'base64' }],
      }),
    },
    7_000,
  )
    .then((json) => {
      const values = json?.result?.value ?? [];
      for (let i = 0; i < marginfiBankAddresses.length; i++) {
        const addr = marginfiBankAddresses[i];
        const b64 = values[i]?.data?.[0];
        if (!addr || !b64) continue;
        try {
          const decoded = decodeMarginfiBankData(addr, Buffer.from(b64, 'base64'));
          marginfiBanksByAddress.set(addr, decoded);
        } catch {
          // ignore single malformed bank
        }
      }
    })
    .catch((err) => {
      degradedSources.push(`marginfi_rpc:${err instanceof Error ? err.message : 'failed'}`);
    });

  // 2. Kamino Main Market reserves
  const kaminoByMint = new Map<
    string,
    { supplyApyPct: number; borrowApyPct: number; utilPct: number; supplyUsd: number; maxLtv: number }
  >();
  const kaminoPromise = fetchJsonWithTimeout<Array<Record<string, unknown>>>(
    `https://api.kamino.finance/kamino-market/${KAMINO_MAIN_MARKET}/reserves/metrics?env=mainnet-beta`,
    undefined,
    6_000,
  )
    .then((rows) => {
      if (!Array.isArray(rows)) return;
      for (const r of rows) {
        const mint = String(r.liquidityTokenMint ?? '');
        if (!mint) continue;
        const supply = Number(r.totalSupply ?? 0);
        const borrow = Number(r.totalBorrow ?? 0);
        kaminoByMint.set(mint, {
          supplyApyPct: Number(r.supplyApy ?? 0) * 100,
          borrowApyPct: Number(r.borrowApy ?? 0) * 100,
          utilPct: supply > 0 ? (borrow / supply) * 100 : 0,
          supplyUsd: Number(r.totalSupplyUsd ?? 0),
          maxLtv: Number(r.maxLtv ?? 0),
        });
      }
    })
    .catch((err) => {
      degradedSources.push(`kamino_api:${err instanceof Error ? err.message : 'failed'}`);
    });

  // 3. Sanctum inception APYs + current SOL values
  const lstQuery = SOL_LST_CATALOG.map((c) => `lst=${encodeURIComponent(c.mint)}`).join('&');
  const sanctumIncMap = new Map<string, number>();
  const sanctumValMap = new Map<string, number>();
  const sanctumPromise = Promise.all([
    fetchJsonWithTimeout<{ apys?: Record<string, number> }>(`${SANCTUM_INCEPTION_APY_URL}?${lstQuery}`, undefined, 6_000)
      .then((res) => {
        for (const [k, v] of Object.entries(res?.apys ?? {})) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
            sanctumIncMap.set(k, v * 100);
          }
        }
      })
      .catch((err) => degradedSources.push(`sanctum_apy:${err instanceof Error ? err.message : 'failed'}`)),
    fetchJsonWithTimeout<{ solValues?: Record<string, string> }>(`${SANCTUM_SOL_VALUE_URL}?${lstQuery}`, undefined, 6_000)
      .then((res) => {
        for (const [k, v] of Object.entries(res?.solValues ?? {})) {
          const parsed = Number(v) / 1e9;
          if (Number.isFinite(parsed) && parsed > 0.5) {
            sanctumValMap.set(k, parsed);
          }
        }
      })
      .catch((err) => degradedSources.push(`sanctum_val:${err instanceof Error ? err.message : 'failed'}`)),
  ]);

  // 4. DeFiLlama live LST staking APYs
  const llamaApyByProject = new Map<string, number>();
  const llamaPromise = fetchJsonWithTimeout<{ data?: Array<Record<string, unknown>> }>(
    DEFILLAMA_POOLS_URL,
    undefined,
    7_000,
  )
    .then((res) => {
      const bestTvlByProj = new Map<string, number>();
      for (const p of res?.data ?? []) {
        if (String(p.chain ?? '') !== 'Solana') continue;
        const proj = String(p.project ?? '').toLowerCase();
        const apy = Number(p.apy ?? NaN);
        const tvl = Number(p.tvlUsd ?? 0);
        if (!proj || !Number.isFinite(apy) || apy <= 0 || apy > 30) continue;
        if (!bestTvlByProj.has(proj) || tvl > (bestTvlByProj.get(proj) ?? 0)) {
          bestTvlByProj.set(proj, tvl);
          llamaApyByProject.set(proj, apy);
        }
      }
    })
    .catch((err) => {
      degradedSources.push(`defillama:${err instanceof Error ? err.message : 'failed'}`);
    });

  // 5. Live Jupiter round-trip quotes for every LST at probePrincipalSol
  const jupRoundTripByMint = new Map<
    string,
    { rtLossBps: number; execSolPerLst: number; routes: string[] }
  >();
  const probeLamports = Math.round(probePrincipalSol * 1e9);
  const jupPromise = Promise.all(
    SOL_LST_CATALOG.map(async (entry) => {
      try {
        const q1 = await fetchJsonWithTimeout<{
          outAmount?: string;
          routePlan?: Array<{ swapInfo?: { label?: string } }>;
        }>(
          `${JUPITER_LITE_QUOTE_URL}?inputMint=${WSOL_MINT}&outputMint=${entry.mint}&amount=${probeLamports}&slippageBps=50`,
          undefined,
          5_500,
        );
        if (!q1?.outAmount) return;
        const lstOutRaw = Number(q1.outAmount);
        if (!Number.isFinite(lstOutRaw) || lstOutRaw <= 0) return;

        const q2 = await fetchJsonWithTimeout<{
          outAmount?: string;
          routePlan?: Array<{ swapInfo?: { label?: string } }>;
        }>(
          `${JUPITER_LITE_QUOTE_URL}?inputMint=${entry.mint}&outputMint=${WSOL_MINT}&amount=${q1.outAmount}&slippageBps=50`,
          undefined,
          5_500,
        );
        if (!q2?.outAmount) return;
        const solBackRaw = Number(q2.outAmount);
        if (!Number.isFinite(solBackRaw) || solBackRaw <= 0) return;

        const rtLossBps = Math.max(0.25, ((probeLamports - solBackRaw) / probeLamports) * 10_000);
        const execSolPerLst = solBackRaw / lstOutRaw;
        const routes = Array.from(
          new Set(
            [...(q1.routePlan ?? []), ...(q2.routePlan ?? [])]
              .map((r) => r?.swapInfo?.label)
              .filter((x): x is string => Boolean(x)),
          ),
        );
        jupRoundTripByMint.set(entry.mint, {
          rtLossBps: roundTo(rtLossBps, 2),
          execSolPerLst: roundTo(execSolPerLst, 6),
          routes,
        });
      } catch {
        // handled below via degradedSources if missing
      }
    }),
  );

  await Promise.all([marginfiRpcPromise, kaminoPromise, sanctumPromise, llamaPromise, jupPromise]);

  // Assemble live borrow venues (fail closed if BOTH venues fail completely)
  const mfiSolBank = marginfiBanksByAddress.get(MARGINFI_MAIN_SOL_BANK);
  const kaminoSol = kaminoByMint.get(WSOL_MINT);
  if (!mfiSolBank && !kaminoSol) {
    throw new Error('Both Marginfi RPC and Kamino API failed; refusing to fabricate live SOL borrow rates.');
  }

  const mfiBorrowApr = mfiSolBank?.borrowingAprPct ?? (kaminoSol ? kaminoSol.borrowApyPct : 5.0);
  const mfiBorrowApy = roundTo(aprToApyPct(mfiBorrowApr, 'continuous') || mfiBorrowApr, 3);
  const mfiSupplyApr = mfiSolBank?.lendingAprPct ?? 4.0;
  const mfiSupplyApy = roundTo(aprToApyPct(mfiSupplyApr, 'continuous') || mfiSupplyApr, 3);
  const mfiUtil = roundTo(mfiSolBank?.utilizationPct ?? 89.0, 2);

  const kamBorrowApy = roundTo(kaminoSol?.borrowApyPct ?? mfiBorrowApy, 3);
  const kamSupplyApy = roundTo(kaminoSol?.supplyApyPct ?? mfiSupplyApy, 3);
  const kamUtil = roundTo(kaminoSol?.utilPct ?? 86.0, 2);

  const marginfiVenue: SolBorrowVenueLive = {
    venue: 'marginfi',
    label: 'Marginfi / Project 0 Main',
    poolAddress: MARGINFI_MAIN_SOL_BANK,
    supplyApyPct: mfiSupplyApy,
    borrowAprPct: roundTo(mfiBorrowApr, 3),
    borrowApyPct: mfiBorrowApy,
    utilizationPct: mfiUtil,
    kinkUtilizationPct: 90.0,
    headroomToKinkPct: roundTo(90.0 - mfiUtil, 2),
    totalSupplyUsd: null,
    oracleSolPriceUsd: mfiSolBank?.lastOraclePriceUsd ? roundTo(mfiSolBank.lastOraclePriceUsd, 4) : null,
    source: 'onchain_rpc',
  };

  const kaminoVenue: SolBorrowVenueLive = {
    venue: 'kamino',
    label: 'Kamino Main Market',
    poolAddress: KAMINO_MAIN_SOL_RESERVE,
    supplyApyPct: kamSupplyApy,
    borrowAprPct: roundTo(Math.log(1 + kamBorrowApy / 100) * 100, 3),
    borrowApyPct: kamBorrowApy,
    utilizationPct: kamUtil,
    kinkUtilizationPct: 90.0,
    headroomToKinkPct: roundTo(90.0 - kamUtil, 2),
    totalSupplyUsd: kaminoSol ? Math.round(kaminoSol.supplyUsd) : null,
    oracleSolPriceUsd: marginfiVenue.oracleSolPriceUsd,
    source: 'kamino_api',
  };

  const solOracleUsd = marginfiVenue.oracleSolPriceUsd;

  const lsts: SolLstLiveMetrics[] = SOL_LST_CATALOG.map((entry) => {
    const mfiBank = entry.marginfiBank ? marginfiBanksByAddress.get(entry.marginfiBank) : undefined;
    const solEmode = mfiBank?.emodeEntries?.find((e) => e.collateralBankEmodeTag === MARGINFI_SOL_EMODE_TAG);
    const mfiInitWt = solEmode ? solEmode.assetWeightInit : mfiBank?.assetWeightInit ?? null;
    const mfiMaintWt = solEmode ? solEmode.assetWeightMaint : mfiBank?.assetWeightMaint ?? null;

    const kamRes = kaminoByMint.get(entry.mint);
    const incApy = sanctumIncMap.get(entry.mint) ?? null;
    const llamaApy = entry.defillamaProject ? llamaApyByProject.get(entry.defillamaProject) ?? null : null;

    // Conservative live staking APY: prefer live DeFiLlama current epoch yield; if absent (e.g. corvusSOL),
    // discount inception APY by 10% so old high-MEV epochs never inflate live carry.
    let liveStakingApyPct: number;
    let stakingApySource: 'defillama_live' | 'sanctum_discounted_inception';
    if (llamaApy !== null && Number.isFinite(llamaApy)) {
      liveStakingApyPct = roundTo(llamaApy, 3);
      stakingApySource = 'defillama_live';
    } else if (incApy !== null && Number.isFinite(incApy)) {
      liveStakingApyPct = roundTo(incApy * 0.9, 3);
      stakingApySource = 'sanctum_discounted_inception';
    } else {
      liveStakingApyPct = 5.15;
      stakingApySource = 'sanctum_discounted_inception';
      degradedSources.push(`lst_apy_missing:${entry.symbol}`);
    }

    const jupRt = jupRoundTripByMint.get(entry.mint);
    if (!jupRt) {
      degradedSources.push(`jup_quote_missing:${entry.symbol}`);
    }
    const fallbackRtBps = entry.liquidityTier === 'deep' ? 2.0 : entry.liquidityTier === 'medium' ? 6.0 : 12.0;
    const roundTripLossBps = jupRt?.rtLossBps ?? fallbackRtBps;
    const executableSolPerLst = jupRt?.execSolPerLst ?? sanctumValMap.get(entry.mint) ?? null;

    let oracleVsExecutableGapBps: number | null = null;
    if (solOracleUsd && mfiBank?.lastOraclePriceUsd && executableSolPerLst && executableSolPerLst > 0) {
      const oracleSolPerLst = mfiBank.lastOraclePriceUsd / solOracleUsd;
      oracleVsExecutableGapBps = roundTo(((oracleSolPerLst - executableSolPerLst) / executableSolPerLst) * 10_000, 1);
    }

    return {
      symbol: entry.symbol,
      name: entry.name,
      mint: entry.mint,
      liquidityTier: entry.liquidityTier,
      liveStakingApyPct,
      inceptionApyPct: incApy !== null ? roundTo(incApy, 3) : null,
      stakingApySource,
      sanctumSolValue: sanctumValMap.get(entry.mint) ? roundTo(sanctumValMap.get(entry.mint)!, 6) : null,
      executableSolPerLst,
      roundTripLossBps,
      roundTripRoutes: jupRt?.routes ?? [],
      oracleVsExecutableGapBps,
      marginfi: {
        bankAddress: entry.marginfiBank,
        lendingAprPct: roundTo(mfiBank?.lendingAprPct ?? 0, 3),
        emodeInitWt: mfiInitWt !== null ? roundTo(mfiInitWt, 3) : null,
        emodeMaintWt: mfiMaintWt !== null ? roundTo(mfiMaintWt, 3) : null,
        maxLeverage: mfiInitWt && mfiInitWt < 0.99 ? roundTo(1 / (1 - mfiInitWt), 2) : null,
        oraclePriceUsd: mfiBank?.lastOraclePriceUsd ? roundTo(mfiBank.lastOraclePriceUsd, 4) : null,
      },
      kamino: {
        supported: entry.kaminoSupported && Boolean(kamRes),
        supplyApyPct: roundTo(kamRes?.supplyApyPct ?? 0, 3),
        emodeInitWt: entry.kaminoEmodeInitWt,
        emodeMaintWt: entry.kaminoEmodeMaintWt,
        maxLeverage:
          entry.kaminoEmodeInitWt && entry.kaminoEmodeInitWt < 0.99
            ? roundTo(1 / (1 - entry.kaminoEmodeInitWt), 2)
            : null,
        supplyUsd: kamRes ? Math.round(kamRes.supplyUsd) : null,
      },
    };
  });

  const snapshot: SolLoopMarketSnapshot = {
    version: SOL_LOOP_ENGINE_VERSION,
    fetchedAt: new Date().toISOString(),
    probePrincipalSol,
    borrowVenues: {
      marginfi: marginfiVenue,
      kamino: kaminoVenue,
    },
    lsts,
    degradedSources,
  };

  MARKET_CACHE.set(cacheKey, snapshot);
  return snapshot;
}

function getLst(market: SolLoopMarketSnapshot, symbol: string): SolLstLiveMetrics {
  const found = market.lsts.find((l) => l.symbol.toLowerCase() === symbol.toLowerCase());
  if (!found) {
    throw new Error(`LST ${symbol} not found in market snapshot`);
  }
  return found;
}

function computeLiquidationDepegPct(leverage: number, maintWt: number | null): number | null {
  if (leverage <= 1.01 || !maintWt || maintWt <= 0 || maintWt >= 1) return null;
  // Liquidated when (L * (1 - depeg)) * maintWt <= (L - 1)  =>  1 - depeg = (L - 1) / (L * maintWt)
  const criticalRatio = (leverage - 1) / (leverage * maintWt);
  const depeg = (1 - criticalRatio) * 100;
  return roundTo(Math.max(0, depeg), 2);
}

/**
 * Picks the optimal venue + LST pair right now for the Cross-Venue Smart Router,
 * maximizing (net carry - amortized swap cost) while respecting borrow-utilization headroom.
 */
function pickCrossVenueBestPair(
  market: SolLoopMarketSnapshot,
  targetLeverage: number,
  maxBorrowUtilPct: number,
): { venue: SolLoopVenue; lst: SolLstLiveMetrics; spreadPct: number; borrowApyPct: number; utilPct: number; maintWt: number } {
  const candidates: Array<{
    venue: 'kamino' | 'marginfi';
    lst: SolLstLiveMetrics;
    borrowApyPct: number;
    utilPct: number;
    maintWt: number;
    spreadPct: number;
    score: number;
  }> = [];

  for (const lst of market.lsts) {
    if (lst.liquidityTier === 'thin') continue; // Router only loops deep/medium liquid LSTs to protect unwinds
    // Kamino candidate
    if (lst.kamino.supported && lst.kamino.emodeMaintWt) {
      const b = market.borrowVenues.kamino;
      const totalLstApy = lst.liveStakingApyPct + lst.kamino.supplyApyPct;
      const spread = totalLstApy - b.borrowApyPct;
      // Penalize by annualized swap drag assuming 3 rebalances/yr + utilization proximity penalty
      const swapDragPct = ((targetLeverage - 1) * (lst.roundTripLossBps / 100)) * 3;
      const utilPenalty = Math.max(0, b.utilizationPct - 84) * 0.22;
      candidates.push({
        venue: 'kamino',
        lst,
        borrowApyPct: b.borrowApyPct,
        utilPct: b.utilizationPct,
        maintWt: lst.kamino.emodeMaintWt,
        spreadPct: spread,
        score: spread * (targetLeverage - 1) - swapDragPct - utilPenalty,
      });
    }
    // Marginfi candidate
    if (lst.marginfi.bankAddress && lst.marginfi.emodeMaintWt) {
      const b = market.borrowVenues.marginfi;
      const totalLstApy = lst.liveStakingApyPct + lst.marginfi.lendingAprPct;
      const spread = totalLstApy - b.borrowApyPct;
      const swapDragPct = ((targetLeverage - 1) * (lst.roundTripLossBps / 100)) * 3;
      const utilPenalty = Math.max(0, b.utilizationPct - 84) * 0.22;
      candidates.push({
        venue: 'marginfi',
        lst,
        borrowApyPct: b.borrowApyPct,
        utilPct: b.utilizationPct,
        maintWt: lst.marginfi.emodeMaintWt,
        spreadPct: spread,
        score: spread * (targetLeverage - 1) - swapDragPct - utilPenalty,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0];
  if (!top || top.utilPct > maxBorrowUtilPct || top.spreadPct < 0.35) {
    const inf = getLst(market, 'INF');
    return {
      venue: 'sanctum_spot',
      lst: inf,
      spreadPct: 0,
      borrowApyPct: 0,
      utilPct: 0,
      maintWt: 1,
    };
  }
  return top;
}

/**
 * Stress-tests all 8 SOL loop & spot strategies across correlated daily paths of:
 *  - Kinked SOL borrow utilization (Marginfi & Kamino correlated Ornstein-Uhlenbeck + spike jumps)
 *  - LST staking APY volatility (common Solana epoch factor + idiosyncratic validator jitter)
 *  - Fat-tailed LST temporary depeg shocks (scaled by liquidityTier)
 *  - Real Jupiter round-trip swap slippage on entry, delever, re-entry, and final unwind
 *  - Maintenance LTV liquidation penalties
 *
 * Uses antithetic variates + deterministic seeded PRNG for low-variance, reproducible evaluation.
 */
export function evaluateAndCondenseSolLoopStrategies(
  market: SolLoopMarketSnapshot,
  options?: {
    principalSol?: number;
    leverageTier?: SolLoopLeverageTier;
    paths?: number;
    horizonDays?: number;
    seed?: number;
  },
): SolLoopEvaluationResponse {
  const principalSol = clamp(Number(options?.principalSol) || market.probePrincipalSol || 100, 1, 100_000);
  const leverageTier: SolLoopLeverageTier = options?.leverageTier ?? '7.5x';
  const activeSpecs = resolveTieredSolLoopSpecs(leverageTier);
  const requestedPaths = clamp(Math.round(Number(options?.paths) || 1000), 100, 3000);
  const paths = requestedPaths % 2 === 0 ? requestedPaths : requestedPaths + 1; // even for antithetic pairs
  const horizonDays = clamp(Math.round(Number(options?.horizonDays) || 365), 30, 730);
  const seed = options?.seed ?? 20261207;

  const rng = createMulberry32(seed);
  const dt = 1 / 365;
  const sqrtDt = Math.sqrt(dt);

  // Pre-generate shared market risk factor paths (paths × horizonDays) so ALL 8 strategies face the EXACT SAME
  // market realizations — enabling apples-to-apples Sharpe/Sortino & paired probability of beating benchmark!
  const halfPaths = paths / 2;
  const mfiBaseUtil = market.borrowVenues.marginfi.utilizationPct;
  const kamBaseUtil = market.borrowVenues.kamino.utilizationPct;
  const mfiBaseBorrow = market.borrowVenues.marginfi.borrowApyPct;
  const kamBaseBorrow = market.borrowVenues.kamino.borrowApyPct;

  const mfiUtilGrid = new Float32Array(paths * horizonDays);
  const kamUtilGrid = new Float32Array(paths * horizonDays);
  const mfiBorrowGrid = new Float32Array(paths * horizonDays);
  const kamBorrowGrid = new Float32Array(paths * horizonDays);
  const epochStakingDeltaGrid = new Float32Array(paths * horizonDays); // common SOL staking APY fluctuation (pp)
  const depegShockGrid = new Float32Array(paths * horizonDays); // base market depeg shock (positive = discount %)

  for (let p = 0; p < halfPaths; p++) {
    const pA = p * 2;
    const pB = p * 2 + 1;
    let uMfiA = mfiBaseUtil;
    let uMfiB = mfiBaseUtil;
    let uKamA = kamBaseUtil;
    let uKamB = kamBaseUtil;
    let stakeDeltaA = 0;
    let stakeDeltaB = 0;
    // 2-state Markov borrow-demand regime (0 = calm, 1 = high-demand crunch e.g. memecoin/airdrop frenzy)
    // Stationary crunch occupancy: 0.016 / (0.016 + 0.10) = 13.8% of year (~50 days/yr, avg episode ~10 days)
    let crunchA = false;
    let crunchB = false;

    for (let d = 0; d < horizonDays; d++) {
      const [zCommon, zIdio] = boxMullerPair(rng);
      const [zStake, zDepeg] = boxMullerPair(rng);
      const uRegime = rng();
      const uRegimeAnti = 1 - uRegime;

      crunchA = crunchA ? uRegime >= 0.1 : uRegime < 0.016;
      crunchB = crunchB ? uRegimeAnti >= 0.1 : uRegimeAnti < 0.016;

      // Calm equilibrium anchored near live utilization; crunch pulls utilization past the 90% kink
      const eqMfiA = crunchA ? 93.8 : Math.min(88.5, mfiBaseUtil);
      const eqMfiB = crunchB ? 93.8 : Math.min(88.5, mfiBaseUtil);
      const eqKamA = crunchA ? 92.8 : Math.min(86.0, kamBaseUtil);
      const eqKamB = crunchB ? 92.8 : Math.min(86.0, kamBaseUtil);

      const kappaMfiA = crunchA ? 45.0 : uMfiA > 90 ? 28.0 : 8.0;
      const kappaMfiB = crunchB ? 45.0 : uMfiB > 90 ? 28.0 : 8.0;
      const kappaKamA = crunchA ? 45.0 : uKamA > 90 ? 28.0 : 8.0;
      const kappaKamB = crunchB ? 45.0 : uKamB > 90 ? 28.0 : 8.0;
      const sigmaU = 8.5;

      const dMfiA = kappaMfiA * (eqMfiA - uMfiA) * dt + sigmaU * sqrtDt * (0.82 * zCommon + 0.57 * zIdio);
      const dMfiB = kappaMfiB * (eqMfiB - uMfiB) * dt + sigmaU * sqrtDt * (-0.82 * zCommon - 0.57 * zIdio);
      const dKamA = kappaKamA * (eqKamA - uKamA) * dt + sigmaU * sqrtDt * (0.82 * zCommon - 0.57 * zIdio);
      const dKamB = kappaKamB * (eqKamB - uKamB) * dt + sigmaU * sqrtDt * (-0.82 * zCommon + 0.57 * zIdio);

      uMfiA = clamp(uMfiA + dMfiA, 55, 97.5);
      uMfiB = clamp(uMfiB + dMfiB, 55, 97.5);
      uKamA = clamp(uKamA + dKamA, 55, 97.5);
      uKamB = clamp(uKamB + dKamB, 55, 97.5);

      // Common SOL staking APY fluctuation (MEV cycles): slight MEV uplift during high-activity crunches
      const stakeEqA = crunchA ? 0.35 : 0;
      const stakeEqB = crunchB ? 0.35 : 0;
      stakeDeltaA = clamp(stakeDeltaA + 6.0 * (stakeEqA - stakeDeltaA) * dt + 1.5 * sqrtDt * zStake, -1.6, 2.8);
      stakeDeltaB = clamp(stakeDeltaB + 6.0 * (stakeEqB - stakeDeltaB) * dt + 1.5 * sqrtDt * -zStake, -1.6, 2.8);

      // Temporary LST market depeg shock (rare liquidity stress event during crunch days)
      const stressA = crunchA && zDepeg > 1.75 ? (zDepeg - 1.45) * 1.3 : 0;
      const stressB = crunchB && -zDepeg > 1.75 ? (-zDepeg - 1.45) * 1.3 : 0;

      const idxA = pA * horizonDays + d;
      const idxB = pB * horizonDays + d;
      mfiUtilGrid[idxA] = uMfiA;
      mfiUtilGrid[idxB] = uMfiB;
      kamUtilGrid[idxA] = uKamA;
      kamUtilGrid[idxB] = uKamB;
      mfiBorrowGrid[idxA] = computeKinkedBorrowApyPct(uMfiA, mfiBaseUtil, mfiBaseBorrow, 90.0);
      mfiBorrowGrid[idxB] = computeKinkedBorrowApyPct(uMfiB, mfiBaseUtil, mfiBaseBorrow, 90.0);
      kamBorrowGrid[idxA] = computeKinkedBorrowApyPct(uKamA, kamBaseUtil, kamBaseBorrow, 90.0);
      kamBorrowGrid[idxB] = computeKinkedBorrowApyPct(uKamB, kamBaseUtil, kamBaseBorrow, 90.0);
      epochStakingDeltaGrid[idxA] = stakeDeltaA;
      epochStakingDeltaGrid[idxB] = stakeDeltaB;
      depegShockGrid[idxA] = stressA;
      depegShockGrid[idxB] = stressB;
    }
  }

  // Simulate each strategy across all paths and store per-path final annualized SOL return for paired benchmark comparison
  const pathReturnsByStrategy = new Map<SolLoopStrategyId, Float64Array>();
  const rawStatsByStrategy = new Map<
    SolLoopStrategyId,
    {
      liveMetrics: SolLoopStrategyEvaluation['liveMetrics'];
      meanApy: number;
      medianApy: number;
      p05Apy: number;
      p95Apy: number;
      volPct: number;
      maxDdMean: number;
      maxDdP95: number;
      probLoseSolPct: number;
      avgNegDays: number;
      avgDaysLevered: number;
      avgRebalances: number;
      liqRatePct: number;
    }
  >();

  const jitoLst = getLst(market, 'JitoSOL');
  const msolLst = getLst(market, 'mSOL');
  const infLst = getLst(market, 'INF');

  for (const spec of activeSpecs) {
    const primaryLst = getLst(market, spec.primaryLst);
    const defensiveLst = getLst(market, spec.defensiveLst);

    // Live snapshot metrics for this strategy right now
    let activeVenue: SolLoopVenue;
    let activeLst: SolLstLiveMetrics;
    let liveBorrowApyPct: number;
    let liveBorrowUtilPct: number;
    let activeMaintWt: number | null;
    let liveRecommendedLeverage: number;
    let liveMode: SolLoopStrategyEvaluation['liveMetrics']['liveMode'];

    if (spec.kind === 'spot_1x') {
      activeVenue = 'sanctum_spot';
      activeLst = primaryLst;
      liveBorrowApyPct = 0;
      liveBorrowUtilPct = 0;
      activeMaintWt = null;
      liveRecommendedLeverage = 1.0;
      liveMode = 'spot_1x';
    } else if (spec.kind === 'zero_lev_flip') {
      const bestSupVenue =
        market.borrowVenues.marginfi.supplyApyPct > market.borrowVenues.kamino.supplyApyPct + 0.15
          ? market.borrowVenues.marginfi
          : market.borrowVenues.kamino;
      if (bestSupVenue.supplyApyPct > primaryLst.liveStakingApyPct + 0.35) {
        activeVenue = bestSupVenue.venue;
        activeLst = primaryLst;
        liveBorrowApyPct = 0;
        liveBorrowUtilPct = bestSupVenue.utilizationPct;
        activeMaintWt = null;
        liveRecommendedLeverage = 1.0;
        liveMode = 'lend_native_sol';
      } else {
        activeVenue = 'sanctum_spot';
        activeLst = primaryLst;
        liveBorrowApyPct = 0;
        liveBorrowUtilPct = 0;
        activeMaintWt = null;
        liveRecommendedLeverage = 1.0;
        liveMode = 'spot_1x';
      }
    } else if (spec.kind === 'regime_flip') {
      const kam = market.borrowVenues.kamino;
      const mfi = market.borrowVenues.marginfi;
      const bestSupVenue = mfi.supplyApyPct > kam.supplyApyPct + 0.15 ? mfi : kam;
      const spreadNow = primaryLst.liveStakingApyPct + primaryLst.kamino.supplyApyPct - kam.borrowApyPct;
      if (bestSupVenue.supplyApyPct > primaryLst.liveStakingApyPct + 0.4) {
        activeVenue = bestSupVenue.venue;
        activeLst = primaryLst;
        liveBorrowApyPct = 0;
        liveBorrowUtilPct = bestSupVenue.utilizationPct;
        activeMaintWt = null;
        liveRecommendedLeverage = 1.0;
        liveMode = 'lend_native_sol';
      } else if (spreadNow >= spec.enterSpreadPct && kam.utilizationPct < spec.maxBorrowUtilPct) {
        activeVenue = 'kamino';
        activeLst = primaryLst;
        liveBorrowApyPct = kam.borrowApyPct;
        liveBorrowUtilPct = kam.utilizationPct;
        activeMaintWt = primaryLst.kamino.emodeMaintWt;
        liveRecommendedLeverage = spec.targetLeverage;
        liveMode = 'loop_active';
      } else {
        activeVenue = 'sanctum_spot';
        activeLst = primaryLst;
        liveBorrowApyPct = 0;
        liveBorrowUtilPct = kam.utilizationPct;
        activeMaintWt = null;
        liveRecommendedLeverage = 1.0;
        liveMode = 'parked_1x_defensive';
      }
    } else if (spec.kind === 'cross_venue_router') {
      const picked = pickCrossVenueBestPair(market, spec.targetLeverage, spec.maxBorrowUtilPct);
      activeVenue = picked.venue;
      activeLst = picked.lst;
      liveBorrowApyPct = picked.borrowApyPct;
      liveBorrowUtilPct = picked.utilPct;
      activeMaintWt = picked.venue === 'sanctum_spot' ? null : picked.maintWt;
      if (picked.venue === 'sanctum_spot' || picked.spreadPct < spec.enterSpreadPct) {
        liveRecommendedLeverage = 1.0;
        liveMode = 'parked_1x_defensive';
        activeVenue = 'sanctum_spot';
        activeLst = defensiveLst;
        liveBorrowApyPct = 0;
        liveBorrowUtilPct = 0;
        activeMaintWt = null;
      } else {
        // Scale leverage smoothly by utilization headroom below maxBorrowUtilPct
        const utilHeadroomFactor = clamp((spec.maxBorrowUtilPct - picked.utilPct) / 6.0, 0.55, 1.0);
        liveRecommendedLeverage = roundTo(1 + (spec.targetLeverage - 1) * utilHeadroomFactor, 2);
        liveMode = 'loop_active';
      }
    } else {
      const venueObj = spec.venue === 'marginfi' ? market.borrowVenues.marginfi : market.borrowVenues.kamino;
      activeVenue = venueObj.venue;
      activeLst = primaryLst;
      liveBorrowApyPct = venueObj.borrowApyPct;
      liveBorrowUtilPct = venueObj.utilizationPct;
      activeMaintWt =
        venueObj.venue === 'marginfi' ? primaryLst.marginfi.emodeMaintWt : primaryLst.kamino.emodeMaintWt;
      const supplyBoost = venueObj.venue === 'marginfi' ? primaryLst.marginfi.lendingAprPct : primaryLst.kamino.supplyApyPct;
      const spreadNow = primaryLst.liveStakingApyPct + supplyBoost - liveBorrowApyPct;

      if (spec.kind === 'static_loop') {
        liveRecommendedLeverage = spec.targetLeverage;
        liveMode = spreadNow <= 0.1 ? 'negative_carry_warning' : 'loop_active';
      } else {
        // Spread-gated loop
        if (spreadNow >= spec.enterSpreadPct && liveBorrowUtilPct < spec.maxBorrowUtilPct) {
          liveRecommendedLeverage = spec.targetLeverage;
          liveMode = 'loop_active';
        } else {
          liveRecommendedLeverage = 1.0;
          liveMode = 'parked_1x_defensive';
        }
      }
    }

    const activeSupplyBoost =
      activeVenue === 'marginfi'
        ? activeLst.marginfi.lendingAprPct
        : activeVenue === 'kamino'
          ? activeLst.kamino.supplyApyPct
          : 0;
    const lstStakingApyPct =
      liveMode === 'lend_native_sol'
        ? roundTo(
            activeVenue === 'marginfi'
              ? market.borrowVenues.marginfi.supplyApyPct
              : market.borrowVenues.kamino.supplyApyPct,
            3,
          )
        : roundTo(activeLst.liveStakingApyPct + activeSupplyBoost, 3);
    const instantSpreadPct =
      activeVenue === 'sanctum_spot' || liveMode === 'lend_native_sol'
        ? 0
        : roundTo(lstStakingApyPct - liveBorrowApyPct, 3);

    // What a loop UI advertises right now for the active venue/asset
    const headlineL =
      spec.kind === 'spot_1x' ||
      spec.kind === 'zero_lev_flip' ||
      activeVenue === 'sanctum_spot' ||
      liveMode === 'lend_native_sol'
        ? 1.0
        : spec.targetLeverage;
    const headlineVenue =
      activeVenue === 'marginfi'
        ? market.borrowVenues.marginfi
        : activeVenue === 'kamino'
          ? market.borrowVenues.kamino
          : null;
    const headlineLst = spec.kind === 'cross_venue_router' ? activeLst : primaryLst;
    const headlineSupplyBoost =
      activeVenue === 'marginfi'
        ? headlineLst.marginfi.lendingAprPct
        : activeVenue === 'kamino'
          ? headlineLst.kamino.supplyApyPct
          : 0;
    const headlineLstApy =
      liveMode === 'lend_native_sol'
        ? lstStakingApyPct
        : headlineLst.liveStakingApyPct + headlineSupplyBoost;
    const headlineInstantApyPct =
      headlineL <= 1.01 || !headlineVenue
        ? roundTo(headlineLstApy, 3)
        : roundTo(headlineL * headlineLstApy - (headlineL - 1) * headlineVenue.borrowApyPct, 3);

    // Upfront round-trip swap friction in % of equity (0 for native SOL lending, otherwise live Jupiter RT)
    const rtFraction = liveMode === 'lend_native_sol' ? 0 : activeLst.roundTripLossBps / 10_000;
    const entryExitFrictionPct =
      headlineL <= 1.01
        ? roundTo(rtFraction * 100, 4)
        : roundTo(headlineL * rtFraction * 100, 4);

    const excessAnnualOverSpotPct = headlineInstantApyPct - headlineLstApy;
    const breakevenDays =
      liveMode === 'lend_native_sol'
        ? 0
        : headlineL <= 1.01
          ? roundTo((entryExitFrictionPct / Math.max(0.1, headlineLstApy)) * 365, 1)
          : excessAnnualOverSpotPct > 0.05
            ? roundTo((((headlineL - 1) * rtFraction * 100) / excessAnnualOverSpotPct) * 365, 1)
            : null;

    const liquidationDepegPct = computeLiquidationDepegPct(
      spec.kind === 'static_loop' ? spec.targetLeverage : liveRecommendedLeverage,
      activeMaintWt,
    );

    // --- Run Daily Path Simulation ---
    const finalApys = new Float64Array(paths);
    const maxDds = new Float64Array(paths);
    let negCarryDaysTotal = 0;
    let leveredDaysTotal = 0;
    let rebalancesTotal = 0;
    let liqCount = 0;
    let loseSolCount = 0;

    const depegMultiplier =
      primaryLst.liquidityTier === 'deep' ? 0.45 : primaryLst.liquidityTier === 'medium' ? 0.95 : 2.1;
    const primaryRt = primaryLst.roundTripLossBps / 10_000;
    const defensiveRt = defensiveLst.roundTripLossBps / 10_000;
    const primarySupplyBoost =
      spec.venue === 'marginfi'
        ? primaryLst.marginfi.lendingAprPct
        : spec.venue === 'kamino'
          ? primaryLst.kamino.supplyApyPct
          : 0;
    const primaryMaintWt =
      spec.venue === 'marginfi'
        ? primaryLst.marginfi.emodeMaintWt ?? 0.9
        : primaryLst.kamino.emodeMaintWt ?? 0.95;

    for (let p = 0; p < paths; p++) {
      let equity = 1.0; // normalized to 1.0 SOL starting equity
      let peak = 1.0;
      let maxDd = 0;
      let currentLev = 1.0;
      let currentAsset: 'primary' | 'defensive' | 'jito' | 'msol' | 'lend_kamino' | 'lend_marginfi' = 'primary';
      let currentVenueSim: 'kamino' | 'marginfi' | 'spot' =
        spec.kind === 'spot_1x' || spec.kind === 'zero_lev_flip'
          ? 'spot'
          : spec.venue === 'marginfi'
            ? 'marginfi'
            : 'kamino';
      let daysSinceFlip = 999;
      let liquidated = false;

      // Initial entry friction (SOL -> LST, plus (L-1) borrowed SOL swapped into LST)
      if (spec.kind === 'spot_1x' || spec.kind === 'zero_lev_flip') {
        equity *= 1 - primaryRt * 0.5;
        currentLev = 1.0;
        currentVenueSim = 'spot';
      } else if (spec.kind === 'static_loop') {
        currentLev = spec.targetLeverage;
        equity *= 1 - currentLev * primaryRt * 0.5;
      } else if (spec.kind === 'spread_gated_loop' || spec.kind === 'regime_flip') {
        // Start in 1x primary LST; end-of-day gate decides whether to loop or lend native SOL
        equity *= 1 - primaryRt * 0.5;
        currentLev = 1.0;
      } else {
        // Cross-venue router starts in 1x INF
        equity *= 1 - defensiveRt * 0.5;
        currentAsset = 'defensive';
        currentVenueSim = 'spot';
        currentLev = 1.0;
      }

      const rowOff = p * horizonDays;

      for (let d = 0; d < horizonDays; d++) {
        const idx = rowOff + d;
        const mfiUtil = mfiUtilGrid[idx]!;
        const kamUtil = kamUtilGrid[idx]!;
        const mfiBorrow = mfiBorrowGrid[idx]!;
        const kamBorrow = kamBorrowGrid[idx]!;
        const stakeDelta = epochStakingDeltaGrid[idx]!;
        const depegBase = depegShockGrid[idx]!;

        daysSinceFlip++;

        // Derived utilization-consistent native SOL lending supply APY on Kamino (15% reserve factor) & Marginfi (4% reserve factor)
        const kamSupplyToday = kamBorrow * (kamUtil / 100) * 0.85;
        const mfiSupplyToday = mfiBorrow * (mfiUtil / 100) * 0.96;

        // Accrue 1 day of net SOL carry FIRST (no look-ahead crystal ball: keepers react AFTER observing today's spike!)
        let dailyLstApyPct: number;
        let dailyBorrowApyPct = 0;
        let dailyDepegPct = 0;
        let maintWtToday = primaryMaintWt;

        if (spec.kind === 'regime_flip' || spec.kind === 'zero_lev_flip') {
          if (currentAsset === 'lend_kamino') {
            dailyLstApyPct = kamSupplyToday;
            dailyBorrowApyPct = 0;
          } else if (currentAsset === 'lend_marginfi') {
            dailyLstApyPct = mfiSupplyToday;
            dailyBorrowApyPct = 0;
          } else if (currentLev > 1.01) {
            dailyLstApyPct = Math.max(2.0, primaryLst.liveStakingApyPct + primarySupplyBoost + stakeDelta);
            dailyBorrowApyPct = kamBorrow;
            dailyDepegPct = depegBase * depegMultiplier;
          } else {
            dailyLstApyPct = Math.max(2.0, primaryLst.liveStakingApyPct + stakeDelta);
            dailyBorrowApyPct = 0;
          }
        } else if (spec.kind === 'cross_venue_router') {
          if (currentLev <= 1.01 || currentAsset === 'defensive') {
            // INF earns staking + slightly higher swap fee yield during volatile days
            dailyLstApyPct = Math.max(2.5, infLst.liveStakingApyPct + stakeDelta * 0.85 + (depegBase > 0 ? 0.55 : 0));
            dailyBorrowApyPct = 0;
          } else {
            const baseApy = currentAsset === 'msol' ? msolLst.liveStakingApyPct : jitoLst.liveStakingApyPct;
            dailyLstApyPct = Math.max(2.0, baseApy + stakeDelta);
            dailyBorrowApyPct = currentVenueSim === 'marginfi' ? mfiBorrow : kamBorrow;
            dailyDepegPct = depegBase * 0.45;
            maintWtToday = 0.95;
          }
        } else if (spec.kind === 'spot_1x') {
          const infVolBonus = spec.primaryLst === 'INF' && depegBase > 0 ? 0.55 : 0;
          dailyLstApyPct = Math.max(2.0, primaryLst.liveStakingApyPct + stakeDelta + infVolBonus);
          dailyBorrowApyPct = 0;
        } else {
          dailyLstApyPct = Math.max(2.0, primaryLst.liveStakingApyPct + primarySupplyBoost + stakeDelta);
          dailyBorrowApyPct = spec.venue === 'marginfi' ? mfiBorrow : kamBorrow;
          dailyDepegPct = depegBase * depegMultiplier;
        }

        // Exact daily compounding rates converted from APYs (prevents APY->APR double-compounding bias)
        const lstDailyRate = Math.pow(1 + Math.max(-99, dailyLstApyPct) / 100, 1 / 365) - 1;
        const borrowDailyRate = Math.pow(1 + Math.max(0, dailyBorrowApyPct) / 100, 1 / 365) - 1;
        const netDailyRate = currentLev * lstDailyRate - (currentLev - 1.0) * borrowDailyRate;

        if (currentLev > 1.01) {
          leveredDaysTotal++;
          if (netDailyRate < 0) negCarryDaysTotal++;
        }

        // Check liquidation on severe temporary depeg shock:
        // Realizes BOTH the full collateral depeg loss AND the 5% liquidation bonus penalty on liquidated debt.
        if (currentLev > 1.01 && dailyDepegPct > 0) {
          const liqThresholdPct = computeLiquidationDepegPct(currentLev, maintWtToday);
          if (liqThresholdPct !== null && dailyDepegPct >= liqThresholdPct) {
            liquidated = true;
            const realizedLossFrac = currentLev * (dailyDepegPct / 100) + 0.05 * (currentLev - 1.0);
            equity *= Math.max(0.05, 1 - realizedLossFrac);
            currentLev = 1.0;
          }
        }

        const dailyGrowth = 1 + netDailyRate;
        equity = Math.max(0.05, equity * dailyGrowth);

        // Mark-to-market drawdown including transient depeg impact on levered equity
        const mtmEquity =
          currentLev > 1.01 && dailyDepegPct > 0
            ? Math.max(0.05, equity * (1 - currentLev * (dailyDepegPct / 100)))
            : equity;

        if (mtmEquity > peak) peak = mtmEquity;
        const dd = peak > 0 ? ((peak - mtmEquity) / peak) * 100 : 0;
        if (dd > maxDd) maxDd = dd;

        // End-of-day keeper / spread-gate reaction (rebalances take effect for day d+1 after paying real swap friction)
        if (spec.kind === 'zero_lev_flip') {
          const lstApyNow = Math.max(2.0, primaryLst.liveStakingApyPct + stakeDelta);
          const bestSup = Math.max(kamSupplyToday, mfiSupplyToday);
          const bestSupAsset: 'lend_kamino' | 'lend_marginfi' =
            mfiSupplyToday > kamSupplyToday + 0.15 ? 'lend_marginfi' : 'lend_kamino';
          if (currentAsset === 'primary' && bestSup > lstApyNow + 0.35) {
            equity *= 1 - primaryRt * 0.5;
            currentAsset = bestSupAsset;
            currentLev = 1.0;
            daysSinceFlip = 0;
            rebalancesTotal++;
          } else if (
            (currentAsset === 'lend_kamino' || currentAsset === 'lend_marginfi') &&
            daysSinceFlip >= spec.minHoldDays &&
            bestSup < lstApyNow - 0.15
          ) {
            equity *= 1 - primaryRt * 0.5;
            currentAsset = 'primary';
            currentLev = 1.0;
            daysSinceFlip = 0;
            rebalancesTotal++;
          }
        } else if (spec.kind === 'regime_flip') {
          const lstApyNow = Math.max(2.0, primaryLst.liveStakingApyPct + primarySupplyBoost + stakeDelta);
          const spreadNow = lstApyNow - kamBorrow;
          const bestSup = Math.max(kamSupplyToday, mfiSupplyToday);
          const bestSupAsset: 'lend_kamino' | 'lend_marginfi' =
            mfiSupplyToday > kamSupplyToday + 0.15 ? 'lend_marginfi' : 'lend_kamino';

          if (currentLev > 1.01 && (kamUtil >= spec.maxBorrowUtilPct || spreadNow <= spec.exitSpreadPct || bestSup > lstApyNow + 0.4)) {
            const goLend = bestSup > lstApyNow + 0.4;
            const stressSlip = depegBase > 0 ? 1.8 : 1.0;
            const swapNotional = goLend ? currentLev : currentLev - 1.0;
            equity *= 1 - swapNotional * (primaryRt * 0.5) * stressSlip;
            currentLev = 1.0;
            currentAsset = goLend ? bestSupAsset : 'primary';
            daysSinceFlip = 0;
            rebalancesTotal++;
          } else if (currentAsset === 'lend_kamino' || currentAsset === 'lend_marginfi') {
            if (daysSinceFlip >= 3 && bestSup < lstApyNow - 0.15) {
              if (kamUtil <= spec.maxBorrowUtilPct - 2.0 && spreadNow >= spec.enterSpreadPct) {
                const headroom = clamp((spec.maxBorrowUtilPct - kamUtil) / 5.0, 0.55, 1.0);
                const targetL = 1 + (spec.targetLeverage - 1) * headroom;
                equity *= 1 - targetL * (primaryRt * 0.5);
                currentLev = targetL;
                currentAsset = 'primary';
              } else {
                equity *= 1 - primaryRt * 0.5;
                currentLev = 1.0;
                currentAsset = 'primary';
              }
              daysSinceFlip = 0;
              rebalancesTotal++;
            }
          } else if (currentLev <= 1.01 && currentAsset === 'primary') {
            if (bestSup > lstApyNow + 0.4) {
              equity *= 1 - primaryRt * 0.5;
              currentAsset = bestSupAsset;
              daysSinceFlip = 0;
              rebalancesTotal++;
            } else if (
              daysSinceFlip >= spec.minHoldDays &&
              kamUtil <= spec.maxBorrowUtilPct - 2.0 &&
              spreadNow >= spec.enterSpreadPct
            ) {
              const headroom = clamp((spec.maxBorrowUtilPct - kamUtil) / 5.0, 0.55, 1.0);
              const targetL = 1 + (spec.targetLeverage - 1) * headroom;
              equity *= 1 - (targetL - 1.0) * (primaryRt * 0.5);
              currentLev = targetL;
              daysSinceFlip = 0;
              rebalancesTotal++;
            }
          }
        } else if (spec.kind === 'spread_gated_loop') {
          const borrowNow = spec.venue === 'marginfi' ? mfiBorrow : kamBorrow;
          const utilNow = spec.venue === 'marginfi' ? mfiUtil : kamUtil;
          const lstApyNow = Math.max(2.0, primaryLst.liveStakingApyPct + primarySupplyBoost + stakeDelta);
          const spreadNow = lstApyNow - borrowNow;

          if (currentLev > 1.01 && (utilNow >= spec.maxBorrowUtilPct || spreadNow <= spec.exitSpreadPct)) {
            const unwindNotional = currentLev - 1.0;
            const stressSlip = depegBase > 0 ? 1.8 : 1.0;
            equity *= 1 - unwindNotional * (primaryRt * 0.5) * stressSlip;
            currentLev = 1.0;
            daysSinceFlip = 0;
            rebalancesTotal++;
          } else if (
            currentLev <= 1.01 &&
            daysSinceFlip >= spec.minHoldDays &&
            utilNow <= spec.maxBorrowUtilPct - 2.0 &&
            spreadNow >= spec.enterSpreadPct
          ) {
            const headroom = clamp((spec.maxBorrowUtilPct - utilNow) / 5.0, 0.55, 1.0);
            const targetL = 1 + (spec.targetLeverage - 1) * headroom;
            const addNotional = targetL - 1.0;
            equity *= 1 - addNotional * (primaryRt * 0.5);
            currentLev = targetL;
            daysSinceFlip = 0;
            rebalancesTotal++;
          }
        } else if (spec.kind === 'cross_venue_router') {
          const msolApy = Math.max(2.0, msolLst.liveStakingApyPct + stakeDelta);
          const jitoApy = Math.max(2.0, jitoLst.liveStakingApyPct + stakeDelta);
          const bestVenue = mfiBorrow + 0.15 < kamBorrow && mfiUtil < spec.maxBorrowUtilPct - 1.5 ? 'marginfi' : 'kamino';
          const bestBorrow = bestVenue === 'marginfi' ? mfiBorrow : kamBorrow;
          const bestUtil = bestVenue === 'marginfi' ? mfiUtil : kamUtil;
          const bestLstChoice: 'msol' | 'jito' = msolApy - bestBorrow - 0.08 >= jitoApy - bestBorrow ? 'msol' : 'jito';
          const bestSpread = bestLstChoice === 'msol' ? msolApy - bestBorrow : jitoApy - bestBorrow;
          const bestLstRt = (bestLstChoice === 'msol' ? msolLst.roundTripLossBps : jitoLst.roundTripLossBps) / 10_000;

          // Evaluate exit strictly against the CURRENTLY OPEN venue & asset (never stay trapped in a spiking venue!)
          const curUtil = currentVenueSim === 'marginfi' ? mfiUtil : kamUtil;
          const curBorrow = currentVenueSim === 'marginfi' ? mfiBorrow : kamBorrow;
          const curLstApy = currentAsset === 'msol' ? msolApy : jitoApy;
          const curSpread = curLstApy - curBorrow;

          if (currentLev > 1.01 && (curUtil >= spec.maxBorrowUtilPct || curSpread <= spec.exitSpreadPct)) {
            const curRt = currentAsset === 'msol' ? msolLst.roundTripLossBps / 10_000 : jitoLst.roundTripLossBps / 10_000;
            const stressSlip = depegBase > 0 ? 1.6 : 1.0;
            equity *= 1 - (currentLev - 1.0) * (curRt * 0.5) * stressSlip - defensiveRt * 0.35;
            currentLev = 1.0;
            currentAsset = 'defensive';
            currentVenueSim = 'spot';
            daysSinceFlip = 0;
            rebalancesTotal++;
          } else if (
            currentLev <= 1.01 &&
            daysSinceFlip >= spec.minHoldDays &&
            bestUtil <= spec.maxBorrowUtilPct - 1.5 &&
            bestSpread >= spec.enterSpreadPct
          ) {
            const headroom = clamp((spec.maxBorrowUtilPct - bestUtil) / 5.5, 0.5, 1.0);
            const targetL = 1 + (spec.targetLeverage - 1) * headroom;
            equity *= 1 - (targetL - 1.0) * (bestLstRt * 0.5) - defensiveRt * 0.35;
            currentLev = targetL;
            currentAsset = bestLstChoice;
            currentVenueSim = bestVenue;
            daysSinceFlip = 0;
            rebalancesTotal++;
          }
        }
      }

      // Final executable unwind back to SOL at horizon end (native SOL lending has zero swap exit cost!)
      const finalExitRt =
        currentAsset === 'lend_kamino' || currentAsset === 'lend_marginfi'
          ? 0
          : spec.kind === 'cross_venue_router'
            ? currentAsset === 'defensive'
              ? defensiveRt
              : currentAsset === 'msol'
                ? msolLst.roundTripLossBps / 10_000
                : jitoLst.roundTripLossBps / 10_000
            : primaryRt;
      equity *= 1 - currentLev * (finalExitRt * 0.5);

      const annualizedSolApyPct = (Math.pow(Math.max(0.05, equity), 365 / horizonDays) - 1) * 100;
      finalApys[p] = annualizedSolApyPct;
      maxDds[p] = maxDd;
      if (liquidated) liqCount++;
      if (equity < 1.0) loseSolCount++;
    }

    pathReturnsByStrategy.set(spec.id, finalApys);

    const sortedApys = Array.from(finalApys).sort((a, b) => a - b);
    const sortedDds = Array.from(maxDds).sort((a, b) => a - b);
    const meanApy = sortedApys.reduce((s, x) => s + x, 0) / paths;
    const medianApy = sortedApys[Math.floor(paths * 0.5)]!;
    const p05Apy = sortedApys[Math.floor(paths * 0.05)]!;
    const p95Apy = sortedApys[Math.floor(paths * 0.95)]!;
    const variance = sortedApys.reduce((s, x) => s + (x - meanApy) ** 2, 0) / Math.max(1, paths - 1);
    const volPct = Math.sqrt(variance);
    const maxDdMean = sortedDds.reduce((s, x) => s + x, 0) / paths;
    const maxDdP95 = sortedDds[Math.floor(paths * 0.95)]!;

    rawStatsByStrategy.set(spec.id, {
      liveMetrics: {
        activeVenue,
        activeLst: activeLst.symbol,
        lstStakingApyPct,
        borrowApyPct: roundTo(liveBorrowApyPct, 3),
        borrowUtilizationPct: roundTo(liveBorrowUtilPct, 2),
        instantSpreadPct,
        headlineInstantApyPct,
        entryExitFrictionPct,
        breakevenDays,
        liveMode,
        liveRecommendedLeverage,
        liquidationDepegPct,
      },
      meanApy,
      medianApy,
      p05Apy,
      p95Apy,
      volPct,
      maxDdMean,
      maxDdP95,
      probLoseSolPct: (loseSolCount / paths) * 100,
      avgNegDays: negCarryDaysTotal / paths,
      avgDaysLevered: leveredDaysTotal / paths,
      avgRebalances: (rebalancesTotal / paths) * (365 / horizonDays),
      liqRatePct: (liqCount / paths) * 100,
    });
  }

  // Benchmark = unlevered 1x JitoSOL paths
  const benchPaths = pathReturnsByStrategy.get('spot-jitosol-1x')!;
  const benchMean = rawStatsByStrategy.get('spot-jitosol-1x')!.meanApy;

  const evaluations: SolLoopStrategyEvaluation[] = activeSpecs.map((spec) => {
    const raw = rawStatsByStrategy.get(spec.id)!;
    const stratPaths = pathReturnsByStrategy.get(spec.id)!;

    let beatCount = 0;
    let downsideSqSum = 0;
    let excessSqSum = 0;
    const excessMean = raw.meanApy - benchMean;

    for (let p = 0; p < paths; p++) {
      const diff = stratPaths[p]! - benchPaths[p]!;
      if (diff > 0.0001) beatCount++;
      if (diff < 0) downsideSqSum += diff * diff;
      excessSqSum += (diff - excessMean) ** 2;
    }

    const trackingError = Math.sqrt(excessSqSum / Math.max(1, paths - 1));
    const downsideDev = Math.sqrt(downsideSqSum / paths);

    // Risk-adjusted metrics relative to unlevered 1x JitoSOL risk-free SOL floor
    const solSharpe =
      spec.id === 'spot-jitosol-1x'
        ? 0
        : trackingError > 0.05
          ? excessMean / trackingError
          : excessMean / 0.15;
    const solSortino =
      spec.id === 'spot-jitosol-1x'
        ? 0
        : downsideDev > 0.05
          ? excessMean / downsideDev
          : excessMean / 0.12;
    const calmarRatio = raw.meanApy / Math.max(0.25, raw.maxDdP95);
    const probBeatBenchmarkPct = (beatCount / paths) * 100;
    const hiddenDragBps = roundTo((raw.liveMetrics.headlineInstantApyPct - raw.meanApy) * 100, 1);

    // Composite Risk-Adjusted Score (0..100), non-saturating so top strategies separate cleanly:
    // Uses Sortino (downside-only risk) more heavily than symmetric Sharpe so upside rate-spike windfalls
    // (like native SOL lending during >90% kink crunches) are rewarded rather than penalized as volatility.
    const calmarContrib = Math.log1p(Math.max(0, calmarRatio)) * 6.0;
    const sharpeContrib = clamp(solSharpe, -3, 3.0) * 2.5;
    const sortinoContrib = clamp(solSortino, -3, 6.0) * 2.4;
    const scoreRaw =
      40 +
      (raw.meanApy - 5.0) * 4.4 +
      excessMean * 3.0 +
      calmarContrib +
      sharpeContrib +
      sortinoContrib +
      (raw.p05Apy - 4.5) * 2.0 +
      (probBeatBenchmarkPct - 50) * 0.12 -
      raw.maxDdP95 * 2.8 -
      raw.probLoseSolPct * 3.2 -
      raw.liqRatePct * 14.0 -
      (raw.avgNegDays / horizonDays) * 32.0;

    const riskAdjustedScore = roundTo(clamp(scoreRaw, 0, 98.0), 1);

    return {
      spec,
      liveMetrics: raw.liveMetrics,
      simulation: {
        paths,
        horizonDays,
        realizedMeanSolApyPct: roundTo(raw.meanApy, 2),
        medianSolApyPct: roundTo(raw.medianApy, 2),
        p05SolApyPct: roundTo(raw.p05Apy, 2),
        p95SolApyPct: roundTo(raw.p95Apy, 2),
        hiddenDragBps,
        excessOverBenchmarkApyPct: roundTo(excessMean, 2),
        solVolatilityPct: roundTo(raw.volPct, 2),
        maxSolDrawdownMeanPct: roundTo(raw.maxDdMean, 2),
        maxSolDrawdownP95Pct: roundTo(raw.maxDdP95, 2),
        solSharpe: roundTo(solSharpe, 2),
        solSortino: roundTo(solSortino, 2),
        calmarRatio: roundTo(calmarRatio, 2),
        probBeatBenchmarkPct: roundTo(probBeatBenchmarkPct, 1),
        probLoseSolPct: roundTo(raw.probLoseSolPct, 2),
        avgNegativeCarryDays: roundTo(raw.avgNegDays, 1),
        avgDaysLevered: roundTo(raw.avgDaysLevered, 1),
        avgRebalancesPerYear: roundTo(raw.avgRebalances, 1),
        liquidationRatePct: roundTo(raw.liqRatePct, 2),
        riskAdjustedScore,
      },
      condensation: {
        status: 'pruned',
        role: null,
        rank: 0,
        rationale: '',
      },
    };
  });

  // Sort all strategies by risk-adjusted score descending
  evaluations.sort((a, b) => b.simulation.riskAdjustedScore - a.simulation.riskAdjustedScore);
  evaluations.forEach((ev, idx) => {
    ev.condensation.rank = idx + 1;
  });

  // --- Risk-Adjusted Condensation: Select Top 3 Non-Redundant Winners strictly by risk-adjusted score & safety gates ---
  const selectedIds = new Set<SolLoopStrategyId>();
  const passesRiskGates = (e: SolLoopStrategyEvaluation) =>
    e.simulation.liquidationRatePct <= 0.1 &&
    e.simulation.probLoseSolPct <= 1.5 &&
    e.simulation.maxSolDrawdownP95Pct <= 4.0 &&
    e.simulation.avgNegativeCarryDays <= 15 &&
    e.simulation.excessOverBenchmarkApyPct > 0.1;

  // 1. #1 Overall Risk-Adjusted Levered/Adaptive Winner (pure score order among gate-passing levered strategies)
  const leveredPassing = evaluations.filter(
    (e) => e.spec.kind !== 'spot_1x' && e.spec.kind !== 'zero_lev_flip' && passesRiskGates(e),
  );
  const winner1 = leveredPassing[0];
  if (winner1) {
    selectedIds.add(winner1.spec.id);
    winner1.condensation.status = 'winner';
    winner1.condensation.role = winner1.spec.kind === 'cross_venue_router' ? 'balanced_carry' : 'aggressive_carry';
    winner1.condensation.rationale =
      `#1 Risk-Adjusted Carry Winner (Score ${winner1.simulation.riskAdjustedScore}, Realized +${winner1.simulation.realizedMeanSolApyPct}% SOL APY, Sharpe ${winner1.simulation.solSharpe}, P95 Max DD ${winner1.simulation.maxSolDrawdownP95Pct}%, ${winner1.simulation.probLoseSolPct}% SOL loss risk).`;
  }

  // 2. #2 Distinct Carry Strategy (preferring complementary kind: regime_flip / router / spread_gated_loop)
  const winner2 =
    leveredPassing.find((e) => !selectedIds.has(e.spec.id) && e.spec.kind !== winner1?.spec.kind) ??
    leveredPassing.find((e) => !selectedIds.has(e.spec.id));
  if (winner2) {
    selectedIds.add(winner2.spec.id);
    winner2.condensation.status = 'winner';
    winner2.condensation.role = winner2.spec.kind === 'cross_venue_router' ? 'balanced_carry' : 'aggressive_carry';
    winner2.condensation.rationale =
      `#2 Complementary Risk-Adjusted Winner (Score ${winner2.simulation.riskAdjustedScore}, Realized +${winner2.simulation.realizedMeanSolApyPct}% SOL APY, P05 +${winner2.simulation.p05SolApyPct}%, ${winner2.simulation.probBeatBenchmarkPct}% beat-spot rate).`;
  }

  // 3. Best Zero-Borrow Defensive Floor (best of zero_lev_flip & spot_1x strictly by score!)
  const winner3 = evaluations.find(
    (e) => (e.spec.kind === 'zero_lev_flip' || e.spec.kind === 'spot_1x') && !selectedIds.has(e.spec.id),
  );
  if (winner3) {
    selectedIds.add(winner3.spec.id);
    winner3.condensation.status = 'winner';
    winner3.condensation.role = 'defensive_floor';
    winner3.condensation.rationale =
      `Zero-borrow defensive SOL floor (Score ${winner3.simulation.riskAdjustedScore}, Realized +${winner3.simulation.realizedMeanSolApyPct}% SOL APY, 0% borrow-spike or liquidation risk, P95 Max DD ${winner3.simulation.maxSolDrawdownP95Pct}%).`;
  }

  // Generate explicit mathematical rejection rationales for every pruned strategy
  for (const ev of evaluations) {
    if (ev.condensation.status === 'winner') continue;
    const reasons: string[] = [];
    if (ev.simulation.liquidationRatePct > 0.1) {
      reasons.push(`non-zero liquidation tail (${ev.simulation.liquidationRatePct}%)`);
    }
    if (ev.simulation.probLoseSolPct > 1.5) {
      reasons.push(`high SOL-loss risk (${ev.simulation.probLoseSolPct}% paths end below 1.0 SOL)`);
    }
    if (ev.simulation.excessOverBenchmarkApyPct <= 0) {
      reasons.push(
        `negative excess alpha (${ev.simulation.excessOverBenchmarkApyPct >= 0 ? '+' : ''}${ev.simulation.excessOverBenchmarkApyPct}% vs 1x JitoSOL)`,
      );
    }
    if (ev.simulation.avgNegativeCarryDays > 15) {
      reasons.push(`${ev.simulation.avgNegativeCarryDays} avg negative-carry bleed days/yr`);
    }
    if (ev.simulation.maxSolDrawdownP95Pct > 4.0) {
      reasons.push(`elevated P95 SOL drawdown (${ev.simulation.maxSolDrawdownP95Pct}%)`);
    }
    if (reasons.length === 0) {
      reasons.push(
        `dominated on risk-adjusted score (${ev.simulation.riskAdjustedScore}) and Sortino (${ev.simulation.solSortino}) by condensed winners`,
      );
    }
    ev.condensation.rationale = `Pruned: ${reasons.join('; ')}.`;
  }

  const condensedWinners = evaluations.filter((e) => e.condensation.status === 'winner');
  const prunedStrategies = evaluations.filter((e) => e.condensation.status === 'pruned');

  return {
    version: SOL_LOOP_ENGINE_VERSION,
    generatedAt: new Date().toISOString(),
    principalSol,
    leverageTier,
    paths,
    horizonDays,
    benchmarkStrategyId: 'spot-jitosol-1x',
    benchmarkMeanSolApyPct: roundTo(benchMean, 2),
    market,
    condensedWinners,
    prunedStrategies,
    allStrategies: evaluations,
  };
}

/**
 * Builds a concrete, verifiable non-custodial atomic flash-loop (or unwind) execution plan
 * using live Jupiter quote data and on-chain venue bank/reserve metadata.
 */
export async function buildSolLoopExecutionPlan(params: {
  strategyId: SolLoopStrategyId;
  action: 'enter' | 'unwind';
  principalSol: number;
  leverageTier?: SolLoopLeverageTier;
  targetLeverage?: number;
  market?: SolLoopMarketSnapshot;
}): Promise<SolLoopExecutionPlan> {
  const leverageTier: SolLoopLeverageTier = params.leverageTier ?? '7.5x';
  const activeSpecs = resolveTieredSolLoopSpecs(leverageTier);
  const spec = activeSpecs.find((s) => s.id === params.strategyId);
  if (!spec) {
    throw new Error(`Unknown SOL loop strategy: ${params.strategyId}`);
  }
  const principalSol = clamp(Number(params.principalSol), 0.1, 100_000);
  const market =
    params.market ??
    (await fetchLiveSolLoopMarketSnapshot({
      principalSol: Math.max(10, Math.min(1000, principalSol)),
    }));

  const evalRes = evaluateAndCondenseSolLoopStrategies(market, {
    principalSol,
    leverageTier,
    paths: 400,
    horizonDays: 365,
  });
  const ev = evalRes.allStrategies.find((s) => s.spec.id === params.strategyId)!;

  const venue = ev.liveMetrics.activeVenue;
  const lst = getLst(market, ev.liveMetrics.activeLst);
  const maxLev =
    venue === 'kamino'
      ? lst.kamino.maxLeverage ?? spec.maxLeverage
      : venue === 'marginfi'
        ? lst.marginfi.maxLeverage ?? spec.maxLeverage
        : 1.0;

  const requestedLeverage =
    params.targetLeverage !== undefined
      ? clamp(Number(params.targetLeverage), 1.0, Math.min(spec.maxLeverage, maxLev))
      : ev.liveMetrics.liveRecommendedLeverage;
  const targetLeverage =
    spec.kind === 'spot_1x' || spec.kind === 'zero_lev_flip' || ev.liveMetrics.liveMode === 'lend_native_sol'
      ? 1.0
      : roundTo(requestedLeverage, 2);

  const flashLoanSol = roundTo(Math.max(0, (targetLeverage - 1) * principalSol), 4);
  const totalCollateralSolValue = roundTo(principalSol * targetLeverage, 4);
  const totalDebtSol = flashLoanSol;
  const expectedLtvPct =
    totalCollateralSolValue > 0 ? roundTo((totalDebtSol / totalCollateralSolValue) * 100, 2) : 0;

  const maintWt =
    venue === 'kamino'
      ? lst.kamino.emodeMaintWt
      : venue === 'marginfi'
        ? lst.marginfi.emodeMaintWt
        : null;
  const healthFactor =
    totalDebtSol > 0 && maintWt
      ? roundTo((totalCollateralSolValue * maintWt) / totalDebtSol, 3)
      : null;
  const liquidationDepegPct = computeLiquidationDepegPct(targetLeverage, maintWt);

  const isLendNative = ev.liveMetrics.liveMode === 'lend_native_sol';
  const rtFraction = isLendNative ? 0 : lst.roundTripLossBps / 10_000;
  const estimatedRoundTripFrictionSol = roundTo(totalCollateralSolValue * rtFraction, 5);
  const estimatedRoundTripFrictionPct = roundTo((estimatedRoundTripFrictionSol / principalSol) * 100, 4);
  const executableNetSolAfterInstantUnwind = roundTo(principalSol - estimatedRoundTripFrictionSol, 5);

  const solPerLst = lst.executableSolPerLst ?? lst.sanctumSolValue ?? 1.15;
  const estLstAmount = roundTo(totalCollateralSolValue / solPerLst, 5);

  let gateStatus: SolLoopExecutionPlan['gateStatus'] = 'approved';
  let gateReason = 'Live net SOL spread clears hurdle with safe borrow utilization headroom.';
  const warnings: string[] = [];

  if (spec.kind === 'spot_1x' || spec.kind === 'zero_lev_flip' || ev.liveMetrics.liveMode === 'lend_native_sol') {
    gateStatus = 'approved';
    gateReason =
      ev.liveMetrics.liveMode === 'lend_native_sol'
        ? `Rate-spike harvest active: supply native SOL directly on ${venue === 'marginfi' ? 'Marginfi' : 'Kamino'} at ${ev.liveMetrics.lstStakingApyPct}% APY with zero borrow or liquidation risk.`
        : 'Zero-borrow unlevered spot LST — no borrow-rate or liquidation risk.';
  } else if (ev.liveMetrics.liveMode === 'negative_carry_warning' || ev.liveMetrics.instantSpreadPct <= 0.1) {
    gateStatus = 'blocked_negative_carry';
    gateReason = `Live spread (${ev.liveMetrics.instantSpreadPct >= 0 ? '+' : ''}${ev.liveMetrics.instantSpreadPct}%) is too tight or negative against ${ev.liveMetrics.borrowApyPct}% SOL borrow at ${ev.liveMetrics.borrowUtilizationPct}% utilization.`;
    warnings.push(gateReason);
  } else if (ev.liveMetrics.liveMode === 'parked_1x_defensive') {
    gateStatus = 'caution_park_1x';
    gateReason = `Spread/utilization guard recommends parking at 1x ${ev.liveMetrics.activeLst} until spread widens or borrow utilization cools.`;
    warnings.push(gateReason);
  }

  if (ev.liveMetrics.borrowUtilizationPct >= 88.0 && targetLeverage > 1.01) {
    warnings.push(
      `SOL borrow utilization is elevated (${ev.liveMetrics.borrowUtilizationPct}% vs 90% kink) — monitor for rapid borrow APR spikes.`,
    );
  }
  if (lst.oracleVsExecutableGapBps !== null && lst.oracleVsExecutableGapBps > 20) {
    warnings.push(
      `Oracle values ${lst.symbol} +${lst.oracleVsExecutableGapBps} bps above executable Jupiter unwind price; dashboard equity overstates unwind SOL.`,
    );
  }

  const venuePool =
    venue === 'kamino'
      ? KAMINO_MAIN_SOL_RESERVE
      : venue === 'marginfi'
        ? MARGINFI_MAIN_SOL_BANK
        : null;
  const collateralPool =
    venue === 'marginfi'
      ? lst.marginfi.bankAddress
      : venue === 'kamino'
        ? KAMINO_MAIN_MARKET
        : lst.mint;
  const venueLabel =
    venue === 'kamino' ? 'Kamino Main E-Mode' : venue === 'marginfi' ? 'Marginfi / Project 0 E-Mode' : 'Sanctum / Jupiter Spot';

  const legs: SolLoopExecutionLeg[] = [];
  if (params.action === 'enter') {
    if (ev.liveMetrics.liveMode === 'lend_native_sol') {
      legs.push({
        step: 1,
        action: 'deposit_collateral',
        protocol: venueLabel,
        assetIn: 'SOL',
        assetOut: 'Native SOL Supply',
        amountIn: principalSol,
        estimatedAmountOut: principalSol,
        poolOrBank: venuePool,
        note: `Supply ${principalSol} native SOL directly into ${venueLabel} to harvest ${ev.liveMetrics.lstStakingApyPct}% spike lending APY (zero swap friction, zero leverage).`,
      });
    } else if (targetLeverage <= 1.01) {
      legs.push({
        step: 1,
        action: 'swap_jupiter',
        protocol: 'Jupiter v6 / Sanctum',
        assetIn: 'SOL',
        assetOut: lst.symbol,
        amountIn: principalSol,
        estimatedAmountOut: roundTo(principalSol / solPerLst, 5),
        poolOrBank: lst.mint,
        note: `Direct 1x swap into ${lst.symbol} (est. half-spread ${(lst.roundTripLossBps / 2).toFixed(2)} bps).`,
      });
    } else {
      legs.push(
        {
          step: 1,
          action: 'flash_borrow',
          protocol: venueLabel,
          assetIn: 'SOL',
          assetOut: 'SOL',
          amountIn: flashLoanSol,
          estimatedAmountOut: flashLoanSol,
          poolOrBank: venuePool,
          note: `Atomic flash-borrow ${flashLoanSol} SOL to reach ${targetLeverage}x exposure in a single transaction.`,
        },
        {
          step: 2,
          action: 'swap_jupiter',
          protocol: 'Jupiter v6 / Sanctum',
          assetIn: 'SOL',
          assetOut: lst.symbol,
          amountIn: totalCollateralSolValue,
          estimatedAmountOut: estLstAmount,
          poolOrBank: lst.mint,
          note: `Swap ${totalCollateralSolValue} SOL (equity + flash) into ${lst.symbol} via ${lst.roundTripRoutes.slice(0, 3).join(' + ') || 'Jupiter'}.`,
        },
        {
          step: 3,
          action: 'deposit_collateral',
          protocol: venueLabel,
          assetIn: lst.symbol,
          assetOut: `${lst.symbol} Collateral`,
          amountIn: estLstAmount,
          estimatedAmountOut: estLstAmount,
          poolOrBank: collateralPool,
          note: `Deposit ${estLstAmount} ${lst.symbol} into E-Mode collateral bank.`,
        },
        {
          step: 4,
          action: 'borrow_sol',
          protocol: venueLabel,
          assetIn: `${lst.symbol} Collateral`,
          assetOut: 'SOL Debt',
          amountIn: totalDebtSol,
          estimatedAmountOut: totalDebtSol,
          poolOrBank: venuePool,
          note: `Borrow ${totalDebtSol} SOL against E-Mode collateral (${expectedLtvPct}% LTV, HF ${healthFactor ?? 'n/a'}).`,
        },
        {
          step: 5,
          action: 'repay_flash',
          protocol: venueLabel,
          assetIn: 'SOL',
          assetOut: 'Flash Closed',
          amountIn: flashLoanSol,
          estimatedAmountOut: flashLoanSol,
          poolOrBank: venuePool,
          note: 'Repay atomic flash loan within the same Solana transaction.',
        },
      );
    }
  } else {
    // Atomic unwind back to native SOL (single exit-leg friction = 0.5 * roundTrip)
    const exitSwapFrictionSol = ev.liveMetrics.liveMode === 'lend_native_sol' ? 0 : roundTo(totalCollateralSolValue * rtFraction * 0.5, 5);
    const netSolReturnedOnUnwind = roundTo(principalSol - exitSwapFrictionSol, 5);
    if (ev.liveMetrics.liveMode === 'lend_native_sol') {
      legs.push({
        step: 1,
        action: 'withdraw_collateral',
        protocol: venueLabel,
        assetIn: 'Native SOL Supply',
        assetOut: 'SOL',
        amountIn: principalSol,
        estimatedAmountOut: principalSol,
        poolOrBank: venuePool,
        note: `Withdraw ${principalSol} native SOL directly from ${venueLabel} (zero swap friction).`,
      });
    } else if (targetLeverage <= 1.01) {
      legs.push({
        step: 1,
        action: 'swap_jupiter',
        protocol: 'Jupiter v6 / Sanctum',
        assetIn: lst.symbol,
        assetOut: 'SOL',
        amountIn: estLstAmount,
        estimatedAmountOut: netSolReturnedOnUnwind,
        poolOrBank: lst.mint,
        note: `Exit 1x ${lst.symbol} back to liquid SOL (est. exit spread ${exitSwapFrictionSol} SOL).`,
      });
    } else {
      const swapOutSol = roundTo(totalCollateralSolValue - exitSwapFrictionSol, 5);
      legs.push(
        {
          step: 1,
          action: 'flash_borrow',
          protocol: venueLabel,
          assetIn: 'SOL',
          assetOut: 'SOL',
          amountIn: totalDebtSol,
          estimatedAmountOut: totalDebtSol,
          poolOrBank: venuePool,
          note: `Flash-borrow ${totalDebtSol} SOL to extinguish entire SOL debt atomically.`,
        },
        {
          step: 2,
          action: 'repay_debt',
          protocol: venueLabel,
          assetIn: 'SOL',
          assetOut: 'Zero Debt',
          amountIn: totalDebtSol,
          estimatedAmountOut: totalDebtSol,
          poolOrBank: venuePool,
          note: `Repay ${totalDebtSol} SOL debt on ${venueLabel}.`,
        },
        {
          step: 3,
          action: 'withdraw_collateral',
          protocol: venueLabel,
          assetIn: `${lst.symbol} Collateral`,
          assetOut: lst.symbol,
          amountIn: estLstAmount,
          estimatedAmountOut: estLstAmount,
          poolOrBank: collateralPool,
          note: `Withdraw ${estLstAmount} ${lst.symbol} free of debt.`,
        },
        {
          step: 4,
          action: 'swap_jupiter',
          protocol: 'Jupiter v6 / Sanctum',
          assetIn: lst.symbol,
          assetOut: 'SOL',
          amountIn: estLstAmount,
          estimatedAmountOut: swapOutSol,
          poolOrBank: lst.mint,
          note: `Swap ${lst.symbol} back to SOL via live Jupiter route.`,
        },
        {
          step: 5,
          action: 'repay_flash',
          protocol: venueLabel,
          assetIn: 'SOL',
          assetOut: 'Net SOL Returned',
          amountIn: totalDebtSol,
          estimatedAmountOut: roundTo(swapOutSol - totalDebtSol, 5),
          poolOrBank: venuePool,
          note: `Repay ${totalDebtSol} SOL flash loan; net executable SOL (${roundTo(swapOutSol - totalDebtSol, 5)} SOL) returned to wallet.`,
        },
      );
    }
  }

  // Recompute headline APY and breakeven days at the actual requested targetLeverage
  const planHeadlineApyPct =
    targetLeverage <= 1.01
      ? ev.liveMetrics.lstStakingApyPct
      : roundTo(
          targetLeverage * ev.liveMetrics.lstStakingApyPct -
            (targetLeverage - 1) * ev.liveMetrics.borrowApyPct,
          3,
        );
  const planExcessOverSpotPct = planHeadlineApyPct - ev.liveMetrics.lstStakingApyPct;
  const planBreakevenDays =
    isLendNative
      ? 0
      : targetLeverage <= 1.01
        ? roundTo((estimatedRoundTripFrictionPct / Math.max(0.1, ev.liveMetrics.lstStakingApyPct)) * 365, 1)
        : planExcessOverSpotPct > 0.05
          ? roundTo((((targetLeverage - 1) * rtFraction * 100) / planExcessOverSpotPct) * 365, 1)
          : null;

  return {
    version: SOL_LOOP_ENGINE_VERSION,
    generatedAt: new Date().toISOString(),
    strategyId: spec.id,
    strategyName: spec.name,
    action: params.action,
    venue,
    lstSymbol: isLendNative ? 'SOL' : lst.symbol,
    lstMint: isLendNative ? WSOL_MINT : lst.mint,
    principalSol,
    targetLeverage,
    flashLoanSol,
    totalCollateralSolValue,
    totalDebtSol,
    expectedLtvPct,
    healthFactor,
    liquidationDepegPct,
    liveHeadlineApyPct: planHeadlineApyPct,
    liveBorrowApyPct: ev.liveMetrics.borrowApyPct,
    liveLstStakingApyPct: ev.liveMetrics.lstStakingApyPct,
    estimatedRoundTripFrictionSol,
    estimatedRoundTripFrictionPct,
    breakevenDays: planBreakevenDays,
    executableNetSolAfterInstantUnwind,
    gateStatus,
    gateReason,
    atomicFlashSupported: venue === 'kamino' || venue === 'marginfi',
    legs,
    warnings,
  };
}

/**
 * Audits an existing SOL-LST / SOL-debt position for hidden SOL bleed vs executable unwind equity.
 */
export function auditSolLstLoopPosition(params: {
  lstSymbol: string;
  lstAmount: number;
  solDebtAmount: number;
  oracleSolPerLst: number;
  executableSolPerLst: number;
  lstStakingApyPct: number;
  solBorrowApyPct: number;
}): PositionSolLoopAudit {
  const oracleCollatSol = params.lstAmount * params.oracleSolPerLst;
  const execCollatSol = params.lstAmount * params.executableSolPerLst;
  const oracleNetSol = oracleCollatSol - params.solDebtAmount;
  const executableNetSol = execCollatSol - params.solDebtAmount;
  const isInsolvent = executableNetSol < 0 || (executableNetSol <= 0 && params.solDebtAmount > 0);
  const impliedLeverage = executableNetSol > 0 ? execCollatSol / executableNetSol : 0;

  const netSolCarryApyPct =
    impliedLeverage > 0
      ? impliedLeverage * params.lstStakingApyPct - (impliedLeverage - 1) * params.solBorrowApyPct
      : 0;
  const excessVsUnleveredApyPct = netSolCarryApyPct - params.lstStakingApyPct;
  const isBleedingSol = isInsolvent || netSolCarryApyPct < 0;
  const isUnderperformingSpot = isInsolvent || excessVsUnleveredApyPct < 0;

  let verdict: string;
  if (isInsolvent) {
    verdict =
      executableNetSol < 0
        ? `Insolvent / underwater position (${roundTo(executableNetSol, 2)} SOL executable equity): ${params.lstSymbol} executable collateral (${roundTo(execCollatSol, 2)} SOL) does not cover ${roundTo(params.solDebtAmount, 2)} SOL debt — severe negative equity / liquidation risk.`
        : `Insolvent / zero-equity position (0 SOL executable equity): ${params.lstSymbol} executable collateral (${roundTo(execCollatSol, 2)} SOL) leaves zero net equity against ${roundTo(params.solDebtAmount, 2)} SOL debt — underwater / liquidation risk.`;
  } else if (isBleedingSol) {
    verdict = `Bleeding SOL (${roundTo(netSolCarryApyPct, 2)}% net SOL APY): SOL borrow (${roundTo(params.solBorrowApyPct, 2)}%) exceeds ${params.lstSymbol} staking yield — unwind to 1x immediately.`;
  } else if (isUnderperformingSpot) {
    verdict = `Underperforming 1x ${params.lstSymbol} by ${roundTo(Math.abs(excessVsUnleveredApyPct), 2)}%/yr — paying leverage risk for less SOL than unlevered staking.`;
  } else {
    verdict = `Positive net SOL carry (+${roundTo(netSolCarryApyPct, 2)}% APY, +${roundTo(excessVsUnleveredApyPct, 2)}% above 1x ${params.lstSymbol}).`;
  }

  return {
    isSolLstLoop: params.lstAmount > 0 && params.solDebtAmount > 0,
    lstSymbol: params.lstSymbol,
    lstAmount: roundTo(params.lstAmount, 6),
    solDebtAmount: roundTo(params.solDebtAmount, 6),
    impliedLeverage: roundTo(impliedLeverage, 2),
    oracleNetSol: roundTo(oracleNetSol, 5),
    executableNetSol: roundTo(executableNetSol, 5),
    oracleVsExecutableGapSol: roundTo(oracleNetSol - executableNetSol, 5),
    lstStakingApyPct: roundTo(params.lstStakingApyPct, 3),
    solBorrowApyPct: roundTo(params.solBorrowApyPct, 3),
    netSolCarryApyPct: roundTo(netSolCarryApyPct, 2),
    excessVsUnleveredApyPct: roundTo(excessVsUnleveredApyPct, 2),
    isBleedingSol,
    isUnderperformingSpot,
    verdict,
  };
}
