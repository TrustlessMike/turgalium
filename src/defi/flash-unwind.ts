import { keccak_256 } from '@noble/hashes/sha3';
import { EVM_CHAINS } from '../scanner/chains.js';
import { FALLBACK_PRICES } from '../scanner/prices.js';
import {
  decodeMulticall3Aggregate3,
  encodeMulticall3Aggregate3,
  evmJsonRpcCall,
  formatUnits,
} from '../scanner/rpc.js';
import type { EvmChainId } from '../scanner/types.js';
import type { TurgaliumStateStore } from '../storage/state-store.js';
import {
  evaluateChainNativeGasStatus,
  fetchChainNativeBalancesWei,
  type ChainNativeGasStatus,
} from '../execution/gas-refuel.js';
import {
  broadcastSignedRelayerTx,
  deriveEvmAddressFromPrivateKey,
  type RelayerBroadcastResult,
} from '../relayer/broadcaster.js';
import {
  getActiveIntentStateStore,
  recoverEip712Signer,
  registerIntentStoreListener,
  splitAndValidateEcdsaSignature,
} from '../relayer/sponsor.js';
import {
  AAVE_V3_UNWIND_SELECTORS,
  buildAaveRepayPreSteps,
  clearCanonicalDeploymentsCacheForTest,
  encodeErc20AllowanceCalldata,
  encodeErc20ApproveCalldata,
  getCanonicalFlashUnwindDeployment,
  getFlashUnwindDeploymentStatus,
  loadCanonicalDeploymentsManifest,
  type AaveActiveDebtItem,
  type AaveRepayStepTx,
  type FlashUnwindDeploymentStatus,
  type TurgaliumDeploymentsManifest,
  type VerifiedContractDeployment,
} from './aave-unwind.js';

export {
  clearCanonicalDeploymentsCacheForTest,
  getCanonicalFlashUnwindDeployment,
  getFlashUnwindDeploymentStatus,
  loadCanonicalDeploymentsManifest,
  type FlashUnwindDeploymentStatus,
  type TurgaliumDeploymentsManifest,
  type VerifiedContractDeployment,
};
import {
  AAVE_V2_LENDING_POOLS,
  BALANCER_V2_FLASH_VAULTS,
  COMPOUND_V2_COMPTROLLERS,
  COMPOUND_V3_COMETS,
  isAllowedAaveV3Pool,
  MORPHO_BLUE_SINGLETONS,
} from './extractors.js';

const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const MAX_UINT256 = (1n << 256n) - 1n;

/**
 * Cryptographically verified 4-byte selectors from `forge inspect TurgaliumFlashUnwind methodIdentifiers`.
 */
export const FLASH_UNWIND_SELECTORS = {
  unwindUniversal: '0x894e6c04',
  unwindUniversalSponsored: '0xe8dd8219',
  unwindMulti: '0xfd11edd9',
  // Legacy alias kept for backwards compatibility with callers referencing unwindSimple
  unwindSimple: '0x894e6c04',
  nonces: '0x7ecebe00', // nonces(address)
  eip2612Name: '0x06fdde03', // name()
  eip2612DomainSeparator: '0x3644e515', // DOMAIN_SEPARATOR()
  flashLoanPremiumTotal: '0x074b2e43', // Pool.FLASHLOAN_PREMIUM_TOTAL() -> uint128
  balanceOf: '0x70a08231',
  cometAllow: '0x05287496', // Comet.allow(address manager, bool isAllowed)
  cometIsAllowed: '0x32934603', // Comet.isAllowed(address owner, address manager)
  cometBaseToken: '0xc55dae63', // Comet.baseToken()
  cometBorrowBalanceOf: '0x374c49b4', // Comet.borrowBalanceOf(address)
  cometCollateralBalanceOf: '0x2b92a07d', // Comet.collateralBalanceOf(address account, address asset)
  comptrollerGetAssetsIn: '0xabfceffc', // Comptroller.getAssetsIn(address account)
  cTokenUnderlying: '0x6f307dc3', // cToken.underlying()
  cTokenBorrowBalanceStored: '0x95dd9193', // cToken.borrowBalanceStored(address)
  cTokenExchangeRateStored: '0x182df0f5', // cToken.exchangeRateStored()
  morphoSetAuthorization: '0xeecea000', // Morpho.setAuthorization(address authorized, bool newIsAuthorized)
  morphoIsAuthorized: '0x65e4ad9e', // Morpho.isAuthorized(address authorizer, address authorized)
} as const;

export const FLASH_PROVIDER_KIND = {
  AAVE_V3: 0,
  MORPHO_BLUE: 1,
  BALANCER_V2: 2,
} as const;

export type FlashProviderKindValue =
  (typeof FLASH_PROVIDER_KIND)[keyof typeof FLASH_PROVIDER_KIND];

export const LENDING_PROTOCOL_KIND = {
  AAVE_V3: 0,
  AAVE_V2: 1,
  COMPOUND_V3: 2,
  COMPOUND_V2: 3,
  MORPHO_BLUE: 4,
} as const;

export type LendingProtocolKindValue =
  (typeof LENDING_PROTOCOL_KIND)[keyof typeof LENDING_PROTOCOL_KIND];

export type FlashUnwindProtocolFamily =
  | 'aave_v3'
  | 'aave_v2'
  | 'compound_v3'
  | 'compound_v2'
  | 'morpho_blue';

export const CANONICAL_FLASH_SWAP_ROUTERS = {
  kyberswapV2: '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5',
  lifiDiamond: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
  lifiDiamondMonad: '0x026F252016A7C47CDEf1F05a3Fc9E20C92a49C37',
  openOceanExchange: '0x6352a56caadC4F1E25CD6c75970Fa768A3304e64',
} as const;

const KYBERSWAP_CHAIN_SLUGS: Partial<Record<EvmChainId, string>> = {
  ethereum: 'ethereum',
  base: 'base',
  arbitrum: 'arbitrum',
  optimism: 'optimism',
  polygon: 'polygon',
  avalanche: 'avalanche',
  bnb: 'bsc',
  sonic: 'sonic',
  linea: 'linea',
  scroll: 'scroll',
  mantle: 'mantle',
  gnosis: 'gnosis',
  zksync: 'zksync',
  monad: 'monad',
  hyperevm: 'hyperevm',
};

export interface FlashUnwindCollateralItem {
  asset: string;
  symbol: string;
  decimals: number;
  aTokenAddress: string;
  aTokenBalanceRaw: bigint;
  aTokenBalanceUi: number;
  aTokenAllowanceRaw: bigint;
}

export interface FlashUnwindDebtItem extends AaveActiveDebtItem {
  flashLiquidityRaw: bigint;
  flashLiquidityUi: number;
  flashPremiumBps: number;
  flashPremiumRaw: bigint;
  flashPremiumUi: number;
  totalFlashRepayRaw: bigint;
  totalFlashRepayUi: number;
  hasSufficientFlashLiquidity: boolean;
  /** Optional 0%-fee flash provider (Morpho Blue / Balancer V2) verified live on-chain */
  zeroFeeFlashProvider?: {
    kind: 'morpho_blue' | 'balancer_v2';
    address: string;
    liquidityRaw: bigint;
  };
}

export interface AavePoolFullPosition {
  checked: boolean;
  chain: EvmChainId;
  poolAddress: string;
  userAddress: string;
  reservesCount: number;
  flashLoanPremiumBps: number;
  lendingFamily?: FlashUnwindProtocolFamily;
  collaterals: FlashUnwindCollateralItem[];
  activeDebts: FlashUnwindDebtItem[];
  canRepayAllFromWallet: boolean;
  reason?: string;
}

export interface FlashSwapQuote {
  provider: 'kyberswap' | 'lifi' | 'openocean';
  router: string;
  tokenIn: string;
  tokenInSymbol: string;
  tokenOut: string;
  tokenOutSymbol: string;
  amountInRaw: bigint;
  amountInUi: number;
  expectedOutRaw: bigint;
  expectedOutUi: number;
  minAmountOutRaw: bigint;
  minAmountOutUi: number;
  callData: string;
}

export interface FlashCollateralPullParam {
  asset: string;
  aTokenAmount: bigint;
  minRemainingOut: bigint;
}

export interface FlashSwapStepParam {
  router: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  minAmountOut: bigint;
  callData: string;
}

export interface FlashPermitApprovalParam {
  token: string;
  value: bigint;
  deadline: bigint;
  v: number;
  r: string;
  s: string;
}

export interface AaveFlashUnwindPlan {
  checked: boolean;
  supported: boolean;
  mode:
    | 'flash_simple'
    | 'flash_universal'
    | 'flash_multi'
    | 'wallet_repay'
    | 'no_debt'
    | 'insufficient_liquidity'
    | 'swap_quote_unavailable'
    | 'unprofitable'
    | 'error';
  lendingFamily: FlashUnwindProtocolFamily;
  flashProviderName: string;
  flashProviderAddress: string | null;
  chain: EvmChainId;
  chainId: number;
  chainName: string;
  poolAddress: string;
  protocolName: string;
  userAddress: string;
  recipient: string;
  flashUnwindContract: string | null;
  contractDeployed: boolean;
  /** Canonical contract deployment status (`deployed` vs `needs_deploy`) with address/source/estimatedGas metadata */
  deploymentStatus: FlashUnwindDeploymentStatus;
  previewOnly: boolean;
  flashLoanPremiumBps: number;
  slippageBps: number;
  collaterals: Array<{
    asset: string;
    symbol: string;
    decimals: number;
    aTokenAddress: string;
    balanceRaw: string;
    balanceUi: number;
    willSwap: boolean;
    estimatedRemainingUi: number;
  }>;
  activeDebts: Array<{
    asset: string;
    symbol: string;
    decimals: number;
    variableDebtToken: string;
    debtRaw: string;
    debtUi: number;
    walletBalanceUi: number;
    flashPremiumUi: number;
    totalFlashRepayUi: number;
    flashLiquidityUi: number;
    hasSufficientFlashLiquidity: boolean;
  }>;
  swaps: Array<{
    provider: FlashSwapQuote['provider'];
    router: string;
    tokenIn: string;
    tokenInSymbol: string;
    tokenOut: string;
    tokenOutSymbol: string;
    amountInRaw: string;
    amountInUi: number;
    expectedOutRaw: string;
    expectedOutUi: number;
    minAmountOutRaw: string;
    minAmountOutUi: number;
  }>;
  estimatedNetSurplus: Array<{
    asset: string;
    symbol: string;
    amountUi: number;
  }>;
  /** Live native gas check on target chain so UI can trigger 1-click unified gas refuel or $0-gas sponsorship */
  nativeGasStatus?: ChainNativeGasStatus;
  /** Optional $0-gas EIP-712 sponsored unwind payload (pay chain gas strictly from unwind surplus up to signed cap) */
  sponsoredUnwind?: SponsoredFlashUnwindPlan;
  transactions: AaveRepayStepTx[];
  notes: string[];
  reason?: string;
}

export interface SerializedUniversalUnwindParams {
  flashProviderKind: FlashProviderKindValue;
  flashProvider: string;
  lendingKind: LendingProtocolKindValue;
  lendingMarket: string;
  debtAsset: string;
  debtAmount: string;
  interestRateMode: string;
  protocolData: string;
  collaterals: Array<{ asset: string; aTokenAmount: string; minRemainingOut: string }>;
  swaps: Array<{
    router: string;
    tokenIn: string;
    tokenOut: string;
    amountIn: string;
    minAmountOut: string;
    callData: string;
  }>;
  recipient: string;
  minDebtSurplus: string;
  deadline: string;
}

export interface SponsoredPermitRequest {
  token: string;
  symbol: string;
  tokenName: string;
  version: string;
  nonce: string;
  value: string;
  deadline: number;
  typedData: Record<string, unknown>;
}

export interface SponsoredFlashUnwindPlan {
  available: boolean;
  relayerConfigured: boolean;
  relayerAddress: string | null;
  nonce: string;
  deadline: number;
  maxGasReimbursementRaw: string;
  maxGasReimbursementUi: number;
  gasReimbursementSymbol: string;
  estimatedGasUsd: number;
  paramsHash: string;
  eip712Digest: string;
  typedData: Record<string, unknown>;
  permitRequests: SponsoredPermitRequest[];
  universalParams: SerializedUniversalUnwindParams;
  reason?: string;
}

export function getTrustedFlashSwapRouters(chain: EvmChainId): string[] {
  if (chain === 'monad') {
    return [
      CANONICAL_FLASH_SWAP_ROUTERS.kyberswapV2.toLowerCase(),
      CANONICAL_FLASH_SWAP_ROUTERS.lifiDiamondMonad.toLowerCase(),
      CANONICAL_FLASH_SWAP_ROUTERS.openOceanExchange.toLowerCase(),
    ];
  }
  return [
    CANONICAL_FLASH_SWAP_ROUTERS.kyberswapV2.toLowerCase(),
    CANONICAL_FLASH_SWAP_ROUTERS.lifiDiamond.toLowerCase(),
    CANONICAL_FLASH_SWAP_ROUTERS.openOceanExchange.toLowerCase(),
  ];
}

export function isTrustedFlashSwapRouter(chain: EvmChainId, router: string): boolean {
  if (!EVM_ADDR_RE.test(router)) return false;
  return getTrustedFlashSwapRouters(chain).includes(router.toLowerCase());
}

export function isAllowedLendingMarket(
  chain: EvmChainId,
  family: FlashUnwindProtocolFamily,
  marketAddress?: string | null
): boolean {
  if (!marketAddress || !EVM_ADDR_RE.test(marketAddress)) return false;
  const low = marketAddress.toLowerCase();
  if (family === 'aave_v3') return isAllowedAaveV3Pool(chain, marketAddress);
  if (family === 'aave_v2') return AAVE_V2_LENDING_POOLS[chain]?.toLowerCase() === low;
  if (family === 'compound_v3') {
    const allowed = new Set(
      [...(COMPOUND_V3_COMETS[chain] ?? []), EVM_CHAINS[chain]?.compoundV3Comet]
        .filter((x): x is string => Boolean(x))
        .map((x) => x.toLowerCase())
    );
    return allowed.has(low);
  }
  if (family === 'compound_v2') {
    return (COMPOUND_V2_COMPTROLLERS[chain] ?? []).some((c) => c.toLowerCase() === low);
  }
  if (family === 'morpho_blue') {
    return MORPHO_BLUE_SINGLETONS[chain]?.toLowerCase() === low;
  }
  return false;
}

export function isAllowedFlashProvider(
  chain: EvmChainId,
  flashProviderKind: FlashProviderKindValue,
  flashProvider?: string | null
): boolean {
  if (!flashProvider || !EVM_ADDR_RE.test(flashProvider)) return false;
  const low = flashProvider.toLowerCase();
  if (flashProviderKind === FLASH_PROVIDER_KIND.AAVE_V3) {
    return isAllowedAaveV3Pool(chain, flashProvider);
  }
  if (flashProviderKind === FLASH_PROVIDER_KIND.MORPHO_BLUE) {
    return MORPHO_BLUE_SINGLETONS[chain]?.toLowerCase() === low;
  }
  if (flashProviderKind === FLASH_PROVIDER_KIND.BALANCER_V2) {
    return BALANCER_V2_FLASH_VAULTS[chain]?.toLowerCase() === low;
  }
  return false;
}

export function familyToLendingKind(family: FlashUnwindProtocolFamily): LendingProtocolKindValue {
  if (family === 'aave_v2') return LENDING_PROTOCOL_KIND.AAVE_V2;
  if (family === 'compound_v3') return LENDING_PROTOCOL_KIND.COMPOUND_V3;
  if (family === 'compound_v2') return LENDING_PROTOCOL_KIND.COMPOUND_V2;
  if (family === 'morpho_blue') return LENDING_PROTOCOL_KIND.MORPHO_BLUE;
  return LENDING_PROTOCOL_KIND.AAVE_V3;
}

export function getDefaultLendingMarket(
  chain: EvmChainId,
  family: FlashUnwindProtocolFamily
): string | null {
  if (family === 'aave_v3') return EVM_CHAINS[chain]?.aaveV3Pool ?? null;
  if (family === 'aave_v2') return AAVE_V2_LENDING_POOLS[chain] ?? null;
  if (family === 'compound_v3') {
    return COMPOUND_V3_COMETS[chain]?.[0] ?? EVM_CHAINS[chain]?.compoundV3Comet ?? null;
  }
  if (family === 'compound_v2') return COMPOUND_V2_COMPTROLLERS[chain]?.[0] ?? null;
  if (family === 'morpho_blue') return MORPHO_BLUE_SINGLETONS[chain] ?? null;
  return null;
}

export function getFlashUnwindContractAddress(chain: EvmChainId): string | null {
  return getFlashUnwindDeploymentStatus(chain).address;
}

// ---------------------------------------------------------------------------
// Pure-TS ABI Encoders (verified byte-for-byte against Foundry `cast`)
// ---------------------------------------------------------------------------

function padAddress(addr: string): string {
  return addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

function padUint256(val: bigint | number): string {
  const bi = typeof val === 'bigint' ? val : BigInt(val);
  const clamped = bi < 0n ? 0n : bi > MAX_UINT256 ? MAX_UINT256 : bi;
  return clamped.toString(16).padStart(64, '0');
}

function padBytes32(hex: string): string {
  return hex.toLowerCase().replace(/^0x/, '').padStart(64, '0').slice(0, 64);
}

function encodeDynamicBytes(hexData: string): string {
  const clean = hexData.replace(/^0x/i, '').toLowerCase();
  const byteLen = clean.length / 2;
  const paddedLen = Math.ceil(clean.length / 64) * 64;
  return `${padUint256(byteLen)}${clean.padEnd(paddedLen, '0')}`;
}

function encodeCollateralPullArray(collaterals: FlashCollateralPullParam[]): string {
  const parts = [padUint256(collaterals.length)];
  for (const c of collaterals) {
    parts.push(padAddress(c.asset), padUint256(c.aTokenAmount), padUint256(c.minRemainingOut));
  }
  return parts.join('');
}

function encodeSwapStepArray(swaps: FlashSwapStepParam[]): string {
  if (swaps.length === 0) return padUint256(0);

  const encodedElems = swaps.map((s) => {
    const head = [
      padAddress(s.router),
      padAddress(s.tokenIn),
      padAddress(s.tokenOut),
      padUint256(s.amountIn),
      padUint256(s.minAmountOut),
      padUint256(6 * 32),
    ].join('');
    return `${head}${encodeDynamicBytes(s.callData)}`;
  });

  const offsets: string[] = [];
  let cursorBytes = swaps.length * 32;
  for (const elem of encodedElems) {
    offsets.push(padUint256(cursorBytes));
    cursorBytes += elem.length / 2;
  }

  return `${padUint256(swaps.length)}${offsets.join('')}${encodedElems.join('')}`;
}

function encodePermitArray(permits: FlashPermitApprovalParam[]): string {
  const parts = [padUint256(permits.length)];
  for (const p of permits) {
    parts.push(
      padAddress(p.token),
      padUint256(p.value),
      padUint256(p.deadline),
      padUint256(p.v),
      padBytes32(p.r),
      padBytes32(p.s)
    );
  }
  return parts.join('');
}

function encodeAddressArray(addrs: string[]): string {
  return `${padUint256(addrs.length)}${addrs.map(padAddress).join('')}`;
}

function encodeUint256Array(vals: bigint[]): string {
  return `${padUint256(vals.length)}${vals.map(padUint256).join('')}`;
}

function encodeUniversalUnwindTupleBody(params: {
  flashProviderKind: FlashProviderKindValue;
  flashProvider: string;
  lendingKind: LendingProtocolKindValue;
  lendingMarket: string;
  debtAsset: string;
  debtAmount: bigint;
  interestRateMode?: bigint;
  protocolData?: string;
  collaterals: FlashCollateralPullParam[];
  swaps: FlashSwapStepParam[];
  permits?: FlashPermitApprovalParam[];
  recipient: string;
  minDebtSurplus: bigint;
  deadline: bigint;
}): string {
  const rateMode = params.interestRateMode ?? 2n;
  const protoDataEnc = encodeDynamicBytes(params.protocolData ?? '0x');
  const colEnc = encodeCollateralPullArray(params.collaterals);
  const swapEnc = encodeSwapStepArray(params.swaps);
  const permitEnc = encodePermitArray(params.permits ?? []);

  // UniversalUnwindParams has 14 fields -> 14 head words = 448 bytes
  let cursor = 14 * 32;
  const offProtoData = cursor;
  cursor += protoDataEnc.length / 2;
  const offCols = cursor;
  cursor += colEnc.length / 2;
  const offSwaps = cursor;
  cursor += swapEnc.length / 2;
  const offPermits = cursor;

  const tupleHead = [
    padUint256(params.flashProviderKind),
    padAddress(params.flashProvider),
    padUint256(params.lendingKind),
    padAddress(params.lendingMarket),
    padAddress(params.debtAsset),
    padUint256(params.debtAmount),
    padUint256(rateMode),
    padUint256(offProtoData),
    padUint256(offCols),
    padUint256(offSwaps),
    padUint256(offPermits),
    padAddress(params.recipient),
    padUint256(params.minDebtSurplus),
    padUint256(params.deadline),
  ].join('');

  return `${tupleHead}${protoDataEnc}${colEnc}${swapEnc}${permitEnc}`;
}

function keccakHex(hexNoPrefix: string): string {
  const bytes = hexNoPrefix.length === 0 ? new Uint8Array(0) : Buffer.from(hexNoPrefix, 'hex');
  return '0x' + Buffer.from(keccak_256(bytes)).toString('hex');
}

function keccakUtf8(text: string): string {
  return '0x' + Buffer.from(keccak_256(Buffer.from(text, 'utf8'))).toString('hex');
}

const SECP256K1_HALF_N =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const EIP712_DOMAIN_TYPEHASH_HEX = keccakUtf8(
  'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'
);
const FLASH_UNWIND_NAME_HASH_HEX = keccakUtf8('TurgaliumFlashUnwind');
const FLASH_UNWIND_VERSION_HASH_HEX = keccakUtf8('2');
export const SPONSORED_UNWIND_TYPEHASH_HEX = keccakUtf8(
  'SponsoredUnwindIntent(address user,address recipient,bytes32 paramsHash,uint256 maxGasReimbursement,uint256 nonce,uint256 deadline)'
);

/**
 * Computes exact byte-for-byte parity with Solidity `TurgaliumFlashUnwind.hashUniversalParams(p)`.
 */
export function hashUniversalUnwindParams(params: {
  flashProviderKind: FlashProviderKindValue;
  flashProvider: string;
  lendingKind: LendingProtocolKindValue;
  lendingMarket: string;
  debtAsset: string;
  debtAmount: bigint;
  interestRateMode?: bigint;
  protocolData?: string;
  collaterals: FlashCollateralPullParam[];
  swaps: FlashSwapStepParam[];
  recipient: string;
  minDebtSurplus: bigint;
  deadline: bigint;
}): string {
  const protoHex = (params.protocolData ?? '0x').replace(/^0x/i, '');
  const protoDataHash = keccakHex(protoHex);
  // Solidity abi.encode(dynamicArray) prepends 0x20 offset word before array length+elements
  const collateralsHash = keccakHex(`${padUint256(32)}${encodeCollateralPullArray(params.collaterals)}`);
  const swapsHash = keccakHex(`${padUint256(32)}${encodeSwapStepArray(params.swaps)}`);

  const encoded = [
    padUint256(params.flashProviderKind),
    padAddress(params.flashProvider),
    padUint256(params.lendingKind),
    padAddress(params.lendingMarket),
    padAddress(params.debtAsset),
    padUint256(params.debtAmount),
    padUint256(params.interestRateMode ?? 2n),
    padBytes32(protoDataHash),
    padBytes32(collateralsHash),
    padBytes32(swapsHash),
    padAddress(params.recipient),
    padUint256(params.minDebtSurplus),
    padUint256(params.deadline),
  ].join('');
  return keccakHex(encoded);
}

export function computeEip712DomainSeparator(params: {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: string;
}): string {
  return keccakHex(
    [
      padBytes32(EIP712_DOMAIN_TYPEHASH_HEX),
      padBytes32(keccakUtf8(params.name)),
      padBytes32(keccakUtf8(params.version)),
      padUint256(params.chainId),
      padAddress(params.verifyingContract),
    ].join('')
  );
}

export function computeSponsoredFlashUnwindDigest(params: {
  chainId: number;
  verifyingContract: string;
  user: string;
  recipient: string;
  paramsHash: string;
  maxGasReimbursement: bigint;
  nonce: bigint;
  deadline: bigint;
}): { domainSeparator: string; structHash: string; digest: string } {
  const domainSeparator = keccakHex(
    [
      padBytes32(EIP712_DOMAIN_TYPEHASH_HEX),
      padBytes32(FLASH_UNWIND_NAME_HASH_HEX),
      padBytes32(FLASH_UNWIND_VERSION_HASH_HEX),
      padUint256(params.chainId),
      padAddress(params.verifyingContract),
    ].join('')
  );
  const structHash = keccakHex(
    [
      padBytes32(SPONSORED_UNWIND_TYPEHASH_HEX),
      padAddress(params.user),
      padAddress(params.recipient),
      padBytes32(params.paramsHash),
      padUint256(params.maxGasReimbursement),
      padUint256(params.nonce),
      padUint256(params.deadline),
    ].join('')
  );
  const digest = keccakHex(`1901${padBytes32(domainSeparator)}${padBytes32(structHash)}`);
  return { domainSeparator, structHash, digest };
}

/**
 * Encodes `TurgaliumFlashUnwind.unwindUniversal(UniversalUnwindParams p)` (selector `0x894e6c04`).
 * Supports ALL 5 lending families (Aave V3, Aave V2, Compound V3, Compound V2, Morpho Blue)
 * funded by ANY of the 3 flash providers (Aave V3, 0% Morpho Blue, 0% Balancer V2).
 */
export function encodeFlashUnwindUniversalCalldata(params: {
  flashProviderKind: FlashProviderKindValue;
  flashProvider: string;
  lendingKind: LendingProtocolKindValue;
  lendingMarket: string;
  debtAsset: string;
  debtAmount: bigint;
  interestRateMode?: bigint;
  protocolData?: string;
  collaterals: FlashCollateralPullParam[];
  swaps: FlashSwapStepParam[];
  permits?: FlashPermitApprovalParam[];
  recipient: string;
  minDebtSurplus: bigint;
  deadline: bigint;
}): string {
  const tupleBody = encodeUniversalUnwindTupleBody(params);
  // Top-level has 1 dynamic tuple argument -> offset = 0x20 (32 bytes)
  return `${FLASH_UNWIND_SELECTORS.unwindUniversal}${padUint256(32)}${tupleBody}`;
}

/**
 * Encodes `TurgaliumFlashUnwind.unwindUniversalSponsored(...)` (selector `0xe8dd8219`).
 */
export function encodeFlashUnwindSponsoredCalldata(params: {
  user: string;
  universalParams: {
    flashProviderKind: FlashProviderKindValue;
    flashProvider: string;
    lendingKind: LendingProtocolKindValue;
    lendingMarket: string;
    debtAsset: string;
    debtAmount: bigint;
    interestRateMode?: bigint;
    protocolData?: string;
    collaterals: FlashCollateralPullParam[];
    swaps: FlashSwapStepParam[];
    permits?: FlashPermitApprovalParam[];
    recipient: string;
    minDebtSurplus: bigint;
    deadline: bigint;
  };
  maxGasReimbursement: bigint;
  gasReimbursement: bigint;
  nonce: bigint;
  v: number;
  r: string;
  s: string;
}): string {
  const tupleBody = encodeUniversalUnwindTupleBody(params.universalParams);
  // 8 top-level args -> 8 head words = 256 bytes (0x100) before dynamic tuple `p`
  const head = [
    padAddress(params.user),
    padUint256(8 * 32),
    padUint256(params.maxGasReimbursement),
    padUint256(params.gasReimbursement),
    padUint256(params.nonce),
    padUint256(params.v),
    padBytes32(params.r),
    padBytes32(params.s),
  ].join('');
  return `${FLASH_UNWIND_SELECTORS.unwindUniversalSponsored}${head}${tupleBody}`;
}

/**
 * Convenience wrapper targeting Aave V3 self-flash via `unwindUniversal`.
 */
export function encodeFlashUnwindSimpleCalldata(params: {
  pool: string;
  debtAsset: string;
  debtAmount: bigint;
  interestRateMode?: bigint;
  collaterals: FlashCollateralPullParam[];
  swaps: FlashSwapStepParam[];
  permits?: FlashPermitApprovalParam[];
  recipient: string;
  minDebtSurplus: bigint;
  deadline: bigint;
}): string {
  return encodeFlashUnwindUniversalCalldata({
    flashProviderKind: FLASH_PROVIDER_KIND.AAVE_V3,
    flashProvider: params.pool,
    lendingKind: LENDING_PROTOCOL_KIND.AAVE_V3,
    lendingMarket: params.pool,
    debtAsset: params.debtAsset,
    debtAmount: params.debtAmount,
    interestRateMode: params.interestRateMode ?? 2n,
    protocolData: '0x',
    collaterals: params.collaterals,
    swaps: params.swaps,
    permits: params.permits,
    recipient: params.recipient,
    minDebtSurplus: params.minDebtSurplus,
    deadline: params.deadline,
  });
}

/**
 * Encodes `TurgaliumFlashUnwind.unwindMulti(address pool, MultiUnwindParams p)` (selector `0xfd11edd9`).
 */
export function encodeFlashUnwindMultiCalldata(params: {
  pool: string;
  debtAssets: string[];
  debtAmounts: bigint[];
  interestRateModes: bigint[];
  collaterals: FlashCollateralPullParam[];
  swaps: FlashSwapStepParam[];
  permits?: FlashPermitApprovalParam[];
  recipient: string;
  minDebtSurpluses: bigint[];
  deadline: bigint;
}): string {
  const debtAssetsEnc = encodeAddressArray(params.debtAssets);
  const debtAmountsEnc = encodeUint256Array(params.debtAmounts);
  const modesEnc = encodeUint256Array(params.interestRateModes);
  const colEnc = encodeCollateralPullArray(params.collaterals);
  const swapEnc = encodeSwapStepArray(params.swaps);
  const permitEnc = encodePermitArray(params.permits ?? []);
  const minSurplusEnc = encodeUint256Array(params.minDebtSurpluses);

  let cursor = 9 * 32;
  const offDebtAssets = cursor;
  cursor += debtAssetsEnc.length / 2;
  const offDebtAmounts = cursor;
  cursor += debtAmountsEnc.length / 2;
  const offModes = cursor;
  cursor += modesEnc.length / 2;
  const offCols = cursor;
  cursor += colEnc.length / 2;
  const offSwaps = cursor;
  cursor += swapEnc.length / 2;
  const offPermits = cursor;
  cursor += permitEnc.length / 2;
  const offMinSurpluses = cursor;

  const tupleHead = [
    padUint256(offDebtAssets),
    padUint256(offDebtAmounts),
    padUint256(offModes),
    padUint256(offCols),
    padUint256(offSwaps),
    padUint256(offPermits),
    padAddress(params.recipient),
    padUint256(offMinSurpluses),
    padUint256(params.deadline),
  ].join('');

  const topHead = `${padAddress(params.pool)}${padUint256(2 * 32)}`;
  return `${FLASH_UNWIND_SELECTORS.unwindMulti}${topHead}${tupleHead}${debtAssetsEnc}${debtAmountsEnc}${modesEnc}${colEnc}${swapEnc}${permitEnc}${minSurplusEnc}`;
}

export function encodeCometAllowCalldata(manager: string, isAllowed: boolean): string {
  return `${FLASH_UNWIND_SELECTORS.cometAllow}${padAddress(manager)}${padUint256(isAllowed ? 1n : 0n)}`;
}

export function encodeMorphoSetAuthorizationCalldata(authorized: string, isAllowed: boolean): string {
  return `${FLASH_UNWIND_SELECTORS.morphoSetAuthorization}${padAddress(authorized)}${padUint256(isAllowed ? 1n : 0n)}`;
}

function decodeWordAddress(hex: string, wordIndex: number): string | null {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const start = wordIndex * 64;
  if (clean.length < start + 64) return null;
  const addr = `0x${clean.slice(start + 24, start + 64)}`;
  return EVM_ADDR_RE.test(addr) && addr.toLowerCase() !== ZERO_ADDRESS ? addr : null;
}

function decodeWordUint(hex: string, wordIndex = 0): bigint {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const start = wordIndex * 64;
  if (clean.length < start + 64) return 0n;
  try {
    return BigInt(`0x${clean.slice(start, start + 64)}`);
  } catch {
    return 0n;
  }
}

function decodeDynamicAddressArray(hex: string): string[] {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length < 128) return [];
  const offsetBytes = Number(decodeWordUint(clean, 0));
  if (!Number.isFinite(offsetBytes) || offsetBytes < 0 || offsetBytes % 32 !== 0) return [];
  const lenWord = offsetBytes / 32;
  const count = Number(decodeWordUint(clean, lenWord));
  if (!Number.isFinite(count) || count <= 0 || count > 200) return [];
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const addr = decodeWordAddress(clean, lenWord + 1 + i);
    if (addr) out.push(addr);
  }
  return out;
}

function decodeAbiString(hex: string, fallback: string): string {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length < 64) return fallback;
  if (clean.length >= 128) {
    const offset = Number(decodeWordUint(clean, 0));
    if (offset === 32) {
      const len = Number(decodeWordUint(clean, 1));
      if (len > 0 && len <= 64 && clean.length >= 128 + len * 2) {
        const str = Buffer.from(clean.slice(128, 128 + len * 2), 'hex')
          .toString('utf8')
          .replace(/\0/g, '')
          .trim();
        if (str) return str;
      }
    }
  }
  const raw = Buffer.from(clean.slice(0, 64), 'hex')
    .toString('utf8')
    .replace(/\0/g, '')
    .trim();
  return raw || fallback;
}

// ---------------------------------------------------------------------------
// Full Position Inspectors: Aave V3/V2 + Compound V2 + Zero-Fee Flash Probing
// ---------------------------------------------------------------------------

/**
 * Inspects ANY Aave V3 or Aave V2 / fork Pool in 2 batched Multicall3 RPCs, AND simultaneously
 * checks 0.00%-fee flash-loan liquidity on Morpho Blue & Balancer V2 Vault on that chain!
 */
export async function inspectAavePoolFullPosition(params: {
  chain: EvmChainId;
  poolAddress: string;
  userAddress: string;
  lendingFamily?: 'aave_v3' | 'aave_v2';
  flashUnwindContract?: string | null;
  timeoutMs?: number;
  rpcCallFn?: typeof evmJsonRpcCall;
}): Promise<AavePoolFullPosition> {
  const { chain, poolAddress, userAddress } = params;
  const family = params.lendingFamily ?? 'aave_v3';
  const cfg = EVM_CHAINS[chain];
  if (!cfg || !EVM_ADDR_RE.test(poolAddress) || !EVM_ADDR_RE.test(userAddress)) {
    return {
      checked: false,
      chain,
      poolAddress,
      userAddress,
      reservesCount: 0,
      flashLoanPremiumBps: 5,
      lendingFamily: family,
      collaterals: [],
      activeDebts: [],
      canRepayAllFromWallet: false,
      reason: 'Invalid chain, poolAddress, or userAddress.',
    };
  }

  const rpcFn = params.rpcCallFn ?? evmJsonRpcCall;
  const timeoutMs = params.timeoutMs ?? 4_500;
  const spenderForAToken =
    params.flashUnwindContract && EVM_ADDR_RE.test(params.flashUnwindContract)
      ? params.flashUnwindContract
      : poolAddress;
  const morphoAddr = MORPHO_BLUE_SINGLETONS[chain] ?? null;
  const balancerAddr = BALANCER_V2_FLASH_VAULTS[chain] ?? null;

  try {
    const mc0 = await rpcFn<string>(
      cfg.rpcUrls,
      'eth_call',
      [
        {
          to: cfg.multicall3,
          data: encodeMulticall3Aggregate3([
            {
              target: poolAddress,
              allowFailure: true,
              callData: AAVE_V3_UNWIND_SELECTORS.getReservesList,
            },
            {
              target: poolAddress,
              allowFailure: true,
              callData: FLASH_UNWIND_SELECTORS.flashLoanPremiumTotal,
            },
          ]),
        },
        'latest',
      ],
      timeoutMs
    );

    if (!mc0.result || mc0.error) {
      return {
        checked: false,
        chain,
        poolAddress,
        userAddress,
        reservesCount: 0,
        flashLoanPremiumBps: 5,
        lendingFamily: family,
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: false,
        reason: mc0.error?.message || 'Pool.getReservesList() multicall failed.',
      };
    }

    const mc0Decoded = decodeMulticall3Aggregate3(mc0.result);
    const reserves = mc0Decoded[0]?.success
      ? decodeDynamicAddressArray(mc0Decoded[0].returnData)
      : [];
    const rawPremium = mc0Decoded[1]?.success
      ? Number(decodeWordUint(mc0Decoded[1].returnData, 0))
      : family === 'aave_v2'
      ? 9
      : 5;
    const poolPremiumBps =
      Number.isFinite(rawPremium) && rawPremium >= 0 && rawPremium <= 500 ? rawPremium : 5;

    if (!reserves.length) {
      return {
        checked: true,
        chain,
        poolAddress,
        userAddress,
        reservesCount: 0,
        flashLoanPremiumBps: poolPremiumBps,
        lendingFamily: family,
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: true,
      };
    }

    // Multicall3 #1: Pool.getReserveData(reserve)
    //   Aave V3: word 8 = aToken, word 10 = variableDebtToken
    //   Aave V2: word 7 = aToken, word 9 = variableDebtToken
    const aTokenWord = family === 'aave_v2' ? 7 : 8;
    const vDebtWord = family === 'aave_v2' ? 9 : 10;

    const mc1 = await rpcFn<string>(
      cfg.rpcUrls,
      'eth_call',
      [
        {
          to: cfg.multicall3,
          data: encodeMulticall3Aggregate3(
            reserves.map((r) => ({
              target: poolAddress,
              allowFailure: true,
              callData: `${AAVE_V3_UNWIND_SELECTORS.getReserveData}${padAddress(r)}`,
            }))
          ),
        },
        'latest',
      ],
      timeoutMs
    );

    if (!mc1.result || mc1.error) {
      return {
        checked: false,
        chain,
        poolAddress,
        userAddress,
        reservesCount: reserves.length,
        flashLoanPremiumBps: poolPremiumBps,
        lendingFamily: family,
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: false,
        reason: mc1.error?.message || 'Multicall3 getReserveData failed.',
      };
    }

    const mc1Decoded = decodeMulticall3Aggregate3(mc1.result);
    const parsedReserves: Array<{
      asset: string;
      aTokenAddress: string;
      variableDebtToken: string;
    }> = [];

    for (let i = 0; i < reserves.length; i += 1) {
      const entry = mc1Decoded[i];
      if (!entry?.success) continue;
      const aToken = decodeWordAddress(entry.returnData, aTokenWord);
      const vDebt = decodeWordAddress(entry.returnData, vDebtWord);
      if (aToken && vDebt) {
        parsedReserves.push({
          asset: reserves[i],
          aTokenAddress: aToken,
          variableDebtToken: vDebt,
        });
      }
    }

    // Multicall3 #2: 8-10 reads per reserve (omits Morpho/Balancer slots on chains without those contracts)
    const userBalCall = `${FLASH_UNWIND_SELECTORS.balanceOf}${padAddress(userAddress)}`;
    const aTokenAllowCall = encodeErc20AllowanceCalldata(userAddress, spenderForAToken);
    const underlyingAllowCall = encodeErc20AllowanceCalldata(userAddress, poolAddress);
    const morphoBalCall = morphoAddr ? `${FLASH_UNWIND_SELECTORS.balanceOf}${padAddress(morphoAddr)}` : null;
    const balancerBalCall = balancerAddr
      ? `${FLASH_UNWIND_SELECTORS.balanceOf}${padAddress(balancerAddr)}`
      : null;
    const hasMorphoSlot = Boolean(morphoBalCall);
    const hasBalancerSlot = Boolean(balancerBalCall);
    const mc2Stride = 8 + (hasMorphoSlot ? 1 : 0) + (hasBalancerSlot ? 1 : 0);

    const mc2Calls = parsedReserves.flatMap((r) => {
      const calls = [
        { target: r.aTokenAddress, allowFailure: true, callData: userBalCall },
        { target: r.aTokenAddress, allowFailure: true, callData: aTokenAllowCall },
        { target: r.variableDebtToken, allowFailure: true, callData: userBalCall },
        { target: r.asset, allowFailure: true, callData: userBalCall },
        { target: r.asset, allowFailure: true, callData: underlyingAllowCall },
        {
          target: r.asset,
          allowFailure: true,
          callData: `${FLASH_UNWIND_SELECTORS.balanceOf}${padAddress(r.aTokenAddress)}`,
        },
        { target: r.asset, allowFailure: true, callData: AAVE_V3_UNWIND_SELECTORS.symbol },
        { target: r.asset, allowFailure: true, callData: AAVE_V3_UNWIND_SELECTORS.decimals },
      ];
      if (morphoBalCall) {
        calls.push({ target: r.asset, allowFailure: true, callData: morphoBalCall });
      }
      if (balancerBalCall) {
        calls.push({ target: r.asset, allowFailure: true, callData: balancerBalCall });
      }
      return calls;
    });

    const mc2 = await rpcFn<string>(
      cfg.rpcUrls,
      'eth_call',
      [{ to: cfg.multicall3, data: encodeMulticall3Aggregate3(mc2Calls) }, 'latest'],
      timeoutMs
    );

    if (!mc2.result || mc2.error) {
      return {
        checked: false,
        chain,
        poolAddress,
        userAddress,
        reservesCount: reserves.length,
        flashLoanPremiumBps: poolPremiumBps,
        lendingFamily: family,
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: false,
        reason: mc2.error?.message || 'Multicall3 full position scan failed.',
      };
    }

    const mc2Decoded = decodeMulticall3Aggregate3(mc2.result);
    const collaterals: FlashUnwindCollateralItem[] = [];
    const activeDebts: FlashUnwindDebtItem[] = [];

    for (let i = 0; i < parsedReserves.length; i += 1) {
      const base = i * mc2Stride;
      const r = parsedReserves[i];
      const aTokenBalRaw = mc2Decoded[base]?.success
        ? decodeWordUint(mc2Decoded[base].returnData, 0)
        : 0n;
      const debtRaw = mc2Decoded[base + 2]?.success
        ? decodeWordUint(mc2Decoded[base + 2].returnData, 0)
        : 0n;

      if (aTokenBalRaw <= 0n && debtRaw <= 0n) continue;

      const aTokenAllowRaw = mc2Decoded[base + 1]?.success
        ? decodeWordUint(mc2Decoded[base + 1].returnData, 0)
        : 0n;
      const walletBalRaw = mc2Decoded[base + 3]?.success
        ? decodeWordUint(mc2Decoded[base + 3].returnData, 0)
        : 0n;
      const underlyingAllowRaw = mc2Decoded[base + 4]?.success
        ? decodeWordUint(mc2Decoded[base + 4].returnData, 0)
        : 0n;
      const poolFlashLiqRaw = mc2Decoded[base + 5]?.success
        ? decodeWordUint(mc2Decoded[base + 5].returnData, 0)
        : 0n;
      const symbol = mc2Decoded[base + 6]?.success
        ? decodeAbiString(mc2Decoded[base + 6].returnData, 'TOKEN')
        : 'TOKEN';
      const rawDec = mc2Decoded[base + 7]?.success
        ? Number(decodeWordUint(mc2Decoded[base + 7].returnData, 0))
        : 18;
      const decimals = Number.isFinite(rawDec) && rawDec >= 0 && rawDec <= 36 ? rawDec : 18;
      const morphoIdx = hasMorphoSlot ? base + 8 : -1;
      const balancerIdx = hasBalancerSlot ? base + 8 + (hasMorphoSlot ? 1 : 0) : -1;
      const morphoLiqRaw =
        morphoIdx >= 0 && mc2Decoded[morphoIdx]?.success
          ? decodeWordUint(mc2Decoded[morphoIdx].returnData, 0)
          : 0n;
      const balancerLiqRaw =
        balancerIdx >= 0 && mc2Decoded[balancerIdx]?.success
          ? decodeWordUint(mc2Decoded[balancerIdx].returnData, 0)
          : 0n;

      if (aTokenBalRaw > 0n) {
        collaterals.push({
          asset: r.asset,
          symbol,
          decimals,
          aTokenAddress: r.aTokenAddress,
          aTokenBalanceRaw: aTokenBalRaw,
          aTokenBalanceUi: Number(formatUnits(aTokenBalRaw, decimals).toFixed(6)),
          aTokenAllowanceRaw: aTokenAllowRaw,
        });
      }

      if (debtRaw > 0n) {
        const bufferedDebtRaw = (debtRaw * 10025n) / 10000n + 1n;
        const canRepayFull = walletBalRaw >= bufferedDebtRaw;
        const shortfallRaw = canRepayFull ? 0n : bufferedDebtRaw - walletBalRaw;
        const flashBufferRaw = debtRaw + debtRaw / 1_000_000n + 2n;

        // Auto-select 0.00% FREE flash loan source (Morpho Blue or Balancer V2) whenever liquid!
        let zeroFeeFlashProvider: FlashUnwindDebtItem['zeroFeeFlashProvider'];
        if (morphoAddr && morphoLiqRaw >= flashBufferRaw) {
          zeroFeeFlashProvider = {
            kind: 'morpho_blue',
            address: morphoAddr,
            liquidityRaw: morphoLiqRaw,
          };
        } else if (balancerAddr && balancerLiqRaw >= flashBufferRaw) {
          zeroFeeFlashProvider = {
            kind: 'balancer_v2',
            address: balancerAddr,
            liquidityRaw: balancerLiqRaw,
          };
        }

        const effectivePremiumBps = zeroFeeFlashProvider ? 0 : poolPremiumBps;
        const effectiveLiquidityRaw = zeroFeeFlashProvider
          ? zeroFeeFlashProvider.liquidityRaw
          : family === 'aave_v3'
          ? poolFlashLiqRaw
          : 0n;
        const flashPremiumRaw =
          effectivePremiumBps === 0
            ? 0n
            : (flashBufferRaw * BigInt(effectivePremiumBps)) / 10_000n + 1n;
        const totalFlashRepayRaw = flashBufferRaw + flashPremiumRaw;

        activeDebts.push({
          asset: r.asset,
          symbol,
          decimals,
          aTokenAddress: r.aTokenAddress,
          variableDebtToken: r.variableDebtToken,
          debtRaw,
          debtUi: Number(formatUnits(debtRaw, decimals).toFixed(6)),
          walletBalanceRaw: walletBalRaw,
          walletBalanceUi: Number(formatUnits(walletBalRaw, decimals).toFixed(6)),
          allowanceRaw: underlyingAllowRaw,
          canRepayFull,
          shortfallRaw,
          shortfallUi: Number(formatUnits(shortfallRaw, decimals).toFixed(6)),
          repayCallAmountRaw: canRepayFull ? MAX_UINT256 : walletBalRaw,
          repayApproveAmountRaw: canRepayFull ? bufferedDebtRaw : walletBalRaw,
          flashLiquidityRaw: effectiveLiquidityRaw,
          flashLiquidityUi: Number(formatUnits(effectiveLiquidityRaw, decimals).toFixed(6)),
          flashPremiumBps: effectivePremiumBps,
          flashPremiumRaw,
          flashPremiumUi: Number(formatUnits(flashPremiumRaw, decimals).toFixed(6)),
          totalFlashRepayRaw,
          totalFlashRepayUi: Number(formatUnits(totalFlashRepayRaw, decimals).toFixed(6)),
          hasSufficientFlashLiquidity: effectiveLiquidityRaw >= flashBufferRaw,
          zeroFeeFlashProvider,
        });
      }
    }

    const effectivePoolPremium =
      activeDebts.length === 1 && activeDebts[0].zeroFeeFlashProvider ? 0 : poolPremiumBps;

    return {
      checked: true,
      chain,
      poolAddress,
      userAddress,
      reservesCount: reserves.length,
      flashLoanPremiumBps: effectivePoolPremium,
      lendingFamily: family,
      collaterals,
      activeDebts,
      canRepayAllFromWallet: activeDebts.every((d) => d.canRepayFull),
    };
  } catch (err) {
    return {
      checked: false,
      chain,
      poolAddress,
      userAddress,
      reservesCount: 0,
      flashLoanPremiumBps: 5,
      lendingFamily: family,
      collaterals: [],
      activeDebts: [],
      canRepayAllFromWallet: false,
      reason: err instanceof Error ? err.message : 'Unexpected RPC error inspecting lending pool.',
    };
  }
}

/**
 * Inspects ANY Compound V2 fork Comptroller (Compound V2, Venus, Benqi, Moonwell, Mendi)
 * to discover supplied collateral cTokens + active borrow cTokens and live 0%-fee flash liquidity.
 */
export async function inspectCompoundV2FullPosition(params: {
  chain: EvmChainId;
  comptrollerAddress: string;
  userAddress: string;
  flashUnwindContract?: string | null;
  timeoutMs?: number;
  rpcCallFn?: typeof evmJsonRpcCall;
}): Promise<AavePoolFullPosition> {
  const { chain, comptrollerAddress, userAddress } = params;
  const cfg = EVM_CHAINS[chain];
  if (!cfg || !EVM_ADDR_RE.test(comptrollerAddress) || !EVM_ADDR_RE.test(userAddress)) {
    return {
      checked: false,
      chain,
      poolAddress: comptrollerAddress,
      userAddress,
      reservesCount: 0,
      flashLoanPremiumBps: 0,
      lendingFamily: 'compound_v2',
      collaterals: [],
      activeDebts: [],
      canRepayAllFromWallet: false,
      reason: 'Invalid chain, comptrollerAddress, or userAddress.',
    };
  }

  const rpcFn = params.rpcCallFn ?? evmJsonRpcCall;
  const timeoutMs = params.timeoutMs ?? 4_500;
  const spender =
    params.flashUnwindContract && EVM_ADDR_RE.test(params.flashUnwindContract)
      ? params.flashUnwindContract
      : comptrollerAddress;

  try {
    // 1. Read user's entered cToken markets from Comptroller.getAssetsIn(user)
    const assetsRes = await rpcFn<string>(
      cfg.rpcUrls,
      'eth_call',
      [
        {
          to: comptrollerAddress,
          data: `${FLASH_UNWIND_SELECTORS.comptrollerGetAssetsIn}${padAddress(userAddress)}`,
        },
        'latest',
      ],
      timeoutMs
    );
    if (!assetsRes.result || assetsRes.error) {
      return {
        checked: false,
        chain,
        poolAddress: comptrollerAddress,
        userAddress,
        reservesCount: 0,
        flashLoanPremiumBps: 0,
        lendingFamily: 'compound_v2',
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: false,
        reason: assetsRes.error?.message || 'Comptroller.getAssetsIn() failed.',
      };
    }

    const cTokens = decodeDynamicAddressArray(assetsRes.result);
    if (!cTokens.length) {
      return {
        checked: true,
        chain,
        poolAddress: comptrollerAddress,
        userAddress,
        reservesCount: 0,
        flashLoanPremiumBps: 0,
        lendingFamily: 'compound_v2',
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: true,
      };
    }

    // 2. Multicall3 #1: for each cToken read underlying(), balanceOf(user), allowance(user, spender),
    //    borrowBalanceStored(user), exchangeRateStored()
    const userBalCall = `${FLASH_UNWIND_SELECTORS.balanceOf}${padAddress(userAddress)}`;
    const allowCall = encodeErc20AllowanceCalldata(userAddress, spender);
    const borrowCall = `${FLASH_UNWIND_SELECTORS.cTokenBorrowBalanceStored}${padAddress(userAddress)}`;
    const mc1 = await rpcFn<string>(
      cfg.rpcUrls,
      'eth_call',
      [
        {
          to: cfg.multicall3,
          data: encodeMulticall3Aggregate3(
            cTokens.flatMap((ct) => [
              { target: ct, allowFailure: true, callData: FLASH_UNWIND_SELECTORS.cTokenUnderlying },
              { target: ct, allowFailure: true, callData: userBalCall },
              { target: ct, allowFailure: true, callData: allowCall },
              { target: ct, allowFailure: true, callData: borrowCall },
              {
                target: ct,
                allowFailure: true,
                callData: FLASH_UNWIND_SELECTORS.cTokenExchangeRateStored,
              },
            ])
          ),
        },
        'latest',
      ],
      timeoutMs
    );
    if (!mc1.result || mc1.error) {
      return {
        checked: false,
        chain,
        poolAddress: comptrollerAddress,
        userAddress,
        reservesCount: cTokens.length,
        flashLoanPremiumBps: 0,
        lendingFamily: 'compound_v2',
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: false,
        reason: mc1.error?.message || 'Compound v2 cToken multicall failed.',
      };
    }

    const mc1Dec = decodeMulticall3Aggregate3(mc1.result);
    const entries: Array<{
      cToken: string;
      underlying: string;
      cBal: bigint;
      cAllow: bigint;
      debt: bigint;
      exchangeRate: bigint;
    }> = [];
    for (let i = 0; i < cTokens.length; i += 1) {
      const b = i * 5;
      const underlying = mc1Dec[b]?.success ? decodeWordAddress(mc1Dec[b].returnData, 0) : null;
      if (!underlying) continue; // skip native cETH in v1 ERC-20 flash flow
      const cBal = mc1Dec[b + 1]?.success ? decodeWordUint(mc1Dec[b + 1].returnData, 0) : 0n;
      const cAllow = mc1Dec[b + 2]?.success ? decodeWordUint(mc1Dec[b + 2].returnData, 0) : 0n;
      const debt = mc1Dec[b + 3]?.success ? decodeWordUint(mc1Dec[b + 3].returnData, 0) : 0n;
      const exchangeRate = mc1Dec[b + 4]?.success ? decodeWordUint(mc1Dec[b + 4].returnData, 0) : 0n;
      if (cBal > 0n || debt > 0n) {
        entries.push({ cToken: cTokens[i], underlying, cBal, cAllow, debt, exchangeRate });
      }
    }

    if (!entries.length) {
      return {
        checked: true,
        chain,
        poolAddress: comptrollerAddress,
        userAddress,
        reservesCount: cTokens.length,
        flashLoanPremiumBps: 0,
        lendingFamily: 'compound_v2',
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: true,
      };
    }

    // 3. Multicall3 #2: underlying symbol, decimals, walletBalance, plus Morpho/Balancer only when deployed
    const morphoAddr = MORPHO_BLUE_SINGLETONS[chain] ?? null;
    const balancerAddr = BALANCER_V2_FLASH_VAULTS[chain] ?? null;
    const morphoBalCall = morphoAddr ? `${FLASH_UNWIND_SELECTORS.balanceOf}${padAddress(morphoAddr)}` : null;
    const balancerBalCall = balancerAddr
      ? `${FLASH_UNWIND_SELECTORS.balanceOf}${padAddress(balancerAddr)}`
      : null;
    const hasMorphoSlot = Boolean(morphoBalCall);
    const hasBalancerSlot = Boolean(balancerBalCall);
    const mc2Stride = 3 + (hasMorphoSlot ? 1 : 0) + (hasBalancerSlot ? 1 : 0);

    const mc2 = await rpcFn<string>(
      cfg.rpcUrls,
      'eth_call',
      [
        {
          to: cfg.multicall3,
          data: encodeMulticall3Aggregate3(
            entries.flatMap((e) => {
              const calls = [
                { target: e.underlying, allowFailure: true, callData: AAVE_V3_UNWIND_SELECTORS.symbol },
                { target: e.underlying, allowFailure: true, callData: AAVE_V3_UNWIND_SELECTORS.decimals },
                { target: e.underlying, allowFailure: true, callData: userBalCall },
              ];
              if (morphoBalCall) {
                calls.push({ target: e.underlying, allowFailure: true, callData: morphoBalCall });
              }
              if (balancerBalCall) {
                calls.push({ target: e.underlying, allowFailure: true, callData: balancerBalCall });
              }
              return calls;
            })
          ),
        },
        'latest',
      ],
      timeoutMs
    );
    if (!mc2.result || mc2.error) {
      return {
        checked: false,
        chain,
        poolAddress: comptrollerAddress,
        userAddress,
        reservesCount: cTokens.length,
        flashLoanPremiumBps: 0,
        lendingFamily: 'compound_v2',
        collaterals: [],
        activeDebts: [],
        canRepayAllFromWallet: false,
        reason: mc2.error?.message || 'Compound v2 underlying metadata multicall failed.',
      };
    }

    const mc2Dec = decodeMulticall3Aggregate3(mc2.result);
    const collaterals: FlashUnwindCollateralItem[] = [];
    const activeDebts: FlashUnwindDebtItem[] = [];

    for (let i = 0; i < entries.length; i += 1) {
      const b = i * mc2Stride;
      const e = entries[i];
      const symbol = mc2Dec[b]?.success ? decodeAbiString(mc2Dec[b].returnData, 'TOKEN') : 'TOKEN';
      const rawDec = mc2Dec[b + 1]?.success ? Number(decodeWordUint(mc2Dec[b + 1].returnData, 0)) : 18;
      const decimals = Number.isFinite(rawDec) && rawDec >= 0 && rawDec <= 36 ? rawDec : 18;
      const walletBal = mc2Dec[b + 2]?.success ? decodeWordUint(mc2Dec[b + 2].returnData, 0) : 0n;
      const morphoIdx = hasMorphoSlot ? b + 3 : -1;
      const balancerIdx = hasBalancerSlot ? b + 3 + (hasMorphoSlot ? 1 : 0) : -1;
      const morphoLiq =
        morphoIdx >= 0 && mc2Dec[morphoIdx]?.success ? decodeWordUint(mc2Dec[morphoIdx].returnData, 0) : 0n;
      const balancerLiq =
        balancerIdx >= 0 && mc2Dec[balancerIdx]?.success
          ? decodeWordUint(mc2Dec[balancerIdx].returnData, 0)
          : 0n;

      if (e.cBal > 0n && e.exchangeRate > 0n) {
        const underlyingAmountRaw = (e.cBal * e.exchangeRate) / 10n ** 18n;
        if (underlyingAmountRaw > 0n) {
          collaterals.push({
            asset: e.underlying,
            symbol,
            decimals,
            aTokenAddress: e.cToken, // stores cToken address for Compound V2 approve & CollateralPull.asset!
            aTokenBalanceRaw: underlyingAmountRaw,
            aTokenBalanceUi: Number(formatUnits(underlyingAmountRaw, decimals).toFixed(6)),
            aTokenAllowanceRaw: e.cAllow,
          });
        }
      }

      if (e.debt > 0n) {
        const flashBufferRaw = e.debt + e.debt / 1_000_000n + 2n;
        let zeroFeeFlashProvider: FlashUnwindDebtItem['zeroFeeFlashProvider'];
        if (morphoAddr && morphoLiq >= flashBufferRaw) {
          zeroFeeFlashProvider = { kind: 'morpho_blue', address: morphoAddr, liquidityRaw: morphoLiq };
        } else if (balancerAddr && balancerLiq >= flashBufferRaw) {
          zeroFeeFlashProvider = { kind: 'balancer_v2', address: balancerAddr, liquidityRaw: balancerLiq };
        }
        const flashLiq = zeroFeeFlashProvider?.liquidityRaw ?? 0n;
        activeDebts.push({
          asset: e.underlying,
          symbol,
          decimals,
          aTokenAddress: e.cToken,
          variableDebtToken: e.cToken, // stores debtCToken for protocolData!
          debtRaw: e.debt,
          debtUi: Number(formatUnits(e.debt, decimals).toFixed(6)),
          walletBalanceRaw: walletBal,
          walletBalanceUi: Number(formatUnits(walletBal, decimals).toFixed(6)),
          allowanceRaw: 0n,
          canRepayFull: false,
          shortfallRaw: e.debt,
          shortfallUi: Number(formatUnits(e.debt, decimals).toFixed(6)),
          repayCallAmountRaw: 0n,
          repayApproveAmountRaw: 0n,
          flashLiquidityRaw: flashLiq,
          flashLiquidityUi: Number(formatUnits(flashLiq, decimals).toFixed(6)),
          flashPremiumBps: 0,
          flashPremiumRaw: 0n,
          flashPremiumUi: 0,
          totalFlashRepayRaw: flashBufferRaw,
          totalFlashRepayUi: Number(formatUnits(flashBufferRaw, decimals).toFixed(6)),
          hasSufficientFlashLiquidity: Boolean(zeroFeeFlashProvider),
          zeroFeeFlashProvider,
        });
      }
    }

    return {
      checked: true,
      chain,
      poolAddress: comptrollerAddress,
      userAddress,
      reservesCount: cTokens.length,
      flashLoanPremiumBps: 0,
      lendingFamily: 'compound_v2',
      collaterals,
      activeDebts,
      canRepayAllFromWallet: false,
    };
  } catch (err) {
    return {
      checked: false,
      chain,
      poolAddress: comptrollerAddress,
      userAddress,
      reservesCount: 0,
      flashLoanPremiumBps: 0,
      lendingFamily: 'compound_v2',
      collaterals: [],
      activeDebts: [],
      canRepayAllFromWallet: false,
      reason: err instanceof Error ? err.message : 'Unexpected RPC error inspecting Compound V2.',
    };
  }
}

// ---------------------------------------------------------------------------
// Live Same-Chain DEX Aggregator Quoter (KyberSwap + LI.FI + OpenOcean)
// ---------------------------------------------------------------------------

export async function quoteFlashUnwindSwap(params: {
  chain: EvmChainId;
  tokenIn: string;
  tokenInSymbol: string;
  tokenInDecimals: number;
  tokenOut: string;
  tokenOutSymbol: string;
  tokenOutDecimals: number;
  amountInRaw: bigint;
  executorAddress: string;
  slippageBps?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}): Promise<FlashSwapQuote | null> {
  const cfg = EVM_CHAINS[params.chain];
  if (
    !cfg ||
    params.amountInRaw <= 0n ||
    !EVM_ADDR_RE.test(params.tokenIn) ||
    !EVM_ADDR_RE.test(params.tokenOut) ||
    !EVM_ADDR_RE.test(params.executorAddress)
  ) {
    return null;
  }

  const fetcher = params.fetchFn ?? fetch;
  const slippageBps = Math.max(20, Math.min(500, params.slippageBps ?? 100));
  const timeoutMs = params.timeoutMs ?? 4_500;
  const amountInStr = params.amountInRaw.toString();
  const amountInUi = Number(formatUnits(params.amountInRaw, params.tokenInDecimals).toFixed(6));

  const fetchWithTimeout = async (url: string, init?: RequestInit): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetcher(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  const quoteKyber = async (): Promise<FlashSwapQuote | null> => {
    const slug = KYBERSWAP_CHAIN_SLUGS[params.chain];
    if (!slug) return null;
    try {
      const kyberUrl = new URL(`https://aggregator-api.kyberswap.com/${slug}/api/v1/routes`);
      kyberUrl.searchParams.set('tokenIn', params.tokenIn);
      kyberUrl.searchParams.set('tokenOut', params.tokenOut);
      kyberUrl.searchParams.set('amountIn', amountInStr);
      const routeRes = await fetchWithTimeout(kyberUrl.toString(), {
        headers: { 'x-client-id': 'turgalium' },
      });
      if (!routeRes.ok) return null;
      const routeJson = (await routeRes.json()) as {
        code?: number;
        data?: { routeSummary?: { amountOut?: string }; routerAddress?: string };
      };
      if (routeJson.code !== 0 || !routeJson.data?.routeSummary?.amountOut) return null;

      const buildRes = await fetchWithTimeout(
        `https://aggregator-api.kyberswap.com/${slug}/api/v1/route/build`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-client-id': 'turgalium' },
          body: JSON.stringify({
            routeSummary: routeJson.data.routeSummary,
            sender: params.executorAddress,
            recipient: params.executorAddress,
            slippageTolerance: slippageBps,
          }),
        }
      );
      if (!buildRes.ok) return null;
      const buildJson = (await buildRes.json()) as {
        code?: number;
        data?: { data?: string; routerAddress?: string; amountOut?: string };
      };
      const router = buildJson.data?.routerAddress || routeJson.data.routerAddress || '';
      const callData = buildJson.data?.data || '';
      const outStr = buildJson.data?.amountOut || routeJson.data.routeSummary.amountOut;
      if (!isTrustedFlashSwapRouter(params.chain, router) || !/^0x[0-9a-fA-F]{8,}$/.test(callData)) {
        return null;
      }
      const expectedOutRaw = BigInt(outStr);
      const minAmountOutRaw = (expectedOutRaw * BigInt(10_000 - slippageBps)) / 10_000n;
      return {
        provider: 'kyberswap',
        router,
        tokenIn: params.tokenIn,
        tokenInSymbol: params.tokenInSymbol,
        tokenOut: params.tokenOut,
        tokenOutSymbol: params.tokenOutSymbol,
        amountInRaw: params.amountInRaw,
        amountInUi,
        expectedOutRaw,
        expectedOutUi: Number(formatUnits(expectedOutRaw, params.tokenOutDecimals).toFixed(6)),
        minAmountOutRaw,
        minAmountOutUi: Number(formatUnits(minAmountOutRaw, params.tokenOutDecimals).toFixed(6)),
        callData,
      };
    } catch {
      return null;
    }
  };

  const quoteLifi = async (): Promise<FlashSwapQuote | null> => {
    try {
      const slippageFrac = (slippageBps / 10_000).toFixed(4);
      const lifiUrl = new URL('https://li.quest/v1/quote');
      lifiUrl.searchParams.set('fromChain', String(cfg.chainId));
      lifiUrl.searchParams.set('toChain', String(cfg.chainId));
      lifiUrl.searchParams.set('fromToken', params.tokenIn);
      lifiUrl.searchParams.set('toToken', params.tokenOut);
      lifiUrl.searchParams.set('fromAmount', amountInStr);
      lifiUrl.searchParams.set('fromAddress', params.executorAddress);
      lifiUrl.searchParams.set('toAddress', params.executorAddress);
      lifiUrl.searchParams.set('slippage', slippageFrac);
      const res = await fetchWithTimeout(lifiUrl.toString());
      if (!res.ok) return null;
      const json = (await res.json()) as {
        estimate?: { toAmount?: string; toAmountMin?: string };
        transactionRequest?: { to?: string; data?: string };
      };
      const router = json.transactionRequest?.to || '';
      const callData = json.transactionRequest?.data || '';
      const outStr = json.estimate?.toAmount || '';
      if (
        !outStr ||
        !isTrustedFlashSwapRouter(params.chain, router) ||
        !/^0x[0-9a-fA-F]{8,}$/.test(callData)
      ) {
        return null;
      }
      const expectedOutRaw = BigInt(outStr);
      const minAmountOutRaw = json.estimate?.toAmountMin
        ? BigInt(json.estimate.toAmountMin)
        : (expectedOutRaw * BigInt(10_000 - slippageBps)) / 10_000n;
      return {
        provider: 'lifi',
        router,
        tokenIn: params.tokenIn,
        tokenInSymbol: params.tokenInSymbol,
        tokenOut: params.tokenOut,
        tokenOutSymbol: params.tokenOutSymbol,
        amountInRaw: params.amountInRaw,
        amountInUi,
        expectedOutRaw,
        expectedOutUi: Number(formatUnits(expectedOutRaw, params.tokenOutDecimals).toFixed(6)),
        minAmountOutRaw,
        minAmountOutUi: Number(formatUnits(minAmountOutRaw, params.tokenOutDecimals).toFixed(6)),
        callData,
      };
    } catch {
      return null;
    }
  };

  const quoteOpenOcean = async (): Promise<FlashSwapQuote | null> => {
    try {
      const slipPct = (slippageBps / 100).toFixed(2);
      const ooUrl = new URL(`https://open-api.openocean.finance/v4/${cfg.chainId}/swap`);
      ooUrl.searchParams.set('inTokenAddress', params.tokenIn);
      ooUrl.searchParams.set('outTokenAddress', params.tokenOut);
      ooUrl.searchParams.set('amountDecimals', amountInStr);
      ooUrl.searchParams.set('slippage', slipPct);
      ooUrl.searchParams.set('account', params.executorAddress);
      ooUrl.searchParams.set('gasPrice', '50');
      const res = await fetchWithTimeout(ooUrl.toString());
      if (!res.ok) return null;
      const json = (await res.json()) as {
        code?: number;
        data?: { to?: string; data?: string; outAmount?: string; minOutAmount?: string };
      };
      const router = json.data?.to || '';
      const callData = json.data?.data || '';
      const outStr = json.data?.outAmount || '';
      if (
        json.code !== 200 ||
        !outStr ||
        !isTrustedFlashSwapRouter(params.chain, router) ||
        !/^0x[0-9a-fA-F]{8,}$/.test(callData)
      ) {
        return null;
      }
      const expectedOutRaw = BigInt(outStr);
      const minAmountOutRaw = json.data?.minOutAmount
        ? BigInt(json.data.minOutAmount)
        : (expectedOutRaw * BigInt(10_000 - slippageBps)) / 10_000n;
      return {
        provider: 'openocean',
        router,
        tokenIn: params.tokenIn,
        tokenInSymbol: params.tokenInSymbol,
        tokenOut: params.tokenOut,
        tokenOutSymbol: params.tokenOutSymbol,
        amountInRaw: params.amountInRaw,
        amountInUi,
        expectedOutRaw,
        expectedOutUi: Number(formatUnits(expectedOutRaw, params.tokenOutDecimals).toFixed(6)),
        minAmountOutRaw,
        minAmountOutUi: Number(formatUnits(minAmountOutRaw, params.tokenOutDecimals).toFixed(6)),
        callData,
      };
    } catch {
      return null;
    }
  };

  const candidates = (await Promise.all([quoteKyber(), quoteLifi(), quoteOpenOcean()])).filter(
    (q): q is FlashSwapQuote => q !== null && q.expectedOutRaw > 0n
  );
  if (!candidates.length) return null;
  candidates.sort((a, b) =>
    b.expectedOutRaw > a.expectedOutRaw ? 1 : b.expectedOutRaw < a.expectedOutRaw ? -1 : 0
  );
  return candidates[0];
}

// ---------------------------------------------------------------------------
// Universal Multi-Protocol Flash-Loan Self-Unwind Planner
// ---------------------------------------------------------------------------

/**
 * Builds a complete 1-click atomic Flash-Loan Self-Unwind plan across ALL lending protocol forks:
 *   - Aave V3 & ALL Aave V3 forks (Neverland, HyperLend, HypurrFi, SparkLend, Seamless, Lendle, ZeroLend, Kinza, Radiant Base, Tydro)
 *   - Aave V2 & forks (Aave V2 Eth/Polygon/Avalanche)
 *   - Compound V2 & ALL Compound V2 forks (Compound V2, Venus, Benqi, Moonwell, Mendi)
 *   - Automatically prefers 0.00% FREE flash loans (Morpho Blue / Balancer V2) whenever liquid on-chain!
 */
export async function buildAaveFlashUnwindPlan(params: {
  chain: EvmChainId;
  poolAddress: string;
  userAddress: string;
  lendingFamily?: FlashUnwindProtocolFamily;
  recipient?: string;
  slippageBps?: number;
  swapAllCollaterals?: boolean;
  flashUnwindContractOverride?: string | null;
  positionInspectorFn?: typeof inspectAavePoolFullPosition;
  swapQuoterFn?: typeof quoteFlashUnwindSwap;
  rpcCallFn?: typeof evmJsonRpcCall;
  nowUnixSec?: number;
}): Promise<AaveFlashUnwindPlan> {
  const cfg = EVM_CHAINS[params.chain];
  const lendingFamily: FlashUnwindProtocolFamily = params.lendingFamily ?? 'aave_v3';
  const protocolName =
    lendingFamily === 'compound_v2'
      ? `Compound v2 Fork (${cfg?.name ?? params.chain})`
      : lendingFamily === 'compound_v3'
      ? `Compound v3 (${cfg?.name ?? params.chain})`
      : lendingFamily === 'aave_v2'
      ? `Aave v2 (${cfg?.name ?? params.chain})`
      : lendingFamily === 'morpho_blue'
      ? `Morpho Blue (${cfg?.name ?? params.chain})`
      : params.chain === 'monad'
      ? 'Neverland'
      : `Aave v3 (${cfg?.name ?? params.chain})`;

  const recipient =
    params.recipient && EVM_ADDR_RE.test(params.recipient) ? params.recipient : params.userAddress;
  const slippageBps = Math.max(25, Math.min(500, params.slippageBps ?? 100));
  const deploymentStatus = getFlashUnwindDeploymentStatus(params.chain, {
    contractOverride: params.flashUnwindContractOverride,
  });
  const flashUnwindContract = deploymentStatus.address;
  const contractDeployed = deploymentStatus.status === 'deployed' && Boolean(flashUnwindContract);

  const baseResult = (overrides: Partial<AaveFlashUnwindPlan>): AaveFlashUnwindPlan => ({
    checked: false,
    supported: false,
    mode: 'error',
    lendingFamily,
    flashProviderName: protocolName,
    flashProviderAddress: params.poolAddress,
    chain: params.chain,
    chainId: cfg?.chainId ?? 0,
    chainName: cfg?.name ?? params.chain,
    poolAddress: params.poolAddress,
    protocolName,
    userAddress: params.userAddress,
    recipient,
    flashUnwindContract: contractDeployed ? flashUnwindContract : null,
    contractDeployed,
    deploymentStatus,
    previewOnly: !contractDeployed,
    flashLoanPremiumBps: 5,
    slippageBps,
    collaterals: [],
    activeDebts: [],
    swaps: [],
    estimatedNetSurplus: [],
    transactions: [],
    notes: [],
    ...overrides,
  });

  if (!cfg || !isAllowedLendingMarket(params.chain, lendingFamily, params.poolAddress)) {
    return baseResult({
      reason: `Market ${params.poolAddress} is not an audited ${lendingFamily} protocol on ${params.chain}.`,
    });
  }

  let pos: AavePoolFullPosition;
  if (params.positionInspectorFn) {
    pos = await params.positionInspectorFn({
      chain: params.chain,
      poolAddress: params.poolAddress,
      userAddress: params.userAddress,
      flashUnwindContract,
    });
  } else if (lendingFamily === 'compound_v2') {
    pos = await inspectCompoundV2FullPosition({
      chain: params.chain,
      comptrollerAddress: params.poolAddress,
      userAddress: params.userAddress,
      flashUnwindContract,
    });
  } else if (lendingFamily === 'aave_v3' || lendingFamily === 'aave_v2') {
    pos = await inspectAavePoolFullPosition({
      chain: params.chain,
      poolAddress: params.poolAddress,
      userAddress: params.userAddress,
      lendingFamily,
      flashUnwindContract,
    });
  } else {
    return baseResult({
      checked: true,
      supported: false,
      reason: `Automated RPC position inspector for ${lendingFamily} requires explicit market parameters; contract-level unwindUniversal supports ${lendingFamily} directly via SDK.`,
    });
  }

  if (!pos.checked) {
    return baseResult({
      reason: pos.reason || 'Could not inspect on-chain lending position.',
    });
  }

  const formattedDebts = pos.activeDebts.map((d) => ({
    asset: d.asset,
    symbol: d.symbol,
    decimals: d.decimals,
    variableDebtToken: d.variableDebtToken,
    debtRaw: d.debtRaw.toString(),
    debtUi: d.debtUi,
    walletBalanceUi: d.walletBalanceUi,
    flashPremiumUi: d.flashPremiumUi,
    totalFlashRepayUi: d.totalFlashRepayUi,
    flashLiquidityUi: d.flashLiquidityUi,
    hasSufficientFlashLiquidity: d.hasSufficientFlashLiquidity,
  }));

  if (pos.activeDebts.length === 0) {
    return baseResult({
      checked: true,
      supported: true,
      mode: 'no_debt',
      flashLoanPremiumBps: pos.flashLoanPremiumBps,
      collaterals: pos.collaterals.map((c) => ({
        asset: c.asset,
        symbol: c.symbol,
        decimals: c.decimals,
        aTokenAddress: c.aTokenAddress,
        balanceRaw: c.aTokenBalanceRaw.toString(),
        balanceUi: c.aTokenBalanceUi,
        willSwap: false,
        estimatedRemainingUi: c.aTokenBalanceUi,
      })),
      activeDebts: [],
      notes: ['No active debt on this market — standard 1-click withdrawal is already unlocked.'],
    });
  }

  if (lendingFamily === 'aave_v3' && pos.canRepayAllFromWallet) {
    const repayTxs = buildAaveRepayPreSteps({
      chain: params.chain,
      poolAddress: params.poolAddress,
      protocolName,
      userAddress: params.userAddress,
      activeDebts: pos.activeDebts,
    });
    return baseResult({
      checked: true,
      supported: true,
      mode: 'wallet_repay',
      previewOnly: false,
      flashLoanPremiumBps: 0,
      collaterals: pos.collaterals.map((c) => ({
        asset: c.asset,
        symbol: c.symbol,
        decimals: c.decimals,
        aTokenAddress: c.aTokenAddress,
        balanceRaw: c.aTokenBalanceRaw.toString(),
        balanceUi: c.aTokenBalanceUi,
        willSwap: false,
        estimatedRemainingUi: c.aTokenBalanceUi,
      })),
      activeDebts: formattedDebts,
      transactions: repayTxs,
      notes: [
        'Wallet already holds enough debt tokens to repay directly with 0% flash-loan premium.',
      ],
    });
  }

  const illiquidDebt = pos.activeDebts.find((d) => !d.hasSufficientFlashLiquidity);
  if (illiquidDebt) {
    return baseResult({
      checked: true,
      supported: false,
      mode: 'insufficient_liquidity',
      flashLoanPremiumBps: pos.flashLoanPremiumBps,
      activeDebts: formattedDebts,
      reason: `No flash-loan source on ${cfg.name} currently holds ${illiquidDebt.debtUi} ${illiquidDebt.symbol} liquid.`,
    });
  }

  const quoter = params.swapQuoterFn ?? quoteFlashUnwindSwap;
  const quoteExecutor =
    contractDeployed && flashUnwindContract ? flashUnwindContract : params.userAddress;
  const isSingleDebt = pos.activeDebts.length === 1;
  const primaryDebt = pos.activeDebts[0];

  // Choose flash provider: prefer 0.00% FREE Morpho Blue / Balancer V2 whenever liquid!
  const useZeroFeeProvider = isSingleDebt && Boolean(primaryDebt.zeroFeeFlashProvider);
  const flashProviderKind: FlashProviderKindValue =
    useZeroFeeProvider && primaryDebt.zeroFeeFlashProvider?.kind === 'morpho_blue'
      ? FLASH_PROVIDER_KIND.MORPHO_BLUE
      : useZeroFeeProvider && primaryDebt.zeroFeeFlashProvider?.kind === 'balancer_v2'
      ? FLASH_PROVIDER_KIND.BALANCER_V2
      : FLASH_PROVIDER_KIND.AAVE_V3;
  const flashProviderAddress =
    useZeroFeeProvider && primaryDebt.zeroFeeFlashProvider
      ? primaryDebt.zeroFeeFlashProvider.address
      : params.poolAddress;
  const flashProviderName =
    flashProviderKind === FLASH_PROVIDER_KIND.MORPHO_BLUE
      ? 'Morpho Blue (0.00% free flash loan)'
      : flashProviderKind === FLASH_PROVIDER_KIND.BALANCER_V2
      ? 'Balancer V2 Vault (0.00% free flash loan)'
      : `${protocolName} (flashLoanSimple)`;
  const effectivePremiumBps =
    flashProviderKind === FLASH_PROVIDER_KIND.AAVE_V3 ? pos.flashLoanPremiumBps : 0;

  const orderedCollaterals = [...pos.collaterals].sort((a, b) => {
    const aMatchesDebt = a.asset.toLowerCase() === primaryDebt.asset.toLowerCase() ? 1 : 0;
    const bMatchesDebt = b.asset.toLowerCase() === primaryDebt.asset.toLowerCase() ? 1 : 0;
    if (aMatchesDebt !== bMatchesDebt) return bMatchesDebt - aMatchesDebt;
    return b.aTokenBalanceUi - a.aTokenBalanceUi;
  });

  const swapQuotes: FlashSwapQuote[] = [];
  const swappedAssetSet = new Set<string>();
  const debtCoverageByAsset = new Map<string, bigint>();

  for (const col of orderedCollaterals) {
    const key = col.asset.toLowerCase();
    const matchingDebt = pos.activeDebts.find((d) => d.asset.toLowerCase() === key);
    if (matchingDebt) {
      debtCoverageByAsset.set(key, (debtCoverageByAsset.get(key) ?? 0n) + col.aTokenBalanceRaw);
    }
  }

  const nonDebtCollaterals = orderedCollaterals.filter(
    (c) => !pos.activeDebts.some((d) => d.asset.toLowerCase() === c.asset.toLowerCase())
  );

  if (params.swapAllCollaterals && pos.activeDebts.length === 1 && nonDebtCollaterals.length > 1) {
    const debt = pos.activeDebts[0];
    const debtKey = debt.asset.toLowerCase();
    const concurrency = 3;
    const quotedPairs: Array<{ col: FlashUnwindCollateralItem; quote: FlashSwapQuote | null }> = [];
    for (let idx = 0; idx < nonDebtCollaterals.length; idx += concurrency) {
      const batch = nonDebtCollaterals.slice(idx, idx + concurrency);
      const res = await Promise.all(
        batch.map(async (col) => ({
          col,
          quote: await quoter({
            chain: params.chain,
            tokenIn: col.asset,
            tokenInSymbol: col.symbol,
            tokenInDecimals: col.decimals,
            tokenOut: debt.asset,
            tokenOutSymbol: debt.symbol,
            tokenOutDecimals: debt.decimals,
            amountInRaw: col.aTokenBalanceRaw,
            executorAddress: quoteExecutor,
            slippageBps,
          }),
        }))
      );
      quotedPairs.push(...res);
    }
    for (const { col, quote } of quotedPairs) {
      if (!quote) continue;
      swapQuotes.push(quote);
      swappedAssetSet.add(col.asset.toLowerCase());
      debtCoverageByAsset.set(debtKey, (debtCoverageByAsset.get(debtKey) ?? 0n) + quote.minAmountOutRaw);
    }
  } else {
    for (const debt of pos.activeDebts) {
      const debtKey = debt.asset.toLowerCase();
      for (const col of nonDebtCollaterals) {
        const colKey = col.asset.toLowerCase();
        if (swappedAssetSet.has(colKey)) continue;

        const currentCovered = debtCoverageByAsset.get(debtKey) ?? 0n;
        const needMore = currentCovered < debt.totalFlashRepayRaw;
        if (!needMore && !params.swapAllCollaterals) continue;

        const q = await quoter({
          chain: params.chain,
          tokenIn: col.asset,
          tokenInSymbol: col.symbol,
          tokenInDecimals: col.decimals,
          tokenOut: debt.asset,
          tokenOutSymbol: debt.symbol,
          tokenOutDecimals: debt.decimals,
          amountInRaw: col.aTokenBalanceRaw,
          executorAddress: quoteExecutor,
          slippageBps,
        });

        if (!q) continue;

        swapQuotes.push(q);
        swappedAssetSet.add(colKey);
        debtCoverageByAsset.set(debtKey, currentCovered + q.minAmountOutRaw);
      }
    }
  }

  const uncoveredDebt = pos.activeDebts.find(
    (d) => (debtCoverageByAsset.get(d.asset.toLowerCase()) ?? 0n) < d.totalFlashRepayRaw
  );
  if (uncoveredDebt) {
    const coveredRaw = debtCoverageByAsset.get(uncoveredDebt.asset.toLowerCase()) ?? 0n;
    const coveredUi = Number(formatUnits(coveredRaw, uncoveredDebt.decimals).toFixed(4));
    const mode =
      swapQuotes.length === 0 && nonDebtCollaterals.length > 0
        ? 'swap_quote_unavailable'
        : 'unprofitable';
    return baseResult({
      checked: true,
      supported: false,
      mode,
      flashProviderName,
      flashProviderAddress,
      flashLoanPremiumBps: effectivePremiumBps,
      collaterals: orderedCollaterals.map((c) => ({
        asset: c.asset,
        symbol: c.symbol,
        decimals: c.decimals,
        aTokenAddress: c.aTokenAddress,
        balanceRaw: c.aTokenBalanceRaw.toString(),
        balanceUi: c.aTokenBalanceUi,
        willSwap: swappedAssetSet.has(c.asset.toLowerCase()),
        estimatedRemainingUi: swappedAssetSet.has(c.asset.toLowerCase()) ? 0 : c.aTokenBalanceUi,
      })),
      activeDebts: formattedDebts,
      swaps: swapQuotes.map((s) => ({
        provider: s.provider,
        router: s.router,
        tokenIn: s.tokenIn,
        tokenInSymbol: s.tokenInSymbol,
        tokenOut: s.tokenOut,
        tokenOutSymbol: s.tokenOutSymbol,
        amountInRaw: s.amountInRaw.toString(),
        amountInUi: s.amountInUi,
        expectedOutRaw: s.expectedOutRaw.toString(),
        expectedOutUi: s.expectedOutUi,
        minAmountOutRaw: s.minAmountOutRaw.toString(),
        minAmountOutUi: s.minAmountOutUi,
      })),
      reason:
        mode === 'swap_quote_unavailable'
          ? `Could not fetch a live DEX quote to swap collateral into ${uncoveredDebt.symbol} on ${cfg.name}.`
          : `Quoted collateral output after ${effectivePremiumBps / 100}% flash fee & ${slippageBps / 100}% slippage (${coveredUi} ${uncoveredDebt.symbol}) is below the ${uncoveredDebt.totalFlashRepayUi} ${uncoveredDebt.symbol} required to repay debt.`,
    });
  }

  const expectedDebtTotals = new Map<string, bigint>();
  for (const col of orderedCollaterals) {
    const key = col.asset.toLowerCase();
    if (pos.activeDebts.some((d) => d.asset.toLowerCase() === key)) {
      expectedDebtTotals.set(key, (expectedDebtTotals.get(key) ?? 0n) + col.aTokenBalanceRaw);
    }
  }
  for (const q of swapQuotes) {
    const key = q.tokenOut.toLowerCase();
    expectedDebtTotals.set(key, (expectedDebtTotals.get(key) ?? 0n) + q.expectedOutRaw);
  }

  const estimatedNetSurplus: Array<{ asset: string; symbol: string; amountUi: number }> = [];
  for (const debt of pos.activeDebts) {
    const expTotal = expectedDebtTotals.get(debt.asset.toLowerCase()) ?? 0n;
    const surplusRaw = expTotal > debt.totalFlashRepayRaw ? expTotal - debt.totalFlashRepayRaw : 0n;
    if (surplusRaw > 0n) {
      estimatedNetSurplus.push({
        asset: debt.asset,
        symbol: debt.symbol,
        amountUi: Number(formatUnits(surplusRaw, debt.decimals).toFixed(6)),
      });
    }
  }
  for (const col of orderedCollaterals) {
    const isDebtAsset = pos.activeDebts.some(
      (d) => d.asset.toLowerCase() === col.asset.toLowerCase()
    );
    if (!isDebtAsset && !swappedAssetSet.has(col.asset.toLowerCase())) {
      estimatedNetSurplus.push({
        asset: col.asset,
        symbol: col.symbol,
        amountUi: col.aTokenBalanceUi,
      });
    }
  }

  const transactions: AaveRepayStepTx[] = [];
  const deadlineSec = BigInt((params.nowUnixSec ?? Math.floor(Date.now() / 1000)) + 900);

  const collateralParams: FlashCollateralPullParam[] = orderedCollaterals.map((c) => {
    const isSwapped = swappedAssetSet.has(c.asset.toLowerCase());
    const isDebtAsset = pos.activeDebts.some((d) => d.asset.toLowerCase() === c.asset.toLowerCase());
    return {
      // Compound V2 pulls the cToken address; Aave/Comet/Morpho pull by underlying asset address
      asset: lendingFamily === 'compound_v2' ? c.aTokenAddress : c.asset,
      aTokenAmount: MAX_UINT256,
      minRemainingOut: isSwapped || isDebtAsset ? 0n : (c.aTokenBalanceRaw * 9950n) / 10000n,
    };
  });

  const swapParams: FlashSwapStepParam[] = swapQuotes.map((s) => ({
    router: s.router,
    tokenIn: s.tokenIn,
    tokenOut: s.tokenOut,
    amountIn: s.amountInRaw,
    minAmountOut: s.minAmountOutRaw,
    callData: s.callData,
  }));

  const lendingKindVal: LendingProtocolKindValue = familyToLendingKind(lendingFamily);

  const protocolDataHex =
    lendingFamily === 'compound_v2' ? `0x${padAddress(primaryDebt.variableDebtToken)}` : '0x';

  const computeGuaranteedDebtSurplus = (debt: FlashUnwindDebtItem): bigint => {
    const minCoveredRaw = debtCoverageByAsset.get(debt.asset.toLowerCase()) ?? 0n;
    if (minCoveredRaw <= debt.totalFlashRepayRaw) return 0n;
    const rawSurplus = minCoveredRaw - debt.totalFlashRepayRaw;
    // 98.5% of guaranteed min surplus absorbs 1-2 blocks of interest accrual while enforcing a non-zero on-chain floor
    return (rawSurplus * 9850n) / 10000n;
  };
  const primaryGuaranteedSurplusRaw = computeGuaranteedDebtSurplus(primaryDebt);

  if (contractDeployed && flashUnwindContract) {
    for (const col of orderedCollaterals) {
      if (col.aTokenAllowanceRaw < col.aTokenBalanceRaw) {
        const exactBufferedApproval = computeBufferedATokenApproval(col.aTokenBalanceRaw);
        transactions.push({
          stepId: `approve_atoken_${col.symbol.toLowerCase()}`,
          label: `Approve ${col.symbol} receipt token for Flash Unwind`,
          description: `Allows TurgaliumFlashUnwind (${flashUnwindContract.slice(0, 10)}...) to withdraw your ${col.aTokenBalanceUi} ${col.symbol} collateral atomically right after clearing debt (exact +0.5% buffered allowance).`,
          chain: params.chain,
          chainId: cfg.chainId,
          chainName: cfg.name,
          explorerUrl: cfg.explorerUrl,
          from: params.userAddress,
          to: col.aTokenAddress,
          data: encodeErc20ApproveCalldata(flashUnwindContract, exactBufferedApproval),
          value: '0x0',
        });
      }
    }

    const callData = isSingleDebt
      ? encodeFlashUnwindUniversalCalldata({
          flashProviderKind,
          flashProvider: flashProviderAddress,
          lendingKind: lendingKindVal,
          lendingMarket: params.poolAddress,
          debtAsset: primaryDebt.asset,
          debtAmount: MAX_UINT256,
          interestRateMode: 2n,
          protocolData: protocolDataHex,
          collaterals: collateralParams,
          swaps: swapParams,
          recipient,
          minDebtSurplus: primaryGuaranteedSurplusRaw,
          deadline: deadlineSec,
        })
      : encodeFlashUnwindMultiCalldata({
          pool: params.poolAddress,
          debtAssets: pos.activeDebts.map((d) => d.asset),
          debtAmounts: pos.activeDebts.map(() => MAX_UINT256),
          interestRateModes: pos.activeDebts.map(() => 2n),
          collaterals: collateralParams,
          swaps: swapParams,
          recipient,
          minDebtSurpluses: pos.activeDebts.map(computeGuaranteedDebtSurplus),
          deadline: deadlineSec,
        });

    const debtDesc = pos.activeDebts.map((d) => `${d.debtUi} ${d.symbol}`).join(' + ');
    const netDesc = estimatedNetSurplus.map((s) => `${s.amountUi} ${s.symbol}`).join(' + ');

    transactions.push({
      stepId: isSingleDebt ? 'aave_flash_unwind_universal' : 'aave_flash_unwind_multi',
      label: `Flash-Unwind ${protocolName} (${debtDesc} debt -> ${netDesc || 'net equity'})`,
      description: `Atomic 1-tx flash unwind via ${flashProviderName} on ${cfg.name} (0% Turgalium fee, ${(effectivePremiumBps / 100).toFixed(2)}% flash fee): clears 100% debt with $0 upfront capital and returns ${netDesc || 'net equity'} to ${recipient.slice(0, 10)}...`,
      chain: params.chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      explorerUrl: cfg.explorerUrl,
      from: params.userAddress,
      to: flashUnwindContract,
      data: callData,
      value: '0x0',
    });
  }

  // Unified Gas Check + $0-Gas Sponsored Flash Unwind metadata in parallel (independent RPC reads)
  const estimatedGasUsd = params.chain === 'ethereum' ? 4.5 : 0.35;
  const expectedPrimaryDebtSurplusRaw = (() => {
    const expTotal = expectedDebtTotals.get(primaryDebt.asset.toLowerCase()) ?? 0n;
    return expTotal > primaryDebt.totalFlashRepayRaw ? expTotal - primaryDebt.totalFlashRepayRaw : 0n;
  })();

  const [nativeGasStatus, sponsoredUnwind] = await Promise.all([
    (async (): Promise<ChainNativeGasStatus | undefined> => {
      try {
        const balances = await fetchChainNativeBalancesWei({
          chains: [params.chain],
          userAddress: params.userAddress,
          rpcCallFn: params.rpcCallFn,
        });
        return evaluateChainNativeGasStatus({
          chain: params.chain,
          nativeBalanceWei: balances[params.chain],
          requiredMsgValueWei: 0n,
          estimatedGasUsd,
        });
      } catch {
        // Non-blocking: UI falls back gracefully when RPC gas probe fails
        return undefined;
      }
    })(),
    isSingleDebt && contractDeployed && flashUnwindContract
      ? buildSponsoredFlashUnwindMeta({
          chain: params.chain,
          chainId: cfg.chainId,
          flashUnwindContract,
          userAddress: params.userAddress,
          recipient,
          lendingFamily,
          flashProviderKind,
          flashProviderAddress,
          lendingKind: lendingKindVal,
          lendingMarket: params.poolAddress,
          debtAsset: primaryDebt.asset,
          debtSymbol: primaryDebt.symbol,
          debtDecimals: primaryDebt.decimals,
          expectedDebtSurplusRaw: expectedPrimaryDebtSurplusRaw,
          guaranteedDebtSurplusRaw: primaryGuaranteedSurplusRaw,
          protocolDataHex,
          collaterals: orderedCollaterals,
          collateralParams,
          swapParams,
          deadlineSec,
          estimatedGasUsd,
          rpcCallFn: params.rpcCallFn,
        })
      : Promise.resolve(undefined),
  ]);

  const notes: string[] = [
    `0% Turgalium protocol fee · Flash lender: ${flashProviderName} (${(effectivePremiumBps / 100).toFixed(2)}% / ${effectivePremiumBps} bps).`,
  ];
  if (swapQuotes.length > 0) {
    notes.push(
      `DEX route: ${swapQuotes
        .map(
          (q) =>
            `${q.amountInUi} ${q.tokenInSymbol} -> ${q.expectedOutUi} ${q.tokenOutSymbol} via ${q.provider}`
        )
        .join('; ')}.`
    );
  }
  if (nativeGasStatus && !nativeGasStatus.hasEnoughGas) {
    notes.push(
      sponsoredUnwind?.available
        ? `${cfg.name} has low native gas (${nativeGasStatus.nativeBalanceUi} ${nativeGasStatus.nativeSymbol}) — $0-gas Sponsored Flash Unwind or 1-click Relay Gas Refuel ready.`
        : `${cfg.name} has low native gas (${nativeGasStatus.nativeBalanceUi} ${nativeGasStatus.nativeSymbol}) — 1-click Relay Cross-Chain Gas Refuel ready before signing.`
    );
  }
  if (!contractDeployed) {
    const deployHint = deploymentStatus.deployCommand
      ? `run \`${deploymentStatus.deployCommand}\``
      : `deploy TurgaliumFlashUnwind on ${cfg.name} (contracts/script/DeployTurgaliumFlashUnwind.s.sol)`;
    const extraNote = deploymentStatus.deployNote ? ` ${deploymentStatus.deployNote}` : '';
    notes.push(
      `Preview quote ready: ${deployHint} (est. ~${deploymentStatus.estimatedGas.toLocaleString('en-US')} gas) or set TURGALIUM_FLASH_UNWIND_${params.chain.toUpperCase()} to emit live signable calldata.${extraNote}`
    );
  }

  return baseResult({
    checked: true,
    supported: true,
    mode: isSingleDebt ? 'flash_universal' : 'flash_multi',
    flashProviderName,
    flashProviderAddress,
    flashLoanPremiumBps: effectivePremiumBps,
    collaterals: orderedCollaterals.map((c) => ({
      asset: c.asset,
      symbol: c.symbol,
      decimals: c.decimals,
      aTokenAddress: c.aTokenAddress,
      balanceRaw: c.aTokenBalanceRaw.toString(),
      balanceUi: c.aTokenBalanceUi,
      willSwap: swappedAssetSet.has(c.asset.toLowerCase()),
      estimatedRemainingUi: swappedAssetSet.has(c.asset.toLowerCase()) ? 0 : c.aTokenBalanceUi,
    })),
    activeDebts: formattedDebts,
    swaps: swapQuotes.map((s) => ({
      provider: s.provider,
      router: s.router,
      tokenIn: s.tokenIn,
      tokenInSymbol: s.tokenInSymbol,
      tokenOut: s.tokenOut,
      tokenOutSymbol: s.tokenOutSymbol,
      amountInRaw: s.amountInRaw.toString(),
      amountInUi: s.amountInUi,
      expectedOutRaw: s.expectedOutRaw.toString(),
      expectedOutUi: s.expectedOutUi,
      minAmountOutRaw: s.minAmountOutRaw.toString(),
      minAmountOutUi: s.minAmountOutUi,
    })),
    estimatedNetSurplus,
    ...(nativeGasStatus ? { nativeGasStatus } : {}),
    ...(sponsoredUnwind ? { sponsoredUnwind } : {}),
    transactions,
    notes,
  });
}

// ---------------------------------------------------------------------------
// $0-Gas Sponsored Flash Unwind Helpers, Intent Store & Relayer Submission
// ---------------------------------------------------------------------------

const MAX_SPONSORED_GAS_USD = 25;
const MAX_ISSUED_SPONSORED_UNWIND_INTENTS = 2000;
const MAX_CONSUMED_SPONSORED_UNWIND_DIGESTS = 10_000;

const STABLECOIN_SYMBOLS = new Set([
  'USDC',
  'USDC.E',
  'USDBC',
  'USDT',
  'USDT0',
  'DAI',
  'USDS',
  'USDE',
  'FRAX',
  'LUSD',
  'PYUSD',
  'CRVUSD',
  'GHO',
  'AUSD',
  'EUSD',
]);

const FALLBACK_PRICES_LOWER = new Map<string, number>(
  Object.entries(FALLBACK_PRICES).map(([k, v]) => [k.toLowerCase(), v])
);

const LLAMA_CHAIN_PREFIX: Partial<Record<EvmChainId, string>> = {
  avalanche: 'avax',
  bnb: 'bsc',
};

function computeBufferedATokenApproval(balanceRaw: bigint): bigint {
  if (balanceRaw <= 0n) return 0n;
  // Exact +0.5% buffer (+10 wei) covers aToken rebasing accrual between approval and execution without unlimited MAX_UINT256 exposure
  return (balanceRaw * 10050n) / 10000n + 10n;
}

function resolveDebtTokenPriceUsd(chain: EvmChainId, debtAsset: string, debtSymbol: string): number {
  const addrLower = debtAsset.toLowerCase();
  const prefix = LLAMA_CHAIN_PREFIX[chain] ?? chain;
  const byAddr =
    FALLBACK_PRICES_LOWER.get(`${prefix}:${addrLower}`) ??
    FALLBACK_PRICES_LOWER.get(`${chain}:${addrLower}`);
  if (byAddr && Number.isFinite(byAddr) && byAddr > 0) return byAddr;

  const sym = debtSymbol.trim().toUpperCase();
  if (STABLECOIN_SYMBOLS.has(sym)) return 1.0;
  if (sym === 'WETH' || sym === 'ETH') return FALLBACK_PRICES['coingecko:ethereum'] ?? 1680;
  if (sym === 'WSTETH' || sym === 'STETH') return FALLBACK_PRICES['coingecko:wrapped-steth'] ?? 1985;
  if (sym === 'WBTC' || sym === 'CBBTC' || sym === 'BTCB') {
    return FALLBACK_PRICES['coingecko:wrapped-bitcoin'] ?? 68500;
  }

  const cfg = EVM_CHAINS[chain];
  if (cfg) {
    const nativeSym = cfg.nativeSymbol.toUpperCase();
    if (sym === nativeSym || sym === `W${nativeSym}`) {
      const nativePrice = FALLBACK_PRICES[cfg.nativeLlamaId];
      if (nativePrice && Number.isFinite(nativePrice) && nativePrice > 0) return nativePrice;
    }
  }
  return 1.0;
}

function usdToTokenRaw(usd: number, tokenPriceUsd: number, decimals: number): bigint {
  if (!Number.isFinite(usd) || usd <= 0 || !Number.isFinite(tokenPriceUsd) || tokenPriceUsd <= 0) {
    return 0n;
  }
  const scaled1e6 = BigInt(Math.max(1, Math.ceil((usd / tokenPriceUsd) * 1_000_000)));
  if (decimals >= 6) {
    return scaled1e6 * 10n ** BigInt(decimals - 6);
  }
  const denom = 10n ** BigInt(6 - decimals);
  return (scaled1e6 + denom - 1n) / denom;
}

interface TrackedSponsoredFlashUnwindIntent {
  digest: string;
  chain: EvmChainId;
  chainId: number;
  verifyingContract: string;
  userAddress: string;
  recipient: string;
  lendingFamily: FlashUnwindProtocolFamily;
  lendingKind: LendingProtocolKindValue;
  lendingMarket: string;
  flashProviderKind: FlashProviderKindValue;
  flashProvider: string;
  paramsHash: string;
  maxGasReimbursementRaw: string;
  serverGasReimbursementRaw: string;
  nonce: string;
  deadline: number;
  consumed: boolean;
  createdAt: number;
  txHash?: string;
}

interface ConsumedSponsoredUnwindRecord {
  digest: string;
  chain: EvmChainId;
  consumedAt: number;
  deadline: number;
  txHash?: string;
}

interface PersistedSponsoredUnwindState {
  intents: TrackedSponsoredFlashUnwindIntent[];
  consumedDigests: ConsumedSponsoredUnwindRecord[];
}

const issuedSponsoredUnwindIntents = new Map<string, TrackedSponsoredFlashUnwindIntent>();
const consumedSponsoredUnwindDigests = new Map<string, ConsumedSponsoredUnwindRecord>();
const broadcastingSponsoredUnwindDigests = new Set<string>();

function hydrateSponsoredUnwindIntents(store: TurgaliumStateStore): void {
  const saved = store.load<PersistedSponsoredUnwindState>('sponsored_flash_unwind_intents', {
    intents: [],
    consumedDigests: [],
  });
  issuedSponsoredUnwindIntents.clear();
  consumedSponsoredUnwindDigests.clear();
  if (saved && Array.isArray(saved.intents)) {
    for (const item of saved.intents) {
      if (item && typeof item.digest === 'string') {
        issuedSponsoredUnwindIntents.set(item.digest.toLowerCase(), item);
      }
    }
  }
  if (saved && Array.isArray(saved.consumedDigests)) {
    for (const rec of saved.consumedDigests) {
      if (rec && typeof rec.digest === 'string') {
        consumedSponsoredUnwindDigests.set(rec.digest.toLowerCase(), rec);
      }
    }
  }
}

function persistSponsoredUnwindIntents(): void {
  const store = getActiveIntentStateStore();
  if (!store) return;
  store.save<PersistedSponsoredUnwindState>('sponsored_flash_unwind_intents', {
    intents: Array.from(issuedSponsoredUnwindIntents.values()),
    consumedDigests: Array.from(consumedSponsoredUnwindDigests.values()),
  });
}

registerIntentStoreListener((store) => {
  if (store) {
    hydrateSponsoredUnwindIntents(store);
  }
});

function recordIssuedSponsoredUnwindIntent(intent: TrackedSponsoredFlashUnwindIntent): void {
  const key = intent.digest.toLowerCase();
  if (issuedSponsoredUnwindIntents.size >= MAX_ISSUED_SPONSORED_UNWIND_INTENTS) {
    const oldestKey = issuedSponsoredUnwindIntents.keys().next().value;
    if (oldestKey) issuedSponsoredUnwindIntents.delete(oldestKey);
  }
  issuedSponsoredUnwindIntents.set(key, intent);
  persistSponsoredUnwindIntents();
}

function markSponsoredUnwindDigestConsumed(rec: ConsumedSponsoredUnwindRecord): void {
  const key = rec.digest.toLowerCase();
  if (consumedSponsoredUnwindDigests.size >= MAX_CONSUMED_SPONSORED_UNWIND_DIGESTS) {
    const oldestKey = consumedSponsoredUnwindDigests.keys().next().value;
    if (oldestKey) consumedSponsoredUnwindDigests.delete(oldestKey);
  }
  consumedSponsoredUnwindDigests.set(key, rec);
  const tracked = issuedSponsoredUnwindIntents.get(key);
  if (tracked) {
    tracked.consumed = true;
    if (rec.txHash) tracked.txHash = rec.txHash;
  }
  persistSponsoredUnwindIntents();
}

export function clearSponsoredFlashUnwindIntentsForTest(): void {
  issuedSponsoredUnwindIntents.clear();
  consumedSponsoredUnwindDigests.clear();
  broadcastingSponsoredUnwindDigests.clear();
}

export function getFlashUnwindRelayerConfig(): {
  configured: boolean;
  privateKey: string | null;
  relayerAddress: string | null;
} {
  const raw =
    process.env.TURGALIUM_RELAYER_PRIVATE_KEY?.trim() ||
    process.env.TURGALIUM_SPONSOR_PRIVATE_KEY?.trim() ||
    '';
  if (!raw) {
    return { configured: false, privateKey: null, relayerAddress: null };
  }
  try {
    const relayerAddress = deriveEvmAddressFromPrivateKey(raw);
    return { configured: true, privateKey: raw, relayerAddress };
  } catch {
    return { configured: false, privateKey: null, relayerAddress: null };
  }
}

export function splitEcdsaSignature(sigHex: string): { v: number; r: string; s: string } {
  return splitAndValidateEcdsaSignature(sigHex, { normalizeLegacyV: true });
}

export function recoverSignerFromDigest(
  digestHex: string,
  sig: { v: number; r: string; s: string }
): string {
  const cleanDigest = digestHex.trim().toLowerCase();
  const normalizedDigest = cleanDigest.startsWith('0x') ? cleanDigest : `0x${cleanDigest}`;
  if (!/^0x[0-9a-f]{64}$/.test(normalizedDigest)) {
    throw new Error('Digest must be a 32-byte hex string.');
  }
  if (!Number.isInteger(sig.v) || (sig.v !== 27 && sig.v !== 28)) {
    throw new Error('Invalid ECDSA v.');
  }
  const rHex = String(sig.r).trim().replace(/^0x/i, '').toLowerCase();
  const sHex = String(sig.s).trim().replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(rHex) || !/^[0-9a-f]{64}$/.test(sHex)) {
    throw new Error('Invalid ECDSA signature scalar.');
  }
  const sigHex = `0x${rHex}${sHex}${sig.v.toString(16).padStart(2, '0')}`;
  return recoverEip712Signer(normalizedDigest, sigHex);
}

async function buildSponsoredFlashUnwindMeta(params: {
  chain: EvmChainId;
  chainId: number;
  flashUnwindContract: string;
  userAddress: string;
  recipient: string;
  lendingFamily: FlashUnwindProtocolFamily;
  flashProviderKind: FlashProviderKindValue;
  flashProviderAddress: string;
  lendingKind: LendingProtocolKindValue;
  lendingMarket: string;
  debtAsset: string;
  debtSymbol: string;
  debtDecimals: number;
  expectedDebtSurplusRaw: bigint;
  guaranteedDebtSurplusRaw: bigint;
  protocolDataHex: string;
  collaterals: FlashUnwindCollateralItem[];
  collateralParams: FlashCollateralPullParam[];
  swapParams: FlashSwapStepParam[];
  deadlineSec: bigint;
  estimatedGasUsd: number;
  rpcCallFn?: typeof evmJsonRpcCall;
}): Promise<SponsoredFlashUnwindPlan> {
  const cfg = EVM_CHAINS[params.chain];
  const rpcFn = params.rpcCallFn ?? evmJsonRpcCall;
  const relayerCfg = getFlashUnwindRelayerConfig();

  const unapprovedCollaterals = params.collaterals.filter(
    (c) => c.aTokenAllowanceRaw < c.aTokenBalanceRaw
  );

  // Batch contract nonces(user) + unapproved aToken EIP-2612 metadata (name, nonces, DOMAIN_SEPARATOR)
  let contractNonce = 0n;
  const permitRequests: SponsoredPermitRequest[] = [];
  let missingPermitSupport = false;

  try {
    const mcCalls: Array<{ target: string; allowFailure: boolean; callData: string }> = [
      {
        target: params.flashUnwindContract,
        allowFailure: true,
        callData: `${FLASH_UNWIND_SELECTORS.nonces}${padAddress(params.userAddress)}`,
      },
    ];
    for (const col of unapprovedCollaterals) {
      mcCalls.push(
        { target: col.aTokenAddress, allowFailure: true, callData: FLASH_UNWIND_SELECTORS.eip2612Name },
        {
          target: col.aTokenAddress,
          allowFailure: true,
          callData: `${FLASH_UNWIND_SELECTORS.nonces}${padAddress(params.userAddress)}`,
        },
        {
          target: col.aTokenAddress,
          allowFailure: true,
          callData: FLASH_UNWIND_SELECTORS.eip2612DomainSeparator,
        }
      );
    }

    const mcRes = await rpcFn<string>(
      cfg.rpcUrls,
      'eth_call',
      [{ to: cfg.multicall3, data: encodeMulticall3Aggregate3(mcCalls) }, 'latest'],
      4_500
    );
    const decoded = decodeMulticall3Aggregate3(mcRes.result ?? '0x');
    if (decoded[0]?.success && decoded[0].returnData.length >= 66) {
      contractNonce = BigInt(decoded[0].returnData.slice(0, 66));
    }

    for (let i = 0; i < unapprovedCollaterals.length; i++) {
      const col = unapprovedCollaterals[i];
      const base = 1 + i * 3;
      const nameItem = decoded[base];
      const nonceItem = decoded[base + 1];
      const domItem = decoded[base + 2];
      const onchainDomain =
        domItem?.success && domItem.returnData.length >= 66
          ? domItem.returnData.slice(0, 66).toLowerCase()
          : '';
      if (!nameItem?.success || !nonceItem?.success || !onchainDomain || /^0x0+$/.test(onchainDomain)) {
        missingPermitSupport = true;
        continue;
      }
      const tokenName = decodeAbiString(nameItem.returnData, col.symbol);
      const tokenNonce = BigInt(nonceItem.returnData.slice(0, 66));

      // Verify EIP-2612 version ('1' or '2') matches live on-chain DOMAIN_SEPARATOR
      let matchedVersion: string | null = null;
      for (const candidateVer of ['1', '2']) {
        const computed = computeEip712DomainSeparator({
          name: tokenName,
          version: candidateVer,
          chainId: params.chainId,
          verifyingContract: col.aTokenAddress,
        });
        if (computed.toLowerCase() === onchainDomain) {
          matchedVersion = candidateVer;
          break;
        }
      }
      if (!matchedVersion) {
        missingPermitSupport = true;
        continue;
      }

      const permitApprovalRaw = computeBufferedATokenApproval(col.aTokenBalanceRaw);
      permitRequests.push({
        token: col.aTokenAddress,
        symbol: col.symbol,
        tokenName,
        version: matchedVersion,
        nonce: tokenNonce.toString(),
        value: permitApprovalRaw.toString(),
        deadline: Number(params.deadlineSec),
        typedData: {
          types: {
            EIP712Domain: [
              { name: 'name', type: 'string' },
              { name: 'version', type: 'string' },
              { name: 'chainId', type: 'uint256' },
              { name: 'verifyingContract', type: 'address' },
            ],
            Permit: [
              { name: 'owner', type: 'address' },
              { name: 'spender', type: 'address' },
              { name: 'value', type: 'uint256' },
              { name: 'nonce', type: 'uint256' },
              { name: 'deadline', type: 'uint256' },
            ],
          },
          primaryType: 'Permit',
          domain: {
            name: tokenName,
            version: matchedVersion,
            chainId: params.chainId,
            verifyingContract: col.aTokenAddress,
          },
          message: {
            owner: params.userAddress,
            spender: params.flashUnwindContract,
            value: permitApprovalRaw.toString(),
            nonce: tokenNonce.toString(),
            deadline: params.deadlineSec.toString(),
          },
        },
      });
    }
  } catch {
    if (unapprovedCollaterals.length > 0) {
      missingPermitSupport = true;
    }
  }

  // Strictly gas-priced reimbursement:
  // - Relayer requires at least 1.25x estimated gas (min $0.05, hard cap $25)
  // - User signs maxGasReimbursement capped at 1.5x estimated gas (hard cap $25) AND <= 20% of expected surplus
  const debtPriceUsd = resolveDebtTokenPriceUsd(params.chain, params.debtAsset, params.debtSymbol);
  const minRelayerGasUsd = Math.min(MAX_SPONSORED_GAS_USD, Math.max(0.05, params.estimatedGasUsd * 1.25));
  const maxGasUsd = Math.min(MAX_SPONSORED_GAS_USD, Math.max(minRelayerGasUsd, params.estimatedGasUsd * 1.5));
  const minGasReimbursementRaw = usdToTokenRaw(minRelayerGasUsd, debtPriceUsd, params.debtDecimals);
  const maxGasCapRaw = usdToTokenRaw(maxGasUsd, debtPriceUsd, params.debtDecimals);
  const surplusCapRaw = params.expectedDebtSurplusRaw / 5n; // never consume > 20% of surplus
  const maxGasReimbursementRaw =
    surplusCapRaw > 0n ? (maxGasCapRaw < surplusCapRaw ? maxGasCapRaw : surplusCapRaw) : 0n;
  const serverGasReimbursementRaw =
    maxGasReimbursementRaw >= minGasReimbursementRaw && minGasReimbursementRaw > 0n
      ? minGasReimbursementRaw
      : 0n;
  const hasEnoughSurplusForGas = serverGasReimbursementRaw > 0n;
  const maxGasReimbursementUi = Number(
    formatUnits(maxGasReimbursementRaw, params.debtDecimals).toFixed(6)
  );

  // Enforce non-zero on-chain net surplus floor AFTER deducting worst-case maxGasReimbursementRaw
  const sponsoredMinDebtSurplusRaw =
    params.guaranteedDebtSurplusRaw > maxGasReimbursementRaw
      ? params.guaranteedDebtSurplusRaw - maxGasReimbursementRaw
      : 0n;

  const universalParamsObj = {
    flashProviderKind: params.flashProviderKind,
    flashProvider: params.flashProviderAddress,
    lendingKind: params.lendingKind,
    lendingMarket: params.lendingMarket,
    debtAsset: params.debtAsset,
    debtAmount: MAX_UINT256,
    interestRateMode: 2n,
    protocolData: params.protocolDataHex,
    collaterals: params.collateralParams,
    swaps: params.swapParams,
    recipient: params.recipient,
    minDebtSurplus: sponsoredMinDebtSurplusRaw,
    deadline: params.deadlineSec,
  };

  const paramsHash = hashUniversalUnwindParams(universalParamsObj);
  const { digest } = computeSponsoredFlashUnwindDigest({
    chainId: params.chainId,
    verifyingContract: params.flashUnwindContract,
    user: params.userAddress,
    recipient: params.recipient,
    paramsHash,
    maxGasReimbursement: maxGasReimbursementRaw,
    nonce: contractNonce,
    deadline: params.deadlineSec,
  });

  if (hasEnoughSurplusForGas) {
    recordIssuedSponsoredUnwindIntent({
      digest: digest.toLowerCase(),
      chain: params.chain,
      chainId: params.chainId,
      verifyingContract: params.flashUnwindContract,
      userAddress: params.userAddress,
      recipient: params.recipient,
      lendingFamily: params.lendingFamily,
      lendingKind: params.lendingKind,
      lendingMarket: params.lendingMarket,
      flashProviderKind: params.flashProviderKind,
      flashProvider: params.flashProviderAddress,
      paramsHash,
      maxGasReimbursementRaw: maxGasReimbursementRaw.toString(),
      serverGasReimbursementRaw: serverGasReimbursementRaw.toString(),
      nonce: contractNonce.toString(),
      deadline: Number(params.deadlineSec),
      consumed: false,
      createdAt: Date.now(),
    });
  }

  const typedData = {
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      SponsoredUnwindIntent: [
        { name: 'user', type: 'address' },
        { name: 'recipient', type: 'address' },
        { name: 'paramsHash', type: 'bytes32' },
        { name: 'maxGasReimbursement', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'SponsoredUnwindIntent',
    domain: {
      name: 'TurgaliumFlashUnwind',
      version: '2',
      chainId: params.chainId,
      verifyingContract: params.flashUnwindContract,
    },
    message: {
      user: params.userAddress,
      recipient: params.recipient,
      paramsHash,
      maxGasReimbursement: maxGasReimbursementRaw.toString(),
      nonce: contractNonce.toString(),
      deadline: params.deadlineSec.toString(),
    },
  };

  const serializedUniversalParams: SerializedUniversalUnwindParams = {
    flashProviderKind: params.flashProviderKind,
    flashProvider: params.flashProviderAddress,
    lendingKind: params.lendingKind,
    lendingMarket: params.lendingMarket,
    debtAsset: params.debtAsset,
    debtAmount: MAX_UINT256.toString(),
    interestRateMode: '2',
    protocolData: params.protocolDataHex,
    collaterals: params.collateralParams.map((c) => ({
      asset: c.asset,
      aTokenAmount: c.aTokenAmount.toString(),
      minRemainingOut: c.minRemainingOut.toString(),
    })),
    swaps: params.swapParams.map((s) => ({
      router: s.router,
      tokenIn: s.tokenIn,
      tokenOut: s.tokenOut,
      amountIn: s.amountIn.toString(),
      minAmountOut: s.minAmountOut.toString(),
      callData: s.callData,
    })),
    recipient: params.recipient,
    minDebtSurplus: sponsoredMinDebtSurplusRaw.toString(),
    deadline: params.deadlineSec.toString(),
  };

  const canSponsor =
    relayerCfg.configured &&
    !missingPermitSupport &&
    hasEnoughSurplusForGas &&
    (params.lendingFamily === 'aave_v3' ||
      params.lendingFamily === 'aave_v2' ||
      unapprovedCollaterals.length === 0);

  const reason = !relayerCfg.configured
    ? 'Relayer key not configured on server (use 1-click Relay Cross-Chain Gas Refuel or Direct mode).'
    : missingPermitSupport
    ? 'One or more collateral receipt tokens do not support EIP-2612 gasless permit (use 1-click Relay Gas Refuel).'
    : !hasEnoughSurplusForGas
    ? 'Debt-token surplus is insufficient to cover relayer gas reimbursement (use 1-click Relay Gas Refuel).'
    : undefined;

  return {
    available: canSponsor,
    relayerConfigured: relayerCfg.configured,
    relayerAddress: relayerCfg.relayerAddress,
    nonce: contractNonce.toString(),
    deadline: Number(params.deadlineSec),
    maxGasReimbursementRaw: maxGasReimbursementRaw.toString(),
    maxGasReimbursementUi,
    gasReimbursementSymbol: params.debtSymbol,
    estimatedGasUsd: params.estimatedGasUsd,
    paramsHash,
    eip712Digest: digest,
    typedData,
    permitRequests,
    universalParams: serializedUniversalParams,
    ...(reason ? { reason } : {}),
  };
}

export interface SubmitSponsoredFlashUnwindRequest {
  chain: EvmChainId;
  userAddress: string;
  lendingFamily: FlashUnwindProtocolFamily;
  universalParams: SerializedUniversalUnwindParams;
  permits?: Array<{
    token: string;
    value: string;
    deadline: string | number;
    signature?: string;
    v?: number;
    r?: string;
    s?: string;
  }>;
  maxGasReimbursementRaw: string;
  /** Rejected fail-closed if supplied by caller; reimbursement is strictly server-priced from the issued intent. */
  gasReimbursementRaw?: string;
  nonce: string | number;
  signature: string;
  flashUnwindContractOverride?: string | null;
  relayerPrivateKeyOverride?: string | null;
  nowUnixSec?: number;
  broadcasterFn?: typeof broadcastSignedRelayerTx;
}

export async function submitSponsoredFlashUnwind(
  req: SubmitSponsoredFlashUnwindRequest
): Promise<{
  ok: true;
  chain: EvmChainId;
  chainId: number;
  txHash: string;
  explorerTxUrl: string;
  relayerAddress: string;
  gasReimbursementRaw: string;
}> {
  const cfg = EVM_CHAINS[req.chain];
  if (!cfg) throw new Error(`Unsupported EVM chain: ${req.chain}`);
  if (!EVM_ADDR_RE.test(req.userAddress) || req.userAddress.toLowerCase() === ZERO_ADDRESS) {
    throw new Error('Valid non-zero 0x EVM userAddress is required.');
  }

  // Fail-closed: never allow callers to override gas reimbursement (including "0" to grief relayer)
  if (req.gasReimbursementRaw !== undefined) {
    throw new Error(
      'Client-supplied gasReimbursementRaw override is forbidden; gas reimbursement is strictly server-priced from the issued intent.'
    );
  }

  const contractAddr =
    req.flashUnwindContractOverride !== undefined
      ? req.flashUnwindContractOverride
      : getFlashUnwindContractAddress(req.chain);
  if (!contractAddr || !EVM_ADDR_RE.test(contractAddr) || contractAddr.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`TurgaliumFlashUnwind is not deployed/configured on ${cfg.name}.`);
  }

  const relayerPriv =
    req.relayerPrivateKeyOverride !== undefined
      ? req.relayerPrivateKeyOverride
      : getFlashUnwindRelayerConfig().privateKey;
  if (!relayerPriv) {
    throw new Error('Sponsored flash-unwind relayer is not configured on this server.');
  }
  const relayerAddress = deriveEvmAddressFromPrivateKey(relayerPriv);

  const up = req.universalParams;
  if (!up || typeof up !== 'object') {
    throw new Error('universalParams payload is required.');
  }
  const expectedLendingKind = familyToLendingKind(req.lendingFamily);
  if (up.lendingKind !== expectedLendingKind) {
    throw new Error(
      `Lending protocol kind mismatch: lendingKind=${String(up.lendingKind)} does not match lendingFamily=${req.lendingFamily} (expected ${expectedLendingKind}).`
    );
  }
  if (!isAllowedLendingMarket(req.chain, req.lendingFamily, up.lendingMarket)) {
    throw new Error(`Untrusted lending market ${up.lendingMarket} on ${cfg.name}.`);
  }
  if (!isAllowedFlashProvider(req.chain, up.flashProviderKind, up.flashProvider)) {
    throw new Error(
      `Untrusted flash provider ${up.flashProvider} (kind=${String(up.flashProviderKind)}) on ${cfg.name}.`
    );
  }
  if (!EVM_ADDR_RE.test(up.debtAsset) || up.debtAsset.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`Invalid debtAsset address: ${up.debtAsset}.`);
  }
  const protocolDataHex = up.protocolData || '0x';
  if (!/^0x([0-9a-fA-F]{2})*$/.test(protocolDataHex)) {
    throw new Error('protocolData must be valid even-length 0x hex.');
  }
  if (!Array.isArray(up.collaterals) || up.collaterals.length === 0) {
    throw new Error('At least one collateral entry is required.');
  }
  for (const c of up.collaterals) {
    if (!EVM_ADDR_RE.test(c.asset) || c.asset.toLowerCase() === ZERO_ADDRESS) {
      throw new Error(`Invalid collateral asset address: ${c.asset}.`);
    }
  }
  for (const s of up.swaps ?? []) {
    if (!isTrustedFlashSwapRouter(req.chain, s.router)) {
      throw new Error(`Untrusted swap router ${s.router} on ${cfg.name}.`);
    }
    if (
      !EVM_ADDR_RE.test(s.tokenIn) ||
      s.tokenIn.toLowerCase() === ZERO_ADDRESS ||
      !EVM_ADDR_RE.test(s.tokenOut) ||
      s.tokenOut.toLowerCase() === ZERO_ADDRESS
    ) {
      throw new Error('Swap tokenIn and tokenOut must be valid non-zero EVM addresses.');
    }
    if (typeof s.callData !== 'string' || !/^0x([0-9a-fA-F]{2}){4,}$/.test(s.callData)) {
      throw new Error('Swap callData must be valid even-length hex with at least a 4-byte selector.');
    }
  }

  const nowSec = BigInt(req.nowUnixSec ?? Math.floor(Date.now() / 1000));
  const deadline = BigInt(up.deadline);
  if (deadline <= nowSec) {
    throw new Error('Sponsored unwind intent has expired. Please re-quote.');
  }

  const maxGasReimbursement = BigInt(req.maxGasReimbursementRaw);
  if (maxGasReimbursement <= 0n) {
    throw new Error('maxGasReimbursementRaw must be strictly positive.');
  }
  const nonce = BigInt(req.nonce);
  if (nonce < 0n) {
    throw new Error('nonce must be non-negative.');
  }
  const recipient =
    up.recipient && EVM_ADDR_RE.test(up.recipient) && up.recipient.toLowerCase() !== ZERO_ADDRESS
      ? up.recipient
      : req.userAddress;

  const parsedCollaterals: FlashCollateralPullParam[] = up.collaterals.map((c) => {
    const aTokenAmount = BigInt(c.aTokenAmount);
    const minRemainingOut = BigInt(c.minRemainingOut);
    if (aTokenAmount < 0n || minRemainingOut < 0n) {
      throw new Error('Collateral amounts must be non-negative.');
    }
    return { asset: c.asset, aTokenAmount, minRemainingOut };
  });
  const parsedSwaps: FlashSwapStepParam[] = (up.swaps ?? []).map((s) => {
    const amountIn = BigInt(s.amountIn);
    const minAmountOut = BigInt(s.minAmountOut);
    if (amountIn < 0n || minAmountOut < 0n) {
      throw new Error('Swap amounts must be non-negative.');
    }
    return {
      router: s.router,
      tokenIn: s.tokenIn,
      tokenOut: s.tokenOut,
      amountIn,
      minAmountOut,
      callData: s.callData,
    };
  });
  const parsedPermits: FlashPermitApprovalParam[] = (req.permits ?? []).map((pm) => {
    if (!EVM_ADDR_RE.test(pm.token) || pm.token.toLowerCase() === ZERO_ADDRESS) {
      throw new Error(`Invalid permit token address: ${pm.token}.`);
    }
    const pmValue = BigInt(pm.value);
    const pmDeadline = BigInt(pm.deadline);
    if (pmValue < 0n) {
      throw new Error('Permit value must be non-negative.');
    }
    if (pmDeadline < nowSec) {
      throw new Error('Permit approval has expired.');
    }
    let split: { v: number; r: string; s: string };
    if (pm.signature) {
      split = splitAndValidateEcdsaSignature(pm.signature, { normalizeLegacyV: true });
    } else {
      const rawV = Number(pm.v);
      const rawR = typeof pm.r === 'string' ? pm.r.trim() : '';
      const rawS = typeof pm.s === 'string' ? pm.s.trim() : '';
      if (
        !Number.isInteger(rawV) ||
        rawV < 0 ||
        rawV > 255 ||
        !/^0x[0-9a-fA-F]{64}$/.test(rawR) ||
        !/^0x[0-9a-fA-F]{64}$/.test(rawS)
      ) {
        throw new Error('Permit must include valid 32-byte r/s hex strings and integer v.');
      }
      const composed = `0x${rawR.slice(2)}${rawS.slice(2)}${rawV.toString(16).padStart(2, '0')}`;
      split = splitAndValidateEcdsaSignature(composed, { normalizeLegacyV: true });
    }
    return {
      token: pm.token,
      value: pmValue,
      deadline: pmDeadline,
      v: split.v,
      r: split.r,
      s: split.s,
    };
  });

  const universalParamsObj = {
    flashProviderKind: up.flashProviderKind,
    flashProvider: up.flashProvider,
    lendingKind: up.lendingKind,
    lendingMarket: up.lendingMarket,
    debtAsset: up.debtAsset,
    debtAmount: BigInt(up.debtAmount),
    interestRateMode: BigInt(up.interestRateMode || '2'),
    protocolData: protocolDataHex,
    collaterals: parsedCollaterals,
    swaps: parsedSwaps,
    permits: parsedPermits,
    recipient,
    minDebtSurplus: BigInt(up.minDebtSurplus || '0'),
    deadline,
  };

  // Fail-closed cryptographic verification BEFORE spending any relayer gas
  const paramsHash = hashUniversalUnwindParams(universalParamsObj);
  const { digest } = computeSponsoredFlashUnwindDigest({
    chainId: cfg.chainId,
    verifyingContract: contractAddr,
    user: req.userAddress,
    recipient,
    paramsHash,
    maxGasReimbursement,
    nonce,
    deadline,
  });

  // 1. Verify ECDSA signature cryptographically (EIP-2 low-s enforced)
  const sig = splitEcdsaSignature(req.signature);
  const recovered = recoverSignerFromDigest(digest, sig);
  if (recovered.toLowerCase() !== req.userAddress.toLowerCase()) {
    throw new Error(
      `Invalid EIP-712 SponsoredUnwindIntent signature (recovered ${recovered}, expected ${req.userAddress}).`
    );
  }

  // 2. Enforce server-issued intent binding & replay protection (never trust arbitrary unsigned quotes)
  const digestKey = digest.toLowerCase();
  if (consumedSponsoredUnwindDigests.has(digestKey)) {
    throw new Error('Sponsored unwind intent digest has already been consumed (replay rejected).');
  }
  if (broadcastingSponsoredUnwindDigests.has(digestKey)) {
    throw new Error('Sponsored unwind intent is already in-flight.');
  }
  const tracked = issuedSponsoredUnwindIntents.get(digestKey);
  if (!tracked) {
    throw new Error(
      'Unknown or unissued sponsored unwind intent digest. Please re-quote via /api/defi/aave-flash-unwind-plan.'
    );
  }
  if (tracked.consumed) {
    throw new Error('Sponsored unwind intent has already been consumed (replay rejected).');
  }
  if (BigInt(tracked.deadline) <= nowSec) {
    throw new Error('Server-issued sponsored unwind intent has expired. Please re-quote.');
  }
  if (
    tracked.chain !== req.chain ||
    tracked.chainId !== cfg.chainId ||
    tracked.verifyingContract.toLowerCase() !== contractAddr.toLowerCase() ||
    tracked.userAddress.toLowerCase() !== req.userAddress.toLowerCase() ||
    tracked.recipient.toLowerCase() !== recipient.toLowerCase() ||
    tracked.lendingFamily !== req.lendingFamily ||
    tracked.lendingKind !== up.lendingKind ||
    tracked.lendingMarket.toLowerCase() !== up.lendingMarket.toLowerCase() ||
    tracked.flashProviderKind !== up.flashProviderKind ||
    tracked.flashProvider.toLowerCase() !== up.flashProvider.toLowerCase() ||
    tracked.paramsHash.toLowerCase() !== paramsHash.toLowerCase() ||
    tracked.maxGasReimbursementRaw !== maxGasReimbursement.toString() ||
    tracked.nonce !== nonce.toString() ||
    tracked.deadline !== Number(deadline)
  ) {
    throw new Error('Submitted sponsored unwind payload does not match server-issued intent.');
  }

  const gasReimbursement = BigInt(tracked.serverGasReimbursementRaw);
  if (gasReimbursement <= 0n || gasReimbursement > maxGasReimbursement) {
    throw new Error('Server-priced gas reimbursement is out of bounds for this intent.');
  }

  const callData = encodeFlashUnwindSponsoredCalldata({
    user: req.userAddress,
    universalParams: universalParamsObj,
    maxGasReimbursement,
    gasReimbursement,
    nonce,
    v: sig.v,
    r: sig.r,
    s: sig.s,
  });

  broadcastingSponsoredUnwindDigests.add(digestKey);
  let broadcastRes: RelayerBroadcastResult;
  try {
    const broadcaster = req.broadcasterFn ?? broadcastSignedRelayerTx;
    broadcastRes = await broadcaster({
      chain: req.chain,
      to: contractAddr,
      data: callData,
      privateKeyHex: relayerPriv,
    });
  } finally {
    broadcastingSponsoredUnwindDigests.delete(digestKey);
  }

  if (!broadcastRes.broadcasted || !broadcastRes.txHash) {
    if (broadcastRes.reasonCode === 'invalid_tx_hash') {
      markSponsoredUnwindDigestConsumed({
        digest: digestKey,
        chain: req.chain,
        consumedAt: Date.now(),
        deadline: Number(deadline),
      });
    }
    throw new Error(
      `Sponsored flash-unwind broadcast failed (${broadcastRes.reasonCode}): ${broadcastRes.diagnostic}`
    );
  }

  markSponsoredUnwindDigestConsumed({
    digest: digestKey,
    chain: req.chain,
    consumedAt: Date.now(),
    deadline: Number(deadline),
    txHash: broadcastRes.txHash,
  });

  return {
    ok: true,
    chain: req.chain,
    chainId: cfg.chainId,
    txHash: broadcastRes.txHash,
    explorerTxUrl: `${cfg.explorerUrl}/tx/${broadcastRes.txHash}`,
    relayerAddress,
    gasReimbursementRaw: gasReimbursement.toString(),
  };
}
