/**
 * Turgalium Interactive Portfolio Monte Carlo Studio
 *
 * Mounts inside #portfolioMonteCarloRoot inside #view-portfolio.
 * Consumes POST /api/solana/portfolio-monte-carlo.
 * Exposes window.TurgaliumPortfolioStudio = { open, refresh, runSimulation, applyPreset }.
 *
 * Security: All dynamic strings are rendered strictly via textContent / createElement /
 * createElementNS — zero innerHTML interpolation with API data.
 */
(() => {
  'use strict';

  const API_ENDPOINT = '/api/solana/portfolio-monte-carlo';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const PRESETS = [
    {
      id: 'protect_cash',
      title: 'Protect Cash',
      desc: '$25k over 1 year, +10% goal',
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
      title: 'Balanced Growth',
      desc: '$25k over 1 year, +25% goal',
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
      title: 'Build Wealth',
      desc: '$50k over 3 years, +60% goal',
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
      title: 'Stress Test Crash',
      desc: '$25k in a flash crash, +10% goal',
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
    { id: 'all_weather', label: 'All-Weather Blend', short: 'All-Weather', color: '#0369a1', wide: true },
    { id: 'bull', label: 'Bull Market', short: 'Bull Market', color: '#059669' },
    { id: 'sideways', label: 'Calm Sideways', short: 'Calm Sideways', color: '#64748b' },
    { id: 'bear', label: 'Bear Market', short: 'Bear Market', color: '#b45309' },
    { id: 'stress', label: 'Flash Crash Stress', short: 'Flash Crash', color: '#dc2626', stress: true },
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
      color: '#0F9D8A',
    },
    {
      key: 'sol_staking',
      label: 'SOL Staking (LSTs)',
      desc: 'Liquid-staked SOL earning native staking rewards with upside',
      color: '#6366F1',
    },
    {
      key: 'jlp_fees',
      label: 'JLP Fee Harvester',
      desc: 'Perpetual exchange liquidity pool collecting live trader fees',
      color: '#2563EB',
    },
    {
      key: 'sol_loop',
      label: 'SOL/JLP Growth Loops',
      desc: 'Capped-leverage yield loops for stronger upside and sharper swings',
      color: '#D97706',
    },
  ];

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

  const BUCKET_COLOR_MAP = {
    stable_yield: '#0F9D8A',
    sol_staking: '#6366F1',
    jlp_fees: '#2563EB',
    sol_loop: '#D97706',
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
    hasLoadedOnce: false,
    errorMessage: null,
    appliedLeverUndo: null,
    mathDetailsOpen: false,
    hoveredFanIndex: null,
    hoveredHistIndex: null,
  };

  let mounted = false;
  let isOpeningView = false;
  let bootUrlPrincipalConsumed = false;
  let debounceTimer = null;
  let activeAbortController = null;
  let inFlightPayloadKey = null;
  let inFlightPromise = null;
  let requestSeq = 0;
  let resizeObserver = null;
  let controlsResizeObserver = null;
  let resizeRaf = 0;
  let openResizeRaf = 0;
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

  function normalizeWeightsInteger(rawWeights) {
    const keys = CUSTOM_BUCKETS.map((b) => b.key);
    const cleaned = keys.map((k) => Math.max(0, safeNum(rawWeights?.[k], 0)));
    const total = cleaned.reduce((acc, v) => acc + v, 0);
    if (total <= 0) {
      return { stable_yield: 25, sol_staking: 25, jlp_fees: 25, sol_loop: 25 };
    }
    const exact = cleaned.map((v) => (v / total) * 100);
    const floors = exact.map((v) => Math.floor(v));
    let remainder = 100 - floors.reduce((acc, v) => acc + v, 0);
    const order = exact
      .map((v, idx) => ({ idx, frac: v - floors[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < remainder; i++) {
      floors[order[i % order.length].idx] += 1;
    }
    const out = {};
    keys.forEach((k, idx) => {
      out[k] = floors[idx];
    });
    return out;
  }

  function rebalanceCustomWeights(current, changedKey, nextRawVal) {
    const keys = CUSTOM_BUCKETS.map((b) => b.key);
    const nextVal = Math.round(clamp(nextRawVal, 0, 100));
    const remaining = 100 - nextVal;
    const otherKeys = keys.filter((k) => k !== changedKey);
    const otherSum = otherKeys.reduce((acc, k) => acc + Math.max(0, safeNum(current[k], 0)), 0);

    const exact = otherKeys.map((k) =>
      otherSum > 0 ? (Math.max(0, safeNum(current[k], 0)) / otherSum) * remaining : remaining / otherKeys.length
    );
    const floors = exact.map((v) => Math.floor(v));
    let leftover = remaining - floors.reduce((acc, v) => acc + v, 0);
    const order = exact
      .map((v, idx) => ({ idx, frac: v - floors[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < leftover; i++) {
      floors[order[i % order.length].idx] += 1;
    }

    const result = { ...current, [changedKey]: nextVal };
    otherKeys.forEach((k, idx) => {
      result[k] = floors[idx];
    });
    return result;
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
    state.activePresetId = snap.activePresetId;
    state.customWeights = { ...snap.customWeights };
    state.selectedPortfolioId = snap.selectedPortfolioId;
    state.userPinnedPortfolio = snap.userPinnedPortfolio;
    state.seed = null;
  }

  function createCheckSvg() {
    const svg = svgEl('svg', {
      width: 14,
      height: 14,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2.8,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(svgEl('polyline', { points: '20 6 9 17 4 12' }));
    return svg;
  }

  function createRefreshSvg() {
    const svg = svgEl('svg', {
      width: 18,
      height: 18,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2.2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(svgEl('path', { d: 'M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' }));
    svg.appendChild(svgEl('path', { d: 'M3 3v5h5' }));
    svg.appendChild(svgEl('path', { d: 'M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16' }));
    svg.appendChild(svgEl('path', { d: 'M16 16h5v5' }));
    return svg;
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
    const subtitle = el(
      'p',
      'pmc-subtitle',
      'Simulate thousands of Solana market paths to see your real goal odds before committing capital.'
    );
    titleBlock.append(h1, subtitle);

    const statusPill = el('div', 'pmc-status-pill');
    statusPill.id = 'pmcStatusPill';
    statusPill.setAttribute('role', 'status');
    statusPill.setAttribute('aria-live', 'polite');
    const statusDot = el('span', 'pmc-status-dot');
    const statusText = el('span', null, 'Ready to simulate');
    statusPill.append(statusDot, statusText);

    headerTop.append(titleBlock, statusPill);

    const presetsWrap = el('div', 'pmc-presets-wrap');
    const presetGrid = el('div', 'pmc-preset-grid');
    presetGrid.setAttribute('role', 'group');
    presetGrid.setAttribute('aria-label', 'Quick portfolio goal presets');

    const presetButtons = {};
    PRESETS.forEach((preset) => {
      const btn = el('button', 'pmc-preset-btn');
      btn.type = 'button';
      btn.dataset.preset = preset.id;
      const t = el('span', 'pmc-preset-title', preset.title);
      const d = el('span', 'pmc-preset-desc', preset.desc);
      btn.append(t, d);
      btn.addEventListener('click', () => {
        applyPreset(preset.id);
      });
      presetButtons[preset.id] = btn;
      presetGrid.appendChild(btn);
    });

    presetsWrap.append(presetGrid);
    header.append(headerTop, presetsWrap);

    // 2. APPLIED LEVER BANNER + ERROR BANNER
    const appliedBanner = el('div', 'pmc-applied-banner hidden');
    appliedBanner.id = 'pmcAppliedBanner';
    appliedBanner.setAttribute('role', 'status');
    const appliedText = el('span', 'pmc-applied-text');
    const undoBtn = el('button', 'pmc-undo-btn', 'Undo Change');
    undoBtn.type = 'button';
    undoBtn.addEventListener('click', () => {
      if (!state.appliedLeverUndo) return;
      restoreSnapshot(state.appliedLeverUndo.prevSnapshot);
      state.appliedLeverUndo = null;
      syncControlsToDom();
      syncCustomMixToDom();
      syncAppliedBanner();
      runSimulation();
    });
    appliedBanner.append(appliedText, undoBtn);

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

    const heroHost = el('div');
    heroHost.id = 'pmcHeroHost';

    const fanCard = buildFanChartShell();
    const histCard = buildHistogramShell();

    stage.append(loadingCard, heroHost, fanCard, histCard);
    workspace.append(controlsPanel, stage);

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
    const portfoliosHeadCopy = el('div');
    portfoliosHeadCopy.append(
      el('h2', 'pmc-section-title', 'Compare All 6 Portfolios'),
      el(
        'p',
        'pmc-section-sub',
        'Select any portfolio to load its projected range and outcome distribution in the charts above.'
      )
    );
    portfoliosHead.appendChild(portfoliosHeadCopy);
    const portfolioGrid = el('div', 'pmc-portfolio-grid');
    portfolioGrid.id = 'pmcPortfolioGrid';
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

    studio.append(
      header,
      appliedBanner,
      errorBanner,
      workspace,
      leversSection,
      portfoliosSection,
      matrixSection,
      goalsSection
    );

    root.appendChild(studio);

    dom.root = root;
    dom.studio = studio;
    dom.statusPill = statusPill;
    dom.statusText = statusText;
    dom.presetButtons = presetButtons;
    dom.appliedBanner = appliedBanner;
    dom.appliedText = appliedText;
    dom.errorBanner = errorBanner;
    dom.errorDetail = errorDetail;
    dom.stage = stage;
    dom.loadingCard = loadingCard;
    dom.loadingTitle = loadingTitle;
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
    panel.setAttribute('aria-label', 'Simulation controls');

    const head = el('div', 'pmc-controls-head');
    head.appendChild(el('h2', 'pmc-panel-title', 'Your Plan'));
    const resetBtn = el('button', 'pmc-reset-link', 'Reset Defaults');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      state.customWeights = { ...DEFAULT_STATE.customWeights };
      state.paths = DEFAULT_STATE.paths;
      state.riskProfile = DEFAULT_STATE.riskProfile;
      state.selectedPortfolioId = null;
      state.userPinnedPortfolio = false;
      state.seed = null;
      state.appliedLeverUndo = null;
      applyPreset('balanced_growth');
    });
    head.appendChild(resetBtn);
    panel.appendChild(head);

    // Starting Portfolio
    const principalCtrl = buildNumberSliderControl({
      idPrefix: 'pmcPrincipal',
      label: 'Starting Portfolio',
      prefix: '$',
      min: 1000,
      max: 500000,
      step: 1000,
      getValue: () => state.principalUsd,
      onChange: (val) => {
        state.principalUsd = Math.round(val);
        state.activePresetId = null;
        state.seed = null;
        syncHintsAndPresets();
        scheduleSimulation();
      },
    });
    panel.appendChild(principalCtrl.group);

    // Monthly Addition / DCA
    const monthlyCtrl = buildNumberSliderControl({
      idPrefix: 'pmcMonthly',
      label: 'Monthly Addition',
      prefix: '$',
      min: 0,
      max: 10000,
      step: 50,
      getValue: () => state.monthlyContributionUsd,
      onChange: (val) => {
        state.monthlyContributionUsd = Math.round(val);
        state.activePresetId = null;
        state.seed = null;
        syncHintsAndPresets();
        scheduleSimulation();
      },
    });
    panel.appendChild(monthlyCtrl.group);

    // Time Horizon Segmented Control
    const horizonGroup = el('div', 'pmc-control-group');
    horizonGroup.appendChild(el('span', 'pmc-label', 'Time Horizon'));
    const horizonSeg = el('div', 'pmc-segmented');
    horizonSeg.setAttribute('role', 'group');
    horizonSeg.setAttribute('aria-label', 'Time horizon');
    const horizonButtons = {};
    HORIZONS.forEach((h) => {
      const btn = el('button', 'pmc-seg-btn', h.label);
      btn.type = 'button';
      btn.dataset.horizon = String(h.days);
      btn.title = h.full;
      btn.addEventListener('click', () => {
        state.horizonDays = h.days;
        state.activePresetId = null;
        state.seed = null;
        syncControlsToDom();
        scheduleSimulation(80);
      });
      horizonButtons[h.days] = btn;
      horizonSeg.appendChild(btn);
    });
    const horizonHint = el('div', 'pmc-control-hint');
    horizonGroup.append(horizonSeg, horizonHint);
    panel.appendChild(horizonGroup);

    // Target Return Goal
    const targetCtrl = buildNumberSliderControl({
      idPrefix: 'pmcTarget',
      label: 'Target Return Goal',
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
        syncHintsAndPresets();
        scheduleSimulation();
      },
    });
    panel.appendChild(drawdownCtrl.group);

    panel.appendChild(el('div', 'pmc-divider'));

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
        syncControlsToDom();
        runSimulation();
      });
      regimeButtons[r.id] = btn;
      regimeGrid.appendChild(btn);
    });
    regimeGroup.appendChild(regimeGrid);
    panel.appendChild(regimeGroup);

    panel.appendChild(el('div', 'pmc-divider'));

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
    rerunBtn.append(createRefreshSvg(), el('span', null, 'Re-Run Monte Carlo'));
    rerunBtn.addEventListener('click', () => {
      state.seed = Math.floor(Math.random() * 899999) + 100000;
      runSimulation();
    });
    panel.appendChild(rerunBtn);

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
      { type: 'line', color: '#0369a1', label: 'Typical path (median)' },
      { type: 'swatch', color: 'rgba(3, 105, 161, 0.25)', label: 'Middle half (25% to 75%)' },
      { type: 'swatch', color: 'rgba(3, 105, 161, 0.12)', label: 'Wide range (10% to 90%)' },
      { type: 'dash', color: '#059669', label: 'Your goal' },
      { type: 'dash', color: '#71717a', label: 'Total put in' },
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
        s.style.border = '1px solid rgba(3, 105, 161, 0.35)';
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
      { color: '#059669', label: 'Hit your goal' },
      { color: '#0284c7', label: 'Profitable (above money put in)' },
      { color: '#dc2626', label: 'Below total money put in' },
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
        state.customWeights = normalizeWeightsInteger(tpl.weights);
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
      slider.step = '1';
      slider.setAttribute('aria-label', `${b.label} percentage`);
      slider.addEventListener('input', () => {
        state.customWeights = rebalanceCustomWeights(state.customWeights, b.key, slider.value);
        syncCustomMixToDom();
        if (state.selectedPortfolioId === 'custom') {
          scheduleSimulation(180);
        }
      });

      item.append(top, desc, slider);
      slidersGrid.appendChild(item);
      customControls[b.key] = { slider, pctOut };
    });

    // Footer with Total + Simulate CTA
    const actions = el('div', 'pmc-custom-actions');
    const totalLabel = el('span', 'pmc-custom-total', 'Total allocation: 100%');
    const simBtn = el('button', 'pmc-primary-cta', 'Simulate My Mix');
    simBtn.type = 'button';
    simBtn.id = 'pmcSimulateCustomBtn';
    simBtn.addEventListener('click', () => {
      state.selectedPortfolioId = 'custom';
      state.userPinnedPortfolio = true;
      state.riskProfile = 'custom';
      state.activePresetId = null;
      runSimulation().then(() => {
        dom.fanCard?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });
    actions.append(totalLabel, simBtn);

    wrap.append(head, allocBar, slidersGrid, actions);

    dom.customSegs = segs;
    dom.customControls = customControls;
    dom.customTotalLabel = totalLabel;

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

  function syncCustomMixToDom() {
    if (!dom.customControls) return;
    let sum = 0;
    CUSTOM_BUCKETS.forEach((b) => {
      const val = Math.round(clamp(state.customWeights[b.key], 0, 100));
      sum += val;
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
      dom.customTotalLabel.textContent = `Total allocation: ${sum}%`;
    }
  }

  function syncAppliedBanner() {
    if (!dom.appliedBanner) return;
    if (!state.appliedLeverUndo) {
      dom.appliedBanner.classList.add('hidden');
      return;
    }
    dom.appliedText.textContent = `Applied improvement: ${state.appliedLeverUndo.title}`;
    dom.appliedBanner.classList.remove('hidden');
  }

  function syncStatusUI() {
    if (!dom.statusPill) return;

    dom.statusPill.classList.toggle('is-loading', state.isLoading);
    dom.statusPill.classList.toggle('is-error', Boolean(state.errorMessage && !state.isLoading));

    if (dom.rerunBtn) {
      dom.rerunBtn.disabled = state.isLoading;
    }

    if (dom.stage) {
      dom.stage.classList.toggle('is-updating', state.isLoading && state.hasLoadedOnce);
    }

    if (dom.loadingCard) {
      dom.loadingCard.classList.toggle('pmc-hidden', state.hasLoadedOnce || Boolean(state.errorMessage));
    }

    if (state.isLoading) {
      dom.statusText.textContent = `Simulating ${state.paths.toLocaleString()} paths...`;
      if (dom.loadingTitle) {
        dom.loadingTitle.textContent = `Simulating ${state.paths.toLocaleString()} Solana market paths`;
      }
    } else if (state.errorMessage) {
      dom.statusText.textContent = 'Simulation unavailable';
    } else if (state.data) {
      const runs = safeNum(state.data.pathsPerPortfolio, state.paths).toLocaleString();
      const ms = Math.max(1, Math.round(safeNum(state.data.computeMs, 0)));
      dom.statusText.textContent = `${runs} paths simulated in ${ms} ms`;
    }

    if (dom.errorBanner) {
      if (state.errorMessage) {
        dom.errorDetail.textContent = state.errorMessage;
        dom.errorBanner.classList.remove('hidden');
      } else {
        dom.errorBanner.classList.add('hidden');
      }
    }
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
    return payload;
  }

  async function runSimulation(optionalPatch) {
    if (!mounted) {
      mountShell();
    }
    if (optionalPatch && typeof optionalPatch === 'object') {
      applyInputPatch(optionalPatch);
      syncControlsToDom();
      syncCustomMixToDom();
    }

    clearTimeout(debounceTimer);
    const bodyStr = JSON.stringify(buildRequestPayload());

    if (state.isLoading && activeAbortController && inFlightPayloadKey === bodyStr && inFlightPromise) {
      return inFlightPromise;
    }

    if (activeAbortController) {
      activeAbortController.abort();
    }
    const controller = new AbortController();
    activeAbortController = controller;
    inFlightPayloadKey = bodyStr;
    const mySeq = ++requestSeq;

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

        const hasValidSchema =
          payload &&
          payload.ok === true &&
          Array.isArray(payload.portfolios) &&
          payload.portfolios.length > 0 &&
          payload.bestRecommendation &&
          typeof payload.bestRecommendation === 'object' &&
          payload.inputs &&
          typeof payload.inputs === 'object';

        if (!response.ok || !hasValidSchema) {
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

  function applyInputPatch(patch) {
    if (!patch || typeof patch !== 'object') return;
    if (patch.principalUsd !== undefined) {
      state.principalUsd = Math.round(clamp(patch.principalUsd, 1000, 500000));
    }
    if (patch.monthlyContributionUsd !== undefined) {
      state.monthlyContributionUsd = Math.round(clamp(patch.monthlyContributionUsd, 0, 10000));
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
      state.customWeights = normalizeWeightsInteger(patch.customWeights);
      if (!patch.portfolioId) {
        state.selectedPortfolioId = 'custom';
        state.userPinnedPortfolio = true;
      }
    }
    if (patch.portfolioId) {
      state.selectedPortfolioId = String(patch.portfolioId);
      state.userPinnedPortfolio = true;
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
    applyInputPatch(preset.patch);
    syncControlsToDom();
    syncCustomMixToDom();
    syncAppliedBanner();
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
    renderHeroSpotlight();
    syncChartSwitcherSelect();
    renderPortfolioDrivenViews();
    renderWinningLevers();
    renderScenarioMatrix();
    renderBestByGoal();
    requestAnimationFrame(syncControlsScrollCue);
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
      dom.jumpTopBtn.classList.toggle('pmc-hidden', !topId || selected.id === topId);
    }

    renderFanChart(selected);
    renderHistogram(selected);
    renderPortfolioCards();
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
    const odds = clamp(safeNum(rec.goalSuccessProbPct, 0), 0, 100);

    const card = el('section', 'pmc-hero-card');
    card.id = 'pmcHeroCard';
    card.setAttribute('aria-label', 'Recommended portfolio summary');
    if (odds < 40) card.classList.add('is-caution');
    else if (odds < 65) card.classList.add('is-moderate');

    // Top badges & title
    const top = el('div', 'pmc-hero-top');
    const heading = el('div', 'pmc-hero-heading');

    const badgeRow = el('div', 'pmc-badge-row');
    badgeRow.appendChild(el('span', 'pmc-pill pmc-pill-emerald', 'Best Match for Your Goal'));
    if (rec.bestRegime) {
      badgeRow.appendChild(el('span', 'pmc-pill pmc-pill-teal', `Strongest in ${rec.bestRegime}`));
    }
    if (rec.toughestRegime) {
      badgeRow.appendChild(el('span', 'pmc-pill pmc-pill-neutral', `Toughest in ${rec.toughestRegime}`));
    }

    const name = el('h2', 'pmc-hero-name', rec.portfolioName || recPortfolio?.name || 'Recommended Mix');
    name.id = 'pmcHeroPortfolioName';
    const headline = el(
      'p',
      'pmc-hero-headline',
      rec.headline ||
        `Gives you the highest combined odds of reaching ${fmtUsd(inputs.targetValueUsd)} while respecting your drop comfort limit.`
    );

    heading.append(badgeRow, name, headline);
    top.appendChild(heading);

    // Gauge + 4 Plain-English Key Metrics
    const metricsWrap = el('div', 'pmc-hero-metrics-wrap');
    metricsWrap.appendChild(buildOddsGauge(odds));

    const kpiGrid = el('div', 'pmc-kpi-grid');

    // KPI 1: Typical Outcome
    const typicalProfit = safeNum(rec.medianProfitUsd, safeNum(m.medianProfitUsd, 0));
    const typicalReturn = safeNum(m.medianReturnPct, 0);
    kpiGrid.appendChild(
      buildKpiBlock(
        'Typical Outcome',
        fmtUsd(rec.medianEndUsd ?? m.medianEndUsd),
        `${fmtSignedUsd(typicalProfit)} (${fmtSignedPct(typicalReturn)}) profit`,
        typicalProfit >= 0 ? 'is-positive' : 'is-negative',
        'pmcHeroTypicalEnd'
      )
    );

    // KPI 2: Bad-Market Floor (Bottom 10%)
    kpiGrid.appendChild(
      buildKpiBlock(
        'Bad-Market Floor (Bottom 10%)',
        fmtUsd(rec.conservativeEndUsd ?? m.p10EndUsd),
        '9 in 10 simulated runs end higher',
        '',
        'pmcHeroBadFloor'
      )
    );

    // KPI 3: Strong-Market Upside (Top 10%)
    kpiGrid.appendChild(
      buildKpiBlock(
        'Strong-Market Upside (Top 10%)',
        fmtUsd(rec.optimisticEndUsd ?? m.p90EndUsd),
        `Profitable in ${fmtPct(rec.profitProbPct ?? m.profitProbPct, 0)} of runs`,
        'is-positive',
        'pmcHeroUpside'
      )
    );

    // KPI 4: Biggest Temporary Drop
    const expDrop = Math.abs(safeNum(m.expectedMaxDrawdownPct, 0));
    const safeOdds = safeNum(rec.safeDrawdownProbPct ?? m.safeDrawdownProbPct, 0);
    kpiGrid.appendChild(
      buildKpiBlock(
        'Biggest Temporary Drop',
        `-${fmtPct(expDrop, 1)}`,
        `Stays inside your -${inputs.maxDrawdownTolerancePct ?? state.maxDrawdownTolerancePct}% comfort limit ${fmtPct(safeOdds, 0)} of runs`,
        '',
        'pmcHeroDrop'
      )
    );

    metricsWrap.appendChild(kpiGrid);

    // Why This Wins + Watch Out
    const guidance = el('div', 'pmc-hero-guidance');

    const whyBlock = el('div', 'pmc-why-block');
    whyBlock.appendChild(el('h3', 'pmc-subhead', 'Why this wins'));
    const whyList = el('ul', 'pmc-why-list');
    const reasons = Array.isArray(rec.whyItWins) && rec.whyItWins.length > 0
      ? rec.whyItWins.slice(0, 3)
      : [
          `Best balance between reaching ${fmtUsd(inputs.targetValueUsd)} and protecting downside.`,
          `Stays profitable in ${fmtPct(rec.profitProbPct ?? m.profitProbPct, 0)} of simulated market paths.`,
        ];
    reasons.forEach((reason) => {
      const li = el('li', 'pmc-why-item');
      const chk = el('span', 'pmc-why-check');
      chk.appendChild(createCheckSvg());
      li.append(chk, el('span', null, reason));
      whyList.appendChild(li);
    });
    whyBlock.appendChild(whyList);

    const watchBox = el('div', 'pmc-watchout-box');
    watchBox.append(
      el('div', 'pmc-watchout-title', 'Watch out'),
      el(
        'p',
        'pmc-watchout-body',
        rec.mainRisk ||
          recPortfolio?.plainEnglish?.watchOut ||
          'Short-term Solana price swings can still cause temporary dips along the way.'
      )
    );

    guidance.append(whyBlock, watchBox);

    // Optional Expandable "Show Math Details" Drawer
    const details = el('details', 'pmc-math-details');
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
      ['Data Source', String(state.data.dataSource || 'Calibrated baseline')],
    ];
    mathRows.forEach(([k, v]) => {
      const item = el('div', 'pmc-math-item');
      item.append(el('span', 'pmc-math-k', k), el('span', 'pmc-math-v', v));
      mathGrid.appendChild(item);
    });
    details.append(summary, mathGrid);

    card.append(top, metricsWrap, guidance, details);
    host.appendChild(card);
  }

  function buildOddsGauge(oddsPct) {
    const box = el('div', 'pmc-gauge-box');
    const size = 140;
    const cx = size / 2;
    const cy = size / 2;
    const r = 55;
    const circ = 2 * Math.PI * r;
    const offset = circ * (1 - clamp(oddsPct, 0, 100) / 100);
    const arcColor = oddsPct >= 65 ? '#059669' : oddsPct >= 40 ? '#0369a1' : '#b45309';

    const svg = svgEl('svg', {
      class: 'pmc-gauge-svg',
      viewBox: `0 0 ${size} ${size}`,
      role: 'img',
      'aria-label': `Chance of hitting your goal: ${Math.round(oddsPct)} percent`,
    });

    svg.appendChild(
      svgEl('circle', {
        cx,
        cy,
        r,
        fill: 'none',
        stroke: '#e4e6eb',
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
        fill: '#0a0a0a',
        'font-family': "'Plus Jakarta Sans', 'Inter', sans-serif",
        'font-size': 34,
        'font-weight': 800,
      },
      `${Math.round(oddsPct)}%`
    );
    numText.style.fontVariantNumeric = 'tabular-nums';
    svg.appendChild(numText);

    const subText = svgEl(
      'text',
      {
        x: cx,
        y: cy + 22,
        'text-anchor': 'middle',
        fill: '#52525b',
        'font-family': "'Inter', sans-serif",
        'font-size': 14,
        'font-weight': 600,
      },
      'goal odds'
    );
    svg.appendChild(subText);

    const caption = el('span', 'pmc-gauge-caption', 'Chance of Hitting Your Goal');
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
      opt.textContent = p.isRecommended ? `${p.name} (Recommended)` : p.name;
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
    const width = Math.max(300, Math.round(rectW > 120 ? rectW : 680));
    const isNarrow = width < 480;
    const height = isNarrow ? 276 : 326;
    const pad = {
      top: 28,
      right: isNarrow ? 16 : 24,
      bottom: 42,
      left: isNarrow ? 64 : 78,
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
          stroke: '#e4e6eb',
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
            fill: '#52525b',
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
              fill: '#52525b',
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
        fill: 'rgba(3, 105, 161, 0.11)',
      })
    );

    // P25-P75 inner confidence cone
    svg.appendChild(
      svgEl('path', {
        d: buildAreaPath('p75', 'p25'),
        fill: 'rgba(3, 105, 161, 0.22)',
      })
    );

    // Subtle P90 & P10 edge guides
    svg.appendChild(
      svgEl('path', {
        d: buildLinePath('p90'),
        fill: 'none',
        stroke: 'rgba(3, 105, 161, 0.42)',
        'stroke-width': 1.5,
      })
    );
    svg.appendChild(
      svgEl('path', {
        d: buildLinePath('p10'),
        fill: 'none',
        stroke: 'rgba(3, 105, 161, 0.42)',
        'stroke-width': 1.5,
      })
    );

    // Contributed baseline (dashed neutral)
    svg.appendChild(
      svgEl('path', {
        d: buildLinePath('contributedUsd'),
        fill: 'none',
        stroke: '#71717a',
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
          stroke: '#059669',
          'stroke-width': 2.2,
          'stroke-dasharray': '7 5',
        })
      );

      const goalLabel = `Goal ${fmtUsdCompact(targetValue)}`;
      const pillW = Math.max(102, goalLabel.length * 8.6 + 20);
      const pillH = 26;
      const pillX = pad.left + 8;
      const pillY = gy - pillH - 6 < 4 ? gy + 6 : gy - pillH - 6;

      svg.appendChild(
        svgEl('rect', {
          x: pillX.toFixed(1),
          y: pillY.toFixed(1),
          width: pillW,
          height: pillH,
          rx: 13,
          fill: '#ecfdf5',
          stroke: '#a7f3d0',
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
            fill: '#065f46',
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
        stroke: '#0369a1',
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
        fill: '#0369a1',
        stroke: '#ffffff',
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
      stroke: '#0a0a0a',
      'stroke-width': 1.5,
      'stroke-dasharray': '4 3',
    });
    const dotP90 = svgEl('circle', { r: 5, fill: '#059669', stroke: '#ffffff', 'stroke-width': 2 });
    const dotP50 = svgEl('circle', { r: 6.5, fill: '#0369a1', stroke: '#ffffff', 'stroke-width': 2.5 });
    const dotP10 = svgEl('circle', { r: 5, fill: '#b45309', stroke: '#ffffff', 'stroke-width': 2 });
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
    const width = Math.max(300, Math.round(rectW > 120 ? rectW : 680));
    const isNarrow = width < 480;
    const height = isNarrow ? 228 : 258;
    const pad = {
      top: 30,
      right: isNarrow ? 16 : 24,
      bottom: 42,
      left: isNarrow ? 50 : 58,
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
          stroke: '#e4e6eb',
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
            fill: '#52525b',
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
        barRect.setAttribute('stroke', '#0a0a0a');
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
      const fill = bin.meetsGoal ? '#059669' : bin.isProfit ? '#0284c7' : '#dc2626';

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

    // Vertical Goal marker line interpolated across bin range
    const firstMin = safeNum(bins[0].minUsd, 0);
    const lastMax = safeNum(bins[bins.length - 1].maxUsd, 1);
    if (lastMax > firstMin && targetValue >= firstMin && targetValue <= lastMax) {
      const gx = pad.left + ((targetValue - firstMin) / (lastMax - firstMin)) * plotW;
      svg.appendChild(
        svgEl('line', {
          x1: gx.toFixed(1),
          y1: pad.top - 4,
          x2: gx.toFixed(1),
          y2: pad.top + plotH,
          stroke: '#065f46',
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
          fill: '#ecfdf5',
          stroke: '#a7f3d0',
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
            fill: '#065f46',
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
      const frac = i / (tickCount - 1);
      const val = firstMin + (lastMax - firstMin) * frac;
      const x = pad.left + frac * plotW;
      const anchor = i === 0 ? 'start' : i === tickCount - 1 ? 'end' : 'middle';
      svg.appendChild(
        svgEl(
          'text',
          {
            x: x.toFixed(1),
            y: height - 10,
            'text-anchor': anchor,
            fill: '#52525b',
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

    const levers = Array.isArray(state.data?.winningLevers) ? state.data.winningLevers : [];
    dom.leversSection?.classList.toggle('pmc-hidden', levers.length === 0);
    grid.dataset.count = String(levers.length);

    levers.forEach((lever) => {
      const card = el('article', 'pmc-lever-card');

      const top = el('div', 'pmc-lever-top');
      const delta = safeNum(lever.deltaGoalSuccessProbPct, 0);
      const deltaText =
        delta > 0
          ? `+${Number(delta.toFixed(1))}% higher goal odds`
          : delta < 0
          ? `${Number(delta.toFixed(1))}% goal odds`
          : 'Improves risk balance';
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
        badges.appendChild(el('span', 'pmc-pill pmc-pill-emerald', 'Top Pick'));
      }

      const name = el('h3', 'pmc-card-name', p.name);
      const tagline = el('p', 'pmc-card-tagline', p.tagline || '');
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

      const floorStat = el('div', 'pmc-stat-item');
      floorStat.append(
        el('span', 'pmc-stat-label', 'Bad-Market Floor'),
        el('span', 'pmc-stat-mid', fmtUsdCompact(m.p10EndUsd))
      );

      const dropStat = el('div', 'pmc-stat-item');
      dropStat.append(
        el('span', 'pmc-stat-label', 'Typical Max Drop'),
        el('span', 'pmc-stat-mid', `-${fmtPct(Math.abs(safeNum(m.expectedMaxDrawdownPct, 0)), 1)}`)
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
          const color = a.color || BUCKET_COLOR_MAP[a.key] || '#0369a1';
          const seg = el('div', 'pmc-alloc-seg');
          seg.style.width = `${clamp(a.weightPct, 0, 100)}%`;
          seg.style.backgroundColor = color;
          allocBar.appendChild(seg);

          const chip = el('span', 'pmc-alloc-chip');
          const dot = el('span', 'pmc-alloc-dot');
          dot.style.backgroundColor = color;
          chip.append(dot, el('span', null, `${a.label} ${Math.round(safeNum(a.weightPct, 0))}%`));
          allocChips.appendChild(chip);
        });
      allocWrap.append(allocBar, allocChips);

      // Plain-English Pros/Cons
      const notes = el('div', 'pmc-card-notes');
      if (p.plainEnglish?.bestFor) {
        const l1 = el('div', 'pmc-card-note-line');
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
        footer.textContent = 'Inspect in charts above';
      }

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
        p.isRecommended ? 'Top match right now' : formatRiskLabel(p.riskLevel)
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
        dom.fanCard?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });

      card.append(top, stats, summary, btn);
      grid.appendChild(card);
    });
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
        const raw = params.get('principal') ?? params.get('principalUsd');
        if (raw !== null && raw.trim() !== '') {
          const parsed = Number(raw);
          if (
            Number.isFinite(parsed) &&
            parsed > 0 &&
            merged.principalUsd === undefined &&
            merged.principal === undefined
          ) {
            merged.principalUsd = Math.round(clamp(parsed, 1000, 500000));
          }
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

  function open(opts = {}) {
    if (isOpeningView) return;
    isOpeningView = true;

    try {
      const bootOpts = consumeBootPortfolioOpts();
      const hasOptsObj = Boolean(opts && typeof opts === 'object');
      const incomingPrincipal =
        hasOptsObj &&
        opts.principalUsd !== null &&
        opts.principalUsd !== undefined &&
        String(opts.principalUsd).trim() !== ''
          ? opts.principalUsd
          : hasOptsObj &&
            opts.principal !== null &&
            opts.principal !== undefined &&
            String(opts.principal).trim() !== ''
          ? opts.principal
          : bootOpts.principalUsd ?? bootOpts.principal;
      const incomingPresetId = (hasOptsObj && opts.presetId) || bootOpts.presetId || null;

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

      const changed = applyPrincipalOpt(incomingPrincipal);
      if (incomingPresetId) {
        applyPreset(incomingPresetId);
        return;
      }

      if (changed) {
        syncControlsToDom();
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
    const bootChanged = applyPrincipalOpt(bootOpts.principalUsd ?? bootOpts.principal);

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
      }
    }
  }

  // Expose public studio API
  window.TurgaliumPortfolioStudio = {
    open,
    refresh,
    runSimulation,
    applyPreset,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindGlobalNavigation, { once: true });
  } else {
    bindGlobalNavigation();
  }
})();
