import { fetchRealSolHistoricalSeries, runSolHistoricalBacktest } from '../src/solana/sol-historical-backtest.ts';
import { percent, runReplay } from './backtest-io.mjs';

await runReplay({
  name: 'sol',
  fetchInputs: () => fetchRealSolHistoricalSeries({ forceRefresh: true }),
  calculate(data) {
    if (!Array.isArray(data?.series) || !data.marketExtras ||
        !Array.isArray(data.degradedSources) || !data.degradedSources.every((s) => typeof s === 'string')) {
      throw new Error('Expected a SOL snapshot containing series, marketExtras and degradedSources.');
    }
    return runSolHistoricalBacktest(data.series, data.degradedSources, data.marketExtras);
  },
  summarize(r) {
    console.log(`SOL backtest · ${r.startDate} to ${r.endDate} · ${r.totalDays} closes / ${r.elapsedDays} returns`);
    console.log(`Kamino borrowing · ${r.dataQuality.kaminoBorrowObservedDays} observed / ${r.dataQuality.kaminoBorrowEstimatedDays} estimated / ${r.dataQuality.kaminoBorrowProvidedDays} supplied`);
    for (const notice of r.degradedSources) console.log('Coverage ·', notice);
    console.table(r.allStrategies.map((s) => ({
      strategy: s.id, 'SOL CAGR': percent(s.fullHistory.cagrPct),
      'adaptive stress': percent(s.stressTest.cagrPct), 'fixed stress': percent(s.fixedExposureStress.cagrPct),
      'end SOL per 100': s.fullHistory.endSolPer100, 'USD return': percent(s.usdMetrics?.usdTotalReturnPct),
      'max USD drop': percent(s.usdMetrics?.usdMaxDrawdownPct),
    })));
    const prices = Object.entries(r.collateralSensitivity).filter(([, row]) => row);
    if (prices.length) {
      console.log('Guarded jupSOL sensitivity · only collateral valuation changes. Paired daily marks can be asynchronous.');
      console.table(prices.map(([valuation, row]) => ({
        valuation, 'end SOL per 100': row.endSolPer100, 'SOL CAGR': percent(row.cagrPct),
        'max SOL drop': percent(row.maxDrawdownPct), depleted: row.depletedOn ?? '—',
      })));
    }
    const f = r.forwardTest;
    if (f) {
      console.log(`Training through ${f.training.end} selected ${f.selectedLabel}. Held out ${f.holdout.days} days.`);
      console.table(f.rows.map((s) => ({ strategy: s.id, selected: s.id === f.selectedId, 'end SOL per 100': s.endSolPer100,
        'end USD per 10k': s.endUsdPer10k, 'max USD drop': percent(s.usdMaxDrawdownPct) })));
    } else console.log('Insufficient history for a training and holdout split.');
    const aw = r.allWeatherScorecard;
    if (aw) {
      const trend = (feed, rows) => (rows ?? []).map((s) => ({
        feed, entry: s.solEntryPct + '%', 'USD return': percent(s.base.returnPct),
        'max USD drop': percent(s.base.maxDrawdownPct), holdout: percent(s.holdout?.returnPct),
        'holdout switches': s.holdout?.switches ?? '—', 'holdout drop': percent(s.holdout?.maxDrawdownPct),
        'delay 1 day': percent(s.holdoutDelayedTrend?.returnPct), 'higher costs': percent(s.holdoutHigherCosts?.returnPct),
        'both shocks': percent(s.holdoutCombined?.returnPct),
      }));
      console.log('USD trend · timing and cost shocks in the holdout');
      console.table([...trend('Binance.US', aw.entryComparisons), ...trend('Coinbase', r.coinbaseComparison)]);
      const cash = aw.benchmarks.find((s) => s.role === 'cash_floor');
      console.log('USDC lending · full', percent(cash.endUsdPer10k / 100 - 100), '· holdout', percent(aw.holdoutCash?.returnPct));
    } else console.log('USD trend unavailable without complete SOL prices and USDC yields.');
    console.log('Modeled history. APYs approximate accrual. USDC and USDT assumed at par. No liquidation, protocol failure or network fees.');
  },
}).catch((error) => {
  console.error('SOL backtest failed:', error.message);
  process.exitCode = 1;
});
