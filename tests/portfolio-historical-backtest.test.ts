import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createTurgaliumServer } from '../src/server/app.js';
import { parseHistoricalWeights as weights, runPortfolioHistoricalBacktest as backtest } from '../src/solana/portfolio-historical-backtest.js';
import type { PortfolioHistoryDay } from '../src/solana/portfolio-history-data.js';

// [MOCK / SYNTHETIC] Deterministic prices and rates for closed-form accounting checks.
function marks(returns = 90) {
  return Array.from({ length: returns + 1 }, (_, i): PortfolioHistoryDay => ({
    day: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
    jupSolUsd: 100, jlpUsd: 100, usdcUsd: 1, debtUsdcUsd: 1, usdcSupplyApyPct: 0, usdcBorrowApyPct: 0,
  }));
}
const cents = (n: number) => Math.round(n * 100) / 100;
const custom = (rows: PortfolioHistoryDay[], mix: string) =>
  backtest(rows, weights(mix)).periods.at(-1)!.results.find((r) => r.id === 'custom')!;

test('portfolio marks accrue exactly once and USDC lending includes its own USD mark', () => {
  const series = marks(365).map((r) => ({ ...r, usdcSupplyApyPct: 5, usdcBorrowApyPct: 20 }));
  series[365]!.usdcUsd = 0.98;
  const r = backtest(series);
  assert.equal(r.source, 'provided_series');
  assert.equal(r.observations, 366);
  assert.equal(r.elapsedDays, 365);
  const cash = r.periods.at(-1)!.results.find((s) => s.id === 'safe_vaults')!;
  assert.equal(cash.base.endUsdPer10k, 10290);
  assert.deepEqual(cash.base, cash.halfRisk);
  assert.deepEqual(cash.base, cash.higherCosts);
  assert.equal(cash.base.maxDrawdownPct, cents(100 * (1 - .98 * 1.05 ** (1 / 365))));
});

test('token prices include all returns, charge both trades, avoid fictitious rebalance turnover', () => {
  for (const key of ['jlpUsd', 'jupSolUsd'] as const) {
    const s = marks();
    s[90]![key] = 110;
    const a = custom(s, key === 'jlpUsd' ? '0,0,100,0' : '0,100,0,0');
    assert.equal(a.base.endUsdPer10k, cents(11000 * .9975 / 1.0025));
    assert.equal(a.higherCosts.endUsdPer10k, cents(11000 * .9925 / 1.0075));
    assert.equal(a.halfRisk.endUsdPer10k, cents(10000 * (.5 + .55 * .9975) / 1.00125));
    assert.equal(a.base.maxDrawdownPct, cents(100 * (1 - 1 / 1.0025)));
  }
});

test('borrow is marked on the debt reserve, collateral accrues only price changes and liquidation stays isolated', () => {
  const series = marks();
  series[90]!.debtUsdcUsd = 1.01;
  const loop = custom(series, '0,0,0,100');
  assert.equal(loop.base.endUsdPer10k, cents(10000 * (2.1 * .9975 - 1.1 * 1.01) / (1 + 2.1 * .0025)));
  assert.equal(loop.base.liquidations, 0);
  assert.ok(loop.higherCosts.returnPct < loop.base.returnPct);
  const crash = marks();
  crash[90]!.jupSolUsd = crash[90]!.jlpUsd = 40;
  const failed = custom(crash, '0,0,0,100');
  assert.deepEqual(failed.base, { endUsdPer10k: 0, returnPct: -100, maxDrawdownPct: 100, defensiveExits: 0, liquidations: 1 });
  assert.equal(failed.halfRisk.endUsdPer10k, cents(5000 / (1 + .0025 * 1.05)));
  assert.equal(failed.halfRisk.liquidations, 1);
  const exit = marks();
  exit[90]!.jupSolUsd = exit[90]!.jlpUsd = 71;
  assert.equal(custom(exit, '0,0,0,100').base.defensiveExits, 1);
});

test('independent 90-day blocks share only boundary marks and recompute opening costs', () => {
  const s = marks(730);
  const result = backtest(s);
  assert.equal(result.windows.length, 8);
  assert.equal(result.windows[0]!.start, s[10]!.day);
  assert.equal(result.windows.at(-1)!.end, s[730]!.day);
  for (const [i, block] of result.windows.entries()) {
    if (i) assert.equal(result.windows[i - 1]!.end, block.start);
    assert.deepEqual(block.results, result.windows[0]!.results);
  }
  s[0]!.jlpUsd = 3;
  s[9]!.jupSolUsd = 85;
  const changed = backtest(s);
  assert.deepEqual(changed.windows, result.windows);
  assert.deepEqual(changed.periods.slice(0, -1), result.periods.slice(0, -1));
  assert.notDeepEqual(changed.periods.at(-1), result.periods.at(-1));
});

test('keep fractional weights and base window comparisons on values before rounding', () => {
  const series = marks();
  series[90]!.jlpUsd = 99;
  const s = backtest(series, weights('99.9,0,0.1,0'));
  const mix = s.mixes.find((v) => v.id === 'custom')!;
  assert.equal(mix.reduced.stable_yield, 99.95);
  assert.equal(mix.reduced.jlp_fees, .05);
  const row = s.windows[0]!.results.find((v) => v.id === 'custom')!;
  assert.equal(row.base.returnPct, row.halfRisk.returnPct);
  assert.equal(row.improvedReturn, true);
  assert.equal(row.reducedDrawdown, true);
});

test('rejects invalid weights and discontinuous or invalid portfolio snapshots', () => {
  for (const csv of ['-1,1,100,0', '20,20,20,20', '25,25,25', ',0,100,0', '0,0,0,100.01', 'NaN,0,0,100', '1e2,0,0,0']) {
    assert.throws(() => weights(csv));
  }
  assert.throws(() => backtest(marks(89)));
  assert.throws(() => backtest(marks(731)));
  for (const bad of [{ day: '2024-01-01' }, { jupSolUsd: 0 }, { usdcSupplyApyPct: -100 },
                     { debtUsdcUsd: Infinity }, { usdcBorrowApyPct: -1 }, { jlpUsd: null }]) {
    const s = marks();
    Object.assign(s[3]!, bad);
    assert.throws(() => backtest(s));
  }
});

test('historical endpoint rejects bad allocation requests before calling a provider and surfaces outages', async (t) => {
  const { server } = createTurgaliumServer({ enableBackgroundPollers: false });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const local = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/solana/portfolio-backtest';
  const get = globalThis.fetch;
  const blocked = t.mock.method(globalThis, 'fetch', async () => new Response('Unavailable', { status: 503 }));
  try {
    for (const args of ['?weights=', '?weights=10,10,10,10', '?weights=0,100,0,0&weights=0,0,100,0']) {
      assert.equal((await get(local + args)).status, 400);
    }
    assert.equal(blocked.mock.callCount(), 0);
    const result = await get(local + '?weights=25,25,25,25');
    assert.equal(result.status, 502);
    assert.match((await result.json()).error, /503/);
    assert.equal(blocked.mock.callCount(), 4);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
