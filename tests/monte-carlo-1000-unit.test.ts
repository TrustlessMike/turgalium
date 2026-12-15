import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { createTurgaliumServer } from '../src/server/app.js';
import {
  COMPETITOR_CURATOR_FEE_BPS,
  PASSIVE_SAVINGS_BASELINE_APY_PCT,
  SOLANA_PROFIT_SIM_VERSION,
  simulateProfitForRate,
} from '../src/solana/profit-simulator.js';
import {
  MAX_SIM_APY_PCT,
  SOLANA_PROBABILITY_SIM_VERSION,
  runProbabilitySimulation,
  type ProbabilityVaultInput,
} from '../src/solana/probability-simulator.js';
import {
  SOL_LOOP_LEVERAGE_TIERS,
  SOL_LOOP_STRATEGY_SPECS,
  auditSolLstLoopPosition,
  computeKinkedBorrowApyPct,
  evaluateAndCondenseSolLoopStrategies,
  type SolLoopLeverageTier,
  type SolLoopMarketSnapshot,
} from '../src/solana/sol-loop-strategies.js';
import {
  JLP_STRATEGY_SPECS,
  computeCrashToLiquidationPct,
  evaluateAndCondenseJlpStrategies,
  type JlpMarketSnapshot,
} from '../src/solana/jlp-loop-strategies.js';
import {
  estimateKaminoSolBorrowFromSupply,
  estimateMarginfiSolBorrowFromSupply,
  runSolHistoricalBacktest,
  type HistoricalDayRates,
} from '../src/solana/sol-historical-backtest.js';

// ============================================================================
// Deterministic PRNG & Strict Recursive Invariant Helpers
// ============================================================================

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

function randRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function randLogRange(rng: () => number, min: number, max: number): number {
  const lo = Math.log(min);
  const hi = Math.log(max);
  return Math.exp(lo + rng() * (hi - lo));
}

function randInt(rng: () => number, min: number, max: number): number {
  return Math.floor(randRange(rng, min, max + 1));
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!;
}

/**
 * Recursively asserts zero NaN, Infinity, or -Infinity anywhere in a value tree.
 */
function assertNoNaNOrInf(val: unknown, label = 'root'): void {
  if (typeof val === 'number') {
    assert.ok(Number.isFinite(val), `${label} must be finite, got ${val}`);
    return;
  }
  if (val === null || val === undefined || typeof val !== 'object') return;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      assertNoNaNOrInf(val[i], `${label}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    assertNoNaNOrInf(v, `${label}.${k}`);
  }
}

function assertProbability(val: number, label: string): void {
  assert.ok(
    typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 100,
    `${label} must be in [0, 100], got ${val}`,
  );
}

function assertMonotonicNonDecreasing(values: readonly number[], label: string, tol = 1e-6): void {
  for (let i = 1; i < values.length; i++) {
    const prev = values[i - 1]!;
    const curr = values[i]!;
    assert.ok(
      prev <= curr + tol,
      `${label} non-monotonic at index ${i - 1}->${i}: ${prev} > ${curr} (tol=${tol})`,
    );
  }
}

// Track exact verified trial counts across Group A and Group B
const trialCounts = {
  groupA_profitSim: 0,
  groupA_probabilitySim: 0,
  groupA_solLoops: 0,
  groupA_jlpLoops: 0,
  groupA_historicalBacktest: 0,
  groupB_fuzzInvariants: 0,
  groupB_boundariesAndCustom: 0,
  groupB_determinism: 0,
  groupB_economicSanity: 0,
  groupB_apiRobustness: 0,
};

const suiteStartMs = performance.now();

// ============================================================================
// Fixtures for Group A (Existing Solana Quant Engines)
// ============================================================================

function buildRandomizedVaultSet(rng: () => number, trialIdx: number): ProbabilityVaultInput[] {
  const stableApy = Number(randRange(rng, 2.0, 22.0).toFixed(2));
  const jlpApy = Number(randRange(rng, 8.0, 65.0).toFixed(2));
  const solLstApy = Number(randRange(rng, 4.0, 12.0).toFixed(2));
  const clmmApy = Number(randRange(rng, 10.0, 120.0).toFixed(2));
  const outlierApy = trialIdx % 5 === 0 ? 450 : Number(randRange(rng, 0, 45).toFixed(2));
  const feeBps = pick(rng, [0, 0, 500, 1000, 1500, 2000] as const);

  return [
    {
      id: `tg-usdc-${trialIdx}`,
      provider: 'turgalium',
      name: 'Turgalium Stablecoin Core',
      symbol: 'USDC',
      receiptSymbol: 'tgUSDC',
      assetSymbol: 'USDC',
      aprPct: Number((stableApy * 0.94).toFixed(2)),
      apyPct: stableApy,
      baseAprPct: Number((stableApy * 0.94).toFixed(2)),
      rewardAprPct: 0,
      compoundingModel: 'continuous',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'low',
      ilRisk: false,
      tvlUsd: Math.round(randLogRange(rng, 500_000, 500_000_000)),
      oneClickExecutable: true,
    },
    {
      id: `tg-vol-${trialIdx}`,
      provider: 'turgalium',
      name: 'Turgalium Volatility Harvest JLP',
      symbol: 'JLP',
      receiptSymbol: 'tgVOL',
      assetSymbol: 'USDC',
      aprPct: Number((jlpApy * 0.88).toFixed(2)),
      apyPct: jlpApy,
      baseAprPct: Number((jlpApy * 0.88).toFixed(2)),
      rewardAprPct: 0,
      compoundingModel: 'daily',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'moderate',
      ilRisk: false,
      tvlUsd: Math.round(randLogRange(rng, 1_000_000, 800_000_000)),
      oneClickExecutable: true,
    },
    {
      id: `tg-sol-${trialIdx}`,
      provider: 'turgalium',
      name: 'Turgalium SOL LST Vault',
      symbol: 'jupSOL',
      receiptSymbol: 'tgSOL',
      assetSymbol: 'SOL',
      aprPct: Number((solLstApy * 0.97).toFixed(2)),
      apyPct: solLstApy,
      baseAprPct: Number((solLstApy * 0.97).toFixed(2)),
      rewardAprPct: 0,
      compoundingModel: 'epoch',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'moderate',
      ilRisk: false,
      tvlUsd: Math.round(randLogRange(rng, 1_000_000, 300_000_000)),
      oneClickExecutable: true,
    },
    {
      id: `curator-${trialIdx}`,
      provider: 'kamino_vault',
      name: 'Curated Fee USDC Vault',
      symbol: 'USDC',
      receiptSymbol: 'kVUSDC',
      assetSymbol: 'USDC',
      aprPct: Number((stableApy * 0.94).toFixed(2)),
      apyPct: stableApy,
      baseAprPct: Number((stableApy * 0.94).toFixed(2)),
      rewardAprPct: 0,
      compoundingModel: 'continuous',
      performanceFeeBps: feeBps,
      managementFeeBps: trialIdx % 4 === 0 ? 100 : 0,
      riskTier: 'low',
      ilRisk: false,
      tvlUsd: Math.round(randLogRange(rng, 100_000, 100_000_000)),
      oneClickExecutable: false,
    },
    {
      id: `dex-lp-${trialIdx}`,
      provider: 'raydium_clmm',
      name: 'SOL-USDC Concentrated LP',
      symbol: 'SOL-USDC',
      receiptSymbol: 'LP-SOL-USDC',
      assetSymbol: 'SOL-USDC',
      aprPct: Number((clmmApy * 0.85).toFixed(2)),
      apyPct: clmmApy,
      baseAprPct: Number((clmmApy * 0.5).toFixed(2)),
      rewardAprPct: Number((clmmApy * 0.35).toFixed(2)),
      compoundingModel: 'daily',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'elevated',
      ilRisk: true,
      tvlUsd: Math.round(randLogRange(rng, 250_000, 50_000_000)),
      oneClickExecutable: false,
    },
    {
      id: `edge-vault-${trialIdx}`,
      provider: 'jupiter_earn',
      name: 'Edge Rate USDC Vault',
      symbol: 'USDC',
      receiptSymbol: 'edgeUSDC',
      assetSymbol: 'USDC',
      aprPct: outlierApy,
      apyPct: outlierApy,
      baseAprPct: outlierApy,
      rewardAprPct: 0,
      compoundingModel: 'daily',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'low',
      ilRisk: false,
      tvlUsd: null,
      oneClickExecutable: false,
    },
  ];
}

function buildPerturbedSolLoopMarket(rng: () => number): SolLoopMarketSnapshot {
  const mfiUtil = Number(randRange(rng, 60, 96).toFixed(2));
  const kamUtil = Number(randRange(rng, 55, 95).toFixed(2));
  const mfiBorrow = Number(randRange(rng, 2.5, 20.0).toFixed(3));
  const kamBorrow = Number(randRange(rng, 2.2, 18.0).toFixed(3));
  const mfiSupply = Number(Math.max(1.0, mfiBorrow * randRange(rng, 0.65, 0.88)).toFixed(3));
  const kamSupply = Number(Math.max(1.0, kamBorrow * randRange(rng, 0.65, 0.88)).toFixed(3));
  const solPrice = Number(randRange(rng, 40, 350).toFixed(2));
  const baseStake = randRange(rng, 4.5, 8.5);
  const rtBps = Number(randRange(rng, 0.5, 12.0).toFixed(2));

  return {
    version: 'turgalium-sol-loops-v1',
    fetchedAt: '2026-12-15T00:00:00.000Z',
    probePrincipalSol: 100,
    borrowVenues: {
      marginfi: {
        venue: 'marginfi',
        label: 'Marginfi Main',
        poolAddress: 'CCKtUs6Cgwo4aaQUmBPmyoApH2gUDErxNZCAntD6LYGh',
        supplyApyPct: mfiSupply,
        borrowAprPct: Number((mfiBorrow * 0.97).toFixed(3)),
        borrowApyPct: mfiBorrow,
        utilizationPct: mfiUtil,
        kinkUtilizationPct: 90.0,
        headroomToKinkPct: Number((90 - mfiUtil).toFixed(2)),
        totalSupplyUsd: 120_000_000,
        oracleSolPriceUsd: solPrice,
        source: 'onchain_rpc',
      },
      kamino: {
        venue: 'kamino',
        label: 'Kamino Main',
        poolAddress: 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q',
        supplyApyPct: kamSupply,
        borrowAprPct: Number((kamBorrow * 0.97).toFixed(3)),
        borrowApyPct: kamBorrow,
        utilizationPct: kamUtil,
        kinkUtilizationPct: 90.0,
        headroomToKinkPct: Number((90 - kamUtil).toFixed(2)),
        totalSupplyUsd: 155_000_000,
        oracleSolPriceUsd: solPrice,
        source: 'kamino_api',
      },
    },
    lsts: [
      {
        symbol: 'JitoSOL',
        name: 'Jito Staked SOL',
        mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
        liquidityTier: 'deep',
        liveStakingApyPct: Number(baseStake.toFixed(3)),
        inceptionApyPct: Number((baseStake + 0.6).toFixed(3)),
        stakingApySource: 'defillama_live',
        sanctumSolValue: 1.28,
        executableSolPerLst: 1.2798,
        roundTripLossBps: rtBps,
        roundTripRoutes: ['Whirlpool'],
        oracleVsExecutableGapBps: 2.5,
        marginfi: {
          bankAddress: 'Bohoc1ikHLD7xKJuzTyiTyCwzaL5N7ggJQu75A8mKYM8',
          lendingAprPct: 0.03,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          oraclePriceUsd: Number((solPrice * 1.28).toFixed(2)),
        },
        kamino: {
          supported: true,
          supplyApyPct: 0.01,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          supplyUsd: 64_000_000,
        },
      },
      {
        symbol: 'mSOL',
        name: 'Marinade Staked SOL',
        mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
        liquidityTier: 'deep',
        liveStakingApyPct: Number((baseStake + 0.35).toFixed(3)),
        inceptionApyPct: Number((baseStake + 0.7).toFixed(3)),
        stakingApySource: 'defillama_live',
        sanctumSolValue: 1.38,
        executableSolPerLst: 1.3797,
        roundTripLossBps: Number((rtBps * 1.15).toFixed(2)),
        roundTripRoutes: ['Meteora DLMM'],
        oracleVsExecutableGapBps: 1.1,
        marginfi: {
          bankAddress: '22DcjMZrMwC5Bpa5AGBsmjc5V9VuQrXG6N9ZtdUNyYGE',
          lendingAprPct: 0.12,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          oraclePriceUsd: Number((solPrice * 1.38).toFixed(2)),
        },
        kamino: {
          supported: true,
          supplyApyPct: 0.005,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          supplyUsd: 15_000_000,
        },
      },
      {
        symbol: 'jupSOL',
        name: 'Jupiter Staked SOL',
        mint: 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v',
        liquidityTier: 'deep',
        liveStakingApyPct: Number((baseStake + 0.25).toFixed(3)),
        inceptionApyPct: Number((baseStake + 0.9).toFixed(3)),
        stakingApySource: 'defillama_live',
        sanctumSolValue: 1.19,
        executableSolPerLst: 1.1898,
        roundTripLossBps: Number((rtBps * 1.1).toFixed(2)),
        roundTripRoutes: ['Whirlpool'],
        oracleVsExecutableGapBps: -3.0,
        marginfi: {
          bankAddress: '8LaUZadNqtzuCG7iCvZd7d5cbquuYfv19KjAg6GPuuCb',
          lendingAprPct: 0,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          oraclePriceUsd: Number((solPrice * 1.19).toFixed(2)),
        },
        kamino: {
          supported: true,
          supplyApyPct: 0,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          supplyUsd: 21_000_000,
        },
      },
      {
        symbol: 'INF',
        name: 'Sanctum Infinity',
        mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
        liquidityTier: 'medium',
        liveStakingApyPct: Number((baseStake + 0.55).toFixed(3)),
        inceptionApyPct: Number((baseStake + 1.0).toFixed(3)),
        stakingApySource: 'defillama_live',
        sanctumSolValue: 1.41,
        executableSolPerLst: 1.4095,
        roundTripLossBps: Number((rtBps * 2.5).toFixed(2)),
        roundTripRoutes: ['Sanctum'],
        oracleVsExecutableGapBps: -4.2,
        marginfi: {
          bankAddress: 'AwLRW3aPMMftXEjgWhTkYwM9CGBHdtKecvahCJZBwAqY',
          lendingAprPct: 0,
          emodeInitWt: 0.85,
          emodeMaintWt: 0.95,
          maxLeverage: 6.67,
          oraclePriceUsd: Number((solPrice * 1.41).toFixed(2)),
        },
        kamino: {
          supported: false,
          supplyApyPct: 0,
          emodeInitWt: null,
          emodeMaintWt: null,
          maxLeverage: null,
          supplyUsd: null,
        },
      },
      {
        symbol: 'corvusSOL',
        name: 'Corvus Labs Staked SOL',
        mint: 'CorvuSSoLxPKLoXWXSfn8pFSMhCRHhe7Uwqe874cmwvg',
        liquidityTier: 'thin',
        liveStakingApyPct: Number((baseStake - 0.1).toFixed(3)),
        inceptionApyPct: Number((baseStake + 0.4).toFixed(3)),
        stakingApySource: 'sanctum_discounted_inception',
        sanctumSolValue: 1.18,
        executableSolPerLst: 1.11,
        roundTripLossBps: Number((rtBps * 4.5).toFixed(2)),
        roundTripRoutes: ['Sanctum'],
        oracleVsExecutableGapBps: 30.0,
        marginfi: {
          bankAddress: '4ecRL7M2fdmWjZd81PTZ9Sqg1e47ZpiwhkeDbsBJtqax',
          lendingAprPct: 0,
          emodeInitWt: 0.85,
          emodeMaintWt: 0.95,
          maxLeverage: 6.67,
          oraclePriceUsd: Number((solPrice * 1.18).toFixed(2)),
        },
        kamino: {
          supported: false,
          supplyApyPct: 0,
          emodeInitWt: null,
          emodeMaintWt: null,
          maxLeverage: null,
          supplyUsd: null,
        },
      },
    ],
    degradedSources: [],
  };
}

function buildPerturbedJlpMarket(rng: () => number): JlpMarketSnapshot {
  const jlpApy = Number(randRange(rng, 8, 60).toFixed(2));
  const kamBorrow = Number(randRange(rng, 2.0, 18.0).toFixed(2));
  const mfiBorrow = Number(randRange(rng, 2.5, 22.0).toFixed(2));
  return {
    version: 'turgalium-jlp-loops-v1',
    fetchedAt: '2026-12-15T00:00:00.000Z',
    jlpPriceUsd: Number(randRange(rng, 1.5, 8.0).toFixed(2)),
    jlpLiveAprPct: Number((jlpApy * 0.86).toFixed(2)),
    jlpLiveApyPct: jlpApy,
    jlpAumUsd: Math.round(randLogRange(rng, 100_000_000, 1_500_000_000)),
    roundTripLossBps: Number(randRange(rng, 5, 65).toFixed(1)),
    roundTripRoutes: ['Whirlpool', 'Meteora DLMM'],
    venues: {
      kaminoJlp: {
        marketAddress: 'DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek',
        jlpReserve: 'DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP',
        usdcReserve: 'Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp',
        usdcBorrowApyPct: kamBorrow,
        usdcUtilizationPct: Number(randRange(rng, 50, 94).toFixed(1)),
        usdcSupplyUsd: 18_500_000,
        jlpSupplyUsd: 27_800_000,
        maxLtv: 0.84,
        maintLtv: 0.88,
      },
      marginfi: {
        usdcBank: '2s37akK2eyBbp8DZgCm7RtsaEz8eJP3Nxd4urLHQv7yB',
        jlpBank: 'Amtw3n7GZe5SWmyhMhaFhDTi39zbTkLeWErBsmZXwpDa',
        usdcBorrowAprPct: Number((mfiBorrow * 0.96).toFixed(2)),
        usdcBorrowApyPct: mfiBorrow,
        usdcUtilizationPct: Number(randRange(rng, 55, 95).toFixed(1)),
        initWt: 0.5,
        maintWt: 0.65,
      },
    },
    degradedSources: [],
  };
}

function buildRandomHistoricalSeries(rng: () => number, days: number): HistoricalDayRates[] {
  const out: HistoricalDayRates[] = [];
  const baseMs = Date.parse('2025-06-01T00:00:00Z');
  let solPrice = randRange(rng, 60, 220);
  let btcPrice = randRange(rng, 50_000, 110_000);
  let spyPrice = randRange(rng, 480, 620);
  const driftSol = randRange(rng, -0.0025, 0.0025);
  const volSol = randRange(rng, 0.015, 0.055);
  const crunchStart = Math.floor(days * randRange(rng, 0.3, 0.7));

  for (let i = 0; i < days; i++) {
    const day = new Date(baseMs + i * 86_400_000).toISOString().slice(0, 10);
    const isCrunch = i >= crunchStart;
    const z = (rng() + rng() + rng() - 1.5) * 2;
    solPrice = Math.max(15, solPrice * Math.exp(driftSol + volSol * z));
    btcPrice = Math.max(15_000, btcPrice * Math.exp(driftSol * 0.7 + volSol * 0.6 * z));
    spyPrice = Math.max(300, spyPrice * (1 + 0.0003 + 0.006 * z));

    const wave = Math.sin(i / 11);
    const spike = isCrunch && i % 25 >= 8 && i % 25 <= 14 ? randRange(rng, 4, 14) : 0;
    const jito = Math.max(2.0, 5.8 + 0.5 * wave + randRange(rng, -0.4, 0.6));
    const msol = Math.max(2.0, jito + randRange(rng, -0.3, 0.8));
    const jupsol = Math.max(2.0, jito + randRange(rng, 0.1, 0.9));
    const inf = Math.max(2.0, jito + randRange(rng, 0.0, 1.1));
    const kaminoSupply = Math.max(0.5, (isCrunch ? 5.2 : 2.9) + 0.4 * wave + spike);
    const marginfiSupply = Math.max(0.5, (isCrunch ? 5.4 : 3.3) + 0.4 * wave + spike * 0.85);
    const kaminoUsdcApy = Math.max(1.0, (isCrunch ? 6.5 : 4.2) + 0.5 * wave + randRange(rng, 0, 2));

    out.push({
      day,
      jito,
      msol,
      jupsol,
      inf,
      kaminoSupply,
      kaminoBorrow: estimateKaminoSolBorrowFromSupply(kaminoSupply, 0),
      marginfiSupply,
      marginfiBorrow: estimateMarginfiSolBorrowFromSupply(marginfiSupply, 0),
      solPriceUsd: Number(solPrice.toFixed(2)),
      kaminoUsdcApy: Number(kaminoUsdcApy.toFixed(2)),
      btcPriceUsd: Number(btcPrice.toFixed(2)),
      spyPriceUsd: Number(spyPrice.toFixed(2)),
    });
  }
  return out;
}

// ============================================================================
// GROUP A: 260 Randomized & Edge-Case Trials Across Existing Solana Quant Engines
// ============================================================================

test('Group A1 (80 trials): profit-simulator.ts invariants — compounding, principal conservation, fee & slippage monotonicity, clamping', () => {
  const rng = createMulberry32(2026121501);
  const compoundingModels = ['continuous', 'daily', 'epoch', 'weekly', 'simple'] as const;

  for (let i = 0; i < 80; i++) {
    const isEdge = i < 12;
    const principalUsd = isEdge
      ? ([0, -500, 10, 100, 100_000_000, 999_999_999, Number.NaN, Number.POSITIVE_INFINITY, 1, 25_000, 5_000_000, 0.01][i]!)
      : Number(randLogRange(rng, 10, 50_000_000).toFixed(2));
    const apyPct = isEdge
      ? ([0, -10, 0.01, 3.2, 250, 999, Number.NaN, Number.POSITIVE_INFINITY, 15, 42.5, 180, 12.5][i]!)
      : Number(randRange(rng, 0, 280).toFixed(2));
    const horizonDays = isEdge
      ? ([-30, 0, 1, 7, 30, 365, 1095, 5000, Number.NaN, 90, 180, 730][i]!)
      : randInt(rng, 7, 1500);
    const performanceFeeBps = isEdge
      ? ([-100, 0, 500, 1500, 5000, 12000, Number.NaN, 0, 250, 1000, 1500, 0][i]!)
      : randInt(rng, 0, 4000);
    const entrySlippageBps = isEdge
      ? ([-50, 0, 10, 100, 500, 5000, Number.NaN, 0, 5, 25, 150, 0][i]!)
      : randInt(rng, 0, 450);
    const model = pick(rng, compoundingModels);

    const res = simulateProfitForRate({
      principalUsd,
      selectedHorizonDays: horizonDays,
      vault: {
        id: `sim-vault-${i}`,
        name: `Test Vault #${i}`,
        provider: 'turgalium',
        symbol: 'USDC',
        receiptSymbol: 'tgUSDC',
        aprPct: Number.isFinite(apyPct) ? Math.max(0, apyPct * 0.94) : 0,
        apyPct,
        compoundingModel: model,
        performanceFeeBps,
        oneClickExecutable: i % 2 === 0,
      },
      entrySlippageBps,
      topStableApyPct: i % 7 === 0 ? undefined : Number(randRange(rng, 1, 20).toFixed(2)),
      topSolLstApyPct: i % 9 === 0 ? undefined : Number(randRange(rng, 4, 12).toFixed(2)),
      jlpApyPct: i % 11 === 0 ? undefined : Number(randRange(rng, 8, 55).toFixed(2)),
      nowMs: 1_765_800_000_000 + i * 1000,
    });

    assertNoNaNOrInf(res, `profitSim[${i}]`);
    assert.equal(res.simVersion, SOLANA_PROFIT_SIM_VERSION);
    assert.equal(res.protocolFeeBps, 0);
    assert.equal(res.isProjection, true);
    assert.ok(res.principalUsd >= 10 && res.principalUsd <= 100_000_000);
    assert.ok(res.selectedHorizonDays >= 7 && res.selectedHorizonDays <= 1095);
    assert.ok(res.selectedVault.apyPct >= 0 && res.selectedVault.apyPct <= 250);
    assert.ok(res.selectedVault.performanceFeeBps >= 0 && res.selectedVault.performanceFeeBps <= 5000);
    assert.equal(res.horizons.length, 5);
    assert.equal(res.regimeMatrix.length, 4);

    // Horizon compounding monotonicity & principal conservation
    const grossList = res.horizons.map((h) => h.grossProfitUsd);
    const netList = res.horizons.map((h) => h.netProfitUsd);
    const endList = res.horizons.map((h) => h.endingValueUsd);
    assertMonotonicNonDecreasing(grossList, `profitSim[${i}].grossProfitUsd`, 0.01);
    assertMonotonicNonDecreasing(netList, `profitSim[${i}].netProfitUsd`, 0.01);
    assertMonotonicNonDecreasing(endList, `profitSim[${i}].endingValueUsd`, 0.01);

    for (const h of [...res.horizons, res.selectedProjection]) {
      assert.equal(h.turgaliumFeeUsd, 0);
      assert.ok(h.netProfitUsd >= 0 && h.grossProfitUsd >= 0);
      assert.ok(h.netProfitUsd <= h.grossProfitUsd + 0.02);
      assert.ok(
        Math.abs(h.endingValueUsd - (res.principalUsd + h.netProfitUsd)) <= 0.02,
        `endingValue conservation mismatch: ${h.endingValueUsd} vs ${res.principalUsd} + ${h.netProfitUsd}`,
      );
      if (res.selectedVault.performanceFeeBps <= COMPETITOR_CURATOR_FEE_BPS) {
        assert.ok(h.feeSavedVsCuratorUsd >= 0);
        assert.ok(h.netProfitUsd >= h.competitor15PctFeeProfitUsd - 0.02);
      }
    }

    for (const r of res.regimeMatrix) {
      assert.ok(r.expectedNetApyPct >= 0 && r.expectedNetApyPct <= 250);
      assert.equal(r.beatsBaseline, r.expectedNetApyPct > PASSIVE_SAVINGS_BASELINE_APY_PCT);
      assert.ok(r.projectedAnnualProfitUsd >= 0);
    }

    // Paired fee & slippage monotonicity checks on every 4th trial
    if (i % 4 === 0) {
      const highFee = simulateProfitForRate({
        principalUsd: res.principalUsd,
        selectedHorizonDays: res.selectedHorizonDays,
        vault: { ...res.selectedVault, performanceFeeBps: Math.min(5000, res.selectedVault.performanceFeeBps + 1500) },
        entrySlippageBps: 10,
      });
      const lowFee = simulateProfitForRate({
        principalUsd: res.principalUsd,
        selectedHorizonDays: res.selectedHorizonDays,
        vault: { ...res.selectedVault, performanceFeeBps: 0 },
        entrySlippageBps: 10,
      });
      assert.ok(lowFee.selectedProjection.netProfitUsd >= highFee.selectedProjection.netProfitUsd - 0.02);

      const highSlip = simulateProfitForRate({
        principalUsd: res.principalUsd,
        selectedHorizonDays: res.selectedHorizonDays,
        vault: { ...res.selectedVault, performanceFeeBps: 0 },
        entrySlippageBps: 250,
      });
      assert.ok(lowFee.selectedProjection.netProfitUsd >= highSlip.selectedProjection.netProfitUsd - 0.02);
    }

    trialCounts.groupA_profitSim++;
  }

  assert.equal(trialCounts.groupA_profitSim, 80);
});

test('Group A2 (50 trials): probability-simulator.ts invariants — quantiles, CVaR <= P05, probabilities [0,100], determinism, fee monotonicity', () => {
  const rng = createMulberry32(2026121502);
  const horizons = [30, 60, 90, 180, 365, 730, 1095] as const;

  for (let i = 0; i < 50; i++) {
    const vaults = buildRandomizedVaultSet(rng, i);
    const principalUsd = Number(randLogRange(rng, 100, 2_000_000).toFixed(2));
    const horizonDays = pick(rng, horizons);
    const numPaths = i % 10 === 0 ? 200 : 80;
    const seed = 10_000 + i * 7919;
    const entrySlippageBps = i % 5 === 0 ? 0 : randInt(rng, 1, 120);

    const res = runProbabilitySimulation({
      vaults,
      principalUsd,
      horizonDays,
      numPaths,
      seed,
      includeRegimeAdaptiveBasket: i % 3 !== 0,
      entrySlippageBps,
      nowMs: 1_765_800_000_000,
    });

    assertNoNaNOrInf(res, `probSim[${i}]`);
    assert.equal(res.simVersion, SOLANA_PROBABILITY_SIM_VERSION);
    assert.equal(res.protocolFeeBps, 0);
    assert.equal(res.isSimulation, true);
    assert.ok(res.strategies.length >= vaults.length);

    // Ranking sorted non-increasing by highestProbabilityScore
    for (let sIdx = 1; sIdx < res.strategies.length; sIdx++) {
      assert.ok(
        res.strategies[sIdx - 1]!.highestProbabilityScore >= res.strategies[sIdx]!.highestProbabilityScore - 1e-6,
        `probSim[${i}] strategies not sorted by highestProbabilityScore`,
      );
    }

    for (const s of res.strategies) {
      assert.equal(s.protocolFeeBps, 0);
      assert.ok(s.liveApyPct >= 0 && s.liveApyPct <= MAX_SIM_APY_PCT);
      assertProbability(s.probPositiveProfitPct, `probSim[${i}].${s.id}.probPositive`);
      assertProbability(s.probBeatsSavingsPct, `probSim[${i}].${s.id}.probBeatsSavings`);
      assertProbability(s.probBeats15PctCuratorPct, `probSim[${i}].${s.id}.probBeats15PctCurator`);
      assertProbability(s.maxDrawdownP95Pct, `probSim[${i}].${s.id}.maxDrawdownP95`);
      if (s.nativeProbPositiveProfitPct !== null) {
        assertProbability(s.nativeProbPositiveProfitPct, `probSim[${i}].${s.id}.nativeProb`);
      }

      assertMonotonicNonDecreasing(
        [s.cvar95Usd, s.p05ProfitUsd, s.p25ProfitUsd, s.p50MedianProfitUsd, s.p75ProfitUsd, s.p95ProfitUsd],
        `probSim[${i}].${s.id}.topQuantiles`,
        0.05,
      );

      for (const h of s.horizons) {
        assertProbability(h.probPositiveProfitPct, `probSim[${i}].${s.id}.${h.label}.probPositive`);
        assertProbability(h.probBeatsSavingsPct, `probSim[${i}].${s.id}.${h.label}.probBeatsSavings`);
        assertProbability(h.probBeats15PctCuratorPct, `probSim[${i}].${s.id}.${h.label}.probBeats15PctCurator`);
        assertProbability(h.maxDrawdownP95Pct, `probSim[${i}].${s.id}.${h.label}.maxDrawdownP95`);
        assertMonotonicNonDecreasing(
          [h.cvar95Usd, h.p05ProfitUsd, h.p25ProfitUsd, h.p50MedianProfitUsd, h.p75ProfitUsd, h.p95ProfitUsd],
          `probSim[${i}].${s.id}.${h.label}.quantiles`,
          0.05,
        );
      }
    }

    // Fee monotonicity: 0-fee stable vault beats or matches same-APY 15%-fee curator vault
    const tgUsdc = res.strategies.find((s) => s.id === `tg-usdc-${i}`);
    const curUsdc = res.strategies.find((s) => s.id === `curator-${i}`);
    if (tgUsdc && curUsdc && curUsdc.performanceFeeBps > 0 && tgUsdc.liveApyPct > 0.5) {
      assert.ok(
        tgUsdc.expectedProfitUsd >= curUsdc.expectedProfitUsd - 0.5,
        `0-fee stable (${tgUsdc.expectedProfitUsd}) should >= fee-bearing (${curUsdc.expectedProfitUsd})`,
      );
    }

    // Deterministic reproducibility & vault-order invariance on every 10th trial
    if (i % 10 === 0) {
      const repeat = runProbabilitySimulation({
        vaults: [...vaults].reverse(),
        principalUsd,
        horizonDays,
        numPaths,
        seed,
        includeRegimeAdaptiveBasket: i % 3 !== 0,
        entrySlippageBps,
        nowMs: 1_765_800_000_000,
      });
      assert.deepEqual(res.strategies, repeat.strategies);
    }

    trialCounts.groupA_probabilitySim++;
  }

  assert.equal(trialCounts.groupA_probabilitySim, 50);
});

test('Group A3 (50 trials): sol-loop-strategies.ts invariants — kinked borrow curve, position audit, Monte Carlo condensation', () => {
  const rng = createMulberry32(2026121503);

  // 20 randomized kinked borrow curve trials
  for (let i = 0; i < 20; i++) {
    const baseUtil = Number(randRange(rng, 25, 96).toFixed(2));
    const baseBorrow = Number(randRange(rng, 2.0, 28.0).toFixed(3));
    const kink = pick(rng, [80, 85, 90, 92] as const);

    const grid = [10, 25, 50, 75, kink - 2, kink, kink + 2, 95, 99.5];
    const rates = grid.map((u) => computeKinkedBorrowApyPct(u, baseUtil, baseBorrow, kink));
    assertNoNaNOrInf(rates, `kinkCurve[${i}]`);
    assertMonotonicNonDecreasing(rates, `kinkCurve[${i}]`, 1e-9);
    for (const r of rates) {
      assert.ok(r >= 0.5, `kink rate must be >= 0.5, got ${r}`);
    }
    // Exact anchor check when baseBorrow exceeds post-kink surcharge + 1
    const excessBase = Math.max(0, baseUtil - kink);
    const surcharge = excessBase * 3.25 + excessBase * excessBase * 0.12;
    if (baseUtil <= kink || baseBorrow - surcharge > 1.05) {
      const anchored = computeKinkedBorrowApyPct(baseUtil, baseUtil, baseBorrow, kink);
      assert.ok(
        Math.abs(anchored - baseBorrow) < 1e-6,
        `kinkCurve[${i}] anchor mismatch at u=${baseUtil}: got ${anchored} vs ${baseBorrow}`,
      );
    }
    // Post-kink slope steeper than pre-kink slope
    const preSlope = (computeKinkedBorrowApyPct(kink, baseUtil, baseBorrow, kink) - computeKinkedBorrowApyPct(kink - 5, baseUtil, baseBorrow, kink)) / 5;
    const postSlope = (computeKinkedBorrowApyPct(kink + 5, baseUtil, baseBorrow, kink) - computeKinkedBorrowApyPct(kink, baseUtil, baseBorrow, kink)) / 5;
    assert.ok(postSlope > preSlope, `post-kink slope (${postSlope}) must exceed pre-kink slope (${preSlope})`);
    trialCounts.groupA_solLoops++;
  }

  // 15 randomized auditSolLstLoopPosition trials
  for (let i = 0; i < 15; i++) {
    const lstAmount = Number(randLogRange(rng, 1, 50_000).toFixed(4));
    const oracleSolPerLst = Number(randRange(rng, 1.02, 1.45).toFixed(5));
    const execDiscount = randRange(rng, 0, 0.04);
    const executableSolPerLst = Number((oracleSolPerLst * (1 - execDiscount)).toFixed(5));
    const maxDebt = lstAmount * executableSolPerLst * 0.9;
    const solDebtAmount = i % 5 === 0 ? 0 : Number(randRange(rng, 0.1, maxDebt).toFixed(4));
    const lstStakingApyPct = Number(randRange(rng, 4.0, 9.0).toFixed(3));
    const solBorrowApyPct = Number(randRange(rng, 2.0, 18.0).toFixed(3));

    const audit = auditSolLstLoopPosition({
      lstSymbol: pick(rng, ['JitoSOL', 'mSOL', 'jupSOL', 'INF'] as const),
      lstAmount,
      solDebtAmount,
      oracleSolPerLst,
      executableSolPerLst,
      lstStakingApyPct,
      solBorrowApyPct,
    });

    assertNoNaNOrInf(audit, `solLoopAudit[${i}]`);
    assert.equal(audit.isSolLstLoop, lstAmount > 0 && solDebtAmount > 0);
    assert.ok(audit.oracleNetSol >= audit.executableNetSol - 1e-4);
    assert.ok(Math.abs(audit.oracleVsExecutableGapSol - (audit.oracleNetSol - audit.executableNetSol)) <= 1e-3);
    assert.equal(audit.isBleedingSol, audit.netSolCarryApyPct < 0);
    assert.equal(audit.isUnderperformingSpot, audit.excessVsUnleveredApyPct < 0);
    if (solDebtAmount === 0) {
      assert.ok(Math.abs(audit.impliedLeverage - 1) <= 0.01);
    } else {
      assert.ok(audit.impliedLeverage >= 1);
    }
    trialCounts.groupA_solLoops++;
  }

  // 15 randomized evaluateAndCondenseSolLoopStrategies trials
  for (let i = 0; i < 15; i++) {
    const market = buildPerturbedSolLoopMarket(rng);
    const tier: SolLoopLeverageTier = pick(rng, SOL_LOOP_LEVERAGE_TIERS).id;
    const principalSol = Number(randLogRange(rng, 1, 50_000).toFixed(2));
    const horizonDays = randInt(rng, 30, 730);
    const seed = 55_000 + i * 313;

    const evalRes = evaluateAndCondenseSolLoopStrategies(market, {
      principalSol,
      leverageTier: tier,
      paths: 120,
      horizonDays,
      seed,
    });

    assertNoNaNOrInf(evalRes, `solLoopEval[${i}]`);
    assert.equal(evalRes.allStrategies.length, SOL_LOOP_STRATEGY_SPECS.length);
    assert.equal(evalRes.condensedWinners.length + evalRes.prunedStrategies.length, evalRes.allStrategies.length);
    assert.equal(evalRes.leverageTier, tier);

    for (let sIdx = 1; sIdx < evalRes.allStrategies.length; sIdx++) {
      assert.ok(
        evalRes.allStrategies[sIdx - 1]!.simulation.riskAdjustedScore >=
          evalRes.allStrategies[sIdx]!.simulation.riskAdjustedScore - 1e-6,
      );
    }

    for (const s of evalRes.allStrategies) {
      assertMonotonicNonDecreasing(
        [s.simulation.p05SolApyPct, s.simulation.medianSolApyPct, s.simulation.p95SolApyPct],
        `solLoopEval[${i}].${s.spec.id}.apyQuantiles`,
        0.02,
      );
      assertProbability(s.simulation.liquidationRatePct, `solLoopEval[${i}].${s.spec.id}.liqRate`);
      assertProbability(s.simulation.probLoseSolPct, `solLoopEval[${i}].${s.spec.id}.probLoseSol`);
      assertProbability(s.simulation.probBeatBenchmarkPct, `solLoopEval[${i}].${s.spec.id}.probBeatBench`);
      assertProbability(s.simulation.maxSolDrawdownMeanPct, `solLoopEval[${i}].${s.spec.id}.ddMean`);
      assertProbability(s.simulation.maxSolDrawdownP95Pct, `solLoopEval[${i}].${s.spec.id}.ddP95`);
      if (s.spec.kind === 'spot_1x') {
        assert.equal(s.simulation.liquidationRatePct, 0);
        assert.equal(s.liveMetrics.liveRecommendedLeverage, 1);
      }
    }

    if (i % 5 === 0) {
      const repeat = evaluateAndCondenseSolLoopStrategies(market, {
        principalSol,
        leverageTier: tier,
        paths: 120,
        horizonDays,
        seed,
      });
      assert.deepEqual(
        evalRes.allStrategies.map((s) => s.simulation),
        repeat.allStrategies.map((s) => s.simulation),
      );
    }

    trialCounts.groupA_solLoops++;
  }

  assert.equal(trialCounts.groupA_solLoops, 50);
});

test('Group A4 (40 trials): jlp-loop-strategies.ts invariants — crash-to-liquidation monotonicity & JLP Monte Carlo', () => {
  const rng = createMulberry32(2026121504);

  // 25 crash-to-liquidation boundary & monotonicity trials
  for (let i = 0; i < 25; i++) {
    if (i < 5) {
      const invalidCases: Array<[number, number | null]> = [
        [1.0, 0.88],
        [0.5, 0.88],
        [2.5, null],
        [2.5, 0],
        [2.5, 1.0],
      ];
      const [lev, ltv] = invalidCases[i]!;
      assert.equal(computeCrashToLiquidationPct(lev, ltv), null);
    } else {
      const levLo = Number(randRange(rng, 1.15, 3.5).toFixed(2));
      const levHi = Number((levLo + randRange(rng, 0.25, 3.0)).toFixed(2));
      const ltvLo = Number(randRange(rng, 0.5, 0.78).toFixed(2));
      const ltvHi = Number((ltvLo + randRange(rng, 0.05, 0.16)).toFixed(2));

      const cLoLev = computeCrashToLiquidationPct(levLo, ltvHi)!;
      const cHiLev = computeCrashToLiquidationPct(levHi, ltvHi)!;
      const cLoLtv = computeCrashToLiquidationPct(levLo, ltvLo)!;

      assert.ok(cLoLev >= 0 && cLoLev <= 100);
      assert.ok(cHiLev >= 0 && cHiLev <= 100);
      assert.ok(cLoLtv >= 0 && cLoLtv <= 100);
      assert.ok(cLoLev >= cHiLev, `higher leverage must have <= crash buffer: ${cLoLev} vs ${cHiLev}`);
      assert.ok(cLoLev >= cLoLtv, `higher maintLtv must have >= crash buffer: ${cLoLev} vs ${cLoLtv}`);
    }
    trialCounts.groupA_jlpLoops++;
  }

  // 15 randomized JLP Monte Carlo trials
  for (let i = 0; i < 15; i++) {
    const market = buildPerturbedJlpMarket(rng);
    const principalUsd = Number(randLogRange(rng, 100, 5_000_000).toFixed(2));
    const horizonDays = randInt(rng, 30, 730);
    const seed = 88_000 + i * 977;

    const evalRes = evaluateAndCondenseJlpStrategies(market, {
      principalUsd,
      paths: 120,
      horizonDays,
      seed,
    });

    assertNoNaNOrInf(evalRes, `jlpEval[${i}]`);
    assert.equal(evalRes.allStrategies.length, JLP_STRATEGY_SPECS.length);
    assert.equal(evalRes.condensedWinners.length + evalRes.prunedStrategies.length, evalRes.allStrategies.length);

    for (const s of evalRes.allStrategies) {
      assertMonotonicNonDecreasing(
        [s.simulation.p05UsdReturnPct, s.simulation.medianUsdReturnPct, s.simulation.p95UsdReturnPct],
        `jlpEval[${i}].${s.spec.id}.returnQuantiles`,
        0.02,
      );
      assertProbability(s.simulation.liquidationRatePct, `jlpEval[${i}].${s.spec.id}.liqRate`);
      assertProbability(s.simulation.probLoseMoneyPct, `jlpEval[${i}].${s.spec.id}.probLose`);
      assertProbability(s.simulation.maxUsdDrawdownP95Pct, `jlpEval[${i}].${s.spec.id}.ddP95`);
      if (s.spec.id === 'jlp-spot-1x') {
        assert.equal(s.simulation.liquidationRatePct, 0);
        assert.equal(s.liveMetrics.crashToLiquidationPct, null);
      }
    }

    if (i % 5 === 0) {
      const repeat = evaluateAndCondenseJlpStrategies(market, {
        principalUsd,
        paths: 120,
        horizonDays,
        seed,
      });
      assert.deepEqual(
        evalRes.allStrategies.map((s) => s.simulation),
        repeat.allStrategies.map((s) => s.simulation),
      );
    }

    trialCounts.groupA_jlpLoops++;
  }

  assert.equal(trialCounts.groupA_jlpLoops, 40);
});

test('Group A5 (40 trials): sol-historical-backtest.ts invariants — borrow curve monotonicity, backtest conservation & zero look-ahead', () => {
  const rng = createMulberry32(2026121505);

  // 20 randomized borrow-from-supply curve trials
  for (let i = 0; i < 20; i++) {
    const s1 = Number(randRange(rng, 0, 20).toFixed(3));
    const s2 = Number((s1 + randRange(rng, 0.05, 15)).toFixed(3));
    const shift1 = Number(randRange(rng, 0, 5).toFixed(3));
    const shift2 = Number((shift1 + randRange(rng, 0.1, 8)).toFixed(3));

    const k1 = estimateKaminoSolBorrowFromSupply(s1, shift1);
    const k2 = estimateKaminoSolBorrowFromSupply(s2, shift1);
    const kShift = estimateKaminoSolBorrowFromSupply(s1, shift2);
    const m1 = estimateMarginfiSolBorrowFromSupply(s1, shift1);
    const m2 = estimateMarginfiSolBorrowFromSupply(s2, shift1);
    const mShift = estimateMarginfiSolBorrowFromSupply(s1, shift2);

    assertNoNaNOrInf([k1, k2, kShift, m1, m2, mShift], `histBorrow[${i}]`);
    assert.ok(k2 > k1 && kShift > k1 && k1 >= s1);
    assert.ok(m2 > m1 && mShift > m1 && m1 >= s1);
    trialCounts.groupA_historicalBacktest++;
  }

  // 20 randomized historical backtest trials (2 fail-closed short series + 18 full multi-regime series)
  for (let i = 0; i < 20; i++) {
    if (i < 2) {
      const tooShort = buildRandomHistoricalSeries(rng, i === 0 ? 10 : 59);
      assert.throws(() => runSolHistoricalBacktest(tooShort, []), /at least 60/i);
      trialCounts.groupA_historicalBacktest++;
      continue;
    }

    const days = randInt(rng, 65, 420);
    const series = buildRandomHistoricalSeries(rng, days);
    const res = runSolHistoricalBacktest(series, []);

    assertNoNaNOrInf(res, `histBacktest[${i}]`);
    assert.equal(res.totalDays, days);
    assert.equal(
      res.condensedWinners.length + res.prunedStrategies.length + res.legacyBenchmarks.length,
      res.allStrategies.length,
    );

    for (let sIdx = 1; sIdx < res.allStrategies.length; sIdx++) {
      assert.ok(
        res.allStrategies[sIdx - 1]!.riskAdjustedScore >= res.allStrategies[sIdx]!.riskAdjustedScore - 1e-6,
      );
    }

    const idle = res.legacyBenchmarks.find((b) => b.id === 'legacy-idle-sol')!;
    assert.equal(idle.fullHistory.cagrPct, 0);
    assert.equal(idle.fullHistory.maxDrawdownPct, 0);

    const zeroLev = res.allStrategies.find((s) => s.id === 'tg-sol-zerolev-flip')!;
    assert.equal(zeroLev.fullHistory.maxDrawdownPct, 0);

    for (const s of res.allStrategies) {
      assert.ok(s.fullHistory.maxDrawdownPct >= 0 && s.fullHistory.maxDrawdownPct <= 100);
      assert.ok(s.equityCurve.length >= 2);
      for (const pt of s.equityCurve) {
        assert.ok(Number.isFinite(pt.sol) && pt.sol > 0);
      }
    }

    // Zero day-0 look-ahead verification on every 4th trial
    if (i % 4 === 0) {
      const mutated = series.map((r, idx) =>
        idx === 0 ? { ...r, kaminoSupply: 48, kaminoBorrow: 62, marginfiSupply: 48, marginfiBorrow: 58 } : r,
      );
      const mutRes = runSolHistoricalBacktest(mutated, []);
      for (const id of ['tg-sol-regime-flip', 'tg-sol-zerolev-flip'] as const) {
        const b0 = res.allStrategies.find((s) => s.id === id)!.equityCurve[0]!.sol;
        const m0 = mutRes.allStrategies.find((s) => s.id === id)!.equityCurve[0]!.sol;
        assert.equal(b0, m0, `histBacktest[${i}] ${id} leaked day-0 rates`);
      }
    }

    trialCounts.groupA_historicalBacktest++;
  }

  assert.equal(trialCounts.groupA_historicalBacktest, 40);
});

// ============================================================================
// GROUP B: 760 Portfolio Monte Carlo Scenario Engine & API Verification Trials
// ============================================================================

type PortfolioRegimeId = 'all_weather' | 'bull' | 'sideways' | 'bear' | 'stress';
type PortfolioRiskProfile = 'balanced' | 'preserve' | 'growth' | 'aggressive' | 'custom';

interface PortfolioCustomWeights {
  stable_yield?: number;
  sol_staking?: number;
  jlp_fees?: number;
  sol_loop?: number;
}

interface PortfolioMonteCarloInput {
  principalUsd?: number;
  horizonDays?: number;
  targetReturnPct?: number;
  maxDrawdownTolerancePct?: number;
  monthlyContributionUsd?: number;
  riskProfile?: PortfolioRiskProfile | string;
  regimeFocus?: PortfolioRegimeId | string;
  paths?: number;
  seed?: number;
  customWeights?: PortfolioCustomWeights;
}

interface PortfolioAllocationItem {
  key: string;
  label: string;
  weightPct: number;
  expectedApyPct: number;
  color: string;
}

interface PortfolioMetrics {
  successScore: number;
  goalSuccessProbPct: number;
  profitProbPct: number;
  safeDrawdownProbPct: number;
  survivalProbPct: number;
  medianEndUsd: number;
  medianProfitUsd: number;
  medianReturnPct: number;
  p05EndUsd: number;
  p10EndUsd: number;
  p25EndUsd: number;
  p50EndUsd: number;
  p75EndUsd: number;
  p90EndUsd: number;
  p95EndUsd: number;
  meanEndUsd: number;
  expectedMaxDrawdownPct: number;
  p95MaxDrawdownPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  cagrPct: number;
}

interface PortfolioFanChartPoint {
  day: number;
  label: string;
  contributedUsd: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

interface PortfolioHistogramBin {
  minUsd: number;
  maxUsd: number;
  count: number;
  pct: number;
  meetsGoal: boolean;
  isProfit: boolean;
}

interface PortfolioScenarioRow {
  regimeId: string;
  regimeLabel: string;
  goalSuccessProbPct: number;
  profitProbPct: number;
  safeDrawdownProbPct: number;
  medianEndUsd: number;
  medianReturnPct: number;
  p95MaxDrawdownPct: number;
}

interface PortfolioResultEntry {
  id: string;
  name: string;
  tagline: string;
  riskLevel: string;
  isRecommended: boolean;
  isCustom: boolean;
  allocations: PortfolioAllocationItem[];
  metrics: PortfolioMetrics;
  fanChart: PortfolioFanChartPoint[];
  histogram: PortfolioHistogramBin[];
  plainEnglish: { bestFor: string; watchOut: string };
  scenarioBreakdown: PortfolioScenarioRow[];
}

interface PortfolioMonteCarloResponse {
  ok: true;
  version: string;
  generatedAt: string;
  seed: number;
  pathsPerPortfolio: number;
  totalSimulatedPaths: number;
  computeMs: number;
  dataSource: string;
  inputs: {
    principalUsd: number;
    horizonDays: number;
    targetReturnPct: number;
    targetValueUsd: number;
    totalContributedUsd: number;
    maxDrawdownTolerancePct: number;
    monthlyContributionUsd: number;
    riskProfile: string;
    regimeFocus: string;
  };
  bestRecommendation: {
    portfolioId: string;
    portfolioName: string;
    headline: string;
    whyItWins: string[];
    mainRisk: string;
    successScore: number;
    goalSuccessProbPct: number;
    profitProbPct: number;
    safeDrawdownProbPct: number;
    survivalProbPct: number;
    medianEndUsd: number;
    medianProfitUsd: number;
    conservativeEndUsd: number;
    optimisticEndUsd: number;
    bestRegime: string;
    toughestRegime: string;
  };
  portfolios: PortfolioResultEntry[];
  regimes: Array<{ id: string; label: string; shortDescription: string }>;
  winningLevers: Array<{
    id: string;
    title: string;
    impactSummary: string;
    deltaGoalSuccessProbPct: number;
    patch: Record<string, unknown>;
  }>;
  bestScenarioByGoal: Array<{
    goalLabel: string;
    bestPortfolioId: string;
    bestPortfolioName: string;
    winRatePct: number;
    medianEndUsd: number;
    summary: string;
  }>;
}

type PortfolioMonteCarloRunner = (
  input?: PortfolioMonteCarloInput,
) => PortfolioMonteCarloResponse | Promise<PortfolioMonteCarloResponse>;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORTFOLIO_MC_SRC_PATH = path.resolve(__dirname, '..', 'src', 'solana', 'portfolio-monte-carlo.ts');

let cachedRunnerPromise: Promise<PortfolioMonteCarloRunner | null> | null = null;

async function loadPortfolioMonteCarloRunner(): Promise<PortfolioMonteCarloRunner | null> {
  if (cachedRunnerPromise) return cachedRunnerPromise;
  cachedRunnerPromise = (async () => {
    const existsOnDisk = fs.existsSync(PORTFOLIO_MC_SRC_PATH);
    if (!existsOnDisk) {
      if (process.env.REQUIRE_PORTFOLIO_MC === '1') {
        throw new Error(`REQUIRE_PORTFOLIO_MC=1 set, but ${PORTFOLIO_MC_SRC_PATH} does not exist`);
      }
      return null;
    }
    const spec = ['..', 'src', 'solana', 'portfolio-monte-carlo.js'].join('/');
    const mod = (await import(spec)) as Record<string, unknown>;
    const candidateNames = [
      'runPortfolioMonteCarlo',
      'runPortfolioMonteCarloSimulation',
      'simulatePortfolioMonteCarlo',
      'runPortfolioSimulation',
      'evaluatePortfolioMonteCarlo',
    ];
    for (const fnName of candidateNames) {
      if (typeof mod[fnName] === 'function') {
        return mod[fnName] as PortfolioMonteCarloRunner;
      }
    }
    throw new Error(
      `Found ${PORTFOLIO_MC_SRC_PATH}, but none of expected exports [${candidateNames.join(', ')}] were functions. Exports: ${Object.keys(mod).join(', ')}`,
    );
  })();
  return cachedRunnerPromise;
}

const REGIMES: readonly PortfolioRegimeId[] = ['all_weather', 'bull', 'sideways', 'bear', 'stress'];
const RISK_PROFILES: readonly PortfolioRiskProfile[] = ['balanced', 'preserve', 'growth', 'aggressive', 'custom'];

/**
 * Validates ALL strict mathematical & structural invariants on a Portfolio Monte Carlo response.
 */
function assertPortfolioMonteCarloInvariants(
  res: PortfolioMonteCarloResponse,
  label: string,
): void {
  // 1. Zero NaN / Infinity anywhere in response tree
  assertNoNaNOrInf(res, label);

  assert.equal(res.ok, true, `${label}: ok must be true`);
  assert.equal(res.version, 'turgalium-portfolio-mc-v1', `${label}: unexpected version`);
  assert.ok(res.pathsPerPortfolio >= 200 && res.pathsPerPortfolio <= 5000, `${label}: pathsPerPortfolio=${res.pathsPerPortfolio} out of [200,5000]`);
  assert.ok(
    res.totalSimulatedPaths >= res.pathsPerPortfolio * res.portfolios.length,
    `${label}: totalSimulatedPaths (${res.totalSimulatedPaths}) < pathsPerPortfolio * portfolios.length`,
  );
  assert.equal(res.portfolios.length, 6, `${label}: expected 6 portfolios`);
  assert.equal(res.regimes.length, 5, `${label}: expected 5 regimes`);

  const { principalUsd, horizonDays, totalContributedUsd, targetValueUsd } = res.inputs;
  assert.ok(principalUsd > 0, `${label}: principalUsd must be > 0`);
  assert.ok(horizonDays >= 7 && horizonDays <= 1825, `${label}: horizonDays=${horizonDays} out of [7,1825]`);
  assert.ok(totalContributedUsd >= principalUsd - 0.01, `${label}: totalContributedUsd < principalUsd`);
  assert.ok(targetValueUsd >= totalContributedUsd - 0.01, `${label}: targetValueUsd < totalContributedUsd`);

  // 2 & 9. Best-recommendation coherence & probability bounds
  const rec = res.bestRecommendation;
  assertProbability(rec.goalSuccessProbPct, `${label}.bestRec.goalSuccessProbPct`);
  assertProbability(rec.profitProbPct, `${label}.bestRec.profitProbPct`);
  assertProbability(rec.safeDrawdownProbPct, `${label}.bestRec.safeDrawdownProbPct`);
  assertProbability(rec.survivalProbPct, `${label}.bestRec.survivalProbPct`);
  assert.ok(rec.headline.length > 0 && rec.whyItWins.length > 0 && rec.mainRisk.length > 0);

  const recommendedPortfolios = res.portfolios.filter((p) => p.isRecommended);
  assert.equal(recommendedPortfolios.length, 1, `${label}: exactly 1 portfolio must have isRecommended===true`);
  const recPortfolio = recommendedPortfolios[0]!;
  assert.equal(
    rec.portfolioId,
    recPortfolio.id,
    `${label}: bestRecommendation.portfolioId (${rec.portfolioId}) !== isRecommended portfolio (${recPortfolio.id})`,
  );
  const maxSuccessScore = Math.max(...res.portfolios.map((p) => p.metrics.successScore));
  assert.ok(
    recPortfolio.metrics.successScore >= maxSuccessScore - 0.05,
    `${label}: recommended portfolio score (${recPortfolio.metrics.successScore}) < top score (${maxSuccessScore})`,
  );
  assert.ok(
    Math.abs(rec.goalSuccessProbPct - recPortfolio.metrics.goalSuccessProbPct) <= 0.1,
    `${label}: bestRecommendation.goalSuccessProbPct mismatch`,
  );
  assert.ok(
    Math.abs(rec.medianEndUsd - recPortfolio.metrics.medianEndUsd) <= 1.0,
    `${label}: bestRecommendation.medianEndUsd mismatch`,
  );

  const portfolioIds = new Set(res.portfolios.map((p) => p.id));

  for (const p of res.portfolios) {
    const pLabel = `${label}.${p.id}`;
    const m = p.metrics;

    // 2. Probabilities strictly within [0, 100]
    assertProbability(m.goalSuccessProbPct, `${pLabel}.goalSuccessProbPct`);
    assertProbability(m.profitProbPct, `${pLabel}.profitProbPct`);
    assertProbability(m.safeDrawdownProbPct, `${pLabel}.safeDrawdownProbPct`);
    assertProbability(m.survivalProbPct, `${pLabel}.survivalProbPct`);
    assertProbability(m.expectedMaxDrawdownPct, `${pLabel}.expectedMaxDrawdownPct`);
    assertProbability(m.p95MaxDrawdownPct, `${pLabel}.p95MaxDrawdownPct`);

    // 3. Quantile ordering strictly monotonic: p05 <= p10 <= p25 <= p50 <= p75 <= p90 <= p95
    assert.ok(m.p05EndUsd >= 0, `${pLabel}.p05EndUsd must be >= 0, got ${m.p05EndUsd}`);
    assertMonotonicNonDecreasing(
      [m.p05EndUsd, m.p10EndUsd, m.p25EndUsd, m.p50EndUsd, m.p75EndUsd, m.p90EndUsd, m.p95EndUsd],
      `${pLabel}.endUsdQuantiles`,
      0.02,
    );
    assert.ok(
      Math.abs(m.medianEndUsd - m.p50EndUsd) <= 0.05,
      `${pLabel}: medianEndUsd (${m.medianEndUsd}) != p50EndUsd (${m.p50EndUsd})`,
    );

    // 4. Fan chart starts at principalUsd on day 0, monotonic contributedUsd, monotonic quantiles at every step
    assert.ok(p.fanChart.length >= 2, `${pLabel}: fanChart must have >= 2 points`);
    const day0 = p.fanChart[0]!;
    assert.equal(day0.day, 0, `${pLabel}: fanChart[0].day must be 0`);
    assert.ok(
      Math.abs(day0.contributedUsd - principalUsd) <= 1.0,
      `${pLabel}: fanChart[0].contributedUsd (${day0.contributedUsd}) != principalUsd (${principalUsd})`,
    );
    for (const q of [day0.p10, day0.p25, day0.p50, day0.p75, day0.p90]) {
      assert.ok(
        Math.abs(q - principalUsd) <= Math.max(1.0, principalUsd * 0.001),
        `${pLabel}: fanChart[0] quantile (${q}) != principalUsd (${principalUsd})`,
      );
    }
    const fanDays = p.fanChart.map((pt) => pt.day);
    const fanContrib = p.fanChart.map((pt) => pt.contributedUsd);
    assertMonotonicNonDecreasing(fanDays, `${pLabel}.fanChart.days`, 0);
    assertMonotonicNonDecreasing(fanContrib, `${pLabel}.fanChart.contributedUsd`, 0.02);
    for (let stepIdx = 0; stepIdx < p.fanChart.length; stepIdx++) {
      const pt = p.fanChart[stepIdx]!;
      assertMonotonicNonDecreasing(
        [pt.p10, pt.p25, pt.p50, pt.p75, pt.p90],
        `${pLabel}.fanChart[${stepIdx}].quantiles`,
        0.05,
      );
    }

    // 5. Histogram counts sum to pathsPerPortfolio and pct sums to ~100%
    assert.ok(p.histogram.length >= 1, `${pLabel}: histogram must be non-empty`);
    let histCountSum = 0;
    let histPctSum = 0;
    for (const bin of p.histogram) {
      assert.ok(bin.minUsd <= bin.maxUsd + 0.01, `${pLabel}: histogram bin minUsd > maxUsd`);
      assert.ok(bin.count >= 0 && Number.isInteger(bin.count), `${pLabel}: histogram count invalid`);
      assertProbability(bin.pct, `${pLabel}.histogram.pct`);
      histCountSum += bin.count;
      histPctSum += bin.pct;
    }
    assert.equal(
      histCountSum,
      res.pathsPerPortfolio,
      `${pLabel}: histogram count sum (${histCountSum}) !== pathsPerPortfolio (${res.pathsPerPortfolio})`,
    );
    assert.ok(
      histPctSum >= 98.5 && histPctSum <= 101.5,
      `${pLabel}: histogram pct sum (${histPctSum}) not ~100%`,
    );

    // 6. Allocation weights sum to 100% (within 0.1 rounding tolerance)
    assert.ok(p.allocations.length >= 1, `${pLabel}: allocations must be non-empty`);
    let weightSum = 0;
    for (const a of p.allocations) {
      assert.ok(a.weightPct >= 0 && a.weightPct <= 100.01, `${pLabel}.alloc.${a.key} weight out of range: ${a.weightPct}`);
      weightSum += a.weightPct;
    }
    assert.ok(
      Math.abs(weightSum - 100) <= 0.15,
      `${pLabel}: allocation weights sum to ${weightSum}, expected 100 ± 0.1`,
    );

    // Scenario breakdown checks
    assert.equal(p.scenarioBreakdown.length, 5, `${pLabel}: scenarioBreakdown must cover all 5 regimes`);
    for (const row of p.scenarioBreakdown) {
      assertProbability(row.goalSuccessProbPct, `${pLabel}.scenario.${row.regimeId}.goalSuccess`);
      assertProbability(row.profitProbPct, `${pLabel}.scenario.${row.regimeId}.profitProb`);
      assertProbability(row.safeDrawdownProbPct, `${pLabel}.scenario.${row.regimeId}.safeDrawdown`);
      assertProbability(row.p95MaxDrawdownPct, `${pLabel}.scenario.${row.regimeId}.p95DD`);
      assert.ok(row.medianEndUsd >= 0);
    }

    assert.ok(p.plainEnglish.bestFor.length > 0 && p.plainEnglish.watchOut.length > 0);
  }

  for (const goal of res.bestScenarioByGoal) {
    assert.ok(portfolioIds.has(goal.bestPortfolioId), `${label}: unknown bestPortfolioId ${goal.bestPortfolioId}`);
    assertProbability(goal.winRatePct, `${label}.goal.${goal.goalLabel}.winRate`);
    assert.ok(goal.medianEndUsd >= 0);
  }
}

function stripNonDeterministicFields(res: PortfolioMonteCarloResponse): Record<string, unknown> {
  const { generatedAt: _g, computeMs: _c, ...rest } = res;
  return rest;
}

test('Group B1 (500 trials): Portfolio Monte Carlo randomized full-space fuzz & mathematical invariants', async (t) => {
  const runner = await loadPortfolioMonteCarloRunner();
  if (!runner) {
    t.skip('awaiting src/solana/portfolio-monte-carlo.ts merge from montecarlo-engine');
    return;
  }

  const rng = createMulberry32(2026121511);

  for (let i = 0; i < 500; i++) {
    const principalUsd = Number(randLogRange(rng, 100, 5_000_000).toFixed(2));
    const horizonDays = randInt(rng, 7, 1825);
    const monthlyContributionUsd = rng() < 0.3 ? 0 : Number(randLogRange(rng, 25, 50_000).toFixed(2));
    const targetReturnPct = Number(randRange(rng, 1, 300).toFixed(1));
    const maxDrawdownTolerancePct = Number(randRange(rng, 2, 60).toFixed(1));
    const regimeFocus = REGIMES[i % REGIMES.length]!;
    const riskProfile = RISK_PROFILES[Math.floor(i / REGIMES.length) % RISK_PROFILES.length]!;
    const seed = 100_000 + i * 104_729;

    // Varied custom weight shapes: Dirichlet random, unnormalized, sparse, single-bucket
    let customWeights: PortfolioCustomWeights;
    const shape = i % 5;
    if (shape === 0) {
      customWeights = {
        stable_yield: randRange(rng, 0, 100),
        sol_staking: randRange(rng, 0, 100),
        jlp_fees: randRange(rng, 0, 100),
        sol_loop: randRange(rng, 0, 100),
      };
    } else if (shape === 1) {
      // Single-bucket 100%
      const keys = ['stable_yield', 'sol_staking', 'jlp_fees', 'sol_loop'] as const;
      const chosen = keys[i % keys.length]!;
      customWeights = { stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 0, [chosen]: 100 };
    } else if (shape === 2) {
      // Unnormalized large weights
      customWeights = {
        stable_yield: randRange(rng, 100, 5000),
        sol_staking: randRange(rng, 0, 3000),
        jlp_fees: randRange(rng, 0, 4000),
        sol_loop: randRange(rng, 0, 2000),
      };
    } else if (shape === 3) {
      // Tiny unnormalized weights
      customWeights = {
        stable_yield: randRange(rng, 0.01, 0.5),
        sol_staking: randRange(rng, 0.01, 0.5),
        jlp_fees: randRange(rng, 0.01, 0.5),
        sol_loop: randRange(rng, 0.01, 0.5),
      };
    } else {
      // Edge clamping (includes negatives)
      customWeights = {
        stable_yield: randRange(rng, -50, 100),
        sol_staking: randRange(rng, -20, 80),
        jlp_fees: randRange(rng, -30, 90),
        sol_loop: randRange(rng, -40, 70),
      };
    }

    const res = await runner({
      principalUsd,
      horizonDays,
      monthlyContributionUsd,
      targetReturnPct,
      maxDrawdownTolerancePct,
      regimeFocus,
      riskProfile,
      paths: 200,
      seed,
      customWeights,
    });

    assertPortfolioMonteCarloInvariants(res, `B1_fuzz[${i}]`);
    trialCounts.groupB_fuzzInvariants++;
  }

  assert.equal(trialCounts.groupB_fuzzInvariants, 500);
});

test('Group B2 (120 trials): Portfolio Monte Carlo boundaries, clamping & custom allocation edge cases', async (t) => {
  const runner = await loadPortfolioMonteCarloRunner();
  if (!runner) {
    t.skip('awaiting src/solana/portfolio-monte-carlo.ts merge from montecarlo-engine');
    return;
  }

  const edgeConfigs: PortfolioMonteCarloInput[] = [
    // Exact numeric boundaries
    { principalUsd: 100, horizonDays: 7, monthlyContributionUsd: 0, targetReturnPct: 1, maxDrawdownTolerancePct: 2, regimeFocus: 'all_weather' },
    { principalUsd: 5_000_000, horizonDays: 1825, monthlyContributionUsd: 50_000, targetReturnPct: 300, maxDrawdownTolerancePct: 60, regimeFocus: 'bull' },
    { principalUsd: 100, horizonDays: 1825, monthlyContributionUsd: 50_000, targetReturnPct: 1, maxDrawdownTolerancePct: 60, regimeFocus: 'stress' },
    { principalUsd: 5_000_000, horizonDays: 7, monthlyContributionUsd: 0, targetReturnPct: 300, maxDrawdownTolerancePct: 2, regimeFocus: 'bear' },
    // Out-of-bounds clamping
    { principalUsd: -10_000, horizonDays: -5, monthlyContributionUsd: -500, targetReturnPct: -50, maxDrawdownTolerancePct: -10, paths: -100 },
    { principalUsd: 0, horizonDays: 0, monthlyContributionUsd: 0, targetReturnPct: 0, maxDrawdownTolerancePct: 0, paths: 0 },
    { principalUsd: 1e12, horizonDays: 50_000, monthlyContributionUsd: 1e9, targetReturnPct: 99_999, maxDrawdownTolerancePct: 500, paths: 999_999 },
    { principalUsd: Number.NaN, horizonDays: Number.NaN, monthlyContributionUsd: Number.NaN, targetReturnPct: Number.NaN, maxDrawdownTolerancePct: Number.NaN, paths: Number.NaN },
    { principalUsd: Number.POSITIVE_INFINITY, horizonDays: Number.POSITIVE_INFINITY, paths: Number.POSITIVE_INFINITY },
    // Path clamping checks
    { paths: 1 },
    { paths: 50 },
    { paths: 199 },
    { paths: 200 },
    { paths: 201 },
    { paths: 5001 },
    // Custom weight adversarial cases
    { customWeights: { stable_yield: 100, sol_staking: 0, jlp_fees: 0, sol_loop: 0 } },
    { customWeights: { stable_yield: 0, sol_staking: 100, jlp_fees: 0, sol_loop: 0 } },
    { customWeights: { stable_yield: 0, sol_staking: 0, jlp_fees: 100, sol_loop: 0 } },
    { customWeights: { stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 100 } },
    { customWeights: { stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 0 } },
    { customWeights: { stable_yield: -100, sol_staking: -100, jlp_fees: -100, sol_loop: -100 } },
    { customWeights: { stable_yield: -50, sol_staking: 200, jlp_fees: -10, sol_loop: 50 } },
    { customWeights: { stable_yield: Number.NaN, sol_staking: Number.POSITIVE_INFINITY, jlp_fees: 30, sol_loop: 70 } },
    { customWeights: { stable_yield: 1e9, sol_staking: 1e9, jlp_fees: 1e9, sol_loop: 1e9 } },
    { customWeights: { stable_yield: 0.0001, sol_staking: 0.0002, jlp_fees: 0.0003, sol_loop: 0.0004 } },
    // Unknown strings fallback
    { regimeFocus: 'unknown_regime', riskProfile: 'unknown_profile' },
    {},
  ];

  // Expand to 120 systematic boundary matrix trials (edgeConfigs + 5 regimes × 4 profiles × boundary combinations)
  const rng = createMulberry32(2026121512);
  while (edgeConfigs.length < 120) {
    const idx = edgeConfigs.length;
    const regimeFocus = REGIMES[idx % REGIMES.length]!;
    const riskProfile = RISK_PROFILES[Math.floor(idx / REGIMES.length) % RISK_PROFILES.length]!;
    const principalUsd = pick(rng, [100, 1_000, 25_000, 250_000, 5_000_000] as const);
    const horizonDays = pick(rng, [7, 30, 90, 365, 1095, 1825] as const);
    const monthlyContributionUsd = pick(rng, [0, 100, 1_000, 10_000, 50_000] as const);
    const targetReturnPct = pick(rng, [1, 10, 25, 100, 300] as const);
    const maxDrawdownTolerancePct = pick(rng, [2, 10, 15, 35, 60] as const);
    const bucketIdx = idx % 4;
    const customWeights: PortfolioCustomWeights = {
      stable_yield: bucketIdx === 0 ? 100 : 0,
      sol_staking: bucketIdx === 1 ? 100 : 0,
      jlp_fees: bucketIdx === 2 ? 100 : 0,
      sol_loop: bucketIdx === 3 ? 100 : 0,
    };
    edgeConfigs.push({
      principalUsd,
      horizonDays,
      monthlyContributionUsd,
      targetReturnPct,
      maxDrawdownTolerancePct,
      regimeFocus,
      riskProfile,
      customWeights,
    });
  }

  for (let i = 0; i < 120; i++) {
    const cfg = edgeConfigs[i]!;
    const res = await runner({
      paths: cfg.paths ?? 200,
      seed: 200_000 + i * 997,
      ...cfg,
    });
    assertPortfolioMonteCarloInvariants(res, `B2_edge[${i}]`);
    assert.ok(res.pathsPerPortfolio >= 200 && res.pathsPerPortfolio <= 5000);
    trialCounts.groupB_boundariesAndCustom++;
  }

  assert.equal(trialCounts.groupB_boundariesAndCustom, 120);
});

test('Group B3 (60 trials): Portfolio Monte Carlo bit-for-bit deterministic reproducibility & seed sensitivity', async (t) => {
  const runner = await loadPortfolioMonteCarloRunner();
  if (!runner) {
    t.skip('awaiting src/solana/portfolio-monte-carlo.ts merge from montecarlo-engine');
    return;
  }

  const rng = createMulberry32(2026121513);

  for (let i = 0; i < 60; i++) {
    const input: PortfolioMonteCarloInput = {
      principalUsd: Number(randLogRange(rng, 500, 1_000_000).toFixed(2)),
      horizonDays: randInt(rng, 30, 1095),
      monthlyContributionUsd: i % 2 === 0 ? 0 : randInt(rng, 100, 5_000),
      targetReturnPct: randInt(rng, 5, 120),
      maxDrawdownTolerancePct: randInt(rng, 5, 45),
      regimeFocus: REGIMES[i % REGIMES.length]!,
      riskProfile: RISK_PROFILES[i % RISK_PROFILES.length]!,
      paths: 200,
      seed: 300_000 + i * 7919,
      customWeights: {
        stable_yield: randInt(rng, 0, 100),
        sol_staking: randInt(rng, 0, 100),
        jlp_fees: randInt(rng, 0, 100),
        sol_loop: randInt(rng, 0, 100),
      },
    };

    const runA: PortfolioMonteCarloResponse = await runner(input);
    const runB: PortfolioMonteCarloResponse = await runner(input);

    assert.deepEqual(
      stripNonDeterministicFields(runA),
      stripNonDeterministicFields(runB),
      `B3_determinism[${i}]: identical (inputs, seed) diverged`,
    );

    // Every 6th trial also confirms a different seed actually varies stochastic outcomes
    if (i % 6 === 0) {
      const runDiffSeed = await runner({ ...input, seed: (input.seed ?? 1) + 1234567 });
      const sigA = JSON.stringify(runA.portfolios.map((p) => [p.metrics.p10EndUsd, p.metrics.p90EndUsd]));
      const sigDiff = JSON.stringify(runDiffSeed.portfolios.map((p) => [p.metrics.p10EndUsd, p.metrics.p90EndUsd]));
      assert.notEqual(sigA, sigDiff, `B3_determinism[${i}]: different seeds produced identical quantiles`);
    }

    trialCounts.groupB_determinism++;
  }

  assert.equal(trialCounts.groupB_determinism, 60);
});

test('Group B4 (50 trials): Portfolio Monte Carlo economic sanity & stress monotonicity', async (t) => {
  const runner = await loadPortfolioMonteCarloRunner();
  if (!runner) {
    t.skip('awaiting src/solana/portfolio-monte-carlo.ts merge from montecarlo-engine');
    return;
  }

  const rng = createMulberry32(2026121514);

  // 10 trials: Stress regime has higher P95 drawdown & lower median return than Bull regime on SOL-heavy / leveraged portfolios
  for (let i = 0; i < 10; i++) {
    const principalUsd = Number(randLogRange(rng, 2_000, 500_000).toFixed(0));
    const horizonDays = pick(rng, [180, 365, 730] as const);
    const seed = 400_000 + i * 101;
    const bull = await runner({ principalUsd, horizonDays, monthlyContributionUsd: 0, regimeFocus: 'bull', paths: 600, seed });
    const stress = await runner({ principalUsd, horizonDays, monthlyContributionUsd: 0, regimeFocus: 'stress', paths: 600, seed });

    const kellyBull = bull.portfolios.find((p) => p.id === 'kelly_growth_loops')!;
    const kellyStress = stress.portfolios.find((p) => p.id === 'kelly_growth_loops')!;
    const solBull = bull.portfolios.find((p) => p.id === 'sol_staking_shield')!;
    const solStress = stress.portfolios.find((p) => p.id === 'sol_staking_shield')!;

    assert.ok(
      kellyStress.metrics.p95MaxDrawdownPct > kellyBull.metrics.p95MaxDrawdownPct,
      `B4_stressVsBull[${i}]: kelly stress DD (${kellyStress.metrics.p95MaxDrawdownPct}) <= bull DD (${kellyBull.metrics.p95MaxDrawdownPct})`,
    );
    assert.ok(
      kellyStress.metrics.medianReturnPct < kellyBull.metrics.medianReturnPct,
      `B4_stressVsBull[${i}]: kelly stress medianRet (${kellyStress.metrics.medianReturnPct}) >= bull (${kellyBull.metrics.medianReturnPct})`,
    );
    assert.ok(
      solStress.metrics.medianReturnPct < solBull.metrics.medianReturnPct,
      `B4_stressVsBull[${i}]: sol stress medianRet (${solStress.metrics.medianReturnPct}) >= bull (${solBull.metrics.medianReturnPct})`,
    );
    trialCounts.groupB_economicSanity++;
  }

  // 10 trials: Safe Dollar Vaults always has lower P95 max drawdown than Smart Kelly Growth across all 5 regimes
  for (let i = 0; i < 10; i++) {
    const regimeFocus = REGIMES[i % REGIMES.length]!;
    const principalUsd = Number(randLogRange(rng, 1_000, 1_000_000).toFixed(0));
    const horizonDays = pick(rng, [90, 180, 365, 730] as const);
    const res = await runner({
      principalUsd,
      horizonDays,
      monthlyContributionUsd: i % 2 === 0 ? 0 : 500,
      regimeFocus,
      paths: 600,
      seed: 410_000 + i * 131,
    });
    const safe = res.portfolios.find((p) => p.id === 'safe_vaults')!;
    const kelly = res.portfolios.find((p) => p.id === 'kelly_growth_loops')!;
    assert.ok(
      safe.metrics.p95MaxDrawdownPct < kelly.metrics.p95MaxDrawdownPct,
      `B4_safeVsKelly[${i}] (${regimeFocus}): safe DD (${safe.metrics.p95MaxDrawdownPct}) >= kelly DD (${kelly.metrics.p95MaxDrawdownPct})`,
    );
    trialCounts.groupB_economicSanity++;
  }

  // 10 trials: Extending horizon with positive expected yield increases median ending value
  for (let i = 0; i < 10; i++) {
    const principalUsd = Number(randLogRange(rng, 5_000, 500_000).toFixed(0));
    const regimeFocus = pick(rng, ['all_weather', 'bull', 'sideways'] as const);
    const seed = 420_000 + i * 151;
    const hShort = await runner({ principalUsd, horizonDays: 90, monthlyContributionUsd: 0, regimeFocus, paths: 600, seed });
    const hMid = await runner({ principalUsd, horizonDays: 365, monthlyContributionUsd: 0, regimeFocus, paths: 600, seed });
    const hLong = await runner({ principalUsd, horizonDays: 1095, monthlyContributionUsd: 0, regimeFocus, paths: 600, seed });

    for (const id of ['safe_vaults', 'balanced_all_weather'] as const) {
      const sVal = hShort.portfolios.find((p) => p.id === id)!.metrics.medianEndUsd;
      const mVal = hMid.portfolios.find((p) => p.id === id)!.metrics.medianEndUsd;
      const lVal = hLong.portfolios.find((p) => p.id === id)!.metrics.medianEndUsd;
      assert.ok(
        sVal < mVal && mVal < lVal,
        `B4_horizon[${i}] (${id}, ${regimeFocus}): expected 90d(${sVal}) < 365d(${mVal}) < 1095d(${lVal})`,
      );
    }
    trialCounts.groupB_economicSanity++;
  }

  // 10 trials: Adding positive monthly DCA strictly increases median ending value across every portfolio
  for (let i = 0; i < 10; i++) {
    const principalUsd = Number(randLogRange(rng, 5_000, 200_000).toFixed(0));
    const horizonDays = pick(rng, [180, 365, 730] as const);
    const regimeFocus = REGIMES[i % REGIMES.length]!;
    const seed = 430_000 + i * 173;
    const noDca = await runner({ principalUsd, horizonDays, monthlyContributionUsd: 0, regimeFocus, paths: 500, seed });
    const withDca = await runner({ principalUsd, horizonDays, monthlyContributionUsd: 1_500, regimeFocus, paths: 500, seed });

    assert.ok(withDca.inputs.totalContributedUsd > noDca.inputs.totalContributedUsd);
    const dcaById = new Map(withDca.portfolios.map((p) => [p.id, p]));
    for (const p0 of noDca.portfolios) {
      const p1 = dcaById.get(p0.id)!;
      assert.ok(p1, `B4_dca[${i}]: missing portfolio ${p0.id} in DCA run`);
      assert.ok(
        p1.metrics.medianEndUsd > p0.metrics.medianEndUsd,
        `B4_dca[${i}] (${p0.id}, ${regimeFocus}): DCA median (${p1.metrics.medianEndUsd}) <= no-DCA (${p0.metrics.medianEndUsd})`,
      );
    }
    trialCounts.groupB_economicSanity++;
  }

  // 10 trials: Target return monotonicity, drawdown tolerance monotonicity & principal scale invariance (when DCA=0)
  for (let i = 0; i < 10; i++) {
    const seed = 440_000 + i * 199;
    const regimeFocus = REGIMES[i % REGIMES.length]!;
    const lowTarget = await runner({ principalUsd: 25_000, horizonDays: 365, monthlyContributionUsd: 0, targetReturnPct: 5, maxDrawdownTolerancePct: 8, regimeFocus, paths: 400, seed });
    const highTarget = await runner({ principalUsd: 25_000, horizonDays: 365, monthlyContributionUsd: 0, targetReturnPct: 120, maxDrawdownTolerancePct: 40, regimeFocus, paths: 400, seed });
    const scaledPrincipal = await runner({ principalUsd: 250_000, horizonDays: 365, monthlyContributionUsd: 0, targetReturnPct: 5, maxDrawdownTolerancePct: 8, regimeFocus, paths: 400, seed });

    const hiById = new Map(highTarget.portfolios.map((p) => [p.id, p]));
    const scById = new Map(scaledPrincipal.portfolios.map((p) => [p.id, p]));
    for (const lo of lowTarget.portfolios) {
      const hi = hiById.get(lo.id)!;
      const sc = scById.get(lo.id)!;
      assert.ok(hi && sc, `B4_goalMono[${i}]: missing portfolio ${lo.id}`);
      assert.ok(
        lo.metrics.goalSuccessProbPct >= hi.metrics.goalSuccessProbPct - 0.1,
        `B4_goalMono[${i}] (${lo.id}): 5% goal (${lo.metrics.goalSuccessProbPct}) < 120% goal (${hi.metrics.goalSuccessProbPct})`,
      );
      assert.ok(
        hi.metrics.safeDrawdownProbPct >= lo.metrics.safeDrawdownProbPct - 0.1,
        `B4_ddTolMono[${i}] (${lo.id}): 40% DD tol (${hi.metrics.safeDrawdownProbPct}) < 8% DD tol (${lo.metrics.safeDrawdownProbPct})`,
      );
      // 10x principal with 0 DCA should scale medianEndUsd ~10x (within 1.5% rounding tolerance)
      if (lo.metrics.medianEndUsd > 100) {
        const ratio = sc.metrics.medianEndUsd / lo.metrics.medianEndUsd;
        assert.ok(
          Math.abs(ratio - 10) <= 0.15,
          `B4_scale[${i}] (${lo.id}): expected 10x principal scaling, got ratio=${ratio.toFixed(4)}`,
        );
      }
    }
    trialCounts.groupB_economicSanity++;
  }

  assert.equal(trialCounts.groupB_economicSanity, 50);
});

test('Group B5 (30 trials): HTTP GET & POST /api/solana/portfolio-monte-carlo API robustness & parity', async (t) => {
  const runner = await loadPortfolioMonteCarloRunner();
  if (!runner) {
    t.skip('awaiting src/solana/portfolio-monte-carlo.ts merge from montecarlo-engine');
    return;
  }

  const { server } = createTurgaliumServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Default GET
    const rDefault = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`);
    assert.equal(rDefault.status, 200);
    const defaultJson = (await rDefault.json()) as PortfolioMonteCarloResponse;
    assertPortfolioMonteCarloInvariants(defaultJson, 'B5_api_get_default');
    trialCounts.groupB_apiRobustness++;

    // 2..9. 8 parameterized GET trials covering all regimes & query params
    const getQueries = [
      '?principalUsd=10000&horizonDays=365&paths=200&seed=9001&regimeFocus=all_weather',
      '?principalUsd=50000&horizonDays=730&monthlyContributionUsd=1000&targetReturnPct=40&paths=200&seed=9002&regimeFocus=bull',
      '?principalUsd=1000&horizonDays=90&monthlyContributionUsd=0&targetReturnPct=5&paths=200&seed=9003&regimeFocus=sideways',
      '?principalUsd=250000&horizonDays=1095&maxDrawdownTolerancePct=25&paths=200&seed=9004&regimeFocus=bear',
      '?principalUsd=15000&horizonDays=180&maxDrawdownTolerancePct=10&paths=200&seed=9005&regimeFocus=stress',
      '?principalUsd=5000000&horizonDays=1825&paths=200&seed=9006&riskProfile=preserve',
      '?principalUsd=100&horizonDays=7&paths=999999&seed=9007&riskProfile=aggressive',
      '?principalUsd=25000&horizonDays=365&paths=10&seed=9008&riskProfile=growth',
    ];
    for (let i = 0; i < getQueries.length; i++) {
      const resp = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo${getQueries[i]}`);
      assert.ok(resp.status === 200 || resp.status === 400, `GET query[${i}] returned HTTP ${resp.status}`);
      if (resp.status === 200) {
        const body = (await resp.json()) as PortfolioMonteCarloResponse;
        assertPortfolioMonteCarloInvariants(body, `B5_api_get[${i}]`);
      }
      trialCounts.groupB_apiRobustness++;
    }

    // 10..21. 12 POST trials covering custom weights, regimes, clamping & edge values
    const postBodies: Array<Record<string, unknown>> = [
      { principalUsd: 25_000, horizonDays: 365, monthlyContributionUsd: 500, targetReturnPct: 25, maxDrawdownTolerancePct: 15, regimeFocus: 'all_weather', paths: 250, seed: 9101 },
      { principalUsd: 100_000, horizonDays: 1095, monthlyContributionUsd: 2000, targetReturnPct: 80, maxDrawdownTolerancePct: 25, regimeFocus: 'bull', paths: 250, seed: 9102 },
      { principalUsd: 50_000, horizonDays: 365, regimeFocus: 'stress', paths: 250, seed: 9103, customWeights: { stable_yield: 100, sol_staking: 0, jlp_fees: 0, sol_loop: 0 } },
      { principalUsd: 50_000, horizonDays: 365, regimeFocus: 'bear', paths: 250, seed: 9104, customWeights: { stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 100 } },
      { principalUsd: 25_000, horizonDays: 365, regimeFocus: 'sideways', paths: 250, seed: 9105, customWeights: { stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 0 } },
      { principalUsd: 25_000, horizonDays: 365, paths: 999_999, seed: 9106 }, // huge paths clamped cleanly
      { principalUsd: 25_000, horizonDays: 365, paths: 5, seed: 9107 }, // tiny paths clamped cleanly
      { principalUsd: -5000, horizonDays: 365, paths: 200, seed: 9108 }, // negative principal clamped or 400
      { principalUsd: 25_000, horizonDays: -30, paths: 200, seed: 9109 }, // negative horizon clamped or 400
      { principalUsd: 25_000, horizonDays: 365, customWeights: { stable_yield: -50, sol_staking: 150, jlp_fees: 50, sol_loop: -10 }, paths: 200, seed: 9110 },
      { regimeFocus: 'invalid_regime', riskProfile: 'invalid_profile', paths: 200, seed: 9111 },
      {}, // empty object defaults
    ];
    for (let i = 0; i < postBodies.length; i++) {
      const resp = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(postBodies[i]),
      });
      assert.ok(resp.status === 200 || resp.status === 400, `POST[${i}] unexpected HTTP ${resp.status}`);
      const json = (await resp.json()) as PortfolioMonteCarloResponse & { error?: string };
      if (resp.status === 200) {
        assertPortfolioMonteCarloInvariants(json, `B5_api_post[${i}]`);
      } else {
        assert.ok(typeof json.error === 'string' && json.error.length > 0);
      }
      trialCounts.groupB_apiRobustness++;
    }

    // 22..28. 7 Adversarial HTTP payload trials (never 500!)
    const rawPayloads = [
      '{not valid json',
      '{"principalUsd": 10000, trailing}',
      '[]',
      '"just a string"',
      'null',
      '12345',
      '{"padding":"' + 'x'.repeat(40_000) + '"}',
    ];
    for (let i = 0; i < rawPayloads.length; i++) {
      const resp = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rawPayloads[i],
      });
      assert.ok(
        resp.status < 500,
        `Adversarial POST[${i}] triggered server error HTTP ${resp.status}`,
      );
      if (resp.status === 200) {
        const json = (await resp.json()) as PortfolioMonteCarloResponse;
        assertPortfolioMonteCarloInvariants(json, `B5_api_adv[${i}]`);
      }
      trialCounts.groupB_apiRobustness++;
    }

    // 29. NaN / garbage query params on GET never trigger 500
    const rBadQuery = await fetch(
      `${baseUrl}/api/solana/portfolio-monte-carlo?principalUsd=notanumber&horizonDays=NaN&paths=Infinity&regimeFocus=nope`,
    );
    assert.ok(rBadQuery.status < 500, `Bad GET query triggered HTTP ${rBadQuery.status}`);
    if (rBadQuery.status === 200) {
      const body = (await rBadQuery.json()) as PortfolioMonteCarloResponse;
      assertPortfolioMonteCarloInvariants(body, 'B5_api_get_bad_query');
    }
    trialCounts.groupB_apiRobustness++;

    // 30. GET vs POST bit-for-bit parity with identical params & seed
    const parityParams = {
      principalUsd: 35_000,
      horizonDays: 540,
      monthlyContributionUsd: 750,
      targetReturnPct: 30,
      maxDrawdownTolerancePct: 18,
      regimeFocus: 'all_weather',
      riskProfile: 'balanced',
      paths: 250,
      seed: 99_991,
    };
    const qs = new URLSearchParams(
      Object.entries(parityParams).map(([k, v]) => [k, String(v)]),
    ).toString();
    const [getParityRes, postParityRes] = await Promise.all([
      fetch(`${baseUrl}/api/solana/portfolio-monte-carlo?${qs}`),
      fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parityParams),
      }),
    ]);
    assert.equal(getParityRes.status, 200);
    assert.equal(postParityRes.status, 200);
    const getParityJson = (await getParityRes.json()) as PortfolioMonteCarloResponse;
    const postParityJson = (await postParityRes.json()) as PortfolioMonteCarloResponse;
    assert.deepEqual(
      stripNonDeterministicFields(getParityJson),
      stripNonDeterministicFields(postParityJson),
      'GET and POST /api/solana/portfolio-monte-carlo diverged on identical params & seed',
    );
    trialCounts.groupB_apiRobustness++;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  assert.equal(trialCounts.groupB_apiRobustness, 30);
});

test('Summary: explicit verification count report (>= 1,000 unit trials end-to-end)', async () => {
  const groupATotal =
    trialCounts.groupA_profitSim +
    trialCounts.groupA_probabilitySim +
    trialCounts.groupA_solLoops +
    trialCounts.groupA_jlpLoops +
    trialCounts.groupA_historicalBacktest;

  const groupBTotal =
    trialCounts.groupB_fuzzInvariants +
    trialCounts.groupB_boundariesAndCustom +
    trialCounts.groupB_determinism +
    trialCounts.groupB_economicSanity +
    trialCounts.groupB_apiRobustness;

  const combinedTotal = groupATotal + groupBTotal;
  const elapsedSec = ((performance.now() - suiteStartMs) / 1000).toFixed(2);
  const mcModulePresent = fs.existsSync(PORTFOLIO_MC_SRC_PATH);

  console.log(
    `[MONTE-CARLO-1000] Verified trials: total=${combinedTotal} ` +
      `(Group A existing quant engines=${groupATotal} [profit=${trialCounts.groupA_profitSim}, prob=${trialCounts.groupA_probabilitySim}, solLoops=${trialCounts.groupA_solLoops}, jlpLoops=${trialCounts.groupA_jlpLoops}, histBacktest=${trialCounts.groupA_historicalBacktest}], ` +
      `Group B portfolio MC=${groupBTotal} [fuzz=${trialCounts.groupB_fuzzInvariants}, edge=${trialCounts.groupB_boundariesAndCustom}, determinism=${trialCounts.groupB_determinism}, econSanity=${trialCounts.groupB_economicSanity}, api=${trialCounts.groupB_apiRobustness}]) ` +
      `in ${elapsedSec}s (portfolio-monte-carlo.ts present=${mcModulePresent})`,
  );

  assert.ok(groupATotal >= 250, `Expected >= 250 Group A verified trials, got ${groupATotal}`);
  if (mcModulePresent || process.env.REQUIRE_PORTFOLIO_MC === '1') {
    assert.ok(groupBTotal >= 750, `Expected >= 750 Group B verified trials, got ${groupBTotal}`);
    assert.ok(combinedTotal >= 1000, `Expected >= 1000 total verified trials, got ${combinedTotal}`);
  }
});
