import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Keypair, PublicKey } from '@solana/web3.js';
import { keccak_256 } from '@noble/hashes/sha3';

import {
  COSMOS_HRP_TO_CHAIN,
  convertBits,
  crc16Xmodem,
  decodeBase58,
  decodeBase58Check,
  decodeBech32Strict,
  detectAddress,
  encodeBase58,
  encodeBase58Check,
  encodeBech32Strict,
  toChecksumEvmAddress,
  validateBitcoinAddress,
  validateCosmosAddress,
  validateEvmHexAddress,
  validateMoveAddress,
  validateTonAddress,
  validateTronAddress,
} from '../src/scanner/address.js';
import {
  DEAD_BURN_ADDRESS,
  DEFAULT_PROTOCOL_FEE_BPS,
  EVM_CHAINS,
  MAX_PROTOCOL_FEE_BPS,
  MIN_PROTOCOL_FEE_BPS,
  computePreservationFee,
  getProtocolFeeConfig,
  resolvePreservationFeeBps,
  resolveProtocolFeeBps,
} from '../src/scanner/chains.js';
import {
  classifyRoiVerdict,
  computeRelayerBreakEven,
  evaluateAssetRoi,
  evaluateChainBatchRoi,
  evaluateLiveQuoteHaircut,
  estimateLiquidityScaledSlippageUsd,
} from '../src/scanner/roi.js';
import {
  selectBestGasRefuelQuote,
  type GasRefuelQuoteRequest,
  type GasRefuelQuoteResult,
  type GasRefuelSourceChain,
} from '../src/execution/gas-refuel.js';
import {
  MIN_GAS_RESERVE_SAFETY_MULTIPLIER,
  ZERO_ADDRESS,
  computeDynamicGasReserveWei,
  computeTierScaledSlippageBps,
  runLiveParallelRouteAuction,
  validateRouterCallTarget,
  type AuctionProviderQuote,
} from '../src/execution/route-auction.js';
import {
  FLASH_PROVIDER_KIND,
  FLASH_UNWIND_SELECTORS,
  LENDING_PROTOCOL_KIND,
  SPONSORED_UNWIND_TYPEHASH_HEX,
  computeEip712DomainSeparator,
  computeSponsoredFlashUnwindDigest,
  encodeFlashUnwindMultiCalldata,
  encodeFlashUnwindSponsoredCalldata,
  encodeFlashUnwindUniversalCalldata,
  hashUniversalUnwindParams,
  recoverSignerFromDigest,
  splitEcdsaSignature,
} from '../src/defi/flash-unwind.js';
import {
  CCTP_MESSAGE_SENT_TOPIC,
  CCTP_V1_DEPOSIT_FOR_BURN_SELECTOR,
  CCTP_V2_DEPOSIT_FOR_BURN_SELECTOR,
  computeCctpV2MaxFeeRaw,
  deriveSolanaUsdcAta,
  encodeCctpDepositForBurn,
  extractAllCctpMessagesFromLogs,
  solanaOwnerToUsdcAtaBytes32,
} from '../src/bridge/cctp.js';
import { BoundedTtlCache, InFlightCoalescer } from '../src/server/cache.js';
import {
  SlidingWindowRateLimiter,
  buildRateLimitHeaders,
  extractRateLimitKey,
} from '../src/server/rate-limit.js';
import type { ScannedAsset } from '../src/scanner/types.js';

// =============================================================================
// Deterministic Seeded PRNG (Mulberry32) for Reproducible High-Run Properties
// =============================================================================

function createRng(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number =>
    min + Math.floor(next() * (max - min + 1));
  const bytes = (len: number): Uint8Array => {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = int(0, 255);
    return out;
  };
  const hex = (byteLen: number): string =>
    '0x' + Buffer.from(bytes(byteLen)).toString('hex');
  const pick = <T>(arr: readonly T[]): T => arr[int(0, arr.length - 1)];
  return { next, int, bytes, hex, pick };
}

function makeFakeReq(
  remoteAddress: string,
  headers: Record<string, string | string[] | undefined> = {}
): IncomingMessage {
  return {
    headers,
    socket: { remoteAddress },
  } as unknown as IncomingMessage;
}

function makeScannedAsset(overrides: Partial<ScannedAsset> = {}): ScannedAsset {
  return {
    id: 'base:0x1111111111111111111111111111111111111111',
    chain: 'base',
    chainName: 'Base',
    symbol: 'TKN',
    name: 'Token',
    address: '0x1111111111111111111111111111111111111111',
    decimals: 18,
    rawBalance: '1000000000000000000',
    uiBalance: 1,
    priceUsd: 100,
    grossUsd: 100,
    kind: 'erc20',
    liquidityUsd: 500_000,
    estimatedGasUsd: 0.05,
    batchedGasUsd: 0.02,
    estimatedSlippageUsd: 0.1,
    netUsdcSingle: 99.85,
    netUsdcBatched: 99.88,
    honeypotSafe: true,
    selectedByDefault: true,
    action: 'SELL_AND_BRIDGE',
    actionReason: 'liquid',
    ...overrides,
  };
}

// =============================================================================
// 1. Address Family Mutual Exclusion, Checksums & Canonical Normalization
// =============================================================================

test('PROP-ADDR-1: Base58 & Bech32/Bech32m bijective roundtrips (1000 random trials)', () => {
  const rng = createRng(0xadd1);
  for (let i = 0; i < 500; i++) {
    const len = rng.int(1, 40);
    const raw = rng.bytes(len);
    const enc = encodeBase58(raw);
    const dec = decodeBase58(enc);
    assert.ok(dec, 'decodeBase58 returned null');
    assert.deepEqual(Buffer.from(dec), Buffer.from(raw), 'Base58 roundtrip mismatch');

    if (len >= 2) {
      const b58c = encodeBase58Check(raw);
      const decC = decodeBase58Check(b58c);
      assert.ok(decC, 'decodeBase58Check returned null');
      assert.deepEqual(Buffer.from(decC.rawPayload), Buffer.from(raw), 'Base58Check roundtrip mismatch');
    }
  }

  const hrps = ['bc', 'cosmos', 'osmo', 'noble', 'celestia', 'inj', 'neutron'];
  for (let i = 0; i < 500; i++) {
    const hrp = rng.pick(hrps);
    const encType = i % 2 === 0 ? 'bech32' : 'bech32m';
    const payload = rng.bytes(i % 3 === 0 ? 32 : 20);
    const words = convertBits(Array.from(payload), 8, 5, true);
    assert.ok(words);
    const encoded = encodeBech32Strict(hrp, words, encType);
    const decoded = decodeBech32Strict(encoded);
    assert.ok(decoded, 'decodeBech32Strict returned null');
    assert.equal(decoded.hrp, hrp);
    assert.equal(decoded.encoding, encType);
    const roundtripBytes = convertBits(decoded.words, 5, 8, false);
    assert.deepEqual(roundtripBytes, Array.from(payload), 'Bech32 payload mismatch');
  }
});

test('PROP-ADDR-2: Strict pairwise family mutual exclusion & canonical idempotency across all 7 ecosystems (1200 addresses)', () => {
  const rng = createRng(0xadd2);
  const cosmosHrps = Object.keys(COSMOS_HRP_TO_CHAIN);

  const generateAddressForFamily = (kind: number): { addr: string; expectedFamily: string } => {
    switch (kind) {
      case 0: {
        // EVM EIP-55
        const raw = rng.hex(20);
        return { addr: toChecksumEvmAddress(raw), expectedFamily: 'evm' };
      }
      case 1: {
        // BTC P2PKH / P2SH / P2WPKH / P2WSH / P2TR
        const sub = rng.int(0, 4);
        if (sub === 0 || sub === 1) {
          const payload = new Uint8Array(21);
          payload[0] = sub === 0 ? 0x00 : 0x05;
          payload.set(rng.bytes(20), 1);
          return { addr: encodeBase58Check(payload), expectedFamily: 'btc' };
        }
        const witnessVer = sub === 4 ? 1 : 0;
        const progLen = sub === 2 ? 20 : 32;
        const progWords = convertBits(Array.from(rng.bytes(progLen)), 8, 5, true)!;
        const enc = encodeBech32Strict('bc', [witnessVer, ...progWords], witnessVer === 0 ? 'bech32' : 'bech32m');
        return { addr: enc, expectedFamily: 'btc' };
      }
      case 2: {
        // Tron Base58Check or 41-hex
        const payload = new Uint8Array(21);
        payload[0] = 0x41;
        payload.set(rng.bytes(20), 1);
        const addr = rng.int(0, 1) === 0 ? encodeBase58Check(payload) : Buffer.from(payload).toString('hex');
        return { addr, expectedFamily: 'tron' };
      }
      case 3: {
        // Cosmos Bech32 (20B or 32B)
        const hrp = rng.pick(cosmosHrps);
        const words = convertBits(Array.from(rng.bytes(rng.int(0, 1) === 0 ? 20 : 32)), 8, 5, true)!;
        return { addr: encodeBech32Strict(hrp, words, 'bech32'), expectedFamily: 'cosmos' };
      }
      case 4: {
        // TON friendly Base64URL/Base64 or raw
        const sub = rng.int(0, 2);
        const wc = rng.int(0, 1) === 0 ? 0 : -1;
        const hash = rng.bytes(32);
        if (sub === 0) {
          return { addr: `${wc}:${Buffer.from(hash).toString('hex')}`, expectedFamily: 'ton' };
        }
        const buf = Buffer.alloc(36);
        buf[0] = rng.int(0, 1) === 0 ? 0x11 : 0x51;
        buf.writeInt8(wc, 1);
        buf.set(hash, 2);
        const crc = crc16Xmodem(buf.subarray(0, 34));
        buf[34] = (crc >>> 8) & 0xff;
        buf[35] = crc & 0xff;
        const b64 = buf.toString('base64');
        const addr = sub === 1 ? b64.replace(/\+/g, '-').replace(/\//g, '_') : b64;
        return { addr, expectedFamily: 'ton' };
      }
      default: {
        // Move 64-hex (Sui/Aptos)
        return { addr: rng.hex(32), expectedFamily: 'sui' };
      }
    }
  };

  for (let i = 0; i < 1200; i++) {
    const kind = i % 6;
    const { addr, expectedFamily } = generateAddressForFamily(kind);

    // Check pairwise mutual exclusion across the 5 non-Move validators
    const matches: string[] = [];
    if (validateEvmHexAddress(addr).valid) matches.push('evm');
    if (validateBitcoinAddress(addr).valid) matches.push('btc');
    if (validateTronAddress(addr).valid) matches.push('tron');
    if (validateCosmosAddress(addr).valid) matches.push('cosmos');
    if (validateTonAddress(addr).valid) matches.push('ton');

    if (kind < 5) {
      assert.deepEqual(
        matches,
        [expectedFamily],
        `Cross-ecosystem collision on ${addr}: matched [${matches.join(',')}] expected [${expectedFamily}]`
      );
    } else {
      assert.equal(matches.length, 0, `64-hex Move address ${addr} collided with [${matches.join(',')}]`);
      assert.equal(validateMoveAddress(addr).valid, true);
    }

    // Unified detectAddress & idempotent canonical normalization
    const detected = detectAddress(addr);
    assert.ok(detected, `detectAddress returned null for valid ${expectedFamily} address ${addr}`);
    assert.equal(detected.family, expectedFamily);
    if (kind === 5) {
      assert.equal(detected.ambiguous, true);
      assert.deepEqual(detected.possibleFamilies, ['sui', 'aptos']);
      const disambAptos = detectAddress(addr, 'aptos');
      assert.equal(disambAptos?.family, 'aptos');
      assert.equal(disambAptos?.ambiguous, false);
    } else {
      assert.equal(detected.ambiguous, false);
    }

    const secondPass = detectAddress(detected.normalized, kind === 5 ? 'sui' : undefined);
    assert.ok(secondPass, 'Second pass detectAddress failed');
    assert.equal(secondPass.family, detected.family, 'Family drifted on normalization');
    assert.equal(secondPass.normalized, detected.normalized, 'Normalization is NOT idempotent');

    // EVM 40-hex MUST NEVER collide with Move even when preferredFamily === 'sui' or 'aptos'
    if (kind === 0) {
      assert.equal(detectAddress(addr, 'sui')?.family, 'evm');
      assert.equal(detectAddress(addr, 'aptos')?.family, 'evm');
    }
  }
});

test('PROP-ADDR-3: Checksum tampering & Solana pubkey non-collision (500 adversarial trials)', () => {
  const rng = createRng(0xadd3);
  // Random Solana Base58 pubkeys must NOT falsely detect as BTC/Tron/Cosmos/TON/EVM
  let falsePositives = 0;
  for (let i = 0; i < 300; i++) {
    const solAddr = Keypair.generate().publicKey.toBase58();
    const detected = detectAddress(solAddr);
    if (detected !== null) falsePositives++;
  }
  assert.equal(falsePositives, 0, 'Solana pubkey falsely detected as non-Solana family');

  // Single-character mutation of checksummed addresses MUST be rejected
  for (let i = 0; i < 100; i++) {
    // BTC P2WPKH Bech32
    const words = convertBits(Array.from(rng.bytes(20)), 8, 5, true)!;
    const btcAddr = encodeBech32Strict('bc', [0, ...words], 'bech32');
    const pos = rng.int(4, btcAddr.length - 1);
    const mutated = btcAddr.slice(0, pos) + (btcAddr[pos] === 'q' ? 'p' : 'q') + btcAddr.slice(pos + 1);
    assert.equal(validateBitcoinAddress(mutated).valid, false, 'Mutated Bech32 accepted');

    // Tron Base58Check
    const raw = new Uint8Array(21);
    raw[0] = 0x41;
    raw.set(rng.bytes(20), 1);
    const tronAddr = encodeBase58Check(raw);
    const tPos = rng.int(1, tronAddr.length - 1);
    const mutatedTron = tronAddr.slice(0, tPos) + (tronAddr[tPos] === 'a' ? 'b' : 'a') + tronAddr.slice(tPos + 1);
    assert.equal(validateTronAddress(mutatedTron).valid, false, 'Mutated Tron Base58Check accepted');

    // TON friendly CRC16-XMODEM
    const buf = Buffer.alloc(36);
    buf[0] = 0x11;
    buf.writeInt8(0, 1);
    buf.set(rng.bytes(32), 2);
    const crc = crc16Xmodem(buf.subarray(0, 34));
    buf[34] = (crc >>> 8) & 0xff;
    buf[35] = crc & 0xff;
    const tonAddr = buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    const nPos = rng.int(2, 47);
    const mutatedTon = tonAddr.slice(0, nPos) + (tonAddr[nPos] === 'A' ? 'B' : 'A') + tonAddr.slice(nPos + 1);
    assert.equal(validateTonAddress(mutatedTon).valid, false, 'Mutated TON CRC16 accepted');
  }
});

// =============================================================================
// 2. ROI Sign/Monotonicity, 0% Default Fee, [0, 1000] Clamping & Break-Even
// =============================================================================

test('PROP-ROI-1: 0% default fee & strict [0, 1000] bps clamping across 2000 adversarial inputs', () => {
  assert.equal(DEFAULT_PROTOCOL_FEE_BPS, 0);
  assert.equal(MIN_PROTOCOL_FEE_BPS, 0);
  assert.equal(MAX_PROTOCOL_FEE_BPS, 1000);
  assert.equal(getProtocolFeeConfig().feeBps, 0);

  const rng = createRng(0x1001);
  const edgeInputs: Array<number | string | null | undefined> = [
    undefined,
    null,
    '',
    'NaN',
    NaN,
    Infinity,
    -Infinity,
    -1,
    -10000,
    0,
    0.4,
    0.6,
    500,
    1000,
    1001,
    999999,
  ];
  for (const inp of edgeInputs) {
    const a = resolveProtocolFeeBps(inp);
    const b = resolvePreservationFeeBps(inp);
    assert.ok(Number.isInteger(a) && a >= 0 && a <= 1000, `resolveProtocolFeeBps(${String(inp)})=${a}`);
    assert.ok(Number.isInteger(b) && b >= 0 && b <= 1000, `resolvePreservationFeeBps(${String(inp)})=${b}`);
  }
  for (let i = 0; i < 2000; i++) {
    const x = (rng.next() - 0.5) * 10_000;
    const clamped = resolveProtocolFeeBps(x);
    assert.ok(Number.isInteger(clamped) && clamped >= 0 && clamped <= 1000);
    // Default computePreservationFee is 0% self_custody
    const gross = Math.abs(x);
    const zeroFee = computePreservationFee(gross);
    assert.equal(zeroFee.feeUsd, 0);
    assert.equal(zeroFee.effectiveFeeBps, 0);
    assert.equal(zeroFee.netAfterFeeUsd, Number(gross.toFixed(2)));
  }
});

test('PROP-ROI-2: Progressive tiered fee monotonicity, whale cap <= $50, and exact conservation (2000 pairs)', () => {
  const rng = createRng(0x1002);
  for (let i = 0; i < 2000; i++) {
    const x = Number((rng.next() * 200_000).toFixed(2));
    const y = Number((x + rng.next() * 50_000).toFixed(2));
    const fx = computePreservationFee(x, { mode: 'tiered' });
    const fy = computePreservationFee(y, { mode: 'tiered' });

    assert.ok(fx.feeUsd <= fy.feeUsd + 1e-9, `Fee cliff violated: fee(${x})=${fx.feeUsd} > fee(${y})=${fy.feeUsd}`);
    assert.ok(
      fx.netAfterFeeUsd <= fy.netAfterFeeUsd + 1e-9,
      `Net cliff violated: net(${x})=${fx.netAfterFeeUsd} > net(${y})=${fy.netAfterFeeUsd}`
    );
    assert.ok(fx.feeUsd <= 50, `Whale cap exceeded: fee(${x})=${fx.feeUsd}`);
    assert.ok(fy.feeUsd <= 50, `Whale cap exceeded: fee(${y})=${fy.feeUsd}`);
    assert.ok(
      Math.abs(fx.feeUsd + fx.netAfterFeeUsd - fx.grossUsd) <= 0.01 + 1e-9,
      `Conservation violated at x=${x}`
    );
  }
});

test('PROP-ROI-3: AMM liquidity-scaled slippage bounds & signed ROI non-clamping (2000 trials)', () => {
  const rng = createRng(0x1003);
  for (let i = 0; i < 2000; i++) {
    const grossUsd = Number((rng.next() * 100_000).toFixed(2));
    const liquidityUsd = Number((rng.next() * 500_000).toFixed(2));
    const volume24hUsd = rng.next() < 0.2 ? 0 : Number((rng.next() * 100_000).toFixed(2));

    const slip = estimateLiquidityScaledSlippageUsd({ grossUsd, liquidityUsd, volume24hUsd });
    assert.ok(slip >= 0 && slip <= Number(grossUsd.toFixed(2)) + 0.01, `slippage out of range: ${slip} vs ${grossUsd}`);
    const sellable = grossUsd - slip;
    assert.ok(sellable <= 0.5 * liquidityUsd + 0.02, `AMM 50% reserve cap violated: ${sellable} > ${0.5 * liquidityUsd}`);

    // Direct canonical USDC ALWAYS has 0 slippage
    assert.equal(
      estimateLiquidityScaledSlippageUsd({ grossUsd, liquidityUsd, isDirectUsdc: true }),
      0
    );
  }

  // Signed net ROI must NEVER clamp negative values to 0
  const dust = makeScannedAsset({ grossUsd: 0.1, estimatedGasUsd: 1.5, batchedGasUsd: 0.9, liquidityUsd: 1000 });
  const ev = evaluateAssetRoi(dust, { isBatched: true });
  assert.ok(ev.signedSoloNetUsd < 0, 'signedSoloNetUsd must stay negative');
  assert.ok(ev.signedBatchedNetUsd < 0, 'signedBatchedNetUsd must stay negative');
  assert.equal(ev.roiVerdict, 'negative_roi');
  assert.equal(ev.shouldIncludeByDefault, false);

  // Greedy low-efficiency batch inclusion NEVER degrades chainLegNetUsd below kept-only
  for (let i = 0; i < 100; i++) {
    const assets: ScannedAsset[] = [
      makeScannedAsset({ id: `w-${i}`, grossUsd: rng.int(10, 500), batchedGasUsd: 0.02, estimatedGasUsd: 0.05 }),
      makeScannedAsset({ id: `le1-${i}`, grossUsd: Number((0.15 + rng.next() * 0.8).toFixed(2)), batchedGasUsd: 0.05, estimatedGasUsd: 0.1 }),
      makeScannedAsset({ id: `le2-${i}`, grossUsd: Number((0.1 + rng.next() * 0.5).toFixed(2)), batchedGasUsd: 0.12, estimatedGasUsd: 0.25 }),
      makeScannedAsset({ id: `neg-${i}`, grossUsd: 0.05, batchedGasUsd: 0.5, estimatedGasUsd: 1.0 }),
    ];
    const fullRep = evaluateChainBatchRoi({ chain: 'base', assets });
    const keptOnly = evaluateChainBatchRoi({ chain: 'base', assets: [assets[0]] });
    assert.ok(
      fullRep.chainLegNetUsd >= keptOnly.chainLegNetUsd - 1e-9,
      `Batch degraded net USD: ${fullRep.chainLegNetUsd} < ${keptOnly.chainLegNetUsd}`
    );
  }

  // Live quote haircut gate fails closed on NaN/Infinity/negative inputs
  assert.equal(evaluateLiveQuoteHaircut({ grossUsd: NaN, quoteOutUsd: 10, actualGasUsd: 0.1 }).passed, false);
  assert.equal(evaluateLiveQuoteHaircut({ grossUsd: 10, quoteOutUsd: Infinity, actualGasUsd: 0.1 }).passed, false);
  assert.equal(evaluateLiveQuoteHaircut({ grossUsd: 10, quoteOutUsd: 10, actualGasUsd: -1 }).passed, false);
  assert.equal(classifyRoiVerdict(NaN, 10), 'negative_roi');
});

test('PROP-ROI-4: Relayer break-even solvency invariant holds whenever isRelayerProfitable is true (1500 trials)', () => {
  const rng = createRng(0x1004);
  for (let i = 0; i < 1500; i++) {
    const sponsoredGasUsd = Number((rng.next() * 5).toFixed(2));
    const fixedRelayerOverheadUsd = Number((rng.next() * 0.5).toFixed(2));
    const protocolFeeBps = rng.pick([0, 25, 100, 500, 1000]);
    const grossUsd = Number((rng.next() * 5000).toFixed(2));
    const reimbursed = rng.next() < 0.5;
    const maxGasReimbursementUsd = reimbursed ? Number((rng.next() * 10).toFixed(2)) : undefined;

    const res = computeRelayerBreakEven({
      sponsoredGasUsd,
      fixedRelayerOverheadUsd,
      protocolFeeBps,
      grossUsd,
      maxGasReimbursementUsd,
    });

    if (res.isRelayerProfitable) {
      assert.ok(res.grossUsd > 0, 'Profitable with grossUsd <= 0');
      assert.ok(res.relayerNetMarginUsd >= -1e-9, `Negative relayer margin while profitable: ${res.relayerNetMarginUsd}`);
      if (protocolFeeBps > 0 && !reimbursed) {
        assert.ok(
          res.protocolFeeUsd + 1e-9 >= res.requiredRelayerCoverageUsd,
          `Unreimbursed 1.5x coverage violated: ${res.protocolFeeUsd} < ${res.requiredRelayerCoverageUsd}`
        );
      }
    }
  }
});

test('FIXED CE-04 (MEDIUM): computeRelayerBreakEven returns Infinity when break-even is impossible (feeBps=0, maxGasReimbursement < cost) and 0 at zero cost', () => {
  // Relayer cost = $1.00 gas + $0.02 overhead = $1.02.
  // Protocol fee = 0 bps => protocolFeeUsd = $0 for ALL grossUsd up to Infinity!
  // Max gas reimbursement = $0.50 < $1.02 => relayer ALWAYS loses $0.52 regardless of grossUsd!
  const res = computeRelayerBreakEven({
    sponsoredGasUsd: 1.0,
    fixedRelayerOverheadUsd: 0.02,
    protocolFeeBps: 0,
    maxGasReimbursementUsd: 0.5,
    grossUsd: 100.0,
  });

  assert.equal(res.isRelayerProfitable, false, 'Correctly rejects unprofitable sponsorship');
  assert.equal(res.relayerNetMarginUsd, -0.52, 'Relayer loses $0.52');
  assert.equal(res.breakEvenGrossUsd, Infinity, 'Impossible break-even must return Infinity');
  assert.equal(res.shortfallToBreakEvenUsd, Infinity, 'Impossible break-even shortfall must be Infinity');

  // Converse degenerate case: 0 cost, 0 fee, unreimbursed -> profitable and breakEvenGrossUsd === 0
  const zeroCost = computeRelayerBreakEven({
    sponsoredGasUsd: 0,
    fixedRelayerOverheadUsd: 0,
    protocolFeeBps: 0,
    grossUsd: 10,
  });
  assert.equal(zeroCost.isRelayerProfitable, true);
  assert.equal(zeroCost.breakEvenGrossUsd, 0, 'Zero cost with 0 required fee breaks even at $0');
  assert.equal(zeroCost.shortfallToBreakEvenUsd, 0);
});

// =============================================================================
// 3. Gas Unifier Auction Optimality, Headroom & Route Auction Invariants
// =============================================================================

test('PROP-GAS-1: Gas Unifier selects highest-balance candidate within lowest-cost band & enforces headroom >= in + gas + $0.05 (400 randomized auctions)', async () => {
  const rng = createRng(0x2001);
  const sourceChains: GasRefuelSourceChain[] = ['base', 'arbitrum', 'optimism', 'polygon', 'solana'];
  const recipient = '0x2222222222222222222222222222222222222222';
  const evmUser = '0x1111111111111111111111111111111111111111';
  const solUser = Keypair.generate().publicKey.toBase58();

  for (let trial = 0; trial < 400; trial++) {
    const amountUsd = Number((0.25 + rng.next() * 10).toFixed(2));
    const candidateCount = rng.int(2, 5);
    const pickedChains = sourceChains.slice(0, candidateCount);

    const quoteMap = new Map<GasRefuelSourceChain, GasRefuelQuoteResult>();
    const candidates = pickedChains.map((fromChain) => {
      const originGasUsd = Number((0.001 + rng.next() * 0.4).toFixed(4));
      const bridgeFeeUsd = Number((0.005 + rng.next() * 0.5).toFixed(4));
      const totalCostUsd = Number((originGasUsd + bridgeFeeUsd).toFixed(4));
      // Guarantee at least one candidate has ample headroom
      const balanceUsd =
        fromChain === pickedChains[0]
          ? Number((amountUsd + originGasUsd + 1 + rng.next() * 50).toFixed(2))
          : Number((rng.next() * (amountUsd + 20)).toFixed(2));

      const q: GasRefuelQuoteResult = {
        provider: 'relay',
        fromChain,
        fromChainId: fromChain === 'solana' ? 792703809 : EVM_CHAINS[fromChain].chainId,
        fromChainName: fromChain === 'solana' ? 'Solana' : EVM_CHAINS[fromChain].name,
        fromNativeSymbol: fromChain === 'solana' ? 'SOL' : EVM_CHAINS[fromChain].nativeSymbol,
        toChain: 'monad',
        toChainId: EVM_CHAINS.monad.chainId,
        toChainName: EVM_CHAINS.monad.name,
        toNativeSymbol: EVM_CHAINS.monad.nativeSymbol,
        recipientAddress: recipient,
        amountInWei: '1000000000000000',
        amountInUi: 0.001,
        amountInUsd: amountUsd,
        estimatedOutFormatted: '1.0000 MON',
        estimatedOutUsd: Math.max(0.01, amountUsd - bridgeFeeUsd),
        originGasUsd,
        bridgeFeeUsd,
        totalCostUsd,
        estimatedSeconds: rng.int(2, 15),
      };
      quoteMap.set(fromChain, q);
      return {
        fromChain,
        userAddress: fromChain === 'solana' ? solUser : evmUser,
        balanceUsd,
      };
    });

    const result = await selectBestGasRefuelQuote({
      candidates,
      toChain: 'monad',
      recipientAddress: recipient,
      amountUsd,
      nativePrices: { 'coingecko:ethereum': 2000, 'coingecko:solana': 100, 'coingecko:matic-network': 0.5, 'coingecko:monad': 1 },
      quoteFn: async (req: GasRefuelQuoteRequest) => quoteMap.get(req.fromChain)!,
    });

    // Invariant A: Strict headroom >= amountInUsd + originGasUsd + 0.05
    assert.ok(
      result.winnerBalanceUsd >= result.winner.amountInUsd + result.winner.originGasUsd + 0.05,
      `Headroom invariant violated: ${result.winnerBalanceUsd}`
    );

    // Compute ground-truth feasible set
    const feasible = candidates
      .map((c) => ({ c, q: quoteMap.get(c.fromChain)! }))
      .filter(({ c, q }) => c.balanceUsd >= q.amountInUsd + q.originGasUsd + 0.05);

    const minCost = Math.min(...feasible.map((f) => f.q.totalCostUsd));
    const tolerance = Math.max(0.05, Number((amountUsd * 0.03).toFixed(4)));
    const band = feasible.filter((f) => f.q.totalCostUsd <= minCost + tolerance);

    // Invariant B: Winner is in lowest-cost band
    assert.ok(result.winner.totalCostUsd <= minCost + tolerance + 1e-12, 'Winner outside lowest-cost band');

    // Invariant C: Winner maximizes balanceUsd among all feasible candidates in lowest-cost band
    const maxBalInBand = Math.max(...band.map((b) => b.c.balanceUsd));
    assert.equal(result.winnerBalanceUsd, maxBalInBand, 'Winner did not maximize balanceUsd in lowest-cost band');
  }
});

test('FIXED CE-05 (LOW/MEDIUM): Gas Unifier skips invalid Solana pubkey during dedup & accepts exact-boundary IEEE-754 headroom', async () => {
  const recipient = '0x2222222222222222222222222222222222222222';
  const validSol = Keypair.generate().publicKey.toBase58();

  // (A) Solana dedup skips invalid Solana address despite higher balanceUsd and uses valid Solana candidate
  const solResult = await selectBestGasRefuelQuote({
    candidates: [
      { fromChain: 'solana', userAddress: validSol, balanceUsd: 10 },
      { fromChain: 'solana', userAddress: 'NOT_A_VALID_SOLANA_PUBKEY', balanceUsd: 100 },
    ],
    toChain: 'monad',
    recipientAddress: recipient,
    amountUsd: 1.0,
    nativePrices: { 'coingecko:solana': 100, 'coingecko:monad': 1 },
    quoteFn: async (req) => {
      // Mirrors buildGasRefuelQuote's PublicKey validation
      new PublicKey(req.userAddress);
      return {
        provider: 'relay',
        fromChain: 'solana',
        fromChainId: 792703809,
        fromChainName: 'Solana',
        fromNativeSymbol: 'SOL',
        toChain: 'monad',
        toChainId: EVM_CHAINS.monad.chainId,
        toChainName: 'Monad',
        toNativeSymbol: 'MON',
        recipientAddress: recipient,
        amountInWei: '10000000',
        amountInUi: 0.01,
        amountInUsd: 1.0,
        estimatedOutFormatted: '1.0000 MON',
        estimatedOutUsd: 0.99,
        originGasUsd: 0.001,
        bridgeFeeUsd: 0.01,
        totalCostUsd: 0.011,
        estimatedSeconds: 3,
      };
    },
  });
  assert.equal(solResult.winner.fromChain, 'solana');
  assert.equal(solResult.winnerBalanceUsd, 10, 'Valid Solana candidate must not be overwritten by invalid pubkey');

  // (B) IEEE-754 exact boundary headroom: 0.51 + 0.01 + 0.05 === 0.5700000000000001 -> must accept balanceUsd = 0.57
  assert.ok(0.51 + 0.01 + 0.05 > 0.57, 'IEEE-754 float drift exists');
  const boundaryResult = await selectBestGasRefuelQuote({
    candidates: [
      { fromChain: 'base', userAddress: '0x1111111111111111111111111111111111111111', balanceUsd: 0.57 },
    ],
    toChain: 'monad',
    recipientAddress: recipient,
    amountUsd: 0.51,
    nativePrices: { 'coingecko:ethereum': 2000, 'coingecko:monad': 1 },
    quoteFn: async () => ({
      provider: 'relay',
      fromChain: 'base',
      fromChainId: 8453,
      fromChainName: 'Base',
      fromNativeSymbol: 'ETH',
      toChain: 'monad',
      toChainId: EVM_CHAINS.monad.chainId,
      toChainName: 'Monad',
      toNativeSymbol: 'MON',
      recipientAddress: recipient,
      amountInWei: '255000000000000',
      amountInUi: 0.000255,
      amountInUsd: 0.51,
      estimatedOutFormatted: '0.5000 MON',
      estimatedOutUsd: 0.5,
      originGasUsd: 0.01,
      bridgeFeeUsd: 0.01,
      totalCostUsd: 0.02,
      estimatedSeconds: 3,
    }),
  });
  assert.equal(boundaryResult.winner.fromChain, 'base');
  assert.equal(boundaryResult.winnerBalanceUsd, 0.57, 'Exact-boundary headroom candidate must be accepted');
});

test('PROP-AUCTION-1: Dynamic gas reserve >= 2.0x, slippage bounds, router target guard & parallel auction optimality', async () => {
  const rng = createRng(0x2002);
  const chains = ['ethereum', 'base', 'arbitrum', 'polygon', 'monad'] as const;

  for (let i = 0; i < 500; i++) {
    const chain = rng.pick(chains);
    const gasPrice = BigInt(rng.int(1, 200)) * 1_000_000_000n;
    const txCount = rng.int(1, 10);
    // Gas sponsored ALWAYS returns 0n
    assert.equal(computeDynamicGasReserveWei(chain, gasPrice, txCount, { gasSponsored: true }), 0n);

    // Safety multiplier is strictly clamped >= 2.0x even when caller requests 0.5x or -1x
    const reserveLowReq = computeDynamicGasReserveWei(chain, gasPrice, txCount, { safetyMultiplier: 0.1 });
    const reserveExactMin = computeDynamicGasReserveWei(chain, gasPrice, txCount, {
      safetyMultiplier: MIN_GAS_RESERVE_SAFETY_MULTIPLIER,
    });
    assert.equal(reserveLowReq, reserveExactMin, 'safetyMultiplier < 2.0 was not clamped to 2.0x');

    // Monotonicity in gasPrice & txCount
    const reserveHigherGas = computeDynamicGasReserveWei(chain, gasPrice + 1_000_000_000n, txCount);
    assert.ok(reserveHigherGas >= computeDynamicGasReserveWei(chain, gasPrice, txCount));
    const reserveMoreTx = computeDynamicGasReserveWei(chain, gasPrice, txCount + 1);
    assert.ok(reserveMoreTx >= computeDynamicGasReserveWei(chain, gasPrice, txCount));

    // Slippage bounds
    const sl = computeTierScaledSlippageBps({
      tradeUsd: rng.next() * 50_000,
      liquidityUsd: rng.next() * 2_000_000,
      symbol: rng.pick(['USDC', 'WETH', 'PEPE', 'MEME']),
    });
    assert.ok(sl.slippageBps >= 20 && sl.slippageBps <= 250, `Default slippage out of [20, 250]: ${sl.slippageBps}`);
  }

  // Router target validator fail-closed checks
  const user = '0x3333333333333333333333333333333333333333';
  const token = '0x4444444444444444444444444444444444444444';
  assert.equal(validateRouterCallTarget({ to: ZERO_ADDRESS, data: '0x12345678', userAddress: user }).valid, false);
  assert.equal(validateRouterCallTarget({ to: DEAD_BURN_ADDRESS, data: '0x12345678', userAddress: user }).valid, false);
  assert.equal(validateRouterCallTarget({ to: user, data: '0x12345678', userAddress: user }).valid, false);
  assert.equal(
    validateRouterCallTarget({ to: token, data: '0x12345678', userAddress: user, tokenAddresses: [token] }).valid,
    false
  );
  assert.equal(validateRouterCallTarget({ to: '0x5555555555555555555555555555555555555555', data: '0x1234', userAddress: user }).valid, false);

  // Parallel route auction winner optimality across 100 randomized auctions
  const routerAddr = '0x6666666666666666666666666666666666666666';
  const solDest = Keypair.generate().publicKey.toBase58();
  const asset = makeScannedAsset({ chain: 'base', grossUsd: 100 });
  const feeCfg = getProtocolFeeConfig();

  for (let i = 0; i < 100; i++) {
    const outRelay = Number((70 + rng.next() * 29).toFixed(2));
    const outMayan = Number((70 + rng.next() * 29).toFixed(2));
    const outLifi = Number((70 + rng.next() * 29).toFixed(2));

    const mkQuote = (provider: AuctionProviderQuote['provider'], outUsd: number, eta: number): AuctionProviderQuote => ({
      provider,
      label: provider,
      estimatedOutput: `${outUsd.toFixed(2)} USDC`,
      quotedOutUsd: outUsd,
      estimatedGasUsd: 0.05,
      estimatedSeconds: eta,
      notes: [],
      transactions: [
        {
          stepId: `${provider}_bridge`,
          label: 'Bridge',
          description: `Bridge via ${provider}`,
          chain: 'base',
          chainId: 8453,
          chainName: 'Base',
          explorerUrl: 'https://basescan.org',
          from: user,
          to: routerAddr,
          data: '0xdeadbeef00000000000000000000000000000000000000000000000000000000',
          value: '0x0',
        },
      ],
    });

    const res = await runLiveParallelRouteAuction({
      asset,
      userAddress: user,
      solanaDestination: solDest,
      outputAsset: 'USDC',
      feeConfig: feeCfg,
      providers: {
        relay: async () => mkQuote('relay', outRelay, 5),
        mayan_swift: async () => mkQuote('mayan_swift', outMayan, 10),
        lifi: async () => mkQuote('lifi', outLifi, 15),
        debridge_dln: async () => null,
      },
    });

    assert.ok(res.winner, 'Auction must select a winner');
    const maxExpectedOut = Math.max(outRelay, outMayan, outLifi);
    assert.equal(res.winner.quotedOutUsd, maxExpectedOut, 'Auction did not select highest liveNetUsd');
  }
});

// =============================================================================
// 4. Flash-Unwind ABI/EIP-712 Parity & CCTP V1/V2 Properties
// =============================================================================

test('PROP-FLASH-1: Flash-Unwind EIP-712 digest, ABI determinism, selector parity & EIP-2 low-s enforcement (300 trials)', () => {
  const rng = createRng(0x3001);
  // Verify typehash parity with Solidity TurgaliumFlashUnwind.sol
  const expectedTypehash =
    '0x' +
    Buffer.from(
      keccak_256(
        Buffer.from(
          'SponsoredUnwindIntent(address user,address recipient,bytes32 paramsHash,uint256 maxGasReimbursement,uint256 nonce,uint256 deadline)',
          'utf8'
        )
      )
    ).toString('hex');
  assert.equal(SPONSORED_UNWIND_TYPEHASH_HEX, expectedTypehash);

  // Verify selectors match TurgaliumFlashUnwind.sol signatures
  const sel = (sig: string) => '0x' + Buffer.from(keccak_256(Buffer.from(sig, 'utf8'))).toString('hex').slice(0, 8);
  assert.equal(
    FLASH_UNWIND_SELECTORS.unwindUniversal,
    sel(
      'unwindUniversal((uint8,address,uint8,address,address,uint256,uint256,bytes,(address,uint256,uint256)[],(address,address,address,uint256,uint256,bytes)[],(address,uint256,uint256,uint8,bytes32,bytes32)[],address,uint256,uint256))'
    )
  );
  assert.equal(
    FLASH_UNWIND_SELECTORS.unwindUniversalSponsored,
    sel(
      'unwindUniversalSponsored(address,(uint8,address,uint8,address,address,uint256,uint256,bytes,(address,uint256,uint256)[],(address,address,address,uint256,uint256,bytes)[],(address,uint256,uint256,uint8,bytes32,bytes32)[],address,uint256,uint256),uint256,uint256,uint256,uint8,bytes32,bytes32)'
    )
  );
  assert.equal(
    FLASH_UNWIND_SELECTORS.unwindMulti,
    sel(
      'unwindMulti(address,(address[],uint256[],uint256[],(address,uint256,uint256)[],(address,address,address,uint256,uint256,bytes)[],(address,uint256,uint256,uint8,bytes32,bytes32)[],address,uint256[],uint256))'
    )
  );

  for (let i = 0; i < 300; i++) {
    const universalParams = {
      flashProviderKind: rng.pick([
        FLASH_PROVIDER_KIND.AAVE_V3,
        FLASH_PROVIDER_KIND.MORPHO_BLUE,
        FLASH_PROVIDER_KIND.BALANCER_V2,
      ]),
      flashProvider: rng.hex(20),
      lendingKind: rng.pick([
        LENDING_PROTOCOL_KIND.AAVE_V3,
        LENDING_PROTOCOL_KIND.AAVE_V2,
        LENDING_PROTOCOL_KIND.COMPOUND_V3,
        LENDING_PROTOCOL_KIND.COMPOUND_V2,
        LENDING_PROTOCOL_KIND.MORPHO_BLUE,
      ]),
      lendingMarket: rng.hex(20),
      debtAsset: rng.hex(20),
      debtAmount: BigInt(rng.int(1, 10_000_000)),
      interestRateMode: rng.pick([1n, 2n]),
      protocolData: i % 2 === 0 ? '0x' : rng.hex(rng.int(1, 64)),
      collaterals: [
        { asset: rng.hex(20), aTokenAmount: BigInt(rng.int(1, 1_000_000)), minRemainingOut: BigInt(rng.int(0, 1000)) },
      ],
      swaps: [
        {
          router: rng.hex(20),
          tokenIn: rng.hex(20),
          tokenOut: rng.hex(20),
          amountIn: BigInt(rng.int(1, 1_000_000)),
          minAmountOut: BigInt(rng.int(1, 1_000_000)),
          callData: rng.hex(rng.int(4, 96)),
        },
      ],
      recipient: rng.hex(20),
      minDebtSurplus: BigInt(rng.int(0, 100_000)),
      deadline: BigInt(1_800_000_000 + rng.int(1, 100_000)),
    };

    // Determinism & case-insensitivity on lowercase/checksummed addresses
    const h1 = hashUniversalUnwindParams(universalParams);
    const h2 = hashUniversalUnwindParams({
      ...universalParams,
      debtAsset: toChecksumEvmAddress(universalParams.debtAsset),
      recipient: toChecksumEvmAddress(universalParams.recipient),
    });
    assert.equal(h1, h2, 'hashUniversalUnwindParams must be case-invariant on addresses');
    assert.match(h1, /^0x[0-9a-f]{64}$/);

    // Domain separator parity between standalone helper and sponsored digest helper
    const chainId = rng.pick([1, 8453, 42161, 143]);
    const verifyingContract = rng.hex(20);
    const dom1 = computeEip712DomainSeparator({
      name: 'TurgaliumFlashUnwind',
      version: '2',
      chainId,
      verifyingContract,
    });
    const d1 = computeSponsoredFlashUnwindDigest({
      chainId,
      verifyingContract,
      user: universalParams.recipient,
      recipient: universalParams.recipient,
      paramsHash: h1,
      maxGasReimbursement: 5_000_000n,
      nonce: BigInt(i),
      deadline: universalParams.deadline,
    });
    assert.equal(d1.domainSeparator, dom1, 'Domain separator mismatch');

    // Calldata encoding must be valid 32-byte word-aligned hex after 4-byte selector
    const cdUni = encodeFlashUnwindUniversalCalldata(universalParams);
    assert.ok(cdUni.startsWith(FLASH_UNWIND_SELECTORS.unwindUniversal));
    assert.equal((cdUni.length - 10) % 64, 0, 'unwindUniversal calldata not 32-byte word aligned');
    assert.match(cdUni, /^0x[0-9a-f]+$/);

    const cdSpon = encodeFlashUnwindSponsoredCalldata({
      user: universalParams.recipient,
      universalParams,
      maxGasReimbursement: 5_000_000n,
      gasReimbursement: 1_000_000n,
      nonce: BigInt(i),
      v: 27,
      r: '0x' + '11'.repeat(32),
      s: '0x' + '22'.repeat(32),
    });
    assert.ok(cdSpon.startsWith(FLASH_UNWIND_SELECTORS.unwindUniversalSponsored));
    assert.equal((cdSpon.length - 10) % 64, 0, 'unwindUniversalSponsored calldata not word aligned');

    const cdMulti = encodeFlashUnwindMultiCalldata({
      pool: universalParams.flashProvider,
      debtAssets: [universalParams.debtAsset],
      debtAmounts: [universalParams.debtAmount],
      interestRateModes: [2n],
      collaterals: universalParams.collaterals,
      swaps: universalParams.swaps,
      recipient: universalParams.recipient,
      minDebtSurpluses: [0n],
      deadline: universalParams.deadline,
    });
    assert.ok(cdMulti.startsWith(FLASH_UNWIND_SELECTORS.unwindMulti));
    assert.equal((cdMulti.length - 10) % 64, 0, 'unwindMulti calldata not word aligned');
  }

  // EIP-2 high-s rejection in splitEcdsaSignature and recoverSignerFromDigest
  const highS = '7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a1'; // HALF_N + 1
  const validR = '11'.repeat(32);
  assert.throws(() => splitEcdsaSignature(`0x${validR}${highS}1b`), /high-s|Invalid ECDSA/i);
  assert.throws(
    () => recoverSignerFromDigest('0x' + 'aa'.repeat(32), { v: 27, r: '0x' + validR, s: '0x' + highS }),
    /Invalid ECDSA/i
  );
});

test('FIXED CE-06 (LOW): flash-unwind encodeDynamicBytes handles uppercase 0X prefix identically to lowercase 0x (ABI vs hash parity)', () => {
  const base = {
    flashProviderKind: FLASH_PROVIDER_KIND.MORPHO_BLUE,
    flashProvider: '0x1111111111111111111111111111111111111111',
    lendingKind: LENDING_PROTOCOL_KIND.MORPHO_BLUE,
    lendingMarket: '0x1111111111111111111111111111111111111111',
    debtAsset: '0x2222222222222222222222222222222222222222',
    debtAmount: 1000n,
    protocolData: '0Xabcd', // Uppercase 0X prefix
    collaterals: [{ asset: '0x3333333333333333333333333333333333333333', aTokenAmount: 100n, minRemainingOut: 0n }],
    swaps: [],
    recipient: '0x4444444444444444444444444444444444444444',
    minDebtSurplus: 0n,
    deadline: 1_900_000_000n,
  };

  // hashUniversalUnwindParams uses replace(/^0x/i, '') -> treats 0Xabcd identically to 0xabcd
  assert.equal(
    hashUniversalUnwindParams(base),
    hashUniversalUnwindParams({ ...base, protocolData: '0xabcd' })
  );

  // encodeFlashUnwindUniversalCalldata strips 0X case-insensitively and emits valid canonical hex matching 0xabcd
  const encodedUpper = encodeFlashUnwindUniversalCalldata(base);
  const encodedLower = encodeFlashUnwindUniversalCalldata({ ...base, protocolData: '0xabcd' });
  assert.equal(/^0x[0-9a-f]+$/.test(encodedUpper), true, 'Uppercase 0X prefix must emit valid hex calldata');
  assert.equal(encodedUpper, encodedLower, 'Uppercase 0X calldata must match lowercase 0x calldata byte-for-byte');
});

test('PROP-CCTP-1: CCTP V1/V2 maxFee strict < amount bound, encoding lengths, ATA PDA determinism & adversarial log extraction (1000 trials)', () => {
  const rng = createRng(0x3002);
  const usdcAddr = EVM_CHAINS.base.usdcAddress;

  for (let i = 0; i < 1000; i++) {
    const amount = BigInt(rng.int(1, 100_000_000_000));
    const feeBps = rng.next() * 100; // up to 100 bps (exceeds 50 bps safety cap!)
    const maxFee = computeCctpV2MaxFeeRaw(amount, feeBps, { bufferBps: 0.5 });

    assert.ok(maxFee >= 0n, 'maxFee negative');
    assert.ok(maxFee < amount, `maxFee (${maxFee}) >= amount (${amount})`);
    if (amount === 1n) assert.equal(maxFee, 0n);
  }

  // Solana ATA derivation determinism & distinctness from raw owner pubkey
  for (let i = 0; i < 50; i++) {
    const owner = Keypair.generate().publicKey.toBase58();
    const ata1 = deriveSolanaUsdcAta(owner);
    const ata2 = deriveSolanaUsdcAta(owner);
    assert.equal(ata1.toBase58(), ata2.toBase58(), 'ATA derivation non-deterministic');
    assert.notEqual(ata1.toBase58(), owner, 'ATA must differ from raw owner pubkey');
    const bytes32 = solanaOwnerToUsdcAtaBytes32(owner);
    assert.match(bytes32, /^0x[0-9a-f]{64}$/);

    const cdV1 = encodeCctpDepositForBurn({
      rawUsdcAmount: 1_000_000n,
      destinationDomain: 5,
      solanaMintRecipientBytes32: bytes32,
      usdcAddress: usdcAddr,
      cctpVersion: 1,
    });
    assert.ok(cdV1.startsWith(`0x${CCTP_V1_DEPOSIT_FOR_BURN_SELECTOR}`));
    assert.equal(cdV1.length, 2 + 8 + 4 * 64, 'CCTP V1 calldata byte length mismatch');

    const cdV2 = encodeCctpDepositForBurn({
      rawUsdcAmount: 1_000_000n,
      destinationDomain: 5,
      solanaMintRecipientBytes32: bytes32,
      usdcAddress: usdcAddr,
      cctpVersion: 2,
      transferMode: 'fast',
    });
    assert.ok(cdV2.startsWith(`0x${CCTP_V2_DEPOSIT_FOR_BURN_SELECTOR}`));
    assert.equal(cdV2.length, 2 + 8 + 7 * 64, 'CCTP V2 calldata byte length mismatch');
  }

  // Rejects all-zero System Program pubkey & maxFee >= amount
  assert.throws(() => deriveSolanaUsdcAta(PublicKey.default.toBase58()), /all-zero/i);
  assert.throws(
    () =>
      encodeCctpDepositForBurn({
        rawUsdcAmount: 100n,
        destinationDomain: 5,
        solanaMintRecipientBytes32: '0x' + '11'.repeat(32),
        usdcAddress: usdcAddr,
        cctpVersion: 2,
        maxFee: 100n,
      }),
    /strictly less/i
  );

  // Adversarial receipt logs (huge offsets, huge lengths, wrong emitter) must NEVER throw
  const adversarialLogs = [
    { address: '0x0000000000000000000000000000000000000001', topics: [CCTP_MESSAGE_SENT_TOPIC], data: '0x' + 'ff'.repeat(128) },
    { address: '0x0000000000000000000000000000000000000001', topics: [CCTP_MESSAGE_SENT_TOPIC], data: '0x' + '00'.repeat(31) + '20' + 'ff'.repeat(32) },
    { address: '0x0000000000000000000000000000000000000002', topics: [CCTP_MESSAGE_SENT_TOPIC], data: '0x' + '00'.repeat(31) + '20' + '00'.repeat(31) + '04' + 'deadbeef' + '00'.repeat(28) },
  ];
  const filtered = extractAllCctpMessagesFromLogs(adversarialLogs, {
    expectedMessageTransmitter: '0x0000000000000000000000000000000000000001',
  });
  assert.equal(filtered.length, 0, 'Emitter filter or bounds check bypassed');
});

// =============================================================================
// 5. Bounded Cache & Sliding-Window Rate Limiter Invariants
// =============================================================================

test('PROP-MEM-1: BoundedTtlCache capacity <= maxEntries, TTL expiry & InFlightCoalescer cleanup (5000 random ops)', async () => {
  const rng = createRng(0x4001);
  let now = 1_000_000;
  const maxEntries = 25;
  const ttlMs = 500;
  const cache = new BoundedTtlCache<string, number>({ maxEntries, ttlMs, nowMs: () => now });
  const setTimes = new Map<string, number>();

  for (let i = 0; i < 5000; i++) {
    now += rng.int(0, 60);
    const op = rng.int(0, 3);
    const key = `k-${rng.int(0, 80)}`;
    if (op === 0 || op === 1) {
      cache.set(key, i);
      setTimes.set(key, now);
    } else if (op === 2) {
      const val = cache.get(key);
      if (val !== undefined) {
        const ts = setTimes.get(key)!;
        assert.ok(now < ts + ttlMs, `Returned expired entry: now=${now}, setAt=${ts}, ttl=${ttlMs}`);
      }
    } else {
      cache.delete(key);
      setTimes.delete(key);
    }
    assert.ok(cache.size <= maxEntries, `Cache exceeded maxEntries: ${cache.size} > ${maxEntries}`);
  }

  // InFlightCoalescer deduplicates concurrent identical calls & cleans up on both success and failure
  const coalescer = new InFlightCoalescer<string, string>(
    new BoundedTtlCache<string, string>({ maxEntries: 10, ttlMs: 10_000, nowMs: () => now })
  );
  let factoryCalls = 0;
  const results = await Promise.all(
    Array.from({ length: 12 }, () =>
      coalescer.run('same-key', async () => {
        factoryCalls++;
        await new Promise((r) => setTimeout(r, 10));
        return 'ok-val';
      })
    )
  );
  assert.equal(factoryCalls, 1, 'Coalescer ran factory more than once for concurrent identical keys');
  assert.equal(results.filter((r) => !r.coalesced).length, 1);
  assert.equal(results.filter((r) => r.coalesced).length, 11);
  assert.equal(coalescer.inFlightSize, 0, 'inFlight map leaked after resolution');

  await assert.rejects(() =>
    coalescer.run('fail-key', async () => {
      throw new Error('boom');
    })
  );
  assert.equal(coalescer.inFlightSize, 0, 'inFlight map leaked after rejection');
});

test('PROP-MEM-2: SlidingWindowRateLimiter bounded keys, exact window cap & header anti-spoofing (4000 random ops)', () => {
  const rng = createRng(0x4002);
  let now = 5_000_000;
  const maxRequests = 5;
  const windowMs = 1_000;
  const maxKeys = 100;
  const rl = new SlidingWindowRateLimiter({ maxRequests, windowMs, maxKeys, nowMs: () => now });

  // 1. Exact sliding-window property on isolated key
  const acceptedTimestamps: number[] = [];
  for (let i = 0; i < 1000; i++) {
    now += rng.int(0, 120);
    const dec = rl.consume('isolated-ip');
    const cutoff = now - windowMs;
    const activeBefore = acceptedTimestamps.filter((ts) => ts > cutoff);
    if (dec.allowed) {
      assert.ok(activeBefore.length < maxRequests, 'Rate limiter allowed > maxRequests inside sliding window');
      acceptedTimestamps.push(now);
      assert.equal(dec.remaining, maxRequests - (activeBefore.length + 1));
    } else {
      assert.equal(activeBefore.length, maxRequests, 'Rate limiter blocked while under maxRequests');
      assert.equal(dec.remaining, 0);
      assert.ok(dec.retryAfterSec >= 1);
      const headers = buildRateLimitHeaders(dec);
      assert.ok(Number(headers['Retry-After']) >= 1);
    }
  }

  // 2. Key cardinality strictly bounded <= maxKeys under flood of unique keys
  rl.reset();
  let totalCalls = 0;
  for (let i = 0; i < 3000; i++) {
    now += rng.int(0, 5);
    rl.consume(`flood-${rng.int(0, 500)}`);
    totalCalls++;
    const stats = rl.getStats();
    assert.ok(stats.activeKeys <= maxKeys, `activeKeys exceeded maxKeys: ${stats.activeKeys} > ${maxKeys}`);
    assert.equal(stats.allowedTotal + stats.blockedTotal, totalCalls, 'allowed + blocked != total');
  }

  // 3. Anti-spoofing key extraction invariants
  const k1 = extractRateLimitKey(
    makeFakeReq('1.2.3.4', { authorization: `Bearer ${crypto.randomBytes(16).toString('hex')}` }),
    false
  );
  const k2 = extractRateLimitKey(
    makeFakeReq('1.2.3.4', { authorization: `Bearer ${crypto.randomBytes(16).toString('hex')}` }),
    false
  );
  assert.equal(k1, k2, 'Unverified Authorization Bearer token changed rate-limit key!');
  assert.equal(k1, 'ip:1.2.3.4');

  // Rightmost XFF entry under trustProxy=true; Fly-Client-IP ignored unless trustFlyClientIp=true
  const xffKey = extractRateLimitKey(
    makeFakeReq('10.0.0.1', {
      'fly-client-ip': '9.9.9.9',
      'x-forwarded-for': '8.8.8.8, 7.7.7.7, 5.5.5.5',
    }),
    true,
    { trustFlyClientIp: false }
  );
  assert.equal(xffKey, 'ip:5.5.5.5', 'XFF did not pick rightmost IP or trusted Fly-Client-IP without opt-in');
});

test('FIXED CE-07 (LOW/MEDIUM): NaN constructor options safely bound BoundedTtlCache maxEntries and preserve SlidingWindowRateLimiter enforcement', () => {
  // (A) BoundedTtlCache with NaN maxEntries falls back to safe finite bound (1) instead of unbounded growth
  const cache = new BoundedTtlCache<string, number>({ maxEntries: NaN, ttlMs: 10_000 });
  for (let i = 0; i < 50; i++) cache.set(`k-${i}`, i);
  assert.equal(cache.size, 1, 'NaN maxEntries must fall back to finite capacity bound (1)');

  // (B) SlidingWindowRateLimiter with NaN maxKeys falls back to finite default and strictly enforces maxRequests=2
  const rl = new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 60_000, maxKeys: NaN });
  let allowedCount = 0;
  for (let i = 0; i < 20; i++) {
    if (rl.consume('attacker-ip').allowed) allowedCount++;
  }
  assert.equal(allowedCount, 2, 'NaN maxKeys must fall back to finite bound and enforce maxRequests=2');
});
