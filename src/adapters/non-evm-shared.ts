import crypto from 'node:crypto';
import { solanaAddressToBytes32 } from '../bridge/cctp.js';
import {
  deriveNonEvmCctpRecipientBytes32,
  evaluateNonEvmGaslessBreakEven,
  filterChainSweepableAssets,
} from '../execution/non-evm-converter.js';
import { getProtocolFeeConfig, type ProtocolFeeConfig } from '../scanner/chains.js';
import type { SolanaWalletBalance } from '../scanner/discovery.js';
import type { AnyChainId, ChainFamily, ScannedAsset } from '../scanner/types.js';
import type {
  UniversalExecutionProof,
  UniversalGaslessIntent,
  UniversalPreSignProof,
} from './interface.js';

export function sha256HexJson(payload: unknown): string {
  return '0x' + crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function unitsToUi(raw: string, decimals: number): number {
  try {
    const v = BigInt(raw);
    const d = 10n ** BigInt(decimals);
    return Number(v / d) + Number(v % d) / Number(d);
  } catch {
    return Number(raw) / 10 ** decimals;
  }
}

export function validateNonEvmSolanaRecipient(
  solanaDestination: string,
  mode: 'raw_pubkey' | 'cctp_ata' = 'raw_pubkey'
): { expectedBytes32: string; solanaRecipientValid: boolean } {
  try {
    const expectedBytes32 =
      mode === 'cctp_ata'
        ? deriveNonEvmCctpRecipientBytes32(solanaDestination)
        : solanaAddressToBytes32(solanaDestination);
    return { expectedBytes32, solanaRecipientValid: true };
  } catch {
    return { expectedBytes32: '0x' + '00'.repeat(32), solanaRecipientValid: false };
  }
}

export interface NonEvmFeeAndNetSummary {
  grossUsd: number;
  feeCfg: ProtocolFeeConfig;
  protocolFeeUsd: number;
  estimatedNetUsd: number;
  guaranteedMinNetUsd: number;
  minNetUsdcOut: string;
}

export function computeNonEvmFeeAndNet(params: {
  assets: ScannedAsset[];
  protocolFeeBps?: number;
  gasEstUsd: number;
  slippageFactor?: number;
}): NonEvmFeeAndNetSummary {
  const grossUsd = Number(params.assets.reduce((s, a) => s + a.grossUsd, 0).toFixed(2));
  const feeCfg = getProtocolFeeConfig({ feeBps: params.protocolFeeBps, grossUsd });
  const protocolFeeUsd =
    feeCfg.preservationFee?.feeUsd ?? Number(((grossUsd * feeCfg.feeBps) / 10_000).toFixed(2));
  const estimatedNetUsd = Number(Math.max(0, grossUsd - protocolFeeUsd - params.gasEstUsd).toFixed(2));
  const factor = params.slippageFactor ?? 0.98;
  const guaranteedMinNetUsd = Number((estimatedNetUsd * factor).toFixed(2));
  const minNetUsdcOut = BigInt(Math.round(estimatedNetUsd * factor * 1_000_000)).toString();
  return {
    grossUsd,
    feeCfg,
    protocolFeeUsd,
    estimatedNetUsd,
    guaranteedMinNetUsd,
    minNetUsdcOut,
  };
}

export interface BuildNonEvmGaslessIntentInput {
  family: Exclude<ChainFamily, 'evm'>;
  mode: UniversalGaslessIntent['mode'];
  chain: AnyChainId;
  chainId: number | string;
  chainName: string;
  userAddress: string;
  solanaDestination: string;
  solanaMintRecipientBytes32: string;
  outputAsset?: 'USDC' | 'SOL';
  assets: ScannedAsset[];
  protocolFeeBps?: number;
  sponsoredGasEstUsd: number;
  slippageFactor?: number;
  gasSponsorshipMechanism: string;
  feeRecipient: string | null;
  relayerConfigured: boolean;
  buildSignPayload: (ctx: {
    chainAssets: ScannedAsset[];
    grossUsd: number;
    feeCfg: ProtocolFeeConfig;
    protocolFeeUsd: number;
    estimatedNetUsd: number;
    minNetUsdcOut: string;
    deadline: number;
    nonce: string;
    breakEven: { eligible: boolean; rejectionReason?: string };
  }) => {
    signPayload: Record<string, unknown>;
    explanation: string;
    sponsorEligibleOverride?: boolean;
    sponsorRejectionReasonOverride?: string;
    feeRecipientOverride?: string | null;
  };
}

export function buildNonEvmGaslessIntentBase(
  input: BuildNonEvmGaslessIntentInput
): UniversalGaslessIntent {
  const chainAssets = filterChainSweepableAssets(input.chain, input.assets);
  const { grossUsd, feeCfg, protocolFeeUsd, estimatedNetUsd, minNetUsdcOut } = computeNonEvmFeeAndNet({
    assets: chainAssets,
    protocolFeeBps: input.protocolFeeBps,
    gasEstUsd: input.sponsoredGasEstUsd,
    slippageFactor: input.slippageFactor,
  });
  const deadline = Math.floor(Date.now() / 1000) + 1800;
  const nonce = BigInt('0x' + crypto.randomBytes(8).toString('hex')).toString();

  const breakEven = evaluateNonEvmGaslessBreakEven({
    grossUsd,
    sponsoredGasEstUsd: input.sponsoredGasEstUsd,
    protocolFeeBps: feeCfg.feeBps,
    estimatedNetUsd,
  });

  const built = input.buildSignPayload({
    chainAssets,
    grossUsd,
    feeCfg,
    protocolFeeUsd,
    estimatedNetUsd,
    minNetUsdcOut,
    deadline,
    nonce,
    breakEven,
  });

  return {
    intentId: `int_${input.family}_${crypto.randomBytes(4).toString('hex')}`,
    family: input.family,
    mode: input.mode,
    chain: input.chain,
    chainId: input.chainId,
    chainName: input.chainName,
    userAddress: input.userAddress,
    solanaDestination: input.solanaDestination,
    solanaMintRecipientBytes32: input.solanaMintRecipientBytes32,
    outputAsset: input.outputAsset ?? 'USDC',
    nonce,
    deadline,
    userGasCostUsd: 0,
    sponsoredGasEstUsd: input.sponsoredGasEstUsd,
    gasSponsorshipMechanism: input.gasSponsorshipMechanism,
    protocolFeeBps: feeCfg.feeBps,
    protocolFeePercent: feeCfg.feePercent,
    protocolFeeUsd,
    feeRecipient:
      built.feeRecipientOverride !== undefined ? built.feeRecipientOverride : input.feeRecipient,
    minNetUsdcOut,
    estimatedNetUsd,
    coveredAssets: chainAssets.map((a) => ({
      id: a.id,
      symbol: a.symbol,
      address: a.address,
      rawBalance: a.rawBalance,
      grossUsd: a.grossUsd,
    })),
    signPayload: built.signPayload,
    relayerConfigured: input.relayerConfigured,
    sponsorEligible:
      built.sponsorEligibleOverride !== undefined
        ? built.sponsorEligibleOverride
        : breakEven.eligible,
    sponsorRejectionReason:
      built.sponsorRejectionReasonOverride !== undefined
        ? built.sponsorRejectionReasonOverride
        : breakEven.rejectionReason,
    intentDigestSha256: sha256HexJson(built.signPayload),
    explanation: built.explanation,
  };
}

export interface BuildNonEvmPreSignProofInput {
  family: Exclude<ChainFamily, 'evm'>;
  chain: AnyChainId;
  chainId: number | string;
  chainName: string;
  blockNumber: number;
  userAddress: string;
  solanaDestination: string;
  expectedBytes32: string;
  mintRecipientVerified: boolean;
  hasEnoughNativeGas: boolean;
  nativeBalanceUi: number;
  nativeSymbol: string;
  nativeBalanceUsd: number;
  estimatedGasUsd: number;
  recommendedMode: UniversalPreSignProof['recommendedMode'];
  simulationEndpoint: string;
  simulatedLive: boolean;
  simulationNote: string;
  sweepable: ScannedAsset[];
  feeCfg: ProtocolFeeConfig;
  feeUsd: number;
  feeCollectionMethod: string;
  guaranteedMinNetUsd: number;
  estimatedNetUsd: number;
  outputAsset: 'USDC' | 'SOL';
  solSnap: SolanaWalletBalance | null;
  checks: UniversalPreSignProof['checks'];
  allChecksSafe: boolean;
  warnings: string[];
  digestPayload: Record<string, unknown>;
}

export function buildNonEvmPreSignProofBase(
  input: BuildNonEvmPreSignProofInput
): UniversalPreSignProof {
  return {
    proofId: `prf_${input.family}_${crypto.randomBytes(4).toString('hex')}`,
    family: input.family,
    proofDigestSha256: sha256HexJson(input.digestPayload),
    generatedAt: new Date().toISOString(),
    chain: input.chain,
    chainId: input.chainId,
    chainName: input.chainName,
    blockNumber: input.blockNumber,
    userAddress: input.userAddress,
    solanaDestination: input.solanaDestination,
    solanaMintRecipientBytes32: input.expectedBytes32,
    mintRecipientVerified: input.mintRecipientVerified,
    hasEnoughNativeGas: input.hasEnoughNativeGas,
    nativeBalanceUi: input.nativeBalanceUi,
    nativeSymbol: input.nativeSymbol,
    nativeBalanceUsd: input.nativeBalanceUsd,
    estimatedGasUsd: input.estimatedGasUsd,
    recommendedMode: input.recommendedMode,
    simulationEndpoint: input.simulationEndpoint,
    simulatedLive: input.simulatedLive,
    simulationNote: input.simulationNote,
    outflows: input.sweepable.map((a) => ({
      symbol: a.symbol,
      amount: a.uiBalance,
      usd: a.grossUsd,
      action: a.action,
    })),
    protocolFee: {
      feeBps: input.feeCfg.feeBps,
      feePercent: input.feeCfg.feePercent,
      estimatedFeeUsd: input.feeUsd,
      feeRecipientEvm: null,
      collectionMethod: input.feeCollectionMethod,
    },
    guaranteedMinNetUsd: input.guaranteedMinNetUsd,
    estimatedNetUsd: input.estimatedNetUsd,
    outputAsset: input.outputAsset,
    preSolanaSnapshot: input.solSnap
      ? {
          usdcBalance: input.solSnap.usdcBalance,
          solBalance: input.solSnap.solBalance,
          hasUsdcAta: input.solSnap.hasUsdcAta,
          slot: input.solSnap.slot,
        }
      : undefined,
    checks: input.checks,
    allChecksSafe: input.allChecksSafe,
    warnings: input.warnings,
  };
}

export function buildUnsupportedNonEvmRelayerSubmission(nextStep: string): {
  accepted: boolean;
  mode: string;
  broadcasted: boolean;
  settlementStatus: string;
  nextStep: string;
} {
  return {
    accepted: false,
    mode: 'unsupported_non_evm_relayer',
    broadcasted: false,
    settlementStatus: 'rejected_unverified',
    nextStep,
  };
}

export function computeSolanaDeltaProof(params: {
  postSol: SolanaWalletBalance | null;
  preSolanaUsdc?: number;
  preSolanaSol?: number;
  outputAsset?: 'USDC' | 'SOL';
}): {
  solanaDeltaProof: UniversalExecutionProof['solanaDeltaProof'];
  positiveSolanaDelta: boolean;
} {
  const { postSol, preSolanaUsdc, preSolanaSol, outputAsset } = params;
  const solanaDeltaProof = postSol
    ? {
        address: postSol.address,
        preUsdc: preSolanaUsdc,
        postUsdc: postSol.usdcBalance,
        deltaUsdc:
          typeof preSolanaUsdc === 'number'
            ? Number((postSol.usdcBalance - preSolanaUsdc).toFixed(4))
            : undefined,
        preSol: preSolanaSol,
        postSol: postSol.solBalance,
        deltaSol:
          typeof preSolanaSol === 'number'
            ? Number((postSol.solBalance - preSolanaSol).toFixed(6))
            : undefined,
        verifiedAtSlot: postSol.slot,
      }
    : undefined;

  const positiveSolanaDelta =
    outputAsset === 'SOL'
      ? Boolean(solanaDeltaProof?.deltaSol && solanaDeltaProof.deltaSol > 0)
      : Boolean(
          (solanaDeltaProof?.deltaUsdc && solanaDeltaProof.deltaUsdc > 0) ||
            (solanaDeltaProof?.deltaSol && solanaDeltaProof.deltaSol > 0)
        );

  return { solanaDeltaProof, positiveSolanaDelta };
}

export function buildNonEvmExecutionProofBase(params: {
  family: Exclude<ChainFamily, 'evm'>;
  chain: AnyChainId;
  chainName: string;
  txHash: string;
  explorerUrl: string;
  found: boolean;
  succeeded: boolean;
  blockOrHeight?: number;
  gasUsed?: string;
  gasCostNative?: number;
  nativeSymbol: string;
  decodedTransfers?: UniversalExecutionProof['decodedTransfers'];
  bridgeProof: UniversalExecutionProof['bridgeProof'];
  solanaDeltaProof: UniversalExecutionProof['solanaDeltaProof'];
  positiveSolanaDelta: boolean;
  summary: string;
  digestPayload: Record<string, unknown>;
}): UniversalExecutionProof {
  return {
    verified: Boolean(params.succeeded && params.positiveSolanaDelta),
    family: params.family,
    proofDigestSha256: sha256HexJson(params.digestPayload),
    verifiedAt: new Date().toISOString(),
    chain: params.chain,
    chainName: params.chainName,
    txHash: params.txHash,
    explorerUrl: params.explorerUrl,
    sourceReceipt: {
      found: params.found,
      succeeded: params.succeeded,
      blockOrHeight: params.blockOrHeight,
      gasUsed: params.gasUsed,
      gasCostNative: params.gasCostNative,
      nativeSymbol: params.nativeSymbol,
    },
    decodedTransfers: params.decodedTransfers ?? [],
    bridgeProof: params.bridgeProof,
    solanaDeltaProof: params.solanaDeltaProof,
    summary: params.summary,
  };
}
