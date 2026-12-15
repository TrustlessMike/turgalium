#!/usr/bin/env node
/**
 * Turgalium Unified 100-Round Verification Runner (R1–R100).
 *
 * Orchestrates all 4 25-round certification suites on clean, non-overlapping ports:
 *   - R1–R25   (tests/rounds-quant-25.test.ts)     ports 4510–4514
 *   - R26–R50  (tests/rounds-portfolio-ui-25.py)   port  4522 (range 4520–4529)
 *   - R51–R75  (tests/rounds-crossview-ux-25.py)   port  4533 (range 4530–4539)
 *   - R76–R100 (tests/rounds-e2e-security-25.py)   ports 4540–4546 (range 4540–4549)
 *
 * Usage:
 *   node scripts/run-100-rounds.mjs
 *   node scripts/run-100-rounds.mjs --parallel
 *   node scripts/run-100-rounds.mjs --skip-build --suites 1,2
 *   node scripts/run-100-rounds.mjs --python /opt/homebrew/bin/python3.14 --json-out /tmp/100-rounds.json
 *   node scripts/run-100-rounds.mjs --dry-run
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SUITE_META = [
  {
    index: 1,
    id: 'quant',
    range: 'R1–R25',
    title: 'Quant Math, Monte Carlo & Backend API',
    portsLabel: '4510–4514',
    expectedRounds: 25,
    needsPython: false,
  },
  {
    index: 2,
    id: 'ui',
    range: 'R26–R50',
    title: 'Portfolio Simulator Browser Chaos',
    portsLabel: '4522',
    expectedRounds: 25,
    needsPython: true,
    port: 4522,
  },
  {
    index: 3,
    id: 'ux',
    range: 'R51–R75',
    title: 'Cross-View, Responsive, A11y & Visual QA',
    portsLabel: '4533',
    expectedRounds: 25,
    needsPython: true,
    port: 4533,
  },
  {
    index: 4,
    id: 'sec',
    range: 'R76–R100',
    title: 'Security, Fault Injection, E2E & Personas',
    portsLabel: '4540–4546',
    expectedRounds: 25,
    needsPython: true,
  },
];

function printUsage() {
  console.log(`Usage: node scripts/run-100-rounds.mjs [options]

Options:
  --parallel           Run all selected 25-round suites concurrently on non-overlapping ports
  --skip-build         Skip the upfront "npm run build" step
  --python <path>      Explicit Python binary with Playwright installed
  --suites <list>      Comma-separated subset: 1,2,3,4 or quant,ui,ux,sec (default: all)
  --json-out <path>    Write unified JSON scorecard to the given path
  --dry-run            Validate build & Playwright Python detection, print plan, and exit
  -h, --help           Show this help message
`);
}

function parseCliArgs(argv) {
  const opts = {
    parallel: false,
    skipBuild: false,
    dryRun: false,
    python: process.env.TURGALIUM_PYTHON || '',
    suites: null,
    jsonOut: '',
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--parallel' || arg === '-p') {
      opts.parallel = true;
    } else if (arg === '--skip-build') {
      opts.skipBuild = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--python' && i + 1 < argv.length) {
      opts.python = argv[++i];
    } else if (arg.startsWith('--python=')) {
      opts.python = arg.slice('--python='.length);
    } else if (arg === '--suites' && i + 1 < argv.length) {
      opts.suites = argv[++i];
    } else if (arg.startsWith('--suites=')) {
      opts.suites = arg.slice('--suites='.length);
    } else if (arg === '--json-out' && i + 1 < argv.length) {
      opts.jsonOut = argv[++i];
    } else if (arg.startsWith('--json-out=')) {
      opts.jsonOut = arg.slice('--json-out='.length);
    } else {
      console.error(`Unknown argument: ${arg}`);
      printUsage();
      process.exit(2);
    }
  }
  return opts;
}

function selectSuites(suitesArg) {
  if (!suitesArg) return SUITE_META;
  const tokens = suitesArg
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const selected = [];
  for (const token of tokens) {
    const match = SUITE_META.find(
      (s) => String(s.index) === token || s.id === token || s.range.toLowerCase() === token
    );
    if (!match) {
      console.error(`Unknown suite selector "${token}". Valid values: 1, 2, 3, 4, quant, ui, ux, sec.`);
      process.exit(2);
    }
    if (!selected.includes(match)) selected.push(match);
  }
  return selected;
}

function detectPlaywrightPython(explicitPython) {
  const candidates = [];
  if (explicitPython) candidates.push(explicitPython);
  candidates.push(
    '/opt/homebrew/bin/python3.14',
    '/usr/bin/python3',
    'python3',
    '/opt/homebrew/bin/python3'
  );

  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (candidate.startsWith('/') && !fs.existsSync(candidate)) continue;

    const probe = spawnSync(
      candidate,
      ['-c', 'import sys, playwright; print(f"{sys.executable} ({sys.version.split()[0]})")'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 8000,
      }
    );
    if (probe.status === 0 && !probe.error) {
      return {
        bin: candidate,
        info: (probe.stdout || candidate).trim(),
      };
    }
  }
  return null;
}

function resolveTsxCommand() {
  const binName = process.platform === 'win32' ? 'tsx.cmd' : 'tsx';
  const localTsx = path.join(REPO_ROOT, 'node_modules', '.bin', binName);
  if (fs.existsSync(localTsx)) {
    return { cmd: localTsx, baseArgs: [] };
  }
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return { cmd: npxBin, baseArgs: ['tsx'] };
}

function runBuildStep() {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  console.log('==> Building Turgalium (npm run build)...');
  const t0 = Date.now();
  const res = spawnSync(npmBin, ['run', 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  if (res.status !== 0 || res.error) {
    console.error(`\n[FAIL] npm run build failed after ${sec}s.`);
    process.exit(res.status || 1);
  }
  console.log(`==> Build succeeded in ${sec}s.\n`);
}

const activeChildren = new Set();
let terminating = false;

function cleanupChildren(signal = 'SIGTERM') {
  for (const child of activeChildren) {
    if (!child.killed) {
      try {
        child.kill(signal);
      } catch {
        // Ignore already-exited child
      }
    }
  }
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (terminating) return;
    terminating = true;
    console.error(`\nReceived ${sig}; stopping active test suites...`);
    cleanupChildren('SIGTERM');
    setTimeout(() => {
      cleanupChildren('SIGKILL');
      process.exit(130);
    }, 2000).unref();
  });
}

function spawnAsync(cmd, args, { env, streamOutput, prefix }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChildren.add(child);

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (streamOutput) {
        process.stdout.write(prefix ? prefixLines(text, prefix) : text);
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      if (streamOutput) {
        process.stderr.write(prefix ? prefixLines(text, prefix) : text);
      }
    });

    child.on('error', (err) => {
      activeChildren.delete(child);
      resolve({
        exitCode: 1,
        durationMs: Date.now() - t0,
        stdout,
        stderr: `${stderr}\nSpawn error: ${err.message}`,
      });
    });

    child.on('close', (code) => {
      activeChildren.delete(child);
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        durationMs: Date.now() - t0,
        stdout,
        stderr,
      });
    });
  });
}

function prefixLines(text, prefix) {
  return text.replace(/(^|\n)(?=.)/g, `$1${prefix}`);
}

function parseQuantResult(run, expectedRounds) {
  const combined = `${run.stdout}\n${run.stderr}`;
  const passMatch = combined.match(/(?:ℹ|#)\s*pass\s+(\d+)/);
  const failMatch = combined.match(/(?:ℹ|#)\s*fail\s+(\d+)/);
  const totalMatch = combined.match(/(?:ℹ|#)\s*tests\s+(\d+)/);

  let passed = passMatch ? Number(passMatch[1]) : 0;
  let failed = failMatch ? Number(failMatch[1]) : 0;
  let total = totalMatch ? Number(totalMatch[1]) : expectedRounds;

  if (!passMatch && !failMatch) {
    const okCount = (combined.match(/^[✔✓]\s+Round\s+\d+/gm) || []).length;
    const errCount = (combined.match(/^[✖✗]\s+Round\s+\d+/gm) || []).length;
    if (okCount > 0 || errCount > 0) {
      passed = okCount;
      failed = errCount;
      total = okCount + errCount;
    } else if (run.exitCode !== 0) {
      failed = expectedRounds;
      total = expectedRounds;
    }
  }

  const failedRounds = [];
  const failLineRe = /(?:[✖✗]|not ok \d+ -)\s*(Round\s+\d+[^\n]*)/g;
  let m;
  while ((m = failLineRe.exec(combined)) !== null) {
    failedRounds.push(m[1].trim());
  }

  return { passed, failed, total, failedRounds };
}

function parsePortfolioUiResult(run, jsonPath, expectedRounds) {
  if (jsonPath && fs.existsSync(jsonPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const failedRounds = Array.isArray(data.rounds)
        ? data.rounds
            .filter((r) => !r.passed)
            .map((r) => `${r.round_id}: ${r.title}${r.failures?.[0] ? ` (${r.failures[0]})` : ''}`)
        : [];
      return {
        passed: Number(data.passed) || 0,
        failed: Number(data.failed) || 0,
        total: Number(data.total) || expectedRounds,
        failedRounds,
      };
    } catch {
      // Fallback to stdout parsing below
    }
  }
  const m = run.stdout.match(/Total:\s*(\d+)\s*\|\s*Passed:\s*(\d+)\s*\|\s*Failed:\s*(\d+)/);
  if (m) {
    return {
      total: Number(m[1]),
      passed: Number(m[2]),
      failed: Number(m[3]),
      failedRounds: [],
    };
  }
  return {
    total: expectedRounds,
    passed: 0,
    failed: run.exitCode === 0 ? 0 : expectedRounds,
    failedRounds: run.exitCode === 0 ? [] : ['Suite exited before writing summary'],
  };
}

function parseCrossviewResult(run, jsonPath, expectedRounds) {
  if (jsonPath && fs.existsSync(jsonPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const failedRounds = Array.isArray(data.results)
        ? data.results
            .filter((r) => r.status !== 'PASS')
            .map((r) => `${r.round}: ${r.title}${r.failures?.[0] ? ` (${r.failures[0]})` : ''}`)
        : [];
      return {
        passed: Number(data.passed) || 0,
        failed: Number(data.failed) || 0,
        total: Number(data.totalRounds) || expectedRounds,
        failedRounds,
      };
    } catch {
      // Fallback to stdout parsing below
    }
  }
  const m = run.stdout.match(/SUMMARY:\s*(\d+)\/(\d+)\s*PASS,\s*(\d+)\s*FAIL/);
  if (m) {
    return {
      passed: Number(m[1]),
      total: Number(m[2]),
      failed: Number(m[3]),
      failedRounds: [],
    };
  }
  return {
    total: expectedRounds,
    passed: 0,
    failed: run.exitCode === 0 ? 0 : expectedRounds,
    failedRounds: run.exitCode === 0 ? [] : ['Suite exited before writing summary'],
  };
}

function parseSecurityResult(run, expectedRounds) {
  const trimmed = run.stdout.trim();
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const data = JSON.parse(trimmed.slice(jsonStart));
      const failedRounds = Array.isArray(data.rounds)
        ? data.rounds
            .filter((r) => r.status !== 'PASS')
            .map((r) => `${r.id}: ${r.name}${r.error ? ` (${r.error})` : ''}`)
        : [];
      return {
        passed: Number(data.passed) || 0,
        failed: Number(data.failed) || 0,
        total: Number(data.totalRounds) || expectedRounds,
        failedRounds,
      };
    } catch {
      // Fallback to stderr scorecard regex below
    }
  }
  const m = run.stderr.match(/TOTAL:\s*(\d+)\/(\d+)\s*PASS,\s*(\d+)\s*FAIL/);
  if (m) {
    return {
      passed: Number(m[1]),
      total: Number(m[2]),
      failed: Number(m[3]),
      failedRounds: [],
    };
  }
  return {
    total: expectedRounds,
    passed: 0,
    failed: run.exitCode === 0 ? 0 : expectedRounds,
    failedRounds: run.exitCode === 0 ? [] : ['Suite exited before writing JSON scorecard'],
  };
}

function buildSuiteSpec(suite, pythonBin, tmpDir) {
  if (suite.id === 'quant') {
    const tsx = resolveTsxCommand();
    return {
      cmd: tsx.cmd,
      args: [...tsx.baseArgs, '--test', 'tests/rounds-quant-25.test.ts'],
      env: { REQUIRE_PORTFOLIO_MC: '1' },
      parse: (run) => parseQuantResult(run, suite.expectedRounds),
    };
  }
  if (suite.id === 'ui') {
    const jsonPath = path.join(tmpDir, 'r26-50.json');
    return {
      cmd: pythonBin,
      args: ['tests/rounds-portfolio-ui-25.py', '--port', String(suite.port), '--json-out', jsonPath],
      env: { TURGALIUM_PORTFOLIO_UI_PORT: String(suite.port) },
      parse: (run) => parsePortfolioUiResult(run, jsonPath, suite.expectedRounds),
    };
  }
  if (suite.id === 'ux') {
    const jsonPath = path.join(tmpDir, 'r51-75.json');
    const shotsDir = path.join(tmpDir, 'shots');
    fs.mkdirSync(shotsDir, { recursive: true });
    return {
      cmd: pythonBin,
      args: [
        'tests/rounds-crossview-ux-25.py',
        '--port',
        String(suite.port),
        '--json-out',
        jsonPath,
        '--screenshot-dir',
        shotsDir,
      ],
      env: { TURGALIUM_CROSSVIEW_PORT: String(suite.port) },
      parse: (run) => parseCrossviewResult(run, jsonPath, suite.expectedRounds),
    };
  }
  return {
    cmd: pythonBin,
    args: ['tests/rounds-e2e-security-25.py'],
    env: {},
    parse: (run) => parseSecurityResult(run, suite.expectedRounds),
  };
}

function padRight(str, width) {
  const s = String(str);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function padLeft(str, width) {
  const s = String(str);
  return s.length >= width ? s : ' '.repeat(width - s.length) + s;
}

function printUnifiedTable(records, wallDurationMs) {
  const divider = '='.repeat(88);
  const subDiv = '-'.repeat(88);
  console.log(`\n${divider}`);
  console.log('TURGALIUM UNIFIED 100-ROUND VERIFICATION SUMMARY');
  console.log(divider);
  console.log(
    `${padRight('Range', 10)} ${padRight('Suite', 41)} ${padRight('Ports', 10)} ${padLeft('Score', 7)} ${padLeft('Time', 8)} ${padLeft('Status', 6)}`
  );
  console.log(subDiv);

  let totalPassed = 0;
  let totalFailed = 0;
  let totalExpected = 0;
  let allPassed = true;

  for (const rec of records) {
    const ok = rec.exitCode === 0 && rec.failed === 0 && rec.passed === rec.expectedRounds;
    if (!ok) allPassed = false;
    totalPassed += rec.passed;
    totalFailed += rec.failed;
    totalExpected += rec.expectedRounds;

    const score = `${rec.passed}/${rec.expectedRounds}`;
    const timeStr = `${(rec.durationMs / 1000).toFixed(1)}s`;
    const status = ok ? 'PASS' : 'FAIL';
    console.log(
      `${padRight(rec.range, 10)} ${padRight(rec.title, 41)} ${padRight(rec.portsLabel, 10)} ${padLeft(score, 7)} ${padLeft(timeStr, 8)} ${padLeft(status, 6)}`
    );
  }

  console.log(subDiv);
  const totalScore = `${totalPassed}/${totalExpected}`;
  const wallStr = `${(wallDurationMs / 1000).toFixed(1)}s`;
  const overallStatus = allPassed && totalFailed === 0 && totalPassed === totalExpected ? 'PASS' : 'FAIL';
  console.log(
    `${padRight('TOTAL', 10)} ${padRight(`${records.length} Suite(s) (${totalFailed} failed)`, 41)} ${padRight('isolated', 10)} ${padLeft(totalScore, 7)} ${padLeft(wallStr, 8)} ${padLeft(overallStatus, 6)}`
  );
  console.log(`${divider}\n`);

  const allFailures = records.flatMap((r) =>
    r.failedRounds.length > 0
      ? r.failedRounds.map((msg) => `[${r.range}] ${msg}`)
      : r.exitCode !== 0 || r.failed > 0 || r.passed !== r.expectedRounds
      ? [`[${r.range}] exited with code ${r.exitCode} (${r.passed}/${r.expectedRounds} passed, ${r.failed} failed)`]
      : []
  );

  if (allFailures.length > 0) {
    console.error('Failed rounds / suites:');
    for (const line of allFailures) {
      console.error(`  - ${line}`);
    }
    console.error('');
  }

  return {
    allPassed: overallStatus === 'PASS',
    totalPassed,
    totalFailed,
    totalExpected,
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  const selectedSuites = selectSuites(opts.suites);
  const needsPython = selectedSuites.some((s) => s.needsPython);

  let pythonInfo = null;
  if (needsPython) {
    pythonInfo = detectPlaywrightPython(opts.python);
    if (!pythonInfo) {
      console.error(
        'ERROR: Could not find a Python interpreter with Playwright installed.\n' +
          'Checked: /opt/homebrew/bin/python3.14 -> /usr/bin/python3 -> python3 -> /opt/homebrew/bin/python3.\n' +
          'Install Playwright (`python3 -m pip install playwright && python3 -m playwright install chromium`) or pass --python <path>.'
      );
      process.exit(2);
    }
    console.log(`==> Playwright Python: ${pythonInfo.info}`);
  }

  if (!opts.skipBuild) {
    runBuildStep();
  }

  if (opts.dryRun) {
    console.log(
      `==> Dry run (${opts.parallel ? 'parallel' : 'sequential'} mode) — ${selectedSuites.length} suite(s):`
    );
    for (const s of selectedSuites) {
      console.log(`  - ${padRight(s.range, 9)} ${padRight(s.title, 42)} ports=${s.portsLabel}`);
    }
    process.exit(0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'turgalium-100-rounds-'));
  const wallStart = Date.now();
  let records = [];

  try {
    const runOneSuite = async (suite) => {
      const spec = buildSuiteSpec(suite, pythonInfo?.bin || 'python3', tmpDir);
      console.log(
        `\n==> [${suite.range}] Starting ${suite.title} (ports: ${suite.portsLabel})...`
      );
      const run = await spawnAsync(spec.cmd, spec.args, {
        env: spec.env,
        streamOutput: !opts.parallel,
        prefix: '',
      });
      const parsed = spec.parse(run);
      const ok =
        run.exitCode === 0 && parsed.failed === 0 && parsed.passed === suite.expectedRounds;
      if (opts.parallel) {
        console.log(
          `<== [${suite.range}] Finished ${suite.title}: ${parsed.passed}/${suite.expectedRounds} (${(run.durationMs / 1000).toFixed(1)}s) [${ok ? 'PASS' : 'FAIL'}]`
        );
        if (!ok) {
          const tail = `${run.stdout}\n${run.stderr}`.trim().split('\n').slice(-25).join('\n');
          if (tail) console.error(prefixLines(`${tail}\n`, `    [${suite.range}] `));
        }
      }
      return {
        index: suite.index,
        id: suite.id,
        range: suite.range,
        title: suite.title,
        portsLabel: suite.portsLabel,
        expectedRounds: suite.expectedRounds,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        passed: parsed.passed,
        failed: parsed.failed,
        total: parsed.total,
        failedRounds: parsed.failedRounds,
      };
    };

    if (opts.parallel) {
      console.log(
        `==> Running ${selectedSuites.length} suites in parallel across non-overlapping port bands...`
      );
      records = await Promise.all(selectedSuites.map(runOneSuite));
      records.sort((a, b) => a.index - b.index);
    } else {
      for (const suite of selectedSuites) {
        records.push(await runOneSuite(suite));
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const wallDurationMs = Date.now() - wallStart;
  const totals = printUnifiedTable(records, wallDurationMs);

  if (opts.jsonOut) {
    const payload = {
      mode: opts.parallel ? 'parallel' : 'sequential',
      python: pythonInfo?.info || null,
      wallDurationMs,
      totalPassed: totals.totalPassed,
      totalFailed: totals.totalFailed,
      totalExpected: totals.totalExpected,
      allPassed: totals.allPassed,
      suites: records,
    };
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true });
    fs.writeFileSync(opts.jsonOut, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`Wrote JSON scorecard to ${opts.jsonOut}`);
  }

  process.exit(totals.allPassed ? 0 : 1);
}

main().catch((err) => {
  console.error(`Fatal runner error: ${err?.stack || err}`);
  cleanupChildren('SIGTERM');
  process.exit(1);
});
