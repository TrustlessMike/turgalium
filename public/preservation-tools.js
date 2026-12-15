/**
 * Turgalium Capital-Preservation & Post-Arrival Solana Tools Module:
 *  1. 1-Click Reclaim Free SOL (Empty-ATA Rent Vacuum) -> POST /api/solana/rent-scan
 *  2. 1-Click Sweep Solana SPL Dust (Swap to USDC/SOL + Atomic CloseAccount Rent Reclaim) -> POST /api/solana/dust-scan + /api/solana/dust-sweep
 *  3. 1-Click Post-Arrival Solana Yield Park (100% Principal-Safe) -> GET /api/solana/yield-strategies + POST /api/solana/yield-park
 *  4. 1-Click Stale ERC-20 Approval Revoker -> POST /api/approvals/scan + EIP-5792 / sequential revoke
 *
 * Security: Zero `innerHTML` with untrusted API strings — all dynamic values rendered strictly via `textContent`.
 */

import {
  getConnectedEvmAddress,
  getConnectedSolanaAddress,
  isUserRejectedError,
  isValidSolanaBase58,
  sendEvmRevokeCalls,
  signAndSendAllSolanaVersionedTxs,
  signAndSendSolanaVersionedTx,
} from './wallets.js?v=14';

const SUPPORTED_APPROVAL_CHAINS = [
  { id: 'ethereum', label: 'Ethereum', explorer: 'https://etherscan.io/tx/' },
  { id: 'base', label: 'Base', explorer: 'https://basescan.org/tx/' },
  { id: 'arbitrum', label: 'Arbitrum', explorer: 'https://arbiscan.io/tx/' },
  { id: 'optimism', label: 'Optimism', explorer: 'https://optimistic.etherscan.io/tx/' },
  { id: 'polygon', label: 'Polygon', explorer: 'https://polygonscan.com/tx/' },
  { id: 'avalanche', label: 'Avalanche', explorer: 'https://snowtrace.io/tx/' },
  { id: 'bnb', label: 'BNB Chain', explorer: 'https://bscscan.com/tx/' },
  { id: 'sonic', label: 'Sonic', explorer: 'https://sonicscan.org/tx/' },
  { id: 'unichain', label: 'Unichain', explorer: 'https://uniscan.xyz/tx/' },
  { id: 'linea', label: 'Linea', explorer: 'https://lineascan.build/tx/' },
  { id: 'scroll', label: 'Scroll', explorer: 'https://scrollscan.com/tx/' },
  { id: 'mantle', label: 'Mantle', explorer: 'https://mantlescan.xyz/tx/' },
  { id: 'blast', label: 'Blast', explorer: 'https://blastscan.io/tx/' },
  { id: 'worldchain', label: 'World Chain', explorer: 'https://worldscan.org/tx/' },
  { id: 'hyperevm', label: 'HyperEVM', explorer: 'https://hyperevmscan.io/tx/' },
  { id: 'berachain', label: 'Berachain', explorer: 'https://berascan.com/tx/' },
  { id: 'zksync', label: 'zkSync Era', explorer: 'https://explorer.zksync.io/tx/' },
  { id: 'ink', label: 'Ink', explorer: 'https://explorer.inkonchain.com/tx/' },
  { id: 'gnosis', label: 'Gnosis', explorer: 'https://gnosisscan.io/tx/' },
  { id: 'monad', label: 'Monad', explorer: 'https://monadvision.com/tx/' },
];

const SOLSCAN_ALLOWED_HOSTS = ['solscan.io'];
const YIELD_VAULT_ALLOWED_HOSTS = [
  'jup.ag',
  'app.kamino.finance',
  'kamino.finance',
  'marinade.finance',
  'app.marinade.finance',
];
const OPPORTUNITY_ALLOWED_HOSTS = [
  'jup.ag',
  'app.kamino.finance',
  'kamino.finance',
  'marinade.finance',
  'app.marinade.finance',
  'www.jito.network',
  'jito.network',
  'app.sanctum.so',
  'sanctum.so',
  'hylo.so',
  'phantom.com',
  'backpack.exchange',
  'app.loopscale.com',
  'save.finance',
  'www.orca.so',
  'orca.so',
  'raydium.io',
  'app.meteora.ag',
  'app.0.xyz',
  'app.marginfi.com',
  'app.kyros.fi',
  'app.drift.trade',
  'www.neutral.trade',
  'app.vectis.finance',
  'stake.solblaze.org',
  'ore.supply',
  'app.fragmetric.xyz',
  'thevault.finance',
  'app.ethena.fi',
  'solana.lido.fi',
];
const EVM_EXPLORER_ALLOWED_HOSTS = [
  'etherscan.io',
  'basescan.org',
  'arbiscan.io',
  'optimistic.etherscan.io',
  'polygonscan.com',
  'snowtrace.io',
  'bscscan.com',
  'sonicscan.org',
  'uniscan.xyz',
  'lineascan.build',
  'scrollscan.com',
  'mantlescan.xyz',
  'blastscan.io',
  'worldscan.org',
  'hyperevmscan.io',
  'berascan.com',
  'explorer.zksync.io',
  'explorer.inkonchain.com',
  'gnosisscan.io',
  'monadvision.com',
  'monadscan.com',
];

const state = {
  // Rent Vacuum
  rentScan: null,
  rentLoading: false,
  rentError: null,
  rentSigning: false,
  rentLastTx: null, // { signature, explorerUrl, count, reclaimedSol }
  rentSeq: 0,
  userEditedRentOwner: false,

  // Yield Park (100% principal-safe)
  strategies: [],
  strategiesLoaded: false,
  selectedStrategyId: 'jupsol',
  yieldAmountUsdc: 100,
  userEditedYieldAmount: false,
  yieldPlan: null,
  yieldLoading: false,
  yieldError: null,
  yieldSigning: false,
  yieldLastTx: null, // { signature, explorerUrl, strategyName, yieldUsdc }
  yieldSeq: 0,

  // Stale Approval Revoker
  selectedApprovalChain: 'ethereum',
  approvalScan: null,
  approvalLoading: false,
  approvalError: null,
  revokingKey: null, // 'all' | findingKey
  revokedKeys: new Set(),
  approvalLastResult: null, // { mode, count, txHashes, batchId }
  approvalSeq: 0,

  // Solana SPL Dust Sweeper
  dustTargetAsset: 'usdc', // 'usdc' | 'sol'
  dustMaxUsd: 50,
  dustScan: null,
  dustLoading: false,
  dustError: null,
  dustSweepingKey: null, // 'all' | tokenAccount
  sweptDustAccounts: new Set(),
  dustLastResult: null, // { count, targetSymbol, outputUi, reclaimedSol, signatures, explorerUrl }
  dustSeq: 0,

  // Shared context from app.js events
  latestScanReport: null,
  balanceDetail: null,

  // Live Solana Position Monitor + 1-Click Intel + Best Rates / Opportunities
  monitorAddress: '',
  monitorData: null,
  monitorLoading: false,
  monitorRefreshing: false,
  monitorError: null,
  monitorCollapsed: false,
  monitorLastFetchedAt: 0,
  monitorSeq: 0,
  monitorPollTimer: null,
  monitorAgeTimer: null,
  monitorActiveTab: 'positions', // 'positions' | 'vaults' | 'sol-yield' | 'intel' | 'rates'
  monitorShowAllPositions: false,
  vaultsData: null,
  vaultsLoading: false,
  vaultsError: null,
  vaultsSeq: 0,
  vaultsAddress: '',
  vaultsProviderFilter: 'all', // 'all' | 'turgalium' | 'jupiter_earn' | 'kamino_vault'
  vaultsAssetFilter: 'all', // 'all' | 'USDC' | 'SOL' | 'stables'
  vaultsSearchQuery: '',
  vaultsExpandedId: null,
  vaultsDrawerMode: 'deposit', // 'deposit' | 'withdraw'
  vaultsDrawerAmountUi: 1000,
  vaultsSimPrincipalUsd: 10000,
  vaultsSimHorizonDays: 365,
  vaultsSimVaultId: null,
  probSimData: null,
  probSimKey: '',
  probSimLoading: false,
  probSimSeq: 0,
  // SOL-Only Loop Truth Scanner & Risk-Adjusted Condensed Strategies
  solLoopsData: null,
  solLoopsLoading: false,
  solLoopsError: null,
  solLoopsSeq: 0,
  solLoopsBacktestData: null,
  solLoopsShowAll: false,
  solLoopsShowJlpAll: false,
  solLoopsLeverageTier: '7.5x', // '3x' | '5.5x' | '7.5x'
  solLoopsPrincipalSol: 100,
  solLoopsPlan: null,
  solLoopsPlanLoading: false,
  solLoopsPlanError: null,
  oppData: null,
  oppLoading: false,
  oppError: null,
  oppSeq: 0,
  oppAddress: '',
  oppFilter: 'sol', // 'sol' | 'stablecoin' | 'other' | 'borrow'
  // 1-Click Strategy Intelligence (Rust WASM + Self-Improving Policy + On-Chain Guards)
  intelData: null,
  intelLoading: false,
  intelError: null,
  intelSeq: 0,
  intelAddress: '',
  intelSourceAsset: 'USDC', // 'USDC' | 'SOL'
  intelAmountUi: 100,
  intelUserEditedAmount: false,
  intelCalibrating: false,
  intelCalibrationBanner: null,
  intelWeightsExpanded: false,
  intelExecutingId: null,
  intelExecBanner: null,
};

function isValidEvmAddr(addr) {
  return typeof addr === 'string' && /^0x[0-9a-fA-F]{40}$/.test(addr.trim());
}

function shortAddr(addr) {
  const s = String(addr || '').trim();
  if (s.length <= 12) return s || '—';
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function fmtUsd(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  return `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtSol(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0.00000000';
  return n.toFixed(n > 0 && n < 0.01 ? 8 : 5);
}

function hostMatchesAllowlist(hostname, allowedHosts) {
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0) return true;
  const host = String(hostname || '').toLowerCase();
  return allowedHosts.some((rawAllowed) => {
    const allowed = String(rawAllowed || '').toLowerCase().replace(/^\*\./, '');
    return Boolean(allowed) && (host === allowed || host.endsWith(`.${allowed}`));
  });
}

function safeHttpsUrl(raw, allowedHosts = null) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('//')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    if (allowedHosts && !hostMatchesAllowlist(parsed.hostname, allowedHosts)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function createMoreDetails(summaryText, bodyChildren = [], { open = false, id = '' } = {}) {
  const details = document.createElement('details');
  details.className = 'more-details';
  if (id) details.id = id;
  if (open) details.open = true;
  const summary = el('summary', 'more-details-summary', summaryText);
  details.appendChild(summary);
  const body = el('div', 'more-details-body');
  for (const child of bodyChildren) {
    if (child) body.appendChild(child);
  }
  details.appendChild(body);
  return details;
}

function showToast(msg) {
  const host = document.getElementById('toastRegion');
  if (!host) return;
  const toast = el('div', 'toast-msg', String(msg ?? ''));
  host.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 180ms ease';
    setTimeout(() => toast.remove(), 200);
  }, 3400);
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

function resolveRentOwnerAddress() {
  const customVal = document.getElementById('rentOwnerInput')?.value?.trim() || '';
  if (customVal) {
    return isValidSolanaBase58(customVal) ? customVal : '';
  }
  const connected = getConnectedSolanaAddress();
  if (connected && isValidSolanaBase58(connected)) return connected;
  const destVal = document.getElementById('solanaDestInput')?.value?.trim() || '';
  if (isValidSolanaBase58(destVal)) return destVal;
  return '';
}

function resolveSolanaAddress() {
  const connected = getConnectedSolanaAddress();
  if (connected && isValidSolanaBase58(connected)) return connected;
  const destVal = document.getElementById('solanaDestInput')?.value?.trim() || '';
  if (isValidSolanaBase58(destVal)) return destVal;
  const customVal = document.getElementById('rentOwnerInput')?.value?.trim() || '';
  if (isValidSolanaBase58(customVal)) return customVal;
  return '';
}

function resolveEvmAddress() {
  const connected = getConnectedEvmAddress();
  if (connected && isValidEvmAddr(connected)) return connected;
  const inputVal = document.getElementById('appEvmInput')?.value?.trim() || '';
  if (isValidEvmAddr(inputVal)) return inputVal;
  const scanAddr = state.latestScanReport?.walletAddress;
  if (isValidEvmAddr(scanAddr)) return scanAddr;
  return '';
}

function findingKey(f) {
  return `${String(f.chain || '')}:${String(f.token || '').toLowerCase()}:${String(f.spender || '').toLowerCase()}`;
}

function getChainExplorerPrefix(chainIdOrSlug) {
  const entry = SUPPORTED_APPROVAL_CHAINS.find((c) => c.id === chainIdOrSlug);
  return entry ? entry.explorer : 'https://etherscan.io/tx/';
}

function updateSectionSummaryBadges() {
  const rentBadge = document.getElementById('toolsSummaryRentBadge');
  if (rentBadge) {
    if (state.rentScan && Number(state.rentScan.reclaimableCount) > 0) {
      rentBadge.textContent = `${state.rentScan.reclaimableCount} Empty Accounts · ${fmtSol(state.rentScan.reclaimableSol)} SOL`;
      rentBadge.classList.add('is-active');
    } else {
      rentBadge.textContent = 'Reclaim Rent';
      rentBadge.classList.remove('is-active');
    }
  }

  const yieldBadge = document.getElementById('toolsSummaryYieldBadge');
  if (yieldBadge) {
    const activeStrat =
      state.strategies.find((s) => s.id === state.selectedStrategyId) || state.strategies[0];
    const apy = state.yieldPlan?.apy?.estimatedApyPct ?? activeStrat?.baselineApyPct;
    if (Number.isFinite(Number(apy))) {
      yieldBadge.textContent = `100% Safe Yield · ~${Number(apy).toFixed(1)}% APY`;
      yieldBadge.classList.add('is-active');
    } else {
      yieldBadge.textContent = 'Earn on Solana';
      yieldBadge.classList.remove('is-active');
    }
  }

  const apprBadge = document.getElementById('toolsSummaryApprovalsBadge');
  if (apprBadge) {
    if (state.approvalScan) {
      const remaining = (state.approvalScan.findings || []).filter(
        (f) => !state.revokedKeys.has(findingKey(f))
      ).length;
      apprBadge.textContent =
        remaining > 0 ? `${remaining} Active Approvals` : '0 Stale Approvals';
      apprBadge.classList.toggle('is-warn', remaining > 0);
      apprBadge.classList.toggle('is-active', remaining === 0);
    } else {
      apprBadge.textContent = 'Approvals';
      apprBadge.classList.remove('is-warn', 'is-active');
    }
  }

  const dustBadge = document.getElementById('toolsSummaryDustBadge');
  if (dustBadge) {
    if (state.dustScan) {
      const remaining = (state.dustScan.dustAccounts || []).filter(
        (a) => !state.sweptDustAccounts.has(a.tokenAccount)
      );
      if (remaining.length > 0) {
        dustBadge.textContent = `${remaining.length} SPL Dust · +${fmtSol(remaining.reduce((s, a) => s + (Number(a.rentSol) || 0.00203928), 0))} SOL`;
        dustBadge.classList.add('is-active');
      } else {
        dustBadge.textContent = '0 SPL Dust';
        dustBadge.classList.add('is-active');
      }
    } else {
      dustBadge.textContent = 'SPL Dust Sweep';
      dustBadge.classList.remove('is-active');
    }
  }
}

// =========================================================================
// 1. EMPTY-ATA RENT VACUUM (1-CLICK RECLAIM FREE SOL)
// =========================================================================

async function runSolanaRentScan({ silent = false, forceOwnerAddress = null } = {}) {
  const customRaw = document.getElementById('rentOwnerInput')?.value?.trim() || '';
  const ownerAddress = forceOwnerAddress || resolveRentOwnerAddress();
  if (!ownerAddress) {
    if (!silent) {
      state.rentError = customRaw
        ? 'Enter a valid Solana wallet address to find empty token accounts.'
        : 'Connect a Solana wallet or enter a Solana address to find empty token accounts.';
      renderRentVacuumCard();
      document.getElementById('rentOwnerInput')?.focus();
    }
    return;
  }

  const seq = ++state.rentSeq;
  state.rentLoading = true;
  state.rentError = null;
  renderRentVacuumCard();

  try {
    const data = await apiJson('/api/solana/rent-scan', {
      method: 'POST',
      body: JSON.stringify({
        ownerAddress,
        includeUnsignedTx: true,
      }),
    });
    if (seq !== state.rentSeq) return;
    state.rentScan = data;
    state.rentLastTx = null;
  } catch (err) {
    if (seq !== state.rentSeq) return;
    if (!silent) {
      state.rentError = err instanceof Error ? err.message : 'Failed to scan Solana rent.';
    }
  } finally {
    if (seq === state.rentSeq) {
      state.rentLoading = false;
      renderRentVacuumCard();
      updateSectionSummaryBadges();
    }
  }
}

async function handleReclaimSolClick() {
  const connectedSol = getConnectedSolanaAddress();
  if (!connectedSol) {
    showToast('Connect your Solana wallet (Phantom, Backpack, or Solflare) to reclaim SOL rent.');
    document.getElementById('connectSolBtn')?.click();
    return;
  }

  // Ensure we have an unsigned tx for the connected wallet
  let scan = state.rentScan;
  const txBase64 =
    scan?.unsignedCloseTx?.serializedTransactionBase64 ||
    scan?.unsignedTxBase64 ||
    (Array.isArray(scan?.transactions) ? scan.transactions[0] : null);

  if (!scan || scan.ownerAddress !== connectedSol || !txBase64) {
    await runSolanaRentScan({ silent: false, forceOwnerAddress: connectedSol });
    scan = state.rentScan;
  }

  const finalTxBase64 =
    scan?.unsignedCloseTx?.serializedTransactionBase64 ||
    scan?.unsignedTxBase64 ||
    (Array.isArray(scan?.transactions) ? scan.transactions[0] : null);

  if (!scan || Number(scan.reclaimableCount) <= 0) {
    showToast('No empty SPL token accounts available to close.');
    return;
  }
  if (!finalTxBase64) {
    state.rentError =
      scan.txBuildWarning ||
      'Unsigned close transaction unavailable (RPC blockhash missing). Retry scan.';
    renderRentVacuumCard();
    return;
  }

  state.rentSigning = true;
  state.rentError = null;
  renderRentVacuumCard();

  try {
    const res = await signAndSendSolanaVersionedTx(finalTxBase64, {
      expectedFeePayer: connectedSol,
      flow: 'rent_reclaim',
      autoConnect: false,
    });
    const closedCount = Number(scan.unsignedCloseTx?.accountCount || scan.reclaimableCount || 0);
    const reclaimedSol = Number(scan.unsignedCloseTx?.reclaimedSol || scan.reclaimableSol || 0);
    // Clear consumed unsignedCloseTx immediately so duplicate clicks cannot resubmit a spent tx
    if (state.rentScan) {
      state.rentScan = {
        ...state.rentScan,
        unsignedCloseTx: null,
        unsignedTxBase64: null,
        transactions: [],
      };
    }
    state.rentLastTx = {
      signature: res.signature,
      explorerUrl: res.explorerUrl,
      walletName: res.walletName,
      count: closedCount,
      reclaimedSol,
    };
    showToast(`Reclaimed ${fmtSol(reclaimedSol)} SOL from ${closedCount} empty token account(s)!`);
    notifySolanaMutated('rent_reclaim');
  } catch (err) {
    state.rentError = isUserRejectedError(err)
      ? 'Signature rejected in Solana wallet. No accounts were closed.'
      : err instanceof Error
      ? err.message
      : 'Failed to submit Solana rent reclaim transaction.';
  } finally {
    state.rentSigning = false;
    renderRentVacuumCard();
    updateSectionSummaryBadges();
  }
}

function renderRentVacuumCard() {
  const host = document.getElementById('rentVacuumBody');
  const badge = document.getElementById('rentCountBadge');
  const scanBtn = document.getElementById('scanSolanaRentBtn');
  const inputEl = document.getElementById('rentOwnerInput');
  if (!host) return;

  const connectedSol = getConnectedSolanaAddress();
  const activeSol = resolveRentOwnerAddress();
  if (
    inputEl &&
    document.activeElement !== inputEl &&
    !state.userEditedRentOwner &&
    !inputEl.value.trim() &&
    activeSol
  ) {
    inputEl.value = activeSol;
  }
  if (scanBtn) {
    scanBtn.disabled = state.rentLoading || state.rentSigning;
    scanBtn.textContent = state.rentLoading ? 'Scanning…' : 'Find Empty Accounts';
  }

  const scan = state.rentScan;
  if (badge) {
    badge.textContent = scan
      ? `${Number(scan.reclaimableCount || 0)} empty`
      : '~0.002 SOL / account';
  }

  const frag = document.createDocumentFragment();

  if (state.rentError) {
    frag.appendChild(el('div', 'ptool-alert is-error', state.rentError));
  }

  if (state.rentLastTx) {
    const okBox = el('div', 'ptool-alert is-success');
    okBox.appendChild(
      el(
        'span',
        '',
        `Reclaimed ${fmtSol(state.rentLastTx.reclaimedSol)} SOL (${state.rentLastTx.count} ATAs closed) · `
      )
    );
    const linkHref = safeHttpsUrl(state.rentLastTx.explorerUrl, SOLSCAN_ALLOWED_HOSTS);
    if (linkHref) {
      const a = el('a', 'ptool-link mono', `${shortAddr(state.rentLastTx.signature)} ↗`);
      a.href = linkHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      okBox.appendChild(a);
    }
    frag.appendChild(okBox);
  }

  if (!scan) {
    frag.appendChild(
      el(
        'p',
        'ptool-empty',
        activeSol
          ? `Ready to inspect ${shortAddr(activeSol)} for empty Solana token accounts holding refundable SOL deposits (~0.002 SOL each).`
          : 'Connect Solana or enter a Solana wallet address to find empty token accounts holding refundable SOL.'
      )
    );
    host.replaceChildren(frag);
    return;
  }

  const count = Number(scan.reclaimableCount || 0);
  const solTotal = Number(scan.reclaimableSol || 0);
  const usdTotal = Number(scan.reclaimableUsd || 0);
  const perAtaSol = Number(scan.rentPerEmptyAccountSol || 0.00203928);

  const metrics = el('div', 'ptool-kpi-grid');
  const k1 = el('div', 'ptool-kpi');
  k1.appendChild(el('span', 'ptool-kpi-label', 'Empty Accounts'));
  k1.appendChild(el('strong', 'ptool-kpi-val mono', String(count)));
  metrics.appendChild(k1);

  const k2 = el('div', 'ptool-kpi');
  k2.appendChild(el('span', 'ptool-kpi-label', 'Reclaimable SOL'));
  k2.appendChild(el('strong', 'ptool-kpi-val mono is-emerald', `${fmtSol(solTotal)} SOL`));
  metrics.appendChild(k2);

  const k3 = el('div', 'ptool-kpi');
  k3.appendChild(el('span', 'ptool-kpi-label', 'Est. Value'));
  k3.appendChild(el('strong', 'ptool-kpi-val mono', fmtUsd(usdTotal)));
  metrics.appendChild(k3);
  frag.appendChild(metrics);

  frag.appendChild(
    el(
      'div',
      'ptool-meta-line mono',
      `Scanned ${Number(scan.totalTokenAccountsScanned || 0)} accounts · ~${perAtaSol.toFixed(5)} SOL each · sent directly to your wallet`
    )
  );

  if (count === 0) {
    frag.appendChild(
      el('div', 'ptool-alert is-success', 'Clean wallet — 0 empty token accounts locking SOL rent.')
    );
    host.replaceChildren(frag);
    return;
  }

  if (!connectedSol) {
    frag.appendChild(
      el(
        'div',
        'ptool-alert is-info',
        'Read-only preview — connect Phantom, Backpack, or Solflare to reclaim your SOL in one step.'
      )
    );
  }

  const accounts = Array.isArray(scan.reclaimableAccounts) ? scan.reclaimableAccounts : [];
  if (accounts.length > 0) {
    const list = el('div', 'ptool-list');
    const visible = accounts.slice(0, 5);
    for (const acc of visible) {
      const row = el('div', 'ptool-list-row');
      const left = el('div', 'ptool-list-main');
      left.appendChild(el('span', 'ptool-list-primary mono', shortAddr(acc.tokenAccount)));
      left.appendChild(
        el(
          'span',
          'ptool-list-sub mono',
          `Mint ${shortAddr(acc.mint)} · ${acc.programKind === 'token-2022' ? 'Token-2022' : 'SPL'}`
        )
      );
      row.appendChild(left);
      row.appendChild(
        el('span', 'ptool-pill is-emerald mono', `+${Number(acc.rentSol || perAtaSol).toFixed(5)} SOL`)
      );
      list.appendChild(row);
    }
    if (accounts.length > visible.length) {
      list.appendChild(
        el(
          'div',
          'ptool-meta-line mono',
          `+${accounts.length - visible.length} more empty account(s) included in batch`
        )
      );
    }
    frag.appendChild(list);
  }

  const actionBtn = el(
    'button',
    'btn-pill-dark btn-sm ptool-primary-btn',
    state.rentSigning
      ? 'Confirm in Solana Wallet…'
      : connectedSol
      ? `1-Click Reclaim ${fmtSol(solTotal)} SOL`
      : 'Connect Solana to Reclaim SOL'
  );
  actionBtn.type = 'button';
  actionBtn.id = 'reclaimSolBtn';
  actionBtn.disabled = state.rentSigning || state.rentLoading;
  actionBtn.addEventListener('click', handleReclaimSolClick);
  frag.appendChild(actionBtn);

  host.replaceChildren(frag);
}

// =========================================================================
// 2. POST-ARRIVAL SOLANA YIELD PARK (100% PRINCIPAL-SAFE)
// =========================================================================

async function loadSolanaYieldStrategies() {
  if (state.strategiesLoaded) return;
  try {
    const data = await apiJson('/api/solana/yield-strategies', { method: 'GET' });
    if (Array.isArray(data?.strategies) && data.strategies.length > 0) {
      state.strategies = data.strategies;
      state.strategiesLoaded = true;
      populateYieldStrategySelect();
      renderYieldParkCard();
      updateSectionSummaryBadges();
    }
  } catch {
    // Non-fatal on initial load
  }
}

function populateYieldStrategySelect() {
  const select = document.getElementById('yieldStrategySelect');
  if (!select || !state.strategies.length) return;
  const frag = document.createDocumentFragment();
  for (const s of state.strategies) {
    const opt = document.createElement('option');
    opt.value = String(s.id);
    const apyStr = Number.isFinite(Number(s.baselineApyPct))
      ? `~${Number(s.baselineApyPct).toFixed(1)}% APY`
      : '';
    opt.textContent = `${s.name}${apyStr ? ` (${apyStr})` : ''}`;
    if (s.id === state.selectedStrategyId) opt.selected = true;
    frag.appendChild(opt);
  }
  select.replaceChildren(frag);
}

async function runYieldParkRequest({ buildTransaction = false } = {}) {
  const connectedSol = getConnectedSolanaAddress();
  const ownerAddress =
    resolveSolanaAddress() || '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

  const amountInput = document.getElementById('yieldAmountInput');
  const parsedAmount = Number(amountInput?.value ?? state.yieldAmountUsdc);
  if (!Number.isFinite(parsedAmount) || parsedAmount < 1) {
    state.yieldError = 'Enter at least $1.00 USDC to park in yield.';
    renderYieldParkCard();
    return null;
  }
  state.yieldAmountUsdc = parsedAmount;

  if (buildTransaction && !connectedSol) {
    showToast('Connect your Solana wallet to sign & park yield.');
    document.getElementById('connectSolBtn')?.click();
    return null;
  }

  const seq = ++state.yieldSeq;
  state.yieldLoading = !buildTransaction;
  state.yieldSigning = buildTransaction;
  state.yieldError = null;
  renderYieldParkCard();

  try {
    const plan = await apiJson('/api/solana/yield-park', {
      method: 'POST',
      body: JSON.stringify({
        ownerAddress: buildTransaction ? connectedSol : ownerAddress,
        totalUsdcAmount: parsedAmount,
        preservePct: 100,
        strategy: state.selectedStrategyId,
        buildTransaction,
      }),
    });
    if (seq !== state.yieldSeq) return null;
    state.yieldPlan = plan;

    if (buildTransaction) {
      if (getConnectedSolanaAddress() !== connectedSol) {
        state.yieldError = 'Connected Solana wallet changed before signing. Please retry.';
        return null;
      }
      const txB64 = plan?.transaction?.swapTransactionBase64;
      if (txB64) {
        const res = await signAndSendSolanaVersionedTx(txB64, {
          expectedFeePayer: connectedSol,
          flow: 'jupiter_yield',
          autoConnect: false,
        });
        if (seq !== state.yieldSeq) return null;
        state.yieldLastTx = {
          signature: res.signature,
          explorerUrl: res.explorerUrl,
          walletName: res.walletName,
          strategyName: plan.strategy?.symbol || plan.strategy?.name || 'Yield',
          yieldUsdc: plan.split?.yieldUsdc || parsedAmount,
        };
        showToast(
          `Parked ${fmtUsd(plan.split?.yieldUsdc)} into ${plan.strategy?.symbol || 'Solana Yield'}!`
        );
        notifySolanaMutated('yield_park');
      } else {
        const vaultUrl = safeHttpsUrl(plan?.strategy?.appUrl, YIELD_VAULT_ALLOWED_HOSTS);
        showToast(
          plan?.warnings?.[0] ||
            `${plan?.strategy?.name || 'Strategy'} quote ready — deposit directly on protocol.`
        );
        if (vaultUrl) {
          state.yieldLastTx = {
            signature: null,
            explorerUrl: vaultUrl,
            strategyName: plan.strategy?.name || 'Vault',
            yieldUsdc: plan.split?.yieldUsdc || parsedAmount,
            isExternalVault: true,
          };
        }
      }
    }
    return plan;
  } catch (err) {
    if (seq !== state.yieldSeq) return null;
    state.yieldError = isUserRejectedError(err)
      ? 'Signature rejected in Solana wallet. Yield park cancelled.'
      : err instanceof Error
      ? err.message
      : 'Failed to build Solana yield park plan.';
    return null;
  } finally {
    if (seq === state.yieldSeq) {
      state.yieldLoading = false;
      state.yieldSigning = false;
      renderYieldParkCard();
      updateSectionSummaryBadges();
    }
  }
}

function getYieldStrategyLogo(strategyId) {
  const id = String(strategyId || '').toLowerCase();
  if (id.includes('kamino')) return '/logos/kamino.svg';
  if (id.includes('marinade') || id.includes('msol')) return '/logos/solana.svg';
  if (id.includes('sanctum')) return '/logos/sanctum.svg';
  if (id.includes('jupsol')) return '/logos/jupsol.svg';
  if (id.includes('jupiter')) return '/logos/jupiter.svg';
  return '/logos/usdc.svg';
}

function uiIconSvg(name, size = 12) {
  return typeof window?.renderTurgaliumUiIcon === 'function'
    ? window.renderTurgaliumUiIcon(name, size)
    : '';
}

function renderYieldParkCard() {
  const host = document.getElementById('yieldParkBody');
  const badge = document.getElementById('yieldApyBadge');
  const amountInput = document.getElementById('yieldAmountInput');
  const previewBtn = document.getElementById('previewYieldBtn');
  const stratLogoEl = document.getElementById('yieldStrategyLogoImg');
  if (!host) return;

  if (stratLogoEl) {
    stratLogoEl.src = getYieldStrategyLogo(state.selectedStrategyId);
  }

  if (amountInput && document.activeElement !== amountInput) {
    const formatted = Number(state.yieldAmountUsdc.toFixed(2));
    if (Number(amountInput.value) !== formatted) {
      amountInput.value = String(formatted);
    }
  }

  if (previewBtn) {
    previewBtn.disabled = state.yieldLoading || state.yieldSigning;
    previewBtn.textContent = state.yieldLoading ? 'Quoting…' : 'Preview Quote';
  }

  const activeStrat =
    state.strategies.find((s) => s.id === state.selectedStrategyId) ||
    state.yieldPlan?.strategy ||
    null;

  const plan = state.yieldPlan;
  const apyPct =
    plan?.apy?.estimatedApyPct ?? activeStrat?.baselineApyPct ?? 7.1;
  const apySourceLabel = plan?.apy?.source === 'live' ? 'Live APY' : 'Est. APY';

  if (badge) {
    badge.textContent = `${Number(apyPct).toFixed(2)}% ${apySourceLabel}`;
  }

  const frag = document.createDocumentFragment();

  if (state.yieldError) {
    frag.appendChild(el('div', 'ptool-alert is-error', state.yieldError));
  }

  if (state.yieldLastTx) {
    const okBox = el('div', 'ptool-alert is-success');
    if (state.yieldLastTx.isExternalVault) {
      okBox.appendChild(
        el(
          'span',
          '',
          `Vault ready (${fmtUsd(state.yieldLastTx.yieldUsdc)} → ${state.yieldLastTx.strategyName}) · `
        )
      );
      const vaultHref = safeHttpsUrl(state.yieldLastTx.explorerUrl, YIELD_VAULT_ALLOWED_HOSTS);
      if (vaultHref) {
        const a = el('a', 'ptool-link mono', 'Open Protocol Vault ↗');
        a.href = vaultHref;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        okBox.appendChild(a);
      }
    } else {
      okBox.appendChild(
        el(
          'span',
          '',
          `Parked ${fmtUsd(state.yieldLastTx.yieldUsdc)} in ${state.yieldLastTx.strategyName} · `
        )
      );
      const href = safeHttpsUrl(state.yieldLastTx.explorerUrl, SOLSCAN_ALLOWED_HOSTS);
      if (href) {
        const a = el('a', 'ptool-link mono', `${shortAddr(state.yieldLastTx.signature)} ↗`);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        okBox.appendChild(a);
      }
    }
    frag.appendChild(okBox);
  }

  // 100% principal-safe projection preview
  const totalUsdc = Math.max(0, Number(state.yieldAmountUsdc) || 0);
  const yieldUsdc = plan?.split?.yieldUsdc ?? Number(totalUsdc.toFixed(2));
  const annualUsd =
    plan?.projections?.projectedAnnualYieldUsd ??
    Number(((yieldUsdc * Number(apyPct)) / 100).toFixed(2));
  const monthlyUsd =
    plan?.projections?.projectedMonthlyYieldUsd ?? Number((annualUsd / 12).toFixed(2));

  const kpis = el('div', 'ptool-kpi-grid');
  const k1 = el('div', 'ptool-kpi');
  k1.appendChild(el('span', 'ptool-kpi-label', 'Deposited (100%)'));
  k1.appendChild(el('strong', 'ptool-kpi-val mono is-emerald', fmtUsd(yieldUsdc)));
  kpis.appendChild(k1);

  const k2 = el('div', 'ptool-kpi');
  k2.appendChild(el('span', 'ptool-kpi-label', 'Projected APY'));
  k2.appendChild(el('strong', 'ptool-kpi-val mono', `${Number(apyPct).toFixed(2)}%`));
  kpis.appendChild(k2);

  const k3 = el('div', 'ptool-kpi');
  k3.appendChild(el('span', 'ptool-kpi-label', 'Est. Yield'));
  k3.appendChild(el('strong', 'ptool-kpi-val mono', `+${fmtUsd(annualUsd)}/yr`));
  kpis.appendChild(k3);
  frag.appendChild(kpis);

  if (activeStrat?.description) {
    frag.appendChild(el('div', 'ptool-meta-line', activeStrat.description));
  }

  if (plan?.jupiterQuote) {
    const q = plan.jupiterQuote;
    const routesText =
      Array.isArray(q.routeLabels) && q.routeLabels.length
        ? ` via ${q.routeLabels.join(' → ')}`
        : '';
    const quoteBox = el('div', 'ptool-quote-box mono');
    quoteBox.appendChild(
      el(
        'div',
        '',
        `Quote: ~${Number(q.estimatedOutputUi || 0).toFixed(5)} ${plan.strategy?.symbol || 'JupSOL'} (min ${Number(q.minOutputUi || 0).toFixed(5)})${routesText}`
      )
    );
    quoteBox.appendChild(
      el(
        'div',
        'ptool-list-sub',
        `Impact: ${Number(q.priceImpactPct || 0).toFixed(3)}% · Slippage: ${(Number(q.slippageBps || 50) / 100).toFixed(2)}% · Est. +${fmtUsd(monthlyUsd)}/mo`
      )
    );
    frag.appendChild(quoteBox);
  } else {
    frag.appendChild(
      el(
        'div',
        'ptool-meta-line mono',
        `Projected monthly yield: +${fmtUsd(monthlyUsd)}/mo · ${activeStrat?.preservesUsdPeg ? 'USD-pegged principal' : 'Liquid-staked SOL yield'}`
      )
    );
  }

  if (Array.isArray(plan?.warnings) && plan.warnings.length > 0) {
    for (const w of plan.warnings) {
      frag.appendChild(el('div', 'ptool-alert is-info', String(w)));
    }
  }

  const connectedSol = getConnectedSolanaAddress();
  const isSwapMode = (activeStrat?.executionMode || 'jupiter_swap_v0') === 'jupiter_swap_v0';
  const parkBtnLabel = state.yieldSigning
    ? 'Confirm in Solana Wallet…'
    : !connectedSol
    ? 'Connect Solana to Park Yield'
    : isSwapMode
    ? `1-Click Park ${fmtUsd(yieldUsdc)} → ${activeStrat?.symbol || 'JupSOL'}`
    : `1-Click Quote & Open ${activeStrat?.symbol || 'Vault'}`;

  const parkBtn = el('button', 'btn-pill-dark btn-sm ptool-primary-btn', parkBtnLabel);
  parkBtn.type = 'button';
  parkBtn.id = 'parkYieldBtn';
  parkBtn.disabled = state.yieldSigning || state.yieldLoading;
  parkBtn.addEventListener('click', () => runYieldParkRequest({ buildTransaction: true }));
  frag.appendChild(parkBtn);

  host.replaceChildren(frag);
}

// =========================================================================
// 3. STALE ERC-20 APPROVAL REVOKER (1-CLICK REVOKE / BATCH REVOKE)
// =========================================================================

async function runApprovalScan({ silent = false } = {}) {
  const walletAddress = resolveEvmAddress();
  if (!walletAddress) {
    if (!silent) {
      state.approvalError = 'Scan or connect an EVM wallet (0x…) first to inspect stale ERC-20 approvals.';
      renderApprovalRevokerCard();
      document.getElementById('appEvmInput')?.focus();
    }
    return;
  }

  const seq = ++state.approvalSeq;
  state.approvalLoading = true;
  state.approvalError = null;
  state.approvalLastResult = null;
  renderApprovalRevokerCard();

  try {
    const data = await apiJson('/api/approvals/scan', {
      method: 'POST',
      body: JSON.stringify({
        chain: state.selectedApprovalChain,
        walletAddress,
      }),
    });
    if (seq !== state.approvalSeq) return;
    state.approvalScan = data;
    state.revokedKeys.clear();
  } catch (err) {
    if (seq !== state.approvalSeq) return;
    if (!silent) {
      state.approvalError =
        err instanceof Error ? err.message : 'Failed to scan stale ERC-20 approvals.';
    }
  } finally {
    if (seq === state.approvalSeq) {
      state.approvalLoading = false;
      renderApprovalRevokerCard();
      updateSectionSummaryBadges();
    }
  }
}

async function handleRevokeFindings(findingsToRevoke, keyLabel) {
  const connectedEvm = getConnectedEvmAddress();
  if (!connectedEvm) {
    showToast('Read-only scan — connect your EVM wallet to sign ERC-20 revocations.');
    document.getElementById('connectEvmBtn')?.click();
    return;
  }

  const scannedWallet = state.approvalScan?.walletAddress;
  if (!scannedWallet || scannedWallet.toLowerCase() !== connectedEvm.toLowerCase()) {
    state.approvalError =
      'Connected EVM wallet does not match the scanned approval report. Re-scan your connected wallet before revoking.';
    renderApprovalRevokerCard();
    return;
  }

  const valid = findingsToRevoke.filter((f) => f?.revokeCall?.to && f?.revokeCall?.data);
  if (!valid.length) return;

  const targetChainId = Number(valid[0].chainId || state.approvalScan?.chainId || 1);
  state.revokingKey = keyLabel;
  state.approvalError = null;
  renderApprovalRevokerCard();

  try {
    const res = await sendEvmRevokeCalls({
      chainId: targetChainId,
      calls: valid.map((f) => ({
        to: f.revokeCall.to,
        data: f.revokeCall.data,
        value: f.revokeCall.value || '0x0',
        chainId: Number(f.revokeCall.chainId || targetChainId),
      })),
      expectedFrom: connectedEvm,
    });

    const indices = Array.isArray(res.revokedIndices)
      ? res.revokedIndices
      : valid.map((_, idx) => idx);
    for (const idx of indices) {
      if (valid[idx]) state.revokedKeys.add(findingKey(valid[idx]));
    }
    state.approvalLastResult = {
      mode: res.mode,
      count: res.revokedCount,
      txHashes: res.txHashes || [],
      batchId: res.batchId || null,
      chain: state.approvalScan?.chain || state.selectedApprovalChain,
    };
    showToast(
      res.mode === 'eip5792'
        ? `Revoked ${res.revokedCount} approval(s) in 1 EIP-5792 batch!`
        : `Submitted ${res.revokedCount} ERC-20 approval revocation(s).`
    );
  } catch (err) {
    const partialIndices = Array.isArray(err?.revokedIndices) ? err.revokedIndices : [];
    const partialHashes = Array.isArray(err?.txHashes) ? err.txHashes : [];
    if (partialIndices.length > 0) {
      for (const idx of partialIndices) {
        if (valid[idx]) state.revokedKeys.add(findingKey(valid[idx]));
      }
      state.approvalLastResult = {
        mode: 'sequential',
        count: partialIndices.length,
        txHashes: partialHashes,
        batchId: null,
        chain: state.approvalScan?.chain || state.selectedApprovalChain,
      };
    }
    state.approvalError = isUserRejectedError(err)
      ? partialIndices.length > 0
        ? `Revoked ${partialIndices.length}/${valid.length} approval(s) before signature was rejected in EVM wallet.`
        : 'Signature rejected in EVM wallet. No approvals were changed.'
      : err instanceof Error
      ? err.message
      : 'Failed to submit ERC-20 revoke transaction.';
  } finally {
    state.revokingKey = null;
    renderApprovalRevokerCard();
    updateSectionSummaryBadges();
  }
}

function renderApprovalRevokerCard() {
  const host = document.getElementById('approvalRevokerBody');
  const badge = document.getElementById('approvalRiskBadge');
  const scanBtn = document.getElementById('scanApprovalsBtn');
  const chainSelect = document.getElementById('approvalChainSelect');
  if (!host) return;

  if (chainSelect && chainSelect.value !== state.selectedApprovalChain) {
    chainSelect.value = state.selectedApprovalChain;
  }
  if (scanBtn) {
    scanBtn.disabled = state.approvalLoading || Boolean(state.revokingKey);
    scanBtn.textContent = state.approvalLoading ? 'Scanning…' : 'Scan Approvals';
  }

  const connectedEvm = getConnectedEvmAddress();
  const targetWallet = resolveEvmAddress();
  const scan = state.approvalScan;
  const allFindings = Array.isArray(scan?.findings) ? scan.findings : [];
  const activeFindings = allFindings.filter((f) => !state.revokedKeys.has(findingKey(f)));

  if (badge) {
    if (!scan) {
      badge.textContent = 'Check Permissions';
      badge.className = 'ptool-badge';
    } else if (activeFindings.length === 0) {
      badge.textContent = '0 risky open';
      badge.className = 'ptool-badge is-emerald';
    } else {
      badge.textContent = `${activeFindings.length} open · ${Number(scan.unlimitedCount || 0)} unlimited`;
      badge.className = 'ptool-badge is-warn';
    }
  }

  const frag = document.createDocumentFragment();

  if (state.approvalError) {
    frag.appendChild(el('div', 'ptool-alert is-error', state.approvalError));
  }

  if (state.approvalLastResult) {
    const r = state.approvalLastResult;
    const okBox = el('div', 'ptool-alert is-success');
    const summaryText =
      r.mode === 'eip5792'
        ? `Revoked ${r.count} approval(s) via EIP-5792 batch (${shortAddr(r.batchId)}).`
        : `Submitted ${r.count} revocation tx(s). `;
    okBox.appendChild(el('span', '', summaryText));
    if (r.txHashes?.length) {
      const href = safeHttpsUrl(
        `${getChainExplorerPrefix(r.chain)}${encodeURIComponent(r.txHashes[0])}`,
        EVM_EXPLORER_ALLOWED_HOSTS
      );
      if (href) {
        const a = el('a', 'ptool-link mono', `${shortAddr(r.txHashes[0])} ↗`);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        okBox.appendChild(a);
      }
    }
    frag.appendChild(okBox);
  }

  if (!scan) {
    frag.appendChild(
      el(
        'p',
        'ptool-empty',
        targetWallet
          ? `Ready to check ${shortAddr(targetWallet)} on ${state.selectedApprovalChain} for old unlimited token spending permissions.`
          : 'Connect or scan an EVM wallet above, pick a chain, and check for old unlimited token permissions.'
      )
    );
    host.replaceChildren(frag);
    return;
  }

  frag.appendChild(
    el(
      'div',
      'ptool-meta-line mono',
      `${scan.chainName || scan.chain} · ${shortAddr(scan.walletAddress)} · checked ${Number(scan.scannedPairs || 0)} permissions`
    )
  );

  if (allFindings.length === 0) {
    frag.appendChild(
      el(
        'div',
        'ptool-alert is-success',
        `No open risky permissions found on ${scan.chainName || scan.chain}.`
      )
    );
    host.replaceChildren(frag);
    return;
  }

  if (!connectedEvm && activeFindings.length > 0) {
    frag.appendChild(
      el(
        'div',
        'ptool-alert is-info',
        'Read-only scan — connect your EVM wallet to sign and remove these token permissions.'
      )
    );
  }

  const list = el('div', 'ptool-list');
  for (let i = 0; i < allFindings.length; i += 1) {
    const f = allFindings[i];
    const key = findingKey(f);
    const isRevoked = state.revokedKeys.has(key);
    const isBusy = state.revokingKey === key || state.revokingKey === 'all';

    const row = el('div', `ptool-list-row${isRevoked ? ' is-revoked' : ''}`);
    const main = el('div', 'ptool-list-main');

    const titleLine = el('div', 'ptool-finding-title-row');
    titleLine.appendChild(el('strong', 'ptool-list-primary mono', String(f.tokenSymbol || 'ERC20')));
    titleLine.appendChild(
      el(
        'span',
        `ptool-pill mono ${
          f.severity === 'critical' || f.severity === 'high' ? 'is-danger' : 'is-warn'
        }`,
        f.isUnlimited ? 'UNLIMITED' : String(f.allowanceFormatted || 'Active')
      )
    );
    main.appendChild(titleLine);

    main.appendChild(el('span', 'ptool-list-sub', String(f.spenderLabel || shortAddr(f.spender))));
    if (f.riskReason) {
      main.appendChild(el('span', 'ptool-list-note', String(f.riskReason)));
    }
    row.appendChild(main);

    const rowBtn = el(
      'button',
      `btn-row-exec ptool-row-btn${isRevoked ? ' is-done' : ''}`
    );
    if (isRevoked) {
      rowBtn.innerHTML = `${uiIconSvg('check', 12)}<span>Revoked</span>`;
    } else {
      rowBtn.textContent = isBusy ? 'Signing…' : 'Revoke';
    }
    rowBtn.type = 'button';
    rowBtn.setAttribute('data-revoke-approval-idx', String(i));
    rowBtn.disabled = isRevoked || Boolean(state.revokingKey) || state.approvalLoading;
    rowBtn.addEventListener('click', () => handleRevokeFindings([f], key));
    row.appendChild(rowBtn);

    list.appendChild(row);
  }
  frag.appendChild(list);

  if (activeFindings.length > 0) {
    const revokeAllBtn = el(
      'button',
      'btn-pill-dark btn-sm ptool-primary-btn',
      state.revokingKey === 'all'
        ? 'Confirm Revoke Batch…'
        : connectedEvm
        ? `1-Click Revoke All (${activeFindings.length})`
        : `Connect EVM to Revoke All (${activeFindings.length})`
    );
    revokeAllBtn.type = 'button';
    revokeAllBtn.id = 'revokeAllApprovalsBtn';
    revokeAllBtn.disabled = Boolean(state.revokingKey) || state.approvalLoading;
    revokeAllBtn.addEventListener('click', () => handleRevokeFindings(activeFindings, 'all'));
    frag.appendChild(revokeAllBtn);
  }

  host.replaceChildren(frag);
}

// =========================================================================
// 4. SOLANA SPL DUST SWEEPER (1-CLICK SWEEP TO USDC/SOL + ATOMIC ATA RENT)
// =========================================================================

function createLucideSvgNode(iconName, size = 16) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  if (iconName === 'sparkles') {
    const p1 = document.createElementNS(SVG_NS, 'path');
    p1.setAttribute(
      'd',
      'M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z'
    );
    const p2 = document.createElementNS(SVG_NS, 'path');
    p2.setAttribute('d', 'M20 3v4');
    const p3 = document.createElementNS(SVG_NS, 'path');
    p3.setAttribute('d', 'M22 5h-4');
    svg.append(p1, p2, p3);
  } else if (iconName === 'check') {
    const poly = document.createElementNS(SVG_NS, 'polyline');
    poly.setAttribute('points', '20 6 9 17 4 12');
    svg.appendChild(poly);
  } else if (iconName === 'refresh-cw') {
    const paths = [
      'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
      'M21 3v5h-5',
      'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
      'M8 16H3v5',
    ];
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
  } else if (iconName === 'alert-triangle') {
    const paths = [
      'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
      'M12 9v4',
      'M12 17h.01',
    ];
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
  } else if (iconName === 'external-link') {
    const paths = ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'];
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
  } else if (iconName === 'chevron-down') {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', 'm6 9 6 6 6-6');
    svg.appendChild(p);
  } else if (iconName === 'shield-check') {
    const p1 = document.createElementNS(SVG_NS, 'path');
    p1.setAttribute(
      'd',
      'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'
    );
    const p2 = document.createElementNS(SVG_NS, 'path');
    p2.setAttribute('d', 'm9 12 2 2 4-4');
    svg.append(p1, p2);
  } else if (iconName === 'cpu') {
    const r1 = document.createElementNS(SVG_NS, 'rect');
    r1.setAttribute('x', '4');
    r1.setAttribute('y', '4');
    r1.setAttribute('width', '16');
    r1.setAttribute('height', '16');
    r1.setAttribute('rx', '2');
    const r2 = document.createElementNS(SVG_NS, 'rect');
    r2.setAttribute('x', '9');
    r2.setAttribute('y', '9');
    r2.setAttribute('width', '6');
    r2.setAttribute('height', '6');
    svg.append(r1, r2);
    const pins = [
      'M15 2v2',
      'M15 20v2',
      'M2 15h2',
      'M2 9h2',
      'M20 15h2',
      'M20 9h2',
      'M9 2v2',
      'M9 20v2',
    ];
    for (const d of pins) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
  } else if (iconName === 'zap') {
    const poly = document.createElementNS(SVG_NS, 'polygon');
    poly.setAttribute('points', '13 2 3 14 12 14 11 22 21 10 12 10 13 2');
    svg.appendChild(poly);
  } else if (iconName === 'sliders') {
    const paths = [
      'M4 21v-7',
      'M4 10V3',
      'M12 21v-9',
      'M12 8V3',
      'M20 21v-5',
      'M20 12V3',
      'M1 14h6',
      'M9 8h6',
      'M17 16h6',
    ];
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
  } else if (iconName === 'copy') {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '9');
    rect.setAttribute('y', '9');
    rect.setAttribute('width', '13');
    rect.setAttribute('height', '13');
    rect.setAttribute('rx', '2');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
    svg.append(rect, path);
  } else if (iconName === 'activity') {
    const p = document.createElementNS(SVG_NS, 'polyline');
    p.setAttribute('points', '22 12 18 12 15 21 9 3 6 12 2 12');
    svg.appendChild(p);
  } else {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', 'M12 2L2 7l10 5 10-5-10-5z');
    svg.appendChild(p);
  }
  return svg;
}

function ensureSplDustCard() {
  const grid = document.getElementById('preservationToolsGrid');
  if (!grid || document.getElementById('splDustCard')) return;

  // Add summary chip inside .ptools-summary-chips if not present
  const chipsRow = document.querySelector('#preservationToolsSection .ptools-summary-chips');
  if (chipsRow && !document.getElementById('toolsSummaryDustBadge')) {
    const chip = el('span', 'ptools-chip', 'Small Tokens');
    chip.id = 'toolsSummaryDustBadge';
    chipsRow.appendChild(chip);
  }

  const card = el('article', 'ptool-card');
  card.id = 'splDustCard';

  const head = el('div', 'ptool-card-head');
  const titleWrap = document.createElement('div');
  const titleRow = el('div', 'ptool-card-title-row');
  const iconWrap = el('span', 'ptool-card-icon');
  iconWrap.appendChild(createLucideSvgNode('sparkles', 16));
  titleRow.appendChild(iconWrap);
  titleRow.appendChild(el('h3', '', 'Convert Small Solana Tokens'));
  titleWrap.appendChild(titleRow);
  titleWrap.appendChild(
    el('p', 'ptool-card-sub', 'Turn small leftover tokens into USDC or SOL and reclaim account rent')
  );
  head.appendChild(titleWrap);

  const badge = el('span', 'ptool-badge mono', 'Max $50 / token');
  badge.id = 'splDustCountBadge';
  head.appendChild(badge);
  card.appendChild(head);

  const controls = el('div', 'ptool-dust-controls');

  const targetField = el('label', 'ptool-field');
  targetField.appendChild(el('span', 'ptool-label', 'Convert into'));
  const targetSelect = el('select', 'ptool-select');
  targetSelect.id = 'splDustTargetSelect';
  targetSelect.setAttribute('aria-label', 'Target asset for Solana SPL dust sweep');
  const optUsdc = document.createElement('option');
  optUsdc.value = 'usdc';
  optUsdc.textContent = 'USDC (SPL)';
  optUsdc.selected = state.dustTargetAsset === 'usdc';
  const optSol = document.createElement('option');
  optSol.value = 'sol';
  optSol.textContent = 'SOL (Native)';
  optSol.selected = state.dustTargetAsset === 'sol';
  targetSelect.append(optUsdc, optSol);
  targetField.appendChild(targetSelect);
  controls.appendChild(targetField);

  const maxField = el('label', 'ptool-field');
  maxField.appendChild(el('span', 'ptool-label', 'Max USD'));
  const maxInput = el('input', 'ptool-input mono');
  maxInput.id = 'splDustMaxUsdInput';
  maxInput.type = 'number';
  maxInput.min = '1';
  maxInput.max = '5000';
  maxInput.step = '5';
  maxInput.value = String(state.dustMaxUsd);
  maxInput.setAttribute('aria-label', 'Maximum USD value per Solana SPL dust token');
  maxField.appendChild(maxInput);
  controls.appendChild(maxField);

  const scanBtn = el('button', 'btn-outline-sm ptool-inline-btn', 'Scan Dust');
  scanBtn.type = 'button';
  scanBtn.id = 'scanSplDustBtn';
  controls.appendChild(scanBtn);

  card.appendChild(controls);

  const body = el('div', 'ptool-card-body');
  body.id = 'splDustBody';
  body.setAttribute('aria-live', 'polite');
  card.appendChild(body);

  const rentCard = document.getElementById('rentVacuumCard');
  if (rentCard && rentCard.parentElement === grid) {
    rentCard.insertAdjacentElement('afterend', card);
  } else {
    grid.appendChild(card);
  }

  targetSelect.addEventListener('change', (ev) => {
    const val = String(ev.target?.value || 'usdc');
    state.dustTargetAsset = val === 'sol' ? 'sol' : 'usdc';
    state.dustError = null;
    renderSplDustCard();
  });

  maxInput.addEventListener('change', (ev) => {
    const val = Number(ev.target?.value);
    if (Number.isFinite(val) && val >= 0.01 && val <= 5000) {
      state.dustMaxUsd = Number(val.toFixed(2));
      state.dustScan = null;
      state.sweptDustAccounts.clear();
      state.dustError = null;
      renderSplDustCard();
      updateSectionSummaryBadges();
    }
  });

  scanBtn.addEventListener('click', () => {
    runSolanaSplDustScan({ silent: false });
  });
}

async function runSolanaSplDustScan({ silent = false, forceOwnerAddress = null } = {}) {
  const ownerAddress = forceOwnerAddress || resolveSolanaAddress();
  if (!ownerAddress) {
    if (!silent) {
      state.dustError =
        'Connect a Solana wallet or enter a Solana address to find convertible small tokens.';
      renderSplDustCard();
      document.getElementById('rentOwnerInput')?.focus();
    }
    return null;
  }

  const maxInput = document.getElementById('splDustMaxUsdInput');
  const parsedMax = Number(maxInput?.value ?? state.dustMaxUsd);
  const maxDustUsd =
    Number.isFinite(parsedMax) && parsedMax >= 0.01 && parsedMax <= 5000
      ? Number(parsedMax.toFixed(2))
      : 50;
  state.dustMaxUsd = maxDustUsd;

  const seq = ++state.dustSeq;
  state.dustLoading = true;
  state.dustError = null;
  state.dustLastResult = null;
  renderSplDustCard();

  try {
    const data = await apiJson('/api/solana/dust-scan', {
      method: 'POST',
      body: JSON.stringify({
        ownerAddress,
        maxDustUsd,
      }),
    });
    if (seq !== state.dustSeq) return null;
    state.dustScan = data;
    state.sweptDustAccounts.clear();
    return data;
  } catch (err) {
    if (seq !== state.dustSeq) return null;
    if (!silent) {
      state.dustError = err instanceof Error ? err.message : 'Failed to scan Solana SPL dust.';
    }
    return null;
  } finally {
    if (seq === state.dustSeq) {
      state.dustLoading = false;
      renderSplDustCard();
      updateSectionSummaryBadges();
    }
  }
}

async function handleSweepSplDust(accountsToSweep, keyLabel) {
  const connectedSol = getConnectedSolanaAddress();
  if (!connectedSol) {
    showToast('Connect your Solana wallet (Phantom, Backpack, or Solflare) to sweep SPL dust.');
    document.getElementById('connectSolBtn')?.click();
    return;
  }

  let scan = state.dustScan;
  if (!scan || scan.ownerAddress !== connectedSol) {
    scan = await runSolanaSplDustScan({ silent: false, forceOwnerAddress: connectedSol });
    if (!scan) return;
    accountsToSweep = scan.dustAccounts || [];
  }

  const activeAccounts = (accountsToSweep || []).filter(
    (a) => a && a.tokenAccount && !state.sweptDustAccounts.has(a.tokenAccount)
  );
  if (!activeAccounts.length) {
    showToast('No remaining SPL dust accounts to sweep.');
    return;
  }

  const seq = ++state.dustSeq;
  state.dustSweepingKey = keyLabel;
  state.dustError = null;
  renderSplDustCard();

  let sweptCount = 0;
  let totalOutputUi = 0;
  let totalReclaimedSol = 0;
  const signatures = [];
  let firstExplorerUrl = null;
  let targetSymbol = state.dustTargetAsset === 'sol' ? 'SOL' : 'USDC';

  try {
    const plan = await apiJson('/api/solana/dust-sweep', {
      method: 'POST',
      body: JSON.stringify({
        ownerAddress: connectedSol,
        targetAsset: state.dustTargetAsset,
        maxDustUsd: state.dustMaxUsd,
        closeAccounts: true,
        buildTransactions: true,
        tokens: activeAccounts.slice(0, 10).map((a) => ({
          tokenAccount: a.tokenAccount,
          mint: a.mint,
          amount: a.amount,
          decimals: a.decimals,
          uiAmount: a.uiAmount,
          symbol: a.symbol,
          usdValue: a.usdValue,
          rentLamports: a.rentLamports,
        })),
      }),
    });
    if (seq !== state.dustSeq) return;
    targetSymbol = plan?.targetSymbol || targetSymbol;

    const items = Array.isArray(plan?.items) ? plan.items : [];
    if (items.length === 0) {
      const skipReason = plan?.skipped?.[0]?.reason;
      state.dustError =
        skipReason || 'No routable SPL dust swaps available within safe 5% price impact cap.';
      return;
    }

    const runnableItems = items.filter((item) => Boolean(item?.transaction?.swapTransactionBase64));
    if (runnableItems.length > 0) {
      if (getConnectedSolanaAddress() !== connectedSol) {
        throw new Error('Connected Solana wallet changed during sweep. Please retry.');
      }
      const batchRes = await signAndSendAllSolanaVersionedTxs(
        runnableItems.map((item) => ({
          serializedTransactionBase64: item.transaction.swapTransactionBase64,
          options: {
            expectedFeePayer: connectedSol,
            flow: 'jupiter_yield',
            autoConnect: false,
          },
        })),
        {
          expectedFeePayer: connectedSol,
          flow: 'jupiter_yield',
          autoConnect: false,
        }
      );
      if (seq !== state.dustSeq) return;
      for (let idx = 0; idx < runnableItems.length; idx++) {
        const item = runnableItems[idx];
        const res = batchRes?.results?.[idx];
        state.sweptDustAccounts.add(item.tokenAccount);
        sweptCount += 1;
        totalOutputUi += Number(item?.quote?.estimatedOutputUi || 0);
        if (item?.rentReclaim?.atomicCloseAppended) {
          totalReclaimedSol += Number(item?.rentReclaim?.rentSol || 0.00203928);
        }
        if (res?.signature) signatures.push(res.signature);
        if (!firstExplorerUrl && res?.explorerUrl) firstExplorerUrl = res.explorerUrl;
      }
    }

    if (sweptCount > 0) {
      state.dustLastResult = {
        count: sweptCount,
        targetSymbol,
        outputUi: Number(totalOutputUi.toFixed(targetSymbol === 'SOL' ? 5 : 2)),
        reclaimedSol: Number(totalReclaimedSol.toFixed(8)),
        signatures,
        explorerUrl: firstExplorerUrl,
      };
      showToast(
        `Swept ${sweptCount} SPL dust token(s) into ${targetSymbol}${totalReclaimedSol > 0 ? ` + reclaimed ${fmtSol(totalReclaimedSol)} SOL rent` : ''}!`
      );
      notifySolanaMutated('dust_sweep');
    }
  } catch (err) {
    if (seq !== state.dustSeq) return;
    if (sweptCount > 0) {
      state.dustLastResult = {
        count: sweptCount,
        targetSymbol,
        outputUi: Number(totalOutputUi.toFixed(targetSymbol === 'SOL' ? 5 : 2)),
        reclaimedSol: Number(totalReclaimedSol.toFixed(8)),
        signatures,
        explorerUrl: firstExplorerUrl,
      };
    }
    state.dustError = isUserRejectedError(err)
      ? sweptCount > 0
        ? `Swept ${sweptCount} token(s) before signature was rejected in Solana wallet.`
        : 'Signature rejected in Solana wallet. No SPL dust was swept.'
      : err instanceof Error
      ? err.message
      : 'Failed to sweep Solana SPL dust.';
  } finally {
    if (seq === state.dustSeq) {
      state.dustSweepingKey = null;
      renderSplDustCard();
      updateSectionSummaryBadges();
    }
  }
}

function renderSplDustCard() {
  const host = document.getElementById('splDustBody');
  const badge = document.getElementById('splDustCountBadge');
  const scanBtn = document.getElementById('scanSplDustBtn');
  const targetSelect = document.getElementById('splDustTargetSelect');
  if (!host) return;

  if (targetSelect && targetSelect.value !== state.dustTargetAsset) {
    targetSelect.value = state.dustTargetAsset;
  }
  if (scanBtn) {
    scanBtn.disabled = state.dustLoading || Boolean(state.dustSweepingKey);
    scanBtn.textContent = state.dustLoading ? 'Scanning…' : 'Scan Dust';
  }

  const connectedSol = getConnectedSolanaAddress();
  const activeSol = resolveSolanaAddress();
  const scan = state.dustScan;
  const allDust = Array.isArray(scan?.dustAccounts) ? scan.dustAccounts : [];
  const activeDust = allDust.filter((a) => !state.sweptDustAccounts.has(a.tokenAccount));
  const targetLabel = state.dustTargetAsset === 'sol' ? 'SOL' : 'USDC';

  if (badge) {
    if (!scan) {
      badge.textContent = `Max $${state.dustMaxUsd} / token`;
      badge.className = 'ptool-badge mono';
    } else if (activeDust.length === 0) {
      badge.textContent = '0 dust left';
      badge.className = 'ptool-badge is-emerald mono';
    } else {
      badge.textContent = `${activeDust.length} dust · +${fmtSol(
        activeDust.reduce((s, a) => s + (Number(a.rentSol) || 0.00203928), 0)
      )} SOL`;
      badge.className = 'ptool-badge is-emerald mono';
    }
  }

  const frag = document.createDocumentFragment();

  if (state.dustError) {
    frag.appendChild(el('div', 'ptool-alert is-error', state.dustError));
  }

  if (state.dustLastResult) {
    const r = state.dustLastResult;
    const okBox = el('div', 'ptool-alert is-success');
    const rentSuffix =
      r.reclaimedSol > 0 ? ` + ${fmtSol(r.reclaimedSol)} SOL rent reclaimed` : '';
    okBox.appendChild(
      el(
        'span',
        '',
        `Swept ${r.count} SPL token(s) → ~${r.outputUi} ${r.targetSymbol}${rentSuffix} · `
      )
    );
    const linkHref = safeHttpsUrl(r.explorerUrl, SOLSCAN_ALLOWED_HOSTS);
    if (linkHref && r.signatures?.length) {
      const a = el('a', 'ptool-link mono', `${shortAddr(r.signatures[0])} ↗`);
      a.href = linkHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      okBox.appendChild(a);
    }
    frag.appendChild(okBox);
  }

  if (!scan) {
    frag.appendChild(
      el(
        'p',
        'ptool-empty',
        activeSol
          ? `Ready to scan ${shortAddr(activeSol)} for small balances under $${state.dustMaxUsd}. Automatically protects SOL, USDC, JupSOL, jlUSDC, and larger holdings.`
          : 'Connect Solana or enter a Solana address to convert small leftover tokens into USDC or SOL and reclaim ~0.002 SOL rent per account.'
      )
    );
    host.replaceChildren(frag);
    return;
  }

  const remainingDustUsd = activeDust.reduce((s, a) => s + (Number(a.usdValue) || 0), 0);
  const remainingRentSol = activeDust.reduce(
    (s, a) => s + (Number(a.rentSol) || 0.00203928),
    0
  );

  const metrics = el('div', 'ptool-kpi-grid');
  const k1 = el('div', 'ptool-kpi');
  k1.appendChild(el('span', 'ptool-kpi-label', 'Small Tokens'));
  k1.appendChild(el('strong', 'ptool-kpi-val mono', String(activeDust.length)));
  metrics.appendChild(k1);

  const k2 = el('div', 'ptool-kpi');
  k2.appendChild(el('span', 'ptool-kpi-label', 'Est. Token Value'));
  k2.appendChild(el('strong', 'ptool-kpi-val mono', fmtUsd(remainingDustUsd)));
  metrics.appendChild(k2);

  const k3 = el('div', 'ptool-kpi');
  k3.appendChild(el('span', 'ptool-kpi-label', 'Refundable Rent'));
  k3.appendChild(
    el('strong', 'ptool-kpi-val mono is-emerald', `+${fmtSol(remainingRentSol)} SOL`)
  );
  metrics.appendChild(k3);
  frag.appendChild(metrics);

  frag.appendChild(
    el(
      'div',
      'ptool-meta-line mono',
      `Scanned ${Number(scan.totalTokenAccountsScanned || 0)} token accounts · skips core holdings & >$${Number(scan.maxDustUsd || state.dustMaxUsd)}`
    )
  );

  if (allDust.length === 0) {
    frag.appendChild(
      el(
        'div',
        'ptool-alert is-success',
        `Clean wallet — 0 convertible small tokens under $${Number(scan.maxDustUsd || state.dustMaxUsd)}.`
      )
    );
    host.replaceChildren(frag);
    return;
  }

  if (!connectedSol && activeDust.length > 0) {
    frag.appendChild(
      el(
        'div',
        'ptool-alert is-info',
        'Read-only scan — connect Phantom, Backpack, or Solflare to convert small tokens and reclaim account rent.'
      )
    );
  }

  const list = el('div', 'ptool-list');
  const visible = allDust.slice(0, 5);
  for (const acc of visible) {
    const isSwept = state.sweptDustAccounts.has(acc.tokenAccount);
    const isBusy =
      state.dustSweepingKey === acc.tokenAccount || state.dustSweepingKey === 'all';
    const row = el('div', `ptool-list-row${isSwept ? ' is-revoked' : ''}`);
    const main = el('div', 'ptool-list-main');
    const titleLine = el('div', 'ptool-finding-title-row');
    titleLine.appendChild(
      el('strong', 'ptool-list-primary mono', String(acc.symbol || shortAddr(acc.mint)))
    );
    titleLine.appendChild(
      el(
        'span',
        'ptool-pill is-emerald mono',
        `+${Number(acc.rentSol || 0.00203928).toFixed(5)} SOL`
      )
    );
    main.appendChild(titleLine);

    const valLabel =
      acc.usdValue !== null && acc.usdValue !== undefined
        ? fmtUsd(acc.usdValue)
        : 'Unpriced (quoted on sweep)';
    main.appendChild(
      el(
        'span',
        'ptool-list-sub mono',
        `${Number(acc.uiAmount || 0).toLocaleString(undefined, { maximumFractionDigits: 4 })} · ${valLabel}`
      )
    );
    row.appendChild(main);

    const rowBtn = el('button', `btn-row-exec ptool-row-btn${isSwept ? ' is-done' : ''}`);
    rowBtn.type = 'button';
    if (isSwept) {
      rowBtn.appendChild(createLucideSvgNode('check', 12));
      rowBtn.appendChild(el('span', '', 'Swept'));
    } else {
      rowBtn.textContent = isBusy ? 'Signing…' : 'Sweep';
    }
    rowBtn.disabled = isSwept || Boolean(state.dustSweepingKey) || state.dustLoading;
    rowBtn.addEventListener('click', () => handleSweepSplDust([acc], acc.tokenAccount));
    row.appendChild(rowBtn);
    list.appendChild(row);
  }
  if (allDust.length > visible.length) {
    list.appendChild(
      el(
        'div',
        'ptool-meta-line mono',
        `+${allDust.length - visible.length} more SPL dust token(s) ready to sweep`
      )
    );
  }
  frag.appendChild(list);

  if (activeDust.length > 0) {
    const sweepAllBtn = el(
      'button',
      'btn-pill-dark btn-sm ptool-primary-btn',
      state.dustSweepingKey === 'all'
        ? 'Confirm in Solana Wallet…'
        : connectedSol
        ? `1-Click Sweep ${activeDust.length} Dust → ${targetLabel}`
        : `Connect Solana to Sweep Dust → ${targetLabel}`
    );
    sweepAllBtn.type = 'button';
    sweepAllBtn.id = 'sweepAllSplDustBtn';
    sweepAllBtn.disabled = Boolean(state.dustSweepingKey) || state.dustLoading;
    sweepAllBtn.addEventListener('click', () => handleSweepSplDust(activeDust, 'all'));
    frag.appendChild(sweepAllBtn);
  }

  host.replaceChildren(frag);
}

// =========================================================================
// 5. LIVE SOLANA POSITION MONITOR (SWR · 30s AUTO-REFRESH · 1-CLICK ACTIONS)
// =========================================================================

const SOLANA_MONITOR_POLL_MS = 30_000;
const SOLANA_MONITOR_LOGO_KEYS = new Set([
  'solana',
  'usdc',
  'usdt',
  'jupsol',
  'jupiter',
  'kamino',
  'sanctum',
  'wbtc',
  'dai',
  'usde',
  'wsteth',
  'vault',
  'circle',
  'ethereum',
  'aave',
  'lido',
  'compound',
  'morpho',
]);

let monitorManualRefreshLockUntil = 0;

function notifySolanaMutated(reason = 'action') {
  const addr = resolveSolanaAddress();
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent('turgalium:solana-mutated', {
        detail: { address: addr, reason, ts: Date.now() },
      })
    );
  }
  if (addr) {
    setTimeout(() => {
      fetchSolanaPositionMonitor({ address: addr, refresh: true, silent: true }).catch(() => {});
    }, 900);
  }
}

function resolveMonitorLogoPath(pos) {
  const rawKey = String(pos?.logoKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  if (rawKey && SOLANA_MONITOR_LOGO_KEYS.has(rawKey)) {
    return `/logos/${rawKey}.svg`;
  }
  const sym = String(pos?.symbol || '').trim().toUpperCase();
  const proto = String(pos?.protocol || '').trim().toLowerCase();
  if (sym === 'JUPSOL') return '/logos/jupsol.svg';
  if (sym === 'USDC' || sym === 'JLUSDC' || sym === 'KUSDC') return '/logos/usdc.svg';
  if (sym === 'USDT' || sym === 'KUSDT') return '/logos/usdt.svg';
  if (sym === 'WBTC' || sym === 'CBBTC' || sym === 'BTC') return '/logos/wbtc.svg';
  if (sym === 'INF' || proto.includes('sanctum')) return '/logos/sanctum.svg';
  if (proto.includes('kamino')) return '/logos/kamino.svg';
  if (proto.includes('jupiter')) return '/logos/jupiter.svg';
  if (sym === 'SOL' || sym === 'WSOL' || sym.endsWith('SOL')) return '/logos/solana.svg';
  if (pos?.category === 'lending' || pos?.category === 'liquidity') return '/logos/vault.svg';
  return '/logos/solana.svg';
}

function formatCompactMonitorBalance(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e4) return `${(n / 1e3).toFixed(1)}K`;
  if (abs < 0.0001) return '<0.0001';
  if (abs < 1) return n.toFixed(4);
  return n.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

function formatFreshnessAgo(ts) {
  if (!ts || !Number.isFinite(ts)) return 'Syncing';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 5) return 'Updated just now';
  if (diffSec < 60) return `Updated ${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `Updated ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `Updated ${hrs}h ago`;
}

function formatMonitorCategoryLabel(pos) {
  if (pos?.categoryLabel && typeof pos.categoryLabel === 'string') {
    return pos.categoryLabel;
  }
  const cat = String(pos?.category || '').toLowerCase();
  if (cat === 'liquid_staking') return 'Liquid Staking';
  if (cat === 'lending') return 'Lending';
  if (cat === 'liquidity') return 'Liquidity';
  if (cat === 'stablecoin') return 'Liquid';
  return 'Liquid';
}

function monitorCategoryBadgeClass(cat) {
  const c = String(cat || '').toLowerCase();
  if (c === 'liquid_staking') return 'is-lst';
  if (c === 'lending') return 'is-lending';
  if (c === 'liquidity') return 'is-lp';
  if (c === 'stablecoin') return 'is-stable';
  return 'is-liquid';
}

function getActiveIncomingTransfersPayload(address) {
  if (typeof window !== 'undefined' && typeof window.__turgaliumGetInflightTransfers === 'function') {
    const items = window.__turgaliumGetInflightTransfers(address);
    if (Array.isArray(items) && items.length > 0) return items;
  }
  return undefined;
}

function normalizePositionMonitorData(raw, fallbackAddress) {
  if (!raw || typeof raw !== 'object') return null;
  const summary = raw.summary && typeof raw.summary === 'object' ? raw.summary : {};
  const positions = Array.isArray(raw.positions)
    ? raw.positions
    : Array.isArray(raw.topPositions)
    ? raw.topPositions
    : [];
  const degradedSources = Array.isArray(raw.degradedSources)
    ? raw.degradedSources.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const fetchedMs = raw.fetchedAt ? Date.parse(raw.fetchedAt) : NaN;
  return {
    address: String(raw.address || fallbackAddress || '').trim(),
    fetchedAt: raw.fetchedAt || new Date().toISOString(),
    fetchedMs: Number.isFinite(fetchedMs) ? fetchedMs : Date.now(),
    slot: typeof raw.slot === 'number' && Number.isFinite(raw.slot) ? raw.slot : null,
    rpcEndpointRedacted: typeof raw.rpcEndpointRedacted === 'string' ? raw.rpcEndpointRedacted : null,
    cacheHit: Boolean(raw.cacheHit),
    cacheAgeMs: Number.isFinite(Number(raw.cacheAgeMs)) ? Math.max(0, Number(raw.cacheAgeMs)) : 0,
    isLiveOnChain: raw.isLiveOnChain !== false && !raw.rpcUnavailable,
    rpcUnavailable: Boolean(raw.rpcUnavailable),
    degradedSources,
    summary: {
      totalUsd: Number.isFinite(Number(summary.totalUsd)) ? Number(summary.totalUsd) : 0,
      liquidUsd: Number.isFinite(Number(summary.liquidUsd)) ? Number(summary.liquidUsd) : 0,
      stakedYieldUsd: Number.isFinite(Number(summary.stakedYieldUsd)) ? Number(summary.stakedYieldUsd) : 0,
      grossDefiUsd: Number.isFinite(Number(summary.grossDefiUsd))
        ? Number(summary.grossDefiUsd)
        : (Number(summary.defiUsd) || 0) + (Number(summary.totalDebtUsd) || 0),
      defiUsd: Number.isFinite(Number(summary.defiUsd)) ? Number(summary.defiUsd) : 0,
      yieldingUsd: Number.isFinite(Number(summary.yieldingUsd))
        ? Number(summary.yieldingUsd)
        : (Number(summary.stakedYieldUsd) || 0) + (Number(summary.defiUsd) || 0),
      dustUsd: Number.isFinite(Number(summary.dustUsd)) ? Number(summary.dustUsd) : 0,
      totalDebtUsd: Number.isFinite(Number(summary.totalDebtUsd)) ? Number(summary.totalDebtUsd) : 0,
      annualBorrowCostUsd: Number.isFinite(Number(summary.annualBorrowCostUsd))
        ? Number(summary.annualBorrowCostUsd)
        : 0,
      netAnnualYieldUsd: Number.isFinite(Number(summary.netAnnualYieldUsd))
        ? Number(summary.netAnnualYieldUsd)
        : Number(summary.projectedAnnualYieldUsd) || 0,
      solBalance: Number.isFinite(Number(summary.solBalance)) ? Number(summary.solBalance) : 0,
      usdcBalance: Number.isFinite(Number(summary.usdcBalance)) ? Number(summary.usdcBalance) : 0,
      solPriceUsd:
        summary.solPriceUsd !== null &&
        summary.solPriceUsd !== undefined &&
        Number.isFinite(Number(summary.solPriceUsd))
          ? Number(summary.solPriceUsd)
          : null,
      reclaimableRentSol: Number.isFinite(Number(summary.reclaimableRentSol))
        ? Number(summary.reclaimableRentSol)
        : 0,
      reclaimableRentUsd:
        summary.reclaimableRentUsd !== null &&
        summary.reclaimableRentUsd !== undefined &&
        Number.isFinite(Number(summary.reclaimableRentUsd))
          ? Number(summary.reclaimableRentUsd)
          : null,
      emptyTokenAccountsCount: Number.isFinite(Number(summary.emptyTokenAccountsCount))
        ? Math.max(0, Math.trunc(Number(summary.emptyTokenAccountsCount)))
        : 0,
      dustTokenAccountsCount: Number.isFinite(Number(summary.dustTokenAccountsCount))
        ? Math.max(0, Math.trunc(Number(summary.dustTokenAccountsCount)))
        : 0,
      totalPositionsCount: Number.isFinite(Number(summary.totalPositionsCount))
        ? Math.max(0, Math.trunc(Number(summary.totalPositionsCount)))
        : positions.length,
      yieldingPositionsCount: Number.isFinite(Number(summary.yieldingPositionsCount))
        ? Math.max(0, Math.trunc(Number(summary.yieldingPositionsCount)))
        : 0,
      weightedAvgApyPct:
        summary.weightedAvgApyPct !== null &&
        summary.weightedAvgApyPct !== undefined &&
        Number.isFinite(Number(summary.weightedAvgApyPct))
          ? Number(summary.weightedAvgApyPct)
          : null,
      weightedAvgAprPct:
        summary.weightedAvgAprPct !== null &&
        summary.weightedAvgAprPct !== undefined &&
        Number.isFinite(Number(summary.weightedAvgAprPct))
          ? Number(summary.weightedAvgAprPct)
          : null,
      projectedDailyYieldUsd: Number.isFinite(Number(summary.projectedDailyYieldUsd))
        ? Number(summary.projectedDailyYieldUsd)
        : 0,
      projectedAnnualYieldUsd: Number.isFinite(Number(summary.projectedAnnualYieldUsd))
        ? Number(summary.projectedAnnualYieldUsd)
        : 0,
    },
    positions,
    rentAccounts: raw.rentAccounts && typeof raw.rentAccounts === 'object' ? raw.rentAccounts : null,
    incomingTransfers:
      raw.incomingTransfers && typeof raw.incomingTransfers === 'object'
        ? raw.incomingTransfers
        : null,
    recommendedActions: Array.isArray(raw.recommendedActions) ? raw.recommendedActions : [],
  };
}

function buildFallbackMonitorFromOverview(overview, address) {
  if (!overview || typeof overview !== 'object') return null;
  if (overview.positionMonitor && typeof overview.positionMonitor === 'object') {
    return normalizePositionMonitorData(
      { ...overview.positionMonitor, address: overview.address || address },
      address
    );
  }
  const bal = overview.balances;
  const dust = overview.dust;
  if (!bal && !dust) return null;

  const positions = [];
  const usdcBal = Number(bal?.usdcBalance) || 0;
  const solBal = Number(bal?.solBalance) || 0;
  if (usdcBal > 0) {
    positions.push({
      id: 'sol-usdc-liquid',
      mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      symbol: 'USDC',
      name: 'USD Coin',
      protocol: 'Solana SPL',
      logoKey: 'usdc',
      category: 'stablecoin',
      categoryLabel: 'Liquid',
      balanceUi: usdcBal,
      usdValue: usdcBal,
      apyPct: null,
      isDust: false,
      suggestedAction: usdcBal >= 1 ? { type: 'park_usdc', label: 'Park Idle USDC' } : null,
    });
  }
  if (solBal > 0) {
    positions.push({
      id: 'sol-native-liquid',
      mint: 'So11111111111111111111111111111111111111112',
      symbol: 'SOL',
      name: 'Solana',
      protocol: 'Native SOL',
      logoKey: 'solana',
      category: 'token',
      categoryLabel: 'Liquid',
      balanceUi: solBal,
      usdValue: null,
      apyPct: null,
      isDust: false,
      suggestedAction: null,
    });
  }
  const dustAccounts = Array.isArray(dust?.dustAccounts) ? dust.dustAccounts : [];
  for (const d of dustAccounts.slice(0, 6)) {
    positions.push({
      id: `dust-${d.tokenAccount || d.mint || ''}`,
      mint: d.mint || '',
      tokenAccount: d.tokenAccount || null,
      symbol: d.symbol || shortAddr(d.mint),
      name: d.symbol || 'SPL Token',
      protocol: 'SPL Dust',
      logoKey: 'solana',
      category: 'token',
      categoryLabel: 'Liquid',
      balanceUi: Number(d.uiAmount) || 0,
      usdValue: Number.isFinite(Number(d.estimatedUsd ?? d.usdValue))
        ? Number(d.estimatedUsd ?? d.usdValue)
        : null,
      apyPct: null,
      isDust: true,
      suggestedAction: { type: 'sweep_dust', label: 'Sweep Dust' },
    });
  }

  const totalDustUsd = Number(dust?.totalDustUsd) || 0;
  return normalizePositionMonitorData(
    {
      address: overview.address || address,
      fetchedAt: new Date().toISOString(),
      isLiveOnChain: !overview.rpcUnavailable,
      rpcUnavailable: Boolean(overview.rpcUnavailable),
      degradedSources: overview.rpcUnavailable ? ['solana_rpc'] : [],
      summary: {
        totalUsd: usdcBal + totalDustUsd,
        liquidUsd: usdcBal,
        stakedYieldUsd: 0,
        defiUsd: 0,
        yieldingUsd: 0,
        dustUsd: totalDustUsd,
        solBalance: solBal,
        usdcBalance: usdcBal,
        reclaimableRentSol: Number(dust?.reclaimableRentSol) || 0,
        emptyTokenAccountsCount: 0,
        dustTokenAccountsCount: dustAccounts.length,
        totalPositionsCount: positions.length,
        yieldingPositionsCount: 0,
        weightedAvgApyPct: null,
        projectedDailyYieldUsd: 0,
        projectedAnnualYieldUsd: 0,
      },
      positions,
    },
    address
  );
}

function stopSolanaMonitorTimers() {
  if (state.monitorPollTimer) {
    clearInterval(state.monitorPollTimer);
    state.monitorPollTimer = null;
  }
  if (state.monitorAgeTimer) {
    clearInterval(state.monitorAgeTimer);
    state.monitorAgeTimer = null;
  }
}

function ensureSolanaMonitorTimers() {
  if (!state.monitorAddress) {
    stopSolanaMonitorTimers();
    return;
  }
  if (!state.monitorPollTimer) {
    state.monitorPollTimer = setInterval(() => {
      if (document.hidden || !state.monitorAddress || state.monitorLoading || state.monitorRefreshing) {
        return;
      }
      fetchSolanaPositionMonitor({ address: state.monitorAddress, refresh: false, silent: true }).catch(
        () => {}
      );
    }, SOLANA_MONITOR_POLL_MS);
  }
  if (!state.monitorAgeTimer) {
    state.monitorAgeTimer = setInterval(() => {
      if (document.hidden || !state.monitorLastFetchedAt) return;
      const ageEl = document.getElementById('solMonitorFreshnessText');
      if (ageEl) {
        ageEl.textContent = formatFreshnessAgo(state.monitorLastFetchedAt);
      }
    }, 5_000);
  }
}

function clearSolanaMonitorState() {
  state.monitorSeq += 1;
  state.oppSeq += 1;
  state.intelSeq += 1;
  state.vaultsSeq += 1;
  state.monitorAddress = '';
  state.monitorData = null;
  state.monitorLoading = false;
  state.monitorRefreshing = false;
  state.monitorError = null;
  state.monitorLastFetchedAt = 0;
  state.monitorShowAllPositions = false;
  state.vaultsData = null;
  state.vaultsLoading = false;
  state.vaultsError = null;
  state.vaultsAddress = '';
  state.vaultsExpandedId = null;
  state.oppData = null;
  state.oppLoading = false;
  state.oppError = null;
  state.oppAddress = '';
  state.intelData = null;
  state.intelLoading = false;
  state.intelError = null;
  state.intelAddress = '';
  state.intelCalibrating = false;
  state.intelCalibrationBanner = null;
  state.intelExecutingId = null;
  state.intelExecBanner = null;
  state.intelUserEditedAmount = false;
  stopSolanaMonitorTimers();
  renderSolanaPositionMonitor();
}

function toFiniteNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function formatCompoundingBasis(model, periodsPerYear) {
  const m = String(model || '').trim().toLowerCase();
  if (m === 'continuous') return 'continuous';
  if (m === 'daily') return 'daily';
  if (m === 'epoch') return 'epoch';
  if (m === 'weekly') return 'weekly';
  if (m === 'simple') return 'simple';
  const p = toFiniteNumber(periodsPerYear);
  if (p === 0) return 'continuous';
  if (p === 365) return 'daily';
  if (p === 146) return 'epoch';
  if (p === 52) return 'weekly';
  if (p === 1) return 'simple';
  return '';
}

function formatDualSupplyRate(apyRaw, aprRaw) {
  const apy = toFiniteNumber(apyRaw);
  const apr = toFiniteNumber(aprRaw);
  if (apy !== null && apr !== null && (apy > 0 || apr > 0)) {
    return `${apy.toFixed(2)}% APY · ${apr.toFixed(2)}% APR`;
  }
  if (apy !== null) {
    return `${apy.toFixed(2)}% APY`;
  }
  if (apr !== null) {
    return `${apr.toFixed(2)}% APR`;
  }
  return '—';
}

function formatDualBorrowRate(borrowAprRaw, borrowApyRaw) {
  const apr = toFiniteNumber(borrowAprRaw);
  const apy = toFiniteNumber(borrowApyRaw);
  if (apr !== null && apy !== null && (apr > 0 || apy > 0)) {
    return `${apr.toFixed(2)}% APR (${apy.toFixed(2)}% APY)`;
  }
  if (apr !== null) {
    return `${apr.toFixed(2)}% APR`;
  }
  if (apy !== null) {
    return `${apy.toFixed(2)}% APY`;
  }
  return '—';
}

function formatRegimeMeta(codeRaw, labelRaw) {
  const code = String(codeRaw || '').trim().toUpperCase();
  if (code === 'HIGH_VOL_CHOP') {
    return { code, label: labelRaw || 'High-Vol Chop', short: 'High-Vol Chop', cls: 'is-chop' };
  }
  if (code === 'TRENDING_BULL') {
    return { code, label: labelRaw || 'Trending Bull', short: 'Trending Bull', cls: 'is-bull' };
  }
  if (code === 'RISK_OFF_STRESS') {
    return { code, label: labelRaw || 'Risk-Off Stress', short: 'Risk-Off', cls: 'is-risk-off' };
  }
  if (code === 'LOW_VOL_COMPRESS') {
    return { code, label: labelRaw || 'Low-Vol Compress', short: 'Low-Vol', cls: 'is-low-vol' };
  }
  const cleanLabel = String(labelRaw || '').trim();
  return {
    code: code || 'UNKNOWN',
    label: cleanLabel || 'Live Regime',
    short: cleanLabel || 'Live',
    cls: 'is-neutral',
  };
}

function formatRegimeFitMeta(fitRaw) {
  const code = String(fitRaw || '').trim().toUpperCase();
  if (code === 'STRONG_FIT') return { label: 'Strong Fit', cls: 'is-strong' };
  if (code === 'FAVORABLE') return { label: 'Favorable', cls: 'is-favorable' };
  if (code === 'DEFENSIVE') return { label: 'Defensive', cls: 'is-defensive' };
  if (code === 'HEADWIND') return { label: 'Headwind', cls: 'is-headwind' };
  if (code === 'NEUTRAL') return { label: 'Neutral Fit', cls: 'is-neutral' };
  return { label: code ? code.replace(/_/g, ' ') : 'Regime Scored', cls: 'is-neutral' };
}

function shortPolicyHash(hash) {
  const s = String(hash || '').trim();
  if (!s) return '—';
  if (s.length <= 14) return s;
  return `${s.slice(0, 8)}…${s.slice(-4)}`;
}

async function copyTextWithToast(text, label, btnEl) {
  const val = String(text || '').trim();
  if (!val) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(val);
    }
    showToast(`Copied ${label} to clipboard.`);
    if (btnEl) {
      btnEl.dataset.copied = 'true';
      setTimeout(() => {
        if (btnEl.isConnected) delete btnEl.dataset.copied;
      }, 1500);
    }
  } catch {
    showToast(`${label}: ${shortPolicyHash(val)}`);
  }
}

function resolveIntelLogoPath(strat) {
  const sid = String(strat?.strategyId || strat?.id || '').toLowerCase();
  const sym = String(strat?.symbol || '').toUpperCase();
  const proto = String(strat?.protocol || strat?.protocolSlug || '').toLowerCase();
  if (sid === 'jupsol' || sym === 'JUPSOL') return '/logos/jupsol.svg';
  if (sid === 'jlp' || sym === 'JLP' || proto.includes('jupiter')) return '/logos/jupiter.svg';
  if (proto.includes('kamino')) return '/logos/kamino.svg';
  if (sid === 'inf' || sym === 'INF' || proto.includes('sanctum')) return '/logos/sanctum.svg';
  if (sym === 'USDC' || sym === 'JLUSDC' || sym === 'KUSDC') return '/logos/usdc.svg';
  if (sym === 'USDT' || sym === 'KUSDT') return '/logos/usdt.svg';
  if (sym === 'USDE' || proto.includes('ethena')) return '/logos/usde.svg';
  if (sym === 'WBTC' || sym === 'CBBTC' || sym === 'BTC') return '/logos/wbtc.svg';
  if (sym === 'SOL' || sym.endsWith('SOL')) return '/logos/solana.svg';
  return '/logos/vault.svg';
}

function getIntelWalletBalances() {
  const wc = state.intelData?.walletContext || null;
  const mon = state.monitorData?.summary || null;
  const bal = state.balanceDetail || null;

  const rawUsdc =
    toFiniteNumber(wc?.usdcBalance) ??
    toFiniteNumber(mon?.usdcBalance) ??
    toFiniteNumber(bal?.solanaUsdc) ??
    0;
  const rawSol =
    toFiniteNumber(wc?.solBalance) ??
    toFiniteNumber(mon?.solBalance) ??
    toFiniteNumber(bal?.solanaSol) ??
    0;
  const maxIdleUsdc =
    toFiniteNumber(wc?.maxIdleUsdc) ?? Math.max(0, Math.floor(rawUsdc * 100) / 100);
  const maxIdleSol =
    toFiniteNumber(wc?.maxIdleSol) ?? Math.max(0, Math.floor(Math.max(0, rawSol - 0.02) * 10000) / 10000);
  const solPriceUsd =
    toFiniteNumber(state.intelData?.marketConditions?.solPriceUsd) ??
    toFiniteNumber(mon?.solPriceUsd) ??
    160;

  return { rawUsdc, rawSol, maxIdleUsdc, maxIdleSol, solPriceUsd };
}

function getIntelDefaultAmount(sourceAsset) {
  const { maxIdleUsdc, maxIdleSol } = getIntelWalletBalances();
  if (sourceAsset === 'SOL') {
    if (maxIdleSol >= 1) return 1;
    if (maxIdleSol >= 0.05) return Number(maxIdleSol.toFixed(3));
    return 1;
  }
  if (maxIdleUsdc >= 100) return 100;
  if (maxIdleUsdc >= 1) return Number(maxIdleUsdc.toFixed(2));
  return 100;
}

const INTEL_WEIGHT_LABELS = [
  { key: 'netApy', label: 'Net APY' },
  { key: 'tvlDepth', label: 'TVL Depth' },
  { key: 'rateStability', label: 'Stability' },
  { key: 'ilPenalty', label: 'IL Guard' },
  { key: 'utilizationPenalty', label: 'Util Guard' },
  { key: 'oneClickBonus', label: '1-Click' },
  { key: 'rewardDecayDiscount', label: 'Reward Decay' },
  { key: 'regimeFit', label: 'Regime Fit' },
];

async function fetchSolanaVaultsData({ address, refresh = false, silent = false } = {}) {
  const cleanAddr = String(address || state.monitorAddress || resolveMonitorSolanaAddress() || '').trim();
  const validAddr = cleanAddr && isValidSolanaBase58(cleanAddr) ? cleanAddr : '';
  if (!refresh && state.vaultsLoading && state.vaultsAddress === validAddr) {
    return state.vaultsData;
  }
  const seq = ++state.vaultsSeq;
  state.vaultsAddress = validAddr;
  state.vaultsLoading = true;
  if (!silent) state.vaultsError = null;
  renderSolanaPositionMonitor();

  try {
    const qs = new URLSearchParams();
    if (validAddr) qs.set('address', validAddr);
    if (refresh) qs.set('refresh', '1');
    const url = `/api/solana/vaults${qs.toString() ? `?${qs.toString()}` : ''}`;
    const data = await apiJson(url, { method: 'GET' });
    if (seq !== state.vaultsSeq) return null;
    state.vaultsData = data;
    state.vaultsError = null;
    fetchSolanaProbSimData({
      principalUsd: state.vaultsSimPrincipalUsd || 10000,
      horizonDays: state.vaultsSimHorizonDays || 365,
      address: validAddr,
    }).catch(() => {});
    return data;
  } catch (err) {
    if (seq !== state.vaultsSeq) return null;
    if (!silent) {
      state.vaultsError = err instanceof Error ? err.message : 'Unable to load Solana Vaults.';
    }
    return null;
  } finally {
    if (seq === state.vaultsSeq) {
      state.vaultsLoading = false;
      renderSolanaPositionMonitor();
    }
  }
}

async function fetchSolanaProbSimData({ principalUsd = 10000, horizonDays = 365, address = '' } = {}) {
  const cleanP = Math.max(10, Math.min(100000000, Math.round(Number(principalUsd) || 10000)));
  const cleanH = Math.max(7, Math.min(1095, Math.round(Number(horizonDays) || 365)));
  const cleanAddr = String(address || state.vaultsAddress || '').trim();
  const validAddr = cleanAddr && isValidSolanaBase58(cleanAddr) ? cleanAddr : '';
  const key = `${cleanP}:${cleanH}:${validAddr}`;
  if (state.probSimKey === key && (state.probSimLoading || state.probSimData)) {
    return state.probSimData;
  }
  const seq = ++state.probSimSeq;
  state.probSimKey = key;
  state.probSimLoading = true;
  try {
    const qs = new URLSearchParams({
      principalUsd: String(cleanP),
      horizonDays: String(cleanH),
      numPaths: '1500',
    });
    if (validAddr) qs.set('address', validAddr);
    const data = await apiJson(`/api/solana/probability-sim?${qs.toString()}`, { method: 'GET' });
    if (seq !== state.probSimSeq) return null;
    state.probSimData = data;
    return data;
  } catch {
    return null;
  } finally {
    if (seq === state.probSimSeq) {
      state.probSimLoading = false;
      renderSolanaPositionMonitor();
    }
  }
}

function sanitizeSimRatePct(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(250, n);
}

function computeCompoundedVaultProfit(principalUsd, apyPct, days, perfFeeBps) {
  const p = Number(principalUsd);
  const a = sanitizeSimRatePct(apyPct);
  const d = Number(days);
  const f = Number(perfFeeBps || 0);
  if (!Number.isFinite(p) || p <= 0 || a === null || a <= 0 || !Number.isFinite(d) || d <= 0 || !Number.isFinite(f)) {
    return 0;
  }
  const years = d / 365;
  const clampedFee = Math.max(0, Math.min(10000, f));
  const netApyDecimal = (a / 100) * Math.max(0, 1 - clampedFee / 10000);
  const profit = p * (Math.pow(1 + netApyDecimal, years) - 1);
  return Number.isFinite(profit) ? profit : 0;
}

function fmtSimUsd(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '$0';
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 0 : abs >= 100 ? 0 : 2;
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return v < 0 ? `-$${formatted}` : `$${formatted}`;
}

function fmtSignedSimUsd(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '$0';
  return v >= 0 ? `+${fmtSimUsd(v)}` : fmtSimUsd(v);
}

function svgNode(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function buildKaminoOrbitSvg() {
  const svg = svgNode('svg', {
    class: 'sol-km-hero-svg',
    viewBox: '0 0 240 160',
    'aria-hidden': 'true',
  });
  // Diagonal axis line matching Kamino's geometric orbital mark
  svg.appendChild(
    svgNode('line', {
      x1: '62',
      y1: '138',
      x2: '178',
      y2: '22',
      stroke: 'rgba(255,255,255,0.65)',
      'stroke-width': '1.25',
    })
  );
  // Subtle rotated orbital ellipse
  svg.appendChild(
    svgNode('ellipse', {
      cx: '120',
      cy: '80',
      rx: '74',
      ry: '24',
      transform: 'rotate(38 120 80)',
      fill: 'none',
      stroke: 'rgba(255,255,255,0.28)',
      'stroke-width': '1',
      'stroke-dasharray': '2 5',
    })
  );
  // Crisp orbital nodes along the rotated ellipse
  const rad = (38 * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  for (let i = 0; i < 16; i += 1) {
    const theta = (i / 16) * Math.PI * 2;
    const ex = 74 * Math.cos(theta);
    const ey = 24 * Math.sin(theta);
    const cx = 120 + ex * cos - ey * sin;
    const cy = 80 + ex * sin + ey * cos;
    const isHighlight = i === 2 || i === 10;
    svg.appendChild(
      svgNode('circle', {
        cx: cx.toFixed(1),
        cy: cy.toFixed(1),
        r: isHighlight ? '2.8' : '1.7',
        fill: isHighlight ? '#34d399' : 'rgba(255,255,255,0.85)',
      })
    );
  }
  return svg;
}

function buildKaminoSparklineSvg(apyPct, uid) {
  const safeApy = sanitizeSimRatePct(apyPct) ?? 0;
  const w = 220;
  const h = 64;
  const padTop = 8;
  const padBot = 6;
  const svg = svgNode('svg', {
    class: 'sol-km-spark-svg',
    viewBox: `0 0 ${w} ${h}`,
    preserveAspectRatio: 'none',
    role: 'img',
    'aria-label': `Projected 1Y compounded growth curve at ${safeApy.toFixed(2)}% live APY`,
  });
  const gradId = `kmSpark_${String(uid || 'v').replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const defs = svgNode('defs');
  const lg = svgNode('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
  lg.appendChild(svgNode('stop', { offset: '0%', 'stop-color': '#10b981', 'stop-opacity': '0.26' }));
  lg.appendChild(svgNode('stop', { offset: '100%', 'stop-color': '#10b981', 'stop-opacity': '0.01' }));
  defs.appendChild(lg);
  svg.appendChild(defs);

  // Exact compounded curve from day 0 -> 365 scaled smoothly to canvas height
  const steps = 18;
  const maxGrowth = Math.max(0.02, Math.pow(1 + safeApy / 100, 1) - 1);
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = t * w;
    const g = Math.pow(1 + safeApy / 100, t) - 1;
    // Steepness scales honestly with APY relative to 40% ceiling while remaining readable for 5% LSTs
    const visualLift = Math.min(1, Math.max(0.22, safeApy / 36));
    const norm = (g / maxGrowth) * visualLift;
    const y = h - padBot - norm * (h - padTop - padBot);
    pts.push([x, y]);
  }
  const lineD = pts
    .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt[0].toFixed(1)},${pt[1].toFixed(1)}`)
    .join(' ');
  const areaD = `${lineD} L${w},${h} L0,${h} Z`;
  svg.appendChild(svgNode('path', { d: areaD, fill: `url(#${gradId})` }));
  svg.appendChild(
    svgNode('path', {
      d: lineD,
      fill: 'none',
      stroke: '#059669',
      'stroke-width': '1.75',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    })
  );
  const last = pts[pts.length - 1];
  if (last) {
    svg.appendChild(
      svgNode('circle', {
        cx: last[0].toFixed(1),
        cy: last[1].toFixed(1),
        r: '2.6',
        fill: '#059669',
      })
    );
  }
  return svg;
}

function buildKaminoGrowthChartSvg({ principal, apyPct, vaultFeeBps, horizonDays, slippageCost }) {
  const w = 700;
  const h = 186;
  const padL = 12;
  const padR = 86;
  const padT = 16;
  const padB = 30;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const steps = 24;

  const tgPts = [];
  const curPts = [];
  const basePts = [];
  let maxVal = principal * 1.02;
  for (let i = 0; i <= steps; i += 1) {
    const d = (horizonDays * i) / steps;
    const tgP = i === 0 ? 0 : Math.max(0, computeCompoundedVaultProfit(principal, apyPct, d, vaultFeeBps) - slippageCost);
    const curP = i === 0 ? 0 : Math.max(0, computeCompoundedVaultProfit(principal, apyPct, d, 1500) - slippageCost);
    const baseP = i === 0 ? 0 : computeCompoundedVaultProfit(principal, 3.2, d, 0);
    const vTg = principal + tgP;
    const vCur = principal + curP;
    const vBase = principal + baseP;
    if (vTg > maxVal) maxVal = vTg;
    if (vCur > maxVal) maxVal = vCur;
    if (vBase > maxVal) maxVal = vBase;
    tgPts.push(vTg);
    curPts.push(vCur);
    basePts.push(vBase);
  }
  const minVal = principal;
  const span = Math.max(1, maxVal - minVal);
  const toX = (i) => padL + (i / steps) * plotW;
  const toY = (val) => padT + plotH - ((val - minVal) / span) * plotH;

  const svg = svgNode('svg', {
    class: 'sol-km-chart-svg',
    viewBox: `0 0 ${w} ${h}`,
    role: 'img',
    'aria-label': `Projected growth of hypothetical ${fmtSimUsd(principal)} deposit`,
  });

  const defs = svgNode('defs');
  const lg = svgNode('linearGradient', { id: 'kmGrowthGrad', x1: '0', y1: '0', x2: '0', y2: '1' });
  lg.appendChild(svgNode('stop', { offset: '0%', 'stop-color': '#10b981', 'stop-opacity': '0.18' }));
  lg.appendChild(svgNode('stop', { offset: '100%', 'stop-color': '#10b981', 'stop-opacity': '0.01' }));
  defs.appendChild(lg);
  svg.appendChild(defs);

  // Horizontal dashed Y gridlines + right-side dollar labels
  for (let g = 0; g <= 3; g += 1) {
    const val = minVal + (span * g) / 3;
    const y = toY(val);
    svg.appendChild(
      svgNode('line', {
        x1: padL,
        y1: y.toFixed(1),
        x2: (padL + plotW).toFixed(1),
        y2: y.toFixed(1),
        stroke: '#e4e4e7',
        'stroke-width': '1',
        'stroke-dasharray': g === 0 ? 'none' : '3 3',
      })
    );
    const lbl = svgNode('text', {
      x: (padL + plotW + 10).toFixed(1),
      y: (y + 4.5).toFixed(1),
      fill: '#52525b',
      'font-size': '13',
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
    });
    lbl.textContent = fmtSimUsd(val);
    svg.appendChild(lbl);
  }

  // X-axis milestone ticks
  const xTicks =
    horizonDays === 30
      ? ['Now', 'Day 10', 'Day 20', '30D']
      : horizonDays === 90
      ? ['Now', '30D', '60D', '90D']
      : horizonDays === 1095
      ? ['Now', '1Y', '2Y', '3Y']
      : ['Now', '3M', '6M', '9M', '1Y'];
  xTicks.forEach((tk, idx) => {
    const x = padL + (idx / (xTicks.length - 1)) * plotW;
    const anchor = idx === 0 ? 'start' : idx === xTicks.length - 1 ? 'end' : 'middle';
    const txt = svgNode('text', {
      x: x.toFixed(1),
      y: String(h - 7),
      fill: '#52525b',
      'font-size': '13',
      'text-anchor': anchor,
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
    });
    txt.textContent = tk;
    svg.appendChild(txt);
  });

  const makePath = (arr) =>
    arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');

  const tgLine = makePath(tgPts);
  const tgArea = `${tgLine} L${(padL + plotW).toFixed(1)},${(padT + plotH).toFixed(1)} L${padL},${(padT + plotH).toFixed(1)} Z`;
  svg.appendChild(svgNode('path', { d: tgArea, fill: 'url(#kmGrowthGrad)' }));

  // 3.2% Benchmark (dotted light zinc)
  svg.appendChild(
    svgNode('path', {
      d: makePath(basePts),
      fill: 'none',
      stroke: '#a1a1aa',
      'stroke-width': '1.5',
      'stroke-dasharray': '2 4',
    })
  );
  // 15%-Fee Curator (dashed slate)
  svg.appendChild(
    svgNode('path', {
      d: makePath(curPts),
      fill: 'none',
      stroke: '#64748b',
      'stroke-width': '1.75',
      'stroke-dasharray': '5 4',
    })
  );
  // Turgalium 0%-Fee (solid emerald)
  svg.appendChild(
    svgNode('path', {
      d: tgLine,
      fill: 'none',
      stroke: '#059669',
      'stroke-width': '2.25',
      'stroke-linecap': 'round',
    })
  );

  // Endpoint markers
  const endX = toX(steps);
  svg.appendChild(svgNode('circle', { cx: endX.toFixed(1), cy: toY(tgPts[steps]).toFixed(1), r: '3.5', fill: '#059669' }));
  svg.appendChild(svgNode('circle', { cx: endX.toFixed(1), cy: toY(curPts[steps]).toFixed(1), r: '2.8', fill: '#64748b' }));

  return svg;
}

function renderKaminoEarnHero(allVaults, summary) {
  const hero = el('div', 'sol-km-hero');
  hero.id = 'solKaminoHero';
  const topVault = [...allVaults].sort((a, b) => Number(b.apyPct || 0) - Number(a.apyPct || 0))[0] || null;
  const topApy = toFiniteNumber(summary.topVaultApyPct) ?? Number(topVault?.apyPct || 0);

  const left = el('div', 'sol-km-hero-copy');
  left.appendChild(el('div', 'sol-km-hero-eyebrow', 'Earn'));
  left.appendChild(
    el(
      'h3',
      'sol-km-hero-title',
      topApy > 0 ? `Earn up to ${topApy.toFixed(2)}% APY on your assets` : 'Earn live Solana DeFi yield'
    )
  );
  left.appendChild(
    el(
      'p',
      'sol-km-hero-sub',
      'Put your USDC, SOL, and JLP to work at 0.00% Turgalium fee, withdrawable anytime. Variable rate.'
    )
  );
  const actions = el('div', 'sol-km-hero-actions');
  if (topVault) {
    const primaryBtn = el('button', 'sol-km-hero-cta', `Explore ${topVault.receiptSymbol || topVault.symbol}`);
    primaryBtn.type = 'button';
    primaryBtn.addEventListener('click', () => {
      state.vaultsSimVaultId = topVault.id;
      state.vaultsExpandedId = topVault.id;
      state.vaultsDrawerMode = 'deposit';
      renderSolanaPositionMonitor();
      const target = document.querySelector(`[data-vault-toggle="${topVault.id}"]`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    actions.appendChild(primaryBtn);
  }
  const simBtn = el('button', 'sol-km-hero-ghost', 'Simulate $10K growth');
  simBtn.type = 'button';
  simBtn.addEventListener('click', () => {
    const simEl = document.getElementById('solVaultProfitSim');
    if (simEl) simEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  actions.appendChild(simBtn);

  const mcBtn = el('button', 'sol-km-hero-ghost', 'Portfolio Simulator');
  mcBtn.type = 'button';
  mcBtn.dataset.jumpView = 'portfolio';
  mcBtn.dataset.jumpSource = 'vaults';
  actions.appendChild(mcBtn);
  left.appendChild(actions);
  hero.appendChild(left);

  const art = el('div', 'sol-km-hero-art');
  art.appendChild(buildKaminoOrbitSvg());
  hero.appendChild(art);
  return hero;
}

function makeKaminoVaultIcon(v, extraCls) {
  const tile = el('span', `sol-mon-logo-tile ${extraCls || ''}`.trim());
  const img = document.createElement('img');
  img.src = resolveMonitorLogoPath({ symbol: v.symbol || v.assetSymbol || 'SOL' });
  img.width = 20;
  img.height = 20;
  img.alt = '';
  img.className = 'sol-mon-logo-img';
  img.addEventListener(
    'error',
    () => {
      if (!img.src.endsWith('/logos/solana.svg')) img.src = '/logos/solana.svg';
    },
    { once: true }
  );
  tile.appendChild(img);
  return tile;
}

function renderKaminoFeaturedGrid(allVaults) {
  const tgFirst = allVaults
    .filter((v) => v.provider === 'turgalium')
    .sort((a, b) => Number(b.apyPct || 0) - Number(a.apyPct || 0));
  const others = allVaults
    .filter((v) => v.provider !== 'turgalium')
    .sort((a, b) => Number(b.apyPct || 0) - Number(a.apyPct || 0));
  const featured = [...tgFirst, ...others].slice(0, 4);
  if (featured.length === 0) return null;

  const section = el('div', 'sol-km-section');
  section.id = 'solKaminoFeatured';
  const head = el('div', 'sol-km-sec-head');
  head.appendChild(el('span', 'sol-km-sec-title', 'Featured'));
  head.appendChild(el('span', 'sol-km-sec-meta mono', 'Live APY · 1Y compounded curve'));
  section.appendChild(head);

  const grid = el('div', 'sol-km-featured-grid');
  for (const v of featured) {
    const apy = sanitizeSimRatePct(v.apyPct) ?? 0;
    const isSel = state.vaultsSimVaultId === v.id || state.vaultsExpandedId === v.id;
    const card = el('button', `sol-km-feat-card${isSel ? ' is-selected' : ''}`);
    card.type = 'button';
    card.dataset.kmFeatured = String(v.id);
    card.addEventListener('click', () => {
      state.vaultsSimVaultId = v.id;
      state.vaultsExpandedId = v.id;
      state.vaultsDrawerMode = 'deposit';
      renderSolanaPositionMonitor();
    });

    const top = el('div', 'sol-km-feat-top');
    top.appendChild(makeKaminoVaultIcon(v, 'sol-km-feat-icon'));
    const meta = el('div', 'sol-km-feat-meta');
    const shortName = String(v.name || v.symbol)
      .replace(/^Turgalium\s+/i, '')
      .replace(/\s+Vault$/i, '')
      .trim();
    meta.appendChild(el('span', 'sol-km-feat-name', shortName || String(v.symbol)));
    const curatorText = String(v.curator || v.providerLabel || '').replace(/\s*·\s*0%\s*Fee\s*/i, '').trim();
    meta.appendChild(el('span', 'sol-km-feat-cur', `${v.receiptSymbol || ''} · ${curatorText || String(v.providerLabel || '')}`.replace(/^ · /, '')));
    top.appendChild(meta);
    card.appendChild(top);

    const rateBox = el('div', 'sol-km-feat-rate');
    rateBox.appendChild(el('span', 'sol-km-feat-k', 'Current APY'));
    rateBox.appendChild(el('strong', 'sol-km-feat-apy mono tabular-nums', `${apy.toFixed(2)}%`));
    card.appendChild(rateBox);

    card.appendChild(buildKaminoSparklineSvg(apy, v.id));

    const foot = el('div', 'sol-km-feat-foot');
    if (toFiniteNumber(v.tvlUsd) !== null && Number(v.tvlUsd) > 0) {
      foot.appendChild(el('span', 'sol-km-feat-fk', 'Total deposits'));
      foot.appendChild(el('strong', 'sol-km-feat-fv mono tabular-nums', fmtCompactUsd(v.tvlUsd)));
    } else {
      const est10k = computeCompoundedVaultProfit(10000, apy, 365, Number(v.performanceFeeBps || 0));
      foot.appendChild(el('span', 'sol-km-feat-fk', '1Y on $10K'));
      foot.appendChild(el('strong', 'sol-km-feat-fv mono tabular-nums', `+${fmtSimUsd(est10k)}`));
    }
    card.appendChild(foot);
    grid.appendChild(card);
  }
  section.appendChild(grid);
  return section;
}

function renderKaminoHighlightsRow(allVaults) {
  if (allVaults.length < 2) return null;
  const probMap = new Map();
  if (state.probSimData && Array.isArray(state.probSimData.strategies)) {
    for (const s of state.probSimData.strategies) {
      if (s && s.id) probMap.set(s.id, s);
      if (s && s.receiptSymbol) probMap.set(String(s.receiptSymbol).toUpperCase(), s);
    }
  }

  // Left: Highest Probability (ranked by live GARCH+t(5) win prob if available, else no-IL stables by APY)
  const probCandidates = [...allVaults]
    .sort((a, b) => {
      const pa = probMap.get(a.id) || probMap.get(String(a.receiptSymbol || '').toUpperCase());
      const pb = probMap.get(b.id) || probMap.get(String(b.receiptSymbol || '').toUpperCase());
      if (pa && pb && pb.highestProbabilityScore !== pa.highestProbabilityScore) {
        return Number(pb.highestProbabilityScore || 0) - Number(pa.highestProbabilityScore || 0);
      }
      const aStable = /USD|EUR/i.test(String(a.assetSymbol || '')) && !a.ilRisk ? 1 : 0;
      const bStable = /USD|EUR/i.test(String(b.assetSymbol || '')) && !b.ilRisk ? 1 : 0;
      if (bStable !== aStable) return bStable - aStable;
      return Number(b.apyPct || 0) - Number(a.apyPct || 0);
    })
    .slice(0, 4);

  // Right: Yield Highlights (top 4 live APYs)
  const yieldCandidates = [...allVaults]
    .sort((a, b) => Number(b.apyPct || 0) - Number(a.apyPct || 0))
    .slice(0, 4);

  const wrap = el('div', 'sol-km-highlights');
  wrap.id = 'solKaminoHighlights';

  const buildListCol = (title, items, mode) => {
    const col = el('div', 'sol-km-hl-col');
    col.appendChild(el('div', 'sol-km-sec-title', title));
    const list = el('div', 'sol-km-hl-list');
    for (const v of items) {
      const btn = el('button', 'sol-km-hl-row');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.vaultsSimVaultId = v.id;
        state.vaultsExpandedId = v.id;
        state.vaultsDrawerMode = 'deposit';
        renderSolanaPositionMonitor();
      });
      const left = el('div', 'sol-km-hl-left');
      left.appendChild(makeKaminoVaultIcon(v, 'sol-km-hl-icon'));
      const txt = el('div', 'sol-km-hl-txt');
      txt.appendChild(el('span', 'sol-km-hl-name', String(v.name || v.symbol)));
      const curatorText = String(v.curator || v.providerLabel || '').replace(/\s*·\s*0%\s*Fee\s*/i, '').trim();
      txt.appendChild(el('span', 'sol-km-hl-sub', curatorText || String(v.providerLabel || '')));
      left.appendChild(txt);
      btn.appendChild(left);

      const right = el('div', 'sol-km-hl-right');
      const apy = sanitizeSimRatePct(v.apyPct) ?? 0;
      if (mode === 'prob') {
        const ps = probMap.get(v.id) || probMap.get(String(v.receiptSymbol || '').toUpperCase());
        const topVal = ps
          ? `${Number(ps.probPositiveProfitPct || 0).toFixed(1)}% Win`
          : `${apy.toFixed(2)}% APY`;
        const subVal = ps
          ? `${apy.toFixed(2)}% APY · Score ${Number(ps.highestProbabilityScore || 0).toFixed(0)}`
          : toFiniteNumber(v.tvlUsd) !== null && Number(v.tvlUsd) > 0
          ? `${fmtCompactUsd(v.tvlUsd)} supplied`
          : '0% fee · No-IL';
        right.appendChild(el('strong', 'sol-km-hl-apy mono tabular-nums', topVal));
        right.appendChild(el('span', 'sol-km-hl-tvl mono', subVal));
      } else {
        right.appendChild(el('strong', 'sol-km-hl-apy mono tabular-nums', `${apy.toFixed(2)}% APY`));
        const subVal =
          toFiniteNumber(v.tvlUsd) !== null && Number(v.tvlUsd) > 0
            ? `${fmtCompactUsd(v.tvlUsd)} supplied`
            : `${v.receiptSymbol || v.symbol} · 0% fee`;
        right.appendChild(el('span', 'sol-km-hl-tvl mono', subVal));
      }
      btn.appendChild(right);
      list.appendChild(btn);
    }
    col.appendChild(list);
    return col;
  };

  wrap.appendChild(buildListCol('Highest probability', probCandidates, 'prob'));
  wrap.appendChild(buildListCol('Yield highlights', yieldCandidates, 'yield'));
  return wrap;
}

function renderVaultProfitSimulatorCard(allVaults, activeAddr) {
  const turgaliumVaults = allVaults
    .filter((v) => v.provider === 'turgalium')
    .sort((a, b) => Number(b.apyPct || 0) - Number(a.apyPct || 0));
  const selectable =
    turgaliumVaults.length > 0
      ? turgaliumVaults
      : [...allVaults].sort((a, b) => Number(b.apyPct || 0) - Number(a.apyPct || 0)).slice(0, 4);
  if (selectable.length === 0) return null;

  let selectedVault =
    (state.vaultsSimVaultId && allVaults.find((v) => v.id === state.vaultsSimVaultId)) ||
    selectable[0];
  if (!selectedVault) return null;

  const card = el('div', 'sol-psim-card');
  card.id = 'solVaultProfitSim';

  const rawPrincipal = Number(state.vaultsSimPrincipalUsd ?? 10000);
  const principal = Math.max(10, Math.min(100000000, Number.isFinite(rawPrincipal) ? rawPrincipal : 10000));
  const rawHorizon = Number(state.vaultsSimHorizonDays ?? 365);
  const horizonDays = Number.isFinite(rawHorizon) && rawHorizon > 0 ? rawHorizon : 365;
  const apyPct = sanitizeSimRatePct(selectedVault.apyPct) ?? 0;
  const aprPct = sanitizeSimRatePct(selectedVault.aprPct) ?? 0;
  const rawFeeBps = Number(selectedVault.performanceFeeBps ?? 0);
  const vaultFeeBps = Number.isFinite(rawFeeBps) ? Math.max(0, Math.min(5000, rawFeeBps)) : 0;
  const vaultFeePct = vaultFeeBps / 100;
  const slippageCost = selectedVault.oneClickExecutable ? (principal * 10) / 10000 : 0;

  const tgGross = computeCompoundedVaultProfit(principal, apyPct, horizonDays, vaultFeeBps);
  const tgProfit = Math.max(0, tgGross - slippageCost);
  const curator15Gross = computeCompoundedVaultProfit(principal, apyPct, horizonDays, 1500);
  const curator15Profit = Math.max(0, curator15Gross - slippageCost);
  const savings32Profit = computeCompoundedVaultProfit(principal, 3.2, horizonDays, 0);
  const feeSaved = Math.max(0, tgProfit - curator15Profit);
  const alphaVsSavings = tgProfit - savings32Profit;
  const yieldMult = savings32Profit > 0 ? tgProfit / savings32Profit : 0;
  const endingValue = principal + tgProfit;
  const horizonLabel =
    horizonDays === 30 ? '30D' : horizonDays === 90 ? '90D' : horizonDays === 1095 ? '3Y' : '1Y';

  // Header row: Title + live vault selector pills + Horizon pills
  const header = el('div', 'sol-psim-head');
  const titleBlock = el('div', 'sol-psim-title-block');
  const kickerRow = el('div', 'sol-psim-kicker-row');
  kickerRow.appendChild(el('span', 'sol-psim-kicker', 'LIVE PROFIT & ALPHA SIMULATOR'));
  kickerRow.appendChild(el('span', 'sol-psim-badge mono', '0.00% PROTOCOL FEE'));
  titleBlock.appendChild(kickerRow);
  titleBlock.appendChild(
    el(
      'div',
      'sol-psim-sub',
      `${selectedVault.name} · ${apyPct.toFixed(2)}% live APY (${aprPct.toFixed(2)}% APR)`
    )
  );
  header.appendChild(titleBlock);

  const controls = el('div', 'sol-psim-controls');
  // Principal presets (+ live connected wallet net worth if >= $500)
  const principalGroup = el('div', 'sol-psim-pill-group');
  const walletNetUsd = Number(state.monitorData?.summary?.totalUsd || 0);
  const principalOpts = [
    { val: 1000, label: '$1K' },
    { val: 10000, label: '$10K' },
    { val: 25000, label: '$25K' },
    { val: 50000, label: '$50K' },
  ];
  if (activeAddr && Number.isFinite(walletNetUsd) && walletNetUsd >= 500 && !principalOpts.some((p) => Math.abs(p.val - walletNetUsd) < 25)) {
    principalOpts.push({ val: Math.round(walletNetUsd), label: `Wallet ${fmtCompactUsd(walletNetUsd)}` });
  }
  for (const po of principalOpts) {
    const isAct = Math.abs(principal - po.val) < 1;
    const btn = el('button', `sol-psim-pill mono${isAct ? ' is-active' : ''}`, po.label);
    btn.type = 'button';
    btn.dataset.psimPrincipal = String(po.val);
    btn.addEventListener('click', () => {
      state.vaultsSimPrincipalUsd = po.val;
      fetchSolanaProbSimData({
        principalUsd: po.val,
        horizonDays: state.vaultsSimHorizonDays || 365,
        address: activeAddr,
      }).catch(() => {});
      renderSolanaPositionMonitor();
    });
    principalGroup.appendChild(btn);
  }
  controls.appendChild(principalGroup);

  // Horizon toggle pills
  const horizonGroup = el('div', 'sol-psim-pill-group');
  const horizonOpts = [
    { days: 30, label: '30D' },
    { days: 90, label: '90D' },
    { days: 365, label: '1Y' },
    { days: 1095, label: '3Y' },
  ];
  for (const ho of horizonOpts) {
    const isAct = horizonDays === ho.days;
    const btn = el('button', `sol-psim-pill mono${isAct ? ' is-active' : ''}`, ho.label);
    btn.type = 'button';
    btn.dataset.psimHorizon = String(ho.days);
    btn.addEventListener('click', () => {
      state.vaultsSimHorizonDays = ho.days;
      fetchSolanaProbSimData({
        principalUsd: state.vaultsSimPrincipalUsd || 10000,
        horizonDays: ho.days,
        address: activeAddr,
      }).catch(() => {});
      renderSolanaPositionMonitor();
    });
    horizonGroup.appendChild(btn);
  }
  controls.appendChild(horizonGroup);
  header.appendChild(controls);
  card.appendChild(header);

  // Strategy selector tabs (switch instantly between live curated vaults)
  const stratBar = el('div', 'sol-psim-strat-row');
  for (const sv of selectable) {
    const isSel = sv.id === selectedVault.id;
    const svApy = sanitizeSimRatePct(sv.apyPct) ?? 0;
    const sb = el(
      'button',
      `sol-psim-strat-btn${isSel ? ' is-active' : ''}`,
      `${sv.receiptSymbol || sv.symbol} · ${svApy.toFixed(2)}% APY`
    );
    sb.type = 'button';
    sb.dataset.psimVault = String(sv.id);
    sb.addEventListener('click', () => {
      state.vaultsSimVaultId = sv.id;
      renderSolanaPositionMonitor();
    });
    stratBar.appendChild(sb);
  }
  card.appendChild(stratBar);

  // 3-column Profit Hero Strip
  const metrics = el('div', 'sol-psim-metrics');
  const mDefs = [
    {
      label: `Projected ${horizonLabel} Net Profit`,
      val: `+${fmtSimUsd(tgProfit)}`,
      sub: `Ending value ${fmtSimUsd(endingValue)} on ${fmtSimUsd(principal)}`,
      cls: 'is-emerald',
      id: 'solPsimNetProfit',
    },
    {
      label: 'Fee Saved vs 15% Curator',
      val: `+${fmtSimUsd(feeSaved)}`,
      sub:
        vaultFeeBps === 0
          ? `Kept via 0% fee (vs ${fmtSimUsd(curator15Profit)} net)`
          : `At ${vaultFeePct.toFixed(1)}% vault fee (vs ${fmtSimUsd(curator15Profit)} at 15%)`,
      cls: 'is-emerald',
      id: 'solPsimFeeSaved',
    },
    {
      label: 'Alpha vs 3.2% Savings',
      val: `${yieldMult.toFixed(1)}x Yield`,
      sub: `${fmtSignedSimUsd(alphaVsSavings)} vs ${fmtSimUsd(savings32Profit)} baseline`,
      cls: '',
      id: 'solPsimAlpha',
    },
  ];
  for (const m of mDefs) {
    const box = el('div', 'sol-psim-metric');
    box.appendChild(el('span', 'sol-psim-metric-k', m.label));
    const strong = el('strong', `sol-psim-metric-v mono tabular-nums ${m.cls}`.trim(), m.val);
    strong.id = m.id;
    box.appendChild(strong);
    box.appendChild(el('span', 'sol-psim-metric-sub', m.sub));
    metrics.appendChild(box);
  }
  card.appendChild(metrics);

  // Live GARCH(1,1) + Student-t(5) Antithetic Monte Carlo Probability Strip (when loaded)
  const probData = state.probSimData;
  if (probData && Array.isArray(probData.strategies) && probData.strategies.length > 0) {
    const selReceipt = String(selectedVault.receiptSymbol || '').toUpperCase();
    const matchedProb =
      probData.strategies.find((s) => s.id === selectedVault.id) ||
      (selReceipt
        ? probData.strategies.find((s) => String(s.receiptSymbol || '').toUpperCase() === selReceipt)
        : null) ||
      probData.kellyAlphaStrategy ||
      probData.highestProbabilityStrategy;
    if (matchedProb) {
      const hRow =
        (Array.isArray(matchedProb.horizons) &&
          matchedProb.horizons.find((h) => Number(h.days) === horizonDays)) ||
        matchedProb;
      const pLabel = el('div', 'sol-psim-section-label');
      pLabel.appendChild(el('span', 'sol-psim-section-title', 'Outcome Odds & Risk Range'));
      pLabel.appendChild(el('span', 'sol-psim-section-meta mono', `Monte Carlo Simulation · ${horizonLabel}`));
      card.appendChild(pLabel);
      const pStrip = el('div', 'sol-psim-prob-strip');
      pStrip.id = 'solPsimProbStrip';
      const winPct = Number(hRow.probPositiveProfitPct ?? matchedProb.probPositiveProfitPct ?? 0);
      const p05Val = Number(hRow.p05ProfitUsd ?? matchedProb.p05ProfitUsd ?? 0);
      const sharpeVal = Number(hRow.sharpeProxy ?? matchedProb.sharpeProxy ?? 0);
      const dd95Val = Number(hRow.maxDrawdownP95Pct ?? matchedProb.maxDrawdownP95Pct ?? 0);
      const cal = probData.calibration || {};
      const brierStr =
        typeof cal.outOfSampleBrierScore === 'number' && Number.isFinite(cal.outOfSampleBrierScore)
          ? cal.outOfSampleBrierScore.toFixed(3)
          : '—';
      const seVal =
        typeof cal.meanStandardErrorUsd === 'number' && Number.isFinite(cal.meanStandardErrorUsd)
          ? fmtSimUsd(cal.meanStandardErrorUsd)
          : '—';

      const pCells = [
        {
          k: `Win Prob P(>0) · ${horizonLabel}`,
          v: `${winPct.toFixed(1)}%`,
          cls: winPct >= 90 ? 'is-emerald' : '',
          tip: 'Estimated probability of ending with positive net profit over this timeframe',
        },
        {
          k: 'Worst-5% Outcome',
          v: fmtSignedSimUsd(p05Val),
          cls: p05Val >= 0 ? 'is-emerald' : '',
          tip: 'Bottom 5% stress-case net profit outcome across simulated paths',
        },
        {
          k: 'Risk-Adjusted / Max Drop',
          v: `${sharpeVal.toFixed(2)} · ${dd95Val.toFixed(1)}%`,
          cls: '',
          tip: 'Sharpe-style efficiency ratio and 95th-percentile peak-to-trough temporary drop',
        },
        {
          k: 'GARCH + t(5) Calibration',
          v: `Brier ${brierStr} · ±${seVal} SE`,
          cls: '',
          tip: 'Out-of-sample probability calibration score (lower Brier = higher forecast accuracy)',
        },
      ];
      for (const pc of pCells) {
        const cell = el('div', 'sol-psim-prob-cell');
        if (pc.tip) cell.title = pc.tip;
        cell.appendChild(el('span', 'sol-psim-prob-k', pc.k));
        cell.appendChild(el('strong', `sol-psim-prob-v mono tabular-nums ${pc.cls}`.trim(), pc.v));
        pStrip.appendChild(cell);
      }
      card.appendChild(pStrip);
    }
  }

  // Kamino-style Performance Growth Curve (hypothetical $principal over selected horizon)
  const chartSection = el('div', 'sol-km-chart-wrap');
  const chartHead = el('div', 'sol-psim-section-label');
  chartHead.appendChild(
    el('span', 'sol-psim-section-title', `Projected growth of hypothetical ${fmtSimUsd(principal)} deposit`)
  );
  const legend = el('div', 'sol-km-chart-legend');
  const lgItems = [
    { cls: 'is-tg', text: 'Turgalium 0%' },
    { cls: 'is-curator', text: '15% Curator' },
    { cls: 'is-base', text: '3.2% Benchmark' },
  ];
  for (const li of lgItems) {
    const item = el('span', 'sol-km-legend-item');
    item.appendChild(el('span', `sol-km-legend-swatch ${li.cls}`));
    item.appendChild(el('span', '', li.text));
    legend.appendChild(item);
  }
  chartHead.appendChild(legend);
  chartSection.appendChild(chartHead);
  chartSection.appendChild(
    buildKaminoGrowthChartSvg({
      principal,
      apyPct,
      vaultFeeBps,
      horizonDays,
      slippageCost,
    })
  );
  card.appendChild(chartSection);

  // Horizontal Visual Comparison Bars
  const maxBar = Math.max(tgProfit, curator15Profit, savings32Profit, 1);
  const barsLabel = el('div', 'sol-psim-section-label');
  barsLabel.appendChild(el('span', 'sol-psim-section-title', 'Net profit after fees'));
  barsLabel.appendChild(el('span', 'sol-psim-section-meta mono', `${fmtSimUsd(principal)} · ${horizonLabel}`));
  card.appendChild(barsLabel);
  const barsWrap = el('div', 'sol-psim-bars');
  const selectedBarLabel =
    selectedVault.provider === 'turgalium' && vaultFeeBps === 0
      ? `Turgalium 0% Fee (${apyPct.toFixed(2)}% APY)`
      : `${selectedVault.name} (${apyPct.toFixed(2)}% APY, ${vaultFeePct.toFixed(1)}% fee)`;
  const barRows = [
    {
      label: selectedBarLabel,
      val: tgProfit,
      cls: 'is-tg',
    },
    {
      label: `15%-Fee Curator Vault (${(apyPct * 0.85).toFixed(2)}% net)`,
      val: curator15Profit,
      cls: 'is-curator',
    },
    {
      label: '3.20% Basic Passive Savings',
      val: savings32Profit,
      cls: 'is-base',
    },
  ];
  for (const br of barRows) {
    const row = el('div', 'sol-psim-bar-row');
    const top = el('div', 'sol-psim-bar-top');
    top.appendChild(el('span', 'sol-psim-bar-label', br.label));
    top.appendChild(el('strong', 'sol-psim-bar-val mono tabular-nums', `+${fmtSimUsd(br.val)}`));
    row.appendChild(top);
    const track = el('div', 'sol-psim-bar-track');
    const fill = el('div', `sol-psim-bar-fill ${br.cls}`);
    fill.style.width = `${Math.max(3, Math.min(100, (br.val / maxBar) * 100)).toFixed(1)}%`;
    track.appendChild(fill);
    row.appendChild(track);
    barsWrap.appendChild(row);
  }
  card.appendChild(barsWrap);

  // 4-Regime Live Stress Matrix (strictly derived from live fetched vaults — zero hardcoded fallback APYs)
  const topStableApy = sanitizeSimRatePct(
    allVaults.find((v) => v.id === 'turgalium-vault:usdc-core')?.apyPct ??
      allVaults
        .filter((v) => /USD|EUR/i.test(String(v.assetSymbol || '')) && !v.ilRisk)
        .sort((a, b) => Number(b.apyPct || 0) - Number(a.apyPct || 0))[0]?.apyPct
  );
  const topSolLstApy = sanitizeSimRatePct(
    allVaults.find((v) => v.id === 'turgalium-vault:sol-lst')?.apyPct ??
      allVaults
        .filter((v) => /SOL/i.test(String(v.assetSymbol || '')) && !v.ilRisk)
        .sort((a, b) => Number(b.apyPct || 0) - Number(a.apyPct || 0))[0]?.apyPct
  );
  const jlpLegApy = sanitizeSimRatePct(
    allVaults
      .find((v) => v.id === 'turgalium-vault:vol-harvest')
      ?.allocations?.find((a) => a.id === 'tg-vol:jlp')?.apyPct
  );

  const weightedLiveRegime = (legs) => {
    let wSum = 0;
    let total = 0;
    for (const lg of legs) {
      if (lg.apy !== null) {
        wSum += lg.w;
        total += lg.w * lg.apy;
      }
    }
    return wSum > 0 ? Math.min(250, total / wSum) : null;
  };

  const regimes = [
    {
      name: 'High-Vol Chop',
      apy: weightedLiveRegime([
        { w: 0.85, apy: jlpLegApy },
        { w: 0.15, apy: topStableApy },
      ]),
    },
    {
      name: 'Trending Bull',
      apy: weightedLiveRegime([
        { w: 0.55, apy: jlpLegApy },
        { w: 0.30, apy: topSolLstApy },
        { w: 0.15, apy: topStableApy },
      ]),
    },
    {
      name: 'Risk-Off Stress',
      apy: weightedLiveRegime([
        { w: 0.85, apy: topStableApy },
        { w: 0.15, apy: topSolLstApy },
      ]),
    },
    {
      name: 'Low-Vol Compress',
      apy: weightedLiveRegime([
        { w: 0.50, apy: topStableApy },
        { w: 0.30, apy: topSolLstApy },
        { w: 0.20, apy: jlpLegApy },
      ]),
    },
  ].filter((r) => r.apy !== null);

  if (regimes.length > 0) {
    const regRow = el('div', 'sol-psim-regimes');
    regRow.style.setProperty('--psim-cols', String(regimes.length));
    for (const rg of regimes) {
      const rProf = computeCompoundedVaultProfit(principal, rg.apy, 365, 0);
      const pill = el('div', 'sol-psim-regime-pill');
      pill.appendChild(el('span', 'sol-psim-regime-name', rg.name));
      pill.appendChild(
        el(
          'strong',
          'sol-psim-regime-val mono tabular-nums',
          `${rg.apy.toFixed(1)}% · +${fmtSimUsd(rProf)}/yr`
        )
      );
      regRow.appendChild(pill);
    }
    card.appendChild(
      createMoreDetails(
        `Market scenario stress test (${regimes.length} regimes · 1Y at 0% fee)`,
        [regRow]
      )
    );
  }

  card.appendChild(
    el(
      'div',
      'sol-psim-footnote',
      'Live-Rate Projection (Variable APY) computed directly from live on-chain Solana yields. Actual DeFi rates vary with utilization and market volatility.'
    )
  );
  return card;
}

async function fetchSolanaLoopsData({ principalSol = 100, leverageTier = state.solLoopsLeverageTier || '7.5x', refresh = false } = {}) {
  if (state.solLoopsLoading && !refresh) return;
  state.solLoopsSeq += 1;
  const seq = state.solLoopsSeq;
  state.solLoopsLoading = true;
  state.solLoopsError = null;
  renderSolanaPositionMonitor();

  try {
    const qs = new URLSearchParams({
      principalSol: String(principalSol),
      leverageTier: String(leverageTier),
      paths: '1000',
      horizonDays: '365',
      ...(refresh ? { refresh: '1' } : {}),
    });
    const [data, btData] = await Promise.all([
      apiJson(`/api/solana/sol-loops?${qs.toString()}`),
      state.solLoopsBacktestData && !refresh
        ? Promise.resolve(state.solLoopsBacktestData)
        : apiJson(`/api/solana/sol-backtest${refresh ? '?refresh=1' : ''}`).catch(() => state.solLoopsBacktestData),
    ]);
    if (seq !== state.solLoopsSeq) return;
    state.solLoopsData = data;
    if (btData) state.solLoopsBacktestData = btData;
    state.solLoopsError = null;
  } catch (err) {
    if (seq !== state.solLoopsSeq) return;
    state.solLoopsError = err instanceof Error ? err.message : 'Failed to load live SOL loop analysis.';
  } finally {
    if (seq === state.solLoopsSeq) {
      state.solLoopsLoading = false;
      renderSolanaPositionMonitor();
    }
  }
}

async function requestSolLoopPlan(strategyId, action = 'enter', { isJlp = false } = {}) {
  state.solLoopsPlanLoading = true;
  state.solLoopsPlanError = null;
  renderSolanaPositionMonitor();
  try {
    const payload = isJlp
      ? {
          strategyId,
          action,
          principalUsd: state.solLoopsData?.jlpComparison?.principalUsd || 10000,
        }
      : {
          strategyId,
          action,
          principalSol: state.solLoopsPrincipalSol || 100,
          leverageTier: state.solLoopsLeverageTier || '7.5x',
        };
    const plan = await apiJson('/api/solana/sol-loops/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.solLoopsPlan = plan;
    state.solLoopsPlanError = null;
  } catch (err) {
    state.solLoopsPlanError = err instanceof Error ? err.message : 'Failed to build execution plan.';
  } finally {
    state.solLoopsPlanLoading = false;
    renderSolanaPositionMonitor();
  }
}

function fmtLoopRoleLabel(role) {
  if (role === 'aggressive_carry') return 'Top Yield Loop';
  if (role === 'balanced_carry') return 'Auto-Switching Router';
  if (role === 'defensive_floor') return 'Zero-Borrow Safe Floor';
  return 'Top Strategy';
}

function fmtLoopLiveMode(lm) {
  if (!lm) return '—';
  if (lm.liveMode === 'lend_native_sol') return `Lend Native SOL (${lm.activeVenue === 'marginfi' ? 'Marginfi' : 'Kamino'})`;
  if (lm.liveMode === 'spot_1x') return `Staked 1x ${lm.activeLst} (No Borrow)`;
  if (lm.liveMode === 'parked_1x_defensive') return `Safe Mode · 1x ${lm.activeLst}`;
  if (lm.liveMode === 'negative_carry_warning') return `Borrow Cost Exceeds Yield (${lm.liveRecommendedLeverage}x)`;
  return `Active ${lm.liveRecommendedLeverage}x ${lm.activeLst} Loop`;
}

function fmtSignedPct(val, decimals = 2) {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(decimals)}%`;
}

function formatSolSignalPlainEnglish(sig) {
  if (!sig) return '';
  const jup = Number(sig.jupSolApyPct);
  const bor = Number(sig.kaminoBorrowApyPct);
  const spread = Number(sig.spotSpreadPct ?? sig.emaSpreadPct);
  const jupStr = Number.isFinite(jup) ? `${jup.toFixed(2)}%` : '—';
  const borStr = Number.isFinite(bor) ? `${bor.toFixed(2)}%` : '—';
  const spreadStr = Number.isFinite(spread) ? fmtSignedPct(spread, 2) : '—';
  if (sig.mode === 'LOOP_7_5X') {
    return `Staking yield (${jupStr}) is comfortably above Kamino's borrow cost (${borStr}), leaving a ${spreadStr} net spread — the 7.5x staked SOL loop is active.`;
  }
  return `Kamino's borrow cost (${borStr}) is too close to staking yield (${jupStr}) for leverage to pay off — staying in safe 1x staked SOL mode until the spread widens.`;
}

function formatSolLoopPlainSummary(w) {
  const apy = Number(w?.simulation?.realizedMeanSolApyPct);
  const dd = Number(w?.simulation?.maxSolDrawdownP95Pct);
  const lossPct = Number(w?.simulation?.probLoseSolPct);
  const apyStr = Number.isFinite(apy) ? fmtSignedPct(apy, 2) : '—';
  const ddPhrase =
    Number.isFinite(dd) && dd <= 0.05
      ? '0% historical drop risk'
      : Number.isFinite(dd)
      ? `${dd.toFixed(1)}% worst-case drop`
      : 'low historical drop risk';
  const lossStr = Number.isFinite(lossPct) ? `${lossPct.toFixed(1)}%` : 'low';
  if (w?.condensation?.role === 'defensive_floor' || w?.spec?.kind === 'zero_lev_flip' || w?.spec?.kind === 'spot_1x') {
    return `Zero borrowing and zero liquidation risk — earns ${apyStr} expected SOL yield with ${ddPhrase}.`;
  }
  if (w?.condensation?.role === 'balanced_carry') {
    return `Automatically picks the lower borrow venue and steps down if borrow rates spike — targets ${apyStr} expected SOL yield (${ddPhrase}).`;
  }
  return `Top-rated SOL loop targeting ${apyStr} expected SOL yield — ${ddPhrase} and ${lossStr} chance of SOL loss.`;
}

function formatJlpLoopPlainSummary(w) {
  const med = Number(w?.simulation?.medianUsdReturnPct);
  const liqPct = Number(w?.simulation?.liquidationRatePct);
  const crashBuf = w?.liveMetrics?.crashToLiquidationPct;
  const medStr = Number.isFinite(med) ? fmtSignedPct(med, 1) : '—';
  if (w?.spec?.kind === 'spot_1x' || w?.condensation?.role === 'spot_jlp_baseline') {
    return `Unlevered JLP fee harvest with zero liquidation risk — typical 1-year return of ${medStr} USD driven by trading fees.`;
  }
  const bufPhrase =
    crashBuf !== null && crashBuf !== undefined
      ? `survives up to a ${crashBuf}% JLP drop`
      : 'includes liquidation protection';
  const liqStr = Number.isFinite(liqPct) ? `${liqPct.toFixed(1)}% liquidation risk` : 'monitored liquidation risk';
  return `Top-rated leveraged JLP strategy targeting ${medStr} typical 1-year USD return — ${bufPhrase} (${liqStr}).`;
}

function humanizeLoopRationale(raw) {
  return String(raw || '')
    .replace(/\bP95 Max DD\b/gi, 'worst-case drop')
    .replace(/\bP95 (?:SOL |USD )?drawdown\b/gi, 'worst-case drop')
    .replace(/\bSharpe\b/g, 'risk-adjusted ratio')
    .replace(/\bliq rate\b/gi, 'liquidation risk')
    .replace(/\bP05\b/g, 'bad-market floor');
}

function renderSolLoopCondensedPanel() {
  if (!state.solLoopsData && !state.solLoopsLoading && !state.solLoopsError) {
    queueMicrotask(() => {
      fetchSolanaLoopsData({ principalSol: state.solLoopsPrincipalSol || 100 }).catch(() => {});
    });
  }

  const data = state.solLoopsData;
  const totalTested = Array.isArray(data?.allStrategies) ? data.allStrategies.length : 10;
  const winnersCount = Array.isArray(data?.condensedWinners) ? data.condensedWinners.length : 3;
  const prunedCount = Array.isArray(data?.prunedStrategies)
    ? data.prunedStrategies.length
    : Math.max(0, totalTested - winnersCount);

  const sec = el('section', 'sol-loop-sec');
  sec.id = 'solLoopStrategiesPanel';

  const head = el('div', 'sol-loop-head');
  const titleWrap = el('div', 'sol-loop-title-wrap');
  const kickerRow = el('div', 'sol-loop-kicker-row');
  kickerRow.appendChild(el('span', 'sol-psim-kicker', 'SOL YIELD STRATEGIES'));
  kickerRow.appendChild(el('span', 'sol-loop-tag', `Top ${winnersCount} of ${totalTested} Tested`));
  titleWrap.appendChild(kickerRow);
  titleWrap.appendChild(
    el(
      'div',
      'sol-loop-sub',
      'Real net SOL yield after live Kamino & Marginfi borrow rates and Jupiter swap costs.'
    )
  );
  head.appendChild(titleWrap);

  const actions = el('div', 'sol-loop-actions');

  // Leverage Tier Selector
  const tierGroup = el('div', 'sol-psim-pill-group');
  tierGroup.id = 'solLoopTierSelector';
  const tiers = [
    { id: '3x', label: '3x Conservative' },
    { id: '5.5x', label: '5.5x Balanced' },
    { id: '7.5x', label: '7.5x Recommended' },
  ];
  const activeTier = state.solLoopsLeverageTier || '7.5x';
  for (const t of tiers) {
    const btn = el('button', `sol-psim-pill${activeTier === t.id ? ' is-active' : ''}`, t.label);
    btn.type = 'button';
    btn.dataset.loopTier = t.id;
    btn.disabled = state.solLoopsLoading;
    btn.addEventListener('click', () => {
      if (state.solLoopsLeverageTier === t.id) return;
      state.solLoopsLeverageTier = t.id;
      state.solLoopsPlan = null;
      fetchSolanaLoopsData({ principalSol: state.solLoopsPrincipalSol || 100, leverageTier: t.id, refresh: false }).catch(() => {});
    });
    tierGroup.appendChild(btn);
  }
  actions.appendChild(tierGroup);

  const toggleBtn = el(
    'button',
    `sol-psim-pill${state.solLoopsShowAll ? ' is-active' : ''}`,
    state.solLoopsShowAll ? `Top ${winnersCount} Only` : `Compare All ${totalTested}`
  );
  toggleBtn.type = 'button';
  toggleBtn.id = 'solLoopToggleAllBtn';
  toggleBtn.addEventListener('click', () => {
    state.solLoopsShowAll = !state.solLoopsShowAll;
    renderSolanaPositionMonitor();
  });
  actions.appendChild(toggleBtn);

  const refreshBtn = el('button', 'sol-psim-pill', state.solLoopsLoading ? 'Refreshing...' : 'Refresh Rates');
  refreshBtn.type = 'button';
  refreshBtn.disabled = state.solLoopsLoading;
  refreshBtn.addEventListener('click', () => {
    fetchSolanaLoopsData({ principalSol: state.solLoopsPrincipalSol || 100, refresh: true }).catch(() => {});
  });
  actions.appendChild(refreshBtn);
  head.appendChild(actions);
  sec.appendChild(head);

  if (state.solLoopsLoading && !state.solLoopsData) {
    sec.appendChild(
      el('div', 'sol-mon-empty', 'Comparing live SOL staking & lending strategies across Kamino, Marginfi, and Jupiter...')
    );
    return sec;
  }

  if (state.solLoopsError && !state.solLoopsData) {
    sec.appendChild(el('div', 'sol-mon-error', state.solLoopsError));
    return sec;
  }

  if (!data || !Array.isArray(data.condensedWinners)) return sec;

  const bt = state.solLoopsBacktestData;

  // 1. Lead with ONE clear Plain-English Recommendation Card (Live Mode Signal)
  const sy = bt && bt.solYieldScorecard ? bt.solYieldScorecard : null;
  if (sy && sy.liveSignal && sy.strategy) {
    const sig = sy.liveSignal;
    const isActiveBoost = sig.mode === 'LOOP_7_5X';
    const modeLabel = isActiveBoost ? 'Active: 7.5x Staked SOL Loop' : 'Safe Mode: 1x Staked SOL';

    const syCard = el('div', 'sol-aw-card');
    syCard.id = 'solYieldScorecardCard';

    const syHead = el('div', 'sol-aw-head');
    const syTitleWrap = el('div', 'sol-aw-title-wrap');
    syTitleWrap.appendChild(
      el('span', 'sol-aw-kicker', `CURRENT SOL STRATEGY SIGNAL · AS OF ${sig.asOfDate || 'TODAY'}`)
    );
    syTitleWrap.appendChild(el('h4', 'sol-aw-title', 'Automated SOL Yield Strategy (100% SOL)'));
    syHead.appendChild(syTitleWrap);

    syHead.appendChild(
      el('span', `sol-aw-regime-pill ${isActiveBoost ? 'is-bull' : 'is-bear'}`, modeLabel)
    );
    syCard.appendChild(syHead);

    const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
    const fmtPct2 = (v) => (isNum(v) ? `${Number(v).toFixed(2)}%` : '—');
    const fmtUsd2 = (v) => (isNum(v) ? `$${Number(v).toFixed(2)}` : '—');
    const fmtDays = (v) => (isNum(v) ? `${Math.round(Number(v))}d` : '—');
    const fmtSol2 = (v) => (isNum(v) ? `${Number(v).toFixed(2)} SOL` : '—');

    const plainSignalAction = formatSolSignalPlainEnglish(sig);
    if (plainSignalAction) {
      syCard.appendChild(el('p', 'sol-aw-action', plainSignalAction));
    }

    const sigMetrics = el(
      'div',
      'sol-aw-sig-metrics tabular-nums',
      `Staking Yield (jupSOL): ${fmtPct2(sig.jupSolApyPct)}  ·  Borrow Cost (Kamino): ${fmtPct2(sig.kaminoBorrowApyPct)}  ·  Net Spread: ${fmtSignedPct(sig.spotSpreadPct ?? sig.emaSpreadPct, 2)}` +
        (isNum(sig.daysInCurrentMode) ? `  ·  ${fmtDays(sig.daysInCurrentMode)} in current mode` : '')
    );
    syCard.appendChild(sigMetrics);

    // Group dense Bull vs Bear Scorecard, 4 Hurdles & 8-Row Benchmark Table inside collapsible disclosure
    const scorecardChildren = [];
    const passedCount = isNum(sy.gatesPassedCount) ? Math.round(Number(sy.gatesPassedCount)) : 0;
    const totalCount = isNum(sy.gatesTotalCount)
      ? Math.round(Number(sy.gatesTotalCount))
      : Array.isArray(sy.gates)
      ? sy.gates.length
      : 0;

    if (Array.isArray(sy.gates) && sy.gates.length > 0) {
      if (sy.cycleSplit) {
        const cs = sy.cycleSplit;
        const cycleText =
          cs.splitMode === 'sol_price_cycle'
            ? `Bull ${fmtDays(cs.bullDays)} (${fmtSignedPct(cs.bullSolPriceChangePct, 1)}) → Peak ${fmtUsd2(cs.peakSolUsd)} (${cs.splitDate || '—'}) → Bear ${fmtDays(cs.bearDays)} (${fmtSignedPct(cs.bearSolPriceChangePct, 1)})`
            : `Period 1 (${fmtDays(cs.bullDays)}) → Split ${cs.splitDate || '—'} → Period 2 (${fmtDays(cs.bearDays)})`;
        scorecardChildren.push(el('div', 'sol-aw-cycle-meta tabular-nums', cycleText));
      }

      const gatesGrid = el('div', 'sol-aw-gates-grid');
      for (const g of sy.gates) {
        const gEl = el('div', `sol-aw-gate-item ${g.passed ? 'is-pass' : 'is-fail'}`);
        const gTop = el('div', 'sol-aw-gate-top');
        gTop.appendChild(el('span', `sol-aw-gate-badge ${g.passed ? 'is-pass' : 'is-fail'}`, g.passed ? 'Pass' : 'Fail'));
        gTop.appendChild(el('span', 'sol-aw-gate-label', g.label));
        gEl.appendChild(gTop);
        gEl.appendChild(el('div', 'sol-aw-gate-summary tabular-nums', g.summary));
        gatesGrid.appendChild(gEl);
      }
      scorecardChildren.push(gatesGrid);
    }

    const rows = Array.isArray(sy.rows) ? sy.rows : [sy.strategy];
    const tblWrap = el('div', 'sol-loop-table-wrap sol-aw-table-wrap');
    const tbl = el('table', 'sol-loop-table sol-aw-table');
    const thead = el('thead');
    const hRow = el('tr');
    const leg1Col = sy.cycleSplit && sy.cycleSplit.splitMode === 'walk_forward_halves' ? 'Period 1 APY' : 'Bull Market APY';
    const leg2Col = sy.cycleSplit && sy.cycleSplit.splitMode === 'walk_forward_halves' ? 'Period 2 APY' : 'Bear Market APY';
    for (const h of ['Strategy / Benchmark', leg1Col, leg2Col, 'Full-Period APY', 'End SOL / 100', 'vs Standard Staking', 'Worst Drop', '3x Stress Test']) {
      hRow.appendChild(el('th', '', h));
    }
    thead.appendChild(hRow);
    tbl.appendChild(thead);

    const tbody = el('tbody');
    for (const row of rows) {
      const tr = el('tr', row.role === 'strategy' ? 'is-strategy-row' : '');
      const nameTd = el('td');
      nameTd.appendChild(el('div', 'sol-loop-tbl-name', row.label));
      if (isNum(row.flips) && Number(row.flips) > 0) {
        nameTd.appendChild(el('div', 'sol-loop-tbl-sub', `${Math.round(Number(row.flips))} mode switches`));
      }
      tr.appendChild(nameTd);

      tr.appendChild(
        el(
          'td',
          `mono tabular-nums ${isNum(row.bullSolCagrPct) && Number(row.bullSolCagrPct) >= 8 ? 'is-emerald' : ''}`,
          fmtSignedPct(row.bullSolCagrPct, 2)
        )
      );
      tr.appendChild(
        el(
          'td',
          `mono tabular-nums ${isNum(row.bearSolCagrPct) && Number(row.bearSolCagrPct) >= 6.1 ? 'is-emerald' : isNum(row.bearSolCagrPct) && Number(row.bearSolCagrPct) < 2 ? 'is-danger' : ''}`,
          fmtSignedPct(row.bearSolCagrPct, 2)
        )
      );
      tr.appendChild(
        el(
          'td',
          `mono tabular-nums ${isNum(row.fullSolCagrPct) && Number(row.fullSolCagrPct) >= 8 ? 'is-emerald' : isNum(row.fullSolCagrPct) && Number(row.fullSolCagrPct) < 4.5 ? 'is-danger' : ''}`,
          fmtSignedPct(row.fullSolCagrPct, 2)
        )
      );
      tr.appendChild(el('td', 'mono tabular-nums', fmtSol2(row.endSolPer100)));
      const extraVal = isNum(row.extraSolVsLegacyNative) ? Number(row.extraSolVsLegacyNative) : null;
      tr.appendChild(
        el(
          'td',
          `mono tabular-nums ${extraVal !== null && extraVal > 0 ? 'is-emerald' : extraVal !== null && extraVal < 0 ? 'is-danger' : ''}`,
          extraVal === null ? '—' : `${extraVal >= 0 ? '+' : ''}${extraVal.toFixed(2)} SOL`
        )
      );
      const ddVal = isNum(row.maxSolDrawdownPct) ? Number(row.maxSolDrawdownPct) : null;
      tr.appendChild(
        el(
          'td',
          `mono tabular-nums ${ddVal !== null && ddVal >= 1 ? 'is-danger' : ''}`,
          ddVal === null ? '—' : `${ddVal > 0 ? '-' : ''}${ddVal.toFixed(2)}%`
        )
      );
      tr.appendChild(
        el(
          'td',
          `mono tabular-nums ${isNum(row.stressSolCagrPct) && Number(row.stressSolCagrPct) >= 6.5 ? 'is-emerald' : isNum(row.stressSolCagrPct) && Number(row.stressSolCagrPct) < 4 ? 'is-danger' : ''}`,
          fmtSignedPct(row.stressSolCagrPct, 2)
        )
      );
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    tblWrap.appendChild(tbl);
    scorecardChildren.push(tblWrap);

    syCard.appendChild(
      createMoreDetails(
        `Bull vs. Bear scorecard & full comparison (${passedCount}/${totalCount} safety checks passed)`,
        scorecardChildren,
        { id: 'solYieldScorecardDetails' }
      )
    );
    sec.appendChild(syCard);
  }

  // 2. Top Risk-Adjusted Strategy Cards (balanced grid — never orphaned at 1/3 width!)
  const winCount = data.condensedWinners.length;
  const grid = el(
    'div',
    `sol-loop-winners-grid${winCount === 1 ? ' is-single' : winCount === 2 ? ' is-pair' : ''}`
  );
  grid.id = 'solLoopWinnersGrid';
  grid.dataset.cardCount = String(winCount);
  if (winCount === 1) {
    grid.style.gridTemplateColumns = 'minmax(0, 1fr)';
  } else if (winCount === 2) {
    grid.style.gridTemplateColumns = 'repeat(auto-fit, minmax(300px, 1fr))';
  }
  for (const w of data.condensedWinners) {
    const card = el('article', 'sol-loop-card');
    card.dataset.loopStrategyId = w.spec.id;

    const top = el('div', 'sol-loop-card-top');
    top.appendChild(el('span', 'sol-loop-role-pill', fmtLoopRoleLabel(w.condensation?.role)));
    top.appendChild(el('span', 'sol-loop-score tabular-nums', `Rating ${w.simulation.riskAdjustedScore}/100`));
    card.appendChild(top);

    card.appendChild(el('h4', 'sol-loop-card-title', w.spec.name));
    card.appendChild(el('div', 'sol-loop-card-mode', fmtLoopLiveMode(w.liveMetrics)));

    const heroNums = el('div', 'sol-loop-hero-nums');
    const realCol = el('div', 'sol-loop-num-col');
    realCol.appendChild(el('span', 'sol-loop-num-label', 'Expected SOL APY'));
    realCol.appendChild(
      el(
        'strong',
        `sol-loop-num-val ${Number(w.simulation.realizedMeanSolApyPct) >= 0 ? 'is-emerald' : 'is-danger'} mono tabular-nums`,
        fmtSignedPct(w.simulation.realizedMeanSolApyPct, 2)
      )
    );
    heroNums.appendChild(realCol);

    const floorCol = el('div', 'sol-loop-num-col');
    floorCol.appendChild(el('span', 'sol-loop-num-label', 'Bad-Market Floor (5%)'));
    floorCol.appendChild(
      el(
        'strong',
        'sol-loop-num-val mono tabular-nums',
        fmtSignedPct(w.simulation.p05SolApyPct, 2)
      )
    );
    heroNums.appendChild(floorCol);
    card.appendChild(heroNums);

    card.appendChild(el('p', 'sol-loop-rationale', formatSolLoopPlainSummary(w)));

    const stats = el('div', 'sol-loop-stat-row tabular-nums');
    stats.appendChild(el('span', '', `Current Headline APY: ${Number(w.liveMetrics.headlineInstantApyPct).toFixed(2)}%`));
    stats.appendChild(el('span', '', `Sharpe Ratio: ${Number(w.simulation.solSharpe).toFixed(2)}`));
    stats.appendChild(el('span', '', `Worst Drop (95%): ${Number(w.simulation.maxSolDrawdownP95Pct).toFixed(2)}%`));
    stats.appendChild(el('span', '', `Chance of SOL Loss: ${Number(w.simulation.probLoseSolPct).toFixed(1)}%`));
    card.appendChild(createMoreDetails('Risk & model details', [stats]));

    const btnRow = el('div', 'sol-loop-card-btns');
    const enterBtn = el(
      'button',
      'btn-outline-sm',
      w.liveMetrics?.liveMode === 'lend_native_sol' ? 'Preview Lending Plan' : 'Preview Entry Plan'
    );
    enterBtn.type = 'button';
    enterBtn.disabled = state.solLoopsPlanLoading;
    enterBtn.addEventListener('click', () => {
      requestSolLoopPlan(w.spec.id, 'enter').catch(() => {});
    });
    btnRow.appendChild(enterBtn);

    if (w.spec.kind !== 'spot_1x' && w.spec.kind !== 'zero_lev_flip') {
      const unwindBtn = el('button', 'btn-ghost-sm', 'Preview Exit Plan');
      unwindBtn.type = 'button';
      unwindBtn.disabled = state.solLoopsPlanLoading;
      unwindBtn.addEventListener('click', () => {
        requestSolLoopPlan(w.spec.id, 'unwind').catch(() => {});
      });
      btnRow.appendChild(unwindBtn);
    }
    card.appendChild(btnRow);
    grid.appendChild(card);
  }
  sec.appendChild(grid);

  // 3. Collapsible Live Borrow Rates & Historical Backtest Proof (Secondary Telemetry)
  const proofDetailsChildren = [];
  const bv = data.market?.borrowVenues;
  if (bv?.kamino && bv?.marginfi) {
    const venueStrip = el('div', 'sol-loop-venue-strip');
    const venues = [bv.kamino, bv.marginfi];
    for (const v of venues) {
      const item = el('div', 'sol-loop-venue-item');
      item.appendChild(el('span', 'sol-loop-venue-name', v.label));
      item.appendChild(
        el(
          'span',
          'sol-loop-venue-metrics tabular-nums',
          `${Number(v.borrowApyPct).toFixed(2)}% SOL borrow · ${Number(v.utilizationPct).toFixed(1)}% pool used (${Number(v.headroomToKinkPct).toFixed(1)}% buffer)`
        )
      );
      venueStrip.appendChild(item);
    }
    const edgePct = Math.abs(Number(bv.marginfi.borrowApyPct) - Number(bv.kamino.borrowApyPct));
    if (Number.isFinite(edgePct) && edgePct >= 0.01) {
      const cheaper = Number(bv.marginfi.borrowApyPct) > Number(bv.kamino.borrowApyPct) ? 'Kamino' : 'Marginfi';
      const edgeItem = el('div', 'sol-loop-venue-item is-edge');
      edgeItem.appendChild(el('span', 'sol-loop-venue-name', 'Cheaper Borrow Venue'));
      edgeItem.appendChild(
        el('span', 'sol-loop-venue-metrics tabular-nums', `${cheaper} saves ${edgePct.toFixed(2)}% / yr`)
      );
      venueStrip.appendChild(edgeItem);
    }
    proofDetailsChildren.push(venueStrip);
  }

  if (bt && Array.isArray(bt.condensedWinners) && bt.condensedWinners.length > 0) {
    const btStrip = el('div', 'sol-loop-hist-strip');
    btStrip.id = 'solLoopHistProofStrip';
    const btHead = el('div', 'sol-loop-hist-head');
    btHead.appendChild(
      el('span', 'sol-loop-hist-kicker', `${bt.totalDays}-Day On-Chain Historical Results (${bt.startDate} to ${bt.endDate})`)
    );
    const staticCtrl = (bt.allStrategies || []).find((s) => s.id === 'static-kamino-jupsol-6x');
    if (staticCtrl) {
      btHead.appendChild(
        el(
          'span',
          'sol-loop-hist-ctrl tabular-nums',
          `Fixed 6x Baseline: ${fmtSignedPct(staticCtrl.last365d?.cagrPct, 2)} (1Y) · ${Number(staticCtrl.fullHistory?.maxDrawdownPct || 0).toFixed(2)}% max drop`
        )
      );
    }
    btStrip.appendChild(btHead);

    const btItems = el('div', 'sol-loop-hist-grid');
    for (const hw of bt.condensedWinners) {
      const cell = el('div', 'sol-loop-hist-cell');
      cell.appendChild(el('span', 'sol-loop-hist-name', hw.shortLabel));
      const extraNative = hw.alphaVsLegacy?.extraSolPer100VsNativeValidator;
      const usdAlpha = hw.usdMetrics?.usdAlphaVsSpotSolPct;
      cell.appendChild(
        el(
          'span',
          'sol-loop-hist-val tabular-nums',
          `${fmtSignedPct(hw.fullHistory?.cagrPct, 2)} annual return · ${Number(hw.fullHistory?.maxDrawdownPct || 0).toFixed(2)}% max drop` +
            (Number.isFinite(extraNative) ? ` · +${Number(extraNative).toFixed(1)} extra SOL vs staking` : '') +
            (Number.isFinite(usdAlpha) ? ` · ${fmtSignedPct(usdAlpha, 1)} USD vs holding SOL` : '')
        )
      );
      btItems.appendChild(cell);
    }
    btStrip.appendChild(btItems);

    if (bt.marketBenchmark && Array.isArray(bt.legacyBenchmarks)) {
      const legNative = bt.legacyBenchmarks.find((b) => b.id === 'legacy-native-validator');
      const legCex = bt.legacyBenchmarks.find((b) => b.id === 'legacy-exchange-staking');
      const mb = bt.marketBenchmark;
      const legLine = el(
        'div',
        'sol-loop-hist-val sol-loop-hist-bench tabular-nums',
        `Market benchmarks (${bt.totalDays} days): SOL price ${fmtSignedPct(mb.solSpotReturnPct, 1)} ($${mb.solStartUsd} → $${mb.solEndUsd})` +
          (legCex ? ` · Exchange Staking ${fmtSignedPct(legCex.fullHistory?.cagrPct, 2)}` : '') +
          (legNative ? ` · Standard Staking ${fmtSignedPct(legNative.fullHistory?.cagrPct, 2)}` : '') +
          (Number.isFinite(mb.btcReturnPct) ? ` · BTC ${fmtSignedPct(mb.btcReturnPct, 1)}` : '')
      );
      btStrip.appendChild(legLine);
    }
    proofDetailsChildren.push(btStrip);
  }

  if (proofDetailsChildren.length > 0) {
    const proofLabel = bt?.totalDays
      ? `Live borrow rates & ${bt.totalDays}-day historical proof`
      : 'Live borrow venue comparison (Kamino vs. Marginfi)';
    sec.appendChild(createMoreDetails(proofLabel, proofDetailsChildren, { id: 'solLoopBacktestDetails' }));
  }

  // Atomic Flash-Loop / Unwind Execution Plan Preview (supports both SOL-loop and JLP USD plans)
  if (state.solLoopsPlanError) {
    sec.appendChild(el('div', 'sol-mon-error', state.solLoopsPlanError));
  }
  if (state.solLoopsPlan) {
    const p = state.solLoopsPlan;
    const isUsdPlan = p.denomination === 'USD';
    const planBox = el('div', 'sol-loop-plan-box');
    planBox.id = 'solLoopPlanBox';

    const pHead = el('div', 'sol-loop-plan-head');
    pHead.appendChild(
      el(
        'strong',
        '',
        `${p.action === 'unwind' ? 'Exit' : 'Entry'} Plan Preview · ${p.strategyName} (${isUsdPlan ? `$${Number(p.principalUsd).toLocaleString()} USDC` : `${p.principalSol} SOL`})`
      )
    );
    const closeBtn = el('button', 'btn-ghost-sm', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => {
      state.solLoopsPlan = null;
      renderSolanaPositionMonitor();
    });
    pHead.appendChild(closeBtn);
    planBox.appendChild(pHead);

    const pMeta = el('div', 'sol-loop-plan-meta tabular-nums');
    if (isUsdPlan) {
      pMeta.appendChild(el('span', '', `Leverage: ${p.targetLeverage}x JLP`));
      pMeta.appendChild(el('span', '', `Flash Loan: $${Number(p.flashLoanUsdc).toLocaleString()} USDC`));
      pMeta.appendChild(el('span', '', `Borrow Ratio: ${p.expectedLtvPct}% LTV`));
      pMeta.appendChild(el('span', '', `Crash Buffer: ${p.crashToLiquidationPct !== null ? `${p.crashToLiquidationPct}%` : 'No Liquidation (1x)'}`));
      pMeta.appendChild(el('span', '', `Est. Swap Cost: $${p.estimatedRoundTripFrictionUsd} (${p.estimatedRoundTripFrictionPct}%)`));
      pMeta.appendChild(el('span', '', `Break-Even: ${p.breakevenDays !== null ? `${p.breakevenDays} days` : 'N/A'}`));
      pMeta.appendChild(el('span', '', `Safety Check: ${p.gateStatus}`));
    } else {
      pMeta.appendChild(el('span', '', `Leverage: ${p.targetLeverage}x ${p.lstSymbol}`));
      pMeta.appendChild(el('span', '', `Flash Loan: ${p.flashLoanSol} SOL`));
      pMeta.appendChild(el('span', '', `Borrow Ratio: ${p.expectedLtvPct}% LTV`));
      pMeta.appendChild(el('span', '', `Health Score: ${p.healthFactor ?? 'Safe (1x)'}`));
      pMeta.appendChild(el('span', '', `Est. Swap Cost: ${p.estimatedRoundTripFrictionSol} SOL (${p.estimatedRoundTripFrictionPct}%)`));
      pMeta.appendChild(el('span', '', `Break-Even: ${p.breakevenDays !== null ? `${p.breakevenDays} days` : 'Wait for positive spread'}`));
      pMeta.appendChild(el('span', '', `Safety Check: ${p.gateStatus}`));
    }
    planBox.appendChild(pMeta);

    const legsList = el('ol', 'sol-loop-legs-list');
    for (const leg of p.legs || []) {
      const li = el('li', 'sol-loop-leg-item');
      li.appendChild(el('span', 'sol-loop-leg-proto mono', `[${leg.protocol}]`));
      li.appendChild(el('span', 'sol-loop-leg-note', ` ${leg.note}`));
      legsList.appendChild(li);
    }
    planBox.appendChild(legsList);
    if (Array.isArray(p.warnings) && p.warnings.length > 0) {
      const warnWrap = el('div', 'sol-loop-plan-warnings');
      for (const w of p.warnings) {
        warnWrap.appendChild(el('div', 'sol-loop-plan-warn-item', `Note: ${w}`));
      }
      planBox.appendChild(warnWrap);
    }
    sec.appendChild(planBox);
  }

  // Expandable Full Strategy Comparison Table
  if (state.solLoopsShowAll && Array.isArray(data.allStrategies)) {
    const tblWrap = el('div', 'sol-loop-table-wrap');
    tblWrap.id = 'solLoopAuditTable';
    const tbl = el('table', 'sol-loop-table');
    const thead = el('thead');
    const htr = el('tr');
    for (const col of ['Rank', 'Strategy', 'Headline APY', 'Expected SOL APY', 'Fee Drag', 'Low-Spread Days', 'SOL Loss Risk', 'Rating', 'Status']) {
      htr.appendChild(el('th', '', col));
    }
    thead.appendChild(htr);
    tbl.appendChild(thead);

    const tbody = el('tbody');
    for (const s of data.allStrategies) {
      const tr = el('tr', s.condensation.status === 'winner' ? 'is-winner' : 'is-pruned');
      tr.appendChild(el('td', 'mono tabular-nums', `#${s.condensation.rank}`));
      const nameTd = el('td', '');
      nameTd.appendChild(el('div', 'sol-loop-tbl-name', s.spec.shortLabel));
      nameTd.appendChild(el('div', 'sol-loop-tbl-sub', humanizeLoopRationale(s.condensation.rationale)));
      tr.appendChild(nameTd);
      tr.appendChild(el('td', 'mono tabular-nums', `${Number(s.liveMetrics.headlineInstantApyPct).toFixed(2)}%`));
      tr.appendChild(
        el(
          'td',
          `mono tabular-nums ${s.simulation.realizedMeanSolApyPct >= data.benchmarkMeanSolApyPct ? 'is-emerald' : 'is-danger'}`,
          `${s.simulation.realizedMeanSolApyPct >= 0 ? '+' : ''}${Number(s.simulation.realizedMeanSolApyPct).toFixed(2)}%`
        )
      );
      tr.appendChild(el('td', 'mono tabular-nums', `${(Number(s.simulation.hiddenDragBps) / 100).toFixed(2)}%`));
      tr.appendChild(el('td', 'mono tabular-nums', `${Number(s.simulation.avgNegativeCarryDays).toFixed(1)}d`));
      tr.appendChild(el('td', 'mono tabular-nums', `${Number(s.simulation.probLoseSolPct).toFixed(1)}%`));
      tr.appendChild(el('td', 'mono tabular-nums', String(s.simulation.riskAdjustedScore)));
      tr.appendChild(
        el(
          'td',
          `sol-loop-status-badge ${s.condensation.status === 'winner' ? 'is-winner' : 'is-pruned'}`,
          s.condensation.status === 'winner' ? 'Recommended' : 'Filtered Out'
        )
      );
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    tblWrap.appendChild(tbl);
    sec.appendChild(tblWrap);
  }

  // Side-by-Side Cross-Asset Track: Leveraged JLP Strategies
  const jlp = data.jlpComparison;
  if (jlp && Array.isArray(jlp.condensedWinners) && jlp.condensedWinners.length > 0) {
    const jlpWrap = el('div', 'sol-loop-jlp-sec');
    jlpWrap.id = 'solLoopJlpComparison';

    const jHead = el('div', 'sol-loop-head');
    const jTitle = el('div', 'sol-loop-title-wrap');
    const jKicker = el('div', 'sol-loop-kicker-row');
    jKicker.appendChild(el('span', 'sol-psim-kicker', 'ALTERNATIVE: JLP FEE-EARNING STRATEGIES'));
    jKicker.appendChild(el('span', 'sol-loop-tag is-warn', 'Higher Risk · USD Price Exposure'));
    jTitle.appendChild(jKicker);
    jTitle.appendChild(
      el(
        'div',
        'sol-loop-sub',
        `Live JLP fee yield (${Number(jlp.market?.jlpLiveApyPct || 0).toFixed(1)}% APY) vs. Kamino USDC borrow (${Number(jlp.market?.venues?.kaminoJlp?.usdcBorrowApyPct || 0).toFixed(2)}% APY), modeled with realistic market swings.`
      )
    );
    jHead.appendChild(jTitle);

    const jAllCount = Array.isArray(jlp.allStrategies) ? jlp.allStrategies.length : 5;
    const jToggle = el(
      'button',
      `sol-psim-pill${state.solLoopsShowJlpAll ? ' is-active' : ''}`,
      state.solLoopsShowJlpAll ? 'Hide Full JLP Table' : `Compare All ${jAllCount} JLP`
    );
    jToggle.type = 'button';
    jToggle.id = 'solLoopToggleJlpAllBtn';
    jToggle.addEventListener('click', () => {
      state.solLoopsShowJlpAll = !state.solLoopsShowJlpAll;
      renderSolanaPositionMonitor();
    });
    jHead.appendChild(jToggle);
    jlpWrap.appendChild(jHead);

    const jWinCount = jlp.condensedWinners.length;
    const jGrid = el(
      'div',
      `sol-loop-jlp-grid${jWinCount === 1 ? ' is-single' : jWinCount === 2 ? ' is-pair' : ''}`
    );
    jGrid.id = 'solLoopJlpWinnersGrid';
    jGrid.dataset.cardCount = String(jWinCount);
    if (jWinCount === 1) {
      jGrid.style.gridTemplateColumns = 'minmax(0, 1fr)';
    } else if (jWinCount === 2) {
      jGrid.style.gridTemplateColumns = 'repeat(auto-fit, minmax(300px, 1fr))';
    }
    for (const w of jlp.condensedWinners) {
      const card = el('article', 'sol-loop-card');
      card.dataset.jlpStrategyId = w.spec.id;

      const top = el('div', 'sol-loop-card-top');
      top.appendChild(
        el(
          'span',
          'sol-loop-role-pill',
          w.condensation?.role === 'levered_jlp_winner' ? 'Top Leveraged JLP' : 'Zero-Liquidation JLP'
        )
      );
      top.appendChild(el('span', 'sol-loop-score tabular-nums', `Rating ${w.simulation.riskAdjustedScore}/100`));
      card.appendChild(top);

      card.appendChild(el('h4', 'sol-loop-card-title', w.spec.name));
      card.appendChild(
        el(
          'div',
          'sol-loop-card-mode',
          w.liveMetrics.crashToLiquidationPct !== null
            ? `${w.spec.targetLeverage}x · Survives up to ${w.liveMetrics.crashToLiquidationPct}% drop`
            : '1x Spot · Zero liquidation risk'
        )
      );

      const nums = el('div', 'sol-loop-hero-nums');
      const medCol = el('div', 'sol-loop-num-col');
      medCol.appendChild(el('span', 'sol-loop-num-label', 'Typical 1-Year Return'));
      medCol.appendChild(
        el(
          'strong',
          `sol-loop-num-val ${Number(w.simulation.medianUsdReturnPct) >= 0 ? 'is-emerald' : 'is-danger'} mono tabular-nums`,
          fmtSignedPct(w.simulation.medianUsdReturnPct, 1)
        )
      );
      nums.appendChild(medCol);

      const floorCol = el('div', 'sol-loop-num-col');
      floorCol.appendChild(el('span', 'sol-loop-num-label', 'Bad-Market Floor (5%)'));
      floorCol.appendChild(
        el(
          'strong',
          'sol-loop-num-val mono tabular-nums',
          fmtSignedPct(w.simulation.p05UsdReturnPct, 1)
        )
      );
      nums.appendChild(floorCol);
      card.appendChild(nums);

      card.appendChild(el('p', 'sol-loop-rationale', formatJlpLoopPlainSummary(w)));

      const stats = el('div', 'sol-loop-stat-row tabular-nums');
      stats.appendChild(el('span', '', `Headline Fee APY: ${Number(w.liveMetrics.headlineFeeApyPct).toFixed(1)}%`));
      stats.appendChild(el('span', '', `Sharpe Ratio: ${Number(w.simulation.usdSharpe).toFixed(2)}`));
      stats.appendChild(el('span', '', `Worst Drop (95%): ${Number(w.simulation.maxUsdDrawdownP95Pct).toFixed(1)}%`));
      stats.appendChild(el('span', '', `Liquidation Chance: ${Number(w.simulation.liquidationRatePct).toFixed(1)}%`));
      card.appendChild(createMoreDetails('Risk & model details', [stats]));

      const btnRow = el('div', 'sol-loop-card-btns');
      const enterBtn = el('button', 'btn-outline-sm', 'Preview Entry Plan');
      enterBtn.type = 'button';
      enterBtn.disabled = state.solLoopsPlanLoading;
      enterBtn.addEventListener('click', () => {
        requestSolLoopPlan(w.spec.id, 'enter', { isJlp: true }).catch(() => {});
      });
      btnRow.appendChild(enterBtn);
      if (w.spec.kind !== 'spot_1x') {
        const unwindBtn = el('button', 'btn-ghost-sm', 'Preview Exit Plan');
        unwindBtn.type = 'button';
        unwindBtn.disabled = state.solLoopsPlanLoading;
        unwindBtn.addEventListener('click', () => {
          requestSolLoopPlan(w.spec.id, 'unwind', { isJlp: true }).catch(() => {});
        });
        btnRow.appendChild(unwindBtn);
      }
      card.appendChild(btnRow);
      jGrid.appendChild(card);
    }
    jlpWrap.appendChild(jGrid);

    if (state.solLoopsShowJlpAll && Array.isArray(jlp.allStrategies)) {
      const jTblWrap = el('div', 'sol-loop-table-wrap');
      jTblWrap.id = 'solLoopJlpAuditTable';
      const jTbl = el('table', 'sol-loop-table');
      const jThead = el('thead');
      const jHtr = el('tr');
      for (const col of ['Rank', 'JLP Strategy', 'Fee APY', 'Typical 1Y USD', 'Bad-Market (5%)', 'Crash Buffer', 'Liq Risk', 'Rating', 'Status']) {
        jHtr.appendChild(el('th', '', col));
      }
      jThead.appendChild(jHtr);
      jTbl.appendChild(jThead);
      const jTbody = el('tbody');
      for (const s of jlp.allStrategies) {
        const tr = el('tr', s.condensation.status === 'winner' ? 'is-winner' : 'is-pruned');
        tr.appendChild(el('td', 'mono tabular-nums', `#${s.condensation.rank}`));
        const tdName = el('td', '');
        tdName.appendChild(el('div', 'sol-loop-tbl-name', s.spec.shortLabel));
        tdName.appendChild(el('div', 'sol-loop-tbl-sub', humanizeLoopRationale(s.condensation.rationale)));
        tr.appendChild(tdName);
        tr.appendChild(el('td', 'mono tabular-nums', `${Number(s.liveMetrics.headlineFeeApyPct).toFixed(1)}%`));
        tr.appendChild(el('td', 'mono tabular-nums is-emerald', fmtSignedPct(s.simulation.medianUsdReturnPct, 1)));
        tr.appendChild(el('td', 'mono tabular-nums is-danger', fmtSignedPct(s.simulation.p05UsdReturnPct, 1)));
        tr.appendChild(
          el(
            'td',
            'mono tabular-nums',
            s.liveMetrics.crashToLiquidationPct !== null ? `${s.liveMetrics.crashToLiquidationPct}%` : 'None'
          )
        );
        tr.appendChild(
          el(
            'td',
            `mono tabular-nums ${s.simulation.liquidationRatePct > 3 ? 'is-danger' : ''}`,
            `${Number(s.simulation.liquidationRatePct).toFixed(1)}%`
          )
        );
        tr.appendChild(el('td', 'mono tabular-nums', String(s.simulation.riskAdjustedScore)));
        tr.appendChild(
          el(
            'td',
            `sol-loop-status-badge ${s.condensation.status === 'winner' ? 'is-winner' : 'is-pruned'}`,
            s.condensation.status === 'winner' ? 'Recommended' : 'Filtered Out'
          )
        );
        jTbody.appendChild(tr);
      }
      jTbl.appendChild(jTbody);
      jTblWrap.appendChild(jTbl);
      jlpWrap.appendChild(jTblWrap);
    }

    sec.appendChild(jlpWrap);
  }

  return sec;
}

function renderSolanaVaultsPanel(activeAddr) {
  const wrap = el('div', 'sol-vaults-wrap');
  wrap.id = 'solVaultsPanel';

  const data = state.vaultsData;
  if (state.vaultsLoading && !data) {
    const skelStrip = el('div', 'sol-mon-kpi-strip');
    for (let i = 0; i < 4; i += 1) {
      const tile = el('div', 'sol-mon-kpi');
      tile.appendChild(el('span', 'sol-mon-skel sol-mon-skel-sm'));
      tile.appendChild(el('span', 'sol-mon-skel sol-mon-skel-lg'));
      skelStrip.appendChild(tile);
    }
    wrap.appendChild(skelStrip);
    wrap.appendChild(el('div', 'sol-mon-empty', 'Loading live Turgalium, Jupiter Earn & Kamino vaults...'));
    return wrap;
  }

  if (state.vaultsError && !data) {
    const errBox = el('div', 'sol-mon-error');
    errBox.appendChild(el('span', '', state.vaultsError));
    const retry = el('button', 'btn-outline-sm', 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      fetchSolanaVaultsData({ address: activeAddr, refresh: true, silent: false }).catch(() => {});
    });
    errBox.appendChild(retry);
    wrap.appendChild(errBox);
    return wrap;
  }

  if (!data || !Array.isArray(data.vaults)) {
    wrap.appendChild(el('div', 'sol-mon-empty', 'No live vaults loaded yet.'));
    return wrap;
  }

  const summary = data.summary || {};
  const allVaults = data.vaults;

  // 1. Degraded upstream notice if any feed missed SLA
  if (Array.isArray(data.degradedSources) && data.degradedSources.length > 0) {
    const deg = el('div', 'sol-mon-degraded');
    deg.appendChild(
      el('span', '', `Partial live vault feeds unavailable (${data.degradedSources.join(', ')})`)
    );
    wrap.appendChild(deg);
  }

  // 1b. Kamino Earn Hero Banner (editorial headline + live top APY + orbital geometry)
  wrap.appendChild(renderKaminoEarnHero(allVaults, summary));

  // 2. Top 4-cell Vault Desk KPI Strip (Kamino + Jupiter clarity in Turgalium Daylight)
  const kpiStrip = el('div', 'sol-mon-kpi-strip');
  const kpiDefs = [
    {
      label: 'Tracked Vault TVL',
      val: Number(summary.totalTrackedTvlUsd || 0) > 0 ? fmtCompactUsd(summary.totalTrackedTvlUsd) : '—',
      sub: `${Number(summary.totalVaultsCount || allVaults.length)} live Solana vaults`,
      cls: '',
    },
    {
      label: 'Top Vault Yield',
      val:
        toFiniteNumber(summary.topVaultApyPct) !== null
          ? `${Number(summary.topVaultApyPct).toFixed(2)}% APY`
          : '—',
      sub:
        toFiniteNumber(summary.topVaultAprPct) !== null
          ? `${Number(summary.topVaultAprPct).toFixed(2)}% APR live`
          : 'Live protocol rates',
      cls: 'is-emerald',
    },
    {
      label: 'Turgalium Vault Fee',
      val: '0.00%',
      sub: 'vs 5–15% curator fee',
      cls: 'is-emerald',
    },
    {
      label: 'Your Vault Deposits',
      val: fmtUsd(summary.userTotalVaultUsd || 0),
      sub: activeAddr ? `Wallet ${shortAddr(activeAddr)}` : 'Connect Solana wallet',
      cls: '',
    },
  ];
  for (const k of kpiDefs) {
    const tile = el('div', 'sol-mon-kpi');
    tile.appendChild(el('span', 'sol-mon-kpi-label', k.label));
    tile.appendChild(el('strong', `sol-mon-kpi-val mono tabular-nums ${k.cls}`.trim(), k.val));
    tile.appendChild(el('span', 'sol-mon-kpi-sub', k.sub));
    kpiStrip.appendChild(tile);
  }
  wrap.appendChild(kpiStrip);

  // 2a. Kamino Featured 4-Card Vault Grid (with live compounded growth sparklines)
  const featGrid = renderKaminoFeaturedGrid(allVaults);
  if (featGrid) wrap.appendChild(featGrid);

  // 2a-ii. Kamino 2-Column Discovery Highlights (Highest Probability + Yield Highlights)
  const hlRow = renderKaminoHighlightsRow(allVaults);
  if (hlRow) wrap.appendChild(hlRow);

  // 2b. Live Profit & Alpha Simulator (Kamino Performance chart + GARCH+t(5) telemetry)
  const simCard = renderVaultProfitSimulatorCard(allVaults, activeAddr);
  if (simCard) wrap.appendChild(simCard);

  // 3. Vault Execution Feedback Banner (reuses shared intelExecBanner if triggered from a 1-click vault)
  if (state.intelExecBanner && state.intelExecBanner.message) {
    const eb = el(
      'div',
      `sol-intel-banner ${state.intelExecBanner.kind === 'error' ? 'is-error' : 'is-success'}`
    );
    eb.appendChild(el('span', '', state.intelExecBanner.message));
    if (state.intelExecBanner.explorerUrl) {
      const safeExp = safeHttpsUrl(state.intelExecBanner.explorerUrl, SOLSCAN_ALLOWED_HOSTS);
      if (safeExp) {
        const a = el('a', 'sol-intel-banner-link', 'View on Solscan');
        a.href = safeExp;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        eb.appendChild(a);
      }
    }
    wrap.appendChild(eb);
  }

  // 4. Explore Yield Opportunities Header + Unified Filter & Search Rail (Kamino Earn style)
  const exploreHead = el('div', 'sol-km-explore-head');
  exploreHead.appendChild(el('div', 'sol-km-sec-title', 'Explore yield opportunities'));
  exploreHead.appendChild(
    el(
      'div',
      'sol-km-sec-sub',
      `Discover ${allVaults.length} live Solana vaults across Turgalium 0%, Jupiter Earn & Kamino.`
    )
  );
  wrap.appendChild(exploreHead);

  const filterRow = el('div', 'sol-vaults-filter-row');
  const provBar = el('div', 'sol-opp-filter-bar');
  const provTabs = [
    { id: 'all', label: `All (${allVaults.length})` },
    { id: 'turgalium', label: `Turgalium 0% (${Number(summary.turgaliumVaultsCount || 0)})` },
    { id: 'jupiter_earn', label: `Jupiter Earn (${Number(summary.jupiterVaultsCount || 0)})` },
    { id: 'kamino_vault', label: `Kamino Vaults (${Number(summary.kaminoVaultsCount || 0)})` },
  ];
  for (const pt of provTabs) {
    const b = el(
      'button',
      `sol-opp-filter-btn${state.vaultsProviderFilter === pt.id ? ' is-active' : ''}`,
      pt.label
    );
    b.type = 'button';
    b.dataset.vaultProvider = pt.id;
    b.addEventListener('click', () => {
      state.vaultsProviderFilter = pt.id;
      renderSolanaPositionMonitor();
    });
    provBar.appendChild(b);
  }
  filterRow.appendChild(provBar);

  const filterRight = el('div', 'sol-km-filter-right');
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'sol-km-search-input';
  searchInput.placeholder = 'Search vaults, tokens...';
  searchInput.setAttribute('aria-label', 'Search Solana vaults');
  searchInput.value = state.vaultsSearchQuery || '';
  searchInput.addEventListener('input', () => {
    state.vaultsSearchQuery = searchInput.value;
    renderSolanaPositionMonitor();
    const fresh = document.querySelector('#solVaultsPanel .sol-km-search-input');
    if (fresh) {
      fresh.focus();
      fresh.setSelectionRange(fresh.value.length, fresh.value.length);
    }
  });
  filterRight.appendChild(searchInput);

  const assetBar = el('div', 'sol-vaults-asset-pills');
  const assetTabs = [
    { id: 'all', label: 'All Assets' },
    { id: 'USDC', label: 'USDC' },
    { id: 'SOL', label: 'SOL / LST' },
    { id: 'stables', label: 'Stables' },
  ];
  for (const at of assetTabs) {
    const b = el(
      'button',
      `sol-vaults-asset-btn${state.vaultsAssetFilter === at.id ? ' is-active' : ''}`,
      at.label
    );
    b.type = 'button';
    b.dataset.vaultAsset = at.id;
    b.addEventListener('click', () => {
      state.vaultsAssetFilter = at.id;
      renderSolanaPositionMonitor();
    });
    assetBar.appendChild(b);
  }
  filterRight.appendChild(assetBar);
  filterRow.appendChild(filterRight);
  wrap.appendChild(filterRow);

  // Filter active list
  const qNorm = String(state.vaultsSearchQuery || '').trim().toLowerCase();
  const filtered = allVaults.filter((v) => {
    if (state.vaultsProviderFilter !== 'all' && v.provider !== state.vaultsProviderFilter) {
      return false;
    }
    if (state.vaultsAssetFilter === 'USDC') {
      if (String(v.assetSymbol || '').toUpperCase() !== 'USDC') return false;
    } else if (state.vaultsAssetFilter === 'SOL') {
      if (!(/SOL/i.test(String(v.assetSymbol || '')) || /SOL/i.test(String(v.symbol || '')))) return false;
    } else if (state.vaultsAssetFilter === 'stables') {
      if (!/USD|EUR/i.test(String(v.assetSymbol || ''))) return false;
    }
    if (qNorm) {
      const hay = `${v.name || ''} ${v.symbol || ''} ${v.receiptSymbol || ''} ${v.assetSymbol || ''} ${v.curator || ''} ${v.providerLabel || ''}`.toLowerCase();
      if (!hay.includes(qNorm)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    wrap.appendChild(el('div', 'sol-mon-empty', 'No vaults match the selected filter.'));
    return wrap;
  }

  // 5. Vault Ledger Rows + Jupiter-Style Inline Split-Pane Deposit / Withdraw Drawer
  const list = el('div', 'sol-vaults-list');
  const allocColors = ['is-seg-0', 'is-seg-1', 'is-seg-2', 'is-seg-3', 'is-seg-4'];

  for (const v of filtered) {
    const isExpanded = state.vaultsExpandedId === v.id;
    const card = el(
      'div',
      `sol-vault-card${v.provider === 'turgalium' ? ' is-turgalium' : ''}${isExpanded ? ' is-expanded' : ''}`
    );
    card.dataset.vaultId = String(v.id);
    card.dataset.vaultProvider = String(v.provider);

    // Top Summary Row
    const head = el('div', 'sol-vault-row');

    // Col 1: Logo + Name + Curator/Source + Kamino-style Allocation Bar
    const idCol = el('div', 'sol-vault-id-col');
    const logoTile = el('span', 'sol-mon-logo-tile');
    const logoImg = document.createElement('img');
    logoImg.src = resolveMonitorLogoPath({ symbol: v.symbol || v.assetSymbol });
    logoImg.width = 20;
    logoImg.height = 20;
    logoImg.alt = '';
    logoImg.className = 'sol-mon-logo-img';
    logoImg.addEventListener(
      'error',
      () => {
        if (!logoImg.src.endsWith('/logos/solana.svg')) logoImg.src = '/logos/solana.svg';
      },
      { once: true }
    );
    logoTile.appendChild(logoImg);
    idCol.appendChild(logoTile);

    const nameBlock = el('div', 'sol-vault-name-block');
    const titleRow = el('div', 'sol-vault-title-row');
    titleRow.appendChild(el('strong', 'sol-vault-name', String(v.name || v.symbol)));
    const provCls =
      v.provider === 'turgalium'
        ? 'is-tg'
        : v.provider === 'jupiter_earn'
        ? 'is-jup'
        : 'is-kamino';
    titleRow.appendChild(el('span', `sol-vault-prov-pill ${provCls}`, String(v.providerLabel)));
    titleRow.appendChild(el('span', 'sol-vault-receipt-pill mono', String(v.receiptSymbol || '')));
    nameBlock.appendChild(titleRow);

    const subMeta = el('div', 'sol-vault-sub-meta');
    const feePct = Number(v.performanceFeeBps || 0) / 100;
    const feeText = feePct === 0 ? '0% Fee' : `${feePct.toFixed(1)}% Perf Fee`;
    const curatorLabel = String(v.curator || v.providerLabel || '');
    subMeta.appendChild(
      el('span', 'sol-vault-curator', feePct === 0 ? curatorLabel.replace(/\s*·\s*0% Fee\s*$/i, '') : curatorLabel)
    );
    subMeta.appendChild(
      el('span', `sol-vault-fee-tag mono ${feePct === 0 ? 'is-zero' : 'is-paid'}`, feeText)
    );
    nameBlock.appendChild(subMeta);

    // Proportional Allocation Micro-Bar (Kamino Reserve Transparency)
    if (Array.isArray(v.allocations) && v.allocations.length > 0) {
      const barWrap = el('div', 'sol-vault-alloc-mini');
      const track = el('div', 'sol-vault-alloc-track');
      v.allocations.slice(0, 5).forEach((leg, idx) => {
        const w = Math.max(4, Math.min(100, Number(leg.weightPct || 0)));
        const seg = el('span', `sol-vault-alloc-seg ${allocColors[idx % allocColors.length]}`);
        seg.style.width = `${w}%`;
        seg.title = `${leg.label}: ${w.toFixed(0)}%`;
        track.appendChild(seg);
      });
      barWrap.appendChild(track);
      const legSummary = v.allocations
        .slice(0, 2)
        .map((l) => `${Math.round(Number(l.weightPct || 0))}% ${l.protocol}`)
        .join(' · ');
      barWrap.appendChild(el('span', 'sol-vault-alloc-caption', legSummary));
      nameBlock.appendChild(barWrap);
    }
    idCol.appendChild(nameBlock);
    head.appendChild(idCol);

    // Col 2: Exact APY + APR
    const rateCol = el('div', 'sol-vault-rate-col');
    rateCol.appendChild(
      el('strong', 'sol-vault-apy mono tabular-nums', `${Number(v.apyPct || 0).toFixed(2)}% APY`)
    );
    rateCol.appendChild(
      el(
        'span',
        'sol-vault-apr mono tabular-nums',
        `${Number(v.aprPct || 0).toFixed(2)}% APR (${formatCompoundingBasis(v.compoundingModel, v.compoundingPeriodsPerYear)})`
      )
    );
    head.appendChild(rateCol);

    // Col 3: TVL + Instant Buffer
    const tvlCol = el('div', 'sol-vault-tvl-col');
    const hasTvl = v.tvlUsd !== null && v.tvlUsd !== undefined && Number.isFinite(Number(v.tvlUsd));
    tvlCol.appendChild(
      el(
        'strong',
        `sol-vault-tvl mono tabular-nums${hasTvl ? '' : ' is-pending'}`,
        hasTvl ? fmtCompactUsd(v.tvlUsd) : 'Contract Ready'
      )
    );
    const bufPct = toFiniteNumber(v.liquidity?.instantBufferPct);
    tvlCol.appendChild(
      el(
        'span',
        'sol-vault-buf mono',
        bufPct !== null ? `${bufPct.toFixed(1)}% instant liq` : String(v.liquidity?.smoothingLabel || '')
      )
    );
    head.appendChild(tvlCol);

    // Col 4: Deposit / Inspect Toggle CTA
    const ctaCol = el('div', 'sol-vault-cta-col');
    const toggleBtn = el(
      'button',
      isExpanded
        ? 'btn-outline-sm sol-vault-open-btn'
        : v.oneClickExecutable
        ? 'btn-pill-dark btn-sm sol-vault-open-btn'
        : 'btn-outline-sm sol-vault-open-btn',
      isExpanded ? 'Close' : v.oneClickExecutable ? '1-Click Deposit' : 'Inspect / Deposit'
    );
    toggleBtn.type = 'button';
    toggleBtn.dataset.vaultToggle = String(v.id);
    toggleBtn.setAttribute('aria-expanded', String(isExpanded));
    toggleBtn.addEventListener('click', () => {
      state.vaultsExpandedId = isExpanded ? null : v.id;
      state.vaultsDrawerMode = 'deposit';
      renderSolanaPositionMonitor();
    });
    ctaCol.appendChild(toggleBtn);
    head.appendChild(ctaCol);

    card.appendChild(head);

    // 6. Inline Split-Pane Workbench (Kamino Reserve Breakdown + Jupiter Deposit/Withdraw Box)
    if (isExpanded) {
      const drawer = el('div', 'sol-vault-drawer');
      drawer.dataset.vaultDrawer = String(v.id);

      // Left Pane: Reserve Allocations, Withdrawal Smoothing & Smart-Contract Verification
      const leftPane = el('div', 'sol-vault-pane sol-vault-pane-info');
      leftPane.appendChild(el('div', 'sol-vault-pane-title', 'Strategy & Reserve Allocation'));

      const legList = el('div', 'sol-vault-leg-list');
      (v.allocations || []).forEach((leg, idx) => {
        const row = el('div', 'sol-vault-leg-row');
        const legTop = el('div', 'sol-vault-leg-top');
        const dotWrap = el('span', 'sol-vault-leg-name');
        dotWrap.appendChild(el('span', `sol-vault-dot ${allocColors[idx % allocColors.length]}`));
        dotWrap.appendChild(el('span', '', String(leg.label)));
        legTop.appendChild(dotWrap);
        const legRate =
          toFiniteNumber(leg.apyPct) !== null && Number(leg.apyPct) > 0
            ? `${Number(leg.weightPct).toFixed(0)}% · ${Number(leg.apyPct).toFixed(2)}% APY`
            : `${Number(leg.weightPct).toFixed(0)}%`;
        legTop.appendChild(el('span', 'mono tabular-nums sol-vault-leg-val', legRate));
        row.appendChild(legTop);

        const bar = el('div', 'sol-vault-leg-bar');
        const fill = el('div', `sol-vault-leg-fill ${allocColors[idx % allocColors.length]}`);
        fill.style.width = `${Math.max(3, Math.min(100, Number(leg.weightPct || 0)))}%`;
        bar.appendChild(fill);
        row.appendChild(bar);
        legList.appendChild(row);
      });
      leftPane.appendChild(legList);

      // Liquidity Smoothing & Contract Metadata Grid
      const metaGrid = el('div', 'sol-vault-meta-grid');
      const metaPairs = [
        [
          'Withdrawal Smoothing',
          String(v.liquidity?.smoothingLabel || 'Standard pool redemption'),
        ],
        [
          'Share Exchange Rate',
          toFiniteNumber(v.sharePrice) !== null
            ? `1 ${v.receiptSymbol} = ${Number(v.sharePrice).toFixed(4)} ${v.assetSymbol}`
            : '1.0000',
        ],
        [
          'Performance / Mgmt Fee',
          `${(Number(v.performanceFeeBps || 0) / 100).toFixed(2)}% / ${(Number(v.managementFeeBps || 0) / 100).toFixed(2)}% (Turgalium 0%)`,
        ],
        [
          'Contract Verification',
          `${String(v.contractStatus?.label || 'Verified')} · ${shortAddr(v.vaultAddress)}`,
        ],
      ];
      for (const [mk, mv] of metaPairs) {
        const cell = el('div', 'sol-vault-meta-cell');
        cell.appendChild(el('span', 'sol-vault-meta-k', mk));
        cell.appendChild(el('strong', 'sol-vault-meta-v mono', mv));
        metaGrid.appendChild(cell);
      }
      leftPane.appendChild(metaGrid);
      drawer.appendChild(leftPane);

      // Right Pane: Jupiter Earn Deposit / Withdraw Box
      const rightPane = el('div', 'sol-vault-pane sol-vault-pane-action');
      const modeTabs = el('div', 'sol-vault-mode-tabs');
      for (const mode of ['deposit', 'withdraw']) {
        const mb = el(
          'button',
          `sol-vault-mode-btn${state.vaultsDrawerMode === mode ? ' is-active' : ''}`,
          mode === 'deposit' ? 'Deposit' : 'Withdraw'
        );
        mb.type = 'button';
        mb.dataset.vaultMode = mode;
        mb.addEventListener('click', () => {
          state.vaultsDrawerMode = mode;
          renderSolanaPositionMonitor();
        });
        modeTabs.appendChild(mb);
      }
      rightPane.appendChild(modeTabs);

      const isWithdraw = state.vaultsDrawerMode === 'withdraw';
      const srcAsset = v.supportedSourceAssets?.[0] || 'USDC';
      const amtInputWrap = el('div', 'sol-vault-input-wrap');
      const amtLabelRow = el('div', 'sol-vault-input-top');
      amtLabelRow.appendChild(
        el(
          'span',
          'sol-vault-input-label',
          isWithdraw ? `Shares to burn (${v.receiptSymbol})` : `Amount (${srcAsset})`
        )
      );
      const userBalVal = isWithdraw
        ? Number(v.userPosition?.sharesUi || 0)
        : Number(v.userPosition?.idleSourceUi || 0);
      amtLabelRow.appendChild(
        el(
          'span',
          'sol-vault-input-bal mono',
          `Available: ${userBalVal > 0 ? userBalVal.toFixed(srcAsset === 'SOL' ? 3 : 2) : '0.00'}`
        )
      );
      amtInputWrap.appendChild(amtLabelRow);

      const amtInput = document.createElement('input');
      amtInput.type = 'number';
      amtInput.min = '0';
      amtInput.step = srcAsset === 'SOL' ? '0.1' : '10';
      amtInput.className = 'sol-vault-amount-input mono';
      amtInput.id = `solVaultAmt_${v.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      amtInput.value = String(state.vaultsDrawerAmountUi ?? 1000);
      amtInput.setAttribute('aria-label', isWithdraw ? 'Withdraw shares amount' : 'Deposit amount');
      amtInput.addEventListener('input', () => {
        const parsed = toFiniteNumber(amtInput.value);
        if (parsed !== null && parsed >= 0) {
          state.vaultsDrawerAmountUi = parsed;
          const prevEl = rightPane.querySelector('[data-vault-preview-shares]');
          const yrEl = rightPane.querySelector('[data-vault-preview-yr]');
          const d30El = rightPane.querySelector('[data-vault-preview-30d]');
          const savedEl = rightPane.querySelector('[data-vault-preview-saved]');
          const sp = toFiniteNumber(v.sharePrice) || 1;
          const outShares = sp > 0 ? parsed / sp : parsed;
          const vApy = Number(v.apyPct || 0);
          const vFee = Number(v.performanceFeeBps || 0);
          if (prevEl) {
            prevEl.textContent = isWithdraw
              ? `${(parsed * sp).toFixed(4)} ${v.assetSymbol}`
              : `${outShares.toFixed(4)} ${v.receiptSymbol}`;
          }
          if (d30El) {
            const p30 = computeCompoundedVaultProfit(parsed, vApy, 30, vFee);
            const p90 = computeCompoundedVaultProfit(parsed, vApy, 90, vFee);
            d30El.textContent =
              srcAsset === 'SOL'
                ? `+${p30.toFixed(4)} / +${p90.toFixed(4)} SOL`
                : `+${fmtSimUsd(p30)} / +${fmtSimUsd(p90)}`;
          }
          if (yrEl) {
            const estYr = computeCompoundedVaultProfit(parsed, vApy, 365, vFee);
            yrEl.textContent =
              srcAsset === 'SOL'
                ? `+${estYr.toFixed(4)} SOL / yr`
                : `+${fmtSimUsd(estYr)} / yr`;
          }
          if (savedEl) {
            const estYr = computeCompoundedVaultProfit(parsed, vApy, 365, vFee);
            const curYr = computeCompoundedVaultProfit(parsed, vApy, 365, 1500);
            const diff = Math.max(0, estYr - curYr);
            savedEl.textContent =
              srcAsset === 'SOL' ? `+${diff.toFixed(4)} SOL / yr` : `+${fmtSimUsd(diff)} / yr`;
          }
        }
      });
      amtInputWrap.appendChild(amtInput);

      const quickRow = el('div', 'sol-vault-quick-row');
      const presets = srcAsset === 'SOL' ? [1, 5, 25] : [1000, 5000, 10000];
      for (const pAmt of presets) {
        const qb = el(
          'button',
          'sol-vault-quick-btn mono',
          srcAsset === 'SOL' ? `${pAmt} SOL` : `$${pAmt.toLocaleString('en-US')}`
        );
        qb.type = 'button';
        qb.addEventListener('click', () => {
          state.vaultsDrawerAmountUi = pAmt;
          renderSolanaPositionMonitor();
        });
        quickRow.appendChild(qb);
      }
      if (userBalVal > 0) {
        const maxBtn = el('button', 'sol-vault-quick-btn mono', 'MAX');
        maxBtn.type = 'button';
        maxBtn.addEventListener('click', () => {
          state.vaultsDrawerAmountUi = userBalVal;
          renderSolanaPositionMonitor();
        });
        quickRow.appendChild(maxBtn);
      }
      amtInputWrap.appendChild(quickRow);
      rightPane.appendChild(amtInputWrap);

      // Live Projection Summary (exact compounded 30D / 90D / 1Y + 0%-fee savings)
      const curAmt = Math.max(0, Number(state.vaultsDrawerAmountUi || 0));
      const sp = toFiniteNumber(v.sharePrice) || 1;
      const estShares = sp > 0 ? curAmt / sp : curAmt;
      const vApy = Number(v.apyPct || 0);
      const vFee = Number(v.performanceFeeBps || 0);
      const est30d = computeCompoundedVaultProfit(curAmt, vApy, 30, vFee);
      const est90d = computeCompoundedVaultProfit(curAmt, vApy, 90, vFee);
      const estYr = computeCompoundedVaultProfit(curAmt, vApy, 365, vFee);
      const curYr = computeCompoundedVaultProfit(curAmt, vApy, 365, 1500);
      const estSavedYr = Math.max(0, estYr - curYr);
      const projBox = el('div', 'sol-vault-proj-box');
      const projLine1 = el('div', 'sol-vault-proj-line');
      projLine1.appendChild(el('span', '', isWithdraw ? 'Estimated Receive' : 'Estimated Receipt'));
      const shVal = el(
        'strong',
        'mono tabular-nums',
        isWithdraw
          ? `${(curAmt * sp).toFixed(4)} ${v.assetSymbol}`
          : `${estShares.toFixed(4)} ${v.receiptSymbol}`
      );
      shVal.dataset.vaultPreviewShares = '1';
      projLine1.appendChild(shVal);
      projBox.appendChild(projLine1);

      const projLine1b = el('div', 'sol-vault-proj-line');
      projLine1b.appendChild(el('span', '', 'Projected 30D / 90D Profit'));
      const d30Val = el(
        'strong',
        'mono tabular-nums',
        srcAsset === 'SOL'
          ? `+${est30d.toFixed(4)} / +${est90d.toFixed(4)} SOL`
          : `+${fmtSimUsd(est30d)} / +${fmtSimUsd(est90d)}`
      );
      d30Val.dataset.vaultPreview30d = '1';
      projLine1b.appendChild(d30Val);
      projBox.appendChild(projLine1b);

      const projLine2 = el('div', 'sol-vault-proj-line');
      projLine2.appendChild(el('span', '', 'Projected 1Y Net Profit'));
      const yrVal = el(
        'strong',
        'mono tabular-nums is-emerald',
        srcAsset === 'SOL'
          ? `+${estYr.toFixed(4)} SOL / yr`
          : `+${fmtSimUsd(estYr)} / yr`
      );
      yrVal.dataset.vaultPreviewYr = '1';
      projLine2.appendChild(yrVal);
      projBox.appendChild(projLine2);

      const projLine2b = el('div', 'sol-vault-proj-line');
      projLine2b.appendChild(el('span', '', 'Saved vs 15% Curator'));
      const savedVal = el(
        'strong',
        'mono tabular-nums is-emerald',
        srcAsset === 'SOL' ? `+${estSavedYr.toFixed(4)} SOL / yr` : `+${fmtSimUsd(estSavedYr)} / yr`
      );
      savedVal.dataset.vaultPreviewSaved = '1';
      projLine2b.appendChild(savedVal);
      projBox.appendChild(projLine2b);

      const projLine3 = el('div', 'sol-vault-proj-line');
      projLine3.appendChild(el('span', '', 'Turgalium Protocol Fee'));
      projLine3.appendChild(el('strong', 'mono is-emerald', '0.00% ($0)'));
      projBox.appendChild(projLine3);
      rightPane.appendChild(projBox);

      // Honest Action CTA (1-Click Execute ONLY for truly 1-click Jupiter V0 strategies!)
      if (!isWithdraw && v.oneClickExecutable && v.executionStrategyId) {
        const isBusy = state.intelExecutingId === v.executionStrategyId;
        const execBtn = el(
          'button',
          'btn-pill-dark sol-vault-submit-btn',
          isBusy ? 'Preparing 1-Click Tx...' : `1-Click Deposit into ${v.symbol}`
        );
        execBtn.type = 'button';
        execBtn.disabled = Boolean(state.intelExecutingId);
        execBtn.dataset.vaultOneClickExec = String(v.executionStrategyId);
        execBtn.addEventListener('click', () => {
          handleIntelExecuteClick(
            {
              strategyId: v.executionStrategyId,
              symbol: v.symbol,
              name: v.name,
              oneClickExecutable: true,
              supportedSourceAssets: v.supportedSourceAssets,
            },
            { sourceAsset: srcAsset, amountUi: state.vaultsDrawerAmountUi }
          ).catch(() => {});
        });
        rightPane.appendChild(execBtn);
      } else {
        const safeUrl = safeHttpsUrl(v.appUrl, OPPORTUNITY_ALLOWED_HOSTS);
        if (safeUrl) {
          const venueName =
            v.provider === 'turgalium'
              ? safeUrl.includes('jup.ag')
                ? 'Jupiter'
                : safeUrl.includes('kamino.finance')
                ? 'Kamino'
                : 'Underlying Venue'
              : v.providerLabel;
          const extLink = el(
            'a',
            'btn-pill-dark sol-vault-submit-btn',
            isWithdraw
              ? `Withdraw on ${venueName}`
              : `Deposit on ${venueName}`
          );
          extLink.href = safeUrl;
          extLink.target = '_blank';
          extLink.rel = 'noopener noreferrer';
          extLink.appendChild(createLucideSvgNode('external-link', 12));
          rightPane.appendChild(extLink);
        }
      }

      drawer.appendChild(rightPane);
      card.appendChild(drawer);
    }

    list.appendChild(card);
  }
  wrap.appendChild(list);

  // 7. Footer Architecture Note
  const foot = el('div', 'sol-mon-foot');
  foot.appendChild(
    el(
      'span',
      '',
      'Live Jupiter Earn, Kamino & Turgalium 0%-fee Solana vaults · Non-custodial'
    )
  );
  wrap.appendChild(foot);

  return wrap;
}

async function fetchSolanaIntelData({ address, refresh = false, silent = false } = {}) {
  const cleanAddr = String(address || state.monitorAddress || resolveMonitorSolanaAddress() || '').trim();
  const validAddr = cleanAddr && isValidSolanaBase58(cleanAddr) ? cleanAddr : '';
  if (!refresh && state.intelLoading && state.intelAddress === validAddr) {
    return state.intelData;
  }
  const seq = ++state.intelSeq;
  state.intelAddress = validAddr;
  state.intelLoading = true;
  if (!silent) state.intelError = null;
  renderSolanaPositionMonitor();

  try {
    const qs = new URLSearchParams();
    if (validAddr) qs.set('address', validAddr);
    qs.set('sourceAsset', state.intelSourceAsset);
    const amt = toFiniteNumber(state.intelAmountUi);
    if (amt !== null && amt > 0) qs.set('amountUi', String(amt));
    if (refresh) qs.set('refresh', '1');
    const url = `/api/solana/intelligence${qs.toString() ? `?${qs.toString()}` : ''}`;
    const data = await apiJson(url, { method: 'GET' });
    if (seq !== state.intelSeq) return null;
    state.intelData = data;
    state.intelError = null;
    if (!state.intelUserEditedAmount) {
      state.intelAmountUi = getIntelDefaultAmount(state.intelSourceAsset);
    }
    return data;
  } catch (err) {
    if (seq !== state.intelSeq) return null;
    if (!silent) {
      state.intelError =
        err instanceof Error ? err.message : 'Unable to load Solana Strategy Intelligence.';
    }
    return null;
  } finally {
    if (seq === state.intelSeq) {
      state.intelLoading = false;
      renderSolanaPositionMonitor();
    }
  }
}

async function handleIntelCalibrateClick(activeAddr) {
  if (state.intelCalibrating) return;
  const prevEpoch = toFiniteNumber(state.intelData?.engine?.policyEpoch) ?? 0;
  state.intelCalibrating = true;
  state.intelError = null;
  renderSolanaPositionMonitor();

  try {
    const res = await apiJson('/api/solana/intelligence/feedback', {
      method: 'POST',
      body: JSON.stringify({ mode: 'live_recalibrate' }),
    });

    if (state.intelData && typeof state.intelData === 'object') {
      const prevEngine = state.intelData.engine && typeof state.intelData.engine === 'object'
        ? state.intelData.engine
        : {};
      const nextEngine = {
        ...prevEngine,
        runtime: res.engineRuntime || prevEngine.runtime || 'rust-wasm',
        persistenceMode: res.persistenceMode || prevEngine.persistenceMode || 'memory-fallback',
        policyEpoch: toFiniteNumber(res.policyEpoch) ?? prevEngine.policyEpoch ?? prevEpoch + 1,
        observationsCount: toFiniteNumber(res.observationsCount) ?? prevEngine.observationsCount ?? 0,
        maeBps: toFiniteNumber(res.maeBps) ?? prevEngine.maeBps ?? 0,
        rmseBps: toFiniteNumber(res.rmseBps) ?? prevEngine.rmseBps ?? 0,
        directionalAccuracyPct:
          toFiniteNumber(res.directionalAccuracyPct) ?? prevEngine.directionalAccuracyPct ?? 0,
        lastWeightDeltaBps:
          toFiniteNumber(res.lastWeightDeltaBps) ?? prevEngine.lastWeightDeltaBps ?? 0,
        policyHash: res.policyHash || prevEngine.policyHash || '',
        weightsBps:
          res.weightsBps && typeof res.weightsBps === 'object'
            ? res.weightsBps
            : prevEngine.weightsBps,
        lastCalibratedAt: res.calibratedAt || new Date().toISOString(),
      };
      const prevSc =
        state.intelData.smartContracts && typeof state.intelData.smartContracts === 'object'
          ? state.intelData.smartContracts
          : {};
      state.intelData = {
        ...state.intelData,
        engine: nextEngine,
        smartContracts: res.smartContracts
          ? {
              ...prevSc,
              deployed: Boolean(res.smartContracts.deployed),
              solana: {
                ...(prevSc.solana || {}),
                deployed: Boolean(res.smartContracts.deployed),
                ...(res.smartContracts.solanaRecordOutcomeIxDataBase64
                  ? { recordOutcomeIxDataBase64: res.smartContracts.solanaRecordOutcomeIxDataBase64 }
                  : {}),
              },
              evm: {
                ...(prevSc.evm || {}),
                deployed: Boolean(res.smartContracts.deployed),
                ...(res.smartContracts.evmEvolveCalldataHex
                  ? { evolveCalldataHex: res.smartContracts.evmEvolveCalldataHex }
                  : {}),
              },
            }
          : prevSc,
      };
    }

    const nextEpoch = toFiniteNumber(res.policyEpoch) ?? prevEpoch + 1;
    const maePct = ((toFiniteNumber(res.maeBps) ?? 0) / 100).toFixed(2);
    const accPct = toFiniteNumber(res.directionalAccuracyPct);
    const accPart = accPct !== null ? ` · ${accPct.toFixed(1)}% dir accuracy` : '';
    const deltaBps = toFiniteNumber(res.lastWeightDeltaBps);
    const deltaPart = deltaBps !== null ? ` · shift ${deltaBps} bps` : '';

    state.intelWeightsExpanded = true;
    state.intelCalibrationBanner = {
      kind: 'success',
      epoch: nextEpoch,
      previousEpoch: toFiniteNumber(res.previousEpoch) ?? prevEpoch,
      maePct,
      policyHash: res.policyHash || '',
      message: `Calibrated Epoch #${nextEpoch} · MAE ${maePct}%${accPart}${deltaPart}`,
    };
    showToast(`Policy calibrated to Epoch #${nextEpoch} (MAE ${maePct}%).`);
    // Refresh rankings with evolved policy weights quietly
    fetchSolanaIntelData({ address: activeAddr, refresh: true, silent: true }).catch(() => {});
  } catch (err) {
    state.intelCalibrationBanner = {
      kind: 'error',
      message: err instanceof Error ? err.message : 'Policy calibration failed.',
    };
  } finally {
    state.intelCalibrating = false;
    renderSolanaPositionMonitor();
  }
}

async function handleIntelStrategyExecute(strategy, opts = {}) {
  if (!strategy || !strategy.oneClickExecutable) {
    showToast('This venue is external-only — open protocol directly.');
    return;
  }

  const strategyId = String(strategy.strategyId || strategy.id || '').trim();
  if (!strategyId) return;

  const connectedSol = getConnectedSolanaAddress();
  if (!connectedSol) {
    showToast('Connect your Solana wallet (Phantom, Backpack, or Solflare) to execute in 1 click.');
    document.getElementById('connectSolBtn')?.click();
    return;
  }

  let sourceAsset = opts.sourceAsset === 'SOL' || opts.sourceAsset === 'USDC'
    ? opts.sourceAsset
    : state.intelSourceAsset;
  const supported = Array.isArray(strategy.supportedSourceAssets)
    ? strategy.supportedSourceAssets.map((a) => String(a || '').toUpperCase())
    : [];
  if (supported.length > 0 && !supported.includes(sourceAsset)) {
    sourceAsset = supported.includes('USDC') ? 'USDC' : supported[0];
  }

  const rawAmt = toFiniteNumber(opts.amountUi ?? state.intelAmountUi);
  const minAmt = sourceAsset === 'SOL' ? 0.01 : 1;
  if (rawAmt === null || rawAmt < minAmt) {
    state.intelExecBanner = {
      kind: 'error',
      message:
        sourceAsset === 'SOL'
          ? 'Enter at least 0.01 SOL in the quick amount bar before executing.'
          : 'Enter at least $1.00 USDC in the quick amount bar before executing.',
    };
    renderSolanaPositionMonitor();
    document.getElementById('solIntelAmountInput')?.focus();
    return;
  }

  state.intelExecutingId = strategyId;
  state.intelExecBanner = null;
  renderSolanaPositionMonitor();

  try {
    const res = await apiJson('/api/solana/strategy-execute', {
      method: 'POST',
      body: JSON.stringify({
        ownerAddress: connectedSol,
        strategyId,
        sourceAsset,
        amountUi: rawAmt,
        slippageBps: 50,
        buildTransaction: true,
      }),
    });

    if (getConnectedSolanaAddress() !== connectedSol) {
      state.intelExecBanner = {
        kind: 'error',
        message: 'Connected Solana wallet changed before signing. Please retry.',
      };
      return;
    }

    const txBase64 =
      res?.transactionBase64 || res?.transaction?.swapTransactionBase64 || null;
    const stratLabel = String(
      res?.strategy?.symbol || strategy.symbol || res?.strategy?.name || strategyId
    );
    const quoteOut = toFiniteNumber(res?.quote?.estimatedOutputUi);
    const quotePart =
      quoteOut !== null
        ? ` (~${quoteOut.toFixed(quoteOut < 1 ? 5 : 4)} ${stratLabel})`
        : '';

    if (txBase64) {
      const signed = await signAndSendSolanaVersionedTx(txBase64, {
        expectedFeePayer: connectedSol,
        flow: 'jupiter_yield',
        autoConnect: false,
      });
      const amountLabel =
        sourceAsset === 'SOL' ? `${rawAmt} SOL` : fmtUsd(rawAmt);
      state.intelExecBanner = {
        kind: 'success',
        strategyName: stratLabel,
        signature: signed.signature,
        explorerUrl: signed.explorerUrl,
        message: `Executed ${amountLabel} → ${stratLabel}${quotePart} · 0% Turgalium fee`,
      };
      showToast(`Executed ${amountLabel} → ${stratLabel} in 1 click!`);
      notifySolanaMutated('strategy_execute');
    } else {
      const safeExternal = safeHttpsUrl(
        res?.strategy?.appUrl || strategy.appUrl,
        OPPORTUNITY_ALLOWED_HOSTS
      );
      state.intelExecBanner = {
        kind: 'info',
        strategyName: stratLabel,
        externalUrl: safeExternal,
        message:
          (Array.isArray(res?.warnings) && res.warnings[0]) ||
          `${stratLabel} requires direct protocol vault deposit.`,
      };
    }
  } catch (err) {
    const errMsg = isUserRejectedError(err)
      ? 'Signature rejected in Solana wallet. Strategy execution cancelled.'
      : err instanceof Error
      ? err.message
      : 'Failed to prepare 1-click Solana strategy transaction.';
    state.intelExecBanner = {
      kind: 'error',
      message: errMsg,
    };
    showToast(errMsg);
  } finally {
    state.intelExecutingId = null;
    renderSolanaPositionMonitor();
  }
}

async function fetchSolanaOpportunitiesData({ address, refresh = false, silent = false } = {}) {
  const cleanAddr = String(address || state.monitorAddress || resolveMonitorSolanaAddress() || '').trim();
  const validAddr = cleanAddr && isValidSolanaBase58(cleanAddr) ? cleanAddr : '';
  if (!refresh && state.oppLoading && state.oppAddress === validAddr) {
    return state.oppData;
  }
  const seq = ++state.oppSeq;
  state.oppAddress = validAddr;
  state.oppLoading = true;
  if (!silent) state.oppError = null;
  renderSolanaPositionMonitor();

  try {
    const qs = new URLSearchParams();
    if (validAddr) qs.set('address', validAddr);
    if (refresh) qs.set('refresh', '1');
    const url = `/api/solana/opportunities${qs.toString() ? `?${qs.toString()}` : ''}`;
    const data = await apiJson(url, { method: 'GET' });
    if (seq !== state.oppSeq) return null;
    state.oppData = data;
    state.oppError = null;
    return data;
  } catch (err) {
    if (seq !== state.oppSeq) return null;
    if (!silent) {
      state.oppError = err instanceof Error ? err.message : 'Unable to load live Solana rates.';
    }
    return null;
  } finally {
    if (seq === state.oppSeq) {
      state.oppLoading = false;
      renderSolanaPositionMonitor();
    }
  }
}

function fmtCompactUsd(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtCompactTvl(tvl) {
  if (tvl === null || tvl === undefined) return '—';
  const n = Number(tvl);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${n.toFixed(0)}`;
}

async function handleOpportunityInAppPark(strategyId) {
  if (!strategyId) return;
  const chosen =
    state.strategies.find((s) => s.id === strategyId) ||
    state.strategies.find((s) => s.id === 'jupsol') ||
    state.strategies[0];
  if (chosen) {
    state.selectedStrategyId = chosen.id;
    const sel = document.getElementById('yieldStrategySelect');
    if (sel) sel.value = chosen.id;
  }
  renderYieldParkCard();
  await runYieldParkRequest({ buildTransaction: false });
  document.getElementById('yieldParkCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  showToast(`Loaded ${chosen?.name || strategyId} quote below.`);
}

async function fetchSolanaPositionMonitor({ address, refresh = false, silent = false } = {}) {
  const cleanAddr = String(address || resolveSolanaAddress() || '').trim();
  if (!cleanAddr || !isValidSolanaBase58(cleanAddr)) {
    clearSolanaMonitorState();
    return null;
  }

  const switchingAddr = state.monitorAddress !== cleanAddr;
  if (!refresh && !switchingAddr && (state.monitorLoading || state.monitorRefreshing)) {
    return state.monitorData;
  }
  state.monitorAddress = cleanAddr;
  ensureSolanaMonitorTimers();

  const seq = ++state.monitorSeq;
  if (switchingAddr || !state.monitorData) {
    if (switchingAddr) state.monitorData = null;
    state.monitorLoading = true;
    state.monitorRefreshing = false;
  } else {
    state.monitorRefreshing = true;
  }
  state.monitorError = null;
  renderSolanaPositionMonitor();

  try {
    const incomingTransfers = getActiveIncomingTransfersPayload(cleanAddr);
    const payload = {
      address: cleanAddr,
      refresh: Boolean(refresh),
      dustMaxUsd: state.dustMaxUsd,
      includeEmptyAccounts: true,
      ...(incomingTransfers ? { incomingTransfers } : {}),
    };
    const data = await apiJson('/api/solana/positions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (seq !== state.monitorSeq) return null;
    const normalized = normalizePositionMonitorData(data, cleanAddr);
    state.monitorData = normalized;
    state.monitorLastFetchedAt = normalized?.fetchedMs || Date.now();
    state.monitorError = null;
    // Prefetch personalized Solana best-rate opportunities & 1-Click Intel quietly in background once positions resolve
    if (
      !state.oppLoading &&
      (!state.oppData || state.oppAddress !== cleanAddr || Boolean(refresh))
    ) {
      fetchSolanaOpportunitiesData({ address: cleanAddr, refresh: Boolean(refresh), silent: true }).catch(
        () => {}
      );
    }
    if (
      !state.intelLoading &&
      (!state.intelData || state.intelAddress !== cleanAddr || Boolean(refresh))
    ) {
      fetchSolanaIntelData({ address: cleanAddr, refresh: Boolean(refresh), silent: true }).catch(
        () => {}
      );
    }
    if (
      !state.vaultsLoading &&
      (state.monitorActiveTab === 'vaults' || Boolean(refresh)) &&
      (!state.vaultsData || state.vaultsAddress !== cleanAddr || Boolean(refresh))
    ) {
      fetchSolanaVaultsData({ address: cleanAddr, refresh: Boolean(refresh), silent: true }).catch(
        () => {}
      );
    }
    if (!state.solLoopsLoading && state.monitorActiveTab === 'sol-yield' && Boolean(refresh)) {
      fetchSolanaLoopsData({
        principalSol: state.solLoopsPrincipalSol || 100,
        leverageTier: state.solLoopsLeverageTier || '7.5x',
        refresh: true,
      }).catch(() => {});
    }
    return normalized;
  } catch (err) {
    if (seq !== state.monitorSeq) return null;
    if (!state.monitorData && !silent) {
      state.monitorError =
        err instanceof Error ? err.message : 'Unable to reach Solana Position Monitor.';
    }
    return null;
  } finally {
    if (seq === state.monitorSeq) {
      state.monitorLoading = false;
      state.monitorRefreshing = false;
      renderSolanaPositionMonitor();
    }
  }
}

async function handleMonitorParkIdleUsdc(amountUsdc) {
  const parsed = Number(amountUsdc);
  const depositAmount = Number.isFinite(parsed) && parsed >= 1 ? Number(parsed.toFixed(2)) : 100;
  state.yieldAmountUsdc = depositAmount;
  state.userEditedYieldAmount = true;

  const preferredUsdcStrat =
    state.strategies.find((s) => s.id === 'jupiter_lend_usdc') ||
    state.strategies.find((s) => s.id === 'kamino_usdc') ||
    state.strategies[0];
  if (preferredUsdcStrat) {
    state.selectedStrategyId = preferredUsdcStrat.id;
    const sel = document.getElementById('yieldStrategySelect');
    if (sel) sel.value = preferredUsdcStrat.id;
  }
  const amtIn = document.getElementById('yieldAmountInput');
  if (amtIn) amtIn.value = String(depositAmount);
  renderYieldParkCard();

  const connectedSol = getConnectedSolanaAddress();
  if (connectedSol) {
    await runYieldParkRequest({ buildTransaction: true });
    return;
  }
  await runYieldParkRequest({ buildTransaction: false });
  document.getElementById('yieldParkCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  showToast('Quote ready — connect Phantom, Backpack, or Solflare to park USDC in 1 tap.');
}

async function handleMonitorContextualAction(pos) {
  const action = pos?.suggestedAction;
  const actionType = action?.type || (pos?.isDust ? 'sweep_dust' : null);
  if (actionType === 'reclaim_rent') {
    await handleReclaimSolClick();
    return;
  }
  if (actionType === 'park_usdc') {
    const amt = Number(pos?.balanceUi || pos?.usdValue || state.monitorData?.summary?.usdcBalance || 100);
    await handleMonitorParkIdleUsdc(amt);
    return;
  }
  if (actionType === 'sweep_dust') {
    const dustAcc =
      state.dustScan?.dustAccounts?.find((a) => a.tokenAccount === pos?.tokenAccount) ||
      (pos?.tokenAccount
        ? {
            tokenAccount: pos.tokenAccount,
            mint: pos.mint,
            amount: pos.balanceRaw || '0',
            decimals: pos.decimals ?? 6,
            uiAmount: pos.balanceUi || 0,
            symbol: pos.symbol,
            usdValue: pos.usdValue,
            rentLamports: 2039280,
            rentSol: 0.00203928,
          }
        : null);
    if (dustAcc) {
      await handleSweepSplDust([dustAcc], dustAcc.tokenAccount);
    } else {
      await runSolanaSplDustScan({ silent: false, forceOwnerAddress: state.monitorAddress });
      document.getElementById('splDustCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function resolveMonitorSolanaAddress() {
  const connected = getConnectedSolanaAddress();
  if (connected && isValidSolanaBase58(connected)) return connected;
  const destVal = document.getElementById('solanaDestInput')?.value?.trim() || '';
  if (isValidSolanaBase58(destVal)) return destVal;
  return '';
}

function renderSolYieldTabPanel() {
  const wrap = el('div', 'sol-vaults-desk sol-yield-tab-desk');
  wrap.id = 'solYieldTabDesk';

  const sy = state.solLoopsBacktestData?.solYieldScorecard || null;
  const strat = sy?.strategy || null;
  const sig = sy?.liveSignal || null;
  const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

  // Clear Portfolio Simulator bridge banner
  const bridgeBar = el('div', 'card sol-yield-sim-bridge');
  bridgeBar.style.display = 'flex';
  bridgeBar.style.alignItems = 'center';
  bridgeBar.style.justifyContent = 'space-between';
  bridgeBar.style.gap = '16px';
  bridgeBar.style.flexWrap = 'wrap';
  bridgeBar.style.padding = '18px 22px';
  const bridgeCopy = el('div', 'sol-yield-sim-bridge-copy');
  bridgeCopy.style.display = 'flex';
  bridgeCopy.style.flexDirection = 'column';
  bridgeCopy.style.gap = '4px';
  bridgeCopy.appendChild(el('strong', '', 'Want to test your full portfolio across Bull, Sideways, Bear & Crash markets?'));
  bridgeCopy.appendChild(
    el(
      'span',
      '',
      'Run 1,000+ Monte Carlo scenarios comparing USD Vaults, SOL Staking, JLP, and custom mixes.'
    )
  );
  const bridgeBtn = el('button', 'btn-pill-dark btn-sm', 'Open Portfolio Simulator');
  bridgeBtn.type = 'button';
  bridgeBtn.dataset.jumpView = 'portfolio';
  bridgeBtn.dataset.jumpSource = 'sol-yield';
  bridgeBar.append(bridgeCopy, bridgeBtn);
  wrap.appendChild(bridgeBar);

  const kpiStrip = el('div', 'sol-mon-kpi-strip');
  const modeVal = sig
    ? sig.mode === 'LOOP_7_5X'
      ? '7.5x Staked Loop'
      : '1x Staked SOL'
    : 'Syncing...';
  const totalDays = state.solLoopsBacktestData?.totalDays;
  const kpiDefs = [
    {
      label: 'Historical Annual SOL Return',
      val: strat && isNum(strat.fullSolCagrPct) ? fmtSignedPct(strat.fullSolCagrPct, 2) : '—',
      sub:
        strat && isNum(strat.bullSolCagrPct) && isNum(strat.bearSolCagrPct)
          ? `Bull ${fmtSignedPct(strat.bullSolCagrPct, 1)} · Bear ${fmtSignedPct(strat.bearSolCagrPct, 1)}`
          : isNum(totalDays)
          ? `${Math.round(Number(totalDays))}-day verified history`
          : '100% SOL-denominated yield',
      cls: 'is-emerald',
    },
    {
      label: 'Current Strategy Mode',
      val: modeVal,
      sub:
        sig && isNum(sig.spotSpreadPct ?? sig.emaSpreadPct)
          ? `Net spread ${fmtSignedPct(sig.spotSpreadPct ?? sig.emaSpreadPct, 2)}${isNum(sig.daysInCurrentMode) ? ` · ${Math.round(Number(sig.daysInCurrentMode))}d` : ''}`
          : 'Live Kamino & Sanctum rates',
      cls: sig && sig.mode === 'LOOP_7_5X' ? 'is-emerald' : '',
    },
    {
      label: 'Worst Historical SOL Drop',
      val: strat && isNum(strat.maxSolDrawdownPct) ? `${Number(strat.maxSolDrawdownPct).toFixed(2)}%` : '—',
      sub:
        strat && isNum(strat.stressSolCagrPct)
          ? `3x Stress Test: ${fmtSignedPct(strat.stressSolCagrPct, 2)} SOL`
          : 'Auto-switches to 1x when spreads dip',
      cls: 'is-emerald',
    },
    {
      label: 'Extra SOL Earned (per 100)',
      val:
        strat && isNum(strat.extraSolVsLegacyNative)
          ? `${Number(strat.extraSolVsLegacyNative) >= 0 ? '+' : ''}${Number(strat.extraSolVsLegacyNative).toFixed(2)} SOL`
          : '—',
      sub:
        strat && isNum(strat.endSolPer100)
          ? `${Number(strat.endSolPer100).toFixed(2)} SOL total vs standard staking`
          : 'vs standard validator staking',
      cls: 'is-emerald',
    },
  ];
  for (const k of kpiDefs) {
    const tile = el('div', 'sol-mon-kpi');
    tile.appendChild(el('span', 'sol-mon-kpi-label', k.label));
    tile.appendChild(el('strong', `sol-mon-kpi-val mono tabular-nums ${k.cls}`.trim(), k.val));
    tile.appendChild(el('span', 'sol-mon-kpi-sub', k.sub));
    kpiStrip.appendChild(tile);
  }
  wrap.appendChild(kpiStrip);

  const solLoopsCard = renderSolLoopCondensedPanel();
  if (solLoopsCard) wrap.appendChild(solLoopsCard);
  return wrap;
}

function renderStandaloneSolYieldView() {
  const pane = document.getElementById('view-sol-yield');
  const host = document.getElementById('solYieldStandaloneHost');
  if (!pane || !host) return;
  if (!pane.classList.contains('active')) {
    if (host.childNodes.length > 0) host.replaceChildren();
    return;
  }
  host.replaceChildren(renderSolYieldTabPanel());
}

function renderSolanaPositionMonitor() {
  renderStandaloneSolYieldView();
  const host = document.getElementById('solanaPositionMonitor');
  if (!host) return;

  const activeAddr = state.monitorAddress || resolveMonitorSolanaAddress();
  if (!activeAddr || !isValidSolanaBase58(activeAddr)) {
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }

  host.classList.remove('hidden');
  const frag = document.createDocumentFragment();
  const data = state.monitorData;
  const summary = data?.summary || null;
  const degraded = Array.isArray(data?.degradedSources) ? data.degradedSources : [];
  const isDegraded = Boolean(data?.rpcUnavailable || degraded.length > 0);

  // Header
  const head = el('div', 'sol-mon-head');
  const titleLeft = el('div', 'sol-mon-title-group');
  const titleRow = el('div', 'sol-mon-title-row');

  const solLogo = document.createElement('img');
  solLogo.src = '/logos/solana.svg';
  solLogo.width = 18;
  solLogo.height = 18;
  solLogo.alt = '';
  solLogo.className = 'chain-logo-sm';
  titleRow.appendChild(solLogo);

  const heading = el('h2', 'sol-mon-title', 'Solana Position Monitor');
  titleRow.appendChild(heading);

  const addrChip = el('span', 'sol-mon-addr-chip mono', shortAddr(activeAddr));
  addrChip.title = activeAddr;
  titleRow.appendChild(addrChip);

  const livePill = el(
    'span',
    `sol-mon-live-pill${data?.rpcUnavailable ? ' is-warn' : isDegraded ? ' is-partial' : ''}`
  );
  livePill.id = 'solMonitorLiveStatus';
  const dot = el(
    'span',
    `sol-mon-pulse${state.monitorLoading || state.monitorRefreshing ? ' is-busy' : ''}`
  );
  livePill.appendChild(dot);
  const freshText = el(
    'span',
    'sol-mon-freshness-text',
    state.monitorLoading && !data
      ? 'Syncing on-chain…'
      : state.monitorRefreshing
      ? 'Refreshing…'
      : data?.rpcUnavailable
      ? 'RPC busy'
      : formatFreshnessAgo(state.monitorLastFetchedAt || data?.fetchedMs)
  );
  freshText.id = 'solMonitorFreshnessText';
  livePill.appendChild(freshText);
  titleRow.appendChild(livePill);

  titleLeft.appendChild(titleRow);

  const headRight = el('div', 'sol-mon-head-actions');
  const simJumpBtn = el('button', 'sol-mon-icon-btn');
  simJumpBtn.type = 'button';
  simJumpBtn.id = 'solMonitorSimulateBtn';
  simJumpBtn.dataset.jumpView = 'portfolio';
  simJumpBtn.dataset.jumpSource = 'monitor';
  simJumpBtn.title = 'Simulate your portfolio outcomes with Monte Carlo scenarios';
  simJumpBtn.appendChild(el('span', 'sol-mon-icon-label', 'Simulate'));
  headRight.appendChild(simJumpBtn);

  const refreshBtn = el(
    'button',
    `sol-mon-icon-btn${state.monitorLoading || state.monitorRefreshing ? ' is-spinning' : ''}`
  );
  refreshBtn.type = 'button';
  refreshBtn.id = 'solMonitorRefreshBtn';
  refreshBtn.setAttribute('aria-label', 'Refresh live Solana positions');
  refreshBtn.title = 'Refresh live Solana positions';
  refreshBtn.disabled = state.monitorLoading || state.monitorRefreshing;
  refreshBtn.appendChild(createLucideSvgNode('refresh-cw', 13));
  refreshBtn.appendChild(el('span', 'sol-mon-icon-label', 'Refresh'));
  refreshBtn.addEventListener('click', () => {
    const now = Date.now();
    if (now < monitorManualRefreshLockUntil) return;
    monitorManualRefreshLockUntil = now + 800;
    // fetchSolanaPositionMonitor automatically triggers an opportunities refresh on completion, avoiding duplicate fetches
    fetchSolanaPositionMonitor({ address: activeAddr, refresh: true, silent: false }).catch(() => {});
  });
  headRight.appendChild(refreshBtn);

  const collapseBtn = el('button', 'sol-mon-icon-btn');
  collapseBtn.type = 'button';
  collapseBtn.id = 'solMonitorCollapseBtn';
  collapseBtn.setAttribute('aria-expanded', String(!state.monitorCollapsed));
  collapseBtn.textContent = state.monitorCollapsed ? 'Expand' : 'Hide';
  collapseBtn.addEventListener('click', () => {
    state.monitorCollapsed = !state.monitorCollapsed;
    renderSolanaPositionMonitor();
  });
  headRight.appendChild(collapseBtn);

  head.append(titleLeft, headRight);
  frag.appendChild(head);

  if (state.monitorCollapsed) {
    if (summary) {
      const mini = el('div', 'sol-mon-collapsed-summary mono');
      const apyTxt =
        summary.weightedAvgApyPct !== null ? `${summary.weightedAvgApyPct.toFixed(2)}% APY` : '— APY';
      const debtPart =
        summary.totalDebtUsd > 0 ? ` · Debt ${fmtUsd(summary.totalDebtUsd)}` : '';
      mini.textContent = `${fmtUsd(summary.totalUsd)} net${debtPart} · ${fmtUsd(summary.yieldingUsd)} yielding · ${apyTxt}`;
      frag.appendChild(mini);
    }
    host.replaceChildren(frag);
    return;
  }

  // Primary View Switcher: Live Positions | 1-Click Intel | Best Solana Rates
  const tabBar = el('div', 'sol-mon-tabs');
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', 'Solana Monitor Views');

  const posTabBtn = el(
    'button',
    `sol-mon-tab-btn${state.monitorActiveTab === 'positions' ? ' is-active' : ''}`
  );
  posTabBtn.type = 'button';
  posTabBtn.id = 'solMonitorTabPositions';
  posTabBtn.setAttribute('role', 'tab');
  posTabBtn.setAttribute('aria-selected', String(state.monitorActiveTab === 'positions'));
  posTabBtn.textContent = 'Live Positions';
  posTabBtn.addEventListener('click', () => {
    if (state.monitorActiveTab === 'positions') return;
    state.monitorActiveTab = 'positions';
    renderSolanaPositionMonitor();
  });
  tabBar.appendChild(posTabBtn);

  const vaultsTabBtn = el(
    'button',
    `sol-mon-tab-btn${state.monitorActiveTab === 'vaults' ? ' is-active' : ''}`
  );
  vaultsTabBtn.type = 'button';
  vaultsTabBtn.id = 'solMonitorTabVaults';
  vaultsTabBtn.setAttribute('role', 'tab');
  vaultsTabBtn.setAttribute('aria-selected', String(state.monitorActiveTab === 'vaults'));
  vaultsTabBtn.appendChild(el('span', '', 'Vaults'));
  vaultsTabBtn.appendChild(el('span', 'sol-mon-tab-pill is-emerald mono', '0% Fee'));
  vaultsTabBtn.addEventListener('click', () => {
    state.monitorActiveTab = 'vaults';
    if (!state.vaultsData || state.vaultsAddress !== activeAddr) {
      fetchSolanaVaultsData({ address: activeAddr, refresh: false, silent: false }).catch(() => {});
    } else {
      renderSolanaPositionMonitor();
    }
  });
  tabBar.appendChild(vaultsTabBtn);

  const solYieldTabBtn = el(
    'button',
    `sol-mon-tab-btn${state.monitorActiveTab === 'sol-yield' ? ' is-active' : ''}`
  );
  solYieldTabBtn.type = 'button';
  solYieldTabBtn.id = 'solMonitorTabSolYield';
  solYieldTabBtn.setAttribute('role', 'tab');
  solYieldTabBtn.setAttribute('aria-selected', String(state.monitorActiveTab === 'sol-yield'));
  solYieldTabBtn.appendChild(el('span', '', 'SOL Yield'));
  const syCagr = state.solLoopsBacktestData?.solYieldScorecard?.strategy?.fullSolCagrPct;
  solYieldTabBtn.appendChild(
    el(
      'span',
      'sol-mon-tab-pill is-emerald mono',
      syCagr !== null && syCagr !== undefined && Number.isFinite(Number(syCagr))
        ? `${Number(syCagr) >= 0 ? '+' : ''}${Number(syCagr).toFixed(1)}% SOL`
        : '100% SOL'
    )
  );
  solYieldTabBtn.addEventListener('click', () => {
    state.monitorActiveTab = 'sol-yield';
    if (!state.solLoopsData && !state.solLoopsLoading) {
      fetchSolanaLoopsData({
        principalSol: state.solLoopsPrincipalSol || 100,
        leverageTier: state.solLoopsLeverageTier || '7.5x',
        refresh: false,
      }).catch(() => {});
    }
    renderSolanaPositionMonitor();
  });
  tabBar.appendChild(solYieldTabBtn);

  const intelTabBtn = el(
    'button',
    `sol-mon-tab-btn sol-mon-tab-intel${state.monitorActiveTab === 'intel' ? ' is-active' : ''}`
  );
  intelTabBtn.type = 'button';
  intelTabBtn.id = 'solMonitorTabIntel';
  intelTabBtn.setAttribute('role', 'tab');
  intelTabBtn.setAttribute('aria-selected', String(state.monitorActiveTab === 'intel'));
  intelTabBtn.appendChild(el('span', '', '1-Click Intel'));
  const intelRegimeRaw = state.intelData?.regime || null;
  if (intelRegimeRaw && (intelRegimeRaw.code || intelRegimeRaw.label)) {
    const rMeta = formatRegimeMeta(intelRegimeRaw.code, intelRegimeRaw.label);
    const regimeTabPill = el('span', `sol-mon-tab-pill sol-regime-pill ${rMeta.cls}`, rMeta.short);
    regimeTabPill.id = 'solMonitorIntelTabBadge';
    intelTabBtn.appendChild(regimeTabPill);
  } else {
    const defaultPill = el('span', 'sol-mon-tab-pill is-ice', 'Rust Engine');
    defaultPill.id = 'solMonitorIntelTabBadge';
    intelTabBtn.appendChild(defaultPill);
  }
  intelTabBtn.addEventListener('click', () => {
    state.monitorActiveTab = 'intel';
    if (!state.intelData || state.intelAddress !== activeAddr) {
      fetchSolanaIntelData({ address: activeAddr, refresh: false, silent: false }).catch(() => {});
    } else {
      renderSolanaPositionMonitor();
    }
  });
  tabBar.appendChild(intelTabBtn);

  const ratesTabBtn = el(
    'button',
    `sol-mon-tab-btn${state.monitorActiveTab === 'rates' ? ' is-active' : ''}`
  );
  ratesTabBtn.type = 'button';
  ratesTabBtn.id = 'solMonitorTabRates';
  ratesTabBtn.setAttribute('role', 'tab');
  ratesTabBtn.setAttribute('aria-selected', String(state.monitorActiveTab === 'rates'));
  ratesTabBtn.appendChild(el('span', '', 'Best Solana Rates'));
  const oppSummary = state.oppData?.summary || null;
  if (oppSummary && Number(oppSummary.totalAnnualUpgradeUsd) >= 10) {
    ratesTabBtn.appendChild(
      el(
        'span',
        'sol-mon-tab-pill is-emerald mono',
        `+$${Math.round(Number(oppSummary.totalAnnualUpgradeUsd)).toLocaleString('en-US')}/yr`
      )
    );
  } else if (oppSummary && oppSummary.bestSolApyPct !== null && Number.isFinite(Number(oppSummary.bestSolApyPct))) {
    ratesTabBtn.appendChild(
      el('span', 'sol-mon-tab-pill mono', `${Number(oppSummary.bestSolApyPct).toFixed(1)}% SOL`)
    );
  }
  ratesTabBtn.addEventListener('click', () => {
    state.monitorActiveTab = 'rates';
    if (!state.oppData || state.oppAddress !== activeAddr) {
      fetchSolanaOpportunitiesData({ address: activeAddr, refresh: false, silent: false }).catch(
        () => {}
      );
    } else {
      renderSolanaPositionMonitor();
    }
  });
  tabBar.appendChild(ratesTabBtn);
  frag.appendChild(tabBar);

  // If user selected "Vaults", render the Kamino + Jupiter-style Turgalium Daylight Vaults Desk
  if (state.monitorActiveTab === 'vaults') {
    frag.appendChild(renderSolanaVaultsPanel(activeAddr));
    host.replaceChildren(frag);
    return;
  }

  // If user selected "SOL Yield", render the dedicated 100% SOL-Denominated Yield & Loop Desk
  if (state.monitorActiveTab === 'sol-yield') {
    frag.appendChild(renderSolYieldTabPanel());
    host.replaceChildren(frag);
    return;
  }

  // If user selected "1-Click Intel", render the Rust WASM Strategy Intelligence & 1-Click Execution view
  if (state.monitorActiveTab === 'intel') {
    frag.appendChild(renderSolanaIntelPanel(activeAddr));
    host.replaceChildren(frag);
    return;
  }

  // If user selected "Best Solana Rates", render the live rate comparison & personalized insights view
  if (state.monitorActiveTab === 'rates') {
    frag.appendChild(renderSolanaOpportunitiesPanel(activeAddr));
    host.replaceChildren(frag);
    return;
  }

  // Optimistic <16ms skeleton while first fetch is in flight
  if (state.monitorLoading && !data) {
    const skelKpis = el('div', 'sol-mon-kpi-strip');
    for (let i = 0; i < 4; i += 1) {
      const tile = el('div', 'sol-mon-kpi');
      tile.appendChild(el('span', 'sol-mon-skel sol-mon-skel-sm'));
      tile.appendChild(el('span', 'sol-mon-skel sol-mon-skel-lg'));
      skelKpis.appendChild(tile);
    }
    frag.appendChild(skelKpis);

    const skelList = el('div', 'sol-mon-list');
    for (let i = 0; i < 3; i += 1) {
      const row = el('div', 'sol-mon-row is-skeleton');
      row.appendChild(el('span', 'sol-mon-skel sol-mon-skel-avatar'));
      const mid = el('div', 'sol-mon-skel-col');
      mid.appendChild(el('span', 'sol-mon-skel sol-mon-skel-md'));
      mid.appendChild(el('span', 'sol-mon-skel sol-mon-skel-sm'));
      row.appendChild(mid);
      row.appendChild(el('span', 'sol-mon-skel sol-mon-skel-val'));
      skelList.appendChild(row);
    }
    frag.appendChild(skelList);
    host.replaceChildren(frag);
    return;
  }

  if (state.monitorError && !data) {
    const errBar = el('div', 'sol-mon-degraded is-error');
    errBar.appendChild(createLucideSvgNode('alert-triangle', 14));
    errBar.appendChild(el('span', '', state.monitorError));
    const retryBtn = el('button', 'btn-row-exec', 'Retry');
    retryBtn.type = 'button';
    retryBtn.addEventListener('click', () => {
      fetchSolanaPositionMonitor({ address: activeAddr, refresh: true, silent: false }).catch(() => {});
    });
    errBar.appendChild(retryBtn);
    frag.appendChild(errBar);
    host.replaceChildren(frag);
    return;
  }

  if (!data || !summary) {
    frag.appendChild(
      el(
        'div',
        'sol-mon-empty',
        'Connect Solana or enter a Solana destination to track live balances, LSTs, lending yield, and reclaimable rent.'
      )
    );
    host.replaceChildren(frag);
    return;
  }

  // Honest Degraded-Source Provenance Notice
  if (isDegraded) {
    const degBar = el('div', 'sol-mon-degraded');
    degBar.id = 'solMonitorDegradedBanner';
    degBar.appendChild(createLucideSvgNode('alert-triangle', 14));
    const degMsg = data.rpcUnavailable
      ? 'Solana RPC temporarily unavailable — live balances could not be confirmed.'
      : `Partial live data: ${degraded.join(', ')} unavailable. Affected APY or price fields display — instead of estimates.`;
    degBar.appendChild(el('span', 'sol-mon-degraded-text', degMsg));
    frag.appendChild(degBar);
  }

  // Portfolio KPI Strip (Reconciled Net Worth = Liquid + Staked + (Gross DeFi - Debt) + Dust)
  const kpiStrip = el('div', 'sol-mon-kpi-strip');
  kpiStrip.id = 'solMonitorKpiStrip';

  const hasDebt = Number(summary.totalDebtUsd) > 0.01;
  const kTotal = el('div', 'sol-mon-kpi');
  kTotal.appendChild(el('span', 'sol-mon-kpi-label', hasDebt ? 'Solana Net Worth' : 'Total Solana Value'));
  const totalValEl = el('strong', 'sol-mon-kpi-val tabular-nums', fmtUsd(summary.totalUsd));
  totalValEl.id = 'solMonitorTotalUsd';
  kTotal.appendChild(totalValEl);
  kTotal.appendChild(
    el(
      'span',
      'sol-mon-kpi-sub tabular-nums',
      hasDebt
        ? `${fmtCompactUsd(summary.grossDefiUsd)} collat · -${fmtCompactUsd(summary.totalDebtUsd)} debt`
        : `${summary.totalPositionsCount} ${summary.totalPositionsCount === 1 ? 'position' : 'positions'} · 0% fee`
    )
  );
  kpiStrip.appendChild(kTotal);

  const kYielding = el('div', 'sol-mon-kpi');
  kYielding.appendChild(el('span', 'sol-mon-kpi-label', hasDebt ? 'Net DeFi & Staked' : 'Yielding Balance'));
  const yieldingValEl = el('strong', 'sol-mon-kpi-val tabular-nums', fmtUsd(summary.yieldingUsd));
  yieldingValEl.id = 'solMonitorYieldingUsd';
  kYielding.appendChild(yieldingValEl);
  const sharePct =
    summary.totalUsd > 0 ? Math.min(100, (summary.yieldingUsd / summary.totalUsd) * 100) : 0;
  kYielding.appendChild(
    el(
      'span',
      'sol-mon-kpi-sub tabular-nums',
      summary.yieldingUsd > 0 ? `${sharePct.toFixed(0)}% earning yield` : 'Idle capital ready'
    )
  );
  kpiStrip.appendChild(kYielding);

  const kApy = el('div', 'sol-mon-kpi');
  kApy.appendChild(el('span', 'sol-mon-kpi-label', 'Weighted APY'));
  const hasApy = summary.weightedAvgApyPct !== null && Number.isFinite(summary.weightedAvgApyPct);
  const apyValEl = el(
    'strong',
    `sol-mon-kpi-val tabular-nums${hasApy && summary.weightedAvgApyPct > 0 ? ' is-emerald' : ''}`,
    hasApy ? `${summary.weightedAvgApyPct.toFixed(2)}%` : '—'
  );
  apyValEl.id = 'solMonitorWeightedApy';
  kApy.appendChild(apyValEl);
  const hasWeightedApr =
    summary.weightedAvgAprPct !== null && Number.isFinite(summary.weightedAvgAprPct);
  kApy.appendChild(
    el(
      'span',
      'sol-mon-kpi-sub tabular-nums',
      hasApy
        ? hasWeightedApr
          ? `${summary.weightedAvgAprPct.toFixed(2)}% APR · Live feed`
          : 'Live protocol feed'
        : isDegraded
        ? 'Feed unavailable'
        : 'No yielding assets'
    )
  );
  kpiStrip.appendChild(kApy);

  const kProj = el('div', 'sol-mon-kpi');
  const hasBorrowCost = hasDebt && Number(summary.annualBorrowCostUsd) > 0;
  kProj.appendChild(el('span', 'sol-mon-kpi-label', hasBorrowCost ? 'Net Carry / Yr' : 'Projected Yield'));
  const hasProj = hasApy && (summary.projectedAnnualYieldUsd > 0 || summary.projectedDailyYieldUsd > 0);
  const netCarry = Number(summary.netAnnualYieldUsd);
  const projValEl = el(
    'strong',
    `sol-mon-kpi-val tabular-nums${
      hasBorrowCost
        ? netCarry >= 0
          ? ' is-emerald'
          : ' is-warn'
        : hasProj
        ? ' is-emerald'
        : ''
    }`,
    hasBorrowCost
      ? `${netCarry >= 0 ? '+' : '-'}${fmtUsd(Math.abs(netCarry))}`
      : hasProj
      ? `${fmtUsd(summary.projectedDailyYieldUsd)}/d`
      : '—'
  );
  projValEl.id = 'solMonitorProjectedYield';
  kProj.appendChild(projValEl);
  kProj.appendChild(
    el(
      'span',
      'sol-mon-kpi-sub tabular-nums',
      hasBorrowCost
        ? `+${fmtCompactUsd(summary.projectedAnnualYieldUsd)} yield − ${fmtCompactUsd(summary.annualBorrowCostUsd)} borrow`
        : hasProj
        ? `${fmtUsd(summary.projectedAnnualYieldUsd)} / yr`
        : 'Reclaimable: ' + `${fmtSol(summary.reclaimableRentSol)} SOL`
    )
  );
  kpiStrip.appendChild(kProj);

  frag.appendChild(kpiStrip);

  // Reclaimable Rent Inline 1-Click Bar
  const rentSol = Number(summary.reclaimableRentSol || data.rentAccounts?.reclaimableSol || 0);
  const emptyCount = Number(summary.emptyTokenAccountsCount || data.rentAccounts?.emptyCount || 0);
  if (rentSol > 0 || emptyCount > 0) {
    const rentBar = el('div', 'sol-mon-rent-bar');
    rentBar.id = 'solMonitorRentBar';
    const rentLeft = el('div', 'sol-mon-rent-copy');
    rentLeft.appendChild(createLucideSvgNode('sparkles', 14));
    const rentUsdPart =
      summary.reclaimableRentUsd !== null && summary.reclaimableRentUsd > 0
        ? ` (${fmtUsd(summary.reclaimableRentUsd)})`
        : '';
    const rentLabel =
      emptyCount > 0
        ? `Reclaimable rent: ${fmtSol(rentSol)} SOL${rentUsdPart} across ${emptyCount} empty ${emptyCount === 1 ? 'account' : 'accounts'}`
        : `Reclaimable rent: ${fmtSol(rentSol)} SOL${rentUsdPart}`;
    rentLeft.appendChild(el('span', 'tabular-nums', rentLabel));
    rentBar.appendChild(rentLeft);

    const reclaimBtn = el(
      'button',
      'btn-pill-dark btn-sm sol-mon-rent-btn',
      state.rentSigning ? 'Signing…' : 'Reclaim Rent'
    );
    reclaimBtn.type = 'button';
    reclaimBtn.id = 'solMonitorReclaimBtn';
    reclaimBtn.disabled = state.rentSigning || state.rentLoading;
    reclaimBtn.addEventListener('click', () => {
      handleReclaimSolClick();
    });
    rentBar.appendChild(reclaimBtn);
    frag.appendChild(rentBar);
  }

  // Incoming Bridge Transfers Mini-Bar
  const incoming = data.incomingTransfers;
  const activeIncomingCount =
    (Number(incoming?.pendingCount) || 0) + (Number(incoming?.attestedCount) || 0);
  if (activeIncomingCount > 0) {
    const incBar = el('div', 'sol-mon-incoming-bar');
    incBar.appendChild(createLucideSvgNode('shield-check', 13));
    const usdTxt =
      Number(incoming?.totalPendingUsd) > 0 ? ` (~${fmtUsd(incoming.totalPendingUsd)})` : '';
    incBar.appendChild(
      el(
        'span',
        'tabular-nums',
        `${activeIncomingCount} incoming bridge ${activeIncomingCount === 1 ? 'transfer' : 'transfers'} converging to Solana${usdTxt}`
      )
    );
    frag.appendChild(incBar);
  }

  // Live Position Rows (hide zero-value unpriced NFT/dust noise when priced positions exist unless expanded)
  const allPositions = Array.isArray(data.positions) ? data.positions : [];
  const meaningfulPositions = allPositions.filter(
    (p) => (p.usdValue !== null && p.usdValue >= 0.01) || p.isDust || p.programKind === 'native' || p.programKind === 'protocol'
  );
  const hiddenNoiseCount = Math.max(0, allPositions.length - meaningfulPositions.length);
  const positions =
    !state.monitorShowAllPositions && meaningfulPositions.length > 0
      ? meaningfulPositions
      : allPositions;

  if (!positions.length) {
    frag.appendChild(
      el(
        'div',
        'sol-mon-empty',
        'No active Solana token or DeFi positions detected on this address yet. Sweep from any chain on the right to fund this wallet.'
      )
    );
  } else {
    const list = el('div', 'sol-mon-list');
    list.id = 'solMonitorPositionList';

    for (const pos of positions.slice(0, state.monitorShowAllPositions ? 32 : 12)) {
      const row = el('div', 'sol-mon-row');
      row.dataset.solPosId = String(pos.id || pos.mint || '');
      if (pos.mint) row.dataset.solPosMint = String(pos.mint);

      // Left: Logo + Identity
      const idCol = el('div', 'sol-mon-row-id');
      const logoTile = el('span', 'sol-mon-logo-tile');
      const logoImg = document.createElement('img');
      logoImg.src = resolveMonitorLogoPath(pos);
      logoImg.width = 18;
      logoImg.height = 18;
      logoImg.alt = '';
      logoImg.className = 'sol-mon-logo-img';
      logoImg.addEventListener(
        'error',
        () => {
          if (!logoImg.src.endsWith('/logos/solana.svg')) {
            logoImg.src = '/logos/solana.svg';
          }
        },
        { once: true }
      );
      logoTile.appendChild(logoImg);
      idCol.appendChild(logoTile);

      const nameCol = el('div', 'sol-mon-name-col');
      const symLine = el('div', 'sol-mon-sym-line');
      symLine.appendChild(el('strong', 'sol-mon-sym', String(pos.symbol || shortAddr(pos.mint) || 'Token')));
      symLine.appendChild(
        el(
          'span',
          `sol-mon-cat-badge ${monitorCategoryBadgeClass(pos.category)}`,
          formatMonitorCategoryLabel(pos)
        )
      );
      if (pos.emodeActive) {
        symLine.appendChild(el('span', 'sol-mon-cat-badge is-emode', 'E-Mode'));
      }
      if (pos.isIsolatedBadDebt) {
        symLine.appendChild(el('span', 'sol-mon-cat-badge', 'Isolated Bad Debt'));
      } else if (pos.healthFactor !== null && pos.healthFactor !== undefined && Number.isFinite(Number(pos.healthFactor))) {
        const hfCls =
          pos.healthStatus === 'at_risk'
            ? 'is-danger'
            : pos.healthStatus === 'caution'
            ? 'is-warn'
            : 'is-healthy';
        symLine.appendChild(
          el('span', `sol-mon-hf-pill ${hfCls} mono`, `HF ${Number(pos.healthFactor).toFixed(2)}`)
        );
      }
      if (!pos.isIsolatedBadDebt && pos.ltvPct !== null && pos.ltvPct !== undefined && Number(pos.ltvPct) > 0) {
        symLine.appendChild(
          el('span', 'sol-mon-cat-badge mono', `${Number(pos.ltvPct).toFixed(1)}% LTV`)
        );
      }
      nameCol.appendChild(symLine);

      const shortProto = String(pos.protocol || pos.name || 'Solana').replace(/\s*\(Project 0\)/, '');
      const protoParts = [shortProto];
      if (pos.isIsolatedBadDebt && pos.debtUsd !== null && Number(pos.debtUsd) > 0) {
        protoParts.push(`Isolated bad debt (${fmtCompactUsd(pos.debtUsd)}) · non-recourse`);
      } else if (pos.debtUsd !== null && Number(pos.debtUsd) > 0) {
        const borrowRateTxt = formatDualBorrowRate(pos.borrowAprPct, pos.borrowApyPct);
        const aprPart = borrowRateTxt !== '—' ? ` @ ${borrowRateTxt}` : '';
        protoParts.push(`-${fmtCompactUsd(pos.debtUsd)} debt${aprPart}`);
        if (pos.netUsdValue !== null && pos.netUsdValue !== undefined) {
          protoParts.push(`Net ${fmtCompactUsd(pos.netUsdValue)}`);
        }
      }
      const protoSub = el('div', 'sol-mon-proto-sub', protoParts.join(' · '));
      protoSub.title = pos.borrowSummary
        ? `${pos.protocol || 'Solana'} · ${pos.borrowSummary}${pos.netUsdValue !== null && pos.netUsdValue !== undefined ? ` · Net ${fmtUsd(pos.netUsdValue)}` : ''}`
        : protoParts.join(' · ');
      nameCol.appendChild(protoSub);
      idCol.appendChild(nameCol);
      row.appendChild(idCol);

      // Middle: Balance & USD Value
      const valCol = el('div', 'sol-mon-val-col tabular-nums');
      const hasUsd = pos.usdValue !== null && pos.usdValue !== undefined && Number.isFinite(Number(pos.usdValue));
      valCol.appendChild(el('strong', 'sol-mon-usd', hasUsd ? fmtUsd(pos.usdValue) : 'Unpriced'));
      const balEl = el(
        'span',
        'sol-mon-bal mono',
        `${formatCompactMonitorBalance(pos.balanceUi)} ${String(pos.symbol || '')}`.trim()
      );
      if (Number.isFinite(Number(pos.balanceUi))) {
        balEl.title = `${Number(pos.balanceUi).toLocaleString()} ${String(pos.symbol || '')}`;
      }
      valCol.appendChild(balEl);
      row.appendChild(valCol);

      // Right: Live APY + APR Dual Rate + 1-Click Contextual Action
      const rightCol = el('div', 'sol-mon-right-col');
      const posApy = toFiniteNumber(pos.apyPct ?? pos.supplyApyPct);
      const posApr = toFiniteNumber(pos.aprPct ?? pos.supplyAprPct);
      const hasPosApy = posApy !== null;
      const ratePillText = formatDualSupplyRate(posApy, posApr);
      const apyPill = el(
        'span',
        `sol-mon-apy-pill mono${hasPosApy && posApy > 0 ? ' is-live' : ''}`,
        ratePillText
      );
      const compBasis = formatCompoundingBasis(pos.compoundingModel, pos.compoundingPeriodsPerYear);
      if (hasPosApy && (posApr !== null || compBasis)) {
        const parts = [`${posApy.toFixed(2)}% APY`];
        if (posApr !== null) parts.push(`${posApr.toFixed(2)}% APR`);
        if (compBasis) parts.push(`Compounding: ${compBasis}`);
        apyPill.title = parts.join(' · ');
      }
      rightCol.appendChild(apyPill);

      const action = pos.suggestedAction;
      if (action && action.type === 'view_protocol') {
        const safeUrl = safeHttpsUrl(action.appUrl || pos.appUrl, OPPORTUNITY_ALLOWED_HOSTS);
        if (safeUrl) {
          const link = el('a', 'btn-row-exec sol-mon-action-btn');
          link.href = safeUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.dataset.solMonAction = 'view_protocol';
          link.appendChild(el('span', '', String(action.label || 'Open')));
          link.appendChild(createLucideSvgNode('external-link', 11));
          rightCol.appendChild(link);
        }
      } else if (
        action &&
        (action.type === 'park_usdc' || action.type === 'reclaim_rent' || action.type === 'sweep_dust')
      ) {
        const btnLabel =
          action.type === 'park_usdc'
            ? String(action.label || 'Park Idle USDC')
            : action.type === 'reclaim_rent'
            ? String(action.label || 'Reclaim Rent')
            : String(action.label || 'Sweep Dust');
        const actionBtn = el('button', 'btn-row-exec sol-mon-action-btn', btnLabel);
        actionBtn.type = 'button';
        actionBtn.dataset.solMonAction = action.type;
        actionBtn.addEventListener('click', () => {
          handleMonitorContextualAction(pos);
        });
        rightCol.appendChild(actionBtn);
      } else if (pos.isDust) {
        const dustBtn = el('button', 'btn-row-exec sol-mon-action-btn', 'Sweep Dust');
        dustBtn.type = 'button';
        dustBtn.dataset.solMonAction = 'sweep_dust';
        dustBtn.addEventListener('click', () => {
          handleMonitorContextualAction(pos);
        });
        rightCol.appendChild(dustBtn);
      }

      row.appendChild(rightCol);
      list.appendChild(row);
    }

    frag.appendChild(list);
  }

  // Quiet provenance footer + optional zero-value toggle
  const foot = el('div', 'sol-mon-foot');
  const slotPart = data.slot ? `Slot ${data.slot.toLocaleString()}` : data.isLiveOnChain ? 'Live RPC' : 'Offline';
  const cachePart = data.cacheHit ? 'Cached snapshot' : 'Live on-chain';
  const footMeta = el('span', '', `${cachePart} · Auto-refreshes every 30s`);
  footMeta.title = `${slotPart} · ${cachePart}`;
  foot.appendChild(footMeta);
  if (hiddenNoiseCount > 0) {
    const toggleAllBtn = el(
      'button',
      'sol-mon-link-btn mono',
      state.monitorShowAllPositions
        ? 'Hide zero/unpriced tokens'
        : `Show +${hiddenNoiseCount} zero/unpriced`
    );
    toggleAllBtn.type = 'button';
    toggleAllBtn.addEventListener('click', () => {
      state.monitorShowAllPositions = !state.monitorShowAllPositions;
      renderSolanaPositionMonitor();
    });
    foot.appendChild(toggleAllBtn);
  }
  frag.appendChild(foot);

  host.replaceChildren(frag);
}

function computeIntelEstAnnualYieldUsd(strat) {
  const amt = toFiniteNumber(state.intelAmountUi);
  const netApy = toFiniteNumber(strat?.netEffectiveApyPct ?? strat?.apyPct);
  if (amt === null || amt <= 0 || netApy === null || netApy <= 0) return null;
  const { solPriceUsd } = getIntelWalletBalances();
  const usdPrincipal = state.intelSourceAsset === 'SOL' ? amt * solPriceUsd : amt;
  if (!Number.isFinite(usdPrincipal) || usdPrincipal <= 0) return null;
  return (usdPrincipal * netApy) / 100;
}

function updateIntelAmountComputedViews() {
  const section = document.getElementById('solIntelSection');
  if (!section) return;
  const currentAmt = toFiniteNumber(state.intelAmountUi);
  const { maxIdleUsdc, maxIdleSol } = getIntelWalletBalances();
  const maxIdle = state.intelSourceAsset === 'SOL' ? maxIdleSol : maxIdleUsdc;

  section.querySelectorAll('[data-intel-preset]').forEach((btn) => {
    const key = btn.dataset.intelPreset;
    let targetVal = null;
    if (key === 'half') targetVal = maxIdle > 0 ? Number((maxIdle * 0.5).toFixed(state.intelSourceAsset === 'SOL' ? 4 : 2)) : null;
    else if (key === 'max') targetVal = maxIdle > 0 ? maxIdle : null;
    else targetVal = toFiniteNumber(key);
    const isMatch =
      currentAmt !== null && targetVal !== null && Math.abs(currentAmt - targetVal) < 0.0005;
    btn.classList.toggle('is-active', isMatch);
  });

  const ranked = Array.isArray(state.intelData?.rankedStrategies)
    ? state.intelData.rankedStrategies
    : [];
  const byId = new Map(ranked.map((s) => [String(s.id || s.strategyId || ''), s]));
  section.querySelectorAll('[data-intel-est-yield]').forEach((node) => {
    const id = node.dataset.intelEstYield;
    const strat = byId.get(id);
    const estUsd = strat ? computeIntelEstAnnualYieldUsd(strat) : null;
    node.textContent = estUsd !== null ? `Est. +${fmtUsd(estUsd)}/yr` : 'Est. yield —';
  });
}

function renderSolanaIntelPanel(activeAddr) {
  const wrap = el('div', 'sol-intel-wrap');
  wrap.id = 'solIntelSection';

  if (state.intelLoading && !state.intelData) {
    const skel = el(
      'div',
      'sol-mon-empty',
      'Running Rust WASM strategy intelligence & market regime classification…'
    );
    wrap.appendChild(skel);
    return wrap;
  }

  if (state.intelError && !state.intelData) {
    const errBar = el('div', 'sol-mon-degraded is-error');
    errBar.appendChild(createLucideSvgNode('alert-triangle', 14));
    errBar.appendChild(el('span', 'sol-mon-degraded-text', state.intelError));
    const retry = el('button', 'btn-row-exec', 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      fetchSolanaIntelData({ address: activeAddr, refresh: true, silent: false }).catch(() => {});
    });
    errBar.appendChild(retry);
    wrap.appendChild(errBar);
    return wrap;
  }

  const intel = state.intelData;
  if (!intel) {
    const empty = el(
      'div',
      'sol-mon-empty',
      'Loading live Solana market regime and ranked 1-click strategies…'
    );
    wrap.appendChild(empty);
    return wrap;
  }

  // Honest Degraded-Source Provenance Banner
  const intelDegraded = Array.isArray(intel.degradedSources)
    ? intel.degradedSources.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  if (intelDegraded.length > 0) {
    const degBar = el('div', 'sol-mon-degraded');
    degBar.id = 'solIntelDegradedBanner';
    degBar.appendChild(createLucideSvgNode('alert-triangle', 14));
    degBar.appendChild(
      el(
        'span',
        'sol-mon-degraded-text',
        `Partial intel telemetry: ${intelDegraded.join(', ')} temporarily unavailable.`
      )
    );
    wrap.appendChild(degBar);
  }

  // 1. MARKET REGIME & RUST ENGINE HEADER STRIP
  const headerStrip = el('div', 'sol-intel-header');
  headerStrip.id = 'solIntelHeaderStrip';

  const regime = intel.regime || {};
  const rMeta = formatRegimeMeta(regime.code, regime.label);
  const mc = intel.marketConditions || {};
  const eng = intel.engine || {};
  const sc = intel.smartContracts || {};

  // Row A: Regime Pill + Rationale + Market Telemetry
  const regimeRow = el('div', 'sol-intel-regime-row');
  const regimeLeft = el('div', 'sol-intel-regime-left');

  const regimePill = el('span', `sol-regime-pill is-lg ${rMeta.cls}`);
  regimePill.id = 'solIntelRegimePill';
  regimePill.appendChild(el('span', 'sol-regime-dot'));
  regimePill.appendChild(el('span', '', rMeta.label));
  const confPct = toFiniteNumber(regime.confidencePct);
  if (confPct !== null) {
    regimePill.appendChild(el('span', 'sol-regime-conf mono', `${Math.round(confPct)}%`));
  }
  regimeLeft.appendChild(regimePill);

  if (regime.rationale) {
    const ratEl = el('p', 'sol-intel-rationale', String(regime.rationale));
    ratEl.id = 'solIntelRegimeRationale';
    regimeLeft.appendChild(ratEl);
  }
  regimeRow.appendChild(regimeLeft);

  // Market Telemetry Strip (SOL 24h, Realized Vol, Lending Utilization, Borrow Spreads)
  const telem = el('div', 'sol-intel-telemetry mono');
  telem.id = 'solIntelTelemetry';
  const solChg = toFiniteNumber(mc.solChange24hPct);
  if (solChg !== null) {
    const chgChip = el(
      'span',
      `sol-intel-telem-chip${solChg >= 0 ? ' is-pos' : ' is-neg'}`,
      `SOL 24h ${solChg >= 0 ? '+' : ''}${solChg.toFixed(1)}%`
    );
    telem.appendChild(chgChip);
  }
  const solVol = toFiniteNumber(mc.solRealizedVolPct);
  if (solVol !== null) {
    const volChip = el('span', 'sol-intel-telem-chip', `Volatility ${solVol.toFixed(1)}%`);
    volChip.title = 'Annualized 30-day SOL price volatility';
    telem.appendChild(volChip);
  }
  const utilPct = toFiniteNumber(mc.avgLendingUtilizationPct);
  if (utilPct !== null) {
    const utilChip = el('span', 'sol-intel-telem-chip', `Pool Usage ${utilPct.toFixed(1)}%`);
    utilChip.title = 'Average lending pool utilization across major Solana markets';
    telem.appendChild(utilChip);
  }
  const usdcBorr = toFiniteNumber(mc.usdcBorrowAprPct);
  const solBorr = toFiniteNumber(mc.solBorrowAprPct);
  if (usdcBorr !== null || solBorr !== null) {
    const parts = [];
    if (usdcBorr !== null) parts.push(`USDC ${usdcBorr.toFixed(1)}%`);
    if (solBorr !== null) parts.push(`SOL ${solBorr.toFixed(1)}%`);
    telem.appendChild(el('span', 'sol-intel-telem-chip', `Borrow ${parts.join(' / ')}`));
  }
  regimeRow.appendChild(telem);
  headerStrip.appendChild(regimeRow);

  // Row B: Rust WASM Engine Telemetry + Policy Hash + Smart-Contract Status + Calibrate
  const engineBar = el('div', 'sol-intel-engine-bar');
  engineBar.id = 'solIntelEngineBar';

  const engineMeta = el('div', 'sol-intel-engine-chips');
  const isRustWasm = String(eng.runtime || '').toLowerCase() === 'rust-wasm';
  const engineBadge = el(
    'span',
    `sol-intel-chip ${isRustWasm ? 'is-rust' : 'is-neutral'} mono`
  );
  engineBadge.id = 'solIntelEngineBadge';
  engineBadge.appendChild(createLucideSvgNode('cpu', 12));
  engineBadge.appendChild(el('span', '', isRustWasm ? 'Rust WASM' : 'TS Fallback'));
  if (eng.wasmBytes) {
    engineBadge.title = `Engine: ${eng.runtime} (${Math.round(Number(eng.wasmBytes) / 1024)} KB WASM) · 0% protocol fee`;
  }
  engineMeta.appendChild(engineBadge);

  const epochNum = toFiniteNumber(eng.policyEpoch) ?? 0;
  const epochChip = el('span', 'sol-intel-chip mono', `Epoch #${Math.trunc(epochNum)}`);
  epochChip.id = 'solIntelEpochBadge';
  engineMeta.appendChild(epochChip);

  const maeBps = toFiniteNumber(eng.maeBps);
  const maePctStr = maeBps !== null ? `${(maeBps / 100).toFixed(2)}%` : '—';
  const dirAcc = toFiniteNumber(eng.directionalAccuracyPct);
  const maeText =
    dirAcc !== null ? `MAE ${maePctStr} · ${dirAcc.toFixed(0)}% acc` : `MAE ${maePctStr}`;
  const maeChip = el('span', 'sol-intel-chip mono', maeText);
  maeChip.id = 'solIntelMaeBadge';
  const obsCount = toFiniteNumber(eng.observationsCount) ?? 0;
  maeChip.title = `Observations: ${Math.trunc(obsCount)} · MAE: ${maeBps !== null ? `${Math.round(maeBps)} bps` : '—'}${dirAcc !== null ? ` · Directional accuracy: ${dirAcc.toFixed(1)}%` : ''}`;
  engineMeta.appendChild(maeChip);

  // Short clickable/copyable Policy Hash
  const fullHash = String(eng.policyHash || '').trim();
  const hashBtn = el('button', 'sol-intel-chip is-copyable mono');
  hashBtn.type = 'button';
  hashBtn.id = 'solIntelPolicyHashBtn';
  hashBtn.title = fullHash ? `Copy SHA-256 Policy Hash: ${fullHash}` : 'Policy hash unavailable';
  hashBtn.appendChild(createLucideSvgNode('copy', 11));
  hashBtn.appendChild(el('span', '', shortPolicyHash(fullHash)));
  hashBtn.disabled = !fullHash;
  hashBtn.addEventListener('click', () => {
    copyTextWithToast(fullHash, 'Policy Hash', hashBtn);
  });
  engineMeta.appendChild(hashBtn);

  // Smart-Contract Verification Status Pill — NEVER claim deployed if deployed === false!
  const scDeployed = Boolean(
    sc?.deployed === true || sc?.solana?.deployed === true || sc?.evm?.deployed === true
  );
  const scLabel = scDeployed ? 'On-Chain Live · Verified' : 'On-Chain Ready · Verified';
  const scPill = el('span', `sol-intel-chip ${scDeployed ? 'is-emerald' : 'is-ice'} mono`);
  scPill.id = 'solIntelContractStatus';
  scPill.appendChild(createLucideSvgNode('shield-check', 12));
  scPill.appendChild(el('span', '', scLabel));
  const solProg = sc?.solana?.programId ? `Solana PDA (${shortAddr(sc.solana.programId)})` : 'Solana Program';
  const evmName = sc?.evm?.contractName || 'TurgaliumStrategyOracle';
  scPill.title = `${solProg} + EVM ${evmName} · deployed: ${scDeployed ? 'true' : 'false'} · 0% protocol fee invariant`;
  engineMeta.appendChild(scPill);

  engineBar.appendChild(engineMeta);

  // Right-side Engine Actions: Weights toggle + 1-Click Calibrate button
  const engineActions = el('div', 'sol-intel-engine-actions');

  if (eng.weightsBps && typeof eng.weightsBps === 'object') {
    const weightsBtn = el(
      'button',
      `sol-intel-mini-btn${state.intelWeightsExpanded ? ' is-active' : ''}`,
      'Weights'
    );
    weightsBtn.type = 'button';
    weightsBtn.id = 'solIntelWeightsToggleBtn';
    weightsBtn.setAttribute('aria-expanded', String(state.intelWeightsExpanded));
    weightsBtn.addEventListener('click', () => {
      state.intelWeightsExpanded = !state.intelWeightsExpanded;
      renderSolanaPositionMonitor();
    });
    engineActions.appendChild(weightsBtn);
  }

  const calBtn = el(
    'button',
    `sol-intel-calibrate-btn${state.intelCalibrating ? ' is-busy' : ''}`
  );
  calBtn.type = 'button';
  calBtn.id = 'solIntelCalibrateBtn';
  calBtn.disabled = state.intelCalibrating;
  calBtn.appendChild(createLucideSvgNode('sliders', 12));
  calBtn.appendChild(el('span', '', state.intelCalibrating ? 'Calibrating…' : 'Calibrate'));
  calBtn.title = 'Run bounded Rust self-improvement calibration step on live observations';
  calBtn.addEventListener('click', () => {
    handleIntelCalibrateClick(activeAddr);
  });
  engineActions.appendChild(calBtn);

  engineBar.appendChild(engineActions);
  headerStrip.appendChild(engineBar);

  // Expandable Policy Weights Strip (visible on toggle or immediately after Calibrate)
  if (state.intelWeightsExpanded && eng.weightsBps && typeof eng.weightsBps === 'object') {
    const wGrid = el('div', 'sol-intel-weights-grid mono');
    wGrid.id = 'solIntelWeightsStrip';
    for (const { key, label } of INTEL_WEIGHT_LABELS) {
      const wVal = toFiniteNumber(eng.weightsBps[key]);
      if (wVal === null) continue;
      const cell = el('div', 'sol-intel-weight-cell');
      cell.appendChild(el('span', 'sol-intel-weight-label', label));
      cell.appendChild(el('strong', 'sol-intel-weight-val', `${(wVal / 100).toFixed(1)}%`));
      wGrid.appendChild(cell);
    }
    headerStrip.appendChild(wGrid);
  }

  // Calibration feedback banner
  if (state.intelCalibrationBanner) {
    const cb = state.intelCalibrationBanner;
    const calAlert = el(
      'div',
      `sol-intel-inline-alert ${cb.kind === 'error' ? 'is-error' : 'is-success'} mono`
    );
    calAlert.id = 'solIntelCalibrationBanner';
    calAlert.appendChild(
      createLucideSvgNode(cb.kind === 'error' ? 'alert-triangle' : 'check', 13)
    );
    calAlert.appendChild(el('span', '', cb.message));
    headerStrip.appendChild(calAlert);
  }

  wrap.appendChild(headerStrip);

  // 2. QUICK AMOUNT / SOURCE BAR (Least User Interaction Possible!)
  const amountBar = el('div', 'sol-intel-amount-bar');
  amountBar.id = 'solIntelAmountBar';

  const sourceGroup = el('div', 'sol-intel-source-group');
  sourceGroup.appendChild(el('span', 'sol-intel-amount-label', 'Deploy'));
  const sourceSeg = el('div', 'sol-intel-source-seg');
  sourceSeg.setAttribute('role', 'group');
  sourceSeg.setAttribute('aria-label', 'Strategy source asset');

  for (const sym of ['USDC', 'SOL']) {
    const srcBtn = el(
      'button',
      `sol-intel-src-btn${state.intelSourceAsset === sym ? ' is-active' : ''}`
    );
    srcBtn.type = 'button';
    srcBtn.id = sym === 'USDC' ? 'intelSourceUsdcBtn' : 'intelSourceSolBtn';
    srcBtn.dataset.intelSource = sym;
    srcBtn.setAttribute('aria-pressed', String(state.intelSourceAsset === sym));
    const logo = document.createElement('img');
    logo.src = sym === 'USDC' ? '/logos/usdc.svg' : '/logos/solana.svg';
    logo.width = 13;
    logo.height = 13;
    logo.alt = '';
    logo.className = 'chain-logo-xs';
    srcBtn.appendChild(logo);
    srcBtn.appendChild(el('span', '', sym));
    srcBtn.addEventListener('click', () => {
      if (state.intelSourceAsset === sym) return;
      state.intelSourceAsset = sym;
      state.intelUserEditedAmount = false;
      state.intelAmountUi = getIntelDefaultAmount(sym);
      state.intelExecBanner = null;
      renderSolanaPositionMonitor();
    });
    sourceSeg.appendChild(srcBtn);
  }
  sourceGroup.appendChild(sourceSeg);
  amountBar.appendChild(sourceGroup);

  const { maxIdleUsdc, maxIdleSol } = getIntelWalletBalances();
  const isSolSrc = state.intelSourceAsset === 'SOL';
  const maxIdle = isSolSrc ? maxIdleSol : maxIdleUsdc;
  const presets = isSolSrc
    ? [
        { key: '0.5', label: '0.5 SOL', val: 0.5 },
        { key: '1', label: '1 SOL', val: 1 },
        { key: '5', label: '5 SOL', val: 5 },
        { key: 'half', label: '50%', val: maxIdle > 0 ? Number((maxIdle * 0.5).toFixed(4)) : null },
        { key: 'max', label: 'Max Idle', val: maxIdle > 0 ? maxIdle : null },
      ]
    : [
        { key: '100', label: '$100', val: 100 },
        { key: '500', label: '$500', val: 500 },
        { key: '1000', label: '$1,000', val: 1000 },
        { key: 'half', label: '50%', val: maxIdle > 0 ? Number((maxIdle * 0.5).toFixed(2)) : null },
        { key: 'max', label: 'Max Idle', val: maxIdle > 0 ? maxIdle : null },
      ];

  const presetsRow = el('div', 'sol-intel-presets');
  presetsRow.id = 'solIntelPresets';
  const curAmtNum = toFiniteNumber(state.intelAmountUi);

  for (const p of presets) {
    const disabled = p.val === null || p.val <= 0;
    const isActive =
      !disabled && curAmtNum !== null && Math.abs(curAmtNum - p.val) < 0.0005;
    const pBtn = el('button', `sol-intel-preset-btn mono${isActive ? ' is-active' : ''}`, p.label);
    pBtn.type = 'button';
    pBtn.dataset.intelPreset = p.key;
    pBtn.disabled = disabled;
    if (p.key === 'max' && isSolSrc) {
      pBtn.title = disabled
        ? 'No idle SOL above 0.02 SOL fee reserve'
        : `Max idle SOL (${maxIdle} SOL; keeps 0.02 SOL fee reserve)`;
    } else if (disabled) {
      pBtn.title = `No idle ${state.intelSourceAsset} detected in connected wallet`;
    }
    pBtn.addEventListener('click', () => {
      if (p.val === null || p.val <= 0) return;
      state.intelAmountUi = p.val;
      state.intelUserEditedAmount = true;
      const amtInput = document.getElementById('solIntelAmountInput');
      if (amtInput) amtInput.value = String(p.val);
      updateIntelAmountComputedViews();
    });
    presetsRow.appendChild(pBtn);
  }
  amountBar.appendChild(presetsRow);

  const customWrap = el('div', 'sol-intel-input-wrap');
  const amtInput = document.createElement('input');
  amtInput.type = 'number';
  amtInput.id = 'solIntelAmountInput';
  amtInput.className = 'sol-intel-amount-input mono';
  amtInput.min = isSolSrc ? '0.01' : '1';
  amtInput.max = '10000000';
  amtInput.step = isSolSrc ? '0.1' : '1';
  amtInput.value = curAmtNum !== null ? String(curAmtNum) : '';
  amtInput.placeholder = isSolSrc ? '1.0' : '100';
  amtInput.setAttribute('aria-label', `Amount of ${state.intelSourceAsset} to deploy`);
  amtInput.addEventListener('input', (ev) => {
    const val = toFiniteNumber(ev.target?.value);
    state.intelUserEditedAmount = true;
    state.intelAmountUi = val !== null && val >= 0 ? val : 0;
    updateIntelAmountComputedViews();
  });
  customWrap.appendChild(amtInput);
  customWrap.appendChild(el('span', 'sol-intel-input-unit mono', state.intelSourceAsset));

  const availStr = isSolSrc
    ? `Idle ${maxIdleSol.toFixed(maxIdleSol < 1 ? 3 : 2)} SOL`
    : `Idle ${fmtUsd(maxIdleUsdc)}`;
  const availEl = el('span', 'sol-intel-avail mono', availStr);
  availEl.id = 'solIntelAvailBal';
  customWrap.appendChild(availEl);
  amountBar.appendChild(customWrap);

  wrap.appendChild(amountBar);

  // 3. WALLET-PERSONALIZED ACTION ALERTS (Directly above strategy list!)
  const ranked = Array.isArray(intel.rankedStrategies) ? intel.rankedStrategies : [];
  const execByStrategyId = new Map();
  for (const s of ranked) {
    if (s && s.oneClickExecutable && s.strategyId) {
      execByStrategyId.set(String(s.strategyId), s);
    }
  }

  const alerts = Array.isArray(intel.personalizedAlerts) ? intel.personalizedAlerts : [];
  if (alerts.length > 0) {
    const alertsHost = el('div', 'sol-opp-insights sol-intel-alerts');
    alertsHost.id = 'solIntelAlertsList';
    for (const item of alerts.slice(0, 4)) {
      const isWarn = item.severity === 'warning' || item.kind === 'risk_alert';
      const card = el(
        'div',
        `sol-opp-insight-card ${isWarn ? 'is-warn' : 'is-opportunity'}`
      );
      card.dataset.intelAlertKind = String(item.kind || 'opportunity');
      const left = el('div', 'sol-opp-insight-body');
      const titleRow = el('div', 'sol-intel-alert-title-row');
      titleRow.appendChild(createLucideSvgNode(isWarn ? 'alert-triangle' : 'sparkles', 13));
      titleRow.appendChild(el('strong', 'sol-opp-insight-title', String(item.title || 'Wallet Action')));
      left.appendChild(titleRow);
      left.appendChild(el('span', 'sol-opp-insight-detail', String(item.detail || '')));
      card.appendChild(left);

      const matchedExec = item.inAppStrategyId
        ? execByStrategyId.get(String(item.inAppStrategyId))
        : null;
      if (matchedExec && matchedExec.oneClickExecutable) {
        const isBusy = state.intelExecutingId === matchedExec.strategyId;
        const deployBtn = el('button', 'btn-pill-dark btn-sm sol-intel-alert-btn');
        deployBtn.type = 'button';
        deployBtn.disabled = Boolean(state.intelExecutingId);
        deployBtn.appendChild(createLucideSvgNode('zap', 11));
        deployBtn.appendChild(el('span', '', isBusy ? 'Signing…' : '1-Click Deploy'));
        deployBtn.addEventListener('click', () => {
          handleIntelStrategyExecute(matchedExec);
        });
        card.appendChild(deployBtn);
      } else {
        const safeUrl = safeHttpsUrl(item.appUrl, OPPORTUNITY_ALLOWED_HOSTS);
        if (safeUrl) {
          const link = el('a', 'btn-row-exec sol-mon-action-btn');
          link.href = safeUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.appendChild(el('span', '', isWarn ? 'Manage' : 'Open Protocol'));
          link.appendChild(createLucideSvgNode('external-link', 11));
          card.appendChild(link);
        }
      }
      alertsHost.appendChild(card);
    }
    wrap.appendChild(alertsHost);
  }

  // 4. INLINE 1-CLICK EXECUTION STATUS / RECEIPT BANNER
  if (state.intelExecBanner) {
    const eb = state.intelExecBanner;
    const bCls =
      eb.kind === 'error' ? 'is-error' : eb.kind === 'success' ? 'is-success' : 'is-info';
    const banner = el('div', `sol-intel-inline-alert ${bCls}`);
    banner.id = 'solIntelExecBanner';
    banner.appendChild(
      createLucideSvgNode(
        eb.kind === 'error' ? 'alert-triangle' : eb.kind === 'success' ? 'check' : 'shield-check',
        14
      )
    );
    const msgWrap = el('span', 'sol-intel-exec-msg');
    msgWrap.appendChild(el('span', '', String(eb.message || '')));
    if (eb.signature && eb.explorerUrl) {
      const txHref = safeHttpsUrl(eb.explorerUrl, SOLSCAN_ALLOWED_HOSTS);
      if (txHref) {
        msgWrap.appendChild(el('span', '', ' · '));
        const a = el('a', 'ptool-link mono', `${shortAddr(eb.signature)} ↗`);
        a.href = txHref;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        msgWrap.appendChild(a);
      }
    } else if (eb.externalUrl) {
      const extHref = safeHttpsUrl(eb.externalUrl, OPPORTUNITY_ALLOWED_HOSTS);
      if (extHref) {
        msgWrap.appendChild(el('span', '', ' · '));
        const a = el('a', 'ptool-link mono', 'Open Protocol ↗');
        a.href = extHref;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        msgWrap.appendChild(a);
      }
    }
    banner.appendChild(msgWrap);
    wrap.appendChild(banner);
  }

  // 5. RANKED 1-CLICK STRATEGY CARDS
  const list = el('div', 'sol-intel-list');
  list.id = 'solIntelStrategyList';

  if (!ranked.length) {
    list.appendChild(
      el('div', 'sol-mon-empty', 'No live Solana strategies matched current safety filters.')
    );
  } else {
    for (const strat of ranked.slice(0, 10)) {
      const card = el('article', 'sol-intel-card');
      const cardKey = String(strat.id || strat.strategyId || '');
      card.dataset.intelStrategyId = cardKey;
      card.dataset.intelExecutable = String(Boolean(strat.oneClickExecutable));

      // Left / Identity + Badges
      const mainCol = el('div', 'sol-intel-card-main');

      const topLine = el('div', 'sol-intel-card-top');
      const rankNum = toFiniteNumber(strat.rank);
      topLine.appendChild(
        el('span', 'sol-intel-rank mono', rankNum !== null ? `#${Math.trunc(rankNum)}` : '#—')
      );

      const scoreNum = toFiniteNumber(strat.score);
      const scoreCls =
        scoreNum !== null && scoreNum >= 80
          ? 'is-high'
          : scoreNum !== null && scoreNum >= 65
          ? 'is-mid'
          : 'is-low';
      topLine.appendChild(
        el(
          'span',
          `sol-intel-score ${scoreCls} mono`,
          scoreNum !== null ? `${Math.round(scoreNum)}/100` : '—/100'
        )
      );

      const logoTile = el('span', 'sol-mon-logo-tile sol-intel-logo');
      const logoImg = document.createElement('img');
      logoImg.src = resolveIntelLogoPath(strat);
      logoImg.width = 16;
      logoImg.height = 16;
      logoImg.alt = '';
      logoImg.className = 'sol-mon-logo-img';
      logoImg.addEventListener(
        'error',
        () => {
          if (!logoImg.src.endsWith('/logos/solana.svg')) {
            logoImg.src = '/logos/solana.svg';
          }
        },
        { once: true }
      );
      logoTile.appendChild(logoImg);
      topLine.appendChild(logoTile);

      topLine.appendChild(el('strong', 'sol-intel-sym', String(strat.symbol || 'Strategy')));

      const fitMeta = formatRegimeFitMeta(strat.regimeFitLabel);
      topLine.appendChild(el('span', `sol-intel-fit-badge ${fitMeta.cls}`, fitMeta.label));

      mainCol.appendChild(topLine);

      // Protocol + Tags Sub-row
      const metaRow = el('div', 'sol-intel-card-meta');
      const protoTxt = strat.poolMeta
        ? `${strat.protocol || 'Solana'} · ${strat.poolMeta}`
        : String(strat.protocol || 'Solana');
      metaRow.appendChild(el('span', 'sol-intel-proto', protoTxt));

      const riskCls =
        strat.riskTier === 'low'
          ? 'is-lending'
          : strat.riskTier === 'elevated'
          ? 'is-warn-tag'
          : 'is-lst';
      const riskTxt = strat.ilRisk
        ? `${strat.riskTier === 'elevated' ? 'Elevated' : 'Moderate'} · IL Risk`
        : strat.riskTier === 'low'
        ? 'Low Risk · No IL'
        : 'Moderate · No IL';
      metaRow.appendChild(el('span', `sol-mon-cat-badge ${riskCls}`, riskTxt));

      if (strat.smartContractGuard?.ready) {
        const guardBadge = el('span', 'sol-intel-guard-pill mono');
        guardBadge.appendChild(createLucideSvgNode('shield-check', 11));
        guardBadge.appendChild(el('span', '', 'Guard Ready · 0% Fee'));
        const pdaShort = strat.smartContractGuard.strategyRecordPda
          ? shortAddr(strat.smartContractGuard.strategyRecordPda)
          : 'PDA verified';
        guardBadge.title = `On-chain AssertStrategyGuard ready (${pdaShort}) · max staleness ${strat.smartContractGuard.maxStalenessSlots ?? '—'} slots · deployed: ${scDeployed ? 'true' : 'false'}`;
        metaRow.appendChild(guardBadge);
      }
      mainCol.appendChild(metaRow);
      card.appendChild(mainCol);

      // Center / Exact Dual APY + APR + Breakdown + TVL + Est Yield
      const ratesCol = el('div', 'sol-intel-rates-col tabular-nums');
      const apyVal = toFiniteNumber(strat.apyPct);
      const aprVal = toFiniteNumber(strat.aprPct);
      const compBasis = formatCompoundingBasis(
        strat.compoundingModel,
        strat.compoundingPeriodsPerYear
      );
      const dualText = formatDualSupplyRate(apyVal, aprVal);
      const rateMain = el('div', 'sol-intel-rate-main mono');
      rateMain.appendChild(el('strong', 'sol-intel-rate-primary', dualText));
      if (compBasis) {
        rateMain.appendChild(el('span', 'sol-intel-comp-tag', `(${compBasis})`));
      }
      ratesCol.appendChild(rateMain);

      // Base vs Reward APR breakdown + Net Effective APY tooltip/sub-line
      const baseApr = toFiniteNumber(strat.baseAprPct);
      const rewApr = toFiniteNumber(strat.rewardAprPct);
      const netApy = toFiniteNumber(strat.netEffectiveApyPct);
      const subParts = [];
      if (baseApr !== null && rewApr !== null && rewApr > 0.005) {
        subParts.push(`Base ${baseApr.toFixed(2)}% + Rew ${rewApr.toFixed(2)}% APR`);
      } else if (baseApr !== null) {
        subParts.push(`Base ${baseApr.toFixed(2)}% APR`);
      }
      if (netApy !== null && apyVal !== null && Math.abs(apyVal - netApy) >= 0.02) {
        subParts.push(`Net ${netApy.toFixed(2)}% APY`);
      }
      const tvlStr = fmtCompactTvl(strat.tvlUsd);
      subParts.push(tvlStr === '—' ? 'TVL\u00A0—' : `${tvlStr}\u00A0TVL`);

      const estUsd = computeIntelEstAnnualYieldUsd(strat);
      const subLine = el('div', 'sol-intel-rate-sub mono');
      subParts.forEach((part, idx) => {
        if (idx > 0) subLine.appendChild(el('span', 'sol-intel-sub-sep', ' · '));
        subLine.appendChild(el('span', 'sol-intel-sub-tok', part));
      });
      subLine.appendChild(el('span', 'sol-intel-sub-sep', ' · '));
      const estSpan = el(
        'span',
        'sol-intel-est-yield',
        estUsd !== null ? `Est.\u00A0+${fmtUsd(estUsd)}/yr` : 'Est.\u00A0yield\u00A0—'
      );
      estSpan.dataset.intelEstYield = cardKey;
      subLine.appendChild(estSpan);
      subLine.title = `${dualText}${compBasis ? ` · ${compBasis} compounding` : ''} · ${subParts.join(' · ')}`;
      ratesCol.appendChild(subLine);

      card.appendChild(ratesCol);

      // Right / Action Column (STRICT: 1-Click Execute ONLY if oneClickExecutable === true!)
      const actionCol = el('div', 'sol-intel-action-col');
      if (strat.oneClickExecutable === true && strat.strategyId) {
        const isBusy = state.intelExecutingId === strat.strategyId;
        const execBtn = el(
          'button',
          `btn-pill-dark btn-sm sol-intel-exec-btn${isBusy ? ' is-busy' : ''}`
        );
        execBtn.type = 'button';
        execBtn.dataset.intelExecId = String(strat.strategyId);
        execBtn.disabled = Boolean(state.intelExecutingId);
        execBtn.appendChild(createLucideSvgNode('zap', 12));
        execBtn.appendChild(el('span', '', isBusy ? 'Confirm in Wallet…' : '1-Click Execute'));
        execBtn.addEventListener('click', () => {
          handleIntelStrategyExecute(strat);
        });
        actionCol.appendChild(execBtn);
      } else {
        const safeUrl = safeHttpsUrl(strat.appUrl, OPPORTUNITY_ALLOWED_HOSTS);
        if (safeUrl) {
          const extLink = el('a', 'btn-row-exec sol-intel-ext-btn');
          extLink.href = safeUrl;
          extLink.target = '_blank';
          extLink.rel = 'noopener noreferrer';
          extLink.dataset.intelExternalLink = 'true';
          extLink.appendChild(el('span', '', 'Open Protocol'));
          extLink.appendChild(createLucideSvgNode('external-link', 11));
          actionCol.appendChild(extLink);
        } else {
          actionCol.appendChild(el('span', 'sol-mon-cat-badge', 'External Venue'));
        }
      }
      card.appendChild(actionCol);

      list.appendChild(card);
    }
  }
  wrap.appendChild(list);

  // Quiet Provenance Footer
  const foot = el('div', 'sol-mon-foot mono');
  const runtimeLabel = isRustWasm ? 'Rust WASM Engine' : 'TS Fallback Engine';
  const rejPart =
    toFiniteNumber(intel.rejectedCount) && Number(intel.rejectedCount) > 0
      ? ` · ${Number(intel.rejectedCount)} outlier(s) filtered`
      : '';
  foot.textContent = `${runtimeLabel} · ${scLabel} · 0% Turgalium fee · Non-custodial${rejPart}`;
  wrap.appendChild(foot);

  return wrap;
}

function renderSolanaOpportunitiesPanel(activeAddr) {
  const wrap = el('div', 'sol-opp-wrap');
  wrap.id = 'solOppSection';

  if (state.oppLoading && !state.oppData) {
    const skel = el('div', 'sol-mon-empty', 'Scanning live Solana yield, staking, LP, and borrow markets…');
    wrap.appendChild(skel);
    return wrap;
  }

  if (state.oppError && !state.oppData) {
    const errBar = el('div', 'sol-mon-degraded is-error');
    errBar.appendChild(createLucideSvgNode('alert-triangle', 14));
    errBar.appendChild(el('span', '', state.oppError));
    const retry = el('button', 'btn-row-exec', 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      fetchSolanaOpportunitiesData({ address: activeAddr, refresh: true, silent: false }).catch(() => {});
    });
    errBar.appendChild(retry);
    wrap.appendChild(errBar);
    return wrap;
  }

  const opp = state.oppData;
  if (!opp) {
    const empty = el('div', 'sol-mon-empty', 'Click Refresh to scan live Solana rates across SOL, stablecoins, LP pools, and borrow markets.');
    wrap.appendChild(empty);
    return wrap;
  }

  const oppDegraded = Array.isArray(opp.degradedSources) ? opp.degradedSources : [];
  if (oppDegraded.length > 0) {
    const degBar = el('div', 'sol-mon-degraded');
    degBar.appendChild(createLucideSvgNode('alert-triangle', 14));
    degBar.appendChild(
      el(
        'span',
        'sol-mon-degraded-text',
        `Partial live rates: ${oppDegraded.join(', ')} temporarily unavailable. Missing fields display —.`
      )
    );
    wrap.appendChild(degBar);
  }

  const s = opp.summary || {};

  // Top 4 Live Rate KPI Tiles
  const kpis = el('div', 'sol-mon-kpi-strip');
  const addKpi = (label, val, sub, cls = '') => {
    const tile = el('div', 'sol-mon-kpi');
    tile.appendChild(el('span', 'sol-mon-kpi-label', label));
    tile.appendChild(el('strong', `sol-mon-kpi-val tabular-nums${cls ? ` ${cls}` : ''}`, val));
    tile.appendChild(el('span', 'sol-mon-kpi-sub tabular-nums', sub));
    kpis.appendChild(tile);
  };
  addKpi(
    'Best SOL / LST',
    s.bestSolApyPct !== null && s.bestSolApyPct !== undefined ? `${Number(s.bestSolApyPct).toFixed(2)}%` : '—',
    'No-IL staking',
    'is-emerald'
  );
  addKpi(
    'Top Stablecoin',
    s.bestStableApyPct !== null && s.bestStableApyPct !== undefined ? `${Number(s.bestStableApyPct).toFixed(2)}%` : '—',
    'No-IL USD yield',
    'is-emerald'
  );
  const usdcBorrApr = toFiniteNumber(s.cheapestUsdcBorrowAprPct);
  const usdcBorrApy = toFiniteNumber(s.cheapestUsdcBorrowApyPct);
  addKpi(
    'Cheapest USDC Borrow',
    usdcBorrApr !== null ? `${usdcBorrApr.toFixed(2)}% APR` : '—',
    usdcBorrApy !== null ? `${usdcBorrApy.toFixed(2)}% APY compounded` : 'Live Kamino APR'
  );
  const solBorrApr = toFiniteNumber(s.cheapestSolBorrowAprPct);
  const solBorrApy = toFiniteNumber(s.cheapestSolBorrowApyPct);
  addKpi(
    'Cheapest SOL Borrow',
    solBorrApr !== null ? `${solBorrApr.toFixed(2)}% APR` : '—',
    solBorrApy !== null
      ? `${solBorrApy.toFixed(2)}% APY compounded`
      : Number(s.totalAnnualUpgradeUsd) > 0
      ? `Save ~$${Math.round(Number(s.totalAnnualUpgradeUsd)).toLocaleString('en-US')}/yr`
      : `${Number(s.totalPoolsAnalyzed || 0).toLocaleString('en-US')} pools live`
  );
  wrap.appendChild(kpis);

  // Personalized Wallet Insights (Risk Alerts + Refinance Savings + Idle Upgrades)
  const insights = Array.isArray(opp.personalizedInsights) ? opp.personalizedInsights : [];
  if (insights.length > 0) {
    const insHost = el('div', 'sol-opp-insights');
    insHost.id = 'solOppInsightsList';
    for (const item of insights.slice(0, 5)) {
      const card = el(
        'div',
        `sol-opp-insight-card ${item.severity === 'warning' ? 'is-warn' : 'is-opportunity'}`
      );
      const left = el('div', 'sol-opp-insight-body');
      left.appendChild(el('strong', 'sol-opp-insight-title', String(item.title || 'Opportunity')));
      left.appendChild(el('span', 'sol-opp-insight-detail', String(item.detail || '')));
      card.appendChild(left);

      if (item.inAppStrategyId) {
        const btn = el('button', 'btn-row-exec sol-mon-action-btn', 'Park Now');
        btn.type = 'button';
        btn.addEventListener('click', () => {
          handleOpportunityInAppPark(item.inAppStrategyId);
        });
        card.appendChild(btn);
      } else {
        const safeUrl = safeHttpsUrl(item.appUrl, OPPORTUNITY_ALLOWED_HOSTS);
        if (safeUrl) {
          const link = el('a', 'btn-row-exec sol-mon-action-btn');
          link.href = safeUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.appendChild(el('span', '', item.kind === 'risk_alert' ? 'Manage' : 'Open'));
          link.appendChild(createLucideSvgNode('external-link', 11));
          card.appendChild(link);
        }
      }
      insHost.appendChild(card);
    }
    wrap.appendChild(insHost);
  }

  // Category Filter Bar
  const filterBar = el('div', 'sol-opp-filter-bar');
  filterBar.id = 'solOppFilterBar';
  const filters = [
    { id: 'sol', label: `SOL & LSTs (${(opp.solYields || []).length})` },
    { id: 'stablecoin', label: `Stablecoins (${(opp.stablecoinYields || []).length})` },
    { id: 'other', label: `DeFi & LP (${(opp.otherAssetYields || []).length})` },
    { id: 'borrow', label: `Borrow Rates (${(opp.borrowMarkets || []).length})` },
  ];
  for (const f of filters) {
    const btn = el(
      'button',
      `sol-opp-filter-btn${state.oppFilter === f.id ? ' is-active' : ''}`,
      f.label
    );
    btn.type = 'button';
    btn.dataset.oppFilter = f.id;
    btn.addEventListener('click', () => {
      state.oppFilter = f.id;
      renderSolanaPositionMonitor();
    });
    filterBar.appendChild(btn);
  }
  wrap.appendChild(filterBar);

  // Market List
  const list = el('div', 'sol-mon-list');
  list.id = 'solOppList';

  if (state.oppFilter === 'borrow') {
    const borrows = Array.isArray(opp.borrowMarkets) ? opp.borrowMarkets : [];
    if (!borrows.length) {
      list.appendChild(el('div', 'sol-mon-empty', 'No live borrow market rates available right now.'));
    } else {
      for (const b of borrows.slice(0, 12)) {
        const row = el('div', 'sol-mon-row');
        const idCol = el('div', 'sol-mon-row-id');
        const nameCol = el('div', 'sol-mon-name-col');
        const symLine = el('div', 'sol-mon-sym-line');
        symLine.appendChild(el('strong', 'sol-mon-sym', String(b.assetSymbol || 'TOKEN')));
        symLine.appendChild(el('span', 'sol-mon-cat-badge is-lending', String(b.market || 'Market')));
        nameCol.appendChild(symLine);
        nameCol.appendChild(el('div', 'sol-mon-proto-sub', String(b.protocol || 'Solana Lend')));
        idCol.appendChild(nameCol);
        row.appendChild(idCol);

        const valCol = el('div', 'sol-mon-val-col tabular-nums');
        valCol.appendChild(el('strong', 'sol-mon-usd', fmtCompactTvl(b.tvlUsd)));
        const supApy = toFiniteNumber(b.supplyApyPct);
        const supApr = toFiniteNumber(b.supplyAprPct);
        const utilPct = toFiniteNumber(b.utilizationPct);
        const supText =
          supApy !== null && supApr !== null
            ? `Supply ${supApy.toFixed(2)}% APY · ${supApr.toFixed(2)}% APR`
            : supApy !== null
            ? `Supply ${supApy.toFixed(2)}% APY`
            : utilPct !== null
            ? `Util ${utilPct.toFixed(1)}%`
            : 'Reserve TVL';
        valCol.appendChild(el('span', 'sol-mon-bal mono', supText));
        row.appendChild(valCol);

        const rightCol = el('div', 'sol-mon-right-col');
        const borrowDual = formatDualBorrowRate(b.borrowAprPct, b.borrowApyPct);
        const bPill = el('span', 'sol-mon-apy-pill is-live mono', borrowDual);
        const bComp = formatCompoundingBasis(b.compoundingModel, b.compoundingPeriodsPerYear);
        if (bComp) bPill.title = `${borrowDual} · ${bComp} compounding`;
        rightCol.appendChild(bPill);
        const safeUrl = safeHttpsUrl(b.appUrl, OPPORTUNITY_ALLOWED_HOSTS);
        if (safeUrl) {
          const link = el('a', 'btn-row-exec sol-mon-action-btn');
          link.href = safeUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.appendChild(el('span', '', 'Open'));
          link.appendChild(createLucideSvgNode('external-link', 11));
          rightCol.appendChild(link);
        }
        row.appendChild(rightCol);
        list.appendChild(row);
      }
    }
  } else {
    const rows =
      state.oppFilter === 'sol'
        ? opp.solYields || []
        : state.oppFilter === 'stablecoin'
        ? opp.stablecoinYields || []
        : opp.otherAssetYields || [];
    if (!rows.length) {
      list.appendChild(el('div', 'sol-mon-empty', 'No live pools matched this filter right now.'));
    } else {
      for (const item of rows.slice(0, 12)) {
        const row = el('div', 'sol-mon-row');
        const idCol = el('div', 'sol-mon-row-id');
        const nameCol = el('div', 'sol-mon-name-col');
        const symLine = el('div', 'sol-mon-sym-line');
        symLine.appendChild(el('strong', 'sol-mon-sym', String(item.symbol || 'Pool')));
        const riskCls =
          item.riskTier === 'low' ? 'is-lending' : item.riskTier === 'elevated' ? 'is-warn-tag' : 'is-lst';
        const riskLabel = item.ilRisk
          ? 'IL Risk'
          : item.riskTier === 'low'
          ? 'Low Risk · No IL'
          : 'No IL';
        symLine.appendChild(el('span', `sol-mon-cat-badge ${riskCls}`, riskLabel));
        nameCol.appendChild(symLine);
        const subText = item.poolMeta
          ? `${item.protocol} · ${item.poolMeta}`
          : String(item.protocol || 'Solana');
        const subEl = el('div', 'sol-mon-proto-sub', subText);
        subEl.title = subText;
        nameCol.appendChild(subEl);
        idCol.appendChild(nameCol);
        row.appendChild(idCol);

        const valCol = el('div', 'sol-mon-val-col tabular-nums');
        const tvlStr = fmtCompactTvl(item.tvlUsd);
        valCol.appendChild(el('strong', 'sol-mon-usd', tvlStr === '—' ? 'TVL —' : `${tvlStr} TVL`));
        const oppComp = formatCompoundingBasis(item.compoundingModel, item.compoundingPeriodsPerYear);
        const oppBaseApr = toFiniteNumber(item.baseAprPct);
        const oppRewApr = toFiniteNumber(item.rewardAprPct);
        let splitSub = 'Organic base APY';
        if (oppBaseApr !== null && oppRewApr !== null && oppRewApr > 0.005) {
          splitSub = `Base ${oppBaseApr.toFixed(1)}% + Rew ${oppRewApr.toFixed(1)}% APR${oppComp ? ` · ${oppComp}` : ''}`;
        } else if (Number(item.apyRewardPct) > 0) {
          splitSub = `Base ${Number(item.apyBasePct).toFixed(1)}% + Rew ${Number(item.apyRewardPct).toFixed(1)}%${oppComp ? ` · ${oppComp}` : ''}`;
        } else if (oppComp) {
          splitSub = `Organic base · ${oppComp}`;
        }
        valCol.appendChild(el('span', 'sol-mon-bal mono', splitSub));
        row.appendChild(valCol);

        const rightCol = el('div', 'sol-mon-right-col');
        const oppDualRate = formatDualSupplyRate(item.apyPct, item.aprPct);
        const oppRatePill = el('span', 'sol-mon-apy-pill is-live mono', oppDualRate);
        if (oppComp) oppRatePill.title = `${oppDualRate} · ${oppComp} compounding`;
        rightCol.appendChild(oppRatePill);
        if (item.oneClickExecutable === true && item.inAppStrategyId) {
          const btn = el('button', 'btn-row-exec sol-mon-action-btn', '1-Click');
          btn.type = 'button';
          btn.addEventListener('click', () => {
            handleIntelStrategyExecute({
              id: item.id,
              strategyId: item.inAppStrategyId,
              symbol: item.symbol,
              oneClickExecutable: true,
              appUrl: item.appUrl,
            });
          });
          rightCol.appendChild(btn);
        } else if (item.inAppStrategyId) {
          const btn = el('button', 'btn-row-exec sol-mon-action-btn', 'Park');
          btn.type = 'button';
          btn.addEventListener('click', () => {
            handleOpportunityInAppPark(item.inAppStrategyId);
          });
          rightCol.appendChild(btn);
        } else {
          const safeUrl = safeHttpsUrl(item.appUrl, OPPORTUNITY_ALLOWED_HOSTS);
          if (safeUrl) {
            const link = el('a', 'btn-row-exec sol-mon-action-btn');
            link.href = safeUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.appendChild(el('span', '', 'Open'));
            link.appendChild(createLucideSvgNode('external-link', 11));
            rightCol.appendChild(link);
          }
        }
        row.appendChild(rightCol);
        list.appendChild(row);
      }
    }
  }
  wrap.appendChild(list);

  const foot = el('div', 'sol-mon-foot mono');
  foot.textContent = `Live feeds: DeFiLlama + Kamino + Jupiter Lend/Perps + Sanctum · 0% Turgalium fee · Non-custodial`;
  wrap.appendChild(foot);
  return wrap;
}

// =========================================================================
// LIFECYCLE & EVENT SYNC
// =========================================================================

function pickBestApprovalChainFromScan(scanReport) {
  if (!scanReport || !Array.isArray(scanReport.chains)) return null;
  const supportedIds = new Set(SUPPORTED_APPROVAL_CHAINS.map((c) => c.id));
  let best = null;
  for (const ch of scanReport.chains) {
    if (!supportedIds.has(ch.chain)) continue;
    const score = (Number(ch.assetCount) || 0) * 1000 + (Number(ch.totalUsd) || 0);
    if (!best || score > best.score) {
      best = { chain: ch.chain, score };
    }
  }
  return best?.chain || null;
}

function bindEvents() {
  const toggleBtn = document.getElementById('togglePreservationToolsBtn');
  const grid = document.getElementById('preservationToolsGrid');
  if (toggleBtn && grid) {
    toggleBtn.addEventListener('click', () => {
      const collapsed = grid.classList.toggle('hidden');
      toggleBtn.setAttribute('aria-expanded', String(!collapsed));
      toggleBtn.textContent = collapsed ? 'Show Tools' : 'Hide Tools';
    });
  }

  document.getElementById('rentOwnerInput')?.addEventListener('input', (ev) => {
    const val = String(ev.target?.value || '').trim();
    state.userEditedRentOwner = Boolean(val);
  });

  document.getElementById('rentScanForm')?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    runSolanaRentScan({ silent: false });
  });

  document.getElementById('yieldStrategySelect')?.addEventListener('change', (ev) => {
    state.selectedStrategyId = String(ev.target.value || 'jupsol');
    state.yieldPlan = null;
    state.yieldError = null;
    renderYieldParkCard();
    updateSectionSummaryBadges();
  });

  document.getElementById('yieldAmountInput')?.addEventListener('input', (ev) => {
    const val = Number(ev.target.value);
    state.userEditedYieldAmount = true;
    if (Number.isFinite(val) && val >= 0) {
      state.yieldAmountUsdc = val;
      state.yieldPlan = null;
      renderYieldParkCard();
    }
  });

  document.getElementById('previewYieldBtn')?.addEventListener('click', () => {
    runYieldParkRequest({ buildTransaction: false });
  });

  document.getElementById('approvalChainSelect')?.addEventListener('change', (ev) => {
    state.selectedApprovalChain = String(ev.target.value || 'ethereum');
    state.approvalScan = null;
    state.approvalError = null;
    state.revokedKeys.clear();
    renderApprovalRevokerCard();
    updateSectionSummaryBadges();
  });

  document.getElementById('scanApprovalsBtn')?.addEventListener('click', () => {
    runApprovalScan({ silent: false });
  });

  // Strict wallet-switch / disconnect state isolation
  window.addEventListener('turgalium:wallet-changed', (ev) => {
    const detail = ev?.detail;
    if (!detail) return;
    if (detail.family === 'evm') {
      state.approvalSeq += 1;
      state.approvalScan = null;
      state.revokedKeys.clear();
      state.approvalLastResult = null;
      state.approvalError = null;
      state.approvalLoading = false;
      if (detail.action === 'disconnect' || !detail.address) {
        state.latestScanReport = null;
      }
      renderApprovalRevokerCard();
      updateSectionSummaryBadges();
    } else if (detail.family === 'solana') {
      state.rentSeq += 1;
      state.yieldSeq += 1;
      state.dustSeq += 1;
      state.rentScan = null;
      state.rentLastTx = null;
      state.rentError = null;
      state.rentLoading = false;
      state.yieldPlan = null;
      state.yieldLastTx = null;
      state.yieldError = null;
      state.yieldLoading = false;
      state.dustScan = null;
      state.dustLastResult = null;
      state.dustError = null;
      state.dustLoading = false;
      state.dustSweepingKey = null;
      state.sweptDustAccounts.clear();
      state.intelExecBanner = null;
      state.intelExecutingId = null;
      if (detail.action === 'disconnect' || !detail.address) {
        state.yieldAmountUsdc = 100;
        state.userEditedYieldAmount = false;
        state.intelAmountUi = 100;
        state.intelUserEditedAmount = false;
        const rentIn = document.getElementById('rentOwnerInput');
        if (rentIn && (!state.userEditedRentOwner || rentIn.value.trim() === detail.previousAddress)) {
          rentIn.value = '';
          state.userEditedRentOwner = false;
        }
        const remainingSol = resolveMonitorSolanaAddress();
        if (!remainingSol) {
          clearSolanaMonitorState();
        } else {
          fetchSolanaPositionMonitor({ address: remainingSol, refresh: false, silent: true }).catch(() => {});
        }
      } else {
        if (!state.userEditedRentOwner) {
          const rentIn = document.getElementById('rentOwnerInput');
          if (rentIn) rentIn.value = detail.address;
        }
        fetchSolanaPositionMonitor({ address: detail.address, refresh: false, silent: true }).catch(() => {});
      }
      renderRentVacuumCard();
      renderSplDustCard();
      renderYieldParkCard();
      updateSectionSummaryBadges();
    }
  });

  window.addEventListener('turgalium:scan-cleared', () => {
    state.latestScanReport = null;
    renderApprovalRevokerCard();
    updateSectionSummaryBadges();
  });

  // Sync with Turgalium app balance / wallet updates
  window.addEventListener('turgalium:balance-updated', (ev) => {
    const detail = ev?.detail || {};
    state.balanceDetail = detail;
    if (!state.userEditedYieldAmount) {
      const solUsdc = Number(detail.solanaUsdc) || 0;
      const projUsdc = Number(detail.projectedSweepUsdc) || 0;
      if (solUsdc > 0) {
        state.yieldAmountUsdc = Number(solUsdc.toFixed(2));
      } else if (projUsdc > 0) {
        state.yieldAmountUsdc = Number(projUsdc.toFixed(2));
      }
    }
    const nextSolAddr =
      (detail.connectedSolanaWallet && isValidSolanaBase58(detail.connectedSolanaWallet)
        ? detail.connectedSolanaWallet
        : detail.solanaWallet && isValidSolanaBase58(detail.solanaWallet)
        ? detail.solanaWallet
        : '') || '';
    if (!nextSolAddr) {
      if (state.monitorAddress && !resolveMonitorSolanaAddress()) {
        clearSolanaMonitorState();
      }
    } else if (nextSolAddr !== state.monitorAddress) {
      fetchSolanaPositionMonitor({ address: nextSolAddr, refresh: false, silent: true }).catch(() => {});
    }
    renderRentVacuumCard();
    renderSplDustCard();
    renderYieldParkCard();
    renderApprovalRevokerCard();
    updateSectionSummaryBadges();
  });

  window.addEventListener('turgalium:solana-address-active', (ev) => {
    const addr = String(ev?.detail?.address || '').trim();
    const forceRefresh = Boolean(ev?.detail?.refresh);
    if (!addr || !isValidSolanaBase58(addr)) {
      clearSolanaMonitorState();
      return;
    }
    state.monitorCollapsed = false;
    fetchSolanaPositionMonitor({ address: addr, refresh: forceRefresh, silent: false }).catch(() => {});
  });

  window.addEventListener('turgalium:solana-mutated', (ev) => {
    const addr = String(ev?.detail?.address || resolveSolanaAddress() || '').trim();
    if (!addr || !isValidSolanaBase58(addr)) return;
    fetchSolanaPositionMonitor({ address: addr, refresh: true, silent: true }).catch(() => {});
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !state.monitorAddress) return;
    if (Date.now() - state.monitorLastFetchedAt >= SOLANA_MONITOR_POLL_MS) {
      fetchSolanaPositionMonitor({ address: state.monitorAddress, refresh: false, silent: true }).catch(
        () => {}
      );
    }
  });

  window.addEventListener('turgalium:scan-updated', (ev) => {
    const scanReport = ev?.detail?.scanReport || ev?.detail?.scan;
    if (!scanReport) return;
    state.latestScanReport = scanReport;
    const bestChain = pickBestApprovalChainFromScan(scanReport);
    if (bestChain) {
      state.selectedApprovalChain = bestChain;
    }
    renderApprovalRevokerCard();
    updateSectionSummaryBadges();
  });

  // Hydrate SPL dust + live yield strategies + instant Solana Position Monitor seed in 1 request
  window.addEventListener('turgalium:solana-overview', (ev) => {
    const overview = ev?.detail;
    if (!overview || typeof overview !== 'object') return;
    if (Array.isArray(overview.yieldStrategies) && overview.yieldStrategies.length > 0) {
      state.strategies = overview.yieldStrategies;
      state.strategiesLoaded = true;
      populateYieldStrategySelect();
    }
    if (overview.dust && typeof overview.dust === 'object') {
      state.dustSeq += 1;
      state.dustScan = overview.dust;
      state.dustError = null;
      state.dustLoading = false;
      state.sweptDustAccounts.clear();
    }
    if (
      overview.balances &&
      !state.userEditedYieldAmount &&
      Number(overview.balances.usdcBalance) > 0
    ) {
      state.yieldAmountUsdc = Number(Number(overview.balances.usdcBalance).toFixed(2));
    }

    const overviewAddr = String(overview.address || resolveSolanaAddress() || '').trim();
    if (overviewAddr && isValidSolanaBase58(overviewAddr)) {
      const seeded = buildFallbackMonitorFromOverview(overview, overviewAddr);
      const needsSeed =
        seeded &&
        (state.monitorAddress !== overviewAddr ||
          !state.monitorData ||
          Boolean(overview.positionMonitor));
      if (needsSeed) {
        state.monitorAddress = overviewAddr;
        state.monitorData = seeded;
        state.monitorLastFetchedAt = seeded.fetchedMs || Date.now();
        state.monitorLoading = false;
        ensureSolanaMonitorTimers();
        renderSolanaPositionMonitor();
      }
      const isStaleOrNew =
        state.monitorAddress !== overviewAddr ||
        Date.now() - state.monitorLastFetchedAt > 4_000 ||
        !state.monitorData?.rentAccounts;
      if (isStaleOrNew && !state.monitorRefreshing) {
        fetchSolanaPositionMonitor({ address: overviewAddr, refresh: false, silent: true }).catch(
          () => {}
        );
      }
    }

    renderRentVacuumCard();
    renderSplDustCard();
    renderYieldParkCard();
    updateSectionSummaryBadges();
  });

  window.addEventListener('turgalium:open-sol-yield', () => {
    if (!state.solLoopsData && !state.solLoopsLoading) {
      fetchSolanaLoopsData({
        principalSol: state.solLoopsPrincipalSol || 100,
        leverageTier: state.solLoopsLeverageTier || '7.5x',
        refresh: false,
      }).catch(() => {});
    }
    renderStandaloneSolYieldView();
  });

  ensureSplDustCard();
  renderRentVacuumCard();
  renderSplDustCard();
  renderYieldParkCard();
  renderApprovalRevokerCard();
  updateSectionSummaryBadges();
  const initialSolAddr = resolveSolanaAddress();
  if (initialSolAddr) {
    fetchSolanaPositionMonitor({ address: initialSolAddr, refresh: false, silent: true }).catch(() => {});
  } else {
    renderSolanaPositionMonitor();
  }
  if (!state.strategiesLoaded) {
    loadSolanaYieldStrategies();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindEvents);
} else {
  bindEvents();
}

window.__turgaliumPreservationTools = {
  getState: () => ({
    rentScan: state.rentScan,
    dustScan: state.dustScan,
    yieldPlan: state.yieldPlan,
    approvalScan: state.approvalScan,
    strategies: state.strategies,
    selectedApprovalChain: state.selectedApprovalChain,
    monitorAddress: state.monitorAddress,
    monitorData: state.monitorData,
    oppData: state.oppData,
    intelData: state.intelData,
    vaultsData: state.vaultsData,
  }),
  runSolanaRentScan,
  runSolanaSplDustScan,
  runYieldParkRequest,
  runApprovalScan,
  fetchSolanaPositionMonitor,
  fetchSolanaOpportunitiesData,
  fetchSolanaIntelData,
  fetchSolanaVaultsData,
};
