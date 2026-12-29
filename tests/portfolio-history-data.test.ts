import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPortfolioHistory } from '../src/solana/portfolio-history-data.js';

// [MOCK / SYNTHETIC] Offline provider payloads. Addresses are independently pinned
// to the audited reserves so switching to a different USDC market fails this test.
const DAY = 86_400_000;
const MAIN = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
const JLP = 'DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const specs = [
  [MAIN, 'DGQZWCY17gGtBUgdaFs1VreJWsodkjFxndPsskwFKGpp', 'JupSOL', 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', 120],
  [JLP, 'DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP', 'JLP', '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4', 4],
  [MAIN, 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59', 'USDC', USDC, 0.998],
  [JLP, 'Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp', 'USDC', USDC, 1.003],
] as const;
interface Payload {
  reserve: string;
  history: Array<{ timestamp: string; metrics: Record<string, unknown> }>;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function fixture(t: TestContext, offset: number) {
  const today = Date.UTC(2026, 5, 1 + offset);
  const calls: URL[] = [];
  const control = {
    now: today + 60_000,
    fail: false,
    mutate: (_data: Payload, _feed: number) => {},
  };
  t.mock.method(Date, 'now', () => control.now);
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    calls.push(url);
    assert.equal(url.origin, 'https://api.kamino.finance');
    assert.equal(url.searchParams.get('frequency'), 'day');
    assert.equal(url.searchParams.get('env'), 'mainnet-beta');
    assert.ok(init.signal);
    const feed = specs.findIndex(([market, reserve]) =>
      url.pathname === `/kamino-market/${market}/reserves/${reserve}/metrics/history`,
    );
    assert.notEqual(feed, -1);
    if (control.fail && feed === 1) return Response.json({}, { status: 503 });
    const [, reserve, symbol, mintAddress, price] = specs[feed];
    const start = Date.parse(url.searchParams.get('start')!);
    const end = Date.parse(url.searchParams.get('end')!);
    const data: Payload = {
      reserve,
      history: Array.from({ length: (end - start) / DAY }, (_, i) => ({
        timestamp: new Date(start + i * DAY).toISOString(),
        metrics: {
          symbol, mintAddress, status: 'Active', assetPriceUSD: String(price + i / 1e6),
          supplyInterestAPY: feed === 2 ? 0.0425 : 0.51,
          borrowInterestAPY: feed === 3 ? 0.0925 : 0.39,
        },
      })),
    };
    control.mutate(data, feed);
    return Response.json(data);
  });
  const range = (returns = 90, shift = 0) => ({
    startDate: day(today - (returns + 1 + shift) * DAY),
    endDate: day(today - (1 + shift) * DAY),
  });
  return { control, today, calls, range };
}

test('one four-reserve fetch serves concurrent consumers and the aligned snapshot expires at 30 minutes or midnight', async (t) => {
  const { control, today, calls } = fixture(t, 0);
  const results = await Promise.all(Array.from({ length: 10 }, () => fetchPortfolioHistory()));
  assert.equal(calls.length, 4);
  assert.equal(new Set(calls.map((url) => url.pathname)).size, 4);
  for (const url of calls) {
    assert.equal(Date.parse(url.searchParams.get('start')!), today - 731 * DAY);
    assert.equal(Date.parse(url.searchParams.get('end')!), today);
  }
  const rows = results[0];
  assert.equal(rows.length, 731);
  assert.ok(rows.every((r, i) => r.day === day(today - (731 - i) * DAY)));
  assert.deepEqual(rows[0], {
    day: day(today - 731 * DAY), jupSolUsd: 120, jlpUsd: 4, usdcUsd: 0.998, debtUsdcUsd: 1.003,
    usdcSupplyApyPct: 4.25, usdcBorrowApyPct: 9.25,
  });
  rows[0].jlpUsd = 0;
  assert.equal(results[1][0].jlpUsd, 4);
  control.now += 30 * 60_000 - 1;
  assert.equal((await fetchPortfolioHistory())[0].jlpUsd, 4);
  assert.equal(calls.length, 4);
  control.now++;
  await fetchPortfolioHistory();
  assert.equal(calls.length, 8);
  control.now = today + DAY - 1000;
  await fetchPortfolioHistory();
  assert.equal(calls.length, 12);
  control.now += 2000;
  const tomorrow = await fetchPortfolioHistory();
  assert.equal(calls.length, 16);
  assert.equal(tomorrow.at(-1)?.day, day(today));
});

test('date windows use inclusive UTC endpoints and enforce 90–730 completed returns before any request', async (t) => {
  const { today, range, calls } = fixture(t, 3);
  for (const invalid of [
    range(89), range(731), range(-1), range(100, -1),
    { startDate: '2026-02-29' }, { endDate: '2026-04-31' }, { endDate: '2024-01-01T00:00:00Z' },
    { endDate: '' }, { startDate: '2026-1-2' }, { startDate: '2025-01-01 ', endDate: '2025-04-01' },
  ]) await assert.rejects(fetchPortfolioHistory(invalid), /UTC|90–730/);
  assert.equal(calls.length, 0);
  const lower = await fetchPortfolioHistory({ startDate: range().startDate });
  assert.equal(lower.length, 91);
  assert.equal(lower.at(-1)?.day, day(today - DAY));
  const upper = await fetchPortfolioHistory({ endDate: range(730, 1).endDate });
  assert.equal(upper.length, 731);
  assert.equal(upper[0].day, range(730, 1).startDate);
  const explicit = await fetchPortfolioHistory(range(641));
  assert.equal(explicit.length, 642);
  assert.equal(explicit.at(-1)?.day, range(641).endDate);
});

test('limits lag to two dates for a rolling end, rejects a missing explicit end and never fills a missing day', async (t) => {
  const { control, range, today } = fixture(t, 4);
  control.mutate = (data, feed) => {
    if (feed === 1) data.history.splice(-3);
  };
  await assert.rejects(fetchPortfolioHistory(), /Incomplete/);
  control.mutate = (data, feed) => {
    if (feed === 1) data.history.splice(-2);
    if (feed === 3) data.history.pop();
  };
  const rolling = await fetchPortfolioHistory();
  assert.equal(rolling.length, 729);
  assert.equal(rolling.at(-1)?.day, day(today - 3 * DAY));
  await assert.rejects(fetchPortfolioHistory(range(730)), /Incomplete/);
  await assert.rejects(fetchPortfolioHistory({ startDate: range(90).startDate }), /Incomplete/);
  for (const index of [0, 45, 89]) {
    control.mutate = (data, feed) => {
      if (feed === 2) data.history.splice(index, 1);
    };
    await assert.rejects(fetchPortfolioHistory(range()), /Missing Kamino/);
  }
  control.mutate = () => {};
  assert.equal((await fetchPortfolioHistory(range())).length, 91);
});

test('validates reserve identity and every row, including timestamps, mint, status, prices and the relevant rate', async (t) => {
  const { control, range } = fixture(t, 5);
  const malformed: Array<[number, (payload: Payload) => void]> = [
    [0, (data) => { data.reserve = specs[1][1]; }],
    [1, (data) => { data.history = []; }],
    [2, (data) => { data.history[5].metrics.status = 'Inactive'; }],
    [3, (data) => { data.history[5].metrics.symbol = 'USDT'; }],
    [0, (data) => { data.history[5].metrics.mintAddress = USDC; }],
    [1, (data) => { data.history[5].timestamp = '2026-03-01'; }],
    [1, (data) => { data.history[5].timestamp = '2026-03-01T03:00:00.000Z'; }],
    [1, (data) => { data.history[5].timestamp = '2026-02-30T00:00:00.000Z'; }],
    [1, (data) => { data.history[5].timestamp = '2022-02-01T00:00:00.000Z'; }],
  ];
  for (const price of [null, false, 0, -1, '0x100', 'Infinity', 'NaN', '1.2x', ' 1']) {
    malformed.push([3, (data) => { data.history[9].metrics.assetPriceUSD = price; }]);
  }
  for (const rate of [undefined, null, false, -0.01, '0.1', Number.MAX_VALUE]) {
    malformed.push([2, (data) => { data.history[7].metrics.supplyInterestAPY = rate; }]);
    malformed.push([3, (data) => { data.history[7].metrics.borrowInterestAPY = rate; }]);
  }
  for (const [feed, mutate] of malformed) {
    control.mutate = (data, index) => { if (feed === index) mutate(data); };
    await assert.rejects(fetchPortfolioHistory(range()), /Kamino|UTC/);
  }
  control.mutate = (data, feed) => {
    if (feed === 2) data.history[7].metrics.supplyInterestAPY = 0;
    if (feed === 3) data.history[7].metrics.borrowInterestAPY = 0;
  };
  const rows = await fetchPortfolioHistory(range());
  assert.equal(rows[7].usdcBorrowApyPct, 0);
  assert.equal(rows[7].usdcSupplyApyPct, 0);
});

test('accepts reordered identical records but rejects conflicting prices or APYs at the same timestamp', async (t) => {
  const { control, range } = fixture(t, 6);
  for (const field of ['assetPriceUSD', 'borrowInterestAPY']) {
    control.mutate = (data, feed) => {
      if (feed !== 3) return;
      const copy = structuredClone(data.history[11]);
      copy.metrics[field] = 0.1234;
      data.history.push(copy);
    };
    await assert.rejects(fetchPortfolioHistory(range()), /Conflicting/);
  }
  control.mutate = (data) => {
    data.history.push(structuredClone(data.history[0]));
    data.history.reverse();
  };
  const rows = await fetchPortfolioHistory(range());
  assert.equal(rows.length, 91);
  assert.equal(rows[0].day, range().startDate);
  assert.equal(rows.at(-1)?.day, range().endDate);
});

test('shares a failed request, leaves it uncached, and bounds distinct cached date windows', async (t) => {
  const { control, range, calls } = fixture(t, 7);
  control.fail = true;
  await Promise.all([0, 1, 2].map(() => assert.rejects(fetchPortfolioHistory(range()), /HTTP 503/)));
  assert.equal(calls.length, 4);
  control.fail = false;
  for (let shift = 0; shift < 7; shift++) await fetchPortfolioHistory(range(90, shift));
  assert.equal(calls.length, 32);
  await fetchPortfolioHistory(range(90, 6));
  assert.equal(calls.length, 32);
  await fetchPortfolioHistory(range());
  assert.equal(calls.length, 36);
});
