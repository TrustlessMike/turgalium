import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createTurgaliumServer } from '../src/server/app.js';
import { TurgaliumAgentEngine } from '../src/agent/mandate-engine.js';
import { BoundedTtlCache } from '../src/server/cache.js';
import type { ScanReport } from '../src/scanner/types.js';
import {
  handleMcpJsonRpc,
  TURGALIUM_MCP_TOOLS,
  type McpToolContext,
} from '../src/mcp/server.js';
import {
  classifyWalletHoldingsToSleeves,
  optimizeLivePortfolioMix,
  optimizePortfolioMix,
  PORTFOLIO_ALLOCATION_KEYS,
  PORTFOLIO_MONTE_CARLO_VERSION,
  runLivePortfolioMonteCarlo,
  runPortfolioMonteCarlo,
  type PortfolioAllocationKey,
  type PortfolioMonteCarloInput,
  type PortfolioMonteCarloResponse,
  type PortfolioOptimizeResponse,
  type PortfolioRegimeId,
} from '../src/solana/portfolio-monte-carlo.js';

function assertAllFinite(value: unknown, path = 'root'): void {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `Non-finite number at ${path}: ${String(value)}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertAllFinite(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertAllFinite(v, `${path}.${k}`);
    }
  }
}

function assertExact100Weights(
  weights: Record<PortfolioAllocationKey, number>,
  label: string
): void {
  let sumTenths = 0;
  for (const key of PORTFOLIO_ALLOCATION_KEYS) {
    const val = weights[key];
    assert.ok(
      typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 100,
      `${label}: weight ${key}=${String(val)} out of [0,100]`
    );
    sumTenths += Math.round(val * 10);
  }
  assert.equal(
    sumTenths,
    1000,
    `${label}: weights sum to ${sumTenths / 10}%, expected exact 100.0%`
  );
}

function makeMcpContext(overrides?: Partial<McpToolContext>): McpToolContext {
  return {
    agentEngine: new TurgaliumAgentEngine(),
    scanCache: new BoundedTtlCache<string, ScanReport>({ maxEntries: 20, ttlMs: 60_000 }),
    ...overrides,
  };
}

test('optimizePortfolioMix satisfies strict contract, determinism, exact 100% weights, and <350ms latency', () => {
  const a = optimizePortfolioMix();
  const b = optimizePortfolioMix();

  assert.equal(a.ok, true);
  assert.equal(a.version, PORTFOLIO_MONTE_CARLO_VERSION);
  assert.ok(a.candidatesEvaluated >= 70, `Expected >= 70 candidates evaluated, got ${a.candidatesEvaluated}`);
  assert.ok(
    a.computeMs > 0 && a.computeMs < 350,
    `Expected default 1000-path optimization < 350ms, got ${a.computeMs}ms`
  );
  assertAllFinite(a);
  assertExact100Weights(a.optimizedWeights, 'default optimize');

  assert.ok(a.optimizedCleanWinProbPct >= a.baselineCleanWinProbPct);
  assert.equal(
    a.deltaCleanWinProbPct,
    Math.round((a.optimizedCleanWinProbPct - a.baselineCleanWinProbPct) * 10) / 10
  );
  assert.equal(
    a.deltaGoalSuccessProbPct,
    Math.round((a.optimizedGoalSuccessProbPct - a.baselineGoalSuccessProbPct) * 10) / 10
  );
  assert.ok(a.headline.length > 15);
  assert.ok(a.explanation.length > 30);

  // Simulation payload reflects optimizedWeights on the `custom` portfolio
  assert.equal(a.simulation.ok, true);
  assert.equal(a.simulation.inputs.riskProfile, 'custom');
  assert.equal(a.simulation.portfolios.length, 6);
  const customPort = a.simulation.portfolios.find((p) => p.id === 'custom')!;
  assert.ok(customPort);
  assert.equal(customPort.metrics.cleanWinProbPct, a.optimizedCleanWinProbPct);
  assert.equal(customPort.metrics.goalSuccessProbPct, a.optimizedGoalSuccessProbPct);

  const allocMap: Record<PortfolioAllocationKey, number> = {
    stable_yield: 0,
    sol_staking: 0,
    jlp_fees: 0,
    sol_loop: 0,
  };
  for (const item of customPort.allocations) {
    allocMap[item.key] = item.weightPct;
  }
  assert.deepEqual(allocMap, a.optimizedWeights);

  // Bit-for-bit determinism across repeated seeded runs
  assert.deepEqual(a.optimizedWeights, b.optimizedWeights);
  assert.equal(a.baselineBestPortfolioId, b.baselineBestPortfolioId);
  assert.equal(a.optimizedCleanWinProbPct, b.optimizedCleanWinProbPct);
  assert.equal(a.baselineCleanWinProbPct, b.baselineCleanWinProbPct);
  assert.deepEqual(a.simulation.portfolios, b.simulation.portfolios);
});

test('optimizePortfolioMix matches or beats ALL 5 baseline archetypes across 20 diverse goals & regimes', () => {
  const scenarios: Array<{ label: string; input: PortfolioMonteCarloInput }> = [
    { label: '01_default_all_weather', input: { principalUsd: 25_000, horizonDays: 365, targetReturnPct: 25, maxDrawdownTolerancePct: 15, monthlyContributionUsd: 500, regimeFocus: 'all_weather', paths: 1000, seed: 101 } },
    { label: '02_preserve_tight_dd', input: { principalUsd: 50_000, horizonDays: 365, targetReturnPct: 8, maxDrawdownTolerancePct: 5, monthlyContributionUsd: 0, regimeFocus: 'all_weather', paths: 800, seed: 102 } },
    { label: '03_bull_moderate_goal', input: { principalUsd: 20_000, horizonDays: 365, targetReturnPct: 35, maxDrawdownTolerancePct: 20, monthlyContributionUsd: 400, regimeFocus: 'bull', paths: 800, seed: 103 } },
    { label: '04_bull_aggressive_stretch', input: { principalUsd: 15_000, horizonDays: 730, targetReturnPct: 90, maxDrawdownTolerancePct: 35, monthlyContributionUsd: 500, regimeFocus: 'bull', paths: 800, seed: 104 } },
    { label: '05_sideways_income', input: { principalUsd: 100_000, horizonDays: 365, targetReturnPct: 14, maxDrawdownTolerancePct: 10, monthlyContributionUsd: 0, regimeFocus: 'sideways', paths: 800, seed: 105 } },
    { label: '06_sideways_fee_harvest', input: { principalUsd: 40_000, horizonDays: 365, targetReturnPct: 22, maxDrawdownTolerancePct: 18, monthlyContributionUsd: 250, regimeFocus: 'sideways', paths: 800, seed: 106 } },
    { label: '07_bear_capital_defense', input: { principalUsd: 75_000, horizonDays: 365, targetReturnPct: 8, maxDrawdownTolerancePct: 8, monthlyContributionUsd: 0, regimeFocus: 'bear', paths: 800, seed: 107 } },
    { label: '08_bear_dca_resilience', input: { principalUsd: 10_000, horizonDays: 730, targetReturnPct: 18, maxDrawdownTolerancePct: 16, monthlyContributionUsd: 1_000, regimeFocus: 'bear', paths: 800, seed: 108 } },
    { label: '09_stress_flash_crash', input: { principalUsd: 25_000, horizonDays: 365, targetReturnPct: 10, maxDrawdownTolerancePct: 12, monthlyContributionUsd: 500, regimeFocus: 'stress', paths: 800, seed: 109 } },
    { label: '10_stress_ultra_safe', input: { principalUsd: 250_000, horizonDays: 180, targetReturnPct: 5, maxDrawdownTolerancePct: 4, monthlyContributionUsd: 0, regimeFocus: 'stress', paths: 800, seed: 110 } },
    { label: '11_short_90d_sprint', input: { principalUsd: 30_000, horizonDays: 90, targetReturnPct: 6, maxDrawdownTolerancePct: 7, monthlyContributionUsd: 0, regimeFocus: 'all_weather', paths: 800, seed: 111 } },
    { label: '12_six_month_balanced', input: { principalUsd: 12_000, horizonDays: 180, targetReturnPct: 12, maxDrawdownTolerancePct: 12, monthlyContributionUsd: 300, regimeFocus: 'all_weather', paths: 800, seed: 112 } },
    { label: '13_two_year_compounding', input: { principalUsd: 50_000, horizonDays: 730, targetReturnPct: 45, maxDrawdownTolerancePct: 20, monthlyContributionUsd: 750, regimeFocus: 'all_weather', paths: 800, seed: 113 } },
    { label: '14_three_year_wealth', input: { principalUsd: 50_000, horizonDays: 1095, targetReturnPct: 75, maxDrawdownTolerancePct: 22, monthlyContributionUsd: 1_000, regimeFocus: 'all_weather', paths: 800, seed: 114 } },
    { label: '15_five_year_horizon', input: { principalUsd: 10_000, horizonDays: 1825, targetReturnPct: 120, maxDrawdownTolerancePct: 30, monthlyContributionUsd: 500, regimeFocus: 'all_weather', paths: 600, seed: 115 } },
    { label: '16_small_principal_high_dca', input: { principalUsd: 1_000, horizonDays: 365, targetReturnPct: 30, maxDrawdownTolerancePct: 15, monthlyContributionUsd: 500, regimeFocus: 'all_weather', paths: 800, seed: 116 } },
    { label: '17_large_treasury_strict_dd', input: { principalUsd: 500_000, horizonDays: 365, targetReturnPct: 11, maxDrawdownTolerancePct: 6, monthlyContributionUsd: 2_000, regimeFocus: 'all_weather', paths: 800, seed: 117 } },
    { label: '18_bull_tight_dd', input: { principalUsd: 35_000, horizonDays: 365, targetReturnPct: 20, maxDrawdownTolerancePct: 8, monthlyContributionUsd: 200, regimeFocus: 'bull', paths: 800, seed: 118 } },
    { label: '19_impossible_stress_tiebreak', input: { principalUsd: 25_000, horizonDays: 90, targetReturnPct: 180, maxDrawdownTolerancePct: 3, monthlyContributionUsd: 0, regimeFocus: 'stress', paths: 600, seed: 119 } },
    { label: '20_low_path_count_300', input: { principalUsd: 25_000, horizonDays: 365, targetReturnPct: 24, maxDrawdownTolerancePct: 14, monthlyContributionUsd: 350, regimeFocus: 'sideways', paths: 300, seed: 120 } },
  ];

  assert.equal(scenarios.length, 20);
  let strictImprovements = 0;

  for (const sc of scenarios) {
    const res = optimizePortfolioMix(sc.input);
    assertAllFinite(res, sc.label);
    assertExact100Weights(res.optimizedWeights, sc.label);
    assert.ok(
      res.computeMs < 350,
      `${sc.label}: expected computeMs < 350ms, got ${res.computeMs}ms`
    );
    assert.ok(
      res.deltaCleanWinProbPct >= 0,
      `${sc.label}: deltaCleanWinProbPct=${res.deltaCleanWinProbPct} must be >= 0`
    );
    if (res.deltaCleanWinProbPct > 0) strictImprovements += 1;

    const customPort = res.simulation.portfolios.find((p) => p.id === 'custom')!;
    const baselines = res.simulation.portfolios.filter((p) => !p.isCustom);
    assert.equal(baselines.length, 5);
    for (const base of baselines) {
      assert.ok(
        customPort.metrics.cleanWinProbPct >= base.metrics.cleanWinProbPct,
        `${sc.label}: optimized (${customPort.metrics.cleanWinProbPct}%) must >= baseline ${base.id} (${base.metrics.cleanWinProbPct}%)`
      );
    }
  }

  assert.ok(
    strictImprovements >= 1,
    `Expected optimizer to strictly beat baseline archetypes on at least 1 of 20 scenarios, got ${strictImprovements}`
  );
});

test('classifyWalletHoldingsToSleeves & currentWalletComparison work cleanly and stay backward-compatible', () => {
  // Empty, null, or zero-USD holdings -> null
  assert.equal(classifyWalletHoldingsToSleeves(null), null);
  assert.equal(classifyWalletHoldingsToSleeves([]), null);
  assert.equal(classifyWalletHoldingsToSleeves([{ symbol: 'USDC', usdValue: 0 }, { symbol: 'SOL', usdValue: -10 }]), null);

  // Mixed holdings map accurately to the 4 sleeves summing to exact 100.0%
  const classified = classifyWalletHoldingsToSleeves([
    { symbol: 'USDC', usdValue: 2_500 },
    { symbol: 'aEthUSDC', name: 'Aave Ethereum USDC', grossUsd: 1_500 },
    { symbol: 'sUSDS', name: 'Sky Savings USDS', valueUsd: 1_000 }, // total stable_yield = 5,000 (50%)
    { symbol: 'JitoSOL', usdValue: 2_000 },
    { symbol: 'WETH', grossUsd: 1_000 }, // total sol_staking = 3,000 (30%)
    { symbol: 'JLP', protocol: 'Jupiter Perps', usdValue: 1_500 }, // jlp_fees = 1,500 (15%)
    { symbol: 'SOL-LOOP', protocol: 'Kamino Multiply', usdValue: 500 }, // sol_loop = 500 (5%)
  ]);
  assert.ok(classified);
  assertExact100Weights(classified, 'classified wallet');
  assert.deepEqual(classified, {
    stable_yield: 50,
    sol_staking: 30,
    jlp_fees: 15,
    sol_loop: 5,
  });

  // Without currentWalletWeights -> omitted (100% backward compatible)
  const withoutWallet = runPortfolioMonteCarlo({ paths: 400, seed: 4242 });
  assert.equal(withoutWallet.currentWalletComparison, undefined);
  assert.equal('currentWalletComparison' in withoutWallet, false);

  // With currentWalletWeights -> populated with exact delta math vs recommended
  const withWallet = runPortfolioMonteCarlo({
    paths: 400,
    seed: 4242,
    currentWalletWeights: classified,
  });
  assertAllFinite(withWallet);
  const cmp = withWallet.currentWalletComparison;
  assert.ok(cmp, 'Expected currentWalletComparison when currentWalletWeights supplied');
  assert.deepEqual(cmp.weights, classified);
  assertExact100Weights(cmp.weights, 'cmp.weights');

  const rec = withWallet.portfolios.find((p) => p.isRecommended)!;
  assert.equal(
    cmp.vsRecommended.deltaGoalSuccessProbPct,
    Math.round((cmp.metrics.goalSuccessProbPct - rec.metrics.goalSuccessProbPct) * 10) / 10
  );
  assert.equal(
    cmp.vsRecommended.deltaCleanWinProbPct,
    Math.round((cmp.metrics.cleanWinProbPct - rec.metrics.cleanWinProbPct) * 10) / 10
  );
  assert.equal(
    cmp.vsRecommended.deltaMedianEndUsd,
    Math.round((cmp.metrics.medianEndUsd - rec.metrics.medianEndUsd) * 100) / 100
  );
  assert.equal(
    cmp.vsRecommended.deltaMaxDrawdownPct,
    Math.round((cmp.metrics.expectedMaxDrawdownPct - rec.metrics.expectedMaxDrawdownPct) * 10) / 10
  );
  assert.ok(cmp.vsRecommended.headline.length > 15);
});

test('useLiveRates exposes honest liveRatesSummary with bounded timeout fallback and live calibration', async () => {
  // 1. Default deterministic baseline
  const baseline = await runLivePortfolioMonteCarlo({ paths: 300, seed: 3030 });
  assert.equal(baseline.dataSource, 'calibrated_baseline');
  assert.ok(baseline.liveRatesSummary);
  assert.equal(baseline.liveRatesSummary.source, 'calibrated_baseline');
  assert.equal(baseline.liveRatesSummary.fetchedAt, null);
  assert.equal(baseline.liveRatesSummary.ratesCount, 0);
  assert.ok(baseline.liveRatesSummary.note.length > 10);

  // 2. Failing fetch falls back safely on both simulator and optimizer
  const failingFetch = (async () => {
    throw new Error('Upstream unavailable');
  }) as unknown as typeof fetch;

  const simFallback = await runLivePortfolioMonteCarlo({
    useLiveRates: true,
    fetchFn: failingFetch,
    paths: 300,
    seed: 3030,
  });
  assert.equal(simFallback.dataSource, 'calibrated_baseline_fallback');
  assert.equal(simFallback.liveRatesSummary?.source, 'calibrated_baseline_fallback');
  assert.equal(simFallback.liveRatesSummary?.ratesCount, 0);
  assert.equal(simFallback.liveRatesSummary?.fetchedAt, null);

  const slowFetch = (async () => {
    await new Promise((r) => setTimeout(r, 600));
    throw new Error('Timed out');
  }) as unknown as typeof fetch;

  const t0 = performance.now();
  const optFallback = await optimizeLivePortfolioMix({
    useLiveRates: true,
    liveTimeoutMs: 60,
    fetchFn: slowFetch,
    paths: 300,
    seed: 3030,
  });
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 350, `Expected fast optimize fallback < 350ms, took ${elapsed.toFixed(1)}ms`);
  assert.equal(optFallback.simulation.dataSource, 'calibrated_baseline_fallback');
  assert.equal(optFallback.simulation.liveRatesSummary?.source, 'calibrated_baseline_fallback');
  assertExact100Weights(optFallback.optimizedWeights, 'optFallback');

  // 3. Mock live Jupiter Earn response yields honest live_solana_vaults liveRatesSummary
  const liveMockFetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('earn/tokens')) {
      return new Response(
        JSON.stringify([
          {
            symbol: 'jlUSDC',
            name: 'Jupiter Lend USDC',
            address: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D',
            assetAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
            decimals: 6,
            totalAssets: '10000000000000',
            supplyRate: '850',
            rewardsRate: '120',
            totalRate: '970',
            asset: { symbol: 'USDC', price: '1', decimals: 6 },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error('Other endpoints skipped in unit mock');
  }) as unknown as typeof fetch;

  const liveSim = await runLivePortfolioMonteCarlo({
    useLiveRates: true,
    liveTimeoutMs: 500,
    fetchFn: liveMockFetch,
    paths: 300,
    seed: 3030,
  });
  assert.equal(liveSim.dataSource, 'live_solana_vaults');
  assert.ok(liveSim.liveRatesSummary);
  assert.equal(liveSim.liveRatesSummary.source, 'live_solana_vaults');
  assert.ok(liveSim.liveRatesSummary.ratesCount >= 1);
  assert.ok(
    typeof liveSim.liveRatesSummary.fetchedAt === 'string' &&
      !Number.isNaN(Date.parse(liveSim.liveRatesSummary.fetchedAt))
  );
});

test('HTTP POST /api/solana/portfolio-monte-carlo/optimize & currentWalletWeights enforce strict 400/415 validation parity and <350ms latency', async () => {
  const { server } = createTurgaliumServer({ enableBackgroundPollers: false });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const optUrl = `${baseUrl}/api/solana/portfolio-monte-carlo/optimize`;
  const simUrl = `${baseUrl}/api/solana/portfolio-monte-carlo`;

  try {
    // 1. Happy path POST /optimize
    const t0 = performance.now();
    const res = await fetch(optUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        principalUsd: 35_000,
        horizonDays: 365,
        targetReturnPct: 24,
        maxDrawdownTolerancePct: 14,
        monthlyContributionUsd: 500,
        regimeFocus: 'all_weather',
        paths: 1000,
        seed: 20261215,
      }),
    });
    const roundTripMs = performance.now() - t0;
    assert.equal(res.status, 200);
    const body = (await res.json()) as PortfolioOptimizeResponse;
    assert.equal(body.ok, true);
    assert.equal(body.version, PORTFOLIO_MONTE_CARLO_VERSION);
    assertAllFinite(body);
    assertExact100Weights(body.optimizedWeights, 'http optimize');
    assert.ok(body.deltaCleanWinProbPct >= 0);
    assert.ok(body.computeMs < 350, `Expected optimize computeMs < 350ms, got ${body.computeMs}ms`);
    assert.ok(roundTripMs < 500, `Expected HTTP roundtrip < 500ms, got ${roundTripMs.toFixed(1)}ms`);
    assert.equal(body.simulation.ok, true);

    // 2. Empty JSON object works cleanly with defaults
    const emptyRes = await fetch(optUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(emptyRes.status, 200);
    const emptyBody = (await emptyRes.json()) as PortfolioOptimizeResponse;
    assertExact100Weights(emptyBody.optimizedWeights, 'http optimize empty');

    // 3. Wrong/missing Content-Type -> 415
    const wrongCt = await fetch(optUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"principalUsd":25000}',
    });
    assert.equal(wrongCt.status, 415);

    // 4. Hardened 400 validation parity: depth>64, {toString:1}, arrays/booleans, non-positive principal
    const deepJson = '{"a":'.repeat(68) + '1' + '}'.repeat(68);
    const invalidBodies = [
      '{malformed',
      '[]',
      'null',
      'true',
      '42',
      deepJson,
      '{"principalUsd":{"toString":1}}',
      '{"horizonDays":{"valueOf":null,"toString":null}}',
      '{"targetReturnPct":{"toString":1}}',
      '{"customWeights":{"stable_yield":{"toString":1}}}',
      '{"currentWalletWeights":{"stable_yield":{"toString":1}}}',
      '{"principalUsd":[]}',
      '{"principalUsd":[25000]}',
      '{"principalUsd":true}',
      '{"principalUsd":0}',
      '{"principalUsd":-500}',
      '{"horizonDays":0}',
      '{"horizonDays":-10}',
      '{"paths":[500]}',
      '{"customWeights":[25,25,25,25]}',
      '{"currentWalletWeights":[25,25,25,25]}',
      '{"currentWalletWeights":{"stable_yield":-5,"sol_staking":105}}',
      '{"useLiveRates":{"toString":1}}',
    ];

    for (const badBody of invalidBodies) {
      const rOpt = await fetch(optUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: badBody,
      });
      assert.equal(
        rOpt.status,
        400,
        `POST /optimize expected 400 for ${badBody.slice(0, 60)}, got ${rOpt.status}`
      );
      const rSim = await fetch(simUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: badBody,
      });
      assert.equal(
        rSim.status,
        400,
        `POST /portfolio-monte-carlo expected 400 for ${badBody.slice(0, 60)}, got ${rSim.status}`
      );
    }

    // 5. Prototype pollution never pollutes Object.prototype
    const protoRes = await fetch(optUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"__proto__":{"__opt_polluted":true},"principalUsd":15000,"paths":300}',
    });
    assert.ok(protoRes.status === 200 || protoRes.status === 400);
    assert.equal(({} as Record<string, unknown>).__opt_polluted, undefined);

    // 6. POST & GET currentWalletWeights parity on /api/solana/portfolio-monte-carlo
    const cw = { stable_yield: 60, sol_staking: 25, jlp_fees: 15, sol_loop: 0 };
    const [postCw, getCw] = await Promise.all([
      fetch(simUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          principalUsd: 25_000,
          paths: 400,
          seed: 8888,
          currentWalletWeights: cw,
        }),
      }),
      fetch(
        `${simUrl}?principalUsd=25000&paths=400&seed=8888&currentWalletWeights=${encodeURIComponent(JSON.stringify(cw))}`
      ),
    ]);
    assert.equal(postCw.status, 200);
    assert.equal(getCw.status, 200);
    const postCwJson = (await postCw.json()) as PortfolioMonteCarloResponse;
    const getCwJson = (await getCw.json()) as PortfolioMonteCarloResponse;
    assert.ok(postCwJson.currentWalletComparison);
    assert.deepEqual(postCwJson.currentWalletComparison, getCwJson.currentWalletComparison);
    assert.ok(postCwJson.liveRatesSummary);
    assert.equal(postCwJson.liveRatesSummary.source, 'calibrated_baseline');
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('MCP server registers and executes simulate_portfolio_monte_carlo and optimize_portfolio_mix with strict validation & scopes', async () => {
  const failingFetch = (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch;

  const ctx = makeMcpContext({ portfolioLiveFetchFn: failingFetch });

  // 1. tools/list exposes both tools with read-only annotations and zero banned words
  const listResp = (await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    ctx
  )) as {
    result: {
      tools: Array<{
        name: string;
        annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean };
      }>;
    };
  };
  const names = listResp.result.tools.map((t) => t.name);
  assert.ok(names.includes('simulate_portfolio_monte_carlo'));
  assert.ok(names.includes('optimize_portfolio_mix'));
  assert.equal(
    /degen|gambl|side-pocket|side_pocket|jup\.ag\/prediction|prediction market/i.test(
      JSON.stringify(TURGALIUM_MCP_TOOLS)
    ),
    false
  );

  for (const toolName of ['simulate_portfolio_monte_carlo', 'optimize_portfolio_mix']) {
    const def = listResp.result.tools.find((t) => t.name === toolName)!;
    assert.equal(def.annotations.readOnlyHint, true);
    assert.equal(def.annotations.destructiveHint, false);
    assert.equal(def.annotations.idempotentHint, true);
  }

  // 2. Token scope enforcement ('scan:read')
  const deniedCtx = makeMcpContext({ tokenScopes: ['dust:plan'] });
  const deniedResp = (await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'optimize_portfolio_mix', arguments: { principalUsd: 25_000, paths: 300 } },
    },
    deniedCtx
  )) as { error?: { code: number; message: string } };
  assert.equal(deniedResp.error?.code, -32003);

  // 3. Execute simulate_portfolio_monte_carlo with currentWalletWeights and useLiveRates fallback
  const simResp = (await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'simulate_portfolio_monte_carlo',
        arguments: {
          principalUsd: 30_000,
          horizonDays: 365,
          targetReturnPct: 20,
          maxDrawdownTolerancePct: 14,
          regimeFocus: 'all_weather' as PortfolioRegimeId,
          paths: 400,
          seed: 5555,
          currentWalletWeights: { stable_yield: 80, sol_staking: 20, jlp_fees: 0, sol_loop: 0 },
          useLiveRates: true,
          liveTimeoutMs: 60,
        },
      },
    },
    ctx
  )) as {
    result: {
      content: Array<{ type: string; text: string }>;
      structuredContent: PortfolioMonteCarloResponse;
    };
  };
  assert.equal(simResp.result.structuredContent.ok, true);
  assert.equal(simResp.result.structuredContent.dataSource, 'calibrated_baseline_fallback');
  assert.ok(simResp.result.structuredContent.currentWalletComparison);
  assert.ok(simResp.result.structuredContent.liveRatesSummary);
  assert.equal(simResp.result.content[0]?.type, 'text');
  assert.equal(JSON.parse(simResp.result.content[0]!.text).ok, true);

  // 4. Execute optimize_portfolio_mix
  const optResp = (await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'optimize_portfolio_mix',
        arguments: {
          principalUsd: 25_000,
          horizonDays: 365,
          targetReturnPct: 25,
          maxDrawdownTolerancePct: 15,
          monthlyContributionUsd: 500,
          regimeFocus: 'all_weather' as PortfolioRegimeId,
          paths: 600,
          seed: 5555,
        },
      },
    },
    ctx
  )) as {
    result: {
      content: Array<{ type: string; text: string }>;
      structuredContent: PortfolioOptimizeResponse;
    };
  };
  const optData = optResp.result.structuredContent;
  assert.equal(optData.ok, true);
  assert.equal(optData.version, PORTFOLIO_MONTE_CARLO_VERSION);
  assertAllFinite(optData);
  assertExact100Weights(optData.optimizedWeights, 'mcp optimize');
  assert.ok(optData.deltaCleanWinProbPct >= 0);
  assert.ok(optData.simulation.ok);

  // 5. Adversarial MCP arguments rejected cleanly with JSON-RPC -32602
  const badMcpCalls = [
    { name: 'simulate_portfolio_monte_carlo', arguments: { principalUsd: -100 } },
    { name: 'simulate_portfolio_monte_carlo', arguments: { principalUsd: true } },
    { name: 'simulate_portfolio_monte_carlo', arguments: { regimeFocus: 'rug_pull' } },
    { name: 'optimize_portfolio_mix', arguments: { customWeights: [25, 25, 25, 25] } },
    { name: 'optimize_portfolio_mix', arguments: { useLiveRates: 'yes' } },
    { name: 'optimize_portfolio_mix', arguments: { horizonDays: 0 } },
  ];
  for (const call of badMcpCalls) {
    const errResp = (await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 'bad', method: 'tools/call', params: call },
      ctx
    )) as { error?: { code: number } };
    assert.equal(errResp.error?.code, -32602, `Expected -32602 for ${JSON.stringify(call)}`);
  }

  // 6. End-to-end HTTP POST /mcp with Bearer token executes both new tools cleanly
  const { server } = createTurgaliumServer({ enableBackgroundPollers: false });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const tok = (await fetch(`${baseUrl}/api/plugin/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Optimizer MCP Test', client: 'claude_mcp' }),
    }).then((r) => r.json())) as { token: string };

    const mcpOptHttp = (await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: {
          name: 'optimize_portfolio_mix',
          arguments: { principalUsd: 25_000, paths: 400, seed: 42 },
        },
      }),
    }).then((r) => r.json())) as {
      result: { structuredContent: PortfolioOptimizeResponse };
    };
    assert.equal(mcpOptHttp.result.structuredContent.ok, true);
    assertExact100Weights(mcpOptHttp.result.structuredContent.optimizedWeights, 'http mcp optimize');
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
