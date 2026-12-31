// Historical simulations are independent of the live quote and execution controls.
const fmtUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dollars = (v) => Number.isFinite(v) ? fmtUsd.format(v) : '—';
const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}%` : '—';
const drop = (v) => Number.isFinite(v) ? `${v.toFixed(2)}%` : '—';
const sol = (v) => Number.isFinite(v) ? `${v.toFixed(2)} SOL` : '—';
const shortDate = (day) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', {
  month: 'short', year: 'numeric', day: 'numeric', timeZone: 'UTC',
});
const colors = ['var(--allow)', 'var(--accent-teal)', 'var(--ink-3)'];

function node(tag, cls, content) {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (content !== undefined) element.textContent = content;
  return element;
}

function plot(lines, unit) {
  const rows = lines.filter((line) => line.points?.length > 1);
  const wrap = node('div', 'history-chart');
  if (!rows.length) return wrap;
  const reference = rows[0].points;
  if (rows.some(({ points }) => points.length !== reference.length ||
      points.some((point, i) => point.day !== reference[i].day))) return wrap;
  const last = reference.length - 1;
  const format = unit === 'usd' ? dollars : sol;
  const values = rows.flatMap((line) => line.points.map((pt) => pt[unit]));
  if (!values.every(Number.isFinite)) return wrap;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const range = hi - lo || 1;
  const min = lo - range * 0.06;
  const max = hi + range * 0.06;
  const from = Date.parse(reference[0].day);
  const duration = Date.parse(reference[last].day) - from;
  if (!(duration > 0)) return wrap;
  const x = (pt) => (Date.parse(pt.day) - from) / duration;
  const y = (pt) => (max - pt[unit]) / (max - min);
  const legend = node('div', 'history-legend');
  const stamp = node('strong', 'history-stamp');
  const current = rows.map(({ name }, i) => {
    const item = node('span', 'history-key');
    item.style.setProperty('--series', colors[i]);
    const amount = node('strong');
    item.append(node('span', '', name), amount);
    legend.append(item);
    return amount;
  });
  legend.append(stamp);
  const frame = node('div', 'history-frame');
  const ticks = node('div', 'history-scale');
  const label = (v) => unit === 'usd' ? '$' + Math.round(v).toLocaleString('en-US') : v.toFixed(2);
  for (const v of [max, (max + min) / 2, min]) ticks.append(node('span', '', label(v)));
  const area = node('div', 'history-plot');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 1000 180');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (let i = rows.length - 1; i >= 0; i--) {
    const line = document.createElementNS(svg.namespaceURI, 'polyline');
    line.setAttribute('points', rows[i].points.map((p) => `${x(p) * 1000},${y(p) * 180}`).join(' '));
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', colors[i]);
    line.setAttribute('stroke-width', i === 0 ? '2.75' : '2');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    if (i === 2) line.setAttribute('stroke-dasharray', '5 4');
    svg.append(line);
  }
  const cursor = node('span', 'history-cursor');
  const markers = rows.map((_, i) => {
    const dot = node('span');
    dot.style.background = colors[i];
    cursor.append(dot);
    return dot;
  });
  area.append(svg, cursor);
  area.tabIndex = 0;
  area.setAttribute('role', 'slider');
  area.setAttribute('aria-label', 'Inspect historical values by date');
  area.setAttribute('aria-valuemin', '0');
  area.setAttribute('aria-valuemax', String(last));
  let index = last;
  const update = (i) => {
    index = Math.max(0, Math.min(i, last));
    stamp.textContent = shortDate(reference[index].day);
    cursor.style.left = `${x(reference[index]) * 100}%`;
    const text = [stamp.textContent];
    rows.forEach(({ name, points }, j) => {
      const pt = points[index];
      current[j].textContent = format(pt[unit]);
      markers[j].style.top = `${y(pt) * 100}%`;
      text.push(name + ' ' + current[j].textContent);
    });
    area.setAttribute('aria-valuenow', String(index));
    area.setAttribute('aria-valuetext', text.join(', '));
  };
  const inspect = (e) => {
    const rect = area.getBoundingClientRect();
    const target = (e.clientX - rect.left) / rect.width;
    let i = 0;
    while (i < last && (x(reference[i]) + x(reference[i + 1])) / 2 < target) i++;
    update(i);
  };
  area.addEventListener('pointerdown', inspect);
  area.addEventListener('pointermove', inspect);
  area.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') update(last); });
  area.addEventListener('keydown', (e) => {
    const keys = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowDown: index - 1, ArrowUp: index + 1, Home: 0, End: last };
    if (!Object.hasOwn(keys, e.key)) return;
    e.preventDefault();
    update(keys[e.key]);
  });
  update(last);
  frame.append(ticks, area);
  const dates = node('div', 'history-dates');
  dates.append(node('span', '', shortDate(reference[0].day)), node('span', '', shortDate(reference[last].day)));
  wrap.append(legend, frame, dates);
  return wrap;
}

function comparisonTable(headings, rows, label) {
  const wrap = node('div', 'sol-loop-table-wrap sol-aw-table-wrap');
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', label);
  const table = node('table', 'sol-loop-table sol-aw-table');
  const header = table.createTHead().insertRow();
  for (const text of headings) header.append(node('th', '', text));
  const body = table.createTBody();
  for (const { selected, cells } of rows) {
    const tr = body.insertRow();
    if (selected) tr.className = 'is-strategy-row';
    for (const cell of cells) tr.append(node('td', '', cell));
  }
  wrap.append(table);
  return wrap;
}

function stats(items) {
  const row = node('div', 'sol-mon-kpi-strip history-stats');
  for (const [name, value, hint, signed] of items) {
    const tile = node('div', 'sol-mon-kpi');
    const tone = signed > 0 ? 'is-emerald' : signed < 0 ? 'is-danger' : '';
    tile.append(node('span', 'sol-mon-kpi-label', name), node('strong', 'sol-mon-kpi-val ' + tone, value),
      node('span', 'sol-mon-kpi-sub', hint));
    row.append(tile);
  }
  return row;
}

// Both returns describe the same strategy over the same period. This is the
// historical model, independent of the configurable live-rate comparison.
export function renderSolSummary(bt) {
  const score = bt.solYieldScorecard;
  const primary = bt.allStrategies.find(row => row.id === score.strategyId);
  const solReturn = primary.fullHistory.totalReturnPct;
  const usdReturn = primary.usdMetrics?.usdTotalReturnPct;
  const drawdown = primary.usdMetrics?.usdMaxDrawdownPct;
  const summary = node('section', 'yield-summary analysis-summary');
  const title = node('div', 'yield-summary-title');
  const asset = node('img');
  asset.src = '/art/sol-tile.webp';
  asset.alt = '';
  asset.width = asset.height = 54;
  const heading = node('div');
  const month = day => new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short', year: 'numeric', timeZone: 'UTC',
  });
  const period = node('p', '', `Backtest · ${month(bt.startDate)} – ${month(bt.endDate)}`);
  period.title = `${shortDate(bt.startDate)} – ${shortDate(bt.endDate)}`;
  heading.append(node('h2', '', 'Guarded jupSOL'), period);
  title.append(asset, heading);
  const metrics = node('dl', 'yield-returns');
  for (const [label, value] of [['SOL return', solReturn], ['USD return', usdReturn]]) {
    const pair = node('div');
    const tone = value > 0 ? 'is-positive' : value < 0 ? 'is-negative' : '';
    pair.append(node('dt', '', label), node('dd', tone, Number.isFinite(value) ? pct(value) : 'Unavailable'));
    metrics.append(pair);
  }
  summary.append(title, metrics);
  if (solReturn > 0 && usdReturn < 0) {
    summary.append(node('p', 'yield-takeaway', 'The strategy gained SOL but lost dollar value.'));
  } else if (solReturn < 0 && usdReturn > 0) {
    summary.append(node('p', 'yield-takeaway', 'The strategy lost SOL but gained dollar value.'));
  }
  const risk = node('div', 'yield-risk');
  const loss = Number.isFinite(drawdown)
    ? `Dollar value fell as much as ${drop(Math.abs(drawdown))} from its peak.`
    : 'The largest drop in dollar value is unavailable.';
  risk.append(node('strong', '', 'Risk'), node('p', '',
    `${loss} The model uses up to 7.5× leverage and excludes liquidations.`));
  if (score.gatesPassedCount < score.gatesTotalCount) {
    risk.append(node('p', '', 'Some historical checks failed.'));
  }
  summary.append(risk);
  if (bt.dataQuality.kaminoBorrowEstimatedDays || bt.degradedSources.length) {
    const notes = node('details', 'yield-notes');
    notes.append(node('summary', '', 'Data limitations'));
    if (bt.dataQuality.kaminoBorrowEstimatedDays) {
      notes.append(node('p', '', 'The model used estimates for some borrowing rates.'));
    }
    for (const notice of bt.degradedSources) notes.append(node('p', '', notice));
    summary.append(notes);
  }
  return summary;
}

function solView(bt) {
  const sy = bt.solYieldScorecard;
  const primary = bt.allStrategies.find((r) => r.id === sy.strategyId);
  const { fullHistory: full, usdMetrics: usd } = primary;
  const { liveSignal: sig, strategy, cycleSplit: split } = sy;
  const chartIds = [sy.strategyId, 'spot-jupsol-1x', 'legacy-native-validator'];
  const names = ['Guarded jupSOL', '1× jupSOL', 'Native staking'];
  const gates = node('div', 'sol-aw-gates-grid');
  for (const g of sy.gates) {
    const cls = g.passed ? 'is-pass' : 'is-fail';
    const box = node('div', 'sol-aw-gate-item ' + cls);
    const line = node('div', 'sol-aw-gate-top');
    line.append(node('span', 'sol-aw-gate-badge ' + cls, g.passed ? 'Pass' : 'Fail'), node('strong', 'sol-aw-gate-label', g.label));
    box.append(line, node('div', 'sol-aw-gate-summary', g.summary));
    gates.append(box);
  }
  const mode = sig.mode === 'LOOP_7_5X' ? 'a 7.5× loop' : '1× jupSOL';
  const priceSplit = split.splitMode === 'sol_price_cycle';
  const benchmark = sy.rows.find((row) => row.id === 'spot-jitosol-1x');
  const stress = sy.gates.find((g) => g.id === 'survives_3x_stress');
  const { oracle, reserve } = bt.collateralSensitivity ?? {};
  const priceChecks = [['Oracle prices', oracle], ['Reserve prices', reserve]].filter(([, row]) => row);
  const repriced = priceChecks.length
    ? 'With the same trades, maximum SOL drawdown was ' + priceChecks.map(([label, row]) =>
      drop(row.maxDrawdownPct) + ' using ' + label.toLowerCase()).join(' and ') + '.'
    : 'The SOL drawdown reflects interest and fees only. Paired jupSOL and SOL prices are unavailable.';
  const basis = priceChecks.length ? [
    comparisonTable(['Collateral valuation', 'End per 100 SOL', 'Annualized', 'Max SOL drop'], [
      { cells: ['Staking rates', sol(full.endSolPer100), pct(full.cagrPct), drop(full.maxDrawdownPct)] },
      ...priceChecks.map(([label, row]) => ({ cells: [
        row.depletedOn ? label + ' · depleted ' + shortDate(row.depletedOn) : label,
        sol(row.endSolPer100), pct(row.cagrPct), drop(row.maxDrawdownPct),
      ] })),
    ], 'Sensitivity to collateral valuation'),
    node('p', '', 'Each price check replaces staking interest with the daily change in the jupSOL to SOL price ratio from Kamino. Trades, fees and borrowing stay fixed. Daily prices can be sampled at different times. They cannot establish a trade price or a liquidation.'),
  ] : [];
  const table = comparisonTable(
    ['SOL strategy', 'First CAGR', 'Second CAGR', 'Full CAGR', 'End per 100', 'Max drop', 'Adaptive', 'Fixed', 'Switches'],
    sy.rows.map((r) => ({ selected: r.id === sy.strategyId, cells: [
      r.label, pct(r.bullSolCagrPct), pct(r.bearSolCagrPct), pct(r.fullSolCagrPct), sol(r.endSolPer100),
      drop(r.maxSolDrawdownPct), pct(r.stressSolCagrPct), pct(r.fixedStressSolCagrPct), r.flips,
    ] })), 'SOL yields and stress tests');
  return {
    title: 'Guarded jupSOL · up to 7.5×',
    metrics: [
      ['SOL return', pct(full.totalReturnPct), sol(full.endSolPer100) + ' per 100', full.totalReturnPct],
      ['USD return', pct(usd?.usdTotalReturnPct), usd ? dollars(usd.endUsdPer10k) + ' per $10,000' : 'Missing SOL closes', usd?.usdTotalReturnPct],
      ['Max drawdown', drop(usd?.usdMaxDrawdownPct), 'USD vs ' + drop(full.maxDrawdownPct) + ' in SOL'],
      ['Annualized SOL', pct(full.cagrPct), 'Fixed stress ' + pct(strategy.fixedStressSolCagrPct)],
    ],
    chart: plot(chartIds.map((id, i) => ({ name: names[i], points: sy.rows.find((r) => r.id === id)?.solCurve })), 'sol'),
    note: `The model ended in ${mode}. With higher costs and the same positions, it returned ${pct(strategy.fixedStressSolCagrPct)} a year in SOL versus ${pct(benchmark.fullSolCagrPct)} for JitoSOL. ${repriced} Liquidations are excluded.`,
    caution: !stress?.passed,
    summary: `Compare SOL strategies · ${sy.gatesPassedCount} of ${sy.gatesTotalCount} historical tests passed`,
    details: [
      ...basis,
      node('p', '', `The final snapshot had ${drop(sig.jupSolApyPct)} jupSOL yield and ${drop(sig.kaminoBorrowApyPct)} ${sig.kaminoBorrowSource === 'supply_estimate' ? 'estimated' : 'reported'} Kamino borrowing cost. The model switched ${full.flips} times.`),
      gates,
      node('p', '', `The periods split at ${shortDate(split.splitDate)}, ${priceSplit ? 'the SOL high identified after the fact' : 'the midpoint of the data'}. CAGR is annualized growth. Both cost tests triple swap costs and add 0.50 percentage points to borrowing. Adaptive can change trades. Fixed keeps the original trades.`),
      table,
    ],
  };
}

function usdView(bt) {
  const aw = bt.allWeatherScorecard;
  const [full, half] = aw.entryComparisons;
  const cash = aw.benchmarks.find((r) => r.role === 'cash_floor');
  const alt = bt.coinbaseComparison;
  const rows = [
    ...aw.entryComparisons.map((s) => ['Binance.US', s]),
    ...(alt ?? []).map((s) => ['Coinbase', s]),
  ];
  const table = comparisonTable(
    ['Price feed', 'Entry', 'Total return', 'Max USD drop', 'Higher costs', '1-day delay', 'Switches'],
    rows.map(([feed, r]) => ({ cells: [
      feed, r.solEntryPct + '%', pct(r.base.returnPct), drop(r.base.maxDrawdownPct),
      pct(r.higherCosts.returnPct), pct(r.delayedTrend.returnPct), r.base.switches,
    ] })), 'Full history by exchange and entry size');
  const test = comparisonTable(
    ['Price feed', 'Entry', 'Holdout return', 'Max USD drop', 'Higher costs', '1-day delay', 'Both shocks'],
    rows.map(([feed, r]) => ({ cells: [
      feed, r.solEntryPct + '%', pct(r.holdout?.returnPct), drop(r.holdout?.maxDrawdownPct),
      pct(r.holdoutHigherCosts?.returnPct), pct(r.holdoutDelayedTrend?.returnPct), pct(r.holdoutCombined?.returnPct),
    ] })), 'Held-out execution sensitivity');
  const comparison = comparisonTable(['Benchmark', 'End per $10,000', 'Return', 'Max USD drop'],
    aw.benchmarks.map((b) => ({ cells: [b.label, dollars(b.endUsdPer10k), pct(b.endUsdPer10k / 100 - 100), drop(b.maxDrawdownPct)] })),
    'Passive benchmarks');
  const metric = (name, r) => [name, pct(r.returnPct), dollars(r.endUsdPer10k) + ' per $10,000', r.returnPct];
  const delayed = full.holdoutDelayedTrend;
  const venue = alt?.length === 2
    ? `Full entry returned ${pct(full.base.returnPct)} with Binance.US closes and ${pct(alt[0].base.returnPct)} with Coinbase closes.`
    : 'The chart uses Binance.US closes. A complete Coinbase comparison is unavailable.';
  return {
    title: 'SOL / USDC trend strategy',
    metrics: [
      metric('Full entry', full.base), metric('Half entry', half.base),
      ['Max USD drop', drop(full.base.maxDrawdownPct), 'Half entry ' + drop(half.base.maxDrawdownPct)],
      ['USDC lending', pct(cash.endUsdPer10k / 100 - 100), dollars(cash.endUsdPer10k) + ' per $10,000'],
    ],
    chart: plot([{ name: 'Full entry', points: full.usdCurve }, { name: 'Half entry', points: half.usdCurve },
      { name: 'USDC lending', points: cash.usdCurve }], 'usd'),
    note: delayed
      ? `${venue} The ${bt.forwardTest.holdout.days}-day holdout had ${full.holdout.switches} switches. A one-day delay changed full entry from ${pct(full.holdout.returnPct)} to ${pct(delayed.returnPct)} and half entry from ${pct(half.holdout.returnPct)} to ${pct(half.holdoutDelayedTrend.returnPct)}. USDC lending returned ${pct(aw.holdoutCash.returnPct)}.`
      : venue,
    caution: delayed && delayed.returnPct < aw.holdoutCash.returnPct,
    summary: 'Compare entry sizes, trade delays and benchmarks',
    details: [
      node('p', '', 'The model uses 30-day and 60-day moving averages with a 0.5% switching band. It rotates all or half of available USDC into the SOL strategy at each entry, then lets the weights drift. Remaining USDC earns lending yield. The SOL strategy can borrow up to 7.5× total exposure.'),
      node('p', '', 'The chart uses Binance.US SOL/USDT. The cross-check uses Coinbase SOL/USD. Each uses its own prices for both decisions and returns. The base case assumes trades at the signal close. The delay moves trend switches one daily close later. Higher costs triple swap fees and add 0.50 percentage points to borrowing.'),
      table,
      ...(delayed ? [node('p', '', `Each holdout starts fresh in USDC on ${shortDate(bt.forwardTest.holdout.start)}. The moving averages include earlier observations.`), test] : []),
      node('p', '', 'Passive benchmarks over the full period'), comparison,
    ],
  };
}

function holdoutView(bt) {
  const f = bt.forwardTest;
  const picked = f.rows.find((r) => r.id === f.selectedId);
  const choices = [picked, ...f.rows.filter((r) => r.id !== picked.id && ['spot-jupsol-1x', 'spot-jitosol-1x', 'tg-sol-ema-jupsol-7_5x'].includes(r.id))].slice(0, 3);
  const candidates = new Map(f.candidates.map((c) => [c.id, c]));
  const table = comparisonTable(
    ['SOL strategy', 'Training score', 'Eligible', 'End per 100', 'Adaptive', 'Fixed', 'End per $10,000', 'Max USD drop'],
    f.rows.map((r) => {
      const candidate = candidates.get(r.id);
      return { selected: r.id === picked.id, cells: [r.label, pct(candidate?.scorePct), candidate ? candidate.eligible ? 'Yes' : 'No' : 'Fallback',
        sol(r.endSolPer100), sol(r.stressedEndSolPer100), sol(r.fixedStressEndSolPer100), dollars(r.endUsdPer10k), drop(r.usdMaxDrawdownPct)] };
    }), 'Training criteria and held-out results');
  return {
    title: 'Held-out result · ' + picked.label,
    metrics: [
      ['SOL return', pct(picked.totalReturnPct), sol(picked.endSolPer100) + ' per 100', picked.totalReturnPct],
      ['USD value', dollars(picked.endUsdPer10k), 'From $10,000', picked.endUsdPer10k == null ? 0 : picked.endUsdPer10k - 10000],
      ['Max USD drop', drop(picked.usdMaxDrawdownPct), 'SOL drop ' + drop(picked.maxDrawdownPct)],
      ['Fixed stress', sol(picked.fixedStressEndSolPer100), 'From 100 SOL'],
    ],
    chart: plot(choices.map((r) => ({ name: r.label, points: r.curve })), 'sol'),
    note: `The model chose ${picked.label} using the first ${f.training.days} days. Each strategy then started fresh on ${shortDate(f.holdout.start)} for ${f.holdout.days} days. The choice stayed fixed throughout that test.`,
    summary: 'See how the choice performed against every candidate',
    details: [node('p', '', f.selectionRule), table],
  };
}

export function renderSolHistory(bt, state, createMoreDetails) {
  const wrapper = node('section', 'sol-aw-card history-panel');
  wrapper.id = 'solYieldScorecardCard';
  const heading = node('div', 'sol-aw-head');
  const text = node('div', 'sol-aw-title-wrap');
  const kicker = node('span', 'sol-aw-kicker');
  const title = node('h3', 'sol-aw-title');
  text.append(kicker, title);
  const tabs = node('div', 'sol-psim-pill-group history-switch');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Backtest comparison');
  const body = node('div', 'history-body');
  const panels = [['sol', 'SOL yield', solView], ['usd', 'USD trend', usdView], ['holdout', 'Holdout', holdoutView]];
  const active = panels.filter(([key]) => key === 'sol' || (key === 'usd' ? bt.allWeatherScorecard?.entryComparisons?.length === 2 : bt.forwardTest));
  function select(key) {
    state.solHistoryView = key;
    let view;
    try {
      view = active.find(([id]) => id === key)[2](bt);
    } catch (error) {
      if (key === 'sol') throw error;
      select('sol');
      body.prepend(node('div', 'sol-mon-degraded', 'Comparison unavailable. Refresh rates to try again.'));
      return;
    }
    const period = key === 'holdout' ? bt.forwardTest.holdout : { start: bt.startDate, end: bt.endDate, days: bt.elapsedDays };
    kicker.textContent = `BACKTEST  ·  ${shortDate(period.start)} – ${shortDate(period.end)}  ·  ${period.days}\u00a0days`;
    title.textContent = view.title;
    for (const btn of tabs.children) {
      const selected = btn.dataset.history === key;
      btn.setAttribute('aria-pressed', String(selected));
      btn.classList.toggle('is-active', selected);
    }
    const context = node('div', 'history-context' + (view.caution ? ' has-caution' : ''), view.note);
    const info = bt.dataQuality;
    const sources = node('div', 'history-sources');
    const provenance = `${info.kaminoBorrowObservedDays} of ${bt.totalDays} borrow rates from Kamino, ${info.kaminoBorrowEstimatedDays} estimated from supply. Daily DeFiLlama yields approximate accrual. USDC and USDT are valued at $1. The model excludes liquidations, protocol failures and network fees. Charts use sampled closes. Drawdowns use daily marks.`;
    sources.append(node('p', '', provenance));
    for (const message of bt.degradedSources) sources.append(node('p', '', message));
    const warning = bt.degradedSources.length ? ' · ' + bt.degradedSources.length + ' data notices' : '';
    const detail = createMoreDetails(view.summary + warning, [...view.details, sources], { id: 'solYieldScorecardDetails' });
    body.replaceChildren(stats(view.metrics), view.chart, context, detail);
    if (info.kaminoBorrowEstimatedDays || bt.degradedSources.some((m) => m.startsWith('core_yields:'))) {
      body.prepend(node('div', 'sol-mon-degraded', `History ends ${bt.endDate}. ${info.kaminoBorrowEstimatedDays} borrowing observations were estimated. Check data coverage below.`));
    }
  }
  for (const [key, label] of active) {
    const btn = node('button', 'sol-psim-pill', label);
    btn.dataset.history = key;
    btn.type = 'button';
    btn.addEventListener('click', () => select(key));
    tabs.append(btn);
  }
  heading.append(text, tabs);
  wrapper.append(heading, body);
  select(active.some(([key]) => key === state.solHistoryView) ? state.solHistoryView : 'sol');
  return wrapper;
}
