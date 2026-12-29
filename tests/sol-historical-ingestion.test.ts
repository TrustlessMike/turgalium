import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { KAMINO_MAIN_JUPSOL_RESERVE, KAMINO_MAIN_MARKET, KAMINO_MAIN_SOL_RESERVE, WSOL_MINT } from '../src/solana/kamino-market.js';
import { SOLANA_JUPSOL_MINT } from '../src/solana/yield-park.js';
import {
  DEFILLAMA_SOL_HISTORICAL_POOLS,
  estimateKaminoSolBorrowFromSupply,
  fetchRealSolHistoricalSeries,
  runSolHistoricalBacktest,
} from '../src/solana/sol-historical-backtest.js';

// [MOCK / SYNTHETIC] Provider-shaped, offline data. No live network calls in these tests.
const DAY = 86_400_000;
const START = Date.parse('2024-01-01T00:00:00Z');
const ms = (i: number) => START + i * DAY;
const iso = (i: number) => new Date(ms(i)).toISOString();
const day = (i: number) => iso(i).slice(0, 10);
const fresh = () => fetchRealSolHistoricalSeries({ forceRefresh: true });

function providers(t: TestContext, n = 90) {
  const requests: URL[] = [];
  // Include an incomplete current UTC day and a future row on purpose.
  const dates = Array.from({ length: n + 2 }, (_, i) => i);
  const pools: Record<string, Array<{ timestamp: string; apy: unknown }>> = {};
  for (const key of Object.keys(DEFILLAMA_SOL_HISTORICAL_POOLS)) {
    pools[key] = dates.map((i) => ({ timestamp: day(i) + 'T23:00:00.000Z', apy: 5 }));
  }
  const kamino = {
    reserve: KAMINO_MAIN_SOL_RESERVE,
    history: dates.map((i) => ({
      timestamp: iso(i),
      metrics: { symbol: 'SOL', status: 'Active', mintAddress: WSOL_MINT, borrowInterestAPY: 0.0625 as unknown,
        assetPriceUSD: '100', assetOraclePriceUSD: 101 },
    })),
  };
  const stake = {
    reserve: KAMINO_MAIN_JUPSOL_RESERVE,
    history: dates.map((i) => ({
      timestamp: iso(i),
      metrics: { symbol: 'JupSOL', status: 'Active', mintAddress: SOLANA_JUPSOL_MINT,
        assetPriceUSD: '110' as unknown, assetOraclePriceUSD: '121.2' as unknown },
    })),
  };
  const prices = new Map<string, unknown[][]>();
  for (const symbol of ['SOLUSDT', 'BTCUSDT', 'ETHUSDT']) {
    prices.set(symbol, dates.map((i) => [ms(i), '100', '5000', '1', String(100 + i), '1', ms(i + 1) - 1, '100', 5]));
  }
  const coinbase = {
    status: 200,
    rows: dates.map((i): unknown[] => [ms(i) / 1000, 1, 5000, 100, 100 + i / 2, 1]),
  };
  const spy = {
    timestamp: dates.map((i) => ms(i) / 1000),
    indicators: {
      adjclose: [{ adjclose: dates.map((i): number | null => 300 + i) }],
      quote: [{ close: dates.map(() => 999) }],
    },
  };
  const clock = { now: ms(n + 1) - 60_000 };
  t.mock.method(Date, 'now', () => clock.now);
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = new URL(input);
    requests.push(url);
    if (url.hostname === 'yields.llama.fi') {
      const key = Object.entries(DEFILLAMA_SOL_HISTORICAL_POOLS).find(([, id]) => url.pathname === '/chart/' + id)?.[0];
      if (key) return Response.json({ data: pools[key] });
    }
    if (url.hostname === 'api.kamino.finance' &&
      url.pathname === `/kamino-market/${KAMINO_MAIN_MARKET}/reserves/${KAMINO_MAIN_SOL_RESERVE}/metrics/history`) {
      return Response.json(kamino);
    }
    if (url.hostname === 'api.kamino.finance' &&
      url.pathname === `/kamino-market/${KAMINO_MAIN_MARKET}/reserves/${KAMINO_MAIN_JUPSOL_RESERVE}/metrics/history`) {
      return Response.json(stake);
    }
    if (url.hostname === 'api.binance.us') {
      const rows = prices.get(url.searchParams.get('symbol')!);
      const start = Number(url.searchParams.get('startTime'));
      const end = Number(url.searchParams.get('endTime'));
      return Response.json(rows?.filter(([open]) => Number(open) >= start && Number(open) <= end).slice(0, 1000));
    }
    if (url.hostname === 'api.exchange.coinbase.com' && url.pathname === '/products/SOL-USD/candles') {
      if (coinbase.status !== 200) return Response.json({ message: 'Exchange unavailable' }, { status: coinbase.status });
      const start = Date.parse(url.searchParams.get('start')!);
      const end = Date.parse(url.searchParams.get('end')!);
      // The exchange includes the end bucket and may include rows before start.
      return Response.json(coinbase.rows.filter(([time]) => {
        const t = Number(time) * 1000;
        return t >= start - DAY && t <= end;
      }).reverse());
    }
    if (url.hostname === 'query1.finance.yahoo.com') return Response.json({ chart: { result: [spy] } });
    throw new Error('Unexpected test request');
  });
  return { pools, kamino, stake, prices, coinbase, spy, requests, clock };
}

test('pairs collateral and SOL by day, rejects bad marks and keeps borrowing independent of collateral coverage', async (t) => {
  const { stake } = providers(t);
  const reference = await fresh();
  assert.equal(reference.series[0].jupSolOracleRatio, 1.2);
  assert.equal(reference.series[0].jupSolReserveRatio, 1.1);
  stake.history[2].metrics.assetPriceUSD = null;
  stake.history[3].metrics.assetPriceUSD = '0x10';
  const changed = structuredClone(stake.history[4]);
  changed.metrics.assetPriceUSD = '111';
  stake.history.push(changed);
  stake.history.reverse();
  const partial = await fresh();
  assert.match(partial.degradedSources.join(' '), /jupSOL_reserve: 3\/90/);
  assert.equal(partial.series[4].jupSolReserveRatio, undefined);
  const partialReplay = runSolHistoricalBacktest(partial.series);
  assert.equal(partialReplay.collateralSensitivity.reserve, null);
  assert.ok(partialReplay.collateralSensitivity.oracle);
  stake.reserve = 'wrong-mint-market';
  const unavailable = await fresh();
  assert.ok(unavailable.series.every((r) => !r.jupSolOracleRatio && !r.jupSolReserveRatio));
  assert.equal(unavailable.series[0].kaminoBorrow, 6.25);
  assert.deepEqual(runSolHistoricalBacktest(unavailable.series).allStrategies,
    runSolHistoricalBacktest(reference.series).allStrategies);
});

test('fetches all completed UTC candles beyond 1,000 days, including the final day, and refreshes across midnight', async (t) => {
  const { pools, prices, requests, clock } = providers(t, 1003);
  prices.get('BTCUSDT')![0][4] = '101.23';
  // Inputs can be out of order. Retain the latest same-day quote regardless of position.
  pools.mSOL.push({ timestamp: iso(0), apy: 1 });
  pools.JitoSOL.reverse();
  const result = await fresh();
  assert.equal(result.series.length, 1003);
  assert.equal(result.series[0].day, day(0));
  assert.equal(result.series[0].msol, 5);
  assert.equal(result.series.at(-1)?.day, day(1002));
  assert.equal(result.series.at(-1)?.solPriceUsd, 1102);
  assert.equal(result.series.at(-1)?.coinbaseSolPriceUsd, 601);
  assert.equal(result.marketExtras.btcReturnPct, (1102 / 101.23 - 1) * 100);
  assert.ok(Math.abs(result.marketExtras.ethReturnPct! - 1002) < 1e-9);
  assert.deepEqual(result.degradedSources, []);
  const kamino = requests.find((r) => r.hostname === 'api.kamino.finance')!;
  assert.equal(kamino.searchParams.get('frequency'), 'day');
  assert.equal(kamino.searchParams.get('start'), iso(0));
  assert.equal(kamino.searchParams.get('end'), iso(1003));
  for (const symbol of ['SOLUSDT', 'BTCUSDT', 'ETHUSDT']) {
    const pages = requests.filter((r) => r.searchParams.get('symbol') === symbol);
    assert.deepEqual(pages.map((p) => [Number(p.searchParams.get('startTime')), Number(p.searchParams.get('endTime'))]),
      [[ms(0), ms(1000) - 1], [ms(1000), ms(1003) - 1]]);
  }
  const pages = requests.filter((r) => r.hostname === 'api.exchange.coinbase.com');
  assert.ok(pages.every((r) => r.searchParams.get('granularity') === '86400'));
  assert.deepEqual(pages.map((p) => [Date.parse(p.searchParams.get('start')!), Date.parse(p.searchParams.get('end')!)]),
    [[ms(0), ms(275)], [ms(275), ms(550)], [ms(550), ms(825)], [ms(825), ms(1003)]]);
  clock.now += 120_000; // Cross midnight without expiring the 30-minute cache by age.
  const next = await fetchRealSolHistoricalSeries();
  assert.equal(next.series.at(-1)?.day, day(1003));
  assert.equal(next.series.at(-1)?.coinbaseSolPriceUsd, 601.5);
});

test('compares complete Coinbase prices with a separate replay without changing the original results', async (t) => {
  const { coinbase } = providers(t, 200);
  const { series } = await fresh();
  const before = structuredClone(series);
  const result = runSolHistoricalBacktest(series);
  assert.deepEqual(series, before);
  const original = runSolHistoricalBacktest(series.map(({ coinbaseSolPriceUsd, ...row }) => row));
  const alternate = runSolHistoricalBacktest(series.map(({ coinbaseSolPriceUsd, ...row }) => ({
    ...row, solPriceUsd: coinbaseSolPriceUsd,
  })));
  assert.equal(original.coinbaseComparison, null);
  assert.deepEqual(original.allWeatherScorecard, result.allWeatherScorecard);
  assert.deepEqual(original.forwardTest, result.forwardTest);
  assert.deepEqual(original.marketBenchmark, result.marketBenchmark);
  assert.deepEqual(result.coinbaseComparison, alternate.allWeatherScorecard!.entryComparisons.map(({ usdCurve, ...row }) => row));
  assert.notEqual(result.coinbaseComparison![0].base.returnPct, result.allWeatherScorecard!.entryComparisons[0].base.returnPct);
  assert.ok(result.coinbaseComparison!.every((row) => !('usdCurve' in row) && row.holdout !== null));
  // A change to only the alternate series must survive an explicit refresh.
  coinbase.rows[199][4] = 500;
  const updated = runSolHistoricalBacktest((await fresh()).series);
  assert.notDeepEqual(updated.coinbaseComparison, result.coinbaseComparison);
  assert.deepEqual(updated.allWeatherScorecard, result.allWeatherScorecard);
  for (const bad of [0, -1, NaN, Infinity]) {
    const invalid = structuredClone(series);
    invalid[19].coinbaseSolPriceUsd = bad;
    assert.throws(() => runSolHistoricalBacktest(invalid), /Invalid coinbaseSolPriceUsd/);
  }
});

test('omits the independent replay on missing, conflicting or malformed Coinbase observations and never fills gaps', async (t) => {
  const { coinbase } = providers(t, 300);
  coinbase.rows[9][0] = ms(9) / 1000 + 10;
  coinbase.rows[10][1] = 120; // low above the open and close
  coinbase.rows[11][2] = 99; // high below the open and close
  coinbase.rows[12][4] = null;
  coinbase.rows[13][5] = 0;
  coinbase.rows[14][4] = '0xff';
  coinbase.rows[15][0] = String(ms(15) / 1000);
  coinbase.rows[16] = [ms(16) / 1000];
  coinbase.rows.splice(17, 1);
  coinbase.rows.push([ms(275) / 1000, 1, 5000, 100, 499, 20]); // conflicting overlap
  const { series, degradedSources } = await fresh();
  assert.match(degradedSources.join(' '), /coinbase_sol_usd: 10\/300/);
  for (const i of [9, 10, 11, 12, 13, 14, 15, 16, 17, 275]) {
    assert.equal(series[i].coinbaseSolPriceUsd, undefined);
    assert.equal(series[i].solPriceUsd, 100 + i);
  }
  assert.equal(series[18].coinbaseSolPriceUsd, 109);
  const replay = runSolHistoricalBacktest(series);
  assert.equal(replay.coinbaseComparison, null);
  assert.ok(replay.allWeatherScorecard);
  coinbase.rows.reverse();
  assert.deepEqual((await fresh()).series, series);
});

test('a Coinbase outage preserves the primary scorecard, drops the stale comparison and allows immediate recovery', async (t) => {
  const { coinbase } = providers(t, 120);
  const original = runSolHistoricalBacktest((await fresh()).series);
  assert.ok(original.coinbaseComparison);
  coinbase.status = 503;
  const outage = await fresh();
  const result = runSolHistoricalBacktest(outage.series, outage.degradedSources, outage.marketExtras);
  assert.match(result.degradedSources.join(' '), /coinbase_sol_usd: HTTP 503/);
  assert.equal(result.coinbaseComparison, null);
  assert.deepEqual(result.allWeatherScorecard, original.allWeatherScorecard);
  coinbase.status = 200;
  const recovered = await fetchRealSolHistoricalSeries();
  assert.deepEqual(recovered.degradedSources, []);
  assert.deepEqual(runSolHistoricalBacktest(recovered.series).coinbaseComparison, original.coinbaseComparison);
});

test('incomplete primary candles disable USD comparisons even with complete independent closes', async (t) => {
  const { prices } = providers(t);
  const primary = prices.get('SOLUSDT')!;
  primary[5][5] = '0';
  primary[6][8] = 0;
  primary[7][2] = '106';
  primary[8][3] = '112';
  primary[9][1] = '9999';
  const { series, degradedSources } = await fresh();
  assert.match(degradedSources.join(' '), /sol_usd_klines: 5\/90/);
  assert.ok(series.every((r) => r.coinbaseSolPriceUsd !== undefined));
  const result = runSolHistoricalBacktest(series);
  assert.equal(result.coinbaseComparison, null);
  assert.equal(result.allWeatherScorecard, null);
});

test('uses Kamino decimal APYs and discloses missing, inactive, mismatched and invalid reserve observations', async (t) => {
  const { kamino } = providers(t);
  kamino.history[0].metrics.borrowInterestAPY = 0;
  kamino.history[1].metrics.borrowInterestAPY = null;
  kamino.history[2].metrics.borrowInterestAPY = '0.50';
  kamino.history[3].metrics.mintAddress = 'different';
  kamino.history[4].metrics.status = 'Inactive';
  kamino.history[5].timestamp = day(5) + 'T23:59:59.999Z';
  kamino.history[6].metrics.borrowInterestAPY = -0.3;
  const result = await fresh();
  assert.equal(result.series[0].kaminoBorrow, 0);
  assert.equal(result.series[0].kaminoBorrowSource, 'kamino_reserve');
  for (const row of result.series.slice(1, 7)) {
    assert.equal(row.kaminoBorrow, estimateKaminoSolBorrowFromSupply(row.kaminoSupply));
    assert.equal(row.kaminoBorrowSource, 'supply_estimate');
  }
  assert.equal(result.series[7].kaminoBorrow, 6.25);
  assert.equal(result.series[7].kaminoBorrowSource, 'kamino_reserve');
  assert.match(result.degradedSources.join(' '), /kamino_borrow: 6\/90 days missing/);

  kamino.reserve = 'wrong-reserve';
  const failed = await fresh();
  assert.ok(failed.series.every((row) => row.kaminoBorrowSource === 'supply_estimate'));
  assert.match(failed.degradedSources.join(' '), /kamino_borrow: 90\/90 days missing/);
  kamino.reserve = KAMINO_MAIN_SOL_RESERVE;
  const recovered = await fetchRealSolHistoricalSeries();
  assert.equal(recovered.series[7].kaminoBorrowSource, 'kamino_reserve');
});

test('marks missing optional venues instead of substituting unrelated rates and retains coverage warnings in the cache', async (t) => {
  const { pools, requests } = providers(t);
  pools.INF[0].apy = null;
  pools.marginfiSOL[2].apy = false;
  pools.INF[3].apy = 0;
  pools.marginfiSOL[3].apy = 0;
  const result = await fresh();
  assert.equal(result.series[0].infAvailable, false);
  assert.equal(result.series[0].inf, 0);
  assert.equal(result.series[2].marginfiAvailable, false);
  assert.equal(result.series[2].marginfiSupply, 0);
  assert.equal(result.series[2].marginfiBorrow, 0);
  assert.notEqual(result.series[3].infAvailable, false);
  assert.notEqual(result.series[3].marginfiAvailable, false);
  assert.match(result.degradedSources.join(' '), /INF: 1\/90/);
  assert.match(result.degradedSources.join(' '), /marginfiSOL: 1\/90/);
  const replay = runSolHistoricalBacktest(result.series, result.degradedSources, result.marketExtras);
  assert.ok(!replay.allStrategies.some((s) => s.id === 'spot-inf-1x'));
  assert.equal(replay.dataQuality.missingMarginfiDays, 1);
  assert.equal(replay.dataQuality.missingInfDays, 1);
  assert.equal(replay.dataQuality.kaminoBorrowObservedDays, 90);
  const altered = structuredClone(result.series);
  altered[2].marginfiSupply = 500;
  altered[2].marginfiBorrow = 500;
  const repeated = runSolHistoricalBacktest(altered, result.degradedSources, result.marketExtras);
  assert.deepEqual(repeated.allStrategies, replay.allStrategies);
  assert.deepEqual(repeated.regimeStatsLast365d, replay.regimeStatsLast365d);
  const count = requests.length;
  const beforeMutation = structuredClone(result);
  result.degradedSources.length = 0;
  result.series[0].inf = 123;
  result.marketExtras.btcReturnPct = null;
  const cached = await fetchRealSolHistoricalSeries();
  assert.deepEqual(cached, beforeMutation);
  cached.series.length = 0;
  assert.deepEqual(await fetchRealSolHistoricalSeries(), beforeMutation);
  assert.equal(requests.length, count);
});

test('retains yield losses and spikes, rejects conflicting provider duplicates regardless of order', async (t) => {
  const { pools, kamino, prices } = providers(t);
  pools.jupSOL[0].apy = -3.5;
  pools.kaminoSOL[1].apy = 243;
  const conflicting = structuredClone(kamino.history[2]);
  conflicting.metrics.borrowInterestAPY = 0.001;
  kamino.history.push(conflicting);
  const sol = prices.get('SOLUSDT')!;
  const candle = [...sol[3]];
  candle[4] = '4000';
  sol.push(candle);
  sol[4][4] = '0xff';
  const first = await fresh();
  assert.equal(first.series[0].jupsol, -3.5);
  assert.equal(first.series[1].kaminoSupply, 243);
  assert.equal(first.series[2].kaminoBorrowSource, 'supply_estimate');
  assert.equal(first.series[3].solPriceUsd, undefined);
  assert.equal(first.series[4].solPriceUsd, undefined);
  kamino.history.reverse();
  sol.reverse();
  assert.deepEqual(await fresh(), first);
});

test('refuses stale crypto prices, invalid candles, and stale cash rates, limits SPY fills to three days', async (t) => {
  const { prices, pools, spy } = providers(t);
  prices.get('SOLUSDT')![20][4] = null;
  prices.get('SOLUSDT')![21][6] = ms(21) + 500;
  prices.get('BTCUSDT')![89][4] = '0';
  prices.get('ETHUSDT')![0][4] = '-5';
  pools.kaminoUSDC[5].apy = null;
  spy.indicators.adjclose[0].adjclose.fill(null, 1, 5);
  const { series, degradedSources, marketExtras } = await fresh();
  assert.equal(series[20].solPriceUsd, undefined);
  assert.equal(series[21].solPriceUsd, undefined);
  assert.equal(series[22].solPriceUsd, 122);
  assert.equal(series[89].btcPriceUsd, undefined);
  assert.equal(series[5].kaminoUsdcApy, undefined);
  assert.equal(series[3].spyPriceUsd, 300);
  assert.equal(series[4].spyPriceUsd, undefined);
  assert.equal(series[5].spyPriceUsd, 305);
  assert.deepEqual(marketExtras, { btcReturnPct: null, ethReturnPct: null });
  assert.match(degradedSources.join(' '), /sol_usd_klines: 2\/90/);
  assert.match(degradedSources.join(' '), /spy_yahoo: 1\/90/);
  assert.match(degradedSources.join(' '), /kaminoUSDC: 1\/90/);
  const replay = runSolHistoricalBacktest(series, degradedSources, marketExtras);
  assert.equal(replay.marketBenchmark, null);
  assert.equal(replay.allWeatherScorecard, null);
  spy.indicators.adjclose = [];
  const noAdjusted = await fresh();
  assert.ok(noAdjusted.series.every((r) => r.spyPriceUsd === undefined));
});

test('keeps a contiguous latest sample, reports truncation and rejects fewer than 60 consecutive valid days', async (t) => {
  const { pools } = providers(t);
  pools.jupSOL[29].apy = null;
  const continuous = await fresh();
  assert.equal(continuous.series.length, 60);
  assert.equal(continuous.series[0].day, day(30));
  assert.match(continuous.degradedSources.join(' '), /excluded 29 observations/);
  pools.jupSOL[29].apy = 5;
  pools.jupSOL[89].apy = null;
  const stale = await fresh();
  assert.match(stale.degradedSources.join(' '), /last aligned day/);
  pools.jupSOL[89].apy = 5;
  pools.mSOL[60].timestamp = '2024-02-30T00:00:00Z'; // must not roll forward to March 1
  await assert.rejects(fresh(), /60 consecutive completed/);
  pools.mSOL[60].timestamp = iso(60);
  pools.mSOL.push({ timestamp: iso(60), apy: 3 });
  await assert.rejects(fresh(), /60 consecutive completed/);
});
