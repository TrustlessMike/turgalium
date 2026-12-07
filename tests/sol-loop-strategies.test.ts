import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  auditSolLstLoopPosition,
  buildSolLoopExecutionPlan,
  computeKinkedBorrowApyPct,
  evaluateAndCondenseSolLoopStrategies,
  SOL_LOOP_STRATEGY_SPECS,
  type SolLoopMarketSnapshot,
} from '../src/solana/sol-loop-strategies.js';
import {
  buildJlpLoopExecutionPlan,
  computeCrashToLiquidationPct,
  evaluateAndCondenseJlpStrategies,
  JLP_STRATEGY_SPECS,
  type JlpMarketSnapshot,
} from '../src/solana/jlp-loop-strategies.js';
import { handleSolanaRoutes } from '../src/server/solana-routes.js';

/**
 * Deterministic market fixture grounded in verified live Solana mainnet observations
 * (Marginfi SOL 5.12% APY @ 89.6% util; Kamino SOL 4.62% APY @ 86.2% util; real Jupiter RT slippage).
 */
function createRealisticMarketFixture(): SolLoopMarketSnapshot {
  return {
    version: 'turgalium-sol-loops-v1',
    fetchedAt: '2026-12-07T18:45:00.000Z',
    probePrincipalSol: 100,
    borrowVenues: {
      marginfi: {
        venue: 'marginfi',
        label: 'Marginfi / Project 0 Main',
        poolAddress: 'CCKtUs6Cgwo4aaQUmBPmyoApH2gUDErxNZCAntD6LYGh',
        supplyApyPct: 4.56,
        borrowAprPct: 4.99,
        borrowApyPct: 5.12,
        utilizationPct: 89.55,
        kinkUtilizationPct: 90.0,
        headroomToKinkPct: 0.45,
        totalSupplyUsd: null,
        oracleSolPriceUsd: 60.5,
        source: 'onchain_rpc',
      },
      kamino: {
        venue: 'kamino',
        label: 'Kamino Main Market',
        poolAddress: 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q',
        supplyApyPct: 3.37,
        borrowAprPct: 4.52,
        borrowApyPct: 4.624,
        utilizationPct: 86.18,
        kinkUtilizationPct: 90.0,
        headroomToKinkPct: 3.82,
        totalSupplyUsd: 153_000_000,
        oracleSolPriceUsd: 60.5,
        source: 'kamino_api',
      },
    },
    lsts: [
      {
        symbol: 'JitoSOL',
        name: 'Jito Staked SOL',
        mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
        liquidityTier: 'deep',
        liveStakingApyPct: 5.27,
        inceptionApyPct: 6.11,
        stakingApySource: 'defillama_live',
        sanctumSolValue: 1.2758,
        executableSolPerLst: 1.2757,
        roundTripLossBps: 0.95,
        roundTripRoutes: ['Manifest', 'Whirlpool'],
        oracleVsExecutableGapBps: 4.6,
        marginfi: {
          bankAddress: 'Bohoc1ikHLD7xKJuzTyiTyCwzaL5N7ggJQu75A8mKYM8',
          lendingAprPct: 0.03,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          oraclePriceUsd: 77.2,
        },
        kamino: {
          supported: true,
          supplyApyPct: 0,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          supplyUsd: 64_000_000,
        },
      },
      {
        symbol: 'mSOL',
        name: 'Marinade Staked SOL',
        mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
        liquidityTier: 'deep',
        liveStakingApyPct: 5.566,
        inceptionApyPct: 6.13,
        stakingApySource: 'defillama_live',
        sanctumSolValue: 1.3766,
        executableSolPerLst: 1.3765,
        roundTripLossBps: 1.54,
        roundTripRoutes: ['Meteora DLMM', 'Whirlpool'],
        oracleVsExecutableGapBps: 0.5,
        marginfi: {
          bankAddress: '22DcjMZrMwC5Bpa5AGBsmjc5V9VuQrXG6N9ZtdUNyYGE',
          lendingAprPct: 0.14,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          oraclePriceUsd: 83.28,
        },
        kamino: {
          supported: true,
          supplyApyPct: 0.003,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          supplyUsd: 13_700_000,
        },
      },
      {
        symbol: 'jupSOL',
        name: 'Jupiter Staked SOL',
        mint: 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v',
        liquidityTier: 'deep',
        liveStakingApyPct: 5.35,
        inceptionApyPct: 6.49,
        stakingApySource: 'defillama_live',
        sanctumSolValue: 1.1839,
        executableSolPerLst: 1.1838,
        roundTripLossBps: 1.31,
        roundTripRoutes: ['Whirlpool', 'Meteora DLMM'],
        oracleVsExecutableGapBps: -6.1,
        marginfi: {
          bankAddress: '8LaUZadNqtzuCG7iCvZd7d5cbquuYfv19KjAg6GPuuCb',
          lendingAprPct: 0,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          oraclePriceUsd: 71.6,
        },
        kamino: {
          supported: true,
          supplyApyPct: 0,
          emodeInitWt: 0.9,
          emodeMaintWt: 0.95,
          maxLeverage: 10,
          supplyUsd: 21_200_000,
        },
      },
      {
        symbol: 'INF',
        name: 'Sanctum Infinity',
        mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
        liquidityTier: 'medium',
        liveStakingApyPct: 5.705,
        inceptionApyPct: 6.54,
        stakingApySource: 'defillama_live',
        sanctumSolValue: 1.4078,
        executableSolPerLst: 1.4074,
        roundTripLossBps: 5.54,
        roundTripRoutes: ['Sanctum', 'Whirlpool'],
        oracleVsExecutableGapBps: -4.2,
        marginfi: {
          bankAddress: 'AwLRW3aPMMftXEjgWhTkYwM9CGBHdtKecvahCJZBwAqY',
          lendingAprPct: 0,
          emodeInitWt: 0.85,
          emodeMaintWt: 0.95,
          maxLeverage: 6.67,
          oraclePriceUsd: 85.15,
        },
        kamino: {
          supported: false,
          supplyApyPct: 0,
          emodeInitWt: null,
          emodeMaintWt: null,
          maxLeverage: null,
          supplyUsd: null,
        },
      },
      {
        symbol: 'corvusSOL',
        name: 'Corvus Labs Staked SOL',
        mint: 'CorvuSSoLxPKLoXWXSfn8pFSMhCRHhe7Uwqe874cmwvg',
        liquidityTier: 'thin',
        liveStakingApyPct: 5.15,
        inceptionApyPct: 5.77,
        stakingApySource: 'sanctum_discounted_inception',
        sanctumSolValue: 1.1758,
        executableSolPerLst: 1.0557,
        roundTripLossBps: 11.0,
        roundTripRoutes: ['Sanctum'],
        oracleVsExecutableGapBps: 34.8,
        marginfi: {
          bankAddress: '4ecRL7M2fdmWjZd81PTZ9Sqg1e47ZpiwhkeDbsBJtqax',
          lendingAprPct: 0,
          emodeInitWt: 0.85,
          emodeMaintWt: 0.95,
          maxLeverage: 6.67,
          oraclePriceUsd: 64.27,
        },
        kamino: {
          supported: false,
          supplyApyPct: 0,
          emodeInitWt: null,
          emodeMaintWt: null,
          maxLeverage: null,
          supplyUsd: null,
        },
      },
    ],
    degradedSources: [],
  };
}

test('computeKinkedBorrowApyPct anchors accurately both below AND above the 90% kink', () => {
  const atBase = computeKinkedBorrowApyPct(86.18, 86.18, 4.624, 90.0);
  assert.ok(Math.abs(atBase - 4.624) < 0.001, `expected exact anchor 4.624, got ${atBase}`);

  const belowBase = computeKinkedBorrowApyPct(70.0, 86.18, 4.624, 90.0);
  assert.ok(belowBase < atBase && belowBase > 3.0);

  const aboveKink = computeKinkedBorrowApyPct(94.0, 86.18, 4.624, 90.0);
  assert.ok(aboveKink > 15.0, `expected >15% borrow APY at 94% util, got ${aboveKink}`);

  // When live observed utilization is ALREADY above the 90% kink (e.g. 92% @ 15% borrow),
  // anchoring must remain exact at 92% and strip the post-kink surcharge for calm levels (<90%).
  const anchoredAbove = computeKinkedBorrowApyPct(92.0, 92.0, 15.0, 90.0);
  assert.ok(Math.abs(anchoredAbove - 15.0) < 0.001, `expected exact above-kink anchor 15.0, got ${anchoredAbove}`);
  const recoveredCalm = computeKinkedBorrowApyPct(85.0, 92.0, 15.0, 90.0);
  assert.ok(recoveredCalm < 8.5 && recoveredCalm > 4.0, `expected calm pre-kink rate ~7.5%, got ${recoveredCalm}`);
});

test('evaluateAndCondenseSolLoopStrategies ranks all 10 strategies deterministically and prunes static traps', () => {
  const market = createRealisticMarketFixture();
  const run1 = evaluateAndCondenseSolLoopStrategies(market, {
    principalSol: 100,
    paths: 1000,
    horizonDays: 365,
    seed: 20261207,
  });
  const run2 = evaluateAndCondenseSolLoopStrategies(market, {
    principalSol: 100,
    paths: 1000,
    horizonDays: 365,
    seed: 20261207,
  });

  // Deterministic reproducibility
  assert.deepEqual(
    run1.allStrategies.map((s) => [s.spec.id, s.simulation.riskAdjustedScore, s.simulation.realizedMeanSolApyPct]),
    run2.allStrategies.map((s) => [s.spec.id, s.simulation.riskAdjustedScore, s.simulation.realizedMeanSolApyPct]),
  );

  // All 8 strategies evaluated and cleanly partitioned into 3 condensed winners + 5 pruned
  assert.equal(run1.allStrategies.length, SOL_LOOP_STRATEGY_SPECS.length);
  assert.equal(run1.condensedWinners.length, 3);
  assert.equal(run1.prunedStrategies.length, SOL_LOOP_STRATEGY_SPECS.length - 3);

  // Ranks are strictly monotonic by riskAdjustedScore
  for (let i = 1; i < run1.allStrategies.length; i++) {
    assert.ok(
      run1.allStrategies[i - 1]!.simulation.riskAdjustedScore >=
        run1.allStrategies[i]!.simulation.riskAdjustedScore,
    );
  }

  // Every condensed winner passes strict risk gates (0% liq, <=1.5% SOL loss, <=4% P95 DD)
  for (const w of run1.condensedWinners) {
    assert.equal(w.condensation.status, 'winner');
    assert.ok(w.simulation.liquidationRatePct <= 0.1);
    assert.ok(w.simulation.probLoseSolPct <= 1.5);
    assert.ok(w.simulation.maxSolDrawdownP95Pct <= 4.0);
    assert.ok(w.simulation.realizedMeanSolApyPct > run1.benchmarkMeanSolApyPct);
  }

  // Marginfi corvusSOL static loop MUST be pruned with negative excess alpha and high negative-carry bleed
  const corvus = run1.allStrategies.find((s) => s.spec.id === 'marginfi-corvus-static-6x')!;
  assert.equal(corvus.condensation.status, 'pruned');
  assert.ok(corvus.simulation.excessOverBenchmarkApyPct < 0);
  assert.ok(corvus.simulation.hiddenDragBps > 200);
  assert.ok(corvus.simulation.avgNegativeCarryDays > 40);

  // All static loops are pruned in favor of spread-gated / router / defensive floor winners
  for (const staticId of ['marginfi-corvus-static-6x', 'kamino-jitosol-static-6x', 'kamino-msol-static-6x']) {
    const st = run1.allStrategies.find((s) => s.spec.id === staticId)!;
    assert.equal(st.condensation.status, 'pruned', `${staticId} should be pruned`);
  }
});

test('buildSolLoopExecutionPlan builds 5-leg atomic flash enter/unwind plans and gates negative carry', async () => {
  const market = createRealisticMarketFixture();

  const enterPlan = await buildSolLoopExecutionPlan({
    strategyId: 'tg-spread-gated-kamino-msol',
    action: 'enter',
    principalSol: 100,
    market,
  });
  assert.equal(enterPlan.gateStatus, 'approved');
  assert.equal(enterPlan.venue, 'kamino');
  assert.equal(enterPlan.lstSymbol, 'mSOL');
  assert.equal(enterPlan.legs.length, 5);
  assert.equal(enterPlan.legs[0]!.action, 'flash_borrow');
  assert.equal(enterPlan.legs[4]!.action, 'repay_flash');
  assert.ok(enterPlan.healthFactor !== null && enterPlan.healthFactor > 1.08);
  assert.ok((enterPlan.liquidationDepegPct ?? 0) > 8.0);
  assert.ok(enterPlan.breakevenDays !== null && enterPlan.breakevenDays < 20);
  assert.ok(enterPlan.executableNetSolAfterInstantUnwind < 100 && enterPlan.executableNetSolAfterInstantUnwind > 99.5);

  const unwindPlan = await buildSolLoopExecutionPlan({
    strategyId: 'tg-spread-gated-kamino-msol',
    action: 'unwind',
    principalSol: 100,
    market,
  });
  assert.equal(unwindPlan.legs.length, 5);
  assert.equal(unwindPlan.legs[1]!.action, 'repay_debt');
  assert.equal(unwindPlan.legs[2]!.action, 'withdraw_collateral');
  // Leg 4 swap output minus flash-debt repayment must match Leg 5 net SOL returned
  const leg4Out = unwindPlan.legs[3]!.estimatedAmountOut;
  const leg5Out = unwindPlan.legs[4]!.estimatedAmountOut;
  assert.ok(Math.abs(leg4Out - unwindPlan.totalDebtSol - leg5Out) < 0.0002);

  // Custom targetLeverage updates headline APY consistently
  const customLevPlan = await buildSolLoopExecutionPlan({
    strategyId: 'tg-spread-gated-kamino-msol',
    action: 'enter',
    principalSol: 100,
    targetLeverage: 3.0,
    market,
  });
  assert.equal(customLevPlan.targetLeverage, 3);
  assert.ok(customLevPlan.liveHeadlineApyPct < enterPlan.liveHeadlineApyPct);

  const spotPlan = await buildSolLoopExecutionPlan({
    strategyId: 'spot-inf-1x',
    action: 'enter',
    principalSol: 100,
    market,
  });
  assert.equal(spotPlan.targetLeverage, 1);
  assert.equal(spotPlan.flashLoanSol, 0);
  assert.equal(spotPlan.legs.length, 1);
  assert.equal(spotPlan.legs[0]!.action, 'swap_jupiter');

  // Negative/razor-thin carry corvusSOL loop triggers blocked_negative_carry gate
  const corvusPlan = await buildSolLoopExecutionPlan({
    strategyId: 'marginfi-corvus-static-6x',
    action: 'enter',
    principalSol: 100,
    market,
  });
  assert.equal(corvusPlan.gateStatus, 'blocked_negative_carry');
  assert.ok(corvusPlan.warnings.length >= 2);
});

test('auditSolLstLoopPosition flags bleeding SOL, underperforming spot, and oracle gaps accurately', () => {
  const bleeding = auditSolLstLoopPosition({
    lstSymbol: 'corvusSOL',
    lstAmount: 500,
    solDebtAmount: 440,
    oracleSolPerLst: 1.05935,
    executableSolPerLst: 1.05567,
    lstStakingApyPct: 5.15,
    solBorrowApyPct: 6.8,
  });
  assert.equal(bleeding.isSolLstLoop, true);
  assert.equal(bleeding.isBleedingSol, true);
  assert.equal(bleeding.isUnderperformingSpot, true);
  assert.ok(bleeding.oracleNetSol > bleeding.executableNetSol);
  assert.ok(bleeding.oracleVsExecutableGapSol > 1.5);
  assert.match(bleeding.verdict, /Bleeding SOL/i);

  const positive = auditSolLstLoopPosition({
    lstSymbol: 'mSOL',
    lstAmount: 400,
    solDebtAmount: 450,
    oracleSolPerLst: 1.3766,
    executableSolPerLst: 1.3765,
    lstStakingApyPct: 5.57,
    solBorrowApyPct: 4.62,
  });
  assert.equal(positive.isBleedingSol, false);
  assert.equal(positive.isUnderperformingSpot, false);
  assert.ok(positive.netSolCarryApyPct > 9.0);
  assert.ok(positive.excessVsUnleveredApyPct > 3.5);
});

test('HTTP route validation rejects invalid /api/solana/sol-loops and /api/solana/sol-loops/plan params', async () => {
  const makeReply = () => {
    let status = 0;
    let payload: unknown = null;
    return {
      reply: (s: number, p: unknown) => {
        status = s;
        payload = p;
      },
      get: () => ({ status, payload }),
    };
  };

  // Bad principalSol on GET
  const r1 = makeReply();
  const handled1 = await handleSolanaRoutes({
    method: 'GET',
    pathname: '/api/solana/sol-loops',
    url: new URL('http://localhost/api/solana/sol-loops?principalSol=-5'),
    req: {} as http.IncomingMessage,
    reply: r1.reply,
    readJsonBody: async () => ({}) as never,
  });
  assert.equal(handled1, true);
  assert.equal(r1.get().status, 400);

  // Bad strategyId on POST plan
  const r2 = makeReply();
  const handled2 = await handleSolanaRoutes({
    method: 'POST',
    pathname: '/api/solana/sol-loops/plan',
    url: new URL('http://localhost/api/solana/sol-loops/plan'),
    req: {} as http.IncomingMessage,
    reply: r2.reply,
    readJsonBody: async () => ({ strategyId: 'fake-strat', action: 'enter', principalSol: 50 }) as never,
  });
  assert.equal(handled2, true);
  assert.equal(r2.get().status, 400);

  // Bad action on POST plan
  const r3 = makeReply();
  const handled3 = await handleSolanaRoutes({
    method: 'POST',
    pathname: '/api/solana/sol-loops/plan',
    url: new URL('http://localhost/api/solana/sol-loops/plan'),
    req: {} as http.IncomingMessage,
    reply: r3.reply,
    readJsonBody: async () => ({ strategyId: 'spot-inf-1x', action: 'nuke', principalSol: 50 }) as never,
  });
  assert.equal(handled3, true);
  assert.equal(r3.get().status, 400);

  // Float paths rejected on GET
  const r4 = makeReply();
  await handleSolanaRoutes({
    method: 'GET',
    pathname: '/api/solana/sol-loops',
    url: new URL('http://localhost/api/solana/sol-loops?paths=100.5'),
    req: {} as http.IncomingMessage,
    reply: r4.reply,
    readJsonBody: async () => ({}) as never,
  });
  assert.equal(r4.get().status, 400);

  // Boolean principalSol rejected on POST plan
  const r5 = makeReply();
  await handleSolanaRoutes({
    method: 'POST',
    pathname: '/api/solana/sol-loops/plan',
    url: new URL('http://localhost/api/solana/sol-loops/plan'),
    req: {} as http.IncomingMessage,
    reply: r5.reply,
    readJsonBody: async () => ({ strategyId: 'spot-inf-1x', action: 'enter', principalSol: true }) as never,
  });
  assert.equal(r5.get().status, 400);

  // Invalid leverageTier rejected on GET
  const r6 = makeReply();
  await handleSolanaRoutes({
    method: 'GET',
    pathname: '/api/solana/sol-loops',
    url: new URL('http://localhost/api/solana/sol-loops?leverageTier=99x'),
    req: {} as http.IncomingMessage,
    reply: r6.reply,
    readJsonBody: async () => ({}) as never,
  });
  assert.equal(r6.get().status, 400);

  // Invalid principalUsd rejected for JLP strategy on POST plan
  const r7 = makeReply();
  await handleSolanaRoutes({
    method: 'POST',
    pathname: '/api/solana/sol-loops/plan',
    url: new URL('http://localhost/api/solana/sol-loops/plan'),
    req: {} as http.IncomingMessage,
    reply: r7.reply,
    readJsonBody: async () => ({ strategyId: 'tg-jlp-guarded-1_75x', action: 'enter', principalUsd: 10 }) as never,
  });
  assert.equal(r7.get().status, 400);
});

test('SOL loop leverage tiers (3x / 5.5x / 7.5x) scale realized yield & depeg buffer monotonically', () => {
  const market = createRealisticMarketFixture();
  const r3 = evaluateAndCondenseSolLoopStrategies(market, { leverageTier: '3x', paths: 600, seed: 20261207 });
  const r55 = evaluateAndCondenseSolLoopStrategies(market, { leverageTier: '5.5x', paths: 600, seed: 20261207 });
  const r75 = evaluateAndCondenseSolLoopStrategies(market, { leverageTier: '7.5x', paths: 600, seed: 20261207 });

  const m3 = r3.allStrategies.find((s) => s.spec.id === 'tg-spread-gated-kamino-msol')!;
  const m55 = r55.allStrategies.find((s) => s.spec.id === 'tg-spread-gated-kamino-msol')!;
  const m75 = r75.allStrategies.find((s) => s.spec.id === 'tg-spread-gated-kamino-msol')!;

  assert.equal(r75.leverageTier, '7.5x');
  assert.ok(m75.simulation.realizedMeanSolApyPct > m55.simulation.realizedMeanSolApyPct);
  assert.ok(m55.simulation.realizedMeanSolApyPct > m3.simulation.realizedMeanSolApyPct);
  assert.ok((m3.liveMetrics.liquidationDepegPct ?? 0) > (m55.liveMetrics.liquidationDepegPct ?? 0));
  assert.ok((m55.liveMetrics.liquidationDepegPct ?? 0) > (m75.liveMetrics.liquidationDepegPct ?? 0));
});

test('Levered JLP engine condenses 5 strategies to top 2, prunes 3.5x blowup trap, and builds atomic plans', async () => {
  const jlpMarket: JlpMarketSnapshot = {
    version: 'turgalium-jlp-loops-v1',
    fetchedAt: '2026-12-07T19:15:00.000Z',
    jlpPriceUsd: 3.28,
    jlpLiveAprPct: 32.1,
    jlpLiveApyPct: 37.83,
    jlpAumUsd: 581_500_000,
    roundTripLossBps: 17.5,
    roundTripRoutes: ['Whirlpool', 'Meteora DLMM'],
    venues: {
      kaminoJlp: {
        marketAddress: 'DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek',
        jlpReserve: 'DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP',
        usdcReserve: 'Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp',
        usdcBorrowApyPct: 3.75,
        usdcUtilizationPct: 76.4,
        usdcSupplyUsd: 18_500_000,
        jlpSupplyUsd: 27_800_000,
        maxLtv: 0.84,
        maintLtv: 0.88,
      },
      marginfi: {
        usdcBank: '2s37akK2eyBbp8DZgCm7RtsaEz8eJP3Nxd4urLHQv7yB',
        jlpBank: 'Amtw3n7GZe5SWmyhMhaFhDTi39zbTkLeWErBsmZXwpDa',
        usdcBorrowAprPct: 4.53,
        usdcBorrowApyPct: 4.63,
        usdcUtilizationPct: 85.2,
        initWt: 0.5,
        maintWt: 0.65,
      },
    },
    degradedSources: [],
  };

  // Crash-to-liquidation math check: at 3.5x & 88% maint LTV -> ~18.8% crash liquidates
  const crash35 = computeCrashToLiquidationPct(3.5, 0.88)!;
  assert.ok(crash35 > 18 && crash35 < 20, `expected ~18.8% crash buffer at 3.5x, got ${crash35}`);

  const evalRes = evaluateAndCondenseJlpStrategies(jlpMarket, { principalUsd: 10_000, paths: 1000, seed: 20261208 });
  assert.equal(evalRes.allStrategies.length, JLP_STRATEGY_SPECS.length);
  assert.equal(evalRes.condensedWinners.length, 2);
  assert.equal(evalRes.prunedStrategies.length, 3);

  // 3.5x static Kamino JLP MUST be pruned with heavy liquidation rate
  const static35 = evalRes.allStrategies.find((s) => s.spec.id === 'kamino-jlp-static-3_5x')!;
  assert.equal(static35.condensation.status, 'pruned');
  assert.ok(static35.simulation.liquidationRatePct > 15);

  // 1.75x guarded Kamino JLP + 1x spot JLP are the 2 condensed winners with 0% liq rate
  const guarded175 = evalRes.allStrategies.find((s) => s.spec.id === 'tg-jlp-guarded-1_75x')!;
  assert.equal(guarded175.condensation.status, 'winner');
  assert.equal(guarded175.simulation.liquidationRatePct, 0);

  // Atomic 5-leg enter & unwind plans for 1.75x guarded JLP
  const enterPlan = await buildJlpLoopExecutionPlan({
    strategyId: 'tg-jlp-guarded-1_75x',
    action: 'enter',
    principalUsd: 10_000,
    market: jlpMarket,
  });
  assert.equal(enterPlan.legs.length, 5);
  assert.equal(enterPlan.flashLoanUsdc, 7500);
  assert.ok((enterPlan.crashToLiquidationPct ?? 0) > 50);

  const unwindPlan = await buildJlpLoopExecutionPlan({
    strategyId: 'tg-jlp-guarded-1_75x',
    action: 'unwind',
    principalUsd: 10_000,
    market: jlpMarket,
  });
  assert.equal(unwindPlan.legs.length, 5);
  assert.ok(Math.abs(unwindPlan.legs[3]!.estimatedAmountOut - unwindPlan.totalDebtUsdc - unwindPlan.legs[4]!.estimatedAmountOut) < 0.02);
});

test('Promoted tg-sol-regime-flip & tg-sol-zerolev-flip switch to lend_native_sol during supply-APY spikes', async () => {
  const calmMarket = createRealisticMarketFixture();
  const calmEval = evaluateAndCondenseSolLoopStrategies(calmMarket, { leverageTier: '7.5x', paths: 600, seed: 20261207 });
  const flipCalm = calmEval.allStrategies.find((s) => s.spec.id === 'tg-sol-regime-flip')!;
  const zeroCalm = calmEval.allStrategies.find((s) => s.spec.id === 'tg-sol-zerolev-flip')!;
  assert.equal(flipCalm.liveMetrics.liveMode, 'loop_active');
  assert.equal(zeroCalm.liveMetrics.liveMode, 'spot_1x');
  assert.equal(zeroCalm.simulation.maxSolDrawdownP95Pct, 0);
  assert.ok(zeroCalm.simulation.realizedMeanSolApyPct > 5.7, `expected ZeroLev-Flip to harvest lending spikes >5.7%, got ${zeroCalm.simulation.realizedMeanSolApyPct}`);

  // Simulate a live Solana borrow crunch where Kamino native SOL supply spikes to 14.5% APY
  const spikeMarket = createRealisticMarketFixture();
  spikeMarket.borrowVenues.kamino.supplyApyPct = 14.5;
  spikeMarket.borrowVenues.kamino.borrowApyPct = 18.2;
  spikeMarket.borrowVenues.kamino.utilizationPct = 94.5;

  const spikeEval = evaluateAndCondenseSolLoopStrategies(spikeMarket, { leverageTier: '7.5x', paths: 400, seed: 20261207 });
  const flipSpikeEval = spikeEval.allStrategies.find((s) => s.spec.id === 'tg-sol-regime-flip')!;
  assert.equal(flipSpikeEval.liveMetrics.liveMode, 'lend_native_sol');
  assert.equal(flipSpikeEval.liveMetrics.headlineInstantApyPct, 14.5);
  assert.equal(flipSpikeEval.liveMetrics.entryExitFrictionPct, 0);
  assert.equal(flipSpikeEval.liveMetrics.breakevenDays, 0);

  const flipSpikePlan = await buildSolLoopExecutionPlan({
    strategyId: 'tg-sol-regime-flip',
    action: 'enter',
    principalSol: 100,
    market: spikeMarket,
  });
  assert.equal(flipSpikePlan.targetLeverage, 1);
  assert.equal(flipSpikePlan.lstSymbol, 'SOL');
  assert.equal(flipSpikePlan.flashLoanSol, 0);
  assert.equal(flipSpikePlan.estimatedRoundTripFrictionSol, 0);
  assert.equal(flipSpikePlan.executableNetSolAfterInstantUnwind, 100);
  assert.equal(flipSpikePlan.breakevenDays, 0);
  assert.equal(flipSpikePlan.liveHeadlineApyPct, 14.5);
  assert.equal(flipSpikePlan.gateStatus, 'approved');
  assert.equal(flipSpikePlan.legs.length, 1);
  assert.equal(flipSpikePlan.legs[0]!.action, 'deposit_collateral');
  assert.equal(flipSpikePlan.legs[0]!.assetOut, 'Native SOL Supply');

  const zeroSpikeUnwind = await buildSolLoopExecutionPlan({
    strategyId: 'tg-sol-zerolev-flip',
    action: 'unwind',
    principalSol: 100,
    market: spikeMarket,
  });
  assert.equal(zeroSpikeUnwind.legs.length, 1);
  assert.equal(zeroSpikeUnwind.legs[0]!.action, 'withdraw_collateral');
});
