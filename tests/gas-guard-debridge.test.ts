import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import {
  CANONICAL_RELAY_EVM_TARGETS,
  fetchDeBridgeDlnQuote,
  fetchMayanSwiftQuote,
  runLiveParallelRouteAuction,
  validateRouterCallTarget,
  type AuctionExecutableTx,
} from '../src/execution/route-auction.js';
import {
  buildGasRefuelQuote,
  evaluateChainNativeGasStatus,
  selectBestGasRefuelQuote,
} from '../src/execution/gas-refuel.js';
import { prepareBatchExecutions } from '../src/execution/prepare-batch.js';
import { getProtocolFeeConfig } from '../src/scanner/chains.js';
import type { ScannedAsset } from '../src/scanner/types.js';
import { createTurgaliumServer } from '../src/server/app.js';

const USER_ADDR = '0x71C7656EC7ab88b098defB751B7401B5f6d8976F';
const SOL_DEST = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const DLN_SOURCE = '0x663dc15d3c1ac63ff12e45ab68fea3f0a883c251';
const RELAY_ROUTER = '0xa5f565650890fba1824ee0f21ebbbf660a179934';
const POLYGON_USDC = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359';

const POLYGON_ASSET: ScannedAsset = {
  id: 'polygon:usdc',
  chain: 'polygon',
  chainName: 'Polygon',
  address: POLYGON_USDC,
  symbol: 'USDC',
  name: 'USD Coin',
  decimals: 6,
  kind: 'erc20',
  rawBalance: '100000000', // 100 USDC
  uiBalance: 100,
  priceUsd: 1,
  grossUsd: 100,
  liquidityUsd: 50_000_000,
  action: 'BRIDGE_DIRECT_USDC',
  actionReason: 'Direct bridge to Solana USDC',
  selectedByDefault: true,
  estimatedGasUsd: 0.01,
  batchedGasUsd: 0.01,
  estimatedSlippageUsd: 0.05,
  netUsdcSingle: 99.5,
  netUsdcBatched: 99.5,
  honeypotSafe: true,
};

function mkTx(to: string, stepId: string, value = '0x0'): AuctionExecutableTx {
  return {
    stepId,
    label: stepId,
    description: stepId,
    chain: 'polygon',
    chainId: 137,
    chainName: 'Polygon',
    explorerUrl: 'https://polygonscan.com',
    from: USER_ADDR,
    to,
    data: '0x12345678' + '00'.repeat(32),
    value,
  };
}

test('Wave 24: fetchDeBridgeDlnQuote sets prependOperatingExpenses=false to prevent ERC20 transfer amount exceeds balance', async () => {
  let capturedUrl = '';
  const fakeFetcher = async (url: string) => {
    capturedUrl = url;
    return new Response(
      JSON.stringify({
        orderId: '0xabc',
        fixFee: '500000000000000000', // 0.5 POL
        estimation: {
          dstChainTokenOut: {
            amount: '99100000',
            recommendedAmount: '99100000',
            decimals: 6,
            approximateUsdValue: 99.1,
          },
          costsDetails: [{ type: 'DlnProtocolFee', payload: { feeApproximateUsdValue: '0.15' } }],
        },
        tx: {
          to: DLN_SOURCE,
          data: '0x12345678' + 'aa'.repeat(32),
          value: '500000000000000000',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const quote = await fetchDeBridgeDlnQuote({
    asset: POLYGON_ASSET,
    userAddress: USER_ADDR,
    solanaDestination: SOL_DEST,
    outputAsset: 'USDC',
    feeConfig: getProtocolFeeConfig(),
    fetcher: fakeFetcher as unknown as typeof fetch,
    allowanceCheckFn: async () => 10n ** 18n,
  });

  assert.ok(quote, 'Should return quote');
  const parsed = new URL(capturedUrl);
  assert.equal(
    parsed.searchParams.get('prependOperatingExpenses'),
    'false',
    'Must use prependOperatingExpenses=false so 100% balance sweeps never exceed balance'
  );
  assert.equal(parsed.searchParams.get('srcChainTokenInAmount'), '100000000');
});

test('Wave 24: route auction disqualifies deBridge 0.5 POL fixFee when wallet nativeBalanceWei < 0.5 POL and picks $0-msg.value Relay', async () => {
  const res = await runLiveParallelRouteAuction({
    asset: POLYGON_ASSET,
    userAddress: USER_ADDR,
    solanaDestination: SOL_DEST,
    outputAsset: 'USDC',
    feeConfig: getProtocolFeeConfig(),
    nativeBalanceWei: 50_000_000_000_000_000n, // 0.05 POL (enough for gas, NOT enough for 0.5 POL fixFee)
    providers: {
      debridge_dln: async () => ({
        provider: 'debridge_dln',
        label: 'deBridge DLN',
        estimatedOutput: '99.60 USDC',
        estimatedSeconds: 8,
        quotedOutUsd: 99.6,
        estimatedGasUsd: 0.01,
        extraBridgeFeeUsd: 0.15,
        transactions: [mkTx(DLN_SOURCE, 'bridge_debridge_dln', '0x6f05b59d3b20000')], // 0.5 POL
        notes: [],
      }),
      relay: async () => ({
        provider: 'relay',
        label: 'Relay',
        estimatedOutput: '99.40 USDC',
        estimatedSeconds: 5,
        quotedOutUsd: 99.4,
        estimatedGasUsd: 0.01,
        sponsorsSolanaAta: true,
        transactions: [mkTx(RELAY_ROUTER, 'bridge_relay', '0x0')],
        notes: [],
      }),
      mayan_swift: async () => null,
      lifi: async () => null,
    },
  });

  assert.equal(res.winner.provider, 'relay', 'Relay ($0 msg.value) should win over deBridge (0.5 POL fixFee)');
  const dlnCand = res.routeAuction.candidates.find((c) => c.provider === 'debridge_dln');
  assert.equal(dlnCand?.status, 'rejected_insufficient_gas');
  assert.match(dlnCand?.reason ?? '', /msg\.value/i);
});

test('Wave 24: route auction automatically falls back to runner-up when winning tx reverts in eth_call simulation', async () => {
  const res = await runLiveParallelRouteAuction({
    asset: POLYGON_ASSET,
    userAddress: USER_ADDR,
    solanaDestination: SOL_DEST,
    outputAsset: 'USDC',
    feeConfig: getProtocolFeeConfig(),
    simulateTxFn: async (tx) => {
      if (tx.to.toLowerCase() === DLN_SOURCE.toLowerCase()) {
        return { ok: false, reason: 'revert: ERC20: transfer amount exceeds balance' };
      }
      return { ok: true };
    },
    providers: {
      debridge_dln: async () => ({
        provider: 'debridge_dln',
        label: 'deBridge DLN',
        estimatedOutput: '99.80 USDC',
        estimatedSeconds: 8,
        quotedOutUsd: 99.8,
        estimatedGasUsd: 0.01,
        transactions: [mkTx(DLN_SOURCE, 'bridge_debridge_dln', '0x0')],
        notes: [],
      }),
      relay: async () => ({
        provider: 'relay',
        label: 'Relay',
        estimatedOutput: '99.45 USDC',
        estimatedSeconds: 5,
        quotedOutUsd: 99.45,
        estimatedGasUsd: 0.01,
        sponsorsSolanaAta: true,
        transactions: [mkTx(RELAY_ROUTER, 'bridge_relay', '0x0')],
        notes: [],
      }),
      mayan_swift: async () => null,
      lifi: async () => null,
    },
  });

  assert.equal(res.winner.provider, 'relay', 'Should promote Relay runner-up after deBridge sim revert');
  const dlnCand = res.routeAuction.candidates.find((c) => c.provider === 'debridge_dln');
  assert.equal(dlnCand?.status, 'rejected_simulation');
  assert.match(dlnCand?.reason ?? '', /exceeds balance/i);
});

test('Wave 24: prepareBatchExecutions flags zero-gas chains and passes nativeBalanceWei into preparation', async () => {
  const seenNativeBals: Array<bigint | undefined> = [];
  const res = await prepareBatchExecutions({
    assets: [POLYGON_ASSET],
    userAddress: USER_ADDR,
    solanaDestination: SOL_DEST,
    includePreflight: false,
    fetchChainBalancesFn: async () => ({ polygon: 0n }),
    prepareAssetFn: (async (p: { routeAuctionOptions?: { nativeBalanceWei?: bigint } }) => {
      seenNativeBals.push(p.routeAuctionOptions?.nativeBalanceWei);
      return {
        assetId: POLYGON_ASSET.id,
        action: POLYGON_ASSET.action,
        provider: 'relay',
        chain: 'polygon',
        chainId: 137,
        chainName: 'Polygon',
        explorerUrl: 'https://polygonscan.com',
        estimatedOutput: '99.40 USDC',
        estimatedSeconds: 5,
        quotedOutUsd: 99.4,
        liveNetUsd: 99.39,
        estimatedGasUsd: 0.01,
        transactions: [mkTx(RELAY_ROUTER, 'bridge_relay', '0x0')],
        notes: [],
      };
    }) as unknown as NonNullable<Parameters<typeof prepareBatchExecutions>[0]['prepareAssetFn']>,
  });

  assert.deepEqual(seenNativeBals, [0n]);
  assert.deepEqual(res.zeroGasChains, ['polygon']);
  assert.equal(res.chainGasStatus.polygon.hasEnoughGas, false);
  assert.equal(res.chainGasStatus.polygon.nativeBalanceUi, 0);
  assert.match(res.chainGasStatus.polygon.reason ?? '', /0 POL/i);
});

test('Wave 24: evaluateChainNativeGasStatus and buildGasRefuelQuote + HTTP /api/gas/refuel-quote work cleanly', async () => {
  const statusOk = evaluateChainNativeGasStatus({
    chain: 'polygon',
    nativeBalanceWei: 2_000_000_000_000_000_000n, // 2 POL
    requiredMsgValueWei: 0n,
    estimatedGasUsd: 0.01,
    nativePriceUsd: 0.25,
  });
  assert.equal(statusOk.hasEnoughGas, true);

  const quote = await buildGasRefuelQuote({
    fromChain: 'base',
    toChain: 'polygon',
    userAddress: USER_ADDR,
    amountUsd: 1.0,
    nativePrices: { ETH: 2500, POL: 0.25 },
    fetcher: (async () =>
      new Response(
        JSON.stringify({
          requestId: 'req_refuel_1',
          details: {
            timeEstimate: 5,
            currencyOut: { amountFormatted: '3.95', amountUsd: '0.99', currency: { symbol: 'POL' } },
          },
          steps: [
            {
              id: 'deposit',
              kind: 'transaction',
              items: [
                {
                  data: {
                    from: USER_ADDR,
                    to: RELAY_ROUTER,
                    data: '0x',
                    value: '400000000000000',
                    chainId: 8453,
                  },
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as unknown as typeof fetch,
  });

  assert.equal(quote.provider, 'relay');
  assert.equal(quote.fromChain, 'base');
  assert.equal(quote.toChain, 'polygon');
  assert.ok(quote.transaction, 'EVM refuel quote must include transaction');
  assert.equal(quote.transaction.to, RELAY_ROUTER);
  assert.equal(quote.transaction.chainId, 8453);
  assert.ok(quote.amountInUi < 0.01, `Expected ~$1 in ETH (<0.01 ETH), got ${quote.amountInUi}`);

  // Regression guard: using default FALLBACK_PRICES via nativeLlamaId must NOT fall back to $1/ETH (1.0 ETH!)
  const quoteDefaultPrices = await buildGasRefuelQuote({
    fromChain: 'base',
    toChain: 'polygon',
    userAddress: USER_ADDR,
    amountUsd: 1.0,
    nativePrices: {},
    fetcher: (async () =>
      new Response(
        JSON.stringify({
          requestId: 'req_refuel_default',
          details: {
            timeEstimate: 4,
            currencyOut: { amountFormatted: '4.10', amountUsd: '0.98', currency: { symbol: 'POL' } },
          },
          steps: [
            {
              id: 'deposit',
              kind: 'transaction',
              items: [{ data: { from: USER_ADDR, to: RELAY_ROUTER, data: '0x', value: '595000000000000', chainId: 8453 } }],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as unknown as typeof fetch,
  });
  assert.ok(
    quoteDefaultPrices.amountInUi > 0 && quoteDefaultPrices.amountInUi < 0.005,
    `Expected fallback ETH price via coingecko:ethereum (~0.0006 ETH), got ${quoteDefaultPrices.amountInUi}`
  );

  // HTTP validation check on POST /api/gas/refuel-quote (same chain rejected 400)
  const app = createTurgaliumServer({ enableBackgroundPollers: false });
  const srv = app.server;
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  try {
    const badRes = await fetch(`http://127.0.0.1:${port}/api/gas/refuel-quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromChain: 'polygon', toChain: 'polygon', userAddress: USER_ADDR }),
    });
    assert.equal(badRes.status, 400);
    const badJson = (await badRes.json()) as { error: string };
    assert.match(badJson.error, /different/i);

    const badBalRes = await fetch(`http://127.0.0.1:${port}/api/gas/native-balance?chain=monad&address=bad`);
    assert.equal(badBalRes.status, 400);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});


test('Auto-Gas Unifier: buildGasRefuelQuote supports Solana SOL -> Monad EVM refuel & cross-wallet recipientAddress, rejecting rogue Solana programs', async () => {
  const { Keypair } = await import('@solana/web3.js');
  const solPayer = Keypair.generate().publicKey.toBase58();
  const targetWallet = '0xb7b570Dc117b4946925bc39166418516FB011CbB';
  const relaySolProgram = '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2';
  const fakeBlockhash = Keypair.generate().publicKey.toBase58();

  let sentBody: Record<string, unknown> | null = null;
  const solQuote = await buildGasRefuelQuote({
    fromChain: 'solana',
    toChain: 'monad',
    userAddress: solPayer,
    recipientAddress: targetWallet,
    amountUsd: 0.75,
    nativePrices: { 'coingecko:solana': 150, SOL: 150 },
    solanaBlockhashFn: async () => fakeBlockhash,
    fetcher: (async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          requestId: 'req_sol_to_monad',
          details: {
            timeEstimate: 1,
            currencyOut: { amountFormatted: '67.12', amountUsd: '0.70', currency: { symbol: 'MON' } },
          },
          steps: [
            {
              id: 'deposit',
              kind: 'transaction',
              items: [
                {
                  data: {
                    instructions: [
                      {
                        programId: relaySolProgram,
                        keys: [{ pubkey: solPayer, isSigner: true, isWritable: true }],
                        data: '0d9e0ddf',
                      },
                    ],
                  },
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch,
  });

  assert.equal(solQuote.fromChain, 'solana');
  assert.equal(solQuote.toChain, 'monad');
  assert.equal(solQuote.recipientAddress, targetWallet);
  assert.equal((sentBody as Record<string, unknown> | null)?.originChainId, 792703809);
  assert.equal((sentBody as Record<string, unknown> | null)?.recipient, targetWallet);
  assert.ok(solQuote.solanaTransaction, 'Solana refuel quote must include solanaTransaction');
  assert.equal(solQuote.solanaTransaction.feePayer, solPayer);
  assert.ok(solQuote.solanaTransaction.serializedTransactionBase64.length > 20);
  assert.deepEqual(solQuote.solanaTransaction.allowedProgramIds, [relaySolProgram]);

  // Fail-closed: rogue/unknown Solana program rejected
  await assert.rejects(
    buildGasRefuelQuote({
      fromChain: 'solana',
      toChain: 'monad',
      userAddress: solPayer,
      recipientAddress: targetWallet,
      amountUsd: 0.75,
      nativePrices: { SOL: 150 },
      solanaBlockhashFn: async () => fakeBlockhash,
      fetcher: (async () =>
        new Response(
          JSON.stringify({
            requestId: 'req_rogue',
            details: { timeEstimate: 1, currencyOut: { amountFormatted: '67.12', amountUsd: '0.70', currency: { symbol: 'MON' } } },
            steps: [
              {
                id: 'deposit',
                kind: 'transaction',
                items: [
                  {
                    data: {
                      instructions: [
                        {
                          programId: Keypair.generate().publicKey.toBase58(),
                          keys: [{ pubkey: solPayer, isSigner: true, isWritable: true }],
                          data: 'deadbeef',
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as unknown as typeof fetch,
    }),
    /unexpected Solana program/i
  );
});

test('Auto-Gas Unifier auction: selectBestGasRefuelQuote picks highest gas at lowest cost (prefers high-balance Monad over low-balance Base and rejects pricey Ethereum L1)', async () => {
  const targetWallet = '0xb7b570Dc117b4946925bc39166418516FB011CbB';
  const makeQuote = (
    fromChain: 'base' | 'monad' | 'ethereum' | 'solana',
    fromChainName: string,
    originGasUsd: number,
    bridgeFeeUsd: number
  ) => ({
    provider: 'relay' as const,
    requestId: `req_${fromChain}`,
    fromChain,
    fromChainId: fromChain === 'monad' ? 143 : fromChain === 'base' ? 8453 : fromChain === 'ethereum' ? 1 : 792703809,
    fromChainName,
    fromNativeSymbol: fromChain === 'monad' ? 'MON' : fromChain === 'solana' ? 'SOL' : 'ETH',
    toChain: 'polygon' as const,
    toChainId: 137,
    toChainName: 'Polygon',
    toNativeSymbol: 'POL',
    recipientAddress: targetWallet,
    amountInWei: '1000000000000000',
    amountInUi: 0.001,
    amountInUsd: 0.75,
    estimatedOutFormatted: '3.0000 POL',
    estimatedOutUsd: Number((0.75 - bridgeFeeUsd).toFixed(2)),
    originGasUsd,
    bridgeFeeUsd,
    totalCostUsd: Number((originGasUsd + bridgeFeeUsd).toFixed(4)),
    estimatedSeconds: 2,
    transaction: {
      chain: (fromChain === 'solana' ? 'base' : fromChain) as 'base' | 'monad' | 'ethereum',
      chainId: fromChain === 'monad' ? 143 : fromChain === 'base' ? 8453 : 1,
      chainName: fromChainName,
      explorerUrl: 'https://example.com',
      from: targetWallet,
      to: RELAY_ROUTER,
      data: '0x',
      value: '0x1',
      label: `Refuel Polygon from ${fromChainName}`,
    },
  });

  // Scenario 1: Ethereum has $500 (expensive $1.60 cost), Base has $1.50 ($0.025 cost), Monad has $45 ($0.03 cost)
  // Must skip expensive Ethereum L1 AND prefer Monad ($45 balance) over Base ($1.50 balance) since both are in the lowest-cost band!
  const best1 = await selectBestGasRefuelQuote({
    candidates: [
      { fromChain: 'ethereum', userAddress: targetWallet, balanceUsd: 500 },
      { fromChain: 'base', userAddress: targetWallet, balanceUsd: 1.5 },
      { fromChain: 'monad', userAddress: targetWallet, balanceUsd: 45 },
    ],
    toChain: 'polygon',
    recipientAddress: targetWallet,
    amountUsd: 0.75,
    nativePrices: { 'coingecko:ethereum': 2500, 'coingecko:matic-network': 0.25, 'coingecko:monad': 0.5 },
    quoteFn: (async (req: { fromChain: string }) => {
      if (req.fromChain === 'ethereum') return makeQuote('ethereum', 'Ethereum', 1.5, 0.1);
      if (req.fromChain === 'base') return makeQuote('base', 'Base', 0.001, 0.024);
      if (req.fromChain === 'monad') return makeQuote('monad', 'Monad', 0.002, 0.028);
      throw new Error('unexpected chain');
    }) as unknown as typeof buildGasRefuelQuote,
  });

  assert.equal(best1.winner.fromChain, 'monad', 'Should pick highest gas balance (Monad $45) within lowest-cost band');
  assert.equal(best1.winnerBalanceUsd, 45);
  assert.equal(best1.evaluated.filter((e) => e.ok).length, 3);
  assert.match(best1.selectionReason, /Monad/i);
  assert.match(best1.selectionReason, /highest gas at lowest cost/i);

  // Scenario 2: If Monad quote is significantly more expensive ($0.35 cost vs Base $0.02 cost), lowest cost wins!
  const best2 = await selectBestGasRefuelQuote({
    candidates: [
      { fromChain: 'base', userAddress: targetWallet, balanceUsd: 2.0 },
      { fromChain: 'monad', userAddress: targetWallet, balanceUsd: 45 },
    ],
    toChain: 'polygon',
    recipientAddress: targetWallet,
    amountUsd: 0.75,
    nativePrices: { 'coingecko:ethereum': 2500, 'coingecko:matic-network': 0.25, 'coingecko:monad': 0.5 },
    quoteFn: (async (req: { fromChain: string }) => {
      if (req.fromChain === 'base') return makeQuote('base', 'Base', 0.001, 0.019);
      return makeQuote('monad', 'Monad', 0.05, 0.30);
    }) as unknown as typeof buildGasRefuelQuote,
  });
  assert.equal(best2.winner.fromChain, 'base', 'Should pick Base when Monad route is much more expensive');

  // Scenario 3: Rejects candidate whose balanceUsd cannot cover amountInUsd + originGasUsd + $0.05 buffer
  const best3 = await selectBestGasRefuelQuote({
    candidates: [
      { fromChain: 'base', userAddress: targetWallet, balanceUsd: 0.78 }, // below 0.75 + 0.01 + 0.05 = 0.81
      { fromChain: 'monad', userAddress: targetWallet, balanceUsd: 5.0 },
    ],
    toChain: 'polygon',
    recipientAddress: targetWallet,
    amountUsd: 0.75,
    nativePrices: { 'coingecko:ethereum': 2500, 'coingecko:matic-network': 0.25, 'coingecko:monad': 0.5 },
    quoteFn: (async (req: { fromChain: string }) => {
      if (req.fromChain === 'base') return makeQuote('base', 'Base', 0.01, 0.01);
      return makeQuote('monad', 'Monad', 0.01, 0.02);
    }) as unknown as typeof buildGasRefuelQuote,
  });
  assert.equal(best3.winner.fromChain, 'monad', 'Must skip Base with insufficient post-gas headroom');
  assert.equal(best3.evaluated.find((e) => e.fromChain === 'base')?.ok, false);

  // HTTP validation on POST /api/gas/refuel-best-quote (400 on missing candidates)
  const app = createTurgaliumServer({ enableBackgroundPollers: false });
  const srv = app.server;
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/gas/refuel-best-quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toChain: 'polygon', recipientAddress: targetWallet, candidates: [] }),
    });
    assert.equal(res.status, 400);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

// =========================================================================
// 7. S2 & S3 Security Hardening: Solana SystemProgram + EVM Router Allowlists
// =========================================================================

test('S2: Solana gas-refuel rejects SystemProgram.Assign, arbitrary drain destination, over-cap lamports, extra signer, and ALTs; accepts bounded Transfer to Relay Depository', async () => {
  const RELAY_DEPOSITORY = '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2';
  const ATTACKER_SOL = '11111111111111111111111111111112';
  const SYSTEM_PROG = '11111111111111111111111111111111';
  const FAKE_BLOCKHASH = '11111111111111111111111111111111';

  const encodeSystemTransfer = (lamports: bigint): string => {
    const buf = Buffer.alloc(12);
    buf.writeUInt32LE(2, 0);
    buf.writeBigUInt64LE(lamports, 4);
    return buf.toString('hex');
  };

  const makeRelaySolanaResponse = (itemData: Record<string, unknown>) =>
    new Response(
      JSON.stringify({
        steps: [
          {
            id: 'deposit',
            kind: 'transaction',
            requestId: 'req_sol_s2',
            items: [{ data: itemData }],
          },
        ],
        details: {
          currencyOut: { amountFormatted: '3.0', amountUsd: '0.75' },
          timeEstimate: 12,
        },
        fees: {
          gas: { amountUsd: '0.001' },
          relayer: { amountUsd: '0.02' },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const runSolRefuel = (itemData: Record<string, unknown>) =>
    buildGasRefuelQuote({
      fromChain: 'solana',
      toChain: 'polygon',
      userAddress: SOL_DEST,
      recipientAddress: USER_ADDR,
      amountUsd: 1.0,
      nativePrices: { 'coingecko:solana': 100, 'coingecko:matic-network': 0.25 },
      solanaBlockhashFn: async () => FAKE_BLOCKHASH,
      fetcher: async () => makeRelaySolanaResponse(itemData),
    });

  // 1. Valid bounded SystemProgram.Transfer (0.01 SOL = 10_000_000 lamports) to Relay Depository + depository instruction succeeds
  const valid = await runSolRefuel({
    instructions: [
      {
        programId: SYSTEM_PROG,
        keys: [
          { pubkey: SOL_DEST, isSigner: true, isWritable: true },
          { pubkey: RELAY_DEPOSITORY, isSigner: false, isWritable: true },
        ],
        data: encodeSystemTransfer(10_000_000n),
      },
      {
        programId: RELAY_DEPOSITORY,
        keys: [{ pubkey: SOL_DEST, isSigner: true, isWritable: true }],
        data: '01020304',
      },
    ],
  });
  assert.ok(valid.solanaTransaction?.serializedTransactionBase64);

  // 2. SystemProgram.Assign (opcode 1, 36B) and 12-byte non-Transfer opcode MUST be rejected
  const assignBuf = Buffer.alloc(36);
  assignBuf.writeUInt32LE(1, 0);
  await assert.rejects(
    () =>
      runSolRefuel({
        instructions: [
          {
            programId: SYSTEM_PROG,
            keys: [{ pubkey: SOL_DEST, isSigner: true, isWritable: true }],
            data: assignBuf.toString('hex'),
          },
          {
            programId: RELAY_DEPOSITORY,
            keys: [{ pubkey: SOL_DEST, isSigner: true, isWritable: true }],
            data: '01020304',
          },
        ],
      }),
    /12-byte Transfer/i
  );

  const badOpcode12 = Buffer.alloc(12);
  badOpcode12.writeUInt32LE(1, 0);
  badOpcode12.writeBigUInt64LE(10_000_000n, 4);
  await assert.rejects(
    () =>
      runSolRefuel({
        instructions: [
          {
            programId: SYSTEM_PROG,
            keys: [
              { pubkey: SOL_DEST, isSigner: true, isWritable: true },
              { pubkey: RELAY_DEPOSITORY, isSigner: false, isWritable: true },
            ],
            data: badOpcode12.toString('hex'),
          },
          {
            programId: RELAY_DEPOSITORY,
            keys: [{ pubkey: SOL_DEST, isSigner: true, isWritable: true }],
            data: '01020304',
          },
        ],
      }),
    /forbidden SystemProgram opcode 1/i
  );

  // 3. SystemProgram.Transfer to non-allowlisted attacker pubkey MUST be rejected
  await assert.rejects(
    () =>
      runSolRefuel({
        instructions: [
          {
            programId: SYSTEM_PROG,
            keys: [
              { pubkey: SOL_DEST, isSigner: true, isWritable: true },
              { pubkey: ATTACKER_SOL, isSigner: false, isWritable: true },
            ],
            data: encodeSystemTransfer(10_000_000n),
          },
        ],
      }),
    /not a canonical Relay depository\/vault/i
  );

  // 4. SystemProgram.Transfer exceeding cap (amountInUnits*2 + 5_000_000) MUST be rejected
  await assert.rejects(
    () =>
      runSolRefuel({
        instructions: [
          {
            programId: SYSTEM_PROG,
            keys: [
              { pubkey: SOL_DEST, isSigner: true, isWritable: true },
              { pubkey: RELAY_DEPOSITORY, isSigner: false, isWritable: true },
            ],
            data: encodeSystemTransfer(500_000_000n), // 0.5 SOL >> 0.01 SOL quote!
          },
        ],
      }),
    /exceeds budget/i
  );

  // 5. Extra unexpected signer MUST be rejected
  await assert.rejects(
    () =>
      runSolRefuel({
        instructions: [
          {
            programId: SYSTEM_PROG,
            keys: [
              { pubkey: SOL_DEST, isSigner: true, isWritable: true },
              { pubkey: RELAY_DEPOSITORY, isSigner: true, isWritable: true },
            ],
            data: encodeSystemTransfer(10_000_000n),
          },
        ],
      }),
    /unexpected extra Solana signer/i
  );

  // 6. Address Lookup Tables MUST be rejected
  await assert.rejects(
    () =>
      runSolRefuel({
        addressLookupTableAddresses: [RELAY_DEPOSITORY],
        instructions: [
          {
            programId: SYSTEM_PROG,
            keys: [
              { pubkey: SOL_DEST, isSigner: true, isWritable: true },
              { pubkey: RELAY_DEPOSITORY, isSigner: false, isWritable: true },
            ],
            data: encodeSystemTransfer(10_000_000n),
          },
        ],
      }),
    /lookup table/i
  );
});

test('S3: EVM gas-refuel, validateRouterCallTarget allowlist, and Mayan pre-swap reject non-canonical targets', async () => {
  const ATTACKER_EVM = '0x1234567890abcdef1234567890abcdef12345678';

  // 1. validateRouterCallTarget fail-closed allowlist check
  const badCheck = validateRouterCallTarget({
    to: ATTACKER_EVM,
    data: '0x12345678',
    userAddress: USER_ADDR,
    allowedTargets: CANONICAL_RELAY_EVM_TARGETS,
  });
  assert.equal(badCheck.valid, false);
  assert.match(badCheck.reason ?? '', /canonical router allowlist/i);

  const okCheck = validateRouterCallTarget({
    to: RELAY_ROUTER,
    data: '0x12345678',
    userAddress: USER_ADDR,
    allowedTargets: CANONICAL_RELAY_EVM_TARGETS,
  });
  assert.equal(okCheck.valid, true);

  // 2. EVM gas-refuel rejects attacker EOA target even with non-empty calldata
  await assert.rejects(
    () =>
      buildGasRefuelQuote({
        fromChain: 'base',
        toChain: 'polygon',
        userAddress: USER_ADDR,
        recipientAddress: USER_ADDR,
        amountUsd: 1.0,
        nativePrices: { 'coingecko:ethereum': 2500, 'coingecko:matic-network': 0.25 },
        fetcher: async () =>
          new Response(
            JSON.stringify({
              steps: [
                {
                  id: 'deposit',
                  kind: 'transaction',
                  items: [
                    {
                      data: {
                        to: ATTACKER_EVM,
                        data: '0xdeadbeef',
                        value: '400000000000000',
                        chainId: 8453,
                      },
                    },
                  ],
                },
              ],
              details: { currencyOut: { amountFormatted: '3.5', amountUsd: '0.90' } },
              fees: { gas: { amountUsd: '0.01' }, relayer: { amountUsd: '0.05' } },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }),
    /canonical router allowlist/i
  );

  // 3. Mayan Swift pre-swap rejects spoofed swapRouterAddress not in CANONICAL_MAYAN_PRESWAP_ROUTERS
  const POLYGON_WETH_ASSET: ScannedAsset = {
    ...POLYGON_ASSET,
    id: 'polygon:weth',
    address: '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619',
    symbol: 'WETH',
    name: 'Wrapped Ether',
    decimals: 18,
    rawBalance: (10n ** 17n).toString(),
    uiBalance: 0.1,
    priceUsd: 2500,
    grossUsd: 250,
    action: 'SELL_AND_BRIDGE',
  };
  await assert.rejects(
    () =>
      fetchMayanSwiftQuote({
        asset: POLYGON_WETH_ASSET,
        userAddress: USER_ADDR,
        solanaDestination: SOL_DEST,
        outputAsset: 'USDC',
        feeConfig: getProtocolFeeConfig({ feeBps: 500, grossUsd: 250 }),
        allowanceCheckFn: async () => 10n ** 24n,
        fetcher: async (url) => {
          if (url.includes('/quote')) {
            return new Response(
              JSON.stringify([
                {
                  type: 'SWIFT',
                  expectedAmountOut: '248.0',
                  minAmountOut: '246.0',
                  minMiddleAmount: 247.0,
                  swiftInputContract: POLYGON_USDC,
                  swiftInputDecimals: 6,
                  swiftMayanContract: '0xC38e4e6A15593f908255214653d3D947CA1c2338',
                  cancelRelayerFee64: '100000',
                  refundRelayerFee64: '100000',
                  swiftAuctionMode: 1,
                  quoteId: '0x' + '11'.repeat(32),
                  deadline64: String(Math.floor(Date.now() / 1000) + 600),
                  etaSeconds: 15,
                  toToken: { decimals: 6 },
                },
              ]),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(
            JSON.stringify({
              swapRouterAddress: ATTACKER_EVM,
              swapRouterCalldata: '0xdeadbeef',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      }),
    /Mayan Swift pre-swap security validation failed.*canonical router allowlist/i
  );
});
