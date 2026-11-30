import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

import { EVM_CHAINS, getProtocolFeeConfig } from '../src/scanner/chains.js';
import type { EvmChainId, ScannedAsset } from '../src/scanner/types.js';
import {
  COSMOS_HRP_TO_CHAIN,
  ZERO_EVM_ADDRESS,
  convertBits,
  crc16Xmodem,
  decodeBase58,
  decodeBase58Check,
  decodeBech32Strict,
  detectAddress,
  encodeBase58,
  encodeBase58Check,
  encodeBech32Strict,
  isValidEnsName,
  toChecksumEvmAddress,
  validateBitcoinAddress,
  validateCosmosAddress,
  validateEvmHexAddress,
  validateMoveAddress,
  validateTonAddress,
  validateTronAddress,
} from '../src/scanner/address.js';
import {
  BURN_RECEIPT_CSV_HEADER,
  formatBurnReceiptCsv,
  sanitizeCsvCell,
  sanitizeFreeText,
  sanitizeTokenName,
  sanitizeTokenSymbol,
} from '../src/scanner/sanitize.js';
import {
  decodeMulticall3Aggregate3,
  encodeMulticall3Aggregate3,
  isEvmExecutionRevertError,
  isRateLimitRpcError,
  isTransientJsonRpcError,
  redactRpcUrl,
} from '../src/scanner/rpc.js';
import {
  RELAYER_BREAK_EVEN_MULTIPLIER,
  computeRelayerBreakEven,
  evaluateAssetRoi,
  evaluateLiveQuoteHaircut,
  isCanonicalDirectUsdc,
  pruneNegativeRoiAssets,
} from '../src/scanner/roi.js';
import {
  buildGasRefuelQuote,
  evaluateChainNativeGasStatus,
  selectBestGasRefuelQuote,
  type GasRefuelQuoteResult,
  type GasRefuelSourceChain,
} from '../src/execution/gas-refuel.js';
import {
  computeDynamicGasReserveWei,
  fetchDeBridgeDlnQuote,
  runLiveParallelRouteAuction,
  validateRouterCallTarget,
  type AuctionProviderFn,
} from '../src/execution/route-auction.js';
import {
  AAVE_V3_UNWIND_SELECTORS,
  buildAaveRepayPreSteps,
  encodeAaveV3RepayCalldata,
  encodeAaveV3WithdrawCalldata,
  type AaveActiveDebtItem,
} from '../src/defi/aave-unwind.js';
import {
  identifyProtocolExtractorId,
  validateTrustedProtocolTarget,
} from '../src/defi/extractors.js';
import {
  FLASH_PROVIDER_KIND,
  LENDING_PROTOCOL_KIND,
  computeSponsoredFlashUnwindDigest,
  hashUniversalUnwindParams,
  recoverSignerFromDigest,
  splitEcdsaSignature,
} from '../src/defi/flash-unwind.js';
import {
  CCTP_V2_MAX_FEE_BPS_SAFETY_CAP,
  SOLANA_TOKEN_PROGRAM_ID,
  computeCctpV2MaxFeeRaw,
  deriveSolanaUsdcAta,
  solanaAddressToBytes32,
  solanaOwnerToUsdcAtaBytes32,
} from '../src/bridge/cctp.js';
import {
  SOLANA_TOKEN_2022_PROGRAM_ID,
  assertAccountSafeToClose,
  type ReclaimableSolanaTokenAccount,
} from '../src/bridge/solana-rent.js';
import {
  SlidingWindowRateLimiter,
  extractRateLimitKey,
} from '../src/server/rate-limit.js';
import {
  RELAYER_ALLOWED_SELECTORS,
  buildGaslessSweepIntent,
  encodePermit2SweepCalldata,
  verifyRelayerCalldataMatchesIntent,
} from '../src/relayer/sponsor.js';
import { getChainRelayerCaps } from '../src/relayer/broadcaster.js';
import { TurgaliumAgentEngine, computeActionsMask } from '../src/agent/mandate-engine.js';
import {
  ETHEREUM_CCTP_POLL_WINDOW_MS,
  computePollerMaxAttempts,
  sanitizeLegPatch,
} from '../src/server/jobs.js';

// =============================================================================
// Deterministic Seeded PRNG Property-Testing Harness (Zero External Deps)
// =============================================================================

const TRIALS = 250;
const MASTER_SEED = 0x54555247; // "TURG"

interface SeededRng {
  nextU32(): number;
  float(): number;
  int(minInclusive: number, maxInclusive: number): number;
  bool(probTrue?: number): boolean;
  pick<T>(arr: readonly T[]): T;
  bytes(len: number): Uint8Array;
  hex(byteLen: number): string;
  evmAddress(): string;
  solanaKeypairPubkey(): PublicKey;
  bigIntRange(min: bigint, max: bigint): bigint;
}

function createSeededRng(seed: number): SeededRng {
  let state = seed >>> 0;
  function nextU32(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }
  function float(): number {
    return nextU32() / 0x100000000;
  }
  function int(minInclusive: number, maxInclusive: number): number {
    if (maxInclusive <= minInclusive) return minInclusive;
    const span = maxInclusive - minInclusive + 1;
    return minInclusive + (nextU32() % span);
  }
  function bool(probTrue = 0.5): boolean {
    return float() < probTrue;
  }
  function pick<T>(arr: readonly T[]): T {
    return arr[nextU32() % arr.length];
  }
  function bytes(len: number): Uint8Array {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = nextU32() & 0xff;
    }
    return out;
  }
  function hex(byteLen: number): string {
    return Buffer.from(bytes(byteLen)).toString('hex');
  }
  function evmAddress(): string {
    const raw = bytes(20);
    raw[19] = (raw[19] | 1) & 0xff;
    return '0x' + Buffer.from(raw).toString('hex');
  }
  function solanaKeypairPubkey(): PublicKey {
    const raw = bytes(32);
    raw[0] = (raw[0] | 0x01) & 0x7f;
    raw[31] = (raw[31] | 0x01) & 0x7f;
    return new PublicKey(raw);
  }
  function bigIntRange(min: bigint, max: bigint): bigint {
    if (max <= min) return min;
    const span = max - min + 1n;
    const hi = BigInt(nextU32());
    const lo = BigInt(nextU32());
    const combined = (hi << 32n) | lo;
    return min + (combined % span);
  }
  return {
    nextU32,
    float,
    int,
    bool,
    pick,
    bytes,
    hex,
    evmAddress,
    solanaKeypairPubkey,
    bigIntRange,
  };
}

async function forAll(
  label: string,
  seedOffset: number,
  trials: number,
  body: (rng: SeededRng, trial: number) => void | Promise<void>
): Promise<void> {
  const seed = (MASTER_SEED ^ Math.imul(seedOffset, 0x9e3779b1)) >>> 0;
  const rng = createSeededRng(seed);
  for (let i = 0; i < trials; i++) {
    try {
      await body(rng, i);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[Property Failed: ${label}] seed=0x${seed.toString(16)} trial=${i}/${trials}: ${msg}`
      );
    }
  }
}

const ALL_EVM_CHAINS = Object.keys(EVM_CHAINS) as EvmChainId[];
const VALID_SOLANA_BLOCKHASH = '11111111111111111111111111111111';
const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP256K1_HALF_N = SECP256K1_N >> 1n;

function makeScannedAsset(overrides: Partial<ScannedAsset> & { chain: EvmChainId; address: string }): ScannedAsset {
  const cfg = EVM_CHAINS[overrides.chain];
  const grossUsd = overrides.grossUsd ?? 100;
  const estGas = overrides.estimatedGasUsd ?? 0.1;
  const batGas = overrides.batchedGasUsd ?? 0.05;
  return {
    id: overrides.id ?? `${overrides.chain}:${overrides.address}`,
    family: 'evm',
    chainName: cfg.name,
    symbol: overrides.symbol ?? 'USDC',
    name: overrides.name ?? 'USD Coin',
    decimals: overrides.decimals ?? 6,
    kind: overrides.kind ?? 'erc20',
    rawBalance: overrides.rawBalance ?? '100000000',
    uiBalance: overrides.uiBalance ?? 100,
    priceUsd: overrides.priceUsd ?? 1,
    grossUsd,
    liquidityUsd: overrides.liquidityUsd ?? 5_000_000,
    estimatedGasUsd: estGas,
    batchedGasUsd: batGas,
    estimatedSlippageUsd: overrides.estimatedSlippageUsd ?? 0.1,
    netUsdcSingle: overrides.netUsdcSingle ?? Number((grossUsd - estGas).toFixed(2)),
    netUsdcBatched: overrides.netUsdcBatched ?? Number((grossUsd - batGas).toFixed(2)),
    action: overrides.action ?? 'SELL_AND_BRIDGE',
    actionReason: overrides.actionReason ?? 'test',
    selectedByDefault: overrides.selectedByDefault ?? true,
    honeypotSafe: overrides.honeypotSafe ?? true,
    ...overrides,
  };
}

// =============================================================================
// BUG-TS01 (44d6780): deBridge DLN prependOperatingExpenses=false balance-revert guard
// =============================================================================

test(`BUG-TS01 (44d6780): deBridge DLN ALWAYS sets prependOperatingExpenses=false (${TRIALS} trials)`, async () => {
  const DEBRIDGE_CHAINS: EvmChainId[] = [
    'ethereum',
    'base',
    'arbitrum',
    'optimism',
    'polygon',
    'avalanche',
    'bnb',
    'linea',
    'sonic',
    'mantle',
    'scroll',
    'hyperevm',
  ];

  await forAll('BUG-TS01 deBridge prependOperatingExpenses=false', 1, TRIALS, async (rng) => {
    const chain = rng.pick(DEBRIDGE_CHAINS);
    const userAddress = rng.evmAddress();
    const solDest = rng.solanaKeypairPubkey().toBase58();
    const amountRaw = rng.bigIntRange(1_000_000n, 50_000_000_000n);
    const tokenIn = rng.bool() ? EVM_CHAINS[chain].usdcAddress : rng.evmAddress();

    const asset = makeScannedAsset({
      chain,
      address: tokenIn,
      symbol: 'USDC',
      decimals: 6,
      rawBalance: amountRaw.toString(),
      uiBalance: Number(amountRaw) / 1e6,
      grossUsd: 100,
    });

    let capturedUrl = '';
    const mockFetcher = (async (input: string | URL) => {
      capturedUrl = String(input);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderId: '0x' + rng.hex(32),
          estimation: {
            dstChainTokenOut: { amount: '99000000', decimals: 6 },
            srcChainTokenIn: { approximateUsdValue: 100 },
          },
          tx: {
            to: '0xeF4fB24aD0916217251F553c0596F8Edc630EB66',
            data: '0x' + rng.hex(64),
            value: '0x0',
          },
          fixFee: '0',
        }),
      } as unknown as Response;
    }) as typeof fetch;

    await fetchDeBridgeDlnQuote({
      asset,
      userAddress,
      solanaDestination: solDest,
      outputAsset: 'USDC',
      feeConfig: getProtocolFeeConfig({ feeBps: 0, grossUsd: 100 }),
      fetcher: mockFetcher,
      allowanceCheckFn: async () => 1n << 255n,
    });

    const parsed = new URL(capturedUrl);
    assert.equal(
      parsed.searchParams.get('prependOperatingExpenses'),
      'false',
      'prependOperatingExpenses MUST be false so 100% ERC-20 sweeps never revert'
    );
    assert.equal(parsed.searchParams.get('srcChainTokenInAmount'), amountRaw.toString());
    assert.equal(parsed.searchParams.get('dstChainTokenOutRecipient'), solDest);
  });
});

// =============================================================================
// BUG-TS02 (44d6780): Native msg.value gas affordability filter & eth_call simulation fallback
// =============================================================================

test(`BUG-TS02 (44d6780): route auction disqualifies unaffordable msg.value & promotes runner-up on eth_call revert (${TRIALS} trials)`, async () => {
  const MOCK_ROUTER_A = '0x111111125421ca6dc452d289314280a0f8842a65';
  const MOCK_ROUTER_B = '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45';
  const noopProvider: AuctionProviderFn = async () => null;

  await forAll('BUG-TS02 msg.value gas guard & eth_call fallback', 2, TRIALS, async (rng) => {
    const chain = rng.pick(['polygon', 'base', 'arbitrum', 'optimism', 'monad'] as EvmChainId[]);
    const userAddress = rng.evmAddress();
    const solDest = rng.solanaKeypairPubkey().toBase58();
    const tokenIn = EVM_CHAINS[chain].usdcAddress;
    const grossUsd = 50 + rng.int(1, 500);

    const asset = makeScannedAsset({
      chain,
      address: tokenIn,
      symbol: 'USDC',
      decimals: 6,
      rawBalance: (BigInt(grossUsd) * 1_000_000n).toString(),
      uiBalance: grossUsd,
      grossUsd,
      action: 'BRIDGE_DIRECT_USDC',
    });

    const nativeBalanceWei = rng.bigIntRange(0n, 400_000_000_000_000_000n);
    const fixFeeWei = nativeBalanceWei + rng.bigIntRange(1n, 500_000_000_000_000_000n);
    const testSimulationFallback = rng.bool();

    const makeProvider = (
      provider: 'debridge_dln' | 'relay' | 'lifi',
      outUsd: number,
      valueWei: bigint,
      toAddr: string
    ): AuctionProviderFn => {
      return async () => ({
        provider,
        label: provider,
        estimatedOutput: `${outUsd.toFixed(2)} USDC`,
        quotedOutUsd: outUsd,
        estimatedGasUsd: 0.05,
        bridgeFeeUsd: 0.1,
        slippageUsd: 0.05,
        estimatedSeconds: 10,
        notes: [],
        transactions: [
          {
            stepId: `${provider}_bridge`,
            label: `${provider} bridge`,
            description: 'bridge tx',
            chain,
            chainId: EVM_CHAINS[chain].chainId,
            chainName: EVM_CHAINS[chain].name,
            explorerUrl: EVM_CHAINS[chain].explorerUrl,
            from: userAddress,
            to: toAddr,
            data: '0x12345678' + '00'.repeat(32),
            value: `0x${valueWei.toString(16)}`,
          },
        ],
      });
    };

    const result = await runLiveParallelRouteAuction({
      asset,
      userAddress,
      solanaDestination: solDest,
      outputAsset: 'USDC',
      feeConfig: getProtocolFeeConfig({ feeBps: 0, grossUsd }),
      nativeBalanceWei,
      simulateTxFn: testSimulationFallback
        ? async (tx) => {
            if (tx.to.toLowerCase() === MOCK_ROUTER_A.toLowerCase()) {
              return { ok: false, reason: 'execution reverted: ERC20: transfer amount exceeds balance' };
            }
            return { ok: true };
          }
        : undefined,
      providers: testSimulationFallback
        ? {
            relay: makeProvider('relay', grossUsd - 0.2, 0n, MOCK_ROUTER_A),
            lifi: makeProvider('lifi', grossUsd - 0.5, 0n, MOCK_ROUTER_B),
            debridge_dln: noopProvider,
            mayan_swift: noopProvider,
            circle_cctp: noopProvider,
          }
        : {
            debridge_dln: makeProvider('debridge_dln', grossUsd - 0.1, fixFeeWei, MOCK_ROUTER_A),
            relay: makeProvider('relay', grossUsd - 0.4, 0n, MOCK_ROUTER_B),
            lifi: noopProvider,
            mayan_swift: noopProvider,
            circle_cctp: noopProvider,
          },
    });

    if (testSimulationFallback) {
      assert.equal(result.winner.provider, 'lifi', 'Passing runner-up must be promoted on eth_call revert');
      const simRej = result.routeAuction.candidates.find((c) => c.provider === 'relay');
      assert.equal(simRej?.status, 'rejected_simulation');
    } else {
      assert.equal(result.winner.provider, 'relay', 'Affordable $0-msg.value route must win');
      const gasRej = result.routeAuction.candidates.find((c) => c.provider === 'debridge_dln');
      assert.equal(gasRej?.status, 'rejected_insufficient_gas');
    }
  });
});

// =============================================================================
// BUG-TS03 (0b7466e, d00fedd, 6b54aea): Gas-Refuel nativeLlamaId pricing, USD cap,
//          EVM msg.value & chainId guards, and Solana depository program allowlist
// =============================================================================

test(`BUG-TS03 (0b7466e, d00fedd): Gas-refuel nativeLlamaId pricing, fail-closed USD/msg.value caps & Solana depository allowlist (${TRIALS} trials)`, async () => {
  const RELAY_SOLANA_DEPOSITORY = '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2';
  const ETH_L2_CHAINS: EvmChainId[] = [
    'ethereum',
    'base',
    'arbitrum',
    'optimism',
    'linea',
    'scroll',
    'blast',
    'unichain',
    'worldchain',
    'ink',
    'zksync',
  ];

  await forAll('BUG-TS03 gas-refuel pricing & security guards', 3, TRIALS, async (rng) => {
    const chain = rng.pick(ETH_L2_CHAINS);
    const balWei = 10_000_000_000_000_000n; // 0.01 ETH (~$20+)
    const status = evaluateChainNativeGasStatus({
      chain,
      nativeBalanceWei: balWei,
      requiredMsgValueWei: 0n,
      estimatedGasUsd: 0.05,
    });
    assert.ok(
      status.nativeBalanceUsd >= 10,
      `0.01 ETH on ${chain} priced at $${status.nativeBalanceUsd} (nativeLlamaId fallback broken!)`
    );

    const userEvm = rng.evmAddress();
    const targetChain = rng.pick(['monad', 'polygon', 'arbitrum', 'base'] as EvmChainId[]);
    const fromChain: EvmChainId = targetChain === 'base' ? 'optimism' : 'base';
    const requestedUsd = Number((0.5 + rng.float() * 5).toFixed(2));
    const attackMode = rng.int(0, 4);

    if (attackMode === 0) {
      const inflatedOutUsd = Math.max(requestedUsd * 3, requestedUsd + 5) + 0.5 + rng.float() * 20;
      await assert.rejects(
        () =>
          buildGasRefuelQuote({
            fromChain,
            toChain: targetChain,
            userAddress: userEvm,
            amountUsd: requestedUsd,
            nativePrices: {
              [EVM_CHAINS[fromChain].nativeLlamaId]: 2500,
              [EVM_CHAINS[targetChain].nativeLlamaId]: 1,
            },
            fetcher: (async () => ({
              ok: true,
              status: 200,
              json: async () => ({
                details: {
                  currencyOut: { amountUsd: inflatedOutUsd, amountFormatted: '100', currency: { symbol: 'MON' } },
                },
                steps: [
                  {
                    kind: 'transaction',
                    items: [{ data: { to: '0x111111125421ca6dc452d289314280a0f8842a65', data: '0x1234', value: '0x1' } }],
                  },
                ],
              }),
            })) as unknown as typeof fetch,
          }),
        /safety cap tripped/i
      );
    } else if (attackMode === 1) {
      const excessiveWei = BigInt(10 ** 18) * BigInt(rng.int(1, 5));
      await assert.rejects(
        () =>
          buildGasRefuelQuote({
            fromChain,
            toChain: targetChain,
            userAddress: userEvm,
            amountUsd: requestedUsd,
            nativePrices: { [EVM_CHAINS[fromChain].nativeLlamaId]: 2500 },
            fetcher: (async () => ({
              ok: true,
              status: 200,
              json: async () => ({
                details: { currencyOut: { amountUsd: requestedUsd } },
                steps: [
                  {
                    kind: 'transaction',
                    items: [
                      {
                        data: {
                          to: '0x111111125421ca6dc452d289314280a0f8842a65',
                          data: '0x1234',
                          value: `0x${excessiveWei.toString(16)}`,
                          chainId: EVM_CHAINS[fromChain].chainId,
                        },
                      },
                    ],
                  },
                ],
              }),
            })) as unknown as typeof fetch,
          }),
        /safety cap tripped: tx msg\.value/i
      );
    } else if (attackMode === 2) {
      const wrongChainId = EVM_CHAINS[fromChain].chainId + rng.int(1, 999);
      await assert.rejects(
        () =>
          buildGasRefuelQuote({
            fromChain,
            toChain: targetChain,
            userAddress: userEvm,
            amountUsd: requestedUsd,
            nativePrices: { [EVM_CHAINS[fromChain].nativeLlamaId]: 2500 },
            fetcher: (async () => ({
              ok: true,
              status: 200,
              json: async () => ({
                details: { currencyOut: { amountUsd: requestedUsd } },
                steps: [
                  {
                    kind: 'transaction',
                    items: [
                      {
                        data: {
                          to: '0x111111125421ca6dc452d289314280a0f8842a65',
                          data: '0x1234',
                          value: '0x1',
                          chainId: wrongChainId,
                        },
                      },
                    ],
                  },
                ],
              }),
            })) as unknown as typeof fetch,
          }),
        /chainId/i
      );
    } else if (attackMode === 3) {
      const solUser = rng.solanaKeypairPubkey().toBase58();
      const rogueProgram = rng.solanaKeypairPubkey().toBase58();
      await assert.rejects(
        () =>
          buildGasRefuelQuote({
            fromChain: 'solana',
            toChain: targetChain,
            userAddress: solUser,
            recipientAddress: userEvm,
            amountUsd: requestedUsd,
            nativePrices: { 'coingecko:solana': 180 },
            solanaBlockhashFn: async () => VALID_SOLANA_BLOCKHASH,
            fetcher: (async () => ({
              ok: true,
              status: 200,
              json: async () => ({
                details: { currencyOut: { amountUsd: requestedUsd } },
                steps: [
                  {
                    kind: 'transaction',
                    items: [{ data: { instructions: [{ programId: rogueProgram, keys: [], data: '00' }] } }],
                  },
                ],
              }),
            })) as unknown as typeof fetch,
          }),
        /unexpected Solana program/i
      );
    } else {
      const solUser = rng.solanaKeypairPubkey().toBase58();
      await assert.rejects(
        () =>
          buildGasRefuelQuote({
            fromChain: 'solana',
            toChain: targetChain,
            userAddress: solUser,
            recipientAddress: userEvm,
            amountUsd: requestedUsd,
            nativePrices: { 'coingecko:solana': 180 },
            solanaBlockhashFn: async () => VALID_SOLANA_BLOCKHASH,
            fetcher: (async () => ({
              ok: true,
              status: 200,
              json: async () => ({
                details: { currencyOut: { amountUsd: requestedUsd } },
                steps: [
                  {
                    kind: 'transaction',
                    items: [
                      {
                        data: {
                          instructions: [
                            { programId: ComputeBudgetProgram.programId.toBase58(), keys: [], data: '0200c30000' },
                          ],
                        },
                      },
                    ],
                  },
                ],
              }),
            })) as unknown as typeof fetch,
          }),
        new RegExp(`missing Relay depository|${RELAY_SOLANA_DEPOSITORY}|depository`, 'i')
      );
    }
  });
});

// =============================================================================
// BUG-TS04 (aea65a8): Gas Unifier auction headroom & lowest-cost / highest-balance optimality
// =============================================================================

test(`BUG-TS04 (aea65a8): Gas Unifier auction enforces balance headroom & picks highest gas in lowest-cost band (${TRIALS} trials)`, async () => {
  const POOL_SOURCES: GasRefuelSourceChain[] = ['base', 'arbitrum', 'optimism', 'polygon', 'solana', 'bnb', 'avalanche'];

  await forAll('BUG-TS04 Gas Unifier auction optimality', 4, TRIALS, async (rng) => {
    const recipientAddress = rng.evmAddress();
    const amountUsd = Number((0.5 + rng.float() * 4).toFixed(2));
    const numCandidates = rng.int(2, 5);
    const chosenSources = POOL_SOURCES.slice(0, numCandidates);

    const costMap = new Map<GasRefuelSourceChain, { originGasUsd: number; bridgeFeeUsd: number }>();
    const candidates = chosenSources.map((fromChain, idx) => {
      const originGasUsd = Number((0.01 + rng.float() * 0.4).toFixed(4));
      const bridgeFeeUsd = Number((0.01 + rng.float() * 0.25).toFixed(4));
      costMap.set(fromChain, { originGasUsd, bridgeFeeUsd });
      const balanceUsd =
        idx === 0
          ? Number((amountUsd + originGasUsd + 2 + rng.float() * 50).toFixed(2))
          : rng.bool(0.35)
          ? Number((amountUsd + originGasUsd - 0.01).toFixed(2))
          : Number((amountUsd + originGasUsd + 1 + rng.float() * 100).toFixed(2));
      return {
        fromChain,
        userAddress: fromChain === 'solana' ? rng.solanaKeypairPubkey().toBase58() : rng.evmAddress(),
        balanceUsd,
      };
    });

    const result = await selectBestGasRefuelQuote({
      toChain: 'monad',
      recipientAddress,
      amountUsd,
      candidates,
      nativePrices: { 'coingecko:monad': 1 },
      quoteFn: async (req) => {
        const c = costMap.get(req.fromChain)!;
        const totalCostUsd = Number((c.originGasUsd + c.bridgeFeeUsd).toFixed(4));
        return {
          provider: 'relay',
          fromChain: req.fromChain,
          fromChainId: req.fromChain === 'solana' ? 792703809 : EVM_CHAINS[req.fromChain].chainId,
          fromChainName: req.fromChain === 'solana' ? 'Solana' : EVM_CHAINS[req.fromChain].name,
          fromNativeSymbol: req.fromChain === 'solana' ? 'SOL' : EVM_CHAINS[req.fromChain].nativeSymbol,
          toChain: 'monad',
          toChainId: EVM_CHAINS.monad.chainId,
          toChainName: EVM_CHAINS.monad.name,
          toNativeSymbol: EVM_CHAINS.monad.nativeSymbol,
          amountInUsd: amountUsd,
          amountInUi: 0.01,
          estimatedOutFormatted: '1 MON',
          estimatedOutUsd: amountUsd,
          originGasUsd: c.originGasUsd,
          bridgeFeeUsd: c.bridgeFeeUsd,
          totalCostUsd,
          estimatedSeconds: 3,
        } as GasRefuelQuoteResult;
      },
    });

    assert.ok(
      result.winnerBalanceUsd >= result.winner.amountInUsd + result.winner.originGasUsd + 0.05 - 1e-9,
      'Winner must satisfy balance headroom'
    );

    const passing = result.evaluated.filter((e) => e.ok && typeof e.totalCostUsd === 'number');
    assert.ok(passing.length >= 1);
    const minCost = Math.min(...passing.map((e) => e.totalCostUsd!));
    const tolerance = Math.max(0.05, Number((amountUsd * 0.03).toFixed(4)));
    assert.ok(
      result.winner.totalCostUsd <= minCost + tolerance + 1e-9,
      'Winner totalCostUsd must lie within lowest-cost band'
    );
    const inBand = passing.filter((e) => e.totalCostUsd! <= minCost + tolerance + 1e-9);
    const maxBandBal = Math.max(...inBand.map((e) => e.balanceUsd));
    assert.equal(
      result.winnerBalanceUsd,
      maxBandBal,
      'Winner must have highest balanceUsd within lowest-cost band'
    );
  });
});

// =============================================================================
// BUG-TS05 (bf97e2e, 9c271ab): Aave V3 repay+withdraw encoding & fork governance-lock classification
// =============================================================================

test(`BUG-TS05 (bf97e2e, 9c271ab): Aave V3 repay/withdraw ordering & fork governance locks classify as external_protocol (${TRIALS} trials)`, async () => {
  const AAVE_FORK_NAMES = ['Neverland', 'HyperLend', 'ZeroLend', 'SparkLend', 'Seamless', 'Lendle', 'Aave v3'];
  const LOCK_TYPES = ['locked', 'staked', 'governance_lock', 'rewards', 'vesting', 'vote_escrow'];

  await forAll('BUG-TS05 Aave repay steps & fork lock classification', 5, TRIALS, (rng) => {
    const chain = rng.pick(['monad', 'ethereum', 'base', 'arbitrum', 'polygon', 'hyperevm'] as EvmChainId[]);
    const pool = EVM_CHAINS[chain].aaveV3Pool ?? rng.evmAddress();
    const user = rng.evmAddress();
    const asset = rng.evmAddress();
    const debtRaw = rng.bigIntRange(1_000_000n, 10_000_000_000_000n);
    const approveNeeded = rng.bool();
    const buffered = (debtRaw * 10025n) / 10000n + 1n;
    const allowanceRaw = approveNeeded ? buffered - 1n : buffered + rng.bigIntRange(0n, 1000n);

    const activeDebt: AaveActiveDebtItem = {
      asset,
      symbol: 'WMON',
      decimals: 18,
      aTokenAddress: rng.evmAddress(),
      variableDebtToken: rng.evmAddress(),
      debtRaw,
      debtUi: 100,
      walletBalanceRaw: buffered + 100n,
      walletBalanceUi: 101,
      allowanceRaw,
      canRepayFull: true,
      shortfallRaw: 0n,
      shortfallUi: 0,
      repayCallAmountRaw: (1n << 256n) - 1n,
      repayApproveAmountRaw: buffered,
    };

    const steps = buildAaveRepayPreSteps({
      chain,
      poolAddress: pool,
      protocolName: rng.pick(AAVE_FORK_NAMES),
      userAddress: user,
      activeDebts: [activeDebt],
    });

    if (approveNeeded) {
      assert.equal(steps.length, 2, 'Must emit approve BEFORE repay when allowance < buffered debt');
      assert.equal(steps[0].to.toLowerCase(), asset.toLowerCase());
      assert.ok(steps[0].data.startsWith(AAVE_V3_UNWIND_SELECTORS.approve));
      assert.equal(steps[1].to.toLowerCase(), pool.toLowerCase());
      assert.ok(steps[1].data.startsWith(AAVE_V3_UNWIND_SELECTORS.repay));
    } else {
      assert.equal(steps.length, 1, 'Must skip approve when allowance already covers buffered debt');
      assert.ok(steps[0].data.startsWith(AAVE_V3_UNWIND_SELECTORS.repay));
    }

    const repayData = encodeAaveV3RepayCalldata({
      asset,
      amount: debtRaw,
      interestRateMode: 2n,
      onBehalfOf: user,
    });
    assert.equal(repayData.length, 10 + 4 * 64);
    assert.ok(repayData.startsWith(AAVE_V3_UNWIND_SELECTORS.repay));

    const withdrawData = encodeAaveV3WithdrawCalldata({
      asset,
      amount: debtRaw,
      to: user,
    });
    assert.equal(withdrawData.length, 10 + 3 * 64);
    assert.ok(withdrawData.startsWith(AAVE_V3_UNWIND_SELECTORS.withdraw));

    // BUG-9c271ab: Governance lock / staking contracts on Aave V3 forks MUST route to external_protocol
    const lockProtocol = rng.pick(AAVE_FORK_NAMES);
    const nonPoolContract = rng.evmAddress();
    const lockId = identifyProtocolExtractorId({
      chain,
      protocol: lockProtocol,
      symbol: 'veDUST',
      address: nonPoolContract,
      protocolAddress: nonPoolContract,
      defiPositionType: rng.pick(LOCK_TYPES) as ScannedAsset['defiPositionType'],
    });
    assert.equal(
      lockId,
      'external_protocol',
      `Governance lock on ${lockProtocol} must classify as external_protocol, not aave_v3`
    );

    const lendId = identifyProtocolExtractorId({
      chain,
      protocol: lockProtocol,
      symbol: 'aUSDC',
      address: rng.evmAddress(),
      protocolAddress: pool,
      defiPositionType: 'lending_supply',
    });
    assert.equal(lendId, 'aave_v3', `Lending supply on ${lockProtocol} must classify as aave_v3`);
  });
});

// =============================================================================
// BUG-TS06 (706d16a, 18a5bc5): 7-family cryptographic address checksums, zero rejection & collisions
// =============================================================================

test(`BUG-TS06 (706d16a): 7-family cryptographic address checksums reject 1-char mutations & enforce family exclusivity (${TRIALS} trials)`, async () => {
  const COSMOS_HRPS = Object.keys(COSMOS_HRP_TO_CHAIN);

  function mutateChar(str: string, idx: number, alphabet: string): string {
    const orig = str[idx];
    const pos = alphabet.indexOf(orig);
    const next = alphabet[(pos + 1) % alphabet.length];
    return str.slice(0, idx) + next + str.slice(idx + 1);
  }

  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

  await forAll('BUG-TS06 7-family cryptographic address checksums', 6, TRIALS, (rng) => {
    // 1. EVM EIP-55 checksum round-trip & single-case-flip rejection
    const rawEvm = rng.evmAddress();
    const checksummed = toChecksumEvmAddress(rawEvm);
    assert.equal(validateEvmHexAddress(checksummed).valid, true);
    assert.equal(validateEvmHexAddress(ZERO_EVM_ADDRESS.slice(0, -2)).valid, false, 'Truncated EVM hex rejected');

    const alphaIndices: number[] = [];
    for (let i = 2; i < checksummed.length; i++) {
      if (/[a-fA-F]/.test(checksummed[i])) alphaIndices.push(i);
    }
    if (alphaIndices.length >= 2) {
      const idx = rng.pick(alphaIndices);
      const flippedChar =
        checksummed[idx] === checksummed[idx].toLowerCase()
          ? checksummed[idx].toUpperCase()
          : checksummed[idx].toLowerCase();
      const corruptedEvm = checksummed.slice(0, idx) + flippedChar + checksummed.slice(idx + 1);
      const hexBody = corruptedEvm.slice(2);
      if (hexBody !== hexBody.toLowerCase() && hexBody !== hexBody.toUpperCase()) {
        assert.equal(
          validateEvmHexAddress(corruptedEvm).valid,
          false,
          `Corrupted EIP-55 checksum ${corruptedEvm} MUST be rejected`
        );
      }
    }

    // 2. Base58 & Base58Check (Tron 0x41) round-trip + 1-char mutation rejection
    const tronPayload = new Uint8Array(21);
    tronPayload[0] = 0x41;
    tronPayload.set(rng.bytes(20), 1);
    const tronAddr = encodeBase58Check(tronPayload);
    assert.equal(validateTronAddress(tronAddr).valid, true);
    const decTron = decodeBase58Check(tronAddr);
    assert.ok(decTron && decTron.version === 0x41);
    const badTron = mutateChar(tronAddr, rng.int(1, tronAddr.length - 1), B58);
    assert.equal(validateTronAddress(badTron).valid, false, '1-char mutated Tron address MUST fail checksum');

    // 3. Bitcoin Bech32 (P2WPKH v0) & Bech32m (Taproot v1) round-trip + 1-char mutation rejection
    const isTaproot = rng.bool();
    const progLen = isTaproot ? 32 : 20;
    const witnessProg = rng.bytes(progLen);
    const progWords = convertBits(Array.from(witnessProg), 8, 5, true);
    assert.ok(progWords !== null);
    const btcAddr = encodeBech32Strict(
      'bc',
      [isTaproot ? 1 : 0, ...progWords],
      isTaproot ? 'bech32m' : 'bech32'
    );
    assert.equal(validateBitcoinAddress(btcAddr).valid, true);
    const decBtc = decodeBech32Strict(btcAddr);
    assert.ok(decBtc && decBtc.hrp === 'bc');
    const sepIdx = btcAddr.lastIndexOf('1');
    const badBtc = mutateChar(btcAddr, rng.int(sepIdx + 1, btcAddr.length - 1), BECH32);
    assert.equal(validateBitcoinAddress(badBtc).valid, false, '1-char mutated BTC Bech32 MUST fail checksum');

    // 4. Cosmos Bech32 across all supported HRPs + 1-char mutation rejection
    const hrp = rng.pick(COSMOS_HRPS);
    const cosmosWords = convertBits(Array.from(rng.bytes(20)), 8, 5, true);
    assert.ok(cosmosWords !== null);
    const cosmosAddr = encodeBech32Strict(hrp, cosmosWords, 'bech32');
    assert.equal(validateCosmosAddress(cosmosAddr).valid, true);
    const cSep = cosmosAddr.lastIndexOf('1');
    const badCosmos = mutateChar(cosmosAddr, rng.int(cSep + 1, cosmosAddr.length - 1), BECH32);
    assert.equal(validateCosmosAddress(badCosmos).valid, false, '1-char mutated Cosmos Bech32 MUST fail');

    // 5. TON user-friendly base64url CRC16-XMODEM round-trip + 1-bit flip rejection
    const tonRaw34 = new Uint8Array(34);
    tonRaw34[0] = rng.bool() ? 0x11 : 0x51;
    tonRaw34[1] = 0x00;
    tonRaw34.set(rng.bytes(32), 2);
    const crc = crc16Xmodem(tonRaw34);
    const ton36 = new Uint8Array(36);
    ton36.set(tonRaw34, 0);
    ton36[34] = (crc >> 8) & 0xff;
    ton36[35] = crc & 0xff;
    const tonFriendly = Buffer.from(ton36).toString('base64url');
    assert.equal(validateTonAddress(tonFriendly).valid, true);
    const badTon36 = new Uint8Array(ton36);
    badTon36[rng.int(2, 35)] ^= 0x01;
    assert.equal(
      validateTonAddress(Buffer.from(badTon36).toString('base64url')).valid,
      false,
      '1-bit flipped TON CRC16 MUST fail'
    );

    // 6. Move (Sui/Aptos) 32-byte address & invalid hex rejection
    const moveHex = '0x' + rng.hex(32);
    assert.equal(validateMoveAddress(moveHex).valid, true);
    assert.equal(validateMoveAddress('0x' + rng.hex(33)).valid, false, '>64 hex chars must fail');

    // 7. Cross-family exclusivity via detectAddress
    assert.equal(detectAddress(checksummed)?.family, 'evm');
    assert.equal(detectAddress(tronAddr)?.family, 'tron');
    assert.equal(detectAddress(btcAddr)?.family, 'btc');
    assert.equal(detectAddress(cosmosAddr)?.family, 'cosmos');
    assert.equal(detectAddress(tonFriendly)?.family, 'ton');

    // 8. ENS validation rejects malicious labels / control chars & Base58 roundtrips
    const badEns = rng.pick(['-bad.eth', 'bad-.eth', 'foo..eth', 'a\x00.eth', 'javascript:alert(1).eth', '']);
    assert.equal(isValidEnsName(badEns), false);
    const base58Bytes = rng.bytes(32);
    assert.deepEqual(decodeBase58(encodeBase58(base58Bytes)), base58Bytes);
  });
});

// =============================================================================
// BUG-TS07 (ae22433, 4f9aff5): Multicall3 bounds validation & RPC URL secret redaction
// =============================================================================

test(`BUG-TS07 (ae22433): Multicall3 decodeMulticall3Aggregate3 bounds safety & redactRpcUrl secret scrubbing (${TRIALS} trials)`, async () => {
  await forAll('BUG-TS07 Multicall3 bounds & RPC URL redaction', 7, TRIALS, (rng) => {
    const callsCount = rng.int(1, 5);
    const calls = Array.from({ length: callsCount }, () => ({
      target: rng.evmAddress(),
      allowFailure: rng.bool(),
      callData: '0x' + rng.hex(rng.int(4, 36)),
    }));
    const encodedCall = encodeMulticall3Aggregate3(calls);
    assert.ok(encodedCall.startsWith('0x82ad56cb'));

    const attackKind = rng.int(0, 5);
    let evilHex = '';
    if (attackKind === 0) {
      evilHex = '0x' + 'zz'.repeat(rng.int(64, 128));
    } else if (attackKind === 1) {
      evilHex = '0x' + rng.hex(rng.int(64, 100)) + 'a';
    } else if (attackKind === 2) {
      const hugeCount = BigInt(rng.int(1001, 100_000)).toString(16).padStart(64, '0');
      evilHex = '0x' + (32n).toString(16).padStart(64, '0') + hugeCount + '00'.repeat(64);
    } else if (attackKind === 3) {
      const hugeOff = BigInt(rng.int(10_000, 1_000_000)).toString(16).padStart(64, '0');
      evilHex = '0x' + hugeOff + '00'.repeat(64);
    } else if (attackKind === 4) {
      evilHex = '0x' + rng.hex(rng.int(0, 63));
    } else {
      const off32 = (32n).toString(16).padStart(64, '0');
      const count1 = (1n).toString(16).padStart(64, '0');
      const badElemOff = (999_999n).toString(16).padStart(64, '0');
      evilHex = '0x' + off32 + count1 + badElemOff;
    }
    const decoded = decodeMulticall3Aggregate3(evilHex);
    assert.deepEqual(decoded, [], `Malformed Multicall3 payload (kind=${attackKind}) MUST return []`);

    const secret = 'sk_live_' + rng.hex(16);
    const host = rng.pick([
      'eth-mainnet.g.alchemy.com',
      'mainnet.helius-rpc.com',
      'base-mainnet.infura.io',
      'rpc.ankr.com',
    ]);
    const urlPattern = rng.int(0, 3);
    const rawUrl =
      urlPattern === 0
        ? `https://${host}/v2/${secret}`
        : urlPattern === 1
        ? `https://${host}/?api-key=${secret}#frag_${secret}`
        : urlPattern === 2
        ? `https://user:${secret}@${host}:8545/rpc/${secret}`
        : `https://${host}/eth/${secret}?token=${secret}`;
    const redacted = redactRpcUrl(rawUrl);
    assert.equal(redacted.includes(secret), false, `Secret leaked in redacted URL: ${redacted}`);
    assert.ok(redacted.startsWith(`https://${host}`), `Host must remain readable: ${redacted}`);
  });
});

// =============================================================================
// BUG-TS08 (09ea3b6, 2d7d08f): CSV formula injection & untrusted token metadata sanitization
// =============================================================================

test(`BUG-TS08 (09ea3b6, 2d7d08f): CSV formula injection neutralization & token metadata prompt-injection scrubbing (${TRIALS} trials)`, async () => {
  const FORMULA_TRIGGERS = ['=', '+', '-', '@', '\t', '\r', '  =', '\t+', '\n=cmd|', '   @SUM(1+1)'];
  const BIDI_AND_CTRL = ['\u0000', '\u0007', '\u001b', '\u007f', '\u200b', '\u202e', '\u2066', '\ufeff'];

  await forAll('BUG-TS08 CSV injection & metadata sanitization', 8, TRIALS, (rng) => {
    const trigger = rng.pick(FORMULA_TRIGGERS);
    const payload = `${trigger}HYPERLINK("https://evil.com","click")\r\n"INJECTED"\u0000${rng.hex(4)}`;
    const cell = sanitizeCsvCell(payload);

    assert.ok(cell.startsWith('"') && cell.endsWith('"'), 'CSV cell must be quoted');
    assert.equal(/[\r\n\u0000]/.test(cell), false, 'CSV cell must never contain raw CR/LF/NUL');
    const unquoted = cell.slice(1, -1).replaceAll('""', '"');
    assert.ok(
      unquoted.startsWith("'"),
      `Formula payload "${payload}" MUST be neutralized with leading apostrophe, got: ${cell}`
    );

    const csv = formatBurnReceiptCsv([
      {
        chain: 'ethereum',
        symbol: payload,
        tokenAddress: rng.evmAddress(),
        amount: '100',
        status: 'burned',
        burnSink: '0x000000000000000000000000000000000000dEaD',
        reason: payload,
      },
    ]);
    const lines = csv.split('\n');
    assert.equal(lines.length, 2, 'CSV must have strictly header + 1 data row (no row splitting)');
    assert.equal(lines[0], BURN_RECEIPT_CSV_HEADER);

    const dirty = `${rng.pick(BIDI_AND_CTRL)}USD₮${rng.pick(BIDI_AND_CTRL)}<script>${rng.hex(30)}`;
    const sym = sanitizeTokenSymbol(dirty);
    assert.ok(sym.length > 0 && sym.length <= 16);
    assert.equal(/^[A-Za-z0-9.$_-]+$/.test(sym), true, `Unsafe symbol char leaked: ${sym}`);
    assert.ok(sym.startsWith('USDT'), `USD₮ must normalize to USDT: ${sym}`);

    const name = sanitizeTokenName(dirty);
    assert.ok(name.length > 0 && name.length <= 48);
    assert.equal(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/.test(name), false);

    const maxLen = rng.int(16, 120);
    const free = sanitizeFreeText(dirty, maxLen);
    assert.ok(free.length <= maxLen);
    assert.equal(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/.test(free), false);
  });
});

// =============================================================================
// BUG-TS09 (ae22433, 6510e1b): Rate-limiter X-Forwarded-For / Bearer spoofing & bounded window
// =============================================================================

test(`BUG-TS09 (ae22433, 6510e1b): Rate-limiter ignores spoofed Bearer/leftmost-XFF/Fly-Client-IP & bounds keys (${TRIALS} trials)`, async () => {
  await forAll('BUG-TS09 rate-limiter anti-spoofing', 9, TRIALS, (rng) => {
    const realClientIp = `203.0.113.${rng.int(1, 254)}`;
    const spoofedIp1 = `198.51.100.${rng.int(1, 254)}`;
    const spoofedIp2 = `192.0.2.${rng.int(1, 254)}`;
    const randomBearer1 = `Bearer evil_${rng.hex(16)}`;
    const randomBearer2 = `Bearer evil_${rng.hex(16)}`;

    const mkReq = (headers: Record<string, string>, remoteAddress = realClientIp) =>
      ({
        headers,
        socket: { remoteAddress },
      }) as unknown as IncomingMessage;

    const k1 = extractRateLimitKey(mkReq({ authorization: randomBearer1 }), false);
    const k2 = extractRateLimitKey(mkReq({ authorization: randomBearer2 }), false);
    assert.equal(k1, `ip:${realClientIp}`);
    assert.equal(k1, k2, 'Unverified Bearer rotation MUST NOT bypass rate limit');

    const kNoProxy = extractRateLimitKey(
      mkReq({ 'x-forwarded-for': `${spoofedIp1}, ${spoofedIp2}`, 'fly-client-ip': spoofedIp1 }),
      false
    );
    assert.equal(kNoProxy, `ip:${realClientIp}`);

    const kProxyA = extractRateLimitKey(
      mkReq({ 'x-forwarded-for': `${spoofedIp1}, ${realClientIp}`, 'fly-client-ip': spoofedIp2 }),
      true,
      { trustFlyClientIp: false }
    );
    const kProxyB = extractRateLimitKey(
      mkReq({ 'x-forwarded-for': `${spoofedIp2}, ${spoofedIp1}, ${realClientIp}` }),
      true,
      { trustFlyClientIp: false }
    );
    assert.equal(kProxyA, `ip:${realClientIp}`);
    assert.equal(kProxyA, kProxyB, 'Prepending spoofed XFF IPs MUST NOT change bucket key');

    let now = 1_700_000_000_000;
    const maxRequests = rng.int(1, 10);
    const windowMs = 1_000 * rng.int(1, 30);
    const limiter = new SlidingWindowRateLimiter({
      enabled: true,
      maxRequests,
      windowMs,
      maxKeys: 100,
      nowMs: () => now,
    });
    for (let i = 0; i < maxRequests; i++) {
      assert.equal(limiter.consume(kProxyA).allowed, true);
    }
    assert.equal(limiter.consume(kProxyA).allowed, false, 'Request maxRequests+1 MUST be blocked');
    now += windowMs + 1;
    assert.equal(limiter.consume(kProxyA).allowed, true, 'Bucket must recover after windowMs');
  });
});

// =============================================================================
// BUG-TS10 (fa27ee8, b6ef7a5, 5cec3a2, 18a5bc5): ROI monotonicity, spoof USDC, haircut & relayer break-even
// =============================================================================

test(`BUG-TS10 (fa27ee8, b6ef7a5, 5cec3a2): Canonical USDC anti-spoof, haircut gate, batch ROI monotonicity & relayer break-even (${TRIALS} trials)`, async () => {
  await forAll('BUG-TS10 ROI & relayer solvency invariants', 10, TRIALS, (rng) => {
    const chain = rng.pick(ALL_EVM_CHAINS);
    const fakeUsdcAddr = rng.evmAddress();
    const canonicalUsdc = EVM_CHAINS[chain].usdcAddress;
    if (fakeUsdcAddr.toLowerCase() !== canonicalUsdc.toLowerCase()) {
      const spoofAsset = makeScannedAsset({
        chain,
        address: fakeUsdcAddr,
        symbol: 'USDC',
        kind: 'erc20',
        action: 'SELL_AND_BRIDGE',
      });
      assert.equal(
        isCanonicalDirectUsdc(spoofAsset),
        false,
        'Spoofed ERC-20 USDC must NOT bypass DEX slippage as canonical direct USDC'
      );
      const realAsset: ScannedAsset = { ...spoofAsset, address: canonicalUsdc };
      assert.equal(isCanonicalDirectUsdc(realAsset), true);
    }

    const gross = 5 + rng.float() * 500;
    const capPct = rng.int(10, 50);
    const badQuoteOut = gross * (1 - (capPct + 5) / 100);
    const hcFail = evaluateLiveQuoteHaircut({
      grossUsd: gross,
      quoteOutUsd: badQuoteOut,
      actualGasUsd: 0.1,
      maxHaircutPct: capPct,
    });
    assert.equal(hcFail.passed, false, 'Haircut above cap MUST fail closed');
    assert.equal(
      evaluateLiveQuoteHaircut({ grossUsd: Number.NaN, quoteOutUsd: 10, actualGasUsd: 0.1 }).passed,
      false,
      'NaN grossUsd MUST fail closed'
    );

    const sponsoredGasUsd = Number((0.5 + rng.float() * 5).toFixed(2));
    const hugeMaxReimb = sponsoredGasUsd * 5;
    // 3a. 0% protocol fee at-cost mode: reimbursement is capped at actual outlay G -> net margin == 0 (never phantom profit!)
    const beZero = computeRelayerBreakEven({
      grossUsd: 100,
      protocolFeeBps: 0,
      sponsoredGasUsd,
      maxGasReimbursementUsd: hugeMaxReimb,
      l1DataFeeUsd: 0.05,
      fixedRelayerOverheadUsd: 0.02,
    });
    assert.ok(beZero.relayerNetMarginUsd <= 0.01, 'At 0% fee, capped reimbursement cannot create phantom profit');
    assert.equal(
      beZero.requiredRelayerCoverageUsd,
      Math.round(beZero.effectiveRelayerCostUsd * RELAYER_BREAK_EVEN_MULTIPLIER * 100) / 100
    );

    // 3b. Paid fee tier (25 bps) with tiny grossUsd: even with 5x maxGasReimbursementUsd safety cap,
    //     effective reimbursement is capped at G, so protocolFeeUsd < 0.5*G MUST fail 1.5x break-even!
    const bePaidTiny = computeRelayerBreakEven({
      grossUsd: 10, // 25 bps of $10 = $0.03 << 0.5 * sponsoredGasUsd (>= $0.25)
      protocolFeeBps: 25,
      sponsoredGasUsd,
      maxGasReimbursementUsd: hugeMaxReimb,
      l1DataFeeUsd: 0.05,
      fixedRelayerOverheadUsd: 0.02,
    });
    assert.equal(
      bePaidTiny.isRelayerProfitable,
      false,
      'Huge maxGasReimbursementUsd cap MUST NOT mask below-1.5x break-even margin'
    );

    const items: ScannedAsset[] = Array.from({ length: rng.int(2, 6) }, (_, idx) => {
      const g = Number((0.05 + rng.float() * 50).toFixed(2));
      const gas = Number((0.05 + rng.float() * 4).toFixed(2));
      const a = makeScannedAsset({
        id: `a:${idx}`,
        chain: 'ethereum',
        address: rng.evmAddress(),
        symbol: `TOK${idx}`,
        name: `Token ${idx}`,
        decimals: 18,
        grossUsd: g,
        priceUsd: g,
        estimatedGasUsd: gas,
        batchedGasUsd: Number((gas * 0.6).toFixed(2)),
        estimatedSlippageUsd: Number((g * 0.02).toFixed(2)),
        action: 'SELL_AND_BRIDGE',
      });
      const evaled = evaluateAssetRoi(a, { protocolFeeBps: 0, isBatched: true });
      return { ...a, netRoiUsd: evaled.netRoiUsd };
    });

    const { kept, lowEfficiency, prunedNegativeRoi, evaluations } = pruneNegativeRoiAssets(items, {
      protocolFeeBps: 0,
    });
    const evalById = new Map(evaluations.map((e) => [e.assetId, e]));
    for (const p of prunedNegativeRoi) {
      const ev = evalById.get(p.id)!;
      assert.equal(ev.roiVerdict, 'negative_roi');
      assert.ok(
        ev.netRoiUsd <= 0 || ev.effectiveCostPct >= 65,
        `Pruned item must have netRoiUsd <= 0 or effectiveCostPct >= 65% (got net=${ev.netRoiUsd}, cost=${ev.effectiveCostPct}%)`
      );
    }
    for (const k of kept) {
      const ev = evalById.get(k.id)!;
      assert.equal(ev.roiVerdict, 'worth_it');
      assert.ok(ev.netRoiUsd > 0.25 && ev.effectiveCostPct < 35);
    }
    // Strictly negative-net items (netRoiUsd <= 0) MUST all be pruned (never kept or low_efficiency)
    for (const survivor of [...kept, ...lowEfficiency]) {
      const ev = evalById.get(survivor.id)!;
      assert.ok(ev.netRoiUsd > 0, `Strictly negative-ROI item leaked into surviving batch: ${ev.netRoiUsd}`);
    }
    // Batch monotonicity: removing all strictly negative-net items never reduces total batch net USD
    const allNet = evaluations.reduce((s, e) => s + e.netRoiUsd, 0);
    const nonNegativeNet = evaluations.filter((e) => e.netRoiUsd > 0).reduce((s, e) => s + e.netRoiUsd, 0);
    assert.ok(
      nonNegativeNet >= allNet - 1e-9,
      `Dropping strictly negative-ROI items must never reduce batch net USD (${nonNegativeNet} < ${allNet})`
    );
  });
});

// =============================================================================
// BUG-TS11 (b5736ef, 8504e82, ec385d1, ae22433): Solana USDC ATA PDA, CCTP V2 fee cap,
//          & Solana empty-ATA CloseAccount safety guards
// =============================================================================

test(`BUG-TS11 (b5736ef, 8504e82, ae22433): Solana USDC ATA PDA != raw owner, CCTP V2 50bps cap & CloseAccount guards (${TRIALS} trials)`, async () => {
  await forAll('BUG-TS11 Solana ATA PDA, CCTP V2 cap & CloseAccount guards', 11, TRIALS, (rng) => {
    const ownerPk = rng.solanaKeypairPubkey();
    const ownerStr = ownerPk.toBase58();

    const ata1 = deriveSolanaUsdcAta(ownerStr);
    const ata2 = deriveSolanaUsdcAta(ownerStr);
    assert.equal(ata1.toBase58(), ata2.toBase58(), 'ATA derivation must be deterministic');
    assert.equal(PublicKey.isOnCurve(ata1.toBytes()), false, 'ATA must be an off-curve PDA');
    const ownerBytes32 = solanaAddressToBytes32(ownerStr);
    const ataBytes32 = solanaOwnerToUsdcAtaBytes32(ownerStr);
    assert.notEqual(ataBytes32, ownerBytes32, 'CCTP mintRecipient ATA bytes32 must NEVER equal raw owner pubkey');

    const amountRaw = rng.bigIntRange(10_000n, 100_000_000_000n);
    const absurdFeeBps = rng.int(CCTP_V2_MAX_FEE_BPS_SAFETY_CAP + 1, 5_000);
    const maxFeeRaw = computeCctpV2MaxFeeRaw(amountRaw, absurdFeeBps);
    const ceilingRaw = (amountRaw * BigInt(CCTP_V2_MAX_FEE_BPS_SAFETY_CAP) + 9_999n) / 10_000n;
    assert.ok(
      maxFeeRaw <= ceilingRaw && maxFeeRaw < amountRaw,
      `CCTP V2 maxFee (${maxFeeRaw}) exceeded safety cap (${ceilingRaw})`
    );

    const tokenAcc = rng.solanaKeypairPubkey().toBase58();
    const baseValid: ReclaimableSolanaTokenAccount = {
      tokenAccount: tokenAcc,
      mint: rng.solanaKeypairPubkey().toBase58(),
      owner: ownerStr,
      programId: rng.bool() ? SOLANA_TOKEN_PROGRAM_ID.toBase58() : SOLANA_TOKEN_2022_PROGRAM_ID.toBase58(),
      programKind: 'spl-token',
      amount: '0',
      uiAmount: 0,
      decimals: 6,
      state: 'initialized',
      frozen: false,
      closeable: true,
      closeAuthority: null,
      rentLamports: 2_039_280,
      rentSol: 0.00203928,
    };

    const ok = assertAccountSafeToClose(baseValid, ownerStr);
    assert.equal(ok.tokenAccountPubkey.toBase58(), tokenAcc);

    const fault = rng.int(0, 6);
    if (fault === 0) {
      assert.throws(() => assertAccountSafeToClose({ ...baseValid, tokenAccount: ownerStr }, ownerStr));
    } else if (fault === 1) {
      assert.throws(() =>
        assertAccountSafeToClose({ ...baseValid, programId: rng.solanaKeypairPubkey().toBase58() }, ownerStr)
      );
    } else if (fault === 2) {
      assert.throws(() =>
        assertAccountSafeToClose({ ...baseValid, owner: rng.solanaKeypairPubkey().toBase58() }, ownerStr)
      );
    } else if (fault === 3) {
      assert.throws(() =>
        assertAccountSafeToClose({ ...baseValid, closeAuthority: rng.solanaKeypairPubkey().toBase58() }, ownerStr)
      );
    } else if (fault === 4) {
      assert.throws(() => assertAccountSafeToClose({ ...baseValid, frozen: true }, ownerStr));
    } else if (fault === 5) {
      assert.throws(() => assertAccountSafeToClose({ ...baseValid, closeable: false }, ownerStr));
    } else {
      assert.throws(() =>
        assertAccountSafeToClose({ ...baseValid, amount: String(rng.int(1, 1_000_000)) }, ownerStr)
      );
    }
  });
});

// =============================================================================
// BUG-TS12 (b5736ef, ae22433, 6b54aea): Relayer calldata binding, EIP-2 low-s split/reject,
//          FlashUnwind EIP-712 sensitivity, & relayer chain caps
// =============================================================================

test(`BUG-TS12 (b5736ef, ae22433, 6b54aea): Relayer calldata-intent binding, EIP-2 low-s rejection, FlashUnwind EIP-712 binding & chain caps (${TRIALS} trials)`, async () => {
  await forAll('BUG-TS12 relayer binding & EIP-712 / EIP-2 low-s', 12, TRIALS, (rng) => {
    const rBig = rng.bigIntRange(1n, SECP256K1_HALF_N);
    const lowS = rng.bigIntRange(1n, SECP256K1_HALF_N);
    const highS = SECP256K1_N - lowS;
    const vByte = rng.bool() ? 27 : 28;
    const lowSig =
      '0x' +
      rBig.toString(16).padStart(64, '0') +
      lowS.toString(16).padStart(64, '0') +
      vByte.toString(16).padStart(2, '0');
    const highSig =
      '0x' +
      rBig.toString(16).padStart(64, '0') +
      highS.toString(16).padStart(64, '0') +
      (vByte === 27 ? 28 : 27).toString(16).padStart(2, '0');

    const splitOk = splitEcdsaSignature(lowSig);
    assert.equal(splitOk.v, vByte);
    assert.throws(() => splitEcdsaSignature(highSig), /high-s|malleab/i);
    assert.throws(() =>
      recoverSignerFromDigest('0x' + rng.hex(32), {
        v: vByte,
        r: '0x' + rBig.toString(16).padStart(64, '0'),
        s: '0x' + highS.toString(16).padStart(64, '0'),
      })
    );

    // 2. Relayer Permit2 calldata MUST bind strictly to tracked intent (any tampered field fails closed)
    const userAddress = rng.evmAddress();
    const feeRecipient = rng.evmAddress();
    const solDest = rng.solanaKeypairPubkey().toBase58();
    const grossUsd = 50 + rng.int(1, 500);
    const usdcAsset = makeScannedAsset({
      chain: 'base',
      address: EVM_CHAINS.base.usdcAddress,
      symbol: 'USDC',
      decimals: 6,
      rawBalance: (BigInt(grossUsd) * 1_000_000n).toString(),
      uiBalance: grossUsd,
      grossUsd,
      action: 'BRIDGE_DIRECT_USDC',
      permit2Approved: true,
    });

    const plan = buildGaslessSweepIntent({
      chain: 'base',
      assets: [usdcAsset],
      userAddress,
      solanaDestination: solDest,
      protocolFeeBps: 25,
      feeRecipientEvm: feeRecipient,
      preferredMode: 'permit2_batch',
    });

    const validCalldata = encodePermit2SweepCalldata({
      plan,
      signature: lowSig,
      gasReimbursementUsdc: '0',
    });
    assert.ok(validCalldata.startsWith(RELAYER_ALLOWED_SELECTORS.sweepWithPermit2Batch));

    const tracked = {
      mode: 'permit2_batch' as const,
      userAddress,
      solanaRecipient: plan.solanaMintRecipientBytes32,
      feeRecipient,
      feeBps: plan.protocolFeeBps,
      nonce: plan.nonce,
      deadline: plan.deadline,
      minNetUsdcOut: plan.minNetUsdcOut,
      maxGasReimbursementUsdc: plan.maxGasReimbursementUsdc,
      swapsHash: plan.swapsHash,
      usdcAddress: EVM_CHAINS.base.usdcAddress,
      cctpMessenger: EVM_CHAINS.base.cctpTokenMessenger ?? rng.evmAddress(),
    };

    const validRes = verifyRelayerCalldataMatchesIntent(tracked, validCalldata, lowSig);
    assert.equal(validRes.ok, true, `Valid Permit2 calldata rejected: ${!validRes.ok ? validRes.reason : ''}`);

    const tamperKind = rng.int(0, 5);
    const tamperedTracked = { ...tracked };
    let tamperedCalldata = validCalldata;
    if (tamperKind === 0) {
      tamperedCalldata = '0xdeadbeef' + validCalldata.slice(10);
    } else if (tamperKind === 1) {
      tamperedTracked.solanaRecipient = '0x' + rng.hex(32);
    } else if (tamperKind === 2) {
      tamperedTracked.nonce = String(BigInt(tracked.nonce) + 1n);
    } else if (tamperKind === 3) {
      tamperedTracked.minNetUsdcOut = String(BigInt(tracked.minNetUsdcOut) + 1n);
    } else if (tamperKind === 4) {
      tamperedTracked.feeRecipient = rng.evmAddress();
    } else {
      tamperedTracked.deadline = tracked.deadline + 1;
    }
    const tamperedRes = verifyRelayerCalldataMatchesIntent(tamperedTracked, tamperedCalldata, lowSig);
    assert.equal(tamperedRes.ok, false, `Tampered calldata (kind=${tamperKind}) MUST fail verification`);

    // 3. FlashUnwind EIP-712 digest binds chainId against cross-chain replay
    const chain = rng.pick(ALL_EVM_CHAINS);
    const deadlineBig = BigInt(tracked.deadline);
    const paramsHash = hashUniversalUnwindParams({
      flashProviderKind: FLASH_PROVIDER_KIND.MORPHO_BLUE,
      flashProvider: rng.evmAddress(),
      lendingKind: LENDING_PROTOCOL_KIND.AAVE_V3,
      lendingMarket: rng.evmAddress(),
      debtAsset: rng.evmAddress(),
      debtAmount: rng.bigIntRange(1n, 10n ** 24n),
      collaterals: [],
      swaps: [],
      recipient: userAddress,
      minDebtSurplus: rng.bigIntRange(0n, 10n ** 20n),
      deadline: deadlineBig,
    });
    const baseDigest = computeSponsoredFlashUnwindDigest({
      chainId: EVM_CHAINS[chain].chainId,
      verifyingContract: feeRecipient,
      user: userAddress,
      recipient: userAddress,
      paramsHash,
      maxGasReimbursement: 1_000_000n,
      nonce: BigInt(tracked.nonce),
      deadline: deadlineBig,
    }).digest;
    const altChainDigest = computeSponsoredFlashUnwindDigest({
      chainId: EVM_CHAINS[chain].chainId + 1,
      verifyingContract: feeRecipient,
      user: userAddress,
      recipient: userAddress,
      paramsHash,
      maxGasReimbursement: 1_000_000n,
      nonce: BigInt(tracked.nonce),
      deadline: deadlineBig,
    }).digest;
    assert.notEqual(baseDigest, altChainDigest, 'EIP-712 digest MUST bind chainId against cross-chain replay');

    // 4. Relayer gas/fee caps strictly positive on every chain
    const caps = getChainRelayerCaps(chain);
    assert.ok(caps.maxGasLimit > 0n && caps.maxFeeCapWei > 0n);
  });
});

// =============================================================================
// BUG-TS13 (0ef1ab6, 09ea3b6, b6ef7a5): Mandate caps/expiry/revocation & JobStore integrity
// =============================================================================

test(`BUG-TS13 (0ef1ab6, b6ef7a5): Mandate engine caps/revocation/destination binding & JobStore status/poller integrity (${TRIALS} trials)`, async () => {
  await forAll('BUG-TS13 Mandate & JobStore integrity', 13, TRIALS, (rng) => {
    const engine = new TurgaliumAgentEngine();
    const owner = rng.evmAddress();
    const solDest = rng.solanaKeypairPubkey().toBase58();
    const maxPerTxUsd = 20 + rng.int(1, 200);
    const dailyCapUsd = maxPerTxUsd + rng.int(50, 500);

    const mandate = engine.createMandate({
      name: 'prop-agent',
      ownerAddress: owner,
      lockedSolanaRecipient: solDest,
      allowedActions: ['bridge_solana', 'defi_withdraw'],
      maxPerTxUsd,
      dailyCapUsd,
      maxFeeBps: 50,
      minNetOutBps: 9000,
      durationDays: 1,
    });

    assert.equal(mandate.allowedActionsMask, computeActionsMask(['bridge_solana', 'defi_withdraw']));
    assert.equal(mandate.active, true);

    engine.revokeMandate(mandate.mandateId);
    assert.equal(engine.getMandate(mandate.mandateId)?.active, false);

    const invalidStatus = rng.pick(['hacked', 'completed', '__proto__', '', 'LANDED', 'success']);
    assert.throws(
      () => sanitizeLegPatch({ status: invalidStatus as never }),
      /Invalid leg status/i
    );
    const cleanPatch = sanitizeLegPatch({
      status: rng.pick([
        'queued',
        'preparing',
        'signing',
        'confirming',
        'relaying',
        'attested',
        'landed',
        'failed',
        'skipped',
      ]),
      statusText: 'ok',
    });
    assert.ok(typeof cleanPatch.status === 'string');

    const pollIntervalMs = rng.int(500, 15_000);
    const ethCctpAttempts = computePollerMaxAttempts(
      'ethereum',
      { provider: 'circle_cctp', requiresSolanaClaim: true },
      pollIntervalMs
    );
    assert.ok(
      Number.isFinite(ethCctpAttempts) && ethCctpAttempts * pollIntervalMs >= ETHEREUM_CCTP_POLL_WINDOW_MS,
      'Ethereum CCTP poller window must cover full Iris finality'
    );
  });
});

// =============================================================================
// BUG-TS14 (dd02fe4, 07878cc, 18a5bc5): Frontend XSS escapeHtml/safeHttpUrl &
//          Solana pre-sign TransferWithSeed (opcode 11) / foreign SOL transfer rejection
// =============================================================================

const appJsSrc = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
const escapeHtmlMatch = appJsSrc.match(/function escapeHtml\([\s\S]*?\n\}/);
const safeHttpUrlMatch = appJsSrc.match(/function safeHttpUrl\([\s\S]*?\n\}/);
assert.ok(escapeHtmlMatch && safeHttpUrlMatch, 'public/app.js must define escapeHtml and safeHttpUrl');
const appSandbox: { escapeHtml?: (s: unknown) => string; safeHttpUrl?: (u: unknown) => string | null; URL: typeof URL } = {
  URL,
};
vm.runInNewContext(`${escapeHtmlMatch[0]}\n${safeHttpUrlMatch[0]}`, appSandbox);

class PropMockWindow extends EventTarget {
  location = { origin: 'http://127.0.0.1:3456' };
  localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  [key: string]: unknown;
}
if (!(globalThis as unknown as { window?: unknown }).window) {
  (globalThis as unknown as { window: PropMockWindow }).window = new PropMockWindow();
}
const walletsMod = (await import(pathToFileURL(path.resolve('public/wallets.js')).href)) as {
  connectSolanaWallet: (opts?: Record<string, unknown>) => Promise<{ address: string; walletName: string }>;
  disconnectSolanaWallet: () => void;
  signAndSendSolanaVersionedTx: (base64Tx: string, opts?: Record<string, unknown>) => Promise<unknown>;
};

test(`BUG-TS14 (dd02fe4, 07878cc, 18a5bc5): Frontend XSS escapeHtml/safeHttpUrl & Solana pre-sign blocks TransferWithSeed (opcode 11) & foreign SOL transfers (${TRIALS} trials)`, async () => {
  const XSS_SCHEMES = [
    'javascript:alert(1)',
    'JAVASCRIPT:fetch("//evil.com")',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'http://insecure.example/tx/0x1',
    '//protocol-relative.evil.com/phish',
    'https://user:pass@evil.com/phish',
    'https://user@evil.com/phish',
    'file:///etc/passwd',
    'blob:https://evil.com/123',
  ];

  const win = (globalThis as unknown as { window: PropMockWindow }).window;
  const connectedUser = new PublicKey('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin');
  win.phantom = {
    solana: {
      isPhantom: true,
      publicKey: { toBase58: () => connectedUser.toBase58() },
      connect: async () => ({ publicKey: { toBase58: () => connectedUser.toBase58() } }),
      disconnect: async () => {},
      signAndSendTransaction: async () => ({ signature: 'SHOULD_NEVER_SIGN' }),
    },
  };
  await walletsMod.connectSolanaWallet({ walletId: 'legacy-phantom' });

  try {
    await forAll('BUG-TS14 XSS & Solana TransferWithSeed pre-sign guards', 14, TRIALS, async (rng) => {
      const rawXss = `<img src=x onerror="${rng.hex(4)}" title='${rng.hex(4)}'>&<script>${rng.hex(4)}</script>`;
      const escaped = appSandbox.escapeHtml!(rawXss);
      assert.equal(/[<>"']/.test(escaped), false, `Unescaped HTML char in escapeHtml output: ${escaped}`);

      const evilUrl = rng.pick(XSS_SCHEMES) + `?r=${rng.hex(4)}`;
      assert.equal(
        appSandbox.safeHttpUrl!(evilUrl),
        null,
        `Malicious URL MUST be rejected by safeHttpUrl: ${evilUrl}`
      );
      const safeUrl = `https://solscan.io/tx/${rng.hex(16)}`;
      assert.ok(appSandbox.safeHttpUrl!(safeUrl)?.startsWith('https://solscan.io/tx/'));

      const attackerPk = rng.solanaKeypairPubkey();
      const isOpcode11 = rng.bool();
      let maliciousIx: TransactionInstruction;
      if (isOpcode11) {
        const data = Buffer.alloc(4 + 8 + 8 + 4 + 32);
        data.writeUInt32LE(11, 0);
        data.writeBigUInt64LE(BigInt(rng.int(1000, 1_000_000)), 4);
        maliciousIx = new TransactionInstruction({
          programId: SystemProgram.programId,
          keys: [
            { pubkey: connectedUser, isSigner: false, isWritable: true },
            { pubkey: connectedUser, isSigner: true, isWritable: false },
            { pubkey: attackerPk, isSigner: false, isWritable: true },
          ],
          data,
        });
      } else {
        maliciousIx = SystemProgram.transfer({
          fromPubkey: connectedUser,
          toPubkey: attackerPk,
          lamports: rng.int(1_000, 5_000_000),
        });
      }

      const jupIx = new TransactionInstruction({
        programId: new PublicKey('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'),
        keys: [{ pubkey: connectedUser, isSigner: true, isWritable: true }],
        data: Buffer.from([1, 2, 3, 4]),
      });

      const msgV0 = new TransactionMessage({
        payerKey: connectedUser,
        recentBlockhash: VALID_SOLANA_BLOCKHASH,
        instructions: [jupIx, maliciousIx],
      }).compileToV0Message();
      const txB64 = Buffer.from(new VersionedTransaction(msgV0).serialize()).toString('base64');

      await assert.rejects(
        () => walletsMod.signAndSendSolanaVersionedTx(txB64, { flow: 'jupiter_yield' }),
        isOpcode11 ? /transferWithSeed|opcode 11|Pre-sign check failed/i : /Pre-sign check failed/i
      );
    });
  } finally {
    walletsMod.disconnectSolanaWallet();
    delete win.phantom;
  }
});

// =============================================================================
// BUG-TS15 (b874ba2, 1301b3d, 18a5bc5): Router target anti-phishing, DeFi protocol target allowlist,
//          & dynamic native gas reserve safety floor
// =============================================================================

test(`BUG-TS15 (b874ba2, 1301b3d, 18a5bc5): Router target anti-phishing, DeFi protocol allowlists & dynamic gas reserve floor (${TRIALS} trials)`, async () => {
  const DEAD_BURN_ADDR = '0x000000000000000000000000000000000000dEaD';

  await forAll('BUG-TS15 router & DeFi target allowlists + gas reserve floor', 15, TRIALS, (rng) => {
    const userAddress = rng.evmAddress();
    const tokenAddr = rng.evmAddress();
    const routerAddr = rng.evmAddress();

    // 1. validateRouterCallTarget blocks zero, dead burn, self-call, token contract, and malformed/empty calldata
    assert.equal(
      validateRouterCallTarget({ to: ZERO_EVM_ADDRESS, data: '0x12345678', userAddress }).valid,
      false
    );
    assert.equal(
      validateRouterCallTarget({ to: DEAD_BURN_ADDR, data: '0x12345678', userAddress }).valid,
      false,
      'Dead burn address must never be accepted as router'
    );
    assert.equal(
      validateRouterCallTarget({ to: userAddress, data: '0x12345678', userAddress }).valid,
      false,
      'Self-call to userAddress must be blocked'
    );
    assert.equal(
      validateRouterCallTarget({ to: tokenAddr, data: '0x12345678', userAddress, tokenAddresses: [tokenAddr] }).valid,
      false,
      'Calling token contract directly as router must be blocked'
    );
    const badData = rng.pick(['', '0x', '0x1234', '0x123456789', '0xzzzzzzzz']);
    assert.equal(
      validateRouterCallTarget({ to: routerAddr, data: badData, userAddress, requireCalldata: true }).valid,
      false,
      `Malformed/short calldata "${badData}" must be rejected`
    );

    // 2. validateTrustedProtocolTarget blocks untrusted random addresses for Aave V3 / Compound V3 / Balancer V2
    const chain = rng.pick(['ethereum', 'base', 'arbitrum', 'optimism', 'polygon', 'monad'] as EvmChainId[]);
    const fakeProto = rng.evmAddress();
    const protoId = rng.pick(['aave_v3', 'compound_v3', 'balancer_v2_lp'] as const);
    const check = validateTrustedProtocolTarget({
      chain,
      protocolId: protoId,
      assetAddress: tokenAddr,
      protocolAddress: fakeProto,
    });
    assert.equal(check.trusted, false, `Random address ${fakeProto} must never pass ${protoId} allowlist on ${chain}`);

    // 3. computeDynamicGasReserveWei strictly preserves >= 0 for gasSponsored and > 0 monotonically in gasPrice/txCount
    const gasPrice = rng.bigIntRange(100_000_000n, 100_000_000_000n);
    const txCount = rng.int(1, 5);
    const reserve1 = computeDynamicGasReserveWei(chain, gasPrice, txCount);
    const reserve2 = computeDynamicGasReserveWei(chain, gasPrice, txCount + 1);
    const sponsoredReserve = computeDynamicGasReserveWei(chain, gasPrice, txCount, { gasSponsored: true });
    assert.equal(sponsoredReserve, 0n);
    assert.ok(reserve1 > 0n && reserve2 >= reserve1, 'Gas reserve must be positive and monotonic in txCount');
  });
});

// =============================================================================
// BUG-TS16 (4f9aff5, 6510e1b, ae22433): RPC error classification (reverts never retried as transient;
//          429 / -32005 rate limits always detected)
// =============================================================================

test(`BUG-TS16 (4f9aff5, ae22433): RPC error classifier separates execution reverts from rate-limits & transient errors (${TRIALS} trials)`, async () => {
  const REVERT_MSGS = [
    'execution reverted',
    'execution reverted: ERC20: transfer amount exceeds balance',
    'VM Exception while processing transaction: revert',
    'invalid opcode: INVALID',
    'revert: Ownable: caller is not the owner',
  ];
  const RATELIMIT_MSGS = [
    '429 Too Many Requests',
    'rate limit exceeded',
    'compute units per second capacity exceeded',
    'too many requests',
  ];
  const TRANSIENT_MSGS = [
    'timeout exceeded',
    'temporarily unavailable',
    '503 Service Unavailable',
    '502 Bad Gateway',
    'over capacity - try again',
  ];

  await forAll('BUG-TS16 RPC error classification', 16, TRIALS, (rng) => {
    // FIXED: EIP-1474 code=3 reverts MUST return false for isTransientJsonRpcError & isRateLimitRpcError
    // even when revert hex data contains '429', '502', '503', or '504'!
    const embeddedStatus = rng.pick(['429', '502', '503', '504', '']);
    const revertTag = `${rng.hex(4)}${embeddedStatus}${rng.hex(2)}`;
    const revertErr = { code: 3, message: `${rng.pick(REVERT_MSGS)} (0x${revertTag})` };
    assert.equal(isEvmExecutionRevertError(revertErr), true, 'Execution revert must be recognized');
    assert.equal(isTransientJsonRpcError(revertErr), false, 'Execution revert must NEVER be misclassified as transient');
    assert.equal(isRateLimitRpcError(revertErr), false, 'Execution revert must NEVER be misclassified as rate-limit');

    const rlErr = rng.bool()
      ? { code: -32005, message: `limit ${rng.hex(4)}` }
      : { code: 429, message: `${rng.pick(RATELIMIT_MSGS)} ${rng.hex(4)}` };
    assert.equal(isRateLimitRpcError(rlErr), true, 'Rate-limit error must be recognized');

    const transErr = { code: -32000, message: `${rng.pick(TRANSIENT_MSGS)} ${rng.hex(4)}` };
    assert.equal(isTransientJsonRpcError(transErr), true, 'Transient network error must be recognized');
    assert.equal(isEvmExecutionRevertError(transErr), false, 'Transient error must not look like revert');
  });
});
