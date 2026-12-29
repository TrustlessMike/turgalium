import { fetchPortfolioHistory } from '../src/solana/portfolio-history-data.ts';
import { parseHistoricalWeights, runPortfolioHistoricalBacktest } from '../src/solana/portfolio-historical-backtest.ts';
import { percent, runReplay } from './backtest-io.mjs';

await runReplay({
  name: 'portfolio',
  options: { start: { type: 'string' }, end: { type: 'string' }, weights: { type: 'string' } },
  usage: `
  [--start YYYY-MM-DD --end YYYY-MM-DD] [--weights 35,25,25,15]
Dates are inclusive and only apply when downloading. Weights specify lending, staking, JLP and growth percentages.`,
  fetchInputs: async ({ start, end }) => ({
    series: await fetchPortfolioHistory({ startDate: start, endDate: end }),
  }),
  calculate(data, { input, start, end, weights }) {
    if (input !== undefined && (start !== undefined || end !== undefined)) throw new Error('An offline snapshot already fixes the dates.');
    const allocation = weights === undefined ? undefined : parseHistoricalWeights(weights);
    return runPortfolioHistoricalBacktest(data?.series, allocation, input === undefined ? 'kamino_daily_reserve_metrics' : 'provided_series');
  },
  summarize(r) {
    console.log('Source ·', r.source);
    console.log(r.method);
    console.log(r.loopModel);
    console.log('Half risk moves half of each non-USDC allocation into USDC lending.');
    for (const p of r.periods) {
      console.log(p.start, 'to', p.end, '·', p.days, 'days', p.days === r.finalThirdDays ? '· final third' : '');
      console.table(p.results.map((s) => ({
        portfolio: s.id, return: percent(s.base.returnPct), 'max drop': percent(s.base.maxDrawdownPct),
        stress: percent(s.higherCosts.returnPct), 'half risk': percent(s.halfRisk.returnPct),
        'half max drop': percent(s.halfRisk.maxDrawdownPct), 'half stress': percent(s.halfRiskHigherCosts.returnPct),
        'debt exits': s.base.defensiveExits, liquidations: s.base.liquidations,
      })));
    }
  },
}).catch((error) => {
  console.error('Portfolio backtest failed:', error.message);
  process.exitCode = 1;
});
