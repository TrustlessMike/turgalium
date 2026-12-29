import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// [MOCK / SYNTHETIC] Exercise the actual commands with frozen inputs and networking disabled.
function cli(t: TestContext, engine: 'portfolio' | 'sol', data: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'turgalium-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/backtest-' + engine + '.mjs', import.meta.url));
  const snapshot = JSON.stringify(data, null, 2) + '\n';
  const fingerprint = createHash('sha256').update(snapshot).digest('hex');
  const input = join(dir, 'input.json');
  const output = join(dir, 'result.json');
  writeFileSync(input, snapshot);
  const run = (...args: string[]) => {
    const proc = spawnSync(process.execPath, [
      '--import', 'tsx', '--import', 'data:text/javascript,globalThis.fetch=()=>process.exit(91)',
      script, '--input', input, ...args,
    ], { encoding: 'utf8', timeout: 20_000 });
    if (proc.error) throw proc.error;
    assert.equal(readFileSync(input, 'utf8'), snapshot);
    assert.notEqual(proc.status, 91, 'An offline replay tried to access the network.');
    return proc;
  };
  return { input, output, fingerprint, run };
}

const days = Array.from({ length: 91 }, (_, i) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10));

test('the portfolio CLI preserves fractional custom weights and never overwrites the input or a previous result', (t) => {
  const { input, output, fingerprint, run } = cli(t, 'portfolio', { series: days.map((day) => ({
    day, jupSolUsd: 100, jlpUsd: 2, usdcUsd: 1, debtUsdcUsd: 1, usdcSupplyApyPct: 6, usdcBorrowApyPct: 9,
  })) });
  const ok = run('--output', output, '--weights', '21.1,11.2,34.3,33.4');
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes(fingerprint));
  const bytes = readFileSync(output, 'utf8');
  const result = JSON.parse(bytes);
  assert.equal(result.source, 'provided_series');
  assert.equal(result.elapsedDays, 90);
  assert.deepEqual(result.mixes.find((m: { id: string }) => m.id === 'custom').weights,
    { stable_yield: 21.1, sol_staking: 11.2, jlp_fees: 34.3, sol_loop: 33.4 });
  for (const [arg, value, reason] of [
    ['--output', output, 'File already exists'], ['--output', input, 'different files'],
    ['--start', days[0], 'already fixes the dates'], ['--save-input', output, 'Choose --input or --save-input'],
    ['--weights', '20,20,20,20', 'sum to 100%'],
  ]) {
    const bad = run(arg, value);
    assert.equal(bad.status, 1);
    assert.ok(bad.stderr.includes(reason), bad.stderr);
    assert.equal(readFileSync(output, 'utf8'), bytes);
  }
});

test('the SOL CLI reports absent optional data and refuses a broken time series without writing results', (t) => {
  const data = { marketExtras: { btcReturnPct: null, ethReturnPct: null }, degradedSources: ['test price gap'],
    series: days.map((day) => ({
      day, jito: 6, jupsol: 7, msol: 6.5, inf: 6.2, kaminoSupply: 3, kaminoBorrow: 4,
      marginfiSupply: 3, marginfiBorrow: 5,
    })) };
  const { output, run, fingerprint } = cli(t, 'sol', data);
  const ok = run('--output', output);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes(fingerprint));
  assert.match(ok.stdout, /test price gap/);
  assert.match(ok.stdout, /USD trend unavailable/);
  const parsed = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(parsed.elapsedDays, 90);
  assert.equal(parsed.source, 'provided_series');
  assert.equal(parsed.allWeatherScorecard, null);
  data.series.splice(20, 1);
  const broken = cli(t, 'sol', data);
  const result = broken.run('--output', broken.output);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /consecutive/);
  assert.ok(!existsSync(broken.output));
});
