import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createTurgaliumServer } from '../src/server/app.js';
import {
  DEFAULT_PORTFOLIO_MC_PATHS,
  DEFAULT_PORTFOLIO_MC_PRINCIPAL_USD,
  DEFAULT_PORTFOLIO_MC_SEED,
  MAX_PORTFOLIO_MC_PATHS,
  MIN_PORTFOLIO_MC_PATHS,
  normalizeCustomWeights,
  PORTFOLIO_MONTE_CARLO_VERSION,
  PORTFOLIO_REGIMES,
  runLivePortfolioMonteCarlo,
  runPortfolioMonteCarlo,
  type PortfolioMonteCarloResponse,
  type PortfolioRegimeId,
} from '../src/solana/portfolio-monte-carlo.js';

function assertNoNaNOrInfinity(value: unknown, path = 'root'): void {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `Non-finite number at ${path}: ${String(value)}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoNaNOrInfinity(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertNoNaNOrInfinity(v, `${path}.${k}`);
    }
  }
}

function assertValidResponseContract(res: PortfolioMonteCarloResponse): void {
  assert.equal(res.ok, true);
  assert.equal(res.version, PORTFOLIO_MONTE_CARLO_VERSION);
  assert.ok(typeof res.generatedAt === 'string' && !Number.isNaN(Date.parse(res.generatedAt)));
  assert.ok(Number.isInteger(res.seed) && res.seed >= 0);
  assert.ok(
    res.pathsPerPortfolio >= MIN_PORTFOLIO_MC_PATHS &&
      res.pathsPerPortfolio <= MAX_PORTFOLIO_MC_PATHS
  );
  assert.ok(res.totalSimulatedPaths >= res.pathsPerPortfolio * res.portfolios.length);
  assert.ok(res.computeMs >= 0 && res.computeMs < 10_000);
  assertNoNaNOrInfinity(res);

  // Inputs coherence
  assert.ok(res.inputs.principalUsd >= 100);
  assert.ok(res.inputs.totalContributedUsd >= res.inputs.principalUsd);
  assert.ok(res.inputs.targetValueUsd > res.inputs.totalContributedUsd);

  // Regimes metadata
  assert.equal(res.regimes.length, 5);
  const expectedRegimeIds = new Set(PORTFOLIO_REGIMES.map((r) => r.id));
  for (const r of res.regimes) {
    assert.ok(expectedRegimeIds.has(r.id));
    assert.ok(r.label.length > 0);
    assert.ok(r.shortDescription.length > 0);
  }

  // Portfolios
  assert.equal(res.portfolios.length, 6);
  const recommended = res.portfolios.filter((p) => p.isRecommended);
  assert.equal(recommended.length, 1, 'Exactly one portfolio must be recommended');
  const winner = recommended[0]!;

  assert.equal(res.bestRecommendation.portfolioId, winner.id);
  assert.equal(res.bestRecommendation.portfolioName, winner.name);
  assert.equal(res.bestRecommendation.successScore, winner.metrics.successScore);
  assert.equal(res.bestRecommendation.goalSuccessProbPct, winner.metrics.goalSuccessProbPct);
  assert.equal(res.bestRecommendation.medianEndUsd, winner.metrics.medianEndUsd);
  assert.equal(res.bestRecommendation.conservativeEndUsd, winner.metrics.p10EndUsd);
  assert.equal(res.bestRecommendation.optimisticEndUsd, winner.metrics.p90EndUsd);
  assert.ok(res.bestRecommendation.whyItWins.length >= 2);
  assert.ok(res.bestRecommendation.headline.length > 10);
  assert.ok(res.bestRecommendation.mainRisk.length > 10);

  for (const p of res.portfolios) {
    assert.ok(
      winner.metrics.successScore >= p.metrics.successScore,
      `Recommended portfolio ${winner.id} (${winner.metrics.successScore}) must have top successScore over ${p.id} (${p.metrics.successScore})`
    );

    // Allocations sum to 100%
    const weightSum = p.allocations.reduce((s, a) => s + a.weightPct, 0);
    assert.ok(
      Math.abs(weightSum - 100) <= 0.11,
      `Allocations for ${p.id} sum to ${weightSum}, expected 100`
    );

    // Probabilities in [0, 100]
    const m = p.metrics;
    for (const prob of [
      m.successScore,
      m.goalSuccessProbPct,
      m.profitProbPct,
      m.safeDrawdownProbPct,
      m.survivalProbPct,
      m.expectedMaxDrawdownPct,
      m.p95MaxDrawdownPct,
    ]) {
      assert.ok(prob >= 0 && prob <= 100, `Out-of-range metric ${prob} on ${p.id}`);
    }
    assert.ok(m.goalSuccessProbPct <= m.profitProbPct);
    assert.ok(m.expectedMaxDrawdownPct <= m.p95MaxDrawdownPct);

    // Monotonic quantiles
    assert.equal(m.medianEndUsd, m.p50EndUsd);
    assert.ok(m.p05EndUsd <= m.p10EndUsd);
    assert.ok(m.p10EndUsd <= m.p25EndUsd);
    assert.ok(m.p25EndUsd <= m.p50EndUsd);
    assert.ok(m.p50EndUsd <= m.p75EndUsd);
    assert.ok(m.p75EndUsd <= m.p90EndUsd);
    assert.ok(m.p90EndUsd <= m.p95EndUsd);

    // Fan chart invariants
    assert.ok(p.fanChart.length >= 2);
    const first = p.fanChart[0]!;
    assert.equal(first.day, 0);
    assert.equal(first.contributedUsd, res.inputs.principalUsd);
    assert.equal(first.p10, res.inputs.principalUsd);
    assert.equal(first.p50, res.inputs.principalUsd);
    assert.equal(first.p90, res.inputs.principalUsd);

    const last = p.fanChart[p.fanChart.length - 1]!;
    assert.equal(last.day, res.inputs.horizonDays);
    assert.equal(last.contributedUsd, res.inputs.totalContributedUsd);
    assert.equal(last.p10, m.p10EndUsd);
    assert.equal(last.p50, m.p50EndUsd);
    assert.equal(last.p90, m.p90EndUsd);

    for (let i = 0; i < p.fanChart.length; i++) {
      const pt = p.fanChart[i]!;
      assert.ok(pt.p10 <= pt.p25 && pt.p25 <= pt.p50 && pt.p50 <= pt.p75 && pt.p75 <= pt.p90);
      if (i > 0) {
        const prev = p.fanChart[i - 1]!;
        assert.ok(pt.day > prev.day);
        assert.ok(pt.contributedUsd >= prev.contributedUsd);
      }
    }

    // Histogram invariants
    assert.ok(p.histogram.length >= 10);
    const totalCount = p.histogram.reduce((s, b) => s + b.count, 0);
    const totalPct = p.histogram.reduce((s, b) => s + b.pct, 0);
    assert.equal(totalCount, res.pathsPerPortfolio);
    assert.ok(Math.abs(totalPct - 100) <= 0.25, `Histogram pct sum ${totalPct} != 100`);
    for (const bin of p.histogram) {
      assert.ok(bin.minUsd <= bin.maxUsd);
      assert.ok(bin.count >= 0 && bin.pct >= 0 && bin.pct <= 100);
      if (bin.meetsGoal) assert.equal(bin.isProfit, true);
    }

    // Scenario breakdown covers all 5 regimes
    assert.equal(p.scenarioBreakdown.length, 5);
    const focusedRow = p.scenarioBreakdown.find((r) => r.regimeId === res.inputs.regimeFocus);
    assert.ok(focusedRow, 'scenarioBreakdown must include focused regime');
    assert.equal(focusedRow.goalSuccessProbPct, m.goalSuccessProbPct);
    assert.equal(focusedRow.medianEndUsd, m.medianEndUsd);
  }

  // Best scenario by goal & winning levers
  assert.equal(res.bestScenarioByGoal.length, 4);
  for (const g of res.bestScenarioByGoal) {
    assert.ok(g.winRatePct >= 0 && g.winRatePct <= 100);
    assert.ok(g.medianEndUsd > 0);
    assert.ok(g.goalLabel.length > 0 && g.summary.length > 0);
  }
  assert.ok(res.winningLevers.length >= 1);
  for (const l of res.winningLevers) {
    assert.ok(l.id.length > 0 && l.title.length > 0 && l.impactSummary.length > 0);
    assert.ok(Number.isFinite(l.deltaGoalSuccessProbPct));
    assert.ok(l.patch && typeof l.patch === 'object');
  }
}

test('default Portfolio Monte Carlo run satisfies full contract and performance budget', () => {
  const res = runPortfolioMonteCarlo();
  assertValidResponseContract(res);
  assert.equal(res.inputs.principalUsd, DEFAULT_PORTFOLIO_MC_PRINCIPAL_USD);
  assert.equal(res.pathsPerPortfolio, DEFAULT_PORTFOLIO_MC_PATHS);
  assert.equal(res.seed, DEFAULT_PORTFOLIO_MC_SEED);
  assert.equal(res.dataSource, 'calibrated_baseline');
  assert.ok(
    res.computeMs < 250,
    `Expected default 1000-path run under 250ms, got ${res.computeMs}ms`
  );
});

test('seeded runs are bit-for-bit deterministic and different seeds diverge', () => {
  const input = {
    principalUsd: 40_000,
    horizonDays: 365,
    targetReturnPct: 28,
    maxDrawdownTolerancePct: 16,
    monthlyContributionUsd: 750,
    riskProfile: 'balanced' as const,
    regimeFocus: 'all_weather' as const,
    paths: 600,
    seed: 133742,
    customWeights: { stable_yield: 20, sol_staking: 30, jlp_fees: 40, sol_loop: 10 },
  };
  const a = runPortfolioMonteCarlo(input);
  const b = runPortfolioMonteCarlo(input);
  const c = runPortfolioMonteCarlo({ ...input, seed: 999999 });

  assert.deepEqual(a.bestRecommendation, b.bestRecommendation);
  assert.deepEqual(a.portfolios, b.portfolios);
  assert.deepEqual(a.winningLevers, b.winningLevers);
  assert.deepEqual(a.bestScenarioByGoal, b.bestScenarioByGoal);

  const aBal = a.portfolios.find((p) => p.id === 'balanced_all_weather')!;
  const cBal = c.portfolios.find((p) => p.id === 'balanced_all_weather')!;
  assert.notEqual(aBal.metrics.meanEndUsd, cBal.metrics.meanEndUsd);
});

test('customWeights normalization handles unnormalized, single-sleeve, zero, and negative inputs', () => {
  const unnorm = normalizeCustomWeights({
    stable_yield: 1,
    sol_staking: 1,
    jlp_fees: 1,
    sol_loop: 0,
  });
  const sumUnnorm = unnorm.stable_yield + unnorm.sol_staking + unnorm.jlp_fees + unnorm.sol_loop;
  assert.ok(Math.abs(sumUnnorm - 100) < 1e-6);

  const single = normalizeCustomWeights({
    stable_yield: 0,
    sol_staking: 500,
    jlp_fees: 0,
    sol_loop: 0,
  });
  assert.deepEqual(single, { stable_yield: 0, sol_staking: 100, jlp_fees: 0, sol_loop: 0 });

  const invalid = normalizeCustomWeights({
    stable_yield: -10,
    sol_staking: Number.NaN,
    jlp_fees: Number.POSITIVE_INFINITY,
    sol_loop: 0,
  });
  const sumInvalid = invalid.stable_yield + invalid.sol_staking + invalid.jlp_fees + invalid.sol_loop;
  assert.equal(sumInvalid, 100);

  const sim = runPortfolioMonteCarlo({
    paths: 300,
    seed: 77,
    customWeights: { stable_yield: -5, sol_staking: 0, jlp_fees: 0, sol_loop: 0 },
  });
  assertValidResponseContract(sim);
});

test('economic monotonicity: stress vs bull, safe vs loops, horizon compounding, and DCA', () => {
  const bull = runPortfolioMonteCarlo({
    regimeFocus: 'bull',
    paths: 800,
    seed: 4242,
    monthlyContributionUsd: 0,
  });
  const stress = runPortfolioMonteCarlo({
    regimeFocus: 'stress',
    paths: 800,
    seed: 4242,
    monthlyContributionUsd: 0,
  });

  // Stress must hurt SOL/JLP/leveraged portfolios relative to Bull
  for (const id of [
    'sol_staking_shield',
    'balanced_all_weather',
    'jlp_fee_harvester',
    'kelly_growth_loops',
  ] as const) {
    const pb = bull.portfolios.find((p) => p.id === id)!;
    const ps = stress.portfolios.find((p) => p.id === id)!;
    assert.ok(
      ps.metrics.p95MaxDrawdownPct > pb.metrics.p95MaxDrawdownPct,
      `${id}: stress P95 DD (${ps.metrics.p95MaxDrawdownPct}) must exceed bull (${pb.metrics.p95MaxDrawdownPct})`
    );
    assert.ok(
      ps.metrics.medianEndUsd < pb.metrics.medianEndUsd,
      `${id}: stress median (${ps.metrics.medianEndUsd}) must be below bull (${pb.metrics.medianEndUsd})`
    );
  }

  // Safe Dollar Vaults must always have much lower drawdown than Smart Kelly Growth
  for (const regime of ['all_weather', 'bull', 'sideways', 'bear', 'stress'] as PortfolioRegimeId[]) {
    const r = runPortfolioMonteCarlo({ regimeFocus: regime, paths: 500, seed: 5150 });
    const safe = r.portfolios.find((p) => p.id === 'safe_vaults')!;
    const kelly = r.portfolios.find((p) => p.id === 'kelly_growth_loops')!;
    assert.ok(
      safe.metrics.p95MaxDrawdownPct < kelly.metrics.p95MaxDrawdownPct,
      `${regime}: safe_vaults P95 DD (${safe.metrics.p95MaxDrawdownPct}) must be < kelly (${kelly.metrics.p95MaxDrawdownPct})`
    );
  }

  // Extending horizon increases median ending value in positive-yield regimes
  const h90 = runPortfolioMonteCarlo({
    horizonDays: 90,
    regimeFocus: 'all_weather',
    paths: 600,
    seed: 8080,
    monthlyContributionUsd: 0,
  });
  const h730 = runPortfolioMonteCarlo({
    horizonDays: 730,
    regimeFocus: 'all_weather',
    paths: 600,
    seed: 8080,
    monthlyContributionUsd: 0,
  });
  for (const id of ['safe_vaults', 'balanced_all_weather', 'jlp_fee_harvester'] as const) {
    const p90 = h90.portfolios.find((p) => p.id === id)!;
    const p730 = h730.portfolios.find((p) => p.id === id)!;
    assert.ok(
      p730.metrics.medianEndUsd > p90.metrics.medianEndUsd,
      `${id}: 730d median (${p730.metrics.medianEndUsd}) should exceed 90d (${p90.metrics.medianEndUsd})`
    );
  }

  // Positive monthly DCA strictly increases median ending value even on short 14-day horizons
  const dca0 = runPortfolioMonteCarlo({
    horizonDays: 14,
    monthlyContributionUsd: 0,
    paths: 400,
    seed: 9090,
  });
  const dca1000 = runPortfolioMonteCarlo({
    horizonDays: 14,
    monthlyContributionUsd: 1000,
    paths: 400,
    seed: 9090,
  });
  for (const p0 of dca0.portfolios) {
    const p1 = dca1000.portfolios.find((x) => x.id === p0.id)!;
    assert.ok(
      p1.metrics.medianEndUsd > p0.metrics.medianEndUsd,
      `${p0.id}: DCA $1000/mo median (${p1.metrics.medianEndUsd}) must exceed $0/mo (${p0.metrics.medianEndUsd})`
    );
  }
});

test('winningLevers patches accurately match live re-simulated goalSuccessProbPct delta', () => {
  const baseInput = {
    principalUsd: 25_000,
    horizonDays: 365,
    targetReturnPct: 30,
    maxDrawdownTolerancePct: 15,
    monthlyContributionUsd: 500,
    riskProfile: 'balanced' as const,
    regimeFocus: 'all_weather' as const,
    paths: 600,
    seed: 20261215,
  };
  const base = runPortfolioMonteCarlo(baseInput);
  assert.ok(base.winningLevers.length >= 2);

  for (const lever of base.winningLevers) {
    const patched = runPortfolioMonteCarlo({ ...baseInput, ...lever.patch });
    const actualDelta =
      Math.round(
        (patched.bestRecommendation.goalSuccessProbPct -
          base.bestRecommendation.goalSuccessProbPct) *
          10
      ) / 10;
    assert.ok(
      Math.abs(actualDelta - lever.deltaGoalSuccessProbPct) <= 0.15,
      `Lever ${lever.id}: expected delta ${lever.deltaGoalSuccessProbPct}, actual ${actualDelta}`
    );
  }
});

test('riskProfile shifts recommendation appropriately across preserve vs aggressive bull', () => {
  const preserve = runPortfolioMonteCarlo({
    riskProfile: 'preserve',
    regimeFocus: 'all_weather',
    maxDrawdownTolerancePct: 8,
    paths: 600,
    seed: 1111,
  });
  assert.equal(preserve.bestRecommendation.portfolioId, 'safe_vaults');

  const aggressiveBull = runPortfolioMonteCarlo({
    riskProfile: 'aggressive',
    regimeFocus: 'bull',
    targetReturnPct: 50,
    maxDrawdownTolerancePct: 35,
    paths: 600,
    seed: 1111,
  });
  assert.ok(
    aggressiveBull.bestRecommendation.portfolioId === 'kelly_growth_loops' ||
      aggressiveBull.bestRecommendation.portfolioId === 'jlp_fee_harvester',
    `Expected high-growth winner in aggressive bull, got ${aggressiveBull.bestRecommendation.portfolioId}`
  );
});

test('runLivePortfolioMonteCarlo falls back gracefully on slow or failing live fetch', async () => {
  const failingFetch = (async () => {
    throw new Error('RPC offline');
  }) as unknown as typeof fetch;

  const fallback = await runLivePortfolioMonteCarlo({
    useLiveRates: true,
    fetchFn: failingFetch,
    paths: 300,
    seed: 2222,
  });
  assertValidResponseContract(fallback);
  assert.equal(fallback.dataSource, 'calibrated_baseline_fallback');

  const slowFetch = (async () => {
    await new Promise((r) => setTimeout(r, 500));
    throw new Error('slow');
  }) as unknown as typeof fetch;

  const t0 = performance.now();
  const timedOut = await runLivePortfolioMonteCarlo({
    useLiveRates: true,
    liveTimeoutMs: 50,
    fetchFn: slowFetch,
    paths: 300,
    seed: 2222,
  });
  const elapsed = performance.now() - t0;
  assertValidResponseContract(timedOut);
  assert.equal(timedOut.dataSource, 'calibrated_baseline_fallback');
  assert.ok(elapsed < 220, `Expected fast fallback under 220ms, took ${elapsed.toFixed(1)}ms`);
});

test('HTTP GET & POST /api/solana/portfolio-monte-carlo contract, parity, and robustness', async () => {
  const { server } = createTurgaliumServer({ enableBackgroundPollers: false });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Default GET
    const getRes = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`);
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as PortfolioMonteCarloResponse;
    assertValidResponseContract(getJson);

    // 2. GET vs POST exact parity with explicit parameters and seed
    const params = {
      principalUsd: 30_000,
      horizonDays: 365,
      targetReturnPct: 22,
      maxDrawdownTolerancePct: 14,
      monthlyContributionUsd: 400,
      riskProfile: 'balanced',
      regimeFocus: 'sideways',
      paths: 400,
      seed: 77777,
      customWeights: { stable_yield: 50, sol_staking: 20, jlp_fees: 20, sol_loop: 10 },
    };
    const qs = new URLSearchParams({
      principalUsd: String(params.principalUsd),
      horizonDays: String(params.horizonDays),
      targetReturnPct: String(params.targetReturnPct),
      maxDrawdownTolerancePct: String(params.maxDrawdownTolerancePct),
      monthlyContributionUsd: String(params.monthlyContributionUsd),
      riskProfile: params.riskProfile,
      regimeFocus: params.regimeFocus,
      paths: String(params.paths),
      seed: String(params.seed),
      customWeights: JSON.stringify(params.customWeights),
    });

    const [gRes, pRes] = await Promise.all([
      fetch(`${baseUrl}/api/solana/portfolio-monte-carlo?${qs.toString()}`),
      fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      }),
    ]);
    assert.equal(gRes.status, 200);
    assert.equal(pRes.status, 200);
    const gBody = (await gRes.json()) as PortfolioMonteCarloResponse;
    const pBody = (await pRes.json()) as PortfolioMonteCarloResponse;
    assertValidResponseContract(gBody);
    assertValidResponseContract(pBody);
    assert.deepEqual(gBody.bestRecommendation, pBody.bestRecommendation);
    assert.deepEqual(gBody.portfolios, pBody.portfolios);

    // 3. Empty JSON object POST returns clean defaults
    const emptyPost = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(emptyPost.status, 200);
    assertValidResponseContract((await emptyPost.json()) as PortfolioMonteCarloResponse);

    // 4. Huge & tiny paths clamped cleanly to [200, 5000]
    const hugePathsRes = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: 999_999, seed: 123 }),
    });
    assert.equal(hugePathsRes.status, 200);
    const hugePathsJson = (await hugePathsRes.json()) as PortfolioMonteCarloResponse;
    assert.equal(hugePathsJson.pathsPerPortfolio, MAX_PORTFOLIO_MC_PATHS);
    assertValidResponseContract(hugePathsJson);

    const tinyPathsRes = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: 5, seed: 123 }),
    });
    assert.equal(tinyPathsRes.status, 200);
    const tinyPathsJson = (await tinyPathsRes.json()) as PortfolioMonteCarloResponse;
    assert.equal(tinyPathsJson.pathsPerPortfolio, MIN_PORTFOLIO_MC_PATHS);

    // 5. Malformed JSON returns 400 (never 500)
    const badJsonRes = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"principalUsd": 25000, bad',
    });
    assert.equal(badJsonRes.status, 400);

    // 6. Negative principal returns 400 cleanly
    const negPostRes = await fetch(`${baseUrl}/api/solana/portfolio-monte-carlo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principalUsd: -500 }),
    });
    assert.equal(negPostRes.status, 400);

    const negGetRes = await fetch(
      `${baseUrl}/api/solana/portfolio-monte-carlo?principalUsd=-100`
    );
    assert.equal(negGetRes.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
