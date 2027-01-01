import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  aprToApyPct,
  apyToAprPct,
  clearSolanaPositionMonitorCaches,
  compoundingPeriodsPerYear,
  computeLeveragedNetCarryPct,
  fetchSolanaPositionMonitor,
} from '../src/solana/position-monitor.js';
import {
  clearSolanaOpportunitiesCaches,
  fetchSolanaOpportunities,
} from '../src/solana/opportunities.js';
import {
  buildSolanaStrategyExecutePlan,
  listAllSolanaYieldStrategies,
  listSolanaYieldStrategies,
  SOLANA_HYLOSOL_MINT,
  SOLANA_INF_MINT,
  SOLANA_JITOSOL_MINT,
  SOLANA_JLP_MINT,
  SOLANA_JUPSOL_MINT,
  SOLANA_MSOL_MINT,
  SOLANA_USDC_MINT,
  SOLANA_WSOL_MINT,
  type SolanaYieldStrategyId,
} from '../src/solana/yield-park.js';
import {
  clearSolanaIntelligenceCaches,
  fetchSolanaIntelligence,
  INTEL_MAX_EPOCH_DELTA_BPS,
  INTEL_MAX_WEIGHT_BPS,
  INTEL_MIN_WEIGHT_BPS,
  INTEL_WEIGHT_SUM_BPS,
  runSolanaIntelligenceFeedback,
  SOLANA_INTELLIGENCE_VERSION,
  type RustIntelBridgeLike,
} from '../src/solana/intelligence.js';
import { createTurgaliumServer } from '../src/server/app.js';

const SOL_USER_A = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const SOL_USER_B = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV';
const ZERO_PUBKEY = '11111111111111111111111111111111';
const VALID_BLOCKHASH = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi';

function jsonResp(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function buildMockV0TxBase64(payerAddress: string): string {
  const payer = new PublicKey(payerAddress);
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: VALID_BLOCKHASH,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 220_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 12_000 }),
      SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 0 }),
    ],
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64');
}

function makeHourlyCandles(opts: {
  startPrice: number;
  endPrice: number;
  wigglePct: number;
  hours?: number;
}): Array<[number, number, number, number, number, number]> {
  const hours = opts.hours ?? 48;
  const nowSec = 1_796_500_000;
  const asc: Array<[number, number, number, number, number, number]> = [];
  for (let i = 0; i < hours; i += 1) {
    const t = i / Math.max(1, hours - 1);
    const linear = opts.startPrice + (opts.endPrice - opts.startPrice) * t;
    const alt = i === 0 || i === hours - 1 ? 0 : (i % 2 === 0 ? 1 : -1) * (opts.wigglePct / 100);
    const close = Number((linear * (1 + alt)).toFixed(4));
    asc.push([nowSec - (hours - 1 - i) * 3600, close * 0.99, close * 1.01, close, close, 100_000]);
  }
  // Coinbase returns newest candle first
  return asc.reverse();
}

function createMockLiveMarketFetch(opts?: {
  candles?: Array<[number, number, number, number, number, number]>;
  failSolFeeds?: boolean;
  stressRates?: boolean;
}): typeof fetch {
  const candles =
    opts?.candles ??
    makeHourlyCandles({ startPrice: 60, endPrice: 56.5, wigglePct: 1.4, hours: 48 });

  return (async (input: RequestInfo | URL) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (
      url.includes('coinbase.com') ||
      url.includes('kraken.com') ||
      url.includes('coingecko.com') ||
      url.includes('coins.llama.fi')
    ) {
      if (opts?.failSolFeeds) return jsonResp({ error: 'down' }, 503);
      if (url.includes('coinbase.com')) return jsonResp(candles);
      return jsonResp({}, 404);
    }
    if (url.includes('yields.llama.fi/pools')) {
      return jsonResp({
        data: [
          {
            pool: 'p-jupsol',
            chain: 'Solana',
            project: 'jupiter-staked-sol',
            symbol: 'JUPSOL',
            tvlUsd: 263_000_000,
            apy: 6.51,
            apyBase: 6.51,
            apyReward: 0,
            ilRisk: 'no',
            stablecoin: false,
            outlier: false,
          },
          {
            pool: 'p-jitosol',
            chain: 'Solana',
            project: 'jito-liquid-staking',
            symbol: 'JITOSOL',
            tvlUsd: 1_200_000_000,
            apy: 6.12,
            apyBase: 6.12,
            apyReward: 0,
            ilRisk: 'no',
            stablecoin: false,
            outlier: false,
          },
          {
            pool: 'p-hylosol',
            chain: 'Solana',
            project: 'hylo-lsts',
            symbol: 'HYLOSOL',
            tvlUsd: 11_000_000,
            apy: 5.74,
            apyBase: 5.74,
            apyReward: 0,
            ilRisk: 'no',
            stablecoin: false,
            outlier: false,
          },
          {
            pool: 'p-kamino-usdc-rwa',
            chain: 'Solana',
            project: 'kamino-lend',
            symbol: 'USDC',
            tvlUsd: 35_000_000,
            apy: 8.0,
            apyBase: 5.5,
            apyReward: 2.5,
            ilRisk: 'no',
            stablecoin: true,
            outlier: false,
            poolMeta: 'Institutional USDC',
          },
          {
            pool: 'p-scam-outlier',
            chain: 'Solana',
            project: 'sketchy-dex',
            symbol: 'SCAM-SOL',
            tvlUsd: 5_000_000,
            apy: 850,
            apyBase: 10,
            apyReward: 840,
            ilRisk: 'yes',
            stablecoin: false,
            outlier: false,
          },
        ],
      });
    }
    if (url.includes('lend/v1/earn/tokens')) {
      return jsonResp([
        {
          address: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D',
          symbol: 'jlUSDC',
          decimals: 6,
          totalAssets: '434494502124225',
          totalRate: '327',
          supplyRate: '300',
          rewardsRate: '27',
          asset: { address: SOLANA_USDC_MINT, symbol: 'USDC', price: '1.0' },
        },
        {
          address: '7GxATsNMnaC88vdwd2t3mwrFuQwwGvmYPrUQ4D6FotXk',
          symbol: 'jlJupUSD',
          decimals: 6,
          totalAssets: '35742771239140',
          totalRate: '744',
          supplyRate: '720',
          rewardsRate: '24',
          asset: { address: 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD', symbol: 'JupUSD', price: '1.0' },
        },
      ]);
    }
    if (url.includes('7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF/reserves/metrics')) {
      return jsonResp(
        opts?.stressRates
          ? [
              {
                reserve: 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59',
                liquidityToken: 'USDC',
                liquidityTokenMint: SOLANA_USDC_MINT,
                supplyApy: '0.185',
                borrowApy: '0.265',
                totalSupplyUsd: '158691715',
                totalBorrowUsd: '149000000',
              },
              {
                reserve: 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q',
                liquidityToken: 'SOL',
                liquidityTokenMint: SOLANA_WSOL_MINT,
                supplyApy: '0.145',
                borrowApy: '0.215',
                totalSupplyUsd: '142387650',
                totalBorrowUsd: '132500000',
              },
            ]
          : [
              {
                reserve: 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59',
                liquidityToken: 'USDC',
                liquidityTokenMint: SOLANA_USDC_MINT,
                supplyApy: '0.03012',
                borrowApy: '0.04994',
                totalSupplyUsd: '158691715',
                totalBorrowUsd: '119653553',
              },
              {
                reserve: 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q',
                liquidityToken: 'SOL',
                liquidityTokenMint: SOLANA_WSOL_MINT,
                supplyApy: '0.03408',
                borrowApy: '0.04661',
                totalSupplyUsd: '142387650',
                totalBorrowUsd: '123230439',
              },
            ]
      );
    }
    if (url.includes('DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek/reserves/metrics')) {
      return jsonResp([
        {
          reserve: 'Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp',
          liquidityToken: 'USDC',
          liquidityTokenMint: SOLANA_USDC_MINT,
          supplyApy: opts?.stressRates ? '0.17' : '0.02381',
          borrowApy: opts?.stressRates ? '0.24' : '0.03637',
          totalSupplyUsd: '19096728',
          totalBorrowUsd: opts?.stressRates ? '17900000' : '13974731',
        },
      ]);
    }
    if (url.includes('perps-api.jup.ag/v1/jlp-info')) {
      return jsonResp({
        jlpAprBps: '3210',
        jlpAprPct: '32.10',
        jlpApyBps: '3783',
        jlpApyPct: '37.83',
        aumUsdFormatted: '554160239.58',
        jlpPriceUsdFormatted: '3.1429',
      });
    }
    if (url.includes('extra-api.sanctum.so/v1/apy')) {
      return jsonResp({
        apys: {
          [SOLANA_JUPSOL_MINT]: 0.06506,
          [SOLANA_JITOSOL_MINT]: 0.06116,
          [SOLANA_MSOL_MINT]: 0.06135,
          [SOLANA_INF_MINT]: 0.06552,
          [SOLANA_HYLOSOL_MINT]: 0.0574,
        },
      });
    }
    return jsonResp({}, 404);
  }) as typeof fetch;
}

// ============================================================================
// 1. EXACT APR <-> APY MATHEMATICAL KERNEL ACROSS EVERY PROTOCOL
// ============================================================================

test('APR <-> APY conversions match continuous, daily (365), epoch (146), weekly (52), and simple (1) formulas within <= 0.01%', () => {
  // Continuous: Marginfi 6.76% APR -> (exp(0.0676)-1)*100 = 6.9937% -> 6.99%
  assert.equal(compoundingPeriodsPerYear('continuous'), 0);
  assert.equal(aprToApyPct(6.76, 'continuous'), 6.99);
  assert.equal(apyToAprPct(6.99, 'continuous'), 6.76);

  // Jupiter Lend jlUSDC: 3.27% continuous APR -> 3.32% APY (matches live DeFiLlama 3.3239%)
  assert.equal(aprToApyPct(3.27, 'continuous'), 3.32);
  assert.equal(aprToApyPct(7.44, 'continuous'), 7.72);

  // Kamino Main USDC: 4.99% continuous APY -> ln(1.0499)*100 = 4.87% APR
  assert.equal(apyToAprPct(4.99, 'continuous'), 4.87);
  // High-utilization Kamino JLP SOL: 26.32% APY -> 23.36% APR (nearly 3% difference!)
  assert.equal(apyToAprPct(26.32, 'continuous'), 23.36);

  // Daily (n=365): Jupiter Perps JLP 32.10% APR -> 37.83% APY (matches live jlp-info!)
  assert.equal(compoundingPeriodsPerYear('daily'), 365);
  assert.equal(aprToApyPct(32.1, 'daily'), 37.83);
  assert.equal(apyToAprPct(37.83, 'daily'), 32.1);

  // Epoch (n=146): Solana LST 6.51% APY -> 146 * ((1.0651)^(1/146) - 1) = 6.31% APR
  assert.equal(compoundingPeriodsPerYear('epoch'), 146);
  assert.equal(apyToAprPct(6.51, 'epoch'), 6.31);
  assert.ok(Math.abs(aprToApyPct(6.31, 'epoch') - 6.51) <= 0.01);

  // Weekly (n=52) & Simple (n=1)
  assert.equal(compoundingPeriodsPerYear('weekly'), 52);
  assert.equal(aprToApyPct(20.61, 'weekly'), 22.84);
  assert.ok(Math.abs(apyToAprPct(22.84, 'weekly') - 20.61) <= 0.01);

  assert.equal(compoundingPeriodsPerYear('simple'), 1);
  assert.equal(aprToApyPct(12.34, 'simple'), 12.34);
  assert.equal(apyToAprPct(12.34, 'simple'), 12.34);

  // Leveraged net carry: 22.83% collateral APY - 0.80 LTV * 6.99% compounded borrow APY = 17.24%
  assert.equal(computeLeveragedNetCarryPct(22.83, 6.99, 0.8), 17.24);
});

test('fetchSolanaOpportunities exposes exact APR, APY, base/reward split, compoundingModel, netEffectiveApyPct, and borrow APR+APY across all live protocol schemas', async () => {
  clearSolanaOpportunitiesCaches();
  const res = await fetchSolanaOpportunities({
    fetchFn: createMockLiveMarketFetch(),
    skipCache: true,
  });

  assert.equal(res.protocolFeeBps, 0);
  assert.deepEqual(res.degradedSources, []);

  // 1. Jupiter Perps JLP surfaces BOTH live jlpAprPct (32.10%) and jlpApyPct (37.83%), 1-click executable
  const jlp = res.otherAssetYields.find((x) => x.symbol === 'JLP');
  assert.ok(jlp);
  assert.equal(jlp.aprPct, 32.1);
  assert.equal(jlp.apyPct, 37.83);
  assert.equal(jlp.baseAprPct, 32.1);
  assert.equal(jlp.rewardAprPct, 0);
  assert.equal(jlp.compoundingModel, 'daily');
  assert.equal(jlp.compoundingPeriodsPerYear, 365);
  assert.equal(jlp.inAppStrategyId, 'jlp');
  assert.equal(jlp.oneClickExecutable, true);
  assert.ok(jlp.netEffectiveApyPct > 0 && jlp.netEffectiveApyPct <= jlp.apyPct);

  // 2. Jupiter Lend jlUSDC converts continuous APR bps ("327" = "300" + "27") to exact APY (3.32%)
  const jlUsdc = res.stablecoinYields.find((x) => x.source === 'jupiter_lend' && x.symbol === 'USDC');
  assert.ok(jlUsdc);
  assert.equal(jlUsdc.aprPct, 3.27);
  assert.equal(jlUsdc.baseAprPct, 3.0);
  assert.equal(jlUsdc.rewardAprPct, 0.27);
  assert.equal(jlUsdc.apyPct, 3.32);
  assert.equal(jlUsdc.apyBasePct, 3.05);
  assert.equal(jlUsdc.compoundingModel, 'continuous');
  assert.equal(jlUsdc.compoundingPeriodsPerYear, 0);
  assert.equal(jlUsdc.inAppStrategyId, 'jupiter_lend_usdc');
  assert.equal(jlUsdc.oneClickExecutable, false);

  // 3. Kamino Main & JLP borrow markets invert continuous borrowApy -> exact borrowAprPct + utilizationPct
  const kaminoJlpUsdcBorrow = res.borrowMarkets.find(
    (b) => b.assetSymbol === 'USDC' && b.market === 'JLP Market'
  );
  assert.ok(kaminoJlpUsdcBorrow);
  assert.equal(kaminoJlpUsdcBorrow.borrowApyPct, 3.64);
  assert.equal(kaminoJlpUsdcBorrow.borrowAprPct, 3.58); // ln(1.0364)*100 = 3.5753% -> 3.58%
  assert.equal(kaminoJlpUsdcBorrow.supplyApyPct, 2.38);
  assert.equal(kaminoJlpUsdcBorrow.supplyAprPct, 2.35);
  assert.equal(kaminoJlpUsdcBorrow.compoundingModel, 'continuous');
  assert.ok(kaminoJlpUsdcBorrow.utilizationPct !== null && kaminoJlpUsdcBorrow.utilizationPct > 70);
  assert.equal(res.summary.cheapestUsdcBorrowAprPct, 3.58);
  assert.equal(res.summary.cheapestUsdcBorrowApyPct, 3.64);

  // 4. Solana LSTs use epoch compounding (n = 146) and map 1-click strategy IDs
  const jupSol = res.solYields.find((x) => x.symbol.toUpperCase() === 'JUPSOL');
  assert.ok(jupSol);
  assert.equal(jupSol.compoundingModel, 'epoch');
  assert.equal(jupSol.compoundingPeriodsPerYear, 146);
  assert.equal(jupSol.apyPct, 6.51);
  assert.equal(jupSol.aprPct, 6.31);
  assert.equal(jupSol.inAppStrategyId, 'jupsol');
  assert.equal(jupSol.oneClickExecutable, true);

  // 5. >250% APY outlier rejected strictly
  assert.ok(!res.otherAssetYields.some((x) => x.symbol === 'SCAM-SOL' || x.apyPct > 250));
});

// ============================================================================
// 2. MARKET REGIME CLASSIFICATION, RUST BRIDGE, SMART CONTRACTS & CALIBRATION
// ============================================================================

test('fetchSolanaIntelligence classifies market regimes accurately, binds Rust WASM bridge, emits honest smart-contract commitments, and persists self-improving calibration safely', async () => {
  clearSolanaIntelligenceCaches();
  clearSolanaOpportunitiesCaches();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'turgalium-intel-test-'));
  const statePath = path.join(tmpDir, 'intel-state.json');

  try {
    // 1. Risk-off / stress market (sharp -13% SOL 24h drawdown + elevated vol + 93% credit crunch)
    const stressCandles = makeHourlyCandles({
      startPrice: 74,
      endPrice: 54,
      wigglePct: 0.75,
      hours: 48,
    });
    const stressRes = await fetchSolanaIntelligence({
      fetchFn: createMockLiveMarketFetch({ candles: stressCandles, stressRates: true }),
      stateFilePath: statePath,
      skipCache: true,
    });

    assert.equal(stressRes.intelligenceVersion, SOLANA_INTELLIGENCE_VERSION);
    assert.equal(stressRes.protocolFeeBps, 0);
    assert.equal(stressRes.regime.code, 'RISK_OFF_STRESS');
    assert.equal(stressRes.regime.regimeCode, 2);
    assert.ok(stressRes.regime.confidencePct >= 20 && stressRes.regime.confidencePct <= 100);
    assert.equal(stressRes.marketConditions.sources.solMarket, 'coinbase');
    assert.ok(stressRes.marketConditions.solChange24hPct < -4);
    assert.ok(stressRes.marketConditions.solRealizedVolPct > 50);
    assert.equal(stressRes.smartContracts.deployed, false);
    assert.equal(stressRes.smartContracts.solana.deployed, false);
    assert.equal(stressRes.smartContracts.evm.deployed, false);
    assert.equal(stressRes.smartContracts.statusLabel, 'Scoring model · Off-chain');
    assert.ok(stressRes.smartContracts.solana.intelStatePda.length >= 32);
    assert.ok(stressRes.smartContracts.solana.guardIxDataBase64);
    assert.ok(stressRes.smartContracts.evm.evolveCalldataHex?.startsWith('0xef3cf66f'));
    assert.ok(stressRes.rankedStrategies.length >= 4);

    // Every ranked strategy has consistent APR <= APY, protocolFeeBps === 0, and exact oneClickExecutable flag
    for (const strat of stressRes.rankedStrategies) {
      assert.equal(strat.protocolFeeBps, 0);
      assert.ok(strat.apyPct > 0 && strat.apyPct <= 250);
      assert.ok(strat.aprPct > 0 && strat.aprPct <= strat.apyPct + 0.01);
      assert.ok(strat.score >= 0 && strat.score <= 100);
      if (strat.executionMode !== 'jupiter_swap_v0') {
        assert.equal(strat.oneClickExecutable, false);
      }
    }

    // 2. Trending bull market (+9.5% SOL 24h, healthy ~47% realized vol)
    const bullCandles = makeHourlyCandles({
      startPrice: 56,
      endPrice: 70,
      wigglePct: 0.25,
      hours: 48,
    });
    const bullRes = await fetchSolanaIntelligence({
      fetchFn: createMockLiveMarketFetch({ candles: bullCandles }),
      stateFilePath: statePath,
      skipCache: true,
    });
    assert.equal(bullRes.regime.code, 'TRENDING_BULL');
    assert.equal(bullRes.regime.regimeCode, 1);

    // 3. Low-vol compress market (flat SOL, tiny vol)
    const calmCandles = makeHourlyCandles({
      startPrice: 60,
      endPrice: 60.15,
      wigglePct: 0.12,
      hours: 48,
    });
    const calmRes = await fetchSolanaIntelligence({
      fetchFn: createMockLiveMarketFetch({ candles: calmCandles }),
      stateFilePath: statePath,
      skipCache: true,
    });
    assert.equal(calmRes.regime.code, 'LOW_VOL_COMPRESS');
    assert.equal(calmRes.regime.regimeCode, 3);

    // 4. Self-improvement calibration loop persists to file & stays strictly within safety bounds
    const beforeHash = stressRes.engine.policyHash;
    const beforeWeights = stressRes.engine.weightsBps;

    const fb1 = await runSolanaIntelligenceFeedback({
      mode: 'live_recalibrate',
      fetchFn: createMockLiveMarketFetch(),
      stateFilePath: statePath,
    });
    assert.equal(fb1.ok, true);
    assert.equal(fb1.protocolFeeBps, 0);
    assert.equal(fb1.previousEpoch, 0);
    assert.equal(fb1.policyEpoch, 1);
    assert.equal(fb1.persistenceMode, 'file');
    assert.notEqual(fb1.policyHash, beforeHash);
    assert.ok(/^0x[0-9a-f]{64}$/.test(fb1.policyHash));
    assert.ok(fb1.acceptedObservations >= 4);
    assert.ok(fb1.lastWeightDeltaBps <= INTEL_MAX_EPOCH_DELTA_BPS);
    assert.ok(fb1.smartContracts.evmEvolveCalldataHex?.startsWith('0xef3cf66f'));

    const weightValues = Object.values(fb1.weightsBps);
    assert.equal(
      weightValues.reduce((a, b) => a + b, 0),
      INTEL_WEIGHT_SUM_BPS
    );
    for (const w of weightValues) {
      assert.ok(w >= INTEL_MIN_WEIGHT_BPS && w <= INTEL_MAX_WEIGHT_BPS);
    }
    for (const k of Object.keys(fb1.weightsBps) as Array<keyof typeof beforeWeights>) {
      assert.ok(Math.abs(fb1.weightsBps[k] - beforeWeights[k]) <= INTEL_MAX_EPOCH_DELTA_BPS);
    }

    // Verify persisted file actually wrote clean bounded JSON
    const persistedRaw = JSON.parse(await readFile(statePath, 'utf8')) as {
      policyState: { policyEpoch: number; policyHash: string; protocolFeeBps: number };
      observationHistory: unknown[];
    };
    assert.equal(persistedRaw.policyState.policyEpoch, 1);
    assert.equal(persistedRaw.policyState.policyHash, fb1.policyHash);
    assert.equal(persistedRaw.policyState.protocolFeeBps, 0);
    assert.ok(persistedRaw.observationHistory.length >= 4);

    // 5. Stress-test 15 adversarial risk-event epochs: weights MUST NEVER violate [400, 3500] or sum != 10_000
    for (let ep = 0; ep < 15; ep += 1) {
      const fbAdv = await runSolanaIntelligenceFeedback({
        mode: 'observation',
        observations: [
          {
            strategyId: 'jupiter-perps:jlp',
            predictedApyPct: 40,
            realizedApyPct: 0,
            realizedVolPenalty: 100,
            riskEvent: true,
          },
        ],
        stateFilePath: statePath,
      });
      const sum = Object.values(fbAdv.weightsBps).reduce((a, b) => a + b, 0);
      assert.equal(sum, INTEL_WEIGHT_SUM_BPS);
      assert.ok(fbAdv.lastWeightDeltaBps <= INTEL_MAX_EPOCH_DELTA_BPS);
      for (const w of Object.values(fbAdv.weightsBps)) {
        assert.ok(w >= INTEL_MIN_WEIGHT_BPS && w <= INTEL_MAX_WEIGHT_BPS);
      }
    }

    // 6. Read-only / unwritable FS fallback (simulates Vercel /var/task EROFS) -> NEVER throws 500!
    const roRes = await runSolanaIntelligenceFeedback({
      mode: 'observation',
      observations: [{ strategyId: 'jupiter-perps:jlp', realizedApyPct: 24.5, predictedApyPct: 26 }],
      stateFilePath: '/dev/null/read-only-vercel/intel-state.json',
    });
    assert.equal(roRes.ok, true);
    assert.equal(roRes.persistenceMode, 'memory-fallback');
    assert.equal(roRes.protocolFeeBps, 0);

    // 7. Rust WASM bridge integration contract check (verifies engineRuntime: 'rust-wasm' propagates cleanly)
    const mockRustBridge: RustIntelBridgeLike = {
      async initRustIntelEngine() {
        return {
          engineRuntime: 'rust-wasm',
          engineVersion: 'turgalium-rust-intel-v1.0.0',
          wasmPath: 'src/solana/turgalium_intel.wasm',
          wasmBytes: 144_668,
          wasmSha256: 'd7bf1b939b6f4bd7000000000000000000000000000000000000000000000000',
          protocolFeeBps: 0,
          fallbackReason: null,
        };
      },
      getRustIntelEngineInfo() {
        return {
          engineRuntime: 'rust-wasm',
          engineVersion: 'turgalium-rust-intel-v1.0.0',
          wasmPath: 'src/solana/turgalium_intel.wasm',
          wasmBytes: 144_668,
          wasmSha256: 'd7bf1b939b6f4bd7000000000000000000000000000000000000000000000000',
          protocolFeeBps: 0,
          fallbackReason: null,
        };
      },
      async getDefaultPolicyState() {
        return {
          version: 1,
          protocolFeeBps: 0,
          policyEpoch: 0,
          observationsCount: 0,
          maeBps: 0,
          rmseBps: 0,
          directionalAccuracyPct: 100,
          lastWeightDeltaBps: 0,
          weightsBps: {
            netApy: 2600,
            tvlDepth: 1600,
            rateStability: 1200,
            ilPenalty: 1100,
            utilizationPenalty: 800,
            oneClickBonus: 800,
            rewardDecayDiscount: 700,
            regimeFit: 1200,
          },
          weightsArrayBps: [2600, 1600, 1200, 1100, 800, 800, 700, 1200],
          policyHash: '0x' + 'aa'.repeat(32),
        };
      },
      async evaluateAndRankStrategies(state, _cond, cands) {
        return {
          engineRuntime: 'rust-wasm',
          engineVersion: 'turgalium-rust-intel-v1.0.0',
          protocolFeeBps: 0,
          policyEpoch: state?.policyEpoch ?? 0,
          policyHash: state?.policyHash ?? '0x' + 'aa'.repeat(32),
          regime: {
            engineRuntime: 'rust-wasm',
            regime: 'HIGH_VOL_CHOP',
            regimeCode: 0,
            confidencePct: 87,
            rationale: 'Rust WASM classified High-Vol Chop.',
            regimeScores: {
              HIGH_VOL_CHOP: 87,
              TRENDING_BULL: 40,
              RISK_OFF_STRESS: 45,
              LOW_VOL_COMPRESS: 20,
            },
          },
          ranked: cands.slice(0, 2).map((c, i) => ({
            id: c.id,
            protocol: c.protocol,
            symbol: c.symbol,
            category: c.category,
            compoundingModel: c.compoundingModel,
            compoundingPeriodsPerYear: compoundingPeriodsPerYear(c.compoundingModel),
            aprPct: c.aprPct ?? 6,
            apyPct: c.apyPct ?? 6.2,
            baseAprPct: c.baseAprPct ?? 6,
            rewardAprPct: c.rewardAprPct ?? 0,
            netEffectiveApyPct: c.apyPct ?? 6.2,
            score: 94 - i * 4,
            rank: i + 1,
            regimeFitLabel: 'STRONG_FIT',
            protocolFeeBps: 0,
            factorScores: {
              netApy: 90,
              tvlDepth: 92,
              rateStability: 88,
              ilPenalty: 95,
              utilizationPenalty: 85,
              oneClickBonus: 100,
              rewardDecayDiscount: 100,
              regimeFit: 94,
            },
          })),
          rejected: [],
        };
      },
      async selfImprovePolicy(state) {
        const s = state ?? (await this.getDefaultPolicyState());
        return {
          engineRuntime: 'rust-wasm',
          protocolFeeBps: 0,
          state: { ...s, policyEpoch: s.policyEpoch + 1, policyHash: '0x' + 'bb'.repeat(32) },
          batchMaeBps: 45,
          batchRmseBps: 52,
          batchDirectionalAccuracyPct: 92,
          acceptedObservations: 1,
          rejectedObservations: 0,
        };
      },
    };

    const wasmRes = await fetchSolanaIntelligence({
      fetchFn: createMockLiveMarketFetch(),
      rustBridge: mockRustBridge,
      stateFilePath: path.join(tmpDir, 'wasm-state.json'),
      skipCache: true,
    });
    assert.equal(wasmRes.engine.runtime, 'rust-wasm');
    assert.equal(wasmRes.engine.wasmBytes, 144_668);
    assert.equal(wasmRes.regime.code, 'HIGH_VOL_CHOP');
    assert.equal(wasmRes.rankedStrategies[0]?.score, 94);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. EXPANDED 1-CLICK STRATEGY EXECUTION (ALL 6 LIQUID SWAPS + 2 VAULT PREVIEWS)
// ============================================================================

test('buildSolanaStrategyExecutePlan executes all 6 liquid Solana strategies from USDC and SOL with verified V0 tx, 0% fee, and honest vault previews', async () => {
  assert.equal(listSolanaYieldStrategies().length, 3);
  assert.equal(listAllSolanaYieldStrategies().length, 8);

  const mockV0Tx = buildMockV0TxBase64(SOL_USER_A);
  const origFetch = globalThis.fetch;

  const expectedMintByStrategy: Record<
    'jupsol' | 'jitosol' | 'msol' | 'inf' | 'hylosol' | 'jlp',
    string
  > = {
    jupsol: SOLANA_JUPSOL_MINT,
    jitosol: SOLANA_JITOSOL_MINT,
    msol: SOLANA_MSOL_MINT,
    inf: SOLANA_INF_MINT,
    hylosol: SOLANA_HYLOSOL_MINT,
    jlp: SOLANA_JLP_MINT,
  };

  let seenSwapCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/swap/v1/quote')) {
      const u = new URL(url);
      return jsonResp({
        inputMint: u.searchParams.get('inputMint'),
        outputMint: u.searchParams.get('outputMint'),
        inAmount: u.searchParams.get('amount'),
        outAmount: '2500000000',
        otherAmountThreshold: '2487500000',
        priceImpactPct: '0.0012',
        routePlan: [{ swapInfo: { label: 'Sanctum' } }],
      });
    }
    if (url.includes('/swap/v1/swap')) {
      seenSwapCalls += 1;
      return jsonResp({
        swapTransaction: mockV0Tx,
        lastValidBlockHeight: 350_000_000,
        prioritizationFeeLamports: 12_000,
      });
    }
    if (url.includes('perps-api.jup.ag/v1/jlp-info')) {
      return jsonResp({ jlpAprPct: '32.10', jlpApyPct: '37.83' });
    }
    if (url.includes('extra-api.sanctum.so/v1/apy')) {
      return jsonResp({
        apys: {
          [SOLANA_JUPSOL_MINT]: 0.065,
          [SOLANA_JITOSOL_MINT]: 0.061,
          [SOLANA_MSOL_MINT]: 0.06,
          [SOLANA_INF_MINT]: 0.066,
          [SOLANA_HYLOSOL_MINT]: 0.058,
        },
      });
    }
    if (url.includes('lend/v1/earn/tokens')) {
      return jsonResp([
        { address: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D', symbol: 'jlUSDC', assetAddress: SOLANA_USDC_MINT, totalRate: '327', supplyRate: '300' },
      ]);
    }
    if (url.includes('reserves/metrics')) {
      return jsonResp([
        {
          liquidityToken: 'USDC',
          liquidityTokenMint: SOLANA_USDC_MINT,
          supplyApy: '0.0301',
          totalSupplyUsd: '158000000',
        },
      ]);
    }
    return jsonResp({}, 404);
  }) as typeof fetch;

  try {
    // Test all 6 liquid 1-click strategies across USDC and SOL sourceAsset
    const liquidIds = Object.keys(expectedMintByStrategy) as Array<
      keyof typeof expectedMintByStrategy
    >;
    for (let i = 0; i < liquidIds.length; i += 1) {
      const id = liquidIds[i]!;
      const src: 'USDC' | 'SOL' = i % 2 === 0 ? 'USDC' : 'SOL';
      const amt = src === 'SOL' ? 2.5 : 500;
      const plan = await buildSolanaStrategyExecutePlan({
        ownerAddress: SOL_USER_A,
        strategyId: id,
        sourceAsset: src,
        amountUi: amt,
        slippageBps: 50,
        buildTransaction: true,
        solPriceUsd: 60,
      });

      assert.equal(plan.protocolFeeBps, 0);
      assert.equal(plan.executionMode, 'jupiter_swap_v0');
      assert.equal(plan.oneClickExecutable, true);
      assert.equal(plan.sourceAsset, src);
      assert.equal(plan.inputMint, src === 'SOL' ? SOLANA_WSOL_MINT : SOLANA_USDC_MINT);
      assert.equal(plan.outputMint, expectedMintByStrategy[id]);
      assert.equal(plan.amountRaw, src === 'SOL' ? '2500000000' : '500000000');
      assert.ok(plan.quote);
      assert.equal(plan.transactionBase64, mockV0Tx);
      assert.equal(plan.transaction?.version, 0);
      assert.equal(plan.transaction?.feePayer, SOL_USER_A);
      assert.ok(plan.rates.aprPct > 0 && plan.rates.apyPct >= plan.rates.aprPct);
    }
    assert.equal(seenSwapCalls, 6);

    // Rate-only calls have no serialized transaction and never enter wallet review.
    const jlPreview = await buildSolanaStrategyExecutePlan({
      ownerAddress: SOL_USER_A,
      strategyId: 'jupiter_lend_usdc',
      sourceAsset: 'USDC',
      amountUi: 1000,
      buildTransaction: false,
    });
    assert.equal(jlPreview.executionMode, 'strategy_review');
    assert.equal(jlPreview.oneClickExecutable, false);
    assert.equal(jlPreview.transactionBase64, null);
    assert.equal(jlPreview.rates.aprPct, 3.27);
    assert.equal(jlPreview.rates.apyPct, 3.32);
    assert.equal(jlPreview.rates.compoundingModel, 'continuous');

    // Reject SOL sourceAsset for USDC-only vault strategies
    await assert.rejects(
      () =>
        buildSolanaStrategyExecutePlan({
          ownerAddress: SOL_USER_A,
          strategyId: 'kamino_usdc',
          sourceAsset: 'SOL',
          amountUi: 2,
        }),
      /requires sourceAsset USDC/i
    );

    // Reject excessive price impact (>5%) fail-closed
    globalThis.fetch = (async () =>
      jsonResp({
        inputMint: SOLANA_USDC_MINT,
        outputMint: SOLANA_JLP_MINT,
        inAmount: '500000000',
        outAmount: '100000000',
        otherAmountThreshold: '99000000',
        priceImpactPct: '0.082', // 8.2% > 5% cap!
      })) as typeof fetch;
    await assert.rejects(
      () =>
        buildSolanaStrategyExecutePlan({
          ownerAddress: SOL_USER_A,
          strategyId: 'jlp',
          sourceAsset: 'USDC',
          amountUi: 500,
        }),
      /exceeds maximum safe limit/i
    );

    // Reject mismatched feePayer from compromised upstream Jupiter response
    const attackerTx = buildMockV0TxBase64(SOL_USER_B);
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/quote')) {
        return jsonResp({
          inputMint: SOLANA_USDC_MINT,
          outputMint: SOLANA_JITOSOL_MINT,
          inAmount: '500000000',
          outAmount: '5000000000',
          otherAmountThreshold: '4975000000',
          priceImpactPct: '0.001',
        });
      }
      return jsonResp({ swapTransaction: attackerTx });
    }) as typeof fetch;
    await assert.rejects(
      () =>
        buildSolanaStrategyExecutePlan({
          ownerAddress: SOL_USER_A,
          strategyId: 'jitosol',
          sourceAsset: 'USDC',
          amountUi: 500,
          buildTransaction: true,
        }),
      /feePayer mismatch/i
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// 4. HTTP ROUTES & ADVERSARIAL INPUT VALIDATION (ZERO 500s!)
// ============================================================================

test('HTTP routes GET/POST /api/solana/intelligence, POST /api/solana/intelligence/feedback, and POST /api/solana/strategy-execute work end-to-end and reject crafted/adversarial inputs with 400 (never 500)', async () => {
  clearSolanaIntelligenceCaches();
  clearSolanaOpportunitiesCaches();
  clearSolanaPositionMonitorCaches();

  const { server } = createTurgaliumServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const origFetch = globalThis.fetch;
  const marketMock = createMockLiveMarketFetch();
  const mockV0Tx = buildMockV0TxBase64(SOL_USER_A);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(baseUrl)) return origFetch(input, init);
    if (url.includes('/swap/v1/quote')) {
      const u = new URL(url);
      return jsonResp({
        inputMint: u.searchParams.get('inputMint'),
        outputMint: u.searchParams.get('outputMint'),
        inAmount: u.searchParams.get('amount'),
        outAmount: '158000000',
        otherAmountThreshold: '157210000',
        priceImpactPct: '0.0008',
        routePlan: [{ swapInfo: { label: 'Jupiter Perps' } }],
      });
    }
    if (url.includes('/swap/v1/swap')) {
      return jsonResp({
        swapTransaction: mockV0Tx,
        lastValidBlockHeight: 360_000_000,
        prioritizationFeeLamports: 10_000,
      });
    }
    return marketMock(input, init);
  }) as typeof fetch;

  try {
    // 1. GET /api/solana/intelligence
    const getIntel = await fetch(`${baseUrl}/api/solana/intelligence?sourceAsset=USDC&amountUi=500`);
    assert.equal(getIntel.status, 200);
    const intelJson = (await getIntel.json()) as {
      intelligenceVersion: string;
      protocolFeeBps: number;
      regime: { code: string };
      engine: { policyEpoch: number; policyHash: string };
      smartContracts: { deployed: boolean; solana: { deployed: boolean }; evm: { deployed: boolean } };
      rankedStrategies: Array<{ aprPct: number; apyPct: number; protocolFeeBps: number }>;
    };
    assert.equal(intelJson.intelligenceVersion, SOLANA_INTELLIGENCE_VERSION);
    assert.equal(intelJson.protocolFeeBps, 0);
    assert.equal(intelJson.smartContracts.deployed, false);
    assert.equal(intelJson.smartContracts.solana.deployed, false);
    assert.equal(intelJson.smartContracts.evm.deployed, false);
    assert.ok(intelJson.rankedStrategies.length >= 4);

    // 2. POST /api/solana/intelligence/feedback (live recalibration with empty body)
    const fbOk = await fetch(`${baseUrl}/api/solana/intelligence/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(fbOk.status, 200);
    const fbJson = (await fbOk.json()) as {
      ok: boolean;
      protocolFeeBps: number;
      policyEpoch: number;
      previousEpoch: number;
      policyHash: string;
    };
    assert.equal(fbJson.ok, true);
    assert.equal(fbJson.protocolFeeBps, 0);
    assert.equal(fbJson.policyEpoch, fbJson.previousEpoch + 1);
    assert.ok(/^0x[0-9a-f]{64}$/.test(fbJson.policyHash));

    // 3. POST /api/solana/strategy-execute (real 1-click V0 swap tx for JLP from SOL)
    const execOk = await fetch(`${baseUrl}/api/solana/strategy-execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerAddress: SOL_USER_A,
        strategyId: 'jlp',
        sourceAsset: 'SOL',
        amountUi: 5,
        slippageBps: 50,
      }),
    });
    assert.equal(execOk.status, 200);
    const execJson = (await execOk.json()) as {
      protocolFeeBps: number;
      executionMode: string;
      oneClickExecutable: boolean;
      transactionBase64: string;
      rates: { aprPct: number; apyPct: number; compoundingModel: string };
      smartContractGuard: { deployed: boolean; attachedOnChain: boolean; guardIxDataBase64: string };
    };
    assert.equal(execJson.protocolFeeBps, 0);
    assert.equal(execJson.executionMode, 'jupiter_swap_v0');
    assert.equal(execJson.oneClickExecutable, true);
    assert.equal(execJson.transactionBase64, mockV0Tx);
    assert.equal(execJson.rates.aprPct, 32.1);
    assert.equal(execJson.rates.apyPct, 37.83);
    assert.equal(execJson.rates.compoundingModel, 'daily');
    assert.equal(execJson.smartContractGuard.deployed, false);
    assert.equal(execJson.smartContractGuard.attachedOnChain, false);
    assert.ok(execJson.smartContractGuard.guardIxDataBase64.length > 0);

    // 4. Adversarial GET /api/solana/intelligence -> 400 (never 500)
    const badGets = [
      '/api/solana/intelligence?address=invalid-pubkey',
      `/api/solana/intelligence?address=${ZERO_PUBKEY}`,
      '/api/solana/intelligence?sourceAsset=DOGE',
      '/api/solana/intelligence?amountUi=-10',
      '/api/solana/intelligence?minTvlUsd=10',
    ];
    for (const ep of badGets) {
      const r = await fetch(`${baseUrl}${ep}`);
      assert.equal(r.status, 400, `Expected 400 for GET ${ep}, got ${r.status}`);
    }

    // 5. Adversarial POST /api/solana/intelligence/feedback (anti-poisoning!) -> 400 (never 500)
    const badFeedbackBodies: unknown[] = [
      [],
      { weightsBps: { netApy: 9000, tvlDepth: 0, rateStability: 0, ilPenalty: 0, utilizationPenalty: 0, oneClickBonus: 1000, rewardDecayDiscount: 0, regimeFit: 0 } },
      { weightsArrayBps: [10000, 0, 0, 0, 0, 0, 0, 0] },
      { protocolFeeBps: 50 },
      { policyEpoch: 9999 },
      { policyHash: '0x' + '00'.repeat(32) },
      { mode: 'hacked' },
      { mode: 'observation' }, // missing observations
      { mode: 'observation', observations: [] },
      { mode: 'observation', observations: [{ strategyId: 'x', realizedApyPct: 999 }] },
      { mode: 'observation', observations: [{ strategyId: '', realizedApyPct: 5 }] },
      {
        mode: 'observation',
        observations: Array.from({ length: 21 }, (_, i) => ({
          strategyId: `s-${i}`,
          realizedApyPct: 5,
        })),
      },
    ];
    for (const payload of badFeedbackBodies) {
      const r = await fetch(`${baseUrl}/api/solana/intelligence/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 400, `Expected 400 for feedback payload ${JSON.stringify(payload)}, got ${r.status}`);
    }

    // 6. Adversarial POST /api/solana/strategy-execute -> 400 (never 500)
    const badExecuteBodies: unknown[] = [
      [],
      { ownerAddress: ZERO_PUBKEY, strategyId: 'jupsol', amountUi: 100 },
      { ownerAddress: { toString: 1 }, strategyId: 'jupsol', amountUi: 100 },
      { ownerAddress: SOL_USER_A, strategyId: '__proto__', amountUi: 100 },
      { ownerAddress: SOL_USER_A, strategyId: 'constructor', amountUi: 100 },
      { ownerAddress: SOL_USER_A, strategyId: 'unknown_coin', amountUi: 100 },
      { ownerAddress: SOL_USER_A, strategyId: 'jupsol', sourceAsset: 'BTC', amountUi: 100 },
      { ownerAddress: SOL_USER_A, strategyId: 'jupsol', amountUi: -5 },
      { ownerAddress: SOL_USER_A, strategyId: 'jupsol', amountUi: '100' },
      { ownerAddress: SOL_USER_A, strategyId: 'jupsol', amountUi: 100, slippageBps: 9999 },
      { ownerAddress: SOL_USER_A, strategyId: 'jupsol', amountUi: 100, protocolFeeBps: 10 },
      { ownerAddress: SOL_USER_A, strategyId: 'kamino_usdc', sourceAsset: 'SOL', amountUi: 2 },
    ];
    for (const payload of badExecuteBodies) {
      const r = await fetch(`${baseUrl}/api/solana/strategy-execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 400, `Expected 400 for execute payload ${JSON.stringify(payload)}, got ${r.status}`);
    }

    // Malformed JSON on all 3 POST endpoints -> 400 (never 500)
    for (const ep of [
      '/api/solana/intelligence',
      '/api/solana/intelligence/feedback',
      '/api/solana/strategy-execute',
    ]) {
      const r = await fetch(`${baseUrl}${ep}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-valid-json',
      });
      assert.equal(r.status, 400, `Expected 400 for malformed JSON on ${ep}, got ${r.status}`);
    }
  } finally {
    globalThis.fetch = origFetch;
    clearSolanaIntelligenceCaches();
    clearSolanaOpportunitiesCaches();
    clearSolanaPositionMonitorCaches();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('fetchSolanaPositionMonitor exposes exact Kamino continuous APR+APY, JLP daily APR+APY, and LST epoch APR+APY with zero conflation', async () => {
  clearSolanaPositionMonitorCaches();
  const wallet = new PublicKey(crypto.createHash('sha256').update('intel-pos-test').digest()).toBase58();
  const kaminoUsdcRes = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
  const kaminoSolRes = 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q';
  const splProg = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('mock-rpc')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string; params?: unknown[] };
      if (body.method === 'getBalance') {
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 500_000 }, value: 1_000_000_000 } });
      }
      if (body.method === 'getTokenAccountsByOwner') {
        const filter = (body.params?.[1] ?? {}) as { programId?: string };
        if (filter.programId === splProg) {
          return jsonResp({
            jsonrpc: '2.0',
            id: 1,
            result: {
              context: { slot: 500_000 },
              value: [
                {
                  pubkey: new PublicKey(crypto.createHash('sha256').update('ata-jlp').digest()).toBase58(),
                  account: {
                    lamports: 2_039_280,
                    data: {
                      parsed: {
                        info: {
                          mint: SOLANA_JLP_MINT,
                          owner: wallet,
                          state: 'initialized',
                          tokenAmount: { amount: '1000000000', decimals: 6, uiAmount: 1000 },
                        },
                      },
                    },
                  },
                },
                {
                  pubkey: new PublicKey(crypto.createHash('sha256').update('ata-jupsol').digest()).toBase58(),
                  account: {
                    lamports: 2_039_280,
                    data: {
                      parsed: {
                        info: {
                          mint: SOLANA_JUPSOL_MINT,
                          owner: wallet,
                          state: 'initialized',
                          tokenAmount: { amount: '10000000000', decimals: 9, uiAmount: 10 },
                        },
                      },
                    },
                  },
                },
              ],
            },
          });
        }
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 500_000 }, value: [] } });
      }
      return jsonResp({ jsonrpc: '2.0', id: 1, result: [] });
    }
    if (url.includes('price/v3')) {
      return jsonResp({
        [SOLANA_WSOL_MINT]: { usdPrice: 60 },
        [SOLANA_JLP_MINT]: { usdPrice: 3.14 },
        [SOLANA_JUPSOL_MINT]: { usdPrice: 70 },
      });
    }
    if (url.includes('perps-api.jup.ag/v1/jlp-info')) {
      return jsonResp({ jlpAprPct: '32.10', jlpApyPct: '37.83', jlpPriceUsdFormatted: '3.14' });
    }
    if (url.includes('extra-api.sanctum.so/v1/sol-value')) {
      return jsonResp({ solValues: { [SOLANA_JUPSOL_MINT]: '1180000000' } });
    }
    if (url.includes('extra-api.sanctum.so/v1/apy')) {
      return jsonResp({ apys: { [SOLANA_JUPSOL_MINT]: 0.0651 } });
    }
    if (url.includes(`/users/${wallet}/obligations`)) {
      return jsonResp([
        {
          obligationAddress: new PublicKey(crypto.createHash('sha256').update('km-ob').digest()).toBase58(),
          state: {
            deposits: [{ depositReserve: kaminoUsdcRes, marketValueUsd: 5000, amountUi: 5000 }],
            borrows: [{ borrowReserve: kaminoSolRes, marketValueUsd: 2000, amountUi: 33.33 }],
          },
          refreshedStats: {
            userTotalDeposit: 5000,
            userTotalBorrow: 2000,
            loanToValue: 0.4,
            borrowLiquidationLimit: 4000,
          },
        },
      ]);
    }
    if (url.includes('/reserves/metrics')) {
      return jsonResp([
        {
          reserve: kaminoUsdcRes,
          liquidityToken: 'USDC',
          liquidityTokenMint: SOLANA_USDC_MINT,
          supplyApy: '0.0301',
          borrowApy: '0.0499',
          totalSupplyUsd: '158000000',
        },
        {
          reserve: kaminoSolRes,
          liquidityToken: 'SOL',
          liquidityTokenMint: SOLANA_WSOL_MINT,
          supplyApy: '0.0341',
          borrowApy: '0.0466',
          totalSupplyUsd: '142000000',
        },
      ]);
    }
    if (url.includes('lend/v1/earn/tokens')) return jsonResp([]);
    return jsonResp({}, 404);
  }) as typeof fetch;

  const res = await fetchSolanaPositionMonitor({
    address: wallet,
    rpcUrls: ['https://mock-rpc.example'],
    fetchFn: mockFetch,
  });

  const jlp = res.positions.find((p) => p.mint === SOLANA_JLP_MINT);
  assert.ok(jlp);
  assert.equal(jlp.aprPct, 32.1);
  assert.equal(jlp.apyPct, 37.83);
  assert.equal(jlp.compoundingModel, 'daily');
  assert.equal(jlp.compoundingPeriodsPerYear, 365);

  const jupsol = res.positions.find((p) => p.mint === SOLANA_JUPSOL_MINT);
  assert.ok(jupsol);
  assert.equal(jupsol.apyPct, 6.51);
  assert.equal(jupsol.aprPct, 6.31);
  assert.equal(jupsol.compoundingModel, 'epoch');
  assert.equal(jupsol.compoundingPeriodsPerYear, 146);

  const kamino = res.positions.find((p) => p.id.startsWith('kamino:'));
  assert.ok(kamino);
  assert.equal(kamino.supplyApyPct, 3.01);
  assert.equal(kamino.supplyAprPct, 2.97); // ln(1.0301)*100 = 2.97%
  assert.equal(kamino.borrowApyPct, 4.66);
  assert.equal(kamino.borrowAprPct, 4.55); // ln(1.0466)*100 = 4.55%
  assert.equal(kamino.compoundingModel, 'continuous');
  assert.equal(kamino.netCarryApyPct, 1.15); // 3.01 - 0.40 * 4.66 = 1.146 -> 1.15%
  assert.ok(
    res.summary.weightedAvgAprPct !== null &&
      res.summary.weightedAvgAprPct !== undefined &&
      res.summary.weightedAvgAprPct > 0
  );
});

test('Regression #161: daily pool with rewardAprPct > 0 sets rewardsAutoCompounded=true (zero Rust WASM APY drift) and feedback preserves persisted regimeCode in Solana & EVM commitments', async () => {
  clearSolanaIntelligenceCaches();
  clearSolanaOpportunitiesCaches();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'turgalium-reg161-'));
  const statePath = path.join(tmpDir, 'intel-state.json');

  try {
    // 1. Verify non-continuous (`daily`) pool with `rewardAprPct > 0` passes `rewardsAutoCompounded: true`
    const capturedCandidates: Array<{
      id: string;
      compoundingModel: string;
      aprPct?: number;
      apyPct?: number;
      baseAprPct?: number;
      rewardAprPct?: number;
      rewardsAutoCompounded?: boolean;
    }> = [];

    const rustParityBridge: RustIntelBridgeLike = {
      async initRustIntelEngine() {
        return {
          engineRuntime: 'rust-wasm',
          engineVersion: 'turgalium-rust-intel-v1.0.0',
          wasmPath: 'src/solana/turgalium_intel.wasm',
          wasmBytes: 144_369,
          wasmSha256: '64ba724ffdea10e4000000000000000000000000000000000000000000000000',
          protocolFeeBps: 0,
          fallbackReason: null,
        };
      },
      getRustIntelEngineInfo() {
        return {
          engineRuntime: 'rust-wasm',
          engineVersion: 'turgalium-rust-intel-v1.0.0',
          wasmPath: 'src/solana/turgalium_intel.wasm',
          wasmBytes: 144_369,
          wasmSha256: '64ba724ffdea10e4000000000000000000000000000000000000000000000000',
          protocolFeeBps: 0,
          fallbackReason: null,
        };
      },
      async getDefaultPolicyState() {
        return {
          version: 1,
          protocolFeeBps: 0,
          policyEpoch: 0,
          observationsCount: 0,
          maeBps: 0,
          rmseBps: 0,
          directionalAccuracyPct: 100,
          lastWeightDeltaBps: 0,
          weightsBps: {
            netApy: 2600,
            tvlDepth: 1600,
            rateStability: 1200,
            ilPenalty: 1100,
            utilizationPenalty: 800,
            oneClickBonus: 800,
            rewardDecayDiscount: 700,
            regimeFit: 1200,
          },
          weightsArrayBps: [2600, 1600, 1200, 1100, 800, 800, 700, 1200],
          policyHash: '0x' + 'cc'.repeat(32),
        };
      },
      async evaluateAndRankStrategies(state, _cond, cands) {
        capturedCandidates.push(...cands);
        return {
          engineRuntime: 'rust-wasm',
          engineVersion: 'turgalium-rust-intel-v1.0.0',
          protocolFeeBps: 0,
          policyEpoch: state?.policyEpoch ?? 0,
          policyHash: state?.policyHash ?? '0x' + 'cc'.repeat(32),
          regime: {
            engineRuntime: 'rust-wasm',
            regime: 'RISK_OFF_STRESS',
            regimeCode: 2,
            confidencePct: 88,
            rationale: 'Risk-off stress.',
            regimeScores: {
              HIGH_VOL_CHOP: 25,
              TRENDING_BULL: 5,
              RISK_OFF_STRESS: 88,
              LOW_VOL_COMPRESS: 10,
            },
          },
          ranked: cands.map((c, idx) => {
            // Mirror rust/turgalium-intel/src/rates.rs reward compounding branch exactly
            const baseApr = c.baseAprPct ?? c.aprPct ?? 0;
            const rewApr = c.rewardAprPct ?? 0;
            const computedApy = c.rewardsAutoCompounded
              ? aprToApyPct(baseApr + rewApr, c.compoundingModel)
              : Math.round((aprToApyPct(baseApr, c.compoundingModel) + rewApr) * 100) / 100;
            return {
              id: c.id,
              protocol: c.protocol,
              symbol: c.symbol,
              category: c.category,
              compoundingModel: c.compoundingModel,
              compoundingPeriodsPerYear: compoundingPeriodsPerYear(c.compoundingModel),
              aprPct: Math.round((baseApr + rewApr) * 100) / 100,
              apyPct: computedApy,
              baseAprPct: baseApr,
              rewardAprPct: rewApr,
              netEffectiveApyPct: computedApy,
              score: 90 - idx,
              rank: idx + 1,
              regimeFitLabel: 'STRONG_FIT',
              protocolFeeBps: 0,
              factorScores: {
                netApy: 90,
                tvlDepth: 85,
                rateStability: 80,
                ilPenalty: 95,
                utilizationPenalty: 85,
                oneClickBonus: 35,
                rewardDecayDiscount: 65,
                regimeFit: 90,
              },
            };
          }),
          rejected: [],
        };
      },
      async selfImprovePolicy(state) {
        const s = state ?? (await this.getDefaultPolicyState());
        return {
          engineRuntime: 'rust-wasm',
          protocolFeeBps: 0,
          state: {
            ...s,
            policyEpoch: s.policyEpoch + 1,
            observationsCount: s.observationsCount + 1,
            policyHash: '0x' + 'dd'.repeat(32),
          },
          batchMaeBps: 25,
          batchRmseBps: 25,
          batchDirectionalAccuracyPct: 100,
          acceptedObservations: 1,
          rejectedObservations: 0,
        };
      },
    };

    const dailyRewardPoolFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('yields.llama.fi/pools')) {
        return jsonResp({
          data: [
            {
              pool: 'daily-reward-vault',
              chain: 'Solana',
              project: 'kamino-liquidity',
              symbol: 'USDC-USDT',
              tvlUsd: 12_000_000,
              apy: 20.0,
              apyBase: 8.33,
              apyReward: 11.67,
              ilRisk: 'no',
              stablecoin: true,
              outlier: false,
            },
          ],
        });
      }
      return createMockLiveMarketFetch({ stressRates: true })(input);
    }) as typeof fetch;

    const intel = await fetchSolanaIntelligence({
      fetchFn: dailyRewardPoolFetch,
      rustBridge: rustParityBridge,
      stateFilePath: statePath,
      skipCache: true,
    });

    const dailyCand = capturedCandidates.find((c) => c.id === 'llama:daily-reward-vault');
    assert.ok(dailyCand, 'Expected daily reward vault candidate');
    assert.equal(dailyCand.compoundingModel, 'daily');
    assert.ok((dailyCand.rewardAprPct ?? 0) > 0, 'Expected non-zero rewardAprPct');
    assert.equal(dailyCand.rewardsAutoCompounded, true);

    const rankedDaily = intel.rankedStrategies.find((s) => s.id === 'llama:daily-reward-vault');
    assert.ok(rankedDaily);
    assert.ok(
      Math.abs(rankedDaily.apyPct - 20.0) <= 0.05,
      `Expected daily reward pool APY ~20.00%, got ${rankedDaily.apyPct}%`
    );

    // 2. Verify persisted lastRegimeCode === 2 (RISK_OFF_STRESS) is encoded in feedback commitments
    const persisted = JSON.parse(await readFile(statePath, 'utf8')) as {
      lastRegimeCode?: number;
    };
    assert.equal(persisted.lastRegimeCode, 2);

    const fb = await runSolanaIntelligenceFeedback({
      mode: 'observation',
      observations: [{ strategyId: 'llama:daily-reward-vault', realizedApyPct: 19.8, predictedApyPct: 20.0 }],
      rustBridge: rustParityBridge,
      stateFilePath: statePath,
    });

    assert.ok(fb.smartContracts.solanaRecordOutcomeIxDataBase64);
    const ixBuf = Buffer.from(fb.smartContracts.solanaRecordOutcomeIxDataBase64, 'base64');
    assert.equal(ixBuf[0], 2, 'Opcode 2 = RecordOutcomeAndEvolve');
    assert.equal(ixBuf[41], 2, 'Solana RecordOutcomeAndEvolve byte 41 must encode persisted regimeCode=2');

    assert.ok(fb.smartContracts.evmEvolveCalldataHex);
    assert.ok(fb.smartContracts.evmEvolveCalldataHex.startsWith('0xef3cf66f'));
    // EVM word 4 (0-indexed word 3 after 4-byte selector = chars 10 + 3*64 .. 10 + 4*64) is uint8 newRegimeCode
    const evmRegimeWordHex = fb.smartContracts.evmEvolveCalldataHex.slice(10 + 3 * 64, 10 + 4 * 64);
    assert.equal(
      parseInt(evmRegimeWordHex, 16),
      2,
      'EVM recordOutcomeAndEvolve calldata word 3 must encode persisted regimeCode=2'
    );
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
