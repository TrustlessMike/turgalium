import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { EVM_CHAINS } from '../scanner/chains.js';
import type { EvmChainId } from '../scanner/types.js';
import { evmJsonRpcCall, formatUnits } from '../scanner/rpc.js';
import { FALLBACK_PRICES, fetchLiveUsdPrices } from '../scanner/prices.js';
import { fetchLatestSolanaBlockhash } from '../bridge/solana-claim.js';
import { fetchWithTimeout } from '../lib/http.js';
import {
  CANONICAL_RELAY_EVM_TARGETS,
  validateRouterCallTarget,
  type RouteAuctionFetcher,
} from './route-auction.js';

function getFallbackNativePriceUsd(llamaId: string, symbol: string): number {
  const byLlama = FALLBACK_PRICES[llamaId];
  if (typeof byLlama === 'number' && Number.isFinite(byLlama) && byLlama > 0) return byLlama;
  const bySym = FALLBACK_PRICES[symbol] ?? FALLBACK_PRICES[symbol.toUpperCase()];
  if (typeof bySym === 'number' && Number.isFinite(bySym) && bySym > 0) return bySym;
  if (symbol.toUpperCase() === 'ETH') return FALLBACK_PRICES['coingecko:ethereum'] ?? 2000;
  return 1;
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const RELAY_SOLANA_CHAIN_ID = 792703809;
const SOLANA_NATIVE_MINT = '11111111111111111111111111111111';
const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111';
const RELAY_DEPOSITORY_SOLANA = '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2';
const ALLOWED_RELAY_SOLANA_GAS_PROGRAMS = new Set([
  SYSTEM_PROGRAM_ID, // System Program
  'ComputeBudget111111111111111111111111111111', // Compute Budget
  RELAY_DEPOSITORY_SOLANA, // Relay Solana Depository
]);
const RELAY_DEPOSITORY_PUBKEY = new PublicKey(RELAY_DEPOSITORY_SOLANA);
const ALLOWED_RELAY_SOLANA_VAULTS = new Set<string>([
  RELAY_DEPOSITORY_SOLANA,
  PublicKey.findProgramAddressSync([Buffer.from('vault')], RELAY_DEPOSITORY_PUBKEY)[0].toBase58(),
  PublicKey.findProgramAddressSync([Buffer.from('depository')], RELAY_DEPOSITORY_PUBKEY)[0].toBase58(),
]);

export interface ChainNativeGasStatus {
  chain: EvmChainId;
  chainId: number;
  chainName: string;
  nativeSymbol: string;
  nativeBalanceWei: string;
  nativeBalanceUi: number;
  nativeBalanceUsd: number;
  requiredMsgValueWei: string;
  requiredMsgValueUi: number;
  estimatedGasUsd: number;
  hasEnoughGas: boolean;
  gasUnknown?: boolean;
  shortfallUsd: number;
  reason?: string;
}

export type GasRefuelSourceChain = EvmChainId | 'solana';

export interface GasRefuelQuoteRequest {
  fromChain: GasRefuelSourceChain;
  toChain: EvmChainId;
  /** Source wallet paying gas (0x EVM address for EVM source chains; Solana Base58 pubkey when fromChain === 'solana') */
  userAddress: string;
  /** Optional destination EVM wallet receiving refueled native gas (defaults to userAddress for EVM->EVM; required when fromChain === 'solana') */
  recipientAddress?: string;
  amountUsd?: number;
  timeoutMs?: number;
  fetcher?: RouteAuctionFetcher;
  nativePrices?: Record<string, number>;
  solanaBlockhashFn?: () => Promise<string | null>;
}

export interface GasRefuelTransaction {
  chain: EvmChainId;
  chainId: number;
  chainName: string;
  explorerUrl: string;
  from: string;
  to: string;
  data: string;
  value: string;
  gas?: string;
  label: string;
}

export interface GasRefuelSolanaTransaction {
  chain: 'solana';
  chainId: number;
  chainName: 'Solana';
  feePayer: string;
  serializedTransactionBase64: string;
  allowedProgramIds: string[];
  label: string;
}

export interface GasRefuelQuoteResult {
  provider: 'relay';
  requestId?: string;
  fromChain: GasRefuelSourceChain;
  fromChainId: number;
  fromChainName: string;
  fromNativeSymbol: string;
  toChain: EvmChainId;
  toChainId: number;
  toChainName: string;
  toNativeSymbol: string;
  recipientAddress: string;
  amountInWei: string;
  amountInUi: number;
  amountInUsd: number;
  estimatedOutFormatted: string;
  estimatedOutUsd: number;
  originGasUsd: number;
  bridgeFeeUsd: number;
  totalCostUsd: number;
  estimatedSeconds: number;
  transaction?: GasRefuelTransaction;
  solanaTransaction?: GasRefuelSolanaTransaction;
}

export interface GasRefuelSourceCandidate {
  fromChain: GasRefuelSourceChain;
  userAddress: string;
  /** Live native gas balance on this source chain in USD */
  balanceUsd: number;
}

export interface BestGasRefuelQuoteRequest {
  candidates: GasRefuelSourceCandidate[];
  toChain: EvmChainId;
  recipientAddress: string;
  amountUsd?: number;
  timeoutMs?: number;
  fetcher?: RouteAuctionFetcher;
  nativePrices?: Record<string, number>;
  solanaBlockhashFn?: () => Promise<string | null>;
  quoteFn?: typeof buildGasRefuelQuote;
}

export interface EvaluatedGasRefuelCandidate {
  fromChain: GasRefuelSourceChain;
  balanceUsd: number;
  ok: boolean;
  totalCostUsd?: number;
  originGasUsd?: number;
  bridgeFeeUsd?: number;
  estimatedOutUsd?: number;
  estimatedSeconds?: number;
  error?: string;
}

export interface BestGasRefuelQuoteResult {
  winner: GasRefuelQuoteResult;
  winnerBalanceUsd: number;
  selectionReason: string;
  evaluated: EvaluatedGasRefuelCandidate[];
}

function estimateFallbackOriginGasUsd(chain: GasRefuelSourceChain): number {
  if (chain === 'solana') return 0.001;
  if (chain === 'ethereum') return 1.5;
  if (chain === 'bnb' || chain === 'avalanche') return 0.04;
  return 0.01;
}

function round4(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 10_000) / 10_000;
  return v === 0 ? 0 : v;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 100) / 100;
  return v === 0 ? 0 : v;
}

function round6(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 1_000_000) / 1_000_000;
  return v === 0 ? 0 : v;
}

function toHexWei(val: string | number | bigint | undefined): string {
  if (val === undefined || val === null || val === '') return '0x0';
  if (typeof val === 'bigint') return `0x${(val < 0n ? 0n : val).toString(16)}`;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return '0x0';
    return `0x${BigInt(Math.floor(val)).toString(16)}`;
  }
  const s = val.trim();
  if (!s) return '0x0';
  try {
    const n = s.startsWith('0x') || s.startsWith('0X') ? BigInt(s) : BigInt(s);
    return `0x${(n < 0n ? 0n : n).toString(16)}`;
  } catch {
    return '0x0';
  }
}

export function parseHexOrDecWei(raw: string | undefined): bigint {
  if (!raw || typeof raw !== 'string') return 0n;
  const s = raw.trim();
  if (!s) return 0n;
  try {
    const n = BigInt(s);
    return n > 0n ? n : 0n;
  } catch {
    return 0n;
  }
}

/**
 * Fetches live native gas balances (eth_getBalance) across unique EVM chains in parallel.
 * Returns null per chain when all RPCs fail so callers degrade gracefully.
 */
export async function fetchChainNativeBalancesWei(params: {
  chains: EvmChainId[];
  userAddress: string;
  timeoutMs?: number;
  rpcCallFn?: typeof evmJsonRpcCall;
}): Promise<Partial<Record<EvmChainId, bigint>>> {
  const uniqueChains = Array.from(new Set(params.chains.filter((c) => Object.hasOwn(EVM_CHAINS, c))));
  if (!uniqueChains.length || !EVM_ADDRESS_RE.test(params.userAddress)) return {};

  const rpcFn = params.rpcCallFn ?? evmJsonRpcCall;
  const timeoutMs = params.timeoutMs ?? 2_800;
  const out: Partial<Record<EvmChainId, bigint>> = {};

  await Promise.all(
    uniqueChains.map(async (chain) => {
      const cfg = EVM_CHAINS[chain];
      if (!cfg) return;
      try {
        const res = await rpcFn<string>(
          cfg.rpcUrls,
          'eth_getBalance',
          [params.userAddress, 'latest'],
          timeoutMs
        );
        if (typeof res.result === 'string' && /^0x[0-9a-fA-F]+$/.test(res.result)) {
          out[chain] = BigInt(res.result);
        }
      } catch {
        // Leave undefined when RPC is unavailable so we never false-block offline/degraded RPCs
      }
    })
  );

  return out;
}

/**
 * Evaluates whether the user has enough native gas on each chain to broadcast prepared transactions
 * (covering both tx msg.value such as bridge fixFees and estimated network gas with safety headroom).
 */
export function evaluateChainNativeGasStatus(params: {
  chain: EvmChainId;
  nativeBalanceWei: bigint | undefined;
  requiredMsgValueWei: bigint;
  estimatedGasUsd: number;
  nativePriceUsd?: number;
}): ChainNativeGasStatus {
  const cfg = EVM_CHAINS[params.chain];
  const nativePriceUsd =
    typeof params.nativePriceUsd === 'number' && params.nativePriceUsd > 0
      ? params.nativePriceUsd
      : getFallbackNativePriceUsd(cfg.nativeLlamaId, cfg.nativeSymbol);

  const requiredMsgValueUi = round6(formatUnits(params.requiredMsgValueWei, 18));
  const requiredMsgValueUsd = requiredMsgValueUi * nativePriceUsd;
  const safeGasUsd = Math.max(0.01, (Number.isFinite(params.estimatedGasUsd) ? params.estimatedGasUsd : 0) * 1.35);

  if (params.nativeBalanceWei === undefined) {
    return {
      chain: params.chain,
      chainId: cfg.chainId,
      chainName: cfg.name,
      nativeSymbol: cfg.nativeSymbol,
      nativeBalanceWei: '0',
      nativeBalanceUi: 0,
      nativeBalanceUsd: 0,
      requiredMsgValueWei: params.requiredMsgValueWei.toString(),
      requiredMsgValueUi,
      estimatedGasUsd: round2(params.estimatedGasUsd),
      hasEnoughGas: true,
      gasUnknown: true,
      shortfallUsd: 0,
    };
  }

  const nativeBalanceUi = round6(formatUnits(params.nativeBalanceWei, 18));
  const nativeBalanceUsd = round2(nativeBalanceUi * nativePriceUsd);
  const totalNeededUsd = requiredMsgValueUsd + safeGasUsd;
  const hasEnoughGas =
    params.nativeBalanceWei > params.requiredMsgValueWei &&
    nativeBalanceUsd >= totalNeededUsd - 1e-6;
  const shortfallUsd = hasEnoughGas ? 0 : round2(Math.max(0.01, totalNeededUsd - nativeBalanceUsd));

  const reason = hasEnoughGas
    ? undefined
    : params.nativeBalanceWei === 0n
    ? `${cfg.name} wallet has 0 ${cfg.nativeSymbol} ($0.00) for gas. Refuel ~$${Math.max(0.5, shortfallUsd).toFixed(2)} ${cfg.nativeSymbol} or skip ${cfg.name}.`
    : params.nativeBalanceWei <= params.requiredMsgValueWei
    ? `${cfg.name} transaction needs ${requiredMsgValueUi} ${cfg.nativeSymbol} + gas, but wallet only holds ${nativeBalanceUi} ${cfg.nativeSymbol}.`
    : `${cfg.name} has ${nativeBalanceUi} ${cfg.nativeSymbol} (~$${nativeBalanceUsd.toFixed(2)}), below estimated gas (~$${totalNeededUsd.toFixed(2)}).`;

  return {
    chain: params.chain,
    chainId: cfg.chainId,
    chainName: cfg.name,
    nativeSymbol: cfg.nativeSymbol,
    nativeBalanceWei: params.nativeBalanceWei.toString(),
    nativeBalanceUi,
    nativeBalanceUsd,
    requiredMsgValueWei: params.requiredMsgValueWei.toString(),
    requiredMsgValueUi,
    estimatedGasUsd: round2(params.estimatedGasUsd),
    hasEnoughGas,
    shortfallUsd,
    ...(reason ? { reason } : {}),
  };
}

/**
 * Builds a 1-click Relay cross-chain native gas drop from ANY funded EVM chain OR connected Solana wallet
 * (e.g. $0.75 ETH on Base -> MON on Monad, or 0.01 SOL on Solana -> ETH on Base/Arbitrum/Monad)
 * supporting cross-wallet refueling (`recipientAddress`) so users with $0.00 gas on a target chain
 * can automatically unify gas in 1–4 seconds without leaving Turgalium.
 */
export async function buildGasRefuelQuote(
  params: GasRefuelQuoteRequest
): Promise<GasRefuelQuoteResult> {
  const isSolanaSource = params.fromChain === 'solana';
  const fromCfg =
    params.fromChain === 'solana'
      ? null
      : Object.hasOwn(EVM_CHAINS, params.fromChain)
      ? EVM_CHAINS[params.fromChain]
      : null;
  const toCfg = Object.hasOwn(EVM_CHAINS, params.toChain) ? EVM_CHAINS[params.toChain] : null;
  if (!isSolanaSource && !fromCfg) {
    throw new Error(`Unsupported source chain for gas refuel: ${String(params.fromChain)}`);
  }
  if (!toCfg) {
    throw new Error(`Unsupported destination chain for gas refuel: ${String(params.toChain)}`);
  }
  if (!isSolanaSource && params.fromChain === params.toChain) {
    throw new Error('Source and destination chains for gas refuel must be different.');
  }

  const userAddress = typeof params.userAddress === 'string' ? params.userAddress.trim() : '';
  let recipientAddress =
    typeof params.recipientAddress === 'string' && params.recipientAddress.trim()
      ? params.recipientAddress.trim()
      : '';

  if (isSolanaSource) {
    try {
      new PublicKey(userAddress);
    } catch {
      throw new Error('userAddress must be a valid Solana Base58 pubkey when fromChain is solana.');
    }
    if (!EVM_ADDRESS_RE.test(recipientAddress) || recipientAddress.toLowerCase() === ZERO_ADDRESS) {
      throw new Error('recipientAddress must be a valid non-zero EVM address when refueling from Solana.');
    }
  } else {
    if (!EVM_ADDRESS_RE.test(userAddress) || userAddress.toLowerCase() === ZERO_ADDRESS) {
      throw new Error('userAddress must be a valid non-zero EVM address.');
    }
    if (!recipientAddress) {
      recipientAddress = userAddress;
    } else if (!EVM_ADDRESS_RE.test(recipientAddress) || recipientAddress.toLowerCase() === ZERO_ADDRESS) {
      throw new Error('recipientAddress must be a valid non-zero EVM address.');
    }
  }

  const requestedUsd =
    typeof params.amountUsd === 'number' && Number.isFinite(params.amountUsd)
      ? params.amountUsd
      : 1.0;
  const amountUsd = Math.min(25, Math.max(0.25, round2(requestedUsd)));

  const fromLlamaId = isSolanaSource ? 'coingecko:solana' : fromCfg!.nativeLlamaId;
  const fromSymbol = isSolanaSource ? 'SOL' : fromCfg!.nativeSymbol;
  const fromChainName = isSolanaSource ? 'Solana' : fromCfg!.name;
  const fromChainId = isSolanaSource ? RELAY_SOLANA_CHAIN_ID : fromCfg!.chainId;
  const fromDecimals = isSolanaSource ? 9 : 18;

  const livePriceMap = params.nativePrices
    ? null
    : await fetchLiveUsdPrices([fromLlamaId, toCfg.nativeLlamaId]).catch(() => null);
  const fromPriceUsd =
    params.nativePrices?.[fromLlamaId] ||
    params.nativePrices?.[fromSymbol] ||
    livePriceMap?.get(fromLlamaId) ||
    getFallbackNativePriceUsd(fromLlamaId, fromSymbol);
  if (!Number.isFinite(fromPriceUsd) || fromPriceUsd <= 0) {
    throw new Error(`Unable to price ${fromSymbol} safely for gas refuel.`);
  }
  const amountInUi = round6(amountUsd / fromPriceUsd);
  const amountInUnits = BigInt(Math.max(1, Math.floor(amountInUi * 10 ** fromDecimals)));

  const fetcher = params.fetcher ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = params.timeoutMs ?? 6_500;
  // Fetch Solana recentBlockhash in parallel with Relay quote to eliminate a serial RPC round-trip
  const solanaBlockhashPromise = isSolanaSource
    ? (params.solanaBlockhashFn ?? fetchLatestSolanaBlockhash)().catch(() => null)
    : null;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      'https://api.relay.link/quote',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          user: userAddress,
          originChainId: fromChainId,
          destinationChainId: toCfg.chainId,
          originCurrency: isSolanaSource ? SOLANA_NATIVE_MINT : ZERO_ADDRESS,
          destinationCurrency: ZERO_ADDRESS,
          recipient: recipientAddress,
          amount: amountInUnits.toString(),
          tradeType: 'EXACT_INPUT',
        }),
      },
      timeoutMs,
      fetcher
    );
  } catch (err) {
    throw new Error(
      `Gas refuel quote request failed: ${err instanceof Error ? err.message : 'network error'}`
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `Relay gas refuel quote unavailable (${res.status})${errText ? `: ${errText.slice(0, 140)}` : ''}`
    );
  }

  const json = (await res.json()) as {
    requestId?: string;
    fees?: {
      gas?: { amountUsd?: string };
      relayer?: { amountUsd?: string };
    };
    details?: {
      timeEstimate?: number;
      currencyIn?: {
        amountUsd?: string;
      };
      currencyOut?: {
        amountFormatted?: string;
        amountUsd?: string;
        currency?: { symbol?: string };
      };
    };
    steps?: Array<{
      id?: string;
      kind?: string;
      requestId?: string;
      items?: Array<{
        data?: {
          from?: string;
          to?: string;
          data?: string;
          value?: string;
          gas?: string;
          chainId?: number;
          instructions?: Array<{
            programId: string;
            keys: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
            data: string;
          }>;
          addressLookupTableAddresses?: string[];
          lookupTableAccounts?: unknown[];
        };
      }>;
    }>;
  };

  const outFormatted =
    json.details?.currencyOut?.amountFormatted && json.details.currencyOut.currency?.symbol
      ? `${Number(json.details.currencyOut.amountFormatted).toFixed(4)} ${json.details.currencyOut.currency.symbol}`
      : `~$${amountUsd.toFixed(2)} ${toCfg.nativeSymbol}`;
  const inUsdQuoted = Number(json.details?.currencyIn?.amountUsd ?? amountUsd);
  const effectiveInUsd = Number.isFinite(inUsdQuoted) && inUsdQuoted > 0 ? inUsdQuoted : amountUsd;
  const outUsd = Number(json.details?.currencyOut?.amountUsd ?? amountUsd);
  if (Number.isFinite(outUsd) && outUsd > Math.max(amountUsd * 3, amountUsd + 5)) {
    throw new Error(
      `Gas refuel safety cap tripped: quoted $${outUsd.toFixed(2)} exceeds requested $${amountUsd.toFixed(2)}.`
    );
  }
  const rawGasFee = json.fees?.gas?.amountUsd;
  const parsedGasFee =
    typeof rawGasFee === 'string' && rawGasFee.trim() !== '' ? Number(rawGasFee) : Number.NaN;
  const originGasUsd = round4(
    Number.isFinite(parsedGasFee) && parsedGasFee >= 0
      ? parsedGasFee
      : estimateFallbackOriginGasUsd(params.fromChain)
  );
  const rawRelayerFee = json.fees?.relayer?.amountUsd;
  const parsedRelayerFee =
    typeof rawRelayerFee === 'string' && rawRelayerFee.trim() !== ''
      ? Number(rawRelayerFee)
      : Number.NaN;
  const spreadUsd =
    Number.isFinite(outUsd) && outUsd > 0 ? Math.max(0, effectiveInUsd - outUsd) : 0;
  const bridgeFeeUsd = round4(
    Math.max(
      spreadUsd,
      Number.isFinite(parsedRelayerFee) && parsedRelayerFee >= 0 ? parsedRelayerFee : 0
    )
  );
  const totalCostUsd = round4(originGasUsd + bridgeFeeUsd);

  let stepRequestId = json.requestId;

  if (isSolanaSource) {
    let rawInstructions:
      | Array<{
          programId: string;
          keys: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
          data: string;
        }>
      | undefined;

    for (const step of json.steps ?? []) {
      if (step.kind !== 'transaction') continue;
      const item = step.items?.[0];
      if (
        (Array.isArray(item?.data?.addressLookupTableAddresses) &&
          item.data.addressLookupTableAddresses.length > 0) ||
        (Array.isArray(item?.data?.lookupTableAccounts) && item.data.lookupTableAccounts.length > 0)
      ) {
        throw new Error(
          'Gas refuel security validation failed: Address Lookup Tables (ALTs) are forbidden in Solana gas refuel transactions.'
        );
      }
      if (Array.isArray(item?.data?.instructions) && item.data.instructions.length > 0) {
        rawInstructions = item.data.instructions;
        if (!stepRequestId && step.requestId) stepRequestId = step.requestId;
        break;
      }
    }

    if (!rawInstructions || rawInstructions.length === 0) {
      throw new Error(`Relay returned no executable Solana gas refuel instructions (Solana -> ${toCfg.name}).`);
    }

    const compiledIxs: TransactionInstruction[] = [];
    const seenPrograms = new Set<string>();
    const maxAllowedLamports = amountInUnits * 2n + 5_000_000n;
    let totalSystemTransferLamports = 0n;

    for (const ix of rawInstructions) {
      const progId = String(ix.programId || '').trim();
      if (!ALLOWED_RELAY_SOLANA_GAS_PROGRAMS.has(progId)) {
        throw new Error(`Gas refuel security validation failed: unexpected Solana program ${progId}.`);
      }
      seenPrograms.add(progId);
      const dataHex = String(ix.data || '').replace(/^0x/i, '');
      if (dataHex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(dataHex)) {
        throw new Error('Gas refuel security validation failed: malformed hex instruction data.');
      }
      const dataBuf = dataHex.length > 0 ? Buffer.from(dataHex, 'hex') : Buffer.alloc(0);
      const keys = ix.keys ?? [];
      for (const k of keys) {
        if (k.isSigner && String(k.pubkey || '').trim() !== userAddress) {
          throw new Error(
            `Gas refuel security validation failed: unexpected extra Solana signer ${k.pubkey}.`
          );
        }
      }

      // S2 fail-closed audit: inspect EVERY SystemProgram instruction — allow ONLY Transfer (opcode 2),
      // enforce source === userAddress, canonical Relay depository/vault destination, and bounded lamports.
      if (progId === SYSTEM_PROGRAM_ID) {
        if (dataBuf.length !== 12) {
          throw new Error(
            'Gas refuel security validation failed: SystemProgram instruction must be a 12-byte Transfer.'
          );
        }
        const opcode = dataBuf.readUInt32LE(0);
        if (opcode !== 2) {
          throw new Error(
            `Gas refuel security validation failed: forbidden SystemProgram opcode ${opcode} (only Transfer=2 allowed).`
          );
        }
        if (keys.length < 2) {
          throw new Error(
            'Gas refuel security validation failed: SystemProgram.Transfer missing source/destination accounts.'
          );
        }
        const srcPubkey = String(keys[0].pubkey || '').trim();
        const dstPubkey = String(keys[1].pubkey || '').trim();
        if (srcPubkey !== userAddress) {
          throw new Error(
            `Gas refuel security validation failed: SystemProgram.Transfer source (${srcPubkey}) must match feePayer.`
          );
        }
        if (!ALLOWED_RELAY_SOLANA_VAULTS.has(dstPubkey)) {
          throw new Error(
            `Gas refuel security validation failed: SystemProgram.Transfer destination (${dstPubkey}) is not a canonical Relay depository/vault.`
          );
        }
        const lamports = dataBuf.readBigUInt64LE(4);
        totalSystemTransferLamports += lamports;
        if (totalSystemTransferLamports > maxAllowedLamports) {
          throw new Error(
            `Gas refuel safety cap tripped: Solana SystemProgram.Transfer total (${totalSystemTransferLamports.toString()} lamports) exceeds budget (${maxAllowedLamports.toString()}).`
          );
        }
      }

      compiledIxs.push(
        new TransactionInstruction({
          programId: new PublicKey(progId),
          keys: keys.map((k) => ({
            pubkey: new PublicKey(k.pubkey),
            isSigner: Boolean(k.isSigner),
            isWritable: Boolean(k.isWritable),
          })),
          data: dataBuf,
        })
      );
    }
    if (!seenPrograms.has(RELAY_DEPOSITORY_SOLANA)) {
      throw new Error(
        'Gas refuel security validation failed: Solana refuel transaction must invoke Relay depository.'
      );
    }

    const recentBlockhash = await solanaBlockhashPromise;
    if (!recentBlockhash) {
      throw new Error('Could not fetch latest Solana blockhash to build SOL gas refuel transaction.');
    }
    const feePayerKey = new PublicKey(userAddress);
    const msgV0 = new TransactionMessage({
      payerKey: feePayerKey,
      recentBlockhash,
      instructions: compiledIxs,
    }).compileToV0Message();
    const versionedTx = new VersionedTransaction(msgV0);
    const serializedTransactionBase64 = Buffer.from(versionedTx.serialize()).toString('base64');

    return {
      provider: 'relay',
      requestId: stepRequestId,
      fromChain: 'solana',
      fromChainId: RELAY_SOLANA_CHAIN_ID,
      fromChainName: 'Solana',
      fromNativeSymbol: 'SOL',
      toChain: params.toChain,
      toChainId: toCfg.chainId,
      toChainName: toCfg.name,
      toNativeSymbol: toCfg.nativeSymbol,
      recipientAddress,
      amountInWei: amountInUnits.toString(),
      amountInUi,
      amountInUsd: amountUsd,
      estimatedOutFormatted: outFormatted,
      estimatedOutUsd: round2(Number.isFinite(outUsd) ? outUsd : amountUsd),
      originGasUsd,
      bridgeFeeUsd,
      totalCostUsd,
      estimatedSeconds: Math.max(2, Math.round(json.details?.timeEstimate ?? 4)),
      solanaTransaction: {
        chain: 'solana',
        chainId: RELAY_SOLANA_CHAIN_ID,
        chainName: 'Solana',
        feePayer: userAddress,
        serializedTransactionBase64,
        allowedProgramIds: Array.from(seenPrograms),
        label: `Refuel ${toCfg.name} gas (${outFormatted}) from Solana`,
      },
    };
  }

  let txData:
    | { from?: string; to?: string; data?: string; value?: string; gas?: string; chainId?: number }
    | undefined;

  for (const step of json.steps ?? []) {
    if (step.kind !== 'transaction') continue;
    const item = step.items?.[0];
    if (item?.data?.to) {
      txData = item.data;
      if (!stepRequestId && step.requestId) stepRequestId = step.requestId;
      break;
    }
  }

  if (!txData?.to) {
    throw new Error(`Relay returned no executable gas refuel transaction (${fromChainName} -> ${toCfg.name}).`);
  }
  if (txData.chainId !== undefined && Number(txData.chainId) !== fromChainId) {
    throw new Error(
      `Gas refuel security validation failed: tx chainId (${txData.chainId}) !== expected source chainId (${fromChainId}).`
    );
  }
  const txValueWei = txData.value !== undefined ? parseHexOrDecWei(String(txData.value)) : amountInUnits;
  const maxAllowedValueWei = amountInUnits * 2n + 1_000_000_000_000_000n;
  if (txValueWei > maxAllowedValueWei) {
    throw new Error(
      `Gas refuel safety cap tripped: tx msg.value (${txValueWei.toString()}) exceeds requested input budget.`
    );
  }

  const targetCheck = validateRouterCallTarget({
    to: txData.to,
    data: txData.data ?? '0x',
    userAddress,
    tokenAddresses: [],
    requireCalldata: false,
    allowedTargets: CANONICAL_RELAY_EVM_TARGETS,
  });
  if (!targetCheck.valid) {
    throw new Error(`Gas refuel security validation failed: ${targetCheck.reason}`);
  }

  return {
    provider: 'relay',
    requestId: stepRequestId,
    fromChain: params.fromChain,
    fromChainId,
    fromChainName,
    fromNativeSymbol: fromSymbol,
    toChain: params.toChain,
    toChainId: toCfg.chainId,
    toChainName: toCfg.name,
    toNativeSymbol: toCfg.nativeSymbol,
    recipientAddress,
    amountInWei: amountInUnits.toString(),
    amountInUi,
    amountInUsd: amountUsd,
    estimatedOutFormatted: outFormatted,
    estimatedOutUsd: round2(Number.isFinite(outUsd) ? outUsd : amountUsd),
    originGasUsd,
    bridgeFeeUsd,
    totalCostUsd,
    estimatedSeconds: Math.max(2, Math.round(json.details?.timeEstimate ?? 6)),
    transaction: {
      chain: params.fromChain as EvmChainId,
      chainId: fromChainId,
      chainName: fromChainName,
      explorerUrl: fromCfg!.explorerUrl,
      from: userAddress,
      to: txData.to.trim(),
      data: (txData.data ?? '0x').trim() || '0x',
      value: toHexWei(txData.value ?? amountInUnits),
      gas: txData.gas ? toHexWei(txData.gas) : undefined,
      label: `Refuel ${toCfg.name} gas (${outFormatted}) from ${fromChainName}`,
    },
  };
}

/**
 * Parallel live Gas Unifier auction across ALL funded wallet chains (EVM + Solana).
 * Evaluates live Relay origin gas + bridge fees in parallel and selects the chain with
 * the HIGHEST available gas balance among the LOWEST total-cost routes.
 */
export async function selectBestGasRefuelQuote(
  params: BestGasRefuelQuoteRequest
): Promise<BestGasRefuelQuoteResult> {
  if (!Object.hasOwn(EVM_CHAINS, params.toChain)) {
    throw new Error(`Unsupported destination chain for gas refuel: ${String(params.toChain)}`);
  }
  const recipientAddress =
    typeof params.recipientAddress === 'string' ? params.recipientAddress.trim() : '';
  if (!EVM_ADDRESS_RE.test(recipientAddress) || recipientAddress.toLowerCase() === ZERO_ADDRESS) {
    throw new Error('recipientAddress must be a valid non-zero EVM address.');
  }

  const amountUsd = Math.min(
    25,
    Math.max(
      0.25,
      round2(
        typeof params.amountUsd === 'number' && Number.isFinite(params.amountUsd)
          ? params.amountUsd
          : 0.75
      )
    )
  );

  // Deduplicate by fromChain (keep highest balance valid entry per chain), cap at 5 parallel quotes
  const dedup = new Map<GasRefuelSourceChain, GasRefuelSourceCandidate>();
  for (const c of params.candidates ?? []) {
    if (!c || !c.fromChain || c.fromChain === params.toChain) continue;
    if (c.fromChain !== 'solana' && !Object.hasOwn(EVM_CHAINS, c.fromChain)) continue;
    const bal = typeof c.balanceUsd === 'number' && Number.isFinite(c.balanceUsd) ? c.balanceUsd : 0;
    const addr = String(c.userAddress || '').trim();
    if (bal <= 0 || !addr) continue;
    if (c.fromChain === 'solana') {
      try {
        new PublicKey(addr);
      } catch {
        continue;
      }
    } else if (!EVM_ADDRESS_RE.test(addr) || addr.toLowerCase() === ZERO_ADDRESS) {
      continue;
    }
    const existing = dedup.get(c.fromChain);
    if (!existing || bal > existing.balanceUsd) {
      dedup.set(c.fromChain, {
        fromChain: c.fromChain,
        userAddress: addr,
        balanceUsd: round2(bal),
      });
    }
  }

  // Pick up to 5 candidates in a single sort: top 3 low-cost chains by balance + highest-balance chains overall
  const byBalance = Array.from(dedup.values()).sort((a, b) => b.balanceUsd - a.balanceUsd);
  const pickedSet = new Set<GasRefuelSourceChain>();
  const rankedInput: GasRefuelSourceCandidate[] = [];
  for (let i = 0; i < byBalance.length && rankedInput.length < 3; i += 1) {
    const item = byBalance[i];
    if (estimateFallbackOriginGasUsd(item.fromChain) <= 0.25) {
      pickedSet.add(item.fromChain);
      rankedInput.push(item);
    }
  }
  for (let i = 0; i < byBalance.length && rankedInput.length < 5; i += 1) {
    const item = byBalance[i];
    if (pickedSet.has(item.fromChain)) continue;
    pickedSet.add(item.fromChain);
    rankedInput.push(item);
  }

  if (rankedInput.length === 0) {
    throw new Error(`No valid funded source chains provided to refuel ${params.toChain}.`);
  }

  // Cost win: pre-filter unaffordable chains BEFORE hitting Relay API (avoids wasted quotes on chains
  // whose balanceUsd cannot even cover amountUsd + estimated origin gas + $0.05 buffer).
  const evaluated: EvaluatedGasRefuelCandidate[] = [];
  const affordableCandidates: GasRefuelSourceCandidate[] = [];
  for (const c of rankedInput) {
    const estOriginGas = estimateFallbackOriginGasUsd(c.fromChain);
    const minRequiredUsd = round4(amountUsd + estOriginGas + 0.05);
    if (c.balanceUsd + 1e-9 < minRequiredUsd) {
      evaluated.push({
        fromChain: c.fromChain,
        balanceUsd: c.balanceUsd,
        ok: false,
        originGasUsd: estOriginGas,
        error: `Balance ($${c.balanceUsd.toFixed(2)}) below refuel + estimated origin gas ($${(amountUsd + estOriginGas).toFixed(2)})`,
      });
    } else {
      affordableCandidates.push(c);
    }
  }
  // If every candidate looked marginal against fallback gas estimates, still try the highest-balance chain live
  const candidatesToQuote =
    affordableCandidates.length > 0 ? affordableCandidates : [byBalance[0]];
  if (affordableCandidates.length === 0) {
    const fallbackIdx = evaluated.findIndex((e) => e.fromChain === byBalance[0].fromChain);
    if (fallbackIdx >= 0) evaluated.splice(fallbackIdx, 1);
  }

  // Batch live native prices once for all candidates being quoted
  let sharedPrices = params.nativePrices;
  if (!sharedPrices) {
    const llamaIds = new Set<string>([EVM_CHAINS[params.toChain].nativeLlamaId]);
    for (const c of candidatesToQuote) {
      llamaIds.add(c.fromChain === 'solana' ? 'coingecko:solana' : EVM_CHAINS[c.fromChain].nativeLlamaId);
    }
    const priceMap = await fetchLiveUsdPrices(Array.from(llamaIds)).catch(() => null);
    if (priceMap && priceMap.size > 0) {
      sharedPrices = {};
      for (const [k, v] of priceMap.entries()) {
        sharedPrices[k] = v;
      }
    }
  }

  const quoter = params.quoteFn ?? buildGasRefuelQuote;
  const settled = await Promise.allSettled(
    candidatesToQuote.map((c) =>
      quoter({
        fromChain: c.fromChain,
        toChain: params.toChain,
        userAddress: c.userAddress,
        recipientAddress,
        amountUsd,
        timeoutMs: params.timeoutMs,
        fetcher: params.fetcher,
        nativePrices: sharedPrices,
        solanaBlockhashFn: params.solanaBlockhashFn,
      })
    )
  );

  const successes: Array<{ candidate: GasRefuelSourceCandidate; quote: GasRefuelQuoteResult }> = [];

  for (let i = 0; i < candidatesToQuote.length; i++) {
    const c = candidatesToQuote[i];
    const r = settled[i];
    if (r.status === 'fulfilled') {
      const q = r.value;
      // Ensure the source chain actually has enough balance to pay input + origin gas + $0.05 safety buffer
      if (c.balanceUsd + 1e-9 < q.amountInUsd + q.originGasUsd + 0.05) {
        evaluated.push({
          fromChain: c.fromChain,
          balanceUsd: c.balanceUsd,
          ok: false,
          totalCostUsd: q.totalCostUsd,
          originGasUsd: q.originGasUsd,
          bridgeFeeUsd: q.bridgeFeeUsd,
          error: `Balance ($${c.balanceUsd.toFixed(2)}) below refuel + origin gas ($${(q.amountInUsd + q.originGasUsd).toFixed(2)})`,
        });
        continue;
      }
      evaluated.push({
        fromChain: c.fromChain,
        balanceUsd: c.balanceUsd,
        ok: true,
        totalCostUsd: q.totalCostUsd,
        originGasUsd: q.originGasUsd,
        bridgeFeeUsd: q.bridgeFeeUsd,
        estimatedOutUsd: q.estimatedOutUsd,
        estimatedSeconds: q.estimatedSeconds,
      });
      successes.push({ candidate: c, quote: q });
    } else {
      evaluated.push({
        fromChain: c.fromChain,
        balanceUsd: c.balanceUsd,
        ok: false,
        error: r.reason instanceof Error ? r.reason.message : 'Quote unavailable',
      });
    }
  }

  if (successes.length === 0) {
    const reasons = evaluated
      .map((e) => `${e.fromChain}: ${e.error || 'unavailable'}`)
      .slice(0, 3)
      .join('; ');
    throw new Error(`No live gas refuel route available for ${params.toChain} (${reasons}).`);
  }

  // Selection rule: find lowest live totalCostUsd; among all quotes within the lowest-cost band
  // (within max($0.05, 3% of amountUsd) of cheapest), pick the chain with HIGHEST gas balance USD.
  const minCost = Math.min(...successes.map((s) => s.quote.totalCostUsd));
  const costTolerance = Math.max(0.05, round4(amountUsd * 0.03));
  const lowestCostBand = successes.filter((s) => s.quote.totalCostUsd <= minCost + costTolerance);

  lowestCostBand.sort((a, b) => {
    if (b.candidate.balanceUsd !== a.candidate.balanceUsd) {
      return b.candidate.balanceUsd - a.candidate.balanceUsd;
    }
    if (a.quote.totalCostUsd !== b.quote.totalCostUsd) {
      return a.quote.totalCostUsd - b.quote.totalCostUsd;
    }
    return a.quote.estimatedSeconds - b.quote.estimatedSeconds;
  });

  const chosen = lowestCostBand[0];
  const otherCount = successes.length - 1;
  const selectionReason =
    otherCount > 0
      ? `Picked ${chosen.quote.fromChainName} ($${chosen.candidate.balanceUsd.toFixed(2)} gas · ~$${chosen.quote.totalCostUsd.toFixed(2)} total cost — highest gas at lowest cost across ${successes.length} chains)`
      : `Picked ${chosen.quote.fromChainName} ($${chosen.candidate.balanceUsd.toFixed(2)} gas · ~$${chosen.quote.totalCostUsd.toFixed(2)} total cost)`;

  return {
    winner: chosen.quote,
    winnerBalanceUsd: chosen.candidate.balanceUsd,
    selectionReason,
    evaluated,
  };
}
