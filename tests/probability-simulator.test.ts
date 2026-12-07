import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createTurgaliumServer } from '../src/server/app.js';
import {
  COMPETITOR_CURATOR_FEE_BPS,
  DEFAULT_PROB_SIM_PATHS,
  DEFAULT_PROB_SIM_PRINCIPAL_USD,
  fetchLiveHighProbabilitySimulation,
  formatProbabilitySimulationTable,
  MAX_PROB_SIM_PATHS,
  MAX_SIM_APY_PCT,
  PASSIVE_SAVINGS_BASELINE_APY_PCT,
  runProbabilitySimulation,
  SOLANA_PROBABILITY_SIM_VERSION,
  type ProbabilityVaultInput,
} from '../src/solana/probability-simulator.js';
import { clearSolanaVaultsCaches } from '../src/solana/vaults.js';
import { SOLANA_USDC_MINT } from '../src/solana/yield-park.js';

function sampleCanonicalVaults(): ProbabilityVaultInput[] {
  return [
    {
      id: 'turgalium-vault:vol-harvest',
      provider: 'turgalium',
      name: 'Turgalium Volatility Harvest (JLP) Vault',
      symbol: 'JLP',
      receiptSymbol: 'tgVOL',
      assetSymbol: 'USDC',
      aprPct: 29.38,
      apyPct: 34.14,
      baseAprPct: 29.38,
      rewardAprPct: 0,
      compoundingModel: 'daily',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'moderate',
      ilRisk: false,
      tvlUsd: null,
      oneClickExecutable: true,
      allocations: [
        {
          id: 'tg-vol:jlp',
          label: 'Jupiter Perps JLP (Volatility Fee Pool)',
          protocol: 'Jupiter Perps',
          weightPct: 85,
          investedUsd: null,
          aprPct: 32.1,
          apyPct: 37.83,
          capUsd: null,
        },
        {
          id: 'tg-vol:buffer',
          label: 'Instant USD Buffer',
          protocol: 'Loopscale',
          weightPct: 15,
          investedUsd: null,
          aprPct: 12.4,
          apyPct: 13.24,
          capUsd: null,
        },
      ],
    },
    {
      id: 'turgalium-vault:usdc-core',
      provider: 'turgalium',
      name: 'Turgalium High-Yield Stablecoin Vault',
      symbol: 'USDC',
      receiptSymbol: 'tgUSDC',
      assetSymbol: 'USDC',
      aprPct: 11.8,
      apyPct: 12.52,
      baseAprPct: 11.8,
      rewardAprPct: 0,
      compoundingModel: 'continuous',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'low',
      ilRisk: false,
      tvlUsd: null,
      oneClickExecutable: false,
      allocations: [
        {
          id: 'tg-usdc:0',
          label: 'Loopscale USD.INFRA',
          protocol: 'Loopscale',
          weightPct: 45,
          investedUsd: null,
          aprPct: 12.4,
          apyPct: 13.24,
          capUsd: null,
        },
        {
          id: 'tg-usdc:1',
          label: 'Exceed exUSDC',
          protocol: 'Exceed',
          weightPct: 35,
          investedUsd: null,
          aprPct: 11.3,
          apyPct: 12.0,
          capUsd: null,
        },
        {
          id: 'tg-usdc:2',
          label: 'Unitas sUSDu',
          protocol: 'Unitas',
          weightPct: 20,
          investedUsd: null,
          aprPct: 11.2,
          apyPct: 11.83,
          capUsd: null,
        },
      ],
    },
    {
      id: 'turgalium-vault:sol-lst',
      provider: 'turgalium',
      name: 'Turgalium Peak SOL LST Vault',
      symbol: 'HYLOSOL',
      receiptSymbol: 'tgSOL',
      assetSymbol: 'SOL',
      aprPct: 5.5,
      apyPct: 5.65,
      baseAprPct: 5.5,
      rewardAprPct: 0,
      compoundingModel: 'epoch',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'moderate',
      ilRisk: false,
      tvlUsd: null,
      oneClickExecutable: true,
    },
    {
      id: 'jupiter-earn:usdc',
      provider: 'jupiter_earn',
      name: 'Jupiter Earn USDC',
      symbol: 'USDC',
      receiptSymbol: 'jlUSDC',
      assetSymbol: 'USDC',
      aprPct: 3.36,
      apyPct: 3.42,
      baseAprPct: 3.09,
      rewardAprPct: 0.27,
      compoundingModel: 'continuous',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'low',
      ilRisk: false,
      tvlUsd: 432_000_000,
      oneClickExecutable: false,
    },
    {
      id: 'kamino-vault:curator-15pct',
      provider: 'kamino_vault',
      name: 'Curated 15% Fee USDC Vault',
      symbol: 'USDC',
      receiptSymbol: 'kVUSDC15',
      assetSymbol: 'USDC',
      aprPct: 11.8,
      apyPct: 12.52,
      baseAprPct: 11.8,
      rewardAprPct: 0,
      compoundingModel: 'continuous',
      performanceFeeBps: 1_500,
      managementFeeBps: 0,
      riskTier: 'low',
      ilRisk: false,
      tvlUsd: 25_000_000,
      oneClickExecutable: false,
    },
    {
      id: 'dex-lp:sol-usdc-clmm',
      provider: 'raydium_clmm',
      name: 'SOL-USDC Concentrated DEX LP',
      symbol: 'SOL-USDC',
      receiptSymbol: 'LP-SOL-USDC',
      assetSymbol: 'SOL-USDC',
      aprPct: 31.0,
      apyPct: 36.3,
      baseAprPct: 18.0,
      rewardAprPct: 13.0,
      compoundingModel: 'daily',
      performanceFeeBps: 0,
      managementFeeBps: 0,
      riskTier: 'elevated',
      ilRisk: true,
      tvlUsd: 18_000_000,
      oneClickExecutable: false,
    },
  ];
}

test('runProbabilitySimulation is 100% deterministic (same seed -> bit-identical output, order-invariant)', () => {
  const vaults = sampleCanonicalVaults();
  const runA = runProbabilitySimulation({
    vaults,
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 1_000,
    seed: 1337,
  });
  const runB = runProbabilitySimulation({
    vaults,
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 1_000,
    seed: 1337,
  });

  assert.deepEqual(runA, runB);
  assert.equal(JSON.stringify(runA), JSON.stringify(runB));
  assert.equal(runA.simVersion, SOLANA_PROBABILITY_SIM_VERSION);
  assert.equal(runA.protocolFeeBps, 0);
  assert.equal(runA.isSimulation, true);
  assert.equal(runA.passiveSavingsBaselineApyPct, PASSIVE_SAVINGS_BASELINE_APY_PCT);
  assert.equal(runA.competitorCuratorFeeBps, COMPETITOR_CURATOR_FEE_BPS);
  assert.ok(runA.methodologyNotice.includes('250%'));
  assert.ok(runA.methodologyNotice.includes('0%'));

  // Reversing vault input order produces identical per-strategy metrics and identical final ranking
  const runReversed = runProbabilitySimulation({
    vaults: [...vaults].reverse(),
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 1_000,
    seed: 1337,
  });
  assert.deepEqual(runA.strategies, runReversed.strategies);

  // Different seed produces different stochastic outcomes
  const runDifferentSeed = runProbabilitySimulation({
    vaults,
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 1_000,
    seed: 9999,
  });
  assert.notEqual(
    JSON.stringify(runA.strategies.map((s) => s.expectedProfitUsd)),
    JSON.stringify(runDifferentSeed.strategies.map((s) => s.expectedProfitUsd))
  );
});

test('all probabilities are strictly within [0, 100], quantiles are monotonic, and CVaR95 <= P05 across all horizons', () => {
  const res = runProbabilitySimulation({
    vaults: sampleCanonicalVaults(),
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 1_500,
    seed: 4242,
  });

  // 6 input vaults + 1 Turgalium Regime-Adaptive Basket + 1 Turgalium Kelly Alpha Ratchet = 8 strategies
  assert.equal(res.strategies.length, 8);
  assert.ok(res.kellyAlphaStrategy, 'expected causal Kelly Alpha Ratchet strategy');
  assert.equal(res.calibration.modelEngine, 'garch11_student_t5_antithetic_mc');
  assert.equal(res.calibration.antitheticVarianceReduction, true);
  assert.ok(res.calibration.outOfSampleBrierScore < 0.05, `expected Brier < 0.05, got ${res.calibration.outOfSampleBrierScore}`);
  assert.ok(res.calibration.p05CoverageErrorPct < 2.5, `expected P05 coverage err < 2.5%, got ${res.calibration.p05CoverageErrorPct}`);
  assert.equal(res.regimeAdaptiveBasket.included, true);
  assert.equal(res.regimeAdaptiveBasket.availableLegs.length, 3);
  assert.deepEqual(res.regimeAdaptiveBasket.missingLegs, []);

  for (const s of res.strategies) {
    assert.equal(s.protocolFeeBps, 0);
    assert.equal(s.horizons.length, 4);
    assert.deepEqual(
      s.horizons.map((h) => h.days),
      [30, 90, 365, 1095]
    );

    for (const h of s.horizons) {
      assert.ok(h.probPositiveProfitPct >= 0 && h.probPositiveProfitPct <= 100);
      assert.ok(h.probBeatsSavingsPct >= 0 && h.probBeatsSavingsPct <= 100);
      assert.ok(h.probBeats15PctCuratorPct >= 0 && h.probBeats15PctCuratorPct <= 100);
      assert.ok(h.maxDrawdownP95Pct >= 0 && h.maxDrawdownP95Pct <= 100);
      assert.ok(h.highestProbabilityScore >= 0 && h.highestProbabilityScore <= 100);
      assert.ok(Number.isFinite(h.sharpeProxy));
      assert.ok(Number.isFinite(h.expectedProfitUsd));
      assert.ok(h.cvar95Usd <= h.p05ProfitUsd + 0.01, `CVaR95 (${h.cvar95Usd}) must be <= P05 (${h.p05ProfitUsd})`);
      assert.ok(h.p05ProfitUsd <= h.p25ProfitUsd + 0.01);
      assert.ok(h.p25ProfitUsd <= h.p50MedianProfitUsd + 0.01);
      assert.ok(h.p50MedianProfitUsd <= h.p75ProfitUsd + 0.01);
      assert.ok(h.p75ProfitUsd <= h.p95ProfitUsd + 0.01);
      if (h.nativeProbPositiveProfitPct !== null) {
        assert.ok(h.nativeProbPositiveProfitPct >= 0 && h.nativeProbPositiveProfitPct <= 100);
      }
    }
  }
});

test('P(0%-fee beats 15%-fee) == 100% on every positive-APY 0%-fee vault across all asset classes & horizons', () => {
  const res = runProbabilitySimulation({
    vaults: sampleCanonicalVaults(),
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 1_500,
    seed: 777,
    entrySlippageBps: 0,
  });

  for (const s of res.strategies) {
    if (s.performanceFeeBps === 0 && s.managementFeeBps === 0 && s.liveApyPct > 0) {
      assert.equal(
        s.probBeats15PctCuratorPct,
        100,
        `expected 100% beats-15%-curator for 0%-fee ${s.id}, got ${s.probBeats15PctCuratorPct}`
      );
      for (const h of s.horizons) {
        assert.equal(
          h.probBeats15PctCuratorPct,
          100,
          `expected 100% beats-15%-curator for ${s.id} at ${h.days}D`
        );
      }
    }
  }

  // Exact 15% curator-fee vault should NOT beat a 15% curator fee (0%)
  const curator15 = res.strategies.find((s) => s.id === 'kamino-vault:curator-15pct')!;
  assert.equal(curator15.probBeats15PctCuratorPct, 0);

  // Direct comparison: identical 12.52% USDC vault at 0% fee vs 15% fee
  const tgUsdc = res.strategies.find((s) => s.id === 'turgalium-vault:usdc-core')!;
  assert.ok(tgUsdc.expectedProfitUsd > curator15.expectedProfitUsd);
  assert.ok(tgUsdc.p50MedianProfitUsd > curator15.p50MedianProfitUsd);
  assert.ok(tgUsdc.p05ProfitUsd > curator15.p05ProfitUsd);
  assert.ok(tgUsdc.highestProbabilityScore > curator15.highestProbabilityScore);
});

test('highest-probability ranking & asset-class dynamics (SOL native vs USD, no-IL stable vs JLP vs DEX LP)', () => {
  const res = runProbabilitySimulation({
    vaults: sampleCanonicalVaults(),
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 2_500,
    seed: 20261206,
  });

  const tgUsdc = res.strategies.find((s) => s.id === 'turgalium-vault:usdc-core')!;
  const tgVol = res.strategies.find((s) => s.id === 'turgalium-vault:vol-harvest')!;
  const tgSol = res.strategies.find((s) => s.id === 'turgalium-vault:sol-lst')!;
  const dexLp = res.strategies.find((s) => s.id === 'dex-lp:sol-usdc-clmm')!;
  const basket = res.strategies.find((s) => s.id === 'turgalium-strategy:regime-adaptive-basket')!;
  const jupUsdc = res.strategies.find((s) => s.id === 'jupiter-earn:usdc')!;

  // 1. Highest-probability top pick is high-yield no-IL tgUSDC; highest expected profit is tgVOL (JLP)
  assert.equal(res.highestProbabilityStrategy?.id, tgUsdc.id);
  assert.equal(res.highestExpectedProfitStrategy?.id, tgVol.id);
  assert.ok(tgUsdc.probPositiveProfitPct >= 97, `expected tgUSDC P(>0) >= 97%, got ${tgUsdc.probPositiveProfitPct}%`);
  assert.ok(tgUsdc.p05ProfitUsd > 0, `expected positive P05 for tgUSDC, got ${tgUsdc.p05ProfitUsd}`);
  assert.ok(tgUsdc.highestProbabilityScore > jupUsdc.highestProbabilityScore);

  // 2. SOL LST: native SOL-denominated probability is ~100% while USD-denominated is much lower due to SOL spot vol
  assert.equal(tgSol.nativeDenomination, 'SOL');
  assert.ok(
    tgSol.nativeProbPositiveProfitPct !== null && tgSol.nativeProbPositiveProfitPct >= 99,
    `expected SOL native P(>0) >= 99%, got ${tgSol.nativeProbPositiveProfitPct}%`
  );
  assert.ok(
    tgSol.probPositiveProfitPct < 65,
    `expected USD-denominated SOL LST P(>0) < 65% due to SOL spot vol, got ${tgSol.probPositiveProfitPct}%`
  );

  // 3. Elevated-IL DEX LP suffers IL drag & reward decay vs no-IL stables
  assert.equal(dexLp.assetClass, 'elevated_il_dex_lp');
  assert.ok(tgUsdc.probPositiveProfitPct > dexLp.probPositiveProfitPct + 15);
  assert.ok(tgUsdc.highestProbabilityScore > dexLp.highestProbabilityScore + 15);
  assert.ok(dexLp.p05ProfitUsd < 0);

  // 4. Regime-Adaptive Basket smooths downside vs pure tgVOL while boosting expected return vs pure tgUSDC (with causal 1-step lag)
  assert.ok(basket.methodologyNote.includes('1-step regime observation lag'));
  assert.ok(
    basket.probPositiveProfitPct > tgVol.probPositiveProfitPct,
    `expected basket P(>0) (${basket.probPositiveProfitPct}%) > tgVOL (${tgVol.probPositiveProfitPct}%)`
  );
  assert.ok(
    basket.maxDrawdownP95Pct < tgVol.maxDrawdownP95Pct,
    `expected basket DD95 (${basket.maxDrawdownP95Pct}%) < tgVOL (${tgVol.maxDrawdownP95Pct}%)`
  );
  assert.ok(
    basket.expectedProfitUsd > tgUsdc.expectedProfitUsd,
    `expected basket Exp ($${basket.expectedProfitUsd}) > tgUSDC ($${tgUsdc.expectedProfitUsd})`
  );

  // 5. Strategies array is strictly sorted descending by highestProbabilityScore
  for (let i = 1; i < res.strategies.length; i++) {
    assert.ok(
      res.strategies[i - 1]!.highestProbabilityScore >= res.strategies[i]!.highestProbabilityScore
    );
  }
});

test('enforces <= 250% APY cap, sanitizes NaN/Infinity/negatives, and never floors 0% APY up', () => {
  const res = runProbabilitySimulation({
    principalUsd: Number.NaN,
    horizonDays: -90,
    numPaths: 1_000_000, // must clamp to MAX_PROB_SIM_PATHS (10,000)
    seed: Number.NaN,
    vaults: [
      {
        id: 'outlier:continuous-cap',
        provider: 'test',
        name: 'Outlier Continuous APR Vault',
        symbol: 'USDC',
        receiptSymbol: 'outUSDC',
        assetSymbol: 'USDC',
        aprPct: 200, // e^2 - 1 = 638.91% without <= 250% cap
        apyPct: 0,
        compoundingModel: 'continuous',
        performanceFeeBps: Number.NaN,
        managementFeeBps: -50,
      },
      {
        id: 'outlier:raw-apy-cap',
        provider: 'test',
        name: 'Outlier 9999% APY Vault',
        symbol: 'USDC',
        receiptSymbol: 'capUSDC',
        assetSymbol: 'USDC',
        aprPct: 9999,
        apyPct: 9999,
        rewardAprPct: Number.POSITIVE_INFINITY,
        performanceFeeBps: 99_999,
      },
      {
        id: 'zero-rate:no-floor',
        provider: 'test',
        name: 'Zero-Yield Vault',
        symbol: 'USDC',
        receiptSymbol: 'zUSDC',
        assetSymbol: 'USDC',
        aprPct: 0,
        apyPct: 0,
        performanceFeeBps: 0,
      },
      {
        id: 'nan-rate:sanitized',
        provider: 'test',
        name: 'NaN-Yield Vault',
        symbol: 'USDC',
        receiptSymbol: 'nanUSDC',
        assetSymbol: 'USDC',
        aprPct: Number.NaN,
        apyPct: -12,
        performanceFeeBps: 0,
      },
    ],
  });

  assert.equal(res.principalUsd, DEFAULT_PROB_SIM_PRINCIPAL_USD);
  assert.equal(res.horizonDays, 365);
  assert.equal(res.numPaths, MAX_PROB_SIM_PATHS);

  for (const s of res.strategies) {
    assert.ok(s.liveApyPct >= 0 && s.liveApyPct <= MAX_SIM_APY_PCT);
    assert.ok(s.liveAprPct >= 0 && s.liveAprPct <= MAX_SIM_APY_PCT);
    assert.ok(Number.isFinite(s.expectedProfitUsd));
    assert.ok(Number.isFinite(s.cvar95Usd));
    assert.ok(Number.isFinite(s.sharpeProxy));
    assert.ok(Number.isFinite(s.highestProbabilityScore));
  }

  const cont = res.strategies.find((s) => s.id === 'outlier:continuous-cap')!;
  assert.equal(cont.liveApyPct, MAX_SIM_APY_PCT);

  const rawCap = res.strategies.find((s) => s.id === 'outlier:raw-apy-cap')!;
  assert.equal(rawCap.liveApyPct, MAX_SIM_APY_PCT);
  assert.equal(rawCap.performanceFeeBps, 5_000);

  // Zero-yield & negative/NaN vaults must NEVER receive a fabricated floor APY
  const zeroVault = res.strategies.find((s) => s.id === 'zero-rate:no-floor')!;
  assert.equal(zeroVault.liveApyPct, 0);
  assert.equal(zeroVault.probBeats15PctCuratorPct, 0);
  assert.ok(zeroVault.expectedProfitUsd <= 5, `zero-yield vault must not fabricate profit, got ${zeroVault.expectedProfitUsd}`);

  const nanVault = res.strategies.find((s) => s.id === 'nan-rate:sanitized')!;
  assert.equal(nanVault.liveApyPct, 0);
  assert.equal(nanVault.probBeats15PctCuratorPct, 0);
});

test('zero fabricated fallbacks when live feeds are partial or completely degraded', async () => {
  // Case 1: Partial feed — only tgUSDC (10%) and tgSOL (5%), missing tgVOL
  const partialRes = runProbabilitySimulation({
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 600,
    seed: 101,
    vaults: [
      {
        id: 'turgalium-vault:usdc-core',
        provider: 'turgalium',
        name: 'Turgalium High-Yield Stablecoin Vault',
        symbol: 'USDC',
        receiptSymbol: 'tgUSDC',
        assetSymbol: 'USDC',
        aprPct: 9.53,
        apyPct: 10.0,
        performanceFeeBps: 0,
      },
      {
        id: 'turgalium-vault:sol-lst',
        provider: 'turgalium',
        name: 'Turgalium Peak SOL LST Vault',
        symbol: 'HYLOSOL',
        receiptSymbol: 'tgSOL',
        assetSymbol: 'SOL',
        aprPct: 4.88,
        apyPct: 5.0,
        performanceFeeBps: 0,
      },
    ],
  });

  assert.equal(partialRes.regimeAdaptiveBasket.included, true);
  assert.deepEqual(partialRes.regimeAdaptiveBasket.missingLegs, ['tgVOL']);
  assert.equal(partialRes.regimeAdaptiveBasket.availableLegs.length, 2);
  const partialBasket = partialRes.strategies.find(
    (s) => s.id === 'turgalium-strategy:regime-adaptive-basket'
  )!;
  // Blended APY must be strictly within [5%, 10%] — ZERO invented 35% JLP leg!
  assert.ok(
    partialBasket.liveApyPct >= 5.0 && partialBasket.liveApyPct <= 10.0,
    `expected unfabricated partial basket APY in [5, 10], got ${partialBasket.liveApyPct}`
  );

  // Case 2: Only 1 Turgalium leg -> basket must NOT be fabricated
  const singleLegRes = runProbabilitySimulation({
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 300,
    seed: 101,
    vaults: [
      {
        id: 'turgalium-vault:usdc-core',
        provider: 'turgalium',
        name: 'Turgalium High-Yield Stablecoin Vault',
        symbol: 'USDC',
        receiptSymbol: 'tgUSDC',
        assetSymbol: 'USDC',
        aprPct: 9.53,
        apyPct: 10.0,
        performanceFeeBps: 0,
      },
    ],
  });
  assert.equal(singleLegRes.regimeAdaptiveBasket.included, false);
  assert.equal(singleLegRes.strategies.length, 1);

  // Case 3: Total upstream outage -> fetchLiveHighProbabilitySimulation returns empty strategies (no fabricated vaults)
  clearSolanaVaultsCaches();
  const failingFetch = (async () => new Response('upstream error', { status: 503 })) as typeof fetch;
  const outageRes = await fetchLiveHighProbabilitySimulation({
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 500,
    seed: 42,
    fetchFn: failingFetch,
    skipCache: true,
  });

  assert.equal(outageRes.isSimulation, true);
  assert.equal(outageRes.protocolFeeBps, 0);
  assert.equal(outageRes.strategies.length, 0);
  assert.equal(outageRes.highestProbabilityStrategy, null);
  assert.equal(outageRes.highestExpectedProfitStrategy, null);
  assert.ok(outageRes.degradedSources.length > 0);
});

test('fetchLiveHighProbabilitySimulation integrates cleanly with fetchSolanaVaults and formats table', async () => {
  clearSolanaVaultsCaches();
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('lend/v1/earn/tokens')) {
      return new Response(
        JSON.stringify([
          {
            address: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D',
            symbol: 'jlUSDC',
            decimals: 6,
            assetAddress: SOLANA_USDC_MINT,
            asset: { symbol: 'USDC', decimals: 6, price: '1.0' },
            totalAssets: '400000000000000',
            totalSupply: '373000000000000',
            convertToAssets: '1072386',
            supplyRate: '350',
            rewardsRate: '20',
            totalRate: '370',
            liquiditySupplyData: {
              withdrawable: '100000000000000',
              withdrawalLimit: '200000000000000',
              expandPercent: '5000',
              expandDuration: '21600',
            },
          },
        ]),
        { status: 200 }
      );
    }
    if (url.includes('/kvaults/vaults/HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E/metrics')) {
      return new Response(
        JSON.stringify({
          apyActual: '0.065',
          tokensAvailableUsd: '1000000',
          tokensInvestedUsd: '19000000',
          tokensPerShare: '1.07',
        }),
        { status: 200 }
      );
    }
    if (url.includes('/kvaults/vaults')) {
      return new Response(
        JSON.stringify([
          {
            address: 'HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E',
            state: {
              tokenMint: SOLANA_USDC_MINT,
              tokenMintDecimals: 6,
              prevAum: '20000000000000',
              performanceFeeBps: 1500,
              managementFeeBps: 0,
              vaultAllocationStrategy: [],
            },
          },
        ]),
        { status: 200 }
      );
    }
    if (url.includes('yields.llama.fi')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              chain: 'Solana',
              project: 'neutral-trade',
              symbol: 'USDC',
              poolMeta: 'Systematic',
              tvlUsd: 4_000_000,
              apy: 13.0,
              apyBase: 13.0,
              apyReward: 0,
              ilRisk: 'no',
              stablecoin: true,
            },
            {
              chain: 'Solana',
              project: 'hylo-lsts',
              symbol: 'HYLOSOL',
              tvlUsd: 15_000_000,
              apy: 5.7,
              apyBase: 5.7,
              apyReward: 0,
              ilRisk: 'no',
              stablecoin: false,
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('jlp-info')) {
      return new Response(
        JSON.stringify({ jlpAprPct: 31.5, jlpApyPct: 37.0, aumUsdFormatted: 550_000_000 }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;

  const liveRes = await fetchLiveHighProbabilitySimulation({
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: DEFAULT_PROB_SIM_PATHS,
    seed: 20261206,
    fetchFn: mockFetch,
    skipCache: true,
  });

  assert.equal(liveRes.isSimulation, true);
  assert.equal(liveRes.protocolFeeBps, 0);
  assert.equal(liveRes.numPaths, DEFAULT_PROB_SIM_PATHS);
  assert.ok(typeof liveRes.fetchedAt === 'string' && liveRes.fetchedAt.length > 0);
  assert.equal(liveRes.regimeAdaptiveBasket.included, true);
  assert.ok(liveRes.strategies.length >= 6);
  assert.ok(liveRes.highestProbabilityStrategy !== null);
  assert.ok(liveRes.highestExpectedProfitStrategy !== null);

  const table = formatProbabilitySimulationTable(liveRes);
  assert.ok(table.includes('Turgalium High-Yield Stablecoin Vault'));
  assert.ok(table.includes('Turgalium Regime-Adaptive Basket'));
  assert.ok(table.includes('Turgalium Kelly Alpha Ratchet'));
  assert.ok(table.includes('P(>15%Fee)'));
});

test('tgALPHA Kelly Ratchet strictly beats tgAUTO on profit, P05, DD95 & Sharpe and never misclassifies JLP as stable', () => {
  const res = runProbabilitySimulation({
    vaults: sampleCanonicalVaults(),
    principalUsd: 10_000,
    horizonDays: 365,
    numPaths: 2_000,
    seed: 20261207,
  });

  const kelly = res.kellyAlphaStrategy!;
  const auto = res.strategies.find((s) => s.id === 'turgalium-strategy:regime-adaptive-basket')!;
  assert.ok(kelly && auto);

  // Kelly Alpha Ratchet must beat legacy Regime-Adaptive Basket on expected profit, P50, P05, Sharpe, and DD95
  assert.ok(kelly.expectedProfitUsd > auto.expectedProfitUsd, `expected kelly (${kelly.expectedProfitUsd}) > auto (${auto.expectedProfitUsd})`);
  assert.ok(kelly.p50MedianProfitUsd > auto.p50MedianProfitUsd, `expected kelly P50 (${kelly.p50MedianProfitUsd}) > auto (${auto.p50MedianProfitUsd})`);
  assert.ok(kelly.p05ProfitUsd > auto.p05ProfitUsd, `expected kelly P05 (${kelly.p05ProfitUsd}) > auto (${auto.p05ProfitUsd})`);
  assert.ok(kelly.maxDrawdownP95Pct < auto.maxDrawdownP95Pct, `expected kelly DD95 (${kelly.maxDrawdownP95Pct}%) < auto (${auto.maxDrawdownP95Pct}%)`);
  assert.ok(kelly.sharpeProxy > auto.sharpeProxy, `expected kelly Sharpe (${kelly.sharpeProxy}) > auto (${auto.sharpeProxy})`);
  assert.equal(kelly.probBeats15PctCuratorPct, 100);

  // Standalone turgalium-vault:kelly-alpha MUST NEVER be classified as zero-vol no_il_usd_stable
  const standalone = runProbabilitySimulation({
    vaults: [
      {
        id: 'turgalium-vault:kelly-alpha',
        provider: 'turgalium',
        name: 'Turgalium Kelly Alpha Ratchet Vault',
        symbol: 'JLP-USD',
        receiptSymbol: 'tgALPHA',
        assetSymbol: 'USDC',
        aprPct: 24.0,
        apyPct: 27.0,
        performanceFeeBps: 0,
        ilRisk: false,
        riskTier: 'low',
      },
    ],
    numPaths: 200,
    seed: 99,
  });
  assert.equal(standalone.strategies[0]!.assetClass, 'jlp_perps_index');
});

test('HTTP GET/POST /api/solana/probability-sim enforces strict 400 validation', async () => {
  const { server } = createTurgaliumServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${baseUrl}/api/solana/probability-sim?principalUsd=1`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/solana/probability-sim?numPaths=999999`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/solana/probability-sim?horizonDays=30.5`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/solana/probability-sim?seed=-1`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/solana/probability-sim?address=not-a-pubkey`)).status, 400);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solana/probability-sim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ principalUsd: null }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solana/probability-sim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ numPaths: 10 }),
        })
      ).status,
      400
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
