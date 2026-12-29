import assert from 'node:assert/strict';
import test from 'node:test';
import { runSolHistoricalBacktest, type HistoricalDayRates } from '../src/solana/sol-historical-backtest.js';

// [MOCK / SYNTHETIC] Closed-form fixtures. Never use these as market evidence.
function days(n = 366, overrides: Partial<HistoricalDayRates> = {}): HistoricalDayRates[] {
  return Array.from({ length: n }, (_, i) => ({
    day: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
    jito: 6.9, jupsol: 7, msol: 7, inf: 6,
    kaminoSupply: 3, kaminoBorrow: 4, marginfiSupply: 3, marginfiBorrow: 4,
    kaminoUsdcApy: 5, solPriceUsd: 100, btcPriceUsd: 50000,
    ...overrides,
  }));
}

test('366 marks give 365 returns, all curves open at par and cash compounds exactly once', () => {
  const r = runSolHistoricalBacktest(days());
  assert.equal(r.totalDays, 366);
  assert.equal(r.elapsedDays, 365);
  assert.equal(r.window1Range.days + r.window2Range.days, 365);
  assert.equal(r.window1Range.end, r.window2Range.start);
  for (const s of r.allStrategies) {
    assert.deepEqual(s.equityCurve[0], { day: '2024-01-01', sol: 100, usd: 10000 });
    assert.deepEqual(s.fullHistory, s.last365d);
    assert.equal(s.fullHistory.totalReturnPct, s.fullHistory.cagrPct);
    const row = r.solYieldScorecard.rows.find((q) => q.id === s.id);
    if (row) {
      assert.equal(row.fullSolCagrPct, s.fullHistory.cagrPct);
      assert.equal(row.maxSolDrawdownPct, s.fullHistory.maxDrawdownPct);
      assert.equal(row.stressSolCagrPct, s.stressTest.cagrPct);
      assert.equal(row.fixedStressSolCagrPct, s.fixedExposureStress.cagrPct);
    }
  }
  const aw = r.allWeatherScorecard!;
  for (const row of [aw.strategy, ...aw.benchmarks]) assert.equal(row.usdCurve[0]!.usd, 10000);
  assert.equal(aw.strategy.endUsdPer10k, 10500);
  assert.equal(aw.strategy.calmarRatio, null);
  assert.equal(aw.strategy.flips, 0);
  assert.equal(aw.cycleSplit.peakDate, null);
  assert.equal(aw.cycleSplit.splitMode, 'walk_forward_halves');
  assert.equal(r.solYieldScorecard.cycleSplit.peakSolUsd, null);
  assert.equal(aw.benchmarks.find((row) => row.id === 'bench-legacy-native-sol')!.endUsdPer10k,
    r.legacyBenchmarks.find((row) => row.id === 'legacy-native-validator')!.usdMetrics!.endUsdPer10k);
});

test('leveraged interest debits the effective daily cost on the debt, including extreme spikes', () => {
  const values = [30, 70, 120].map((kaminoBorrow) => {
    const r = runSolHistoricalBacktest(days(366, { kaminoBorrow }));
    const control = r.allStrategies.find((s) => s.id === 'static-kamino-jupsol-6x')!;
    const dailyFactor = 6 * 1.07 ** (1 / 365) - 5 * (1 + kaminoBorrow / 100) ** (1 / 365);
    const expected = 100 * (1 - 6 * 0.000066) * dailyFactor ** 365;
    assert.equal(control.fullHistory.endSolPer100, Number(expected.toFixed(2)));
    assert.equal(control.fullHistory.cagrPct, Number((expected - 100).toFixed(2)));
    assert.equal(control.stressTest.cagrPct, control.fixedExposureStress.cagrPct);
    return control.fullHistory.endSolPer100;
  });
  assert.deepEqual(values, [40.34, 10.47, 2.85]);
});

test('window attribution preserves open positions, fees and hold counters across a split', () => {
  const r = runSolHistoricalBacktest(days(731));
  const carry = r.allStrategies.find((s) => s.id === 'tg-sol-ema-jupsol-7_5x')!;
  assert.equal(carry.fullHistory.flips, 1);
  assert.equal(carry.last365d.flips, 0);
  assert.equal(carry.last365d.loopTimePct, 100);
  assert.equal(carry.walkForward.window2CagrPct, carry.last365d.cagrPct);
  const secondYear = (7.5 * 1.07 ** (1 / 365) - 6.5 * 1.04 ** (1 / 365)) ** 365;
  assert.equal(carry.last365d.endSolPer100, Number((100 * secondYear).toFixed(2)));
  const combined = (1 + carry.walkForward.window1CagrPct / 100) * (1 + carry.walkForward.window2CagrPct / 100);
  assert.ok(Math.abs(combined * 100 - carry.fullHistory.endSolPer100) < 0.02);
});

test('no clipping to a fabricated interior peak and no duplicate, gapped or invalid days', () => {
  for (const sign of [-1, 1]) {
    const s = days(60).map((r, i) => ({ ...r, solPriceUsd: 100 + i * sign }));
    const result = runSolHistoricalBacktest(s);
    assert.equal(result.allWeatherScorecard!.cycleSplit.peakSolUsd, null);
    assert.equal(result.solYieldScorecard.cycleSplit.splitMode, 'walk_forward_halves');
    assert.equal(result.forwardTest, null);
  }
  for (const patch of [
    { day: '2024-01-01' }, { day: '2024-01-03' }, { day: '2024-02-31' },
    { jupsol: NaN }, { msol: -100 }, { solPriceUsd: Infinity }, { kaminoUsdcApy: -120 },
    { kaminoBorrow: NaN }, { btcPriceUsd: 0 },
  ]) {
    const s = days(64);
    Object.assign(s[1]!, patch);
    assert.throws(() => runSolHistoricalBacktest(s), /consecutive|invalid/i);
  }
  const incomplete = days(70);
  delete incomplete[34]!.solPriceUsd;
  const r = runSolHistoricalBacktest(incomplete);
  assert.equal(r.marketBenchmark, null);
  assert.equal(r.allWeatherScorecard, null);
  assert.equal(r.dataQuality.missingSolPriceDays, 1);
});

test('no retroactive selection from holdout returns, prices, costs or market peaks', () => {
  const rates = days(301);
  const before = runSolHistoricalBacktest(rates).forwardTest!;
  assert.equal(before.training.days, 200);
  assert.equal(before.holdout.days, 100);
  assert.equal(before.training.end, before.holdout.start);
  const future = rates.map((r, i) => i <= 200 ? r : {
    ...r, jupsol: 0.2, jito: 40, solPriceUsd: 333 - i, kaminoSupply: 50, kaminoBorrow: 85,
  });
  const after = runSolHistoricalBacktest(future).forwardTest!;
  assert.equal(before.selectedId, after.selectedId);
  assert.deepEqual(before.candidates, after.candidates);
  assert.notDeepEqual(before.rows, after.rows);
  for (const row of after.rows) {
    assert.equal(row.curve[0]!.sol, 100);
    assert.equal(row.curve[0]!.day, after.holdout.start);
    assert.equal(row.curve.at(-1)!.day, after.holdout.end);
    assert.ok(row.fixedStressEndSolPer100 <= row.endSolPer100);
  }
  const noRiskCandidate = runSolHistoricalBacktest(days(151, { jupsol: -70, jito: -60, msol: -50, kaminoSupply: -60, marginfiSupply: -60 }));
  assert.equal(noRiskCandidate.forwardTest!.selectedId, 'legacy-idle-sol');
});

test('adaptive stress alone cannot promote an underperformer and missing venues never earn proxy yield', () => {
  const series = days().map((r, i) => ({ ...r, kaminoBorrow: i % 15 === 14 ? 11.5 : 6.2 }));
  const res = runSolHistoricalBacktest(series);
  const ema = res.allStrategies.find((r) => r.id === 'tg-sol-ema-jupsol-7_5x')!;
  const passive = res.allStrategies.find((r) => r.id === 'spot-jitosol-1x')!;
  assert.ok(ema.fullHistory.cagrPct < passive.fullHistory.cagrPct);
  assert.ok(ema.stressTest.cagrPct > passive.fullHistory.cagrPct);
  assert.ok(ema.fixedExposureStress.cagrPct < ema.fullHistory.cagrPct);
  assert.equal(ema.condensation.status, 'pruned');
  assert.equal(res.solYieldScorecard.gates.find((g) => g.id === 'survives_3x_stress')!.passed, false);
  const unavailable = (value: number) => series.map((r, i) => i < 10 ? { ...r, marginfiSupply: 20 } :
    { ...r, marginfiAvailable: false, marginfiSupply: value, marginfiBorrow: value, infAvailable: false, inf: value });
  const low = runSolHistoricalBacktest(unavailable(0));
  const high = runSolHistoricalBacktest(unavailable(111));
  assert.equal(low.allStrategies.some((s) => s.id === 'spot-inf-1x'), false);
  assert.deepEqual(low.allStrategies, high.allStrategies);
  assert.deepEqual(low.forwardTest, high.forwardTest);
  assert.deepEqual(low.allWeatherScorecard, high.allWeatherScorecard);
  assert.deepEqual(low.regimeStatsLast365d, high.regimeStatsLast365d);
});

test('a fresh USD switch starts unlevered, pays entry and exit fees, and leaves unrotated cash intact', () => {
  // A price jump known at close 9 enables entry for interval 10. Then a fall
  // forces the strategy out before it could re-enter leverage.
  const s = days(61, { kaminoUsdcApy: 0 }).map((r, i) => ({
    ...r, solPriceUsd: i < 9 ? 100 : i === 9 ? 150 : 70,
  }));
  const aw = runSolHistoricalBacktest(s).allWeatherScorecard!;
  const [full, half] = aw.entryComparisons;
  const firstSol = (10000 * 0.999 / 150) * (1 - 0.000066) * 1.07 ** (1 / 365);
  assert.equal(aw.strategy.usdCurve[9]!.usd, 10000);
  assert.equal(aw.strategy.usdCurve[10]!.usd, Number((firstSol * 70).toFixed(2)));
  assert.equal(half!.usdCurve[10]!.usd, Number((5000 + firstSol * 35).toFixed(2)));
  const exit = aw.strategy.usdCurve.findIndex((v, i, a) => i > 10 && v.usd < a[i - 1]!.usd);
  assert.ok(exit === 11 || exit === 12);
  const expected = firstSol * 1.07 ** ((exit - 11) / 365) * (1 - 0.000066) * 70 * 0.999;
  assert.equal(full!.base.endUsdPer10k, Number(expected.toFixed(2)));
  assert.equal(full!.base.switches, 2);
  assert.ok(half!.base.maxDrawdownPct < full!.base.maxDrawdownPct);
  assert.ok(full!.higherCosts.endUsdPer10k < full!.base.endUsdPer10k);
  assert.equal(full!.delayedTrend.endUsdPer10k > full!.base.endUsdPer10k, true);
  assert.equal(full!.holdout, null);
});

test('training drawdown is screened at full precision, before presentation rounding', () => {
  const jupsol = -2.8982339382409905;
  const worstDrop = (1 - (1 - 3 * 0.000066) * (1 + jupsol / 100) ** (60 / 365)) * 100;
  assert.ok(worstDrop > 0.5 && worstDrop < 0.505);
  const f = runSolHistoricalBacktest(days(91, { jupsol })).forwardTest!;
  assert.equal(f.candidates.find((row) => row.id === 'spot-jupsol-1x')!.eligible, false);
});

test('switch dates identify the decision close, not the following accrual date', () => {
  const rows = days(100).map((r, i) => ({ ...r, solPriceUsd: i < 9 ? 100 : 180 }));
  const r = runSolHistoricalBacktest(rows);
  assert.equal(r.solYieldScorecard.liveSignal.lastFlipDate, rows[6]!.day);
  assert.equal(r.allWeatherScorecard!.liveSignal.lastFlipDate, rows[9]!.day);
  assert.equal(r.allWeatherScorecard!.liveSignal.daysInCurrentRegime, 90);
});

test('unchanged signals last one day per interval and return gaps are percentage points', () => {
  const r = runSolHistoricalBacktest(days(91, { jupsol: 4, kaminoBorrow: 4 }));
  assert.equal(r.solYieldScorecard.liveSignal.lastFlipDate, null);
  assert.equal(r.solYieldScorecard.liveSignal.daysInCurrentMode, 90);
  assert.equal(r.allWeatherScorecard!.liveSignal.lastFlipDate, null);
  assert.equal(r.allWeatherScorecard!.liveSignal.daysInCurrentRegime, 90);
  assert.match(r.allWeatherScorecard!.gates.find((g) => g.id === 'beats_cash_floor')!.summary, /[+]0[.]00 pp/);
});

test('marked collateral replaces staking APY, keeps prior decisions and prices the leveraged loss once', () => {
  const rows = days(366, { kaminoBorrow: 0, jupSolOracleRatio: 1, jupSolReserveRatio: 1 });
  // The unchanged spread deploys 7.5× after six days, with a 0.66 bp cost per leg.
  for (let i = 30; i < rows.length; i++) rows[i].jupSolReserveRatio = 0.99;
  const r = runSolHistoricalBacktest(rows);
  const fees = (1 - 0.000066) * (1 - 6.5 * 0.000066);
  assert.equal(r.collateralSensitivity.oracle?.endSolPer100, Number((100 * fees).toFixed(2)));
  const marked = r.collateralSensitivity.reserve!;
  assert.equal(marked.endSolPer100, Number((100 * fees * 0.925).toFixed(2)));
  assert.equal(marked.maxDrawdownPct, Number((100 * (1 - fees * 0.925)).toFixed(2)));
  assert.equal(marked.depletedOn, null);
  rows[40].jupSolReserveRatio = 0.65;
  const shock = runSolHistoricalBacktest(rows);
  assert.deepEqual(shock.collateralSensitivity.reserve, {
    endSolPer100: 0, cagrPct: -100, maxDrawdownPct: 100, depletedOn: rows[40].day,
  });
  assert.deepEqual(shock.collateralSensitivity.oracle, r.collateralSensitivity.oracle);
  assert.deepEqual(shock.allStrategies, r.allStrategies);
  assert.deepEqual(shock.forwardTest, r.forwardTest);
  assert.deepEqual(shock.allWeatherScorecard, r.allWeatherScorecard);
  rows[0].jupSolOracleRatio = 0;
  assert.throws(() => runSolHistoricalBacktest(rows), /Invalid jupSolOracleRatio/);
});
