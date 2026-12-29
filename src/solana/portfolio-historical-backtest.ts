import {
  LOOP_JLP_WEIGHT, LOOP_SOL_WEIGHT, LOOP_TARGET_LEVERAGE,
  PORTFOLIO_ALLOCATION_KEYS, PORTFOLIO_PRESET_SPECS, normalizeCustomWeights,
  type PortfolioAllocationKey,
} from './portfolio-monte-carlo.js';
import type { PortfolioHistoryDay } from './portfolio-history-data.js';

type Weights = Record<PortfolioAllocationKey, number>;
const INITIAL = 10_000;
const DAY = 86_400_000;
const round = (v: number) => {
  if (!Number.isFinite(v)) throw new Error('Non-finite portfolio replay.');
  return Math.round(v * 100) / 100;
};

export function parseHistoricalWeights(value: string): Weights {
  const parts = value.split(',');
  if (parts.length !== PORTFOLIO_ALLOCATION_KEYS.length || parts.some((s) => !/^\d{1,3}(\.\d)?$/.test(s))) {
    throw new Error('Supply four percentages with at most one decimal place.');
  }
  const tenths = parts.map((s) => Math.round(Number(s) * 10));
  if (tenths.reduce((sum, n) => sum + n, 0) !== 1_000) throw new Error('Portfolio weights must sum to 100%.');
  return Object.fromEntries(PORTFOLIO_ALLOCATION_KEYS.map((key, i) => [key, tenths[i]! / 10])) as Weights;
}

function checkSeries(series: PortfolioHistoryDay[]) {
  if (!Array.isArray(series) || series.length < 91 || series.length > 731) {
    throw new Error('Portfolio replay requires 91–731 consecutive daily observations.');
  }
  let last = 0;
  for (const [i, row] of series.entries()) {
    const ms = Date.parse(row?.day + 'T00:00:00Z');
    if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== row.day || (i && ms !== last + DAY)) {
      throw new Error('Invalid or missing portfolio date at row ' + i);
    }
    last = ms;
    for (const key of ['jupSolUsd', 'jlpUsd', 'usdcUsd', 'debtUsdcUsd'] as const) {
      if (!Number.isFinite(row[key]) || row[key] <= 0) throw new Error('Invalid ' + key + ' price on ' + row.day);
    }
    if (!Number.isFinite(row.usdcSupplyApyPct) || row.usdcSupplyApyPct <= -100 ||
        !Number.isFinite(row.usdcBorrowApyPct) || row.usdcBorrowApyPct < 0) {
      throw new Error('Invalid USDC rate on ' + row.day);
    }
  }
}

// All six balances are dollars at that day's mark. Only the modeled loop is
// collateral for its debt. A liquidation cannot take unrelated portfolio assets.
interface Positions {
  cash: number;
  stake: number;
  jlp: number;
  loopStake: number;
  loopJlp: number;
  debt: number;
}
const equity = (p: Positions) => p.cash + p.stake + p.jlp + p.loopStake + p.loopJlp - p.debt;

function rebalance(current: Positions, weights: Weights, leverage: number, cost: number): Positions {
  const before = equity(current);
  const oldStake = current.stake + current.loopStake;
  const oldJlp = current.jlp + current.loopJlp;
  const target = (capital: number) => {
    const loop = capital * weights.sol_loop / 100;
    return {
      cash: capital * weights.stable_yield / 100,
      stake: capital * weights.sol_staking / 100,
      jlp: capital * weights.jlp_fees / 100,
      loopStake: loop * leverage * LOOP_SOL_WEIGHT,
      loopJlp: loop * leverage * LOOP_JLP_WEIGHT,
      debt: loop * (leverage - 1),
    };
  };
  // Size trades using equity after transaction costs. Only the change in token
  // holdings trades against USDC, including collateral bought with borrowed cash.
  let next = target(before);
  for (let pass = 0; pass < 8; pass++) {
    const turnover = Math.abs(next.stake + next.loopStake - oldStake) + Math.abs(next.jlp + next.loopJlp - oldJlp);
    const after = Math.max(0, before - turnover * cost);
    if (Math.abs(after - equity(next)) < 1e-9) break;
    next = target(after);
  }
  return next;
}

function replay(days: PortfolioHistoryDay[], weights: Weights, stress: boolean) {
  const cost = stress ? 0.0075 : 0.0025;
  const start: Positions = { cash: INITIAL, stake: 0, jlp: 0, loopStake: 0, loopJlp: 0, debt: 0 };
  let p = rebalance(start, weights, LOOP_TARGET_LEVERAGE, cost);
  let peak = INITIAL;
  let drawdown = Math.max(0, 1 - equity(p) / peak);
  let resumeAfter = 0;
  let liquidations = 0;
  let defensiveExits = 0;
  let end = equity(p);

  for (let i = 1; i < days.length; i++) {
    const prev = days[i - 1]!;
    const now = days[i]!;
    // JLP and jupSOL marks already reflect changes in the tokens' values.
    // No additional fee or staking yield is added to those price returns.
    const stakeFactor = now.jupSolUsd / prev.jupSolUsd;
    const jlpFactor = now.jlpUsd / prev.jlpUsd;
    p.stake *= stakeFactor;
    p.jlp *= jlpFactor;
    p.loopStake *= stakeFactor;
    p.loopJlp *= jlpFactor;
    p.cash *= (now.usdcUsd / prev.usdcUsd) * (1 + now.usdcSupplyApyPct / 100) ** (1 / 365);
    p.debt *= (now.debtUsdcUsd / prev.debtUsdcUsd) * (1 + (now.usdcBorrowApyPct + (stress ? 0.5 : 0)) / 100) ** (1 / 365);

    const collateral = p.loopStake + p.loopJlp;
    if (p.debt > 0 && p.debt >= 0.72 * collateral) {
      const liquidated = p.debt >= 0.84 * collateral;
      const penalty = liquidated ? 0.10 * collateral : 1.4 * cost * p.debt;
      const remaining = Math.max(0, collateral - p.debt - penalty);
      const fraction = collateral > 0 ? remaining / collateral : 0;
      p.loopStake *= fraction;
      p.loopJlp *= fraction;
      p.debt = 0;
      if (liquidated) liquidations++;
      else defensiveExits++;
      resumeAfter = i + (liquidated ? 45 : 25);
    }
    if (i === days.length - 1) {
      // Liquidate the remaining positions once at the last mark. No final rebuy.
      end = Math.max(0, equity(p) - cost * (p.stake + p.jlp + p.loopStake + p.loopJlp));
    } else {
      if (i % 30 === 0) p = rebalance(p, weights, i >= resumeAfter ? LOOP_TARGET_LEVERAGE : 1, cost);
      end = equity(p);
    }
    peak = Math.max(peak, end);
    drawdown = Math.max(drawdown, 1 - end / peak);
  }
  return {
    endUsdPer10k: end,
    returnPct: (end / INITIAL - 1) * 100,
    maxDrawdownPct: drawdown * 100,
    defensiveExits,
    liquidations,
  };
}

function display(result: ReturnType<typeof replay>) {
  return {
    ...result,
    endUsdPer10k: round(result.endUsdPer10k),
    returnPct: round(result.returnPct),
    maxDrawdownPct: round(result.maxDrawdownPct),
  };
}

/** Compare fixed weights on common dates. The last third restarts with fresh capital.
 * No rankings, forecasts, optimizer path draws or current rates enter this calculation.
 */
export function runPortfolioHistoricalBacktest(
  series: PortfolioHistoryDay[],
  custom?: Weights,
  source: 'provided_series' | 'kamino_daily_reserve_metrics' = 'provided_series',
) {
  checkSeries(series);
  if (custom !== undefined) {
    for (const k of PORTFOLIO_ALLOCATION_KEYS) {
      if (typeof custom[k] !== 'number') throw new Error('Invalid custom portfolio weight.');
    }
    parseHistoricalWeights(PORTFOLIO_ALLOCATION_KEYS.map((k) => custom[k]).join(','));
  }
  const mixes = PORTFOLIO_PRESET_SPECS.map((spec) => {
    const weights = spec.isCustom ? normalizeCustomWeights(custom) : { ...spec.weights };
    const reduced = {
      stable_yield: (100 + weights.stable_yield) / 2,
      sol_staking: weights.sol_staking / 2, jlp_fees: weights.jlp_fees / 2, sol_loop: weights.sol_loop / 2,
    };
    return { id: spec.id, name: spec.name, weights, reduced };
  });
  const elapsed = series.length - 1;
  const finalThird = Math.ceil(elapsed / 3);
  const periods = [...new Set([elapsed, finalThird, 365, 180, 90])].filter((d) => d <= elapsed).sort((a, b) => a - b);
  // Count separate 90-day windows ending at the latest mark. Adjacent windows
  // share a boundary price, never a return. Omit the incomplete oldest window.
  const windows = [];
  for (let i = elapsed % 90; i + 90 <= elapsed; i += 90) {
    const block = series.slice(i, i + 91);
    windows.push({
      start: block[0]!.day, end: block[90]!.day,
      results: mixes.map(({ id, weights, reduced }) => {
        const base = replay(block, weights, false);
        const half = replay(block, reduced, false);
        return {
          id, base: display(base), halfRisk: display(half),
          improvedReturn: half.returnPct > base.returnPct,
          reducedDrawdown: half.maxDrawdownPct < base.maxDrawdownPct,
        };
      }),
    });
  }
  return {
    version: 'turgalium-portfolio-history-v1',
    generatedAt: new Date().toISOString(),
    source,
    observations: series.length,
    elapsedDays: elapsed,
    finalThirdDays: finalThird,
    windows,
    method: 'Historical proxy per $10,000 with no deposits. Kamino USDC lending, jupSOL and JLP marks. Monthly (30-day) rebalancing. Entry, exit and turnover cost 0.25% per dollar traded. Stress triples fees and adds 0.50 percentage points to USDC borrowing.',
    loopModel: '[MOCK / SYNTHETIC] The growth allocation models 2.1× exposure to 55% JLP and 45% jupSOL financed with USDC. Daily marks trigger a debt exit at 72% LTV and a liquidation charge of 10% of collateral at 84%. Re-entry waits 25 or 45 days and the next rebalance. Actual protocol terms and intraday liquidation may differ.',
    mixes,
    periods: periods.map((days) => {
      const sample = series.slice(-days - 1);
      return {
        days, start: sample[0]!.day, end: sample[days]!.day,
        results: mixes.map(({ id, weights, reduced }) => ({
          id,
          base: display(replay(sample, weights, false)),
          higherCosts: display(replay(sample, weights, true)),
          halfRisk: display(replay(sample, reduced, false)),
          halfRiskHigherCosts: display(replay(sample, reduced, true)),
        })),
      };
    }),
  };
}
