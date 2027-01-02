#!/usr/bin/env tsx
/**
 * Turgalium Fail-Closed, Idempotent "Deploy-When-Needed" Contract Runner.
 *
 * Usage:
 *   npx tsx scripts/deploy-needed-contracts.ts --chain <chain|needed|all> [--dry-run] [--broadcast] [--json]
 *
 * Security invariants:
 *   - Fail-closed: NEVER broadcasts unless `--broadcast` is explicitly passed.
 *   - Idempotent: Checks live `eth_getCode` at deterministic CREATE2 address and skips if already deployed.
 *   - Funded-only: Refuses fail-closed with exact native funding shortfall if deployer lacks gas (+ safety margin).
 *   - Zero key leakage: Never reads key file during `--dry-run`, passes key ONLY via subprocess env during `--broadcast`,
 *     never prints/logs/commits any private key, and scrubs 64-hex secrets from subprocess output.
 *   - Two-step ownership: the deployer nominates a successor. Only that wallet can accept.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keccak_256 } from '@noble/hashes/sha3';
import { EVM_CHAINS } from '../src/scanner/chains.js';
import { evmJsonRpcCall, formatUnits } from '../src/scanner/rpc.js';
import type { EvmChainId } from '../src/scanner/types.js';
import {
  AAVE_V2_LENDING_POOLS,
  BALANCER_V2_FLASH_VAULTS,
  COMPOUND_V2_COMPTROLLERS,
  COMPOUND_V3_COMETS,
  getAllowedAaveV3Pools,
  MORPHO_BLUE_SINGLETONS,
} from '../src/defi/extractors.js';
import {
  deploymentOwnership,
  loadCanonicalDeploymentsManifest,
  type OwnershipState,
  type TurgaliumDeploymentsManifest,
  type VerifiedContractDeployment,
} from '../src/defi/aave-unwind.js';
import {
  CANONICAL_FLASH_SWAP_ROUTERS,
  inspectCompoundV2FullPosition,
} from '../src/defi/flash-unwind.js';
import { deriveEvmAddressFromPrivateKey } from '../src/relayer/broadcaster.js';

export const DEFAULT_DEPLOYER_ADDRESS = '0x305b39ae991fb9a93356a14d2B6575dfe687A118';
export const DEFAULT_TARGET_OWNER = '0xb7b570Dc117b4946925bc39166418516FB011CbB';
export const DETERMINISTIC_CREATE2_DEPLOYER = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
export const FLASH_UNWIND_SALT_LABEL = 'TURGALIUM_FLASH_UNWIND_V2_UNIVERSAL';
export const FLASH_UNWIND_SALT_HEX =
  '0x' + Buffer.from(keccak_256(Buffer.from(FLASH_UNWIND_SALT_LABEL, 'utf8'))).toString('hex');
export const DEFAULT_ESTIMATED_DEPLOY_GAS = 7_600_000n;
export const EIP170_MAX_RUNTIME_BYTES = 24_576;

const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const HYPEREVM_CHAIN_ID = 999;
const HYPEREVM_BIG_BLOCK_MIN_GAS = 10_000_000n;

// Exact 4-byte selectors on TurgaliumFlashUnwind (verified via `cast sig`)
const CONTRACT_SELECTORS = {
  owner: '0x8da5cb5b', // owner()
  pendingOwner: '0xe30c3978', // pendingOwner()
  paused: '0x5c975abb', // paused()
  allowedPools: '0x25bb0b6b', // allowedPools(address)
  allowedSwapRouters: '0x7b711bbb', // allowedSwapRouters(address)
  protocolFlags: '0xa746dad2', // protocolFlags(address)
} as const;

const PROTOCOL_FLAG_BITS = {
  aaveV3: 1 << 0,
  aaveV2: 1 << 1,
  compoundV3: 1 << 2,
  compoundV2: 1 << 3,
  morphoBlue: 1 << 4,
  balancerV2: 1 << 5,
} as const;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_DEPLOYMENTS_PATH = path.join(REPO_ROOT, 'contracts', 'deployments.json');
const DEFAULT_ARTIFACT_PATH = path.join(
  REPO_ROOT,
  'out',
  'TurgaliumFlashUnwind.sol',
  'TurgaliumFlashUnwind.json'
);
const DEFAULT_KEY_FILE = path.join(
  os.homedir(),
  '.credentials',
  'turgalium-flash-unwind-deployer.key'
);

/** Mirrors `DeployTurgaliumFlashUnwind.getChainPools(uint256 chainId)` exactly. */
export const SCRIPT_POOLS_BY_CHAIN_ID: Readonly<Record<number, readonly string[]>> = {
  143: ['0x80F00661b13CC5F6ccd3885bE7b4C9c67545D585'],
  1: [
    '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
    '0x4e033931ad43597d96D6bcc25c280717730B58B1',
    '0x0AA97c284e98396202b6A04024F5E2c65026F3c0',
    '0xC13e21B648A5Ee794902342038FF3aDAB66BE987',
  ],
  8453: [
    '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5',
    '0x8F44Fd754285aa6A2b8B9B97739B79746e0475a7',
    '0x30798cFe2CCa822321ceed7e6085e633aAbC492F',
  ],
  42161: ['0x794a61358D6845594F94dc1DB02A252b5b4814aD'],
  10: ['0x794a61358D6845594F94dc1DB02A252b5b4814aD'],
  137: ['0x794a61358D6845594F94dc1DB02A252b5b4814aD'],
  43114: ['0x794a61358D6845594F94dc1DB02A252b5b4814aD'],
  56: [
    '0x6807dc923806fE8Fd134338EABCA509979a7e0cB',
    '0xcB0620b181140e57D1C0D8b724cde623cA963c8C',
  ],
  100: [
    '0xb50201558B00496A145fE76f7424749556E326D8',
    '0x2Dae5307c5E3FD1CF5A72Cb6F698f915860607e0',
  ],
  5000: ['0xCFa5aE7c2CE8Fadc6426C1ff872cA45378Fb7cF3'],
  59144: [
    '0xc47b8C00b0f69a36fa203Ffeac0334874574a8Ac',
    '0x2f9bB73a8e98793e26Cb2F6C4ad037BDf1C6B269',
  ],
  534352: ['0x11fCfe756c05AD438e312a7fd934381537D3cFfe'],
  324: [
    '0x78e30497a3c7527d953c6B1E3541b021A98Ac43c',
    '0x4d9429246EA989C9CeE203B43F6d1C7D83e3B8F8',
  ],
  57073: ['0x2816cf15F6d2A220E789aA011D5EE4eB6c47FEbA'],
  146: ['0x5362dBb1e601abF3a4c14c22ffEdA64042E5eAA3'],
  999: [
    '0x00A89d7a5A02160f20150EbEA7a2b5E4879A1A8b',
    '0xceCcE0EB9DD2Ef7996e01e25DD70e461F918A14b',
  ],
};

/** Mirrors `DeployTurgaliumFlashUnwind.getChainRouters(uint256 chainId)` exactly. */
export function getScriptCandidateRouters(chainId: number): string[] {
  if (chainId === 143) {
    return [
      CANONICAL_FLASH_SWAP_ROUTERS.kyberswapV2,
      CANONICAL_FLASH_SWAP_ROUTERS.lifiDiamondMonad,
      CANONICAL_FLASH_SWAP_ROUTERS.openOceanExchange,
    ];
  }
  return [
    CANONICAL_FLASH_SWAP_ROUTERS.kyberswapV2,
    CANONICAL_FLASH_SWAP_ROUTERS.lifiDiamond,
    CANONICAL_FLASH_SWAP_ROUTERS.openOceanExchange,
  ];
}

export interface ExtendedMarketsConfig {
  aaveV2: string[];
  compoundV3: string[];
  compoundV2: string[];
  morphoBlue: string[];
  balancerV2: string[];
}

export function getScriptCandidateExtendedMarkets(chain: EvmChainId): ExtendedMarketsConfig {
  return {
    aaveV2: AAVE_V2_LENDING_POOLS[chain] ? [AAVE_V2_LENDING_POOLS[chain]!] : [],
    compoundV3: [...(COMPOUND_V3_COMETS[chain] ?? [])],
    compoundV2: [...(COMPOUND_V2_COMPTROLLERS[chain] ?? [])],
    morphoBlue: MORPHO_BLUE_SINGLETONS[chain] ? [MORPHO_BLUE_SINGLETONS[chain]!] : [],
    balancerV2: BALANCER_V2_FLASH_VAULTS[chain] ? [BALANCER_V2_FLASH_VAULTS[chain]!] : [],
  };
}

export interface DeployCliOptions {
  chainTarget: EvmChainId | 'needed' | 'all';
  dryRun: boolean;
  broadcast: boolean;
  json: boolean;
  owner: string;
  deployer: string;
  user: string;
  keyFile: string;
  deploymentsPath: string;
  safetyMultiplier: number;
}

export interface ActiveDebtNeed {
  chain: EvmChainId;
  family: 'aave_v3' | 'aave_v2' | 'compound_v3' | 'compound_v2';
  market: string;
  collateralUsd?: number;
  debtUsd?: number;
  healthFactor?: number | null;
  detail: string;
}

export interface FundingAssessment {
  deployer: string;
  nativeSymbol: string;
  balanceWei: bigint;
  balanceUi: number;
  gasPriceWei: bigint;
  gasPriceGwei: number;
  estimatedGasUnits: bigint;
  estimatedCostWei: bigint;
  estimatedCostUi: number;
  requiredWithSafetyWei: bigint;
  requiredWithSafetyUi: number;
  shortfallWei: bigint;
  shortfallUi: number;
  recommendedTopUpWei: bigint;
  recommendedTopUpUi: number;
  isFunded: boolean;
}

export interface PostDeployVerification {
  ok: boolean;
  runtimeBytecodeBytes: number;
  eip170Ok: boolean;
  paused: boolean | null;
  owner: string | null;
  pendingOwner: string | null;
  ownershipState: OwnershipState;
  ownershipOk: boolean;
  allowlistsOk: boolean;
  failedChecks: string[];
}

export interface ChainDeployReport {
  chain: EvmChainId;
  chainId: number;
  chainName: string;
  nativeSymbol: string;
  needed: boolean;
  needReasons: string[];
  predictedAddress: string;
  status:
    | 'already_deployed'
    | 'deployed_live'
    | 'dry_run_ok'
    | 'underfunded'
    | 'blocked_big_blocks'
    | 'blocked_preflight'
    | 'failed';
  rpcUrl: string;
  funding: {
    deployer: string;
    balanceUi: number;
    gasPriceGwei: number;
    estimatedGasUnits: number;
    estimatedCostUi: number;
    requiredWithSafetyUi: number;
    shortfallUi: number;
    recommendedTopUpUi: number;
    isFunded: boolean;
  };
  hyperEvmUsingBigBlocks?: boolean;
  hyperEvmForkBigBlock?: number;
  simulatedGasUnits?: number;
  deployTx?: string;
  configureTx?: string;
  transferOwnershipTx?: string;
  blockNumber?: number;
  verification?: PostDeployVerification;
  message: string;
}

export function toChecksumAddress(address: string): string {
  const lower = address.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(lower)) {
    throw new Error(`Invalid EVM address: ${address}`);
  }
  const hashHex = Buffer.from(keccak_256(Buffer.from(lower, 'utf8'))).toString('hex');
  let out = '0x';
  for (let i = 0; i < 40; i++) {
    const ch = lower[i];
    out += parseInt(hashHex[i], 16) >= 8 ? ch.toUpperCase() : ch;
  }
  return out;
}

function padAddress(addr: string): string {
  return addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

function padUint256(n: number | bigint): string {
  const bi = typeof n === 'bigint' ? n : BigInt(n);
  return bi.toString(16).padStart(64, '0');
}

function decodeWordUint(hex: string, wordIndex = 0): bigint {
  const clean = hex.replace(/^0x/i, '');
  const start = wordIndex * 64;
  if (clean.length < start + 64) return 0n;
  return BigInt('0x' + clean.slice(start, start + 64));
}

function decodeWordAddress(hex: string, wordIndex = 0): string | null {
  const clean = hex.replace(/^0x/i, '');
  const start = wordIndex * 64;
  if (clean.length < start + 64) return null;
  const raw = '0x' + clean.slice(start + 24, start + 64);
  return EVM_ADDR_RE.test(raw) ? toChecksumAddress(raw) : null;
}

/**
 * Computes exact EIP-1014 CREATE2 address for `TurgaliumFlashUnwind(deployer, pools, routers)`
 * deployed via Foundry's canonical keyless deployer (0x4e59b448...).
 */
export function computeFlashUnwindCreate2Address(params: {
  creationBytecodeHex: string;
  deployer: string;
  pools: readonly string[];
  routers: readonly string[];
  saltHex?: string;
  create2Deployer?: string;
}): string {
  const creation = params.creationBytecodeHex.replace(/^0x/i, '').toLowerCase();
  const creator = (params.create2Deployer ?? DETERMINISTIC_CREATE2_DEPLOYER)
    .replace(/^0x/i, '')
    .toLowerCase();
  const salt = (params.saltHex ?? FLASH_UNWIND_SALT_HEX).replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(salt)) {
    throw new Error('CREATE2 salt must be 32-byte hex.');
  }
  const offPools = 3 * 32;
  const offRouters = offPools + (1 + params.pools.length) * 32;
  const encodedArgs = [
    padAddress(params.deployer),
    padUint256(offPools),
    padUint256(offRouters),
    padUint256(params.pools.length),
    ...params.pools.map(padAddress),
    padUint256(params.routers.length),
    ...params.routers.map(padAddress),
  ].join('');
  const initCodeHex = creation + encodedArgs;
  const initCodeHash = Buffer.from(keccak_256(Buffer.from(initCodeHex, 'hex'))).toString('hex');
  const preimage = `ff${creator}${salt}${initCodeHash}`;
  const hashHex = Buffer.from(keccak_256(Buffer.from(preimage, 'hex'))).toString('hex');
  return toChecksumAddress('0x' + hashHex.slice(24));
}

export function computeFundingRequirement(params: {
  deployer: string;
  nativeSymbol: string;
  balanceWei: bigint;
  gasPriceWei: bigint;
  estimatedGasUnits?: bigint;
  safetyMultiplier?: number;
  chain?: EvmChainId;
}): FundingAssessment {
  const estimatedGasUnits = params.estimatedGasUnits ?? DEFAULT_ESTIMATED_DEPLOY_GAS;
  // Never treat 0-gwei RPC responses as free when sizing safety requirements (floor at 0.01 gwei)
  const effectiveGasPriceWei = params.gasPriceWei > 0n ? params.gasPriceWei : 10_000_000n;
  const multBps = BigInt(Math.max(110, Math.round((params.safetyMultiplier ?? 1.5) * 100)));
  const estimatedCostWei = estimatedGasUnits * effectiveGasPriceWei;
  const requiredWithSafetyWei = (estimatedCostWei * multBps + 99n) / 100n;
  const isFunded = params.balanceWei >= requiredWithSafetyWei;
  const shortfallWei = isFunded ? 0n : requiredWithSafetyWei - params.balanceWei;

  // Practical minimum recommended top-up per chain so operators don't get tripped by gas spikes
  const minRecommendedWei =
    params.chain === 'hyperevm'
      ? 50_000_000_000_000_000n // 0.05 HYPE
      : params.chain === 'monad'
      ? 1_000_000_000_000_000_000n // 1 MON
      : params.nativeSymbol === 'ETH'
      ? 5_000_000_000_000_000n // 0.005 ETH
      : 100_000_000_000_000_000n; // 0.1 native token
  const rawRec = shortfallWei * 2n;
  const recommendedTopUpWei = isFunded ? 0n : rawRec > minRecommendedWei ? rawRec : minRecommendedWei;

  return {
    deployer: params.deployer,
    nativeSymbol: params.nativeSymbol,
    balanceWei: params.balanceWei,
    balanceUi: Number(formatUnits(params.balanceWei, 18).toFixed(6)),
    gasPriceWei: params.gasPriceWei,
    gasPriceGwei: Number((Number(params.gasPriceWei) / 1e9).toFixed(6)),
    estimatedGasUnits,
    estimatedCostWei,
    estimatedCostUi: Number(formatUnits(estimatedCostWei, 18).toFixed(6)),
    requiredWithSafetyWei,
    requiredWithSafetyUi: Number(formatUnits(requiredWithSafetyWei, 18).toFixed(6)),
    shortfallWei,
    shortfallUi: Number(formatUnits(shortfallWei, 18).toFixed(6)),
    recommendedTopUpWei,
    recommendedTopUpUi: Number(formatUnits(recommendedTopUpWei, 18).toFixed(6)),
    isFunded,
  };
}

/** Scrubs any private key or accidental 64-hex secret from captured output. */
export function redactSecrets(text: string, secretValues: readonly string[] = []): string {
  let out = text;
  for (const s of secretValues) {
    const clean = s.trim();
    if (!clean) continue;
    const noPrefix = clean.replace(/^0x/i, '');
    if (noPrefix.length >= 32) {
      out = out.split(clean).join('[REDACTED_KEY]');
      out = out.split(noPrefix).join('[REDACTED_KEY]');
    }
  }
  out = out.replace(/TURGALIUM_DEPLOYER_PRIVATE_KEY\s*=\s*\S+/gi, 'TURGALIUM_DEPLOYER_PRIVATE_KEY=[REDACTED]');
  out = out.replace(/--private-key\s+\S+/gi, '--private-key [REDACTED]');
  return out;
}

export function parseCliArgs(argv: readonly string[]): DeployCliOptions {
  let chainRaw = 'needed';
  let dryRunFlag = false;
  let broadcastFlag = false;
  let json = false;
  let owner = DEFAULT_TARGET_OWNER;
  let deployer = DEFAULT_DEPLOYER_ADDRESS;
  let user = '';
  let keyFile = DEFAULT_KEY_FILE;
  let deploymentsPath = DEFAULT_DEPLOYMENTS_PATH;
  let safetyMultiplier = 1.5;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--chain') {
      const val = argv[++i];
      if (!val) throw new Error('--chain requires a value (<chain|needed|all>).');
      chainRaw = val.trim().toLowerCase();
    } else if (arg.startsWith('--chain=')) {
      chainRaw = arg.slice('--chain='.length).trim().toLowerCase();
    } else if (arg === '--dry-run') {
      dryRunFlag = true;
    } else if (arg === '--broadcast') {
      broadcastFlag = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--owner') {
      owner = argv[++i] ?? '';
    } else if (arg === '--deployer') {
      deployer = argv[++i] ?? '';
    } else if (arg === '--user') {
      user = argv[++i] ?? '';
    } else if (arg === '--key-file') {
      keyFile = argv[++i] ?? '';
    } else if (arg === '--deployments-path') {
      deploymentsPath = argv[++i] ?? '';
    } else if (arg === '--safety-multiplier') {
      const parsed = Number(argv[++i]);
      if (!Number.isFinite(parsed) || parsed < 1.1 || parsed > 10) {
        throw new Error('--safety-multiplier must be between 1.1 and 10.');
      }
      safetyMultiplier = parsed;
    } else if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`);
    }
  }

  if (dryRunFlag && broadcastFlag) {
    throw new Error('Cannot pass both --dry-run and --broadcast.');
  }

  if (chainRaw !== 'needed' && chainRaw !== 'all' && !(chainRaw in EVM_CHAINS)) {
    throw new Error(
      `Unsupported --chain "${chainRaw}". Expected "needed", "all", or one of: ${Object.keys(EVM_CHAINS).join(', ')}`
    );
  }

  if (!EVM_ADDR_RE.test(owner) || owner.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`Invalid --owner EVM address: ${owner}`);
  }
  if (!EVM_ADDR_RE.test(deployer) || deployer.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`Invalid --deployer EVM address: ${deployer}`);
  }
  const resolvedUser = user ? user : owner;
  if (!EVM_ADDR_RE.test(resolvedUser) || resolvedUser.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`Invalid --user EVM address: ${resolvedUser}`);
  }

  return {
    chainTarget: chainRaw as EvmChainId | 'needed' | 'all',
    dryRun: !broadcastFlag,
    broadcast: broadcastFlag,
    json,
    owner: toChecksumAddress(owner),
    deployer: toChecksumAddress(deployer),
    user: toChecksumAddress(resolvedUser),
    keyFile,
    deploymentsPath,
    safetyMultiplier,
  };
}

function printUsage(): void {
  console.log(
    [
      'Usage: npx tsx scripts/deploy-needed-contracts.ts [options]',
      '',
      'Options:',
      '  --chain <chain|needed|all>   Target EVM chain key, "needed" (default), or "all"',
      '  --dry-run                    Simulate only without broadcasting (default)',
      '  --broadcast                  Broadcast on-chain via Foundry if funded & verified',
      '  --owner <0x...>              Target owner for 2-step transferOwnership',
      '  --deployer <0x...>           Expected deployer EOA address',
      '  --user <0x...>               Wallet audited for active debts when --chain needed',
      '  --key-file <path>            Path to deployer private key (read ONLY on --broadcast)',
      '  --safety-multiplier <num>    Gas funding safety multiplier (default: 1.5)',
      '  --json                       Emit machine-readable JSON summary',
    ].join('\n')
  );
}

export function upsertDeploymentRecord(
  manifestPath: string,
  record: VerifiedContractDeployment,
  meta?: { deployer?: string; targetOwner?: string }
): TurgaliumDeploymentsManifest {
  const existing = loadCanonicalDeploymentsManifest(manifestPath);
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const deployments: VerifiedContractDeployment[] = existing ? [...existing.deployments] : [];
  const idx = deployments.findIndex(
    (d) => d.chainId === record.chainId && d.contractName === record.contractName
  );
  if (idx >= 0) {
    deployments[idx] = record;
  } else {
    deployments.push(record);
  }
  deployments.sort((a, b) => a.chainId - b.chainId || a.contractName.localeCompare(b.contractName));

  const next: TurgaliumDeploymentsManifest = {
    schemaVersion: existing?.schemaVersion ?? 1,
    updatedAt: nowIso,
    deployer: meta?.deployer ?? existing?.deployer ?? DEFAULT_DEPLOYER_ADDRESS,
    targetOwner: meta?.targetOwner ?? existing?.targetOwner ?? DEFAULT_TARGET_OWNER,
    create2Deployer: existing?.create2Deployer ?? DETERMINISTIC_CREATE2_DEPLOYER,
    flashUnwindSalt: existing?.flashUnwindSalt ?? FLASH_UNWIND_SALT_HEX,
    flashUnwindEstimatedGasUnits:
      existing?.flashUnwindEstimatedGasUnits ?? Number(DEFAULT_ESTIMATED_DEPLOY_GAS),
    deployments,
  };

  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const tmpPath = `${manifestPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, manifestPath);
  return next;
}

function foundryEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const foundryBin = path.join(os.homedir(), '.foundry', 'bin');
  const curPath = process.env.PATH ?? '';
  const nextPath = curPath.includes(foundryBin) ? curPath : `${foundryBin}:${curPath}`;
  return { ...process.env, PATH: nextPath, ...extra };
}

function loadCreationBytecodeHex(): string {
  if (!fs.existsSync(DEFAULT_ARTIFACT_PATH)) {
    const build = spawnSync('forge', ['build'], {
      cwd: REPO_ROOT,
      env: foundryEnv(),
      encoding: 'utf8',
    });
    if (build.status !== 0) {
      throw new Error(`forge build failed: ${redactSecrets(build.stderr || build.stdout || '')}`);
    }
  }
  const artifact = JSON.parse(fs.readFileSync(DEFAULT_ARTIFACT_PATH, 'utf8')) as {
    bytecode?: { object?: string };
  };
  const obj = artifact.bytecode?.object;
  if (!obj || obj === '0x') {
    throw new Error(`Missing creation bytecode in ${DEFAULT_ARTIFACT_PATH}`);
  }
  return obj;
}

async function getCodeBytes(rpcUrls: string[], addr: string): Promise<{ hasCode: boolean; bytes: number }> {
  const res = await evmJsonRpcCall<string>(rpcUrls, 'eth_getCode', [addr, 'latest'], 6000);
  if (!res.result || res.result === '0x' || res.result === '0x0') {
    return { hasCode: false, bytes: 0 };
  }
  return { hasCode: true, bytes: (res.result.length - 2) / 2 };
}

async function filterLiveAddresses(rpcUrls: string[], addrs: readonly string[]): Promise<string[]> {
  const checked = await Promise.all(
    addrs.map(async (a) => ({ addr: toChecksumAddress(a), code: await getCodeBytes(rpcUrls, a) }))
  );
  return checked.filter((x) => x.code.hasCode).map((x) => x.addr);
}

async function findRecentHyperEvmBigBlock(rpcUrls: string[]): Promise<number | null> {
  const latestRes = await evmJsonRpcCall<string>(rpcUrls, 'eth_blockNumber', [], 5000);
  if (!latestRes.result) return null;
  const latest = Number(BigInt(latestRes.result));
  for (let start = latest; start > Math.max(0, latest - 90); start -= 10) {
    const nums: number[] = [];
    for (let b = start; b > Math.max(0, start - 10); b--) nums.push(b);
    const blocks = await Promise.all(
      nums.map((b) =>
        evmJsonRpcCall<{ gasLimit?: string; number?: string }>(
          rpcUrls,
          'eth_getBlockByNumber',
          ['0x' + b.toString(16), false],
          5000
        )
      )
    );
    for (const res of blocks) {
      if (res.result?.gasLimit && BigInt(res.result.gasLimit) >= HYPEREVM_BIG_BLOCK_MIN_GAS) {
        return Number(BigInt(res.result.number ?? '0x0'));
      }
    }
  }
  return null;
}

async function checkHyperEvmUsingBigBlocks(rpcUrls: string[], deployer: string): Promise<boolean | undefined> {
  const res = await evmJsonRpcCall<boolean>(rpcUrls, 'eth_usingBigBlocks', [deployer], 5000);
  return typeof res.result === 'boolean' ? res.result : undefined;
}

async function auditUserBlockedDebts(userAddress: string): Promise<Map<EvmChainId, ActiveDebtNeed[]>> {
  const needs = new Map<EvmChainId, ActiveDebtNeed[]>();
  const chains = Object.keys(EVM_CHAINS) as EvmChainId[];

  await Promise.all(
    chains.map(async (chain) => {
      const cfg = EVM_CHAINS[chain];
      const chainNeeds: ActiveDebtNeed[] = [];

      // 1. Aave V3 & forks
      for (const pool of Array.from(getAllowedAaveV3Pools(chain))) {
        const res = await evmJsonRpcCall<string>(
          cfg.rpcUrls,
          'eth_call',
          [{ to: pool, data: `0xbf92857c${padAddress(userAddress)}` }, 'latest'],
          5000
        );
        if (res.result && res.result.length >= 2 + 64 * 6) {
          const totalColUsd = Number(formatUnits(decodeWordUint(res.result, 0), 8).toFixed(2));
          const totalDebtUsd = Number(formatUnits(decodeWordUint(res.result, 1), 8).toFixed(2));
          const hfRaw = decodeWordUint(res.result, 5);
          if (totalDebtUsd >= 1) {
            const hf = Number(formatUnits(hfRaw, 18).toFixed(4));
            chainNeeds.push({
              chain,
              family: 'aave_v3',
              market: toChecksumAddress(pool),
              collateralUsd: totalColUsd,
              debtUsd: totalDebtUsd,
              healthFactor: hf,
              detail: `Active Aave V3/fork debt $${totalDebtUsd} vs $${totalColUsd} collateral (HF ${hf}) on ${toChecksumAddress(pool)}`,
            });
          }
        }
      }

      // 2. Aave V2
      const aaveV2 = AAVE_V2_LENDING_POOLS[chain];
      if (aaveV2) {
        const res = await evmJsonRpcCall<string>(
          cfg.rpcUrls,
          'eth_call',
          [{ to: aaveV2, data: `0xbf92857c${padAddress(userAddress)}` }, 'latest'],
          5000
        );
        if (res.result && res.result.length >= 2 + 64 * 6) {
          const debtEth = formatUnits(decodeWordUint(res.result, 1), 18);
          if (debtEth >= 0.001) {
            chainNeeds.push({
              chain,
              family: 'aave_v2',
              market: toChecksumAddress(aaveV2),
              detail: `Active Aave V2 debt (${debtEth.toFixed(6)} ETH equiv) on ${toChecksumAddress(aaveV2)}`,
            });
          }
        }
      }

      // 3. Compound V3 Comets
      for (const comet of COMPOUND_V3_COMETS[chain] ?? []) {
        const res = await evmJsonRpcCall<string>(
          cfg.rpcUrls,
          'eth_call',
          [{ to: comet, data: `0x374c49b4${padAddress(userAddress)}` }, 'latest'],
          5000
        );
        if (res.result && res.result.length >= 66) {
          const borrow = decodeWordUint(res.result, 0);
          if (borrow > 1_000_000n) {
            chainNeeds.push({
              chain,
              family: 'compound_v3',
              market: toChecksumAddress(comet),
              detail: `Active Compound V3 borrow (raw=${borrow.toString()}) on ${toChecksumAddress(comet)}`,
            });
          }
        }
      }

      // 4. Compound V2 forks (filter out sub-dollar dust without flash liquidity)
      for (const comp of COMPOUND_V2_COMPTROLLERS[chain] ?? []) {
        const assetsRes = await evmJsonRpcCall<string>(
          cfg.rpcUrls,
          'eth_call',
          [{ to: comp, data: `0xabfceffc${padAddress(userAddress)}` }, 'latest'],
          5000
        );
        if (assetsRes.result && assetsRes.result.length > 2 + 128) {
          const count = Number(decodeWordUint(assetsRes.result, 1));
          if (count > 0) {
            const pos = await inspectCompoundV2FullPosition({
              chain,
              comptrollerAddress: comp,
              userAddress,
            }).catch(() => null);
            const materialDebts = (pos?.activeDebts ?? []).filter(
              (d) => d.hasSufficientFlashLiquidity && d.debtUi >= 0.001
            );
            if (materialDebts.length > 0) {
              chainNeeds.push({
                chain,
                family: 'compound_v2',
                market: toChecksumAddress(comp),
                detail: `Active Compound V2 debt (${materialDebts.map((d) => `${d.debtUi} ${d.symbol}`).join(', ')}) on ${toChecksumAddress(comp)}`,
              });
            }
          }
        }
      }

      if (chainNeeds.length > 0) {
        needs.set(chain, chainNeeds);
      }
    })
  );

  return needs;
}

async function verifyLiveDeploymentOnChain(params: {
  rpcUrls: string[];
  contractAddress: string;
  deployer: string;
  targetOwner: string;
  livePools: readonly string[];
  liveRouters: readonly string[];
  liveExtended: ExtendedMarketsConfig;
}): Promise<PostDeployVerification> {
  const failedChecks: string[] = [];
  const code = await getCodeBytes(params.rpcUrls, params.contractAddress);
  const eip170Ok = code.hasCode && code.bytes <= EIP170_MAX_RUNTIME_BYTES;
  if (!code.hasCode) failedChecks.push('no runtime bytecode at contract address');
  if (code.bytes > EIP170_MAX_RUNTIME_BYTES) {
    failedChecks.push(`runtime bytecode ${code.bytes} B exceeds EIP-170 limit ${EIP170_MAX_RUNTIME_BYTES} B`);
  }

  const callView = async (data: string) =>
    evmJsonRpcCall<string>(
      params.rpcUrls,
      'eth_call',
      [{ to: params.contractAddress, data }, 'latest'],
      6000
    );

  const [ownerRes, pendingRes, pausedRes] = await Promise.all([
    callView(CONTRACT_SELECTORS.owner),
    callView(CONTRACT_SELECTORS.pendingOwner),
    callView(CONTRACT_SELECTORS.paused),
  ]);

  const owner = ownerRes.result ? decodeWordAddress(ownerRes.result, 0) : null;
  const pendingOwner = pendingRes.result ? decodeWordAddress(pendingRes.result, 0) : null;
  const paused = pausedRes.result ? decodeWordUint(pausedRes.result, 0) !== 0n : null;

  if (paused !== false) failedChecks.push(`paused=${String(paused)} (expected false)`);

  // A deployment can be recorded while the separate acceptance transaction is outstanding.
  const ownershipState = deploymentOwnership(owner, pendingOwner, params.targetOwner, params.deployer);
  const ownershipOk = ownershipState === 'accepted';
  if (!ownershipOk && ownershipState !== 'pending') {
    failedChecks.push(
      `ownership mismatch: owner=${owner ?? 'null'} pendingOwner=${pendingOwner ?? 'null'} expected=${params.targetOwner}`
    );
  }

  // Verify pools
  for (const pool of params.livePools) {
    const res = await callView(`${CONTRACT_SELECTORS.allowedPools}${padAddress(pool)}`);
    const ok = res.result ? decodeWordUint(res.result, 0) === 1n : false;
    if (!ok) failedChecks.push(`pool not allowlisted: ${pool}`);
  }

  // Verify routers
  for (const router of params.liveRouters) {
    const res = await callView(`${CONTRACT_SELECTORS.allowedSwapRouters}${padAddress(router)}`);
    const ok = res.result ? decodeWordUint(res.result, 0) === 1n : false;
    if (!ok) failedChecks.push(`router not allowlisted: ${router}`);
  }

  // Verify extended market protocol flags
  const flagGroups: Array<{ label: string; bit: number; addrs: readonly string[] }> = [
    { label: 'aaveV2', bit: PROTOCOL_FLAG_BITS.aaveV2, addrs: params.liveExtended.aaveV2 },
    { label: 'compoundV3', bit: PROTOCOL_FLAG_BITS.compoundV3, addrs: params.liveExtended.compoundV3 },
    { label: 'compoundV2', bit: PROTOCOL_FLAG_BITS.compoundV2, addrs: params.liveExtended.compoundV2 },
    { label: 'morphoBlue', bit: PROTOCOL_FLAG_BITS.morphoBlue, addrs: params.liveExtended.morphoBlue },
    { label: 'balancerV2', bit: PROTOCOL_FLAG_BITS.balancerV2, addrs: params.liveExtended.balancerV2 },
  ];
  for (const grp of flagGroups) {
    for (const addr of grp.addrs) {
      const res = await callView(`${CONTRACT_SELECTORS.protocolFlags}${padAddress(addr)}`);
      const flags = res.result ? Number(decodeWordUint(res.result, 0)) : 0;
      if ((flags & grp.bit) === 0) {
        failedChecks.push(`${grp.label} flag missing for ${addr} (flags=${flags})`);
      }
    }
  }

  const allowlistsOk = failedChecks.filter((c) => c.includes('allowlisted') || c.includes('flag')).length === 0;
  return {
    ok: failedChecks.length === 0,
    runtimeBytecodeBytes: code.bytes,
    eip170Ok,
    paused,
    owner,
    pendingOwner: pendingOwner && pendingOwner.toLowerCase() !== ZERO_ADDRESS ? pendingOwner : null,
    ownershipState,
    ownershipOk,
    allowlistsOk,
    failedChecks,
  };
}

function loadDeployerPrivateKeyFailClosed(keyFile: string, expectedDeployer: string): string {
  let raw = process.env.TURGALIUM_DEPLOYER_PRIVATE_KEY?.trim() ?? '';
  if (!raw) {
    if (!fs.existsSync(keyFile)) {
      throw new Error(
        `Deployer key file not found at ${keyFile} and TURGALIUM_DEPLOYER_PRIVATE_KEY is unset.`
      );
    }
    raw = fs.readFileSync(keyFile, 'utf8').trim();
  }
  const cleanHex = raw.replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(cleanHex)) {
    throw new Error('Deployer private key is malformed (expected 32-byte hex).');
  }
  const derived = toChecksumAddress(deriveEvmAddressFromPrivateKey(cleanHex));
  if (derived.toLowerCase() !== expectedDeployer.toLowerCase()) {
    throw new Error(
      `Deployer private key derives ${derived}, which does not match expected --deployer ${expectedDeployer}.`
    );
  }
  return `0x${cleanHex}`;
}

function parseBroadcastReceiptMetadata(chainId: number): {
  deployTx?: string;
  configureTx?: string;
  transferOwnershipTx?: string;
  blockNumber?: number;
} {
  const latestPath = path.join(
    REPO_ROOT,
    'broadcast',
    'DeployTurgaliumFlashUnwind.s.sol',
    String(chainId),
    'run-latest.json'
  );
  if (!fs.existsSync(latestPath)) return {};
  try {
    const json = JSON.parse(fs.readFileSync(latestPath, 'utf8')) as {
      transactions?: Array<{ hash?: string; transactionType?: string; function?: string | null }>;
      receipts?: Array<{ transactionHash?: string; blockNumber?: string }>;
    };
    const txs = json.transactions ?? [];
    const receipts = json.receipts ?? [];
    const createTx = txs.find((t) => t.transactionType === 'CREATE2' || t.transactionType === 'CREATE');
    const cfgTx = txs.find((t) => t.function?.startsWith('configureExtendedMarkets'));
    const ownTx = txs.find((t) => t.function?.startsWith('transferOwnership'));
    const deployReceipt = createTx?.hash
      ? receipts.find((r) => r.transactionHash?.toLowerCase() === createTx.hash?.toLowerCase())
      : receipts[0];
    const blockNumber = deployReceipt?.blockNumber
      ? Number(BigInt(deployReceipt.blockNumber))
      : undefined;
    return {
      deployTx: createTx?.hash,
      configureTx: cfgTx?.hash,
      transferOwnershipTx: ownTx?.hash,
      blockNumber,
    };
  } catch {
    return {};
  }
}

async function processChain(params: {
  chain: EvmChainId;
  opts: DeployCliOptions;
  creationBytecodeHex: string;
  needReasons: string[];
}): Promise<ChainDeployReport> {
  const { chain, opts, creationBytecodeHex, needReasons } = params;
  const cfg = EVM_CHAINS[chain];
  const needed = needReasons.length > 0;

  // 1. Live RPC preflight: deployer balance, gas price, CREATE2 deployer, candidate pools/routers/extended
  const [balRes, gasRes, c2Code] = await Promise.all([
    evmJsonRpcCall<string>(cfg.rpcUrls, 'eth_getBalance', [opts.deployer, 'latest'], 6000),
    evmJsonRpcCall<string>(cfg.rpcUrls, 'eth_gasPrice', [], 6000),
    getCodeBytes(cfg.rpcUrls, DETERMINISTIC_CREATE2_DEPLOYER),
  ]);

  // Pick first responsive RPC URL from cfg.rpcUrls for forge script invocation
  let workingRpc = cfg.rpcUrl;
  for (const candidateRpc of cfg.rpcUrls) {
    const probe = await evmJsonRpcCall<string>([candidateRpc], 'eth_chainId', [], 3000);
    if (probe.result && Number(BigInt(probe.result)) === cfg.chainId) {
      workingRpc = candidateRpc;
      break;
    }
  }
  const balanceWei = balRes.result ? BigInt(balRes.result) : 0n;
  let gasPriceWei = gasRes.result ? BigInt(gasRes.result) : 0n;
  let hyperEvmUsingBigBlocks: boolean | undefined;

  if (cfg.chainId === HYPEREVM_CHAIN_ID) {
    const [bigGasRes, usingBig] = await Promise.all([
      evmJsonRpcCall<string>(cfg.rpcUrls, 'eth_bigBlockGasPrice', [], 5000),
      checkHyperEvmUsingBigBlocks(cfg.rpcUrls, opts.deployer),
    ]);
    hyperEvmUsingBigBlocks = usingBig;
    if (bigGasRes.result) {
      const bigWei = BigInt(bigGasRes.result);
      if (bigWei > gasPriceWei) gasPriceWei = bigWei;
    }
  }

  const candidatePools = SCRIPT_POOLS_BY_CHAIN_ID[cfg.chainId] ?? [];
  const candidateRouters = getScriptCandidateRouters(cfg.chainId);
  const candidateExtended = getScriptCandidateExtendedMarkets(chain);

  const [livePools, liveRouters, liveAaveV2, liveCompV3, liveCompV2, liveMorpho, liveBalancer] =
    await Promise.all([
      filterLiveAddresses(cfg.rpcUrls, candidatePools),
      filterLiveAddresses(cfg.rpcUrls, candidateRouters),
      filterLiveAddresses(cfg.rpcUrls, candidateExtended.aaveV2),
      filterLiveAddresses(cfg.rpcUrls, candidateExtended.compoundV3),
      filterLiveAddresses(cfg.rpcUrls, candidateExtended.compoundV2),
      filterLiveAddresses(cfg.rpcUrls, candidateExtended.morphoBlue),
      filterLiveAddresses(cfg.rpcUrls, candidateExtended.balancerV2),
    ]);

  const liveExtended: ExtendedMarketsConfig = {
    aaveV2: liveAaveV2,
    compoundV3: liveCompV3,
    compoundV2: liveCompV2,
    morphoBlue: liveMorpho,
    balancerV2: liveBalancer,
  };

  const predictedAddress = computeFlashUnwindCreate2Address({
    creationBytecodeHex,
    deployer: opts.deployer,
    pools: livePools,
    routers: liveRouters,
  });

  const funding = computeFundingRequirement({
    deployer: opts.deployer,
    nativeSymbol: cfg.nativeSymbol,
    balanceWei,
    gasPriceWei,
    safetyMultiplier: opts.safetyMultiplier,
    chain,
  });

  const fundingSummary = {
    deployer: funding.deployer,
    balanceUi: funding.balanceUi,
    gasPriceGwei: funding.gasPriceGwei,
    estimatedGasUnits: Number(funding.estimatedGasUnits),
    estimatedCostUi: funding.estimatedCostUi,
    requiredWithSafetyUi: funding.requiredWithSafetyUi,
    shortfallUi: funding.shortfallUi,
    recommendedTopUpUi: funding.recommendedTopUpUi,
    isFunded: funding.isFunded,
  };

  // 2. Check if already deployed at deterministic CREATE2 address (IDEMPOTENT SKIP)
  const existingCode = await getCodeBytes(cfg.rpcUrls, predictedAddress);
  if (existingCode.hasCode) {
    const verification = await verifyLiveDeploymentOnChain({
      rpcUrls: cfg.rpcUrls,
      contractAddress: predictedAddress,
      deployer: opts.deployer,
      targetOwner: opts.owner,
      livePools,
      liveRouters,
      liveExtended,
    });
    return {
      chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      needed,
      needReasons,
      predictedAddress,
      status: verification.ok ? 'already_deployed' : 'failed',
      rpcUrl: workingRpc,
      funding: fundingSummary,
      ...(hyperEvmUsingBigBlocks !== undefined ? { hyperEvmUsingBigBlocks } : {}),
      verification,
      message: verification.ok
        ? `Already deployed at ${predictedAddress} (${verification.runtimeBytecodeBytes} B). Ownership ${verification.ownershipState}. Active owner ${verification.owner}, nominee ${verification.pendingOwner ?? 'none'}. Skipping deploy.`
        : `Contract exists at ${predictedAddress} but failed verification: ${verification.failedChecks.join('; ')}`,
    };
  }

  // 3. Preflight guards
  if (!balRes.result || balRes.error) {
    return {
      chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      needed,
      needReasons,
      predictedAddress,
      status: 'blocked_preflight',
      rpcUrl: workingRpc,
      funding: fundingSummary,
      message: `RPC unreachable on ${cfg.name} (${cfg.chainId}): ${balRes.error?.message ?? 'empty response'}`,
    };
  }

  if (!c2Code.hasCode) {
    return {
      chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      needed,
      needReasons,
      predictedAddress,
      status: 'blocked_preflight',
      rpcUrl: workingRpc,
      funding: fundingSummary,
      message: `Deterministic CREATE2 deployer ${DETERMINISTIC_CREATE2_DEPLOYER} has no bytecode on ${cfg.name}.`,
    };
  }

  const totalMarkets =
    livePools.length +
    liveExtended.aaveV2.length +
    liveExtended.compoundV3.length +
    liveExtended.compoundV2.length +
    liveExtended.morphoBlue.length +
    liveExtended.balancerV2.length;

  if (totalMarkets === 0 || liveRouters.length === 0) {
    return {
      chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      needed,
      needReasons,
      predictedAddress,
      status: 'blocked_preflight',
      rpcUrl: workingRpc,
      funding: fundingSummary,
      message: `Insufficient live contracts on ${cfg.name}: liveMarkets=${totalMarkets}, liveRouters=${liveRouters.length}.`,
    };
  }

  // 4. Fail-closed funding & HyperEVM big-blocks gate for --broadcast
  if (opts.broadcast) {
    if (!funding.isFunded) {
      return {
        chain,
        chainId: cfg.chainId,
        chainName: cfg.name,
        nativeSymbol: cfg.nativeSymbol,
        needed,
        needReasons,
        predictedAddress,
        status: 'underfunded',
        rpcUrl: workingRpc,
        funding: fundingSummary,
        ...(hyperEvmUsingBigBlocks !== undefined ? { hyperEvmUsingBigBlocks } : {}),
        message: `REFUSED (underfunded): deployer ${opts.deployer} has ${funding.balanceUi} ${cfg.nativeSymbol} on ${cfg.name}; needs >= ${funding.requiredWithSafetyUi} ${cfg.nativeSymbol} (est. ${funding.estimatedCostUi} ${cfg.nativeSymbol} @ ${funding.gasPriceGwei} gwei x ${opts.safetyMultiplier}x). Fund ${opts.deployer} with ${funding.recommendedTopUpUi} ${cfg.nativeSymbol} on ${cfg.name} (chainId ${cfg.chainId}).`,
      };
    }

    if (cfg.chainId === HYPEREVM_CHAIN_ID && hyperEvmUsingBigBlocks === false) {
      return {
        chain,
        chainId: cfg.chainId,
        chainName: cfg.name,
        nativeSymbol: cfg.nativeSymbol,
        needed,
        needReasons,
        predictedAddress,
        status: 'blocked_big_blocks',
        rpcUrl: workingRpc,
        funding: fundingSummary,
        hyperEvmUsingBigBlocks,
        message: `REFUSED (HyperEVM Big Blocks disabled): deployer ${opts.deployer} has eth_usingBigBlocks=false. TurgaliumFlashUnwind deploy requires ~5.1M–7.6M gas (> HyperEVM 3M small-block limit). Enable HyperCore evmUserModify(usingBigBlocks=true) for ${opts.deployer} before broadcasting.`,
      };
    }
  }

  // 5. Run forge script (dry-run simulation or live broadcast)
  let hyperEvmForkBigBlock: number | undefined;
  const forgeArgs = [
    'script',
    'contracts/script/DeployTurgaliumFlashUnwind.s.sol:DeployTurgaliumFlashUnwind',
    '--rpc-url',
    workingRpc,
  ];

  const extraEnv: Record<string, string> = {
    TURGALIUM_OWNER: opts.owner,
  };
  const secretsToScrub: string[] = [];

  if (opts.dryRun) {
    forgeArgs.push('--sender', opts.deployer);
    if (cfg.chainId === HYPEREVM_CHAIN_ID) {
      const bigBlock = await findRecentHyperEvmBigBlock(cfg.rpcUrls);
      if (!bigBlock) {
        return {
          chain,
          chainId: cfg.chainId,
          chainName: cfg.name,
          nativeSymbol: cfg.nativeSymbol,
          needed,
          needReasons,
          predictedAddress,
          status: 'blocked_preflight',
          rpcUrl: workingRpc,
          funding: fundingSummary,
          hyperEvmUsingBigBlocks,
          message: 'Could not locate a recent HyperEVM big block (>= 10M gas limit) for dry-run simulation.',
        };
      }
      hyperEvmForkBigBlock = bigBlock;
      forgeArgs.push('--fork-block-number', String(bigBlock));
    }
  } else {
    const privKey = loadDeployerPrivateKeyFailClosed(opts.keyFile, opts.deployer);
    secretsToScrub.push(privKey);
    extraEnv.TURGALIUM_DEPLOYER_PRIVATE_KEY = privKey;
    forgeArgs.push('--broadcast', '--slow');
  }

  const proc = spawnSync('forge', forgeArgs, {
    cwd: REPO_ROOT,
    env: foundryEnv(extraEnv),
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });

  const combinedOut = redactSecrets(`${proc.stdout ?? ''}\n${proc.stderr ?? ''}`, secretsToScrub);

  if (proc.status !== 0) {
    const tail = combinedOut.trim().split('\n').slice(-15).join('\n');
    return {
      chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      needed,
      needReasons,
      predictedAddress,
      status: 'failed',
      rpcUrl: workingRpc,
      funding: fundingSummary,
      ...(hyperEvmUsingBigBlocks !== undefined ? { hyperEvmUsingBigBlocks } : {}),
      ...(hyperEvmForkBigBlock !== undefined ? { hyperEvmForkBigBlock } : {}),
      message: `forge script failed (exit ${proc.status}):\n${tail}`,
    };
  }

  const gasMatch = combinedOut.match(/Estimated total gas used for script:\s*(\d+)/);
  const simulatedGasUnits = gasMatch ? Number(gasMatch[1]) : undefined;
  const addrMatch = combinedOut.match(/deployed:\s*contract\s+TurgaliumFlashUnwind\s+(0x[0-9a-fA-F]{40})/);
  const returnedAddr = addrMatch ? toChecksumAddress(addrMatch[1]) : predictedAddress;

  if (returnedAddr.toLowerCase() !== predictedAddress.toLowerCase()) {
    return {
      chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      needed,
      needReasons,
      predictedAddress,
      status: 'failed',
      rpcUrl: workingRpc,
      funding: fundingSummary,
      simulatedGasUnits,
      message: `CREATE2 address mismatch: script returned ${returnedAddr} vs predicted ${predictedAddress}.`,
    };
  }

  // Recompute funding accuracy with exact simulated gas if available
  if (simulatedGasUnits && simulatedGasUnits > 0) {
    const refined = computeFundingRequirement({
      deployer: opts.deployer,
      nativeSymbol: cfg.nativeSymbol,
      balanceWei,
      gasPriceWei,
      estimatedGasUnits: BigInt(simulatedGasUnits),
      safetyMultiplier: opts.safetyMultiplier,
      chain,
    });
    fundingSummary.estimatedGasUnits = Number(refined.estimatedGasUnits);
    fundingSummary.estimatedCostUi = refined.estimatedCostUi;
    fundingSummary.requiredWithSafetyUi = refined.requiredWithSafetyUi;
    fundingSummary.shortfallUi = refined.shortfallUi;
    fundingSummary.recommendedTopUpUi = refined.recommendedTopUpUi;
    fundingSummary.isFunded = refined.isFunded;
  }

  if (opts.dryRun) {
    const fundingNote = fundingSummary.isFunded
      ? `Deployer funded (${fundingSummary.balanceUi} ${cfg.nativeSymbol} >= ${fundingSummary.requiredWithSafetyUi} ${cfg.nativeSymbol}).`
      : `UNDERFUNDED: fund ${opts.deployer} with ${fundingSummary.recommendedTopUpUi} ${cfg.nativeSymbol} (exact est. ${fundingSummary.estimatedCostUi} ${cfg.nativeSymbol}, shortfall ${fundingSummary.shortfallUi} ${cfg.nativeSymbol}).`;
    const bigBlockNote =
      cfg.chainId === HYPEREVM_CHAIN_ID && hyperEvmUsingBigBlocks === false
        ? ' Also enable HyperCore Big Blocks (eth_usingBigBlocks=true) on deployer before broadcasting.'
        : '';
    return {
      chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      needed,
      needReasons,
      predictedAddress,
      status: 'dry_run_ok',
      rpcUrl: workingRpc,
      funding: fundingSummary,
      ...(hyperEvmUsingBigBlocks !== undefined ? { hyperEvmUsingBigBlocks } : {}),
      ...(hyperEvmForkBigBlock !== undefined ? { hyperEvmForkBigBlock } : {}),
      simulatedGasUnits,
      message: `Dry-run PASSED -> ${predictedAddress} (simGas=${simulatedGasUnits ?? 'n/a'}). ${fundingNote}${bigBlockNote}`,
    };
  }

  // 6. Post-broadcast live on-chain verification + canonical deployments.json update
  const receiptMeta = parseBroadcastReceiptMetadata(cfg.chainId);
  const verification = await verifyLiveDeploymentOnChain({
    rpcUrls: cfg.rpcUrls,
    contractAddress: predictedAddress,
    deployer: opts.deployer,
    targetOwner: opts.owner,
    livePools,
    liveRouters,
    liveExtended,
  });

  if (!verification.ok) {
    return {
      chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      needed,
      needReasons,
      predictedAddress,
      status: 'failed',
      rpcUrl: workingRpc,
      funding: fundingSummary,
      ...receiptMeta,
      verification,
      message: `Broadcast completed (${receiptMeta.deployTx ?? 'no-tx'}) but post-deploy verification FAILED: ${verification.failedChecks.join('; ')}`,
    };
  }

  const extRecord: VerifiedContractDeployment['allowlistedExtendedMarkets'] = {};
  if (liveExtended.aaveV2.length) extRecord.aaveV2 = liveExtended.aaveV2;
  if (liveExtended.compoundV3.length) extRecord.compoundV3 = liveExtended.compoundV3;
  if (liveExtended.compoundV2.length) extRecord.compoundV2 = liveExtended.compoundV2;
  if (liveExtended.morphoBlue.length) extRecord.morphoBlue = liveExtended.morphoBlue;
  if (liveExtended.balancerV2.length) extRecord.balancerV2 = liveExtended.balancerV2;

  upsertDeploymentRecord(
    opts.deploymentsPath,
    {
      chainId: cfg.chainId,
      chainKey: chain,
      chainName: cfg.name,
      contractName: 'TurgaliumFlashUnwind',
      address: predictedAddress,
      deployTx: receiptMeta.deployTx ?? '',
      ...(receiptMeta.configureTx ? { configureTx: receiptMeta.configureTx } : {}),
      ...(receiptMeta.transferOwnershipTx
        ? { transferOwnershipTx: receiptMeta.transferOwnershipTx }
        : {}),
      blockNumber: receiptMeta.blockNumber ?? 0,
      verifiedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      owner: verification.owner ?? opts.deployer,
      pendingOwner: verification.pendingOwner,
      runtimeBytecodeBytes: verification.runtimeBytecodeBytes,
      protocolFeeBps: 0,
      allowlistedPools: livePools,
      ...(Object.keys(extRecord).length > 0 ? { allowlistedExtendedMarkets: extRecord } : {}),
      allowlistedRouters: liveRouters,
    },
    { deployer: opts.deployer, targetOwner: opts.owner }
  );

  return {
    chain,
    chainId: cfg.chainId,
    chainName: cfg.name,
    nativeSymbol: cfg.nativeSymbol,
    needed,
    needReasons,
    predictedAddress,
    status: 'deployed_live',
    rpcUrl: workingRpc,
    funding: fundingSummary,
    ...(hyperEvmUsingBigBlocks !== undefined ? { hyperEvmUsingBigBlocks } : {}),
    ...receiptMeta,
    verification,
    message: `Deployed at ${predictedAddress} (tx=${receiptMeta.deployTx ?? 'n/a'}, block=${receiptMeta.blockNumber ?? 'n/a'}). Ownership ${verification.ownershipState}. Active owner ${verification.owner}, nominee ${verification.pendingOwner ?? 'none'}. Recorded in contracts/deployments.json.`,
  };
}

export async function runDeployWhenNeeded(opts: DeployCliOptions): Promise<{
  ok: boolean;
  mode: 'dry_run' | 'broadcast';
  reports: ChainDeployReport[];
}> {
  const creationBytecodeHex = loadCreationBytecodeHex();
  const manifest = loadCanonicalDeploymentsManifest(opts.deploymentsPath);
  const needsByChain =
    opts.chainTarget === 'needed' || opts.chainTarget === 'all'
      ? await auditUserBlockedDebts(opts.user)
      : new Map<EvmChainId, ActiveDebtNeed[]>();

  let targetChains: EvmChainId[];
  if (opts.chainTarget === 'all') {
    targetChains = Object.keys(EVM_CHAINS) as EvmChainId[];
  } else if (opts.chainTarget === 'needed') {
    const chainSet = new Set<EvmChainId>(needsByChain.keys());
    for (const d of manifest?.deployments ?? []) {
      if (d.contractName === 'TurgaliumFlashUnwind' && d.chainKey in EVM_CHAINS) {
        chainSet.add(d.chainKey);
      }
    }
    targetChains = Array.from(chainSet);
  } else {
    targetChains = [opts.chainTarget];
  }

  const reports: ChainDeployReport[] = [];
  for (const chain of targetChains) {
    const needReasons = (needsByChain.get(chain) ?? []).map((n) => n.detail);
    const report = await processChain({
      chain,
      opts,
      creationBytecodeHex,
      needReasons,
    });
    reports.push(report);
  }

  const hasFailure = reports.some(
    (r) =>
      r.status === 'failed' ||
      r.status === 'blocked_preflight' ||
      (opts.broadcast && (r.status === 'underfunded' || r.status === 'blocked_big_blocks'))
  );

  return {
    ok: !hasFailure,
    mode: opts.broadcast ? 'broadcast' : 'dry_run',
    reports,
  };
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = await runDeployWhenNeeded(opts);

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `\n=== Turgalium Deploy-When-Needed (${result.mode.toUpperCase()} | target=${opts.chainTarget} | owner=${opts.owner}) ===`
    );
    if (result.reports.length === 0) {
      console.log('No chains currently require contract deployment.');
    }
    for (const r of result.reports) {
      console.log(
        `\n[${r.status.toUpperCase()}] ${r.chainName} (${r.chain}, chainId=${r.chainId})` +
          `\n  Predicted CREATE2 : ${r.predictedAddress}` +
          `\n  Deployer Balance  : ${r.funding.balanceUi} ${r.nativeSymbol} (gas ${r.funding.gasPriceGwei} gwei, est. ${r.funding.estimatedCostUi} ${r.nativeSymbol}, req. ${r.funding.requiredWithSafetyUi} ${r.nativeSymbol})` +
          (r.needReasons.length > 0 ? `\n  Why Needed        : ${r.needReasons.join(' | ')}` : '') +
          `\n  Detail            : ${r.message}`
      );
    }
    console.log('');
  }

  if (!result.ok) {
    process.exit(1);
  }
}

const isMain =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`ERROR: ${redactSecrets(msg)}`);
    process.exit(1);
  });
}
