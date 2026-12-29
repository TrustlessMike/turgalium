import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateKaminoSolBorrowFromSupply,
  estimateMarginfiSolBorrowFromSupply,
  runSolHistoricalBacktest,
  type HistoricalDayRates,
} from '../src/solana/sol-historical-backtest.js';

/**
 * Deterministic 400-day two-regime fixture mirroring real Solana cycles:
 *  - Days 0..199 (Window 1 - Low-borrow calm): Kamino supply ~3.2% (borrow ~4.5%) vs jupSOL ~7.2%
 *  - Days 200..399 (Window 2 - High-borrow crunch): Kamino supply oscillates 5.5%..18% (borrow 7.3%..22.7%) vs jupSOL ~5.8%
 */
function buildTwoRegimeSeries(): HistoricalDayRates[] {
  const out: HistoricalDayRates[] = [];
  const baseMs = Date.parse('2025-10-01T00:00:00Z');
  for (let i = 0; i < 400; i++) {
    const day = new Date(baseMs + i * 86_400_000).toISOString().slice(0, 10);
    const isCrunch = i >= 200;
    const wave = Math.sin(i / 14);
    const spike = isCrunch && i % 35 >= 10 && i % 35 <= 18 ? 9.5 : 0;

    const jupsol = isCrunch ? 5.8 + 0.15 * wave : 7.2 + 0.2 * wave;
    const msol = isCrunch ? 5.7 + 0.8 * Math.sin(i * 0.9) : 7.0 + 0.9 * Math.sin(i * 0.9);
    const jito = isCrunch ? 5.3 + 0.15 * wave : 6.7 + 0.2 * wave;
    const inf = isCrunch ? 5.75 + 0.1 * wave : 7.1 + 0.1 * wave;
    const kaminoSupply = isCrunch ? 5.2 + 0.6 * wave + spike : 3.1 + 0.35 * wave;
    const marginfiSupply = isCrunch ? 5.5 + 0.5 * wave + spike * 0.85 : 3.5 + 0.35 * wave;
    // Realistic SOL USD price path: starts $140, rallies to $220 mid-W1, crashes to $60 in W2
    const solPriceUsd = i < 120 ? 140 + (80 * i) / 120 : Math.max(58, 220 - ((160 * (i - 120)) / 280));
    const kaminoUsdcApy = isCrunch ? 4.8 + 0.4 * wave : 3.9 + 0.3 * wave;
    const btcPriceUsd = i < 140 ? 90_000 + (30_000 * i) / 140 : Math.max(58_000, 120_000 - ((60_000 * (i - 140)) / 260));
    const spyPriceUsd = 560 + (110 * i) / 399;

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
      solPriceUsd,
      kaminoUsdcApy,
      btcPriceUsd,
      spyPriceUsd,
    });
  }
  return out;
}

test('estimateKaminoSolBorrowFromSupply & estimateMarginfiSolBorrowFromSupply are strictly monotonic and match live ratios', () => {
  const kamCalm = estimateKaminoSolBorrowFromSupply(3.37);
  assert.ok(kamCalm > 4.5 && kamCalm < 4.9, `expected ~4.66% Kamino borrow, got ${kamCalm}`);
  const mfiCalm = estimateMarginfiSolBorrowFromSupply(4.46);
  assert.ok(mfiCalm > 5.0 && mfiCalm < 5.3, `expected ~5.13% Marginfi borrow, got ${mfiCalm}`);

  // Strict monotonicity across all utilization levels (no piecewise step drops)
  const pts = [1, 3.4, 4.4, 4.5, 4.6, 7.9, 8.0, 8.1, 15, 30];
  for (let i = 1; i < pts.length; i++) {
    assert.ok(estimateKaminoSolBorrowFromSupply(pts[i]!) > estimateKaminoSolBorrowFromSupply(pts[i - 1]!));
    assert.ok(estimateMarginfiSolBorrowFromSupply(pts[i]!) > estimateMarginfiSolBorrowFromSupply(pts[i - 1]!));
  }
});

test('runSolHistoricalBacktest fails closed on <60 days and has zero day-0 look-ahead bias', () => {
  const shortSeries = buildTwoRegimeSeries().slice(0, 59);
  assert.throws(() => runSolHistoricalBacktest(shortSeries, []), /at least 60/i);

  // Day-0 zero look-ahead check: mutating day-0 Kamino supply/borrow spike must NOT alter day-0 equity
  // (because dynamic strategies enter 1x jupSOL spot unconditionally on day 0 without peeking at day-0 lending rates).
  const baseSeries = buildTwoRegimeSeries();
  const mutatedSeries = baseSeries.map((r, i) =>
    i === 0 ? { ...r, kaminoSupply: 45.0, kaminoBorrow: 56.0, marginfiSupply: 45.0, marginfiBorrow: 52.0 } : r,
  );
  const baseRes = runSolHistoricalBacktest(baseSeries, []);
  const mutRes = runSolHistoricalBacktest(mutatedSeries, []);
  for (const id of ['tg-sol-regime-flip', 'tg-sol-ema-jupsol-7_5x', 'tg-sol-zerolev-flip'] as const) {
    const b0 = baseRes.allStrategies.find((s) => s.id === id)!.equityCurve[0]!.sol;
    const m0 = mutRes.allStrategies.find((s) => s.id === id)!.equityCurve[0]!.sol;
    assert.equal(b0, m0, `${id} day-0 equity leaked future/day-0 borrow rates: ${b0} vs ${m0}`);
  }
});

test('runSolHistoricalBacktest condenses to top 3 SOL winners, benchmarks legacy staking + USD market return, and prunes static 6x', () => {
  const series = buildTwoRegimeSeries();
  const res = runSolHistoricalBacktest(series, [], { btcReturnPct: -45.0, ethReturnPct: -27.4 });

  assert.equal(res.totalDays, 400);
  assert.equal(res.allStrategies.length, 12);
  assert.equal(res.condensedWinners.length, 3);
  assert.equal(res.legacyBenchmarks.length, 3);
  assert.equal(res.prunedStrategies.length, 6);
  assert.ok(res.marketBenchmark !== null);
  assert.ok(res.marketBenchmark!.solSpotReturnPct < -50);

  // Verify legacy benchmark ordering: Native Validator > Coinbase 35% > Idle SOL (0%)
  const legacyNative = res.legacyBenchmarks.find((b) => b.id === 'legacy-native-validator')!;
  const legacyCex = res.legacyBenchmarks.find((b) => b.id === 'legacy-exchange-staking')!;
  const legacyIdle = res.legacyBenchmarks.find((b) => b.id === 'legacy-idle-sol')!;
  assert.ok(legacyNative.fullHistory.cagrPct > legacyCex.fullHistory.cagrPct);
  assert.ok(legacyCex.fullHistory.cagrPct > legacyIdle.fullHistory.cagrPct);
  assert.equal(legacyIdle.fullHistory.cagrPct, 0);

  // Ranks strictly monotonic by riskAdjustedScore
  for (let i = 1; i < res.allStrategies.length; i++) {
    assert.ok(res.allStrategies[i - 1]!.riskAdjustedScore >= res.allStrategies[i]!.riskAdjustedScore);
  }

  // Static 6x loops MUST lose SOL in crunch Window 2 and be pruned
  const staticJup = res.allStrategies.find((s) => s.id === 'static-kamino-jupsol-6x')!;
  const staticJito = res.allStrategies.find((s) => s.id === 'static-kamino-jitosol-6x')!;
  assert.equal(staticJup.condensation.status, 'pruned');
  assert.equal(staticJito.condensation.status, 'pruned');
  assert.ok(staticJup.walkForward.window2CagrPct < 0, `expected negative W2 CAGR for static 6x, got ${staticJup.walkForward.window2CagrPct}`);

  // All 3 condensed winners beat 1x JitoSOL, legacy native staking, Coinbase staking, AND Spot SOL market return in USD
  const bench = res.allStrategies.find((s) => s.id === 'spot-jitosol-1x')!;
  for (const w of res.condensedWinners) {
    assert.equal(w.condensation.status, 'winner');
    assert.ok(w.fullHistory.cagrPct > bench.fullHistory.cagrPct);
    assert.ok(w.alphaVsLegacy.extraSolPer100VsNativeValidator > 1.0);
    assert.ok(w.alphaVsLegacy.extraSolPer100VsExchangeStaking > 3.0);
    assert.ok(w.usdMetrics !== null && w.usdMetrics.usdAlphaVsSpotSolPct > 2.0);
    assert.ok(w.usdMetrics!.extraUsdPer10kVsLegacyNative > 0);
    assert.ok(w.walkForward.window1CagrPct > 6.5);
    assert.ok(w.walkForward.window2CagrPct > 5.3);
    assert.ok(w.stressTest.cagrPct > bench.fullHistory.cagrPct);
    assert.ok(w.fullHistory.maxDrawdownPct <= 0.5);
    assert.ok(w.equityCurve.length >= 10);
  }

  // Zero-leverage flipper has literally 0.00% drawdown and beats spot jupSOL in crunch window
  const zeroLev = res.allStrategies.find((s) => s.id === 'tg-sol-zerolev-flip')!;
  const spotJup = res.allStrategies.find((s) => s.id === 'spot-jupsol-1x')!;
  assert.equal(zeroLev.fullHistory.maxDrawdownPct, 0);
  assert.ok(zeroLev.walkForward.window2CagrPct > spotJup.walkForward.window2CagrPct);
});

test('tgSOL-AllWeather computes live signal, 5 benchmarks (incl. 50/50, BTC, SPY), 4/4 gates, zero look-ahead, and fail-closed nulls', () => {
  const series = buildTwoRegimeSeries();
  const res = runSolHistoricalBacktest(series, [], { btcReturnPct: -35.5, ethReturnPct: -27.4 });
  const aw = res.allWeatherScorecard;
  assert.ok(aw !== null, 'expected allWeatherScorecard to be computed when SOL + Kamino USDC feeds are present');

  // Live signal at end of bear leg must be BEAR_USDC_YIELD with ema30 < ema60
  assert.equal(aw.liveSignal.regime, 'BEAR_USDC_YIELD');
  assert.ok(aw.liveSignal.ema30Usd < aw.liveSignal.ema60Usd);
  assert.ok(aw.liveSignal.emaSpreadPct < 0);
  assert.ok(aw.liveSignal.daysInCurrentRegime > 10);
  assert.ok(aw.liveSignal.lastFlipDate !== null);

  // All 5 benchmark rows present: 50/50, Cash Floor, Legacy Native SOL, Spot BTC, S&P 500 SPY
  const ids = aw.benchmarks.map((b) => b.id);
  assert.deepEqual(ids, [
    'bench-50-50-staked-sol-usdc',
    'bench-kamino-usdc-cash',
    'bench-legacy-native-sol',
    'bench-spot-btc',
    'bench-sp500-spy',
  ]);

  // Strategy beats 50/50 passive benchmark, clears Kamino USDC cash floor, cuts SOL drawdown >50%, and beats BTC
  const b50 = aw.benchmarks.find((b) => b.id === 'bench-50-50-staked-sol-usdc')!;
  const bCash = aw.benchmarks.find((b) => b.id === 'bench-kamino-usdc-cash')!;
  const bSol = aw.benchmarks.find((b) => b.id === 'bench-legacy-native-sol')!;
  assert.ok(aw.strategy.fullCyclePct > b50.fullCyclePct);
  assert.ok(aw.strategy.maxDrawdownPct < b50.maxDrawdownPct);
  assert.ok(aw.strategy.fullCyclePct > bCash.fullCyclePct);
  assert.ok(aw.strategy.endSolPer10k > bSol.endSolPer10k);
  assert.equal(aw.gates.length, 4);
  assert.equal(aw.gatesPassedCount, 4);

  // Strict zero look-ahead invariance: mutating days 250..399 must NOT change any usdCurve point before day 250
  const cutoffDay = series[250]!.day;
  const futureMutated = series.map((r, i) => (i >= 250 ? { ...r, solPriceUsd: 500 } : r));
  const awMut = runSolHistoricalBacktest(futureMutated, []).allWeatherScorecard!;
  const baseBefore = aw.strategy.usdCurve.filter((pt) => pt.day < cutoffDay);
  const mutBefore = awMut.strategy.usdCurve.filter((pt) => pt.day < cutoffDay);
  assert.deepEqual(baseBefore, mutBefore, 'tgSOL-AllWeather leaked future prices into earlier equity curve points');

  // Fail-closed: missing SOL USD prices -> null scorecard
  const noSolUsd = series.map(({ solPriceUsd: _drop, ...rest }) => rest);
  assert.equal(runSolHistoricalBacktest(noSolUsd, []).allWeatherScorecard, null);

  // Fail-closed: missing Kamino USDC APY -> null scorecard (no fabricated cash yield)
  const noUsdcApy = series.map(({ kaminoUsdcApy: _drop, ...rest }) => rest);
  assert.equal(runSolHistoricalBacktest(noUsdcApy, []).allWeatherScorecard, null);

  // Fail-closed: missing BTC prices -> omits BTC row and fails macro_btc_spy gate instead of auto-passing
  const noBtc = series.map(({ btcPriceUsd: _drop, ...rest }) => rest);
  const awNoBtc = runSolHistoricalBacktest(noBtc, []).allWeatherScorecard!;
  assert.equal(awNoBtc.benchmarks.find((b) => b.id === 'bench-spot-btc'), undefined);
  assert.equal(awNoBtc.gates.find((g) => g.id === 'macro_btc_spy')!.passed, false);

  // Missing SPY prices -> omits SPY row cleanly without throwing
  const noSpy = series.map(({ spyPriceUsd: _drop, ...rest }) => rest);
  const awNoSpy = runSolHistoricalBacktest(noSpy, []).allWeatherScorecard!;
  assert.equal(awNoSpy.benchmarks.find((b) => b.id === 'bench-sp500-spy'), undefined);

  // A position held between the first and last of 80 closes spans 79 days.
  const flatSeries = series.slice(0, 80).map((r) => ({ ...r, solPriceUsd: 100 }));
  const awFlat = runSolHistoricalBacktest(flatSeries, []).allWeatherScorecard!;
  assert.equal(awFlat.strategy.flips, 0);
  assert.equal(awFlat.liveSignal.daysInCurrentRegime,
    (Date.parse(flatSeries.at(-1)!.day) - Date.parse(flatSeries[0]!.day)) / 86_400_000);
  assert.ok(!awFlat.liveSignal.recommendedAction.includes('below') && !awFlat.liveSignal.recommendedAction.includes('above'));
});

test('solYieldScorecard computes pure 100% SOL Bull vs Bear scorecard, live mode signal, 4/4 SOL hurdles, and honest fallback without SOL/USD prices', () => {
  const series = buildTwoRegimeSeries();
  const res = runSolHistoricalBacktest(series, []);
  const sy = res.solYieldScorecard;

  assert.equal(sy.strategyId, 'tg-sol-ema-jupsol-7_5x');
  assert.equal(sy.cycleSplit.splitMode, 'sol_price_cycle');
  assert.ok(sy.cycleSplit.peakSolUsd !== null && sy.cycleSplit.peakSolUsd > 200);
  assert.equal(sy.rows.length, 8);
  assert.deepEqual(
    sy.rows.map((r) => r.id),
    [
      'tg-sol-ema-jupsol-7_5x',
      'tg-sol-regime-flip',
      'tg-sol-zerolev-flip',
      'spot-jupsol-1x',
      'spot-jitosol-1x',
      'legacy-native-validator',
      'legacy-exchange-staking',
      'static-kamino-jupsol-6x',
    ],
  );

  // Primary strategy beats 1x jupSOL & 1x JitoSOL in both Bull and Bear legs, beats legacy staking, survives 3x stress, avoids static 6x blowup
  assert.equal(sy.gates.length, 4);
  assert.equal(sy.gatesPassedCount, 4);
  assert.ok(['LOOP_7_5X', 'SPOT_1X_JUPSOL'].includes(sy.liveSignal.mode));
  assert.ok(sy.liveSignal.daysInCurrentMode > 0 && sy.liveSignal.daysInCurrentMode <= series.length);

  // An unchanged holding counts the same elapsed intervals as the equity curve.
  const flatHighSupply = series.slice(0, 80).map((r) => ({ ...r, kaminoSupply: 12.0, kaminoBorrow: 15.0 }));
  const syFlat = runSolHistoricalBacktest(flatHighSupply, []).solYieldScorecard;
  assert.equal(syFlat.liveSignal.mode, 'SPOT_1X_JUPSOL');
  assert.equal(syFlat.liveSignal.daysInCurrentMode,
    (Date.parse(flatHighSupply.at(-1)!.day) - Date.parse(flatHighSupply[0]!.day)) / 86_400_000);
  assert.equal(syFlat.liveSignal.lastFlipDate, null);

  // beats_passive_lsts gate MUST fail if 1x JitoSOL beats strategy in Bear leg
  const highJitoBear = series.map((r, i) => (i >= 120 ? { ...r, jito: 13.0 } : r));
  const syHighJito = runSolHistoricalBacktest(highJitoBear, []).solYieldScorecard;
  assert.equal(syHighJito.gates.find((g) => g.id === 'beats_passive_lsts')!.passed, false);

  // Strict future causal invariance: mutating rates after day 250 must not alter earlier solCurve points
  const cutoffDay = series[250]!.day;
  const mutSeries = series.map((r, i) => (i >= 250 ? { ...r, kaminoBorrow: 45, kaminoSupply: 35 } : r));
  const syMut = runSolHistoricalBacktest(mutSeries, []).solYieldScorecard;
  const beforeBase = sy.strategy.solCurve.filter((pt) => pt.day < cutoffDay);
  const beforeMut = syMut.strategy.solCurve.filter((pt) => pt.day < cutoffDay);
  assert.deepEqual(beforeBase, beforeMut, 'solYieldScorecard leaked future borrow rates into earlier solCurve points');

  // Honest fallback when SOL/USD prices are unavailable: never fabricates a SOL peak, uses walk_forward_halves
  const noSolUsd = series.map(({ solPriceUsd: _drop, ...rest }) => rest);
  const syNoUsd = runSolHistoricalBacktest(noSolUsd, []).solYieldScorecard;
  assert.equal(syNoUsd.cycleSplit.splitMode, 'walk_forward_halves');
  assert.equal(syNoUsd.cycleSplit.peakSolUsd, null);
  assert.equal(syNoUsd.cycleSplit.bullSolPriceChangePct, null);
  assert.equal(syNoUsd.cycleSplit.bearSolPriceChangePct, null);
});
