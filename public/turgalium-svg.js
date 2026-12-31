function escapeXml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function safeInt(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
}

function safeNum(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function prefersReducedMotion() {
  return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

function shortSol(addr) {
  const s = String(addr || '').trim();
  if (!s) return 'Not set';
  if (s.length <= 12) return s;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

/**
 * Strict static allowlist of Lucide-style 24x24 UI stroke SVG icons.
 * Rendered inline so they inherit CSS `currentColor` cleanly across dark obsidian & badges.
 */
const UI_ICON_PATHS = Object.freeze({
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  'refresh-cw':
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  'shield-check':
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  'shield-alert':
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  'alert-triangle':
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  'x-circle': '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  'check-circle': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  'activity-dot': '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/>',
  circle: '<circle cx="12" cy="12" r="9"/>',
  'arrow-down': '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  wallet:
    '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  sparkles:
    '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  sliders:
    '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'external-link':
    '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  flame:
    '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  layers:
    '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
});

export function renderTurgaliumUiIcon(name, size = 14) {
  const key = String(name || '').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(UI_ICON_PATHS, key)) {
    return '';
  }
  const n = Number(size);
  const px = Number.isFinite(n) ? Math.min(48, Math.max(10, Math.round(n))) : 14;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="tg-ui-icon tg-ui-icon-${key}">${UI_ICON_PATHS[key]}</svg>`;
}

export const renderUiIcon = renderTurgaliumUiIcon;

if (typeof window !== 'undefined') {
  window.renderTurgaliumUiIcon = renderTurgaliumUiIcon;
}

const CHAIN_ACCENTS = {
  ethereum: '#18181B',
  base: '#0052FF',
  arbitrum: '#2563EB',
  optimism: '#DC2626',
  polygon: '#7C3AED',
  avalanche: '#E84142',
  bnb: '#D97706',
  sonic: '#0284C7',
  unichain: '#EC4899',
  linea: '#18181B',
  scroll: '#B45309',
  mantle: '#0F766E',
  blast: '#CA8A04',
  worldchain: '#111827',
  hyperevm: '#0F766E',
  berachain: '#92400E',
  zksync: '#1E3A8A',
  ink: '#6D28D9',
  gnosis: '#047857',
  monad: '#836EF9',
  cosmoshub: '#312E81',
  osmosis: '#7E22CE',
  noble: '#1D4ED8',
  celestia: '#7C3AED',
  injective: '#0284C7',
  neutron: '#18181B',
  sui: '#2563EB',
  aptos: '#0F172A',
  ton: '#0098EA',
  tron: '#DC2626',
  btc: '#F7931A',
};

const ALLOWED_LOGO_SLUGS = new Set([
  'ethereum',
  'base',
  'arbitrum',
  'optimism',
  'polygon',
  'avalanche',
  'bnb',
  'sonic',
  'unichain',
  'linea',
  'scroll',
  'mantle',
  'blast',
  'worldchain',
  'hyperevm',
  'berachain',
  'zksync',
  'ink',
  'gnosis',
  'monad',
  'cosmos',
  'osmosis',
  'celestia',
  'noble',
  'injective',
  'neutron',
  'sui',
  'aptos',
  'ton',
  'tron',
  'btc',
  'solana',
  'mayan',
  'debridge',
  'skip',
  'circle',
  'relay',
  'lifi',
]);

function chainLogoForSvg(chain) {
  const c = String(chain || '').toLowerCase();
  if (c === 'cosmoshub' || c === 'cosmos') {
    return '/logos/cosmos.svg';
  }
  if (ALLOWED_LOGO_SLUGS.has(c)) {
    return `/logos/${c}.svg`;
  }
  return '/logos/ethereum.svg';
}

function bridgeMetaForSvg(preference, activeLegCount) {
  const pref = String(preference || 'auto').toLowerCase();
  const suffix = `${activeLegCount} leg(s)`;
  if (pref === 'cctp' || pref === 'circle' || pref === 'noble_cctp') {
    return {
      logo: '/logos/circle.svg',
      title: 'Circle CCTP 1:1',
      sub: `Domain 5 · ${suffix}`,
    };
  }
  if (pref === 'mayan' || pref === 'mayan_swift') {
    return {
      logo: '/logos/mayan.svg',
      title: 'Mayan Swift',
      sub: `Auction fill · ${suffix}`,
    };
  }
  if (pref === 'debridge' || pref === 'debridge_dln') {
    return {
      logo: '/logos/debridge.svg',
      title: 'deBridge DLN',
      sub: `Solver fill · ${suffix}`,
    };
  }
  if (pref === 'skip' || pref === 'skip_go') {
    return {
      logo: '/logos/skip.svg',
      title: 'Skip Go IBC',
      sub: `Smart relay · ${suffix}`,
    };
  }
  if (pref === 'lifi') {
    return {
      logo: '/logos/lifi.svg',
      title: 'LI.FI Router',
      sub: `Aggregator · ${suffix}`,
    };
  }
  if (pref === 'relay') {
    return {
      logo: '/logos/relay.svg',
      title: 'Relay Bridge',
      sub: `~2s fill · ${suffix}`,
    };
  }
  return {
    logo: '/logos/relay.svg',
    title: 'Auto Route Auction',
    sub: `Best fill · ${suffix}`,
  };
}

/**
 * Turgalium SVG Multi-Chain Convergence Flow with real chain,
 * bridge provider, protocol treasury fee, and Solana destination logos.
 */
export function renderConvergenceSvg(plan, scan) {
  const activeLegs = Array.isArray(plan?.legs) ? plan.legs : [];
  const totals = plan?.totals || {};
  const reducedMotion = prefersReducedMotion();
  const totalChains = Math.max(1, activeLegs.length);
  const rowH = 56;
  const height = Math.max(316, totalChains * rowH + 48);
  const width = 1060;

  const col1X = 24;
  const col1W = 204;
  const col2X = 326;
  const col2W = 196;
  const col3X = 602;
  const col3W = 178;
  const col4X = 836;
  const col4W = 200;

  const leftStartY = (height - activeLegs.length * rowH) / 2;

  const defiWithdrawnCount = safeInt(totals.defiWithdrawnCount);
  const tokensSoldCount = safeInt(totals.tokensSoldCount);
  const tokensBurnedCount = safeInt(totals.tokensBurnedCount);
  const honeypotsSkippedCount = safeInt(totals.honeypotsSkippedCount);
  const outAsset = plan?.outputAsset === 'SOL' ? 'SOL' : 'USDC';

  const lanes = [
    {
      id: 'defi',
      title: 'DeFi Withdraw',
      sub: `${defiWithdrawnCount} contract exit(s)`,
      y: height * 0.2 - 26,
      bar: 'var(--allow)',
      active: defiWithdrawnCount > 0,
    },
    {
      id: 'swap',
      title: `Swap & Route → ${outAsset}`,
      sub: `${tokensSoldCount} liquid asset(s)`,
      y: height * 0.49 - 26,
      bar: 'var(--ink-0)',
      active: tokensSoldCount > 0,
    },
    {
      id: 'burn',
      title: 'Safe Burn 0x…dEaD',
      sub: `${tokensBurnedCount} dead · ${honeypotsSkippedCount} skipped`,
      y: height * 0.79 - 26,
      bar: 'var(--block)',
      active: tokensBurnedCount > 0,
    },
  ];

  const effectiveFeeRaw = Number.isFinite(Number(totals.effectiveProtocolFeeUsd))
    ? safeNum(totals.effectiveProtocolFeeUsd)
    : safeNum(totals.protocolFeeUsd);
  const cctpY = height * 0.34 - 29;
  const solY = effectiveFeeRaw > 0 ? height * 0.27 - 32 : cctpY - 3;
  const feeY = height * 0.56 - 26;
  const burnSinkY = height * 0.79 - 26;

  const defsPaths = [];
  const edges = [];

  // Chain -> Lane edges
  activeLegs.forEach((leg, idx) => {
    const cy = leftStartY + idx * rowH + 23;
    const x1 = col1X + col1W;
    const legDefi = safeInt(leg.defiExits);
    const legSwaps = safeInt(leg.swaps);
    const legBurns = safeInt(leg.burns);
    const legBridged = safeNum(leg.bridgedUsdc);

    if (legDefi > 0) {
      const target = lanes[0];
      const d = `M ${x1} ${cy} C ${x1 + 48} ${cy}, ${col2X - 48} ${target.y + 26}, ${col2X - 4} ${target.y + 26}`;
      const pid = `c_defi_${idx}`;
      defsPaths.push(`<path id="${pid}" d="${d}" />`);
      edges.push(`
        <path d="${d}" fill="none" stroke="var(--ink-3)" stroke-width="1.25" marker-end="url(#siphArrow)" />
        ${reducedMotion ? '' : `<circle r="2.1" fill="var(--allow)"><animateMotion dur="2.8s" repeatCount="indefinite" begin="-${(idx * 0.42).toFixed(2)}s"><mpath href="#${pid}" /></animateMotion></circle>`}
      `);
    }

    if (legSwaps > 0 || (legBridged > 0 && legDefi === 0)) {
      const target = lanes[1];
      const d = `M ${x1} ${cy} C ${x1 + 48} ${cy}, ${col2X - 48} ${target.y + 26}, ${col2X - 4} ${target.y + 26}`;
      const pid = `c_swap_${idx}`;
      defsPaths.push(`<path id="${pid}" d="${d}" />`);
      edges.push(`
        <path d="${d}" fill="none" stroke="var(--ink-3)" stroke-width="1.25" marker-end="url(#siphArrow)" />
        ${reducedMotion ? '' : `<circle r="2.1" fill="var(--ink-0)"><animateMotion dur="2.5s" repeatCount="indefinite" begin="-${(idx * 0.35 + 0.2).toFixed(2)}s"><mpath href="#${pid}" /></animateMotion></circle>`}
      `);
    }

    if (legBurns > 0) {
      const target = lanes[2];
      const d = `M ${x1} ${cy} C ${x1 + 48} ${cy}, ${col2X - 48} ${target.y + 26}, ${col2X - 4} ${target.y + 26}`;
      const pid = `c_burn_${idx}`;
      defsPaths.push(`<path id="${pid}" d="${d}" />`);
      edges.push(`
        <path d="${d}" fill="none" stroke="#FCA5A5" stroke-width="1.15" stroke-dasharray="3 2.5" marker-end="url(#siphArrowRed)" />
      `);
    }
  });

  // Lane -> Bridge -> Solana + Fee Vault edges
  const l1d = `M ${col2X + col2W} ${lanes[0].y + 26} C ${col2X + col2W + 38} ${lanes[0].y + 26}, ${col3X - 38} ${cctpY + 29}, ${col3X - 4} ${cctpY + 29}`;
  const l2d = `M ${col2X + col2W} ${lanes[1].y + 26} C ${col2X + col2W + 38} ${lanes[1].y + 26}, ${col3X - 38} ${cctpY + 29}, ${col3X - 4} ${cctpY + 29}`;
  const c2s = `M ${col3X + col3W} ${cctpY + 24} C ${col3X + col3W + 26} ${cctpY + 24}, ${col4X - 26} ${solY + 32}, ${col4X - 4} ${solY + 32}`;
  const c2f = `M ${col3X + col3W} ${cctpY + 38} C ${col3X + col3W + 26} ${cctpY + 38}, ${col4X - 26} ${feeY + 26}, ${col4X - 4} ${feeY + 26}`;
  const b2d = `M ${col2X + col2W} ${lanes[2].y + 26} L ${col3X - 4} ${burnSinkY + 26}`;

  defsPaths.push(`<path id="p_l1" d="${l1d}" />`, `<path id="p_l2" d="${l2d}" />`, `<path id="p_c2s" d="${c2s}" />`);

  if (lanes[0].active) {
    edges.push(`
      <path d="${l1d}" fill="none" stroke="var(--allow)" stroke-width="1.5" marker-end="url(#siphArrow)" />
      ${reducedMotion ? '' : `<circle r="2.3" fill="var(--allow)"><animateMotion dur="2.1s" repeatCount="indefinite" begin="-0.4s"><mpath href="#p_l1" /></animateMotion></circle>`}
    `);
  }
  if (lanes[1].active) {
    edges.push(`
      <path d="${l2d}" fill="none" stroke="var(--ink-0)" stroke-width="1.5" marker-end="url(#siphArrow)" />
      ${reducedMotion ? '' : `<circle r="2.3" fill="var(--ink-0)"><animateMotion dur="2.0s" repeatCount="indefinite" begin="-0.9s"><mpath href="#p_l2" /></animateMotion></circle>`}
    `);
  }
  edges.push(`
    <path d="${c2s}" fill="none" stroke="var(--chart-blue)" stroke-width="2" marker-end="url(#siphArrowIce)" />
    ${reducedMotion ? '' : `<circle r="2.6" fill="var(--chart-blue)"><animateMotion dur="1.6s" repeatCount="indefinite" begin="-0.3s"><mpath href="#p_c2s" /></animateMotion></circle>`}
  `);
  if (effectiveFeeRaw > 0) {
    edges.push(
      `<path d="${c2f}" fill="none" stroke="var(--ink-3)" stroke-width="1.25" stroke-dasharray="3 2.5" marker-end="url(#siphArrow)" />`
    );
  }
  if (lanes[2].active) {
    edges.push(`<path d="${b2d}" fill="none" stroke="var(--block)" stroke-width="1.2" stroke-dasharray="3 2.5" marker-end="url(#siphArrowRed)" />`);
  }

  // Render Chain Nodes with real official chain logos
  const chainNodes = activeLegs
    .map((leg, idx) => {
      const y = leftStartY + idx * rowH;
      const bar = CHAIN_ACCENTS[leg.chain] || 'var(--ink-0)';
      const legItems = safeInt(leg.defiExits) + safeInt(leg.swaps) + safeInt(leg.burns);
      const legBridgedStr = safeNum(leg.bridgedUsdc).toLocaleString(undefined, { minimumFractionDigits: 2 });
      return `
        <g transform="translate(${col1X}, ${y})">
          <rect width="${col1W}" height="46" rx="10" fill="var(--bg-surface)" stroke="var(--border)" />
          <rect width="3.5" height="46" rx="1.75" fill="${bar}" />
          <image href="${escapeXml(chainLogoForSvg(leg.chain))}" x="13" y="13" width="20" height="20" />
          <text x="41" y="20" font-family="DM Sans, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13.5" font-weight="600" fill="var(--ink-0)">${escapeXml(leg.chainName)}</text>
          <text x="41" y="37" font-family="JetBrains Mono, monospace" font-size="13" fill="var(--ink-2)">$${escapeXml(legBridgedStr)} · ${legItems} items</text>
        </g>
      `;
    })
    .join('');

  // Render Lane Nodes
  const laneNodes = lanes
    .map(
      (l) => `
      <g transform="translate(${col2X}, ${l.y})">
        <rect width="${col2W}" height="52" rx="10" fill="${l.active ? 'var(--bg-surface)' : 'var(--bg-hover)'}" stroke="${l.active ? 'var(--border-strong)' : 'var(--border)'}" />
        <rect width="3.5" height="52" rx="1.75" fill="${l.active ? l.bar : 'var(--border-strong)'}" />
        <text x="14" y="22" font-family="DM Sans, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13.5" font-weight="600" fill="${l.active ? 'var(--ink-0)' : 'var(--ink-3)'}">${escapeXml(l.title)}</text>
        <text x="14" y="41" font-family="JetBrains Mono, monospace" font-size="13" fill="${l.active ? 'var(--ink-2)' : 'var(--ink-3)'}">${escapeXml(l.sub)}</text>
      </g>
    `
    )
    .join('');

  const netUsdcVal = Number.isFinite(Number(totals.effectiveNetSolanaUsdc))
    ? safeNum(totals.effectiveNetSolanaUsdc)
    : safeNum(totals.netSolanaUsdc);
  const netSolVal = Number.isFinite(Number(totals.effectiveNetSolanaSol))
    ? safeNum(totals.effectiveNetSolanaSol)
    : safeNum(totals.netSolanaSol);

  const outputLabel =
    outAsset === 'SOL'
      ? `${netSolVal.toFixed(2)} SOL`
      : `$${netUsdcVal.toLocaleString(undefined, { minimumFractionDigits: 2 })} USDC`;

  const bridgeMeta = bridgeMetaForSvg(plan?.bridgePreference || plan?.routeWinner || 'auto', activeLegs.length);

  const feePctLabel = plan?.effectiveFeeLabel
    ? String(plan.effectiveFeeLabel)
    : `${Number.isFinite(Number(plan?.protocolFeePercent)) ? Number(plan.protocolFeePercent) : 0}%`;
  const feeUsd = effectiveFeeRaw.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const feeDestShort = plan?.feeRecipientEvm
    ? `${String(plan.feeRecipientEvm).slice(0, 6)}…${String(plan.feeRecipientEvm).slice(-4)}`
    : 'Fee Vault';

  return `
    <svg id="turgaliumFlowSvg" role="img" aria-label="Multi-chain convergence topology to Solana" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" style="width:100%; min-width:720px; height:auto; display:block;">
      <defs>
        <pattern id="siphGrid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="var(--border)" />
        </pattern>
        <marker id="siphArrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 1 1.5 L 7 4 L 1 6.5" fill="none" stroke="var(--ink-3)" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
        </marker>
        <marker id="siphArrowIce" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 1 1.5 L 7 4 L 1 6.5" fill="none" stroke="var(--chart-blue)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </marker>
        <marker id="siphArrowRed" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 1 1.5 L 7 4 L 1 6.5" fill="none" stroke="var(--block)" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
        </marker>
        ${defsPaths.join('')}
      </defs>

      <rect width="${width}" height="${height}" rx="14" fill="var(--bg-well)" />
      <rect width="${width}" height="${height}" rx="14" fill="url(#siphGrid)" />
      ${edges.join('')}
      ${chainNodes}
      ${laneNodes}

      <!-- Stage 3: Active Bridge Provider -->
      <g transform="translate(${col3X}, ${cctpY})">
        <rect width="${col3W}" height="58" rx="10" fill="var(--bg-surface)" stroke="var(--ink-0)" stroke-width="1.25" />
        <image href="${escapeXml(bridgeMeta.logo)}" x="12" y="18" width="22" height="22" />
        <text x="42" y="24" font-family="DM Sans, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13.5" font-weight="700" fill="var(--ink-0)">${escapeXml(bridgeMeta.title)}</text>
        <text x="42" y="43" font-family="JetBrains Mono, monospace" font-size="13" fill="var(--ink-2)">${escapeXml(bridgeMeta.sub)}</text>
      </g>

      <!-- Burn Sink Receipt -->
      <g transform="translate(${col3X}, ${burnSinkY})">
        <rect width="${col3W}" height="52" rx="10" fill="${lanes[2].active ? 'var(--block-bg)' : 'var(--bg-hover)'}" stroke="${lanes[2].active ? 'var(--block-border)' : 'var(--border)'}" />
        <text x="14" y="22" font-family="DM Sans, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13.5" font-weight="600" fill="${lanes[2].active ? 'var(--block)' : 'var(--ink-3)'}">0x000…dEaD</text>
        <text x="14" y="41" font-family="JetBrains Mono, monospace" font-size="13" fill="${lanes[2].active ? 'var(--block)' : 'var(--ink-3)'}">${tokensBurnedCount} burned · Receipt CSV</text>
      </g>

      <!-- Stage 4A: Solana Destination -->
      <g transform="translate(${col4X}, ${solY})">
        <rect width="${col4W}" height="64" rx="12" fill="var(--ice-soft)" stroke="var(--ice-border)" stroke-width="1.5" />
        <image href="/logos/solana.svg" x="12" y="12" width="18" height="18" />
        <text x="36" y="25" font-family="DM Sans, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13" font-weight="600" fill="var(--chart-blue)">Solana · ${escapeXml(shortSol(plan?.solanaDestination))}</text>
        <text x="14" y="49" font-family="JetBrains Mono, monospace" font-size="14" font-weight="700" fill="var(--ink-0)">${escapeXml(outputLabel)}</text>
      </g>

      ${
        effectiveFeeRaw > 0
          ? `<!-- Stage 4B: Protocol Treasury Fee Vault -->
      <g transform="translate(${col4X}, ${feeY})">
        <rect width="${col4W}" height="52" rx="10" fill="var(--bg-surface)" stroke="var(--border)" />
        <image href="/logos/turgalium.svg" x="12" y="16" width="18" height="18" />
        <text x="36" y="22" font-family="DM Sans, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13" font-weight="600" fill="var(--ink-0)">Fee (${escapeXml(feePctLabel)}) · ${escapeXml(feeDestShort)}</text>
        <text x="36" y="40" font-family="JetBrains Mono, monospace" font-size="13" fill="var(--ink-2)">$${escapeXml(feeUsd)} → Treasury</text>
      </g>`
          : ''
      }
    </svg>
  `;
}

// Clockwise tab order follows the visible network ring.
const HERO_CHAINS = Object.freeze([
  { id: 'ethereum', name: 'Ethereum', color: '#687ee9', size: 41 },
  { id: 'btc', name: 'Bitcoin', color: '#f7931a', size: 40, solid: true },
  { id: 'cosmos', name: 'Cosmos IBC', color: '#363553', size: 30, solid: true },
  { id: 'sui', name: 'Sui', color: '#469cf3', size: 34, solid: true },
  { id: 'aptos', name: 'Aptos', color: '#18181b', size: 30 },
  { id: 'ton', name: 'TON', color: '#0098ea', size: 35, solid: true },
  { id: 'tron', name: 'Tron', color: '#e33838', size: 30 },
  { id: 'bnb', name: 'BNB Chain', color: '#efb716', size: 32, solid: true },
  { id: 'polygon', name: 'Polygon', color: '#8448ea', size: 39, solid: true },
  { id: 'optimism', name: 'Optimism', color: '#f02037', size: 30, solid: true },
  { id: 'arbitrum', name: 'Arbitrum', color: '#12aaff', size: 34 },
  { id: 'base', name: 'Base', color: '#275eff', size: 35 },
]);

const HERO_CX = 320;
const HERO_CY = 265;
const HERO_RX = 257;
const HERO_RY = 200;
const HERO_CYCLE = 12;

function buildHeroSvgMarkup() {
  const dynDefs = [];
  const conduits = [];
  const pulses = [];
  const nodes = [];

  for (const [index, chain] of HERO_CHAINS.entries()) {
    const rad = (index * 30 - 106) * Math.PI / 180;
    const dx = Math.cos(rad) * HERO_RX;
    const dy = Math.sin(rad) * HERO_RY;
    const sx = HERO_CX + dx;
    const sy = HERO_CY + dy;
    // Build the spiral in the same elliptical plane as the orbit.
    const tx = Math.sin(rad) * -HERO_RX;
    const ty = Math.cos(rad) * HERO_RY;
    const d = `M${sx} ${sy} C${sx + tx * .54} ${sy + ty * .54}
      ${HERO_CX + tx * .63} ${HERO_CY + ty * .63} ${HERO_CX} ${HERO_CY}`;
    const gradId = `tg-hero-grad-${chain.id}`;
    const attrs = `data-hero-chain="${chain.id}"`;
    dynDefs.push(`
      <linearGradient id="${gradId}" gradientUnits="userSpaceOnUse" x1="${sx}" y1="${sy}" x2="${HERO_CX}" y2="${HERO_CY}">
        <stop stop-color="${chain.color}"/><stop offset="1" stop-color="#7561ff"/>
      </linearGradient>
      <radialGradient id="tg-halo-${chain.id}">
        <stop stop-color="${chain.color}" stop-opacity=".76"/>
        <stop offset="1" stop-color="${chain.color}" stop-opacity="0"/>
      </radialGradient>`);
    conduits.push(`<path d="${d}" stroke="url(#${gradId})" class="tg-hero-conduit-flow" ${attrs}/>`);
    pulses.push(`
      <g class="tg-hero-pulse" ${attrs} opacity="0" pointer-events="none">
        <path d="${d}" class="tg-hero-trail" fill="none" stroke="url(#${gradId})" stroke-width="4" stroke-linecap="round"/>
        <g class="tg-hero-token">
          <circle r="21" fill="url(#tg-halo-${chain.id})"/>
          <circle r="5.5" fill="white" stroke="${chain.color}" stroke-width="2"/>
        </g>
      </g>`);

    const r = chain.size;
    const scale = r / (chain.solid ? 14.8 : 12.8);
    nodes.push(`
      <g class="tg-hero-node" ${attrs} transform="translate(${sx}, ${sy})" tabindex="${index === 0 ? 0 : -1}" role="img" aria-label="${escapeXml(chain.name)} to Solana">
        <circle pointer-events="none" class="tg-hero-beacon" fill="none" r="${r}" stroke="${chain.color}" stroke-width="2" opacity="0"/>
        <g class="tg-hero-node-body">
          <circle cy="2" r="${r+5}" fill="none" stroke="${chain.color}" stroke-width="2.5" class="tg-hero-node-ring"/>
          <circle cy="4" r="${r}" fill="url(#tg-edge)"/>
          <circle r="${r}" fill="url(#tg-porcelain)" stroke="#fff" stroke-width="1.4" class="tg-hero-node-disc"/>
          <circle r="${r-4}" fill="none" stroke="#c4cdef" stroke-width=".7"/>
          ${chain.solid ? `<circle r="${r-6}" fill="${chain.color}"/>` : ''}
          <g transform="scale(${scale}) translate(-12 -12)"><use href="#tg-hero-icon-${chain.id}"/></g>
          <circle r="${r-5}" fill="url(#tg-specular)"/>
        </g>
      </g>`);
  }

  return `
    <svg id="turgaliumHeroSvg" class="tg-hero-svg" viewBox="0 0 640 530" role="group" aria-label="Source networks. Use arrow keys to explore routes." xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="tg-edge">
          <stop stop-color="#92a3df"/><stop offset=".18" stop-color="#e9f5ff"/>
          <stop offset=".45" stop-color="#afb4ef"/><stop offset=".72" stop-color="#d8dfff"/>
          <stop offset="1" stop-color="#949ece"/>
        </linearGradient>
        <linearGradient id="tg-porcelain" x2=".45" y2="1">
          <stop stop-color="#fff"/><stop offset=".6" stop-color="#fafbff"/><stop offset="1" stop-color="#e6ebff"/>
        </linearGradient>
        <linearGradient id="tg-specular" x2=".42" y2="1">
          <stop stop-color="white" stop-opacity=".35"/><stop offset=".43" stop-color="white" stop-opacity="0"/>
        </linearGradient>
        <radialGradient id="tg-hero-sol-bloom">
          <stop stop-color="#7164ff" stop-opacity=".53"/>
          <stop offset=".51" stop-color="#9baeff" stop-opacity=".25"/>
          <stop offset="1" stop-color="#cbd2ff" stop-opacity="0"/>
        </radialGradient>
        <radialGradient id="tg-shadow">
          <stop stop-color="#37288c" stop-opacity=".54"/>
          <stop offset="1" stop-color="#5046e6" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="tg-flare">
          <stop stop-color="#a8d6ff" stop-opacity="0"/>
          <stop offset=".6" stop-color="#fff" stop-opacity=".95"/>
          <stop offset="1" stop-color="#c9afff" stop-opacity="0"/>
        </linearGradient>
        <clipPath id="tg-reveal"><rect x="-424" y="-150" width="280" height="300" transform="rotate(22)"/></clipPath>
        <clipPath id="tg-surface">
          <path d="M-19 -82 Q0 -96 19 -82 L102 -20 Q121 0 104 19 L19 99 Q0 115 -19 99 L-104 19 Q-121 0 -102 -20 Z"/>
        </clipPath>
        <linearGradient id="tg-spectrum">
          <stop stop-color="#875eff"/><stop offset=".5" stop-color="#6779ff"/><stop offset="1" stop-color="#3ddbe2"/>
        </linearGradient>
        ${dynDefs.join('')}
        <g id="tg-hero-icon-ethereum">
          <path fill="#8FFCF3" d="M12 3v6.651l5.625 2.516z" />
          <path fill="#CABCF8" d="m12 3-5.625 9.166L12 9.653z" />
          <path fill="#CBA7F5" d="M12 16.478V21l5.625-7.784z" />
          <path fill="#74A0F3" d="M12 21v-4.522l-5.625-3.262z" />
          <path fill="#CBA7F5" d="m12 15.43 5.625-3.263L12 9.652z" />
          <path fill="#74A0F3" d="M6.375 12.167 12 15.43V9.652z" />
          <path fill="#202699" fill-rule="evenodd" d="m12 15.43-5.625-3.263L12 3l5.624 9.166zm-5.252-3.528 5.161-8.41v6.114zm-.077.229 5.238-2.327v5.364zm5.418-2.327v5.364l5.234-3.037zm0-.198 5.161 2.296-5.161-8.41z" clip-rule="evenodd" />
          <path fill="#202699" fill-rule="evenodd" d="m12 16.406-5.625-3.195L12 21l5.624-7.79zm-4.995-2.633 4.904 2.79v4.005zm5.084 2.79v4.005l4.905-6.795z" clip-rule="evenodd" />
        </g>
        <g id="tg-hero-icon-base">
          <path fill="#0052FF" d="M11.985 21a9 9 0 1 0 0-18c-4.703 0-8.56 3.606-8.965 8.204h11.884v1.592H3.02c.405 4.598 4.262 8.204 8.965 8.204Z" />
        </g>
        <g id="tg-hero-icon-arbitrum">
          <path fill="#213147" d="M4.515 8.471v7.056c0 .45.245.867.64 1.092l6.205 3.529a1.3 1.3 0 0 0 1.28 0l6.203-3.53c.396-.224.64-.64.64-1.09V8.47c0-.45-.244-.867-.64-1.091L12.64 3.85a1.3 1.3 0 0 0-1.28 0L5.155 7.38a1.25 1.25 0 0 0-.639 1.091" />
          <path fill="#12AAFF" d="m13.353 13.368-.885 2.39a.3.3 0 0 0 0 .205l1.523 4.112 1.76-1.001-2.113-5.706a.152.152 0 0 0-.285 0m1.774-4.019a.152.152 0 0 0-.285 0l-.885 2.39a.3.3 0 0 0 0 .205l2.494 6.732 1.761-1.001z" />
          <path fill="#9DCCED" d="M11.998 4.115a.3.3 0 0 1 .126.033l6.715 3.818a.25.25 0 0 1 .126.214v7.635c0 .089-.048.17-.126.214l-6.715 3.819a.25.25 0 0 1-.126.032.3.3 0 0 1-.125-.032l-6.715-3.815a.25.25 0 0 1-.126-.215V8.182c0-.089.048-.17.126-.215l6.715-3.818a.26.26 0 0 1 .125-.034m0-1.115c-.238 0-.478.06-.692.183L4.593 7A1.36 1.36 0 0 0 3.9 8.182v7.635c0 .487.264.938.693 1.181l6.714 3.819a1.41 1.41 0 0 0 1.386 0l6.714-3.818a1.36 1.36 0 0 0 .693-1.182V8.182A1.36 1.36 0 0 0 19.407 7l-6.716-3.817A1.4 1.4 0 0 0 11.998 3" />
          <path fill="#FFFFFF" d="M11.433 7.635H9.731a.3.3 0 0 0-.285.197l-3.649 9.852 1.761 1.001 4.018-10.849a.15.15 0 0 0-.143-.2m2.979-.001h-1.703a.3.3 0 0 0-.284.197l-4.167 11.25 1.761 1 4.535-12.246a.15.15 0 0 0-.142-.2" />
        </g>
        <g id="tg-hero-icon-optimism">
          <path fill="#fff" fill-rule="evenodd" d="M3.966 15.8q.979.7 2.512.7 1.854 0 2.962-.838 1.108-.85 1.559-2.562.27-1.05.464-2.163.063-.398.064-.663 0-.874-.451-1.499a2.7 2.7 0 0 0-1.237-.95Q9.053 7.5 8.062 7.5q-3.644 0-4.52 3.437a40 40 0 0 0-.477 2.163q-.058.335-.065.674 0 1.314.966 2.026m4.65-2.775c-.247.957-.926 1.58-1.958 1.58-1.02 0-1.368-.69-1.184-1.58a27 27 0 0 1 .464-2.05c.265-1.034.89-1.58 1.956-1.58 1.017 0 1.348.68 1.173 1.58a30 30 0 0 1-.451 2.05m3.902 3.385q.076.09.214.089h1.704a.38.38 0 0 0 .238-.089.36.36 0 0 0 .138-.232l.538-2.52h1.733c1.094 0 1.95-.53 2.576-1.002q.953-.707 1.266-2.186.075-.348.075-.67 0-1.117-.851-1.71-.84-.591-2.23-.591h-3.333a.38.38 0 0 0-.238.09.38.38 0 0 0-.138.232l-1.73 8.356a.3.3 0 0 0 .038.232m6.09-5.966c-.157.689-.757 1.319-1.462 1.319h-1.44l.496-2.369h1.503c.512 0 .94.102.94.665q0 .165-.037.385" clip-rule="evenodd" />
        </g>
        <g id="tg-hero-icon-polygon">
          <path fill="#fff" d="m16.364 15.217 4.27-2.435a.73.73 0 0 0 .366-.627V7.284a.72.72 0 0 0-.366-.627l-4.27-2.435a.74.74 0 0 0-.732 0l-4.27 2.435a.72.72 0 0 0-.366.627v8.704l-2.994 1.707-2.994-1.707v-3.415l2.994-1.707 1.974 1.127V9.702l-1.608-.918a.75.75 0 0 0-.732 0l-4.27 2.435a.72.72 0 0 0-.366.627v4.87c0 .258.14.498.366.627l4.27 2.436a.75.75 0 0 0 .732 0l4.27-2.436a.72.72 0 0 0 .366-.626V8.012l.053-.03 2.94-1.677 2.994 1.707v3.415l-2.994 1.707-1.972-1.124v2.291l1.606.916a.75.75 0 0 0 .732 0z" />
        </g>
        <g id="tg-hero-icon-bnb">
          <path fill="#fff" d="M7.09 5.755 12 3l4.91 2.755-1.8 1.02L12 5.035l-3.105 1.74zm9.82 3.48-1.8-1.02L12 9.955l-3.105-1.74-1.805 1.02v2.035l3.1 1.74v3.475l1.81 1.02 1.805-1.02V13.01l3.105-1.74zm0 5.515v-2.04l-1.8 1.02v2.035zm1.285.72-3.105 1.735v2.04l4.91-2.76v-5.51l-1.805 1.015zM16.39 7.495l1.8 1.02v2.035L20 9.535v-2.04l-1.805-1.02L16.39 7.5zm-6.2 10.45v2.035L12 21l1.805-1.02v-2.03L12 18.965l-1.805-1.02zm-3.1-3.2 1.8 1.02V13.73l-1.8-1.02v2.04zm3.1-7.25L12 8.515l1.805-1.02L12 6.475 10.195 7.5zm-4.385 1.02 1.805-1.02-1.8-1.02L4 7.5v2.04l1.805 1.015zm0 3.475L4 10.975v5.51l4.91 2.76V17.2l-3.1-1.735v-3.48z" />
        </g>
        <g id="tg-hero-icon-btc">
          <path fill="#fff" d="M18.763 10.236c.279-1.895-1.155-2.905-3.131-3.591l.64-2.553-1.56-.389-.623 2.49-1.245-.297.631-2.508L11.915 3l-.641 2.562-.992-.234v-.01l-2.157-.54-.415 1.668s1.155.272 1.137.28c.631.163.74.578.722.903l-.723 2.923.163.054-.171-.036-1.02 4.087c-.072.19-.27.478-.712.36.018.028-1.128-.27-1.128-.27l-.776 1.778 2.03.505 1.11.289-.65 2.59 1.56.387.633-2.562 1.253.324-.64 2.554 1.56.388.641-2.59c2.662.505 4.665.307 5.505-2.102.676-1.94-.037-3.05-1.435-3.79 1.02-.225 1.786-.902 1.985-2.282zm-3.564 4.999c-.479 1.94-3.745.884-4.8.63l.857-3.436c1.055.27 4.448.784 3.943 2.796zm.478-5.026c-.433 1.76-3.158.866-4.033.65l.775-3.113c.885.217 3.718.632 3.258 2.463" />
        </g>
        <g id="tg-hero-icon-cosmos">
          <path fill="#fff" fill-rule="evenodd" d="M12 3.624 4.577 7.812v8.376L12 20.376l7.423-4.188V7.812zM19.975 7.5 12 3 4.024 7.5v9L12 21l7.975-4.5z" clip-rule="evenodd" />
          <path fill="#fff" fill-rule="evenodd" d="M11.997 8.772c-.57 0-1.034-.454-1.034-1.012 0-.557.464-1.01 1.034-1.01s1.034.453 1.034 1.01c0 .558-.464 1.012-1.034 1.012m0-1.472c-.26 0-.47.207-.47.46 0 .254.21.46.47.46s.47-.206.47-.46a.466.466 0 0 0-.47-.46" clip-rule="evenodd" />
          <path fill="#fff" d="M11.731 8.94a1.25 1.25 0 0 0 .553 0v1.89a1.3 1.3 0 0 0-.553 0zm-.621 2.241-1.676-.946a1.2 1.2 0 0 1-.277.468l1.676.945c.056-.176.151-.335.277-.467m-.277 1.169-1.676.946a1.2 1.2 0 0 1 .277.468l1.676-.946a1.2 1.2 0 0 1-.277-.467m.898.818v1.891a1.3 1.3 0 0 1 .553 0v-1.89a1.25 1.25 0 0 1-.553 0m1.173-.352 1.677.946a1.2 1.2 0 0 1 .276-.468l-1.676-.945a1.2 1.2 0 0 1-.277.467m.277-1.17 1.676-.945a1.2 1.2 0 0 1-.276-.468l-1.677.946c.126.132.222.291.277.467" />
          <path fill="#fff" fill-rule="evenodd" d="M9.142 10.395a1.05 1.05 0 0 1-1.413.37 1 1 0 0 1-.38-1.381 1.05 1.05 0 0 1 1.414-.37 1 1 0 0 1 .379 1.38m-1.304-.736a.455.455 0 0 0 .172.629.477.477 0 0 0 .643-.169.455.455 0 0 0-.172-.628.477.477 0 0 0-.643.168m1.313 3.964a1 1 0 0 1-.379 1.38 1.05 1.05 0 0 1-1.413-.37 1 1 0 0 1 .38-1.38 1.05 1.05 0 0 1 1.412.37m-1.303.736c.13.22.418.294.643.168a.455.455 0 0 0 .172-.629.477.477 0 0 0-.643-.168.455.455 0 0 0-.172.629m4.169.869c.57 0 1.034.454 1.034 1.011 0 .558-.464 1.011-1.034 1.011s-1.034-.453-1.034-1.01c0-.558.464-1.012 1.034-1.012m0 1.472c.26 0 .47-.207.47-.46a.466.466 0 0 0-.47-.46c-.26 0-.47.206-.47.46 0 .253.21.46.47.46m2.855-3.094a1.05 1.05 0 0 1 1.413-.37 1 1 0 0 1 .379 1.381 1.05 1.05 0 0 1-1.413.37 1 1 0 0 1-.379-1.38m1.304.736a.455.455 0 0 0-.173-.628.477.477 0 0 0-.643.168.455.455 0 0 0 .173.628.477.477 0 0 0 .643-.168m-1.313-3.965a1 1 0 0 1 .38-1.38 1.05 1.05 0 0 1 1.412.37 1 1 0 0 1-.379 1.38 1.05 1.05 0 0 1-1.413-.37m1.304-.735a.477.477 0 0 0-.643-.168.455.455 0 0 0-.172.628c.13.22.418.295.643.168a.455.455 0 0 0 .172-.628m-4.17 1.889c-.26 0-.47.207-.47.46 0 .254.21.46.47.46s.47-.206.47-.46a.466.466 0 0 0-.47-.46m0 1.471c-.57 0-1.034-.453-1.034-1.01 0-.558.464-1.012 1.034-1.012s1.034.454 1.034 1.011c0 .558-.464 1.011-1.034 1.011" clip-rule="evenodd" />
        </g>
        <g id="tg-hero-icon-sui">
          <path fill="#fff" d="M16.128 10.508a5.44 5.44 0 0 1 1.15 3.356 5.47 5.47 0 0 1-1.182 3.4l-.063.079-.016-.107a5 5 0 0 0-.053-.26c-.37-1.656-1.566-3.08-3.546-4.233-1.334-.774-2.102-1.705-2.304-2.765a4.1 4.1 0 0 1 .16-1.969c.15-.494.385-.961.693-1.376l.773-.963a.332.332 0 0 1 .518 0zm1.218-.964L12.19 3.092a.244.244 0 0 0-.38 0L6.653 9.549l-.016.016a7.1 7.1 0 0 0-1.52 4.405C5.118 17.85 8.199 21 12 21s6.883-3.15 6.883-7.03a7.1 7.1 0 0 0-1.52-4.405zm-9.46.943.46-.577.017.105.037.255c.301 1.604 1.366 2.938 3.15 3.97 1.551.905 2.45 1.943 2.71 3.081.1.443.128.898.079 1.35v.027l-.021.01a5.2 5.2 0 0 1-2.319.544c-2.911 0-5.278-2.412-5.278-5.388a5.44 5.44 0 0 1 1.165-3.377" />
        </g>
        <g id="tg-hero-icon-aptos">
          <circle cx="12" cy="12" r="10.2" fill="#18181B" />
          <g transform="translate(12 12) scale(0.76) translate(-12 -12)">
            <path fill="#F8FAFC" d="M15.336 9.02a.65.65 0 0 1-.483-.217l-.643-.726a.507.507 0 0 0-.757 0l-.552.623a.95.95 0 0 1-.713.322h-8.68a9 9 0 0 0-.473 2.221h8.196a.53.53 0 0 0 .38-.163l.764-.796a.5.5 0 0 1 .365-.155h.031c.145 0 .283.061.379.17l.643.726a.65.65 0 0 0 .483.218h6.69a9 9 0 0 0-.473-2.221zm-7.341 6.894a.53.53 0 0 0 .38-.163l.764-.796a.5.5 0 0 1 .365-.156h.031c.145 0 .283.062.379.17l.643.727a.65.65 0 0 0 .483.218h9.066c.34-.702.588-1.456.736-2.244h-8.701a.65.65 0 0 1-.483-.217l-.643-.727a.507.507 0 0 0-.757 0l-.552.624a.95.95 0 0 1-.713.321H3.158c.148.789.397 1.542.737 2.243zm6.431-9.32a.53.53 0 0 0 .382-.163l.763-.796a.5.5 0 0 1 .364-.155h.032c.144 0 .283.061.378.17l.643.727a.65.65 0 0 0 .484.217h1.723A8.99 8.99 0 0 0 12.001 3a8.99 8.99 0 0 0-7.195 3.594zm-5.82 11.544a.65.65 0 0 1-.484-.218l-.643-.726a.507.507 0 0 0-.756 0l-.552.623a.95.95 0 0 1-.713.321h-.037A8.97 8.97 0 0 0 12.001 21a8.97 8.97 0 0 0 6.578-2.862z" />
          </g>
        </g>
        <g id="tg-hero-icon-ton">
          <path fill="#fff" d="M18.078 3H5.922C3.687 3 2.27 5.41 3.394 7.36l7.503 13.003c.49.85 1.716.85 2.206 0L20.607 7.36C21.729 5.414 20.313 3 18.079 3zM10.89 16.464l-1.634-3.162L5.314 6.25a.689.689 0 0 1 .606-1.03h4.969v11.244zm7.791-10.215-3.94 7.054-1.635 3.16V5.22h4.97c.544 0 .865.578.605 1.03" />
        </g>
        <g id="tg-hero-icon-tron">
          <path fill="#D92D20" fill-rule="evenodd" d="M4.42 3.186a.57.57 0 0 1 .552-.17L16.876 5.93a.5.5 0 0 1 .197.092l2.422 1.767a.565.565 0 0 1 .133.773l-8.332 12.191a.563.563 0 0 1-.998-.13L4.306 3.753a.57.57 0 0 1 .114-.566M6.383 6.23l4.16 11.712.684-6.069zm5.958 5.838-.695 6.175 5.884-8.61zm5.72-3.93-3.793 1.78 2.542-2.691zm-2.396-1.343L6.41 4.531l5.426 6.318z" clip-rule="evenodd" />
        </g>
      </defs>
      <g class="tg-hero-content">
        <ellipse cx="320" cy="275" rx="306" ry="238" fill="url(#tg-hero-sol-bloom)"/>
        <g class="tg-hero-orbit" fill="none" stroke="#c1ccf8" stroke-width="1">
          <ellipse cx="320" cy="265" rx="302" ry="235" stroke-dasharray="2 6"/>
          <ellipse cx="320" cy="265" rx="${HERO_RX}" ry="${HERO_RY}"/>
          <ellipse cx="320" cy="265" rx="213" ry="166" stroke="#fff" stroke-opacity=".86"/>
          <ellipse cx="320" cy="265" rx="147" ry="114" stroke="#fff"/>
        </g>
        <g class="tg-routes">
          ${conduits.join('')}
          ${pulses.join('')}
        </g>
        <g class="tg-echoes" fill="none" stroke="url(#tg-spectrum)" stroke-width="2">
          <ellipse cx="320" cy="282" rx="104" ry="78" opacity="0"/>
          <ellipse cx="320" cy="282" rx="104" ry="78" opacity="0"/>
        </g>
        <g transform="translate(320 259)" pointer-events="none">
          <ellipse class="tg-shadow" cy="69" rx="127" ry="54" fill="url(#tg-shadow)"/>
          <g id="tg-hero-solana-home">
            <image class="tg-sol" href="/art/sol-tile.webp" x="-120" y="-120" width="240" height="240"/>
            <image class="tg-usdc" href="/art/usdc-tile.webp" x="-120" y="-120" width="240" height="240" clip-path="url(#tg-reveal)"/>
            <g clip-path="url(#tg-surface)">
              <rect class="tg-gleam" x="-172" y="-150" width="48" height="300" transform="rotate(22)" fill="url(#tg-flare)"/>
            </g>
          </g>
        </g>
        <g class="tg-sources">${nodes.join('')}</g>
      </g>
    </svg>
  `;
}

/**
 * Draw the film's strands behind the hero on the existing animation clock.
 * Stopping the orbit also stops the background. A static frame survives
 * reduced motion, unavailable GSAP and tabs that start in the background.
 */
function createHeroLight(canvas) {
  const ctx = canvas?.getContext('2d');
  if (!ctx) return null;
  let lastFrame = -1;
  let turns = 0;
  let spectrum;
  const tau = Math.PI * 2;

  function cubic(t, a, b, c, d) {
    const s = 1 - t;
    return s*s*s*a + 3*s*t*(s*b + t*c) + t*t*t*d;
  }

  function draw(progress) {
    turns = progress;
    const frame = Math.floor(progress * HERO_CYCLE * 24);
    if (!spectrum || frame === lastFrame) return;
    lastFrame = frame;
    const phase = progress * tau;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';

    // Both halves meet with the same tangent. The bright points follow the
    // same cubic as each strand instead of moving in straight lines.
    ctx.strokeStyle = spectrum;
    for (const bank of [0, 1]) {
      for (let i = 0; i < 48; i++) {
        const f = i / 47;
        const offset = phase + f * 1.8 + bank * Math.PI;
        const lift = Math.sin(offset) * .08;
        const start = .74 + f * .31 - bank * .17 + lift;
        const crest = .55 + f * .6 - lift;
        const join = .86 + Math.sin(f * 2.7 + phase) * .084 - .08 * bank;
        const slope = -.19 + Math.cos(offset) * .19 + (bank - f) * .08;
        const finish = .055 + f * .55 + bank * .21 - lift;
        const bend = finish + .52 - bank * .66;
        ctx.beginPath();
        ctx.moveTo(-.02 * w, start * h);
        ctx.bezierCurveTo(.17 * w, crest * h, .22 * w, (join - slope) * h, .42 * w, join * h);
        ctx.bezierCurveTo(.62 * w, (join + slope) * h, .84 * w, bend * h, 1.02 * w, finish * h);
        ctx.globalAlpha = .045 + .07 * f + (i % 15 === 0 ? .14 : 0);
        ctx.lineWidth = Math.max(.95, h / 660);
        ctx.stroke();
        if (i % 4 !== 0) continue;
        const pos = ((progress + f * 1.62 + bank * .14) % 1) * 2;
        const u = pos % 1;
        const x = pos < 1 ? cubic(u, -.02, .17, .22, .42) : cubic(u, .42, .62, .84, 1.02);
        const y = pos < 1 ? cubic(u, start, crest, join - slope, join) : cubic(u, join, join + slope, bend, finish);
        ctx.fillStyle = spectrum;
        ctx.globalAlpha = .85;
        ctx.beginPath();
        ctx.arc(x * w, y * h, h * .0023, 0, tau);
        ctx.fill();
      }
    }

    // Seeded pinpoints stay in place through resizes and at the loop seam.
    for (let i = 1; i < 144; i++) {
      const x = ((i * .754877666) % 1) * w;
      const y = ((i * i * .56984029) % 1) * h;
      const intensity = .5 + Math.sin(phase + i * 4.73) * .5;
      ctx.globalAlpha = .13 + intensity * (i % 7 === 0 ? .66 : .32);
      ctx.fillStyle = i % 3 ? '#b9baff' : '#7fe8ff';
      ctx.beginPath();
      ctx.arc(x, y, (.00065 + (i % 5) * .00034) * h, 0, tau);
      ctx.fill();
    }
  }

  function resize() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2, 2048 / width);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    spectrum = ctx.createLinearGradient(0, 0, canvas.width, 0);
    spectrum.addColorStop(0, '#aa71ff');
    spectrum.addColorStop(.35, '#5437fa');
    spectrum.addColorStop(.65, '#486dff');
    spectrum.addColorStop(1, '#34ffd1');
    lastFrame = -1;
    draw(turns);
  }

  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  if (observer) observer.observe(canvas);
  else window.addEventListener('resize', resize);
  resize();
  return {
    draw,
    destroy() {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
    },
  };
}

/** Keep the marks upright while rotating their paths in elliptical space. */
function buildHeroMotion(gsap, svg, light) {
  const timeline = gsap.timeline({ id: 'turgalium-orbit', paused: true, repeat: -1 });
  const routes = svg.querySelector('.tg-routes');
  const aspect = HERO_RY / HERO_RX;
  const nodes = Array.from(svg.querySelectorAll('.tg-hero-node'), (node) => {
    const { e, f } = node.transform.baseVal.getItem(0).matrix;
    return { node, x: e - HERO_CX, y: (f - HERO_CY) / aspect };
  });
  const orbit = { turns: 0 };
  timeline.to(orbit, {
    turns: 1, duration: HERO_CYCLE, ease: 'none',
    onUpdate() {
      light?.draw(orbit.turns);
      const phase = orbit.turns * Math.PI * 2;
      const degrees = 10 * (1 - Math.cos(phase)) + 5 * Math.sin(phase);
      const cos = Math.cos(degrees * Math.PI / 180);
      const sin = Math.sin(degrees * Math.PI / 180);
      const transform = 'translate(' + HERO_CX + ' ' + HERO_CY + ') scale(1 ' + aspect +
        ') rotate(' + degrees + ') scale(1 ' + (1 / aspect) + ') translate(' + -HERO_CX + ' ' + -HERO_CY + ')';
      routes.setAttribute('transform', transform);
      for (const { node, x, y } of nodes) {
        const cx = HERO_CX + cos * x - sin * y;
        const cy = HERO_CY + (sin * x + cos * y) * aspect;
        node.setAttribute('transform', 'translate(' + cx + ' ' + cy + ')');
      }
    },
  });

  // Stagger the streams in groups, then let them arrive together at each handoff.
  const sources = svg.querySelectorAll('.tg-hero-beacon');
  svg.querySelectorAll('.tg-hero-pulse').forEach((pulse, i) => {
    const trail = pulse.querySelector('.tg-hero-trail');
    const token = pulse.querySelector('.tg-hero-token');
    const path = trail.getAttribute('d');
    const length = trail.getTotalLength();
    const radius = HERO_CHAINS[i].size;
    trail.setAttribute('stroke-dasharray', '52 ' + (length + 56));
    for (const start of [0.05 + (i % 6) * 0.55, 4.33 + (i % 3) * .09, 6.38 + (i % 4) * .48, 9.44 + (i % 3) * .09]) {
      timeline.fromTo(sources[i], { attr: { r: radius }, opacity: .55 }, {
        attr: { r: radius + 17 }, opacity: 0, duration: .86, ease: 'power2.out', immediateRender: false,
      }, start);
      timeline.to(pulse, { opacity: 1, duration: .14 }, start);
      timeline.fromTo(trail, { strokeDashoffset: 52 }, {
        strokeDashoffset: -length, duration: 1.56, ease: 'power1.in', immediateRender: false,
      }, start);
      timeline.to(token, { motionPath: { path }, duration: 1.46, ease: 'power1.in' }, start);
      timeline.to(pulse, { opacity: 0, duration: .18 }, start + 1.17);
    }
  });

  const stack = svg.querySelector('#tg-hero-solana-home');
  const reveal = svg.querySelector('#tg-reveal rect');
  const gleam = svg.querySelector('.tg-gleam');
  timeline.to(stack, { y: -9, duration: 1.5, ease: 'sine.inOut', repeat: 7, yoyo: true }, 0);
  timeline.to(svg.querySelector('.tg-shadow'), { opacity: .69, duration: 1.5, ease: 'sine.inOut', repeat: 7, yoyo: true }, 0);
  for (const [start, edge] of [[5.5, 144], [10.6, -144]]) {
    svg.querySelectorAll('.tg-echoes ellipse').forEach((wave, i) => {
      timeline.fromTo(wave, { attr: { rx: 104, ry: 78 }, opacity: .84 }, {
        attr: { rx: 244, ry: 183 }, opacity: 0, duration: 1.21, ease: 'power2.out', immediateRender: false,
      }, start + i * .16);
    });
    timeline.to(reveal, { attr: { x: edge - 280 }, duration: .94, ease: 'sine.inOut' }, start);
    timeline.to(gleam, { attr: { x: edge - 28 }, duration: .94, ease: 'sine.inOut' }, start);
  }
  return timeline;
}

/**
 * Mounts the Turgalium custom SVG multi-chain convergence hero.
 * Motion is a GSAP timeline loaded lazily from /vendor/gsap.js; it is fully
 * paused (GSAP ticker asleep, zero rAF) while the site shell is hidden, the tab
 * is in the background, or the stage is scrolled off-screen.
 */
export function mountTurgaliumHeroSvg(container) {
  if (!container) {
    return { setActive() {}, setPaused() {}, isRunning() { return false; }, destroy() {} };
  }

  container.innerHTML = buildHeroSvgMarkup();
  const svg = container.querySelector('#turgaliumHeroSvg');
  if (!svg) {
    return { setActive() {}, setPaused() {}, isRunning() { return false; }, destroy() {} };
  }

  const light = createHeroLight(document.getElementById('heroLight'));
  const film = document.getElementById('introDialog');
  const wallet = document.getElementById('walletModalBackdrop');
  const routeLabel = document.createElement('span');
  routeLabel.className = 'hero-route-label';
  routeLabel.setAttribute('aria-hidden', 'true');
  container.append(routeLabel);
  const listeners = [];

  let paused = false;
  let destroyed = false;
  let inView = true;
  let boosted = false;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.tabIndex = 0;
  toggle.hidden = true;
  toggle.className = 'hero-motion-toggle';
  container.append(toggle);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let manualPause = false;
  let inspecting = false;
  let engine = null;
  let motion = null;

  const shouldRun = () =>
    !destroyed && !paused && !film?.open && !manualPause && !inspecting && inView && !document.hidden &&
    (!wallet || wallet.classList.contains('hidden')) &&
    !container.closest('.hidden, [hidden]') && !reduced.matches;

  const syncAnimationState = () => {
    const running = shouldRun();
    svg.classList.toggle('is-paused', !running);
    toggle.hidden = !motion || reduced.matches;
    if (!motion) return;
    if (running) {
      engine.ticker.wake();
      motion.play();
    } else {
      motion.pause();
      if (reduced.matches) motion.time(0);
      // This is the only GSAP scene on the page.
      engine.ticker.sleep();
    }
  };

  const startMotion = async () => {
    if (reduced.matches || motion) return syncAnimationState();
    try {
      const mod = await import('./vendor/gsap.js?v=1');
      if (destroyed || motion || !mod?.gsap) return;
      engine = mod.gsap;
      motion = buildHeroMotion(engine, svg, light);
      motion.timeScale(boosted ? 1.35 : 1);
      svg.setAttribute('data-hero-engine', 'gsap');
    } catch {
      svg.setAttribute('data-hero-engine', 'static');
    } finally {
      syncAnimationState();
    }
  };

  function updateControl() {
    const label = manualPause ? 'Play animation' : 'Pause animation';
    const icon = manualPause ? 'M7 4L20 12L7 20Z' : 'M6 4H10V20H6ZM14 4H18V20H14Z';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="' + icon + '"/></svg>';
  }

  function showRoute(chain) {
    inspecting = Boolean(chain);
    syncAnimationState();
    svg.classList.toggle('has-focus', Boolean(chain));
    svg.querySelectorAll('[data-hero-chain]').forEach((node) => {
      node.classList.toggle('is-active', node.dataset.heroChain === chain?.id);
    });
    routeLabel.textContent = chain ? `${chain.name} → Solana` : '';
  }

  const bind = (target, event, handler) => {
    if (!target) return;
    target.addEventListener(event, handler);
    listeners.push([target, event, handler]);
  };

  // Keep the whole orbit to one Tab stop. A pointer preview must not
  // erase the route someone was inspecting with the keyboard.
  const routeNodes = Array.from(svg.querySelectorAll('.tg-hero-node'));
  let focusedChain = null;
  for (const [i, node] of routeNodes.entries()) {
    const chain = HERO_CHAINS[i];
    bind(node, 'mouseenter', () => showRoute(chain));
    bind(node, 'mouseleave', () => showRoute(focusedChain));
    bind(node, 'focus', () => {
      focusedChain = chain;
      for (const other of routeNodes) other.tabIndex = other === node ? 0 : -1;
      showRoute(chain);
    });
    bind(node, 'blur', () => {
      focusedChain = null;
      showRoute(null);
    });
    bind(node, 'click', () => node.focus());
    bind(node, 'keydown', (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      routeNodes[(i + step + routeNodes.length) % routeNodes.length].focus({ preventScroll: true });
    });
  }

  updateControl();
  bind(toggle, 'click', () => {
    manualPause = !manualPause;
    updateControl();
    syncAnimationState();
  });
  bind(reduced, 'change', startMotion);
  bind(document, 'visibilitychange', syncAnimationState);

  const siteShellEl = document.getElementById('siteShell');
  const mo =
    siteShellEl && typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => syncAnimationState())
      : null;
  if (mo && siteShellEl) {
    mo.observe(siteShellEl, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
    if (wallet) mo.observe(wallet, { attributes: true, attributeFilter: ['class'] });
  }

  const io =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          inView = entries.some((entry) => entry.isIntersecting);
          syncAnimationState();
        })
      : null;
  io?.observe(container);

  syncAnimationState();
  startMotion();

  return {
    setActive(isActive) {
      boosted = Boolean(isActive);
      svg.classList.toggle('is-boosted', boosted);
      motion?.timeScale(boosted ? 1.35 : 1);
    },
    setPaused(isPaused) {
      paused = Boolean(isPaused);
      syncAnimationState();
    },
    isRunning() {
      return Boolean(motion && shouldRun());
    },
    destroy() {
      destroyed = true;
      syncAnimationState();
      motion?.kill();
      light?.destroy();
      toggle.remove();
      routeLabel.remove();
      mo?.disconnect();
      io?.disconnect();
      for (const [target, event, handler] of listeners) {
        target.removeEventListener(event, handler);
      }
      listeners.length = 0;
    },
  };
}
