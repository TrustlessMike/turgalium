import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import {
  fetchLiveSolanaProfitSimulation,
  PASSIVE_SAVINGS_BASELINE_APY_PCT,
  simulateProfitForRate,
  SOLANA_PROFIT_SIM_VERSION,
} from '../src/solana/profit-simulator.js';
import { clearSolanaVaultsCaches, fetchSolanaVaults } from '../src/solana/vaults.js';
import { SOLANA_USDC_MINT } from '../src/solana/yield-park.js';
import { createTurgaliumServer } from '../src/server/app.js';

test('simulateProfitForRate proves high compounded net profit, positive 0%-fee savings, and multi-regime alpha', () => {
  const res = simulateProfitForRate({
    principalUsd: 10_000,
    selectedHorizonDays: 365,
    vault: {
      id: 'turgalium-vault:vol-harvest',
      name: 'Turgalium Volatility Harvest (JLP) Vault',
      provider: 'turgalium',
      symbol: 'JLP',
      receiptSymbol: 'tgVOL',
      aprPct: 29.6,
      apyPct: 34.4,
      compoundingModel: 'daily',
      performanceFeeBps: 0,
      oneClickExecutable: true,
    },
    topStableApyPct: 11.2,
    topSolLstApyPct: 5.74,
    jlpApyPct: 37.83,
  });

  assert.equal(res.simVersion, SOLANA_PROFIT_SIM_VERSION);
  assert.equal(res.protocolFeeBps, 0);
  assert.equal(res.isProjection, true);
  assert.equal(res.horizons.length, 5);

  // 1Y on $10k at 34.4% APY minus 10 bps ($10) entry slippage = ~$3,430 net profit (>10x basic 3.2% savings!)
  const y1 = res.selectedProjection;
  assert.ok(y1.netProfitUsd > 3_400, `expected >$3,400 1Y profit, got ${y1.netProfitUsd}`);
  assert.equal(y1.turgaliumFeeUsd, 0);
  assert.ok(y1.feeSavedVsCuratorUsd > 500, `expected >$500 saved vs 15% curator, got ${y1.feeSavedVsCuratorUsd}`);
  assert.ok(y1.alphaOverBaselineUsd > 3_000);
  assert.ok(y1.yieldMultiplierX >= 10, `expected >=10x basic savings, got ${y1.yieldMultiplierX}`);

  // 3Y compounding shows strong non-linear growth (>$14,000 net profit on $10k)
  const y3 = res.horizons.find((h) => h.days === 1095)!;
  assert.ok(y3.netProfitUsd > 14_000, `expected >$14,000 3Y profit, got ${y3.netProfitUsd}`);
  assert.ok(y3.feeSavedVsCuratorUsd > 2_500);

  // All 4 market regimes strictly beat passive 3.2% baseline
  assert.equal(res.regimeMatrix.length, 4);
  for (const r of res.regimeMatrix) {
    assert.equal(r.beatsBaseline, true);
    assert.ok(r.expectedNetApyPct > PASSIVE_SAVINGS_BASELINE_APY_PCT);
    assert.ok(r.projectedAnnualProfitUsd > 800);
  }
});

test('USDC Core and Volatility Harvest price the exact USDC positions that can be entered and redeemed', async () => {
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
            supplyRate: '300',
            rewardsRate: '27',
            totalRate: '327',
            liquiditySupplyData: { withdrawable: '100000000000000', withdrawalLimit: '200000000000000', expandPercent: '5000', expandDuration: '21600' },
          },
          {
            address: '7GxATsNMnaC88vdwd2t3mwrFuQwwGvmYPrUQ4D6FotXk',
            symbol: 'jlJupUSD',
            decimals: 6,
            assetAddress: 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD',
            asset: { symbol: 'JupUSD', decimals: 6, price: '1.0' },
            totalAssets: '36000000000000',
            totalSupply: '34000000000000',
            convertToAssets: '1051523',
            supplyRate: '720',
            rewardsRate: '24',
            totalRate: '744',
            liquiditySupplyData: { withdrawable: '5000000000000', withdrawalLimit: '18000000000000', expandPercent: '5000', expandDuration: '21600' },
          },
        ]),
        { status: 200 }
      );
    }
    if (url.includes('/kvaults/vaults/HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E/metrics')) {
      return new Response(
        JSON.stringify({ apyActual: '0.0175', tokensAvailableUsd: '100000', tokensInvestedUsd: '13000000', tokensPerShare: '1.069' }),
        { status: 200 }
      );
    }
    if (url.includes('/kvaults/vaults')) {
      return new Response(
        JSON.stringify([
          {
            address: 'HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E',
            state: { tokenMint: SOLANA_USDC_MINT, sharesMint: '7D8C5pDFxug58L9zkwK7bCiDg4kD4AygzbcZUmf5usHS', tokenMintDecimals: 6, prevAum: '13000000000000', performanceFeeBps: 500, managementFeeBps: 0, vaultAllocationStrategy: [] },
          },
        ]),
        { status: 200 }
      );
    }
    if (url.includes('yields.llama.fi')) {
      return new Response(
        JSON.stringify({
          data: [
            { chain: 'Solana', project: 'neutral-trade', symbol: 'USDC', poolMeta: 'Systematic', tvlUsd: 3_000_000, apy: 13.5, apyBase: 13.5, apyReward: 0, ilRisk: 'no', stablecoin: true },
            { chain: 'Solana', project: 'loopscale-lending', symbol: 'USD.INFRA', tvlUsd: 6_000_000, apy: 12.2, apyBase: 8.0, apyReward: 4.2, ilRisk: 'no', stablecoin: true },
            { chain: 'Solana', project: 'hylo-lsts', symbol: 'HYLOSOL', tvlUsd: 12_000_000, apy: 5.74, apyBase: 5.74, apyReward: 0, ilRisk: 'no', stablecoin: false },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('jlp-info')) {
      return new Response(JSON.stringify({ jlpAprPct: 32.1, jlpApyPct: 37.83, aumUsdFormatted: 557_000_000 }), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;

  const vaultsRes = await fetchSolanaVaults({ fetchFn: mockFetch, skipCache: true });
  const tgUsd = vaultsRes.vaults.find((v) => v.id === 'turgalium-vault:usdc-core');
  assert.ok(tgUsd);
  // The other feeds here offer higher APYs, but have a different mint or no redemption path.
  assert.deepEqual(tgUsd.allocations.map(a=>[a.asset,a.weightPct]), [['jupiter_lend_usdc',60],['kamino_prime_usdc',40]]);
  assert.equal(tgUsd.apyPct,Number((3.32*0.60+1.75*0.40).toFixed(2)));

  const tgVol = vaultsRes.vaults.find((v) => v.id === 'turgalium-vault:vol-harvest');
  assert.ok(tgVol);
  assert.deepEqual(tgVol.allocations.map(a=>[a.asset,a.weightPct]), [['jlp',85],['jupiter_lend_usdc',15]]);
  assert.equal(tgVol.apyPct,Number((37.83*0.85+3.32*0.15).toFixed(2)));

  const sim = await fetchLiveSolanaProfitSimulation({
    principalUsd: 10_000,
    horizonDays: 365,
    fetchFn: mockFetch,
    skipCache: true,
  });
  assert.equal(sim.selectedVault.id, 'turgalium-vault:vol-harvest');
  assert.ok(Math.abs(sim.benchmarks.turgaliumNetProfitUsd-100*tgVol.apyPct)<1);
  assert.ok(Math.abs(sim.benchmarks.feeSavedVsCuratorUsd-15*tgVol.apyPct)<1);
});

test('simulateProfitForRate sanitizes NaN/outlier rates (>250%) and never fabricates rate floors', () => {
  const sim = simulateProfitForRate({
    principalUsd: Number.NaN,
    selectedHorizonDays: -30,
    vault: {
      id: 'turgalium-vault:outlier-test',
      name: 'Outlier Guard Test Vault',
      provider: 'turgalium',
      symbol: 'USDC',
      receiptSymbol: 'tgTEST',
      aprPct: 200, // continuous would be 638.91% without <= 250% cap
      apyPct: 0,
      compoundingModel: 'continuous',
      performanceFeeBps: 0,
      oneClickExecutable: false,
    },
    topStableApyPct: 1.5, // strictly below 3.2% — must NEVER be floored up to 3.2%
    topSolLstApyPct: 2.0, // strictly below 5.0% — must NEVER be floored up to 5.0%
    jlpApyPct: Number.NaN,
  });

  assert.equal(sim.principalUsd, 10_000);
  assert.equal(sim.selectedHorizonDays, 365);
  assert.ok(sim.selectedVault.apyPct <= 250, `expected APY <= 250%, got ${sim.selectedVault.apyPct}`);
  assert.ok(Number.isFinite(sim.selectedProjection.netProfitUsd));
  assert.ok(Number.isFinite(sim.selectedProjection.effectiveNetApyPct));
  assert.ok(sim.selectedProjection.effectiveNetApyPct <= 250);
  const stress = sim.regimeMatrix.find((r) => r.regime === 'RISK_OFF_STRESS')!;
  // 85% * 1.5 + 15% * 2.0 = 1.575% -> 1.58% (NO fabricated 3.2% or 5.0% floor!)
  assert.ok(stress.expectedNetApyPct < 2.0, `expected unfloored stress APY < 2%, got ${stress.expectedNetApyPct}`);
  assert.equal(stress.beatsBaseline, false);
});

test('HTTP GET/POST /api/solana/simulate-profit enforces strict 400 validation', async () => {
  const { server } = createTurgaliumServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${baseUrl}/api/solana/simulate-profit?principalUsd=1`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/solana/simulate-profit?horizonDays=9999`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/solana/simulate-profit?horizonDays=30.5`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/solana/simulate-profit?address=not-a-pubkey`)).status, 400);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solana/simulate-profit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ principalUsd: 'abc' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solana/simulate-profit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ principalUsd: null }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solana/simulate-profit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ horizonDays: 365.5 }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solana/simulate-profit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vaultId: 12345 }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/solana/simulate-profit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ address: { toString: 1 } }),
        })
      ).status,
      400
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
