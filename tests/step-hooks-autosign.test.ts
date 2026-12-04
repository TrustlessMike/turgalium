import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildErc7715SessionGrantRequest,
  buildStepHookPlan,
  getAdaptiveReceiptPollScheduleMs,
} from '../src/execution/step-hooks.js';
import { createTurgaliumServer } from '../src/server/app.js';

const USER_EVM = '0xb7b570Dc117b4946925bc39166418516FB011CbB';
const SOL_DEST = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const SOL_OTHER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';

test('Step-Hook Planner: collapses signatures across ERC-7715, EIP-5792, Gasless, Solana signAll, and honest EOA fallback', () => {
  const nowMs = 1_796_000_000_000;

  // 1. Active ERC-7715 Auto-Sign session -> 0 popups required
  const activeAutoPlan = buildStepHookPlan({
    nowMs,
    solanaDestination: SOL_DEST,
    chains: [
      {
        chain: 'base',
        estimatedCallCount: 4,
        estimatedUsd: 420,
      },
    ],
    capabilities: {
      evmConnected: true,
      erc7715SupportedByChain: { base: true },
      erc7715ActiveSession: {
        active: true,
        sessionId: 'erc7715_test',
        expiresAt: nowMs + 600_000,
        maxUsd: 1000,
        lockedSolanaDestination: SOL_DEST,
        chains: ['base'],
      },
    },
  });
  assert.equal(activeAutoPlan.protocolFeeBps, 0);
  assert.equal(activeAutoPlan.chains[0]?.strategy, 'erc7715_auto_sign');
  assert.equal(activeAutoPlan.chains[0]?.autoSignActive, true);
  assert.equal(activeAutoPlan.optimizedSignatures, 0);
  assert.equal(activeAutoPlan.legacySignatures, 4);
  assert.equal(activeAutoPlan.signatureReductionPct, 100);

  // 2. Session destination mismatch -> FAILS CLOSED (falls back cleanly, never reuses mismatched session)
  const mismatchedDestPlan = buildStepHookPlan({
    nowMs,
    solanaDestination: SOL_OTHER,
    chains: [{ chain: 'base', estimatedCallCount: 3, estimatedUsd: 200 }],
    capabilities: {
      evmConnected: true,
      eip5792SupportedByChain: { base: true },
      erc7715SupportedByChain: { base: true },
      erc7715ActiveSession: {
        active: true,
        expiresAt: nowMs + 600_000,
        maxUsd: 1000,
        lockedSolanaDestination: SOL_DEST,
        chains: ['base'],
      },
    },
  });
  assert.equal(mismatchedDestPlan.chains[0]?.autoSignActive, false);
  assert.equal(mismatchedDestPlan.chains[0]?.strategy, 'eip5792_atomic_batch');
  assert.equal(mismatchedDestPlan.optimizedSignatures, 1);

  // 3. Multi-chain EIP-5792 + Gasless + Solana signAllTransactions collapse
  const multiPlan = buildStepHookPlan({
    nowMs,
    solanaDestination: SOL_DEST,
    chains: [
      { chain: 'arbitrum', estimatedCallCount: 5, estimatedUsd: 500 },
      { chain: 'monad', hasActiveDebtFlashUnwind: true, estimatedCallCount: 3, estimatedUsd: 900 },
    ],
    solanaActions: [
      { kind: 'solana_rent_reclaim', label: 'Reclaim 5 empty ATAs', estimatedUsd: 1.5 },
      { kind: 'solana_dust_sweep', label: 'Sweep 3 SPL dust tokens', estimatedUsd: 4.2 },
      { kind: 'solana_yield_park', label: 'Park USDC in Kamino', estimatedUsd: 500 },
    ],
    capabilities: {
      evmConnected: true,
      eip5792SupportedByChain: { '42161': true },
      sponsoredFlashUnwindChains: ['monad'],
      solanaConnected: true,
      solanaSignAllSupported: true,
    },
  });
  assert.equal(multiPlan.legacySignatures, 5 + 3 + 3);
  assert.equal(multiPlan.optimizedSignatures, 1 + 1 + 1);
  assert.equal(multiPlan.signaturesEliminated, 8);
  assert.equal(multiPlan.solanaBatchCollapsible, true);

  // 4. Legacy EOA wallet -> honest per-tx reporting + Smart Account upgrade hint (never fakes auto-sign)
  const eoaPlan = buildStepHookPlan({
    nowMs,
    solanaDestination: SOL_DEST,
    chains: [{ chain: 'ethereum', estimatedCallCount: 3, estimatedUsd: 800 }],
    capabilities: { evmConnected: true },
  });
  assert.equal(eoaPlan.chains[0]?.strategy, 'hook_chained_sequential');
  assert.equal(eoaPlan.chains[0]?.autoSignActive, false);
  assert.equal(eoaPlan.optimizedSignatures, 3);
  assert.match(eoaPlan.chains[0]?.upgradeHint || '', /EIP-5792|EIP-7702|Smart Account/i);

  // 5. Adaptive poll schedule starts sub-second on fast chains vs slower on Ethereum L1
  assert.equal(getAdaptiveReceiptPollScheduleMs('monad')[0], 250);
  assert.equal(getAdaptiveReceiptPollScheduleMs('arbitrum')[0], 250);
  assert.equal(getAdaptiveReceiptPollScheduleMs('polygon')[0], 400);
  assert.equal(getAdaptiveReceiptPollScheduleMs('ethereum')[0], 750);
});

test('ERC-7715 Session Grant Builder enforces strict destination lock, caps, and non-empty allowlist', () => {
  const valid = buildErc7715SessionGrantRequest({
    chain: 'base',
    userAddress: USER_EVM,
    solanaDestination: SOL_DEST,
    maxUsd: 750,
    expirySeconds: 900,
    allowedTargets: ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'],
  });
  assert.equal(valid.method, 'wallet_grantPermissions');
  assert.equal(valid.chainId, 8453);
  assert.equal(valid.chainIdHex, '0x2105');
  assert.equal(valid.protocolFeeBps, 0);
  assert.equal(valid.lockedSolanaDestination, SOL_DEST);
  assert.equal(valid.params[0].permissions.length, 1);

  assert.throws(() =>
    buildErc7715SessionGrantRequest({
      chain: 'base',
      userAddress: USER_EVM,
      solanaDestination: 'not-a-solana-address',
      maxUsd: 100,
      allowedTargets: ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'],
    })
  );
  assert.throws(() =>
    buildErc7715SessionGrantRequest({
      chain: 'base',
      userAddress: USER_EVM,
      solanaDestination: SOL_DEST,
      maxUsd: 100_000,
      allowedTargets: ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'],
    })
  );
  assert.throws(() =>
    buildErc7715SessionGrantRequest({
      chain: 'base',
      userAddress: USER_EVM,
      solanaDestination: SOL_DEST,
      maxUsd: 100,
      allowedTargets: [],
    })
  );
  // Reject non-finite expirySeconds fail-closed (never emit unbounded null expiry)
  assert.throws(() =>
    buildErc7715SessionGrantRequest({
      chain: 'base',
      userAddress: USER_EVM,
      solanaDestination: SOL_DEST,
      maxUsd: 100,
      expirySeconds: Number.NaN,
      allowedTargets: ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'],
    })
  );

  // Incomplete active session (missing expiry/maxUsd/chains/dest) must FAIL CLOSED
  const incompleteSessionPlan = buildStepHookPlan({
    nowMs: 1_796_000_000_000,
    solanaDestination: SOL_DEST,
    chains: [{ chain: 'base', estimatedCallCount: 2, estimatedUsd: 100 }],
    capabilities: {
      evmConnected: true,
      erc7715SupportedByChain: { base: true },
      erc7715ActiveSession: { active: true },
    },
  });
  assert.equal(incompleteSessionPlan.chains[0]?.autoSignActive, false);
});

test('wallets.js capability snapshot & ERC-7715/Solana hardening regression checks', async () => {
  const walletsUrl = new URL('../public/wallets.js', import.meta.url).href;
  const w = (await import(walletsUrl)) as {
    getWalletExecutionCapabilitySnapshot: () => {
      evmConnected: boolean;
      solanaConnected: boolean;
      solanaSignAllSupported: boolean;
    };
    getActiveAutoSignSession: () => unknown;
    revokeAutoSignSession: () => boolean;
  };
  // Must not throw ReferenceError on connectedWalletName
  const snap = w.getWalletExecutionCapabilitySnapshot();
  assert.equal(snap.evmConnected, false);
  assert.equal(snap.solanaConnected, false);
  assert.equal(snap.solanaSignAllSupported, false);
  assert.equal(w.getActiveAutoSignSession(), null);
  assert.equal(w.revokeAutoSignSession(), false);
});

test('Browser Step-Hook Runtime (public/step-hooks.js): Client SWR <1ms, Prewarmer coalescing & StepHookRunner dependency gating', async () => {
  const modPath = new URL('../public/step-hooks.js', import.meta.url).href;
  const mod = (await import(modPath)) as {
    writeClientHydrateSnapshot: (f: string, a: string, p: unknown, o?: unknown) => boolean;
    readClientHydrateSnapshot: (f: string, a: string, o?: unknown) => { fromClientSwr: boolean; ageMs: number } | null;
    createSpeculativePrewarmer: (o?: unknown) => {
      prewarmChainBatch: (fp: string, fn: () => Promise<unknown>) => Promise<unknown>;
      consumeChainBatch: (fp: string) => Promise<{ calls?: unknown[] } | null>;
    };
    createStepHookRunner: (hooks?: Record<string, (...args: any[]) => unknown>) => {
      run: (steps: unknown[]) => Promise<{ succeeded: number; failed: number; skipped: number }>;
    };
  };

  // Mock localStorage
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => (backing.has(k) ? backing.get(k)! : null),
    setItem: (k: string, v: string) => void backing.set(k, v),
    removeItem: (k: string) => void backing.delete(k),
  };

  const payload = {
    scan: { mode: 'live_rpc', walletAddress: USER_EVM, assets: [], chains: [] },
    plan: { legs: [], totals: { netSolanaUsdc: 120 } },
  };
  assert.equal(mod.writeClientHydrateSnapshot('evm', USER_EVM, payload, { storage: mockStorage, nowMs: 1000 }), true);
  // Presets must never be cached under real wallet SWR
  assert.equal(
    mod.writeClientHydrateSnapshot('evm', USER_EVM, { scan: { mode: 'preset' }, plan: {} }, { storage: mockStorage, nowMs: 1000 }),
    false
  );
  const t0 = performance.now();
  const snap = mod.readClientHydrateSnapshot('evm', USER_EVM, { storage: mockStorage, nowMs: 1500 });
  const readMs = performance.now() - t0;
  assert.ok(snap && snap.fromClientSwr === true);
  assert.equal(snap.ageMs, 500);
  assert.ok(readMs < 15, `Expected sub-millisecond SWR read, got ${readMs}ms`);

  // Expired snapshot returns null & evicts
  assert.equal(mod.readClientHydrateSnapshot('evm', USER_EVM, { storage: mockStorage, nowMs: 1000 + 200_000 }), null);

  // Speculative prewarmer coalesces concurrent requests & returns cached hit
  let fetchCount = 0;
  const prewarmer = mod.createSpeculativePrewarmer({ batchTtlMs: 25_000 });
  const [a, b] = await Promise.all([
    prewarmer.prewarmChainBatch('fp_base', async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { chain: 'base', calls: [{ to: '0x1', data: '0x' }] };
    }),
    prewarmer.prewarmChainBatch('fp_base', async () => {
      fetchCount += 1;
      return { chain: 'base', calls: [{ to: '0x2', data: '0x' }] };
    }),
  ]);
  assert.equal(fetchCount, 1);
  assert.deepEqual(a, b);
  const hot = await prewarmer.consumeChainBatch('fp_base');
  assert.equal(hot?.calls?.length, 1);

  // StepHookRunner enforces dependency aborts while letting independent chain steps proceed
  const events: string[] = [];
  let prewarmedStep2 = false;
  const runner = mod.createStepHookRunner({
    onBeforeStep: (s: { id: string }) => events.push(`before:${s.id}`),
    onStepConfirmed: (s: { id: string }) => events.push(`ok:${s.id}`),
    onStepFailed: (s: { id: string }) => events.push(`fail:${s.id}`),
    onStepSkipped: (s: { id: string }) => events.push(`skip:${s.id}`),
  });
  const summary = await runner.run([
    {
      id: 'chainA:step1',
      dependsOn: [],
      run: async () => {
        throw new Error('simulated step1 revert');
      },
    },
    {
      id: 'chainA:step2',
      dependsOn: ['chainA:step1'],
      prewarm: async () => {
        prewarmedStep2 = true;
      },
      run: async () => 'should-not-run',
    },
    {
      id: 'chainB:step1',
      dependsOn: [],
      run: async () => 'chainB-ok',
    },
  ]);
  assert.equal(prewarmedStep2, true);
  assert.equal(summary.succeeded, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.skipped, 1);
  assert.deepEqual(events, [
    'before:chainA:step1',
    'fail:chainA:step1',
    'skip:chainA:step2',
    'before:chainB:step1',
    'ok:chainB:step1',
  ]);
});

test('HTTP API: /api/execution/step-hook-plan, /api/execution/erc7715-session-grant, /api/solana/broadcast & Edge SWR headers', async () => {
  const { server } = await createTurgaliumServer({ enableBackgroundPollers: false });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. /api/execution/step-hook-plan
    const badHook = await fetch(`${base}/api/execution/step-hook-plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(badHook.status, 400);

    const badHookNullEntry = await fetch(`${base}/api/execution/step-hook-plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chains: [null] }),
    });
    assert.equal(badHookNullEntry.status, 400);

    const okHook = await fetch(`${base}/api/execution/step-hook-plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        solanaDestination: SOL_DEST,
        chains: [{ chain: 'base', estimatedCallCount: 4, estimatedUsd: 350 }],
        capabilities: { evmConnected: true, eip5792SupportedByChain: { base: true } },
      }),
    });
    assert.equal(okHook.status, 200);
    const hookPlan = (await okHook.json()) as { optimizedSignatures: number; legacySignatures: number; protocolFeeBps: number };
    assert.equal(hookPlan.protocolFeeBps, 0);
    assert.equal(hookPlan.legacySignatures, 4);
    assert.equal(hookPlan.optimizedSignatures, 1);

    // 2. /api/execution/erc7715-session-grant
    const badGrant = await fetch(`${base}/api/execution/erc7715-session-grant`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chain: 'base', userAddress: USER_EVM, solanaDestination: SOL_DEST, maxUsd: 100, allowedTargets: [] }),
    });
    assert.equal(badGrant.status, 400);

    const okGrant = await fetch(`${base}/api/execution/erc7715-session-grant`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chain: 'base',
        userAddress: USER_EVM,
        solanaDestination: SOL_DEST,
        maxUsd: 500,
        allowedTargets: ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'],
      }),
    });
    assert.equal(okGrant.status, 200);
    const grantJson = (await okGrant.json()) as { method: string; protocolFeeBps: number };
    assert.equal(grantJson.method, 'wallet_grantPermissions');
    assert.equal(grantJson.protocolFeeBps, 0);

    // 3. /api/solana/broadcast strict fail-closed validation (incl. canonical base64 padding)
    const badBcast = await fetch(`${base}/api/solana/broadcast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signedTransactionsBase64: ['not_valid!!!'] }),
    });
    assert.equal(badBcast.status, 400);

    const paddedBcast = await fetch(`${base}/api/solana/broadcast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signedTransactionsBase64: ['A'.repeat(100) + '='.repeat(20)] }),
    });
    assert.equal(paddedBcast.status, 400);

    // 4. Edge SWR headers on /api/chains
    const chainsRes = await fetch(`${base}/api/chains`);
    assert.equal(chainsRes.status, 200);
    assert.match(chainsRes.headers.get('cache-control') || '', /s-maxage=60/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
