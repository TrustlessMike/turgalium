import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createTurgaliumServer } from '../src/server/app.js';
import { BoundedTtlCache } from '../src/server/cache.js';
import { SlidingWindowRateLimiter } from '../src/server/rate-limit.js';
import { detectAddress } from '../src/scanner/address.js';
import { computeRelayerBreakEven } from '../src/scanner/roi.js';
import { selectBestGasRefuelQuote } from '../src/execution/gas-refuel.js';
import { prepareBatchExecutions } from '../src/execution/prepare-batch.js';
import {
  runLiveParallelRouteAuction,
  validateRouterCallTarget,
} from '../src/execution/route-auction.js';
import { prepareRealExecution } from '../src/execution/tx-builder.js';
import { identifyProtocolExtractorId, resolveDefiExitPlan } from '../src/defi/extractors.js';
import { computeDefiDisplayMetadata } from '../src/scanner/defi-display.js';
import {
  decodeMulticall3Aggregate3,
  encodeMulticall3Aggregate3,
  evmJsonRpcCall,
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
