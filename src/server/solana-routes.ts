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
import { fetchSolanaVaults } from '../solana/vaults.js';
import { catalog, strategyPlan } from '../solana/strategy-plans.js';
import { prepareStep } from '../solana/strategy-execution.js';
import { receipt, ReviewError } from '../solana/strategy-rpc.js';
import { guardedState } from '../solana/strategy-guarded.js';
import { fetchLiveSolanaProfitSimulation } from '../solana/profit-simulator.js';
import {
  fetchLiveHighProbabilitySimulation,
  MAX_PROB_SIM_PATHS,
  MIN_PROB_SIM_PATHS,
} from '../solana/probability-simulator.js';
import {
  buildSmartContractGuardPreview,
  fetchSolanaIntelligence,
  MAX_FEEDBACK_OBSERVATIONS_PER_REQUEST,
  MAX_SANE_APY_PCT,
  runSolanaIntelligenceFeedback,
  type IntelligenceFeedbackObservationRequest,
} from '../solana/intelligence.js';
import {
  buildSolLoopExecutionPlan,
  evaluateAndCondenseSolLoopStrategies,
  fetchLiveSolLoopMarketSnapshot,
  SOL_LOOP_LEVERAGE_TIERS,
  SOL_LOOP_STRATEGY_SPECS,
  type SolLoopLeverageTier,
  type SolLoopStrategyId,
} from '../solana/sol-loop-strategies.js';
import {
  buildJlpLoopExecutionPlan,
  evaluateAndCondenseJlpStrategies,
  fetchLiveJlpMarketSnapshot,
  JLP_STRATEGY_SPECS,
  type JlpLoopStrategyId,
} from '../solana/jlp-loop-strategies.js';
import {
  fetchRealSolHistoricalSeries,
  runSolHistoricalBacktest,
} from '../solana/sol-historical-backtest.js';
import { fetchPortfolioHistory } from '../solana/portfolio-history-data.js';
import { parseHistoricalWeights, runPortfolioHistoricalBacktest } from '../solana/portfolio-historical-backtest.js';
import {
  optimizeLivePortfolioMix,
  runLivePortfolioMonteCarlo,
  type CustomPortfolioWeights,
  type LivePortfolioMonteCarloInput,
  type PortfolioRegimeId,
  type PortfolioRiskProfile,
} from '../solana/portfolio-monte-carlo.js';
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

  if (method === 'GET' && pathname === '/api/solana/strategies') {
    reply(200, await catalog());
    return true;
  }
  const reviewRoutes = {
    '/api/solana/strategies/plan': strategyPlan,
    '/api/solana/strategies/prepare': prepareStep,
    '/api/solana/strategies/receipt': receipt,
    '/api/solana/strategies/guarded': guardedState,
    '/api/solana/strategies/multiply': async (body:Record<string,unknown>) =>
      (await import('../solana/strategy-multiply.js')).prepareMultiply(body),
  };
  if (method === 'POST' && Object.hasOwn(reviewRoutes, pathname)) {
    const body = await readJsonBody<unknown>(req, 4096);
    if (!isPlainRecord(body) || (body.protocolFeeBps !== undefined && body.protocolFeeBps !== 0) ||
        ['transaction', 'instructions', 'programId', 'cluster', 'slippageBps', 'priorityFeeMicroLamports', 'rpcUrl']
          .some(key => Object.hasOwn(body, key))) {
      reply(400, {error:'Use the fixed mainnet route and zero protocol fee.'});
      return true;
    }
    try {
      reply(200, await reviewRoutes[pathname as keyof typeof reviewRoutes](body));
    } catch (err) {
      reply(err instanceof ReviewError ? 400 : 502, {
        error:err instanceof ReviewError ? err.message : 'Could not verify the strategy. Refresh to try again.',
      });
    }
    return true;
  }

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

  if ((method === 'GET' || method === 'POST') && pathname === '/api/solana/simulate-profit') {
    let principalUsd = 10_000;
    let horizonDays = 365;
    let vaultId: string | undefined;
    let cleanAddress: string | undefined;

    if (method === 'GET') {
      const rawAmt = url.searchParams.get('principalUsd') ?? url.searchParams.get('amountUsd');
      if (rawAmt !== null && rawAmt.trim() !== '') {
        const parsed = Number(rawAmt);
        if (!Number.isFinite(parsed) || parsed < 10 || parsed > 100_000_000) {
          reply(400, { error: 'principalUsd must be a finite number between 10 and 100000000.' });
          return true;
        }
        principalUsd = parsed;
      }
      const rawDays = url.searchParams.get('horizonDays');
      if (rawDays !== null && rawDays.trim() !== '') {
        const parsed = Number(rawDays);
        if (!Number.isInteger(parsed) || parsed < 7 || parsed > 1095) {
          reply(400, { error: 'horizonDays must be an integer between 7 and 1095.' });
          return true;
        }
        horizonDays = parsed;
      }
      const rawVaultId = url.searchParams.get('vaultId');
      if (rawVaultId !== null && rawVaultId.trim() !== '') {
        if (rawVaultId.length > 80) {
          reply(400, { error: 'vaultId is too long.' });
          return true;
        }
        vaultId = rawVaultId.trim();
      }
      const rawAddr = url.searchParams.get('address');
      if (rawAddr !== null && rawAddr.trim() !== '') {
        try {
          cleanAddress = validateSolanaMonitorAddress(rawAddr);
        } catch (err) {
          reply(400, {
            error: err instanceof Error ? err.message : 'address must be a valid Solana base58 public key.',
          });
          return true;
        }
      }
    } else {
      const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
      if (!isPlainRecord(rawBody)) {
        reply(400, { error: 'Request body must be a JSON object.' });
        return true;
      }
      const hasAmt = rawBody.principalUsd !== undefined || rawBody.amountUsd !== undefined;
      if (hasAmt) {
        const rawAmt = rawBody.principalUsd !== undefined ? rawBody.principalUsd : rawBody.amountUsd;
        if (typeof rawAmt !== 'number' || !Number.isFinite(rawAmt) || rawAmt < 10 || rawAmt > 100_000_000) {
          reply(400, { error: 'principalUsd must be a finite number between 10 and 100000000.' });
          return true;
        }
        principalUsd = rawAmt;
      }
      if (rawBody.horizonDays !== undefined) {
        if (
          typeof rawBody.horizonDays !== 'number' ||
          !Number.isInteger(rawBody.horizonDays) ||
          rawBody.horizonDays < 7 ||
          rawBody.horizonDays > 1095
        ) {
          reply(400, { error: 'horizonDays must be an integer between 7 and 1095.' });
          return true;
        }
        horizonDays = rawBody.horizonDays;
      }
      if (rawBody.vaultId !== undefined && rawBody.vaultId !== null) {
        if (typeof rawBody.vaultId !== 'string' || rawBody.vaultId.length > 80) {
          reply(400, { error: 'vaultId must be a string (<= 80 chars).' });
          return true;
        }
        if (rawBody.vaultId.trim()) vaultId = rawBody.vaultId.trim();
      }
      if (rawBody.address !== undefined && rawBody.address !== null) {
        if (typeof rawBody.address !== 'string') {
          reply(400, { error: 'address must be a valid Solana base58 string.' });
          return true;
        }
        if (rawBody.address.trim() !== '') {
          try {
            cleanAddress = validateSolanaMonitorAddress(rawBody.address);
          } catch (err) {
            reply(400, {
              error: err instanceof Error ? err.message : 'address must be a valid Solana base58 public key.',
            });
            return true;
          }
        }
      }
    }

    try {
      const result = await fetchLiveSolanaProfitSimulation({
        principalUsd,
        horizonDays,
        vaultId,
        address: cleanAddress,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to simulate Solana profit.';
      reply(400, { error: msg });
    }
    return true;
  }

  if ((method === 'GET' || method === 'POST') && pathname === '/api/solana/probability-sim') {
    let principalUsd: number | undefined;
    let horizonDays: number | undefined;
    let numPaths: number | undefined;
    let seed: number | undefined;
    let cleanAddress: string | undefined;

    if (method === 'GET') {
      const rawAmt = url.searchParams.get('principalUsd') ?? url.searchParams.get('amountUsd');
      if (rawAmt !== null && rawAmt.trim() !== '') {
        const parsed = Number(rawAmt);
        if (!Number.isFinite(parsed) || parsed < 10 || parsed > 100_000_000) {
          reply(400, { error: 'principalUsd must be a finite number between 10 and 100000000.' });
          return true;
        }
        principalUsd = parsed;
      }
      const rawDays = url.searchParams.get('horizonDays');
      if (rawDays !== null && rawDays.trim() !== '') {
        const parsed = Number(rawDays);
        if (!Number.isInteger(parsed) || parsed < 7 || parsed > 1095) {
          reply(400, { error: 'horizonDays must be an integer between 7 and 1095.' });
          return true;
        }
        horizonDays = parsed;
      }
      const rawPaths = url.searchParams.get('numPaths');
      if (rawPaths !== null && rawPaths.trim() !== '') {
        const parsed = Number(rawPaths);
        if (!Number.isInteger(parsed) || parsed < MIN_PROB_SIM_PATHS || parsed > MAX_PROB_SIM_PATHS) {
          reply(400, { error: `numPaths must be an integer between ${MIN_PROB_SIM_PATHS} and ${MAX_PROB_SIM_PATHS}.` });
          return true;
        }
        numPaths = parsed;
      }
      const rawSeed = url.searchParams.get('seed');
      if (rawSeed !== null && rawSeed.trim() !== '') {
        const parsed = Number(rawSeed);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0xffffffff) {
          reply(400, { error: 'seed must be a non-negative 32-bit integer.' });
          return true;
        }
        seed = parsed;
      }
      const rawAddr = url.searchParams.get('address');
      if (rawAddr !== null && rawAddr.trim() !== '') {
        try {
          cleanAddress = validateSolanaMonitorAddress(rawAddr);
        } catch (err) {
          reply(400, {
            error: err instanceof Error ? err.message : 'address must be a valid Solana base58 public key.',
          });
          return true;
        }
      }
    } else {
      const rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
      if (!isPlainRecord(rawBody)) {
        reply(400, { error: 'Request body must be a JSON object.' });
        return true;
      }
      const hasAmt = rawBody.principalUsd !== undefined || rawBody.amountUsd !== undefined;
      if (hasAmt) {
        const rawAmt = rawBody.principalUsd !== undefined ? rawBody.principalUsd : rawBody.amountUsd;
        if (typeof rawAmt !== 'number' || !Number.isFinite(rawAmt) || rawAmt < 10 || rawAmt > 100_000_000) {
          reply(400, { error: 'principalUsd must be a finite number between 10 and 100000000.' });
          return true;
        }
        principalUsd = rawAmt;
      }
      if (rawBody.horizonDays !== undefined) {
        if (
          typeof rawBody.horizonDays !== 'number' ||
          !Number.isInteger(rawBody.horizonDays) ||
          rawBody.horizonDays < 7 ||
          rawBody.horizonDays > 1095
        ) {
          reply(400, { error: 'horizonDays must be an integer between 7 and 1095.' });
          return true;
        }
        horizonDays = rawBody.horizonDays;
      }
      if (rawBody.numPaths !== undefined) {
        if (
          typeof rawBody.numPaths !== 'number' ||
          !Number.isInteger(rawBody.numPaths) ||
          rawBody.numPaths < MIN_PROB_SIM_PATHS ||
          rawBody.numPaths > MAX_PROB_SIM_PATHS
        ) {
          reply(400, { error: `numPaths must be an integer between ${MIN_PROB_SIM_PATHS} and ${MAX_PROB_SIM_PATHS}.` });
          return true;
        }
        numPaths = rawBody.numPaths;
      }
      if (rawBody.seed !== undefined) {
        if (typeof rawBody.seed !== 'number' || !Number.isInteger(rawBody.seed) || rawBody.seed < 0 || rawBody.seed > 0xffffffff) {
          reply(400, { error: 'seed must be a non-negative 32-bit integer.' });
          return true;
        }
        seed = rawBody.seed;
      }
      if (rawBody.address !== undefined && rawBody.address !== null) {
        if (typeof rawBody.address !== 'string') {
          reply(400, { error: 'address must be a valid Solana base58 string.' });
          return true;
        }
        if (rawBody.address.trim() !== '') {
          try {
            cleanAddress = validateSolanaMonitorAddress(rawBody.address);
          } catch (err) {
            reply(400, {
              error: err instanceof Error ? err.message : 'address must be a valid Solana base58 public key.',
            });
            return true;
          }
        }
      }
    }

    try {
      const result = await fetchLiveHighProbabilitySimulation({
        principalUsd,
        horizonDays,
        numPaths: numPaths ?? 1_500,
        seed,
        address: cleanAddress,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to run Solana probability simulation.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/solana/vaults') {
    const rawAddr =
      url.searchParams.get('address') ??
      url.searchParams.get('ownerAddress') ??
      url.searchParams.get('solanaAddress');
    let cleanAddress: string | undefined;
    if (rawAddr !== null && rawAddr.trim() !== '') {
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
    const refreshRaw = url.searchParams.get('refresh');
    let refresh = false;
    if (refreshRaw !== null && refreshRaw !== '') {
      if (refreshRaw === '1' || refreshRaw === 'true') {
        refresh = true;
      } else if (refreshRaw === '0' || refreshRaw === 'false') {
        refresh = false;
      } else {
        reply(400, { error: "refresh must be 'true', 'false', '1', or '0'." });
        return true;
      }
    }
    try {
      const result = await fetchSolanaVaults({ address: cleanAddress, refresh, verifyPrograms:true });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana vaults.';
      reply(400, { error: msg });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/vaults') {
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
    try {
      const result = await fetchSolanaVaults({
        address: cleanAddress,
        refresh: rawBody.refresh === true,
        verifyPrograms: true,
      });
      reply(200, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch Solana vaults.';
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
      if (plan.review) {
        reply(200,plan);
        return true;
      }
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

  if (method === 'GET' && pathname === '/api/solana/sol-loops') {
    const rawPrincipal = url.searchParams.get('principalSol');
    const principalSol = rawPrincipal !== null && rawPrincipal.trim() !== '' ? Number(rawPrincipal) : 100;
    if (!Number.isFinite(principalSol) || principalSol < 1 || principalSol > 100_000) {
      reply(400, { error: 'principalSol must be a finite number between 1 and 100000.' });
      return true;
    }

    const rawTier = (url.searchParams.get('leverageTier') ?? '7.5x').trim();
    const validTiers = new Set<string>(SOL_LOOP_LEVERAGE_TIERS.map((t) => t.id));
    if (!validTiers.has(rawTier)) {
      reply(400, { error: `leverageTier must be one of: ${Array.from(validTiers).join(', ')}.` });
      return true;
    }
    const leverageTier = rawTier as SolLoopLeverageTier;

    const rawPaths = url.searchParams.get('paths');
    const paths = rawPaths !== null && rawPaths.trim() !== '' ? Number(rawPaths) : 1000;
    if (!Number.isInteger(paths) || paths < 100 || paths > 3000) {
      reply(400, { error: 'paths must be an integer between 100 and 3000.' });
      return true;
    }

    const rawHorizon = url.searchParams.get('horizonDays');
    const horizonDays = rawHorizon !== null && rawHorizon.trim() !== '' ? Number(rawHorizon) : 365;
    if (!Number.isInteger(horizonDays) || horizonDays < 30 || horizonDays > 730) {
      reply(400, { error: 'horizonDays must be an integer between 30 and 730.' });
      return true;
    }

    const refreshParam = (url.searchParams.get('refresh') ?? '').trim().toLowerCase();
    const forceRefresh = refreshParam === '1' || refreshParam === 'true';

    try {
      const [market, jlpMarket] = await Promise.all([
        fetchLiveSolLoopMarketSnapshot({
          principalSol,
          forceRefresh,
        }),
        fetchLiveJlpMarketSnapshot({ forceRefresh }).catch(() => null),
      ]);
      const result = evaluateAndCondenseSolLoopStrategies(market, {
        principalSol,
        leverageTier,
        paths,
        horizonDays,
      });
      const solUsd = market.borrowVenues.marginfi.oracleSolPriceUsd ?? 60;
      const principalUsd = Math.max(100, Math.round(principalSol * solUsd));
      const jlpComparison = jlpMarket
        ? evaluateAndCondenseJlpStrategies(jlpMarket, {
            principalUsd,
            paths,
            horizonDays,
          })
        : null;
      reply(200, {
        ...result,
        availableLeverageTiers: SOL_LOOP_LEVERAGE_TIERS,
        jlpComparison,
      });
    } catch (err) {
      reply(502, {
        error: err instanceof Error ? err.message : 'Failed to evaluate live SOL loop strategies.',
      });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/solana/sol-loops/plan') {
    let body: unknown;
    try {
      body = await readJsonBody(req, MAX_SOLANA_JSON_BODY_BYTES);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON request body.';
      reply(msg.toLowerCase().includes('too large') ? 413 : 400, { error: msg });
      return true;
    }
    if (!isPlainRecord(body)) {
      reply(400, { error: 'Request body must be a JSON object.' });
      return true;
    }

    const validSolIds = new Set<string>(SOL_LOOP_STRATEGY_SPECS.map((s) => s.id));
    const validJlpIds = new Set<string>(JLP_STRATEGY_SPECS.map((s) => s.id));
    const strategyId = String(body.strategyId ?? '').trim();
    const isSolStrategy = validSolIds.has(strategyId);
    const isJlpStrategy = validJlpIds.has(strategyId);
    if (!isSolStrategy && !isJlpStrategy) {
      reply(400, {
        error: `strategyId must be one of: ${[...validSolIds, ...validJlpIds].join(', ')}.`,
      });
      return true;
    }

    const rawAction = String(body.action ?? 'enter').trim().toLowerCase();
    if (rawAction !== 'enter' && rawAction !== 'unwind') {
      reply(400, { error: 'action must be "enter" or "unwind".' });
      return true;
    }

    let targetLeverage: number | undefined;
    if (body.targetLeverage !== undefined && body.targetLeverage !== null) {
      if (typeof body.targetLeverage !== 'number' || !Number.isFinite(body.targetLeverage) || body.targetLeverage < 1 || body.targetLeverage > 10) {
        reply(400, { error: 'targetLeverage must be a finite number between 1 and 10.' });
        return true;
      }
      targetLeverage = body.targetLeverage;
    }

    if (isJlpStrategy) {
      const rawPrincipalUsd = body.principalUsd === undefined ? 10_000 : body.principalUsd;
      if (typeof rawPrincipalUsd !== 'number' || !Number.isFinite(rawPrincipalUsd) || rawPrincipalUsd < 100 || rawPrincipalUsd > 10_000_000) {
        reply(400, { error: 'principalUsd must be a finite number between 100 and 10000000.' });
        return true;
      }
      try {
        const plan = await buildJlpLoopExecutionPlan({
          strategyId: strategyId as JlpLoopStrategyId,
          action: rawAction,
          principalUsd: rawPrincipalUsd,
          targetLeverage,
        });
        reply(200, plan);
      } catch (err) {
        reply(502, {
          error: err instanceof Error ? err.message : 'Failed to build JLP loop execution plan.',
        });
      }
      return true;
    }

    const rawPrincipalVal = body.principalSol === undefined ? 100 : body.principalSol;
    if (typeof rawPrincipalVal !== 'number' || !Number.isFinite(rawPrincipalVal) || rawPrincipalVal < 0.1 || rawPrincipalVal > 100_000) {
      reply(400, { error: 'principalSol must be a finite number between 0.1 and 100000.' });
      return true;
    }
    const principalSol = rawPrincipalVal;

    const rawTier = body.leverageTier === undefined ? '7.5x' : String(body.leverageTier).trim();
    const validTiers = new Set<string>(SOL_LOOP_LEVERAGE_TIERS.map((t) => t.id));
    if (!validTiers.has(rawTier)) {
      reply(400, { error: `leverageTier must be one of: ${Array.from(validTiers).join(', ')}.` });
      return true;
    }

    try {
      const plan = await buildSolLoopExecutionPlan({
        strategyId: strategyId as SolLoopStrategyId,
        action: rawAction,
        principalSol,
        leverageTier: rawTier as SolLoopLeverageTier,
        targetLeverage,
      });
      reply(200, plan);
    } catch (err) {
      reply(502, {
        error: err instanceof Error ? err.message : 'Failed to build SOL loop execution plan.',
      });
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/solana/portfolio-backtest') {
    const values = url.searchParams.getAll('weights');
    let weights;
    try {
      if (values.length > 1) throw new Error('Specify weights only once.');
      if (values.length) weights = parseHistoricalWeights(values[0]!);
    } catch (err) {
      reply(400, { error: err instanceof Error ? err.message : 'Invalid portfolio weights.' });
      return true;
    }
    try {
      reply(200, runPortfolioHistoricalBacktest(await fetchPortfolioHistory(), weights, 'kamino_daily_reserve_metrics'));
    } catch (err) {
      reply(502, { error: err instanceof Error ? err.message : 'Portfolio history unavailable.' });
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/solana/sol-backtest') {
    const refreshParam = (url.searchParams.get('refresh') ?? '').trim().toLowerCase();
    const forceRefresh = refreshParam === '1' || refreshParam === 'true';
    try {
      const { series, marketExtras, degradedSources } = await fetchRealSolHistoricalSeries({ forceRefresh });
      const result = runSolHistoricalBacktest(series, degradedSources, marketExtras);
      reply(200, result);
    } catch (err) {
      reply(502, {
        error: err instanceof Error ? err.message : 'Failed to run historical SOL backtest.',
      });
    }
    return true;
  }

  if (
    ((method === 'GET' || method === 'POST') && pathname === '/api/solana/portfolio-monte-carlo') ||
    (method === 'POST' && pathname === '/api/solana/portfolio-monte-carlo/optimize')
  ) {
    const isOptimizeRoute = pathname === '/api/solana/portfolio-monte-carlo/optimize';
    const validRiskProfiles = new Set<PortfolioRiskProfile>([
      'balanced',
      'preserve',
      'growth',
      'aggressive',
      'custom',
    ]);
    const validRegimes = new Set<PortfolioRegimeId>([
      'all_weather',
      'bull',
      'sideways',
      'bear',
      'stress',
    ]);

    let principalUsd: number | undefined;
    let horizonDays: number | undefined;
    let targetReturnPct: number | undefined;
    let maxDrawdownTolerancePct: number | undefined;
    let monthlyContributionUsd: number | undefined;
    let riskProfile: PortfolioRiskProfile | undefined;
    let regimeFocus: PortfolioRegimeId | undefined;
    let paths: number | undefined;
    let seed: number | undefined;
    let customWeights: CustomPortfolioWeights | undefined;
    let currentWalletWeights: CustomPortfolioWeights | undefined;
    let useLiveRates = false;
    let liveTimeoutMs: number | undefined;

    const parseFiniteOptional = (raw: unknown): { present: boolean; value?: number; valid: boolean } => {
      if (raw === undefined || raw === null || raw === '') return { present: false, valid: true };
      if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) return { present: true, valid: false };
        return { present: true, value: raw, valid: true };
      }
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return { present: true, valid: false };
        const num = Number(trimmed);
        if (!Number.isFinite(num)) return { present: true, valid: false };
        return { present: true, value: num, valid: true };
      }
      return { present: true, valid: false };
    };

    const parseWeightsObject = (
      rawObj: Record<string, unknown>,
      fieldName: 'customWeights' | 'currentWalletWeights',
      requireNonNegative = false
    ): { ok: true; weights: CustomPortfolioWeights } | { ok: false; error: string } => {
      const keys = ['stable_yield', 'sol_staking', 'jlp_fees', 'sol_loop'] as const;
      const weights: CustomPortfolioWeights = {
        stable_yield: 0,
        sol_staking: 0,
        jlp_fees: 0,
        sol_loop: 0,
      };
      for (const key of keys) {
        if (!Object.hasOwn(rawObj, key)) continue;
        const parsed = parseFiniteOptional(rawObj[key]);
        if (!parsed.valid) {
          return { ok: false, error: `${fieldName}.${key} must be a finite number.` };
        }
        if (parsed.present) {
          if (requireNonNegative && parsed.value! < 0) {
            return { ok: false, error: `${fieldName}.${key} must be a non-negative finite number.` };
          }
          weights[key] = parsed.value!;
        }
      }
      return { ok: true, weights };
    };

    const parseLiveFlagQuery = (sp: URLSearchParams): boolean => {
      const liveParam = (sp.get('live') ?? sp.get('useLiveRates') ?? '').trim().toLowerCase();
      return liveParam === '1' || liveParam === 'true';
    };

    if (method === 'GET') {
      const sp = url.searchParams;
      const pParsed = parseFiniteOptional(sp.get('principalUsd') ?? sp.get('amountUsd'));
      if (!pParsed.valid || (pParsed.present && (pParsed.value ?? 0) <= 0)) {
        reply(400, { ok: false, error: 'principalUsd must be a positive finite number.' });
        return true;
      }
      if (pParsed.present) principalUsd = pParsed.value;

      const hParsed = parseFiniteOptional(sp.get('horizonDays'));
      if (!hParsed.valid || (hParsed.present && (hParsed.value ?? 0) <= 0)) {
        reply(400, { ok: false, error: 'horizonDays must be a positive finite number.' });
        return true;
      }
      if (hParsed.present) horizonDays = hParsed.value;

      const tParsed = parseFiniteOptional(sp.get('targetReturnPct'));
      if (!tParsed.valid) {
        reply(400, { ok: false, error: 'targetReturnPct must be a finite number.' });
        return true;
      }
      if (tParsed.present) targetReturnPct = tParsed.value;

      const dParsed = parseFiniteOptional(sp.get('maxDrawdownTolerancePct'));
      if (!dParsed.valid) {
        reply(400, { ok: false, error: 'maxDrawdownTolerancePct must be a finite number.' });
        return true;
      }
      if (dParsed.present) maxDrawdownTolerancePct = dParsed.value;

      const mParsed = parseFiniteOptional(sp.get('monthlyContributionUsd'));
      if (!mParsed.valid) {
        reply(400, { ok: false, error: 'monthlyContributionUsd must be a finite number.' });
        return true;
      }
      if (mParsed.present) monthlyContributionUsd = mParsed.value;

      const pathsParsed = parseFiniteOptional(sp.get('paths') ?? sp.get('numPaths'));
      if (!pathsParsed.valid) {
        reply(400, { ok: false, error: 'paths must be a finite number.' });
        return true;
      }
      if (pathsParsed.present) paths = pathsParsed.value;

      const seedParsed = parseFiniteOptional(sp.get('seed'));
      if (!seedParsed.valid) {
        reply(400, { ok: false, error: 'seed must be a finite number.' });
        return true;
      }
      if (seedParsed.present) seed = seedParsed.value;

      const rawRisk = (sp.get('riskProfile') ?? '').trim().toLowerCase() as PortfolioRiskProfile;
      if (rawRisk && validRiskProfiles.has(rawRisk)) {
        riskProfile = rawRisk;
      }

      const rawRegime = (sp.get('regimeFocus') ?? '').trim().toLowerCase() as PortfolioRegimeId;
      if (rawRegime && validRegimes.has(rawRegime)) {
        regimeFocus = rawRegime;
      }

      const rawWeightsJson = sp.get('customWeights');
      if (rawWeightsJson !== null && rawWeightsJson.trim() !== '') {
        let parsedW: unknown;
        try {
          parsedW = JSON.parse(rawWeightsJson);
        } catch {
          reply(400, { ok: false, error: 'customWeights query parameter must be valid JSON.' });
          return true;
        }
        if (!isPlainRecord(parsedW)) {
          reply(400, { ok: false, error: 'customWeights must be an object with sleeve weights.' });
          return true;
        }
        const checkedW = parseWeightsObject(parsedW, 'customWeights');
        if (!checkedW.ok) {
          reply(400, { ok: false, error: checkedW.error });
          return true;
        }
        customWeights = checkedW.weights;
      } else {
        const wStable = sp.get('stable_yield');
        const wSol = sp.get('sol_staking');
        const wJlp = sp.get('jlp_fees');
        const wLoop = sp.get('sol_loop');
        if (wStable !== null || wSol !== null || wJlp !== null || wLoop !== null) {
          const flatObj: Record<string, unknown> = {};
          if (wStable !== null) flatObj.stable_yield = wStable;
          if (wSol !== null) flatObj.sol_staking = wSol;
          if (wJlp !== null) flatObj.jlp_fees = wJlp;
          if (wLoop !== null) flatObj.sol_loop = wLoop;
          const checkedFlat = parseWeightsObject(flatObj, 'customWeights');
          if (!checkedFlat.ok) {
            reply(400, { ok: false, error: checkedFlat.error });
            return true;
          }
          customWeights = checkedFlat.weights;
        }
      }

      const rawWalletWeightsJson = sp.get('currentWalletWeights');
      if (rawWalletWeightsJson !== null && rawWalletWeightsJson.trim() !== '') {
        let parsedCw: unknown;
        try {
          parsedCw = JSON.parse(rawWalletWeightsJson);
        } catch {
          reply(400, { ok: false, error: 'currentWalletWeights query parameter must be valid JSON.' });
          return true;
        }
        if (!isPlainRecord(parsedCw)) {
          reply(400, { ok: false, error: 'currentWalletWeights must be an object with sleeve weights.' });
          return true;
        }
        const checkedCw = parseWeightsObject(parsedCw, 'currentWalletWeights', true);
        if (!checkedCw.ok) {
          reply(400, { ok: false, error: checkedCw.error });
          return true;
        }
        currentWalletWeights = checkedCw.weights;
      }

      useLiveRates = parseLiveFlagQuery(sp);
      const timeoutParsed = parseFiniteOptional(sp.get('liveTimeoutMs'));
      if (!timeoutParsed.valid || (timeoutParsed.present && (timeoutParsed.value ?? 0) <= 0)) {
        reply(400, { ok: false, error: 'liveTimeoutMs must be a positive finite number.' });
        return true;
      }
      if (timeoutParsed.present) liveTimeoutMs = timeoutParsed.value;
    } else {
      let rawBody: unknown;
      try {
        rawBody = await readJsonBody<unknown>(req, MAX_SOLANA_JSON_BODY_BYTES);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid JSON request body.';
        const status =
          err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
            ? (err as { status: number }).status
            : msg.toLowerCase().includes('too large')
            ? 413
            : 400;
        reply(status, { ok: false, error: msg });
        return true;
      }
      if (!isPlainRecord(rawBody)) {
        reply(400, { ok: false, error: 'Request body must be a JSON object.' });
        return true;
      }

      const rawPrincipal = rawBody.principalUsd !== undefined ? rawBody.principalUsd : rawBody.amountUsd;
      const pParsed = parseFiniteOptional(rawPrincipal);
      if (!pParsed.valid || (pParsed.present && (pParsed.value ?? 0) <= 0)) {
        reply(400, { ok: false, error: 'principalUsd must be a positive finite number.' });
        return true;
      }
      if (pParsed.present) principalUsd = pParsed.value;

      const hParsed = parseFiniteOptional(rawBody.horizonDays);
      if (!hParsed.valid || (hParsed.present && (hParsed.value ?? 0) <= 0)) {
        reply(400, { ok: false, error: 'horizonDays must be a positive finite number.' });
        return true;
      }
      if (hParsed.present) horizonDays = hParsed.value;

      const tParsed = parseFiniteOptional(rawBody.targetReturnPct);
      if (!tParsed.valid) {
        reply(400, { ok: false, error: 'targetReturnPct must be a finite number.' });
        return true;
      }
      if (tParsed.present) targetReturnPct = tParsed.value;

      const dParsed = parseFiniteOptional(rawBody.maxDrawdownTolerancePct);
      if (!dParsed.valid) {
        reply(400, { ok: false, error: 'maxDrawdownTolerancePct must be a finite number.' });
        return true;
      }
      if (dParsed.present) maxDrawdownTolerancePct = dParsed.value;

      const mParsed = parseFiniteOptional(rawBody.monthlyContributionUsd);
      if (!mParsed.valid) {
        reply(400, { ok: false, error: 'monthlyContributionUsd must be a finite number.' });
        return true;
      }
      if (mParsed.present) monthlyContributionUsd = mParsed.value;

      const pathsParsed = parseFiniteOptional(
        rawBody.paths !== undefined ? rawBody.paths : rawBody.numPaths
      );
      if (!pathsParsed.valid) {
        reply(400, { ok: false, error: 'paths must be a finite number.' });
        return true;
      }
      if (pathsParsed.present) paths = pathsParsed.value;

      const seedParsed = parseFiniteOptional(rawBody.seed);
      if (!seedParsed.valid) {
        reply(400, { ok: false, error: 'seed must be a finite number.' });
        return true;
      }
      if (seedParsed.present) seed = seedParsed.value;

      if (typeof rawBody.riskProfile === 'string') {
        const rp = rawBody.riskProfile.trim().toLowerCase() as PortfolioRiskProfile;
        if (validRiskProfiles.has(rp)) riskProfile = rp;
      }

      if (typeof rawBody.regimeFocus === 'string') {
        const rf = rawBody.regimeFocus.trim().toLowerCase() as PortfolioRegimeId;
        if (validRegimes.has(rf)) regimeFocus = rf;
      }

      if (rawBody.customWeights !== undefined && rawBody.customWeights !== null) {
        if (!isPlainRecord(rawBody.customWeights)) {
          reply(400, { ok: false, error: 'customWeights must be an object with sleeve weights.' });
          return true;
        }
        const checkedW = parseWeightsObject(rawBody.customWeights, 'customWeights');
        if (!checkedW.ok) {
          reply(400, { ok: false, error: checkedW.error });
          return true;
        }
        customWeights = checkedW.weights;
      }

      if (rawBody.currentWalletWeights !== undefined && rawBody.currentWalletWeights !== null) {
        if (!isPlainRecord(rawBody.currentWalletWeights)) {
          reply(400, { ok: false, error: 'currentWalletWeights must be an object with sleeve weights.' });
          return true;
        }
        const checkedCw = parseWeightsObject(
          rawBody.currentWalletWeights,
          'currentWalletWeights',
          true
        );
        if (!checkedCw.ok) {
          reply(400, { ok: false, error: checkedCw.error });
          return true;
        }
        currentWalletWeights = checkedCw.weights;
      }

      const rawLive = rawBody.useLiveRates !== undefined ? rawBody.useLiveRates : rawBody.live;
      if (rawLive === undefined || rawLive === null) {
        useLiveRates = parseLiveFlagQuery(url.searchParams);
      } else if (typeof rawLive === 'boolean') {
        useLiveRates = rawLive;
      } else if (rawLive === 1 || rawLive === '1' || rawLive === 'true') {
        useLiveRates = true;
      } else if (rawLive === 0 || rawLive === '0' || rawLive === 'false') {
        useLiveRates = false;
      } else {
        reply(400, { ok: false, error: 'useLiveRates must be a boolean.' });
        return true;
      }

      const timeoutParsed = parseFiniteOptional(rawBody.liveTimeoutMs);
      if (!timeoutParsed.valid || (timeoutParsed.present && (timeoutParsed.value ?? 0) <= 0)) {
        reply(400, { ok: false, error: 'liveTimeoutMs must be a positive finite number.' });
        return true;
      }
      if (timeoutParsed.present) liveTimeoutMs = timeoutParsed.value;
    }

    const simInput: LivePortfolioMonteCarloInput = {
      principalUsd,
      horizonDays,
      targetReturnPct,
      maxDrawdownTolerancePct,
      monthlyContributionUsd,
      riskProfile,
      regimeFocus,
      paths,
      seed,
      customWeights,
      currentWalletWeights,
      useLiveRates,
      liveTimeoutMs,
    };

    try {
      const result = isOptimizeRoute
        ? await optimizeLivePortfolioMix(simInput)
        : await runLivePortfolioMonteCarlo(simInput);
      reply(200, result);
    } catch (err) {
      reply(400, {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : isOptimizeRoute
            ? 'Failed to optimize Portfolio Monte Carlo allocation.'
            : 'Failed to run Portfolio Monte Carlo simulation.',
      });
    }
    return true;
  }

  return false;
}
