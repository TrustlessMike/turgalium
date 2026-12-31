/**
 * Turgalium Interactive Portfolio Monte Carlo Studio
 *
 * Mounts inside #portfolioMonteCarloRoot inside #view-portfolio.
 * Consumes POST /api/solana/portfolio-monte-carlo and /api/solana/portfolio-monte-carlo/optimize.
 * Exposes window.TurgaliumPortfolioStudio = {
 *   open, refresh, runSimulation, applyPreset, optimizeMix, openActionPlan, closeActionPlan, buildShareUrl
 * }.
 *
 * Security: All dynamic strings are rendered strictly via textContent / createElement /
 * createElementNS — zero innerHTML interpolation with API data.
 */
import { createUiIcon } from './turgalium-svg.js?v=14';
import { createAnalysisToggle } from './analysis-view.js?v=2';

(() => {

  const MAX_MONTHLY_ADDITION = 10_000;
  const API_ENDPOINT = '/api/solana/portfolio-monte-carlo';
  const OPTIMIZE_ENDPOINT = '/api/solana/portfolio-monte-carlo/optimize';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const VALID_PORTFOLIO_IDS = new Set([
    'safe_vaults',
    'sol_staking_shield',
    'balanced_all_weather',
    'jlp_fee_harvester',
    'kelly_growth_loops',
    'custom',
  ]);
  const VALID_RISK_PROFILES = new Set(['balanced', 'preserve', 'growth', 'aggressive', 'custom']);

  const PRESETS = [
    {
      id: 'protect_cash',
      glyph: 'vault',
      title: 'Protect Cash',
      patch: {
        principalUsd: 25000,
        monthlyContributionUsd: 250,
        horizonDays: 365,
        targetReturnPct: 10,
        maxDrawdownTolerancePct: 8,
        regimeFocus: 'all_weather',
        riskProfile: 'preserve',
      },
    },
    {
      id: 'balanced_growth',
      glyph: 'balance',
      title: 'Balanced Growth',
      patch: {
        principalUsd: 25000,
        monthlyContributionUsd: 500,
        horizonDays: 365,
        targetReturnPct: 25,
        maxDrawdownTolerancePct: 15,
        regimeFocus: 'all_weather',
        riskProfile: 'balanced',
      },
    },
    {
      id: 'build_wealth',
      glyph: 'growth',
      title: 'Build Wealth',
      patch: {
        principalUsd: 50000,
        monthlyContributionUsd: 1000,
        horizonDays: 1095,
        targetReturnPct: 60,
        maxDrawdownTolerancePct: 22,
        regimeFocus: 'all_weather',
        riskProfile: 'growth',
      },
    },
    {
      id: 'stress_test',
      glyph: 'stress',
      title: 'Stress Test',
      patch: {
        principalUsd: 25000,
        monthlyContributionUsd: 500,
        horizonDays: 365,
        targetReturnPct: 10,
        maxDrawdownTolerancePct: 15,
        regimeFocus: 'stress',
        riskProfile: 'balanced',
      },
    },
  ];

  const HORIZONS = [
    { days: 90, label: '3 Mo', full: '3 Months' },
    { days: 180, label: '6 Mo', full: '6 Months' },
    { days: 365, label: '1 Yr', full: '1 Year' },
    { days: 730, label: '2 Yr', full: '2 Years' },
    { days: 1095, label: '3 Yr', full: '3 Years' },
  ];

  const REGIMES = [
    { id: 'all_weather', label: 'All-Weather Blend', short: 'All-Weather', color: 'var(--ink-0)', wide: true },
    { id: 'bull', label: 'Bull Market', short: 'Bull Market', color: 'var(--allow)' },
    { id: 'sideways', label: 'Calm Sideways', short: 'Calm Sideways', color: 'var(--ink-3)' },
    { id: 'bear', label: 'Bear Market', short: 'Bear Market', color: 'var(--hold)' },
    { id: 'stress', label: 'Flash Crash Stress', short: 'Flash Crash', color: 'var(--block)', stress: true },
  ];

  const DEPTHS = [
    { paths: 1000, label: '1,000 runs' },
    { paths: 2500, label: '2,500 runs' },
    { paths: 5000, label: '5,000 runs' },
  ];

  const CUSTOM_BUCKETS = [
    {
      key: 'stable_yield',
      label: 'USD Yield Vaults',
      desc: 'Dollar-pegged lending vaults for steady income and minimal drops',
      color: 'var(--pmc-action)',
    },
    {
      key: 'sol_staking',
      label: 'SOL Staking (LSTs)',
      desc: 'Liquid-staked SOL earning native staking rewards with upside',
      color: 'var(--pmc-slate)',
    },
    {
      key: 'jlp_fees',
      label: 'JLP Fee Harvester',
      desc: 'Perpetual exchange liquidity pool collecting live trader fees',
      color: 'var(--pmc-ink-0)',
    },
    {
      key: 'sol_loop',
      label: 'SOL/JLP Growth Loops',
      desc: 'Capped-leverage yield loops for stronger upside and sharper swings',
      color: 'var(--pmc-bronze)',
    },
  ];

  const WEIGHT_KEYS = CUSTOM_BUCKETS.map((bucket) => bucket.key);

  const CUSTOM_MIX_TEMPLATES = [
    {
      label: 'Conservative',
      weights: { stable_yield: 65, sol_staking: 20, jlp_fees: 15, sol_loop: 0 },
    },
    {
      label: 'Balanced Core',
      weights: { stable_yield: 35, sol_staking: 30, jlp_fees: 25, sol_loop: 10 },
    },
    {
      label: 'Yield + Growth',
      weights: { stable_yield: 15, sol_staking: 30, jlp_fees: 35, sol_loop: 20 },
    },
    {
      label: 'Even 25% Split',
      weights: { stable_yield: 25, sol_staking: 25, jlp_fees: 25, sol_loop: 25 },
    },
  ];

  const SLEEVE_META = {
    stable_yield: {
      label: 'USD Yield Vaults',
      color: 'var(--pmc-action)',
      actionNote: 'Park in dollar-pegged Solana lending vaults for steady income and downside cushion.',
    },
    sol_staking: {
      label: 'SOL Staking (LSTs)',
      color: 'var(--pmc-slate)',
      actionNote: 'Hold liquid-staked SOL (JitoSOL, jupSOL, or INF) to earn staking yield plus SOL upside.',
    },
    jlp_fees: {
      label: 'JLP Fee Harvester',
      color: 'var(--pmc-ink-0)',
      actionNote: 'Allocate to Jupiter Perps liquidity (JLP) to capture live trader fees without leverage.',
    },
    sol_loop: {
      label: 'SOL/JLP Growth Loops',
      color: 'var(--pmc-bronze)',
      actionNote: 'Use capped-leverage growth loops for higher upside and monitor health factor during dips.',
    },
  };

  const BUCKET_COLOR_MAP = {
    stable_yield: SLEEVE_META.stable_yield.color,
    sol_staking: SLEEVE_META.sol_staking.color,
    jlp_fees: SLEEVE_META.jlp_fees.color,
    sol_loop: SLEEVE_META.sol_loop.color,
  };

  const DEFAULT_STATE = {
    principalUsd: 25000,
    monthlyContributionUsd: 500,
    horizonDays: 365,
    targetReturnPct: 25,
    maxDrawdownTolerancePct: 15,
    regimeFocus: 'all_weather',
    riskProfile: 'balanced',
    paths: 1000,
    seed: null,
    useLiveRates: false,
    activePresetId: 'balanced_growth',
    customWeights: {
      stable_yield: 35,
      sol_staking: 25,
      jlp_fees: 25,
      sol_loop: 15,
    },
  };

  const state = {
    ...DEFAULT_STATE,
    customWeights: { ...DEFAULT_STATE.customWeights },
    selectedPortfolioId: null,
    userPinnedPortfolio: false,
    data: null,
    isLoading: false,
    isOptimizing: false,
    hasLoadedOnce: false,
    errorMessage: null,
    appliedLeverUndo: null,
    optimizationResult: null,
    walletWeights: null,
    walletBenchmarkDismissed: false,
    actionPlanPortfolioId: null,
    mathDetailsOpen: false,
    hoveredFanIndex: null,
    hoveredHistIndex: null,
  };

  let mounted = false;
  let isOpeningView = false;
  let bootUrlPrincipalConsumed = false;
  let debounceTimer = null;
  let copyLinkTimer = null;
  let copyActionPlanTimer = null;
  let activeAbortController = null;
  let inFlightPayloadKey = null;
  let inFlightPromise = null;
  let requestSeq = 0;
  let resizeObserver = null;
  let controlsResizeObserver = null;
  let resizeRaf = 0;
  let openResizeRaf = 0;
  let lastFocusedBeforeDrawer = null;
  let drawerKeyListenerBound = false;
  let dom = {};

  // =====================================================================
  // HELPERS (DOM, SVG, FORMATTING, MATH)
  // =====================================================================

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs = {}, text) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  function clearNode(node) {
    if (!node) return;
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function clamp(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function safeNum(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmtUsd(value) {
    const n = safeNum(value, 0);
    const abs = Math.abs(n);
    const rounded = abs >= 100 ? Math.round(n) : Math.round(n * 100) / 100;
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: abs >= 100 ? 0 : 2,
    }).format(rounded);
  }

  function fmtSignedUsd(value) {
    const n = safeNum(value, 0);
    if (n > 0) return '+' + fmtUsd(n);
    if (n < 0) return '-' + fmtUsd(Math.abs(n));
    return '$0';
  }

  function fmtUsdCompact(value) {
    const n = safeNum(value, 0);
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 1_000_000) {
      const m = abs / 1_000_000;
      return sign + '$' + (m >= 10 ? m.toFixed(1) : m.toFixed(2)).replace(/\.00$/, '') + 'M';
    }
    if (abs >= 1000) {
      const k = abs / 1000;
      return sign + '$' + (k >= 100 ? Math.round(k) : Number(k.toFixed(1))) + 'k';
    }
    return sign + '$' + Math.round(abs);
  }

  function fmtPoints(value) {
    const n = Number(Math.abs(value).toFixed(1));
    return `${n} percentage ${n === 1 ? 'point' : 'points'}`;
  }

  function fmtPct(value, digits = 1) {
    const n = safeNum(value, 0);
    return Number(n.toFixed(digits)) + '%';
  }

  function fmtSignedPct(value, digits = 1) {
    const n = safeNum(value, 0);
    const formatted = Number(Math.abs(n).toFixed(digits)) + '%';
    if (n > 0) return '+' + formatted;
    if (n < 0) return '-' + formatted;
    return '0%';
  }

  function fmtHorizonLabel(days) {
    const match = HORIZONS.find((h) => h.days === Number(days));
    if (match) return match.full;
    const months = Math.round(safeNum(days, 365) / 30.4375);
    if (months >= 12 && months % 12 === 0) {
      const yrs = months / 12;
      return yrs === 1 ? '1 Year' : `${yrs} Years`;
    }
    return `${Math.max(1, months)} Months`;
  }

  function setSliderProgress(inputEl) {
    if (!inputEl) return;
    const min = Number(inputEl.min) || 0;
    const max = Number(inputEl.max) || 100;
    const val = clamp(inputEl.value, min, max);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    inputEl.style.setProperty('--pct', pct.toFixed(2) + '%');
  }

  function scrollToStudioResult(target) {
    if (!target) return;
    const headerHeight = document.querySelector('#appShell .app-topbar')?.offsetHeight || 0;
    target.style.scrollMarginTop = `${headerHeight + 12}px`;
    target.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'start',
    });
  }

  function roundWeight(value) {
    return Math.round(clamp(value, 0, 100) * 10) / 10;
  }

  // Match the engine's largest-remainder rounding to tenths of a percentage point.
  // Divide by the largest weight first so even large finite inputs cannot overflow the sum.
  function allocateWeights(rawWeights, keys = WEIGHT_KEYS, totalUnits = 1000, unitsPerPct = 10) {
    const cleaned = keys.map((k) => Math.max(0, safeNum(rawWeights?.[k], 0)));
    const largest = Math.max(...cleaned);
    const scaled = cleaned.map((v) => (largest > 0 ? v / largest : 1));
    const total = scaled.reduce((acc, v) => acc + v, 0);
    const exact = scaled.map((v) => (v / total) * totalUnits);
    const floors = exact.map((v) => Math.floor(v));
    const remainder = totalUnits - floors.reduce((acc, v) => acc + v, 0);
    const order = exact
      .map((v, idx) => ({ idx, frac: v - floors[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < remainder; i++) {
      floors[order[i % order.length].idx] += 1;
    }
    const out = {};
    keys.forEach((k, idx) => {
      out[k] = floors[idx] / unitsPerPct;
    });
    return out;
  }

  function rebalanceCustomWeights(current, changedKey, nextRawVal) {
    const nextVal = roundWeight(nextRawVal);
    const others = WEIGHT_KEYS.filter((key) => key !== changedKey);
    // Preserve existing whole-percent slider behavior for whole-percent mixes.
    const scale = Number.isInteger(nextVal) && others.every((key) => Number.isInteger(current[key])) ? 1 : 10;
    const unitsLeft = 100 * scale - Math.round(nextVal * scale);
    return { ...allocateWeights(current, others, unitsLeft, scale), [changedKey]: nextVal };
  }

  function rateToneClass(pct) {
    const n = safeNum(pct, 0);
    if (n >= 68) return 'pmc-rate-high';
    if (n >= 45) return 'pmc-rate-mid';
    if (n >= 25) return 'pmc-rate-low';
    return 'pmc-rate-poor';
  }

  function riskPillClass(riskLevel) {
    const s = String(riskLevel || '').trim().toLowerCase();
    if (s === 'low' || s.includes('conservative') || s.includes('steady')) {
      return 'pmc-pill-emerald';
    }
    if (s === 'moderate-high' || s === 'medium-high') {
      return 'pmc-pill-amber';
    }
    if (s === 'high' || s.includes('high') || s.includes('aggressive')) {
      return 'pmc-pill-coral';
    }
    return 'pmc-pill-teal';
  }

  function formatRiskLabel(riskLevel) {
    const raw = String(riskLevel || '').trim();
    if (!raw) return '';
    return /risk$/i.test(raw) ? raw : `${raw} Risk`;
  }

  function getRegimeLabel(regimeId) {
    const found = REGIMES.find((r) => r.id === regimeId);
    return found ? found.label : String(regimeId || 'All-Weather Blend');
  }

  function isResponseSyncedWithInputs() {
    const inp = state.data?.inputs;
    if (!inp) return false;
    return (
      Math.round(safeNum(inp.principalUsd)) === Math.round(state.principalUsd) &&
      Math.round(safeNum(inp.monthlyContributionUsd)) === Math.round(state.monthlyContributionUsd) &&
      Math.round(safeNum(inp.horizonDays)) === Math.round(state.horizonDays) &&
      Math.round(safeNum(inp.targetReturnPct)) === Math.round(state.targetReturnPct)
    );
  }

  function getEstimatedTotalContributed() {
    if (isResponseSyncedWithInputs() && Number.isFinite(Number(state.data.inputs.totalContributedUsd))) {
      return Math.round(Number(state.data.inputs.totalContributedUsd));
    }
    const totalDcaUsd = state.monthlyContributionUsd * ((state.horizonDays * 12) / 365);
    return Math.round(state.principalUsd + totalDcaUsd);
  }

  function getEstimatedTargetValue() {
    if (isResponseSyncedWithInputs() && Number.isFinite(Number(state.data.inputs.targetValueUsd))) {
      return Math.round(Number(state.data.inputs.targetValueUsd));
    }
    const contrib = getEstimatedTotalContributed();
    return Math.round(contrib + state.principalUsd * (state.targetReturnPct / 100));
  }

  function getSelectedPortfolio(data) {
    if (!data || !Array.isArray(data.portfolios) || data.portfolios.length === 0) return null;
    if (state.selectedPortfolioId) {
      const exact = data.portfolios.find((p) => p.id === state.selectedPortfolioId);
      if (exact) return exact;
    }
    const recId = data.bestRecommendation?.portfolioId;
    if (recId) {
      const rec = data.portfolios.find((p) => p.id === recId);
      if (rec) return rec;
    }
    return data.portfolios.find((p) => p.isRecommended) || data.portfolios[0];
  }

  function snapshotInputs() {
    return {
      principalUsd: state.principalUsd,
      monthlyContributionUsd: state.monthlyContributionUsd,
      horizonDays: state.horizonDays,
      targetReturnPct: state.targetReturnPct,
      maxDrawdownTolerancePct: state.maxDrawdownTolerancePct,
      regimeFocus: state.regimeFocus,
      riskProfile: state.riskProfile,
      paths: state.paths,
      seed: state.seed,
      useLiveRates: state.useLiveRates,
      activePresetId: state.activePresetId,
      customWeights: { ...state.customWeights },
      selectedPortfolioId: state.selectedPortfolioId,
      userPinnedPortfolio: state.userPinnedPortfolio,
    };
  }

  function restoreSnapshot(snap) {
    if (!snap) return;
    state.principalUsd = snap.principalUsd;
    state.monthlyContributionUsd = snap.monthlyContributionUsd;
    state.horizonDays = snap.horizonDays;
    state.targetReturnPct = snap.targetReturnPct;
    state.maxDrawdownTolerancePct = snap.maxDrawdownTolerancePct;
    state.regimeFocus = snap.regimeFocus;
    state.riskProfile = snap.riskProfile;
    state.paths = snap.paths;
    if (typeof snap.useLiveRates === 'boolean') {
      state.useLiveRates = snap.useLiveRates;
    }
    state.activePresetId = snap.activePresetId;
    state.customWeights = { ...snap.customWeights };
    state.selectedPortfolioId = snap.selectedPortfolioId;
    state.userPinnedPortfolio = snap.userPinnedPortfolio;
    state.seed = snap.seed;
  }

  function parseValidWalletWeights(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    let total = 0;
    for (const k of WEIGHT_KEYS) {
      const v = Number(raw[k] ?? 0);
      if (!Number.isFinite(v) || v < 0) return null;
      total += v;
    }
    if (total <= 0) return null;
    return allocateWeights(raw);
  }

  function weightsEqual(a, b) {
    if (!a || !b) return false;
    return WEIGHT_KEYS.every((key) => roundWeight(a[key]) === roundWeight(b[key]));
  }

  function allocateDollarsExact(totalUsd, allocations) {
    const cleanTotal = Math.max(0, Math.round(safeNum(totalUsd, 0)));
    const active = (Array.isArray(allocations) ? allocations : []).filter((a) => safeNum(a.weightPct, 0) > 0);
    if (active.length === 0) return [];
    const weightSum = active.reduce((acc, a) => acc + Math.max(0, safeNum(a.weightPct, 0)), 0);
    if (weightSum <= 0) return active.map((a) => ({ ...a, dollars: 0 }));

    const exact = active.map((a) => (Math.max(0, safeNum(a.weightPct, 0)) / weightSum) * cleanTotal);
    const floors = exact.map((v) => Math.floor(v));
    let remainder = cleanTotal - floors.reduce((acc, v) => acc + v, 0);
    const order = exact
      .map((v, idx) => ({ idx, frac: v - floors[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < remainder; i++) {
      floors[order[i % order.length].idx] += 1;
    }
    return active.map((a, idx) => ({
      ...a,
      dollars: floors[idx],
    }));
  }

  function formatDataSourceLabel(dataSource) {
    if (dataSource === 'live_solana_vaults') return 'Live On-Chain Rates';
    if (dataSource === 'calibrated_baseline_fallback') return 'Baseline Rates (Live Unavailable)';
    return 'Calibrated baseline';
  }

  async function copyTextToClipboard(text) {
    const str = String(text ?? '');
    if (!str) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch {
      // Fall through to execCommand fallback
    }
    let area = null;
    try {
      area = document.createElement('textarea');
      area.value = str;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      area.style.top = '0';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.focus();
      area.select();
      const copied = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      return Boolean(copied);
    } catch {
      return false;
    } finally {
      if (area && area.parentNode) {
        area.parentNode.removeChild(area);
      }
    }
  }

  function buildShareUrl() {
    const params = new URLSearchParams();
    params.set('view', 'portfolio');
    params.set('principal', String(Math.round(state.principalUsd)));
    params.set('monthly', String(Math.round(state.monthlyContributionUsd)));
    params.set('horizon', String(Math.round(state.horizonDays)));
    params.set('target', String(Math.round(state.targetReturnPct)));
    params.set('drop', String(Math.round(state.maxDrawdownTolerancePct)));
    params.set('regime', String(state.regimeFocus));
    params.set('riskProfile', state.riskProfile);
    if (Number.isInteger(state.seed)) params.set('seed', String(state.seed));
    const weightsCsv = WEIGHT_KEYS.map((key) => roundWeight(state.customWeights[key])).join(',');
    params.set('weights', weightsCsv);
    if (state.paths !== DEFAULT_STATE.paths) {
      params.set('paths', String(state.paths));
    }
    if (state.useLiveRates) {
      params.set('live', '1');
    }
    if (state.userPinnedPortfolio && state.selectedPortfolioId && VALID_PORTFOLIO_IDS.has(state.selectedPortfolioId)) {
      params.set('portfolio', state.selectedPortfolioId);
    }
    const base =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}${window.location.pathname || '/'}`
        : '/';
    return `${base}?${params.toString().replace(/%2C/gi, ',')}`;
  }

  // =====================================================================
  // MOUNT PERSISTENT SHELL (SLIDERS STAY MOUNTED FOR SMOOTH INTERACTION)
  // =====================================================================

  function mountShell() {
    const root = document.getElementById('portfolioMonteCarloRoot');
    if (!root) return false;
    if (mounted && root.querySelector('.pmc-studio')) return true;

    clearNode(root);

    const studio = el('div', 'pmc-studio');
    studio.id = 'pmcStudio';

    // 1. HEADER + QUICK GOAL PRESETS
    const header = el('header', 'pmc-header');
    const headerTop = el('div', 'pmc-header-top');

    const titleBlock = el('div', 'pmc-title-block');
    const h1 = el('h1', 'pmc-h1', 'Portfolio Simulator');
    const headerActions = el('div', 'pmc-header-actions');

    const liveRatesToggle = el('button', 'pmc-live-toggle');
    liveRatesToggle.type = 'button';
    liveRatesToggle.id = 'pmcLiveRatesToggle';
    liveRatesToggle.setAttribute('role', 'switch');
    liveRatesToggle.setAttribute('aria-checked', String(Boolean(state.useLiveRates)));
    const liveTrack = el('span', 'pmc-live-track');
    liveTrack.setAttribute('aria-hidden', 'true');
    const liveThumb = el('span', 'pmc-live-thumb');
    liveTrack.appendChild(liveThumb);
    liveRatesToggle.setAttribute('aria-label', 'Live rates from on-chain vaults');
    const liveLabel = el('span', 'pmc-live-label', 'Live rates');
    liveRatesToggle.append(liveTrack, liveLabel);
    liveRatesToggle.addEventListener('click', () => {
      state.useLiveRates = !state.useLiveRates;
      state.seed = null;
      clearOptimizationResult();
      syncLiveRatesUI();
      runSimulation();
    });

    const rateSourceBadge = el('span', 'pmc-rate-source-badge pmc-hidden');
    rateSourceBadge.id = 'pmcRateSourceBadge';
    rateSourceBadge.setAttribute('role', 'status');
    rateSourceBadge.setAttribute('aria-live', 'polite');

    const copyLinkBtn = el('button', 'pmc-copy-link-btn');
    copyLinkBtn.type = 'button';
    copyLinkBtn.id = 'pmcCopyLinkBtn';
    const copyLinkLabel = el('span', 'pmc-copy-link-label', 'Copy link');
    copyLinkBtn.append(createUiIcon('link', 16), copyLinkLabel);
    copyLinkBtn.addEventListener('click', () => {
      const shareUrl = buildShareUrl();
      copyTextToClipboard(shareUrl).then((copied) => {
        clearTimeout(copyLinkTimer);
        copyLinkBtn.classList.toggle('is-copied', Boolean(copied));
        copyLinkBtn.classList.toggle('is-copy-failed', !copied);
        copyLinkLabel.textContent = copied ? 'Link Copied!' : 'Copy Failed';
        copyLinkTimer = setTimeout(() => {
          copyLinkBtn.classList.remove('is-copied', 'is-copy-failed');
          copyLinkLabel.textContent = 'Copy link';
        }, 2400);
      });
    });

    const statusPill = el('div', 'pmc-status-pill');
    statusPill.id = 'pmcStatusPill';
    statusPill.setAttribute('role', 'status');
    statusPill.setAttribute('aria-live', 'polite');
    const statusDot = el('span', 'pmc-status-dot');
    const statusText = el('span', null, 'Ready to simulate');
    statusPill.append(statusDot, statusText);

    titleBlock.append(h1, statusPill);
    headerActions.append(liveRatesToggle, copyLinkBtn, rateSourceBadge);
    const analysisToggle = createAnalysisToggle(root,
      'pmcControls pmcStage pmcHistoryPanel pmcLeversSection pmcPortfoliosSection pmcMatrixSection pmcGoalsSection');
    headerTop.append(titleBlock, headerActions, analysisToggle);

    const presetsWrap = el('div', 'pmc-presets-wrap analysis-detail');
    const presetGrid = el('div', 'pmc-preset-grid');
    presetGrid.setAttribute('role', 'group');
    presetGrid.setAttribute('aria-label', 'Quick portfolio goal presets');

    const presetButtons = {};
    PRESETS.forEach((preset) => {
      const btn = el('button', 'pmc-preset-btn');
      btn.type = 'button';
      btn.dataset.preset = preset.id;
      const t = el('span', 'pmc-preset-title', preset.title);
      const { principalUsd, targetReturnPct, horizonDays } = preset.patch;
      const horizon = HORIZONS.find(h => h.days === horizonDays);
      const d = el('span', 'pmc-preset-desc', `${targetReturnPct}% goal · ${horizon.label.toLowerCase()}`);
      d.prepend(el('span', 'pmc-preset-value', `$${principalUsd / 1000}k · `));
      btn.setAttribute('aria-label',
        `${preset.title}, ${fmtUsd(principalUsd)}, ${targetReturnPct}% goal in ${horizon.full}`);
      btn.append(createUiIcon(preset.glyph, 22), t, d);
      btn.addEventListener('click', () => {
        applyPreset(preset.id);
      });
      presetButtons[preset.id] = btn;
      presetGrid.appendChild(btn);
    });

    presetsWrap.append(presetGrid);
    header.append(headerTop, presetsWrap);

    // 2. APPLIED LEVER BANNER + OPTIMIZATION BANNER + ERROR BANNER
    const appliedBanner = el('div', 'pmc-applied-banner hidden');
    appliedBanner.id = 'pmcAppliedBanner';
    appliedBanner.setAttribute('role', 'status');
    const appliedText = el('span', 'pmc-applied-text');
    const undoBtn = el('button', 'pmc-undo-btn', 'Undo Change');
    undoBtn.type = 'button';
    undoBtn.addEventListener('click', () => {
      if (!state.appliedLeverUndo) return;
      const { prevSnapshot, fromHistory } = state.appliedLeverUndo;
      restoreSnapshot(prevSnapshot);
      state.appliedLeverUndo = null;
      syncControlsToDom();
      syncCustomMixToDom();
      syncLiveRatesUI();
      syncAppliedBanner();
      runSimulation();
      if (fromHistory) {
        dom.historyPanel.querySelector('summary').focus({ preventScroll: true });
        scrollToStudioResult(dom.historyPanel);
      }
    });
    appliedBanner.append(appliedText, undoBtn);

    const optBanner = el('div', 'pmc-opt-banner hidden');
    optBanner.id = 'pmcOptimizeBanner';
    optBanner.setAttribute('role', 'status');
    optBanner.setAttribute('aria-live', 'polite');
    const optCopy = el('div', 'pmc-opt-copy');
    const optTopRow = el('div', 'pmc-opt-top-row');
    const optBadge = el('span', 'pmc-pill pmc-pill-teal', 'Optimizer result');
    const optMeta = el('span', 'pmc-opt-meta');
    optTopRow.append(optBadge, optMeta);
    const optHeadline = el('div', 'pmc-opt-headline');
    const optCheck = el('div', 'pmc-opt-check');
    optCheck.id = 'pmcOptimizeValidation';
    const optDetails = el('details', 'pmc-opt-details');
    const optExplanation = el('p', 'pmc-opt-explanation');
    optDetails.append(el('summary', null, 'How the mixes were compared'), optExplanation);
    optCopy.append(optTopRow, optHeadline, optCheck, optDetails);
    const optUndoBtn = el('button', 'pmc-opt-undo-btn', 'Undo');
    optUndoBtn.type = 'button';
    optUndoBtn.id = 'pmcOptimizeUndoBtn';
    optUndoBtn.addEventListener('click', () => {
      if (!state.optimizationResult?.prevSnapshot) return;
      restoreSnapshot(state.optimizationResult.prevSnapshot);
      state.optimizationResult = null;
      syncControlsToDom();
      syncCustomMixToDom();
      syncLiveRatesUI();
      syncOptimizeBanner();
      runSimulation();
    });
    optBanner.append(optCopy, optUndoBtn);

    const errorBanner = el('div', 'pmc-error-banner hidden');
    errorBanner.id = 'pmcErrorBanner';
    errorBanner.setAttribute('role', 'alert');
    const errorCopy = el('div', 'pmc-error-copy');
    const errorTitle = el('div', 'pmc-error-title', 'Could not run the simulation right now');
    const errorDetail = el('div', 'pmc-error-detail');
    errorCopy.append(errorTitle, errorDetail);
    const retryBtn = el('button', 'pmc-retry-btn', 'Try Again');
    retryBtn.type = 'button';
    retryBtn.addEventListener('click', () => {
      runSimulation();
    });
    errorBanner.append(errorCopy, retryBtn);

    // 3. MAIN WORKSPACE (LEFT RAIL CONTROLS + RIGHT ANALYTICAL STAGE)
    const workspace = el('div', 'pmc-workspace');

    const controlsPanel = buildControlsPanel();
    const stage = el('div', 'pmc-stage');
    stage.id = 'pmcStage';

    // Loading card (initial load only)
    const loadingCard = el('div', 'pmc-loading-card');
    loadingCard.id = 'pmcLoadingCard';
    const spinner = el('div', 'pmc-spinner');
    const loadingTitle = el('h2', 'pmc-loading-title', 'Simulating 1,000 Solana market paths');
    const loadingSub = el(
      'p',
      'pmc-loading-sub',
      'Comparing steady dollar vaults, SOL staking, JLP fee harvesting, growth loops, and your custom mix.'
    );
    loadingCard.append(spinner, loadingTitle, loadingSub);

    const walletBenchmarkHost = el('div', 'pmc-wallet-host pmc-hidden');
    walletBenchmarkHost.id = 'pmcWalletBenchmarkHost';

    const heroHost = el('div');
    heroHost.id = 'pmcHeroHost';
    const resultStatus = el('span', 'pmc-result-status analysis-summary');
    resultStatus.setAttribute('role', 'status');
    dom.resultStatus = resultStatus;
    const art = el('tg-art', 'motion-art pmc-result-art analysis-summary');
    art.dataset.art = 'portfolio';
    art.setAttribute('aria-hidden', 'true');
    const image = el('img');
    image.alt = '';
    image.width = image.height = 100;
    image.src = '/art/portfolio.webp?v=3';
    art.appendChild(image);

    const fanCard = buildFanChartShell();
    const histCard = buildHistogramShell();

    const pending = el('p', 'pmc-pending analysis-summary pmc-hidden', 'Updating your simulation…');
    pending.setAttribute('role', 'status');
    dom.pending = pending;
    stage.append(pending, resultStatus);
    stage.append(loadingCard, walletBenchmarkHost, heroHost, art, fanCard, histCard);
    workspace.append(controlsPanel, stage);

    const historyPanel = el('details', 'pmc-history');
    historyPanel.id = 'pmcHistoryPanel';
    const historyIntro = el('summary', 'pmc-history-summary');
    historyIntro.append(el('strong', '', 'Backtest these portfolios'), el('span', '',
      'Compare a $10,000 investment with a higher USDC allocation using up to two years of daily market data.'));
    const historyContent = el('div', 'pmc-history-content');
    historyPanel.append(historyIntro, historyContent);
    historyPanel.addEventListener('toggle', async () => {
      if (!historyPanel.open) {
        dom.historyView?.pause();
        return;
      }
      if (!dom.historyView) {
        historyContent.textContent = 'Opening historical comparison…';
        try {
          const { createPortfolioHistory } = await import('./portfolio-history.js?v=2');
          dom.historyView ??= createPortfolioHistory(historyContent, {
            allocateWeights,
            selectMix(id) {
              state.selectedPortfolioId = id;
              state.userPinnedPortfolio = true;
              renderPortfolioDrivenViews();
            },
            async simulateMix(weights) {
              const change = {
                title: 'More USDC in your custom simulation',
                prevSnapshot: snapshotInputs(),
                fromHistory: true,
              };
              state.appliedLeverUndo = change;
              state.activePresetId = null;
              const result = await runSimulation({ customWeights: weights, riskProfile: 'custom', seed: state.seed });
              if (state.appliedLeverUndo !== change || state.isLoading) return;
              syncAppliedBanner();
              // The hero ranks all portfolios. Keep this action beside the actual custom chart.
              if (result) dom.fanCard.before(appliedBanner);
              undoBtn.focus({ preventScroll: true });
              scrollToStudioResult(appliedBanner);
            },
          });
        } catch {
          historyContent.textContent = 'Unable to open the backtest. Close and reopen to retry.';
          return;
        }
      }
      syncPortfolioHistory();
    });
    dom.historyPanel = historyPanel;

    // 4. LOWER SECTIONS
    const leversSection = el('section', 'pmc-section');
    leversSection.id = 'pmcLeversSection';
    const leversHead = el('div', 'pmc-section-head');
    const leversHeadCopy = el('div');
    leversHeadCopy.append(
      el('h2', 'pmc-section-title', 'Ways to Boost Your Odds'),
      el(
        'p',
        'pmc-section-sub',
        'Each suggestion below was tested directly against your plan. Click Try This Change to see the new odds live.'
      )
    );
    leversHead.appendChild(leversHeadCopy);
    const leversGrid = el('div', 'pmc-levers-grid');
    leversGrid.id = 'pmcLeversGrid';
    leversSection.append(leversHead, leversGrid);

    const portfoliosSection = el('section', 'pmc-section');
    portfoliosSection.id = 'pmcPortfoliosSection';
    const portfoliosHead = el('div', 'pmc-section-head');
    const portfolioGrid = el('div', 'pmc-portfolio-grid');
    portfolioGrid.id = 'pmcPortfolioGrid';
    const compareToggle = el('button', 'pmc-compare-toggle');
    compareToggle.type = 'button';
    compareToggle.setAttribute('aria-controls', portfolioGrid.id);
    const compareLabel = el('span');
    compareToggle.append(createUiIcon('sliders', 16), compareLabel);
    const setComparisonDetails = expanded => {
      portfolioGrid.classList.toggle('is-detailed', expanded);
      compareToggle.setAttribute('aria-expanded', String(expanded));
      compareLabel.textContent = expanded ? 'Hide details' : 'Show details';
    };
    setComparisonDetails(false);
    compareToggle.addEventListener('click', () => {
      setComparisonDetails(!portfolioGrid.classList.contains('is-detailed'));
    });
    portfoliosHead.append(el('h2', 'pmc-section-title', 'Compare portfolios'), compareToggle);
    const customBuilder = buildCustomMixBuilder();
    portfoliosSection.append(portfoliosHead, portfolioGrid, customBuilder);

    const matrixSection = el('section', 'pmc-section');
    matrixSection.id = 'pmcMatrixSection';
    const matrixHead = el('div', 'pmc-section-head');
    const matrixHeadCopy = el('div');
    matrixHeadCopy.append(
      el('h2', 'pmc-section-title', 'How Each Portfolio Holds Up Across Markets'),
      el(
        'p',
        'pmc-section-sub',
        'Goal success odds and typical ending value across five market environments. Click any market column to switch the simulator.'
      )
    );
    matrixHead.appendChild(matrixHeadCopy);
    const matrixCard = el('div', 'pmc-matrix-card');
    matrixCard.id = 'pmcMatrixHost';
    matrixSection.append(matrixHead, matrixCard);

    const goalsSection = el('section', 'pmc-section');
    goalsSection.id = 'pmcGoalsSection';
    const goalsHead = el('div', 'pmc-section-head');
    const goalsHeadCopy = el('div');
    goalsHeadCopy.append(
      el('h2', 'pmc-section-title', 'Best Portfolio by Goal'),
      el(
        'p',
        'pmc-section-sub',
        'Clean win rates count runs that both hit that goal and stay inside its drop comfort limit. Click any pick to inspect it above.'
      )
    );
    goalsHead.appendChild(goalsHeadCopy);
    const goalsGrid = el('div', 'pmc-goals-grid');
    goalsGrid.id = 'pmcGoalsGrid';
    goalsSection.append(goalsHead, goalsGrid);

    const actionPlanBackdrop = buildActionPlanDrawerShell();

    // Share the existing inputs, simulation and result. The summary only changes
    // presentation, so a wallet handoff or a custom plan survives both views.
    for (const section of [fanCard, histCard, walletBenchmarkHost, historyPanel, leversSection,
      portfoliosSection, matrixSection, goalsSection, copyLinkBtn, liveRatesToggle, statusPill, loadingSub]) {
      section.classList.add('analysis-detail');
    }

    studio.append(
      header,
      appliedBanner,
      optBanner,
      errorBanner,
      workspace,
      historyPanel,
      leversSection,
      portfoliosSection,
      matrixSection,
      goalsSection,
      actionPlanBackdrop
    );

    root.appendChild(studio);

    dom.root = root;
    dom.studio = studio;
    dom.liveRatesToggle = liveRatesToggle;
    dom.liveLabel = liveLabel;
    dom.rateSourceBadge = rateSourceBadge;
    dom.copyLinkBtn = copyLinkBtn;
    dom.copyLinkLabel = copyLinkLabel;
    dom.statusPill = statusPill;
    dom.statusText = statusText;
    dom.presetButtons = presetButtons;
    dom.appliedBanner = appliedBanner;
    dom.appliedText = appliedText;
    dom.optBanner = optBanner;
    dom.optMeta = optMeta;
    dom.optHeadline = optHeadline;
    dom.optCheck = optCheck;
    dom.optDetails = optDetails;
    dom.optExplanation = optExplanation;
    dom.optUndoBtn = optUndoBtn;
    dom.errorBanner = errorBanner;
    dom.errorDetail = errorDetail;
    dom.stage = stage;
    dom.loadingCard = loadingCard;
    dom.loadingTitle = loadingTitle;
    dom.walletBenchmarkHost = walletBenchmarkHost;
    dom.heroHost = heroHost;
    dom.leversSection = leversSection;
    dom.leversGrid = leversGrid;
    dom.portfoliosSection = portfoliosSection;
    dom.portfolioGrid = portfolioGrid;
    dom.matrixSection = matrixSection;
    dom.matrixHost = matrixCard;
    dom.goalsSection = goalsSection;
    dom.goalsGrid = goalsGrid;

    syncControlsToDom();
    syncCustomMixToDom();
    syncLiveRatesUI();
    syncOptimizeBanner();
    setupResizeObserver();

    mounted = true;
    return true;
  }

  function syncSliderValue(slider, val, min, defaultStep) {
    if (!slider) return;
    const nextStep = defaultStep > 1 && (val - min) % defaultStep !== 0 ? '1' : String(defaultStep);
    if (slider.step !== nextStep) {
      slider.step = nextStep;
    }
    slider.value = String(val);
    setSliderProgress(slider);
  }

  function syncControlsScrollCue() {
    const panel = dom.controlsPanel;
    if (!panel) return;
    const canScrollMore =
      panel.scrollHeight - panel.clientHeight > 6 &&
      panel.scrollTop + panel.clientHeight < panel.scrollHeight - 6;
    panel.classList.toggle('has-scroll-more', canScrollMore);
  }

  function buildNumberSliderControl({
    idPrefix,
    label,
    prefix,
    suffix,
    min,
    max,
    step,
    getValue,
    onChange,
  }) {
    const group = el('div', 'pmc-control-group');
    const row = el('div', 'pmc-control-row');
    const lbl = el('label', 'pmc-label', label);
    lbl.htmlFor = `${idPrefix}Input`;

    const inputBox = el('div', 'pmc-input-box');
    if (prefix) inputBox.appendChild(el('span', 'pmc-input-affix', prefix));
    const numInput = el('input', 'pmc-num-input');
    numInput.type = 'number';
    numInput.id = `${idPrefix}Input`;
    numInput.min = String(min);
    numInput.max = String(max);
    numInput.step = '1';
    numInput.inputMode = 'numeric';
    inputBox.appendChild(numInput);
    if (suffix) inputBox.appendChild(el('span', 'pmc-input-affix', suffix));

    row.append(lbl, inputBox);

    const slider = el('input', 'pmc-slider');
    slider.type = 'range';
    slider.id = `${idPrefix}Slider`;
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slider.setAttribute('aria-label', label);

    const hint = el('div', 'pmc-control-hint');
    hint.id = `${idPrefix}Hint`;

    const restoreSliderStep = () => {
      if (slider.step !== String(step)) {
        slider.step = String(step);
      }
    };
    slider.addEventListener('pointerdown', restoreSliderStep);
    slider.addEventListener('mousedown', restoreSliderStep);
    slider.addEventListener('touchstart', restoreSliderStep, { passive: true });

    slider.addEventListener('input', () => {
      const val = Math.round(clamp(slider.value, min, max));
      numInput.value = String(val);
      syncSliderValue(slider, val, min, step);
      const prev = typeof getValue === 'function' ? getValue() : undefined;
      if (prev === undefined || val !== prev) {
        onChange(val, false);
      }
    });

    numInput.addEventListener('input', () => {
      const rawStr = String(numInput.value ?? '').trim();
      if (rawStr === '') return;
      const parsed = Number(rawStr);
      if (!Number.isFinite(parsed)) return;
      const val = Math.round(clamp(parsed, min, max));
      syncSliderValue(slider, val, min, step);
      const prev = typeof getValue === 'function' ? getValue() : undefined;
      if (prev === undefined || val !== prev) {
        onChange(val, false);
      }
    });

    function commitInput(isCommit) {
      const rawStr = String(numInput.value ?? '').trim();
      const val = rawStr === '' ? min : Math.round(clamp(rawStr, min, max));
      numInput.value = String(val);
      syncSliderValue(slider, val, min, step);
      const prev = typeof getValue === 'function' ? getValue() : undefined;
      if (prev === undefined || val !== prev) {
        onChange(val, isCommit);
      }
    }

    numInput.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter') {
        evt.preventDefault();
        commitInput(true);
      }
    });

    numInput.addEventListener('blur', () => {
      commitInput(true);
    });

    function setValue(val) {
      const snapped = Math.round(clamp(val, min, max));
      numInput.value = String(snapped);
      syncSliderValue(slider, snapped, min, step);
    }

    group.append(row, slider, hint);
    return { group, numInput, slider, hint, setValue };
  }

  function buildControlsPanel() {
    const panel = el('aside', 'pmc-controls-panel');
    panel.id = 'pmcControls';
    panel.setAttribute('aria-label', 'Simulation controls');

    const head = el('div', 'pmc-controls-head');
    dom.controlsHead = head;
    head.appendChild(el('h2', 'pmc-panel-title', 'Your plan'));
    const resetBtn = el('button', 'pmc-reset-link', 'Reset');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      state.customWeights = { ...DEFAULT_STATE.customWeights };
      state.paths = DEFAULT_STATE.paths;
      state.riskProfile = DEFAULT_STATE.riskProfile;
      state.useLiveRates = DEFAULT_STATE.useLiveRates;
      state.selectedPortfolioId = null;
      state.userPinnedPortfolio = false;
      state.seed = null;
      state.appliedLeverUndo = null;
      state.optimizationResult = null;
      syncLiveRatesUI();
      syncOptimizeBanner();
      applyPreset('balanced_growth');
    });
    head.appendChild(resetBtn);
    panel.appendChild(head);

    // Starting Portfolio
    const principalCtrl = buildNumberSliderControl({
      idPrefix: 'pmcPrincipal',
      label: 'Starting balance',
      prefix: '$',
      min: 1000,
      max: 500000,
      step: 1000,
      getValue: () => state.principalUsd,
      onChange: (val) => {
        state.principalUsd = Math.round(val);
        state.activePresetId = null;
        state.seed = null;
        clearOptimizationResult();
        syncHintsAndPresets();
        scheduleSimulation();
      },
    });
    panel.appendChild(principalCtrl.group);

    // Monthly Addition / DCA
    const monthlyCtrl = buildNumberSliderControl({
      idPrefix: 'pmcMonthly',
      label: 'Monthly deposit',
      prefix: '$',
      min: 0,
      max: MAX_MONTHLY_ADDITION,
      step: 50,
      getValue: () => state.monthlyContributionUsd,
      onChange: (val) => {
        state.monthlyContributionUsd = Math.round(val);
        state.activePresetId = null;
        state.seed = null;
        clearOptimizationResult();
        syncHintsAndPresets();
        scheduleSimulation();
      },
    });
    panel.appendChild(monthlyCtrl.group);

    // Time Horizon Segmented Control
    const horizonGroup = el('div', 'pmc-control-group analysis-detail');
    horizonGroup.appendChild(el('span', 'pmc-label', 'Time Horizon'));
    const horizonSeg = el('div', 'pmc-segmented');
    horizonSeg.setAttribute('role', 'group');
    horizonSeg.setAttribute('aria-label', 'Time horizon');
    const horizonButtons = {};
    const period = el('label', 'pmc-control-row analysis-summary');
    const horizonSelect = el('select', 'pmc-period');
    horizonSelect.id = 'pmcPeriod';
    period.append(el('span', 'pmc-label', 'Period'), horizonSelect);
    function changeHorizon(days) {
      state.horizonDays = days;
      state.activePresetId = null;
      state.seed = null;
      clearOptimizationResult();
      syncControlsToDom();
      scheduleSimulation(80);
    }
    horizonSelect.addEventListener('change', () => changeHorizon(Number(horizonSelect.value)));
    dom.horizonSelect = horizonSelect;
    HORIZONS.forEach((h) => {
      horizonSelect.add(new Option(h.full.toLowerCase(), String(h.days)));
      const btn = el('button', 'pmc-seg-btn', h.label);
      btn.type = 'button';
      btn.dataset.horizon = String(h.days);
      btn.title = h.full;
      btn.addEventListener('click', () => changeHorizon(h.days));
      horizonButtons[h.days] = btn;
      horizonSeg.appendChild(btn);
    });
    const horizonHint = el('div', 'pmc-control-hint');
    horizonGroup.append(horizonSeg, horizonHint);
    panel.append(period, horizonGroup);

    // Target Return Goal
    const targetCtrl = buildNumberSliderControl({
      idPrefix: 'pmcTarget',
      label: 'Profit goal (% of starting capital)',
      prefix: '+',
      suffix: '%',
      min: 5,
      max: 150,
      step: 1,
      getValue: () => state.targetReturnPct,
      onChange: (val) => {
        state.targetReturnPct = Math.round(val);
        state.activePresetId = null;
        state.seed = null;
        clearOptimizationResult();
        syncHintsAndPresets();
        scheduleSimulation();
      },
    });
    panel.appendChild(targetCtrl.group);

    // Max Drawdown Tolerance
    const drawdownCtrl = buildNumberSliderControl({
      idPrefix: 'pmcDrawdown',
      label: 'Drop Comfort Limit',
      prefix: '-',
      suffix: '%',
      min: 5,
      max: 40,
      step: 1,
      getValue: () => state.maxDrawdownTolerancePct,
      onChange: (val) => {
        state.maxDrawdownTolerancePct = Math.round(val);
        state.activePresetId = null;
        state.seed = null;
        clearOptimizationResult();
        syncHintsAndPresets();
        scheduleSimulation();
      },
    });
    panel.appendChild(drawdownCtrl.group);

    panel.appendChild(el('div', 'pmc-divider analysis-detail'));

    // Market Environment Selector
    const regimeGroup = el('div', 'pmc-control-group');
    regimeGroup.appendChild(el('span', 'pmc-label', 'Market Environment'));
    const regimeGrid = el('div', 'pmc-regime-grid');
    regimeGrid.setAttribute('role', 'group');
    regimeGrid.setAttribute('aria-label', 'Market environment');
    const regimeButtons = {};
    REGIMES.forEach((r) => {
      const cls = ['pmc-regime-btn'];
      if (r.wide) cls.push('is-wide');
      if (r.stress) cls.push('is-stress');
      const btn = el('button', cls.join(' '));
      btn.type = 'button';
      btn.dataset.regime = r.id;
      const text = el('span', null, r.label);
      const dot = el('span', 'pmc-regime-dot');
      dot.style.backgroundColor = r.color;
      btn.append(text, dot);
      btn.addEventListener('click', () => {
        state.regimeFocus = r.id;
        state.activePresetId = null;
        state.seed = null;
        clearOptimizationResult();
        syncControlsToDom();
        runSimulation();
      });
      regimeButtons[r.id] = btn;
      regimeGrid.appendChild(btn);
    });
    regimeGroup.appendChild(regimeGrid);
    panel.appendChild(regimeGroup);

    panel.appendChild(el('div', 'pmc-divider analysis-detail'));

    // Simulation Depth Toggle
    const depthGroup = el('div', 'pmc-control-group');
    depthGroup.appendChild(el('span', 'pmc-label', 'Simulation Depth'));
    const depthSeg = el('div', 'pmc-segmented pmc-segmented-3');
    depthSeg.setAttribute('role', 'group');
    depthSeg.setAttribute('aria-label', 'Simulation depth');
    const depthButtons = {};
    DEPTHS.forEach((d) => {
      const btn = el('button', 'pmc-seg-btn', d.label);
      btn.type = 'button';
      btn.dataset.paths = String(d.paths);
      btn.addEventListener('click', () => {
        state.paths = d.paths;
        state.seed = null;
        clearOptimizationResult();
        syncControlsToDom();
        runSimulation();
      });
      depthButtons[d.paths] = btn;
      depthSeg.appendChild(btn);
    });
    depthGroup.appendChild(depthSeg);
    panel.appendChild(depthGroup);

    // Re-Run Monte Carlo Button
    const rerunBtn = el('button', 'pmc-rerun-btn');
    rerunBtn.type = 'button';
    rerunBtn.id = 'pmcRerunBtn';
    rerunBtn.append(createUiIcon('refresh-cw', 18), el('span', null, 'Re-Run Monte Carlo'));
    rerunBtn.addEventListener('click', () => {
      state.seed = Math.floor(Math.random() * 899999) + 100000;
      clearOptimizationResult();
      runSimulation();
    });
    panel.appendChild(rerunBtn);

    for (const control of [principalCtrl.hint, monthlyCtrl.hint, targetCtrl.group,
      drawdownCtrl.group, regimeGroup, depthGroup, rerunBtn]) {
      control.classList.add('analysis-detail');
    }

    panel.addEventListener('scroll', syncControlsScrollCue, { passive: true });

    dom.controlsPanel = panel;
    dom.principalCtrl = principalCtrl;
    dom.monthlyCtrl = monthlyCtrl;
    dom.horizonButtons = horizonButtons;
    dom.horizonHint = horizonHint;
    dom.targetCtrl = targetCtrl;
    dom.drawdownCtrl = drawdownCtrl;
    dom.regimeButtons = regimeButtons;
    dom.depthButtons = depthButtons;
    dom.rerunBtn = rerunBtn;

    return panel;
  }

  function buildFanChartShell() {
    const card = el('section', 'pmc-chart-card pmc-hidden');
    card.id = 'pmcFanCard';
    card.setAttribute('aria-label', 'Projected portfolio value range over time');

    const head = el('div', 'pmc-chart-head');
    const headLeft = el('div');
    const title = el('h2', 'pmc-chart-title', 'Projected Portfolio Paths');
    const sub = el('p', 'pmc-chart-sub', 'Move across the chart to inspect any month along the timeline.');
    headLeft.append(title, sub);

    const switcher = el('div', 'pmc-chart-switcher');
    const portSelect = el('select', 'pmc-select');
    portSelect.id = 'pmcChartPortfolioSelect';
    portSelect.setAttribute('aria-label', 'Choose portfolio to inspect in charts');
    portSelect.addEventListener('change', () => {
      state.selectedPortfolioId = portSelect.value;
      state.userPinnedPortfolio = true;
      renderPortfolioDrivenViews();
    });

    const jumpTopBtn = el('button', 'pmc-jump-top-btn pmc-hidden', 'Back to Top Pick');
    jumpTopBtn.type = 'button';
    jumpTopBtn.addEventListener('click', () => {
      const topId = state.data?.bestRecommendation?.portfolioId || null;
      state.selectedPortfolioId = topId;
      state.userPinnedPortfolio = false;
      renderPortfolioDrivenViews();
    });
    switcher.append(portSelect, jumpTopBtn);
    head.append(headLeft, switcher);

    const legend = el('div', 'pmc-legend');
    const items = [
      { type: 'line', color: 'var(--pmc-action)', label: 'Typical path (median)' },
      { type: 'swatch', color: 'var(--pmc-range-middle-swatch)', label: 'Middle half (25% to 75%)' },
      { type: 'swatch', color: 'var(--pmc-range-wide)', label: 'Wide range (10% to 90%)' },
      { type: 'dash', color: 'var(--allow)', label: 'Your goal' },
      { type: 'dash', color: 'var(--ink-3)', label: 'Total put in' },
    ];
    items.forEach((it) => {
      const wrap = el('span', 'pmc-legend-item');
      if (it.type === 'line') {
        const l = el('span', 'pmc-legend-line');
        l.style.backgroundColor = it.color;
        wrap.appendChild(l);
      } else if (it.type === 'swatch') {
        const s = el('span', 'pmc-legend-swatch');
        s.style.backgroundColor = it.color;
        s.style.border = '1px solid var(--pmc-range-edge)';
        wrap.appendChild(s);
      } else {
        const d = el('span', 'pmc-legend-dash');
        d.style.borderTopColor = it.color;
        wrap.appendChild(d);
      }
      wrap.appendChild(el('span', null, it.label));
      legend.appendChild(wrap);
    });

    const readout = el('div', 'pmc-chart-readout');
    readout.id = 'pmcFanReadout';
    const rTime = buildReadoutCell('Checkpoint', '');
    const rMedian = buildReadoutCell('Typical Outcome', 'is-teal');
    const rOpt = buildReadoutCell('Strong Market (Top 10%)', 'is-emerald');
    const rCons = buildReadoutCell('Bad Market (Bottom 10%)', 'is-amber');
    readout.append(rTime.cell, rMedian.cell, rOpt.cell, rCons.cell);

    const svgStage = el('div', 'pmc-svg-stage');
    svgStage.id = 'pmcFanSvgStage';
    const tooltip = el('div', 'pmc-tooltip');
    tooltip.id = 'pmcFanTooltip';
    tooltip.setAttribute('aria-hidden', 'true');
    svgStage.appendChild(tooltip);

    card.append(head, legend, readout, svgStage);

    dom.fanCard = card;
    dom.fanTitle = title;
    dom.fanSub = sub;
    dom.portSelect = portSelect;
    dom.jumpTopBtn = jumpTopBtn;
    dom.fanReadout = { time: rTime, median: rMedian, opt: rOpt, cons: rCons };
    dom.fanSvgStage = svgStage;
    dom.fanTooltip = tooltip;

    return card;
  }

  function buildReadoutCell(label, valClass) {
    const cell = el('div', 'pmc-readout-cell');
    const lbl = el('span', 'pmc-readout-label', label);
    const val = el('span', valClass ? `pmc-readout-val ${valClass}` : 'pmc-readout-val', '—');
    cell.append(lbl, val);
    return { cell, lbl, val };
  }

  function buildHistogramShell() {
    const card = el('section', 'pmc-chart-card pmc-hidden');
    card.id = 'pmcHistCard';
    card.setAttribute('aria-label', 'Ending portfolio value distribution');

    const head = el('div', 'pmc-chart-head');
    const headLeft = el('div');
    const title = el('h2', 'pmc-chart-title', 'Outcome Distribution Across All Simulated Runs');
    const sub = el('p', 'pmc-chart-sub', 'Hover or focus any bar to inspect how often simulations landed in that range.');
    headLeft.append(title, sub);
    head.appendChild(headLeft);

    const legend = el('div', 'pmc-legend');
    [
      { color: 'var(--allow)', label: 'Hit your goal' },
      { color: 'var(--pmc-action)', label: 'Profitable (above money put in)' },
      { color: 'var(--block)', label: 'Below total money put in' },
    ].forEach((it) => {
      const item = el('span', 'pmc-legend-item');
      const sw = el('span', 'pmc-legend-swatch');
      sw.style.backgroundColor = it.color;
      item.append(sw, el('span', null, it.label));
      legend.appendChild(item);
    });

    const histSummary = el('div', 'pmc-hist-summary');
    histSummary.id = 'pmcHistSummary';

    const svgStage = el('div', 'pmc-svg-stage');
    svgStage.id = 'pmcHistSvgStage';
    const tooltip = el('div', 'pmc-tooltip');
    tooltip.id = 'pmcHistTooltip';
    tooltip.setAttribute('aria-hidden', 'true');
    svgStage.appendChild(tooltip);

    card.append(head, legend, histSummary, svgStage);

    dom.histCard = card;
    dom.histTitle = title;
    dom.histSub = sub;
    dom.histSummary = histSummary;
    dom.histSvgStage = svgStage;
    dom.histTooltip = tooltip;

    return card;
  }

  function buildCustomMixBuilder() {
    const wrap = el('div', 'pmc-custom-builder');
    wrap.id = 'pmcCustomMixBuilder';

    const head = el('div', 'pmc-custom-head');
    const headCopy = el('div');
    headCopy.append(
      el('h3', 'pmc-chart-title', 'Build Your Custom Mix'),
      el(
        'p',
        'pmc-chart-sub',
        'Move any slider and the other three automatically rebalance so your mix always totals 100%.'
      )
    );

    const presetRow = el('div', 'pmc-custom-presets');
    CUSTOM_MIX_TEMPLATES.forEach((tpl) => {
      const btn = el('button', 'pmc-chip-btn', tpl.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.customWeights = allocateWeights(tpl.weights);
        clearOptimizationResult();
        syncCustomMixToDom();
        if (state.selectedPortfolioId === 'custom') {
          scheduleSimulation(120);
        }
      });
      presetRow.appendChild(btn);
    });
    head.append(headCopy, presetRow);

    // Visual stacked bar
    const allocBar = el('div', 'pmc-alloc-bar is-large');
    allocBar.id = 'pmcCustomAllocBar';
    const segs = {};
    CUSTOM_BUCKETS.forEach((b) => {
      const seg = el('div', 'pmc-alloc-seg');
      seg.style.backgroundColor = b.color;
      segs[b.key] = seg;
      allocBar.appendChild(seg);
    });

    // 4 Linked Sliders
    const slidersGrid = el('div', 'pmc-custom-sliders');
    const customControls = {};

    CUSTOM_BUCKETS.forEach((b) => {
      const item = el('div', 'pmc-mix-item');
      const top = el('div', 'pmc-mix-top');
      const nameWrap = el('label', 'pmc-mix-name');
      nameWrap.htmlFor = `pmcMixSlider_${b.key}`;
      const dot = el('span', 'pmc-alloc-dot');
      dot.style.backgroundColor = b.color;
      nameWrap.append(dot, el('span', null, b.label));

      const pctOut = el('span', 'pmc-mix-pct', '25%');
      top.append(nameWrap, pctOut);

      const desc = el('div', 'pmc-mix-desc', b.desc);

      const slider = el('input', 'pmc-slider');
      slider.type = 'range';
      slider.id = `pmcMixSlider_${b.key}`;
      slider.dataset.customBucket = b.key;
      slider.min = '0';
      slider.max = '100';
      slider.step = '0.1';
      slider.setAttribute('aria-label', `${b.label} percentage`);
      slider.addEventListener('input', () => {
        state.customWeights = rebalanceCustomWeights(state.customWeights, b.key, slider.value);
        clearOptimizationResult();
        syncCustomMixToDom();
        if (state.selectedPortfolioId === 'custom') {
          scheduleSimulation(180);
        }
      });

      item.append(top, desc, slider);
      slidersGrid.appendChild(item);
      customControls[b.key] = { slider, pctOut };
    });

    // Footer with Total + Auto-Optimize Mix + Simulate CTA
    const actions = el('div', 'pmc-custom-actions');
    const totalLabel = el('span', 'pmc-custom-total', 'Total allocation: 100%');
    const ctaGroup = el('div', 'pmc-custom-cta-group');

    const optimizeBtn = el('button', 'pmc-optimize-btn');
    optimizeBtn.type = 'button';
    optimizeBtn.id = 'pmcOptimizeMixBtn';
    const optimizeBtnLabel = el('span', null, 'Auto-Optimize Mix');
    optimizeBtn.append(createUiIcon('sparkles', 17), optimizeBtnLabel);
    optimizeBtn.addEventListener('click', () => {
      runOptimizeMix({ scrollToResult: true });
    });

    const simBtn = el('button', 'pmc-primary-cta', 'Simulate My Mix');
    simBtn.type = 'button';
    simBtn.id = 'pmcSimulateCustomBtn';
    simBtn.addEventListener('click', () => {
      state.selectedPortfolioId = 'custom';
      state.userPinnedPortfolio = true;
      state.riskProfile = 'custom';
      state.activePresetId = null;
      state.optimizationResult = null;
      syncOptimizeBanner();
      runSimulation().then(() => {
        scrollToStudioResult(dom.fanCard);
      });
    });

    ctaGroup.append(optimizeBtn, simBtn);
    actions.append(totalLabel, ctaGroup);

    wrap.append(head, allocBar, slidersGrid, actions);

    dom.customSegs = segs;
    dom.customControls = customControls;
    dom.customTotalLabel = totalLabel;
    dom.optimizeMixBtn = optimizeBtn;
    dom.optimizeMixBtnLabel = optimizeBtnLabel;

    return wrap;
  }

  // =====================================================================
  // SYNC CONTROLS TO DOM (WITHOUT DESTROYING FOCUS)
  // =====================================================================

  function syncControlsToDom() {
    if (!dom.principalCtrl) return;

    dom.principalCtrl.setValue(state.principalUsd);
    dom.monthlyCtrl.setValue(state.monthlyContributionUsd);
    dom.targetCtrl.setValue(state.targetReturnPct);
    dom.drawdownCtrl.setValue(state.maxDrawdownTolerancePct);
    // Shared scenarios can specify an exact duration between the preset dates.
    const period = dom.horizonSelect;
    if (period.options.length > HORIZONS.length) period.remove(HORIZONS.length);
    if (!dom.horizonButtons[state.horizonDays]) {
      period.add(new Option(`${state.horizonDays} days`, String(state.horizonDays)));
    }
    period.value = String(state.horizonDays);

    for (const [days, btn] of Object.entries(dom.horizonButtons)) {
      const active = Number(days) === state.horizonDays;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    for (const [regimeId, btn] of Object.entries(dom.regimeButtons)) {
      const active = regimeId === state.regimeFocus;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    for (const [pathsVal, btn] of Object.entries(dom.depthButtons)) {
      const active = Number(pathsVal) === state.paths;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    syncHintsAndPresets();
  }

  function syncHintsAndPresets() {
    if (!dom.principalCtrl) return;
    dom.controlsHead.classList.toggle('is-default',
      state.activePresetId === 'balanced_growth' && !state.userPinnedPortfolio &&
      state.principalUsd === DEFAULT_STATE.principalUsd &&
      state.monthlyContributionUsd === DEFAULT_STATE.monthlyContributionUsd &&
      state.horizonDays === DEFAULT_STATE.horizonDays);
    const totalContrib = getEstimatedTotalContributed();
    const targetValue = getEstimatedTargetValue();

    dom.principalCtrl.hint.textContent = `Starting capital: ${fmtUsd(state.principalUsd)}`;
    dom.monthlyCtrl.hint.textContent =
      state.monthlyContributionUsd > 0
        ? `Total put in over ${fmtHorizonLabel(state.horizonDays)}: ${fmtUsd(totalContrib)}`
        : 'One-time deposit with no monthly additions';
    dom.horizonHint.textContent = `Simulating ${fmtHorizonLabel(state.horizonDays)} (${state.horizonDays} days)`;
    dom.targetCtrl.hint.textContent = `Your target ending value: ${fmtUsd(targetValue)}`;
    dom.drawdownCtrl.hint.textContent = `Prefer peak-to-trough dips stay under ${state.maxDrawdownTolerancePct}%`;

    for (const [presetId, btn] of Object.entries(dom.presetButtons || {})) {
      const active = presetId === state.activePresetId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function syncPortfolioHistory() {
    if (!dom.historyPanel?.open || !dom.historyView) return;
    dom.historyView.update(
      getSelectedPortfolio(state.data)?.id ?? 'custom',
      WEIGHT_KEYS.map((key) => roundWeight(state.customWeights[key])).join(',')
    );
  }

  function syncCustomMixToDom() {
    if (!dom.customControls) return;
    let sumTenths = 0;
    CUSTOM_BUCKETS.forEach((b) => {
      const val = roundWeight(state.customWeights[b.key]);
      sumTenths += Math.round(val * 10);
      const ctrl = dom.customControls[b.key];
      if (ctrl) {
        ctrl.slider.value = String(val);
        setSliderProgress(ctrl.slider);
        ctrl.pctOut.textContent = `${val}%`;
      }
      const seg = dom.customSegs?.[b.key];
      if (seg) {
        seg.style.width = `${val}%`;
        seg.style.display = val > 0 ? 'block' : 'none';
      }
    });
    if (dom.customTotalLabel) {
      dom.customTotalLabel.textContent = `Total allocation: ${sumTenths / 10}%`;
    }
    syncPortfolioHistory();
  }

  function syncAppliedBanner() {
    if (!dom.appliedBanner) return;
    if (dom.appliedBanner.parentNode === dom.stage) dom.optBanner.before(dom.appliedBanner);
    if (!state.appliedLeverUndo) {
      dom.appliedBanner.classList.add('hidden');
      return;
    }
    dom.appliedText.textContent = `Applied change · ${state.appliedLeverUndo.title}`;
    dom.appliedBanner.classList.remove('hidden');
  }

  function clearOptimizationResult() {
    // An input edit can precede the next debounced request. Do not let the
    // earlier search overwrite that edit, even when viewing a preset chart.
    if (state.isOptimizing) {
      requestSeq++;
      activeAbortController?.abort();
      state.isOptimizing = false;
      state.isLoading = false;
      syncStatusUI();
    }
    if (!state.optimizationResult) return;
    state.optimizationResult = null;
    syncOptimizeBanner();
  }

  function renderOptimizationCheck(res) {
    const check = dom.optCheck;
    clearNode(check);
    const v = res.validation;
    if (
      !v || !Number.isInteger(v.paths) || v.paths <= 0 ||
      !Number.isInteger(v.seed) || v.seed === state.data?.seed ||
      ![v.baselineCleanWinProbPct, v.optimizedCleanWinProbPct].every((p) => Number.isFinite(p) && p >= 0 && p <= 100) ||
      ![v.optimizedOnlyWins, v.baselineOnlyWins].every((n) => Number.isInteger(n) && n >= 0) ||
      v.optimizedOnlyWins + v.baselineOnlyWins > v.paths
    ) {
      check.appendChild(el('span', null, 'Second simulation unavailable for this result.'));
      return;
    }
    // Compare counts before rounding. One additional win in 5,000 paths can
    // leave both displayed percentages identical without being a tie.
    const extraWins = v.optimizedOnlyWins - v.baselineOnlyWins;
    const points = (Math.abs(extraWins) * 100) / v.paths;
    const magnitude = points < 0.1 ? 'Less than 0.1' : String(Number(points.toFixed(1)));
    const comparison = extraWins === 0
      ? 'Same success rate'
      : `${magnitude} percentage ${magnitude === '1' ? 'point' : 'points'} ${extraWins > 0 ? 'higher' : 'lower'}`;
    const summary = el('div', 'pmc-opt-top-row');
    const tone = extraWins < 0 ? 'amber' : extraWins > 0 ? 'emerald' : 'neutral';
    summary.append(
      el('strong', null, `Second simulation · ${v.paths.toLocaleString('en-US')} new paths`),
      el('span', `pmc-pill pmc-pill-${tone}`, comparison)
    );
    check.append(
      summary,
      el(
        'p',
        'pmc-opt-explanation',
        `The selected mix reached your goal within the drawdown limit in ${fmtPct(v.optimizedCleanWinProbPct)} of these paths, ` +
          `compared with ${fmtPct(v.baselineCleanWinProbPct)} for ${res.baselineBestPortfolioName || 'the best preset from the search'}.`
      )
    );
  }

  function syncOptimizeBanner() {
    if (!dom.optBanner) return;
    const res = state.optimizationResult;
    if (!res) {
      dom.optBanner.classList.add('hidden');
      return;
    }
    const metaParts = [];
    if (Number.isFinite(Number(res.candidatesEvaluated)) && Number(res.candidatesEvaluated) > 0) {
      metaParts.push(`${Math.round(Number(res.candidatesEvaluated))} mixes tested`);
    }
    if (Number.isInteger(res.searchPaths) && res.searchPaths > 0) {
      metaParts.push(`${res.searchPaths.toLocaleString('en-US')} search paths`);
    }
    dom.optMeta.textContent = metaParts.join(' • ');
    dom.optHeadline.textContent = res.headline || 'The selected mix is loaded into your charts.';
    renderOptimizationCheck(res);
    dom.optDetails.open = false;
    dom.optDetails.hidden = !res.explanation;
    dom.optExplanation.textContent = res.explanation || '';
    dom.optBanner.classList.remove('hidden');
  }

  function syncLiveRatesUI() {
    if (!dom.liveRatesToggle) return;
    const isOn = Boolean(state.useLiveRates);
    const dataSource = state.data?.liveRatesSummary?.source || state.data?.dataSource || null;
    const isFallback = isOn && !state.isLoading && dataSource === 'calibrated_baseline_fallback';
    const isLiveConfirmed = isOn && !state.isLoading && dataSource === 'live_solana_vaults';

    dom.liveRatesToggle.setAttribute('aria-checked', String(isOn));
    dom.liveRatesToggle.classList.toggle('is-on', isOn && !isFallback);
    dom.liveRatesToggle.classList.toggle('is-fallback', isFallback);

    if (dom.rateSourceBadge) {
      if (!isOn) {
        dom.rateSourceBadge.classList.add('pmc-hidden');
        dom.rateSourceBadge.textContent = '';
        dom.rateSourceBadge.removeAttribute('title');
      } else {
        dom.rateSourceBadge.classList.remove('pmc-hidden', 'is-live', 'is-fallback', 'is-loading');
        if (state.isLoading) {
          dom.rateSourceBadge.classList.add('is-loading');
          dom.rateSourceBadge.textContent = 'Checking Live Rates...';
        } else if (isLiveConfirmed) {
          const partial = Boolean(
            state.data?.liveRatesSummary?.degradedSources?.length || state.data?.liveRatesSummary?.baselineSleeves?.length
          );
          dom.rateSourceBadge.classList.add(partial ? 'is-fallback' : 'is-live');
          const ratesCount = Number(state.data?.liveRatesSummary?.ratesCount);
          dom.rateSourceBadge.textContent =
            Number.isFinite(ratesCount) && ratesCount > 0
              ? `${partial ? 'Partial' : 'Live'} · ${Math.round(ratesCount)} ${ratesCount === 1 ? 'rate' : 'rates'}`
              : partial ? 'Partial Live Rates' : 'Live Rates Active';
        } else {
          dom.rateSourceBadge.classList.add('is-fallback');
          dom.rateSourceBadge.textContent = 'Baseline Rates (Live Unavailable)';
        }
        const summaryNote = state.data?.liveRatesSummary?.note;
        if (summaryNote) {
          dom.rateSourceBadge.title = String(summaryNote);
        } else {
          dom.rateSourceBadge.removeAttribute('title');
        }
      }
    }
  }

  function syncStatusUI() {
    if (!dom.statusPill) return;

    dom.pending.classList.toggle('pmc-hidden', !state.isLoading || !state.hasLoadedOnce);
    dom.stage.classList.toggle('pmc-stale', state.isLoading || Boolean(state.errorMessage));
    dom.stage.setAttribute('aria-busy', String(state.isLoading));
    dom.statusPill.classList.toggle('is-loading', state.isLoading);
    dom.statusPill.classList.toggle('is-error', Boolean(state.errorMessage && !state.isLoading));

    if (dom.rerunBtn) {
      dom.rerunBtn.disabled = state.isLoading;
    }
    if (dom.optimizeMixBtn) {
      dom.optimizeMixBtn.disabled = state.isLoading;
    }
    if (dom.optimizeMixBtnLabel) {
      dom.optimizeMixBtnLabel.textContent = state.isOptimizing ? 'Optimizing Mix...' : 'Auto-Optimize Mix';
    }
    const heroOptBtn = document.getElementById('pmcHeroOptimizeBtn');
    if (heroOptBtn) {
      heroOptBtn.disabled = state.isLoading;
    }

    if (dom.stage) {
      dom.stage.classList.toggle('is-updating', state.isLoading && state.hasLoadedOnce);
    }

    if (dom.loadingCard) {
      dom.loadingCard.classList.toggle('pmc-hidden', state.hasLoadedOnce || Boolean(state.errorMessage));
    }

    if (state.isLoading) {
      dom.statusText.textContent = state.isOptimizing
        ? 'Optimizing your custom mix...'
        : `Simulating ${state.paths.toLocaleString()} paths...`;
      if (dom.loadingTitle) {
        dom.loadingTitle.textContent = 'Simulating your plan…';
      }
    } else if (state.errorMessage) {
      dom.statusText.textContent = 'Simulation unavailable';
    } else if (state.data) {
      const runs = safeNum(state.data.pathsPerPortfolio, state.paths).toLocaleString();
      dom.statusText.textContent = `${runs} paths simulated`;
    }

    if (dom.errorBanner) {
      if (state.errorMessage) {
        dom.errorDetail.textContent = state.errorMessage;
        dom.errorBanner.classList.remove('hidden');
      } else {
        dom.errorBanner.classList.add('hidden');
      }
    }

    syncLiveRatesUI();
  }

  // =====================================================================
  // API FETCHING (DEBOUNCED + ABORTABLE + HONEST ERRORS)
  // =====================================================================

  function scheduleSimulation(delayMs = 180) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      runSimulation();
    }, delayMs);
  }

  function buildRequestPayload() {
    const payload = {
      principalUsd: state.principalUsd,
      horizonDays: state.horizonDays,
      targetReturnPct: state.targetReturnPct,
      maxDrawdownTolerancePct: state.maxDrawdownTolerancePct,
      monthlyContributionUsd: state.monthlyContributionUsd,
      riskProfile: state.riskProfile,
      regimeFocus: state.regimeFocus,
      paths: state.paths,
      customWeights: { ...state.customWeights },
    };
    if (state.seed !== null && Number.isFinite(Number(state.seed))) {
      payload.seed = Number(state.seed);
    }
    if (state.useLiveRates) {
      payload.useLiveRates = true;
    }
    if (state.walletWeights) {
      payload.currentWalletWeights = { ...state.walletWeights };
    }
    return payload;
  }

  function buildOptimizePayload() {
    return { ...buildRequestPayload(), useLiveRates: Boolean(state.useLiveRates) };
  }

  function isValidSimulationSchema(payload) {
    return Boolean(
      payload &&
        payload.ok === true &&
        Array.isArray(payload.portfolios) &&
        payload.portfolios.length > 0 &&
        payload.bestRecommendation &&
        typeof payload.bestRecommendation === 'object' &&
        payload.inputs &&
        typeof payload.inputs === 'object'
    );
  }

  async function runSimulation(optionalPatch) {
    if (!mounted) {
      mountShell();
    }
    clearOptimizationResult();
    if (optionalPatch && typeof optionalPatch === 'object') {
      applyInputPatch(optionalPatch);
      syncControlsToDom();
      syncCustomMixToDom();
      syncLiveRatesUI();
    }

    clearTimeout(debounceTimer);
    const bodyStr = JSON.stringify(buildRequestPayload());

    if (
      state.isLoading &&
      !state.isOptimizing &&
      activeAbortController &&
      inFlightPayloadKey === bodyStr &&
      inFlightPromise
    ) {
      return inFlightPromise;
    }

    if (activeAbortController) {
      activeAbortController.abort();
    }
    const controller = new AbortController();
    activeAbortController = controller;
    inFlightPayloadKey = bodyStr;
    const mySeq = ++requestSeq;

    state.isOptimizing = false;
    state.isLoading = true;
    state.errorMessage = null;
    syncStatusUI();

    const promise = (async () => {
      try {
        const response = await fetch(API_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyStr,
          signal: controller.signal,
        });

        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        if (mySeq !== requestSeq) return null;

        if (!response.ok || !isValidSimulationSchema(payload)) {
          const msg =
            payload?.error ||
            payload?.message ||
            (!response.ok
              ? `Server returned status ${response.status}. Check that the local Turgalium server is running.`
              : 'The simulation server returned an incomplete response. Please try again.');
          throw new Error(msg);
        }

        state.data = payload;
        state.hasLoadedOnce = true;
        state.isLoading = false;
        state.isOptimizing = false;
        state.errorMessage = null;
        inFlightPayloadKey = null;
        inFlightPromise = null;

        if (!state.userPinnedPortfolio || !payload.portfolios.some((p) => p.id === state.selectedPortfolioId)) {
          state.selectedPortfolioId =
            payload.bestRecommendation.portfolioId || payload.portfolios[0]?.id || null;
        }

        syncStatusUI();
        renderAllResults();
        return payload;
      } catch (err) {
        if (err && err.name === 'AbortError') return null;
        if (mySeq !== requestSeq) return null;
        state.isLoading = false;
        state.isOptimizing = false;
        inFlightPayloadKey = null;
        inFlightPromise = null;
        state.errorMessage =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to reach the portfolio simulation endpoint.';
        syncStatusUI();
        return null;
      }
    })();

    inFlightPromise = promise;
    return promise;
  }

  async function runOptimizeMix(opts = {}) {
    if (!mounted) {
      mountShell();
    }
    clearTimeout(debounceTimer);
    clearOptimizationResult();

    const prevSnapshot = snapshotInputs();
    const bodyStr = JSON.stringify(buildOptimizePayload());

    if (activeAbortController) {
      activeAbortController.abort();
    }
    const controller = new AbortController();
    activeAbortController = controller;
    inFlightPayloadKey = null;
    inFlightPromise = null;
    const mySeq = ++requestSeq;

    state.isOptimizing = true;
    state.isLoading = true;
    state.errorMessage = null;
    syncStatusUI();

    try {
      const response = await fetch(OPTIMIZE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyStr,
        signal: controller.signal,
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (mySeq !== requestSeq) return null;

      const validWeights = parseValidWalletWeights(payload?.optimizedWeights);
      const validSim = isValidSimulationSchema(payload?.simulation);
      const custom = validSim && payload.simulation.portfolios.find((p) => p?.id === 'custom');
      const chartWeights = Array.isArray(custom?.allocations)
        ? Object.fromEntries(custom.allocations.map((a) => [a.key, a.weightPct]))
        : null;
      if (!response.ok || payload?.ok !== true || !weightsEqual(validWeights, chartWeights)) {
        const msg =
          payload?.error ||
          payload?.message ||
          (!response.ok
            ? `Could not optimize your mix right now (status ${response.status}). Check that the local Turgalium server supports optimization.`
            : 'The optimizer returned an incomplete response. Please try again.');
        throw new Error(msg);
      }

      state.customWeights = validWeights;
      state.selectedPortfolioId = 'custom';
      state.userPinnedPortfolio = true;
      state.riskProfile = 'custom';
      state.activePresetId = null;
      state.data = payload.simulation;
      state.hasLoadedOnce = true;
      state.isLoading = false;
      state.isOptimizing = false;
      state.errorMessage = null;
      state.optimizationResult = {
        headline: payload.headline,
        explanation: payload.explanation,
        validation: payload.validation,
        searchPaths: payload.simulation.pathsPerPortfolio,
        candidatesEvaluated: payload.candidatesEvaluated,
        baselineBestPortfolioName: payload.baselineBestPortfolioName || '',
        prevSnapshot,
      };

      syncControlsToDom();
      syncCustomMixToDom();
      syncOptimizeBanner();
      syncStatusUI();
      renderAllResults();

      if (opts && opts.scrollToResult) {
        scrollToStudioResult(dom.optBanner);
      }
      return payload;
    } catch (err) {
      if (err && err.name === 'AbortError') return null;
      if (mySeq !== requestSeq) return null;
      state.isLoading = false;
      state.isOptimizing = false;
      state.errorMessage =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to reach the portfolio optimizer right now.';
      syncStatusUI();
      return null;
    }
  }

  function applyInputPatch(patch) {
    if (!patch || typeof patch !== 'object') return;
    if (patch.principalUsd !== undefined) {
      state.principalUsd = Math.round(clamp(patch.principalUsd, 1000, 500000));
    }
    if (patch.monthlyContributionUsd !== undefined) {
      state.monthlyContributionUsd = Math.round(clamp(patch.monthlyContributionUsd, 0, MAX_MONTHLY_ADDITION));
    }
    if (patch.horizonDays !== undefined) {
      state.horizonDays = Math.round(clamp(patch.horizonDays, 30, 1825));
    }
    if (patch.targetReturnPct !== undefined) {
      state.targetReturnPct = Math.round(clamp(patch.targetReturnPct, 5, 150));
    }
    if (patch.maxDrawdownTolerancePct !== undefined) {
      state.maxDrawdownTolerancePct = Math.round(clamp(patch.maxDrawdownTolerancePct, 5, 40));
    }
    if (patch.regimeFocus && REGIMES.some((r) => r.id === patch.regimeFocus)) {
      state.regimeFocus = patch.regimeFocus;
    }
    if (patch.riskProfile) {
      state.riskProfile = String(patch.riskProfile);
    }
    if (patch.paths !== undefined) {
      state.paths = Math.round(clamp(patch.paths, 200, 5000));
    }
    if (patch.customWeights && typeof patch.customWeights === 'object') {
      state.customWeights = allocateWeights(patch.customWeights);
      if (!patch.portfolioId) {
        state.selectedPortfolioId = 'custom';
        state.userPinnedPortfolio = true;
      }
    }
    if (patch.portfolioId) {
      state.selectedPortfolioId = String(patch.portfolioId);
      state.userPinnedPortfolio = true;
    }
    if (patch.useLiveRates !== undefined) {
      state.useLiveRates = Boolean(patch.useLiveRates);
    }
    if (patch.seed !== undefined) {
      state.seed = patch.seed;
    } else {
      state.seed = null;
    }
  }

  function applyPreset(presetId) {
    const preset = PRESETS.find((p) => p.id === presetId) || PRESETS[1];
    state.activePresetId = preset.id;
    state.userPinnedPortfolio = false;
    state.appliedLeverUndo = null;
    state.optimizationResult = null;
    applyInputPatch(preset.patch);
    syncControlsToDom();
    syncCustomMixToDom();
    syncLiveRatesUI();
    syncAppliedBanner();
    syncOptimizeBanner();
    return runSimulation();
  }

  // =====================================================================
  // RENDER ALL RESULTS
  // =====================================================================

  function renderAllResults() {
    if (!state.data) return;
    dom.fanCard?.classList.remove('pmc-hidden');
    dom.histCard?.classList.remove('pmc-hidden');

    syncHintsAndPresets();
    syncLiveRatesUI();
    renderWalletBenchmark();
    renderHeroSpotlight();
    syncChartSwitcherSelect();
    renderPortfolioDrivenViews();
    renderWinningLevers();
    renderScenarioMatrix();
    renderBestByGoal();
    if (state.actionPlanPortfolioId && dom.actionPlanBackdrop && !dom.actionPlanBackdrop.classList.contains('pmc-hidden')) {
      const updatedPort =
        state.data.portfolios?.find((p) => p.id === state.actionPlanPortfolioId) ||
        getSelectedPortfolio(state.data);
      if (updatedPort) {
        renderActionPlanContent(updatedPort);
      }
    }
    requestAnimationFrame(syncControlsScrollCue);
  }

  // =====================================================================
  // 0. YOUR CURRENT WALLET VS RECOMMENDED BENCHMARK CARD
  // =====================================================================

  function renderWalletBenchmark() {
    const host = dom.walletBenchmarkHost;
    if (!host) return;
    clearNode(host);

    if (!state.walletWeights || state.walletBenchmarkDismissed) {
      host.classList.add('pmc-hidden');
      return;
    }

    host.classList.remove('pmc-hidden');
    const comp = state.data?.currentWalletComparison || null;
    const rec = state.data?.bestRecommendation || null;
    const walletWeights = parseValidWalletWeights(comp?.weights) || state.walletWeights;
    const recName = rec?.portfolioName || 'Recommended Mix';

    const card = el('section', 'pmc-wallet-card');
    card.id = 'pmcWalletBenchmarkCard';
    card.setAttribute('aria-label', 'Your current wallet versus recommended portfolio');

    const top = el('div', 'pmc-wallet-top');
    const titleWrap = el('div', 'pmc-wallet-heading');
    const badgeRow = el('div', 'pmc-badge-row');
    badgeRow.appendChild(el('span', 'pmc-pill pmc-pill-teal', 'Your Current Wallet vs Recommended'));
    if (comp?.vsRecommended && Number.isFinite(Number(comp.vsRecommended.deltaGoalSuccessProbPct))) {
      // Backend sign convention: vsRecommended deltas are (currentWallet - recommended)
      const deltaGoal = Number(comp.vsRecommended.deltaGoalSuccessProbPct);
      const pillClass = deltaGoal < -0.5 ? 'pmc-pill-emerald' : deltaGoal > 0.5 ? 'pmc-pill-teal' : 'pmc-pill-neutral';
      const pillText =
        deltaGoal < -0.5
          ? `Goal odds ${fmtPoints(deltaGoal)} higher for the recommendation`
          : deltaGoal > 0.5
          ? `Goal odds ${fmtPoints(deltaGoal)} higher for your wallet`
          : 'Similar goal odds to Recommended';
      badgeRow.appendChild(el('span', `pmc-pill ${pillClass}`, pillText));
    }

    const headlineText =
      comp?.vsRecommended?.headline ||
      `Compare your scanned wallet mix side-by-side with ${recName} for your current goal.`;
    const headline = el('h2', 'pmc-wallet-headline', headlineText);
    titleWrap.append(badgeRow, headline);

    const dismissBtn = el('button', 'pmc-wallet-dismiss-btn', 'Hide');
    dismissBtn.type = 'button';
    dismissBtn.id = 'pmcDismissWalletBenchmarkBtn';
    dismissBtn.setAttribute('aria-label', 'Hide current wallet comparison');
    dismissBtn.addEventListener('click', () => {
      state.walletBenchmarkDismissed = true;
      renderWalletBenchmark();
    });
    top.append(titleWrap, dismissBtn);

    card.appendChild(top);

    if (comp?.metrics) {
      const wm = comp.metrics;
      const recPortfolio =
        state.data?.portfolios?.find((p) => p.id === rec?.portfolioId) || state.data?.portfolios?.[0];
      const rm = recPortfolio?.metrics || {};

      const metricsGrid = el('div', 'pmc-wallet-metrics');

      const oddsCell = el('div', 'pmc-wallet-metric');
      oddsCell.append(
        el('span', 'pmc-wallet-metric-k', 'Goal Success Odds'),
        el(
          'span',
          'pmc-wallet-metric-v',
          `${fmtPct(wm.goalSuccessProbPct, 0)} vs ${fmtPct(rec?.goalSuccessProbPct ?? rm.goalSuccessProbPct, 0)}`
        ),
        el('span', 'pmc-wallet-metric-sub', 'Your wallet vs Recommended')
      );

      const medDelta = Number(comp.vsRecommended?.deltaMedianEndUsd);
      const medSubText = !Number.isFinite(medDelta)
        ? 'Median simulated outcome'
        : medDelta < -50
        ? `Recommended adds +${fmtUsd(Math.abs(medDelta))}`
        : medDelta > 50
        ? `Your wallet adds +${fmtUsd(medDelta)}`
        : 'Similar typical ending value';

      const medCell = el('div', 'pmc-wallet-metric');
      medCell.append(
        el('span', 'pmc-wallet-metric-k', 'Typical Ending Value'),
        el(
          'span',
          'pmc-wallet-metric-v',
          `${fmtUsdCompact(wm.medianEndUsd)} vs ${fmtUsdCompact(rec?.medianEndUsd ?? rm.medianEndUsd)}`
        ),
        el('span', 'pmc-wallet-metric-sub', medSubText)
      );

      const ddDelta = Number(comp.vsRecommended?.deltaMaxDrawdownPct);
      const ddSubText = !Number.isFinite(ddDelta)
        ? 'Peak-to-trough dip'
        : ddDelta > 0.5
        ? `Your wallet drops ${fmtPoints(ddDelta)} more`
        : ddDelta < -0.5
        ? `Your wallet drops ${fmtPoints(ddDelta)} less`
        : 'Similar peak-to-trough dip';

      const dropCell = el('div', 'pmc-wallet-metric');
      dropCell.append(
        el('span', 'pmc-wallet-metric-k', 'Average maximum drop'),
        el(
          'span',
          'pmc-wallet-metric-v',
          `${fmtPct(-Math.abs(safeNum(wm.expectedMaxDrawdownPct, 0)), 1)} vs ${fmtPct(-Math.abs(safeNum(rm.expectedMaxDrawdownPct, 0)), 1)}`
        ),
        el('span', 'pmc-wallet-metric-sub', ddSubText)
      );

      metricsGrid.append(oddsCell, medCell, dropCell);
      card.appendChild(metricsGrid);
    }

    // Scanned wallet stacked bar & sleeve chips
    const allocWrap = el('div', 'pmc-alloc-wrap');
    const allocBar = el('div', 'pmc-alloc-bar');
    const allocChips = el('div', 'pmc-alloc-chips');
    CUSTOM_BUCKETS.forEach((b) => {
      const pct = roundWeight(walletWeights[b.key]);
      if (pct <= 0) return;
      const meta = SLEEVE_META[b.key] || b;
      const seg = el('div', 'pmc-alloc-seg');
      seg.style.width = `${pct}%`;
      seg.style.backgroundColor = meta.color;
      allocBar.appendChild(seg);

      const chip = el('span', 'pmc-alloc-chip');
      const dot = el('span', 'pmc-alloc-dot');
      dot.style.backgroundColor = meta.color;
      chip.append(dot, el('span', null, `${meta.label} ${pct}%`));
      allocChips.appendChild(chip);
    });
    allocWrap.append(allocBar, allocChips);

    const footer = el('div', 'pmc-wallet-footer');
    const footNote = el(
      'span',
      'pmc-wallet-foot-note',
      'Want to test tweaks starting from your actual holdings?'
    );
    const loadBtn = el('button', 'pmc-wallet-load-btn', 'Load My Wallet Into Custom Mix');
    loadBtn.type = 'button';
    loadBtn.id = 'pmcLoadWalletMixBtn';
    loadBtn.addEventListener('click', () => {
      state.customWeights = { ...walletWeights };
      state.selectedPortfolioId = 'custom';
      state.userPinnedPortfolio = true;
      state.riskProfile = 'custom';
      state.activePresetId = null;
      state.optimizationResult = null;
      syncCustomMixToDom();
      syncOptimizeBanner();
      runSimulation().then(() => {
        scrollToStudioResult(dom.customTotalLabel?.closest('.pmc-custom-builder'));
      });
    });
    footer.append(footNote, loadBtn);

    card.append(allocWrap, footer);
    host.appendChild(card);
  }

  function renderPortfolioDrivenViews() {
    if (!state.data) return;
    const selected = getSelectedPortfolio(state.data);
    if (!selected) return;

    const topId = state.data.bestRecommendation?.portfolioId;
    if (dom.portSelect && dom.portSelect.value !== selected.id) {
      dom.portSelect.value = selected.id;
    }
    if (dom.jumpTopBtn) {
      dom.jumpTopBtn.textContent = state.data.bestRecommendation?.cleanWinHits === 0 ? 'Back to Comparison' : 'Back to Top Pick';
      dom.jumpTopBtn.classList.toggle('pmc-hidden', !topId || selected.id === topId);
    }

    renderFanChart(selected);
    renderHistogram(selected);
    renderPortfolioCards();
    syncPortfolioHistory();
  }

  // =====================================================================
  // 1. WINNER HERO SPOTLIGHT CARD
  // =====================================================================

  function renderHeroSpotlight() {
    const host = dom.heroHost;
    if (!host || !state.data?.bestRecommendation) return;
    const existingDetails = host.querySelector('details.pmc-math-details');
    if (existingDetails) {
      state.mathDetailsOpen = Boolean(existingDetails.open);
    }
    clearNode(host);

    const rec = state.data.bestRecommendation;
    const recPortfolio =
      state.data.portfolios?.find((p) => p.id === rec.portfolioId) || state.data.portfolios?.[0];
    const m = recPortfolio?.metrics || {};
    const inputs = state.data.inputs || {};
    const joint = rec.selectionBasis === 'goal_and_drawdown';
    const noHits = rec.cleanWinHits === 0;
    const odds = clamp(safeNum(joint ? m.cleanWinProbPct : rec.goalSuccessProbPct, 0), 0, 100);

    const card = el('section', 'pmc-hero-card');
    card.id = 'pmcHeroCard';
    card.setAttribute('aria-label', 'Recommended portfolio summary');
    if (odds < 40) card.classList.add('is-caution');
    else if (odds < 65) card.classList.add('is-moderate');

    // Top badges & title
    const top = el('div', 'pmc-hero-top');
    const heading = el('div', 'pmc-hero-heading');

    const badgeRow = el('div', 'pmc-badge-row');
    const basis = noHits ? 'No paths met both targets' : joint ? 'Selected by the optimizer' : 'Highest profile score';
    badgeRow.appendChild(el('span', `pmc-pill pmc-pill-${noHits ? 'amber' : 'emerald'}`, basis));
    const regimes = el('div', 'pmc-badge-row');
    badgeRow.classList.add('analysis-detail');
    if (!noHits && rec.bestRegime) {
      regimes.appendChild(el('span', 'pmc-pill pmc-pill-teal', `Strongest in ${rec.bestRegime}`));
    }
    if (!noHits && rec.toughestRegime) {
      regimes.appendChild(el('span', 'pmc-pill pmc-pill-neutral', `Toughest in ${rec.toughestRegime}`));
    }

    const name = el('h2', 'pmc-hero-name', rec.portfolioName || recPortfolio?.name || 'Recommended Mix');
    name.id = 'pmcHeroPortfolioName';
    const headline = el(
      'p',
      'pmc-hero-headline',
      rec.headline ||
        `Simulated against a balance goal of ${fmtUsd(inputs.targetValueUsd)}.`
    );

    const mix = el('span', 'pmc-mix-label analysis-summary', 'Simulated mix');
    heading.append(badgeRow, mix, name);
    if (noHits) {
      headline.classList.add('analysis-detail');
      heading.append(headline, el('p', 'pmc-hero-headline analysis-summary',
        'No simulation reached the goal while staying within the loss limit.'));
    }
    top.appendChild(heading);

    // Gauge + 4 Plain-English Key Metrics
    const metricsWrap = el('div', 'pmc-hero-metrics-wrap');
    const gauge = buildOddsGauge(odds, joint);
    gauge.classList.add('analysis-detail');
    metricsWrap.appendChild(gauge);

    const kpiGrid = el('div', 'pmc-kpi-grid');

    // KPI 1: Typical Outcome
    const typicalProfit = safeNum(rec.medianProfitUsd, safeNum(m.medianProfitUsd, 0));
    const typicalReturn = safeNum(m.medianReturnPct, 0);
    const typical = buildKpiBlock(
      'Typical ending balance',
      fmtUsd(rec.medianEndUsd ?? m.medianEndUsd),
      `${fmtSignedUsd(typicalProfit)} · ${fmtSignedPct(typicalReturn)} on deposits`,
      typicalProfit >= 0 ? 'is-positive' : 'is-negative',
      'pmcHeroTypicalEnd'
    );
    typical.querySelector('.pmc-kpi-sub').classList.add('analysis-detail');
    const deposits = el('span', 'pmc-kpi-sub analysis-summary', `Total deposits · ${fmtUsd(inputs.totalContributedUsd)}`);
    typical.append(deposits);
    dom.resultStatus.textContent = `Typical ending balance ${fmtUsd(rec.medianEndUsd ?? m.medianEndUsd)}. ${deposits.textContent}.`;
    kpiGrid.appendChild(typical);

    // KPI 2: 10th percentile
    kpiGrid.appendChild(
      buildKpiBlock(
        'Downside (10th percentile)',
        fmtUsd(rec.conservativeEndUsd ?? m.p10EndUsd),
        '9 in 10 simulated runs end higher',
        '',
        'pmcHeroBadFloor'
      )
    );

    // KPI 3: 90th percentile
    kpiGrid.appendChild(
      buildKpiBlock(
        'Upside (90th percentile)',
        fmtUsd(rec.optimisticEndUsd ?? m.p90EndUsd),
        `Profitable in ${fmtPct(rec.profitProbPct ?? m.profitProbPct, 0)} of runs`,
        'is-positive',
        'pmcHeroUpside'
      )
    );

    // KPI 4: Average maximum drop
    const expDrop = Math.abs(safeNum(m.expectedMaxDrawdownPct, 0));
    const safeOdds = safeNum(rec.safeDrawdownProbPct ?? m.safeDrawdownProbPct, 0);
    kpiGrid.appendChild(
      buildKpiBlock(
        'Average maximum drop',
        fmtPct(-expDrop, 1),
        `${fmtPct(safeOdds, 0)} of runs within your -${inputs.maxDrawdownTolerancePct ?? state.maxDrawdownTolerancePct}% limit`,
        '',
        'pmcHeroDrop'
      )
    );

    for (const metric of kpiGrid.children) {
      if (metric !== typical) metric.classList.add('analysis-detail');
    }
    metricsWrap.appendChild(kpiGrid);

    // Keep risk visible. Put the reasoning alongside the underlying metrics.
    const whyBlock = el('div', 'pmc-why-block');
    if (!noHits) whyBlock.append(headline);
    if (regimes.childElementCount) whyBlock.append(regimes);
    const whyList = el('ul', 'pmc-why-list');
    const reasons = Array.isArray(rec.whyItWins) && rec.whyItWins.length > 0
      ? rec.whyItWins.slice(0, 3)
      : [
          `Best balance between reaching ${fmtUsd(inputs.targetValueUsd)} and protecting downside.`,
          `Stays profitable in ${fmtPct(rec.profitProbPct ?? m.profitProbPct, 0)} of simulated market paths.`,
        ];
    reasons.forEach((reason) => {
      const li = el('li', 'pmc-why-item');
      if (!noHits) {
        const chk = el('span', 'pmc-why-check');
        chk.appendChild(createUiIcon('check', 14));
        li.appendChild(chk);
      }
      li.appendChild(el('span', null, reason));
      whyList.appendChild(li);
    });
    whyBlock.appendChild(whyList);

    const watchBox = el('div', 'pmc-watchout-box');
    const risk = el('p', 'pmc-watchout-body', rec.mainRisk || recPortfolio?.plainEnglish?.watchOut ||
      'Short-term Solana price swings can still cause temporary dips along the way.');
    watchBox.append(el('div', 'pmc-watchout-title', 'Risk'), risk);
    const toughest = recPortfolio?.scenarioBreakdown?.find(row => row.regimeLabel === rec.toughestRegime);
    let simpleRisk;
    if (rec.portfolioId === 'safe_vaults') {
      simpleRisk = 'If yields fall, reaching your goal could take longer or require larger deposits.';
    } else if (toughest?.regimeId === 'stress' && Number.isFinite(toughest.p95MaxDrawdownPct)) {
      simpleRisk = `A simulated flash crash could cut this balance by ${toughest.p95MaxDrawdownPct}% or more from its peak.`;
    }
    if (simpleRisk) {
      risk.classList.add('analysis-detail');
      watchBox.appendChild(el('p', 'pmc-watchout-body analysis-summary', simpleRisk));
    }

    // Hero Action Footer (1-Click Action Plan + Secondary Auto-Optimize CTA)
    const heroActions = el('div', 'pmc-hero-actions');
    const heroPlanBtn = el('button', 'pmc-action-plan-btn');
    heroPlanBtn.type = 'button';
    heroPlanBtn.id = 'pmcHeroActionPlanBtn';
    heroPlanBtn.append(createUiIcon('plan', 16), el('span', null, 'View plan'));
    heroPlanBtn.addEventListener('click', () => {
      openActionPlan(recPortfolio, { triggerEl: heroPlanBtn });
    });

    const heroOptBtn = el('button', 'pmc-hero-optimize-btn analysis-detail');
    heroOptBtn.type = 'button';
    heroOptBtn.id = 'pmcHeroOptimizeBtn';
    heroOptBtn.disabled = state.isLoading;
    heroOptBtn.append(createUiIcon('sparkles', 17), el('span', null, 'Optimize mix'));
    heroOptBtn.addEventListener('click', () => {
      runOptimizeMix({ scrollToResult: false });
    });

    heroActions.append(heroPlanBtn, heroOptBtn);

    // Optional Expandable "Show Math Details" Drawer
    const details = el('details', 'pmc-math-details analysis-detail');
    details.open = Boolean(state.mathDetailsOpen);
    details.addEventListener('toggle', () => {
      state.mathDetailsOpen = Boolean(details.open);
    });
    const summary = el('summary', 'pmc-math-summary', 'Show Math Details');
    const mathGrid = el('div', 'pmc-math-grid');
    const mathRows = [
      ['Goal Target', fmtUsd(inputs.targetValueUsd)],
      ['Total Contributed', fmtUsd(inputs.totalContributedUsd)],
      ['Worst 5% (P05)', fmtUsd(m.p05EndUsd)],
      ['Best 5% (P95)', fmtUsd(m.p95EndUsd)],
      ['Worst-Case Drop (P95)', `-${fmtPct(Math.abs(safeNum(m.p95MaxDrawdownPct, 0)), 1)}`],
      ['Annualized Growth (CAGR)', fmtSignedPct(m.cagrPct, 1)],
      ['Sharpe / Sortino', `${safeNum(m.sharpeRatio, 0).toFixed(2)} / ${safeNum(m.sortinoRatio, 0).toFixed(2)}`],
      ['Survival Odds', fmtPct(rec.survivalProbPct ?? m.survivalProbPct, 1)],
      ['Success Score', `${Math.round(safeNum(rec.successScore ?? m.successScore, 0))} / 100`],
      ['Simulation Paths', `${safeNum(state.data.totalSimulatedPaths, 0).toLocaleString()} total`],
      ['PRNG Seed', String(state.data.seed ?? '—')],
      ['Data Source', formatDataSourceLabel(state.data.dataSource)],
    ];
    mathRows.forEach(([k, v]) => {
      const item = el('div', 'pmc-math-item');
      item.append(el('span', 'pmc-math-k', k), el('span', 'pmc-math-v', v));
      mathGrid.appendChild(item);
    });
    details.append(summary, whyBlock, mathGrid);

    card.append(top, metricsWrap, watchBox, heroActions, details);
    host.appendChild(card);
  }

  function buildOddsGauge(oddsPct, joint) {
    const displayedOdds = joint ? Number(oddsPct.toFixed(1)) : Math.round(oddsPct);
    const captionText = joint ? 'Search paths meeting both targets' : 'Chance of Hitting Your Goal';
    const box = el('div', 'pmc-gauge-box');
    const size = 140;
    const cx = size / 2;
    const cy = size / 2;
    const r = 55;
    const circ = 2 * Math.PI * r;
    const offset = circ * (1 - clamp(oddsPct, 0, 100) / 100);
    const arcColor = oddsPct >= 65 ? 'var(--allow)' : oddsPct >= 40 ? 'var(--pmc-action)' : 'var(--block)';

    const svg = svgEl('svg', {
      class: 'pmc-gauge-svg',
      viewBox: `0 0 ${size} ${size}`,
      role: 'img',
      'aria-label': `${captionText}, ${displayedOdds} percent`,
    });

    svg.appendChild(
      svgEl('circle', {
        cx,
        cy,
        r,
        fill: 'none',
        stroke: 'var(--border)',
        'stroke-width': 11,
      })
    );

    svg.appendChild(
      svgEl('circle', {
        cx,
        cy,
        r,
        fill: 'none',
        stroke: arcColor,
        'stroke-width': 11,
        'stroke-linecap': 'round',
        'stroke-dasharray': circ.toFixed(2),
        'stroke-dashoffset': offset.toFixed(2),
        transform: `rotate(-90 ${cx} ${cy})`,
      })
    );

    const numText = svgEl(
      'text',
      {
        id: 'pmcHeroGoalOdds',
        x: cx,
        y: cy - 7,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        fill: 'var(--ink-0)',
        'font-family': "'Plus Jakarta Sans', 'Inter', sans-serif",
        'font-size': joint ? 29 : 34,
        'font-weight': 800,
      },
      `${displayedOdds}%`
    );
    numText.style.fontVariantNumeric = 'tabular-nums';
    svg.appendChild(numText);

    const subText = svgEl(
      'text',
      {
        x: cx,
        y: cy + 22,
        'text-anchor': 'middle',
        fill: 'var(--ink-2)',
        'font-family': "'Inter', sans-serif",
        'font-size': 14,
        'font-weight': 600,
      },
      joint ? 'both targets' : 'goal odds'
    );
    svg.appendChild(subText);

    const caption = el('span', 'pmc-gauge-caption', captionText);
    box.append(svg, caption);
    return box;
  }

  function buildKpiBlock(label, value, sub, subClass, valueId) {
    const kpi = el('div', 'pmc-kpi');
    kpi.appendChild(el('span', 'pmc-kpi-label', label));
    const v = el('span', 'pmc-kpi-value', value);
    if (valueId) v.id = valueId;
    kpi.appendChild(v);
    if (sub) {
      kpi.appendChild(el('span', subClass ? `pmc-kpi-sub ${subClass}` : 'pmc-kpi-sub', sub));
    }
    return kpi;
  }

  function syncChartSwitcherSelect() {
    if (!dom.portSelect || !state.data?.portfolios) return;
    clearNode(dom.portSelect);
    state.data.portfolios.forEach((p) => {
      const opt = el('option');
      opt.value = p.id;
      opt.textContent = p.isRecommended && state.data.bestRecommendation?.cleanWinHits !== 0 ? `${p.name} (Recommended)` : p.name;
      dom.portSelect.appendChild(opt);
    });
    const selected = getSelectedPortfolio(state.data);
    if (selected) {
      dom.portSelect.value = selected.id;
    }
  }

  // =====================================================================
  // 2. INTERACTIVE MONTE CARLO FAN CHART (NATIVE-PIXEL RESPONSIVE SVG)
  // =====================================================================

  function renderFanChart(portfolio) {
    const stage = dom.fanSvgStage;
    if (!stage || !portfolio) return;

    const points = Array.isArray(portfolio.fanChart) ? portfolio.fanChart : [];
    const oldSvg = stage.querySelector('svg');
    if (oldSvg) oldSvg.remove();
    if (points.length < 2) return;

    const inputs = state.data?.inputs || {};
    const targetValue = safeNum(inputs.targetValueUsd, getEstimatedTargetValue());

    dom.fanTitle.textContent = `Projected Paths for ${portfolio.name}`;
    dom.fanSub.textContent = `Simulated across ${safeNum(state.data?.pathsPerPortfolio, state.paths).toLocaleString()} ${getRegimeLabel(state.regimeFocus).toLowerCase()} runs. Hover or drag along the chart to inspect any checkpoint.`;

    const rectW = stage.getBoundingClientRect().width;
    const width = Math.max(220, Math.round(rectW > 120 ? rectW : 680));
    const isNarrow = width < 480;
    const isUltraNarrow = width < 320;
    const height = isNarrow ? 276 : 326;
    const pad = {
      top: 28,
      right: isUltraNarrow ? 10 : isNarrow ? 16 : 24,
      bottom: 42,
      left: isUltraNarrow ? 54 : isNarrow ? 64 : 78,
    };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(120, height - pad.top - pad.bottom);

    let minY = Infinity;
    let maxY = -Infinity;
    points.forEach((pt) => {
      const vals = [pt.p10, pt.p25, pt.p50, pt.p75, pt.p90, pt.contributedUsd];
      vals.forEach((v) => {
        const n = safeNum(v, 0);
        if (n < minY) minY = n;
        if (n > maxY) maxY = n;
      });
    });
    if (targetValue > 0) {
      if (targetValue > maxY) maxY = targetValue;
      if (targetValue < minY) minY = targetValue;
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY) || maxY <= minY) {
      minY = 0;
      maxY = Math.max(1000, state.principalUsd * 1.5);
    }
    const yRange = maxY - minY;
    const yMin = Math.max(0, minY - yRange * 0.08);
    const yMax = maxY + yRange * 0.1;

    const xAt = (idx) => pad.left + (idx / (points.length - 1)) * plotW;
    const yAt = (val) => pad.top + plotH - ((safeNum(val, 0) - yMin) / (yMax - yMin)) * plotH;

    const svg = svgEl('svg', {
      id: 'pmcFanChartSvg',
      viewBox: `0 0 ${width} ${height}`,
      width,
      height,
      role: 'img',
      'aria-label': `Monte Carlo fan chart for ${portfolio.name}`,
    });

    const axisFontSize = 14;

    // Horizontal Y grid & labels (5 crisp ticks)
    const yTickCount = 4;
    for (let i = 0; i <= yTickCount; i++) {
      const ratio = i / yTickCount;
      const val = yMin + (yMax - yMin) * ratio;
      const y = yAt(val);
      svg.appendChild(
        svgEl('line', {
          x1: pad.left,
          y1: y.toFixed(1),
          x2: width - pad.right,
          y2: y.toFixed(1),
          stroke: 'var(--border)',
          'stroke-width': 1,
          'stroke-dasharray': i === 0 ? '' : '3 4',
        })
      );
      svg.appendChild(
        svgEl(
          'text',
          {
            x: pad.left - 10,
            y: y + 4,
            'text-anchor': 'end',
            fill: 'var(--ink-2)',
            'font-family': "'Inter', sans-serif",
            'font-size': axisFontSize,
            'font-weight': 500,
          },
          fmtUsdCompact(val)
        )
      );
    }

    // X-axis tick labels (prevent overlap cleanly)
    const maxXTicks = isNarrow ? 3 : 5;
    const xIndices = new Set([0, points.length - 1]);
    if (points.length > 2) {
      for (let t = 1; t < maxXTicks - 1; t++) {
        xIndices.add(Math.round((t / (maxXTicks - 1)) * (points.length - 1)));
      }
    }
    Array.from(xIndices)
      .sort((a, b) => a - b)
      .forEach((idx) => {
        const pt = points[idx];
        const x = xAt(idx);
        const anchor = idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle';
        svg.appendChild(
          svgEl(
            'text',
            {
              x: x.toFixed(1),
              y: height - 10,
              'text-anchor': anchor,
              fill: 'var(--ink-2)',
              'font-family': "'Inter', sans-serif",
              'font-size': axisFontSize,
              'font-weight': 500,
            },
            pt.label || `Day ${pt.day}`
          )
        );
      });

    // Helper for band polygon path
    function buildAreaPath(upperKey, lowerKey) {
      const topCoords = points.map((pt, i) => `${xAt(i).toFixed(1)},${yAt(pt[upperKey]).toFixed(1)}`);
      const botCoords = points
        .slice()
        .reverse()
        .map((pt, revIdx) => {
          const i = points.length - 1 - revIdx;
          return `${xAt(i).toFixed(1)},${yAt(pt[lowerKey]).toFixed(1)}`;
        });
      return `M ${topCoords.join(' L ')} L ${botCoords.join(' L ')} Z`;
    }

    function buildLinePath(key) {
      return 'M ' + points.map((pt, i) => `${xAt(i).toFixed(1)},${yAt(pt[key]).toFixed(1)}`).join(' L ');
    }

    // P10-P90 outer confidence cone
    svg.appendChild(
      svgEl('path', {
        d: buildAreaPath('p90', 'p10'),
        fill: 'var(--pmc-range-wide)',
      })
    );

    // P25-P75 inner confidence cone
    svg.appendChild(
      svgEl('path', {
        d: buildAreaPath('p75', 'p25'),
        fill: 'var(--pmc-range-middle)',
      })
    );

    // Subtle P90 & P10 edge guides
    svg.appendChild(
      svgEl('path', {
        d: buildLinePath('p90'),
        fill: 'none',
        stroke: 'var(--pmc-range-edge)',
        'stroke-width': 1.5,
      })
    );
    svg.appendChild(
      svgEl('path', {
        d: buildLinePath('p10'),
        fill: 'none',
        stroke: 'var(--pmc-range-edge)',
        'stroke-width': 1.5,
      })
    );

    // Contributed baseline (dashed neutral)
    svg.appendChild(
      svgEl('path', {
        d: buildLinePath('contributedUsd'),
        fill: 'none',
        stroke: 'var(--ink-3)',
        'stroke-width': 2,
        'stroke-dasharray': '6 5',
      })
    );

    // Goal target line (dashed emerald + clean pill label)
    if (targetValue >= yMin && targetValue <= yMax) {
      const gy = yAt(targetValue);
      svg.appendChild(
        svgEl('line', {
          x1: pad.left,
          y1: gy.toFixed(1),
          x2: width - pad.right,
          y2: gy.toFixed(1),
          stroke: 'var(--allow)',
          'stroke-width': 2.2,
          'stroke-dasharray': '7 5',
        })
      );

      const goalLabel = `Goal ${fmtUsdCompact(targetValue)}`;
      const pillW = Math.max(102, goalLabel.length * 8.6 + 20);
      const pillH = 26;
      const pillX = clamp(pad.left + 8, pad.left, Math.max(pad.left, width - pad.right - pillW));
      const pillY = gy - pillH - 6 < 4 ? gy + 6 : gy - pillH - 6;

      svg.appendChild(
        svgEl('rect', {
          x: pillX.toFixed(1),
          y: pillY.toFixed(1),
          width: pillW,
          height: pillH,
          rx: 13,
          fill: 'var(--allow-bg)',
          stroke: 'var(--allow-border)',
          'stroke-width': 1,
        })
      );
      svg.appendChild(
        svgEl(
          'text',
          {
            x: (pillX + pillW / 2).toFixed(1),
            y: (pillY + 17.5).toFixed(1),
            'text-anchor': 'middle',
            fill: 'var(--allow)',
            'font-family': "'Inter', sans-serif",
            'font-size': 14,
            'font-weight': 700,
          },
          goalLabel
        )
      );
    }

    // Bold P50 Median line
    svg.appendChild(
      svgEl('path', {
        d: buildLinePath('p50'),
        fill: 'none',
        stroke: 'var(--pmc-action)',
        'stroke-width': 3.2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      })
    );

    // Final horizon endpoint markers
    const lastIdx = points.length - 1;
    const lastPt = points[lastIdx];
    svg.appendChild(
      svgEl('circle', {
        cx: xAt(lastIdx).toFixed(1),
        cy: yAt(lastPt.p50).toFixed(1),
        r: 5,
        fill: 'var(--pmc-action)',
        stroke: 'var(--bg-surface)',
        'stroke-width': 2,
      })
    );

    // Interactive Crosshair Group (hidden until hover/focus)
    const crosshair = svgEl('g', { visibility: 'hidden' });
    const vLine = svgEl('line', {
      x1: pad.left,
      y1: pad.top,
      x2: pad.left,
      y2: pad.top + plotH,
      stroke: 'var(--ink-0)',
      'stroke-width': 1.5,
      'stroke-dasharray': '4 3',
    });
    const dotP90 = svgEl('circle', { r: 5, fill: 'var(--allow)', stroke: 'var(--bg-surface)', 'stroke-width': 2 });
    const dotP50 = svgEl('circle', { r: 6.5, fill: 'var(--pmc-action)', stroke: 'var(--bg-surface)', 'stroke-width': 2.5 });
    const dotP10 = svgEl('circle', { r: 5, fill: 'var(--block)', stroke: 'var(--bg-surface)', 'stroke-width': 2 });
    crosshair.append(vLine, dotP90, dotP50, dotP10);
    svg.appendChild(crosshair);

    // Interactive overlay rect for hover & touch
    const hitRect = svgEl('rect', {
      x: pad.left,
      y: pad.top,
      width: plotW,
      height: plotH,
      fill: 'rgba(0,0,0,0)',
      'pointer-events': 'all',
      cursor: 'crosshair',
      tabindex: '0',
      role: 'slider',
      'aria-label': 'Inspect portfolio timeline checkpoints',
      'aria-valuemin': '0',
      'aria-valuemax': String(points.length - 1),
      'aria-valuenow': String(lastIdx),
    });

    function updateFanReadout(pt) {
      dom.fanReadout.time.val.textContent = pt.label || `Day ${pt.day}`;
      dom.fanReadout.median.val.textContent = fmtUsd(pt.p50);
      dom.fanReadout.opt.val.textContent = fmtUsd(pt.p90);
      dom.fanReadout.cons.val.textContent = fmtUsd(pt.p10);
    }

    function showCheckpoint(idx, showFloatingTooltip) {
      const clampedIdx = clamp(Math.round(idx), 0, points.length - 1);
      const pt = points[clampedIdx];
      const cx = xAt(clampedIdx);

      crosshair.setAttribute('visibility', 'visible');
      vLine.setAttribute('x1', cx.toFixed(1));
      vLine.setAttribute('x2', cx.toFixed(1));
      dotP90.setAttribute('cx', cx.toFixed(1));
      dotP90.setAttribute('cy', yAt(pt.p90).toFixed(1));
      dotP50.setAttribute('cx', cx.toFixed(1));
      dotP50.setAttribute('cy', yAt(pt.p50).toFixed(1));
      dotP10.setAttribute('cx', cx.toFixed(1));
      dotP10.setAttribute('cy', yAt(pt.p10).toFixed(1));

      hitRect.setAttribute('aria-valuenow', String(clampedIdx));
      updateFanReadout(pt);

      if (showFloatingTooltip && dom.fanTooltip) {
        clearNode(dom.fanTooltip);
        dom.fanTooltip.appendChild(
          el('div', 'pmc-tooltip-title', `${pt.label || `Day ${pt.day}`} (Day ${pt.day})`)
        );
        [
          ['Strong Market (Top 10%)', fmtUsd(pt.p90)],
          ['Typical Outcome (Median)', fmtUsd(pt.p50)],
          ['Bad Market (Bottom 10%)', fmtUsd(pt.p10)],
          ['Total Put In', fmtUsd(pt.contributedUsd)],
        ].forEach(([k, v]) => {
          const r = el('div', 'pmc-tooltip-row');
          r.append(el('span', null, k), el('span', 'pmc-tooltip-val', v));
          dom.fanTooltip.appendChild(r);
        });

        const tipW = 252;
        const placeLeft = cx > width * 0.56 ? Math.max(8, cx - tipW - 16) : Math.min(width - tipW - 8, cx + 16);
        const placeTop = Math.max(8, Math.min(height - 155, yAt(pt.p50) - 60));
        dom.fanTooltip.style.left = `${Math.round(placeLeft)}px`;
        dom.fanTooltip.style.top = `${Math.round(placeTop)}px`;
        dom.fanTooltip.classList.add('is-visible');
      }
    }

    function hideCheckpoint() {
      crosshair.setAttribute('visibility', 'hidden');
      dom.fanTooltip?.classList.remove('is-visible');
      updateFanReadout(lastPt);
    }

    function handlePointerEvent(evt) {
      const box = svg.getBoundingClientRect();
      if (!box.width) return;
      const clientX = evt.touches?.[0]?.clientX ?? evt.clientX;
      const relX = ((clientX - box.left) / box.width) * width;
      const frac = clamp((relX - pad.left) / plotW, 0, 1);
      const idx = Math.round(frac * (points.length - 1));
      showCheckpoint(idx, !isNarrow);
    }

    hitRect.addEventListener('mousemove', handlePointerEvent);
    hitRect.addEventListener('mouseenter', handlePointerEvent);
    hitRect.addEventListener('touchstart', handlePointerEvent, { passive: true });
    hitRect.addEventListener('touchmove', handlePointerEvent, { passive: true });
    hitRect.addEventListener('mouseleave', hideCheckpoint);
    hitRect.addEventListener('blur', hideCheckpoint);

    let kbIndex = lastIdx;
    hitRect.addEventListener('keydown', (evt) => {
      if (evt.key === 'ArrowLeft') {
        evt.preventDefault();
        kbIndex = Math.max(0, kbIndex - 1);
        showCheckpoint(kbIndex, !isNarrow);
      } else if (evt.key === 'ArrowRight') {
        evt.preventDefault();
        kbIndex = Math.min(points.length - 1, kbIndex + 1);
        showCheckpoint(kbIndex, !isNarrow);
      }
    });

    svg.appendChild(hitRect);
    stage.insertBefore(svg, dom.fanTooltip);
    updateFanReadout(lastPt);
  }

  // =====================================================================
  // 3. OUTCOME DISTRIBUTION HISTOGRAM (NATIVE-PIXEL RESPONSIVE SVG)
  // =====================================================================

  function renderHistogram(portfolio) {
    const stage = dom.histSvgStage;
    if (!stage || !portfolio) return;

    const bins = Array.isArray(portfolio.histogram) ? portfolio.histogram : [];
    const oldSvg = stage.querySelector('svg');
    if (oldSvg) oldSvg.remove();
    if (bins.length === 0) return;

    const inputs = state.data?.inputs || {};
    const targetValue = safeNum(inputs.targetValueUsd, getEstimatedTargetValue());
    const totalRuns = safeNum(state.data?.pathsPerPortfolio, state.paths);
    const goalOdds = safeNum(portfolio.metrics?.goalSuccessProbPct, 0);
    const profitOdds = safeNum(portfolio.metrics?.profitProbPct, 0);

    dom.histTitle.textContent = `Where All ${totalRuns.toLocaleString()} Runs Ended (${portfolio.name})`;
    setDefaultHistSummary(goalOdds, profitOdds, portfolio.metrics?.medianEndUsd);

    const rectW = stage.getBoundingClientRect().width;
    const width = Math.max(220, Math.round(rectW > 120 ? rectW : 680));
    const isNarrow = width < 480;
    const isUltraNarrow = width < 320;
    const height = isNarrow ? 228 : 258;
    const pad = {
      top: 30,
      right: isUltraNarrow ? 10 : isNarrow ? 16 : 24,
      bottom: 42,
      left: isUltraNarrow ? 44 : isNarrow ? 50 : 58,
    };
    const plotW = Math.max(120, width - pad.left - pad.right);
    const plotH = Math.max(100, height - pad.top - pad.bottom);

    const maxPct = Math.max(5, ...bins.map((b) => safeNum(b.pct, 0)));
    const yMax = Math.ceil((maxPct * 1.15) / 5) * 5;
    const axisFontSize = 14;

    const svg = svgEl('svg', {
      id: 'pmcHistogramSvg',
      viewBox: `0 0 ${width} ${height}`,
      width,
      height,
      role: 'img',
      'aria-label': `Outcome distribution histogram for ${portfolio.name}`,
    });

    // Horizontal grid & Y percentage labels
    const yTicks = 3;
    for (let i = 0; i <= yTicks; i++) {
      const val = (yMax * i) / yTicks;
      const y = pad.top + plotH - (val / yMax) * plotH;
      svg.appendChild(
        svgEl('line', {
          x1: pad.left,
          y1: y.toFixed(1),
          x2: width - pad.right,
          y2: y.toFixed(1),
          stroke: 'var(--border)',
          'stroke-width': 1,
          'stroke-dasharray': i === 0 ? '' : '3 4',
        })
      );
      svg.appendChild(
        svgEl(
          'text',
          {
            x: pad.left - 8,
            y: y + 4,
            'text-anchor': 'end',
            fill: 'var(--ink-2)',
            'font-family': "'Inter', sans-serif",
            'font-size': axisFontSize,
            'font-weight': 500,
          },
          `${Math.round(val)}%`
        )
      );
    }

    const slotW = plotW / bins.length;
    const barGap = Math.max(2, Math.min(6, slotW * 0.16));
    const barW = Math.max(4, slotW - barGap);

    function showBinInfo(bin, idx, barRect) {
      const statusText = bin.meetsGoal
        ? 'Hits your goal'
        : bin.isProfit
        ? 'Profitable (above money put in)'
        : 'Below total money put in';

      clearNode(dom.histSummary);
      const rangeStrong = el('strong', null, `${fmtUsd(bin.minUsd)} to ${fmtUsd(bin.maxUsd)}`);
      const detail = el(
        'span',
        null,
        `${fmtPct(bin.pct, 1)} of simulations (${safeNum(bin.count, 0).toLocaleString()} runs) — ${statusText}`
      );
      dom.histSummary.append(rangeStrong, detail);

      if (!isNarrow && dom.histTooltip) {
        clearNode(dom.histTooltip);
        dom.histTooltip.appendChild(
          el('div', 'pmc-tooltip-title', `${fmtUsd(bin.minUsd)} to ${fmtUsd(bin.maxUsd)}`)
        );
        [
          ['Share of runs', fmtPct(bin.pct, 1)],
          ['Simulated runs', safeNum(bin.count, 0).toLocaleString()],
          ['Outcome', statusText],
        ].forEach(([k, v]) => {
          const r = el('div', 'pmc-tooltip-row');
          r.append(el('span', null, k), el('span', 'pmc-tooltip-val', v));
          dom.histTooltip.appendChild(r);
        });

        const cx = pad.left + idx * slotW + slotW / 2;
        const tipW = 248;
        const left = cx > width * 0.56 ? Math.max(8, cx - tipW - 14) : Math.min(width - tipW - 8, cx + 14);
        dom.histTooltip.style.left = `${Math.round(left)}px`;
        dom.histTooltip.style.top = '12px';
        dom.histTooltip.classList.add('is-visible');
      }

      if (barRect) {
        barRect.setAttribute('stroke', 'var(--ink-0)');
        barRect.setAttribute('stroke-width', '2');
      }
    }

    function clearBinHighlight(barRect) {
      if (barRect) {
        barRect.removeAttribute('stroke');
        barRect.removeAttribute('stroke-width');
      }
      dom.histTooltip?.classList.remove('is-visible');
      setDefaultHistSummary(goalOdds, profitOdds, portfolio.metrics?.medianEndUsd);
    }

    bins.forEach((bin, idx) => {
      const pct = Math.max(0, safeNum(bin.pct, 0));
      const h = (pct / yMax) * plotH;
      const x = pad.left + idx * slotW + barGap / 2;
      const y = pad.top + plotH - h;
      const fill = bin.meetsGoal ? 'var(--allow)' : bin.isProfit ? 'var(--pmc-action)' : 'var(--block)';

      const rect = svgEl('rect', {
        x: x.toFixed(1),
        y: y.toFixed(1),
        width: barW.toFixed(1),
        height: Math.max(2, h).toFixed(1),
        rx: Math.min(5, barW / 3).toFixed(1),
        fill,
        opacity: '0.88',
        cursor: 'pointer',
        tabindex: '0',
        role: 'button',
        'aria-label': `${fmtUsd(bin.minUsd)} to ${fmtUsd(bin.maxUsd)}: ${fmtPct(bin.pct, 1)} of simulations`,
      });

      rect.addEventListener('mouseenter', () => {
        rect.setAttribute('opacity', '1');
        showBinInfo(bin, idx, rect);
      });
      rect.addEventListener('focus', () => {
        rect.setAttribute('opacity', '1');
        showBinInfo(bin, idx, rect);
      });
      rect.addEventListener('mouseleave', () => {
        rect.setAttribute('opacity', '0.88');
        clearBinHighlight(rect);
      });
      rect.addEventListener('blur', () => {
        rect.setAttribute('opacity', '0.88');
        clearBinHighlight(rect);
      });

      svg.appendChild(rect);
    });

    // Dollar ranges vary at the tails and the two thresholds. Each bar is
    // one category, so use its actual boundaries for the marker and ticks.
    const firstMin = safeNum(bins[0].minUsd, 0);
    const lastMax = safeNum(bins[bins.length - 1].maxUsd, 1);
    if (lastMax > firstMin && targetValue >= firstMin && targetValue <= lastMax) {
      const idx = bins.findIndex((bin) => targetValue < bin.maxUsd);
      const localFraction = idx < 0 ? 0 : clamp(
        (targetValue - bins[idx].minUsd) / (bins[idx].maxUsd - bins[idx].minUsd), 0, 1
      );
      const gx = pad.left + (idx < 0 ? bins.length : idx + localFraction) * slotW;
      svg.appendChild(
        svgEl('line', {
          x1: gx.toFixed(1),
          y1: pad.top - 4,
          x2: gx.toFixed(1),
          y2: pad.top + plotH,
          stroke: 'var(--allow)',
          'data-goal-edge': 'true',
          'stroke-width': 2.2,
          'stroke-dasharray': '5 4',
        })
      );
      const labelTxt = `Goal ${fmtUsdCompact(targetValue)}`;
      const pillW = Math.max(100, labelTxt.length * 8.6 + 20);
      const pillX = clamp(gx - pillW / 2, pad.left, width - pad.right - pillW);
      svg.appendChild(
        svgEl('rect', {
          x: pillX.toFixed(1),
          y: 1,
          width: pillW,
          height: 25,
          rx: 12.5,
          fill: 'var(--allow-bg)',
          stroke: 'var(--allow-border)',
          'stroke-width': 1,
        })
      );
      svg.appendChild(
        svgEl(
          'text',
          {
            x: (pillX + pillW / 2).toFixed(1),
            y: 18,
            'text-anchor': 'middle',
            fill: 'var(--allow)',
            'font-family': "'Inter', sans-serif",
            'font-size': 14,
            'font-weight': 700,
          },
          labelTxt
        )
      );
    }

    // X-axis dollar labels (3 on narrow, 4-5 on desktop)
    const tickCount = isNarrow ? 3 : 5;
    for (let i = 0; i < tickCount; i++) {
      const edge = Math.round((i * bins.length) / (tickCount - 1));
      const val = edge === bins.length ? lastMax : bins[edge].minUsd;
      const x = pad.left + edge * slotW;
      const anchor = i === 0 ? 'start' : i === tickCount - 1 ? 'end' : 'middle';
      svg.appendChild(
        svgEl(
          'text',
          {
            x: x.toFixed(1),
            y: height - 10,
            'text-anchor': anchor,
            fill: 'var(--ink-2)',
            'font-family': "'Inter', sans-serif",
            'font-size': axisFontSize,
            'font-weight': 500,
          },
          fmtUsdCompact(val)
        )
      );
    }

    stage.insertBefore(svg, dom.histTooltip);
  }

  function setDefaultHistSummary(goalOdds, profitOdds, medianEndUsd) {
    if (!dom.histSummary) return;
    clearNode(dom.histSummary);
    dom.histSummary.append(
      el('strong', null, `${fmtPct(goalOdds, 1)} hit your goal`),
      el('span', null, `${fmtPct(profitOdds, 1)} finished profitable`),
      el('span', null, `Typical ending value: ${fmtUsd(medianEndUsd)}`)
    );
  }

  // =====================================================================
  // 4. WAYS TO BOOST YOUR ODDS (WINNING LEVERS)
  // =====================================================================

  function renderWinningLevers() {
    const grid = dom.leversGrid;
    if (!grid) return;
    clearNode(grid);

    const levers = (Array.isArray(state.data?.winningLevers) ? state.data.winningLevers : []).filter((lever) => {
      const monthly = lever.patch?.monthlyContributionUsd;
      return monthly === undefined || (monthly <= MAX_MONTHLY_ADDITION && monthly > state.monthlyContributionUsd);
    });
    dom.leversSection?.classList.toggle('pmc-hidden', levers.length === 0);
    grid.dataset.count = String(levers.length);

    levers.forEach((lever) => {
      const card = el('article', 'pmc-lever-card');

      const top = el('div', 'pmc-lever-top');
      const delta = safeNum(lever.deltaGoalSuccessProbPct, 0);
      const deltaText = delta === 0
        ? 'Same goal odds'
        : `Goal odds ${fmtPoints(delta)} ${delta > 0 ? 'higher' : 'lower'}`;
      const deltaBadge = el(
        'span',
        delta > 0 ? 'pmc-lever-delta' : 'pmc-lever-delta is-neutral',
        deltaText
      );
      const title = el('h3', 'pmc-lever-title', lever.title || 'Adjust your plan');
      const desc = el('p', 'pmc-lever-desc', lever.impactSummary || '');
      top.append(deltaBadge, title, desc);

      const btn = el('button', 'pmc-lever-btn', 'Try This Change');
      btn.type = 'button';
      btn.dataset.leverId = String(lever.id || '');
      btn.addEventListener('click', () => {
        const prevSnapshot = snapshotInputs();
        state.appliedLeverUndo = {
          title: lever.title || 'Plan adjustment',
          prevSnapshot,
        };
        state.activePresetId = null;
        clearOptimizationResult();
        if (lever.patch && typeof lever.patch === 'object') {
          applyInputPatch(lever.patch);
          if (!lever.patch.portfolioId) {
            state.userPinnedPortfolio = false;
          }
        }
        syncControlsToDom();
        syncCustomMixToDom();
        syncAppliedBanner();
        runSimulation();
      });

      card.append(top, btn);
      grid.appendChild(card);
    });
  }

  // =====================================================================
  // 5. INTERACTIVE PORTFOLIO COMPARISON CARDS (ALL 6)
  // =====================================================================

  function renderPortfolioCards() {
    const grid = dom.portfolioGrid;
    if (!grid) return;
    clearNode(grid);

    const portfolios = Array.isArray(state.data?.portfolios) ? state.data.portfolios : [];
    const selected = getSelectedPortfolio(state.data);

    portfolios.forEach((p) => {
      const isSelected = selected && selected.id === p.id;
      const cls = ['pmc-portfolio-card'];
      if (isSelected) cls.push('is-selected');
      if (p.isRecommended) cls.push('is-recommended');

      const card = el('div', cls.join(' '));
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-pressed', String(Boolean(isSelected)));
      card.dataset.portfolioId = p.id;

      const selectThis = () => {
        state.selectedPortfolioId = p.id;
        state.userPinnedPortfolio = true;
        renderPortfolioDrivenViews();
      };

      card.addEventListener('click', selectThis);
      card.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter' || evt.key === ' ') {
          evt.preventDefault();
          selectThis();
        }
      });

      // Head + Single-Row Aligned Badges (Risk left, Top Pick right)
      const head = el('div', 'pmc-card-head');
      const badges = el('div', 'pmc-card-badges');
      if (p.riskLevel) {
        badges.appendChild(el('span', `pmc-pill ${riskPillClass(p.riskLevel)}`, formatRiskLabel(p.riskLevel)));
      }
      if (p.isRecommended) {
        const noHits = state.data?.bestRecommendation?.cleanWinHits === 0;
        badges.appendChild(el('span', `pmc-pill pmc-pill-${noHits ? 'neutral' : 'emerald'}`, noHits ? 'Comparison' : 'Top Pick'));
      }

      const name = el('h3', 'pmc-card-name', p.name);
      const tagline = el('p', 'pmc-card-tagline pmc-comparison-detail', p.tagline || '');
      head.append(badges, name, tagline);

      // Core stats
      const m = p.metrics || {};
      const stats = el('div', 'pmc-card-stats');

      const oddsStat = el('div', 'pmc-stat-item');
      oddsStat.append(
        el('span', 'pmc-stat-label', 'Chance of Goal'),
        el('span', 'pmc-stat-big', fmtPct(m.goalSuccessProbPct, 0))
      );

      const medStat = el('div', 'pmc-stat-item');
      medStat.append(
        el('span', 'pmc-stat-label', 'Typical Outcome'),
        el('span', 'pmc-stat-big', fmtUsdCompact(m.medianEndUsd))
      );

      const floorStat = el('div', 'pmc-stat-item pmc-comparison-detail');
      floorStat.append(
        el('span', 'pmc-stat-label', '10th percentile'),
        el('span', 'pmc-stat-mid', fmtUsdCompact(m.p10EndUsd))
      );

      const dropStat = el('div', 'pmc-stat-item pmc-comparison-detail');
      dropStat.append(
        el('span', 'pmc-stat-label', 'Average maximum drop'),
        el('span', 'pmc-stat-mid', fmtPct(-Math.abs(safeNum(m.expectedMaxDrawdownPct, 0)), 1))
      );

      stats.append(oddsStat, medStat, floorStat, dropStat);

      // Allocation bar & breakdown chips
      const allocWrap = el('div', 'pmc-alloc-wrap');
      const allocBar = el('div', 'pmc-alloc-bar');
      const allocChips = el('div', 'pmc-alloc-chips');
      const allocations = Array.isArray(p.allocations) ? p.allocations : [];

      allocations
        .filter((a) => safeNum(a.weightPct, 0) > 0)
        .forEach((a) => {
          const color = BUCKET_COLOR_MAP[a.key] || a.color || 'var(--pmc-action)';
          const seg = el('div', 'pmc-alloc-seg');
          seg.style.width = `${clamp(a.weightPct, 0, 100)}%`;
          seg.style.backgroundColor = color;
          allocBar.appendChild(seg);

          const chip = el('span', 'pmc-alloc-chip');
          const dot = el('span', 'pmc-alloc-dot');
          dot.style.backgroundColor = color;
          chip.append(dot, el('span', null, `${a.label} ${roundWeight(a.weightPct)}%`));
          allocChips.appendChild(chip);
        });
      allocWrap.append(allocBar, allocChips);

      // Plain-English Pros/Cons
      const notes = el('div', 'pmc-card-notes');
      if (p.plainEnglish?.bestFor) {
        const l1 = el('div', 'pmc-card-note-line pmc-comparison-detail');
        l1.append(el('strong', null, 'Best for: '), document.createTextNode(p.plainEnglish.bestFor));
        notes.appendChild(l1);
      }
      if (p.plainEnglish?.watchOut) {
        const l2 = el('div', 'pmc-card-note-line');
        l2.append(el('strong', null, 'Watch out: '), document.createTextNode(p.plainEnglish.watchOut));
        notes.appendChild(l2);
      }

      const footer = el('div', isSelected ? 'pmc-card-footer is-active' : 'pmc-card-footer');
      if (isSelected) {
        footer.appendChild(el('span', 'pmc-pill pmc-pill-teal', 'Showing in charts'));
      } else {
        footer.appendChild(el('span', 'pmc-card-inspect-text', 'Show in charts'));
      }

      const planBtn = el('button', 'pmc-card-action-btn', 'View dollar plan');
      planBtn.type = 'button';
      planBtn.dataset.actionPlanId = p.id;
      planBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        openActionPlan(p, { triggerEl: planBtn });
      });
      planBtn.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter' || evt.key === ' ') {
          evt.stopPropagation();
        }
      });
      footer.appendChild(planBtn);

      card.append(head, stats, allocWrap, notes, footer);
      grid.appendChild(card);
    });
  }

  // =====================================================================
  // 6. SCENARIO SUCCESS MATRIX (5 REGIMES x 6 PORTFOLIOS)
  // =====================================================================

  function renderScenarioMatrix() {
    const host = dom.matrixHost;
    if (!host) return;
    clearNode(host);

    const portfolios = Array.isArray(state.data?.portfolios) ? state.data.portfolios : [];
    const regimes =
      Array.isArray(state.data?.regimes) && state.data.regimes.length > 0
        ? state.data.regimes
        : REGIMES.map((r) => ({ id: r.id, label: r.short }));

    if (portfolios.length === 0) return;

    const scroll = el('div', 'pmc-matrix-scroll');
    const table = el('table', 'pmc-matrix-table');
    table.id = 'pmcScenarioMatrix';

    const thead = el('thead');
    const headRow = el('tr');
    headRow.appendChild(el('th', null, 'Portfolio'));

    regimes.forEach((reg) => {
      const isActive = reg.id === state.regimeFocus;
      const th = el('th', isActive ? 'is-active-col' : '');
      const btn = el('button', isActive ? 'pmc-matrix-col-btn is-active' : 'pmc-matrix-col-btn');
      btn.type = 'button';
      btn.dataset.matrixRegime = reg.id;
      btn.textContent = reg.label;
      btn.title = reg.shortDescription || `Switch simulator to ${reg.label}`;
      btn.addEventListener('click', () => {
        state.regimeFocus = reg.id;
        state.activePresetId = null;
        state.seed = null;
        clearOptimizationResult();
        syncControlsToDom();
        runSimulation();
      });
      th.appendChild(btn);
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);

    const tbody = el('tbody');
    portfolios.forEach((p) => {
      const tr = el('tr');
      const nameTd = el('td');
      const nameDiv = el('div', 'pmc-matrix-port-name', p.name);
      const subDiv = el(
        'div',
        'pmc-matrix-port-sub',
        p.isRecommended ? 'Featured mix' : formatRiskLabel(p.riskLevel)
      );
      nameTd.append(nameDiv, subDiv);
      tr.appendChild(nameTd);

      const breakdownMap = new Map();
      (p.scenarioBreakdown || []).forEach((s) => breakdownMap.set(s.regimeId, s));

      regimes.forEach((reg) => {
        const isActive = reg.id === state.regimeFocus;
        const td = el('td', isActive ? 'is-active-col' : '');
        const entry = breakdownMap.get(reg.id);

        if (!entry) {
          td.textContent = '—';
        } else {
          const cellBtn = el('button', 'pmc-matrix-cell-btn');
          cellBtn.type = 'button';
          cellBtn.title = `Switch to ${reg.label} and inspect ${p.name}`;
          const pill = el(
            'span',
            `pmc-rate-pill ${rateToneClass(entry.goalSuccessProbPct)}`,
            fmtPct(entry.goalSuccessProbPct, 0)
          );
          const med = el('span', 'pmc-matrix-median', fmtUsdCompact(entry.medianEndUsd));
          cellBtn.append(pill, med);
          cellBtn.addEventListener('click', () => {
            state.selectedPortfolioId = p.id;
            state.userPinnedPortfolio = true;
            if (state.regimeFocus !== reg.id) {
              state.regimeFocus = reg.id;
              state.activePresetId = null;
              state.seed = null;
              clearOptimizationResult();
              syncControlsToDom();
              runSimulation();
            } else {
              renderPortfolioDrivenViews();
            }
          });
          td.appendChild(cellBtn);
        }

        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });

    table.append(thead, tbody);
    scroll.appendChild(table);
    host.appendChild(scroll);
  }

  // =====================================================================
  // 7. BEST PORTFOLIO BY GOAL
  // =====================================================================

  function renderBestByGoal() {
    const grid = dom.goalsGrid;
    if (!grid) return;
    clearNode(grid);

    const goals = Array.isArray(state.data?.bestScenarioByGoal) ? state.data.bestScenarioByGoal : [];
    dom.goalsSection?.classList.toggle('pmc-hidden', goals.length === 0);
    grid.dataset.count = String(goals.length);

    goals.forEach((g) => {
      const card = el('article', 'pmc-goal-card');

      const top = el('div');
      top.append(
        el('div', 'pmc-goal-label', g.goalLabel || 'Goal'),
        el('h3', 'pmc-goal-port', g.bestPortfolioName || '')
      );

      const stats = el('div', 'pmc-goal-stats');
      const ratePill = el(
        'span',
        `pmc-rate-pill ${rateToneClass(g.winRatePct)}`,
        `${fmtPct(g.winRatePct, 0)} clean win`
      );
      ratePill.title = 'Runs that hit this goal while staying inside its temporary drop comfort limit';
      stats.append(ratePill, el('span', 'pmc-goal-end', fmtUsdCompact(g.medianEndUsd)));

      const summary = el('p', 'pmc-goal-summary', g.summary || '');

      const btn = el('button', 'pmc-goal-btn', 'Inspect This Portfolio');
      btn.type = 'button';
      btn.dataset.goalPortfolioId = String(g.bestPortfolioId || '');
      btn.addEventListener('click', () => {
        if (!g.bestPortfolioId) return;
        state.selectedPortfolioId = g.bestPortfolioId;
        state.userPinnedPortfolio = true;
        renderPortfolioDrivenViews();
        scrollToStudioResult(dom.fanCard);
      });

      card.append(top, stats, summary, btn);
      grid.appendChild(card);
    });
  }

  // =====================================================================
  // 8. 1-CLICK DOLLAR ACTION PLAN DRAWER (PORTFOLIO -> EXECUTION BRIDGE)
  // =====================================================================

  function buildActionPlanDrawerShell() {
    const backdrop = el('div', 'pmc-drawer-backdrop pmc-hidden');
    backdrop.id = 'pmcActionPlanBackdrop';
    backdrop.hidden = true;
    backdrop.setAttribute('aria-hidden', 'true');

    const panel = el('section', 'pmc-drawer-panel');
    panel.id = 'pmcActionPlanPanel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'pmcActionPlanTitle');
    panel.setAttribute('tabindex', '-1');

    const head = el('div', 'pmc-drawer-head');
    const headCopy = el('div', 'pmc-drawer-head-copy');
    const headBadges = el('div', 'pmc-badge-row');
    headBadges.id = 'pmcActionPlanBadges';
    const title = el('h2', 'pmc-drawer-title', 'Dollar Action Plan');
    title.id = 'pmcActionPlanTitle';
    const sub = el('p', 'pmc-drawer-sub analysis-detail', '');
    sub.id = 'pmcActionPlanSub';
    headCopy.append(headBadges, title, sub);

    const closeBtn = el('button', 'pmc-drawer-close-btn');
    closeBtn.type = 'button';
    closeBtn.id = 'pmcActionPlanCloseBtn';
    closeBtn.setAttribute('aria-label', 'Close action plan');
    closeBtn.append(createUiIcon('x', 16), el('span', null, 'Close'));
    closeBtn.addEventListener('click', () => {
      closeActionPlan({ restoreFocus: true });
    });

    head.append(headCopy, closeBtn);

    const body = el('div', 'pmc-drawer-body');
    body.id = 'pmcActionPlanBody';

    const foot = el('div', 'pmc-drawer-foot');

    const copyBtn = el('button', 'pmc-drawer-copy-btn');
    copyBtn.type = 'button';
    copyBtn.id = 'pmcCopyActionPlanBtn';
    const copyBtnLabel = el('span', null, 'Copy Action Plan');
    copyBtn.append(createUiIcon('copy', 16), copyBtnLabel);
    copyBtn.addEventListener('click', () => {
      const targetPort =
        state.data?.portfolios?.find((p) => p.id === state.actionPlanPortfolioId) ||
        getSelectedPortfolio(state.data);
      if (!targetPort) return;
      const summaryText = buildActionPlanCopyText(targetPort);
      copyTextToClipboard(summaryText).then((copied) => {
        clearTimeout(copyActionPlanTimer);
        copyBtn.classList.toggle('is-copied', Boolean(copied));
        copyBtn.classList.toggle('is-copy-failed', !copied);
        copyBtnLabel.textContent = copied ? 'Copied!' : 'Copy Failed';
        copyActionPlanTimer = setTimeout(() => {
          copyBtn.classList.remove('is-copied', 'is-copy-failed');
          copyBtnLabel.textContent = 'Copy Action Plan';
        }, 2400);
      });
    });

    const navRow = el('div', 'pmc-drawer-nav-row');

    const yieldBtn = el('button', 'pmc-drawer-primary-btn', 'Open SOL Yield Desk');
    yieldBtn.type = 'button';
    yieldBtn.id = 'pmcActionSolYieldBtn';
    yieldBtn.setAttribute('data-jump-view', 'sol-yield');
    yieldBtn.setAttribute('data-jump-source', 'portfolio-action-plan');
    yieldBtn.addEventListener('click', () => {
      closeActionPlan({ restoreFocus: false });
      if (typeof window.openApp !== 'function' && typeof window.switchView === 'function') {
        window.switchView('sol-yield');
      }
    });

    const sweepBtn = el('button', 'pmc-drawer-secondary-btn', 'Sweep Assets to Solana');
    sweepBtn.type = 'button';
    sweepBtn.id = 'pmcActionScannerBtn';
    sweepBtn.setAttribute('data-jump-view', 'scanner');
    sweepBtn.setAttribute('data-jump-source', 'portfolio-action-plan');
    sweepBtn.addEventListener('click', () => {
      closeActionPlan({ restoreFocus: false });
      if (typeof window.openApp !== 'function' && typeof window.switchView === 'function') {
        window.switchView('scanner');
      }
    });

    navRow.append(yieldBtn, sweepBtn);
    foot.append(copyBtn, navRow);

    panel.append(head, body, foot);
    backdrop.appendChild(panel);

    backdrop.addEventListener('click', (evt) => {
      if (evt.target === backdrop) {
        closeActionPlan({ restoreFocus: true });
      }
    });

    if (!drawerKeyListenerBound) {
      drawerKeyListenerBound = true;
      document.addEventListener('keydown', (evt) => {
        if (!dom.actionPlanBackdrop || dom.actionPlanBackdrop.classList.contains('pmc-hidden')) return;
        if (evt.key === 'Escape') {
          evt.preventDefault();
          closeActionPlan({ restoreFocus: true });
          return;
        }
        if (evt.key === 'Tab' && dom.actionPlanPanel) {
          const focusables = Array.from(
            dom.actionPlanPanel.querySelectorAll(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          ).filter((node) => node.offsetParent !== null);
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (evt.shiftKey && document.activeElement === first) {
            evt.preventDefault();
            last.focus();
          } else if (!evt.shiftKey && document.activeElement === last) {
            evt.preventDefault();
            first.focus();
          }
        }
      });
    }

    dom.actionPlanBackdrop = backdrop;
    dom.actionPlanPanel = panel;
    dom.actionPlanBadges = headBadges;
    dom.actionPlanTitle = title;
    dom.actionPlanSub = sub;
    dom.actionPlanCloseBtn = closeBtn;
    dom.actionPlanBody = body;
    dom.copyActionPlanBtn = copyBtn;
    dom.copyActionPlanLabel = copyBtnLabel;

    return backdrop;
  }

  function resolvePortfolioAllocations(portfolio) {
    if (Array.isArray(portfolio?.allocations) && portfolio.allocations.length > 0) {
      return portfolio.allocations
        .filter((a) => safeNum(a.weightPct, 0) > 0)
        .map((a) => {
          const meta = SLEEVE_META[a.key] || {};
          return {
            key: a.key,
            label: meta.label || a.label || String(a.key || 'Sleeve'),
            color: meta.color || a.color || BUCKET_COLOR_MAP[a.key] || 'var(--pmc-action)',
            weightPct: roundWeight(a.weightPct),
            actionNote: meta.actionNote || '',
          };
        });
    }
    return CUSTOM_BUCKETS.map((b) => ({
      key: b.key,
      label: SLEEVE_META[b.key].label,
      color: SLEEVE_META[b.key].color,
      weightPct: roundWeight(state.customWeights[b.key]),
      actionNote: SLEEVE_META[b.key].actionNote,
    })).filter((a) => a.weightPct > 0);
  }

  function buildExecutionSteps(portfolio, principalUsd, monthlyUsd, startingSlices) {
    const sleeveSummary = startingSlices
      .map((s) => `${fmtUsd(s.dollars)} (${s.weightPct}%) into ${s.label}`)
      .join(', ');
    const step1 = `Gather your starting ${fmtUsd(principalUsd)} on Solana as USDC or SOL so every slice is ready in one wallet (use Sweep Assets to Solana below if funds are spread across other chains).`;
    const step2 =
      startingSlices.length > 0
        ? `Deploy your mix in order from calmest to highest growth: ${sleeveSummary}.`
        : `Split your ${fmtUsd(principalUsd)} across your chosen Solana yield sleeves.`;
    const step3 =
      monthlyUsd > 0
        ? `Automate or schedule your ${fmtUsd(monthlyUsd)} monthly addition using the exact monthly dollar split above, and rebalance once a quarter if any sleeve drifts more than 10%.`
        : `Review your ${portfolio.name} balances once a quarter and rebalance back to these target percentages if market moves shift your mix by more than 10%.`;
    return [
      { title: 'Prepare your starting funds on Solana', body: step1 },
      { title: 'Fund each sleeve by dollar amount', body: step2 },
      {
        title: monthlyUsd > 0 ? 'Keep monthly additions on track' : 'Review & rebalance quarterly',
        body: step3,
      },
    ];
  }

  function buildActionPlanCopyText(portfolio) {
    const principalUsd = Math.round(safeNum(state.data?.inputs?.principalUsd, state.principalUsd));
    const monthlyUsd = Math.round(safeNum(state.data?.inputs?.monthlyContributionUsd, state.monthlyContributionUsd));
    const horizonLabel = fmtHorizonLabel(state.data?.inputs?.horizonDays ?? state.horizonDays);
    const targetValue = Math.round(safeNum(state.data?.inputs?.targetValueUsd, getEstimatedTargetValue()));
    const allocations = resolvePortfolioAllocations(portfolio);
    const startingSlices = allocateDollarsExact(principalUsd, allocations);
    const monthlySlices = monthlyUsd > 0 ? allocateDollarsExact(monthlyUsd, allocations) : [];
    const monthlyByKey = new Map(monthlySlices.map((s) => [s.key, s.dollars]));
    const steps = buildExecutionSteps(portfolio, principalUsd, monthlyUsd, startingSlices);

    const lines = [
      `Turgalium Dollar Action Plan — ${portfolio.name}`,
      `Starting Capital: ${fmtUsd(principalUsd)}${monthlyUsd > 0 ? ` | Monthly Addition: ${fmtUsd(monthlyUsd)}/mo` : ''} | Horizon: ${horizonLabel} | Goal: ${fmtUsd(targetValue)}`,
      '',
      'Allocation Breakdown:',
    ];
    startingSlices.forEach((s) => {
      const mo = monthlyByKey.get(s.key) || 0;
      const moSuffix = monthlyUsd > 0 ? ` (+${fmtUsd(mo)}/mo)` : '';
      lines.push(`- ${s.label}: ${s.weightPct}% = ${fmtUsd(s.dollars)}${moSuffix}`);
    });
    lines.push('', '3-Step Execution Checklist:');
    steps.forEach((st, idx) => {
      lines.push(`${idx + 1}. ${st.title}: ${st.body}`);
    });
    return lines.join('\n');
  }

  function renderActionPlanContent(portfolio) {
    if (!dom.actionPlanBody || !portfolio) return;
    const principalUsd = Math.round(safeNum(state.data?.inputs?.principalUsd, state.principalUsd));
    const monthlyUsd = Math.round(safeNum(state.data?.inputs?.monthlyContributionUsd, state.monthlyContributionUsd));
    const horizonLabel = fmtHorizonLabel(state.data?.inputs?.horizonDays ?? state.horizonDays);
    const targetValue = Math.round(safeNum(state.data?.inputs?.targetValueUsd, getEstimatedTargetValue()));
    const allocations = resolvePortfolioAllocations(portfolio);
    const startingSlices = allocateDollarsExact(principalUsd, allocations);
    const monthlySlices = monthlyUsd > 0 ? allocateDollarsExact(monthlyUsd, allocations) : [];
    const monthlyByKey = new Map(monthlySlices.map((s) => [s.key, s.dollars]));
    const steps = buildExecutionSteps(portfolio, principalUsd, monthlyUsd, startingSlices);

    clearNode(dom.actionPlanBadges);
    dom.actionPlanBadges.appendChild(el('span', 'pmc-pill pmc-pill-teal analysis-detail', 'Dollar Action Plan'));
    if (portfolio.riskLevel) {
      dom.actionPlanBadges.appendChild(
        el('span', `pmc-pill ${riskPillClass(portfolio.riskLevel)}`, formatRiskLabel(portfolio.riskLevel))
      );
    }
    if (portfolio.isRecommended && state.data?.bestRecommendation?.cleanWinHits !== 0) {
      dom.actionPlanBadges.appendChild(el('span', 'pmc-pill pmc-pill-emerald analysis-detail', 'Top Pick'));
    }

    dom.actionPlanTitle.textContent = portfolio.name || 'Portfolio Action Plan';
    dom.actionPlanSub.textContent =
      monthlyUsd > 0
        ? `Starting with ${fmtUsd(principalUsd)} plus ${fmtUsd(monthlyUsd)}/mo over ${horizonLabel} (Target: ${fmtUsd(targetValue)}).`
        : `Starting with ${fmtUsd(principalUsd)} over ${horizonLabel} (Target: ${fmtUsd(targetValue)}).`;

    clearNode(dom.actionPlanBody);

    // Stacked palette bar
    const allocSection = el('div', 'pmc-drawer-section');
    allocSection.appendChild(el('h3', 'pmc-drawer-section-title', 'How your money is split'));
    const bar = el('div', 'pmc-alloc-bar is-large');
    startingSlices.forEach((s) => {
      const seg = el('div', 'pmc-alloc-seg');
      seg.style.width = `${s.weightPct}%`;
      seg.style.backgroundColor = s.color;
      bar.appendChild(seg);
    });
    allocSection.appendChild(bar);

    const list = el('div', 'pmc-drawer-slice-list');
    startingSlices.forEach((s) => {
      const row = el('div', 'pmc-drawer-slice-row');
      const left = el('div', 'pmc-drawer-slice-left');
      const nameLine = el('div', 'pmc-drawer-slice-name');
      const dot = el('span', 'pmc-alloc-dot');
      dot.style.backgroundColor = s.color;
      const label = el('span', null, s.label);
      label.appendChild(el('span', 'analysis-detail', ` (${s.weightPct}%)`));
      nameLine.append(dot, label);
      left.appendChild(nameLine);
      if (s.actionNote) {
        left.appendChild(el('div', 'pmc-drawer-slice-note', s.actionNote));
      }

      const right = el('div', 'pmc-drawer-slice-amounts');
      right.appendChild(el('span', 'pmc-drawer-slice-usd', fmtUsd(s.dollars)));
      if (monthlyUsd > 0) {
        const moAmt = monthlyByKey.get(s.key) || 0;
        right.appendChild(el('span', 'pmc-drawer-slice-dca', `+ ${fmtUsd(moAmt)}/mo`));
      }

      row.append(left, right);
      list.appendChild(row);
    });

    const totalRow = el('div', 'pmc-drawer-total-row analysis-detail');
    totalRow.append(
      el('span', 'pmc-drawer-total-k', 'Total Starting Capital'),
      el(
        'span',
        'pmc-drawer-total-v',
        monthlyUsd > 0 ? `${fmtUsd(principalUsd)} (+ ${fmtUsd(monthlyUsd)}/mo)` : fmtUsd(principalUsd)
      )
    );
    allocSection.append(list, totalRow);

    // 3 Plain-English Execution Steps
    const stepsSection = el('details', 'pmc-plan-steps');
    stepsSection.open = Boolean(dom.actionPlanBody.closest('.analysis-open'));
    stepsSection.appendChild(el('summary', 'pmc-drawer-section-title', 'Plan checklist'));
    const stepsList = el('ol', 'pmc-drawer-steps');
    steps.forEach((st, idx) => {
      const li = el('li', 'pmc-drawer-step');
      const num = el('span', 'pmc-drawer-step-num', String(idx + 1));
      const copy = el('div', 'pmc-drawer-step-copy');
      copy.append(
        el('div', 'pmc-drawer-step-title', st.title),
        el('p', 'pmc-drawer-step-body', st.body)
      );
      li.append(num, copy);
      stepsList.appendChild(li);
    });
    stepsSection.appendChild(stepsList);

    dom.actionPlanBody.append(allocSection, stepsSection);
  }

  function openActionPlan(portfolioOrId, opts = {}) {
    if (!mounted) mountShell();
    if (!dom.actionPlanBackdrop) return false;

    let portfolio = null;
    if (portfolioOrId && typeof portfolioOrId === 'object') {
      portfolio = portfolioOrId;
    } else if (typeof portfolioOrId === 'string' && state.data?.portfolios) {
      portfolio = state.data.portfolios.find((p) => p.id === portfolioOrId) || null;
    }
    if (!portfolio) {
      portfolio = getSelectedPortfolio(state.data);
    }
    if (!portfolio) return false;

    state.actionPlanPortfolioId = portfolio.id;
    lastFocusedBeforeDrawer = opts?.triggerEl || document.activeElement || null;

    if (dom.copyActionPlanBtn && dom.copyActionPlanLabel) {
      clearTimeout(copyActionPlanTimer);
      dom.copyActionPlanBtn.classList.remove('is-copied');
      dom.copyActionPlanLabel.textContent = 'Copy Action Plan';
    }

    renderActionPlanContent(portfolio);

    dom.actionPlanBackdrop.hidden = false;
    dom.actionPlanBackdrop.setAttribute('aria-hidden', 'false');
    dom.actionPlanBackdrop.classList.remove('pmc-hidden');
    requestAnimationFrame(() => {
      dom.actionPlanCloseBtn?.focus();
    });
    return true;
  }

  function closeActionPlan(opts = {}) {
    if (!dom.actionPlanBackdrop) return;
    dom.actionPlanBackdrop.classList.add('pmc-hidden');
    dom.actionPlanBackdrop.hidden = true;
    dom.actionPlanBackdrop.setAttribute('aria-hidden', 'true');
    state.actionPlanPortfolioId = null;

    const shouldRestore = opts?.restoreFocus !== false;
    if (shouldRestore && lastFocusedBeforeDrawer && typeof lastFocusedBeforeDrawer.focus === 'function') {
      if (document.contains(lastFocusedBeforeDrawer)) {
        lastFocusedBeforeDrawer.focus();
      }
    }
    lastFocusedBeforeDrawer = null;
  }

  // =====================================================================
  // RESIZE OBSERVER FOR NATIVE-PIXEL SVG RENDERING
  // =====================================================================

  function setupResizeObserver() {
    if (typeof ResizeObserver === 'undefined' || !dom.fanSvgStage) return;
    if (resizeObserver) resizeObserver.disconnect();

    let lastWidth = 0;
    resizeObserver = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      if (w < 120 || Math.abs(w - lastWidth) < 8) return;
      lastWidth = w;
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        if (!state.data) return;
        const selected = getSelectedPortfolio(state.data);
        if (selected) {
          renderFanChart(selected);
          renderHistogram(selected);
        }
      });
    });
    resizeObserver.observe(dom.fanSvgStage);

    if (controlsResizeObserver) controlsResizeObserver.disconnect();
    if (dom.controlsPanel) {
      controlsResizeObserver = new ResizeObserver(() => {
        syncControlsScrollCue();
      });
      controlsResizeObserver.observe(dom.controlsPanel);
      requestAnimationFrame(syncControlsScrollCue);
    }
  }

  // =====================================================================
  // TAB SWITCHING & NAVIGATION INTEGRATION (ZERO CONFLICT WITH app.js)
  // =====================================================================

  function activatePortfolioPaneFallback() {
    const appShell = document.getElementById('appShell');
    const siteShell = document.getElementById('siteShell');
    if (appShell && appShell.classList.contains('hidden')) {
      siteShell?.classList.add('hidden');
      appShell.classList.remove('hidden');
    }

    const pane = document.getElementById('view-portfolio');
    if (!pane) return;

    if (!pane.classList.contains('active')) {
      document.querySelectorAll('.app-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.view === 'portfolio');
      });
      document.querySelectorAll('.view-pane').forEach((p) => {
        p.classList.toggle('active', p.id === 'view-portfolio');
      });
    }
  }

  function parseWeightsQueryParam(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const parts = raw.split(',').map((s) => Number(s.trim()));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    const sum = parts.reduce((acc, n) => acc + n, 0);
    if (sum <= 0) return null;
    return allocateWeights({
      stable_yield: parts[0],
      sol_staking: parts[1],
      jlp_fees: parts[2],
      sol_loop: parts[3],
    });
  }

  function consumeBootPortfolioOpts() {
    let merged = {};
    if (
      typeof window !== 'undefined' &&
      window.__turgaliumPendingPortfolioOpts &&
      typeof window.__turgaliumPendingPortfolioOpts === 'object'
    ) {
      merged = { ...window.__turgaliumPendingPortfolioOpts };
      delete window.__turgaliumPendingPortfolioOpts;
    }
    if (!bootUrlPrincipalConsumed && typeof window !== 'undefined') {
      bootUrlPrincipalConsumed = true;
      try {
        const params = new URLSearchParams(window.location.search || '');

        const parseNumParam = (names) => {
          for (const key of names) {
            const raw = params.get(key);
            if (raw !== null && raw.trim() !== '') {
              const parsed = Number(raw);
              if (Number.isFinite(parsed)) return parsed;
            }
          }
          return null;
        };

        const principalNum = parseNumParam(['principal', 'principalUsd']);
        if (
          principalNum !== null &&
          principalNum > 0 &&
          merged.principalUsd === undefined &&
          merged.principal === undefined
        ) {
          merged.principalUsd = Math.round(clamp(principalNum, 1000, 500000));
        }

        const monthlyNum = parseNumParam(['monthly', 'monthlyContributionUsd']);
        if (monthlyNum !== null && monthlyNum >= 0 && merged.monthlyContributionUsd === undefined) {
          merged.monthlyContributionUsd = Math.round(clamp(monthlyNum, 0, MAX_MONTHLY_ADDITION));
        }

        const horizonNum = parseNumParam(['horizon', 'horizonDays']);
        if (horizonNum !== null && horizonNum > 0 && merged.horizonDays === undefined) {
          merged.horizonDays = Math.round(clamp(horizonNum, 30, 1825));
        }

        const targetNum = parseNumParam(['target', 'targetReturnPct']);
        if (targetNum !== null && targetNum > 0 && merged.targetReturnPct === undefined) {
          merged.targetReturnPct = Math.round(clamp(targetNum, 5, 150));
        }

        const dropNum = parseNumParam(['drop', 'maxDrawdownTolerancePct']);
        if (dropNum !== null && dropNum > 0 && merged.maxDrawdownTolerancePct === undefined) {
          merged.maxDrawdownTolerancePct = Math.round(clamp(dropNum, 5, 40));
        }

        const rawRegime = (params.get('regime') ?? params.get('regimeFocus') ?? '').trim().toLowerCase();
        if (rawRegime && REGIMES.some((r) => r.id === rawRegime) && merged.regimeFocus === undefined) {
          merged.regimeFocus = rawRegime;
        }

        const rawWeights = params.get('weights');
        const parsedWeights = parseWeightsQueryParam(rawWeights);
        if (parsedWeights && merged.customWeights === undefined) {
          merged.customWeights = parsedWeights;
        }

        const pathsNum = parseNumParam(['paths']);
        if (pathsNum !== null && pathsNum >= 200 && merged.paths === undefined) {
          merged.paths = Math.round(clamp(pathsNum, 200, 5000));
        }

        const profile = (params.get('riskProfile') ?? '').trim().toLowerCase();
        if (VALID_RISK_PROFILES.has(profile) && merged.riskProfile === undefined) {
          merged.riskProfile = profile;
        }
        const seed = parseNumParam(['seed']);
        if (Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff && merged.seed === undefined) {
          merged.seed = seed;
        }

        const rawLive = (params.get('live') ?? params.get('useLiveRates') ?? '').trim().toLowerCase();
        if ((rawLive === '1' || rawLive === 'true') && merged.useLiveRates === undefined) {
          merged.useLiveRates = true;
        }

        const rawPort = (params.get('portfolio') ?? params.get('portfolioId') ?? '').trim().toLowerCase();
        if (rawPort && VALID_PORTFOLIO_IDS.has(rawPort) && merged.portfolioId === undefined) {
          merged.portfolioId = rawPort;
        }

        const rawPreset = (params.get('preset') ?? params.get('presetId') ?? '').trim().toLowerCase();
        if (rawPreset && PRESETS.some((p) => p.id === rawPreset) && merged.presetId === undefined) {
          merged.presetId = rawPreset;
        }
      } catch {
        // Ignore malformed query string
      }
    }
    return merged;
  }

  function applyPrincipalOpt(rawPrincipal) {
    if (rawPrincipal === null || rawPrincipal === undefined) return false;
    const str = String(rawPrincipal).trim();
    if (str === '') return false;
    const incomingPrincipal = Number(str);
    if (!Number.isFinite(incomingPrincipal) || incomingPrincipal <= 0) return false;
    const clamped = Math.round(clamp(incomingPrincipal, 1000, 500000));
    if (clamped !== state.principalUsd) {
      state.principalUsd = clamped;
      state.activePresetId = null;
      state.seed = null;
      return true;
    }
    return false;
  }

  function applyHydratedOpts(opts) {
    if (!opts || typeof opts !== 'object') return false;
    let changed = false;
    let planTouched = false;

    const rawPrincipal =
      opts.principalUsd !== null && opts.principalUsd !== undefined && String(opts.principalUsd).trim() !== ''
        ? opts.principalUsd
        : opts.principal !== null && opts.principal !== undefined && String(opts.principal).trim() !== ''
        ? opts.principal
        : null;
    if (applyPrincipalOpt(rawPrincipal)) {
      changed = true;
      planTouched = true;
    }

    if (opts.monthlyContributionUsd !== undefined && Number.isFinite(Number(opts.monthlyContributionUsd))) {
      const next = Math.round(clamp(opts.monthlyContributionUsd, 0, MAX_MONTHLY_ADDITION));
      if (next !== state.monthlyContributionUsd) {
        state.monthlyContributionUsd = next;
        changed = true;
        planTouched = true;
      }
    }

    if (opts.horizonDays !== undefined && Number.isFinite(Number(opts.horizonDays))) {
      const next = Math.round(clamp(opts.horizonDays, 30, 1825));
      if (next !== state.horizonDays) {
        state.horizonDays = next;
        changed = true;
        planTouched = true;
      }
    }

    if (opts.targetReturnPct !== undefined && Number.isFinite(Number(opts.targetReturnPct))) {
      const next = Math.round(clamp(opts.targetReturnPct, 5, 150));
      if (next !== state.targetReturnPct) {
        state.targetReturnPct = next;
        changed = true;
        planTouched = true;
      }
    }

    if (opts.maxDrawdownTolerancePct !== undefined && Number.isFinite(Number(opts.maxDrawdownTolerancePct))) {
      const next = Math.round(clamp(opts.maxDrawdownTolerancePct, 5, 40));
      if (next !== state.maxDrawdownTolerancePct) {
        state.maxDrawdownTolerancePct = next;
        changed = true;
        planTouched = true;
      }
    }

    if (opts.regimeFocus && REGIMES.some((r) => r.id === opts.regimeFocus)) {
      if (opts.regimeFocus !== state.regimeFocus) {
        state.regimeFocus = opts.regimeFocus;
        changed = true;
        planTouched = true;
      }
    }

    if (opts.paths !== undefined && Number.isFinite(Number(opts.paths))) {
      const next = Math.round(clamp(opts.paths, 200, 5000));
      if (next !== state.paths) {
        state.paths = next;
        changed = true;
      }
    }

    if (typeof opts.useLiveRates === 'boolean' && opts.useLiveRates !== state.useLiveRates) {
      state.useLiveRates = opts.useLiveRates;
      changed = true;
    }

    if (opts.customWeights && typeof opts.customWeights === 'object') {
      const validCustom = parseValidWalletWeights(opts.customWeights);
      if (validCustom) {
        const differedFromCurrent = !weightsEqual(validCustom, state.customWeights);
        state.customWeights = validCustom;
        if (differedFromCurrent) {
          changed = true;
        }
        if (!opts.portfolioId && !opts.riskProfile && !weightsEqual(validCustom, DEFAULT_STATE.customWeights)) {
          if (state.selectedPortfolioId !== 'custom' || !state.userPinnedPortfolio || state.riskProfile !== 'custom') {
            changed = true;
            planTouched = true;
          }
          state.selectedPortfolioId = 'custom';
          state.userPinnedPortfolio = true;
          state.riskProfile = 'custom';
        }
      }
    }

    if (opts.portfolioId && VALID_PORTFOLIO_IDS.has(String(opts.portfolioId))) {
      const pid = String(opts.portfolioId);
      if (state.selectedPortfolioId !== pid || !state.userPinnedPortfolio) {
        state.selectedPortfolioId = pid;
        state.userPinnedPortfolio = true;
        changed = true;
      }
    }

    const profile = opts.riskProfile ?? (opts.portfolioId === 'custom' ? 'custom' : null);
    if (VALID_RISK_PROFILES.has(profile) && profile !== state.riskProfile) {
      state.riskProfile = profile;
      planTouched = true;
      changed = true;
    }

    if (opts.walletWeights === null) {
      if (state.walletWeights !== null) {
        state.walletWeights = null;
        state.walletBenchmarkDismissed = false;
        changed = true;
      }
    } else if (opts.walletWeights !== undefined) {
      const validWallet = parseValidWalletWeights(opts.walletWeights);
      if (validWallet) {
        if (!weightsEqual(validWallet, state.walletWeights) || state.walletBenchmarkDismissed) {
          state.walletWeights = validWallet;
          state.walletBenchmarkDismissed = false;
          changed = true;
        }
      }
    }

    if (planTouched) {
      state.activePresetId = null;
      state.seed = null;
    }
    if (Number.isInteger(opts.seed) && opts.seed >= 0 && opts.seed <= 0xffffffff && opts.seed !== state.seed) {
      state.seed = opts.seed;
      changed = true;
    }
    return changed;
  }

  function open(opts = {}) {
    if (isOpeningView) return;
    isOpeningView = true;

    try {
      const bootOpts = consumeBootPortfolioOpts();
      const hasOptsObj = Boolean(opts && typeof opts === 'object');
      const mergedOpts = {
        ...bootOpts,
        ...(hasOptsObj ? opts : {}),
      };
      const incomingPresetId = mergedOpts.presetId || null;

      const pane = document.getElementById('view-portfolio');
      const appShell = document.getElementById('appShell');
      const needsAppOpen = Boolean(appShell && appShell.classList.contains('hidden'));
      const needsTabSwitch = Boolean(pane && !pane.classList.contains('active'));

      if (needsAppOpen && typeof window.openApp === 'function') {
        window.openApp('portfolio');
      } else if (needsTabSwitch && typeof window.switchView === 'function') {
        window.switchView('portfolio');
      }

      // Defensive fallback if app.js does not yet activate #view-portfolio
      activatePortfolioPaneFallback();

      const ok = mountShell();
      if (!ok) return;

      const changed = applyHydratedOpts(mergedOpts);
      if (incomingPresetId) {
        applyPreset(incomingPresetId);
        return;
      }

      if (changed) {
        syncControlsToDom();
        syncCustomMixToDom();
        syncLiveRatesUI();
      }

      if ((!state.hasLoadedOnce && !state.isLoading) || changed || (hasOptsObj && opts.force)) {
        runSimulation();
      } else if (state.hasLoadedOnce && !state.isLoading) {
        // Re-measure SVGs cleanly after pane transitions from display:none to display:block
        cancelAnimationFrame(openResizeRaf);
        openResizeRaf = requestAnimationFrame(() => {
          syncControlsScrollCue();
          const selected = getSelectedPortfolio(state.data);
          if (selected) {
            renderFanChart(selected);
            renderHistogram(selected);
          }
        });
      }
    } finally {
      isOpeningView = false;
    }
  }

  function refresh() {
    if (!mounted) mountShell();
    return runSimulation();
  }

  function bindGlobalNavigation() {
    const bootOpts = consumeBootPortfolioOpts();
    const bootChanged = applyHydratedOpts(bootOpts);

    // Handle clicks on portfolio tab, jump CTAs, and site links cleanly
    document.addEventListener('click', (evt) => {
      const target = evt.target?.closest?.(
        '[data-view="portfolio"], [data-jump-view="portfolio"], [data-open-app="portfolio"]'
      );
      if (!target) return;

      // Defer one microtask so app.js's own click handler runs first if registered
      queueMicrotask(() => {
        const paneEl = document.getElementById('view-portfolio');
        if (!paneEl || !paneEl.classList.contains('active') || (!state.hasLoadedOnce && !state.isLoading)) {
          open();
        }
      });
    });

    // Listen for custom open events from app.js if dispatched
    window.addEventListener('turgalium:open-portfolio', (evt) => {
      open(evt?.detail || {});
    });

    // Observe #view-portfolio becoming active (e.g., via URL ?view=portfolio, #portfolio, or switchView)
    const pane = document.getElementById('view-portfolio');
    if (pane && typeof MutationObserver !== 'undefined') {
      let wasActive = pane.classList.contains('active');
      const observer = new MutationObserver(() => {
        const isActive = pane.classList.contains('active');
        if (isActive && !wasActive) {
          wasActive = true;
          open();
        } else if (!isActive) {
          wasActive = false;
          closeActionPlan({ restoreFocus: false });
        }
      });
      observer.observe(pane, { attributes: true, attributeFilter: ['class'] });

      if (wasActive) {
        open(bootOpts);
      }
    }

    // Mount lightweight shell on idle so DOM controls exist cleanly if inspected
    if (document.getElementById('portfolioMonteCarloRoot')) {
      mountShell();
      if (bootChanged) {
        syncControlsToDom();
        syncCustomMixToDom();
        syncLiveRatesUI();
      }
    }
  }

  // Expose public studio API
  window.TurgaliumPortfolioStudio = {
    open,
    refresh,
    runSimulation,
    applyPreset,
    optimizeMix: runOptimizeMix,
    openActionPlan,
    closeActionPlan,
    buildShareUrl,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindGlobalNavigation, { once: true });
  } else {
    bindGlobalNavigation();
  }
})();
