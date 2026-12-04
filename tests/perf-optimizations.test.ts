import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { createTurgaliumServer } from '../src/server/app.js';
import { BoundedTtlCache, StaleWhileRevalidateCache } from '../src/server/cache.js';
import { SlidingWindowRateLimiter } from '../src/server/rate-limit.js';
import { detectAddress } from '../src/scanner/address.js';
import { EVM_CHAINS } from '../src/scanner/chains.js';
import { clearPriceCache, fetchLiveUsdPricesWithStatus } from '../src/scanner/prices.js';
import { computeRelayerBreakEven } from '../src/scanner/roi.js';
import { selectBestGasRefuelQuote } from '../src/execution/gas-refuel.js';
import { prepareBatchExecutions } from '../src/execution/prepare-batch.js';
import {
  buildPreSignSimulationProof,
  clearProofStoresForTest,
} from '../src/execution/proof.js';
import { evaluatePreservationPlan } from '../src/execution/preservation-optimizer.js';
import {
  runLiveParallelRouteAuction,
  validateRouterCallTarget,
} from '../src/execution/route-auction.js';
import {
  checkLiveExecutionStatus,
  prepareChainBatchExecution,
  prepareRealExecution,
} from '../src/execution/tx-builder.js';
import { identifyProtocolExtractorId, resolveDefiExitPlan } from '../src/defi/extractors.js';
import { computeDefiDisplayMetadata } from '../src/scanner/defi-display.js';
import {
  decodeMulticall3Aggregate3,
  encodeMulticall3Aggregate3,
  evmJsonRpcCall,
  getRpcMetadataCacheStats,
  isEvmExecutionRevertError,
  isRateLimitRpcError,
  isTransientJsonRpcError,
  resetRpcCircuitBreaker,
} from '../src/scanner/rpc.js';

test('Wave 14 Performance: split vendor bundles, immutable cache headers, HEAD endpoints, and NDJSON scan stream', async () => {
  const { server } = createTurgaliumServer({
    enableBackgroundPollers: false,
    rateLimit: { enabled: false },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Split vendor bundles exist on disk and serve with immutable edge caching
    for (const file of [
      'solana-web3.js',
      'coinbase-sdk.js',
      'walletconnect-sdk.js',
      'gsap.js',
    ]) {
      assert.ok(
        fs.existsSync(path.resolve('public/vendor', file)),
        `Expected public/vendor/${file} to be emitted by npm run build:vendor`
      );
      const headRes = await fetch(`${base}/vendor/${file}`, { method: 'HEAD' });
      assert.equal(headRes.status, 200, `/vendor/${file} HEAD must return 200`);
      assert.match(
        headRes.headers.get('cache-control') || '',
        /immutable/i,
        `/vendor/${file} must include immutable Cache-Control`
      );
    }

    // 2. HEAD support on public read endpoints (/api/health, /api/config, /api/chains, /api/families)
    for (const ep of ['/api/health', '/api/config', '/api/chains', '/api/families']) {
      const headRes = await fetch(`${base}${ep}`, { method: 'HEAD' });
      assert.equal(headRes.status, 200, `HEAD ${ep} must return 200`);
      const text = await headRes.text();
      assert.equal(text, '', `HEAD ${ep} must return empty body`);
    }

    // 3. Invalid chains filter returns 400
    const badChainsRes = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
        chains: ['not_a_real_chain'],
      }),
    });
    assert.equal(badChainsRes.status, 400);

    // 4. NDJSON streaming scan returns valid newline-delimited JSON ending with type: "done"
    const streamRes = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson, application/json',
      },
      body: JSON.stringify({ presetId: 'veteran_defi' }),
    });
    assert.equal(streamRes.status, 200);
    assert.match(streamRes.headers.get('content-type') || '', /application\/x-ndjson/i);
    const lines = (await streamRes.text())
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.ok(lines.length >= 1, 'Expected at least 1 NDJSON event');
    const last = lines[lines.length - 1];
    assert.equal(last.type, 'done');
    assert.ok(last.report?.scanId, 'Final NDJSON done event must include report.scanId');
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Perf & Hardening regressions: CE-04, CE-05, CE-07, BUG-TS16, and RPC hedged failover', async () => {
  // 1. CE-04: computeRelayerBreakEven impossible break-even & $0 cost edge cases
  const impossible = computeRelayerBreakEven({
    sponsoredGasUsd: 1.0,
    protocolFeeBps: 0,
    grossUsd: 100,
    maxGasReimbursementUsd: 0.5,
  });
  assert.equal(impossible.isRelayerProfitable, false);
  assert.equal(impossible.breakEvenGrossUsd, Infinity);
  assert.equal(impossible.shortfallToBreakEvenUsd, Infinity);

  const zeroCost = computeRelayerBreakEven({
    sponsoredGasUsd: 0,
    fixedRelayerOverheadUsd: 0,
    protocolFeeBps: 0,
    grossUsd: 10,
  });
  assert.equal(zeroCost.isRelayerProfitable, true);
  assert.equal(zeroCost.breakEvenGrossUsd, 0);
  assert.equal(zeroCost.shortfallToBreakEvenUsd, 0);

  // 2. CE-05: invalid higher-balance Solana address does not poison valid candidate + IEEE-754 boundary headroom
  const validSol = 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH';
  const validEvm = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
  const refuel = await selectBestGasRefuelQuote({
    toChain: 'base',
    recipientAddress: validEvm,
    amountUsd: 0.51,
    nativePrices: { 'coingecko:solana': 150, 'coingecko:ethereum': 2000 },
    candidates: [
      { fromChain: 'solana', userAddress: 'INVALID_SOLANA_KEY!!!', balanceUsd: 9999 },
      { fromChain: 'solana', userAddress: validSol, balanceUsd: 0.57 },
    ],
    quoteFn: async (req) => ({
      provider: 'relay',
      fromChain: req.fromChain,
      fromChainId: 792703809,
      fromChainName: 'Solana',
      fromNativeSymbol: 'SOL',
      toChain: req.toChain,
      toChainId: 8453,
      toChainName: 'Base',
      toNativeSymbol: 'ETH',
      recipientAddress: validEvm,
      amountInWei: '3400000',
      amountInUi: 0.0034,
      amountInUsd: 0.51,
      estimatedOutFormatted: '0.00025 ETH',
      estimatedOutUsd: 0.5,
      originGasUsd: 0.01,
      bridgeFeeUsd: 0.01,
      totalCostUsd: 0.02,
      estimatedSeconds: 3,
    }),
  });
  assert.equal(refuel.winner.fromChain, 'solana');
  assert.equal(refuel.winnerBalanceUsd, 0.57);

  // 3. CE-07: NaN constructor options stay safely bounded in BoundedTtlCache & SlidingWindowRateLimiter
  const nanCache = new BoundedTtlCache<string, number>({
    maxEntries: Number.NaN,
    ttlMs: Number.NaN,
  });
  nanCache.set('k1', 1);
  nanCache.set('k2', 2);
  assert.ok(nanCache.size <= 1, 'NaN maxEntries must clamp to >= 1, never unbounded');

  let clock = 1_000_000;
  const nanLimiter = new SlidingWindowRateLimiter({
    maxRequests: Number.NaN,
    windowMs: Number.NaN,
    maxKeys: Number.NaN,
    nowMs: () => clock,
  });
  assert.ok(Number.isFinite(nanLimiter.maxRequests) && nanLimiter.maxRequests >= 1);
  assert.ok(Number.isFinite(nanLimiter.windowMs) && nanLimiter.windowMs >= 100);
  const dec = nanLimiter.consume('ip:1.2.3.4');
  assert.equal(dec.allowed, true);
  assert.equal(dec.remaining, nanLimiter.maxRequests - 1);

  // 4. BUG-TS16: EIP-1474 code 3 EVM revert containing '429' in hex payload is NOT transient or rate-limited
  const revert429 = { code: 3, message: 'execution reverted: 0x08c379a000429000' };
  assert.equal(isEvmExecutionRevertError(revert429), true);
  assert.equal(isTransientJsonRpcError(revert429), false);
  assert.equal(isRateLimitRpcError(revert429), false);
  // Real HTTP 429 rate-limit messages still match via word boundary
  assert.equal(isTransientJsonRpcError({ message: 'HTTP 429 Too Many Requests' }), true);
  assert.equal(isRateLimitRpcError({ message: 'status 429' }), true);

  // 5. Buffer-backed Multicall3 decoder rejects invalid hex and preserves roundtrip encoding
  const enc = encodeMulticall3Aggregate3([
    { target: validEvm, allowFailure: true, callData: '0x70a08231' + '00'.repeat(32) },
  ]);
  assert.ok(enc.startsWith('0x82ad56cb'));
  assert.deepEqual(decodeMulticall3Aggregate3('0x' + '00'.repeat(63) + 'zz'), []);

  // 6. Hedged RPC failover cuts stalled primary tail latency without breaking fast failover
  resetRpcCircuitBreaker();
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const delay = url.includes('slow-primary') ? 800 : 10;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, delay);
      init?.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1234' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    const t0 = performance.now();
    const res = await evmJsonRpcCall<string>(
      ['https://slow-primary.test', 'https://fast-backup.test'],
      'eth_blockNumber',
      [],
      2000
    );
    const elapsed = performance.now() - t0;
    assert.equal(res.result, '0x1234');
    assert.ok(elapsed < 450, `Expected hedged failover <450ms vs 800ms stall, got ${Math.round(elapsed)}ms`);
  } finally {
    globalThis.fetch = origFetch;
    resetRpcCircuitBreaker();
  }

  // 7. 0x-prefixed ENS domains (0xfoobar.eth, 0x1234.eth) must detect cleanly as ENS (not return null)
  for (const ens of ['0xfoobar.eth', '0x1234.eth', '0xdeadbeef.sub.eth']) {
    const det = detectAddress(ens);
    assert.ok(det, `Expected ${ens} to detect as valid ENS`);
    assert.equal(det.family, 'evm');
    assert.equal(det.isEns, true);
    assert.equal(det.normalized, ens.toLowerCase());
  }

  // 8. Rate limiter Pass 2 LRU eviction protects actively hammering/blocked keys ahead of older idle keys
  let lruNow = 2_000_000;
  const lruLimiter = new SlidingWindowRateLimiter({
    maxRequests: 2,
    windowMs: 60_000,
    maxKeys: 100,
    nowMs: () => lruNow,
  });
  // Attacker key created FIRST and saturates quota
  assert.equal(lruLimiter.consume('ip:attacker').allowed, true);
  assert.equal(lruLimiter.consume('ip:attacker').allowed, true);
  assert.equal(lruLimiter.consume('ip:attacker').allowed, false);
  // Fill table to capacity with 99 other keys
  for (let i = 0; i < 99; i += 1) {
    lruNow += 10;
    assert.equal(lruLimiter.consume(`ip:idle-${i}`).allowed, true);
  }
  // Attacker continues hammering (blocked -> refreshes LRU position to tail)
  lruNow += 10;
  assert.equal(lruLimiter.consume('ip:attacker').allowed, false);
  // 10 more rotating IPs force Pass 2 LRU evictions of idle-0..idle-9, NOT ip:attacker!
  for (let i = 0; i < 10; i += 1) {
    lruNow += 10;
    assert.equal(lruLimiter.consume(`ip:rotator-${i}`).allowed, true);
  }
  assert.equal(
    lruLimiter.consume('ip:attacker').allowed,
    false,
    'Active blocked key must survive Pass 2 LRU eviction ahead of older idle keys'
  );

  // 9. validateRouterCallTarget must reject lowercase `to` matching EIP-55 mixed-case userAddress or tokenAddress
  const eip55Usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
  const selfSpoof = validateRouterCallTarget({
    to: validEvm.toLowerCase(),
    data: '0x12345678',
    userAddress: validEvm,
    tokenAddresses: [eip55Usdc],
  });
  assert.equal(selfSpoof.valid, false, 'Lowercase to must be blocked when matching EIP-55 userAddress');
  const tokenSpoof = validateRouterCallTarget({
    to: eip55Usdc.toLowerCase(),
    data: '0x12345678',
    userAddress: validEvm,
    tokenAddresses: [eip55Usdc],
  });
  assert.equal(tokenSpoof.valid, false, 'Lowercase to must be blocked when matching EIP-55 tokenAddress');

  // 10. Relay/LI.FI ERC-20 quotes with stepId "approve" (no underscore) must NOT be falsely rejected
  //     by pre-approval eth_call simulation of the downstream deposit tx.
  let simCalledOnUnapproved = 0;
  const auctionWithApprove = await runLiveParallelRouteAuction({
    asset: {
      id: 'gnosis_usdc',
      chain: 'gnosis',
      chainName: 'Gnosis',
      address: '0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83',
      symbol: 'USDC',
      name: 'USD Coin on xDai',
      decimals: 6,
      kind: 'erc20',
      rawBalance: '200000',
      uiBalance: 0.2,
      priceUsd: 1,
      grossUsd: 0.2,
      liquidityUsd: 1_000_000,
      estimatedGasUsd: 0,
      batchedGasUsd: 0,
      estimatedSlippageUsd: 0,
      netUsdcSingle: 0.2,
      netUsdcBatched: 0.2,
      action: 'SELL_AND_BRIDGE',
      actionReason: 'test',
      selectedByDefault: true,
      honeypotSafe: true,
      eip2612Supported: false,
      permit2Approved: false,
    },
    userAddress: validEvm,
    solanaDestination: validSol,
    outputAsset: 'USDC',
    feeConfig: {
      feeBps: 0,
      feePercent: 0,
      minFeeBps: 0,
      maxFeeBps: 1000,
      feeRecipientEvm: null,
      feeRecipientSol: null,
      feeDestinationType: 'contract',
      treasuryConfigured: false,
    },
    allowHighCost: true,
    simulateTxFn: async () => {
      simCalledOnUnapproved += 1;
      return { ok: false, reason: 'ERC20: transfer amount exceeds allowance' };
    },
    providers: {
      relay: async () => ({
        provider: 'relay',
        estimatedOutput: '0.19 USDC',
        quotedOutUsd: 0.19,
        estimatedGasUsd: 0.001,
        estimatedSeconds: 5,
        transactions: [
          {
            stepId: 'approve',
            label: 'Approve USDC',
            description: 'ERC-20 approve',
            chain: 'gnosis',
            chainId: 100,
            chainName: 'Gnosis',
            explorerUrl: 'https://gnosisscan.io',
            from: validEvm,
            to: '0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83',
            data: '0x095ea7b3000000000000000000000000f70da97812cb96acdf810712aa562db8dfa3dbef0000000000000000000000000000000000000000000000000000000000030d40',
            value: '0x0',
          },
          {
            stepId: 'deposit',
            label: 'Bridge USDC',
            description: 'Relay deposit',
            chain: 'gnosis',
            chainId: 100,
            chainName: 'Gnosis',
            explorerUrl: 'https://gnosisscan.io',
            from: validEvm,
            to: '0xf70da97812cb96acdf810712aa562db8dfa3dbef',
            data: '0x12345678',
            value: '0x0',
          },
        ],
        notes: [],
      }),
    },
  });
  assert.equal(auctionWithApprove.winner.provider, 'relay');
  assert.equal(simCalledOnUnapproved, 0, 'Must skip eth_call simulation when prior approve step exists');

  // 11. Proxy-owned Aave positions (aave3_proxy_lending / aave2_proxy_lending), unclaimed rewards-only
  //     entries, and Comptroller-indexed Venus entries must route to external_protocol (blocked) instead
  //     of generating reverting EOA Pool.withdraw() / cToken.redeem() calldata.
  const proxyOpAave = {
    id: 'op_aave3_proxy',
    chain: 'optimism' as const,
    chainName: 'Optimism',
    address: '0x794a61358d6845594f94dc1db02a252b5b4814ad',
    symbol: 'USDCBridged',
    name: 'Aave V3 Proxy Lending (USDCBridged)',
    decimals: 6,
    kind: 'defi_position' as const,
    protocol: 'Aave V3',
    protocolAddress: '0x794a61358d6845594f94dc1db02a252b5b4814ad',
    underlyingSymbol: 'USDCBridged',
    underlyingAddress: '0x7f5c764cbc14f9669b88837ca1490cca17c31607',
    rawBalance: '716905',
    uiBalance: 0.7169,
    priceUsd: 1,
    grossUsd: 0.72,
    liquidityUsd: 1_000_000,
    estimatedGasUsd: 0.01,
    batchedGasUsd: 0.01,
    estimatedSlippageUsd: 0,
    netUsdcSingle: 0.71,
    netUsdcBatched: 0.71,
    action: 'WITHDRAW_AND_BRIDGE' as const,
    actionReason: 'test',
    selectedByDefault: false,
    honeypotSafe: true,
    eip2612Supported: false,
    permit2Approved: false,
    defiPositionType: 'Proxy Lending',
  };
  assert.equal(identifyProtocolExtractorId(proxyOpAave), 'external_protocol');
  const proxyPlan = resolveDefiExitPlan({ asset: proxyOpAave, outputAsset: 'USDC' });
  assert.equal(proxyPlan.preflightStatus, 'blocked');
  assert.match(proxyPlan.preflightReason, /smart proxy/i);

  const rewardsPolyAave = {
    ...proxyOpAave,
    id: 'poly_aave3_rewards',
    chain: 'polygon' as const,
    chainName: 'Polygon',
    symbol: 'LDO',
    defiPositionType: 'Rewards',
  };
  assert.equal(identifyProtocolExtractorId(rewardsPolyAave), 'external_protocol');
  const rewardsPlan = resolveDefiExitPlan({ asset: rewardsPolyAave, outputAsset: 'USDC' });
  assert.equal(rewardsPlan.preflightStatus, 'blocked');
  assert.match(rewardsPlan.preflightReason, /Unclaimed.*rewards/i);

  const venusComptroller = {
    ...proxyOpAave,
    id: 'bnb_venus_comptroller',
    chain: 'bnb' as const,
    chainName: 'BNB Chain',
    address: '0xfd36e2c2a6789db23113685031d7f16329158384',
    protocol: 'Venus',
    protocolAddress: '0xfd36e2c2a6789db23113685031d7f16329158384',
    symbol: 'XVS',
    defiPositionType: 'Lending',
    defiDebtUsd: 0.07,
    defiHealthFactor: 0.89,
  };
  assert.equal(identifyProtocolExtractorId(venusComptroller), 'external_protocol');
  const venusPlan = resolveDefiExitPlan({ asset: venusComptroller, outputAsset: 'USDC' });
  assert.equal(venusPlan.preflightStatus, 'blocked');
  assert.match(venusPlan.preflightReason, /Active borrow/i);

  // Direct onchain Aave V3 withdrawal must STILL fail closed if eth_call simulation reverts (e.g. 0x2c5211c6)
  const directAaveAsset = {
    ...proxyOpAave,
    defiPositionType: undefined,
  };
  await assert.rejects(
    () =>
      prepareRealExecution({
        asset: directAaveAsset,
        userAddress: validEvm,
        solanaDestination: validSol,
        outputAsset: 'USDC',
        protocolFeeBps: 0,
        aaveSafetyCheckFn: async () => ({
          checked: true,
          hasActiveDebt: false,
          totalDebtUsd: 0,
          totalCollateralUsd: 0,
          healthFactor: 999,
          currentLiquidationThresholdBps: 8000,
          safeForMaxWithdraw: true,
          reason: 'No debt',
        }),
        routeAuctionOptions: {
          simulateTxFn: async () => ({ ok: false, reason: 'execution reverted (0x2c5211c6)' }),
        },
      }),
    /reverted during pre-flight simulation/i
  );

  // prepareBatchExecutions must fail closed when preflight reports canExecute1Click === false
  const batchBlocked = await prepareBatchExecutions({
    assets: [directAaveAsset],
    userAddress: validEvm,
    solanaDestination: validSol,
    includeGasCheck: false,
    prepareAssetFn: async () => ({
      assetId: directAaveAsset.id,
      action: directAaveAsset.action,
      provider: 'aave_v3',
      chain: 'optimism',
      chainId: 10,
      chainName: 'Optimism',
      explorerUrl: 'https://optimistic.etherscan.io',
      estimatedOutput: '0.72 USDC',
      estimatedSeconds: 10,
      transactions: [],
      notes: [],
    }),
    preflightAssetFn: async () => ({
      assetId: directAaveAsset.id,
      chain: 'optimism',
      symbol: 'USDCBridged',
      protocol: 'Aave V3',
      defiExitPlan: {
        ...proxyPlan,
        preflightStatus: 'blocked',
        preflightReason: 'Aave V3 withdraw reverted onchain (InvalidAmount)',
      },
      simulatedCalls: [],
      canExecute1Click: false,
      blockNumber: 1,
    }),
  });
  assert.equal(batchBlocked.readyCount, 0);
  assert.equal(batchBlocked.failedCount, 1);
  assert.match(batchBlocked.items[0].error || '', /InvalidAmount/i);

  // 12. Blocked lending positions with active debt (e.g. Monad Neverland nsMON / HyperEVM Aave v3)
  //     must classify as 'debt_guard' (not 'cooldown') so the Flash Unwind ($0 Upfront) button renders.
  const neverlandDebtMeta = computeDefiDisplayMetadata({
    chain: 'monad',
    symbol: 'nsMON',
    name: 'Neverland sMON',
    uiBalance: 65000,
    protocol: 'Neverland',
    underlyingSymbol: 'sMON',
    aaveDebtUsd: 767.1,
    defiExitPlan: {
      protocolId: 'aave_v3',
      protocolName: 'Neverland',
      routeKind: 'partial_unwind',
      exitStrategy: 'cooldown_blocked',
      preflightStatus: 'blocked',
      preflightReason: 'Active debt blocks partial withdraw',
      plainEnglishSteps: ['Repay debt or Flash Unwind'],
    },
  });
  assert.equal(neverlandDebtMeta.category, 'debt_guard');
  assert.match(neverlandDebtMeta.badgeText, /Flash Unwind/i);
});

function rawHttpRequest(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {},
  body?: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; rawBody: Buffer }> {
  return new Promise((resolve, reject) => {
    const reqHeaders: Record<string, string> = { ...headers };
    if (body !== undefined) {
      reqHeaders['Content-Length'] = String(Buffer.byteLength(body, 'utf8'));
    }
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            rawBody: Buffer.concat(chunks),
          })
        );
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('Turbo-Perf: StaleWhileRevalidateCache fresh hits, stale background revalidation, refresh bypass, LRU bound & cachePredicate', async () => {
  let clock = 10_000;
  const swr = new StaleWhileRevalidateCache<string, { version: number; bg: boolean }>({
    maxEntries: 2,
    freshTtlMs: 1_000,
    staleTtlMs: 3_000,
    nowMs: () => clock,
  });

  let factoryCalls = 0;
  const load = async (ctx: { isBackgroundRevalidate: boolean }) => {
    factoryCalls += 1;
    const v = factoryCalls;
    await new Promise((r) => setTimeout(r, 15));
    return { version: v, bg: ctx.isBackgroundRevalidate };
  };

  // Concurrent cold miss coalescing: 2 callers -> 1 factory execution
  const [m1, m2] = await Promise.all([swr.run('k1', load), swr.run('k1', load)]);
  assert.equal(factoryCalls, 1);
  assert.equal(m1.value.version, 1);
  assert.equal(m2.value.version, 1);
  assert.equal(m1.status === 'miss' || m2.status === 'miss', true);
  assert.equal(m1.status === 'coalesced' || m2.status === 'coalesced', true);

  // Within freshTtlMs -> instant L1 hit
  clock += 500;
  const hit = await swr.run('k1', load);
  assert.equal(hit.status, 'hit');
  assert.equal(hit.cached, true);
  assert.equal(hit.stale, false);
  assert.equal(hit.ageMs, 500);
  assert.equal(factoryCalls, 1);

  // Advance into stale window (freshTtlMs < age < freshTtlMs + staleTtlMs)
  clock += 1_000; // age = 1500ms
  const staleRes = await swr.run('k1', load);
  assert.equal(staleRes.status, 'stale');
  assert.equal(staleRes.stale, true);
  assert.equal(staleRes.value.version, 1, 'Stale read must return cached value immediately');
  // Second stale read while background refresh is in flight must NOT spawn duplicate refresh
  const staleRes2 = await swr.run('k1', load);
  assert.equal(staleRes2.status, 'stale');
  assert.equal(factoryCalls, 2, 'Background revalidation must coalesce to 1 upstream call');

  // Wait for background revalidation to finish -> fresh v2 with isBackgroundRevalidate: true
  await new Promise((r) => setTimeout(r, 30));
  const refreshed = await swr.run('k1', load);
  assert.equal(refreshed.status, 'hit');
  assert.equal(refreshed.value.version, 2);
  assert.equal(refreshed.value.bg, true);

  // refresh: true bypasses cache unconditionally
  const forced = await swr.run('k1', load, { refresh: true });
  assert.equal(forced.status, 'miss');
  assert.equal(forced.value.version, 3);
  assert.equal(forced.value.bg, false);

  // Fail-closed cachePredicate: rejected value must NOT be cached
  let rejectCalls = 0;
  const uncached = await swr.run(
    'blocked',
    async () => {
      rejectCalls += 1;
      return { version: 99, bg: false };
    },
    { cachePredicate: () => false }
  );
  assert.equal(uncached.value.version, 99);
  assert.equal(swr.peek('blocked'), undefined);
  assert.equal(rejectCalls, 1);

  // Bounded LRU maxEntries=2 evicts least-recently-used entry + NaN safety
  swr.set('k2', { version: 20, bg: false });
  swr.set('k3', { version: 30, bg: false });
  assert.equal(swr.size, 2);
  assert.equal(swr.peek('k1'), undefined, 'Oldest LRU entry k1 must be evicted');
  const nanSwr = new StaleWhileRevalidateCache<string, number>({
    maxEntries: Number.NaN,
    freshTtlMs: Number.NaN,
    staleTtlMs: Number.NaN,
  });
  nanSwr.set('a', 1);
  nanSwr.set('b', 2);
  assert.ok(nanSwr.size <= 1, 'NaN maxEntries must clamp to >= 1');
});

test('Turbo-Perf: HTTP Brotli/Gzip compression, ETag 304, SWR static caching, and preserved CSP/security headers', async () => {
  const { server } = createTurgaliumServer({
    enableBackgroundPollers: false,
    rateLimit: { enabled: false },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    // 1. Static HTML (/): Brotli compression + SWR Cache-Control + ETag 304 + strict CSP preserved
    const htmlBr = await rawHttpRequest(port, 'GET', '/', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(htmlBr.status, 200);
    assert.equal(htmlBr.headers['content-encoding'], 'br');
    assert.match(String(htmlBr.headers.vary || ''), /Accept-Encoding/i);
    assert.match(String(htmlBr.headers['cache-control'] || ''), /stale-while-revalidate=/i);
    assert.ok(htmlBr.headers.etag, 'HTML response must include ETag');
    assert.ok(
      String(htmlBr.headers['content-security-policy'] || '').includes("frame-ancestors 'none'"),
      'HTML CSP must remain intact'
    );
    const htmlDecoded = zlib.brotliDecompressSync(htmlBr.rawBody).toString('utf8');
    assert.ok(htmlDecoded.includes('<!DOCTYPE html>') || htmlDecoded.includes('<html'));
    assert.ok(htmlBr.rawBody.length < Buffer.byteLength(htmlDecoded) * 0.4, 'Brotli must shrink HTML >60%');

    const html304 = await rawHttpRequest(port, 'GET', '/', {
      'Accept-Encoding': 'br, gzip',
      'If-None-Match': String(htmlBr.headers.etag),
    });
    assert.equal(html304.status, 304);
    assert.equal(html304.rawBody.length, 0);
    assert.ok(
      String(html304.headers['content-security-policy'] || '').includes("frame-ancestors 'none'"),
      '304 HTML response must preserve CSP'
    );

    // 2. Static JS (/app.js): gzip fallback + short SWR + ETag 304
    const jsGzip = await rawHttpRequest(port, 'GET', '/app.js', { 'Accept-Encoding': 'gzip' });
    assert.equal(jsGzip.status, 200);
    assert.equal(jsGzip.headers['content-encoding'], 'gzip');
    assert.match(String(jsGzip.headers['cache-control'] || ''), /max-age=60, stale-while-revalidate=300/i);
    const jsDecoded = zlib.gunzipSync(jsGzip.rawBody).toString('utf8');
    assert.ok(jsDecoded.length > 50_000);
    assert.ok(jsGzip.rawBody.length < Buffer.byteLength(jsDecoded) * 0.4);

    // 3. Static vendor bundle (/vendor/gsap.js): immutable + Brotli + ETag 304
    const vendorBr = await rawHttpRequest(port, 'GET', '/vendor/gsap.js', { 'Accept-Encoding': 'br' });
    assert.equal(vendorBr.status, 200);
    assert.equal(vendorBr.headers['content-encoding'], 'br');
    assert.match(String(vendorBr.headers['cache-control'] || ''), /immutable/i);
    const vendor304 = await rawHttpRequest(port, 'GET', '/vendor/gsap.js', {
      'Accept-Encoding': 'br',
      'If-None-Match': String(vendorBr.headers.etag),
    });
    assert.equal(vendor304.status, 304);
    assert.equal(vendor304.rawBody.length, 0);

    // 4. SVG logo preserves strict sandbox CSP + cross-origin CORP
    const svgRes = await rawHttpRequest(port, 'GET', '/logos/solana.svg', { 'Accept-Encoding': 'br' });
    if (svgRes.status === 200) {
      assert.match(String(svgRes.headers['content-security-policy'] || ''), /sandbox/i);
      assert.equal(svgRes.headers['cross-origin-resource-policy'], 'cross-origin');
    }

    // 5. Public JSON endpoints (/api/chains, /api/families, /api/contract): compression + ETag/304 + API CSP
    for (const ep of ['/api/chains', '/api/families', '/api/contract']) {
      const r1 = await rawHttpRequest(port, 'GET', ep, { 'Accept-Encoding': 'br, gzip' });
      assert.equal(r1.status, 200, `GET ${ep} must return 200`);
      assert.ok(r1.headers.etag, `${ep} must include ETag`);
      assert.equal(
        r1.headers['content-security-policy'],
        "default-src 'none'; frame-ancestors 'none'",
        `${ep} must preserve strict API CSP`
      );
      const bodyBuf =
        r1.headers['content-encoding'] === 'br'
          ? zlib.brotliDecompressSync(r1.rawBody)
          : r1.headers['content-encoding'] === 'gzip'
            ? zlib.gunzipSync(r1.rawBody)
            : r1.rawBody;
      assert.ok(JSON.parse(bodyBuf.toString('utf8')));

      const r304 = await rawHttpRequest(port, 'GET', ep, {
        'Accept-Encoding': 'br, gzip',
        'If-None-Match': String(r1.headers.etag),
      });
      assert.equal(r304.status, 304, `Conditional GET ${ep} must return 304`);
      assert.equal(r304.rawBody.length, 0);
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Turbo-Perf: HTTP SWR headers, refresh:true bypass, 0% fee invariant, and fail-closed non-caching of eth_call reverts', async () => {
  const validEvm = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
  const validSol = 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH';
  const { server } = createTurgaliumServer({
    enableBackgroundPollers: false,
    rateLimit: { enabled: false },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  const origFetch = globalThis.fetch;
  let shouldRevertEthCall = true;
  let relayQuoteCount = 0;

  try {
    // 1. /api/workspace/hydrate SWR MISS -> HIT -> refresh:true MISS, strictly 0% protocol fee
    const h1 = await fetch(`${base}/api/workspace/hydrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId: 'veteran_defi' }),
    });
    assert.equal(h1.status, 200);
    assert.equal(h1.headers.get('x-turgalium-cache'), 'MISS');
    assert.ok(h1.headers.get('server-timing'));
    const h1Json = (await h1.json()) as {
      cached: boolean;
      cacheStatus: string;
      scan: { scanId: string; totals: { protocolFeeBps: number } };
      plan: { totals: { protocolFeeUsd: number } };
    };
    assert.equal(h1Json.cached, false);
    assert.equal(h1Json.cacheStatus, 'miss');
    assert.equal(h1Json.scan.totals.protocolFeeBps, 0);
    assert.equal(h1Json.plan.totals.protocolFeeUsd, 0);

    const h2 = await fetch(`${base}/api/workspace/hydrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId: 'veteran_defi' }),
    });
    assert.equal(h2.status, 200);
    assert.equal(h2.headers.get('x-turgalium-cache'), 'HIT');
    const h2Json = (await h2.json()) as { cached: boolean; cacheStatus: string };
    assert.equal(h2Json.cached, true);
    assert.equal(h2Json.cacheStatus, 'hit');

    const hRefresh = await fetch(`${base}/api/workspace/hydrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId: 'veteran_defi', refresh: true }),
    });
    assert.equal(hRefresh.status, 200);
    assert.equal(hRefresh.headers.get('x-turgalium-cache'), 'MISS');

    // 2. /api/plan L1 cache MISS -> HIT -> refresh:true MISS
    const p1 = await fetch(`${base}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scanId: h1Json.scan.scanId, solanaDestination: validSol }),
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.headers.get('x-turgalium-cache'), 'MISS');
    await p1.json();

    const p2 = await fetch(`${base}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scanId: h1Json.scan.scanId, solanaDestination: validSol }),
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.headers.get('x-turgalium-cache'), 'HIT');
    await p2.json();

    const p3 = await fetch(`${base}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scanId: h1Json.scan.scanId, solanaDestination: validSol, refresh: true }),
    });
    assert.equal(p3.status, 200);
    assert.equal(p3.headers.get('x-turgalium-cache'), 'MISS');
    await p3.json();

    // 3. /api/tx/prepare-chain-batch: reverting eth_call blocks fail-closed AND is NEVER cached;
    //    subsequent passing simulation caches cleanly and honors refresh:true!
    resetRpcCircuitBreaker();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(base)) {
        return origFetch(input, init);
      }
      if (
        url.includes('li.quest') ||
        url.includes('mayan.finance') ||
        url.includes('debridge') ||
        url.includes('dln.trade')
      ) {
        return new Response(JSON.stringify({ message: 'no route' }), { status: 404 });
      }
      if (url.includes('api.relay.link')) {
        relayQuoteCount += 1;
        return new Response(
          JSON.stringify({
            requestId: `req_${relayQuoteCount}`,
            steps: [
              {
                id: 'deposit',
                kind: 'transaction',
                requestId: `req_${relayQuoteCount}`,
                action: 'Bridge',
                description: 'Relay bridge',
                items: [
                  {
                    data: {
                      from: validEvm,
                      to: '0xa5f565650890fba1824ee0f21ebbbf660a179934',
                      data: '0x12345678' + '00'.repeat(32),
                      value: '0x0',
                      gas: '0x30d40',
                      chainId: 8453,
                    },
                  },
                ],
              },
            ],
            details: {
              currencyOut: { amountUsd: '499.2', amountFormatted: '499.2', currency: { symbol: 'USDC' } },
              timeEstimate: 4,
            },
            fees: { gas: { amountUsd: '0.02' }, relayer: { amountUsd: '0.20' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };
      if (parsed.method === 'eth_call') {
        if (shouldRevertEthCall) {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id ?? 1,
              error: { code: 3, message: 'execution reverted: RouterPaused' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result: '0x' + '00'.repeat(31) + '01' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result: '0xde0b6b3a7640000' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const batchReqBody = {
      chain: 'base',
      userAddress: validEvm,
      solanaDestination: validSol,
      bridgePreference: 'auto',
      assets: [
        {
          id: 'base_weth_guard_test',
          chain: 'base',
          chainName: 'Base',
          address: '0x4200000000000000000000000000000000000006',
          symbol: 'WETH',
          name: 'Wrapped Ether',
          decimals: 18,
          kind: 'erc20',
          rawBalance: '250000000000000000',
          uiBalance: 0.25,
          priceUsd: 2000,
          grossUsd: 500,
          liquidityUsd: 100_000_000,
          estimatedGasUsd: 0.02,
          batchedGasUsd: 0.02,
          estimatedSlippageUsd: 0,
          netUsdcSingle: 499.98,
          netUsdcBatched: 499.98,
          action: 'SELL_AND_BRIDGE',
          actionReason: 'Swap & bridge',
          selectedByDefault: true,
          honeypotSafe: true,
        },
      ],
    };

    // First call: eth_call reverts -> fail-closed skips asset AND MUST NOT cache
    const revRes = await fetch(`${base}/api/tx/prepare-chain-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batchReqBody),
    });
    assert.equal(revRes.status, 200);
    const revJson = (await revRes.json()) as {
      calls: unknown[];
      skippedAssets: Array<{ reason: string }>;
      feeBreakdown: { feeBps: number };
    };
    assert.equal(revJson.calls.length, 0, 'Reverting eth_call must block call generation fail-closed');
    assert.equal(revJson.skippedAssets.length, 1);
    assert.equal(revJson.feeBreakdown.feeBps, 0);

    // Flip eth_call to succeed: MUST NOT return stale cached skippedAssets!
    shouldRevertEthCall = false;
    const okMiss = await fetch(`${base}/api/tx/prepare-chain-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batchReqBody),
    });
    assert.equal(okMiss.status, 200);
    assert.equal(okMiss.headers.get('x-turgalium-cache'), 'MISS');
    const okMissJson = (await okMiss.json()) as {
      calls: unknown[];
      skippedAssets: unknown[];
      feeBreakdown: { feeBps: number };
    };
    assert.ok(okMissJson.calls.length >= 1, 'After recovery, uncached call must produce executable batch');
    assert.equal(okMissJson.skippedAssets.length, 0);
    assert.equal(okMissJson.feeBreakdown.feeBps, 0);

    // Warm repeat: instant SWR HIT without re-quoting Relay
    const quotesBeforeHit = relayQuoteCount;
    const okHit = await fetch(`${base}/api/tx/prepare-chain-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batchReqBody),
    });
    assert.equal(okHit.status, 200);
    assert.equal(okHit.headers.get('x-turgalium-cache'), 'HIT');
    assert.equal(relayQuoteCount, quotesBeforeHit, 'Warm SWR hit must not hit upstream Relay API');

    // Explicit refresh:true bypasses cache and re-quotes
    const okRefresh = await fetch(`${base}/api/tx/prepare-chain-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...batchReqBody, refresh: true }),
    });
    assert.equal(okRefresh.status, 200);
    assert.equal(okRefresh.headers.get('x-turgalium-cache'), 'MISS');
    assert.ok(relayQuoteCount > quotesBeforeHit, 'refresh:true must bypass SWR cache');

    // 4. /api/metrics exposes swrCaches telemetry
    const metricsRes = await fetch(`${base}/api/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsJson = (await metricsRes.json()) as {
      stores: { swrCaches: Record<string, { hits: number; misses: number }> };
    };
    assert.ok(metricsJson.stores.swrCaches.hydrate.hits >= 1);
    assert.ok(metricsJson.stores.swrCaches.prepareChainBatch.hits >= 1);
  } finally {
    globalThis.fetch = origFetch;
    resetRpcCircuitBreaker();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Turbo-Perf: cold-path parallelism (proof, DeFi follow-up, route auction, tx status, preservation) + RPC/Price SWR caches', async () => {
  const validEvm = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
  const validSol = 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH';
  const origFetch = globalThis.fetch;

  try {
    // 1. buildPreSignSimulationProof executes blockNumber + getBalance + 8 eth_call probes in ONE parallel wave
    //    AND still catches reverting / ERC-20 false returns fail-closed!
    resetRpcCircuitBreaker();
    clearProofStoresForTest();
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      await new Promise((r) => setTimeout(r, 50));
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number;
        method?: string;
        params?: Array<{ data?: string }>;
      };
      if (parsed.method === 'eth_blockNumber') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result: '0x1400000' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (parsed.method === 'eth_getBalance') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result: '0xde0b6b3a7640000' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const data = parsed.params?.[0]?.data ?? '';
      if (data.endsWith('0007')) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id ?? 1,
            error: { code: 3, message: 'execution reverted: SlippageExceeded' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result: '0x' + '00'.repeat(31) + '01' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const proofStart = performance.now();
    const proof = await buildPreSignSimulationProof({
      batch: {
        chain: 'base',
        chainId: 8453,
        chainName: 'Base',
        explorerUrl: 'https://basescan.org',
        userAddress: validEvm,
        solanaDestination: validSol,
        outputAsset: 'USDC',
        calls: Array.from({ length: 8 }, (_, i) => ({
          stepId: `bridge_${i}`,
          assetId: `base_tok_${i}`,
          assetSymbol: `TOK${i}`,
          action: 'SELL_AND_BRIDGE',
          provider: 'relay',
          label: `Bridge TOK${i}`,
          description: 'Bridge',
          to: '0xa5f565650890fba1824ee0f21ebbbf660a179934',
          data: '0x12345678' + (i + 1).toString(16).padStart(64, '0'),
          value: '0x0',
        })),
        bridgeTrackers: [],
        skippedAssets: [],
        savings: {
          totalCalls: 8,
          walletPopupsEip5792: 1,
          walletPopupsLegacy: 8,
          popupsSaved: 7,
          dedupedApprovals: 0,
          permit2ReadyCount: 0,
          eip2612Count: 0,
        },
        feeBreakdown: {
          feeBps: 0,
          feePercent: 0,
          feeRecipientEvm: null,
          feeDestinationType: 'contract',
          treasuryConfigured: false,
          collectionMethod: 'none',
          estimatedFeeUsd: 0,
        },
        estimatedSeconds: 4,
        notes: [],
      },
      assets: [],
    });
    const proofMs = performance.now() - proofStart;
    assert.ok(proofMs < 240, `Expected single-wave parallel proof <240ms (vs >450ms serial), got ${Math.round(proofMs)}ms`);
    assert.equal(proof.allChecksSafe, false, 'Reverting 7th eth_call must fail closed');
    assert.equal(proof.checks[6].preflightStatus, 'reverted');
    assert.equal(proof.checks[0].preflightStatus, 'verified');

    // 2. checkLiveExecutionStatus runs eth_getTransactionReceipt + Relay in parallel
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      await new Promise((r) => setTimeout(r, 55));
      if (
        url.includes('li.quest') ||
        url.includes('mayan.finance') ||
        url.includes('debridge') ||
        url.includes('dln.trade')
      ) {
        return new Response(JSON.stringify({ message: 'no route' }), { status: 404 });
      }
      if (url.includes('api.relay.link')) {
        return new Response(
          JSON.stringify({ status: 'success', txHashes: ['0xevm'], destTxHashes: ['solSig123'] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { status: '0x1', blockNumber: '0x1400000' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const statusStart = performance.now();
    const statusRes = await checkLiveExecutionStatus({
      chain: 'base',
      txHash: '0x' + 'ab'.repeat(32),
      requestId: 'req_parallel',
      provider: 'relay',
    });
    const statusMs = performance.now() - statusStart;
    assert.ok(statusMs < 105, `Expected parallel receipt+Relay <105ms (vs 110ms+ serial), got ${Math.round(statusMs)}ms`);
    assert.equal(statusRes.evmConfirmed, true);
    assert.equal(statusRes.bridgeStatus, 'success');

    // 3. prepareChainBatchExecution runs 3 DeFi follow-up bridge quotes in parallel
    const defiAssets = Array.from({ length: 3 }, (_, i) => ({
      id: `base_aave_${i}`,
      chain: 'base' as const,
      chainName: 'Base',
      address: `0x00000000000000000000000000000000000000a${i + 1}`,
      symbol: `aBasT${i}`,
      name: `Aave v3 Base T${i}`,
      decimals: 18,
      kind: 'defi_position' as const,
      protocol: 'Aave v3',
      protocolAddress: EVM_CHAINS.base.aaveV3Pool,
      underlyingSymbol: `T${i}`,
      underlyingAddress: `0x00000000000000000000000000000000000000b${i + 1}`,
      rawBalance: '1000000000000000000',
      uiBalance: 1,
      priceUsd: 100,
      grossUsd: 100,
      liquidityUsd: 10_000_000,
      estimatedGasUsd: 0.05,
      batchedGasUsd: 0.03,
      estimatedSlippageUsd: 0,
      netUsdcSingle: 99.95,
      netUsdcBatched: 99.97,
      action: 'WITHDRAW_AND_BRIDGE' as const,
      actionReason: 'Withdraw & bridge',
      selectedByDefault: true,
      honeypotSafe: true,
    }));
    const defiStart = performance.now();
    const defiBatch = await prepareChainBatchExecution({
      chain: 'base',
      assets: defiAssets,
      userAddress: validEvm,
      solanaDestination: validSol,
      outputAsset: 'USDC',
      bridgePreference: 'relay',
      bundleDefiCctp: true,
      aaveSafetyCheckFn: async () => ({
        checked: true,
        hasActiveDebt: false,
        totalCollateralUsd: 300,
        totalDebtUsd: 0,
        currentLiquidationThresholdBps: 8000,
        healthFactor: 999,
        safeForMaxWithdraw: true,
        reason: 'ok',
      }),
      followUpQuoteFn: async (a) => {
        await new Promise((r) => setTimeout(r, 60));
        return {
          assetId: a.id,
          action: a.action,
          provider: 'relay',
          chain: 'base',
          chainId: 8453,
          chainName: 'Base',
          explorerUrl: 'https://basescan.org',
          estimatedOutput: '99 USDC',
          estimatedSeconds: 4,
          quotedOutUsd: 99,
          liveNetUsd: 98.95,
          estimatedGasUsd: 0.05,
          transactions: [
            {
              stepId: 'bridge',
              label: 'Bridge',
              description: 'Bridge',
              chain: 'base',
              chainId: 8453,
              chainName: 'Base',
              explorerUrl: 'https://basescan.org',
              from: validEvm,
              to: '0xa5f565650890fba1824ee0f21ebbbf660a179934',
              data: '0x12345678',
              value: '0x0',
            },
          ],
          notes: [],
        };
      },
      routeAuctionOptions: { nativeBalanceWei: 1_000_000_000_000_000_000n },
    });
    const defiMs = performance.now() - defiStart;
    assert.ok(defiMs < 150, `Expected parallel 3-DeFi follow-ups <150ms (vs 180ms+ serial), got ${Math.round(defiMs)}ms`);
    assert.ok(defiBatch.calls.length >= 6);

    // 4. runLiveParallelRouteAuction parallelizes deferred allowance + simulation across reverting candidates
    const mkQuote = (provider: 'mayan_swift' | 'debridge_dln' | 'relay', outUsd: number, to: string) => ({
      provider,
      estimatedOutput: `${outUsd} USDC`,
      estimatedSeconds: 5,
      quotedOutUsd: outUsd,
      estimatedGasUsd: 0.03,
      transactions: [
        {
          stepId: `bridge_${provider}`,
          label: 'Bridge',
          description: 'Bridge',
          chain: 'base' as const,
          chainId: 8453,
          chainName: 'Base',
          explorerUrl: 'https://basescan.org',
          from: validEvm,
          to,
          data: '0x12345678' + '00'.repeat(32),
          value: '0x0',
        },
      ],
      pendingApproval: {
        tokenAddress: EVM_CHAINS.base.usdcAddress,
        spender: to,
        amount: 500_000_000n,
        approveTx: {
          stepId: `approve_${provider}`,
          label: 'Approve',
          description: 'Approve',
          chain: 'base' as const,
          chainId: 8453,
          chainName: 'Base',
          explorerUrl: 'https://basescan.org',
          from: validEvm,
          to: EVM_CHAINS.base.usdcAddress,
          data: '0x095ea7b3' + '00'.repeat(64),
          value: '0x0',
        },
      },
      notes: [],
    });
    const aucStart = performance.now();
    const aucRes = await runLiveParallelRouteAuction({
      asset: {
        id: 'base_usdc_auc',
        chain: 'base',
        chainName: 'Base',
        address: EVM_CHAINS.base.usdcAddress,
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        kind: 'erc20',
        rawBalance: '500000000',
        uiBalance: 500,
        priceUsd: 1,
        grossUsd: 500,
        liquidityUsd: 100_000_000,
        estimatedGasUsd: 0.03,
        batchedGasUsd: 0.02,
        estimatedSlippageUsd: 0,
        netUsdcSingle: 499.97,
        netUsdcBatched: 499.98,
        action: 'BRIDGE_DIRECT_USDC',
        actionReason: 'Direct USDC',
        selectedByDefault: true,
        honeypotSafe: true,
      },
      userAddress: validEvm,
      solanaDestination: validSol,
      outputAsset: 'USDC',
      feeConfig: {
        feeBps: 0,
        feePercent: 0,
        minFeeBps: 0,
        maxFeeBps: 1000,
        feeRecipientEvm: null,
        feeRecipientSol: null,
        feeDestinationType: 'contract',
        treasuryConfigured: false,
      },
      allowanceCheckFn: async () => {
        await new Promise((r) => setTimeout(r, 35));
        return 1_000_000_000n;
      },
      simulateTxFn: async (tx) => {
        await new Promise((r) => setTimeout(r, 40));
        if (tx.to.endsWith('1111') || tx.to.endsWith('2222')) {
          return { ok: false, reason: 'execution reverted' };
        }
        return { ok: true };
      },
      providers: {
        mayan_swift: async () => mkQuote('mayan_swift', 499.9, '0x1111111111111111111111111111111111111111'),
        debridge_dln: async () => mkQuote('debridge_dln', 499.6, '0x2222222222222222222222222222222222222222'),
        relay: async () => mkQuote('relay', 499.3, '0xa5f565650890fba1824ee0f21ebbbf660a179934'),
      },
    });
    const aucMs = performance.now() - aucStart;
    assert.ok(aucMs < 160, `Expected parallel deferred sim <160ms (vs 225ms+ serial), got ${Math.round(aucMs)}ms`);
    assert.equal(aucRes.winner.provider, 'relay', 'Reverting higher-quoted routes must be rejected fail-closed');

    // 5. evaluatePreservationPlan runs live gas + unlock queues in parallel
    const presStart = performance.now();
    await evaluatePreservationPlan(
      {
        scanId: 'pres_parallel_1',
        mode: 'preset',
        walletAddress: validEvm,
        scannedAt: new Date().toISOString(),
        scanDurationMs: 1,
        chainsScanned: 1,
        chains: [],
        assets: [],
        totals: {
          grossUsd: 0,
          defiGrossUsd: 0,
          liquidGrossUsd: 0,
          protocolFeeBps: 0,
          protocolFeeUsd: 0,
          singleTxGasUsd: 0,
          batchedGasUsd: 0,
          gasSavedUsd: 0,
          estimatedSlippageUsd: 0,
          netSolanaUsdc: 0,
          solEquivalent: 0,
          solPriceUsd: 70,
          defiPositionCount: 0,
          liquidDustCount: 0,
          burnCandidateCount: 0,
          honeypotSkippedCount: 0,
          gasNegativeCount: 0,
        },
        warnings: [],
      },
      {
        gasPriceFetcher: async () => {
          await new Promise((r) => setTimeout(r, 55));
          return 12;
        },
        liveUnlockReaderOptions: {
          ethCall: async () => {
            await new Promise((r) => setTimeout(r, 65));
            return '0x' + '00'.repeat(64);
          },
          fetchImpl: async () => {
            await new Promise((r) => setTimeout(r, 65));
            return new Response(JSON.stringify({ unbonding_responses: [] }), { status: 200 });
          },
        },
      }
    );
    const presMs = performance.now() - presStart;
    assert.ok(presMs < 110, `Expected parallel gas+unlocks <110ms (vs 120ms+ serial), got ${Math.round(presMs)}ms`);

    // 6. RPC metadata SWR cache caches eth_blockNumber when enabled, honors refresh:true, NEVER caches eth_call
    resetRpcCircuitBreaker();
    let rpcHits = 0;
    globalThis.fetch = (async () => {
      rpcHits += 1;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: `0x${rpcHits}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const rMeta1 = await evmJsonRpcCall<string>(['https://rpc-cache.test'], 'eth_blockNumber', [], 2000, {
      useMetadataCache: true,
    });
    const rMeta2 = await evmJsonRpcCall<string>(['https://rpc-cache.test'], 'eth_blockNumber', [], 2000, {
      useMetadataCache: true,
    });
    assert.equal(rMeta1.result, '0x1');
    assert.equal(rMeta2.result, '0x1');
    assert.equal(rpcHits, 1, 'Second eth_blockNumber must hit RPC metadata SWR cache');
    assert.ok(getRpcMetadataCacheStats().hits >= 1);

    const rMetaRefresh = await evmJsonRpcCall<string>(
      ['https://rpc-cache.test'],
      'eth_blockNumber',
      [],
      2000,
      { useMetadataCache: true, refresh: true }
    );
    assert.equal(rMetaRefresh.result, '0x2', 'refresh:true must bypass RPC metadata cache');

    // eth_call is NEVER cached even when useMetadataCache: true
    await evmJsonRpcCall<string>(
      ['https://rpc-cache.test'],
      'eth_call',
      [{ to: validEvm, data: '0x12345678' }, 'latest'],
      2000,
      { useMetadataCache: true }
    );
    const hitsBeforeSecondEthCall = rpcHits;
    await evmJsonRpcCall<string>(
      ['https://rpc-cache.test'],
      'eth_call',
      [{ to: validEvm, data: '0x12345678' }, 'latest'],
      2000,
      { useMetadataCache: true }
    );
    assert.equal(rpcHits, hitsBeforeSecondEthCall + 1, 'eth_call must NEVER be cached by metadata cache');

    // 7. Prices SWR cache honors refresh:true bypass
    clearPriceCache();
    let priceFetches = 0;
    globalThis.fetch = (async () => {
      priceFetches += 1;
      return new Response(
        JSON.stringify({ coins: { 'coingecko:ethereum': { price: 2000 + priceFetches } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;
    const pr1 = await fetchLiveUsdPricesWithStatus(['coingecko:ethereum']);
    const pr2 = await fetchLiveUsdPricesWithStatus(['coingecko:ethereum']);
    assert.equal(pr1.prices.get('coingecko:ethereum'), 2001);
    assert.equal(pr2.prices.get('coingecko:ethereum'), 2001);
    assert.equal(priceFetches, 1);
    const pr3 = await fetchLiveUsdPricesWithStatus(['coingecko:ethereum'], { refresh: true });
    assert.equal(pr3.prices.get('coingecko:ethereum'), 2002);
    assert.equal(priceFetches, 2);
  } finally {
    globalThis.fetch = origFetch;
    resetRpcCircuitBreaker();
    clearPriceCache();
  }
});
