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
  buildSolanaStrategyExecutePlan,
  buildSolanaYieldParkPlan,
  listAllSolanaYieldStrategies,
  listSolanaYieldStrategies,
  SOLANA_ALL_STRATEGIES,
  type SolanaSourceAsset,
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
import {
  buildSmartContractGuardPreview,
  fetchSolanaIntelligence,
  MAX_FEEDBACK_OBSERVATIONS_PER_REQUEST,
  MAX_SANE_APY_PCT,
  runSolanaIntelligenceFeedback,
  type IntelligenceFeedbackObservationRequest,
} from '../solana/intelligence.js';
import type { InFlightCoalescer } from './cache.js';

const MAX_SOLANA_JSON_BODY_BYTES = 32_768; // 32 KiB strict cap for Solana rent/yield/dust/intelligence endpoints
const FORBIDDEN_FEEDBACK_KEYS = new Set([
  'weightsBps',
  'weightsArrayBps',
  'weights',
  'policyEpoch',
  'policyHash',
  'protocolFeeBps',
  'maeBps',
  'rmseBps',
]);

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
    const includeAllParam = (url.searchParams.get('includeAll') ?? '').trim().toLowerCase();
    const includeAll = includeAllParam === '1' || includeAllParam === 'true';
    reply(200, {
      strategies: includeAll ? listAllSolanaYieldStrategies() : listSolanaYieldStrategies(),
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/solana/intelligence') {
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

    let sourceAsset: SolanaSourceAsset = 'USDC';
    const rawSource = url.searchParams.get('sourceAsset');
    if (rawSource !== null && rawSource.trim() !== '') {
      const norm = rawSource.trim().toUpperCase();
      if (norm !== 'USDC' && norm !== 'SOL') {
        reply(400, { error: "sourceAsset must be 'USDC' or 'SOL'." });
        return true;
      }
      sourceAsset = norm;
    }

    let amountUi: number | undefined;
    const rawAmount = url.searchParams.get('amountUi');
    if (rawAmount !== null && rawAmount.trim() !== '') {
      const parsed = Number(rawAmount);
      if (!Number.isFinite(parsed) || parsed < 0.001 || parsed > 100_000_000) {
        reply(400, { error: 'amountUi must be a finite number between 0.001 and 100000000.' });
        return true;
      }
      amountUi = parsed;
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
      const result = await fetchSolanaIntelligence({
        address: cleanAddress,
        sourceAsset,
        amountUi,
        minTvlUsd,
        refresh,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana intelligence.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/intelligence') {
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

    let sourceAsset: SolanaSourceAsset = 'USDC';
    if (rawBody.sourceAsset !== undefined) {
      if (typeof rawBody.sourceAsset !== 'string') {
        reply(400, { error: "sourceAsset must be 'USDC' or 'SOL'." });
        return true;
      }
      const norm = rawBody.sourceAsset.trim().toUpperCase();
      if (norm !== 'USDC' && norm !== 'SOL') {
        reply(400, { error: "sourceAsset must be 'USDC' or 'SOL'." });
        return true;
      }
      sourceAsset = norm;
    }

    let amountUi: number | undefined;
    if (rawBody.amountUi !== undefined) {
      if (
        typeof rawBody.amountUi !== 'number' ||
        !Number.isFinite(rawBody.amountUi) ||
        rawBody.amountUi < 0.001 ||
        rawBody.amountUi > 100_000_000
      ) {
        reply(400, { error: 'amountUi must be a finite number between 0.001 and 100000000.' });
        return true;
      }
      amountUi = rawBody.amountUi;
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
      const result = await fetchSolanaIntelligence({
        address: cleanAddress,
        sourceAsset,
        amountUi,
        minTvlUsd,
        refresh: rawBody.refresh === true,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana intelligence.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/intelligence/feedback') {
    const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
    if (!isPlainRecord(rawBody)) {
      reply(400, { error: 'Request body must be a JSON object.' });
      return true;
    }

    // Hard anti-poisoning guard: reject any client-supplied policy weights, epoch, hash, or fee overrides!
    for (const key of Object.keys(rawBody)) {
      if (FORBIDDEN_FEEDBACK_KEYS.has(key)) {
        reply(400, {
          error: `Client-supplied "${key}" override is forbidden; policy weights evolve strictly server-side inside bounded safety guards.`,
        });
        return true;
      }
    }

    let mode: 'live_recalibrate' | 'observation' = 'live_recalibrate';
    if (rawBody.mode !== undefined) {
      if (rawBody.mode !== 'live_recalibrate' && rawBody.mode !== 'observation') {
        reply(400, { error: "mode must be 'live_recalibrate' or 'observation'." });
        return true;
      }
      mode = rawBody.mode;
    } else if (rawBody.observations !== undefined) {
      mode = 'observation';
    }

    let observations: IntelligenceFeedbackObservationRequest[] | undefined;
    if (rawBody.observations !== undefined) {
      if (
        !Array.isArray(rawBody.observations) ||
        rawBody.observations.length === 0 ||
        rawBody.observations.length > MAX_FEEDBACK_OBSERVATIONS_PER_REQUEST
      ) {
        reply(400, {
          error: `observations must be a non-empty array of at most ${MAX_FEEDBACK_OBSERVATIONS_PER_REQUEST} items.`,
        });
        return true;
      }
      const parsedObs: IntelligenceFeedbackObservationRequest[] = [];
      for (const item of rawBody.observations) {
        if (!isPlainRecord(item)) {
          reply(400, { error: 'Each observation must be a JSON object.' });
          return true;
        }
        if (typeof item.strategyId !== 'string' || !item.strategyId.trim() || item.strategyId.length > 64) {
          reply(400, { error: 'Each observation requires a non-empty strategyId string (<= 64 chars).' });
          return true;
        }
        if (
          typeof item.realizedApyPct !== 'number' ||
          !Number.isFinite(item.realizedApyPct) ||
          item.realizedApyPct < 0 ||
          item.realizedApyPct > MAX_SANE_APY_PCT
        ) {
          reply(400, {
            error: `realizedApyPct must be a finite number between 0 and ${MAX_SANE_APY_PCT}.`,
          });
          return true;
        }
        if (item.predictedApyPct !== undefined) {
          if (
            typeof item.predictedApyPct !== 'number' ||
            !Number.isFinite(item.predictedApyPct) ||
            item.predictedApyPct < 0 ||
            item.predictedApyPct > MAX_SANE_APY_PCT
          ) {
            reply(400, {
              error: `predictedApyPct must be a finite number between 0 and ${MAX_SANE_APY_PCT}.`,
            });
            return true;
          }
        }
        if (item.realizedVolPenalty !== undefined) {
          if (
            typeof item.realizedVolPenalty !== 'number' ||
            !Number.isFinite(item.realizedVolPenalty) ||
            item.realizedVolPenalty < 0 ||
            item.realizedVolPenalty > 100
          ) {
            reply(400, { error: 'realizedVolPenalty must be a finite number between 0 and 100.' });
            return true;
          }
        }
        if (item.riskEvent !== undefined && typeof item.riskEvent !== 'boolean') {
          reply(400, { error: 'riskEvent must be a boolean.' });
          return true;
        }
        parsedObs.push({
          strategyId: item.strategyId.trim(),
          realizedApyPct: item.realizedApyPct,
          predictedApyPct: item.predictedApyPct as number | undefined,
          realizedVolPenalty: item.realizedVolPenalty as number | undefined,
          riskEvent: item.riskEvent as boolean | undefined,
        });
      }
      observations = parsedObs;
    } else if (mode === 'observation') {
      reply(400, { error: "observations array is required when mode is 'observation'." });
      return true;
    }

    try {
      const result = await runSolanaIntelligenceFeedback({
        mode,
        observations,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to calibrate intelligence policy.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/strategy-execute') {
    const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
    if (!isPlainRecord(rawBody)) {
      reply(400, { error: 'Request body must be a JSON object.' });
      return true;
    }

    if (rawBody.protocolFeeBps !== undefined && rawBody.protocolFeeBps !== 0) {
      reply(400, { error: 'Turgalium protocolFeeBps is strictly 0 and cannot be overridden.' });
      return true;
    }

    const rawOwner =
      rawBody.ownerAddress !== undefined
        ? rawBody.ownerAddress
        : rawBody.solanaAddress !== undefined
        ? rawBody.solanaAddress
        : rawBody.address;
    if (typeof rawOwner !== 'string' || !rawOwner.trim()) {
      reply(400, { error: 'ownerAddress must be a non-empty Solana base58 public key.' });
      return true;
    }
    let ownerClean: string;
    try {
      ownerClean = validateSolanaMonitorAddress(rawOwner);
    } catch (err) {
      reply(400, {
        error:
          err instanceof Error
            ? err.message
            : 'ownerAddress must be a valid Solana base58 public key.',
      });
      return true;
    }

    const rawStrategy =
      rawBody.strategyId !== undefined ? rawBody.strategyId : rawBody.strategy;
    if (
      typeof rawStrategy !== 'string' ||
      !Object.hasOwn(SOLANA_ALL_STRATEGIES, rawStrategy.trim())
    ) {
      reply(400, {
        error: `Unsupported strategyId "${String(rawStrategy)}". Allowed: ${Object.keys(SOLANA_ALL_STRATEGIES).join(', ')}.`,
      });
      return true;
    }
    const strategyId = rawStrategy.trim() as SolanaYieldStrategyId;

    let sourceAsset: SolanaSourceAsset = 'USDC';
    if (rawBody.sourceAsset !== undefined) {
      if (typeof rawBody.sourceAsset !== 'string') {
        reply(400, { error: "sourceAsset must be 'USDC' or 'SOL'." });
        return true;
      }
      const norm = rawBody.sourceAsset.trim().toUpperCase();
      if (norm !== 'USDC' && norm !== 'SOL') {
        reply(400, { error: "sourceAsset must be 'USDC' or 'SOL'." });
        return true;
      }
      sourceAsset = norm;
    }

    const rawAmount = rawBody.amountUi !== undefined ? rawBody.amountUi : rawBody.amount;
    if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount)) {
      reply(400, { error: 'amountUi must be a finite positive number.' });
      return true;
    }

    if (
      rawBody.slippageBps !== undefined &&
      (typeof rawBody.slippageBps !== 'number' || !Number.isInteger(rawBody.slippageBps))
    ) {
      reply(400, { error: 'slippageBps must be an integer between 1 and 500.' });
      return true;
    }

    if (rawBody.buildTransaction !== undefined && typeof rawBody.buildTransaction !== 'boolean') {
      reply(400, { error: 'buildTransaction must be a boolean.' });
      return true;
    }

    if (
      rawBody.priorityFeeMicroLamports !== undefined &&
      (typeof rawBody.priorityFeeMicroLamports !== 'number' ||
        !Number.isInteger(rawBody.priorityFeeMicroLamports))
    ) {
      reply(400, { error: 'priorityFeeMicroLamports must be an integer between 0 and 10000000.' });
      return true;
    }

    if (
      rawBody.solPriceUsd !== undefined &&
      rawBody.solPriceUsd !== null &&
      (typeof rawBody.solPriceUsd !== 'number' ||
        !Number.isFinite(rawBody.solPriceUsd) ||
        rawBody.solPriceUsd <= 0)
    ) {
      reply(400, { error: 'solPriceUsd must be a finite positive number.' });
      return true;
    }

    try {
      const plan = await buildSolanaStrategyExecutePlan({
        ownerAddress: ownerClean,
        strategyId,
        sourceAsset,
        amountUi: rawAmount,
        slippageBps: rawBody.slippageBps as number | undefined,
        buildTransaction: rawBody.buildTransaction !== false,
        priorityFeeMicroLamports: rawBody.priorityFeeMicroLamports as number | undefined,
        solPriceUsd: (rawBody.solPriceUsd as number | null | undefined) ?? undefined,
      });
      const smartContractGuard = await buildSmartContractGuardPreview({
        strategyId: plan.strategyId,
        apyPct: plan.rates.apyPct,
        riskTier: plan.strategy.riskTier,
      });
      reply(200, {
        ...plan,
        smartContractGuard,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build strategy execution plan.';
      const isUpstreamError = /jupiter swap (quote|transaction build) failed/i.test(msg);
      reply(isUpstreamError ? 502 : 400, { error: msg });
    }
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
      sourceAsset?: SolanaSourceAsset;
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
        sourceAsset: body.sourceAsset,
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
