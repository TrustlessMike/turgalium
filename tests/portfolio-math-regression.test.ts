import assert from 'node:assert/strict';
import test from 'node:test';
import { SOLANA_JUPSOL_MINT, SOLANA_WSOL_MINT } from '../src/solana/yield-park.js';
import { clearSolanaVaultsCaches, fetchSolanaVaults } from '../src/solana/vaults.js';
import {
  CALIBRATED_BASELINE_YIELDS,
  optimizeLivePortfolioMix,
  optimizePortfolioMix,
  runLivePortfolioMonteCarlo,
  runPortfolioMonteCarlo,
  type PortfolioMonteCarloInput,
  type PortfolioMonteCarloResponse,
} from '../src/solana/portfolio-monte-carlo.js';

// [MOCK / SYNTHETIC] Seeded model scenarios, never wallet or investment results.
const custom = (sim: PortfolioMonteCarloResponse) => sim.portfolios.find(p => p.id === 'custom')!;

test('histogram colors account for every goal hit and profitable path, including tails', () => {
  const cases: PortfolioMonteCarloInput[] = [
    {},
    { seed: 0, paths: 333, principalUsd: 100.25, targetReturnPct: 1.01, horizonDays: 7 },
    { seed: 77, paths: 200, regimeFocus: 'bull', horizonDays: 730, targetReturnPct: 300 },
    { seed: 42, paths: 777, regimeFocus: 'stress', horizonDays: 1825, monthlyContributionUsd: 0 },
  ];
  for (const input of cases) {
    const sim = runPortfolioMonteCarlo(input);
    for (const { histogram, metrics } of sim.portfolios) {
      const probability = (flag: 'isProfit' | 'meetsGoal') => {
        const count = histogram.filter(b => b[flag]).reduce((sum, b) => sum + b.count, 0);
        return Math.round((count / sim.pathsPerPortfolio) * 100 * 10) / 10;
      };
      assert.equal(probability('meetsGoal'), metrics.goalSuccessProbPct);
      assert.equal(probability('isProfit'), metrics.profitProbPct);
      for (const boundary of [sim.inputs.totalContributedUsd, sim.inputs.targetValueUsd]) {
        assert.ok(histogram.every(b => b.maxUsd <= boundary || b.minUsd >= boundary));
      }
    }
  }
});

test('deposit amounts change ending wealth, but leave unit NAV returns and risk unchanged', () => {
  const common = { paths: 401, seed: 33, principalUsd: 25_000, horizonDays: 730 };
  const noDeposits = runPortfolioMonteCarlo({ ...common, monthlyContributionUsd: 0 });
  const deposits = runPortfolioMonteCarlo({ ...common, monthlyContributionUsd: 10_000 });
  for (const { id, metrics: a } of noDeposits.portfolios) {
    const b = deposits.portfolios.find(p => p.id === id)!.metrics;
    assert.ok(b.medianEndUsd > a.medianEndUsd);
    const annualized = ((a.medianEndUsd / common.principalUsd) ** 0.5 - 1) * 100;
    assert.ok(Math.abs(annualized - a.cagrPct) < 0.006);
    for (const key of ['cagrPct', 'sharpeRatio', 'sortinoRatio', 'p95MaxDrawdownPct'] as const) {
      assert.equal(a[key], b[key], id + ' ' + key);
    }
  }
});

test('debt exceeding liquidation proceeds can exhaust the loop sleeve without writing off cash', () => {
  const input: PortfolioMonteCarloInput = {
    regimeFocus: 'stress', seed: 42, paths: 1000, horizonDays: 730,
    monthlyContributionUsd: 0, customWeights: { sol_loop: 100 },
  };
  const sim = runPortfolioMonteCarlo(input);
  assert.equal(custom(sim).metrics.p05EndUsd, 0);
  assert.equal(custom(sim).metrics.p95MaxDrawdownPct, 100);
  assert.ok(sim.portfolios.find(p => p.id === 'safe_vaults')!.metrics.p05EndUsd > 0);
  const withDeposits = custom(runPortfolioMonteCarlo({ ...input, monthlyContributionUsd: 100 }));
  assert.ok(withDeposits.metrics.p05EndUsd > 0);
  assert.equal(withDeposits.metrics.p95MaxDrawdownPct, 100);
});

test('net loop carry affects only levered exposure, with no second credit for JLP changes', () => {
  const input = { paths: 400, seed: 503, customWeights: { sol_loop: 100 } };
  const low = runPortfolioMonteCarlo({ ...input, marketYields: { solLoopNetApyPct: 12 } });
  const high = runPortfolioMonteCarlo({ ...input, marketYields: { solLoopNetApyPct: 55 } });
  assert.ok(custom(low).metrics.medianEndUsd < custom(high).metrics.medianEndUsd);
  const cash = (sim: PortfolioMonteCarloResponse) => sim.portfolios.find(p => p.id === 'safe_vaults');
  assert.deepEqual(cash(low)?.metrics, cash(high)?.metrics);
  const marketYields = { jlpFeeApyPct: 9, solStakingApyPct: 5 };
  const derived = custom(runPortfolioMonteCarlo({ ...input, marketYields }));
  const net = derived.allocations[0]!.expectedApyPct;
  assert.ok(net < CALIBRATED_BASELINE_YIELDS.solLoopNetApyPct);
  const explicit = runPortfolioMonteCarlo({ ...input, marketYields: { ...marketYields, solLoopNetApyPct: net } });
  assert.deepEqual(custom(explicit).metrics, derived.metrics);
});

test('search compares supplied fractional custom and wallet mixes on the full requested sample', () => {
  const input = { paths: 200, seed: 1 };
  const weights = { stable_yield: 44.1, sol_staking: 0, jlp_fees: 40.9, sol_loop: 15 };
  const given = custom(runPortfolioMonteCarlo({ ...input, customWeights: weights })).metrics.cleanWinProbPct;
  const a = optimizePortfolioMix({ ...input, customWeights: weights });
  const b = optimizePortfolioMix({ ...input, currentWalletWeights: weights });
  for (const result of [a, b]) {
    assert.ok(result.optimizedCleanWinProbPct >= given);
    assert.equal(result.simulation.pathsPerPortfolio, input.paths);
    const replay = runPortfolioMonteCarlo({ ...input, customWeights: result.optimizedWeights });
    assert.deepEqual(custom(replay).metrics, custom(result.simulation).metrics);
  }
  const both = optimizePortfolioMix({ ...input, currentWalletWeights: weights, customWeights: weights });
  assert.equal(both.candidatesEvaluated, a.candidatesEvaluated);
});

test('validation replays the same two frozen mixes and reports reversals as well as ties', () => {
  for (const seed of [1, 5, 6, 7, 0xffffffff]) {
    const input = { paths: 200, seed };
    const result = optimizePortfolioMix(input);
    const { validation: v } = result;
    assert.notEqual(v.seed, seed);
    assert.equal(v.paths, input.paths);
    const replay = runPortfolioMonteCarlo({ ...input, seed: v.seed, customWeights: result.optimizedWeights });
    const baseline = replay.portfolios.find(p => p.id === result.baselineBestPortfolioId)!;
    assert.equal(v.optimizedCleanWinProbPct, custom(replay).metrics.cleanWinProbPct);
    assert.equal(v.baselineCleanWinProbPct, baseline.metrics.cleanWinProbPct);
    assert.equal(v.deltaCleanWinProbPct, (v.optimizedOnlyWins - v.baselineOnlyWins) / 2);
    assert.equal(v.deltaCleanWinProbPct, v.optimizedCleanWinProbPct - v.baselineCleanWinProbPct);
    if (seed === 5) {
      assert.ok(result.deltaCleanWinProbPct > 0);
      assert.ok(v.deltaCleanWinProbPct < 0);
    }
    if (seed === 6) assert.equal(v.optimizedOnlyWins + v.baselineOnlyWins, 0);
  }
});

test('a stretch goal cannot be easier than the requested 300% target', () => {
  const sim = runPortfolioMonteCarlo({ seed: 14, paths: 200, targetReturnPct: 300 });
  const stretch = sim.bestScenarioByGoal.find(g => g.goalLabel === 'High-Upside Target')!;
  assert.match(stretch.summary, /\+420%/);
  assert.ok(stretch.winRatePct <= Math.max(...sim.portfolios.map(p => p.metrics.goalSuccessProbPct)));
});

// [MOCK / SYNTHETIC] Two public-vault shaped fixtures plus one duplicate.
function earnRate(symbol: string, bps: number) {
  return {
    symbol: 'jl' + symbol, address: 'receipt-' + symbol, assetAddress: 'asset-' + symbol,
    decimals: 6, totalAssets: '10000000000000', totalRate: String(bps),
    asset: { symbol, price: '1', decimals: 6 },
  };
}

test('public-rate calibration deduplicates blends and uses the middle of two low rates', async () => {
  const fetchFn: typeof fetch = async url => {
    if (!String(url).includes('earn/tokens')) throw new Error('Fixture unavailable');
    return Response.json([earnRate('USDC', 100), earnRate('USDT', 300), earnRate('USDC', 100)]);
  };
  const input = { useLiveRates: true, fetchFn, paths: 200, seed: 11 };
  const result = await optimizeLivePortfolioMix(input);
  const summary = result.simulation.liveRatesSummary!;
  assert.equal(summary.source, 'live_solana_vaults');
  assert.equal(summary.ratesCount, 2);
  assert.deepEqual(summary.degradedSources, ['kamino_kvaults']);
  assert.match(summary.note, /Missing quotes from Kamino vaults/);
  const stable = result.simulation.portfolios.find(p => p.id === 'safe_vaults')!.allocations[0]!;
  const apy = (apr: number) => Math.round(Math.expm1(apr) * 10_000) / 100;
  const expected = Math.round(((apy(0.01) + apy(0.03)) / 2) * 100) / 100;
  assert.equal(stable.expectedApyPct, expected);
  const replay = optimizePortfolioMix({ ...input, marketYields: { stableYieldApyPct: expected } });
  assert.deepEqual(result.optimizedWeights, replay.optimizedWeights);
  assert.deepEqual(result.validation, replay.validation);
  const supplied = await runLivePortfolioMonteCarlo({ ...input, marketYields: { stableYieldApyPct: 1.2 } });
  assert.equal(supplied.liveRatesSummary?.ratesCount, 0);
  assert.notEqual(supplied.dataSource, 'live_solana_vaults');
});

test('failed calibration explicitly reverts to the seeded baseline, including the validation sample', async () => {
  const input = { seed: 25, paths: 333 };
  const baseline = optimizePortfolioMix(input);
  const failed = await optimizeLivePortfolioMix({
    ...input, useLiveRates: true, fetchFn: async () => { throw new Error('Fixture failed'); },
  });
  assert.equal(failed.simulation.liveRatesSummary?.source, 'calibrated_baseline_fallback');
  assert.equal(failed.simulation.liveRatesSummary?.ratesCount, 0);
  assert.equal(failed.simulation.liveRatesSummary?.fetchedAt, null);
  assert.deepEqual(failed.simulation.liveRatesSummary?.degradedSources, ['jupiter_earn_vaults', 'kamino_kvaults']);
  assert.deepEqual(failed.optimizedWeights, baseline.optimizedWeights);
  assert.deepEqual(failed.validation, baseline.validation);
});

test('a cached vault rate keeps its original observation time until an actual refresh', async t => {
  clearSolanaVaultsCaches();
  t.after(clearSolanaVaultsCaches);
  let requests = 0;
  // An injected fetchFn bypasses the production cache. Mock the global transport instead.
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests++;
    if (String(url).includes('earn/tokens')) return Response.json([earnRate('USDC', 450)]);
    throw new Error('Fixture unavailable');
  });
  let now = Date.parse('2026-01-01T00:00:00Z');
  const nowMs = () => now;
  const first = await fetchSolanaVaults({ nowMs });
  assert.equal(first.cacheHit, false);
  assert.equal(first.fetchedAt, new Date(now).toISOString());
  assert.ok(first.vaults.length > 0 && requests > 0);
  const firstCount = requests;
  now += 30_000;
  const cached = await fetchSolanaVaults({ nowMs });
  assert.equal(cached.cacheHit, true);
  assert.equal(cached.fetchedAt, first.fetchedAt);
  const sim = await runLivePortfolioMonteCarlo({ useLiveRates: true, paths: 200 });
  assert.equal(sim.liveRatesSummary?.source, 'live_solana_vaults');
  assert.equal(sim.liveRatesSummary?.fetchedAt, first.fetchedAt);
  assert.equal(requests, firstCount);
  const renewed = await fetchSolanaVaults({ nowMs, refresh: true });
  assert.equal(renewed.cacheHit, false);
  assert.equal(renewed.fetchedAt, new Date(now).toISOString());
  assert.ok(requests > firstCount);
});

test('optimizer summary, chart, wallet comparison and joint win count use the same selected mix', () => {
  const input = { seed: 111, paths: 500, currentWalletWeights: { stable_yield: 100 } };
  const result = optimizePortfolioMix(input);
  const sim = result.simulation;
  const selected = custom(sim);
  assert.equal(result.optimizedCleanWinProbPct, 47.2);
  assert.equal(sim.bestRecommendation.selectionBasis, 'goal_and_drawdown');
  assert.equal(sim.bestRecommendation.cleanWinHits, 236);
  assert.equal(sim.bestRecommendation.portfolioId, selected.id);
  assert.deepEqual(sim.portfolios.filter(p => p.isRecommended), [selected]);
  assert.equal(sim.portfolios[0], selected);
  const wallet = sim.currentWalletComparison!;
  assert.equal(wallet.vsRecommended.deltaCleanWinProbPct,
    Number((wallet.metrics.cleanWinProbPct - selected.metrics.cleanWinProbPct).toFixed(1)));
  assert.match(wallet.vsRecommended.headline, /percentage point/);
  const ordinary = runPortfolioMonteCarlo({ ...input, customWeights: result.optimizedWeights });
  assert.equal(ordinary.bestRecommendation.selectionBasis, 'profile_score');
  assert.equal(ordinary.bestRecommendation.portfolioId, 'jlp_fee_harvester');
  assert.deepEqual(selected.metrics, custom(ordinary).metrics);
});

test('zero joint hits have no positive recommendation headline in normal and optimized reports', () => {
  const input = { horizonDays: 7, targetReturnPct: 300, maxDrawdownTolerancePct: 2, paths: 200 };
  const result = optimizePortfolioMix(input);
  assert.equal(result.optimizedCleanWinProbPct, 0);
  assert.match(result.headline, /No tested mix/);
  for (const sim of [result.simulation, runPortfolioMonteCarlo(input)]) {
    assert.equal(sim.bestRecommendation.cleanWinHits, 0);
    assert.match(sim.bestRecommendation.headline, /did not reach/);
    assert.doesNotMatch(sim.bestRecommendation.headline, /best|protect|strong/i);
  }
});

test('monthly suggestions stop at the slider cap and reprice the exact amount a user can apply', () => {
  const common = { principalUsd: 25_000, targetReturnPct: 25, paths: 200 };
  const atCap = runPortfolioMonteCarlo({ ...common, monthlyContributionUsd: 10_000 });
  assert.ok(!atCap.winningLevers.some(l => l.id === 'boost_monthly_dca'));
  for (const monthlyContributionUsd of [8_000, 9_990]) {
    const old = runPortfolioMonteCarlo({ ...common, monthlyContributionUsd });
    const boost = old.winningLevers.find(l => l.id === 'boost_monthly_dca')!;
    assert.equal(boost.patch.monthlyContributionUsd, 10_000);
    assert.match(boost.title, /\$10,000/);
    assert.equal(boost.deltaGoalSuccessProbPct, Number((
      atCap.bestRecommendation.goalSuccessProbPct - old.bestRecommendation.goalSuccessProbPct
    ).toFixed(1)));
    if (monthlyContributionUsd === 8_000) assert.match(boost.impactSummary, /percentage point/);
    else assert.match(boost.title, /\+\$10 /);
  }
});

test('SOL and JLP lending quotes cannot enter staking or perpetual fee assumptions', async () => {
  const lendingOnly: typeof fetch = async url => {
    if (String(url).includes('/reserves/metrics')) return Response.json([{
      liquidityToken: 'SOL', liquidityTokenMint: SOLANA_WSOL_MINT,
      totalSupplyUsd: 20_000_000, supplyApy: 0.109, borrowApy: 0.12,
    }]);
    if (String(url).includes('earn/tokens')) return Response.json([earnRate('JLP', 1500)]);
    if (String(url).includes('yields.llama.fi')) return Response.json({
      data: [{ chain: 'Solana', project: 'kamino-lend', symbol: 'JitoSOL', tvlUsd: 9_000_000, apy: 12 }],
    });
    throw new Error('Fixture unavailable');
  };
  const vaults = await fetchSolanaVaults({ fetchFn: lendingOnly });
  assert.ok(!vaults.vaults.some(v => v.id === 'turgalium-vault:sol-lst' || v.id === 'turgalium-vault:vol-harvest'));
  const input = { paths: 200, useLiveRates: true };
  const none = await runLivePortfolioMonteCarlo({ ...input, fetchFn: lendingOnly });
  assert.equal(none.dataSource, 'calibrated_baseline_fallback');
  assert.equal(none.liveRatesSummary?.ratesCount, 0);
  assert.deepEqual(none.portfolios, runPortfolioMonteCarlo(input).portfolios);
  const withStaking = await runLivePortfolioMonteCarlo({ ...input, fetchFn: async url => {
    if (String(url).includes('sanctum.so')) return Response.json({ apys: {
      [SOLANA_WSOL_MINT]: 0.109, [SOLANA_JUPSOL_MINT]: 0.054,
    } });
    return lendingOnly(url);
  } });
  assert.equal(withStaking.liveRatesSummary?.ratesCount, 1);
  assert.equal(custom(withStaking).allocations.find(a => a.key === 'sol_staking')?.expectedApyPct, 5.4);
});

test('missing yield categories disclose baseline assumptions even if both vault endpoints responded', async () => {
  const fetchFn: typeof fetch = async url => {
    if (String(url).includes('earn/tokens')) return Response.json([earnRate('USDC', 100)]);
    if (String(url).endsWith('/kvaults/vaults')) return Response.json([]);
    throw new Error('Fixture unavailable');
  };
  const input = { useLiveRates: true, paths: 200, fetchFn };
  const summary = (await runLivePortfolioMonteCarlo(input)).liveRatesSummary!;
  assert.equal(summary.ratesCount, 1);
  assert.equal(summary.degradedSources, undefined);
  assert.deepEqual(summary.baselineSleeves, ['sol_staking', 'jlp_fees']);
  assert.match(summary.note, /model assumptions for SOL staking, JLP fees/);
  const manual = await runLivePortfolioMonteCarlo({ ...input, marketYields: { solStakingApyPct: 4.5 } });
  assert.deepEqual(manual.liveRatesSummary?.baselineSleeves, ['jlp_fees']);
});
