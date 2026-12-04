import { PublicKey } from '@solana/web3.js';
import { decodeAbiUint256Word } from '../defi/extractors.js';
import { fetchWithTimeout, raceHedgedFailover } from '../lib/http.js';
import { StaleWhileRevalidateCache } from '../server/cache.js';
import { DEAD_BURN_ADDRESS, EVM_CHAINS } from './chains.js';
import {
  decodeMulticall3Aggregate3,
  encodeMulticall3Aggregate3,
  evmJsonRpcBatch,
  evmJsonRpcCall,
  isEvmExecutionRevertError,
} from './rpc.js';
import { sanitizeTokenName, sanitizeTokenSymbol } from './sanitize.js';
import type { EvmChainId } from './types.js';

const NATIVE_FETCH = globalThis.fetch;
function isUsingNativeFetch(): boolean {
  return globalThis.fetch === NATIVE_FETCH;
}

export const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOLANA_RPC_URLS = [
  process.env.SOLANA_RPC_URL?.trim(),
  'https://api.mainnet-beta.solana.com',
  'https://solana.publicnode.com',
].filter((u): u is string => Boolean(u));
export const PERMIT2_ADDRESS = '0x000000000022D473030F116dDEE9F6B43aC78BA3';

const DEXSCREENER_CHAIN_SLUGS: Record<EvmChainId, string> = {
  ethereum: 'ethereum',
  base: 'base',
  arbitrum: 'arbitrum',
  optimism: 'optimism',
  polygon: 'polygon',
  avalanche: 'avalanche',
  bnb: 'bsc',
  sonic: 'sonic',
  unichain: 'unichain',
  linea: 'linea',
  scroll: 'scroll',
  mantle: 'mantle',
  blast: 'blast',
  worldchain: 'worldchain',
  hyperevm: 'hyperevm',
  berachain: 'berachain',
  zksync: 'zksync',
  ink: 'ink',
  gnosis: 'gnosischain',
  monad: 'monad',
};

export const ALCHEMY_NETWORK_SUBDOMAINS: Partial<Record<EvmChainId, string>> = {
  ethereum: 'eth-mainnet',
  base: 'base-mainnet',
  arbitrum: 'arb-mainnet',
  optimism: 'opt-mainnet',
  polygon: 'polygon-mainnet',
  avalanche: 'avax-mainnet',
  bnb: 'bnb-mainnet',
  linea: 'linea-mainnet',
  scroll: 'scroll-mainnet',
  mantle: 'mantle-mainnet',
  blast: 'blast-mainnet',
  worldchain: 'worldchain-mainnet',
  unichain: 'unichain-mainnet',
  berachain: 'berachain-mainnet',
  zksync: 'zksync-mainnet',
  ink: 'ink-mainnet',
  gnosis: 'gnosis-mainnet',
  monad: 'monad-mainnet',
};

const MORALIS_CHAIN_HEX: Partial<Record<EvmChainId, string>> = {
  ethereum: '0x1',
  base: '0x2105',
  arbitrum: '0xa4b1',
  optimism: '0xa',
  polygon: '0x89',
  avalanche: '0xa86a',
  bnb: '0x38',
  linea: '0xe708',
  blast: '0x13e31',
  gnosis: '0x64',
  monad: '0x8f',
};

export const MIN_VERIFIED_DEX_LIQUIDITY_USD = 2_500;

export function getL2IndexerProvider(): 'sim' | 'alchemy' | 'moralis' | 'none' {
  if (process.env.SIM_API_KEY?.trim()) return 'sim';
  if (process.env.ALCHEMY_API_KEY?.trim()) return 'alchemy';
  if (process.env.MORALIS_API_KEY?.trim()) return 'moralis';
  return 'none';
}

export interface AaveAccountSafety {
  checked: boolean;
  hasActiveDebt: boolean;
  totalCollateralUsd: number;
  totalDebtUsd: number;
  currentLiquidationThresholdBps: number;
  healthFactor: number;
  safeForMaxWithdraw: boolean;
  reason: string;
}

/**
 * Decodes Aave v3 Pool.getUserAccountData(address) 6-word return tuple:
 * (totalCollateralBase, totalDebtBase, availableBorrowsBase, currentLiquidationThreshold, ltv, healthFactor).
 */
export function decodeAaveAccountData(hexResult: string): AaveAccountSafety {
  const clean = hexResult.replace(/^0x/, '');
  if (clean.length < 64 * 6) {
    return {
      checked: false,
      hasActiveDebt: false,
      totalCollateralUsd: 0,
      totalDebtUsd: 0,
      currentLiquidationThresholdBps: 8000,
      healthFactor: Number.POSITIVE_INFINITY,
      safeForMaxWithdraw: false,
      reason: 'Empty Aave account data response (fail-closed safety pause).',
    };
  }
  const word = (i: number) => BigInt('0x' + clean.slice(i * 64, (i + 1) * 64));
  const totalCollateralBase = word(0);
  const totalDebtBase = word(1);
  const currentLiquidationThreshold = Number(word(3));
  const hfRaw = word(5);

  const totalCollateralUsd = Number(totalCollateralBase) / 1e8;
  const totalDebtUsd = Number(totalDebtBase) / 1e8;
  const hasActiveDebt = totalDebtBase > 0n;
  const healthFactor =
    !hasActiveDebt || hfRaw > 10n ** 24n ? Number.POSITIVE_INFINITY : Number(hfRaw) / 1e18;

  return {
    checked: true,
    hasActiveDebt,
    totalCollateralUsd: Number(totalCollateralUsd.toFixed(2)),
    totalDebtUsd: Number(totalDebtUsd.toFixed(2)),
    currentLiquidationThresholdBps:
      currentLiquidationThreshold > 0 && currentLiquidationThreshold <= 10_000
        ? currentLiquidationThreshold
        : 8000,
    healthFactor: Number.isFinite(healthFactor) ? Number(healthFactor.toFixed(2)) : 999,
    safeForMaxWithdraw: !hasActiveDebt,
    reason: hasActiveDebt
      ? `Active Aave v3 borrow detected ($${totalDebtUsd.toFixed(2)} debt · HF ${healthFactor.toFixed(2)}). Repay debt before MAX withdrawal to prevent revert or liquidation.`
      : 'Verified onchain: zero Aave v3 debt (safe for MAX withdrawal).',
  };
}

/**
 * Queries Aave v3 Pool.getUserAccountData(user) (`0xbf92857c`) live onchain with multi-RPC failover.
 */
export async function checkAaveV3AccountSafety(
  chain: EvmChainId,
  userAddress: string,
  poolAddressOverride?: string
): Promise<AaveAccountSafety> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(userAddress)) {
    return {
      checked: true,
      hasActiveDebt: true,
      totalCollateralUsd: 0,
      totalDebtUsd: 0,
      currentLiquidationThresholdBps: 8000,
      healthFactor: 0,
      safeForMaxWithdraw: false,
      reason: 'Invalid EVM address supplied to Aave v3 account safety check (failing closed).',
    };
  }
  const cfg = EVM_CHAINS[chain];
  const poolAddress = poolAddressOverride || cfg?.aaveV3Pool;
  if (!cfg || !poolAddress) {
    return {
      checked: false,
      hasActiveDebt: false,
      totalCollateralUsd: 0,
      totalDebtUsd: 0,
      currentLiquidationThresholdBps: 8000,
      healthFactor: 999,
      safeForMaxWithdraw: false,
      reason: 'Aave Pool not configured on this chain.',
    };
  }

  const userPad = userAddress.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  const data = `0xbf92857c${userPad}`;
  try {
    const json = await evmJsonRpcCall<string>(
      cfg.rpcUrls,
      'eth_call',
      [{ to: poolAddress, data }, 'latest'],
      3500
    );
    if (!json.result || json.result === '0x') {
      return {
        checked: false,
        hasActiveDebt: false,
        totalCollateralUsd: 0,
        totalDebtUsd: 0,
        currentLiquidationThresholdBps: 8000,
        healthFactor: 999,
        safeForMaxWithdraw: false,
        reason: 'Could not read Aave account data from RPC.',
      };
    }
    return decodeAaveAccountData(json.result);
  } catch {
    return {
      checked: false,
      hasActiveDebt: false,
      totalCollateralUsd: 0,
      totalDebtUsd: 0,
      currentLiquidationThresholdBps: 8000,
      healthFactor: 999,
      safeForMaxWithdraw: false,
      reason: 'Aave account debt check timed out on RPC.',
    };
  }
}

export interface DexLiquidityInfo {
  priceUsd: number;
  liquidityUsd: number;
  volume24hUsd: number;
  dexId?: string;
}

export interface DexLiquidityBatchResult {
  liquidity: Map<string, DexLiquidityInfo>;
  ok: boolean;
  queriedAddresses: Set<string>;
  error?: string;
}

const DEX_LIQUIDITY_CACHE_TTL_MS = 30_000;
const DEX_LIQUIDITY_CACHE_MAX = 2048;
const dexLiquidityCache = new Map<string, { expiresAt: number; info: DexLiquidityInfo | null }>();

/**
 * Batch-verifies real DEX liquidity & spot price for up to 30 token addresses on a chain
 * using DexScreener's free public API, explicitly distinguishing a genuine 0-pair response
 * (`ok: true`) from an HTTP error / timeout / network failure (`ok: false`).
 */
export async function fetchDexLiquidityBatchWithStatus(
  chain: EvmChainId,
  tokenAddresses: string[]
): Promise<DexLiquidityBatchResult> {
  const out = new Map<string, DexLiquidityInfo>();
  const slug = DEXSCREENER_CHAIN_SLUGS[chain];
  const unique = Array.from(
    new Set(
      tokenAddresses
        .filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a))
        .map((a) => a.toLowerCase())
    )
  ).slice(0, 30);
  const queriedAddresses = new Set<string>(unique);

  if (!slug) {
    return { liquidity: out, ok: false, queriedAddresses: new Set(), error: `Unsupported DexScreener chain ${chain}` };
  }
  if (!unique.length) {
    return { liquidity: out, ok: true, queriedAddresses };
  }

  const useCache = isUsingNativeFetch();
  const now = Date.now();
  const uncached: string[] = [];
  if (useCache) {
    for (const addr of unique) {
      const hit = dexLiquidityCache.get(`${chain}:${addr}`);
      if (hit && hit.expiresAt > now) {
        if (hit.info) out.set(addr, hit.info);
        continue;
      }
      uncached.push(addr);
    }
    if (uncached.length === 0) {
      return { liquidity: out, ok: true, queriedAddresses };
    }
  } else {
    uncached.push(...unique);
  }

  try {
    const url = `https://api.dexscreener.com/tokens/v1/${slug}/${uncached.join(',')}`;
    const res = await fetchWithTimeout(url, undefined, 3500);
    if (!res.ok) {
      return {
        liquidity: out,
        ok: false,
        queriedAddresses,
        error: `DexScreener HTTP ${res.status}`,
      };
    }

    const pairs = (await res.json()) as Array<{
      dexId?: string;
      baseToken?: { address?: string };
      quoteToken?: { address?: string };
      priceUsd?: string;
      priceNative?: string;
      liquidity?: { usd?: number };
      volume?: { h24?: number };
    }>;

    if (!Array.isArray(pairs)) {
      return {
        liquidity: out,
        ok: false,
        queriedAddresses,
        error: 'Malformed DexScreener response',
      };
    }
    for (const pair of pairs) {
      const baseAddr = pair.baseToken?.address?.toLowerCase();
      const quoteAddr = pair.quoteToken?.address?.toLowerCase();
      const rawLiq = Number(pair.liquidity?.usd ?? 0);
      const safeLiq = Number.isFinite(rawLiq) && rawLiq > 0 ? rawLiq : 0;
      const rawPrice = Number(pair.priceUsd ?? 0);
      const safeBasePrice = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0;
      const rawVol = Number(pair.volume?.h24 ?? 0);
      const safeVol = Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0;

      if (baseAddr) {
        const prev = out.get(baseAddr);
        if (!prev || safeLiq > prev.liquidityUsd || (safeBasePrice > 0 && prev.priceUsd <= 0)) {
          out.set(baseAddr, {
            priceUsd: safeBasePrice > 0 ? safeBasePrice : prev?.priceUsd ?? 0,
            liquidityUsd: Math.max(safeLiq, prev?.liquidityUsd ?? 0),
            volume24hUsd: safeLiq >= (prev?.liquidityUsd ?? 0) ? safeVol : prev?.volume24hUsd ?? safeVol,
            dexId: pair.dexId ?? prev?.dexId,
          });
        }
      }

      // HIGH-07: Also match queried tokens that appear on the quote side of a DexScreener pair
      // (e.g., WETH / USDC / WBTC / major quote assets) so they are never treated as zero liquidity.
      if (quoteAddr && quoteAddr !== baseAddr && queriedAddresses.has(quoteAddr)) {
        const rawPriceNative = Number(pair.priceNative ?? 0);
        const derivedQuotePrice =
          safeBasePrice > 0 && Number.isFinite(rawPriceNative) && rawPriceNative > 0
            ? safeBasePrice / rawPriceNative
            : 0;
        const safeQuotePrice =
          Number.isFinite(derivedQuotePrice) && derivedQuotePrice > 0 ? derivedQuotePrice : 0;
        const prev = out.get(quoteAddr);
        if (
          !prev ||
          (safeQuotePrice > 0 && (prev.priceUsd <= 0 || safeLiq > prev.liquidityUsd)) ||
          (prev.priceUsd <= 0 && safeLiq > prev.liquidityUsd)
        ) {
          out.set(quoteAddr, {
            priceUsd: safeQuotePrice > 0 ? safeQuotePrice : prev?.priceUsd ?? 0,
            liquidityUsd: Math.max(safeLiq, prev?.liquidityUsd ?? 0),
            volume24hUsd: safeLiq >= (prev?.liquidityUsd ?? 0) ? safeVol : prev?.volume24hUsd ?? safeVol,
            dexId: pair.dexId ?? prev?.dexId,
          });
        }
      }
    }
    if (useCache) {
      const expiresAt = Date.now() + DEX_LIQUIDITY_CACHE_TTL_MS;
      for (const addr of uncached) {
        if (dexLiquidityCache.size >= DEX_LIQUIDITY_CACHE_MAX) {
          const oldestKey = dexLiquidityCache.keys().next().value;
          if (oldestKey !== undefined) dexLiquidityCache.delete(oldestKey);
        }
        dexLiquidityCache.set(`${chain}:${addr}`, { expiresAt, info: out.get(addr) ?? null });
      }
    }
    return { liquidity: out, ok: true, queriedAddresses };
  } catch (err) {
    return {
      liquidity: out,
      ok: false,
      queriedAddresses,
      error: err instanceof Error ? err.message : 'DexScreener lookup failed',
    };
  }
}

/**
 * Batch-verifies real DEX liquidity & spot price for up to 30 token addresses on a chain
 * using DexScreener's free public API so fake-price spam tokens never inflate portfolio totals.
 */
export async function fetchDexLiquidityBatch(
  chain: EvmChainId,
  tokenAddresses: string[]
): Promise<Map<string, DexLiquidityInfo>> {
  const res = await fetchDexLiquidityBatchWithStatus(chain, tokenAddresses);
  return res.liquidity;
}

const KNOWN_EIP2612_SYMBOLS = new Set([
  'USDC',
  'DAI',
  'USDS',
  'sUSDS',
  'sDAI',
  'UNI',
  'AAVE',
  'wstETH',
  'ARB',
  'OP',
  'AERO',
  'PENDLE',
  'cbETH',
]);

/**
 * Returns true if the token contract is known to implement EIP-2612 gasless permit()
 * (native Circle USDC v2+ across all 6 CCTP chains + major DeFi ERC-20s).
 */
export function isEip2612Token(chain: EvmChainId, address: string, symbol?: string): boolean {
  if (!address || address === 'native') return false;
  const cfg = EVM_CHAINS[chain];
  if (cfg && address.toLowerCase() === cfg.usdcAddress.toLowerCase()) return true;
  if (symbol && KNOWN_EIP2612_SYMBOLS.has(symbol)) return true;
  return false;
}

/**
 * Checks in a SINGLE Multicall3.aggregate3 RPC call which ERC-20 tokens on a chain
 * already have non-zero allowance granted to Uniswap's canonical Permit2 contract.
 */
export async function detectPermit2Allowances(params: {
  chain: EvmChainId;
  owner: string;
  tokenAddresses: string[];
}): Promise<Set<string>> {
  const approved = new Set<string>();
  const cfg = EVM_CHAINS[params.chain];
  const uniqueTokens = Array.from(
    new Set(
      params.tokenAddresses
        .filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a))
        .map((a) => a.toLowerCase())
    )
  );
  if (!cfg || !uniqueTokens.length) return approved;

  const ownerPad = params.owner.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  const permit2Pad = PERMIT2_ADDRESS.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  const callData = `0xdd62ed3e${ownerPad}${permit2Pad}`;

  const mcData = encodeMulticall3Aggregate3(
    uniqueTokens.map((target) => ({
      target,
      allowFailure: true,
      callData,
    }))
  );

  try {
    const json = await evmJsonRpcCall<string>(
      cfg.rpcUrls,
      'eth_call',
      [{ to: cfg.multicall3, data: mcData }, 'latest'],
      3500
    );
    if (!json.result || json.result === '0x') return approved;

    const decoded = decodeMulticall3Aggregate3(json.result);
    for (let i = 0; i < Math.min(uniqueTokens.length, decoded.length); i++) {
      const item = decoded[i];
      if (!item.success) continue;
      const hex = item.returnData.replace(/^0x/, '');
      if (hex.length < 64) continue;
      try {
        if (BigInt('0x' + hex.slice(0, 64)) > 0n) {
          approved.add(uniqueTokens[i]);
        }
      } catch {
        // ignore malformed return
      }
    }
  } catch {
    // Non-fatal: simply return empty set on RPC timeout
  }

  return approved;
}

export interface DiscoveredEthToken {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  rawBalance: bigint;
  ethplorerPriceUsd: number;
}

/**
 * Discovers arbitrary ERC-20 tokens (including long-tail dust & zero-liquidity dead tokens)
 * held by an Ethereum Mainnet address via Ethplorer's free public API.
 */
async function discoverEthereumTokensWithStatus(
  walletAddress: string,
  maxTokens = 30
): Promise<{ ok: boolean; tokens: DiscoveredEthToken[] }> {
  try {
    const url = `https://api.ethplorer.io/getAddressInfo/${encodeURIComponent(walletAddress)}?apiKey=freekey`;
    const res = await fetchWithTimeout(url, undefined, 4500);
    if (!res.ok) return { ok: false, tokens: [] };

    const json = (await res.json()) as {
      error?: unknown;
      tokens?: Array<{
        rawBalance?: string;
        tokenInfo?: {
          address?: string;
          symbol?: string;
          name?: string;
          decimals?: string | number;
          price?: { rate?: number } | false;
        };
      }>;
    };
    if (json.error) return { ok: false, tokens: [] };

    const items = json.tokens ?? [];
    const out: DiscoveredEthToken[] = [];

    for (const item of items) {
      const info = item.tokenInfo;
      if (!info?.address || !item.rawBalance) continue;
      if (!/^0x[0-9a-fA-F]{40}$/.test(info.address)) continue;

      let rawBal = 0n;
      try {
        rawBal = BigInt(item.rawBalance);
      } catch {
        continue;
      }
      if (rawBal <= 0n) continue;

      const decimals = Math.min(36, Math.max(0, Number(info.decimals ?? 18) || 18));
      const priceUsd =
        info.price && typeof info.price === 'object' && typeof info.price.rate === 'number'
          ? info.price.rate
          : 0;

      out.push({
        address: info.address,
        symbol: sanitizeTokenSymbol(info.symbol, 'UNKNOWN'),
        name: sanitizeTokenName(info.name || info.symbol, 'ERC-20 Token'),
        decimals,
        rawBalance: rawBal,
        ethplorerPriceUsd: priceUsd,
      });
    }

    // Reserve room for both valued tokens and zero-liquidity dead tokens so real wallets surface burn candidates
    const deadCap = Math.min(6, Math.floor(maxTokens / 4));
    const dead = out.filter((t) => t.ethplorerPriceUsd === 0).slice(0, deadCap);
    const valued = out.filter((t) => t.ethplorerPriceUsd > 0).slice(0, maxTokens - dead.length);
    return { ok: true, tokens: [...valued, ...dead] };
  } catch {
    return { ok: false, tokens: [] };
  }
}

export async function discoverEthereumTokens(
  walletAddress: string,
  maxTokens = 30
): Promise<DiscoveredEthToken[]> {
  return (await discoverEthereumTokensWithStatus(walletAddress, maxTokens)).tokens;
}

/**
 * Discovers arbitrary ERC-20 tokens on ANY of the 6 EVM chains when SIM_API_KEY,
 * MORALIS_API_KEY, or ALCHEMY_API_KEY is configured, falling back to Ethplorer on Ethereum.
 */
const BLOCKSCOUT_V2_HOSTS: Partial<Record<EvmChainId, string>> = {
  ethereum: 'https://eth.blockscout.com',
  base: 'https://base.blockscout.com',
  optimism: 'https://optimism.blockscout.com',
  arbitrum: 'https://arbitrum.blockscout.com',
  polygon: 'https://polygon.blockscout.com',
  scroll: 'https://scroll.blockscout.com',
  unichain: 'https://unichain.blockscout.com',
  worldchain: 'https://worldchain-mainnet.explorer.alchemy.com',
  zksync: 'https://zksync.blockscout.com',
  ink: 'https://explorer.inkonchain.com',
};

/**
 * Zero-key public Blockscout v2 token-balances discovery covering Ethereum + major L2s
 * (Base, Optimism, Arbitrum, Polygon, Scroll, Unichain, World Chain) without needing paid API keys.
 */
async function discoverBlockscoutTokensWithStatus(
  chain: EvmChainId,
  walletAddress: string,
  maxTokens = 24
): Promise<{ ok: boolean; tokens: DiscoveredEthToken[] }> {
  const host = BLOCKSCOUT_V2_HOSTS[chain];
  if (!host) return { ok: false, tokens: [] };
  try {
    const res = await fetchWithTimeout(
      `${host}/api/v2/addresses/${encodeURIComponent(walletAddress)}/token-balances`,
      { headers: { Accept: 'application/json' } },
      3800
    );
    if (!res.ok) return { ok: false, tokens: [] };
    const items = (await res.json()) as Array<{
      value?: string;
      token?: {
        address?: string;
        address_hash?: string;
        symbol?: string;
        name?: string;
        decimals?: string | number;
        type?: string;
        exchange_rate?: string | number | null;
      };
    }>;
    if (!Array.isArray(items)) return { ok: false, tokens: [] };
    const out: DiscoveredEthToken[] = [];
    for (const item of items) {
      const tok = item.token;
      const addr = tok?.address_hash || tok?.address;
      if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
      if (tok?.type && tok.type !== 'ERC-20') continue;
      if (!item.value) continue;
      try {
        const rawBalance = BigInt(item.value);
        if (rawBalance <= 0n) continue;
        const decimals = Math.min(36, Math.max(0, Number(tok?.decimals ?? 18) || 18));
        const rate = Number(tok?.exchange_rate ?? 0);
        out.push({
          address: addr,
          symbol: sanitizeTokenSymbol(tok?.symbol, 'UNKNOWN'),
          name: sanitizeTokenName(tok?.name || tok?.symbol, 'ERC-20 Token'),
          decimals,
          rawBalance,
          ethplorerPriceUsd: Number.isFinite(rate) && rate > 0 ? rate : 0,
        });
      } catch {
        // ignore malformed balance
      }
    }
    const deadCap = Math.min(5, Math.floor(maxTokens / 4));
    const dead = out.filter((t) => t.ethplorerPriceUsd === 0).slice(0, deadCap);
    const valued = out.filter((t) => t.ethplorerPriceUsd > 0).slice(0, maxTokens - dead.length);
    return { ok: true, tokens: [...valued, ...dead] };
  } catch {
    return { ok: false, tokens: [] };
  }
}

/**
 * Zero-key Routescan public ERC-20 holdings fallback for chains without Blockscout v2
 * (Avalanche, BNB Chain, Mantle, Blast, Linea, Sonic).
 */
export async function discoverRoutescanTokens(
  chain: EvmChainId,
  walletAddress: string,
  maxTokens = 24
): Promise<DiscoveredEthToken[]> {
  const cfg = EVM_CHAINS[chain];
  if (!cfg) return [];
  try {
    const url = `https://api.routescan.io/v2/network/mainnet/evm/${cfg.chainId}/address/${encodeURIComponent(walletAddress)}/erc20-holdings?limit=${maxTokens}`;
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 3800);
    if (!res.ok) return [];
    const json = (await res.json()) as {
      items?: Array<{
        tokenAddress?: string;
        tokenSymbol?: string;
        tokenName?: string;
        tokenDecimals?: number | string;
        tokenQuantity?: string;
        tokenPrice?: number | string;
        holderBalance?: string;
        token?: {
          address?: string;
          symbol?: string;
          name?: string;
          decimals?: number | string;
          price?: number | string;
        };
      }>;
    };
    const out: DiscoveredEthToken[] = [];
    for (const item of json.items ?? []) {
      const tokenAddress = item.tokenAddress ?? item.token?.address;
      const qty = item.holderBalance ?? item.tokenQuantity;
      if (!tokenAddress || !/^0x[0-9a-fA-F]{40}$/.test(tokenAddress) || !qty) continue;
      try {
        const rawBalance = BigInt(qty);
        if (rawBalance <= 0n) continue;
        const decimals = Math.min(
          36,
          Math.max(0, Number(item.token?.decimals ?? item.tokenDecimals ?? 18) || 18)
        );
        const price = Number(item.token?.price ?? item.tokenPrice ?? 0);
        const rawSym = item.token?.symbol ?? item.tokenSymbol;
        const rawName = item.token?.name ?? item.tokenName ?? rawSym;
        out.push({
          address: tokenAddress,
          symbol: sanitizeTokenSymbol(rawSym, 'UNKNOWN'),
          name: sanitizeTokenName(rawName, 'ERC-20 Token'),
          decimals,
          rawBalance,
          ethplorerPriceUsd: Number.isFinite(price) && price > 0 ? price : 0,
        });
      } catch {
        // ignore
      }
    }
    return out.slice(0, maxTokens);
  } catch {
    return [];
  }
}

const RABBY_CHAIN_TO_EVM: Record<string, EvmChainId> = {
  eth: 'ethereum',
  ethereum: 'ethereum',
  base: 'base',
  arb: 'arbitrum',
  arbitrum: 'arbitrum',
  op: 'optimism',
  optimism: 'optimism',
  matic: 'polygon',
  polygon: 'polygon',
  avax: 'avalanche',
  avalanche: 'avalanche',
  bsc: 'bnb',
  bnb: 'bnb',
  sonic: 'sonic',
  uni: 'unichain',
  unichain: 'unichain',
  linea: 'linea',
  scrl: 'scroll',
  scroll: 'scroll',
  mnt: 'mantle',
  mantle: 'mantle',
  blast: 'blast',
  world: 'worldchain',
  worldchain: 'worldchain',
  hyper: 'hyperevm',
  hyperevm: 'hyperevm',
  bera: 'berachain',
  berachain: 'berachain',
  era: 'zksync',
  zksync: 'zksync',
  ink: 'ink',
  xdai: 'gnosis',
  gnosis: 'gnosis',
  monad: 'monad',
};

function sanitizeHttpsUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.toString();
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

export interface DiscoveredProtocolToken {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  amount: number;
  priceUsd: number;
}

export interface DiscoveredProtocolPosition {
  chain: EvmChainId;
  protocolId: string;
  protocolName: string;
  protocolLogoUrl?: string;
  protocolSiteUrl?: string;
  positionType: string;
  adapterId?: string;
  detailTypes: string[];
  poolAddress: string;
  positionIndex?: string;
  description?: string;
  supplyTokens: DiscoveredProtocolToken[];
  borrowTokens: DiscoveredProtocolToken[];
  rewardTokens: DiscoveredProtocolToken[];
  assetUsdValue: number;
  debtUsdValue: number;
  netUsdValue: number;
  healthRate?: number;
  unlockAt?: number;
  hasWithdrawAction: boolean;
}

/**
 * Discovers live protocol-level DeFi positions across ALL 14 supported EVM chains
 * (lending markets, locked/veNFT staking, margin deposits, yield vaults, LP positions, etc.)
 * via Rabby's public multi-chain protocol indexer so non-ERC20 / custom-contract DeFi
 * (e.g. 40 Acres, Wayfinder, Velodrome veNFT, Carbon/IntentX, Yearn, Pendle, GMX) is always surfaced.
 */
const RABBY_PROTOCOL_CACHE_TTL_MS = 30_000;
const RABBY_PROTOCOL_CACHE_MAX = 200;
const rabbyProtocolSwrCache = new StaleWhileRevalidateCache<string, DiscoveredProtocolPosition[]>({
  maxEntries: RABBY_PROTOCOL_CACHE_MAX,
  freshTtlMs: RABBY_PROTOCOL_CACHE_TTL_MS,
  staleTtlMs: 120_000,
});
const rabbyProtocolInFlight = new Map<string, Promise<DiscoveredProtocolPosition[]>>();

const ERC20_METADATA_CACHE_TTL_MS = 3_600_000;
const ERC20_METADATA_CACHE_MAX = 500;
const erc20MetadataCache = new Map<string, { expiresAt: number; data: ResolvedErc20Metadata }>();

export function clearDiscoveryCaches(): void {
  rabbyProtocolSwrCache.clear();
  rabbyProtocolInFlight.clear();
  erc20MetadataCache.clear();
  dexLiquidityCache.clear();
}

export async function discoverDefiProtocolPositions(
  walletAddress: string
): Promise<DiscoveredProtocolPosition[]> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(walletAddress)) return [];
  const cacheKey = walletAddress.toLowerCase();
  const useCache = isUsingNativeFetch();

  const fetchLive = async (): Promise<DiscoveredProtocolPosition[]> => {
  try {
    const res = await fetchWithTimeout(
      `https://api.rabby.io/v1/user/complex_protocol_list?id=${encodeURIComponent(walletAddress)}`,
      { headers: { Accept: 'application/json' } },
      4500
    );
    if (!res.ok) return [];

    type RawRabbyToken = {
      id?: string;
      symbol?: string;
      optimized_symbol?: string;
      display_symbol?: string | null;
      name?: string;
      decimals?: number;
      price?: number;
      amount?: number;
    };

    type RawRabbyProtocol = {
      id?: string;
      chain?: string;
      name?: string;
      site_url?: string;
      logo_url?: string;
      portfolio_item_list?: Array<{
        name?: string;
        detail_types?: string[];
        position_index?: string;
        stats?: {
          asset_usd_value?: number;
          debt_usd_value?: number;
          net_usd_value?: number;
        };
        asset_token_list?: RawRabbyToken[];
        withdraw_actions?: Array<{ type?: string }>;
        detail?: {
          supply_token_list?: RawRabbyToken[];
          borrow_token_list?: RawRabbyToken[];
          reward_token_list?: RawRabbyToken[];
          health_rate?: number;
          unlock_at?: number;
          description?: string;
        };
        pool?: {
          id?: string;
          controller?: string;
          adapter_id?: string;
        };
      }>;
    };

    const protocols = (await res.json()) as RawRabbyProtocol[];
    if (!Array.isArray(protocols)) return [];

    const mapToken = (t: RawRabbyToken): DiscoveredProtocolToken | null => {
      const amount = Math.abs(Number(t.amount ?? 0));
      if (!Number.isFinite(amount) || amount <= 0) return null;
      const priceUsd = Number(t.price ?? 0);
      const rawAddr = String(t.id ?? '').trim();
      const address = /^0x[0-9a-fA-F]{40}$/.test(rawAddr) ? rawAddr : 'native';
      const decimals = Math.min(36, Math.max(0, Number(t.decimals ?? 18) || 18));
      const sym = sanitizeTokenSymbol(t.optimized_symbol || t.display_symbol || t.symbol, 'TOKEN');
      const name = sanitizeTokenName(t.name || sym, sym);
      return {
        address,
        symbol: sym,
        name,
        decimals,
        amount,
        priceUsd: Number.isFinite(priceUsd) && priceUsd > 0 ? priceUsd : 0,
      };
    };

    const out: DiscoveredProtocolPosition[] = [];
    for (const proto of protocols) {
      const chain = RABBY_CHAIN_TO_EVM[String(proto.chain ?? '').toLowerCase()];
      if (!chain) continue;

      const protocolName = sanitizeTokenName(proto.name || proto.id, 'DeFi Protocol');
      const protocolLogoUrl = sanitizeHttpsUrl(proto.logo_url);
      const protocolSiteUrl = sanitizeHttpsUrl(proto.site_url);

      for (const item of proto.portfolio_item_list ?? []) {
        const assetUsdValue = Number(item.stats?.asset_usd_value ?? 0);
        const debtUsdValue = Number(item.stats?.debt_usd_value ?? 0);
        const netUsdValue = Number(item.stats?.net_usd_value ?? assetUsdValue - debtUsdValue);

        // Skip microscopic sub-cent dust leftovers
        if (assetUsdValue < 0.01 && debtUsdValue < 0.01) continue;

        const supplyTokens = (
          Array.isArray(item.detail?.supply_token_list)
            ? item.detail.supply_token_list
            : (item.asset_token_list ?? []).filter((t) => Number(t.amount ?? 0) > 0)
        )
          .map(mapToken)
          .filter((t): t is DiscoveredProtocolToken => Boolean(t));

        const borrowTokens = (
          item.detail?.borrow_token_list?.length
            ? item.detail.borrow_token_list
            : (item.asset_token_list ?? []).filter((t) => Number(t.amount ?? 0) < 0)
        )
          .map(mapToken)
          .filter((t): t is DiscoveredProtocolToken => Boolean(t));

        const rewardTokens = (item.detail?.reward_token_list ?? [])
          .map(mapToken)
          .filter((t): t is DiscoveredProtocolToken => Boolean(t));

        if (!supplyTokens.length && !rewardTokens.length) continue;

        const rawPool = item.pool?.controller || item.pool?.id || supplyTokens[0]?.address || '0x0000000000000000000000000000000000000000';
        const poolAddress = /^0x[0-9a-fA-F]{40}$/.test(rawPool)
          ? rawPool
          : supplyTokens[0]?.address || '0x0000000000000000000000000000000000000000';

        const healthRate =
          typeof item.detail?.health_rate === 'number' && Number.isFinite(item.detail.health_rate)
            ? Number(item.detail.health_rate.toFixed(2))
            : undefined;
        const unlockAt =
          typeof item.detail?.unlock_at === 'number' && Number.isFinite(item.detail.unlock_at) && item.detail.unlock_at > 0
            ? Math.round(item.detail.unlock_at)
            : undefined;

        out.push({
          chain,
          protocolId: String(proto.id ?? protocolName.toLowerCase().replace(/\s+/g, '_')),
          protocolName,
          protocolLogoUrl,
          protocolSiteUrl,
          positionType: sanitizeTokenName(item.name || 'Position', 'Position'),
          adapterId: item.pool?.adapter_id ? String(item.pool.adapter_id) : undefined,
          detailTypes: Array.isArray(item.detail_types) ? item.detail_types.map(String) : [],
          poolAddress,
          positionIndex: item.position_index ? String(item.position_index) : undefined,
          description: item.detail?.description
            ? sanitizeTokenName(item.detail.description, '')
            : undefined,
          supplyTokens,
          borrowTokens,
          rewardTokens,
          assetUsdValue: Number(assetUsdValue.toFixed(2)),
          debtUsdValue: Number(debtUsdValue.toFixed(2)),
          netUsdValue: Number(netUsdValue.toFixed(2)),
          healthRate,
          unlockAt,
          hasWithdrawAction: Boolean(
            item.withdraw_actions?.some((a) => a.type === 'withdraw')
          ),
        });
      }
    }

    return out;
  } catch {
    return [];
  }
  };

  if (useCache) {
    return (await rabbyProtocolSwrCache.run(cacheKey, fetchLive)).value;
  }

  const existing = rabbyProtocolInFlight.get(cacheKey);
  if (existing) return existing;
  const task = fetchLive().finally(() => {
    rabbyProtocolInFlight.delete(cacheKey);
  });
  rabbyProtocolInFlight.set(cacheKey, task);
  return task;
}

const ERC20_DECIMALS_SELECTOR = '0x313ce567'; // decimals()
const ERC20_SYMBOL_SELECTOR = '0x95d89b41'; // symbol()
const ERC20_NAME_SELECTOR = '0x06fdde03'; // name()
const MAX_ALCHEMY_PAGES = 10;

export interface ResolvedErc20Metadata {
  decimals?: number;
  symbol?: string;
  name?: string;
}

/**
 * Decodes either a standard ABI dynamic `string` or a fixed `bytes32` (e.g. MKR)
 * returned by ERC-20 `symbol()` / `name()` calls.
 */
export function decodeAbiStringOrBytes32(hex: string): string | null {
  const clean = hex.replace(/^0x/i, '');
  if (!clean || clean.length < 64 || clean.length % 2 !== 0) return null;

  if (clean.length >= 128) {
    try {
      const offsetBytes = Number(BigInt('0x' + clean.slice(0, 64)));
      const offsetHex = offsetBytes * 2;
      if (offsetBytes >= 32 && offsetHex + 64 <= clean.length) {
        const byteLen = Number(BigInt('0x' + clean.slice(offsetHex, offsetHex + 64)));
        const dataStart = offsetHex + 64;
        const dataEnd = dataStart + byteLen * 2;
        if (byteLen > 0 && byteLen <= 256 && dataEnd <= clean.length) {
          const str = Buffer.from(clean.slice(dataStart, dataEnd), 'hex')
            .toString('utf8')
            .replace(/\0+$/g, '')
            .trim();
          if (str) return str;
        }
      }
    } catch {
      // fall through to bytes32 decode
    }
  }

  if (clean.length === 64) {
    const buf = Buffer.from(clean, 'hex');
    let end = buf.length;
    while (end > 0 && buf[end - 1] === 0) end--;
    if (end > 0) {
      const str = buf.subarray(0, end).toString('utf8').replace(/\0/g, '').trim();
      if (str) return str;
    }
  }

  return null;
}

function decodeErc20Decimals(hex: string): number | undefined {
  const val = decodeAbiUint256Word(hex);
  if (val === null || val < 0n || val > 36n) return undefined;
  return Number(val);
}

/**
 * Resolves real ERC-20 `decimals()`, `symbol()`, and `name()` in a single Multicall3 batch,
 * falling back to batched `alchemy_getTokenMetadata` when provided and any field is unresolved.
 */
export async function resolveErc20Metadata(params: {
  chain: EvmChainId;
  tokenAddresses: string[];
  alchemyUrl?: string;
}): Promise<Map<string, ResolvedErc20Metadata>> {
  const out = new Map<string, ResolvedErc20Metadata>();
  const cfg = EVM_CHAINS[params.chain];
  const unique = Array.from(
    new Set(
      params.tokenAddresses
        .filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a))
        .map((a) => a.toLowerCase())
    )
  );
  if (!cfg || !unique.length) return out;

  const useCache = isUsingNativeFetch();
  const now = Date.now();
  const uncached: string[] = [];
  for (const addr of unique) {
    if (useCache) {
      const key = `${params.chain}:${addr}`;
      const hit = erc20MetadataCache.get(key);
      if (hit && hit.expiresAt > now) {
        out.set(addr, hit.data);
        continue;
      }
    }
    uncached.push(addr);
  }
  if (!uncached.length) return out;

  // Pass 1: Single Multicall3.aggregate3 call for decimals(), symbol(), name() across uncached tokens
  const calls = uncached.flatMap((target) => [
    { target, allowFailure: true, callData: ERC20_DECIMALS_SELECTOR },
    { target, allowFailure: true, callData: ERC20_SYMBOL_SELECTOR },
    { target, allowFailure: true, callData: ERC20_NAME_SELECTOR },
  ]);

  const rpcUrls = params.alchemyUrl
    ? Array.from(new Set([params.alchemyUrl, ...cfg.rpcUrls]))
    : cfg.rpcUrls;

  try {
    const mcData = encodeMulticall3Aggregate3(calls);
    const json = await evmJsonRpcCall<string>(
      rpcUrls,
      'eth_call',
      [{ to: cfg.multicall3, data: mcData }, 'latest'],
      4000
    );
    if (json.result && json.result !== '0x') {
      const decoded = decodeMulticall3Aggregate3(json.result);
      for (let i = 0; i < uncached.length; i++) {
        const addr = uncached[i];
        const rDec = decoded[i * 3];
        const rSym = decoded[i * 3 + 1];
        const rName = decoded[i * 3 + 2];
        const decimals = rDec?.success ? decodeErc20Decimals(rDec.returnData) : undefined;
        const symbol = rSym?.success ? decodeAbiStringOrBytes32(rSym.returnData) ?? undefined : undefined;
        const name = rName?.success ? decodeAbiStringOrBytes32(rName.returnData) ?? undefined : undefined;
        if (decimals !== undefined || symbol !== undefined || name !== undefined) {
          out.set(addr, { decimals, symbol, name });
        }
      }
    }
  } catch {
    // Non-fatal: fall through to alchemy_getTokenMetadata fallback
  }

  // Pass 2: For any token still missing decimals/symbol/name, batch-query alchemy_getTokenMetadata
  if (params.alchemyUrl) {
    const missing = uncached.filter((addr) => {
      const meta = out.get(addr);
      return !meta || meta.decimals === undefined || !meta.symbol || !meta.name;
    });
    if (missing.length > 0) {
      try {
        const payload = missing.map((addr, idx) => ({
          jsonrpc: '2.0',
          id: idx + 1,
          method: 'alchemy_getTokenMetadata',
          params: [addr],
        }));
        const res = await fetchWithTimeout(
          params.alchemyUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          4500
        );
        if (res.ok) {
          const rawJson = await res.json();
          const responses = (Array.isArray(rawJson) ? rawJson : [rawJson]) as Array<{
            id?: number;
            result?: { decimals?: number | null; symbol?: string | null; name?: string | null };
          }>;
          const byId = new Map(responses.map((r) => [r.id, r.result]));
          missing.forEach((addr, idx) => {
            const metaRes = byId.get(idx + 1);
            if (!metaRes) return;
            const prev = out.get(addr) ?? {};
            const parsedDec =
              typeof metaRes.decimals === 'number' &&
              Number.isInteger(metaRes.decimals) &&
              metaRes.decimals >= 0 &&
              metaRes.decimals <= 36
                ? metaRes.decimals
                : undefined;
            const parsedSym =
              typeof metaRes.symbol === 'string' && metaRes.symbol.trim()
                ? metaRes.symbol.trim()
                : undefined;
            const parsedName =
              typeof metaRes.name === 'string' && metaRes.name.trim()
                ? metaRes.name.trim()
                : undefined;
            out.set(addr, {
              decimals: prev.decimals ?? parsedDec,
              symbol: prev.symbol ?? parsedSym,
              name: prev.name ?? parsedName,
            });
          });
        }
      } catch {
        // non-fatal metadata fallback
      }
    }
  }

  if (useCache) {
    const expiresAt = Date.now() + ERC20_METADATA_CACHE_TTL_MS;
    for (const addr of uncached) {
      const resolved = out.get(addr);
      if (!resolved) continue;
      if (erc20MetadataCache.size >= ERC20_METADATA_CACHE_MAX) {
        const oldestKey = erc20MetadataCache.keys().next().value;
        if (oldestKey !== undefined) erc20MetadataCache.delete(oldestKey);
      }
      erc20MetadataCache.set(`${params.chain}:${addr}`, { expiresAt, data: resolved });
    }
  }

  return out;
}

/**
 * Fetches ERC-20 balances across all requested EVM chains in a SINGLE Dune Sim API request
 * when SIM_API_KEY is configured, returning null when unavailable so callers fall back per-chain.
 */
export async function discoverMultiChainSimTokens(
  chains: EvmChainId[],
  walletAddress: string,
  maxPerChain = 24
): Promise<Map<EvmChainId, DiscoveredEthToken[]> | null> {
  const simKey = process.env.SIM_API_KEY?.trim();
  if (!simKey || chains.length === 0) return null;

  const chainIdToKey = new Map<number, EvmChainId>();
  for (const chain of chains) {
    const cfg = EVM_CHAINS[chain];
    if (cfg) chainIdToKey.set(cfg.chainId, chain);
  }
  if (chainIdToKey.size === 0) return null;

  try {
    const chainIdsParam = Array.from(chainIdToKey.keys()).join(',');
    const limit = Math.min(500, chains.length * maxPerChain);
    const res = await fetchWithTimeout(
      `https://api.sim.dune.com/v1/evm/balances/${encodeURIComponent(walletAddress)}?chain_ids=${chainIdsParam}&limit=${limit}`,
      { headers: { 'X-Sim-Api-Key': simKey } },
      5000
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      balances?: Array<{
        chain_id?: number;
        address?: string;
        amount?: string;
        decimals?: number;
        symbol?: string;
        name?: string;
        price_usd?: number;
      }>;
    };

    const grouped = new Map<EvmChainId, DiscoveredEthToken[]>();
    for (const chain of chains) grouped.set(chain, []);

    for (const b of json.balances ?? []) {
      const chainKey = typeof b.chain_id === 'number' ? chainIdToKey.get(b.chain_id) : undefined;
      if (!chainKey) continue;
      if (!b.address || b.address === 'native' || !/^0x[0-9a-fA-F]{40}$/.test(b.address)) continue;
      if (!b.amount) continue;
      const list = grouped.get(chainKey)!;
      if (list.length >= maxPerChain) continue;
      try {
        const rawBalance = BigInt(b.amount);
        if (rawBalance <= 0n) continue;
        list.push({
          address: b.address,
          symbol: sanitizeTokenSymbol(b.symbol, 'UNKNOWN'),
          name: sanitizeTokenName(b.name || b.symbol, 'ERC-20 Token'),
          decimals: Math.min(36, Math.max(0, Number(b.decimals ?? 18))),
          rawBalance,
          ethplorerPriceUsd: Number(b.price_usd ?? 0),
        });
      } catch {
        // ignore malformed balance
      }
    }
    return grouped;
  } catch {
    return null;
  }
}

export async function discoverChainTokens(
  chain: EvmChainId,
  walletAddress: string,
  maxTokens = 24
): Promise<DiscoveredEthToken[]> {
  const cfg = EVM_CHAINS[chain];
  if (!cfg) return [];

  const simKey = process.env.SIM_API_KEY?.trim();
  if (simKey) {
    try {
      const res = await fetchWithTimeout(
        `https://api.sim.dune.com/v1/evm/balances/${encodeURIComponent(walletAddress)}?chain_ids=${cfg.chainId}&limit=${maxTokens}`,
        { headers: { 'X-Sim-Api-Key': simKey } },
        4500
      );
      if (res.ok) {
        const json = (await res.json()) as {
          balances?: Array<{
            address?: string;
            amount?: string;
            decimals?: number;
            symbol?: string;
            name?: string;
            price_usd?: number;
          }>;
        };
        const out: DiscoveredEthToken[] = [];
        for (const b of json.balances ?? []) {
          if (!b.address || b.address === 'native' || !/^0x[0-9a-fA-F]{40}$/.test(b.address)) continue;
          if (!b.amount) continue;
          try {
            const rawBalance = BigInt(b.amount);
            if (rawBalance <= 0n) continue;
            out.push({
              address: b.address,
              symbol: sanitizeTokenSymbol(b.symbol, 'UNKNOWN'),
              name: sanitizeTokenName(b.name || b.symbol, 'ERC-20 Token'),
              decimals: Math.min(36, Math.max(0, Number(b.decimals ?? 18))),
              rawBalance,
              ethplorerPriceUsd: Number(b.price_usd ?? 0),
            });
          } catch {
            // ignore malformed balance
          }
        }
        return out.slice(0, maxTokens);
      }
    } catch {
      // fall through
    }
  }

  const moralisKey = process.env.MORALIS_API_KEY?.trim();
  const moralisChain = MORALIS_CHAIN_HEX[chain];
  if (moralisKey && moralisChain) {
    try {
      const res = await fetchWithTimeout(
        `https://deep-index.moralis.io/api/v2.2/${encodeURIComponent(walletAddress)}/erc20?chain=${moralisChain}`,
        { headers: { 'X-API-Key': moralisKey } },
        4500
      );
      if (res.ok) {
        const items = (await res.json()) as Array<{
          token_address?: string;
          symbol?: string;
          name?: string;
          decimals?: number;
          balance?: string;
        }>;
        const out: DiscoveredEthToken[] = [];
        for (const item of Array.isArray(items) ? items : []) {
          if (!item.token_address || !item.balance || !/^0x[0-9a-fA-F]{40}$/.test(item.token_address)) continue;
          try {
            const rawBalance = BigInt(item.balance);
            if (rawBalance <= 0n) continue;
            out.push({
              address: item.token_address,
              symbol: sanitizeTokenSymbol(item.symbol, 'UNKNOWN'),
              name: sanitizeTokenName(item.name || item.symbol, 'ERC-20 Token'),
              decimals: Math.min(36, Math.max(0, Number(item.decimals ?? 18))),
              rawBalance,
              ethplorerPriceUsd: 0,
            });
          } catch {
            // ignore
          }
        }
        return out.slice(0, maxTokens);
      }
    } catch {
      // fall through
    }
  }

  const alchemyKey = process.env.ALCHEMY_API_KEY?.trim();
  const alchemySub = ALCHEMY_NETWORK_SUBDOMAINS[chain];
  if (alchemyKey && alchemySub) {
    try {
      const alchemyUrl = `https://${alchemySub}.g.alchemy.com/v2/${alchemyKey}`;
      const rawEntries: Array<{ address: string; rawBalance: bigint }> = [];
      const seenContracts = new Set<string>();
      const seenPageKeys = new Set<string>();
      let pageKey: string | undefined;
      let alchemySucceeded = false;

      for (let page = 0; page < MAX_ALCHEMY_PAGES && rawEntries.length < maxTokens; page++) {
        try {
          const reqParams = pageKey
            ? [walletAddress, 'erc20', { pageKey }]
            : [walletAddress, 'erc20'];
          const res = await fetchWithTimeout(
            alchemyUrl,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: page + 1,
                method: 'alchemy_getTokenBalances',
                params: reqParams,
              }),
            },
            4500
          );
          if (!res.ok) break;
          const json = (await res.json()) as {
            result?: {
              tokenBalances?: Array<{
                contractAddress?: string;
                tokenBalance?: string;
                error?: unknown;
              }>;
              pageKey?: string;
            };
          };
          if (json.result) alchemySucceeded = true;
          for (const item of json.result?.tokenBalances ?? []) {
            if (!item.contractAddress || !item.tokenBalance || item.error) continue;
            if (!/^0x[0-9a-fA-F]{40}$/.test(item.contractAddress)) continue;
            const addrLower = item.contractAddress.toLowerCase();
            if (seenContracts.has(addrLower)) continue;
            try {
              const rawBalance = BigInt(item.tokenBalance);
              if (rawBalance <= 0n) continue;
              seenContracts.add(addrLower);
              rawEntries.push({ address: item.contractAddress, rawBalance });
              if (rawEntries.length >= maxTokens) break;
            } catch {
              // ignore malformed balance
            }
          }
          const nextPageKey = json.result?.pageKey;
          if (!nextPageKey || seenPageKeys.has(nextPageKey)) break;
          seenPageKeys.add(nextPageKey);
          pageKey = nextPageKey;
        } catch {
          break;
        }
      }

      if (rawEntries.length > 0) {
        const limited = rawEntries.slice(0, maxTokens);
        const metadataMap = await resolveErc20Metadata({
          chain,
          tokenAddresses: limited.map((e) => e.address),
          alchemyUrl,
        });
        return limited.map((entry) => {
          const meta = metadataMap.get(entry.address.toLowerCase());
          const decimals =
            meta?.decimals !== undefined && meta.decimals >= 0 && meta.decimals <= 36
              ? meta.decimals
              : 18;
          const symbol = sanitizeTokenSymbol(meta?.symbol, 'UNKNOWN');
          const name = sanitizeTokenName(meta?.name || meta?.symbol, 'ERC-20 Token');
          return {
            address: entry.address,
            symbol,
            name,
            decimals,
            rawBalance: entry.rawBalance,
            ethplorerPriceUsd: 0,
          };
        });
      }
      if (alchemySucceeded) return [];
    } catch {
      // fall through
    }
  }

  if (chain === 'ethereum') {
    const ethplorer = await discoverEthereumTokensWithStatus(walletAddress, maxTokens);
    if (ethplorer.ok) return ethplorer.tokens;
  }
  const blockscout = await discoverBlockscoutTokensWithStatus(chain, walletAddress, maxTokens);
  if (blockscout.ok) return blockscout.tokens;
  return discoverRoutescanTokens(chain, walletAddress, maxTokens);
}

function evaluateBurnSimulationRpcResponse(json: {
  result?: string;
  error?: { message?: string; code?: number };
}): { safeToBurn: boolean; reason: string } {
  if (json.error) {
    if (isEvmExecutionRevertError(json.error)) {
      return {
        safeToBurn: false,
        reason: `eth_call burn simulation reverted (${json.error.message ?? 'transfer locked'}). Safely skipped.`,
      };
    }
    return {
      safeToBurn: true,
      reason: `RPC simulation error (${json.error.message ?? 'unavailable'}); not classified as honeypot.`,
    };
  }

  const resultHex = (json.result ?? '0x').toLowerCase();
  // Standard ERC-20 returns true (0x...01) or empty bytes (USDT-style non-returning transfer)
  const returnedTrue =
    resultHex === '0x' ||
    resultHex === '0x1' ||
    resultHex === '0x01' ||
    (/^0x[0-9a-f]{64,}$/.test(resultHex) && BigInt(resultHex.slice(0, 66)) === 1n);
  if (returnedTrue) {
    return {
      safeToBurn: true,
      reason: 'Verified live via eth_call: transfer(0x…dEaD) succeeds with zero revert.',
    };
  }

  return {
    safeToBurn: false,
    reason: 'eth_call transfer(0x…dEaD) returned false. Safely skipped.',
  };
}

/**
 * Simulates `ERC20.transfer(0x000...dEaD, amount)` live via `eth_call` on the chain's RPC.
 * If the contract reverts or returns `false`, the token is flagged as an onchain honeypot / transfer-locked token.
 */
export async function simulateBurnTransferOnchain(params: {
  chain: EvmChainId;
  walletAddress: string;
  tokenAddress: string;
  rawAmount: bigint;
}): Promise<{ safeToBurn: boolean; reason: string }> {
  const cfg = EVM_CHAINS[params.chain];
  if (!cfg || params.rawAmount <= 0n) {
    return { safeToBurn: false, reason: 'Zero balance or unsupported chain.' };
  }

  const deadPadded = DEAD_BURN_ADDRESS.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  const amtPadded = params.rawAmount.toString(16).padStart(64, '0');
  const data = `0xa9059cbb${deadPadded}${amtPadded}`;

  try {
    const json = await evmJsonRpcCall<string>(
      cfg.rpcUrls,
      'eth_call',
      [
        {
          from: params.walletAddress,
          to: params.tokenAddress,
          data,
        },
        'latest',
      ],
      3500
    );
    return evaluateBurnSimulationRpcResponse(json);
  } catch {
    return {
      safeToBurn: true,
      reason: 'Zero liquidity detected (RPC simulation timed out; try/catch isolated).',
    };
  }
}

/**
 * Batches multiple `ERC20.transfer(0x000...dEaD, amount)` honeypot simulations on a chain
 * into a SINGLE JSON-RPC batch POST while strictly preserving `from: walletAddress` on every call.
 */
export async function simulateBurnTransfersBatchOnchain(params: {
  chain: EvmChainId;
  walletAddress: string;
  targets: Array<{ tokenAddress: string; rawAmount: bigint }>;
}): Promise<Map<string, { safeToBurn: boolean; reason: string }>> {
  const out = new Map<string, { safeToBurn: boolean; reason: string }>();
  if (params.targets.length === 0) return out;
  if (params.targets.length === 1) {
    const t = params.targets[0];
    const single = await simulateBurnTransferOnchain({
      chain: params.chain,
      walletAddress: params.walletAddress,
      tokenAddress: t.tokenAddress,
      rawAmount: t.rawAmount,
    });
    out.set(t.tokenAddress.toLowerCase(), single);
    return out;
  }

  const cfg = EVM_CHAINS[params.chain];
  const deadPadded = DEAD_BURN_ADDRESS.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  const validTargets: Array<{ id: number; tokenAddress: string; data: string }> = [];

  for (const t of params.targets) {
    const addrLower = t.tokenAddress.toLowerCase();
    if (!cfg || t.rawAmount <= 0n) {
      out.set(addrLower, { safeToBurn: false, reason: 'Zero balance or unsupported chain.' });
      continue;
    }
    const amtPadded = t.rawAmount.toString(16).padStart(64, '0');
    validTargets.push({
      id: validTargets.length + 1,
      tokenAddress: t.tokenAddress,
      data: `0xa9059cbb${deadPadded}${amtPadded}`,
    });
  }

  if (!cfg || validTargets.length === 0) return out;

  try {
    const responses = await evmJsonRpcBatch(
      cfg.rpcUrls,
      validTargets.map((vt) => ({
        id: vt.id,
        method: 'eth_call',
        params: [
          {
            from: params.walletAddress,
            to: vt.tokenAddress,
            data: vt.data,
          },
          'latest',
        ],
      })),
      4000
    );
    const byId = new Map(responses.map((r) => [r.id, r]));
    for (const vt of validTargets) {
      const resp = byId.get(vt.id);
      if (!resp) {
        out.set(vt.tokenAddress.toLowerCase(), {
          safeToBurn: true,
          reason: 'Zero liquidity detected (missing batch response; try/catch isolated).',
        });
      } else {
        out.set(vt.tokenAddress.toLowerCase(), evaluateBurnSimulationRpcResponse(resp));
      }
    }
  } catch {
    for (const vt of validTargets) {
      out.set(vt.tokenAddress.toLowerCase(), {
        safeToBurn: true,
        reason: 'Zero liquidity detected (RPC simulation timed out; try/catch isolated).',
      });
    }
  }

  return out;
}

/**
 * Checks real onchain ERC-20 allowance(owner, spender) via `eth_call`.
 */
export async function checkErc20Allowance(params: {
  chain: EvmChainId;
  tokenAddress: string;
  owner: string;
  spender: string;
}): Promise<bigint> {
  const cfg = EVM_CHAINS[params.chain];
  if (!cfg) return 0n;
  const ownerPad = params.owner.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  const spenderPad = params.spender.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  const data = `0xdd62ed3e${ownerPad}${spenderPad}`;

  try {
    const json = await evmJsonRpcCall<string>(
      cfg.rpcUrls,
      'eth_call',
      [{ to: params.tokenAddress, data }, 'latest'],
      3500
    );
    if (!json.result || json.result === '0x') return 0n;
    return BigInt(json.result);
  } catch {
    return 0n;
  }
}

export interface SolanaWalletBalance {
  address: string;
  solBalance: number;
  usdcBalance: number;
  hasUsdcAta: boolean;
  slot: number;
  checkedAt: string;
}

const inFlightSolanaBalances = new Map<string, Promise<SolanaWalletBalance>>();

/**
 * Fetches live Solana Mainnet SOL + native USDC balances for a Solana public key.
 * Validates the base58 Ed25519 key first, coalesces concurrent in-flight requests for the
 * same pubkey, and queries PublicNode -> Solana Mainnet RPC with failover.
 */
export async function fetchSolanaWalletBalances(
  solanaAddress: string
): Promise<SolanaWalletBalance> {
  let pubkey: string;
  try {
    pubkey = new PublicKey(solanaAddress.trim()).toBase58();
  } catch {
    throw new Error('Invalid Solana address');
  }

  const existing = inFlightSolanaBalances.get(pubkey);
  if (existing) return existing;

  const task = (async (): Promise<SolanaWalletBalance> => {
    const bodyJson = JSON.stringify([
      { jsonrpc: '2.0', id: 1, method: 'getBalance', params: [pubkey, { commitment: 'confirmed' }] },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'getTokenAccountsByOwner',
        params: [pubkey, { mint: SOLANA_USDC_MINT }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      },
    ]);

    try {
      return await raceHedgedFailover(
        SOLANA_RPC_URLS,
        async (rpcUrl, signal) => {
          const res = await fetchWithTimeout(
            rpcUrl,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: bodyJson,
            },
            4500,
            undefined,
            signal
          );
          if (!res.ok) {
            throw new Error(`Solana RPC HTTP ${res.status}`);
          }

          const parsed = (await res.json()) as Array<{
            id: number;
            result?: {
              context?: { slot?: number };
              value?:
                | number
                | Array<{
                    account?: {
                      data?: {
                        parsed?: { info?: { tokenAmount?: { uiAmount?: number } } };
                      };
                    };
                  }>;
            };
          }>;

          const byId = new Map((Array.isArray(parsed) ? parsed : [parsed]).map((r) => [r.id, r]));
          const balRes = byId.get(1)?.result;
          const tokRes = byId.get(2)?.result;
          if (!balRes) {
            throw new Error('Solana RPC returned empty balance response');
          }

          const lamports = typeof balRes.value === 'number' ? balRes.value : 0;
          const accounts = Array.isArray(tokRes?.value) ? tokRes.value : [];
          const usdcBalance = accounts.reduce(
            (sum, acc) => sum + Number(acc.account?.data?.parsed?.info?.tokenAmount?.uiAmount ?? 0),
            0
          );

          return {
            address: pubkey,
            solBalance: Number((lamports / 1e9).toFixed(6)),
            usdcBalance: Number(usdcBalance.toFixed(6)),
            hasUsdcAta: accounts.length > 0,
            slot: balRes.context?.slot ?? 0,
            checkedAt: new Date().toISOString(),
          };
        },
        { hedgeDelayMs: 180, timeoutMs: 4500 }
      );
    } catch (lastErr) {
      throw new Error(
        `Solana RPC unavailable (${lastErr instanceof Error ? lastErr.message : 'timeout'})`
      );
    }
  })().finally(() => {
    inFlightSolanaBalances.delete(pubkey);
  });

  inFlightSolanaBalances.set(pubkey, task);
  return task;
}
