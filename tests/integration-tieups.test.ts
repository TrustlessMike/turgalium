import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { aptosAdapter } from '../src/adapters/aptos.js';
import { btcAdapter } from '../src/adapters/btc.js';
import { cosmosAdapter, prepareCosmosDirectBatch } from '../src/adapters/cosmos.js';
import { suiAdapter } from '../src/adapters/sui.js';
import { tonAdapter } from '../src/adapters/ton.js';
import { tronAdapter } from '../src/adapters/tron.js';
import { computePreservationFee } from '../src/scanner/chains.js';
import { SOLANA_RPC_URLS } from '../src/scanner/discovery.js';
import type { ScannedAsset } from '../src/scanner/types.js';

const SOL_DEST = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function extractFrontendFeeFn(filePath: string): (grossUsd: number) => {
  grossUsd: number;
  feeBps: number;
  effectiveFeeBps: number;
  feeUsd: number;
  capApplied: boolean;
  savedVs7PctUsd: number;
} {
  const src = fs.readFileSync(filePath, 'utf8');
  const fnStart = src.indexOf('function computeTieredPreservationFee(');
  assert.ok(fnStart >= 0, `computeTieredPreservationFee not found in ${filePath}`);
  const bracketsStart = src.indexOf('const PRESERVATION_FEE_BRACKETS');
  const start = bracketsStart >= 0 && bracketsStart < fnStart ? bracketsStart : fnStart;
  // Find matching closing brace for computeTieredPreservationFee
  let depth = 0;
  let started = false;
  let end = -1;
  for (let i = fnStart; i < src.length; i++) {
    if (src[i] === '{') {
      depth++;
      started = true;
    } else if (src[i] === '}') {
      depth--;
      if (started && depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert.ok(end > fnStart, `Could not parse computeTieredPreservationFee end in ${filePath}`);
  const snippet = `${src.slice(start, end)}; computeTieredPreservationFee;`;
  return vm.runInNewContext(snippet) as (grossUsd: number) => {
    grossUsd: number;
    feeBps: number;
    effectiveFeeBps: number;
    feeUsd: number;
    capApplied: boolean;
    savedVs7PctUsd: number;
  };
}

function makeAsset(overrides: Partial<ScannedAsset>): ScannedAsset {
  return {
    id: 'test-asset',
    chain: 'noble',
    chainName: 'Noble',
    address: 'uusdc',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    rawBalance: '10000000000',
    uiBalance: 10_000,
    priceUsd: 1,
    liquidityUsd: 1_000_000,
    grossUsd: 10_000,
    kind: 'erc20',
    action: 'BRIDGE_DIRECT_USDC',
    actionReason: 'Direct CCTP USDC',
    selectedByDefault: true,
    estimatedGasUsd: 0.02,
    batchedGasUsd: 0.02,
    estimatedSlippageUsd: 0,
    netUsdcSingle: 9976.73,
    netUsdcBatched: 9976.73,
    honeypotSafe: true,
    ...overrides,
  };
}

describe('Wave 10 Cross-Lane Integration Tie-Ups', () => {
  it('exact zero-fee parity ($0.00 / 0 bps) between backend chains.ts and frontend app.js & preservation.js', () => {
    const appFn = extractFrontendFeeFn(path.resolve('public/app.js'));
    const presFn = extractFrontendFeeFn(path.resolve('public/preservation.js'));

    const checkpoints = [0, 25, 49.99, 50, 100, 499.99, 500, 1000, 4999.99, 5000, 10_000, 36_750, 100_000];
    for (const amount of checkpoints) {
      const backend = computePreservationFee(amount);
      const app = appFn(amount);
      const pres = presFn(amount);

      assert.equal(backend.feeUsd, 0, `backend feeUsd should be 0 at $${amount}`);
      assert.equal(app.feeUsd, backend.feeUsd, `app.js feeUsd mismatch at $${amount}`);
      assert.equal(pres.feeUsd, backend.feeUsd, `preservation.js feeUsd mismatch at $${amount}`);
      assert.equal(app.effectiveFeeBps, 0, `app.js effectiveFeeBps mismatch at $${amount}`);
      assert.equal(pres.effectiveFeeBps, 0, `preservation.js effectiveFeeBps mismatch at $${amount}`);
      assert.equal(app.capApplied, false, `app.js capApplied mismatch at $${amount}`);
      assert.equal(pres.capApplied, false, `preservation.js capApplied mismatch at $${amount}`);
      assert.equal(app.savedVs7PctUsd, backend.savingsVsFlat7PctUsd, `app.js savedVs7PctUsd mismatch at $${amount}`);
      assert.equal(pres.savedVs7PctUsd, backend.savingsVsFlat7PctUsd, `preservation.js savedVs7PctUsd mismatch at $${amount}`);
    }
  });

  it('Noble $10k direct batch and all 6 non-EVM adapters default to 0% open-source zero fee ($0.00) while honoring explicit overrides', async () => {
    const nobleUsdc = makeAsset({ chain: 'noble', grossUsd: 10_000 });
    const mockFetcher = async () =>
      new Response(JSON.stringify({ account: { account_number: '1', sequence: '0' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const nobleBatch = await prepareCosmosDirectBatch({
      chain: 'noble',
      userAddress: 'noble1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq5h568l',
      solanaDestination: SOL_DEST,
      assets: [nobleUsdc],
      outputAsset: 'USDC',
      fetcher: mockFetcher,
    });
    assert.equal(nobleBatch.feeBreakdown.estimatedFeeUsd, 0);
    assert.equal(nobleBatch.feeBreakdown.feeBps, 0);

    // Explicit flat 700 bps override must still be honored
    const nobleFlat = await prepareCosmosDirectBatch({
      chain: 'noble',
      userAddress: 'noble1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq5h568l',
      solanaDestination: SOL_DEST,
      assets: [nobleUsdc],
      outputAsset: 'USDC',
      protocolFeeBps: 700,
      fetcher: mockFetcher,
    });
    assert.equal(nobleFlat.feeBreakdown.estimatedFeeUsd, 700);
    assert.equal(nobleFlat.feeBreakdown.feeBps, 700);

    // Verify all 6 non-EVM adapters' buildGaslessIntent default to $0.00 (0 bps) on $10,000
    // Mock slow external fee-lookup endpoints deterministically while running all 6 adapters in parallel.
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('mempool.space/api/v1/fees/recommended')) {
        return new Response(JSON.stringify({ fastestFee: 12, halfHourFee: 8, hourFee: 5 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('tonapi.io/v2/gasless/config')) {
        return new Response(
          JSON.stringify({ relay_address: 'EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c', gas_jettons: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const [cosmosIntent, suiIntent, aptosIntent, btcIntent, tonIntent, tronIntent] = await Promise.all([
        cosmosAdapter.buildGaslessIntent({
          chain: 'noble',
          userAddress: 'noble1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq5h568l',
          solanaDestination: SOL_DEST,
          assets: [nobleUsdc],
          outputAsset: 'USDC',
        }),
        suiAdapter.buildGaslessIntent({
          chain: 'sui',
          userAddress: '0x' + '11'.repeat(32),
          solanaDestination: SOL_DEST,
          assets: [makeAsset({ chain: 'sui', chainName: 'Sui', grossUsd: 10_000 })],
          outputAsset: 'USDC',
        }),
        aptosAdapter.buildGaslessIntent({
          chain: 'aptos',
          userAddress: '0x' + '22'.repeat(32),
          solanaDestination: SOL_DEST,
          assets: [makeAsset({ chain: 'aptos', chainName: 'Aptos', grossUsd: 10_000 })],
          outputAsset: 'USDC',
        }),
        btcAdapter.buildGaslessIntent({
          chain: 'btc',
          userAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          solanaDestination: SOL_DEST,
          assets: [
            makeAsset({
              chain: 'btc',
              chainName: 'Bitcoin',
              address: 'native',
              symbol: 'BTC',
              decimals: 8,
              rawBalance: '11627907',
              uiBalance: 0.11627907,
              grossUsd: 10_000,
              action: 'SELL_AND_BRIDGE',
            }),
          ],
          outputAsset: 'USDC',
        }),
        tonAdapter.buildGaslessIntent({
          chain: 'ton',
          userAddress: 'EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c',
          solanaDestination: SOL_DEST,
          assets: [
            makeAsset({
              chain: 'ton',
              chainName: 'TON',
              address: 'native',
              symbol: 'TON',
              decimals: 9,
              grossUsd: 10_000,
              action: 'SELL_AND_BRIDGE',
            }),
          ],
          outputAsset: 'USDC',
        }),
        tronAdapter.buildGaslessIntent({
          chain: 'tron',
          userAddress: 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7',
          solanaDestination: SOL_DEST,
          assets: [
            makeAsset({
              chain: 'tron',
              chainName: 'Tron',
              address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
              symbol: 'USDT',
              grossUsd: 10_000,
              action: 'SELL_AND_BRIDGE',
            }),
          ],
          outputAsset: 'USDC',
        }),
      ]);

      for (const intent of [cosmosIntent, suiIntent, aptosIntent, btcIntent, tonIntent, tronIntent]) {
        assert.equal(intent.protocolFeeUsd, 0);
        assert.equal(intent.protocolFeeBps, 0);
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('removes dead solana-rpc.publicnode.com from all Solana RPC lists and keeps live endpoints', () => {
    assert.ok(!SOLANA_RPC_URLS.includes('https://solana-rpc.publicnode.com'));
    assert.ok(SOLANA_RPC_URLS.includes('https://api.mainnet-beta.solana.com'));
    assert.ok(SOLANA_RPC_URLS.includes('https://solana.publicnode.com'));

    for (const rel of [
      'src/bridge/solana-claim.ts',
      'src/bridge/solana-rent.ts',
      'src/execution/proof.ts',
      'src/scanner/discovery.ts',
    ]) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      assert.ok(!content.includes('solana-rpc.publicnode.com'), `Dead Solana RPC still present in ${rel}`);
      assert.ok(content.includes('https://api.mainnet-beta.solana.com'), `Missing primary Solana RPC in ${rel}`);
      assert.ok(content.includes('https://solana.publicnode.com'), `Missing fallback Solana RPC in ${rel}`);
    }
  });
});
