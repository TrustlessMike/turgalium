import type { IncomingMessage } from 'node:http';
import { scanReclaimableSolanaRent } from '../bridge/solana-rent.js';
import {
  buildSolanaSplDustSweepPlan,
  DUST_SWEEP_TARGETS,
  MAX_ALLOWED_DUST_SWEEP_TOKENS,
  scanSolanaSplDust,
  type DustSweepTokenInput,
  type SolanaDustTargetAsset,
} from '../solana/spl-dust.js';
import {
  buildSolanaYieldParkPlan,
  listSolanaYieldStrategies,
  type SolanaYieldStrategyId,
} from '../solana/yield-park.js';
import {
  fetchSolanaOverview,
  type SolanaOverviewResult,
} from '../solana/overview.js';
import {
  fetchSolanaPositionMonitor,
  validateSolanaMonitorAddress,
  type SolanaIncomingTransferInput,
} from '../solana/position-monitor.js';
import { fetchSolanaOpportunities } from '../solana/opportunities.js';
import type { InFlightCoalescer } from './cache.js';

const MAX_SOLANA_JSON_BODY_BYTES = 32_768; // 32 KiB strict cap for Solana rent/yield/dust endpoints

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export interface SolanaRouteContext {
  method: string;
  pathname: string;
  url: URL;
  req: IncomingMessage;
  reply: (status: number, payload: unknown) => void;
  readJsonBody: <T>(req: IncomingMessage, maxBytes?: number) => Promise<T>;
  overviewCoalescer?: InFlightCoalescer<string, SolanaOverviewResult>;
}

/**
 * Modular HTTP routes for Solana post-arrival capital efficiency & live position monitoring:
 *  - GET  /api/solana/yield-strategies
 *  - GET  /api/solana/positions
 *  - POST /api/solana/positions
 *  - POST /api/solana/overview
 *  - POST /api/solana/rent-scan
 *  - POST /api/solana/yield-park
 *  - POST /api/solana/dust-scan
 *  - POST /api/solana/dust-sweep
 */
export async function handleSolanaRoutes(ctx: SolanaRouteContext): Promise<boolean> {
  const { method, pathname, url, req, reply, readJsonBody, overviewCoalescer } = ctx;

  if (method === 'GET' && pathname === '/api/solana/yield-strategies') {
    reply(200, {
      strategies: listSolanaYieldStrategies(),
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/solana/opportunities') {
    const rawAddr =
      url.searchParams.get('address') ??
      url.searchParams.get('ownerAddress') ??
      url.searchParams.get('solanaAddress') ??
      '';
    let cleanAddress: string | undefined;
    if (rawAddr.trim()) {
      try {
        cleanAddress = validateSolanaMonitorAddress(rawAddr);
      } catch (err) {
        reply(400, {
          error:
            err instanceof Error
              ? err.message
              : 'address must be a valid Solana base58 public key.',
        });
        return true;
      }
    }

    let minTvlUsd: number | undefined;
    const rawMinTvl = url.searchParams.get('minTvlUsd');
    if (rawMinTvl !== null && rawMinTvl.trim() !== '') {
      const parsed = Number(rawMinTvl);
      if (!Number.isFinite(parsed) || parsed < 100_000 || parsed > 500_000_000) {
        reply(400, { error: 'minTvlUsd must be a finite number between 100000 and 500000000.' });
        return true;
      }
      minTvlUsd = parsed;
    }

    const refreshParam = (url.searchParams.get('refresh') ?? '').trim().toLowerCase();
    const refresh = refreshParam === '1' || refreshParam === 'true';

    try {
      const result = await fetchSolanaOpportunities({
        address: cleanAddress,
        refresh,
        minTvlUsd,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana opportunities.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/opportunities') {
    const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
    if (!isPlainRecord(rawBody)) {
      reply(400, { error: 'Request body must be a JSON object.' });
      return true;
    }
    const rawAddr =
      rawBody.address !== undefined
        ? rawBody.address
        : rawBody.ownerAddress !== undefined
        ? rawBody.ownerAddress
        : rawBody.solanaAddress;
    let cleanAddress: string | undefined;
    if (rawAddr !== undefined && rawAddr !== null) {
      if (typeof rawAddr !== 'string') {
        reply(400, { error: 'address must be a valid Solana base58 string.' });
        return true;
      }
      if (rawAddr.trim() !== '') {
        try {
          cleanAddress = validateSolanaMonitorAddress(rawAddr);
        } catch (err) {
          reply(400, {
            error:
              err instanceof Error
                ? err.message
                : 'address must be a valid Solana base58 public key.',
          });
          return true;
        }
      }
    }
    if (rawBody.refresh !== undefined && typeof rawBody.refresh !== 'boolean') {
      reply(400, { error: 'refresh must be a boolean.' });
      return true;
    }
    let minTvlUsd: number | undefined;
    if (rawBody.minTvlUsd !== undefined) {
      if (
        typeof rawBody.minTvlUsd !== 'number' ||
        !Number.isFinite(rawBody.minTvlUsd) ||
        rawBody.minTvlUsd < 100_000 ||
        rawBody.minTvlUsd > 500_000_000
      ) {
        reply(400, { error: 'minTvlUsd must be a finite number between 100000 and 500000000.' });
        return true;
      }
      minTvlUsd = rawBody.minTvlUsd;
    }

    try {
      const result = await fetchSolanaOpportunities({
        address: cleanAddress,
        refresh: rawBody.refresh === true,
        minTvlUsd,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana opportunities.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/solana/positions') {
    const rawAddr =
      url.searchParams.get('address') ??
      url.searchParams.get('ownerAddress') ??
      url.searchParams.get('solanaAddress') ??
      '';
    let cleanAddress: string;
    try {
      cleanAddress = validateSolanaMonitorAddress(rawAddr);
    } catch (err) {
      reply(400, {
        error: err instanceof Error ? err.message : 'address must be a valid Solana base58 public key.',
      });
      return true;
    }

    let dustMaxUsd: number | undefined;
    const rawDustMax = url.searchParams.get('dustMaxUsd');
    if (rawDustMax !== null && rawDustMax.trim() !== '') {
      const parsed = Number(rawDustMax);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 5_000) {
        reply(400, { error: 'dustMaxUsd must be a finite number between 0 and 5000.' });
        return true;
      }
      dustMaxUsd = parsed;
    }

    const refreshParam = (url.searchParams.get('refresh') ?? '').trim().toLowerCase();
    const refresh = refreshParam === '1' || refreshParam === 'true';

    const includeEmptyParam = (url.searchParams.get('includeEmptyAccounts') ?? '').trim().toLowerCase();
    const includeEmptyAccounts =
      includeEmptyParam === '0' || includeEmptyParam === 'false' ? false : true;

    const rawTxHashes = url.searchParams.get('txHashes');
    let recentTxHashes: string[] | undefined;
    if (rawTxHashes && rawTxHashes.trim()) {
      const parts = rawTxHashes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length > 10) {
        reply(400, { error: 'txHashes accepts at most 10 Solana transaction signatures.' });
        return true;
      }
      recentTxHashes = parts;
    }

    try {
      const result = await fetchSolanaPositionMonitor({
        address: cleanAddress,
        refresh,
        dustMaxUsd,
        includeEmptyAccounts,
        recentTxHashes,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana positions.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/positions') {
    const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
    if (!isPlainRecord(rawBody)) {
      reply(400, { error: 'Request body must be a JSON object.' });
      return true;
    }

    const rawAddr =
      rawBody.address !== undefined
        ? rawBody.address
        : rawBody.ownerAddress !== undefined
        ? rawBody.ownerAddress
        : rawBody.solanaAddress;
    let cleanAddress: string;
    try {
      cleanAddress = validateSolanaMonitorAddress(rawAddr);
    } catch (err) {
      reply(400, {
        error: err instanceof Error ? err.message : 'address must be a valid Solana base58 public key.',
      });
      return true;
    }

    if (rawBody.refresh !== undefined && typeof rawBody.refresh !== 'boolean') {
      reply(400, { error: 'refresh must be a boolean.' });
      return true;
    }
    if (
      rawBody.includeEmptyAccounts !== undefined &&
      typeof rawBody.includeEmptyAccounts !== 'boolean'
    ) {
      reply(400, { error: 'includeEmptyAccounts must be a boolean.' });
      return true;
    }
    if (rawBody.dustMaxUsd !== undefined) {
      if (
        typeof rawBody.dustMaxUsd !== 'number' ||
        !Number.isFinite(rawBody.dustMaxUsd) ||
        rawBody.dustMaxUsd <= 0 ||
        rawBody.dustMaxUsd > 5_000
      ) {
        reply(400, { error: 'dustMaxUsd must be a finite number between 0 and 5000.' });
        return true;
      }
    }

    let recentTxHashes: string[] | undefined;
    if (rawBody.recentTxHashes !== undefined) {
      if (
        !Array.isArray(rawBody.recentTxHashes) ||
        rawBody.recentTxHashes.length > 10 ||
        !rawBody.recentTxHashes.every((s) => typeof s === 'string')
      ) {
        reply(400, {
          error: 'recentTxHashes must be an array of at most 10 Solana signature strings.',
        });
        return true;
      }
      recentTxHashes = rawBody.recentTxHashes as string[];
    }

    let incomingTransfers: SolanaIncomingTransferInput[] | undefined;
    if (rawBody.incomingTransfers !== undefined) {
      if (
        !Array.isArray(rawBody.incomingTransfers) ||
        rawBody.incomingTransfers.length > 20 ||
        !rawBody.incomingTransfers.every((item) => isPlainRecord(item))
      ) {
        reply(400, {
          error: 'incomingTransfers must be an array of at most 20 transfer objects.',
        });
        return true;
      }
      incomingTransfers = rawBody.incomingTransfers as SolanaIncomingTransferInput[];
    }

    try {
      const result = await fetchSolanaPositionMonitor({
        address: cleanAddress,
        refresh: rawBody.refresh === true,
        dustMaxUsd: rawBody.dustMaxUsd as number | undefined,
        includeEmptyAccounts: rawBody.includeEmptyAccounts as boolean | undefined,
        recentTxHashes,
        incomingTransfers,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana positions.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/overview') {
    const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
    if (!isPlainRecord(rawBody)) {
      reply(400, { error: 'Request body must be a JSON object.' });
      return true;
    }

    const rawAddr =
      rawBody.address !== undefined
        ? rawBody.address
        : rawBody.ownerAddress !== undefined
        ? rawBody.ownerAddress
        : rawBody.solanaAddress;
    const address = typeof rawAddr === 'string' ? rawAddr.trim() : '';
    if (!address) {
      reply(400, { error: 'address must be a non-empty Solana base58 public key.' });
      return true;
    }

    if (
      rawBody.dustMaxUsd !== undefined &&
      (typeof rawBody.dustMaxUsd !== 'number' || !Number.isFinite(rawBody.dustMaxUsd))
    ) {
      reply(400, { error: 'dustMaxUsd must be a finite number.' });
      return true;
    }

    let dustOutputAsset: 'USDC' | 'SOL' = 'USDC';
    if (rawBody.dustOutputAsset !== undefined) {
      const norm =
        typeof rawBody.dustOutputAsset === 'string'
          ? rawBody.dustOutputAsset.trim().toUpperCase()
          : '';
      if (norm !== 'USDC' && norm !== 'SOL') {
        reply(400, { error: "dustOutputAsset must be 'USDC' or 'SOL'." });
        return true;
      }
      dustOutputAsset = norm;
    }

    const dustMaxUsd = rawBody.dustMaxUsd as number | undefined;
    const refresh = rawBody.refresh === true;
    const cacheKey = `${address}:${dustMaxUsd ?? 50}:${dustOutputAsset}`;

    try {
      const overview = overviewCoalescer
        ? (
            await overviewCoalescer.run(
              cacheKey,
              () =>
                fetchSolanaOverview({
                  address,
                  dustMaxUsd,
                  dustOutputAsset,
                  refresh,
                }),
              {
                refresh,
                cachePredicate: (res) => !res.rpcUnavailable,
              }
            )
          ).value
        : await fetchSolanaOverview({
            address,
            dustMaxUsd,
            dustOutputAsset,
            refresh,
          });
      reply(200, overview);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana overview.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/rent-scan') {
    const body = await readJsonBody<{
      ownerAddress?: string;
      solanaAddress?: string;
      includeUnsignedTx?: boolean;
      recentBlockhash?: string;
      computeUnitPriceMicroLamports?: number;
      solPriceUsd?: number;
      skipPriceFetch?: boolean;
      maxAccountsPerTx?: number;
    }>(req, MAX_SOLANA_JSON_BODY_BYTES);

    const rawOwner = body.ownerAddress !== undefined ? body.ownerAddress : body.solanaAddress;
    const ownerAddress = typeof rawOwner === 'string' ? rawOwner.trim() : '';
    if (!ownerAddress) {
      reply(400, { error: 'ownerAddress must be a non-empty string.' });
      return true;
    }

    try {
      const scan = await scanReclaimableSolanaRent(ownerAddress, {
        includeUnsignedTx: Boolean(body.includeUnsignedTx),
        recentBlockhash: body.recentBlockhash,
        computeUnitPriceMicroLamports: body.computeUnitPriceMicroLamports,
        solPriceUsd: body.solPriceUsd,
        skipPriceFetch: body.skipPriceFetch,
        maxAccountsPerTx: body.maxAccountsPerTx,
      });
      reply(200, scan);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to scan reclaimable Solana rent.';
      const isValidationError =
        /invalid|required|must be|refusing|cannot|duplicate|unsupported|non-empty|frozen|exceeds/i.test(
          msg
        );
      reply(isValidationError ? 400 : 503, {
        ...(isValidationError ? {} : { rpcUnavailable: true }),
        error: msg,
      });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/yield-park') {
    const body = await readJsonBody<{
      ownerAddress?: string;
      solanaAddress?: string;
      totalUsdcAmount?: number;
      amountUsdc?: number;
      preservePct?: number;
      strategy?: SolanaYieldStrategyId;
      slippageBps?: number;
      buildTransaction?: boolean;
      priorityFeeMicroLamports?: number;
      fetchLiveApy?: boolean;
    }>(req, MAX_SOLANA_JSON_BODY_BYTES);

    const rawOwner = body.ownerAddress !== undefined ? body.ownerAddress : body.solanaAddress;
    const ownerAddress = typeof rawOwner === 'string' ? rawOwner.trim() : '';
    const totalUsdcAmount = body.totalUsdcAmount ?? body.amountUsdc;

    if (!ownerAddress) {
      reply(400, { error: 'ownerAddress must be a non-empty string.' });
      return true;
    }
    if (totalUsdcAmount === undefined) {
      reply(400, { error: 'totalUsdcAmount is required.' });
      return true;
    }

    try {
      const plan = await buildSolanaYieldParkPlan({
        ownerAddress,
        totalUsdcAmount,
        preservePct: body.preservePct,
        strategy: body.strategy,
        slippageBps: body.slippageBps,
        buildTransaction: Boolean(body.buildTransaction),
        priorityFeeMicroLamports: body.priorityFeeMicroLamports,
        fetchLiveApy: body.fetchLiveApy,
      });
      reply(200, plan);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build Solana yield parking plan.';
      const isUpstreamError = /jupiter swap (quote|transaction build) failed/i.test(msg);
      reply(isUpstreamError ? 502 : 400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/dust-scan') {
    const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
    if (!isPlainRecord(rawBody)) {
      reply(400, { error: 'Request body must be a JSON object.' });
      return true;
    }

    const rawOwner =
      rawBody.ownerAddress !== undefined ? rawBody.ownerAddress : rawBody.solanaAddress;
    const ownerAddress = typeof rawOwner === 'string' ? rawOwner.trim() : '';
    if (!ownerAddress) {
      reply(400, { error: 'ownerAddress must be a non-empty string.' });
      return true;
    }

    if (
      rawBody.maxDustUsd !== undefined &&
      (typeof rawBody.maxDustUsd !== 'number' || !Number.isFinite(rawBody.maxDustUsd))
    ) {
      reply(400, { error: 'maxDustUsd must be a finite number.' });
      return true;
    }
    if (
      rawBody.minDustUsd !== undefined &&
      (typeof rawBody.minDustUsd !== 'number' || !Number.isFinite(rawBody.minDustUsd))
    ) {
      reply(400, { error: 'minDustUsd must be a finite number.' });
      return true;
    }
    if (rawBody.includeUnpriced !== undefined && typeof rawBody.includeUnpriced !== 'boolean') {
      reply(400, { error: 'includeUnpriced must be a boolean.' });
      return true;
    }
    if (
      rawBody.solPriceUsd !== undefined &&
      (typeof rawBody.solPriceUsd !== 'number' || !Number.isFinite(rawBody.solPriceUsd))
    ) {
      reply(400, { error: 'solPriceUsd must be a finite positive number.' });
      return true;
    }
    if (rawBody.skipPriceFetch !== undefined && typeof rawBody.skipPriceFetch !== 'boolean') {
      reply(400, { error: 'skipPriceFetch must be a boolean.' });
      return true;
    }

    try {
      const scan = await scanSolanaSplDust(ownerAddress, {
        maxDustUsd: rawBody.maxDustUsd as number | undefined,
        minDustUsd: rawBody.minDustUsd as number | undefined,
        includeUnpriced: rawBody.includeUnpriced as boolean | undefined,
        solPriceUsd: rawBody.solPriceUsd as number | undefined,
        skipPriceFetch: rawBody.skipPriceFetch as boolean | undefined,
      });
      reply(200, scan);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to scan Solana SPL dust.';
      const isValidationError =
        /invalid|required|must be|refusing|cannot|duplicate|unsupported|non-empty|frozen|exceeds|protected/i.test(
          msg
        );
      reply(isValidationError ? 400 : 503, {
        ...(isValidationError ? {} : { rpcUnavailable: true }),
        error: msg,
      });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/dust-sweep') {
    const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
    if (!isPlainRecord(rawBody)) {
      reply(400, { error: 'Request body must be a JSON object.' });
      return true;
    }

    const rawOwner =
      rawBody.ownerAddress !== undefined ? rawBody.ownerAddress : rawBody.solanaAddress;
    const ownerAddress = typeof rawOwner === 'string' ? rawOwner.trim() : '';
    if (!ownerAddress) {
      reply(400, { error: 'ownerAddress must be a non-empty string.' });
      return true;
    }

    let targetAsset: SolanaDustTargetAsset = 'usdc';
    if (rawBody.targetAsset !== undefined) {
      if (
        typeof rawBody.targetAsset !== 'string' ||
        !Object.hasOwn(DUST_SWEEP_TARGETS, rawBody.targetAsset)
      ) {
        reply(400, {
          error: `Unsupported targetAsset "${String(rawBody.targetAsset)}". Allowed: usdc, sol.`,
        });
        return true;
      }
      targetAsset = rawBody.targetAsset as SolanaDustTargetAsset;
    }

    if (
      rawBody.maxDustUsd !== undefined &&
      (typeof rawBody.maxDustUsd !== 'number' || !Number.isFinite(rawBody.maxDustUsd))
    ) {
      reply(400, { error: 'maxDustUsd must be a finite number.' });
      return true;
    }
    if (
      rawBody.minDustUsd !== undefined &&
      (typeof rawBody.minDustUsd !== 'number' || !Number.isFinite(rawBody.minDustUsd))
    ) {
      reply(400, { error: 'minDustUsd must be a finite number.' });
      return true;
    }
    if (
      rawBody.slippageBps !== undefined &&
      (typeof rawBody.slippageBps !== 'number' || !Number.isInteger(rawBody.slippageBps))
    ) {
      reply(400, { error: 'slippageBps must be an integer.' });
      return true;
    }
    if (rawBody.closeAccounts !== undefined && typeof rawBody.closeAccounts !== 'boolean') {
      reply(400, { error: 'closeAccounts must be a boolean.' });
      return true;
    }
    if (rawBody.buildTransactions !== undefined && typeof rawBody.buildTransactions !== 'boolean') {
      reply(400, { error: 'buildTransactions must be a boolean.' });
      return true;
    }
    if (
      rawBody.priorityFeeMicroLamports !== undefined &&
      (typeof rawBody.priorityFeeMicroLamports !== 'number' ||
        !Number.isInteger(rawBody.priorityFeeMicroLamports))
    ) {
      reply(400, { error: 'priorityFeeMicroLamports must be an integer.' });
      return true;
    }
    if (
      rawBody.maxTokens !== undefined &&
      (typeof rawBody.maxTokens !== 'number' || !Number.isInteger(rawBody.maxTokens))
    ) {
      reply(400, { error: 'maxTokens must be an integer.' });
      return true;
    }
    if (
      rawBody.solPriceUsd !== undefined &&
      (typeof rawBody.solPriceUsd !== 'number' || !Number.isFinite(rawBody.solPriceUsd))
    ) {
      reply(400, { error: 'solPriceUsd must be a finite positive number.' });
      return true;
    }
    if (rawBody.skipPriceFetch !== undefined && typeof rawBody.skipPriceFetch !== 'boolean') {
      reply(400, { error: 'skipPriceFetch must be a boolean.' });
      return true;
    }
    if (rawBody.includeUnpriced !== undefined && typeof rawBody.includeUnpriced !== 'boolean') {
      reply(400, { error: 'includeUnpriced must be a boolean.' });
      return true;
    }

    let tokens: DustSweepTokenInput[] | undefined;
    if (rawBody.tokens !== undefined) {
      if (
        !Array.isArray(rawBody.tokens) ||
        rawBody.tokens.length === 0 ||
        rawBody.tokens.length > MAX_ALLOWED_DUST_SWEEP_TOKENS
      ) {
        reply(400, {
          error: `tokens must be a non-empty array of at most ${MAX_ALLOWED_DUST_SWEEP_TOKENS} entries.`,
        });
        return true;
      }
      for (const entry of rawBody.tokens) {
        if (!isPlainRecord(entry)) {
          reply(400, { error: 'Each entry in tokens must be a JSON object.' });
          return true;
        }
      }
      tokens = rawBody.tokens as DustSweepTokenInput[];
    }

    try {
      const plan = await buildSolanaSplDustSweepPlan({
        ownerAddress,
        targetAsset,
        tokens,
        maxDustUsd: rawBody.maxDustUsd as number | undefined,
        minDustUsd: rawBody.minDustUsd as number | undefined,
        includeUnpriced: rawBody.includeUnpriced as boolean | undefined,
        slippageBps: rawBody.slippageBps as number | undefined,
        closeAccounts: rawBody.closeAccounts as boolean | undefined,
        buildTransactions: rawBody.buildTransactions as boolean | undefined,
        priorityFeeMicroLamports: rawBody.priorityFeeMicroLamports as number | undefined,
        maxTokens: rawBody.maxTokens as number | undefined,
        solPriceUsd: rawBody.solPriceUsd as number | undefined,
        skipPriceFetch: rawBody.skipPriceFetch as boolean | undefined,
      });
      reply(200, plan);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build Solana SPL dust sweep plan.';
      const isJupiterError = /jupiter swap (quote|transaction build) failed/i.test(msg);
      const isRpcError = /solana rpc|all solana rpc endpoints failed/i.test(msg);
      if (isJupiterError) {
        reply(502, { error: msg });
      } else if (isRpcError) {
        reply(503, { rpcUnavailable: true, error: msg });
      } else {
        reply(400, { error: msg });
      }
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/broadcast') {
    const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
    if (!isPlainRecord(rawBody)) {
      reply(400, { error: 'JSON object body is required.' });
      return true;
    }
    const rawList = Array.isArray(rawBody.signedTransactionsBase64)
      ? rawBody.signedTransactionsBase64
      : typeof rawBody.signedTransactionBase64 === 'string'
      ? [rawBody.signedTransactionBase64]
      : null;
    if (!rawList || rawList.length === 0 || rawList.length > 8) {
      reply(400, { error: 'signedTransactionsBase64 must be a non-empty array of 1 to 8 signed base64 transactions.' });
      return true;
    }
    const cleanTxs: string[] = [];
    for (const item of rawList) {
      if (typeof item !== 'string') {
        reply(400, { error: 'Each signed transaction must be a base64 string.' });
        return true;
      }
      const trimmed = item.trim();
      if (
        !trimmed ||
        trimmed.length > 2736 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(trimmed)
      ) {
        reply(400, { error: 'Invalid base64 encoding in signedTransactionsBase64.' });
        return true;
      }
      const decoded = Buffer.from(trimmed, 'base64');
      if (decoded.length < 64 || decoded.length > 2048) {
        reply(400, { error: 'Signed Solana transaction byte size out of bounds (64..2048 bytes).' });
        return true;
      }
      cleanTxs.push(trimmed);
    }

    const rpcUrls = [
      process.env.SOLANA_RPC_URL?.trim(),
      process.env.SOLANA_RPC_FALLBACK_URL?.trim(),
      'https://api.mainnet-beta.solana.com',
      'https://solana-rpc.publicnode.com',
    ].filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u)));

    const sendOne = async (txBase64: string): Promise<string> => {
      let lastErr = 'All Solana RPC endpoints failed to broadcast transaction.';
      for (const rpcUrl of rpcUrls) {
        try {
          const res = await fetch(rpcUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'sendTransaction',
              params: [txBase64, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 }],
            }),
            signal: AbortSignal.timeout(8_000),
          });
          const json = (await res.json().catch(() => null)) as { result?: unknown; error?: { message?: string } } | null;
          if (res.ok && typeof json?.result === 'string' && json.result.length >= 32) {
            return json.result;
          }
          if (json?.error?.message) {
            lastErr = String(json.error.message).slice(0, 180);
            if (/simulation failed|already been processed|blockhash not found|insufficient/i.test(lastErr)) {
              break;
            }
          }
        } catch (err) {
          lastErr = err instanceof Error ? err.message : 'Solana RPC broadcast failed';
        }
      }
      throw new Error(lastErr);
    };

    const signatures: string[] = [];
    const results: Array<{ index: number; ok: boolean; signature?: string; explorerUrl?: string; error?: string }> = [];
    for (let i = 0; i < cleanTxs.length; i++) {
      try {
        const sig = await sendOne(cleanTxs[i]!);
        signatures.push(sig);
        results.push({
          index: i,
          ok: true,
          signature: sig,
          explorerUrl: `https://solscan.io/tx/${encodeURIComponent(sig)}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Broadcast failed';
        results.push({ index: i, ok: false, error: msg });
        reply(502, { ok: false, signatures, results, error: msg });
        return true;
      }
    }
    reply(200, { ok: true, count: signatures.length, signatures, results });
    return true;
  }

  return false;
}
