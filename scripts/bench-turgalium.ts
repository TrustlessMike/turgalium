import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';

import {
  decodeMulticall3Aggregate3,
  encodeMulticall3Aggregate3,
  formatUnits,
  resetRpcCircuitBreaker,
  scanSingleEvmChain,
} from '../src/scanner/rpc.js';
import {
  crc16Xmodem,
  decodeBase58Check,
  decodeBech32Strict,
  detectAddress,
  encodeBase58Check,
  toChecksumEvmAddress,
} from '../src/scanner/address.js';
import {
  applyTwoLevelRoiToReport,
  evaluateChainBatchRoi,
} from '../src/scanner/roi.js';
import {
  clearPriceCache,
  fetchLiveUsdPricesWithStatus,
} from '../src/scanner/prices.js';
import { BoundedTtlCache, StaleWhileRevalidateCache } from '../src/server/cache.js';
import { SlidingWindowRateLimiter } from '../src/server/rate-limit.js';
import {
  computeTierScaledSlippageBps,
  runLiveParallelRouteAuction,
  validateQuoteTransactions,
  type AuctionProviderQuote,
} from '../src/execution/route-auction.js';
import { selectBestGasRefuelQuote } from '../src/execution/gas-refuel.js';
import { prepareBatchExecutions } from '../src/execution/prepare-batch.js';
import {
  prepareChainBatchExecution,
  type PreparedExecution,
} from '../src/execution/tx-builder.js';
import {
  buildPreSignSimulationProof,
  clearProofStoresForTest,
} from '../src/execution/proof.js';
import { evaluatePreservationPlan } from '../src/execution/preservation-optimizer.js';
import { CHAIN_LIST, EVM_CHAINS } from '../src/scanner/chains.js';
import type { EvmChainId, ScannedAsset, ScanReport, TokenDescriptor } from '../src/scanner/types.js';
import type { DefiPreflightResult } from '../src/defi/preflight.js';
import { createTurgaliumServer } from '../src/server/app.js';

interface BenchmarkEntry {
  name: string;
  category: string;
  iterations: number;
  totalMs: number;
  meanMs: number;
  medianMs: number;
  p95Ms: number;
  opsPerSec: number;
  unit: string;
  meta?: Record<string, number | string>;
}

interface BenchmarkSnapshot {
  version: 1;
  recordedAt: string;
  gitSha: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCount: number;
  benchmarks: Record<string, BenchmarkEntry>;
}

function r(n: number, digits = 3): number {
  return Number(n.toFixed(digits));
}

function stats(samplesMs: number[], opsPerSample = 1): Omit<BenchmarkEntry, 'name' | 'category' | 'unit' | 'meta'> {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const totalMs = samplesMs.reduce((s, x) => s + x, 0);
  const meanMs = totalMs / samplesMs.length;
  const medianMs = sorted[Math.floor(sorted.length / 2)];
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const opsPerSec = totalMs > 0 ? (samplesMs.length * opsPerSample * 1000) / totalMs : 0;
  return {
    iterations: samplesMs.length,
    totalMs: r(totalMs),
    meanMs: r(meanMs, 4),
    medianMs: r(medianMs, 4),
    p95Ms: r(p95Ms, 4),
    opsPerSec: r(opsPerSec, 1),
  };
}

function benchSync(
  name: string,
  category: string,
  unit: string,
  warmup: number,
  iterations: number,
  fn: () => void,
  opsPerSample = 1
): BenchmarkEntry {
  for (let i = 0; i < warmup; i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return { name, category, unit, ...stats(samples, opsPerSample) };
}

async function benchAsync(
  name: string,
  category: string,
  unit: string,
  warmup: number,
  iterations: number,
  fn: () => Promise<void>,
  opsPerSample = 1
): Promise<BenchmarkEntry> {
  for (let i = 0; i < warmup; i++) await fn();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  return { name, category, unit, ...stats(samples, opsPerSample) };
}

function pad64(hex: string): string {
  return hex.replace(/^0x/i, '').toLowerCase().padStart(64, '0');
}

function buildMulticall3Return(items: Array<{ success: boolean; returnData: string }>): string {
  const n = items.length;
  const header = pad64('20') + pad64(n.toString(16));
  const els = items.map((item) => {
    const clean = item.returnData.replace(/^0x/i, '').toLowerCase();
    const byteLen = clean.length / 2;
    const padded = clean.padEnd(Math.ceil(clean.length / 64) * 64, '0');
    return pad64(item.success ? '1' : '0') + pad64('40') + pad64(byteLen.toString(16)) + padded;
  });
  const offsets: string[] = [];
  let runningBytes = n * 32;
  for (const el of els) {
    offsets.push(pad64(runningBytes.toString(16)));
    runningBytes += el.length / 2;
  }
  return '0x' + header + offsets.join('') + els.join('');
}

function makeScannedAsset(idx: number, chain: EvmChainId, overrides: Partial<ScannedAsset> = {}): ScannedAsset {
  const grossUsd = overrides.grossUsd ?? (idx % 3 === 0 ? 18.5 : idx % 3 === 1 ? 1.4 : 0.12);
  const addrHex = (idx + 0x1000).toString(16).padStart(40, 'a');
  return {
    id: `${chain}_tok${idx}_${idx}`,
    chain,
    chainName: EVM_CHAINS[chain].name,
    family: 'evm',
    address: `0x${addrHex}`,
    symbol: `TOK${idx}`,
    name: `Token ${idx}`,
    decimals: 18,
    kind: 'erc20',
    rawBalance: '1000000000000000000',
    uiBalance: 1,
    priceUsd: grossUsd,
    grossUsd,
    liquidityUsd: overrides.liquidityUsd ?? 250_000,
    estimatedGasUsd: overrides.estimatedGasUsd ?? 0.35,
    batchedGasUsd: overrides.batchedGasUsd ?? 0.22,
    estimatedSlippageUsd: overrides.estimatedSlippageUsd ?? 0.02,
    netUsdcSingle: grossUsd - 0.37,
    netUsdcBatched: grossUsd - 0.24,
    action: 'SELL_AND_BRIDGE',
    actionReason: 'Swap & bridge',
    selectedByDefault: true,
    honeypotSafe: true,
    ...overrides,
  };
}

function buildSyntheticReport(chainsCount: number, assetsPerChain: number): ScanReport {
  const chains: EvmChainId[] = ['ethereum', 'base', 'arbitrum', 'optimism', 'polygon', 'avalanche'].slice(
    0,
    chainsCount
  ) as EvmChainId[];
  const assets: ScannedAsset[] = [];
  const wallets = [
    '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
    '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
  ];
  let idCounter = 0;
  for (const chain of chains) {
    for (let i = 0; i < assetsPerChain; i++) {
      const mode = i % 4;
      const grossUsd = mode === 0 ? 42.5 : mode === 1 ? 0.65 : mode === 2 ? 0.48 : 0.08;
      assets.push(
        makeScannedAsset(idCounter++, chain, {
          grossUsd,
          estimatedGasUsd: chain === 'ethereum' ? 1.8 : 0.24,
          batchedGasUsd: chain === 'ethereum' ? 0.95 : 0.16,
          liquidityUsd: mode === 3 ? 80 : 120_000,
          sourceWallet: wallets[i % 2],
          sourceWalletLabel: i % 2 === 0 ? 'Main' : 'Alt',
        })
      );
    }
  }
  return {
    scanId: 'bench_scan_1',
    mode: 'preset',
    walletAddress: wallets[0],
    scannedAt: new Date().toISOString(),
    scanDurationMs: 10,
    chainsScanned: chains.length,
    chains: chains.map((c) => ({
      chain: c,
      chainName: EVM_CHAINS[c].name,
      chainId: EVM_CHAINS[c].chainId,
      cctpDomain: EVM_CHAINS[c].cctpDomain,
      rpcStatus: 'live',
      blockNumber: 20_000_000,
      gasPriceGwei: c === 'ethereum' ? 12 : 0.05,
      nativeBalance: 0.5,
      nativeSymbol: EVM_CHAINS[c].nativeSymbol,
      nativePriceUsd: 2000,
      assetCount: assetsPerChain,
      defiCount: 0,
      liquidCount: assetsPerChain,
      burnCount: 0,
      skippedCount: 0,
      grossUsd: 500,
      netUsdcBridged: 480,
      totalGasUsd: 2,
      gasSavedByBatchUsd: 1,
      cctpAttestationSec: 15,
      needsGasSponsorship: false,
    })),
    assets,
    totals: {
      grossUsd: 3000,
      defiGrossUsd: 0,
      liquidGrossUsd: 3000,
      protocolFeeBps: 0,
      protocolFeeUsd: 0,
      singleTxGasUsd: 12,
      batchedGasUsd: 6,
      gasSavedUsd: 6,
      estimatedSlippageUsd: 10,
      netSolanaUsdc: 2984,
      solEquivalent: 42.6,
      solPriceUsd: 70,
      defiPositionCount: 0,
      liquidDustCount: assets.length,
      burnCandidateCount: 0,
      honeypotSkippedCount: 0,
      gasNegativeCount: 0,
    },
    warnings: [],
  };
}

async function withMockedFetch<T>(
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
  fn: () => Promise<T>
): Promise<T> {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const benchmarks: Record<string, BenchmarkEntry> = {};

  // -------------------------------------------------------------------
  // 1. Multicall3 ABI encode / decode + formatUnits
  // -------------------------------------------------------------------
  const wallet = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
  const balCallData = '0x70a08231' + pad64(wallet);
  const mc100Calls = Array.from({ length: 100 }, (_, i) => ({
    target: '0x' + (i + 0x10000).toString(16).padStart(40, '0'),
    allowFailure: true,
    callData: balCallData,
  }));
  const mc100ReturnHex = buildMulticall3Return(
    Array.from({ length: 100 }, (_, i) => ({
      success: i % 10 !== 0,
      returnData: '0x' + pad64((BigInt(i + 1) * 1_000_000_000_000_000_000n).toString(16)),
    }))
  );

  // Sanity check
  const sanityEnc = encodeMulticall3Aggregate3(mc100Calls);
  const sanityDec = decodeMulticall3Aggregate3(mc100ReturnHex);
  if (!sanityEnc.startsWith('0x82ad56cb') || sanityDec.length !== 100) {
    throw new Error('Multicall3 sanity check failed');
  }

  benchmarks.multicall3_encode_100 = benchSync(
    'multicall3_encode_100',
    'abi',
    '100-call encode',
    25,
    300,
    () => {
      const out = encodeMulticall3Aggregate3(mc100Calls);
      if (out.length < 1000) throw new Error('bad encode');
    }
  );

  benchmarks.multicall3_decode_100 = benchSync(
    'multicall3_decode_100',
    'abi',
    '100-call decode',
    25,
    300,
    () => {
      const out = decodeMulticall3Aggregate3(mc100ReturnHex);
      if (out.length !== 100) throw new Error('bad decode');
    }
  );

  const rawBalances: Array<[bigint, number]> = Array.from({ length: 1000 }, (_, i) => [
    BigInt(i + 1) * (i % 3 === 0 ? 1_234_567_890_123_456n : i % 3 === 1 ? 1_234_567n : 98_765_432n),
    i % 3 === 0 ? 18 : i % 3 === 1 ? 6 : 8,
  ]);
  benchmarks.format_units_10k = benchSync(
    'format_units_10k',
    'abi',
    '10k formatUnits',
    5,
    30,
    () => {
      let sum = 0;
      for (let rIdx = 0; rIdx < 10; rIdx++) {
        for (let i = 0; i < rawBalances.length; i++) {
          sum += formatUnits(rawBalances[i][0], rawBalances[i][1]);
        }
      }
      if (sum <= 0) throw new Error('bad sum');
    },
    10_000
  );

  // -------------------------------------------------------------------
  // 2. Address classification & crypto checksums (diverse uncached inputs)
  // -------------------------------------------------------------------
  const distinctEvmAddrs = Array.from({ length: 200 }, (_, i) => {
    const h = crypto.createHash('sha256').update(`evm-${i}`).digest('hex').slice(0, 40);
    return `0x${h}`;
  });
  const distinctBase58Payloads = Array.from({ length: 200 }, (_, i) => {
    const buf = new Uint8Array(21);
    buf[0] = i % 2 === 0 ? 0x00 : 0x41;
    const h = crypto.createHash('sha256').update(`b58-${i}`).digest();
    buf.set(h.subarray(0, 20), 1);
    return buf;
  });
  const distinctBase58Addrs = distinctBase58Payloads.map((p) => encodeBase58Check(p));

  const mixedAddrs = [
    '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', // EVM EIP-55
    '0x71c7656ec7ab88b098defb751b7401b5f6d8976f', // EVM lowercase
    'vitalik.eth', // ENS
    'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', // BTC Bech32
    'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297', // BTC Bech32m Taproot
    '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', // BTC P2PKH
    'cosmos1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5lzv7xu', // Cosmos
    distinctBase58Addrs[1], // Tron T...
    'EQDtFpEwcFAEcRe5mLVh2N6C0x-_hJEM7W61_JLnSF74p4q2', // TON friendly base64url
    '0:ed1691307050047117b998b561d8de82d31fbf84910ced6eb5fc92e7485ef8a7', // TON raw
    '0x' + 'ab'.repeat(32), // Move 64-hex
  ];

  // Verify all mixedAddrs detect cleanly
  for (const a of mixedAddrs) {
    if (!detectAddress(a)) throw new Error(`Failed to detect valid fixture address: ${a}`);
  }

  benchmarks.address_detect_mixed = benchSync(
    'address_detect_mixed',
    'address',
    '1,100 detectAddress calls',
    3,
    20,
    () => {
      let ok = 0;
      for (let rIdx = 0; rIdx < 100; rIdx++) {
        for (let i = 0; i < mixedAddrs.length; i++) {
          if (detectAddress(mixedAddrs[i])) ok++;
        }
      }
      if (ok !== 1100) throw new Error('detect mismatch');
    },
    1100
  );

  benchmarks.address_eip55_checksum = benchSync(
    'address_eip55_checksum',
    'address',
    '200 distinct EIP-55 checksums',
    5,
    40,
    () => {
      for (let i = 0; i < distinctEvmAddrs.length; i++) {
        const out = toChecksumEvmAddress(distinctEvmAddrs[i]);
        if (out.length !== 42) throw new Error('bad eip55');
      }
    },
    200
  );

  benchmarks.address_base58check_roundtrip = benchSync(
    'address_base58check_roundtrip',
    'address',
    '200 encode+decode Base58Check',
    3,
    25,
    () => {
      for (let i = 0; i < distinctBase58Payloads.length; i++) {
        const enc = encodeBase58Check(distinctBase58Payloads[i]);
        const dec = decodeBase58Check(enc);
        if (!dec || dec.version !== distinctBase58Payloads[i][0]) throw new Error('bad b58');
      }
    },
    200
  );

  const bech32Samples = [
    'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297',
    'cosmos1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5lzv7xu',
  ];
  benchmarks.address_bech32_decode = benchSync(
    'address_bech32_decode',
    'address',
    '600 decodeBech32Strict',
    5,
    40,
    () => {
      for (let rIdx = 0; rIdx < 200; rIdx++) {
        for (let i = 0; i < bech32Samples.length; i++) {
          if (!decodeBech32Strict(bech32Samples[i])) throw new Error('bad bech32');
        }
      }
    },
    600
  );

  const tonPayload = new Uint8Array(34);
  for (let i = 0; i < 34; i++) tonPayload[i] = (i * 17 + 3) & 0xff;
  benchmarks.address_crc16_xmodem = benchSync(
    'address_crc16_xmodem',
    'address',
    '10k crc16Xmodem (34B)',
    5,
    40,
    () => {
      let acc = 0;
      for (let i = 0; i < 10_000; i++) {
        acc ^= crc16Xmodem(tonPayload);
      }
      if (acc === -1) throw new Error('impossible');
    },
    10_000
  );

  // -------------------------------------------------------------------
  // 3. ROI Engine (Level 1 + Level 2 greedy batch + full report)
  // -------------------------------------------------------------------
  const dustChainAssets: ScannedAsset[] = Array.from({ length: 60 }, (_, i) => {
    // 10 worth_it, 40 low_efficiency (which trigger the greedy loop!), 10 negative_roi
    const grossUsd = i < 10 ? 25 + i : i < 50 ? 0.42 + (i % 7) * 0.03 : 0.05;
    return makeScannedAsset(i, 'base', {
      grossUsd,
      estimatedGasUsd: 0.25,
      batchedGasUsd: 0.18,
      liquidityUsd: 100_000,
    });
  });

  benchmarks.roi_chain_batch_60_dust = benchSync(
    'roi_chain_batch_60_dust',
    'roi',
    '60-asset chain batch ROI',
    10,
    100,
    () => {
      const res = evaluateChainBatchRoi({
        chain: 'base',
        assets: dustChainAssets,
        hasSolanaUsdcAta: false,
        solPriceUsd: 70,
      });
      if (res.includedAssetIds.length < 10) throw new Error('unexpected roi result');
    }
  );

  benchmarks.roi_report_120_assets = benchSync(
    'roi_report_120_assets',
    'roi',
    '120-asset 6-chain report ROI',
    5,
    50,
    () => {
      const report = buildSyntheticReport(6, 20);
      const out = applyTwoLevelRoiToReport(report, { hasSolanaUsdcAta: false });
      if (out.chains.length !== 6) throw new Error('unexpected report');
    }
  );

  // -------------------------------------------------------------------
  // 4. Server Cache (BoundedTtlCache) & Rate Limiter
  // -------------------------------------------------------------------
  benchmarks.cache_bounded_ttl_5k = benchSync(
    'cache_bounded_ttl_5k',
    'server',
    '5k set+get @ maxEntries=1000',
    3,
    20,
    () => {
      let t = 1_000_000;
      const cache = new BoundedTtlCache<string, number>({
        maxEntries: 1000,
        ttlMs: 5_000,
        nowMs: () => t,
      });
      let hits = 0;
      for (let i = 0; i < 5000; i++) {
        t += 2;
        cache.set(`k_${i}`, i);
        if (i >= 10 && cache.get(`k_${i - 10}`) !== undefined) hits++;
      }
      if (hits < 4000 || cache.size > 1000) throw new Error(`bad cache stats: ${hits}, ${cache.size}`);
    },
    5000
  );

  benchmarks.rate_limiter_20k = benchSync(
    'rate_limiter_20k',
    'server',
    '20k sliding-window consume ops',
    3,
    20,
    () => {
      let t = 1_000_000;
      const limiter = new SlidingWindowRateLimiter({
        enabled: true,
        maxRequests: 240,
        windowMs: 60_000,
        maxKeys: 10_000,
        nowMs: () => t,
      });
      let allowed = 0;
      for (let i = 0; i < 20_000; i++) {
        t += 15;
        const d = limiter.consume(`ip:10.0.0.${i % 25}`);
        if (d.allowed) allowed++;
      }
      if (allowed < 10_000) throw new Error('unexpected rate limiter result');
    },
    20_000
  );

  // -------------------------------------------------------------------
  // 5. RPC Scan & Failover Fan-Out
  // -------------------------------------------------------------------
  const sampleTokens50: TokenDescriptor[] = Array.from({ length: 50 }, (_, i) => ({
    chain: 'ethereum',
    address: '0x' + (i + 0x2000).toString(16).padStart(40, '0'),
    symbol: `T${i}`,
    name: `Token ${i}`,
    decimals: 18,
    kind: 'erc20',
  }));
  const mc50ReturnHex = buildMulticall3Return(
    sampleTokens50.map((_, i) => ({
      success: true,
      returnData: '0x' + pad64((i % 5 === 0 ? 5_000_000_000_000_000_000n : 0n).toString(16)),
    }))
  );
  const tenChains = CHAIN_LIST.slice(0, 10).map((c, idx) => ({
    ...c,
    rpcUrl: `https://rpc-primary-${idx}.bench.local`,
    rpcUrls: [`https://rpc-primary-${idx}.bench.local`, `https://rpc-backup-${idx}.bench.local`],
  }));

  benchmarks.rpc_scan_10chains_healthy = await benchAsync(
    'rpc_scan_10chains_healthy',
    'rpc',
    '10-chain parallel scan (50 tokens/chain)',
    2,
    10,
    async () => {
      resetRpcCircuitBreaker();
      await withMockedFetch(
        async (_url, init) => {
          const reqs = JSON.parse(String(init?.body ?? '[]')) as Array<{ id: number; method: string }>;
          return new Response(
            JSON.stringify(
              reqs.map((req) => {
                if (req.method === 'eth_blockNumber') return { jsonrpc: '2.0', id: req.id, result: '0x1400000' };
                if (req.method === 'eth_gasPrice') return { jsonrpc: '2.0', id: req.id, result: '0x3b9aca00' };
                if (req.method === 'eth_getBalance') return { jsonrpc: '2.0', id: req.id, result: '0xde0b6b3a7640000' };
                return { jsonrpc: '2.0', id: req.id, result: mc50ReturnHex };
              })
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
        async () => {
          const outs = await Promise.all(
            tenChains.map((c) => scanSingleEvmChain(c, wallet, sampleTokens50))
          );
          if (outs.some((o) => !o.ok || o.tokenBalances.size !== 10)) {
            throw new Error('RPC healthy scan mismatch');
          }
        }
      );
    }
  );

  // Degraded primary RPC (primary takes 900ms on first 2 chains, backup takes 15ms)
  benchmarks.rpc_scan_10chains_degraded_primary = await benchAsync(
    'rpc_scan_10chains_degraded_primary',
    'rpc',
    '10-chain scan w/ 900ms slow primary + 15ms backup',
    1,
    3,
    async () => {
      resetRpcCircuitBreaker();
      await withMockedFetch(
        async (url, init) => {
          const isPrimarySlow = url.includes('rpc-primary-0') || url.includes('rpc-primary-1');
          const delayMs = isPrimarySlow ? 900 : 15;
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, delayMs);
            init?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                reject(new DOMException('Aborted', 'AbortError'));
              },
              { once: true }
            );
          });
          const reqs = JSON.parse(String(init?.body ?? '[]')) as Array<{ id: number; method: string }>;
          return new Response(
            JSON.stringify(
              reqs.map((req) => {
                if (req.method === 'eth_blockNumber') return { jsonrpc: '2.0', id: req.id, result: '0x1400000' };
                if (req.method === 'eth_gasPrice') return { jsonrpc: '2.0', id: req.id, result: '0x3b9aca00' };
                if (req.method === 'eth_getBalance') return { jsonrpc: '2.0', id: req.id, result: '0xde0b6b3a7640000' };
                return { jsonrpc: '2.0', id: req.id, result: mc50ReturnHex };
              })
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
        async () => {
          const outs = await Promise.all(
            tenChains.map((c) => scanSingleEvmChain(c, wallet, sampleTokens50))
          );
          if (outs.some((o) => !o.ok)) throw new Error('RPC degraded scan failed');
        }
      );
    }
  );

  // -------------------------------------------------------------------
  // 6. Price Fetcher (Cold 100-key batch & Warm Cache)
  // -------------------------------------------------------------------
  const priceKeys100 = Array.from(
    { length: 100 },
    (_, i) => `ethereum:0x${(i + 0x5000).toString(16).padStart(40, '0')}`
  );
  let coldPriceChunks = 0;
  benchmarks.prices_100keys_cold = await benchAsync(
    'prices_100keys_cold',
    'prices',
    '100-key cold DeFiLlama fetch (15ms/req)',
    1,
    5,
    async () => {
      clearPriceCache();
      coldPriceChunks = 0;
      await withMockedFetch(
        async (url) => {
          coldPriceChunks++;
          await new Promise((r) => setTimeout(r, 15));
          const part = decodeURIComponent(url.split('/prices/current/')[1] || '');
          const coins: Record<string, { price: number }> = {};
          for (const k of part.split(',')) {
            if (k) coins[k] = { price: 12.34 };
          }
          return new Response(JSON.stringify({ coins }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
        async () => {
          const res = await fetchLiveUsdPricesWithStatus(priceKeys100);
          if (res.prices.size !== 100) throw new Error('price count mismatch');
        }
      );
    }
  );
  benchmarks.prices_100keys_cold.meta = { httpRequestsPerCall: coldPriceChunks };

  // Warm cache throughput
  benchmarks.prices_100keys_warm = await benchAsync(
    'prices_100keys_warm',
    'prices',
    '100-key warm cache lookup x 50',
    2,
    20,
    async () => {
      for (let i = 0; i < 50; i++) {
        const res = await fetchLiveUsdPricesWithStatus(priceKeys100);
        if (res.prices.size !== 100) throw new Error('warm price miss');
      }
    },
    50
  );

  // -------------------------------------------------------------------
  // 7. Route Auction & Gas Refuel Auction
  // -------------------------------------------------------------------
  const auctionAsset = makeScannedAsset(1, 'base', {
    address: '0x4200000000000000000000000000000000000006',
    symbol: 'WETH',
    grossUsd: 500,
    liquidityUsd: 10_000_000,
  });
  const solDest = 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH';
  const makeQuote = (provider: AuctionProviderQuote['provider'], outUsd: number, eta: number): AuctionProviderQuote => ({
    provider,
    estimatedOutput: `${outUsd} USDC`,
    estimatedSeconds: eta,
    quotedOutUsd: outUsd,
    estimatedGasUsd: 0.04,
    transactions: [
      {
        stepId: `bridge_${provider}`,
        label: `Bridge via ${provider}`,
        description: 'Bridge',
        chain: 'base',
        chainId: 8453,
        chainName: 'Base',
        explorerUrl: 'https://basescan.org',
        from: wallet,
        to: '0xa5f565650890fba1824ee0f21ebbbf660a179934',
        data: '0x123456780000000000000000000000000000000000000000000000000000000000000001',
        value: '0x0',
      },
    ],
    notes: [],
  });

  benchmarks.route_auction_4providers_sim = await benchAsync(
    'route_auction_4providers_sim',
    'auction',
    '4-provider auction + 35ms sim/candidate',
    1,
    5,
    async () => {
      const res = await runLiveParallelRouteAuction({
        asset: auctionAsset,
        userAddress: wallet,
        solanaDestination: solDest,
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
        providers: {
          relay: async () => {
            await new Promise((r) => setTimeout(r, 15));
            return makeQuote('relay', 498.8, 3);
          },
          mayan_swift: async () => {
            await new Promise((r) => setTimeout(r, 20));
            return makeQuote('mayan_swift', 499.1, 8);
          },
          debridge_dln: async () => {
            await new Promise((r) => setTimeout(r, 18));
            return makeQuote('debridge_dln', 498.5, 10);
          },
          lifi: async () => {
            await new Promise((r) => setTimeout(r, 22));
            return makeQuote('lifi', 498.2, 12);
          },
        },
        simulateTxFn: async () => {
          await new Promise((r) => setTimeout(r, 35));
          return { ok: true };
        },
      });
      if (res.winner.provider !== 'mayan_swift') throw new Error('unexpected winner');
    }
  );

  const sampleTxs = makeQuote('relay', 499, 3).transactions;
  benchmarks.route_auction_validation_hot = benchSync(
    'route_auction_validation_hot',
    'auction',
    '5k validateQuoteTransactions + slippage',
    5,
    30,
    () => {
      for (let i = 0; i < 5000; i++) {
        const v = validateQuoteTransactions({
          transactions: sampleTxs,
          asset: auctionAsset,
          chain: 'base',
          userAddress: wallet,
        });
        const s = computeTierScaledSlippageBps({
          tradeUsd: 500 + (i % 1000),
          liquidityUsd: 5_000_000,
          symbol: 'WETH',
        });
        if (!v.valid || s.slippageBps <= 0) throw new Error('validation failed');
      }
    },
    5000
  );

  // Gas Refuel Auction
  benchmarks.gas_refuel_auction_8candidates = await benchAsync(
    'gas_refuel_auction_8candidates',
    'auction',
    '8-candidate parallel Gas Unifier auction',
    1,
    10,
    async () => {
      const res = await selectBestGasRefuelQuote({
        toChain: 'monad',
        recipientAddress: wallet,
        amountUsd: 1.0,
        nativePrices: {
          'coingecko:ethereum': 2000,
          'coingecko:solana': 150,
          'coingecko:polygon-ecosystem-token': 0.5,
          'coingecko:binancecoin': 600,
          'coingecko:avalanche-2': 25,
          'coingecko:monad': 0.5,
        },
        candidates: [
          { fromChain: 'base', userAddress: wallet, balanceUsd: 45 },
          { fromChain: 'arbitrum', userAddress: wallet, balanceUsd: 30 },
          { fromChain: 'optimism', userAddress: wallet, balanceUsd: 15 },
          { fromChain: 'polygon', userAddress: wallet, balanceUsd: 12 },
          { fromChain: 'bnb', userAddress: wallet, balanceUsd: 20 },
          { fromChain: 'avalanche', userAddress: wallet, balanceUsd: 18 },
          { fromChain: 'ethereum', userAddress: wallet, balanceUsd: 250 },
          { fromChain: 'solana', userAddress: solDest, balanceUsd: 80 },
        ],
        quoteFn: async (req) => {
          await new Promise((r) => setTimeout(r, 15));
          return {
            provider: 'relay',
            fromChain: req.fromChain,
            fromChainId: 8453,
            fromChainName: String(req.fromChain),
            fromNativeSymbol: 'ETH',
            toChain: req.toChain,
            toChainId: 143,
            toChainName: 'Monad',
            toNativeSymbol: 'MON',
            recipientAddress: wallet,
            amountInWei: '500000000000000',
            amountInUi: 0.0005,
            amountInUsd: 1.0,
            estimatedOutFormatted: '1.9 MON',
            estimatedOutUsd: 0.96,
            originGasUsd: req.fromChain === 'ethereum' ? 1.5 : 0.01,
            bridgeFeeUsd: 0.04,
            totalCostUsd: req.fromChain === 'ethereum' ? 1.54 : 0.05,
            estimatedSeconds: 3,
          };
        },
      });
      if (!res.winner) throw new Error('no gas refuel winner');
    }
  );

  // -------------------------------------------------------------------
  // 8. Prepare Batch Execution (12 assets, 4 DeFi positions)
  // -------------------------------------------------------------------
  const batchAssets12: ScannedAsset[] = Array.from({ length: 12 }, (_, i) =>
    makeScannedAsset(i, (['base', 'arbitrum', 'optimism', 'polygon'][i % 4]) as EvmChainId, {
      kind: i < 4 ? 'defi_position' : 'erc20',
      action: i < 4 ? 'WITHDRAW_AND_BRIDGE' : 'SELL_AND_BRIDGE',
    })
  );

  benchmarks.prepare_batch_12assets_4defi = await benchAsync(
    'prepare_batch_12assets_4defi',
    'execution',
    '12-asset prepareBatch (4 DeFi + gas check)',
    1,
    5,
    async () => {
      const res = await prepareBatchExecutions({
        assets: batchAssets12,
        userAddress: wallet,
        solanaDestination: solDest,
        includePreflight: true,
        fetchChainBalancesFn: async ({ chains }) => {
          await new Promise((r) => setTimeout(r, 35));
          const map: Partial<Record<EvmChainId, bigint>> = {};
          for (const c of chains) map[c] = 1_000_000_000_000_000_000n;
          return map;
        },
        prepareAssetFn: async ({ asset }) => {
          await new Promise((r) => setTimeout(r, 25));
          return {
            assetId: asset.id,
            action: asset.action,
            provider: 'relay',
            chain: asset.chain as EvmChainId,
            chainId: 8453,
            chainName: asset.chainName,
            explorerUrl: 'https://basescan.org',
            estimatedOutput: '10 USDC',
            estimatedSeconds: 3,
            quotedOutUsd: 10,
            liveNetUsd: 9.95,
            estimatedGasUsd: 0.05,
            estimatedFeeUsd: 0,
            transactions: [
              {
                stepId: 'bridge_1',
                label: 'Bridge',
                description: 'Bridge',
                chain: asset.chain as EvmChainId,
                chainId: 8453,
                chainName: asset.chainName,
                explorerUrl: 'https://basescan.org',
                from: wallet,
                to: '0xa5f565650890fba1824ee0f21ebbbf660a179934',
                data: '0x12345678',
                value: '0x0',
              },
            ],
            notes: [],
          } as PreparedExecution;
        },
        preflightAssetFn: async ({ asset }) => {
          await new Promise((r) => setTimeout(r, 35));
          return {
            assetId: asset.id,
            chain: asset.chain as EvmChainId,
            symbol: asset.symbol,
            protocol: 'Aave v3',
            defiExitPlan: {
              protocolId: 'aave_v3',
              protocolName: 'Aave v3',
              routeKind: 'protocol_unwind',
              exitStrategy: 'instant_1click_unwind',
              preflightStatus: 'verified',
              preflightReason: 'OK',
              plainEnglishSteps: ['Withdraw'],
              cooldownDetected: false,
            },
            simulatedCalls: [],
            canExecute1Click: true,
            blockNumber: 1,
          } as DefiPreflightResult;
        },
      });
      if (res.readyCount !== 12) throw new Error('prepareBatch mismatch');
    }
  );

  // -------------------------------------------------------------------
  // 9. HTTP Server startup + /api/health + /api/workspace/hydrate
  // -------------------------------------------------------------------
  const tStart0 = performance.now();
  const { server } = createTurgaliumServer({
    enableBackgroundPollers: false,
    rateLimit: { enabled: true, maxRequests: 10_000, windowMs: 60_000 },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const serverStartMs = performance.now() - tStart0;
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    benchmarks.server_http_health_50 = await benchAsync(
      'server_http_health_50',
      'server',
      '50 sequential GET /api/health',
      1,
      5,
      async () => {
        for (let i = 0; i < 50; i++) {
          const res = await fetch(`${base}/api/health`);
          if (res.status !== 200) throw new Error('health failed');
          await res.text();
        }
      },
      50
    );
    benchmarks.server_http_health_50.meta = { serverStartMs: r(serverStartMs, 2) };

    benchmarks.server_http_hydrate = await benchAsync(
      'server_http_hydrate',
      'server',
      'POST /api/workspace/hydrate (preset)',
      2,
      10,
      async () => {
        const res = await fetch(`${base}/api/workspace/hydrate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ presetId: 'veteran_defi' }),
        });
        if (res.status !== 200) throw new Error(`hydrate status ${res.status}`);
        await res.json();
      }
    );

    // -------------------------------------------------------------------
    // 10. Turbo-Perf SWR L1, Compression/ETag, and Cold-Path Parallelism
    // -------------------------------------------------------------------
    const swrL1 = new StaleWhileRevalidateCache<string, { ok: boolean; n: number }>({
      maxEntries: 512,
      freshTtlMs: 30_000,
      staleTtlMs: 120_000,
    });
    for (let i = 0; i < 64; i++) {
      swrL1.set(`wallet_${i}`, { ok: true, n: i });
    }
    benchmarks.swr_cache_l1_peek_10k = benchSync(
      'swr_cache_l1_peek_10k',
      'cache',
      '10k L1 SWR cache peeks',
      5,
      30,
      () => {
        let sum = 0;
        for (let i = 0; i < 10_000; i++) {
          const hit = swrL1.peek(`wallet_${i & 63}`);
          if (hit) sum += hit.value.n;
        }
        if (sum <= 0) throw new Error('swr peek mismatch');
      },
      10_000
    );

    // Warm /api/plan L1 cache on preset scanId
    const seedScanRes = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId: 'veteran_defi' }),
    });
    const seedScanJson = (await seedScanRes.json()) as { scanId: string };
    benchmarks.server_http_plan_l1_hit = await benchAsync(
      'server_http_plan_l1_hit',
      'server',
      'POST /api/plan (L1 hit)',
      2,
      15,
      async () => {
        const res = await fetch(`${base}/api/plan`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scanId: seedScanJson.scanId,
            solanaDestination: 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH',
          }),
        });
        if (res.status !== 200) throw new Error(`plan status ${res.status}`);
        await res.json();
      }
    );

    // Warm static Brotli + conditional 304 Not Modified on /app.js
    const appJsSeed = await fetch(`${base}/app.js`, { headers: { 'Accept-Encoding': 'br, gzip' } });
    const appJsEtag = appJsSeed.headers.get('etag') || '';
    await appJsSeed.arrayBuffer();
    benchmarks.server_http_static_304 = await benchAsync(
      'server_http_static_304',
      'server',
      'GET /app.js ETag 304',
      2,
      20,
      async () => {
        const res = await fetch(`${base}/app.js`, {
          headers: { 'Accept-Encoding': 'br, gzip', 'If-None-Match': appJsEtag },
        });
        if (res.status !== 304) throw new Error(`expected 304, got ${res.status}`);
      }
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Parallel cold pre-sign proof (8 independent eth_call probes + blockNumber + getBalance @ 50ms RPC)
  await withMockedFetch(
    async (_url, init) => {
      await new Promise((res) => setTimeout(res, 50));
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };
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
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result: '0x' + '00'.repeat(31) + '01' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
    async () => {
      const solDest = 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH';
      const proofAsset = makeScannedAsset(0, 'base', {
        address: EVM_CHAINS.base.usdcAddress,
        symbol: 'USDC',
        decimals: 6,
        grossUsd: 500,
      });
      const proofBatch = {
        chain: 'base' as const,
        chainId: 8453,
        chainName: 'Base',
        explorerUrl: 'https://basescan.org',
        userAddress: wallet,
        solanaDestination: solDest,
        outputAsset: 'USDC' as const,
        calls: Array.from({ length: 8 }, (_, i) => ({
          stepId: `bridge_${i}`,
          assetId: `base_tok_${i}`,
          assetSymbol: `TOK${i}`,
          action: 'SELL_AND_BRIDGE' as const,
          provider: 'relay' as const,
          label: `Bridge TOK${i}`,
          description: 'Bridge',
          to: '0xa5f565650890fba1824ee0f21ebbbf660a179934',
          data: '0x12345678' + pad64((i + 1).toString(16)),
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
          feeDestinationType: 'contract' as const,
          treasuryConfigured: false,
          collectionMethod: 'none' as const,
          estimatedFeeUsd: 0,
        },
        estimatedSeconds: 4,
        notes: [],
      };
      benchmarks.proof_8calls_parallel_cold = await benchAsync(
        'proof_8calls_parallel_cold',
        'execution',
        '8-call eth_call pre-sign proof (50ms RPC)',
        0,
        3,
        async () => {
          clearProofStoresForTest();
          const proof = await buildPreSignSimulationProof({
            batch: proofBatch,
            assets: [proofAsset],
          });
          if (!proof.allChecksSafe) throw new Error('proof check failed');
        }
      );
    }
  );

  // Parallel cold 3-DeFi follow-up chaining (50ms quote each)
  {
    const solDest = 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH';
    const defiAssets = Array.from({ length: 3 }, (_, i) =>
      makeScannedAsset(i, 'base', {
        id: `base_aave_${i}`,
        address: `0x00000000000000000000000000000000000000a${i + 1}`,
        symbol: `aBasT${i}`,
        name: `Aave v3 Base T${i}`,
        kind: 'defi_position',
        protocol: 'Aave v3',
        protocolAddress: EVM_CHAINS.base.aaveV3Pool,
        underlyingSymbol: `T${i}`,
        underlyingAddress: `0x00000000000000000000000000000000000000b${i + 1}`,
        grossUsd: 100,
        action: 'WITHDRAW_AND_BRIDGE',
      })
    );
    benchmarks.chain_batch_3defi_parallel = await benchAsync(
      'chain_batch_3defi_parallel',
      'execution',
      '3 DeFi follow-up quotes (50ms each)',
      0,
      3,
      async () => {
        const res = await prepareChainBatchExecution({
          chain: 'base',
          assets: defiAssets,
          userAddress: wallet,
          solanaDestination: solDest,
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
            await new Promise((r) => setTimeout(r, 50));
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
                  from: wallet,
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
        if (res.calls.length < 3) throw new Error('expected chained defi calls');
      }
    );
  }

  // Parallel preservation plan (50ms live gas + 60ms live unlock queues)
  {
    const presReport = buildSyntheticReport(2, 4);
    benchmarks.preservation_parallel_cold = await benchAsync(
      'preservation_parallel_cold',
      'execution',
      'live gas + unlock queues in parallel',
      0,
      3,
      async () => {
        await evaluatePreservationPlan(presReport, {
          gasPriceFetcher: async () => {
            await new Promise((r) => setTimeout(r, 50));
            return 12;
          },
          liveUnlockReaderOptions: {
            ethCall: async () => {
              await new Promise((r) => setTimeout(r, 60));
              return '0x' + '00'.repeat(64);
            },
            fetchImpl: async () => {
              await new Promise((r) => setTimeout(r, 60));
              return new Response(JSON.stringify({ unbonding_responses: [] }), { status: 200 });
            },
          },
        });
      }
    );
  }

  let gitSha = 'unknown';
  try {
    gitSha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    // ignore
  }

  const snapshot: BenchmarkSnapshot = {
    version: 1,
    recordedAt: new Date().toISOString(),
    gitSha,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    cpuCount: os.cpus().length,
    benchmarks,
  };

  const outDir = path.resolve('benchmarks');
  fs.mkdirSync(outDir, { recursive: true });
  const baselinePath = path.join(outDir, 'perf-baseline.json');

  if (args.has('--write-baseline')) {
    fs.writeFileSync(baselinePath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    console.log(`Wrote baseline to ${baselinePath}`);
  }
  if (args.has('--write-after')) {
    const afterPath = path.join(outDir, 'perf-after.json');
    fs.writeFileSync(afterPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    console.log(`Wrote after snapshot to ${afterPath}`);
  }

  console.log('\n=== Turgalium Performance Benchmark ===');
  console.log(`Git SHA: ${gitSha} | Node: ${process.version} | CPU: ${snapshot.cpuModel} (${snapshot.cpuCount} cores)\n`);

  let baseline: BenchmarkSnapshot | null = null;
  if (args.has('--compare') && fs.existsSync(baselinePath)) {
    baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as BenchmarkSnapshot;
  }

  const header = baseline
    ? `${'Benchmark'.padEnd(36)} ${'Before(ms)'.padStart(11)} ${'After(ms)'.padStart(11)} ${'Speedup'.padStart(10)} ${'After ops/s'.padStart(13)}`
    : `${'Benchmark'.padEnd(36)} ${'Mean(ms)'.padStart(11)} ${'Med(ms)'.padStart(11)} ${'P95(ms)'.padStart(11)} ${'Ops/sec'.padStart(13)}`;
  console.log(header);
  console.log('-'.repeat(header.length));

  for (const [key, entry] of Object.entries(benchmarks)) {
    if (baseline && baseline.benchmarks[key]) {
      const b = baseline.benchmarks[key];
      const speedup = entry.meanMs > 0 ? b.meanMs / entry.meanMs : 0;
      console.log(
        `${key.padEnd(36)} ${b.meanMs.toFixed(4).padStart(11)} ${entry.meanMs.toFixed(4).padStart(11)} ${(speedup.toFixed(2) + 'x').padStart(10)} ${entry.opsPerSec.toFixed(1).padStart(13)}`
      );
    } else {
      console.log(
        `${key.padEnd(36)} ${entry.meanMs.toFixed(4).padStart(11)} ${entry.medianMs.toFixed(4).padStart(11)} ${entry.p95Ms.toFixed(4).padStart(11)} ${entry.opsPerSec.toFixed(1).padStart(13)}`
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
