import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { createTurgaliumServer } from '../src/server/app.js';
import {
  DEFAULT_PORTFOLIO_MC_HORIZON_DAYS,
  DEFAULT_PORTFOLIO_MC_MAX_DRAWDOWN_PCT,
  DEFAULT_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD,
  DEFAULT_PORTFOLIO_MC_PATHS,
  DEFAULT_PORTFOLIO_MC_PRINCIPAL_USD,
  DEFAULT_PORTFOLIO_MC_TARGET_RETURN_PCT,
  MAX_PORTFOLIO_MC_HORIZON_DAYS,
  MAX_PORTFOLIO_MC_MAX_DRAWDOWN_PCT,
  MAX_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD,
  MAX_PORTFOLIO_MC_PATHS,
  MAX_PORTFOLIO_MC_PRINCIPAL_USD,
  MAX_PORTFOLIO_MC_TARGET_RETURN_PCT,
  MIN_PORTFOLIO_MC_HORIZON_DAYS,
  MIN_PORTFOLIO_MC_MAX_DRAWDOWN_PCT,
  MIN_PORTFOLIO_MC_PATHS,
  MIN_PORTFOLIO_MC_PRINCIPAL_USD,
  MIN_PORTFOLIO_MC_TARGET_RETURN_PCT,
  normalizeCustomWeights,
  normalizePortfolioMonteCarloInput,
  PORTFOLIO_ALLOCATION_KEYS,
  PORTFOLIO_MONTE_CARLO_VERSION,
  PORTFOLIO_PRESET_SPECS,
  PORTFOLIO_REGIMES,
  runPortfolioMonteCarlo,
  type CustomPortfolioWeights,
  type PortfolioAllocationKey,
  type PortfolioArchetypeId,
  type PortfolioMonteCarloInput,
  type PortfolioMonteCarloResponse,
  type PortfolioRegimeId,
  type PortfolioRiskProfile,
} from '../src/solana/portfolio-monte-carlo.js';
import {
  auditSolLstLoopPosition,
  computeKinkedBorrowApyPct,
  evaluateAndCondenseSolLoopStrategies,
  SOL_LOOP_LEVERAGE_TIERS,
  SOL_LST_CATALOG,
  type SolLoopLeverageTier,
  type SolLoopMarketSnapshot,
} from '../src/solana/sol-loop-strategies.js';
import {
  computeCrashToLiquidationPct,
  evaluateAndCondenseJlpStrategies,
  type JlpMarketSnapshot,
} from '../src/solana/jlp-loop-strategies.js';
import {
  simulateProfitForRate,
  SOLANA_PROFIT_SIM_VERSION,
} from '../src/solana/profit-simulator.js';
import {
  MAX_SIM_APY_PCT,
  runProbabilitySimulation,
  SOLANA_PROBABILITY_SIM_VERSION,
  type ProbabilityVaultInput,
} from '../src/solana/probability-simulator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

// ============================================================================
// Deterministic PRNG, Helpers & Strict Invariant Validators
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

function randInt(rng: () => number, min: number, max: number): number {
  return Math.floor(randRange(rng, min, max + 1));
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!;
}

function sampleDirichletLikeWeights(rng: () => number): Record<PortfolioAllocationKey, number> {
  // Exponential(-ln(u)) draws normalized onto the simplex (Dirichlet(1,1,1,1))
  const raw = PORTFOLIO_ALLOCATION_KEYS.map(() => -Math.log(Math.max(1e-12, rng())));
  return {
    stable_yield: raw[0]!,
    sol_staking: raw[1]!,
    jlp_fees: raw[2]!,
    sol_loop: raw[3]!,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function assertAllFinite(val: unknown, label = 'root'): void {
  if (typeof val === 'number') {
    assert.ok(Number.isFinite(val), `Non-finite number at ${label}: ${String(val)}`);
    return;
  }
  if (val === null || val === undefined || typeof val !== 'object') return;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      assertAllFinite(val[i], `${label}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    assertAllFinite(v, `${label}.${k}`);
  }
}

function stripVolatileFields(res: PortfolioMonteCarloResponse): Omit<PortfolioMonteCarloResponse, 'generatedAt' | 'computeMs'> {
  const { generatedAt: _g, computeMs: _c, ...rest } = res;
  return rest;
}

function assertFullPortfolioMcContract(res: PortfolioMonteCarloResponse, label: string): void {
  assert.equal(res.ok, true, `${label}: ok must be true`);
  assert.equal(res.version, PORTFOLIO_MONTE_CARLO_VERSION, `${label}: version mismatch`);
  assert.ok(!Number.isNaN(Date.parse(res.generatedAt)), `${label}: invalid generatedAt`);
  assert.ok(Number.isInteger(res.seed) && res.seed >= 0, `${label}: invalid seed ${res.seed}`);
  assert.ok(
    res.pathsPerPortfolio >= MIN_PORTFOLIO_MC_PATHS &&
      res.pathsPerPortfolio <= MAX_PORTFOLIO_MC_PATHS,
    `${label}: pathsPerPortfolio ${res.pathsPerPortfolio} out of bounds`,
  );
  assert.ok(res.computeMs >= 0 && res.computeMs < 30_000, `${label}: computeMs ${res.computeMs}`);
  assertAllFinite(res, label);

  // Inputs arithmetic coherence
  assert.ok(
    res.inputs.principalUsd >= MIN_PORTFOLIO_MC_PRINCIPAL_USD &&
      res.inputs.principalUsd <= MAX_PORTFOLIO_MC_PRINCIPAL_USD,
    `${label}: principalUsd out of bounds (${res.inputs.principalUsd})`,
  );
  assert.ok(
    res.inputs.horizonDays >= MIN_PORTFOLIO_MC_HORIZON_DAYS &&
      res.inputs.horizonDays <= MAX_PORTFOLIO_MC_HORIZON_DAYS,
    `${label}: horizonDays out of bounds (${res.inputs.horizonDays})`,
  );
  assert.ok(
    res.inputs.targetReturnPct >= MIN_PORTFOLIO_MC_TARGET_RETURN_PCT &&
      res.inputs.targetReturnPct <= MAX_PORTFOLIO_MC_TARGET_RETURN_PCT,
    `${label}: targetReturnPct out of bounds (${res.inputs.targetReturnPct})`,
  );
  assert.ok(
    res.inputs.maxDrawdownTolerancePct >= MIN_PORTFOLIO_MC_MAX_DRAWDOWN_PCT &&
      res.inputs.maxDrawdownTolerancePct <= MAX_PORTFOLIO_MC_MAX_DRAWDOWN_PCT,
    `${label}: maxDrawdownTolerancePct out of bounds (${res.inputs.maxDrawdownTolerancePct})`,
  );
  assert.ok(
    res.inputs.monthlyContributionUsd >= 0 &&
      res.inputs.monthlyContributionUsd <= MAX_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD,
    `${label}: monthlyContributionUsd out of bounds (${res.inputs.monthlyContributionUsd})`,
  );

  const expectedContributed = round2(
    res.inputs.principalUsd + res.inputs.monthlyContributionUsd * ((res.inputs.horizonDays * 12) / 365),
  );
  const expectedTarget = round2(
    expectedContributed + res.inputs.principalUsd * (res.inputs.targetReturnPct / 100),
  );
  assert.equal(res.inputs.totalContributedUsd, expectedContributed, `${label}: totalContributedUsd mismatch`);
  assert.equal(res.inputs.targetValueUsd, expectedTarget, `${label}: targetValueUsd mismatch`);
  assert.ok(
    res.inputs.targetValueUsd > res.inputs.totalContributedUsd,
    `${label}: targetValueUsd must strictly exceed totalContributedUsd`,
  );

  assert.equal(res.portfolios.length, 6, `${label}: expected 6 portfolios`);
  assert.equal(res.regimes.length, 5, `${label}: expected 5 regimes`);

  const recommended = res.portfolios.filter((p) => p.isRecommended);
  assert.equal(recommended.length, 1, `${label}: exactly one portfolio must be recommended`);
  assert.equal(res.portfolios[0]!.id, recommended[0]!.id, `${label}: winner must be ranked first`);
  assert.equal(res.bestRecommendation.portfolioId, res.portfolios[0]!.id, `${label}: bestRecommendation id mismatch`);
  assert.equal(res.bestRecommendation.successScore, res.portfolios[0]!.metrics.successScore, `${label}: bestRecommendation score mismatch`);
  assert.equal(res.bestRecommendation.goalSuccessProbPct, res.portfolios[0]!.metrics.goalSuccessProbPct, `${label}: bestRecommendation goal prob mismatch`);
  assert.equal(res.bestRecommendation.medianEndUsd, res.portfolios[0]!.metrics.medianEndUsd, `${label}: bestRecommendation medianEndUsd mismatch`);

  // Descending sort order check on successScore
  for (let i = 1; i < res.portfolios.length; i++) {
    const prev = res.portfolios[i - 1]!.metrics;
    const curr = res.portfolios[i]!.metrics;
    assert.ok(
      prev.successScore >= curr.successScore,
      `${label}: portfolios not sorted descending at ${i - 1}->${i}: ${prev.successScore} < ${curr.successScore}`,
    );
  }

  for (const p of res.portfolios) {
    const weightSumTenths = p.allocations.reduce((s, a) => s + Math.round(a.weightPct * 10), 0);
    assert.equal(
      weightSumTenths,
      1000,
      `${label}[${p.id}]: allocation weights sum to ${weightSumTenths / 10}%, expected exactly 100.0%`,
    );

    const m = p.metrics;
    for (const [k, v] of Object.entries({
      successScore: m.successScore,
      goalSuccessProbPct: m.goalSuccessProbPct,
      profitProbPct: m.profitProbPct,
      safeDrawdownProbPct: m.safeDrawdownProbPct,
      survivalProbPct: m.survivalProbPct,
      expectedMaxDrawdownPct: m.expectedMaxDrawdownPct,
      p95MaxDrawdownPct: m.p95MaxDrawdownPct,
    })) {
      assert.ok(v >= 0 && v <= 100, `${label}[${p.id}].${k}=${v} out of [0,100]`);
    }
    assert.ok(
      m.goalSuccessProbPct <= m.profitProbPct,
      `${label}[${p.id}]: goalSuccess (${m.goalSuccessProbPct}) > profitProb (${m.profitProbPct})`,
    );
    assert.ok(
      m.expectedMaxDrawdownPct <= m.p95MaxDrawdownPct,
      `${label}[${p.id}]: expectedDD (${m.expectedMaxDrawdownPct}) > p95DD (${m.p95MaxDrawdownPct})`,
    );
    assert.equal(m.medianEndUsd, m.p50EndUsd, `${label}[${p.id}]: medianEndUsd != p50EndUsd`);
    assert.ok(
      m.p05EndUsd <= m.p10EndUsd &&
        m.p10EndUsd <= m.p25EndUsd &&
        m.p25EndUsd <= m.p50EndUsd &&
        m.p50EndUsd <= m.p75EndUsd &&
        m.p75EndUsd <= m.p90EndUsd &&
        m.p90EndUsd <= m.p95EndUsd,
      `${label}[${p.id}]: non-monotonic end quantiles`,
    );

    // FanChart invariants
    assert.ok(p.fanChart.length >= 2, `${label}[${p.id}]: fanChart too short`);
    assert.equal(p.fanChart[0]!.day, 0, `${label}[${p.id}]: fanChart[0].day != 0`);
    assert.equal(p.fanChart[0]!.contributedUsd, res.inputs.principalUsd, `${label}[${p.id}]: fanChart[0].contributedUsd`);
    const lastFan = p.fanChart[p.fanChart.length - 1]!;
    assert.equal(lastFan.day, res.inputs.horizonDays, `${label}[${p.id}]: fanChart last day`);
    assert.equal(lastFan.contributedUsd, res.inputs.totalContributedUsd, `${label}[${p.id}]: fanChart last contributed`);
    assert.equal(lastFan.p10, m.p10EndUsd);
    assert.equal(lastFan.p25, m.p25EndUsd);
    assert.equal(lastFan.p50, m.p50EndUsd);
    assert.equal(lastFan.p75, m.p75EndUsd);
    assert.equal(lastFan.p90, m.p90EndUsd);
    for (let i = 0; i < p.fanChart.length; i++) {
      const pt = p.fanChart[i]!;
      assert.ok(
        pt.p10 <= pt.p25 && pt.p25 <= pt.p50 && pt.p50 <= pt.p75 && pt.p75 <= pt.p90,
        `${label}[${p.id}].fanChart[${i}] non-monotonic`,
      );
      if (i > 0) {
        const prev = p.fanChart[i - 1]!;
        assert.ok(pt.day > prev.day, `${label}[${p.id}].fanChart days not strictly increasing`);
        assert.ok(pt.contributedUsd >= prev.contributedUsd, `${label}[${p.id}].fanChart contributedUsd decreased`);
      }
    }

    // Histogram invariants
    assert.equal(p.histogram.length, 14, `${label}[${p.id}]: expected 14 histogram bins`);
    const countSum = p.histogram.reduce((s, b) => s + b.count, 0);
    const pctSum = p.histogram.reduce((s, b) => s + b.pct, 0);
    assert.equal(countSum, res.pathsPerPortfolio, `${label}[${p.id}]: histogram count sum mismatch`);
    assert.ok(Math.abs(pctSum - 100) <= 0.2, `${label}[${p.id}]: histogram pct sum ${pctSum}`);

    // Scenario breakdown
    assert.equal(p.scenarioBreakdown.length, 5);
    const focusRow = p.scenarioBreakdown.find((r) => r.regimeId === res.inputs.regimeFocus);
    assert.ok(focusRow, `${label}[${p.id}]: missing focused regime row`);
    assert.equal(focusRow.goalSuccessProbPct, m.goalSuccessProbPct);
    assert.equal(focusRow.medianEndUsd, m.medianEndUsd);
  }

  assert.equal(res.bestScenarioByGoal.length, 4);
  assert.ok(res.winningLevers.length >= 1 && res.winningLevers.length <= 4);
}

async function withLocalServer<T>(
  port: number,
  fn: (baseUrl: string) => Promise<T>,
  opts: { rateLimitEnabled?: boolean } = {},
): Promise<T> {
  const { server } = createTurgaliumServer({
    rateLimit: { enabled: opts.rateLimitEnabled ?? false },
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function sampleSolLoopMarketFixture(overrides?: {
  marginfiBorrowApyPct?: number;
  marginfiUtilPct?: number;
  kaminoBorrowApyPct?: number;
  kaminoUtilPct?: number;
  jitoStakingApyPct?: number;
  jitoRoundTripLossBps?: number;
}): SolLoopMarketSnapshot {
  const mfiBorrow = overrides?.marginfiBorrowApyPct ?? 5.12;
  const mfiUtil = overrides?.marginfiUtilPct ?? 89.55;
  const kamBorrow = overrides?.kaminoBorrowApyPct ?? 4.62;
  const kamUtil = overrides?.kaminoUtilPct ?? 86.18;
  const jitoApy = overrides?.jitoStakingApyPct ?? 5.4;
  const jitoRt = overrides?.jitoRoundTripLossBps ?? 1.2;

  return {
    version: 'turgalium-sol-loops-v1',
    fetchedAt: '2026-12-15T10:00:00.000Z',
    probePrincipalSol: 100,
    borrowVenues: {
      marginfi: {
        venue: 'marginfi',
        label: 'Marginfi Main',
        poolAddress: 'CCKtUs6Cgwo4aaQUmBPmyoApH2gUDErxNZCAntD6LYGh',
        supplyApyPct: Math.max(0, mfiBorrow * 0.85),
        borrowAprPct: mfiBorrow,
        borrowApyPct: mfiBorrow,
        utilizationPct: mfiUtil,
        kinkUtilizationPct: 90.0,
        headroomToKinkPct: Math.max(0, 90.0 - mfiUtil),
        totalSupplyUsd: 100_000_000,
        oracleSolPriceUsd: 180,
        source: 'onchain_rpc',
      },
      kamino: {
        venue: 'kamino',
        label: 'Kamino Main',
        poolAddress: 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q',
        supplyApyPct: Math.max(0, kamBorrow * 0.82),
        borrowAprPct: kamBorrow,
        borrowApyPct: kamBorrow,
        utilizationPct: kamUtil,
        kinkUtilizationPct: 90.0,
        headroomToKinkPct: Math.max(0, 90.0 - kamUtil),
        totalSupplyUsd: 150_000_000,
        oracleSolPriceUsd: 180,
        source: 'kamino_api',
      },
    },
    lsts: SOL_LST_CATALOG.map((entry, idx) => ({
      symbol: entry.symbol,
      name: entry.name,
      mint: entry.mint,
      liquidityTier: entry.liquidityTier,
      liveStakingApyPct: jitoApy + idx * 0.15,
      inceptionApyPct: jitoApy + idx * 0.15 + 0.3,
      stakingApySource: entry.defillamaProject ? ('defillama_live' as const) : ('sanctum_discounted_inception' as const),
      sanctumSolValue: 1.2 + idx * 0.03,
      executableSolPerLst: 1.199 + idx * 0.03,
      roundTripLossBps: jitoRt + idx * 0.8,
      roundTripRoutes: ['Whirlpool'],
      oracleVsExecutableGapBps: 4 + idx,
      marginfi: {
        bankAddress: entry.marginfiBank,
        lendingAprPct: 0.05,
        emodeInitWt: entry.marginfiBank ? 0.9 : null,
        emodeMaintWt: entry.marginfiBank ? 0.95 : null,
        maxLeverage: entry.marginfiBank ? 10 : null,
        oraclePriceUsd: 180 * (1.2 + idx * 0.03),
      },
      kamino: {
        supported: entry.kaminoSupported,
        supplyApyPct: 0.01,
        emodeInitWt: entry.kaminoEmodeInitWt,
        emodeMaintWt: entry.kaminoEmodeMaintWt,
        maxLeverage: entry.kaminoEmodeInitWt ? Math.round(1 / (1 - entry.kaminoEmodeInitWt)) : null,
        supplyUsd: entry.kaminoSupported ? 25_000_000 : null,
      },
    })),
    degradedSources: [],
  };
}

function sampleJlpMarketFixture(overrides?: {
  jlpLiveApyPct?: number;
  kaminoUsdcBorrowApyPct?: number;
  kaminoUtilPct?: number;
  marginfiUsdcBorrowApyPct?: number;
  marginfiUtilPct?: number;
  roundTripLossBps?: number;
}): JlpMarketSnapshot {
  const kamBorrow = overrides?.kaminoUsdcBorrowApyPct ?? 6.8;
  const kamUtil = overrides?.kaminoUtilPct ?? 82.0;
  const mfiBorrow = overrides?.marginfiUsdcBorrowApyPct ?? 7.4;
  const mfiUtil = overrides?.marginfiUtilPct ?? 84.5;
  const jlpApy = overrides?.jlpLiveApyPct ?? 28.5;
  return {
    version: 'turgalium-jlp-loops-v1',
    fetchedAt: '2026-12-15T10:00:00.000Z',
    jlpPriceUsd: 4.15,
    jlpLiveAprPct: jlpApy * 0.9,
    jlpLiveApyPct: jlpApy,
    jlpAumUsd: 1_450_000_000,
    roundTripLossBps: overrides?.roundTripLossBps ?? 17.5,
    roundTripRoutes: ['Jupiter Perps', 'Whirlpool'],
    venues: {
      kaminoJlp: {
        marketAddress: 'DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek',
        jlpReserve: 'DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP',
        usdcReserve: 'Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp',
        usdcBorrowApyPct: kamBorrow,
        usdcUtilizationPct: kamUtil,
        usdcSupplyUsd: 42_000_000,
        jlpSupplyUsd: 180_000_000,
        maxLtv: 0.75,
        maintLtv: 0.85,
      },
      marginfi: {
        usdcBank: '2s37akK2eyBbp8DZgCm7RtsaEz8eJP3Nxd4urLHQv7yB',
        jlpBank: 'Amtw3n7GZe5SWmyhMhaFhDTi39zbTkLeWErBsmZXwpDa',
        usdcBorrowAprPct: mfiBorrow * 0.96,
        usdcBorrowApyPct: mfiBorrow,
        usdcUtilizationPct: mfiUtil,
        initWt: 0.65,
        maintWt: 0.78,
      },
    },
    degradedSources: [],
  };
}

// ============================================================================
// ROUNDS 1–5: EXTREME INPUT BOUNDARIES & MALFORMED PAYLOADS
// ============================================================================

test('Round 1: Micro/tiny principals ($0.01..$100) & whale principals ($1M..$1B) + linear scale coherence', () => {
  const microCases = [0.01, 1, 10, 100];
  for (const p of microCases) {
    const res = runPortfolioMonteCarlo({
      principalUsd: p,
      monthlyContributionUsd: 0,
      horizonDays: 365,
      paths: 300,
      seed: 1001,
    });
    assertFullPortfolioMcContract(res, `R1_micro_${p}`);
    assert.equal(
      res.inputs.principalUsd,
      Math.max(MIN_PORTFOLIO_MC_PRINCIPAL_USD, p),
      `R1: principal=${p} should clamp to >= ${MIN_PORTFOLIO_MC_PRINCIPAL_USD}`,
    );
  }

  const whaleCases = [1_000_000, 10_000_000, 100_000_000, 1_000_000_000];
  const whaleResults = new Map<number, PortfolioMonteCarloResponse>();
  for (const p of whaleCases) {
    const res = runPortfolioMonteCarlo({
      principalUsd: p,
      monthlyContributionUsd: 0,
      horizonDays: 365,
      paths: 300,
      seed: 1002,
    });
    assertFullPortfolioMcContract(res, `R1_whale_${p}`);
    assert.equal(
      res.inputs.principalUsd,
      Math.min(MAX_PORTFOLIO_MC_PRINCIPAL_USD, p),
      `R1: principal=${p} should clamp to <= ${MAX_PORTFOLIO_MC_PRINCIPAL_USD}`,
    );
    whaleResults.set(p, res);
  }

  // Exact scale invariance check (with $0 DCA): $100M vs $1M should scale ending wealth by 100x
  const r1M = whaleResults.get(1_000_000)!;
  const r100M = whaleResults.get(100_000_000)!;
  const r1B = whaleResults.get(1_000_000_000)!;
  assert.deepEqual(
    stripVolatileFields(r100M),
    stripVolatileFields(r1B),
    'R1: $1B clamped to $100M must match $100M bit-for-bit',
  );
  for (const p1M of r1M.portfolios) {
    const p100M = r100M.portfolios.find((x) => x.id === p1M.id)!;
    const ratio = p100M.metrics.medianEndUsd / p1M.metrics.medianEndUsd;
    assert.ok(
      Math.abs(ratio - 100) < 0.01,
      `R1[${p1M.id}]: $100M/$1M median scale ratio ${ratio} diverged from 100.0`,
    );
    assert.equal(
      p100M.metrics.goalSuccessProbPct,
      p1M.metrics.goalSuccessProbPct,
      `R1[${p1M.id}]: goalSuccessProbPct must be scale-invariant at $0 DCA`,
    );
    assert.equal(
      p100M.metrics.p95MaxDrawdownPct,
      p1M.metrics.p95MaxDrawdownPct,
      `R1[${p1M.id}]: p95MaxDrawdownPct must be scale-invariant at $0 DCA`,
    );
  }
});

test('Round 2: Extreme horizons (1d..3650d, negative, zero, fractional, NaN, Infinity) clamping & schedules', () => {
  const cases: Array<{ raw: number; expected: number }> = [
    { raw: 1, expected: MIN_PORTFOLIO_MC_HORIZON_DAYS },
    { raw: 7, expected: 7 },
    { raw: 14, expected: 14 },
    { raw: 30, expected: 30 },
    { raw: 365, expected: 365 },
    { raw: 1825, expected: 1825 },
    { raw: 3650, expected: MAX_PORTFOLIO_MC_HORIZON_DAYS },
    { raw: -10, expected: MIN_PORTFOLIO_MC_HORIZON_DAYS },
    { raw: 0, expected: MIN_PORTFOLIO_MC_HORIZON_DAYS },
    { raw: 12.6, expected: 13 },
    { raw: 12.4, expected: 12 },
    { raw: Number.NaN, expected: DEFAULT_PORTFOLIO_MC_HORIZON_DAYS },
    { raw: Number.POSITIVE_INFINITY, expected: DEFAULT_PORTFOLIO_MC_HORIZON_DAYS },
    { raw: Number.NEGATIVE_INFINITY, expected: DEFAULT_PORTFOLIO_MC_HORIZON_DAYS },
  ];

  for (const c of cases) {
    const res = runPortfolioMonteCarlo({
      principalUsd: 25_000,
      horizonDays: c.raw,
      monthlyContributionUsd: 250,
      paths: 250,
      seed: 2002,
    });
    assertFullPortfolioMcContract(res, `R2_horizon_${String(c.raw)}`);
    assert.equal(
      res.inputs.horizonDays,
      c.expected,
      `R2: horizonDays=${String(c.raw)} expected ${c.expected}, got ${res.inputs.horizonDays}`,
    );
  }
});

test('Round 3: Extreme target returns (-50%..1000%, NaN) & drawdown tolerances (0%..200%, NaN) + probability monotonicity', () => {
  const targetCases: Array<{ raw: number; expected: number }> = [
    { raw: -50, expected: MIN_PORTFOLIO_MC_TARGET_RETURN_PCT },
    { raw: 0, expected: MIN_PORTFOLIO_MC_TARGET_RETURN_PCT },
    { raw: 0.1, expected: MIN_PORTFOLIO_MC_TARGET_RETURN_PCT },
    { raw: 5, expected: 5 },
    { raw: 250, expected: 250 },
    { raw: 1000, expected: MAX_PORTFOLIO_MC_TARGET_RETURN_PCT },
    { raw: Number.NaN, expected: DEFAULT_PORTFOLIO_MC_TARGET_RETURN_PCT },
    { raw: Number.POSITIVE_INFINITY, expected: DEFAULT_PORTFOLIO_MC_TARGET_RETURN_PCT },
  ];

  const ddCases: Array<{ raw: number; expected: number }> = [
    { raw: -10, expected: MIN_PORTFOLIO_MC_MAX_DRAWDOWN_PCT },
    { raw: 0, expected: MIN_PORTFOLIO_MC_MAX_DRAWDOWN_PCT },
    { raw: 1, expected: MIN_PORTFOLIO_MC_MAX_DRAWDOWN_PCT },
    { raw: 2, expected: 2 },
    { raw: 50, expected: 50 },
    { raw: 99, expected: MAX_PORTFOLIO_MC_MAX_DRAWDOWN_PCT },
    { raw: 200, expected: MAX_PORTFOLIO_MC_MAX_DRAWDOWN_PCT },
    { raw: Number.NaN, expected: DEFAULT_PORTFOLIO_MC_MAX_DRAWDOWN_PCT },
  ];

  for (const tc of targetCases) {
    const res = runPortfolioMonteCarlo({ targetReturnPct: tc.raw, paths: 250, seed: 3001 });
    assertFullPortfolioMcContract(res, `R3_target_${String(tc.raw)}`);
    assert.equal(res.inputs.targetReturnPct, tc.expected);
  }
  for (const dc of ddCases) {
    const res = runPortfolioMonteCarlo({ maxDrawdownTolerancePct: dc.raw, paths: 250, seed: 3002 });
    assertFullPortfolioMcContract(res, `R3_dd_${String(dc.raw)}`);
    assert.equal(res.inputs.maxDrawdownTolerancePct, dc.expected);
  }

  // Exact monotonicity on identical seed/grid:
  // Higher targetReturnPct => goalSuccessProbPct must be non-increasing for EVERY portfolio
  const targets = [5, 15, 35, 80, 200];
  const targetSims = targets.map((t) =>
    runPortfolioMonteCarlo({ targetReturnPct: t, paths: 400, seed: 3003 }),
  );
  for (const spec of PORTFOLIO_PRESET_SPECS) {
    for (let i = 1; i < targetSims.length; i++) {
      const prev = targetSims[i - 1]!.portfolios.find((p) => p.id === spec.id)!;
      const curr = targetSims[i]!.portfolios.find((p) => p.id === spec.id)!;
      assert.ok(
        curr.metrics.goalSuccessProbPct <= prev.metrics.goalSuccessProbPct,
        `R3[${spec.id}]: goalSuccessProb increased from ${prev.metrics.goalSuccessProbPct} (t=${targets[i - 1]}%) to ${curr.metrics.goalSuccessProbPct} (t=${targets[i]}%)`,
      );
    }
  }

  // Higher maxDrawdownTolerancePct => safeDrawdownProbPct must be non-decreasing for EVERY portfolio
  const dds = [2, 10, 20, 40, 60];
  const ddSims = dds.map((d) =>
    runPortfolioMonteCarlo({ maxDrawdownTolerancePct: d, paths: 400, seed: 3004 }),
  );
  for (const spec of PORTFOLIO_PRESET_SPECS) {
    for (let i = 1; i < ddSims.length; i++) {
      const prev = ddSims[i - 1]!.portfolios.find((p) => p.id === spec.id)!;
      const curr = ddSims[i]!.portfolios.find((p) => p.id === spec.id)!;
      assert.ok(
        curr.metrics.safeDrawdownProbPct >= prev.metrics.safeDrawdownProbPct,
        `R3[${spec.id}]: safeDrawdownProb decreased from ${prev.metrics.safeDrawdownProbPct} (dd=${dds[i - 1]}%) to ${curr.metrics.safeDrawdownProbPct} (dd=${dds[i]}%)`,
      );
    }
  }
});

test('Round 4: Extreme monthly DCA ($0, -$100, $0.50, $100k, $5M, Infinity) + exact target/contribution arithmetic', () => {
  const dcaCases: Array<{ raw: number; expected: number }> = [
    { raw: 0, expected: 0 },
    { raw: -100, expected: 0 },
    { raw: 0.5, expected: 0.5 },
    { raw: 100_000, expected: 100_000 },
    { raw: 1_000_000, expected: MAX_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD },
    { raw: 5_000_000, expected: MAX_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD },
    { raw: Number.POSITIVE_INFINITY, expected: DEFAULT_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD },
    { raw: Number.NaN, expected: DEFAULT_PORTFOLIO_MC_MONTHLY_CONTRIBUTION_USD },
  ];

  const byDca = new Map<number, PortfolioMonteCarloResponse>();
  for (const c of dcaCases) {
    const res = runPortfolioMonteCarlo({
      principalUsd: 10_000,
      horizonDays: 180,
      targetReturnPct: 20,
      monthlyContributionUsd: c.raw,
      paths: 300,
      seed: 4004,
    });
    assertFullPortfolioMcContract(res, `R4_dca_${String(c.raw)}`);
    assert.equal(res.inputs.monthlyContributionUsd, c.expected);

    const expectedTotal = round2(10_000 + c.expected * ((180 * 12) / 365));
    const expectedTarget = round2(expectedTotal + 10_000 * 0.2);
    assert.equal(res.inputs.totalContributedUsd, expectedTotal);
    assert.equal(res.inputs.targetValueUsd, expectedTarget);

    if (Number.isFinite(c.raw) && c.raw >= 0) {
      byDca.set(c.raw, res);
    }
  }

  // Strict wealth dominance: $100k/mo > $0.50/mo > $0/mo on same seed
  const r0 = byDca.get(0)!;
  const rHalf = byDca.get(0.5)!;
  const r100k = byDca.get(100_000)!;
  for (const p0 of r0.portfolios) {
    const pHalf = rHalf.portfolios.find((x) => x.id === p0.id)!;
    const p100k = r100k.portfolios.find((x) => x.id === p0.id)!;
    assert.ok(
      pHalf.metrics.medianEndUsd > p0.metrics.medianEndUsd,
      `R4[${p0.id}]: $0.50/mo median (${pHalf.metrics.medianEndUsd}) must exceed $0/mo (${p0.metrics.medianEndUsd})`,
    );
    assert.ok(
      p100k.metrics.medianEndUsd > pHalf.metrics.medianEndUsd + 500_000,
      `R4[${p0.id}]: $100k/mo median (${p100k.metrics.medianEndUsd}) did not reflect ~$591k DCA additions`,
    );
  }
});

test('Round 5: Malformed types & injection attempts on POST & GET /api/solana/portfolio-monte-carlo', async () => {
  await withLocalServer(4510, async (baseUrl) => {
    const endpoint = `${baseUrl}/api/solana/portfolio-monte-carlo`;

    // 5a. Wrong Content-Type -> 415
    const rWrongCt = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"principalUsd": 10000}',
    });
    assert.equal(rWrongCt.status, 415, `R5: expected 415 for text/plain, got ${rWrongCt.status}`);

    // 5b. Missing Content-Type -> 415
    const rNoCt = await fetch(endpoint, {
      method: 'POST',
      body: '{"principalUsd": 10000}',
    });
    assert.equal(rNoCt.status, 415, `R5: expected 415 for missing Content-Type, got ${rNoCt.status}`);

    // 5c. Empty body with application/json -> 200 defaults
    const rEmpty = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '',
    });
    assert.equal(rEmpty.status, 200, `R5: expected 200 for empty JSON body, got ${rEmpty.status}`);
    const emptyJson = (await rEmpty.json()) as PortfolioMonteCarloResponse;
    assertFullPortfolioMcContract(emptyJson, 'R5_empty_body');
    assert.equal(emptyJson.inputs.principalUsd, DEFAULT_PORTFOLIO_MC_PRINCIPAL_USD);

    // 5d. Broken JSON & non-object JSON roots -> 400
    const brokenRoots = [
      '{broken',
      '{"principalUsd": 1000,}',
      '[]',
      '[1, 2, 3]',
      'null',
      'true',
      '42',
      '"hello"',
      'undefined',
    ];
    for (const body of brokenRoots) {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      assert.equal(r.status, 400, `R5: root=${body} expected 400, got ${r.status}`);
    }

    // 5e. Prototype pollution payloads -> must never pollute Object.prototype and never 500
    const protoPayloads = [
      '{"__proto__":{"__r5_polluted":true},"principalUsd":10000,"paths":200}',
      '{"constructor":{"prototype":{"__r5_polluted":true}},"principalUsd":10000,"paths":200}',
      '{"customWeights":{"__proto__":{"__r5_polluted":true},"constructor":50,"toString":"bad","stable_yield":60,"jlp_fees":40},"paths":200}',
    ];
    for (const body of protoPayloads) {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      assert.ok(r.status === 200 || r.status === 400, `R5: proto payload gave HTTP ${r.status}`);
      assert.equal(({} as Record<string, unknown>).__r5_polluted, undefined, 'R5: Object.prototype polluted!');
    }

    // 5f. Nested object with overridden toString/valueOf (classic JS Number() TypeError crash vector!)
    // MUST return clean 400 Bad Request, NEVER 500 Internal Server Error!
    const crashVectorBodies = [
      { label: 'principalUsd={toString:1}', body: '{"principalUsd":{"toString":1}}' },
      { label: 'horizonDays={valueOf:null,toString:null}', body: '{"horizonDays":{"valueOf":null,"toString":null}}' },
      { label: 'targetReturnPct={toString:1}', body: '{"targetReturnPct":{"toString":1}}' },
      { label: 'customWeights.stable_yield={toString:1}', body: '{"customWeights":{"stable_yield":{"toString":1},"jlp_fees":50}}' },
    ];
    const r5CrashFailures: string[] = [];
    for (const c of crashVectorBodies) {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: c.body,
      });
      if (r.status !== 400) {
        const txt = await r.text();
        r5CrashFailures.push(`${c.label} -> HTTP ${r.status} (${txt.slice(0, 120)})`);
      }
    }

    // 5g. Non-numeric structured types (arrays, booleans, nested objects) passed to numeric fields
    const badTypeBodies = [
      { label: 'principalUsd=[]', body: '{"principalUsd":[]}' },
      { label: 'principalUsd=[1000]', body: '{"principalUsd":[1000]}' },
      { label: 'principalUsd=true', body: '{"principalUsd":true}' },
      { label: 'principalUsd={a:1}', body: '{"principalUsd":{"a":1}}' },
      { label: 'targetReturnPct=[]', body: '{"targetReturnPct":[]}' },
      { label: 'targetReturnPct=false', body: '{"targetReturnPct":false}' },
      { label: 'paths=[500]', body: '{"paths":[500]}' },
      { label: 'customWeights=[25,25,25,25]', body: '{"customWeights":[25,25,25,25]}' },
    ];
    const r5TypeCoercionIssues: string[] = [];
    for (const c of badTypeBodies) {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: c.body,
      });
      assert.ok(r.status < 500, `R5: ${c.label} caused HTTP ${r.status}`);
      if (r.status !== 400) {
        r5TypeCoercionIssues.push(`${c.label} -> HTTP ${r.status} (silently accepted instead of 400)`);
      }
    }

    // 5h. Huge strings on POST & GET (must never 500)
    const hugeStr = 'A'.repeat(4000);
    const rHugePost = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ riskProfile: hugeStr, regimeFocus: hugeStr, paths: 200 }),
    });
    assert.ok(rHugePost.status === 200 || rHugePost.status === 400, `R5 huge POST: HTTP ${rHugePost.status}`);
    if (rHugePost.status === 200) {
      assertFullPortfolioMcContract((await rHugePost.json()) as PortfolioMonteCarloResponse, 'R5_huge_post');
    }

    // 5i. GET malformed query params including non-object customWeights JSON
    const getBadCases = [
      `?principalUsd=notanumber`,
      `?horizonDays=-5`,
      `?principalUsd=0`,
      `?paths=NaN`,
      `?seed=Infinity`,
      `?customWeights={badjson`,
      `?riskProfile=${encodeURIComponent(hugeStr)}&regimeFocus=${encodeURIComponent(hugeStr)}&paths=200`,
      `?__proto__=1&constructor=2&toString=3&paths=200`,
    ];
    for (const qs of getBadCases) {
      const r = await fetch(`${endpoint}${qs}`);
      assert.ok(r.status === 200 || r.status === 400, `R5 GET ${qs.slice(0, 60)} -> HTTP ${r.status}`);
      if (r.status === 200) {
        assertFullPortfolioMcContract((await r.json()) as PortfolioMonteCarloResponse, `R5_get`);
      }
    }

    // 5j. GET customWeights=[25,25,25,25] (non-object JSON array) vs POST 400 parity
    const rGetArrWeights = await fetch(`${endpoint}?customWeights=${encodeURIComponent('[25,25,25,25]')}&paths=200`);
    if (rGetArrWeights.status !== 400) {
      r5TypeCoercionIssues.push(`GET customWeights=[25,25,25,25] -> HTTP ${rGetArrWeights.status} (silently accepted non-object JSON instead of 400; POST rejects with 400)`);
    }

    // Assert zero 500 crashes and zero silent array/boolean numeric coercions!
    const allR5Issues = [...r5CrashFailures, ...r5TypeCoercionIssues];
    assert.equal(
      allR5Issues.length,
      0,
      `R5 BUGS EXPOSED (${r5CrashFailures.length} HTTP-500 crashes, ${r5TypeCoercionIssues.length} silent type coercions):\n  ${allR5Issues.join('\n  ')}`,
    );
  });
});

// ============================================================================
// ROUNDS 6–10: CUSTOM ALLOCATION WEIGHT TORTURE
// ============================================================================

test('Round 6: Pure 100% single-sleeve allocations match economic risk/vol/drawdown ordering', () => {
  const sleeves: readonly PortfolioAllocationKey[] = PORTFOLIO_ALLOCATION_KEYS;
  const regimes: readonly PortfolioRegimeId[] = ['all_weather', 'bull', 'bear', 'stress'];

  for (const regime of regimes) {
    const bySleeve = new Map<PortfolioAllocationKey, PortfolioMonteCarloResponse['portfolios'][number]>();
    for (const key of sleeves) {
      const weights: CustomPortfolioWeights = {
        stable_yield: key === 'stable_yield' ? 100 : 0,
        sol_staking: key === 'sol_staking' ? 100 : 0,
        jlp_fees: key === 'jlp_fees' ? 100 : 0,
        sol_loop: key === 'sol_loop' ? 100 : 0,
      };
      const res = runPortfolioMonteCarlo({
        principalUsd: 25_000,
        monthlyContributionUsd: 0,
        horizonDays: 365,
        regimeFocus: regime,
        paths: 1_000,
        seed: 6006,
        customWeights: weights,
      });
      assertFullPortfolioMcContract(res, `R6_${regime}_${key}`);
      const custom = res.portfolios.find((p) => p.id === 'custom')!;
      assert.equal(custom.allocations.length, 1, `R6[${key}]: expected exactly 1 non-zero allocation`);
      assert.equal(custom.allocations[0]!.key, key);
      assert.equal(custom.allocations[0]!.weightPct, 100);
      bySleeve.set(key, custom);
    }

    const stable = bySleeve.get('stable_yield')!;
    const jlp = bySleeve.get('jlp_fees')!;
    const sol = bySleeve.get('sol_staking')!;
    const loop = bySleeve.get('sol_loop')!;

    assert.equal(stable.riskLevel, 'Low');
    assert.equal(loop.riskLevel, 'High');

    // Economic drawdown ordering: stable_yield < jlp_fees < sol_staking AND jlp_fees < sol_loop
    assert.ok(
      stable.metrics.p95MaxDrawdownPct < jlp.metrics.p95MaxDrawdownPct,
      `R6[${regime}]: 100% stable P95 DD (${stable.metrics.p95MaxDrawdownPct}) must be < JLP (${jlp.metrics.p95MaxDrawdownPct})`,
    );
    assert.ok(
      jlp.metrics.p95MaxDrawdownPct < sol.metrics.p95MaxDrawdownPct,
      `R6[${regime}]: 100% JLP P95 DD (${jlp.metrics.p95MaxDrawdownPct}) must be < SOL (${sol.metrics.p95MaxDrawdownPct})`,
    );
    assert.ok(
      jlp.metrics.p95MaxDrawdownPct < loop.metrics.p95MaxDrawdownPct,
      `R6[${regime}]: 100% JLP P95 DD (${jlp.metrics.p95MaxDrawdownPct}) must be < Loop (${loop.metrics.p95MaxDrawdownPct})`,
    );

    // Spread (p90 - p10) ordering: stable_yield << jlp_fees < sol_staking
    const spread = (p: typeof stable) => p.metrics.p90EndUsd - p.metrics.p10EndUsd;
    assert.ok(
      spread(stable) < spread(jlp) && spread(jlp) < spread(sol),
      `R6[${regime}]: spread ordering violated: stable=${spread(stable)}, jlp=${spread(jlp)}, sol=${spread(sol)}`,
    );
    assert.ok(
      stable.metrics.survivalProbPct >= 99.5,
      `R6[${regime}]: 100% stable survival ${stable.metrics.survivalProbPct}% < 99.5%`,
    );
  }
});

test('Round 7: Zero, negative, NaN/Infinity, overflow-sum, missing, extra, and prototype-pollution customWeights', () => {
  const sumWeights = (w: Record<PortfolioAllocationKey, number>) =>
    Math.round((w.stable_yield + w.sol_staking + w.jlp_fees + w.sol_loop) * 10) / 10;

  // All zero -> default mix summing to 100
  const allZero = normalizeCustomWeights({ stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 0 });
  assert.equal(sumWeights(allZero), 100);

  // All negative -> default mix summing to 100
  const allNeg = normalizeCustomWeights({ stable_yield: -10, sol_staking: -20, jlp_fees: -30, sol_loop: -40 });
  assert.equal(sumWeights(allNeg), 100);

  // Mixed negative & positive -> negatives zeroed, positives normalized to 100
  const mixed = normalizeCustomWeights({ stable_yield: -50, sol_staking: 30, jlp_fees: 70, sol_loop: -5 });
  assert.deepEqual(mixed, { stable_yield: 0, sol_staking: 30, jlp_fees: 70, sol_loop: 0 });

  // NaN / Infinity / -Infinity
  const nonFinite = normalizeCustomWeights({
    stable_yield: Number.NaN,
    sol_staking: Number.POSITIVE_INFINITY,
    jlp_fees: Number.NEGATIVE_INFINITY,
    sol_loop: 0,
  });
  assert.equal(sumWeights(nonFinite), 100);

  // Missing keys
  const missing = normalizeCustomWeights({ jlp_fees: 42 });
  assert.deepEqual(missing, { stable_yield: 0, sol_staking: 0, jlp_fees: 100, sol_loop: 0 });

  // Extra unknown keys + prototype keys parsed from raw JSON
  const pollutedInput = JSON.parse(
    '{"__proto__":{"__r7_polluted":true},"constructor":999,"toString":999,"btc":500,"stable_yield":75,"jlp_fees":25}',
  ) as CustomPortfolioWeights;
  const cleaned = normalizeCustomWeights(pollutedInput);
  assert.deepEqual(cleaned, { stable_yield: 75, sol_staking: 0, jlp_fees: 25, sol_loop: 0 });
  assert.equal(({} as Record<string, unknown>).__r7_polluted, undefined);

  // Adversarial IEEE-754 finite overflow sum: 1e308 + 1e308 === Infinity!
  // normalizeCustomWeights MUST still produce weights summing to 100.0% (not 0.4%!)
  const overflowWeights = normalizeCustomWeights({
    stable_yield: 1e308,
    sol_staking: 1e308,
    jlp_fees: 0,
    sol_loop: 0,
  });
  assert.equal(
    sumWeights(overflowWeights),
    100,
    `R7 BUG EXPOSED — normalizeCustomWeights({1e308, 1e308}) overflowed sum to Infinity and returned ${JSON.stringify(overflowWeights)} (sum=${sumWeights(overflowWeights)}% instead of 100%)`,
  );

  // Full engine run with overflow weights must also satisfy full contract
  const simOverflow = runPortfolioMonteCarlo({
    paths: 200,
    seed: 7007,
    customWeights: { stable_yield: 1e308, sol_staking: 1e308 },
  });
  assertFullPortfolioMcContract(simOverflow, 'R7_overflow_weights');
});

test('Round 8: Unnormalized weights exact normalization to 100.0% with zero rounding drift', () => {
  const cases: Array<{
    name: string;
    input: CustomPortfolioWeights;
    expected: Record<PortfolioAllocationKey, number>;
  }> = [
    {
      name: '0.0001/0.0001',
      input: { stable_yield: 0.0001, sol_staking: 0.0001, jlp_fees: 0, sol_loop: 0 },
      expected: { stable_yield: 50, sol_staking: 50, jlp_fees: 0, sol_loop: 0 },
    },
    {
      name: '1000/2000/3000/4000',
      input: { stable_yield: 1000, sol_staking: 2000, jlp_fees: 3000, sol_loop: 4000 },
      expected: { stable_yield: 10, sol_staking: 20, jlp_fees: 30, sol_loop: 40 },
    },
    {
      name: '99.99/0.01',
      input: { stable_yield: 99.99, sol_staking: 0.01, jlp_fees: 0, sol_loop: 0 },
      expected: { stable_yield: 100, sol_staking: 0, jlp_fees: 0, sol_loop: 0 },
    },
    {
      name: '1e-12/1e-12/1e-12',
      input: { stable_yield: 1e-12, sol_staking: 1e-12, jlp_fees: 1e-12, sol_loop: 0 },
      expected: { stable_yield: 33.4, sol_staking: 33.3, jlp_fees: 33.3, sol_loop: 0 },
    },
  ];

  for (const c of cases) {
    const out = normalizeCustomWeights(c.input);
    const tenthsSum = PORTFOLIO_ALLOCATION_KEYS.reduce((s, k) => s + Math.round(out[k] * 10), 0);
    assert.equal(tenthsSum, 1000, `R8[${c.name}]: sum in tenths=${tenthsSum}, expected 1000`);
    assert.deepEqual(out, c.expected, `R8[${c.name}]: unexpected normalized weights`);

    const sim = runPortfolioMonteCarlo({ customWeights: c.input, paths: 200, seed: 8008 });
    assertFullPortfolioMcContract(sim, `R8_${c.name}`);
  }

  // Prime-denominator ratios (7/13/19/23, 1/3/7/11, 2/5/11/17) -> zero rounding drift from 100.0
  const primeTriples: CustomPortfolioWeights[] = [
    { stable_yield: 7, sol_staking: 13, jlp_fees: 19, sol_loop: 23 },
    { stable_yield: 1, sol_staking: 3, jlp_fees: 7, sol_loop: 11 },
    { stable_yield: 2, sol_staking: 5, jlp_fees: 11, sol_loop: 17 },
    { stable_yield: 0.333333, sol_staking: 0.333333, jlp_fees: 0.333334, sol_loop: 0 },
  ];
  for (let i = 0; i < primeTriples.length; i++) {
    const raw = primeTriples[i]!;
    const out = normalizeCustomWeights(raw);
    const tenthsSum = PORTFOLIO_ALLOCATION_KEYS.reduce((s, k) => s + Math.round(out[k] * 10), 0);
    assert.equal(tenthsSum, 1000, `R8_prime[${i}]: tenthsSum=${tenthsSum} != 1000`);

    const rawSum = PORTFOLIO_ALLOCATION_KEYS.reduce((s, k) => s + (raw[k] ?? 0), 0);
    for (const k of PORTFOLIO_ALLOCATION_KEYS) {
      const exactPct = ((raw[k] ?? 0) / rawSum) * 100;
      assert.ok(
        Math.abs(out[k] - exactPct) <= 0.100001,
        `R8_prime[${i}].${k}: normalized ${out[k]} drifted > 0.1% from exact ${exactPct}`,
      );
    }
  }
});

test('Round 9: 50 randomized Dirichlet-like simplex custom portfolios satisfy all invariants & ranking integrity', () => {
  const rng = createMulberry32(900909);
  const profiles: readonly PortfolioRiskProfile[] = ['balanced', 'preserve', 'growth', 'aggressive', 'custom'];
  const regimes: readonly PortfolioRegimeId[] = ['all_weather', 'bull', 'sideways', 'bear', 'stress'];

  for (let i = 0; i < 50; i++) {
    const weights = sampleDirichletLikeWeights(rng);
    const res = runPortfolioMonteCarlo({
      principalUsd: Math.round(randRange(rng, 500, 500_000)),
      horizonDays: randInt(rng, 30, 1460),
      targetReturnPct: Math.round(randRange(rng, 5, 120)),
      maxDrawdownTolerancePct: Math.round(randRange(rng, 5, 50)),
      monthlyContributionUsd: Math.round(randRange(rng, 0, 5_000)),
      riskProfile: pick(rng, profiles),
      regimeFocus: pick(rng, regimes),
      paths: 250,
      seed: 90_000 + i,
      customWeights: weights,
    });
    assertFullPortfolioMcContract(res, `R9_simplex_${i}`);

    const custom = res.portfolios.find((p) => p.id === 'custom')!;
    assert.equal(custom.isCustom, true);
    const expectedNorm = normalizeCustomWeights(weights);
    for (const item of custom.allocations) {
      assert.equal(item.weightPct, expectedNorm[item.key]);
    }
  }
});

test('Round 10: Custom mix vs curated archetype exact equivalence under identical seed', () => {
  const curatedArchetypes = PORTFOLIO_PRESET_SPECS.filter((s) => !s.isCustom);
  assert.equal(curatedArchetypes.length, 5);

  for (const spec of curatedArchetypes) {
    const res = runPortfolioMonteCarlo({
      principalUsd: 40_000,
      horizonDays: 365,
      targetReturnPct: 22,
      maxDrawdownTolerancePct: 16,
      monthlyContributionUsd: 600,
      regimeFocus: 'all_weather',
      riskProfile: 'balanced',
      paths: 600,
      seed: 101010,
      customWeights: { ...spec.weights },
    });
    assertFullPortfolioMcContract(res, `R10_equiv_${spec.id}`);

    const curated = res.portfolios.find((p) => p.id === spec.id)!;
    const custom = res.portfolios.find((p) => p.id === 'custom')!;
    assert.deepEqual(
      custom.metrics,
      curated.metrics,
      `R10[${spec.id}]: custom portfolio metrics diverged from identical curated archetype`,
    );
    assert.deepEqual(
      custom.fanChart,
      curated.fanChart,
      `R10[${spec.id}]: custom fanChart diverged from identical curated archetype`,
    );
    assert.deepEqual(
      custom.histogram,
      curated.histogram,
      `R10[${spec.id}]: custom histogram diverged from identical curated archetype`,
    );
    assert.deepEqual(
      custom.scenarioBreakdown,
      curated.scenarioBreakdown,
      `R10[${spec.id}]: custom scenarioBreakdown diverged from identical curated archetype`,
    );
  }
});

// ============================================================================
// ROUNDS 11–15: DEEP MATHEMATICAL, STATISTICAL & LEVER-PARITY INVARIANTS
// ============================================================================

test('Round 11: Quantile & fanChart strict monotonicity across 100 randomized full-space scenarios', () => {
  const rng = createMulberry32(111111);
  const profiles: readonly PortfolioRiskProfile[] = ['balanced', 'preserve', 'growth', 'aggressive', 'custom'];
  const regimes: readonly PortfolioRegimeId[] = ['all_weather', 'bull', 'sideways', 'bear', 'stress'];

  for (let i = 0; i < 100; i++) {
    const res = runPortfolioMonteCarlo({
      principalUsd: Math.pow(10, randRange(rng, 2, 7.5)),
      horizonDays: randInt(rng, 7, 1825),
      targetReturnPct: randRange(rng, 1, 300),
      maxDrawdownTolerancePct: randRange(rng, 2, 60),
      monthlyContributionUsd: rng() < 0.25 ? 0 : Math.pow(10, randRange(rng, 1, 5.5)),
      riskProfile: pick(rng, profiles),
      regimeFocus: pick(rng, regimes),
      paths: pick(rng, [200, 250, 300, 400] as const),
      seed: 110_000 + i,
      customWeights: sampleDirichletLikeWeights(rng),
    });
    assertFullPortfolioMcContract(res, `R11_rand_${i}`);
  }
});

test('Round 12: Histogram accounting exactness across 30 diverse scenarios', () => {
  const rng = createMulberry32(121212);
  const regimes: readonly PortfolioRegimeId[] = ['all_weather', 'bull', 'sideways', 'bear', 'stress'];

  for (let i = 0; i < 30; i++) {
    const paths = pick(rng, [200, 333, 500, 777, 1000] as const);
    const res = runPortfolioMonteCarlo({
      principalUsd: pick(rng, [100, 2_500, 25_000, 250_000, 10_000_000] as const),
      horizonDays: pick(rng, [7, 30, 180, 365, 1095, 1825] as const),
      targetReturnPct: pick(rng, [2, 15, 40, 150, 300] as const),
      monthlyContributionUsd: pick(rng, [0, 50, 500, 10_000] as const),
      regimeFocus: regimes[i % regimes.length]!,
      paths,
      seed: 120_000 + i,
      customWeights: sampleDirichletLikeWeights(rng),
    });

    for (const p of res.portfolios) {
      const bins = p.histogram;
      assert.equal(bins.length, 14, `R12[${i}][${p.id}]: expected 14 bins`);

      let countSum = 0;
      let pctSum = 0;
      let seenProfit = false;
      let seenGoal = false;

      for (let b = 0; b < bins.length; b++) {
        const bin = bins[b]!;
        countSum += bin.count;
        pctSum += bin.pct;

        assert.ok(bin.minUsd <= bin.maxUsd, `R12[${i}][${p.id}].bin[${b}]: minUsd > maxUsd`);
        assert.equal(
          bin.pct,
          round2((bin.count / res.pathsPerPortfolio) * 100),
          `R12[${i}][${p.id}].bin[${b}]: pct formula mismatch`,
        );

        // Contiguous bin edges (tolerance <= 0.01 for round2 boundary)
        if (b > 0) {
          const prev = bins[b - 1]!;
          assert.ok(
            Math.abs(bin.minUsd - prev.maxUsd) <= 0.0101,
            `R12[${i}][${p.id}]: non-contiguous bin edge ${prev.maxUsd} -> ${bin.minUsd}`,
          );
        }

        // Exact meetsGoal & isProfit alignment with midpoint
        const midUsd = (bin.minUsd + bin.maxUsd) / 2;
        const expectedMeetsGoal = midUsd >= res.inputs.targetValueUsd;
        const expectedIsProfit = expectedMeetsGoal || midUsd >= res.inputs.totalContributedUsd;
        assert.equal(
          bin.meetsGoal,
          expectedMeetsGoal,
          `R12[${i}][${p.id}].bin[${b}]: meetsGoal mismatch at midUsd=${midUsd} vs target=${res.inputs.targetValueUsd}`,
        );
        assert.equal(
          bin.isProfit,
          expectedIsProfit,
          `R12[${i}][${p.id}].bin[${b}]: isProfit mismatch at midUsd=${midUsd} vs contributed=${res.inputs.totalContributedUsd}`,
        );
        if (bin.meetsGoal) {
          assert.equal(bin.isProfit, true, `R12[${i}][${p.id}].bin[${b}]: meetsGoal must imply isProfit`);
        }

        // Monotonic flags across sorted ascending bins
        if (seenProfit) {
          assert.equal(bin.isProfit, true, `R12[${i}][${p.id}].bin[${b}]: isProfit flipped back to false`);
        }
        if (seenGoal) {
          assert.equal(bin.meetsGoal, true, `R12[${i}][${p.id}].bin[${b}]: meetsGoal flipped back to false`);
        }
        if (bin.isProfit) seenProfit = true;
        if (bin.meetsGoal) seenGoal = true;
      }

      assert.equal(countSum, res.pathsPerPortfolio, `R12[${i}][${p.id}]: countSum=${countSum} != ${res.pathsPerPortfolio}`);
      assert.ok(Math.abs(pctSum - 100) <= 0.15, `R12[${i}][${p.id}]: pctSum=${pctSum} drifted from 100%`);
    }
  }
});

test('Round 13: Winning Levers Exact Parity Check across 20 varied inputs (delta + impactSummary truthfulness)', () => {
  const scenarios: PortfolioMonteCarloInput[] = [
    { principalUsd: 25_000, horizonDays: 365, targetReturnPct: 25, maxDrawdownTolerancePct: 15, monthlyContributionUsd: 500, riskProfile: 'balanced', regimeFocus: 'all_weather', paths: 500, seed: 1301 },
    { principalUsd: 10_000, horizonDays: 90, targetReturnPct: 30, maxDrawdownTolerancePct: 10, monthlyContributionUsd: 0, riskProfile: 'preserve', regimeFocus: 'all_weather', paths: 500, seed: 1302 },
    { principalUsd: 50_000, horizonDays: 180, targetReturnPct: 40, maxDrawdownTolerancePct: 20, monthlyContributionUsd: 1_000, riskProfile: 'growth', regimeFocus: 'bull', paths: 500, seed: 1303 },
    { principalUsd: 100_000, horizonDays: 730, targetReturnPct: 60, maxDrawdownTolerancePct: 12, monthlyContributionUsd: 2_000, riskProfile: 'aggressive', regimeFocus: 'bear', paths: 500, seed: 1304 },
    { principalUsd: 15_000, horizonDays: 365, targetReturnPct: 20, maxDrawdownTolerancePct: 8, monthlyContributionUsd: 250, riskProfile: 'balanced', regimeFocus: 'stress', paths: 500, seed: 1305 },
    { principalUsd: 250_000, horizonDays: 1095, targetReturnPct: 50, maxDrawdownTolerancePct: 25, monthlyContributionUsd: 0, riskProfile: 'growth', regimeFocus: 'sideways', paths: 500, seed: 1306 },
    { principalUsd: 5_000, horizonDays: 30, targetReturnPct: 10, maxDrawdownTolerancePct: 5, monthlyContributionUsd: 100, riskProfile: 'preserve', regimeFocus: 'stress', paths: 500, seed: 1307 },
    { principalUsd: 75_000, horizonDays: 365, targetReturnPct: 80, maxDrawdownTolerancePct: 35, monthlyContributionUsd: 500, riskProfile: 'aggressive', regimeFocus: 'all_weather', paths: 500, seed: 1308 },
    { principalUsd: 500_000, horizonDays: 1825, targetReturnPct: 10, maxDrawdownTolerancePct: 45, monthlyContributionUsd: 60_000, riskProfile: 'preserve', regimeFocus: 'bull', paths: 500, seed: 1309 }, // hits fallback lever
    { principalUsd: 1_000, horizonDays: 14, targetReturnPct: 15, maxDrawdownTolerancePct: 15, monthlyContributionUsd: 0, riskProfile: 'custom', regimeFocus: 'all_weather', paths: 500, seed: 1310, customWeights: { stable_yield: 50, sol_staking: 50 } },
    { principalUsd: 30_000, horizonDays: 540, targetReturnPct: 35, maxDrawdownTolerancePct: 18, monthlyContributionUsd: 750, riskProfile: 'balanced', regimeFocus: 'sideways', paths: 500, seed: 1311 },
    { principalUsd: 20_000, horizonDays: 365, targetReturnPct: 100, maxDrawdownTolerancePct: 15, monthlyContributionUsd: 300, riskProfile: 'balanced', regimeFocus: 'bull', paths: 500, seed: 1312 },
    { principalUsd: 120_000, horizonDays: 730, targetReturnPct: 45, maxDrawdownTolerancePct: 10, monthlyContributionUsd: 2_500, riskProfile: 'growth', regimeFocus: 'bear', paths: 500, seed: 1313 },
    { principalUsd: 40_000, horizonDays: 365, targetReturnPct: 14, maxDrawdownTolerancePct: 6, monthlyContributionUsd: 0, riskProfile: 'aggressive', regimeFocus: 'stress', paths: 500, seed: 1314 },
    { principalUsd: 60_000, horizonDays: 270, targetReturnPct: 28, maxDrawdownTolerancePct: 20, monthlyContributionUsd: 1_500, riskProfile: 'balanced', regimeFocus: 'all_weather', paths: 500, seed: 1315 },
    { principalUsd: 8_000, horizonDays: 120, targetReturnPct: 22, maxDrawdownTolerancePct: 12, monthlyContributionUsd: 200, riskProfile: 'preserve', regimeFocus: 'sideways', paths: 500, seed: 1316 },
    { principalUsd: 1_000_000, horizonDays: 365, targetReturnPct: 18, maxDrawdownTolerancePct: 10, monthlyContributionUsd: 10_000, riskProfile: 'balanced', regimeFocus: 'bear', paths: 500, seed: 1317 },
    { principalUsd: 35_000, horizonDays: 1095, targetReturnPct: 120, maxDrawdownTolerancePct: 30, monthlyContributionUsd: 1_000, riskProfile: 'aggressive', regimeFocus: 'bull', paths: 500, seed: 1318 },
    { principalUsd: 25_000, horizonDays: 365, targetReturnPct: 50, maxDrawdownTolerancePct: 14, monthlyContributionUsd: 0, riskProfile: 'balanced', regimeFocus: 'all_weather', paths: 500, seed: 1319, customWeights: { stable_yield: 0, sol_staking: 0, jlp_fees: 30, sol_loop: 70 } },
    { principalUsd: 90_000, horizonDays: 1825, targetReturnPct: 12, maxDrawdownTolerancePct: 35, monthlyContributionUsd: 55_000, riskProfile: 'aggressive', regimeFocus: 'stress', paths: 500, seed: 1320 },
  ];

  let totalLeversChecked = 0;
  const parityFailures: string[] = [];

  for (let i = 0; i < scenarios.length; i++) {
    const baseInput = scenarios[i]!;
    const base = runPortfolioMonteCarlo(baseInput);
    assert.ok(base.winningLevers.length >= 1, `R13[${i}]: expected >= 1 winning lever`);

    for (const lever of base.winningLevers) {
      totalLeversChecked++;
      const patched = runPortfolioMonteCarlo({ ...baseInput, ...lever.patch });
      const actualDelta = round1(
        patched.bestRecommendation.goalSuccessProbPct - base.bestRecommendation.goalSuccessProbPct,
      );

      if (Math.abs(actualDelta - lever.deltaGoalSuccessProbPct) > 0.15) {
        parityFailures.push(
          `Scenario[${i}] lever=${lever.id}: reported delta=${lever.deltaGoalSuccessProbPct} vs actual=${actualDelta} ` +
            `(base=${base.bestRecommendation.goalSuccessProbPct}% [${base.bestRecommendation.portfolioId}] -> ` +
            `patched=${patched.bestRecommendation.goalSuccessProbPct}% [${patched.bestRecommendation.portfolioId}])`,
        );
      }

      // Check cited `(to X%)` goal odds inside impactSummary matches patched goalSuccessProbPct
      const toProbMatch = lever.impactSummary.match(/\(to ([0-9]+(?:\.[0-9]+)?)%\)/);
      if (toProbMatch) {
        const citedProb = Number(toProbMatch[1]);
        if (Math.abs(citedProb - patched.bestRecommendation.goalSuccessProbPct) > 0.15) {
          parityFailures.push(
            `Scenario[${i}] lever=${lever.id}: impactSummary cited (to ${citedProb}%) but re-run produced ${patched.bestRecommendation.goalSuccessProbPct}%`,
          );
        }
      }

      // Check cited typical balance `$X,XXX` inside impactSummary matches patched medianEndUsd
      const balMatch = lever.impactSummary.match(/(?:typical (?:ending )?(?:balance|value) (?:of|to) )\$([0-9,]+)/i);
      if (balMatch) {
        const citedUsd = Number(balMatch[1]!.replaceAll(',', ''));
        const actualUsd = Math.round(patched.bestRecommendation.medianEndUsd);
        if (Math.abs(citedUsd - actualUsd) > 2) {
          parityFailures.push(
            `Scenario[${i}] lever=${lever.id}: impactSummary cited $${citedUsd} but re-run medianEndUsd=$${actualUsd}`,
          );
        }
      }

      // Check drawdown safety claim truthfulness (must not claim "Raises comfort-zone success to Z%" if it actually dropped!)
      const ddRaiseMatch = lever.impactSummary.match(/Raises comfort-zone success to ([0-9]+(?:\.[0-9]+)?)%/);
      if (ddRaiseMatch) {
        const citedSafe = Number(ddRaiseMatch[1]);
        const actualSafe = patched.bestRecommendation.safeDrawdownProbPct;
        if (Math.abs(citedSafe - actualSafe) > 0.15) {
          parityFailures.push(
            `Scenario[${i}] lever=${lever.id}: impactSummary cited comfort-zone ${citedSafe}% vs actual ${actualSafe}%`,
          );
        }
        if (actualSafe + 0.15 < base.bestRecommendation.safeDrawdownProbPct) {
          parityFailures.push(
            `Scenario[${i}] lever=${lever.id}: impactSummary falsely claimed "Raises comfort-zone success to ${citedSafe}%" when it actually DROPPED from ${base.bestRecommendation.safeDrawdownProbPct}% to ${actualSafe}% (portfolio switched ${base.bestRecommendation.portfolioId} -> ${patched.bestRecommendation.portfolioId})`,
          );
        }
      }

      const ddLiftMatch = lever.impactSummary.match(/Lifts drawdown safety to ([0-9]+(?:\.[0-9]+)?)%/);
      if (ddLiftMatch) {
        const citedSafe = Number(ddLiftMatch[1]);
        const actualSafe = patched.bestRecommendation.safeDrawdownProbPct;
        if (Math.abs(citedSafe - actualSafe) > 0.15) {
          parityFailures.push(
            `Scenario[${i}] lever=${lever.id}: impactSummary cited drawdown safety ${citedSafe}% vs actual ${actualSafe}%`,
          );
        }
      }
    }
  }

  assert.ok(totalLeversChecked >= 50, `R13: expected >= 50 levers verified, checked ${totalLeversChecked}`);
  assert.equal(
    parityFailures.length,
    0,
    `R13 BUG EXPOSED — Winning levers parity mismatches (${parityFailures.length}/${totalLeversChecked}):\n  ${parityFailures.join('\n  ')}`,
  );
});

test('Round 14: Regime & economic monotonicity across 25 distinct seeds', () => {
  const solExposedIds: readonly PortfolioArchetypeId[] = [
    'sol_staking_shield',
    'balanced_all_weather',
    'jlp_fee_harvester',
    'kelly_growth_loops',
  ];

  for (let i = 0; i < 25; i++) {
    const seed = 140_000 + i * 7919;
    const common = {
      principalUsd: 25_000,
      horizonDays: 365,
      monthlyContributionUsd: 0,
      paths: 1_000,
      seed,
    };

    const bull = runPortfolioMonteCarlo({ ...common, regimeFocus: 'bull' });
    const sideways = runPortfolioMonteCarlo({ ...common, regimeFocus: 'sideways' });
    const bear = runPortfolioMonteCarlo({ ...common, regimeFocus: 'bear' });
    const stress = runPortfolioMonteCarlo({ ...common, regimeFocus: 'stress' });
    const allWeather = runPortfolioMonteCarlo({ ...common, regimeFocus: 'all_weather' });

    // Bull > Sideways > Bear > Stress median ending values for SOL-exposed portfolios
    for (const id of solExposedIds) {
      const mBull = bull.portfolios.find((p) => p.id === id)!.metrics;
      const mSide = sideways.portfolios.find((p) => p.id === id)!.metrics;
      const mBear = bear.portfolios.find((p) => p.id === id)!.metrics;
      const mStress = stress.portfolios.find((p) => p.id === id)!.metrics;

      assert.ok(
        mBull.medianEndUsd > mSide.medianEndUsd &&
          mSide.medianEndUsd > mBear.medianEndUsd &&
          mBear.medianEndUsd > mStress.medianEndUsd,
        `R14[seed=${seed}][${id}]: regime median ordering violated: Bull=${mBull.medianEndUsd}, Sideways=${mSide.medianEndUsd}, Bear=${mBear.medianEndUsd}, Stress=${mStress.medianEndUsd}`,
      );
      assert.ok(
        mStress.p95MaxDrawdownPct > mBull.p95MaxDrawdownPct,
        `R14[seed=${seed}][${id}]: Stress P95 DD (${mStress.p95MaxDrawdownPct}) <= Bull (${mBull.p95MaxDrawdownPct})`,
      );
    }

    // safe_vaults P95 drawdown < kelly_growth_loops across ALL 5 regimes
    for (const [regName, sim] of [
      ['all_weather', allWeather],
      ['bull', bull],
      ['sideways', sideways],
      ['bear', bear],
      ['stress', stress],
    ] as const) {
      const safe = sim.portfolios.find((p) => p.id === 'safe_vaults')!.metrics;
      const kelly = sim.portfolios.find((p) => p.id === 'kelly_growth_loops')!.metrics;
      assert.ok(
        safe.p95MaxDrawdownPct < kelly.p95MaxDrawdownPct,
        `R14[seed=${seed}][${regName}]: safe P95 DD (${safe.p95MaxDrawdownPct}) >= kelly (${kelly.p95MaxDrawdownPct})`,
      );
      assert.ok(
        safe.survivalProbPct >= 99.5,
        `R14[seed=${seed}][${regName}]: safe_vaults survivalProbPct=${safe.survivalProbPct}% < 99.5%`,
      );
    }

    // Positive DCA strictly increases median ending value across all 6 portfolios
    const withDca = runPortfolioMonteCarlo({
      ...common,
      regimeFocus: 'all_weather',
      monthlyContributionUsd: 500,
    });
    for (const baseP of allWeather.portfolios) {
      const dcaP = withDca.portfolios.find((p) => p.id === baseP.id)!;
      assert.ok(
        dcaP.metrics.medianEndUsd > baseP.metrics.medianEndUsd,
        `R14[seed=${seed}][${baseP.id}]: DCA median (${dcaP.metrics.medianEndUsd}) <= no-DCA (${baseP.metrics.medianEndUsd})`,
      );
    }
  }
});

test('Round 15: Statistical convergence (200 vs 1,000 vs 5,000 paths over 20 seeds) & bit-for-bit determinism', () => {
  // Part A: Bit-for-bit determinism across 10 varied configs
  const rng = createMulberry32(151515);
  for (let i = 0; i < 10; i++) {
    const cfg: PortfolioMonteCarloInput = {
      principalUsd: Math.round(randRange(rng, 1_000, 200_000)),
      horizonDays: randInt(rng, 30, 1095),
      targetReturnPct: Math.round(randRange(rng, 10, 80)),
      maxDrawdownTolerancePct: Math.round(randRange(rng, 5, 40)),
      monthlyContributionUsd: Math.round(randRange(rng, 0, 2_000)),
      riskProfile: pick(rng, ['balanced', 'preserve', 'growth', 'aggressive', 'custom'] as const),
      regimeFocus: pick(rng, ['all_weather', 'bull', 'sideways', 'bear', 'stress'] as const),
      paths: 400,
      seed: 150_000 + i * 31,
      customWeights: sampleDirichletLikeWeights(rng),
    };
    const r1 = runPortfolioMonteCarlo(cfg);
    const r2 = runPortfolioMonteCarlo(cfg);
    assert.deepEqual(
      stripVolatileFields(r1),
      stripVolatileFields(r2),
      `R15: non-deterministic output on config #${i}`,
    );
  }

  // Part B: Monte Carlo standard error shrinkage across 20 independent seeds at N=200, 1000, 5000
  const pathLevels = [200, 1_000, 5_000] as const;
  const stdDev = (xs: number[]) => {
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const variance = xs.reduce((acc, x) => acc + (x - mean) ** 2, 0) / (xs.length - 1);
    return Math.sqrt(variance);
  };

  const medianStats = new Map<number, number>();
  const meanStats = new Map<number, number>();
  const goalProbStats = new Map<number, number>();

  for (const nPaths of pathLevels) {
    const medians: number[] = [];
    const means: number[] = [];
    const probs: number[] = [];
    for (let s = 0; s < 20; s++) {
      const res = runPortfolioMonteCarlo({
        principalUsd: 25_000,
        horizonDays: 365,
        targetReturnPct: 25,
        monthlyContributionUsd: 0,
        regimeFocus: 'all_weather',
        paths: nPaths,
        seed: 555_000 + s * 10_007,
      });
      const bal = res.portfolios.find((p) => p.id === 'balanced_all_weather')!;
      medians.push(bal.metrics.medianEndUsd);
      means.push(bal.metrics.meanEndUsd);
      probs.push(bal.metrics.goalSuccessProbPct);
    }
    medianStats.set(nPaths, stdDev(medians));
    meanStats.set(nPaths, stdDev(means));
    goalProbStats.set(nPaths, stdDev(probs));
  }

  assert.ok(
    medianStats.get(5_000)! < medianStats.get(1_000)! &&
      medianStats.get(1_000)! < medianStats.get(200)!,
    `R15: medianEndUsd SE did not shrink monotonically: N=200(${medianStats.get(200)!.toFixed(2)}), N=1000(${medianStats.get(1_000)!.toFixed(2)}), N=5000(${medianStats.get(5_000)!.toFixed(2)})`,
  );
  assert.ok(
    meanStats.get(5_000)! < meanStats.get(1_000)! &&
      meanStats.get(1_000)! < meanStats.get(200)!,
    `R15: meanEndUsd SE did not shrink monotonically: N=200(${meanStats.get(200)!.toFixed(2)}), N=1000(${meanStats.get(1_000)!.toFixed(2)}), N=5000(${meanStats.get(5_000)!.toFixed(2)})`,
  );
  assert.ok(
    goalProbStats.get(5_000)! < goalProbStats.get(1_000)! &&
      goalProbStats.get(1_000)! < goalProbStats.get(200)!,
    `R15: goalSuccessProbPct SE did not shrink monotonically: N=200(${goalProbStats.get(200)!.toFixed(2)}), N=1000(${goalProbStats.get(1_000)!.toFixed(2)}), N=5000(${goalProbStats.get(5_000)!.toFixed(2)})`,
  );
});

// ============================================================================
// ROUNDS 16–20: HTTP CONCURRENCY, LATENCY SLA, SIBLING ENDPOINTS & MEMORY SOAK
// ============================================================================

test('Round 16: Burst concurrency — 20 simultaneous POST requests with zero cross-request state contamination', async () => {
  await withLocalServer(4511, async (baseUrl) => {
    const regimes: readonly PortfolioRegimeId[] = ['all_weather', 'bull', 'sideways', 'bear', 'stress'];
    const profiles: readonly PortfolioRiskProfile[] = ['balanced', 'preserve', 'growth', 'aggressive', 'custom'];

    const configs: PortfolioMonteCarloInput[] = Array.from({ length: 20 }, (_, i) => ({
      principalUsd: 5_000 + i * 7_500,
      horizonDays: 90 + i * 60,
      targetReturnPct: 10 + i * 5,
      maxDrawdownTolerancePct: 6 + (i % 6) * 5,
      monthlyContributionUsd: i * 150,
      regimeFocus: regimes[i % regimes.length]!,
      riskProfile: profiles[i % profiles.length]!,
      paths: 400 + (i % 4) * 150,
      seed: 160_000 + i * 97,
      customWeights: {
        stable_yield: 10 + (i * 7) % 50,
        sol_staking: 15 + (i * 5) % 40,
        jlp_fees: 20 + (i * 3) % 30,
        sol_loop: 5 + (i * 11) % 25,
      },
    }));

    const latencies: number[] = [];
    const results = await Promise.all(
      configs.map(async (cfg, idx) => {
        const t0 = performance.now();
        const resp = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cfg),
        });
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        assert.equal(resp.status, 200, `R16[${idx}]: expected 200 OK, got ${resp.status}`);
        const json = (await resp.json()) as PortfolioMonteCarloResponse;
        return { idx, cfg, json };
      }),
    );

    // Zero cross-request state contamination: every HTTP response must match direct sync engine bit-for-bit!
    for (const { idx, cfg, json } of results) {
      assertFullPortfolioMcContract(json, `R16_burst_${idx}`);
      const expected = runPortfolioMonteCarlo(cfg);
      assert.deepEqual(
        stripVolatileFields(json),
        stripVolatileFields(expected),
        `R16[${idx}]: HTTP response diverged from direct engine (possible cross-request contamination!)`,
      );
    }

    const sortedLat = [...latencies].sort((a, b) => a - b);
    const p95Lat = sortedLat[Math.floor(sortedLat.length * 0.95)]!;
    assert.ok(p95Lat < 5_000, `R16: burst P95 latency ${p95Lat.toFixed(1)}ms exceeded 5000ms SLA`);
  });
});

test('Round 17: GET vs POST exact response parity across 15 parameter combinations', async () => {
  await withLocalServer(4512, async (baseUrl) => {
    const combos: Array<{
      name: string;
      params: PortfolioMonteCarloInput;
      weightEncoding: 'none' | 'json' | 'flat';
    }> = [
      { name: 'defaults', params: { paths: 250, seed: 1701 }, weightEncoding: 'none' },
      { name: 'preserve_stress', params: { principalUsd: 10_000, horizonDays: 180, targetReturnPct: 8, maxDrawdownTolerancePct: 5, monthlyContributionUsd: 0, riskProfile: 'preserve', regimeFocus: 'stress', paths: 250, seed: 1702 }, weightEncoding: 'none' },
      { name: 'aggressive_bull', params: { principalUsd: 100_000, horizonDays: 730, targetReturnPct: 80, maxDrawdownTolerancePct: 35, monthlyContributionUsd: 2_000, riskProfile: 'aggressive', regimeFocus: 'bull', paths: 300, seed: 1703 }, weightEncoding: 'none' },
      { name: 'growth_sideways', params: { principalUsd: 50_000, horizonDays: 365, targetReturnPct: 30, maxDrawdownTolerancePct: 18, monthlyContributionUsd: 500, riskProfile: 'growth', regimeFocus: 'sideways', paths: 250, seed: 1704 }, weightEncoding: 'none' },
      { name: 'balanced_bear', params: { principalUsd: 25_000, horizonDays: 540, targetReturnPct: 20, maxDrawdownTolerancePct: 12, monthlyContributionUsd: 750, riskProfile: 'balanced', regimeFocus: 'bear', paths: 250, seed: 1705 }, weightEncoding: 'none' },
      { name: 'json_weights_1', params: { principalUsd: 40_000, horizonDays: 365, riskProfile: 'custom', regimeFocus: 'all_weather', paths: 250, seed: 1706, customWeights: { stable_yield: 60, sol_staking: 20, jlp_fees: 20, sol_loop: 0 } }, weightEncoding: 'json' },
      { name: 'json_weights_unnorm', params: { principalUsd: 15_000, horizonDays: 90, riskProfile: 'custom', regimeFocus: 'bull', paths: 250, seed: 1707, customWeights: { stable_yield: 1, sol_staking: 2, jlp_fees: 3, sol_loop: 4 } }, weightEncoding: 'json' },
      { name: 'flat_weights_all4', params: { principalUsd: 35_000, horizonDays: 365, riskProfile: 'custom', regimeFocus: 'sideways', paths: 250, seed: 1708, customWeights: { stable_yield: 25, sol_staking: 25, jlp_fees: 25, sol_loop: 25 } }, weightEncoding: 'flat' },
      { name: 'flat_weights_single', params: { principalUsd: 12_000, horizonDays: 120, riskProfile: 'custom', regimeFocus: 'stress', paths: 250, seed: 1709, customWeights: { stable_yield: 0, sol_staking: 0, jlp_fees: 100, sol_loop: 0 } }, weightEncoding: 'flat' },
      { name: 'micro_clamp', params: { principalUsd: 1, horizonDays: 3, targetReturnPct: 0, maxDrawdownTolerancePct: 1, monthlyContributionUsd: -50, paths: 50, seed: 1710 }, weightEncoding: 'none' },
      { name: 'whale_clamp', params: { principalUsd: 500_000_000, horizonDays: 3000, targetReturnPct: 900, maxDrawdownTolerancePct: 95, monthlyContributionUsd: 2_000_000, paths: 250, seed: 1711 }, weightEncoding: 'none' },
      { name: 'zero_seed', params: { principalUsd: 25_000, horizonDays: 365, paths: 250, seed: 0 }, weightEncoding: 'none' },
      { name: 'max_uint32_seed', params: { principalUsd: 25_000, horizonDays: 365, paths: 250, seed: 4_294_967_295 }, weightEncoding: 'none' },
      { name: 'fractional_dca', params: { principalUsd: 1234.56, horizonDays: 45, targetReturnPct: 12.5, maxDrawdownTolerancePct: 11.5, monthlyContributionUsd: 99.99, paths: 250, seed: 1714 }, weightEncoding: 'none' },
      { name: 'json_partial_weights', params: { principalUsd: 80_000, horizonDays: 1095, targetReturnPct: 45, maxDrawdownTolerancePct: 22, monthlyContributionUsd: 1_200, riskProfile: 'custom', regimeFocus: 'all_weather', paths: 250, seed: 1715, customWeights: { stable_yield: 40, jlp_fees: 60 } }, weightEncoding: 'json' },
    ];

    for (const c of combos) {
      const sp = new URLSearchParams();
      if (c.params.principalUsd !== undefined) sp.set('principalUsd', String(c.params.principalUsd));
      if (c.params.horizonDays !== undefined) sp.set('horizonDays', String(c.params.horizonDays));
      if (c.params.targetReturnPct !== undefined) sp.set('targetReturnPct', String(c.params.targetReturnPct));
      if (c.params.maxDrawdownTolerancePct !== undefined) sp.set('maxDrawdownTolerancePct', String(c.params.maxDrawdownTolerancePct));
      if (c.params.monthlyContributionUsd !== undefined) sp.set('monthlyContributionUsd', String(c.params.monthlyContributionUsd));
      if (c.params.riskProfile !== undefined) sp.set('riskProfile', c.params.riskProfile);
      if (c.params.regimeFocus !== undefined) sp.set('regimeFocus', c.params.regimeFocus);
      if (c.params.paths !== undefined) sp.set('paths', String(c.params.paths));
      if (c.params.seed !== undefined) sp.set('seed', String(c.params.seed));
      if (c.params.customWeights) {
        if (c.weightEncoding === 'json') {
          sp.set('customWeights', JSON.stringify(c.params.customWeights));
        } else if (c.weightEncoding === 'flat') {
          for (const [k, v] of Object.entries(c.params.customWeights)) {
            sp.set(k, String(v));
          }
        }
      }

      const [rGet, rPost] = await Promise.all([
        fetch(`${baseUrl}/api/solana/portfolio-monte-carlo?${sp.toString()}`),
        fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(c.params),
        }),
      ]);

      assert.equal(rGet.status, 200, `R17[${c.name}]: GET status ${rGet.status}`);
      assert.equal(rPost.status, 200, `R17[${c.name}]: POST status ${rPost.status}`);

      const jGet = (await rGet.json()) as PortfolioMonteCarloResponse;
      const jPost = (await rPost.json()) as PortfolioMonteCarloResponse;
      assertFullPortfolioMcContract(jGet, `R17_GET_${c.name}`);
      assert.deepEqual(
        stripVolatileFields(jGet),
        stripVolatileFields(jPost),
        `R17[${c.name}]: GET and POST responses diverged!`,
      );
    }
  });
});

test('Round 18: Sibling Solana simulator endpoints contract & validation smoke', async () => {
  await withLocalServer(4513, async (baseUrl) => {
    // 18a. GET /api/solana/yield-strategies (default & includeAll=1) — 100% local deterministic
    const rStrat = await fetch(`${baseUrl}/api/solana/yield-strategies`);
    assert.equal(rStrat.status, 200);
    const stratJson = (await rStrat.json()) as { strategies: Array<{ id: string; label?: string; name?: string }> };
    assert.ok(Array.isArray(stratJson.strategies) && stratJson.strategies.length >= 3, 'R18: yield-strategies empty');

    const rStratAll = await fetch(`${baseUrl}/api/solana/yield-strategies?includeAll=1`);
    assert.equal(rStratAll.status, 200);
    const stratAllJson = (await rStratAll.json()) as { strategies: Array<{ id: string }> };
    assert.ok(stratAllJson.strategies.length >= stratJson.strategies.length);

    // 18b. Strict 400 validation guards across sibling simulator routes
    const rProbBad = await fetch(`${baseUrl}/api/solana/probability-sim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principalUsd: 1, numPaths: 10 }),
    });
    assert.equal(rProbBad.status, 400, `R18: probability-sim bad params expected 400, got ${rProbBad.status}`);

    const rProfitBad = await fetch(`${baseUrl}/api/solana/simulate-profit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principalUsd: 1, horizonDays: 9999 }),
    });
    assert.equal(rProfitBad.status, 400, `R18: simulate-profit bad params expected 400, got ${rProfitBad.status}`);

    const rLoopBad = await fetch(`${baseUrl}/api/solana/sol-loops?principalSol=-1&leverageTier=99x`);
    assert.equal(rLoopBad.status, 400, `R18: sol-loops bad params expected 400, got ${rLoopBad.status}`);

    // 18c. Live smoke calls to probability-sim, simulate-profit, sol-loops, sol-backtest
    // Must either return 200 with valid finite contract OR clean 400/502 if upstream RPC is unreachable (NEVER 500!)
    const rProb = await fetch(`${baseUrl}/api/solana/probability-sim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principalUsd: 10_000, horizonDays: 365, numPaths: 100, seed: 1818 }),
    });
    assert.ok(rProb.status === 200 || rProb.status === 400 || rProb.status === 502, `R18 probability-sim HTTP ${rProb.status}`);
    if (rProb.status === 200) {
      const probJson = (await rProb.json()) as Record<string, unknown>;
      assert.equal(probJson.simVersion, SOLANA_PROBABILITY_SIM_VERSION);
      assert.equal(probJson.protocolFeeBps, 0);
      assert.ok(Array.isArray(probJson.strategies));
      assertAllFinite(probJson, 'R18_probability_sim');
    }

    const rProfit = await fetch(`${baseUrl}/api/solana/simulate-profit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principalUsd: 10_000, horizonDays: 365 }),
    });
    assert.ok(rProfit.status === 200 || rProfit.status === 400 || rProfit.status === 502, `R18 simulate-profit HTTP ${rProfit.status}`);
    if (rProfit.status === 200) {
      const profitJson = (await rProfit.json()) as Record<string, unknown>;
      assert.equal(profitJson.simVersion, SOLANA_PROFIT_SIM_VERSION);
      assert.equal(profitJson.protocolFeeBps, 0);
      assert.equal(profitJson.isProjection, true);
      assertAllFinite(profitJson, 'R18_simulate_profit');
    }

    const rLoops = await fetch(`${baseUrl}/api/solana/sol-loops?principalSol=100&leverageTier=5.5x&paths=100&horizonDays=90`);
    assert.ok(rLoops.status === 200 || rLoops.status === 502, `R18 sol-loops HTTP ${rLoops.status}`);
    if (rLoops.status === 200) {
      const loopsJson = (await rLoops.json()) as Record<string, unknown>;
      assert.ok(Array.isArray(loopsJson.allStrategies));
      assert.ok(Array.isArray(loopsJson.availableLeverageTiers));
      assertAllFinite(loopsJson, 'R18_sol_loops');
    }

    const rBacktest = await fetch(`${baseUrl}/api/solana/sol-backtest`);
    assert.ok(rBacktest.status === 200 || rBacktest.status === 502, `R18 sol-backtest HTTP ${rBacktest.status}`);
    if (rBacktest.status === 200) {
      const btJson = (await rBacktest.json()) as Record<string, unknown>;
      assert.ok(typeof btJson === 'object' && btJson !== null);
      assertAllFinite(btJson, 'R18_sol_backtest');
    }
  });
});

test('Round 19: Stress payload (1MB junk JSON) & paths clamping (1, 199, 5001, 9999999)', async () => {
  await withLocalServer(4514, async (baseUrl) => {
    const endpoint = `${baseUrl}/api/solana/portfolio-monte-carlo`;

    // Path clamping tests on BOTH POST and GET
    const pathTests: Array<{ raw: number; expected: number }> = [
      { raw: 1, expected: MIN_PORTFOLIO_MC_PATHS },
      { raw: 199, expected: MIN_PORTFOLIO_MC_PATHS },
      { raw: 5001, expected: MAX_PORTFOLIO_MC_PATHS },
      { raw: 9_999_999, expected: MAX_PORTFOLIO_MC_PATHS },
    ];

    for (const pt of pathTests) {
      const t0 = performance.now();
      const rPost = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: pt.raw, seed: 1919 }),
      });
      const elapsed = performance.now() - t0;
      assert.equal(rPost.status, 200, `R19 POST paths=${pt.raw} gave ${rPost.status}`);
      assert.ok(elapsed < 5_000, `R19 POST paths=${pt.raw} took ${elapsed}ms (hung/unclamped?)`);
      const jPost = (await rPost.json()) as PortfolioMonteCarloResponse;
      assert.equal(jPost.pathsPerPortfolio, pt.expected, `R19 POST paths=${pt.raw} not clamped to ${pt.expected}`);
      assertFullPortfolioMcContract(jPost, `R19_POST_paths_${pt.raw}`);

      const rGet = await fetch(`${endpoint}?paths=${pt.raw}&seed=1919`);
      assert.equal(rGet.status, 200, `R19 GET paths=${pt.raw} gave ${rGet.status}`);
      const jGet = (await rGet.json()) as PortfolioMonteCarloResponse;
      assert.equal(jGet.pathsPerPortfolio, pt.expected, `R19 GET paths=${pt.raw} not clamped to ${pt.expected}`);
    }

    // 1MB junk JSON payload -> MUST return 413 Payload Too Large (never OOM/crash!)
    // Use node:http so we cleanly capture the early 413 + Connection: close response
    // even if the server terminates the socket before the client finishes streaming 1MB.
    const oneMbPayload = JSON.stringify({ principalUsd: 10_000, junk: 'X'.repeat(1_048_576) });
    const hugeStatus = await new Promise<number>((resolve, reject) => {
      const u = new URL(endpoint);
      let settled = false;
      const done = (status: number) => {
        if (!settled) {
          settled = true;
          resolve(status);
        }
      };
      const req = http.request(
        {
          hostname: u.hostname,
          port: Number(u.port),
          path: u.pathname,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(oneMbPayload),
          },
        },
        (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        },
      );
      req.on('error', (err: NodeJS.ErrnoException) => {
        // Server intentionally sends 413 + Connection: close before reading 1MB; wait briefly for response
        if (err.code === 'EPIPE' || err.code === 'ECONNRESET') return;
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      req.end(oneMbPayload);
    });
    assert.equal(hugeStatus, 413, `R19: 1MB payload expected 413, got ${hugeStatus}`);

    // Verify server immediately stays healthy after 413 rejection
    const rAfter = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principalUsd: 25_000, paths: 200, seed: 1920 }),
    });
    assert.equal(rAfter.status, 200, `R19: server unhealthy after 1MB rejection (${rAfter.status})`);
  });
});

test('Round 20: Memory & latency soak — 50 sequential 1,000–5,000 path simulations stay bounded', () => {
  const pathSchedule = Array.from({ length: 50 }, (_, i) => (i % 5 === 4 ? 5_000 : 1_000 + (i % 4) * 500));
  const regimes: readonly PortfolioRegimeId[] = ['all_weather', 'bull', 'sideways', 'bear', 'stress'];

  // Warmup
  runPortfolioMonteCarlo({ paths: 1_000, seed: 20_000 });
  const startHeapMb = process.memoryUsage().heapUsed / (1024 * 1024);

  const timings1000: number[] = [];
  const timings5000: number[] = [];
  let peakHeapMb = startHeapMb;

  for (let i = 0; i < 50; i++) {
    const paths = pathSchedule[i]!;
    const res = runPortfolioMonteCarlo({
      principalUsd: 25_000 + i * 1_000,
      horizonDays: 365,
      monthlyContributionUsd: 500,
      regimeFocus: regimes[i % regimes.length]!,
      paths,
      seed: 200_000 + i,
    });
    assert.equal(res.pathsPerPortfolio, paths);
    assert.ok(Number.isFinite(res.bestRecommendation.medianEndUsd));

    if (paths === 1_000) timings1000.push(res.computeMs);
    if (paths === 5_000) timings5000.push(res.computeMs);

    const heapMb = process.memoryUsage().heapUsed / (1024 * 1024);
    if (heapMb > peakHeapMb) peakHeapMb = heapMb;
  }

  const endHeapMb = process.memoryUsage().heapUsed / (1024 * 1024);
  const heapGrowthMb = endHeapMb - startHeapMb;
  assert.ok(
    heapGrowthMb < 120,
    `R20: unbounded heap growth detected: start=${startHeapMb.toFixed(1)}MB end=${endHeapMb.toFixed(1)}MB delta=${heapGrowthMb.toFixed(1)}MB (peak=${peakHeapMb.toFixed(1)}MB)`,
  );

  // Latency stability: last half of 1,000-path runs should not degrade severely vs first half
  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const max1000 = Math.max(...timings1000);
  const max5000 = Math.max(...timings5000);
  assert.ok(max1000 < 500, `R20: 1,000-path computeMs spike ${max1000}ms >= 500ms`);
  assert.ok(max5000 < 1_500, `R20: 5,000-path computeMs spike ${max5000}ms >= 1500ms`);

  const firstHalfAvg = avg(timings1000.slice(0, Math.floor(timings1000.length / 2)));
  const secondHalfAvg = avg(timings1000.slice(Math.floor(timings1000.length / 2)));
  assert.ok(
    secondHalfAvg < Math.max(firstHalfAvg * 2.5, firstHalfAvg + 40),
    `R20: latency drift detected: firstHalfAvg=${firstHalfAvg.toFixed(1)}ms vs secondHalfAvg=${secondHalfAvg.toFixed(1)}ms`,
  );
});

// ============================================================================
// ROUNDS 21–24: FULL TEST SUITE REPEATABILITY, FLAKE HUNT & TYPECHECK
// (Set RUN_META_ROUNDS=1 to execute nested subprocess suite checks; guarded
//  against infinite recursion when invoked inside `npm test`.)
// ============================================================================

function runSubprocessMonteCarlo1000(roundLabel: string): void {
  const out = execFileSync(
    'npx',
    ['tsx', '--test', 'tests/monte-carlo-1000-unit.test.ts'],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, REQUIRE_PORTFOLIO_MC: '1' },
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    },
  );
  const match = out.match(/\[MONTE-CARLO-1000\] Verified trials: total=(\d+)/);
  assert.ok(match, `${roundLabel}: missing [MONTE-CARLO-1000] summary line in output`);
  const verifiedTrials = Number(match[1]);
  assert.ok(
    verifiedTrials >= 1020,
    `${roundLabel}: expected >= 1,020 verified trials, got ${verifiedTrials}`,
  );
  assert.ok(out.includes('# fail 0'), `${roundLabel}: non-zero failures reported`);
}

function runFastDeterminismSweep(sweepIdx: number): void {
  const baseline = runPortfolioMonteCarlo({
    principalUsd: 25_000,
    horizonDays: 365,
    targetReturnPct: 25,
    maxDrawdownTolerancePct: 15,
    monthlyContributionUsd: 500,
    paths: 600,
    seed: 21_000 + sweepIdx,
  });
  const repeat = runPortfolioMonteCarlo({
    principalUsd: 25_000,
    horizonDays: 365,
    targetReturnPct: 25,
    maxDrawdownTolerancePct: 15,
    monthlyContributionUsd: 500,
    paths: 600,
    seed: 21_000 + sweepIdx,
  });
  assertFullPortfolioMcContract(baseline, `R${20 + sweepIdx}_sweep`);
  assert.deepEqual(stripVolatileFields(baseline), stripVolatileFields(repeat));
}

test('Round 21: Repeatability & flake hunt run #1 (monte-carlo-1000-unit >= 1,020 trials)', () => {
  if (process.env.RUN_META_ROUNDS === '1') {
    runSubprocessMonteCarlo1000('R21');
  } else {
    runFastDeterminismSweep(1);
  }
});

test('Round 22: Repeatability & flake hunt run #2 (monte-carlo-1000-unit >= 1,020 trials)', () => {
  if (process.env.RUN_META_ROUNDS === '1') {
    runSubprocessMonteCarlo1000('R22');
  } else {
    runFastDeterminismSweep(2);
  }
});

test('Round 23: Repeatability & flake hunt run #3 (monte-carlo-1000-unit >= 1,020 trials)', () => {
  if (process.env.RUN_META_ROUNDS === '1') {
    runSubprocessMonteCarlo1000('R23');
  } else {
    runFastDeterminismSweep(3);
  }
});

test('Round 24: Typecheck & full existing test suite (377+ tests) cleanly without recursion', () => {
  if (process.env.RUN_META_ROUNDS === '1') {
    execFileSync('npm', ['run', 'typecheck'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });
    const testFiles = fs
      .readdirSync(path.join(REPO_ROOT, 'tests'))
      .filter((f) => f.endsWith('.test.ts') && f !== 'rounds-quant-25.test.ts')
      .map((f) => path.join('tests', f));
    const out = execFileSync('npx', ['tsx', '--test', ...testFiles], {
      cwd: REPO_ROOT,
      env: { ...process.env, REQUIRE_PORTFOLIO_MC: '1' },
      encoding: 'utf8',
      maxBuffer: 25 * 1024 * 1024,
    });
    const passMatch = out.match(/# pass (\d+)/);
    const failMatch = out.match(/# fail (\d+)/);
    assert.ok(passMatch && failMatch, 'R24: could not parse test summary counts');
    assert.equal(Number(failMatch[1]), 0, `R24: expected 0 failures, got ${failMatch[1]}`);
    assert.ok(Number(passMatch[1]) >= 377, `R24: expected >= 377 passing tests, got ${passMatch[1]}`);
  } else {
    // Non-recursive lightweight invariant when executed as part of `npm test`
    assert.equal(PORTFOLIO_MONTE_CARLO_VERSION, 'turgalium-portfolio-mc-v1');
    assert.equal(SOLANA_PROFIT_SIM_VERSION, 'turgalium-profit-simulator-v1');
    assert.equal(SOLANA_PROBABILITY_SIM_VERSION, 'turgalium-probability-simulator-v2-garch-t5');
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'tests', 'monte-carlo-1000-unit.test.ts')));
  }
});

// ============================================================================
// ROUND 25: ADVERSARIAL EDGE-CASE REGRESSION ON SIBLING QUANT ENGINES
// ============================================================================

test('Round 25: Adversarial edge cases on sol-loop, jlp-loop, profit-simulator & probability-simulator', () => {
  const bugsFound: string[] = [];

  // -------------------------------------------------------------------------
  // 25A. sol-loop-strategies.ts
  // -------------------------------------------------------------------------
  // 1) computeKinkedBorrowApyPct with extreme / zero / negative / NaN / kink=0 inputs
  const kinkCases: Array<{ name: string; args: [number, number, number, number] }> = [
    { name: 'zero_base_rate', args: [85, 80, 0, 90] },
    { name: 'extreme_util_99.5', args: [99.5, 85, 6, 90] },
    { name: 'high_base_above_kink', args: [95, 94, 25, 90] },
    { name: 'low_util_0', args: [0, 80, 5, 90] },
    { name: 'negative_base_rate', args: [92, 80, -10, 90] },
    { name: 'nan_base_rate', args: [85, 80, Number.NaN, 90] },
    { name: 'kink_zero', args: [50, 80, 5, 0] },
  ];
  for (const kc of kinkCases) {
    const val = computeKinkedBorrowApyPct(...kc.args);
    if (!Number.isFinite(val) || val < 0) {
      bugsFound.push(`sol-loop computeKinkedBorrowApyPct(${kc.name}): returned non-finite/negative ${val}`);
    }
  }

  // Monotonicity of kinked borrow curve across utilization [10..99.5]
  let prevBorrow = -1;
  for (const u of [10, 40, 70, 89, 90, 92, 95, 99.5]) {
    const b = computeKinkedBorrowApyPct(u, 85, 5.0, 90);
    assert.ok(Number.isFinite(b) && b >= prevBorrow, `R25 kinked curve non-monotonic at u=${u}: ${b} < ${prevBorrow}`);
    prevBorrow = b;
  }

  // 2) evaluateAndCondenseSolLoopStrategies under extreme borrow crunch & zero staking rates
  for (const tier of SOL_LOOP_LEVERAGE_TIERS.map((t) => t.id) as SolLoopLeverageTier[]) {
    const extremeMarket = sampleSolLoopMarketFixture({
      marginfiBorrowApyPct: 45,
      marginfiUtilPct: 98,
      kaminoBorrowApyPct: 40,
      kaminoUtilPct: 97,
      jitoStakingApyPct: 0,
      jitoRoundTripLossBps: 250,
    });
    const res = evaluateAndCondenseSolLoopStrategies(extremeMarket, {
      principalSol: 0.001, // clamps to 1
      leverageTier: tier,
      paths: 100,
      horizonDays: 30,
      seed: 2501,
    });
    assertAllFinite(res, `R25_solLoop_extreme_${tier}`);
    assert.ok(res.allStrategies.length >= 4);
  }

  // 3) auditSolLstLoopPosition under severe depeg shock (insolvent / underwater position!)
  const underwaterAudit = auditSolLstLoopPosition({
    lstSymbol: 'JitoSOL',
    lstAmount: 100,
    solDebtAmount: 120,
    oracleSolPerLst: 1.28, // oracleCollat = 128 SOL -> oracleNet = +8 SOL
    executableSolPerLst: 1.05, // severe 18% depeg -> execCollat = 105 SOL < 120 debt -> INSOLVENT (-15 SOL)!
    lstStakingApyPct: 6.0,
    solBorrowApyPct: 12.0,
  });
  assertAllFinite(underwaterAudit, 'R25_underwater_audit');
  assert.ok(underwaterAudit.executableNetSol < 0, 'R25: fixture should be insolvent');
  if (!underwaterAudit.isBleedingSol && !/insolvent|underwater|negative|liquidat/i.test(underwaterAudit.verdict)) {
    bugsFound.push(
      `sol-loop auditSolLstLoopPosition underwater depeg (executableNetSol=${underwaterAudit.executableNetSol} SOL): ` +
        `returned isBleedingSol=${underwaterAudit.isBleedingSol}, netSolCarryApyPct=${underwaterAudit.netSolCarryApyPct}%, ` +
        `verdict="${underwaterAudit.verdict}" (silently masks insolvency as minor underperformance!)`,
    );
  }

  // -------------------------------------------------------------------------
  // 25B. jlp-loop-strategies.ts
  // -------------------------------------------------------------------------
  // 1) computeCrashToLiquidationPct boundary & extreme leverage inputs
  assert.equal(computeCrashToLiquidationPct(1.0, 0.85), null);
  assert.equal(computeCrashToLiquidationPct(1.01, 0.85), null);
  assert.equal(computeCrashToLiquidationPct(2.0, 0), null);
  assert.equal(computeCrashToLiquidationPct(2.0, 1.0), null);
  const crash2x = computeCrashToLiquidationPct(2.0, 0.85)!;
  const crash4x = computeCrashToLiquidationPct(4.0, 0.85)!;
  assert.ok(crash2x > crash4x && crash4x > 0, `R25: higher leverage must reduce crash buffer (${crash2x} vs ${crash4x})`);
  // Extreme over-leveraged (10x @ 85% maint LTV -> already breached -> 0%)
  assert.equal(computeCrashToLiquidationPct(10, 0.85), 0);

  // Non-finite leverage inputs (NaN / Infinity) must return null (NEVER NaN!)
  for (const badLev of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const c = computeCrashToLiquidationPct(badLev, 0.85);
    if (c !== null && !Number.isFinite(c)) {
      bugsFound.push(`jlp-loop computeCrashToLiquidationPct(${String(badLev)}, 0.85): returned NaN instead of null`);
    }
  }

  // 2) evaluateAndCondenseJlpStrategies under zero fee / extreme borrow / massive slippage
  const extremeJlp = sampleJlpMarketFixture({
    jlpLiveApyPct: 0,
    kaminoUsdcBorrowApyPct: 60,
    kaminoUtilPct: 99,
    marginfiUsdcBorrowApyPct: 75,
    marginfiUtilPct: 99,
    roundTripLossBps: 500,
  });
  const jlpRes = evaluateAndCondenseJlpStrategies(extremeJlp, {
    principalUsd: 1, // clamps to 100
    paths: 100,
    horizonDays: 30,
    seed: 2502,
  });
  assertAllFinite(jlpRes, 'R25_jlp_extreme');
  assert.ok(jlpRes.allStrategies.length >= 4);

  // -------------------------------------------------------------------------
  // 25C. profit-simulator.ts
  // -------------------------------------------------------------------------
  const profitEdgeCases = [
    { name: 'zero_apy', principalUsd: 10_000, apyPct: 0, aprPct: 0, feeBps: 0, slippageBps: 0 },
    { name: 'negative_apy', principalUsd: 10_000, apyPct: -50, aprPct: -50, feeBps: 0, slippageBps: 10 },
    { name: 'extreme_10000_apy', principalUsd: 10_000, apyPct: 10_000, aprPct: 10_000, feeBps: 0, slippageBps: 10 },
    { name: 'nan_principal_and_apy', principalUsd: Number.NaN, apyPct: Number.NaN, aprPct: Number.NaN, feeBps: Number.NaN, slippageBps: Number.NaN },
    { name: 'max_fee_5000bps_and_500bps_slippage', principalUsd: 100_000_000, apyPct: 25, aprPct: 22, feeBps: 9_999, slippageBps: 5_000 },
  ];
  for (const pc of profitEdgeCases) {
    const res = simulateProfitForRate({
      principalUsd: pc.principalUsd,
      selectedHorizonDays: 365,
      entrySlippageBps: pc.slippageBps,
      vault: {
        id: `edge-${pc.name}`,
        name: pc.name,
        provider: 'turgalium',
        symbol: 'USDC',
        receiptSymbol: 'tgUSDC',
        aprPct: pc.aprPct,
        apyPct: pc.apyPct,
        compoundingModel: 'daily',
        performanceFeeBps: pc.feeBps,
        oneClickExecutable: true,
      },
      topStableApyPct: pc.apyPct,
      topSolLstApyPct: pc.apyPct,
      jlpApyPct: pc.apyPct,
    });
    assertAllFinite(res, `R25_profit_${pc.name}`);
    assert.equal(res.protocolFeeBps, 0);
    assert.ok(res.selectedVault.apyPct <= 250, `R25_profit_${pc.name}: APY exceeded 250% cap (${res.selectedVault.apyPct})`);
    assert.ok(res.selectedProjection.netProfitUsd >= 0, `R25_profit_${pc.name}: negative netProfitUsd`);
  }

  // -------------------------------------------------------------------------
  // 25D. probability-simulator.ts
  // -------------------------------------------------------------------------
  // Empty vault array
  const probEmpty = runProbabilitySimulation({
    vaults: [],
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 100,
    seed: 2503,
  });
  assertAllFinite(probEmpty, 'R25_prob_empty');
  assert.equal(probEmpty.strategies.length, 0);
  assert.equal(probEmpty.highestProbabilityStrategy, null);

  // Extreme rates (0%, negative, 9999% capped at MAX_SIM_APY_PCT, NaN, 100% fees, zero TVL)
  const extremeVaults: ProbabilityVaultInput[] = [
    {
      id: 'zero-vault',
      provider: 'turgalium',
      name: 'Zero Rate Stable',
      symbol: 'USDC',
      receiptSymbol: 'tgZERO',
      assetSymbol: 'USDC',
      aprPct: 0,
      apyPct: 0,
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'low',
      ilRisk: false,
      tvlUsd: 0,
    },
    {
      id: 'neg-vault',
      provider: 'kamino_vault',
      name: 'Negative Rate Vault',
      symbol: 'USDC',
      receiptSymbol: 'kNEG',
      assetSymbol: 'USDC',
      aprPct: -20,
      apyPct: -20,
      performanceFeeBps: 10_000,
      managementFeeBps: 10_000,
      riskTier: 'elevated',
      ilRisk: true,
      tvlUsd: -500,
    },
    {
      id: 'moon-vault',
      provider: 'raydium_clmm',
      name: 'Hyper APY LP',
      symbol: 'SOL-USDC',
      receiptSymbol: 'LP-MOON',
      assetSymbol: 'SOL-USDC',
      aprPct: 99_999,
      apyPct: 99_999,
      rewardAprPct: 99_999,
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'elevated',
      ilRisk: true,
      tvlUsd: Number.POSITIVE_INFINITY,
    },
    {
      id: 'nan-vault',
      provider: 'jupiter_earn',
      name: 'NaN Rate Vault',
      symbol: 'JLP',
      receiptSymbol: 'nanJLP',
      assetSymbol: 'USDC',
      aprPct: Number.NaN,
      apyPct: Number.POSITIVE_INFINITY,
      performanceFeeBps: Number.NaN,
      managementFeeBps: Number.POSITIVE_INFINITY,
      riskTier: 'moderate',
      ilRisk: false,
      tvlUsd: Number.NaN,
    },
  ];
  const probExtreme = runProbabilitySimulation({
    vaults: extremeVaults,
    principalUsd: Number.NaN,
    horizonDays: -5,
    numPaths: 1, // clamps to MIN_PROB_SIM_PATHS
    seed: Number.NaN,
    entrySlippageBps: 9_999,
  });
  assertAllFinite(probExtreme, 'R25_prob_extreme');
  assert.equal(probExtreme.strategies.length, extremeVaults.length);
  for (const s of probExtreme.strategies) {
    assert.ok(s.liveApyPct >= 0 && s.liveApyPct <= MAX_SIM_APY_PCT, `R25_prob[${s.id}]: liveApyPct=${s.liveApyPct}`);
    assert.ok(
      s.p05ProfitUsd <= s.p25ProfitUsd &&
        s.p25ProfitUsd <= s.p50MedianProfitUsd &&
        s.p50MedianProfitUsd <= s.p75ProfitUsd &&
        s.p75ProfitUsd <= s.p95ProfitUsd,
      `R25_prob[${s.id}]: non-monotonic profit quantiles`,
    );
    assert.ok(s.probPositiveProfitPct >= 0 && s.probPositiveProfitPct <= 100);
  }

  assert.equal(
    bugsFound.length,
    0,
    `R25 BUGS EXPOSED in sibling quant modules (${bugsFound.length}):\n  ${bugsFound.join('\n  ')}`,
  );
});
