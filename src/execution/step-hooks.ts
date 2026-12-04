import { EVM_CHAINS } from '../scanner/chains.js';
import type { AnyChainId, EvmChainId, ScannedAsset } from '../scanner/types.js';
import { decodeBase58 } from '../scanner/address.js';

function isValidSolanaPubkey(addr: string): boolean {
  const bytes = decodeBase58(addr.trim());
  return Boolean(bytes && bytes.length === 32);
}

export type StepSignatureStrategy =
  | 'erc7715_auto_sign'
  | 'eip7702_or_permit2_gasless'
  | 'eip5792_atomic_batch'
  | 'solana_sign_all'
  | 'hook_chained_sequential';

export type StepSignatureMode =
  | 'auto_sign_session'
  | 'single_offchain_sig'
  | 'single_batch_sig'
  | 'solana_sign_all'
  | 'per_tx_sig'
  | 'zero_sig_hook';

export type StepHookKind =
  | 'prewarm'
  | 'session_grant'
  | 'gas_unify'
  | 'flash_unwind'
  | 'defi_withdraw'
  | 'approve_and_bridge'
  | 'bridge_relay'
  | 'solana_claim'
  | 'solana_rent_reclaim'
  | 'solana_dust_sweep'
  | 'solana_yield_park'
  | 'monitor_sync';

export interface ActiveAutoSignSession {
  active: boolean;
  sessionId?: string;
  grantedAt?: number;
  expiresAt?: number;
  maxUsd?: number;
  lockedSolanaDestination?: string;
  chains?: string[];
  mode?: 'erc7715_wallet_permission' | 'mandate_session';
}

export interface WalletExecutionCapabilities {
  evmConnected?: boolean;
  evmWalletName?: string;
  eip5792SupportedByChain?: Record<string, boolean>;
  erc7715SupportedByChain?: Record<string, boolean>;
  erc7715ActiveSession?: ActiveAutoSignSession | null;
  eip7702DelegatedChains?: string[];
  permit2ReadyChains?: string[];
  sponsoredFlashUnwindChains?: string[];
  solanaConnected?: boolean;
  solanaWalletName?: string;
  solanaSignAllSupported?: boolean;
  preferAutoSign?: boolean;
  preferZeroSolanaClaim?: boolean;
}

export interface StepHookLifecycle {
  onBefore: string;
  onSubmitted: string;
  onConfirmed: string;
  onError: 'abort_chain_dependents' | 'continue_other_chains';
}

export interface StepHookNode {
  id: string;
  order: number;
  chain: string;
  chainId: number | null;
  chainName: string;
  family: 'evm' | 'solana' | 'non_evm';
  kind: StepHookKind;
  label: string;
  detail: string;
  dependsOn: string[];
  signatureMode: StepSignatureMode;
  requiresUserSignature: boolean;
  estimatedCalls: number;
  autoAdvance: boolean;
  prewarmNextStep: boolean;
  adaptivePollMs: number[];
  hooks: StepHookLifecycle;
}

export interface ChainStepHookSummary {
  chain: string;
  chainId: number | null;
  chainName: string;
  family: 'evm' | 'solana' | 'non_evm';
  strategy: StepSignatureStrategy;
  strategyLabel: string;
  strategyReason: string;
  upgradeHint: string | null;
  autoSignActive: boolean;
  autoSignCapable: boolean;
  legacySignatures: number;
  optimizedSignatures: number;
  signaturesEliminated: number;
  estimatedCallCount: number;
  estimatedUsd: number;
  zeroGasChain: boolean;
  adaptivePollMs: number[];
  steps: StepHookNode[];
}

export interface StepHookPlan {
  planVersion: 'turgalium-step-hooks-v1';
  generatedAt: string;
  protocolFeeBps: 0;
  solanaDestination: string | null;
  totalSteps: number;
  totalChains: number;
  legacySignatures: number;
  optimizedSignatures: number;
  signaturesEliminated: number;
  signatureReductionPct: number;
  canAutoSignAnyChain: boolean;
  autoSignActiveChains: string[];
  autoSignEligibleChains: string[];
  eip5792AtomicChains: string[];
  gaslessOneSigChains: string[];
  solanaBatchCollapsible: boolean;
  honestWalletGuidance: string;
  chains: ChainStepHookSummary[];
  steps: StepHookNode[];
}

export interface StepHookPlanInput {
  chains: Array<{
    chain: AnyChainId | 'solana';
    chainName?: string;
    family?: 'evm' | 'solana' | 'non_evm';
    assets?: Array<
      Partial<Pick<ScannedAsset, 'id' | 'symbol' | 'action' | 'grossUsd' | 'protocol' | 'permit2Approved'>> & {
        usdValue?: number;
        estimatedUsd?: number;
      }
    >;
    estimatedCallCount?: number;
    estimatedUsd?: number;
    zeroGasChain?: boolean;
    hasActiveDebtFlashUnwind?: boolean;
    requiresSolanaClaim?: boolean;
  }>;
  solanaActions?: Array<{
    kind: 'solana_rent_reclaim' | 'solana_dust_sweep' | 'solana_yield_park';
    label: string;
    estimatedUsd?: number;
  }>;
  solanaDestination?: string | null;
  capabilities?: WalletExecutionCapabilities;
  nowMs?: number;
}

export interface Erc7715SessionGrantInput {
  chain: EvmChainId;
  userAddress: string;
  solanaDestination: string;
  maxUsd: number;
  expirySeconds?: number;
  allowedTargets: string[];
  sessionPublicKey?: string;
}

export interface Erc7715SessionGrantRequest {
  method: 'wallet_grantPermissions';
  chain: EvmChainId;
  chainId: number;
  chainIdHex: string;
  expiresAt: number;
  maxUsd: number;
  lockedSolanaDestination: string;
  allowedTargets: string[];
  protocolFeeBps: 0;
  params: [
    {
      chainId: string;
      expiry: number;
      signer?: { type: 'account'; data: { id: string } };
      permissions: Array<{
        type: 'contract-call';
        data: {
          address: string;
          calls: Array<{ signature: string }>;
        };
        policies: Array<{
          type: 'rate-limit' | 'value-limit';
          data: Record<string, string | number>;
        }>;
      }>;
    },
  ];
  humanSummary: string;
}

const ULTRA_FAST_CHAINS = new Set<string>([
  'arbitrum',
  'monad',
  'sonic',
  'hyperevm',
  'base',
  'optimism',
  'unichain',
  'ink',
  'worldchain',
  'blast',
  'solana',
]);

const FAST_CHAINS = new Set<string>([
  'polygon',
  'avalanche',
  'bnb',
  'linea',
  'scroll',
  'mantle',
  'zksync',
  'berachain',
  'gnosis',
]);

/**
 * Chain-block-time-aware adaptive receipt / batch-status polling schedule (milliseconds).
 * Eliminates blind 1,500-2,000ms sleeps on 250ms-1s chains while keeping RPC traffic bounded.
 */
export function getAdaptiveReceiptPollScheduleMs(chain: string): number[] {
  const key = String(chain || '').toLowerCase();
  if (ULTRA_FAST_CHAINS.has(key)) {
    return [250, 350, 500, 750, 1000, 1200];
  }
  if (FAST_CHAINS.has(key)) {
    return [400, 600, 900, 1200, 1500];
  }
  return [750, 1200, 1800, 2500];
}

function isEvmChainKey(chain: string): chain is EvmChainId {
  return Object.prototype.hasOwnProperty.call(EVM_CHAINS, chain);
}

function isSessionValidForChain(
  session: ActiveAutoSignSession | null | undefined,
  chain: string,
  solanaDestination: string | null,
  estimatedUsd: number,
  nowMs: number
): boolean {
  if (!session || !session.active) return false;
  if (typeof session.expiresAt !== 'number' || !Number.isFinite(session.expiresAt) || session.expiresAt <= nowMs) {
    return false;
  }
  const destTrim = typeof solanaDestination === 'string' ? solanaDestination.trim() : '';
  const lockedTrim = typeof session.lockedSolanaDestination === 'string' ? session.lockedSolanaDestination.trim() : '';
  if (!destTrim || !lockedTrim || lockedTrim !== destTrim) {
    return false;
  }
  if (
    typeof session.maxUsd !== 'number' ||
    !Number.isFinite(session.maxUsd) ||
    session.maxUsd <= 0 ||
    estimatedUsd > session.maxUsd
  ) {
    return false;
  }
  if (!Array.isArray(session.chains) || session.chains.length === 0 || !session.chains.includes(chain)) {
    return false;
  }
  return true;
}

function estimateLegacyCallsForAssets(
  assets: Array<Partial<Pick<ScannedAsset, 'action' | 'permit2Approved'>>> | undefined,
  explicitCallCount?: number,
  hasFlashUnwind?: boolean
): number {
  if (typeof explicitCallCount === 'number' && Number.isFinite(explicitCallCount) && explicitCallCount > 0) {
    return Math.max(1, Math.round(explicitCallCount));
  }
  if (hasFlashUnwind) return 2; // approve aToken(s) + flashUnwindUniversal
  if (!Array.isArray(assets) || assets.length === 0) return 1;
  let calls = 0;
  for (const a of assets) {
    if (a.action === 'WITHDRAW_AND_BRIDGE') {
      calls += 3; // withdraw + approve + bridge
    } else if (a.action === 'BRIDGE_DIRECT_USDC' || a.action === 'SELL_AND_BRIDGE') {
      calls += a.permit2Approved ? 1 : 2; // approve + swap/bridge
    } else {
      calls += 1;
    }
  }
  return Math.max(1, calls);
}

export function buildStepHookPlan(input: StepHookPlanInput): StepHookPlan {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const caps = input.capabilities ?? {};
  const solDest = typeof input.solanaDestination === 'string' && input.solanaDestination.trim()
    ? input.solanaDestination.trim()
    : null;

  const eip5792Map = caps.eip5792SupportedByChain ?? {};
  const erc7715Map = caps.erc7715SupportedByChain ?? {};
  const eip7702Set = new Set((caps.eip7702DelegatedChains ?? []).map((c) => c.toLowerCase()));
  const permit2Set = new Set((caps.permit2ReadyChains ?? []).map((c) => c.toLowerCase()));
  const sponsoredFlashSet = new Set((caps.sponsoredFlashUnwindChains ?? []).map((c) => c.toLowerCase()));

  const chainSummaries: ChainStepHookSummary[] = [];
  const allSteps: StepHookNode[] = [];
  const autoSignActiveChains: string[] = [];
  const autoSignEligibleChains: string[] = [];
  const eip5792AtomicChains: string[] = [];
  const gaslessOneSigChains: string[] = [];

  let orderCounter = 1;
  let totalLegacySigs = 0;
  let totalOptimizedSigs = 0;

  for (const item of input.chains ?? []) {
    const chainKey = String(item.chain);
    const isEvm = item.family ? item.family === 'evm' : isEvmChainKey(chainKey);
    const chainCfg = isEvm && isEvmChainKey(chainKey) ? EVM_CHAINS[chainKey] : null;
    const chainId = chainCfg?.chainId ?? null;
    const chainName = item.chainName || chainCfg?.name || chainKey;
    const family: 'evm' | 'solana' | 'non_evm' =
      chainKey === 'solana' ? 'solana' : isEvm ? 'evm' : 'non_evm';
    const pollMs = getAdaptiveReceiptPollScheduleMs(chainKey);

    const estUsd =
      typeof item.estimatedUsd === 'number' && Number.isFinite(item.estimatedUsd)
        ? Math.max(0, item.estimatedUsd)
        : (item.assets ?? []).reduce((sum, a) => {
            const val =
              typeof a.grossUsd === 'number'
                ? a.grossUsd
                : typeof a.estimatedUsd === 'number'
                ? a.estimatedUsd
                : Number(a.usdValue ?? 0);
            return sum + (Number.isFinite(val) ? Math.max(0, val) : 0);
          }, 0);

    const baseCalls = estimateLegacyCallsForAssets(
      item.assets,
      item.estimatedCallCount,
      Boolean(item.hasActiveDebtFlashUnwind)
    );
    const zeroGas = Boolean(item.zeroGasChain);
    const needsClaim = Boolean(item.requiresSolanaClaim && !caps.preferZeroSolanaClaim);
    const legacySigsForChain = baseCalls + (zeroGas ? 1 : 0) + (needsClaim ? 1 : 0);

    const chainIdKey = chainId !== null ? String(chainId) : chainKey;
    const hasErc7715 = Boolean(erc7715Map[chainKey] || erc7715Map[chainIdKey]);
    const hasEip5792 = Boolean(eip5792Map[chainKey] || eip5792Map[chainIdKey]);
    const hasGasless1Sig =
      isEvm &&
      (eip7702Set.has(chainKey.toLowerCase()) ||
        permit2Set.has(chainKey.toLowerCase()) ||
        (Boolean(item.hasActiveDebtFlashUnwind) && sponsoredFlashSet.has(chainKey.toLowerCase())));
    const sessionActive =
      isEvm &&
      hasErc7715 &&
      isSessionValidForChain(caps.erc7715ActiveSession, chainKey, solDest, estUsd, nowMs);

    if (isEvm && hasErc7715) autoSignEligibleChains.push(chainKey);

    let strategy: StepSignatureStrategy = 'hook_chained_sequential';
    let strategyLabel = 'Hook-Chained Sequential (EOA)';
    let strategyReason =
      'Standard EOA wallet requires 1 confirmation per onchain transaction for non-custodial security; step hooks pre-warm the next step and poll sub-second.';
    let upgradeHint: string | null = isEvm
      ? 'Switch to an EIP-5792 / EIP-7702 Smart Account (MetaMask Smart Account, Rabby 7702, Coinbase Smart Wallet) to collapse all calls into 1 signature or enable ERC-7715 Auto-Sign.'
      : null;
    let optimizedSigsForChain = legacySigsForChain;

    if (isEvm && sessionActive) {
      strategy = 'erc7715_auto_sign';
      strategyLabel = 'Auto-Sign Session Active (0 Popups)';
      strategyReason =
        'Active time-bounded, USD-capped ERC-7715 session permission signs each step hook automatically with zero additional popups.';
      upgradeHint = null;
      optimizedSigsForChain = 0;
      autoSignActiveChains.push(chainKey);
    } else if (isEvm && hasErc7715 && caps.preferAutoSign) {
      strategy = 'erc7715_auto_sign';
      strategyLabel = 'ERC-7715 Auto-Sign (1 Session Grant)';
      strategyReason =
        'Wallet supports ERC-7715 scoped permissions: 1 bounded session grant unlocks automatic zero-popup signing for all remaining steps on this chain.';
      upgradeHint = null;
      optimizedSigsForChain = 1;
    } else if (hasGasless1Sig) {
      strategy = 'eip7702_or_permit2_gasless';
      strategyLabel = '1-Sig Gasless Hook ($0 User Gas)';
      strategyReason =
        'Collapses approvals, swaps/unwinds, and Solana bridge into 1 off-chain EIP-712 signature relayed automatically.';
      upgradeHint = null;
      optimizedSigsForChain = 1;
      gaslessOneSigChains.push(chainKey);
    } else if (isEvm && hasEip5792) {
      strategy = 'eip5792_atomic_batch';
      strategyLabel = '1-Sig Atomic Batch (EIP-5792)';
      strategyReason =
        `Wallet supports EIP-5792 wallet_sendCalls: all ${baseCalls} call(s) execute atomically in 1 single confirmation with sub-second status polling.`;
      upgradeHint = hasErc7715
        ? 'Enable Auto-Sign Session (ERC-7715) to run multi-step hooks with 0 per-step popups.'
        : null;
      optimizedSigsForChain = 1 + (zeroGas ? 1 : 0) + (needsClaim ? 1 : 0);
      eip5792AtomicChains.push(chainKey);
    } else if (family === 'solana' && caps.solanaSignAllSupported && baseCalls > 1) {
      strategy = 'solana_sign_all';
      strategyLabel = '1-Sig Solana Batch (signAllTransactions)';
      strategyReason =
        `Wallet supports signAllTransactions: all ${baseCalls} Solana instructions are approved in 1 popup and broadcast by step hooks automatically.`;
      upgradeHint = null;
      optimizedSigsForChain = 1;
    }

    const chainSteps: StepHookNode[] = [];
    let prevStepId: string | null = null;

    // Step A: Pre-warm route/calldata hook (0 sigs, runs automatically before user clicks)
    const prewarmId = `${chainKey}:prewarm`;
    chainSteps.push({
      id: prewarmId,
      order: orderCounter++,
      chain: chainKey,
      chainId,
      chainName,
      family,
      kind: 'prewarm',
      label: `Pre-warm ${chainName} route & eth_call simulation`,
      detail: 'Speculatively quotes, simulates, and caches verified calldata in <1ms before signing.',
      dependsOn: [],
      signatureMode: 'zero_sig_hook',
      requiresUserSignature: false,
      estimatedCalls: 0,
      autoAdvance: true,
      prewarmNextStep: true,
      adaptivePollMs: pollMs,
      hooks: {
        onBefore: 'checkClientSwrCache',
        onSubmitted: 'storePreparedBatchFingerprint',
        onConfirmed: 'unlockInstantSignCta',
        onError: 'continue_other_chains',
      },
    });
    prevStepId = prewarmId;

    // Step B: Scoped ERC-7715 Session Grant (only when eligible & opted in without active session)
    if (strategy === 'erc7715_auto_sign' && !sessionActive) {
      const grantId = `${chainKey}:session_grant`;
      chainSteps.push({
        id: grantId,
        order: orderCounter++,
        chain: chainKey,
        chainId,
        chainName,
        family,
        kind: 'session_grant',
        label: `Grant scoped Auto-Sign session on ${chainName} (15m cap)`,
        detail: `1 approval unlocks zero-popup step hooks capped at $${Math.max(10, Math.ceil(estUsd * 1.1))} and locked to your Solana address.`,
        dependsOn: [prevStepId],
        signatureMode: 'single_offchain_sig',
        requiresUserSignature: true,
        estimatedCalls: 0,
        autoAdvance: true,
        prewarmNextStep: true,
        adaptivePollMs: pollMs,
        hooks: {
          onBefore: 'validateSolanaDestinationLock',
          onSubmitted: 'persistScopedSessionHandle',
          onConfirmed: 'autoExecuteRemainingHooks',
          onError: 'abort_chain_dependents',
        },
      });
      prevStepId = grantId;
    }

    // Step C: Auto-Gas Unifier hook (only if 0 gas and not sponsored gasless)
    if (zeroGas && strategy !== 'eip7702_or_permit2_gasless') {
      const gasId = `${chainKey}:gas_unify`;
      chainSteps.push({
        id: gasId,
        order: orderCounter++,
        chain: chainKey,
        chainId,
        chainName,
        family,
        kind: 'gas_unify',
        label: `Auto-Unify gas onto ${chainName}`,
        detail: 'Picks highest-gas/lowest-cost funded chain via parallel auction and auto-advances on arrival.',
        dependsOn: prevStepId ? [prevStepId] : [],
        signatureMode: strategy === 'erc7715_auto_sign' ? 'auto_sign_session' : 'per_tx_sig',
        requiresUserSignature: strategy !== 'erc7715_auto_sign',
        estimatedCalls: 1,
        autoAdvance: true,
        prewarmNextStep: true,
        adaptivePollMs: pollMs,
        hooks: {
          onBefore: 'auctionGasRefuelSources',
          onSubmitted: 'pollTargetNativeGasAdaptive',
          onConfirmed: 'triggerPrimaryChainExecutionHook',
          onError: 'abort_chain_dependents',
        },
      });
      prevStepId = gasId;
    }

    // Step D: Primary execution step (Flash Unwind OR Atomic DeFi/Token Sweep)
    const primaryKind: StepHookKind = item.hasActiveDebtFlashUnwind
      ? 'flash_unwind'
      : (item.assets ?? []).some((a) => a.action === 'WITHDRAW_AND_BRIDGE')
      ? 'defi_withdraw'
      : 'approve_and_bridge';
    const primarySigMode: StepSignatureMode =
      strategy === 'erc7715_auto_sign'
        ? 'auto_sign_session'
        : strategy === 'eip7702_or_permit2_gasless'
        ? 'single_offchain_sig'
        : strategy === 'eip5792_atomic_batch'
        ? 'single_batch_sig'
        : strategy === 'solana_sign_all'
        ? 'solana_sign_all'
        : 'per_tx_sig';
    const primaryId = `${chainKey}:${primaryKind}`;
    chainSteps.push({
      id: primaryId,
      order: orderCounter++,
      chain: chainKey,
      chainId,
      chainName,
      family,
      kind: primaryKind,
      label:
        primaryKind === 'flash_unwind'
          ? `Flash Unwind ${chainName} ($0 upfront · ${strategy === 'eip5792_atomic_batch' ? '1 sig' : strategy === 'erc7715_auto_sign' ? 'auto-sign' : `${baseCalls} calls`})`
          : `Execute ${chainName} sweep (${baseCalls} ${baseCalls === 1 ? 'call' : 'calls'} → Solana)`,
      detail:
        primarySigMode === 'auto_sign_session'
          ? 'Signed automatically by scoped ERC-7715 session hook (0 popups).'
          : primarySigMode === 'single_batch_sig'
          ? `All ${baseCalls} call(s) collapsed into 1 atomic EIP-5792 wallet_sendCalls batch.`
          : primarySigMode === 'single_offchain_sig'
          ? '1 off-chain EIP-712 signature relayed with $0 user gas.'
          : 'Pre-warmed sequential step hook with sub-second receipt handoff and revert abort.',
      dependsOn: prevStepId ? [prevStepId] : [],
      signatureMode: primarySigMode,
      requiresUserSignature: primarySigMode !== 'auto_sign_session',
      estimatedCalls: baseCalls,
      autoAdvance: true,
      prewarmNextStep: true,
      adaptivePollMs: pollMs,
      hooks: {
        onBefore: 'verifyPreFlightEthCallSimulation',
        onSubmitted: 'trackBridgeAndAdaptivePoll',
        onConfirmed: needsClaim ? 'prepareSolanaClaimHook' : 'syncSolanaPositionMonitor',
        onError: 'abort_chain_dependents',
      },
    });
    prevStepId = primaryId;

    // Step E: Optional zero-sig bridge relay / Solana arrival sync hook
    const relayId = `${chainKey}:bridge_relay`;
    chainSteps.push({
      id: relayId,
      order: orderCounter++,
      chain: chainKey,
      chainId,
      chainName,
      family,
      kind: needsClaim ? 'solana_claim' : 'bridge_relay',
      label: needsClaim
        ? `Auto-attest & claim ${chainName} CCTP USDC on Solana`
        : `Zero-signature arrival on Solana (${chainName})`,
      detail: needsClaim
        ? 'Polls Circle attestation and batches Solana claim via signAllTransactions when supported.'
        : 'Relay / CCTP V2 Forwarding Hook delivers directly to Solana with 0 destination signatures.',
      dependsOn: [prevStepId],
      signatureMode: needsClaim
        ? caps.solanaSignAllSupported
          ? 'solana_sign_all'
          : 'per_tx_sig'
        : 'zero_sig_hook',
      requiresUserSignature: needsClaim,
      estimatedCalls: needsClaim ? 1 : 0,
      autoAdvance: true,
      prewarmNextStep: false,
      adaptivePollMs: getAdaptiveReceiptPollScheduleMs('solana'),
      hooks: {
        onBefore: 'pollBridgeAttestationFast',
        onSubmitted: 'recordInflightBridgeSettlement',
        onConfirmed: 'refreshSolanaPositionMonitorLive',
        onError: 'continue_other_chains',
      },
    });

    totalLegacySigs += legacySigsForChain;
    totalOptimizedSigs += optimizedSigsForChain;

    chainSummaries.push({
      chain: chainKey,
      chainId,
      chainName,
      family,
      strategy,
      strategyLabel,
      strategyReason,
      upgradeHint,
      autoSignActive: sessionActive,
      autoSignCapable: hasErc7715,
      legacySignatures: legacySigsForChain,
      optimizedSignatures: optimizedSigsForChain,
      signaturesEliminated: Math.max(0, legacySigsForChain - optimizedSigsForChain),
      estimatedCallCount: baseCalls,
      estimatedUsd: Number(estUsd.toFixed(2)),
      zeroGasChain: zeroGas,
      adaptivePollMs: pollMs,
      steps: chainSteps,
    });
    allSteps.push(...chainSteps);
  }

  // Optional Solana post-arrival / maintenance actions (Rent Reclaim + Dust Sweep + Yield Park)
  const solActions = Array.isArray(input.solanaActions) ? input.solanaActions : [];
  let solanaBatchCollapsible = false;
  if (solActions.length > 0) {
    const legacySolSigs = solActions.length;
    const canSignAll = Boolean(caps.solanaSignAllSupported && solActions.length > 1);
    solanaBatchCollapsible = canSignAll;
    const optimizedSolSigs = canSignAll ? 1 : legacySolSigs;
    const solPoll = getAdaptiveReceiptPollScheduleMs('solana');
    const solSteps: StepHookNode[] = [];
    let prevSolId: string | null = null;

    solActions.forEach((act, idx) => {
      const id = `solana:${act.kind}:${idx}`;
      solSteps.push({
        id,
        order: orderCounter++,
        chain: 'solana',
        chainId: null,
        chainName: 'Solana',
        family: 'solana',
        kind: act.kind,
        label: act.label,
        detail: canSignAll
          ? idx === 0
            ? `Bundled into 1 Phantom/Solflare signAllTransactions popup (${solActions.length} steps).`
            : 'Pre-signed in single signAllTransactions batch — auto-broadcasts via hook with 0 extra popups.'
          : 'Executes on Solana with sub-second confirmation and automatic Position Monitor refresh.',
        dependsOn: prevSolId ? [prevSolId] : [],
        signatureMode: canSignAll ? (idx === 0 ? 'solana_sign_all' : 'zero_sig_hook') : 'per_tx_sig',
        requiresUserSignature: !canSignAll || idx === 0,
        estimatedCalls: 1,
        autoAdvance: true,
        prewarmNextStep: true,
        adaptivePollMs: solPoll,
        hooks: {
          onBefore: 'buildSolanaVersionedTransaction',
          onSubmitted: 'confirmSolanaProcessedFast',
          onConfirmed: idx === solActions.length - 1 ? 'refreshSolanaPositionMonitorLive' : 'broadcastNextPreSignedSolTx',
          onError: 'abort_chain_dependents',
        },
      });
      prevSolId = id;
    });

    totalLegacySigs += legacySolSigs;
    totalOptimizedSigs += optimizedSolSigs;

    chainSummaries.push({
      chain: 'solana',
      chainId: null,
      chainName: 'Solana',
      family: 'solana',
      strategy: canSignAll ? 'solana_sign_all' : 'hook_chained_sequential',
      strategyLabel: canSignAll
        ? `1-Sig Solana Batch (${solActions.length} steps → 1 popup)`
        : 'Solana Direct Step Hooks',
      strategyReason: canSignAll
        ? 'Uses wallet signAllTransactions so all Solana steps sign once and broadcast automatically via hooks.'
        : 'Connected Solana wallet signs each step individually with sub-second confirmation hooks.',
      upgradeHint: canSignAll
        ? null
        : 'Connect Phantom, Solflare, Backpack, or OKX Wallet to batch multiple Solana steps into 1 signAllTransactions signature.',
      autoSignActive: false,
      autoSignCapable: false,
      legacySignatures: legacySolSigs,
      optimizedSignatures: optimizedSolSigs,
      signaturesEliminated: Math.max(0, legacySolSigs - optimizedSolSigs),
      estimatedCallCount: solActions.length,
      estimatedUsd: Number(
        solActions.reduce((s, a) => s + (Number.isFinite(a.estimatedUsd) ? Math.max(0, a.estimatedUsd!) : 0), 0).toFixed(2)
      ),
      zeroGasChain: false,
      adaptivePollMs: solPoll,
      steps: solSteps,
    });
    allSteps.push(...solSteps);
  }

  const signaturesEliminated = Math.max(0, totalLegacySigs - totalOptimizedSigs);
  const signatureReductionPct =
    totalLegacySigs > 0 ? Math.round((signaturesEliminated / totalLegacySigs) * 100) : 0;

  let honestWalletGuidance: string;
  if (autoSignActiveChains.length > 0) {
    honestWalletGuidance = `Scoped ERC-7715 Auto-Sign is active on ${autoSignActiveChains.length} chain(s) — steps run automatically with 0 wallet popups until expiry or revoke.`;
  } else if (autoSignEligibleChains.length > 0) {
    honestWalletGuidance = `Your wallet supports ERC-7715 Auto-Sign on ${autoSignEligibleChains.length} chain(s) — grant 1 bounded 15-minute session to eliminate per-step popups.`;
  } else if (eip5792AtomicChains.length > 0 || gaslessOneSigChains.length > 0 || solanaBatchCollapsible) {
    honestWalletGuidance = `Signature collapse active: ${totalLegacySigs} steps compressed to ${totalOptimizedSigs} confirmation(s) (${signatureReductionPct}% fewer popups) via atomic batching & hooks.`;
  } else {
    honestWalletGuidance =
      'Non-custodial EOA wallets enforce 1 confirmation per onchain tx by design. Step hooks pre-warm every step in <1ms and poll sub-second; enable EIP-7702 Smart Account (MetaMask/Rabby) or Coinbase Smart Wallet for 1-signature atomic batches & ERC-7715 Auto-Sign.';
  }

  return {
    planVersion: 'turgalium-step-hooks-v1',
    generatedAt: new Date(nowMs).toISOString(),
    protocolFeeBps: 0,
    solanaDestination: solDest,
    totalSteps: allSteps.length,
    totalChains: chainSummaries.length,
    legacySignatures: totalLegacySigs,
    optimizedSignatures: totalOptimizedSigs,
    signaturesEliminated,
    signatureReductionPct,
    canAutoSignAnyChain: autoSignEligibleChains.length > 0 || autoSignActiveChains.length > 0,
    autoSignActiveChains,
    autoSignEligibleChains,
    eip5792AtomicChains,
    gaslessOneSigChains,
    solanaBatchCollapsible,
    honestWalletGuidance,
    chains: chainSummaries,
    steps: allSteps,
  };
}

/**
 * Builds a strict, bounded, destination-locked ERC-7715 `wallet_grantPermissions` request.
 * Fail-closed: rejects invalid addresses, unbounded amounts, or empty contract allowlists.
 */
export function buildErc7715SessionGrantRequest(
  input: Erc7715SessionGrantInput
): Erc7715SessionGrantRequest {
  if (!isEvmChainKey(input.chain)) {
    throw new Error(`Unsupported EVM chain for ERC-7715 session grant: ${String(input.chain)}`);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(input.userAddress || ''))) {
    throw new Error('Valid 0x EVM userAddress is required for ERC-7715 session grant.');
  }
  if (!isValidSolanaPubkey(String(input.solanaDestination || '').trim())) {
    throw new Error('Valid Solana destination address is required to lock ERC-7715 session grant.');
  }
  const maxUsd = Number(input.maxUsd);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0 || maxUsd > 50_000) {
    throw new Error('ERC-7715 session maxUsd must be between $0.01 and $50,000.');
  }
  const allowedTargets = Array.from(
    new Set(
      (input.allowedTargets ?? [])
        .map((a) => String(a || '').trim())
        .filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a))
    )
  ).slice(0, 12);
  if (allowedTargets.length === 0) {
    throw new Error('At least one verified 0x allowlisted target contract is required (wildcard permissions forbidden).');
  }

  const rawExpiry = input.expirySeconds === undefined ? 900 : Number(input.expirySeconds);
  if (!Number.isFinite(rawExpiry)) {
    throw new Error('ERC-7715 session expirySeconds must be a finite number between 60 and 3600.');
  }
  const expirySeconds = Math.min(3600, Math.max(60, Math.round(rawExpiry)));
  const expiresAt = Math.floor(Date.now() / 1000) + expirySeconds;
  const chainCfg = EVM_CHAINS[input.chain];
  const chainIdHex = '0x' + chainCfg.chainId.toString(16);

  const permissions: Erc7715SessionGrantRequest['params'][0]['permissions'] = allowedTargets.map((target) => {
    const policies: Array<{ type: 'rate-limit' | 'value-limit'; data: Record<string, string | number> }> = [
      {
        type: 'rate-limit',
        data: { count: 12, interval: expirySeconds },
      },
      {
        type: 'value-limit',
        data: { maxUsd: Number(maxUsd.toFixed(2)), lockedSolanaDestination: input.solanaDestination.trim() },
      },
    ];
    return {
      type: 'contract-call',
      data: {
        address: target,
        calls: [
          { signature: 'approve(address,uint256)' },
          { signature: 'withdraw(address,uint256,address)' },
          { signature: 'depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)' },
          { signature: 'flashUnwindUniversal((uint8,address,uint8,address,address,uint256,uint256,address[],uint256[],(address,address,address,uint256,uint256,bytes)[],address,uint256,uint256))' },
        ],
      },
      policies,
    };
  });

  const payload: Erc7715SessionGrantRequest['params'][0] = {
    chainId: chainIdHex,
    expiry: expiresAt,
    permissions,
    ...(input.sessionPublicKey && /^0x[0-9a-fA-F]{40}$/.test(input.sessionPublicKey)
      ? { signer: { type: 'account', data: { id: input.sessionPublicKey } } }
      : {}),
  };

  return {
    method: 'wallet_grantPermissions',
    chain: input.chain,
    chainId: chainCfg.chainId,
    chainIdHex,
    expiresAt,
    maxUsd: Number(maxUsd.toFixed(2)),
    lockedSolanaDestination: input.solanaDestination.trim(),
    allowedTargets,
    protocolFeeBps: 0,
    params: [payload],
    humanSummary: `Scoped ${Math.round(expirySeconds / 60)}-min Auto-Sign on ${chainCfg.name} · cap $${maxUsd.toFixed(2)} · locked to ${input.solanaDestination.trim().slice(0, 6)}…${input.solanaDestination.trim().slice(-4)} · ${allowedTargets.length} verified contract(s) · 0% fee`,
  };
}
