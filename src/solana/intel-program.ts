import { createHash } from 'node:crypto';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

// =============================================================================
// Canonical Constants & Deployment Status
// =============================================================================

export const INTEL_STATE_VERSION = 1;
export const INTEL_PROTOCOL_FEE_BPS = 0 as const;

export const INTEL_BPS_DENOMINATOR = 10_000;
export const INTEL_MIN_WEIGHT_BPS = 250;
export const INTEL_MAX_WEIGHT_BPS = 3_500;
export const INTEL_MAX_WEIGHT_SHIFT_BPS = 500;
export const INTEL_NUM_WEIGHTS = 8;

export const INTEL_MAX_APY_BPS = 25_000;
export const INTEL_MAX_APR_BPS = 25_000;
export const INTEL_APR_APY_TOLERANCE_BPS = 5;

export const INTEL_MAX_REGIME_CODE = 3;
export const INTEL_VALID_REGIME_MASK = 0x0f;
export const INTEL_MAX_RISK_TIER = 4;
export const INTEL_EMA_ALPHA_BPS = 2_000;

export const INTEL_STATE_DISCRIMINATOR = Buffer.from('TRGINTST', 'ascii');
export const STRATEGY_RECORD_DISCRIMINATOR = Buffer.from('TRGSTRAT', 'ascii');

export const INTEL_STATE_SEED = 'intel_state';
export const STRATEGY_RECORD_SEED = 'strategy';

export const INTEL_STATE_BYTE_LEN = 128;
export const STRATEGY_RECORD_BYTE_LEN = 104;

export const INITIALIZE_ENGINE_DATA_LEN = 52;
export const PUBLISH_STRATEGY_DATA_LEN = 84;
export const RECORD_OUTCOME_DATA_LEN = 90;
export const ASSERT_STRATEGY_GUARD_DATA_LEN = 14;

export const INTEL_WEIGHT_LABELS = [
  'net_apy',
  'tvl_depth',
  'rate_stability',
  'il_penalty',
  'utilization_penalty',
  'one_click_bonus',
  'reward_decay_discount',
  'regime_fit',
] as const;

export type IntelWeightLabel = (typeof INTEL_WEIGHT_LABELS)[number];

export const INTEL_DEFAULT_WEIGHTS_BPS = [2200, 1500, 1200, 1200, 1100, 800, 800, 1200] as const;

export const INTEL_REGIME_CODES = {
  HIGH_VOL_CHOP: 0,
  TRENDING_BULL: 1,
  RISK_OFF_STRESS: 2,
  LOW_VOL_COMPRESS: 3,
} as const;

export const INTEL_REGIME_NAMES = [
  'HIGH_VOL_CHOP',
  'TRENDING_BULL',
  'RISK_OFF_STRESS',
  'LOW_VOL_COMPRESS',
] as const;

export type IntelRegimeName = (typeof INTEL_REGIME_NAMES)[number];
export type IntelRegimeCode = 0 | 1 | 2 | 3;

export const INTEL_IX_TAGS = {
  INITIALIZE_ENGINE: 0,
  PUBLISH_STRATEGY_SNAPSHOT: 1,
  RECORD_OUTCOME_AND_EVOLVE: 2,
  ASSERT_STRATEGY_GUARD: 3,
} as const;

/**
 * Verified Keccak-256 4-byte function selectors for `contracts/TurgaliumStrategyOracle.sol`.
 */
export const EVM_STRATEGY_ORACLE_SELECTORS = Object.freeze({
  /** recordOutcomeAndEvolve(bytes32,uint32,uint32,uint8,uint16[8],bytes32) */
  recordOutcomeAndEvolve: '0xef3cf66f',
  /** publishStrategy(bytes32,bytes32,uint32,uint32,uint16,uint32,uint8,uint8,uint16,bool) */
  publishStrategy: '0xd976a27c',
  /** assertStrategyGuard(bytes32,uint64,uint32,uint8) */
  assertStrategyGuard: '0x8433a69c',
} as const);

/**
 * Deterministic pre-deployment Solana Program ID derived from SHA-256 of the canonical domain string.
 * NOTE: `deployed: false` — this program is NOT deployed to Solana mainnet yet.
 */
export const TURGALIUM_INTEL_PROGRAM_SEED = 'turgalium:intel-program:v1:undeployed';

export const TURGALIUM_INTEL_PROGRAM_ID: PublicKey = new PublicKey(
  createHash('sha256').update(TURGALIUM_INTEL_PROGRAM_SEED, 'utf8').digest(),
);

export const TURGALIUM_INTEL_PROGRAM_ID_STR: string = TURGALIUM_INTEL_PROGRAM_ID.toBase58();

/**
 * Deterministic pre-deployment placeholder authority pubkey for offline PDA derivation
 * when no operator keypair is configured (`deployed: false`).
 */
export const TURGALIUM_INTEL_DEFAULT_AUTHORITY: PublicKey = new PublicKey(
  createHash('sha256').update('turgalium:intel-authority:v1:undeployed', 'utf8').digest(),
);

export const TURGALIUM_INTEL_DEFAULT_AUTHORITY_STR: string =
  TURGALIUM_INTEL_DEFAULT_AUTHORITY.toBase58();

export interface TurgaliumIntelDeploymentStatus {
  readonly deployed: false;
  readonly solanaCluster: null;
  readonly solanaProgramId: string;
  readonly evmChainId: null;
  readonly evmOracleAddress: null;
  readonly protocolFeeBps: 0;
  readonly statusLabel: 'undeployed_deterministic_id';
  readonly note: string;
}

export const TURGALIUM_INTEL_DEPLOYMENT_STATUS: TurgaliumIntelDeploymentStatus = Object.freeze({
  deployed: false,
  solanaCluster: null,
  solanaProgramId: TURGALIUM_INTEL_PROGRAM_ID_STR,
  evmChainId: null,
  evmOracleAddress: null,
  protocolFeeBps: INTEL_PROTOCOL_FEE_BPS,
  statusLabel: 'undeployed_deterministic_id',
  note: 'Deterministic pre-deployment program identifier for offline PDA derivation and calldata preview; not deployed to mainnet.',
});

// =============================================================================
// Types
// =============================================================================

export interface InitializeEngineParams {
  initialRegimeCode: IntelRegimeCode;
  initialWeightsBps: readonly number[];
  initialPolicyHash: Uint8Array | string;
  protocolFeeBps?: 0;
}

export interface InitializeEngineIxParams extends InitializeEngineParams {
  authority: PublicKey | string;
  programId?: PublicKey;
}

export interface PublishStrategySnapshotParams {
  strategyKey: string | Uint8Array;
  outputMint: PublicKey | string | Uint8Array;
  aprBps: number;
  apyBps: number;
  compoundingPeriods: number;
  tvlUsdK: number;
  riskTier: number;
  regimeMask: number;
  scoreBps: number;
  oneClickEnabled: boolean;
}

export interface PublishStrategySnapshotIxParams extends PublishStrategySnapshotParams {
  authority: PublicKey | string;
  statePda?: PublicKey | string;
  programId?: PublicKey;
}

export interface RecordOutcomeAndEvolveParams {
  strategyKey: string | Uint8Array;
  predictedApyBps: number;
  realizedApyBps: number;
  newRegimeCode: IntelRegimeCode;
  newWeightsBps: readonly number[];
  newPolicyHash: Uint8Array | string;
}

export interface RecordOutcomeAndEvolveIxParams extends RecordOutcomeAndEvolveParams {
  authority: PublicKey | string;
  statePda?: PublicKey | string;
  programId?: PublicKey;
}

export interface AssertStrategyGuardParams {
  maxStalenessSlots: number | bigint;
  minApyBps: number;
  maxRiskTier: number;
}

export interface AssertStrategyGuardIxParams extends AssertStrategyGuardParams {
  statePda: PublicKey | string;
  strategyPda: PublicKey | string;
  programId?: PublicKey;
}

export type DecodedIntelInstruction =
  | {
      kind: 'InitializeEngine';
      tag: 0;
      initialRegimeCode: IntelRegimeCode;
      initialWeightsBps: number[];
      initialPolicyHash: Buffer;
      protocolFeeBps: number;
    }
  | {
      kind: 'PublishStrategySnapshot';
      tag: 1;
      strategyKeyHash: Buffer;
      outputMint: PublicKey;
      aprBps: number;
      apyBps: number;
      compoundingPeriods: number;
      tvlUsdK: number;
      riskTier: number;
      regimeMask: number;
      scoreBps: number;
      oneClickEnabled: boolean;
    }
  | {
      kind: 'RecordOutcomeAndEvolve';
      tag: 2;
      strategyKeyHash: Buffer;
      predictedApyBps: number;
      realizedApyBps: number;
      newRegimeCode: IntelRegimeCode;
      newWeightsBps: number[];
      newPolicyHash: Buffer;
    }
  | {
      kind: 'AssertStrategyGuard';
      tag: 3;
      maxStalenessSlots: bigint;
      minApyBps: number;
      maxRiskTier: number;
    };

export interface IntelEngineStateAccount {
  version: number;
  authority: PublicKey;
  policyEpoch: bigint;
  regimeCode: IntelRegimeCode;
  regimeName: IntelRegimeName;
  weightsBps: number[];
  observationsCount: bigint;
  maeBps: number;
  policyHash: Buffer;
  policyHashHex: `0x${string}`;
  lastUpdatedSlot: bigint;
  protocolFeeBps: number;
  bump: number;
}

export interface StrategyRecordAccount {
  strategyKeyHash: Buffer;
  strategyKeyHashHex: `0x${string}`;
  outputMint: PublicKey;
  aprBps: number;
  apyBps: number;
  compoundingPeriods: number;
  tvlUsdK: number;
  riskTier: number;
  regimeMask: number;
  scoreBps: number;
  oneClickEnabled: boolean;
  updatedSlot: bigint;
  bump: number;
}

export interface EvmRecordOutcomeAndEvolveParams {
  strategyKey: string | Uint8Array;
  predictedApyBps: number;
  realizedApyBps: number;
  newRegimeCode: IntelRegimeCode;
  newWeightsBps: readonly number[];
  newPolicyHash: Uint8Array | string;
}

export interface EvmPublishStrategyParams {
  strategyKey: string | Uint8Array;
  outputAsset: PublicKey | string | Uint8Array;
  aprBps: number;
  apyBps: number;
  compoundingPeriods: number;
  tvlUsdK: number;
  riskTier: number;
  regimeMask: number;
  scoreBps: number;
  oneClickEnabled: boolean;
}

export interface EvmAssertStrategyGuardParams {
  strategyKey: string | Uint8Array;
  maxStalenessSeconds: number | bigint;
  minApyBps: number;
  maxRiskTier: number;
}

export interface OnChainIntelCommitmentParams {
  authority: PublicKey | string;
  strategyId: string;
  predictedApyBps: number;
  realizedApyBps: number;
  regimeCode: IntelRegimeCode;
  weightsBps: readonly number[];
  policyHash: Uint8Array | string;
  maxStalenessSlots?: number | bigint;
  minApyBps?: number;
  maxRiskTier?: number;
  programId?: PublicKey;
}

export interface OnChainIntelCommitment {
  deployed: false;
  protocolFeeBps: 0;
  solanaProgramId: string;
  statePda: string;
  stateBump: number;
  strategyPda: string;
  strategyBump: number;
  strategyKeyHashHex: `0x${string}`;
  policyHashHex: `0x${string}`;
  solanaEvolveIxDataHex: `0x${string}`;
  solanaEvolveIxDataBase64: string;
  solanaGuardIxDataHex: `0x${string}`;
  solanaGuardIxDataBase64: string;
  evmEvolveCalldata: `0x${string}`;
}

// =============================================================================
// Helpers & Validation
// =============================================================================

const WAD = 1_000_000_000_000_000_000n;
const BPS_TO_WAD = 100_000_000_000_000n;

function toPubkey(input: PublicKey | string): PublicKey {
  return input instanceof PublicKey ? input : new PublicKey(input);
}

function assertUIntRange(value: number, min: number, max: number, label: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${String(value)}`);
  }
}

function assertNonZero32(buf: Buffer, label: string): void {
  let nonZero = false;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] !== 0) {
      nonZero = true;
      break;
    }
  }
  if (!nonZero) {
    throw new RangeError(`${label} must not be all-zero`);
  }
}

export function regimeNameToCode(name: IntelRegimeName): IntelRegimeCode {
  return INTEL_REGIME_CODES[name];
}

export function regimeCodeToName(code: number): IntelRegimeName {
  assertUIntRange(code, 0, INTEL_MAX_REGIME_CODE, 'regimeCode');
  return INTEL_REGIME_NAMES[code];
}

/**
 * Canonical 32-byte SHA-256 key hash for a strategy identifier (e.g. "jupsol", "kamino_usdc").
 */
export function hashStrategyKey(strategyId: string): Buffer {
  const normalized = strategyId.trim();
  if (!normalized) {
    throw new RangeError('strategyId must be non-empty');
  }
  return createHash('sha256').update(normalized, 'utf8').digest();
}

export function hashStrategyKeyHex(strategyId: string): `0x${string}` {
  return `0x${hashStrategyKey(strategyId).toString('hex')}`;
}

/**
 * Normalize a 32-byte key/hash from a Buffer/Uint8Array, a `0x`-prefixed 64-hex string,
 * or a raw strategy identifier string (hashed with SHA-256).
 */
export function resolveStrategyKeyHash(strategyKey: string | Uint8Array): Buffer {
  if (typeof strategyKey === 'string') {
    const trimmed = strategyKey.trim();
    if (/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
      const buf = Buffer.from(trimmed.slice(2), 'hex');
      assertNonZero32(buf, 'strategyKeyHash');
      return buf;
    }
    return hashStrategyKey(trimmed);
  }
  if (strategyKey.length !== 32) {
    throw new RangeError(`strategyKeyHash must be 32 bytes, got ${strategyKey.length}`);
  }
  const buf = Buffer.from(strategyKey);
  assertNonZero32(buf, 'strategyKeyHash');
  return buf;
}

export function normalizeBytes32(input: Uint8Array | string, label = 'bytes32'): Buffer {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const hex = trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new RangeError(`${label} must be 32-byte hex (64 hex chars)`);
    }
    return Buffer.from(hex, 'hex');
  }
  if (input.length !== 32) {
    throw new RangeError(`${label} must be 32 bytes, got ${input.length}`);
  }
  return Buffer.from(input);
}

function resolveOutputAssetBytes32(outputAsset: PublicKey | string | Uint8Array): Buffer {
  if (outputAsset instanceof PublicKey) {
    const buf = Buffer.from(outputAsset.toBytes());
    assertNonZero32(buf, 'outputMint');
    return buf;
  }
  if (outputAsset instanceof Uint8Array) {
    if (outputAsset.length !== 32) {
      throw new RangeError(`outputAsset must be 32 bytes, got ${outputAsset.length}`);
    }
    const buf = Buffer.from(outputAsset);
    assertNonZero32(buf, 'outputAsset');
    return buf;
  }
  const trimmed = outputAsset.trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
    const buf = Buffer.from(trimmed.slice(2), 'hex');
    assertNonZero32(buf, 'outputAsset');
    return buf;
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    // Left-pad 20-byte EVM address into canonical bytes32
    const buf = Buffer.alloc(32);
    Buffer.from(trimmed.slice(2), 'hex').copy(buf, 12);
    assertNonZero32(buf, 'outputAsset');
    return buf;
  }
  // Otherwise parse as Solana base58 PublicKey
  const pk = new PublicKey(trimmed);
  const buf = Buffer.from(pk.toBytes());
  assertNonZero32(buf, 'outputMint');
  return buf;
}

export function validateWeightsBps(weightsBps: readonly number[]): void {
  if (weightsBps.length !== INTEL_NUM_WEIGHTS) {
    throw new RangeError(`weightsBps must have exactly ${INTEL_NUM_WEIGHTS} entries`);
  }
  let sum = 0;
  for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
    const w = weightsBps[i];
    assertUIntRange(w, INTEL_MIN_WEIGHT_BPS, INTEL_MAX_WEIGHT_BPS, `weightsBps[${i}]`);
    sum += w;
  }
  if (sum !== INTEL_BPS_DENOMINATOR) {
    throw new RangeError(`weightsBps sum must equal ${INTEL_BPS_DENOMINATOR}, got ${sum}`);
  }
}

export function validateWeightShiftBps(
  oldWeightsBps: readonly number[],
  newWeightsBps: readonly number[],
): void {
  validateWeightsBps(oldWeightsBps);
  validateWeightsBps(newWeightsBps);
  for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
    const delta = Math.abs(newWeightsBps[i] - oldWeightsBps[i]);
    if (delta > INTEL_MAX_WEIGHT_SHIFT_BPS) {
      throw new RangeError(
        `weightsBps[${i}] shift ${delta} exceeds max ${INTEL_MAX_WEIGHT_SHIFT_BPS} bps`,
      );
    }
  }
}

/**
 * Deterministic SHA-256 policy commitment hash helper.
 */
export function computePolicyCommitmentHash(params: {
  policyEpoch: number | bigint;
  regimeCode: IntelRegimeCode;
  weightsBps: readonly number[];
  maeBps?: number;
  observationsCount?: number | bigint;
}): Buffer {
  assertUIntRange(params.regimeCode, 0, INTEL_MAX_REGIME_CODE, 'regimeCode');
  validateWeightsBps(params.weightsBps);
  const maeBps = params.maeBps ?? 0;
  assertUIntRange(maeBps, 0, INTEL_MAX_APY_BPS, 'maeBps');

  const epoch = BigInt(params.policyEpoch);
  const obs = BigInt(params.observationsCount ?? params.policyEpoch);
  if (epoch < 0n || obs < 0n) {
    throw new RangeError('policyEpoch and observationsCount must be non-negative');
  }

  const buf = Buffer.alloc(8 + 1 + 16 + 8 + 2 + 2);
  let off = 0;
  buf.writeBigUInt64LE(epoch, off);
  off += 8;
  buf.writeUInt8(params.regimeCode, off);
  off += 1;
  for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
    buf.writeUInt16LE(params.weightsBps[i], off);
    off += 2;
  }
  buf.writeBigUInt64LE(obs, off);
  off += 8;
  buf.writeUInt16LE(maeBps, off);
  off += 2;
  buf.writeUInt16LE(INTEL_PROTOCOL_FEE_BPS, off);

  return createHash('sha256')
    .update('turgalium:policy:v1:', 'utf8')
    .update(buf)
    .digest();
}

// =============================================================================
// Exact Fixed-Point APR -> APY Math (Mirrors Rust & Solidity WAD 1e18 Identically)
// =============================================================================

function mulWadRound(a: bigint, b: bigint): bigint {
  return (a * b + WAD / 2n) / WAD;
}

/**
 * Exact WAD (1e18) fixed-point APR -> APY conversion in basis points, matching
 * `programs/turgalium-intel/src/math.rs` and `contracts/TurgaliumStrategyOracle.sol`.
 */
export function aprToApyBpsExact(aprBps: number, compoundingPeriods: number): number {
  assertUIntRange(aprBps, 0, INTEL_MAX_APR_BPS, 'aprBps');
  assertUIntRange(compoundingPeriods, 0, 65_535, 'compoundingPeriods');
  if (aprBps === 0) return 0;
  if (compoundingPeriods === 1) return aprBps;

  const rWad = BigInt(aprBps) * BPS_TO_WAD;
  let factorWad: bigint;

  if (compoundingPeriods === 0) {
    let y = rWad;
    let halvings = 0;
    while (y > WAD / 4n) {
      y >>= 1n;
      halvings += 1;
    }

    let sum = WAD;
    let term = WAD;
    for (let k = 1n; k <= 14n; k += 1n) {
      term = mulWadRound(term, y) / k;
      sum += term;
    }

    let acc = sum;
    for (let i = 0; i < halvings; i += 1) {
      acc = mulWadRound(acc, acc);
    }
    factorWad = acc;
  } else {
    const n = BigInt(compoundingPeriods);
    const rPerPeriod = rWad / n;
    let base = WAD + rPerPeriod;
    let exp = compoundingPeriods;
    let acc = WAD;

    while (exp > 0) {
      if ((exp & 1) === 1) {
        acc = mulWadRound(acc, base);
      }
      exp >>= 1;
      if (exp > 0) {
        base = mulWadRound(base, base);
      }
    }
    factorWad = acc;
  }

  const apyWad = factorWad - WAD;
  const roundedBps = (apyWad + BPS_TO_WAD / 2n) / BPS_TO_WAD;
  return Number(roundedBps);
}

export function verifyAprApyConsistencyBps(
  aprBps: number,
  apyBps: number,
  compoundingPeriods: number,
): { consistent: boolean; expectedApyBps: number; diffBps: number } {
  if (aprBps < 0 || aprBps > INTEL_MAX_APR_BPS) {
    return { consistent: false, expectedApyBps: 0, diffBps: Math.abs(apyBps) };
  }
  const expectedApyBps = aprToApyBpsExact(aprBps, compoundingPeriods);
  const diffBps = Math.abs(apyBps - expectedApyBps);
  const consistent =
    apyBps >= 0 &&
    apyBps <= INTEL_MAX_APY_BPS &&
    expectedApyBps <= INTEL_MAX_APY_BPS &&
    diffBps <= INTEL_APR_APY_TOLERANCE_BPS;
  return { consistent, expectedApyBps, diffBps };
}

// =============================================================================
// Solana PDA Derivation
// =============================================================================

/**
 * Derive canonical `IntelEngineState` PDA: seeds `[b"intel_state", authority]`.
 */
export function deriveIntelStatePda(
  authority: PublicKey | string,
  programId: PublicKey = TURGALIUM_INTEL_PROGRAM_ID,
): [PublicKey, number] {
  const authorityPk = toPubkey(authority);
  return PublicKey.findProgramAddressSync(
    [Buffer.from(INTEL_STATE_SEED, 'utf8'), authorityPk.toBuffer()],
    programId,
  );
}

/**
 * Derive canonical `StrategyRecord` PDA: seeds `[b"strategy", state_pda, strategy_key_hash]`.
 */
export function deriveStrategyRecordPda(
  statePda: PublicKey | string,
  strategyKeyOrHash: string | Uint8Array,
  programId: PublicKey = TURGALIUM_INTEL_PROGRAM_ID,
): [PublicKey, number] {
  const statePk = toPubkey(statePda);
  const keyHash = resolveStrategyKeyHash(strategyKeyOrHash);
  return PublicKey.findProgramAddressSync(
    [Buffer.from(STRATEGY_RECORD_SEED, 'utf8'), statePk.toBuffer(), keyHash],
    programId,
  );
}

// =============================================================================
// Solana Binary Instruction Encoders, Builders & Decoders
// =============================================================================

export function encodeInitializeEngineData(params: InitializeEngineParams): Buffer {
  const feeBps = params.protocolFeeBps ?? INTEL_PROTOCOL_FEE_BPS;
  if (feeBps !== INTEL_PROTOCOL_FEE_BPS) {
    throw new RangeError(`protocolFeeBps MUST be 0, got ${String(feeBps)}`);
  }
  assertUIntRange(params.initialRegimeCode, 0, INTEL_MAX_REGIME_CODE, 'initialRegimeCode');
  validateWeightsBps(params.initialWeightsBps);
  const policyHash = normalizeBytes32(params.initialPolicyHash, 'initialPolicyHash');
  assertNonZero32(policyHash, 'initialPolicyHash');

  const buf = Buffer.alloc(INITIALIZE_ENGINE_DATA_LEN);
  let off = 0;
  buf.writeUInt8(INTEL_IX_TAGS.INITIALIZE_ENGINE, off);
  off += 1;
  buf.writeUInt8(params.initialRegimeCode, off);
  off += 1;
  for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
    buf.writeUInt16LE(params.initialWeightsBps[i], off);
    off += 2;
  }
  policyHash.copy(buf, off);
  off += 32;
  buf.writeUInt16LE(INTEL_PROTOCOL_FEE_BPS, off);
  return buf;
}

export function encodeInitializeEngineIx(params: InitializeEngineIxParams): TransactionInstruction {
  const programId = params.programId ?? TURGALIUM_INTEL_PROGRAM_ID;
  const authorityPk = toPubkey(params.authority);
  const [statePda] = deriveIntelStatePda(authorityPk, programId);
  const data = encodeInitializeEngineData(params);

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: authorityPk, isSigner: true, isWritable: true },
      { pubkey: statePda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export function encodePublishStrategyData(params: PublishStrategySnapshotParams): Buffer {
  const strategyKeyHash = resolveStrategyKeyHash(params.strategyKey);
  const outputMintBytes = resolveOutputAssetBytes32(params.outputMint);
  assertUIntRange(params.aprBps, 0, INTEL_MAX_APR_BPS, 'aprBps');
  assertUIntRange(params.apyBps, 0, INTEL_MAX_APY_BPS, 'apyBps');
  assertUIntRange(params.compoundingPeriods, 0, 65_535, 'compoundingPeriods');
  assertUIntRange(params.tvlUsdK, 0, 0xffff_ffff, 'tvlUsdK');
  assertUIntRange(params.riskTier, 0, INTEL_MAX_RISK_TIER, 'riskTier');
  assertUIntRange(params.regimeMask, 1, INTEL_VALID_REGIME_MASK, 'regimeMask');
  assertUIntRange(params.scoreBps, 0, INTEL_BPS_DENOMINATOR, 'scoreBps');

  const check = verifyAprApyConsistencyBps(params.aprBps, params.apyBps, params.compoundingPeriods);
  if (!check.consistent) {
    throw new RangeError(
      `APR/APY mismatch: aprBps=${params.aprBps}, apyBps=${params.apyBps}, expectedApyBps=${check.expectedApyBps} (diff=${check.diffBps} bps)`,
    );
  }

  const buf = Buffer.alloc(PUBLISH_STRATEGY_DATA_LEN);
  let off = 0;
  buf.writeUInt8(INTEL_IX_TAGS.PUBLISH_STRATEGY_SNAPSHOT, off);
  off += 1;
  strategyKeyHash.copy(buf, off);
  off += 32;
  outputMintBytes.copy(buf, off);
  off += 32;
  buf.writeUInt32LE(params.aprBps, off);
  off += 4;
  buf.writeUInt32LE(params.apyBps, off);
  off += 4;
  buf.writeUInt16LE(params.compoundingPeriods, off);
  off += 2;
  buf.writeUInt32LE(params.tvlUsdK, off);
  off += 4;
  buf.writeUInt8(params.riskTier, off);
  off += 1;
  buf.writeUInt8(params.regimeMask, off);
  off += 1;
  buf.writeUInt16LE(params.scoreBps, off);
  off += 2;
  buf.writeUInt8(params.oneClickEnabled ? 1 : 0, off);
  return buf;
}

export function encodePublishStrategyIx(
  params: PublishStrategySnapshotIxParams,
): TransactionInstruction {
  const programId = params.programId ?? TURGALIUM_INTEL_PROGRAM_ID;
  const authorityPk = toPubkey(params.authority);
  const statePda = params.statePda
    ? toPubkey(params.statePda)
    : deriveIntelStatePda(authorityPk, programId)[0];
  const strategyKeyHash = resolveStrategyKeyHash(params.strategyKey);
  const [strategyPda] = deriveStrategyRecordPda(statePda, strategyKeyHash, programId);
  const data = encodePublishStrategyData(params);

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: authorityPk, isSigner: true, isWritable: true },
      { pubkey: statePda, isSigner: false, isWritable: false },
      { pubkey: strategyPda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export function encodeRecordOutcomeData(params: RecordOutcomeAndEvolveParams): Buffer {
  const strategyKeyHash = resolveStrategyKeyHash(params.strategyKey);
  assertUIntRange(params.predictedApyBps, 0, INTEL_MAX_APY_BPS, 'predictedApyBps');
  assertUIntRange(params.realizedApyBps, 0, INTEL_MAX_APY_BPS, 'realizedApyBps');
  assertUIntRange(params.newRegimeCode, 0, INTEL_MAX_REGIME_CODE, 'newRegimeCode');
  validateWeightsBps(params.newWeightsBps);
  const newPolicyHash = normalizeBytes32(params.newPolicyHash, 'newPolicyHash');
  assertNonZero32(newPolicyHash, 'newPolicyHash');

  const buf = Buffer.alloc(RECORD_OUTCOME_DATA_LEN);
  let off = 0;
  buf.writeUInt8(INTEL_IX_TAGS.RECORD_OUTCOME_AND_EVOLVE, off);
  off += 1;
  strategyKeyHash.copy(buf, off);
  off += 32;
  buf.writeUInt32LE(params.predictedApyBps, off);
  off += 4;
  buf.writeUInt32LE(params.realizedApyBps, off);
  off += 4;
  buf.writeUInt8(params.newRegimeCode, off);
  off += 1;
  for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
    buf.writeUInt16LE(params.newWeightsBps[i], off);
    off += 2;
  }
  newPolicyHash.copy(buf, off);
  return buf;
}

/**
 * Build a Solana `RecordOutcomeAndEvolve` instruction (`programs/turgalium-intel` tag `2`).
 */
export function encodeRecordOutcomeIx(
  params: RecordOutcomeAndEvolveIxParams,
): TransactionInstruction {
  const programId = params.programId ?? TURGALIUM_INTEL_PROGRAM_ID;
  const authorityPk = toPubkey(params.authority);
  const statePda = params.statePda
    ? toPubkey(params.statePda)
    : deriveIntelStatePda(authorityPk, programId)[0];
  const data = encodeRecordOutcomeData(params);

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: authorityPk, isSigner: true, isWritable: false },
      { pubkey: statePda, isSigner: false, isWritable: true },
    ],
    data,
  });
}

export function encodeAssertStrategyGuardData(params: AssertStrategyGuardParams): Buffer {
  const maxStaleness = BigInt(params.maxStalenessSlots);
  if (maxStaleness < 0n || maxStaleness > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError('maxStalenessSlots must fit in u64');
  }
  assertUIntRange(params.minApyBps, 0, INTEL_MAX_APY_BPS, 'minApyBps');
  assertUIntRange(params.maxRiskTier, 0, INTEL_MAX_RISK_TIER, 'maxRiskTier');

  const buf = Buffer.alloc(ASSERT_STRATEGY_GUARD_DATA_LEN);
  buf.writeUInt8(INTEL_IX_TAGS.ASSERT_STRATEGY_GUARD, 0);
  buf.writeBigUInt64LE(maxStaleness, 1);
  buf.writeUInt32LE(params.minApyBps, 9);
  buf.writeUInt8(params.maxRiskTier, 13);
  return buf;
}

/**
 * Build a permissionless Solana `AssertStrategyGuard` instruction (`programs/turgalium-intel` tag `3`)
 * that can be prepended to any 1-click user VersionedTransaction.
 */
export function encodeAssertStrategyGuardIx(
  params: AssertStrategyGuardIxParams,
): TransactionInstruction {
  const programId = params.programId ?? TURGALIUM_INTEL_PROGRAM_ID;
  const statePda = toPubkey(params.statePda);
  const strategyPda = toPubkey(params.strategyPda);
  const data = encodeAssertStrategyGuardData(params);

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: statePda, isSigner: false, isWritable: false },
      { pubkey: strategyPda, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * Decode any binary instruction targeting `programs/turgalium-intel`.
 */
export function decodeIntelInstruction(input: Uint8Array): DecodedIntelInstruction {
  const buf = Buffer.from(input);
  if (buf.length === 0) {
    throw new RangeError('Instruction data cannot be empty');
  }
  const tag = buf.readUInt8(0);

  switch (tag) {
    case INTEL_IX_TAGS.INITIALIZE_ENGINE: {
      if (buf.length !== INITIALIZE_ENGINE_DATA_LEN) {
        throw new RangeError(
          `InitializeEngine expected ${INITIALIZE_ENGINE_DATA_LEN} bytes, got ${buf.length}`,
        );
      }
      const initialRegimeCode = buf.readUInt8(1) as IntelRegimeCode;
      const initialWeightsBps: number[] = [];
      for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
        initialWeightsBps.push(buf.readUInt16LE(2 + i * 2));
      }
      const initialPolicyHash = Buffer.from(buf.subarray(18, 50));
      const protocolFeeBps = buf.readUInt16LE(50);
      return {
        kind: 'InitializeEngine',
        tag: 0,
        initialRegimeCode,
        initialWeightsBps,
        initialPolicyHash,
        protocolFeeBps,
      };
    }
    case INTEL_IX_TAGS.PUBLISH_STRATEGY_SNAPSHOT: {
      if (buf.length !== PUBLISH_STRATEGY_DATA_LEN) {
        throw new RangeError(
          `PublishStrategySnapshot expected ${PUBLISH_STRATEGY_DATA_LEN} bytes, got ${buf.length}`,
        );
      }
      const flag = buf.readUInt8(83);
      if (flag !== 0 && flag !== 1) {
        throw new RangeError(`Invalid oneClickEnabled boolean byte: ${flag}`);
      }
      return {
        kind: 'PublishStrategySnapshot',
        tag: 1,
        strategyKeyHash: Buffer.from(buf.subarray(1, 33)),
        outputMint: new PublicKey(buf.subarray(33, 65)),
        aprBps: buf.readUInt32LE(65),
        apyBps: buf.readUInt32LE(69),
        compoundingPeriods: buf.readUInt16LE(73),
        tvlUsdK: buf.readUInt32LE(75),
        riskTier: buf.readUInt8(79),
        regimeMask: buf.readUInt8(80),
        scoreBps: buf.readUInt16LE(81),
        oneClickEnabled: flag === 1,
      };
    }
    case INTEL_IX_TAGS.RECORD_OUTCOME_AND_EVOLVE: {
      if (buf.length !== RECORD_OUTCOME_DATA_LEN) {
        throw new RangeError(
          `RecordOutcomeAndEvolve expected ${RECORD_OUTCOME_DATA_LEN} bytes, got ${buf.length}`,
        );
      }
      const newWeightsBps: number[] = [];
      for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
        newWeightsBps.push(buf.readUInt16LE(42 + i * 2));
      }
      return {
        kind: 'RecordOutcomeAndEvolve',
        tag: 2,
        strategyKeyHash: Buffer.from(buf.subarray(1, 33)),
        predictedApyBps: buf.readUInt32LE(33),
        realizedApyBps: buf.readUInt32LE(37),
        newRegimeCode: buf.readUInt8(41) as IntelRegimeCode,
        newWeightsBps,
        newPolicyHash: Buffer.from(buf.subarray(58, 90)),
      };
    }
    case INTEL_IX_TAGS.ASSERT_STRATEGY_GUARD: {
      if (buf.length !== ASSERT_STRATEGY_GUARD_DATA_LEN) {
        throw new RangeError(
          `AssertStrategyGuard expected ${ASSERT_STRATEGY_GUARD_DATA_LEN} bytes, got ${buf.length}`,
        );
      }
      return {
        kind: 'AssertStrategyGuard',
        tag: 3,
        maxStalenessSlots: buf.readBigUInt64LE(1),
        minApyBps: buf.readUInt32LE(9),
        maxRiskTier: buf.readUInt8(13),
      };
    }
    default:
      throw new RangeError(`Unknown Turgalium Intel instruction tag: ${tag}`);
  }
}

// =============================================================================
// Solana On-Chain Account Decoders
// =============================================================================

export function decodeIntelEngineState(input: Uint8Array): IntelEngineStateAccount {
  const buf = Buffer.from(input);
  if (buf.length < INTEL_STATE_BYTE_LEN) {
    throw new RangeError(
      `IntelEngineState requires at least ${INTEL_STATE_BYTE_LEN} bytes, got ${buf.length}`,
    );
  }
  if (!buf.subarray(0, 8).equals(INTEL_STATE_DISCRIMINATOR)) {
    throw new RangeError('Invalid IntelEngineState account discriminator');
  }
  const version = buf.readUInt8(8);
  if (version !== INTEL_STATE_VERSION) {
    throw new RangeError(`Unsupported IntelEngineState version: ${version}`);
  }
  const authority = new PublicKey(buf.subarray(9, 41));
  const policyEpoch = buf.readBigUInt64LE(41);
  const regimeCode = buf.readUInt8(49);
  const regimeName = regimeCodeToName(regimeCode);
  const weightsBps: number[] = [];
  for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
    weightsBps.push(buf.readUInt16LE(50 + i * 2));
  }
  const observationsCount = buf.readBigUInt64LE(66);
  const maeBps = buf.readUInt16LE(74);
  const policyHash = Buffer.from(buf.subarray(76, 108));
  const lastUpdatedSlot = buf.readBigUInt64LE(108);
  const protocolFeeBps = buf.readUInt16LE(116);
  const bump = buf.readUInt8(118);

  return {
    version,
    authority,
    policyEpoch,
    regimeCode: regimeCode as IntelRegimeCode,
    regimeName,
    weightsBps,
    observationsCount,
    maeBps,
    policyHash,
    policyHashHex: `0x${policyHash.toString('hex')}`,
    lastUpdatedSlot,
    protocolFeeBps,
    bump,
  };
}

export function decodeStrategyRecord(input: Uint8Array): StrategyRecordAccount {
  const buf = Buffer.from(input);
  if (buf.length < STRATEGY_RECORD_BYTE_LEN) {
    throw new RangeError(
      `StrategyRecord requires at least ${STRATEGY_RECORD_BYTE_LEN} bytes, got ${buf.length}`,
    );
  }
  if (!buf.subarray(0, 8).equals(STRATEGY_RECORD_DISCRIMINATOR)) {
    throw new RangeError('Invalid StrategyRecord account discriminator');
  }
  const strategyKeyHash = Buffer.from(buf.subarray(8, 40));
  const outputMint = new PublicKey(buf.subarray(40, 72));
  const aprBps = buf.readUInt32LE(72);
  const apyBps = buf.readUInt32LE(76);
  const compoundingPeriods = buf.readUInt16LE(80);
  const tvlUsdK = buf.readUInt32LE(82);
  const riskTier = buf.readUInt8(86);
  const regimeMask = buf.readUInt8(87);
  const scoreBps = buf.readUInt16LE(88);
  const flag = buf.readUInt8(90);
  if (flag !== 0 && flag !== 1) {
    throw new RangeError(`Invalid StrategyRecord oneClickEnabled byte: ${flag}`);
  }
  const updatedSlot = buf.readBigUInt64LE(91);
  const bump = buf.readUInt8(99);

  return {
    strategyKeyHash,
    strategyKeyHashHex: `0x${strategyKeyHash.toString('hex')}`,
    outputMint,
    aprBps,
    apyBps,
    compoundingPeriods,
    tvlUsdK,
    riskTier,
    regimeMask,
    scoreBps,
    oneClickEnabled: flag === 1,
    updatedSlot,
    bump,
  };
}

// =============================================================================
// EVM ABI Calldata Encoders (Zero External Dependencies)
// =============================================================================

function abiEncodeUintWord(value: number | bigint): string {
  const n = BigInt(value);
  if (n < 0n || n >= 1n << 256n) {
    throw new RangeError(`ABI uint256 value out of range: ${n.toString()}`);
  }
  return n.toString(16).padStart(64, '0');
}

function abiEncodeBytes32Word(buf: Buffer): string {
  if (buf.length !== 32) {
    throw new RangeError(`ABI bytes32 must be 32 bytes, got ${buf.length}`);
  }
  return buf.toString('hex');
}

/**
 * Encode EVM ABI calldata for `TurgaliumStrategyOracle.recordOutcomeAndEvolve(
 *   bytes32 strategyKeyHash,
 *   uint32 predictedApyBps,
 *   uint32 realizedApyBps,
 *   uint8 newRegimeCode,
 *   uint16[8] newWeightsBps,
 *   bytes32 newPolicyHash
 * )`.
 */
export function encodeEvmEvolveCalldata(params: EvmRecordOutcomeAndEvolveParams): `0x${string}` {
  const strategyKeyHash = resolveStrategyKeyHash(params.strategyKey);
  assertUIntRange(params.predictedApyBps, 0, INTEL_MAX_APY_BPS, 'predictedApyBps');
  assertUIntRange(params.realizedApyBps, 0, INTEL_MAX_APY_BPS, 'realizedApyBps');
  assertUIntRange(params.newRegimeCode, 0, INTEL_MAX_REGIME_CODE, 'newRegimeCode');
  validateWeightsBps(params.newWeightsBps);
  const newPolicyHash = normalizeBytes32(params.newPolicyHash, 'newPolicyHash');
  assertNonZero32(newPolicyHash, 'newPolicyHash');

  const words: string[] = [
    abiEncodeBytes32Word(strategyKeyHash),
    abiEncodeUintWord(params.predictedApyBps),
    abiEncodeUintWord(params.realizedApyBps),
    abiEncodeUintWord(params.newRegimeCode),
  ];
  for (let i = 0; i < INTEL_NUM_WEIGHTS; i += 1) {
    words.push(abiEncodeUintWord(params.newWeightsBps[i]));
  }
  words.push(abiEncodeBytes32Word(newPolicyHash));

  return `${EVM_STRATEGY_ORACLE_SELECTORS.recordOutcomeAndEvolve}${words.join('')}` as `0x${string}`;
}

/**
 * Encode EVM ABI calldata for `TurgaliumStrategyOracle.publishStrategy(...)`.
 */
export function encodeEvmPublishStrategyCalldata(params: EvmPublishStrategyParams): `0x${string}` {
  const strategyKeyHash = resolveStrategyKeyHash(params.strategyKey);
  const outputAsset = resolveOutputAssetBytes32(params.outputAsset);
  assertUIntRange(params.aprBps, 0, INTEL_MAX_APR_BPS, 'aprBps');
  assertUIntRange(params.apyBps, 0, INTEL_MAX_APY_BPS, 'apyBps');
  assertUIntRange(params.compoundingPeriods, 0, 65_535, 'compoundingPeriods');
  assertUIntRange(params.tvlUsdK, 0, 0xffff_ffff, 'tvlUsdK');
  assertUIntRange(params.riskTier, 0, INTEL_MAX_RISK_TIER, 'riskTier');
  assertUIntRange(params.regimeMask, 1, INTEL_VALID_REGIME_MASK, 'regimeMask');
  assertUIntRange(params.scoreBps, 0, INTEL_BPS_DENOMINATOR, 'scoreBps');

  const check = verifyAprApyConsistencyBps(params.aprBps, params.apyBps, params.compoundingPeriods);
  if (!check.consistent) {
    throw new RangeError(
      `APR/APY mismatch: aprBps=${params.aprBps}, apyBps=${params.apyBps}, expectedApyBps=${check.expectedApyBps}`,
    );
  }

  const words: string[] = [
    abiEncodeBytes32Word(strategyKeyHash),
    abiEncodeBytes32Word(outputAsset),
    abiEncodeUintWord(params.aprBps),
    abiEncodeUintWord(params.apyBps),
    abiEncodeUintWord(params.compoundingPeriods),
    abiEncodeUintWord(params.tvlUsdK),
    abiEncodeUintWord(params.riskTier),
    abiEncodeUintWord(params.regimeMask),
    abiEncodeUintWord(params.scoreBps),
    abiEncodeUintWord(params.oneClickEnabled ? 1 : 0),
  ];

  return `${EVM_STRATEGY_ORACLE_SELECTORS.publishStrategy}${words.join('')}` as `0x${string}`;
}

/**
 * Encode EVM ABI calldata for `TurgaliumStrategyOracle.assertStrategyGuard(...)`.
 */
export function encodeEvmAssertStrategyGuardCalldata(
  params: EvmAssertStrategyGuardParams,
): `0x${string}` {
  const strategyKeyHash = resolveStrategyKeyHash(params.strategyKey);
  const maxStaleness = BigInt(params.maxStalenessSeconds);
  if (maxStaleness < 0n || maxStaleness > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError('maxStalenessSeconds must fit in uint64');
  }
  assertUIntRange(params.minApyBps, 0, INTEL_MAX_APY_BPS, 'minApyBps');
  assertUIntRange(params.maxRiskTier, 0, INTEL_MAX_RISK_TIER, 'maxRiskTier');

  const words: string[] = [
    abiEncodeBytes32Word(strategyKeyHash),
    abiEncodeUintWord(maxStaleness),
    abiEncodeUintWord(params.minApyBps),
    abiEncodeUintWord(params.maxRiskTier),
  ];

  return `${EVM_STRATEGY_ORACLE_SELECTORS.assertStrategyGuard}${words.join('')}` as `0x${string}`;
}

// =============================================================================
// High-Level Commitment Bundle Helper (for Strategy Backend)
// =============================================================================

export function buildOnChainIntelCommitment(
  params: OnChainIntelCommitmentParams,
): OnChainIntelCommitment {
  const programId = params.programId ?? TURGALIUM_INTEL_PROGRAM_ID;
  const [statePda, stateBump] = deriveIntelStatePda(params.authority, programId);
  const strategyKeyHash = hashStrategyKey(params.strategyId);
  const [strategyPda, strategyBump] = deriveStrategyRecordPda(statePda, strategyKeyHash, programId);
  const policyHash = normalizeBytes32(params.policyHash, 'policyHash');
  assertNonZero32(policyHash, 'policyHash');

  const solanaEvolveData = encodeRecordOutcomeData({
    strategyKey: strategyKeyHash,
    predictedApyBps: params.predictedApyBps,
    realizedApyBps: params.realizedApyBps,
    newRegimeCode: params.regimeCode,
    newWeightsBps: params.weightsBps,
    newPolicyHash: policyHash,
  });

  const solanaGuardData = encodeAssertStrategyGuardData({
    maxStalenessSlots: params.maxStalenessSlots ?? 150,
    minApyBps: params.minApyBps ?? 0,
    maxRiskTier: params.maxRiskTier ?? INTEL_MAX_RISK_TIER,
  });

  const evmEvolveCalldata = encodeEvmEvolveCalldata({
    strategyKey: strategyKeyHash,
    predictedApyBps: params.predictedApyBps,
    realizedApyBps: params.realizedApyBps,
    newRegimeCode: params.regimeCode,
    newWeightsBps: params.weightsBps,
    newPolicyHash: policyHash,
  });

  return {
    deployed: false,
    protocolFeeBps: INTEL_PROTOCOL_FEE_BPS,
    solanaProgramId: programId.toBase58(),
    statePda: statePda.toBase58(),
    stateBump,
    strategyPda: strategyPda.toBase58(),
    strategyBump,
    strategyKeyHashHex: `0x${strategyKeyHash.toString('hex')}`,
    policyHashHex: `0x${policyHash.toString('hex')}`,
    solanaEvolveIxDataHex: `0x${solanaEvolveData.toString('hex')}`,
    solanaEvolveIxDataBase64: solanaEvolveData.toString('base64'),
    solanaGuardIxDataHex: `0x${solanaGuardData.toString('hex')}`,
    solanaGuardIxDataBase64: solanaGuardData.toString('base64'),
    evmEvolveCalldata,
  };
}
