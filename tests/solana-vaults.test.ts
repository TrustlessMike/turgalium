import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import {
  clearSolanaVaultsCaches,
  fetchSolanaVaults,
  SOLANA_VAULTS_VERSION,
} from '../src/solana/vaults.js';
import {
  deriveTurgaliumVaultPda,
  deriveUserVaultPositionPda,
  encodeVaultDepositData,
  encodeVaultInvestCrankIx,
  encodeVaultWithdrawData,
  TURGALIUM_VAULT_DEPLOYMENT_STATUS,
  TURGALIUM_VAULT_PROGRAM_ID_STR,
} from '../src/solana/vault-program.js';
import { SOLANA_USDC_MINT, SOLANA_WSOL_MINT } from '../src/solana/yield-park.js';
import { createTurgaliumServer } from '../src/server/app.js';

test('vault-program PDA derivation and binary instruction codecs are deterministic and 0% fee', () => {
  assert.equal(TURGALIUM_VAULT_DEPLOYMENT_STATUS.deployed, false);
  assert.equal(TURGALIUM_VAULT_DEPLOYMENT_STATUS.protocolFeeBps, 0);
  assert.equal(TURGALIUM_VAULT_DEPLOYMENT_STATUS.performanceFeeBps, 0);
  assert.equal(TURGALIUM_VAULT_DEPLOYMENT_STATUS.managementFeeBps, 0);

  const v1 = deriveTurgaliumVaultPda(SOLANA_USDC_MINT, 1);
  const v1Again = deriveTurgaliumVaultPda(SOLANA_USDC_MINT, 1);
  const v2 = deriveTurgaliumVaultPda(SOLANA_USDC_MINT, 2);
  assert.equal(v1.pdaStr, v1Again.pdaStr);
  assert.notEqual(v1.pdaStr, v2.pdaStr);

  const pos = deriveUserVaultPositionPda(v1.pda, 'H5ptHVM2txjUra1Cn8BzkU7kYGexiQ6KrA9rkq3dC42w');
  assert.ok(pos.pdaStr.length >= 32);

  const dep = encodeVaultDepositData(1_000_000n, 999_000n);
  assert.equal(dep.length, 17);
  assert.equal(dep.readUInt8(0), 1);
  assert.equal(dep.readBigUInt64LE(1), 1_000_000n);
  assert.equal(dep.readBigUInt64LE(9), 999_000n);

  const wd = encodeVaultWithdrawData(500_000n, 495_000n);
  assert.equal(wd.readUInt8(0), 2);
  assert.equal(wd.readBigUInt64LE(1), 500_000n);

  const crankIx = encodeVaultInvestCrankIx(v1.pda);
  assert.equal(crankIx.programId.toBase58(), TURGALIUM_VAULT_PROGRAM_ID_STR);
  assert.equal(crankIx.data[0], 4);
});

test('fetchSolanaVaults aggregates Jupiter Earn fTokens, Kamino kvaults, and Turgalium 0%-fee curated vaults with exact APR/APY', async () => {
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
          apy: '0.045',
          apyActual: '0.045',
          apy7d: '0.042',
          apy30d: '0.041',
          tokensAvailableUsd: '1000000',
          tokensInvestedUsd: '19000000',
          tokensPerShare: '1.0692',
          numberOfHolders: 3214,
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
              sharesMint: 'FJxHBnMySgobBDMKFQcwLgR8DdHsmeXYG97tPGjj829z',
              prevAum: '20000000000000',
              performanceFeeBps: 1500,
              managementFeeBps: 0,
              vaultAllocationStrategy: [
                { reserve: 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59', targetAllocationWeight: 60 },
                { reserve: 'Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp', targetAllocationWeight: 40 },
              ],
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
              project: 'jupiter-staked-sol',
              symbol: 'JUPSOL',
              tvlUsd: 260_000_000,
              apy: 5.5,
              apyBase: 5.5,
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
        JSON.stringify({ jlpAprPct: 30.0, jlpApyPct: 34.97, aumUsdFormatted: 550_000_000 }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;

  const res = await fetchSolanaVaults({ fetchFn: mockFetch, skipCache: true });
  assert.equal(res.vaultsVersion, SOLANA_VAULTS_VERSION);
  assert.equal(res.protocolFeeBps, 0);
  assert.equal(res.contracts.deployed, false);
  assert.equal(res.contracts.performanceFeeBps, 0);

  // Jupiter Earn jlUSDC: 327 bps continuous APR -> 3.32% APY, share price 1.0724, 25% instant buffer
  const jupUsdc = res.vaults.find((v) => v.provider === 'jupiter_earn' && v.assetSymbol === 'USDC');
  assert.ok(jupUsdc);
  assert.equal(jupUsdc.aprPct, 3.27);
  assert.equal(jupUsdc.apyPct, 3.32);
  assert.equal(jupUsdc.sharePrice, 1.0724);
  assert.equal(jupUsdc.liquidity.instantBufferPct, 25);

  // Kamino kvault: 4.50% APY -> 4.40% APR continuous, 1500 bps perf fee, 2 reserve legs
  const kaminoUsdc = res.vaults.find((v) => v.provider === 'kamino_vault');
  assert.ok(kaminoUsdc);
  assert.equal(kaminoUsdc.apyPct, 4.5);
  assert.equal(kaminoUsdc.aprPct, 4.4);
  assert.equal(kaminoUsdc.performanceFeeBps, 1500);
  assert.equal(kaminoUsdc.allocations.length, 2);
  assert.equal(kaminoUsdc.allocations[0]?.weightPct, 60);

  // Turgalium 0%-fee vaults: zero fabricated TVL (null), 0 bps perf/mgmt fee, live blended APY
  const tgVaults = res.vaults.filter((v) => v.provider === 'turgalium');
  assert.ok(tgVaults.length >= 2);
  for (const tv of tgVaults) {
    assert.equal(tv.tvlUsd, null);
    assert.equal(tv.performanceFeeBps, 0);
    assert.equal(tv.managementFeeBps, 0);
    assert.equal(tv.contractStatus.deployed, false);
    assert.ok(tv.apyPct > 0 && tv.aprPct > 0);
  }
});

test('HTTP GET/POST /api/solana/vaults rejects malformed and crafted non-string addresses with 400', async () => {
  const { server } = createTurgaliumServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const badGet = await fetch(`${baseUrl}/api/solana/vaults?address=not-valid`);
    assert.equal(badGet.status, 400);

    const badGetRefresh = await fetch(`${baseUrl}/api/solana/vaults?refresh=yes`);
    assert.equal(badGetRefresh.status, 400);

    const objAddr = await fetch(`${baseUrl}/api/solana/vaults`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: { toString: 1 } }),
    });
    assert.equal(objAddr.status, 400);

    const badRefresh = await fetch(`${baseUrl}/api/solana/vaults`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: 'yes' }),
    });
    assert.equal(badRefresh.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
