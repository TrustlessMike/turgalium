// Lazy historical comparison. Fixed weights and public market data only.
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const pct = (v) => (v > 0 ? '+' : '') + v.toFixed(2) + '%';
const date = (s) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-US', {
  year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
});
function el(tag, cls, value) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (value !== undefined) n.textContent = value;
  return n;
}

function metricCard(key, name, base, stressed) {
  const card = el('div', 'pmc-history-metric');
  card.dataset.historyCase = key;
  const main = el('div', 'pmc-history-end');
  main.append(el('strong', '', usd.format(base.endUsdPer10k)),
    el('b', base.returnPct < 0 ? 'is-loss' : 'is-gain', pct(base.returnPct)));
  card.append(el('h4', '', name), main);
  for (const [label, value] of [
    ['Max drawdown', base.maxDrawdownPct.toFixed(2) + '%'],
    ['Higher costs', pct(stressed.returnPct)],
  ]) {
    const row = el('div', 'pmc-history-row');
    row.append(el('span', '', label), el('strong', '', value));
    card.append(row);
  }
  return card;
}

function drawWindows(windows, mix) {
  const block = el('section', 'pmc-history-windows');
  const pairs = windows.map((w) => ({ ...w.results.find((s) => s.id === mix.id), start: w.start, end: w.end }));
  const higher = pairs.filter((s) => s.improvedReturn).length;
  const smaller = pairs.filter((s) => s.reducedDrawdown).length;
  const max = Math.max(1, ...pairs.flatMap((s) => [Math.abs(s.base.returnPct), Math.abs(s.halfRisk.returnPct)]));
  const caption = el('div', 'pmc-history-caption');
  caption.append(el('h4', '', 'Separate 90-day periods'),
    el('p', '', 'Each period starts with $10,000. Moving half of each non-USDC position into lending reduced drawdown in ' +
      smaller + ' of ' + pairs.length + ' periods and improved returns in ' + higher + '.'));
  const bars = el('div', 'pmc-history-bars');
  const legend = el('div', 'pmc-history-barline');
  legend.append(el('span', '', 'Period end'), el('span', 'pmc-history-zero', '0%'),
    el('b', 'pmc-history-original', 'Original'), el('b', 'pmc-history-reduced', 'More USDC'));
  bars.append(legend);
  for (const pair of pairs) {
    const row = el('div', 'pmc-history-barline');
    row.dataset.windowEnd = pair.end;
    const track = el('div', 'pmc-history-track');
    track.setAttribute('aria-hidden', 'true');
    const when = el('time', '', date(pair.end));
    when.dateTime = pair.end;
    when.title = date(pair.start) + ' – ' + date(pair.end);
    row.append(when, track);
    for (const [series, value] of [['original', pair.base.returnPct], ['reduced', pair.halfRisk.returnPct]]) {
      const bar = el('div', 'pmc-history-' + series);
      bar.style.width = Math.abs(value) * 50 / max + '%';
      bar.style.marginLeft = (50 + Math.min(0, value) * 50 / max) + '%';
      track.append(bar);
      row.append(el('span', 'pmc-history-' + series, pct(value)));
    }
    bars.append(row);
  }
  block.append(caption, bars);
  return block;
}

function allocation(w) {
  return [w.stable_yield, w.sol_staking, w.jlp_fees, w.sol_loop].map((v) => Number(v.toFixed(2)) + '%').join(' / ');
}

function simulationPreview(reduced, allocateWeights, simulateMix) {
  const weights = allocateWeights(reduced);
  const buckets = [
    ['stable_yield', 'USDC'], ['sol_staking', 'jupSOL'], ['jlp_fees', 'JLP'], ['sol_loop', 'Growth'],
  ];
  const rounded = buckets.some(([key]) => Math.abs(reduced[key] - weights[key]) > 1e-8);
  const wrap = el('div', 'pmc-history-simulation');
  const preview = el('div', 'pmc-history-preview');
  preview.id = 'pmcHistoryPreview';
  preview.append(el('strong', '', 'Custom simulation weights' + (rounded ? ' · rounded to 0.1%' : '')));
  const list = el('div', 'pmc-history-weights');
  for (const [key, name] of buckets) {
    list.append(el('span', '', name + ' ' + weights[key].toFixed(1) + '%'));
  }
  preview.append(list);
  const run = el('button', 'pmc-history-simulate', 'Simulate More USDC');
  run.type = 'button';
  run.setAttribute('aria-describedby', preview.id);
  run.addEventListener('click', () => simulateMix(weights));
  wrap.append(preview, run);
  return wrap;
}

export function createPortfolioHistory(host, { selectMix, allocateWeights, simulateMix }) {
  let selected;
  let horizon = 365;
  let lastKey;
  let loadingKey;
  let data;
  let timer;
  let controller;
  let requestId = 0;

  function render(restoreFocus) {
    const mix = data.mixes.find((m) => m.id === selected);
    const period = data.periods.find((p) => p.days === horizon) ?? data.periods.at(-1);
    const row = period.results.find((r) => r.id === selected);
    const cash = period.results.find((r) => r.id === 'safe_vaults');
    const isCash = mix.weights.stable_yield === 100;
    const controls = el('div', 'pmc-history-controls');
    const select = el('select', 'pmc-history-select');
    select.id = 'pmcHistoryMix';
    select.setAttribute('aria-label', 'Portfolio for historical comparison');
    for (const item of data.mixes) {
      const option = el('option', '', item.name);
      option.value = item.id;
      select.append(option);
    }
    select.value = selected;
    select.addEventListener('change', () => {
      selected = select.value;
      selectMix(selected);
      render('#pmcHistoryMix');
    });
    const periods = el('div', 'pmc-history-periods');
    periods.setAttribute('role', 'group');
    periods.setAttribute('aria-label', 'Historical period');
    for (const p of data.periods) {
      if (![90, 180, 365, data.finalThirdDays, data.elapsedDays].includes(p.days)) continue;
      const button = el('button', '', p.days + 'd');
      button.type = 'button';
      if (p.days === data.finalThirdDays) {
        button.title = 'Final third of the available history';
        button.setAttribute('aria-label', 'Final third, ' + p.days + ' days');
        button.prepend(el('span', 'pmc-history-final', 'Final third · '));
      }
      button.dataset.historyDays = String(p.days);
      button.setAttribute('aria-pressed', String(p.days === period.days));
      button.addEventListener('click', () => {
        horizon = p.days;
        render('[data-history-days="' + horizon + '"]');
      });
      periods.append(button);
    }
    controls.append(select, periods);
    const subtitle = el('p', 'pmc-history-dates', (period.days === data.finalThirdDays ? 'Final third · ' : '') +
      date(period.start) + ' – ' + date(period.end) +
      ' · $10,000 starting value · No deposits · Rebalanced every 30 days');
    const cards = el('div', 'pmc-history-cards');
    cards.append(metricCard('base', isCash ? 'USDC lending' : 'Original mix', row.base, row.higherCosts));
    if (!isCash) {
      cards.append(metricCard('halfRisk', 'More USDC', row.halfRisk, row.halfRiskHigherCosts),
        metricCard('cash', 'USDC lending', cash.base, cash.higherCosts));
    }
    const note = isCash
      ? 'This allocation is already 100% USDC lending. The historical model includes daily changes in the USDC price and lending rate.'
      : 'More USDC moves half of every other position to USDC lending. Its weight changes from ' +
        mix.weights.stable_yield + '% to ' + mix.reduced.stable_yield + '%.';
    const body = el('div', 'pmc-history-body');
    body.append(controls, subtitle);
    if (mix.weights.sol_loop > 0) {
      body.append(el('p', 'pmc-history-disclosure', '[MOCK / SYNTHETIC] Growth uses modeled borrowing and liquidation rules.'));
    }
    body.append(cards, el('p', 'pmc-history-note', note));
    if (!isCash) {
      body.append(simulationPreview(mix.reduced, allocateWeights, simulateMix), drawWindows(data.windows, mix));
    }
    const how = el('details', 'pmc-history-notes');
    how.append(el('summary', '', 'Weights, costs and model limits'),
      el('p', '', 'Weights in order of USDC lending, jupSOL, JLP and growth.'),
      el('p', '', 'Original · ' + allocation(mix.weights)));
    if (!isCash) how.append(el('p', '', 'More USDC · ' + allocation(mix.reduced)));
    how.append(el('p', '', data.method), el('p', '',
      'Kamino daily reserve prices and rates approximate each allocation. JLP and jupSOL prices include token performance. Results exclude network fees and protocol failures. The 90-day periods end on the latest observation and omit any shorter period at the start.'));
    if (mix.weights.sol_loop > 0) {
      how.append(el('p', '', data.loopModel), el('p', '', 'Original mix · Defensive exits ' +
        row.base.defensiveExits + ' · Liquidations ' + row.base.liquidations));
    }
    body.append(how);
    host.replaceChildren(body);
    if (restoreFocus) host.querySelector(restoreFocus)?.focus({ preventScroll: true });
  }

  function pause() {
    requestId++;
    clearTimeout(timer);
    controller?.abort();
    controller = null;
    loadingKey = null;
    // A new open can cross a UTC day or a provider refresh.
    lastKey = null;
    data = null;
    host.replaceChildren();
  }

  function update(id, key) {
    if (lastKey === key && data) {
      if (selected !== id) {
        selected = id;
        render();
      }
      return;
    }
    selected = id;
    if (loadingKey === key) return;
    pause();
    const seq = requestId;
    loadingKey = key;
    const message = el('div', 'pmc-history-status', 'Loading daily Kamino prices and rates…');
    message.setAttribute('role', 'status');
    host.replaceChildren(message);
    timer = setTimeout(async () => {
      controller = new AbortController();
      const timeout = setTimeout(() => {
        if (seq === requestId) controller?.abort();
      }, 16000);
      try {
        const res = await fetch('/api/solana/portfolio-backtest?' + new URLSearchParams({ weights: key }), {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error('History unavailable');
        const result = await res.json();
        if (seq !== requestId) return;
        if (result?.version !== 'turgalium-portfolio-history-v1' || !result.periods?.length ||
            !result.windows?.length || !result.mixes?.length) throw new Error('Invalid historical result');
        const w = result.mixes.find((m) => m.id === 'custom')?.weights;
        if (!w || [w.stable_yield, w.sol_staking, w.jlp_fees, w.sol_loop].join(',') !== key) {
          throw new Error('Historical weights do not match the request');
        }
        data = result;
        render();
        lastKey = key;
      } catch {
        if (seq !== requestId) return;
        data = null;
        const retry = el('button', 'pmc-history-retry', 'Retry backtest');
        retry.type = 'button';
        retry.addEventListener('click', () => update(selected, key));
        message.replaceChildren('Historical prices or rates are unavailable. ', retry);
        host.replaceChildren(message);
      } finally {
        clearTimeout(timeout);
        if (seq === requestId) {
          loadingKey = null;
          controller = null;
        }
      }
    }, 160);
  }
  return { update, pause };
}
