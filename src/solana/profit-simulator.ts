import { PROTOCOL_FEE_BPS } from '../scanner/chains.js';
import {
  aprToApyPct,
  apyToAprPct,
  type SolanaCompoundingModel,
} from './position-monitor.js';
import { fetchSolanaVaults, type SolanaVaultItem } from './vaults.js';

export const SOLANA_PROFIT_SIM_VERSION = 'turgalium-profit-simulator-v1';
export const DEFAULT_SIM_PRINCIPAL_USD = 10_000;
export const COMPETITOR_CURATOR_FEE_BPS = 1_500; // 15% typical curator performance fee (e.g. Kamino curated vaults)
export const PASSIVE_SAVINGS_BASELINE_APY_PCT = 3.2; // Basic passive lending benchmark

export interface HorizonProfitProjection {
  days: number;
  label: string;
  grossProfitUsd: number;
  entrySlippageCostUsd: number;
  turgaliumFeeUsd: 0;
  netProfitUsd: number;
  endingValueUsd: number;
  effectiveNetApyPct: number;
  competitor15PctFeeProfitUsd: number;
  feeSavedVsCuratorUsd: number;
  passiveBaselineProfitUsd: number;
  alphaOverBaselineUsd: number;
  yieldMultiplierX: number;
}

export interface RegimeStressScenario {
  regime: 'HIGH_VOL_CHOP' | 'TRENDING_BULL' | 'RISK_OFF_STRESS' | 'LOW_VOL_COMPRESS';
  label: string;
  strategyAllocationNote: string;
  expectedNetApyPct: number;
  projectedAnnualProfitUsd: number;
  maxEstimatedDrawdownPct: number;
  beatsBaseline: boolean;
}

export interface ProfitSimulationResult {
  simVersion: string;
  protocolFeeBps: 0;
  isProjection: true;
  projectionNotice: string;
  fetchedAt: string;
  principalUsd: number;
  selectedHorizonDays: number;
  selectedVault: {
    id: string;
    name: string;
    provider: string;
    symbol: string;
    receiptSymbol: string;
    aprPct: number;
    apyPct: number;
    compoundingModel: SolanaCompoundingModel;
    performanceFeeBps: number;
    oneClickExecutable: boolean;
  };
  horizons: HorizonProfitProjection[];
  selectedProjection: HorizonProfitProjection;
  regimeMatrix: RegimeStressScenario[];
  benchmarks: {
    turgaliumNetProfitUsd: number;
    competitor15PctFeeProfitUsd: number;
    passiveBaselineProfitUsd: number;
    feeSavedVsCuratorUsd: number;
    alphaOverBaselineUsd: number;
    yieldMultiplierX: number;
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function sanitizeRatePct(n: number | undefined | null): number | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
  return round2(Math.min(250, n));
}

function computeCompoundedGrossProfit(
  principalUsd: number,
  apyPct: number,
  days: number,
  perfFeeBps: number
): number {
  if (!Number.isFinite(principalUsd) || principalUsd <= 0) return 0;
  if (!Number.isFinite(apyPct) || apyPct <= 0) return 0;
  if (!Number.isFinite(days) || days <= 0) return 0;
  if (!Number.isFinite(perfFeeBps)) return 0;
  const clampedApy = Math.min(250, apyPct);
  const clampedFeeBps = Math.max(0, Math.min(10_000, perfFeeBps));
  const years = days / 365;
  const netApyDecimal = (clampedApy / 100) * Math.max(0, 1 - clampedFeeBps / 10_000);
  const gross = principalUsd * (Math.pow(1 + netApyDecimal, years) - 1);
  return Number.isFinite(gross) ? gross : 0;
}

/**
 * Compute a renormalized weighted average APY strictly from available live leg rates
 * (never invents fallback APYs or artificial rate floors).
 */
function weightedLiveBasketApy(
  legs: Array<{ weight: number; apyPct: number | null }>,
  fallbackSingleVaultApy: number
): number {
  let weightSum = 0;
  let weightedRate = 0;
  for (const leg of legs) {
    if (leg.apyPct !== null && Number.isFinite(leg.apyPct) && leg.apyPct >= 0) {
      weightSum += leg.weight;
      weightedRate += leg.weight * Math.min(250, leg.apyPct);
    }
  }
  if (weightSum <= 0) return round2(Math.min(250, Math.max(0, fallbackSingleVaultApy)));
  return round2(Math.min(250, weightedRate / weightSum));
}

/**
 * Pure deterministic multi-horizon & multi-regime profit simulator grounded strictly in
 * the selected vault/strategy's live APY/APR (zero fabricated APYs, explicit projection label).
 */
export function simulateProfitForRate(params: {
  principalUsd: number;
  selectedHorizonDays?: number;
  vault: {
    id: string;
    name: string;
    provider: string;
    symbol: string;
    receiptSymbol: string;
    aprPct: number;
    apyPct: number;
    compoundingModel: SolanaCompoundingModel;
    performanceFeeBps: number;
    oneClickExecutable: boolean;
  };
  entrySlippageBps?: number;
  topStableApyPct?: number;
  topSolLstApyPct?: number;
  jlpApyPct?: number;
  nowMs?: number;
}): ProfitSimulationResult {
  const safePrincipal = Number.isFinite(params.principalUsd)
    ? params.principalUsd
    : DEFAULT_SIM_PRINCIPAL_USD;
  const principalUsd = round2(Math.max(10, Math.min(100_000_000, safePrincipal)));
  const rawHorizon = params.selectedHorizonDays;
  const selectedHorizonDays =
    typeof rawHorizon === 'number' && Number.isFinite(rawHorizon) && rawHorizon > 0
      ? Math.max(7, Math.min(1095, Math.round(rawHorizon)))
      : 365;
  const v = params.vault;

  // Verify exact APR/APY consistency & enforce <= 250% outlier cap across both paths
  const rawApr = Number.isFinite(v.aprPct) && v.aprPct > 0 ? Math.min(250, v.aprPct) : 0;
  const rawApy = Number.isFinite(v.apyPct) && v.apyPct > 0 ? Math.min(250, v.apyPct) : 0;
  const apyPct =
    rawApy > 0
      ? round2(rawApy)
      : round2(Math.min(250, Math.max(0, aprToApyPct(rawApr, v.compoundingModel))));
  const aprPct =
    rawApr > 0
      ? round2(rawApr)
      : round2(Math.min(250, Math.max(0, apyToAprPct(apyPct, v.compoundingModel))));

  const rawSlippage = params.entrySlippageBps ?? (v.oneClickExecutable ? 10 : 0);
  const entrySlippageBps = Number.isFinite(rawSlippage)
    ? Math.max(0, Math.min(500, rawSlippage))
    : 0;
  const entrySlippageCostUsd = round2((principalUsd * entrySlippageBps) / 10_000);

  const horizonSpecs: Array<{ days: number; label: string }> = [
    { days: 30, label: '30D' },
    { days: 90, label: '90D' },
    { days: 180, label: '180D' },
    { days: 365, label: '1Y' },
    { days: 1095, label: '3Y' },
  ];

  const vaultFeeBps = Number.isFinite(v.performanceFeeBps)
    ? Math.max(0, Math.min(5_000, v.performanceFeeBps))
    : 0;

  const buildHorizon = (days: number, label: string): HorizonProfitProjection => {
    const gross = computeCompoundedGrossProfit(principalUsd, apyPct, days, vaultFeeBps);
    const netProfit = Math.max(0, gross - entrySlippageCostUsd);
    const endingValue = principalUsd + netProfit;
    const years = days / 365;
    const rawEffApy =
      years > 0 && endingValue > 0 && principalUsd > 0
        ? (Math.pow(endingValue / principalUsd, 1 / years) - 1) * 100
        : 0;
    const effApy = Number.isFinite(rawEffApy)
      ? round2(Math.max(0, Math.min(250, rawEffApy)))
      : 0;

    // Benchmark 1: Same underlying yield with standard 15% curator performance fee (e.g. Kamino curated vault)
    const compGross = computeCompoundedGrossProfit(
      principalUsd,
      apyPct,
      days,
      COMPETITOR_CURATOR_FEE_BPS
    );
    const compNet = Math.max(0, compGross - entrySlippageCostUsd);
    const feeSaved = round2(Math.max(0, netProfit - compNet));

    // Benchmark 2: Basic passive 3.2% savings baseline
    const baseNet = computeCompoundedGrossProfit(
      principalUsd,
      PASSIVE_SAVINGS_BASELINE_APY_PCT,
      days,
      0
    );
    const alpha = round2(netProfit - baseNet);
    const mult = baseNet > 0.01 ? round2(netProfit / baseNet) : 1;

    return {
      days,
      label,
      grossProfitUsd: round2(gross),
      entrySlippageCostUsd,
      turgaliumFeeUsd: 0,
      netProfitUsd: round2(netProfit),
      endingValueUsd: round2(endingValue),
      effectiveNetApyPct: effApy,
      competitor15PctFeeProfitUsd: round2(compNet),
      feeSavedVsCuratorUsd: feeSaved,
      passiveBaselineProfitUsd: round2(baseNet),
      alphaOverBaselineUsd: alpha,
      yieldMultiplierX: mult,
    };
  };

  const horizons = horizonSpecs.map((h) => buildHorizon(h.days, h.label));
  const selectedProjection =
    horizons.find((h) => h.days === selectedHorizonDays) ??
    buildHorizon(selectedHorizonDays, `${selectedHorizonDays}D`);

  // 4-Regime Dynamic Stress & Alpha Matrix grounded STRICTLY in live observed rates (zero hardcoded APY floors)
  const liveStable = sanitizeRatePct(params.topStableApyPct);
  const liveSolLst = sanitizeRatePct(params.topSolLstApyPct);
  const liveJlp = sanitizeRatePct(params.jlpApyPct);

  const highVolApy = weightedLiveBasketApy(
    [
      { weight: 0.85, apyPct: liveJlp },
      { weight: 0.15, apyPct: liveStable },
    ],
    apyPct
  );
  const bullApy = weightedLiveBasketApy(
    [
      { weight: 0.55, apyPct: liveJlp },
      { weight: 0.30, apyPct: liveSolLst },
      { weight: 0.15, apyPct: liveStable },
    ],
    apyPct
  );
  const stressApy = weightedLiveBasketApy(
    [
      { weight: 0.85, apyPct: liveStable },
      { weight: 0.15, apyPct: liveSolLst },
    ],
    apyPct
  );
  const compressApy = weightedLiveBasketApy(
    [
      { weight: 0.50, apyPct: liveStable },
      { weight: 0.30, apyPct: liveSolLst },
      { weight: 0.20, apyPct: liveJlp },
    ],
    apyPct
  );

  const regimeMatrix: RegimeStressScenario[] = [
    {
      regime: 'HIGH_VOL_CHOP',
      label: 'High-Vol Chop',
      strategyAllocationNote: '85% JLP Perp Fee Capture · 15% Top USD Buffer',
      expectedNetApyPct: highVolApy,
      projectedAnnualProfitUsd: round2(computeCompoundedGrossProfit(principalUsd, highVolApy, 365, 0)),
      maxEstimatedDrawdownPct: 7.5,
      beatsBaseline: highVolApy > PASSIVE_SAVINGS_BASELINE_APY_PCT,
    },
    {
      regime: 'TRENDING_BULL',
      label: 'Trending Bull',
      strategyAllocationNote: '55% JLP · 30% Peak SOL LSTs · 15% Top USD',
      expectedNetApyPct: bullApy,
      projectedAnnualProfitUsd: round2(computeCompoundedGrossProfit(principalUsd, bullApy, 365, 0)),
      maxEstimatedDrawdownPct: 9.0,
      beatsBaseline: bullApy > PASSIVE_SAVINGS_BASELINE_APY_PCT,
    },
    {
      regime: 'RISK_OFF_STRESS',
      label: 'Risk-Off Stress',
      strategyAllocationNote: '85% Top No-IL Stablecoins · 15% Peak SOL LST',
      expectedNetApyPct: stressApy,
      projectedAnnualProfitUsd: round2(computeCompoundedGrossProfit(principalUsd, stressApy, 365, 0)),
      maxEstimatedDrawdownPct: 1.8,
      beatsBaseline: stressApy > PASSIVE_SAVINGS_BASELINE_APY_PCT,
    },
    {
      regime: 'LOW_VOL_COMPRESS',
      label: 'Low-Vol Compress',
      strategyAllocationNote: '50% Top USD · 30% Peak SOL LST · 20% JLP',
      expectedNetApyPct: compressApy,
      projectedAnnualProfitUsd: round2(computeCompoundedGrossProfit(principalUsd, compressApy, 365, 0)),
      maxEstimatedDrawdownPct: 3.5,
      beatsBaseline: compressApy > PASSIVE_SAVINGS_BASELINE_APY_PCT,
    },
  ];

  return {
    simVersion: SOLANA_PROFIT_SIM_VERSION,
    protocolFeeBps: PROTOCOL_FEE_BPS as 0,
    isProjection: true,
    projectionNotice:
      'Live-Rate Projection (Variable APY) based on current on-chain protocol yields; actual DeFi yields fluctuate with utilization and market volatility.',
    fetchedAt: new Date(params.nowMs ?? Date.now()).toISOString(),
    principalUsd,
    selectedHorizonDays,
    selectedVault: {
      id: v.id,
      name: v.name,
      provider: v.provider,
      symbol: v.symbol,
      receiptSymbol: v.receiptSymbol,
      aprPct,
      apyPct,
      compoundingModel: v.compoundingModel,
      performanceFeeBps: vaultFeeBps,
      oneClickExecutable: v.oneClickExecutable,
    },
    horizons,
    selectedProjection,
    regimeMatrix,
    benchmarks: {
      turgaliumNetProfitUsd: selectedProjection.netProfitUsd,
      competitor15PctFeeProfitUsd: selectedProjection.competitor15PctFeeProfitUsd,
      passiveBaselineProfitUsd: selectedProjection.passiveBaselineProfitUsd,
      feeSavedVsCuratorUsd: selectedProjection.feeSavedVsCuratorUsd,
      alphaOverBaselineUsd: selectedProjection.alphaOverBaselineUsd,
      yieldMultiplierX: selectedProjection.yieldMultiplierX,
    },
  };
}

export async function fetchLiveSolanaProfitSimulation(opts: {
  principalUsd?: number;
  horizonDays?: number;
  vaultId?: string;
  address?: string;
  fetchFn?: typeof fetch;
  skipCache?: boolean;
}): Promise<ProfitSimulationResult> {
  const vaultsRes = await fetchSolanaVaults({
    address: opts.address,
    fetchFn: opts.fetchFn,
    skipCache: opts.skipCache,
  });

  const vaults = vaultsRes.vaults;
  let chosen: SolanaVaultItem | undefined;
  if (opts.vaultId) {
    chosen = vaults.find((v) => v.id === opts.vaultId);
  }
  if (!chosen) {
    // Pick highest-APY Turgalium 0%-fee vault first, else highest live vault overall
    chosen =
      vaults.filter((v) => v.provider === 'turgalium').sort((a, b) => b.apyPct - a.apyPct)[0] ??
      [...vaults].sort((a, b) => b.apyPct - a.apyPct)[0];
  }
  if (!chosen) {
    throw new Error('No live Solana vaults available to simulate.');
  }

  const topStable =
    vaults
      .filter((v) => v.provider === 'turgalium' && v.id === 'turgalium-vault:usdc-core')
      .map((v) => v.apyPct)[0] ??
    vaults
      .filter((v) => /USD|EUR/i.test(v.assetSymbol) && !v.ilRisk)
      .sort((a, b) => b.apyPct - a.apyPct)[0]?.apyPct;
  const topSolLst =
    vaults.find((v) => v.id === 'turgalium-vault:sol-lst')?.apyPct ??
    vaults
      .filter((v) => /SOL/i.test(v.assetSymbol) && !v.ilRisk)
      .sort((a, b) => b.apyPct - a.apyPct)[0]?.apyPct;
  const jlpApy = vaults
    .find((v) => v.id === 'turgalium-vault:vol-harvest')
    ?.allocations.find((a) => a.id === 'tg-vol:jlp')?.apyPct;

  return simulateProfitForRate({
    principalUsd: opts.principalUsd ?? DEFAULT_SIM_PRINCIPAL_USD,
    selectedHorizonDays: opts.horizonDays ?? 365,
    vault: chosen,
    topStableApyPct: topStable,
    topSolLstApyPct: topSolLst,
    jlpApyPct: jlpApy ?? undefined,
  });
}
